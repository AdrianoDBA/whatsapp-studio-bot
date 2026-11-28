import { describe, expect, it } from "vitest";
import { signHmacSha256, verifyHmacSignature } from "@/lib/whatsapp/hmac";

describe("Segurança HMAC dos Webhooks WhatsApp", () => {
  const secret = "segredo_super_seguro_teste_2026";
  const payload = JSON.stringify({ from: "5511999998888@s.whatsapp.net", text: "Olá!" });

  it("aceita assinatura sha256 válida", () => {
    const sig = signHmacSha256(payload, secret);
    expect(verifyHmacSignature(payload, sig, [secret])).toBe(true);
  });

  it("recusa payload adulterado", () => {
    const sig = signHmacSha256(payload, secret);
    expect(verifyHmacSignature(`${payload} `, sig, [secret])).toBe(false);
  });

  it("recusa cabeçalho ausente ou malformado", () => {
    expect(verifyHmacSignature(payload, null, [secret])).toBe(false);
    expect(verifyHmacSignature(payload, "md5=1234", [secret])).toBe(false);
    expect(verifyHmacSignature(payload, "sha256=invalido", [secret])).toBe(false);
  });
});
