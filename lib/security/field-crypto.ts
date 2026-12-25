/**
 * Field-level encryption at rest for sensitive database columns (such as
 * `ics_calendar_url` and `cloud_access_token`) reusing the workspace's
 * existing `ENCRYPTION_KEY` via HKDF-SHA256 + AES-256-GCM.
 *
 * Format: `enc:v1:<base64(iv[12] || authTag[16] || ciphertext)>`
 * AAD binds each ciphertext to `${organizationId}|${field}` so values cannot
 * be transplanted across organizations or columns.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { encryptionKeyOrNull } from "@/lib/env";

const PREFIX = "enc:v1:";
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MIN_KEY_MATERIAL_BYTES = 32;
const HKDF_SALT = "field-crypto-v1";
const HKDF_INFO = "field-key-v1";
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

export type FieldCryptoContext = {
  organizationId: string;
  field: string;
};

function deriveFieldKey(rawMasterKey: string): Buffer | null {
  const cleaned = rawMasterKey.trim();
  if (!cleaned || !BASE64_RE.test(cleaned)) return null;
  const material = Buffer.from(cleaned, "base64");
  if (material.length < MIN_KEY_MATERIAL_BYTES) return null;
  return Buffer.from(hkdfSync("sha256", material, HKDF_SALT, HKDF_INFO, 32));
}

function buildAad(ctx: FieldCryptoContext): Buffer {
  return Buffer.from(`${ctx.organizationId}|${ctx.field}`, "utf8");
}

export function isEncryptedFieldValue(raw: string | null | undefined): boolean {
  return typeof raw === "string" && raw.startsWith(PREFIX);
}

/**
 * Encrypts a sensitive DB column value when `ENCRYPTION_KEY` is configured.
 * Fails closed in production if `ENCRYPTION_KEY` is missing or malformed;
 * in non-production/unit-test environments without a vault key it returns
 * the trimmed plaintext so offline tests remain runnable.
 */
export function encryptFieldValue(plaintext: string, ctx: FieldCryptoContext): string {
  const cleaned = plaintext.trim();
  if (!cleaned) return "";
  if (isEncryptedFieldValue(cleaned)) return cleaned;

  const rawKey = encryptionKeyOrNull();
  const key = rawKey ? deriveFieldKey(rawKey) : null;
  if (!key) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("ENCRYPTION_KEY ausente ou inválida para criptografar dados sensíveis.");
    }
    return cleaned;
  }

  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(buildAad(ctx));
  const encrypted = Buffer.concat([cipher.update(cleaned, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${Buffer.concat([iv, tag, encrypted]).toString("base64")}`;
}

/**
 * Decrypts a value stored with `encryptFieldValue`.
 * - Returns `null` if empty or if AES-GCM verification fails (tampered/wrong AAD).
 * - Transparently returns legacy unencrypted values so migrations stay non-breaking
 *   until the record is re-saved.
 */
export function decryptFieldValue(
  stored: string | null | undefined,
  ctx: FieldCryptoContext,
): string | null {
  if (!stored) return null;
  const trimmed = stored.trim();
  if (!trimmed) return null;
  if (!isEncryptedFieldValue(trimmed)) {
    return trimmed;
  }

  const rawKey = encryptionKeyOrNull();
  const key = rawKey ? deriveFieldKey(rawKey) : null;
  if (!key) return null;

  const b64 = trimmed.slice(PREFIX.length);
  if (!b64 || !BASE64_RE.test(b64)) return null;
  const buf = Buffer.from(b64, "base64");
  if (buf.length < IV_BYTES + TAG_BYTES) return null;

  const iv = buf.subarray(0, IV_BYTES);
  const tag = buf.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const ciphertext = buf.subarray(IV_BYTES + TAG_BYTES);

  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    decipher.setAAD(buildAad(ctx));
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
