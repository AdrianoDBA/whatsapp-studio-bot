import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getMachineId } from "@/lib/license/machine-id";
import { getLicenseFilePath, verifyLicenseKey } from "@/lib/license/verify";

function createTestKeypair() {
  return crypto.generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
}

function signTestToken(payload: Record<string, unknown>, privateKeyPem: string): string {
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sigBuf = crypto.sign(
    null,
    Buffer.from(payloadB64, "utf8"),
    crypto.createPrivateKey(privateKeyPem),
  );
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

  it("resolve .atendeai-license.json na raiz do projeto mesmo dentro de .next/standalone", () => {
    const prevEnv = process.env.ATENDEAI_LICENSE_FILE;
    delete process.env.ATENDEAI_LICENSE_FILE;
    try {
      expect(getLicenseFilePath("/tmp/app-exemplo/.next/standalone")).toBe(
        "/tmp/app-exemplo/.atendeai-license.json",
      );

      process.env.ATENDEAI_LICENSE_FILE = "/tmp/custom-dir/lic.json";
      expect(getLicenseFilePath("/tmp/app-exemplo/.next/standalone")).toBe(
        "/tmp/custom-dir/lic.json",
      );
    } finally {
      if (prevEnv === undefined) {
        delete process.env.ATENDEAI_LICENSE_FILE;
      } else {
        process.env.ATENDEAI_LICENSE_FILE = prevEnv;
      }
    }
  });

  it("gera, lista, inspeciona e ativa chaves via CLI de terminal (gerar-licenca.mjs + ativar-licenca.mjs)", () => {
    const tmpRoot = mkdtempSync(join(os.tmpdir(), "atendeai-lic-cli-"));
    try {
      const vendorDir = join(tmpRoot, "vendor");
      const targetDir = join(tmpRoot, "target");
      mkdirSync(vendorDir, { recursive: true });
      mkdirSync(targetDir, { recursive: true });

      const { publicKey, privateKey } = createTestKeypair();
      const privPath = join(vendorDir, "license-private.pem");
      const pubPath = join(vendorDir, "license-public.pem");
      writeFileSync(privPath, privateKey, { mode: 0o600 });
      writeFileSync(pubPath, publicKey, { mode: 0o600 });

      const env = { ...process.env, ATENDEAI_VENDOR_DIR: vendorDir };
      const out = execFileSync(
        "node",
        [
          join(process.cwd(), "scripts/gerar-licenca.mjs"),
          "--maquina",
          "ATD-AAAA-1111-BBBB",
          "--cliente",
          "Empresa Exemplo",
          "--dias",
          "30",
          "--private-key",
          privPath,
          "--no-copy",
        ],
        { env, encoding: "utf8" },
      );

      const tokenMatch = out.match(/ATD1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
      expect(tokenMatch?.[0]).toBeTruthy();
      const token = tokenMatch?.[0] ?? "";

      const listOut = execFileSync(
        "node",
        [join(process.cwd(), "scripts/gerar-licenca.mjs"), "--listar"],
        { env, encoding: "utf8" },
      );
      expect(listOut).toContain("Empresa Exemplo");
      expect(listOut).toContain("ATD-AAAA-1111-BBBB");

      const inspectOut = execFileSync(
        "node",
        [
          join(process.cwd(), "scripts/gerar-licenca.mjs"),
          "--inspecionar",
          token,
          "--public-key",
          pubPath,
        ],
        { env, encoding: "utf8" },
      );
      expect(inspectOut).toContain("Autêntica (Ed25519)");
      expect(inspectOut).toContain("Empresa Exemplo");

      // Wrong machine must fail activation and not write license file
      let wrongFailed = false;
      try {
        execFileSync(
          "node",
          [
            join(process.cwd(), "scripts/ativar-licenca.mjs"),
            token,
            "--target-dir",
            targetDir,
            "--public-key",
            pubPath,
            "--machine-id",
            "ATD-9999-9999-9999",
          ],
          { encoding: "utf8", stdio: "pipe" },
        );
      } catch {
        wrongFailed = true;
      }
      expect(wrongFailed).toBe(true);
      expect(existsSync(join(targetDir, ".atendeai-license.json"))).toBe(false);

      // Correct machine activates cleanly
      const activateOut = execFileSync(
        "node",
        [
          join(process.cwd(), "scripts/ativar-licenca.mjs"),
          token,
          "--target-dir",
          targetDir,
          "--public-key",
          pubPath,
          "--machine-id",
          "ATD-AAAA-1111-BBBB",
        ],
        { encoding: "utf8" },
      );
      expect(activateOut).toContain("AtendeAI ativado com sucesso para Empresa Exemplo");
      expect(existsSync(join(targetDir, ".atendeai-license.json"))).toBe(true);
      const saved = JSON.parse(readFileSync(join(targetDir, ".atendeai-license.json"), "utf8"));
      expect(saved.key).toBe(token);
      expect(saved.licensee).toBe("Empresa Exemplo");
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
