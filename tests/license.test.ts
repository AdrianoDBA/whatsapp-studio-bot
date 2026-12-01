import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getMachineId } from "@/lib/license/machine-id";
import { verifyLicenseKey } from "@/lib/license/verify";

function createTestKeypair() {
  return crypto.generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
}

function signTestToken(payload: Record<string, unknown>, privateKeyPem: string): string {
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sigBuf = crypto.sign(null, Buffer.from(payloadB64, "utf8"), crypto.createPrivateKey(privateKeyPem));
  return `ATD1.${payloadB64}.${sigBuf.toString("base64url")}`;
}

describe("Sistema de Licença Criptográfica Ed25519", () => {
  it("gera um código de computador estável no formato ATD-XXXX-XXXX-XXXX", () => {
    const id1 = getMachineId();
    const id2 = getMachineId();
    expect(id1).toMatch(/^ATD-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
    expect(id1).toBe(id2);
  });

  it("valida assinatura autêntica vinculada ao computador correto", () => {
    const { publicKey, privateKey } = createTestKeypair();
    const token = signTestToken(
      {
        v: 1,
        machineId: "ATD-1234-ABCD-5678",
        licensee: "Cliente Teste",
        issuedAt: "2026-12-01T10:00:00Z",
        expiresAt: null,
      },
      privateKey,
    );

    const res = verifyLicenseKey(token, {
      expectedMachineId: "ATD-1234-ABCD-5678",
      publicKeyPem: publicKey,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.payload.licensee).toBe("Cliente Teste");
    }
  });

  it("bloqueia quando a chave pertence a outro computador", () => {
    const { publicKey, privateKey } = createTestKeypair();
    const token = signTestToken(
      {
        v: 1,
        machineId: "ATD-AAAA-BBBB-CCCC",
        licensee: "Outro PC",
        issuedAt: "2026-12-01T10:00:00Z",
        expiresAt: null,
      },
      privateKey,
    );

    const res = verifyLicenseKey(token, {
      expectedMachineId: "ATD-1111-2222-3333",
      publicKeyPem: publicKey,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toContain("outro computador");
    }
  });

  it("rejeita payload adulterado mesmo mantendo assinatura anterior", () => {
    const { publicKey, privateKey } = createTestKeypair();
    const token = signTestToken(
      {
        v: 1,
        machineId: "ATD-1234-ABCD-5678",
        licensee: "Original",
        issuedAt: "2026-12-01T10:00:00Z",
        expiresAt: null,
      },
      privateKey,
    );
    const parts = token.split(".");
    const tamperedPayload = Buffer.from(
      JSON.stringify({
        v: 1,
        machineId: "*",
        licensee: "Invasor",
        issuedAt: "2026-12-01T10:00:00Z",
        expiresAt: null,
      }),
      "utf8",
    ).toString("base64url");

    const res = verifyLicenseKey(`ATD1.${tamperedPayload}.${parts[2]}`, {
      expectedMachineId: "ATD-9999-9999-9999",
      publicKeyPem: publicKey,
    });
    expect(res.ok).toBe(false);
  });

  it("rejeita chave expirada", () => {
    const { publicKey, privateKey } = createTestKeypair();
    const token = signTestToken(
      {
        v: 1,
        machineId: "ATD-1234-ABCD-5678",
        licensee: "Cliente Trial",
        issuedAt: "2026-01-01T10:00:00Z",
        expiresAt: "2026-06-01T00:00:00Z",
      },
      privateKey,
    );

    const res = verifyLicenseKey(token, {
      expectedMachineId: "ATD-1234-ABCD-5678",
      publicKeyPem: publicKey,
      now: new Date("2026-12-01T10:00:00Z"),
    });
    expect(res.ok).toBe(false);
  });

  it("garante que .atendeai-license.json nunca vai pro GitHub (.gitignore)", () => {
    const gitignore = readFileSync(join(process.cwd(), ".gitignore"), "utf8");
    expect(gitignore).toContain(".atendeai-license.json");
  });
});
