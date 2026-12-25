/**
 * Pure PII and secret redaction helpers safe for both Node and client/test usage.
 * Prevents leaking personal phone numbers, CPFs, emails, API keys, JWTs,
 * database credentials, or secret calendar URLs into logs or audit metadata.
 */

const SENSITIVE_KEY_RE =
  /^(password|passwd|secret|api[-_]?key|access[-_]?token|refresh[-_]?token|auth[-_]?token|authorization|cookie|set-cookie|encryption[-_]?key|cloud_access_token|ics_calendar_url|token|private[-_]?key|jwt)$/i;

export function maskPhone(raw: string | null | undefined): string {
  if (!raw) return "";
  const str = String(raw).trim();
  if (!str) return "";

  const atIdx = str.indexOf("@");
  const base = atIdx >= 0 ? str.slice(0, atIdx) : str;
  const suffix = atIdx >= 0 ? str.slice(atIdx) : "";
  const digits = base.replace(/\D/g, "");

  if (digits.length >= 8) {
    const keepStart = digits.length >= 12 ? 4 : 2;
    const keepEnd = 4;
    const maskedLen = Math.max(3, digits.length - keepStart - keepEnd);
    return `${digits.slice(0, keepStart)}${"*".repeat(maskedLen)}${digits.slice(-keepEnd)}${suffix}`;
  }
  if (base.length <= 4) return `****${suffix}`;
  return `${base.slice(0, 2)}***${base.slice(-2)}${suffix}`;
}

function maskEmail(email: string): string {
  const atIdx = email.indexOf("@");
  if (atIdx <= 0) return "[email]";
  const local = email.slice(0, atIdx);
  const domain = email.slice(atIdx + 1);
  const domainParts = domain.split(".");
  const tld = domainParts.length > 1 ? `.${domainParts.slice(1).join(".")}` : "";
  const domHead = domainParts[0]?.slice(0, 1) ?? "";
  return `${local.slice(0, 1)}***@${domHead}***${tld}`;
}

export function redactPiiAndSecrets(input: string): string {
  if (!input) return "";
  let out = String(input);

  // Database URIs with credentials
  out = out.replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi, "postgresql://[redacted]");

  // Bearer / Authorization headers
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [redacted]");

  // JWT tokens (3 dot-separated base64url segments starting with eyJ)
  out = out.replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g, "[jwt]");

  // Well-known API key prefixes
  out = out.replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, "[api-key]");
  out = out.replace(/\bsk-(?:proj-|ant-|or-v1-)?[A-Za-z0-9_-]{16,}\b/g, "[api-key]");
  out = out.replace(/\bgsk_[A-Za-z0-9_-]{16,}\b/g, "[api-key]");
  out = out.replace(/\bre_[A-Za-z0-9_-]{16,}\b/g, "[api-key]");
  out = out.replace(/\bwhsec_[A-Za-z0-9_-]{16,}\b/g, "[webhook-secret]");
  out = out.replace(/\bEAA[A-Za-z0-9]{20,}\b/g, "[meta-token]");

  // Secret iCal / calendar URLs
  out = out.replace(
    /(?:https?|webcal):\/\/(?:calendar\.google\.com\/calendar\/ical|[^\s"'<>]*caldav\.icloud\.com\/published)\/[^\s"'<>]+/gi,
    "[ics-url-redacted]",
  );

  // Brazilian CPF (formatted or standalone 11 digits with CPF context)
  out = out.replace(/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g, "***.***.***-**");
  out = out.replace(/\b(cpf\s*[:=]?\s*)\d{9}(\d{2})\b/gi, "$1*********$2");

  // Email addresses
  out = out.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, (m) => maskEmail(m));

  // WhatsApp JIDs & phone-like numbers (10-15 digits)
  out = out.replace(/\b\d{10,15}@(?:s\.whatsapp\.net|lid|g\.us)\b/gi, (m) => maskPhone(m));
  out = out.replace(/(?:\+?55[\s-]?)?\(?\d{2}\)?[\s-]?9?\d{4}[\s-]?\d{4}\b/g, (m) => {
    const digits = m.replace(/\D/g, "");
    if (digits.length < 10 || digits.length > 13) return m;
    return maskPhone(digits);
  });

  return out;
}

export function sanitizeAuditMetadata(
  raw: Record<string, unknown> | null | undefined,
  depth = 0,
): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || depth > 3) return {};
  const clean: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(raw)) {
    if (SENSITIVE_KEY_RE.test(key)) {
      clean[key] = "[redacted]";
      continue;
    }
    if (value === null || value === undefined) {
      clean[key] = null;
    } else if (typeof value === "string") {
      clean[key] = redactPiiAndSecrets(value).slice(0, 300);
    } else if (typeof value === "number" || typeof value === "boolean") {
      clean[key] = value;
    } else if (Array.isArray(value)) {
      clean[key] = value.slice(0, 20).map((item) => {
        if (typeof item === "string") return redactPiiAndSecrets(item).slice(0, 120);
        if (typeof item === "number" || typeof item === "boolean" || item === null) return item;
        return "[object]";
      });
    } else if (typeof value === "object") {
      clean[key] = sanitizeAuditMetadata(value as Record<string, unknown>, depth + 1);
    }
  }

  return clean;
}
