import crypto from "node:crypto";

const INSECURE_DEV_FALLBACK_SECRET = "studio_bot_app_secret_2026";
let warnedInsecureProdSecret = false;

/**
 * Compares two strings in constant time by comparing their SHA-256 digests.
 */
export function timingSafeStringEqual(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const ha = crypto.createHash("sha256").update(a, "utf8").digest();
  const hb = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(ha, hb);
}

/**
 * Computes an HMAC-SHA256 `sha256=<hex>` signature for webhook payloads.
 */
export function signHmacSha256(rawBody: string, secret: string): string {
  const digest = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  return `sha256=${digest}`;
}

/**
 * Reports whether the runtime is missing a strong explicit webhook secret
 * (or still using the public development placeholder).
 */
export function isUsingWeakWebhookSecret(): boolean {
  const candidates = [
    process.env.APP_SECRET?.trim() || "",
    process.env.WHATSAPP_APP_SECRET?.trim() || "",
    process.env.META_APP_SECRET?.trim() || "",
  ].filter(Boolean);
  if (candidates.length === 0) return true;
  return candidates.every((s) => s === INSECURE_DEV_FALLBACK_SECRET || s.length < 24);
}

/**
 * Returns configured shared secrets for Baileys Gateway and Meta Cloud API webhooks.
 * Fail-closed in production: refuses missing or known-default placeholder secrets.
 */
export function getWebhookSecrets(): string[] {
  const isProd = process.env.NODE_ENV === "production";
  const explicit = [
    process.env.APP_SECRET?.trim() || "",
    process.env.WHATSAPP_APP_SECRET?.trim() || "",
    process.env.META_APP_SECRET?.trim() || "",
  ].filter(Boolean);

  if (isProd) {
    const strong = explicit.filter((s) => s !== INSECURE_DEV_FALLBACK_SECRET && s.length >= 16);
    if (strong.length === 0 && !warnedInsecureProdSecret) {
      warnedInsecureProdSecret = true;
      console.error(
        "[SECURITY ERROR] Production webhook authentication is FAIL-CLOSED: configure a strong APP_SECRET (>= 16 chars) in .env.local.",
      );
    }
    return Array.from(new Set(strong));
  }

  const candidates = [
    process.env.APP_SECRET || INSECURE_DEV_FALLBACK_SECRET,
    process.env.WHATSAPP_APP_SECRET || "",
    process.env.META_APP_SECRET || "",
  ];
  return Array.from(new Set(candidates.map((s) => s.trim()).filter(Boolean)));
}

/**
 * Validates `X-Hub-Signature-256` against any configured secret in constant time.
 */
export function verifyHmacSignature(
  rawBody: string,
  signatureHeader: string | null,
  secrets: readonly string[] = getWebhookSecrets(),
): boolean {
  if (!signatureHeader || secrets.length === 0) return false;
  const trimmedSig = signatureHeader.trim();
  if (!trimmedSig.startsWith("sha256=")) return false;

  const providedHex = trimmedSig.slice("sha256=".length);
  if (!/^[0-9a-f]{64}$/i.test(providedHex)) return false;
  const providedBuf = Buffer.from(providedHex, "hex");

  for (const secret of secrets) {
    const expectedBuf = crypto.createHmac("sha256", secret).update(rawBody).digest();
    if (
      expectedBuf.length === providedBuf.length &&
      crypto.timingSafeEqual(expectedBuf, providedBuf)
    ) {
      return true;
    }
  }

  return false;
}
