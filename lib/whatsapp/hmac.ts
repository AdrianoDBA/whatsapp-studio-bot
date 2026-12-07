import crypto from "node:crypto";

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
 * Returns configured shared secrets for Baileys Gateway and Meta Cloud API webhooks.
 */
export function getWebhookSecrets(): string[] {
  const hasExplicitSecret = Boolean(
    process.env.APP_SECRET?.trim() ||
      process.env.WHATSAPP_APP_SECRET?.trim() ||
      process.env.META_APP_SECRET?.trim(),
  );
  if (process.env.NODE_ENV === "production" && !hasExplicitSecret && !warnedInsecureProdSecret) {
    warnedInsecureProdSecret = true;
    console.warn(
      "[SECURITY WARN] Running in production without explicit APP_SECRET / WHATSAPP_APP_SECRET / META_APP_SECRET; using development fallback secret.",
    );
  }

  const candidates = [
    process.env.APP_SECRET || "studio_bot_app_secret_2026",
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
