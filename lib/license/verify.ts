import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getMachineId } from "./machine-id";
import { LICENSE_PUBLIC_KEY_PEM } from "./public-key";

export type LicensePayload = {
  v: 1;
  machineId: string;
  licensee: string;
  issuedAt: string;
  expiresAt: string | null;
};

export type LicenseCheckResult =
  | {
      valid: true;
      machineId: string;
      licensee: string;
      issuedAt: string;
      expiresAt: string | null;
      source: "file" | "env";
    }
  | {
      valid: false;
      machineId: string;
      reason: string;
    };

export function getLicenseFilePath(cwd: string = process.cwd()): string {
  const envPath = process.env.ATENDEAI_LICENSE_FILE?.trim();
  if (envPath) return path.resolve(/*turbopackIgnore: true*/ envPath);

  const normalizedCwd = path.resolve(/*turbopackIgnore: true*/ cwd);
  const standaloneSuffix = path.join(".next", "standalone");
  if (normalizedCwd.endsWith(standaloneSuffix)) {
    return path.resolve(
      /*turbopackIgnore: true*/ normalizedCwd,
      "..",
      "..",
      ".atendeai-license.json",
    );
  }

  const direct = path.join(normalizedCwd, ".atendeai-license.json");
  if (fs.existsSync(/*turbopackIgnore: true*/ direct)) return direct;

  const parentTwo = path.resolve(
    /*turbopackIgnore: true*/ normalizedCwd,
    "..",
    "..",
    ".atendeai-license.json",
  );
  if (fs.existsSync(/*turbopackIgnore: true*/ parentTwo)) return parentTwo;

  return direct;
}

/**
 * Verifies an Ed25519-signed license token (`ATD1.<payloadB64Url>.<sigB64Url>`)
 * against the expected public key and machine fingerprint.
 */
export function verifyLicenseKey(
  rawToken: string,
  options?: {
    expectedMachineId?: string;
    publicKeyPem?: string;
    now?: Date;
  },
): { ok: true; payload: LicensePayload } | { ok: false; reason: string } {
  const token = rawToken.trim();
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "ATD1") {
    return {
      ok: false,
      reason: "Formato de chave inválido. A chave deve começar com ATD1.",
    };
  }

  const [, payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) {
    return { ok: false, reason: "Chave incompleta." };
  }

  let signatureOk = false;
  try {
    const publicKey = crypto.createPublicKey(options?.publicKeyPem ?? LICENSE_PUBLIC_KEY_PEM);
    const sigBuf = Buffer.from(sigB64, "base64url");
    signatureOk = crypto.verify(null, Buffer.from(payloadB64, "utf8"), publicKey, sigBuf);
  } catch {
    return { ok: false, reason: "Assinatura criptográfica inválida." };
  }

  if (!signatureOk) {
    return { ok: false, reason: "Chave não autorizada ou adulterada." };
  }

  let parsed: LicensePayload;
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as LicensePayload;
  } catch {
    return { ok: false, reason: "Conteúdo da licença corrompido." };
  }

  if (
    parsed.v !== 1 ||
    typeof parsed.machineId !== "string" ||
    typeof parsed.licensee !== "string" ||
    !parsed.licensee.trim()
  ) {
    return { ok: false, reason: "Metadados da licença inválidos." };
  }

  const expectedMachine = options?.expectedMachineId ?? getMachineId();
  if (
    parsed.machineId !== "*" &&
    parsed.machineId.toUpperCase() !== expectedMachine.toUpperCase()
  ) {
    return {
      ok: false,
      reason: `Esta chave pertence a outro computador (${parsed.machineId}). O código deste computador é ${expectedMachine}.`,
    };
  }

  if (parsed.expiresAt) {
    const expMs = Date.parse(parsed.expiresAt);
    const nowMs = (options?.now ?? new Date()).getTime();
    if (!Number.isFinite(expMs) || expMs < nowMs) {
      return {
        ok: false,
        reason: "Esta licença expirou. Solicite uma renovação ao desenvolvedor.",
      };
    }
  }

  return { ok: true, payload: parsed };
}

export function getLicenseStatus(): LicenseCheckResult {
  const machineId = getMachineId();
  const envKey = process.env.ATENDEAI_LICENSE_KEY?.trim();

  if (envKey) {
    const res = verifyLicenseKey(envKey, { expectedMachineId: machineId });
    if (res.ok) {
      return {
        valid: true,
        machineId,
        licensee: res.payload.licensee,
        issuedAt: res.payload.issuedAt,
        expiresAt: res.payload.expiresAt,
        source: "env",
      };
    }
    return { valid: false, machineId, reason: res.reason };
  }

  const filePath = getLicenseFilePath();
  if (!fs.existsSync(/*turbopackIgnore: true*/ filePath)) {
    return {
      valid: false,
      machineId,
      reason: "Instalação ainda não ativada neste computador.",
    };
  }

  try {
    const raw = JSON.parse(fs.readFileSync(/*turbopackIgnore: true*/ filePath, "utf8")) as {
      key?: string;
    };
    const token = String(raw.key ?? "").trim();
    if (!token) {
      return { valid: false, machineId, reason: "Arquivo de licença vazio." };
    }
    const res = verifyLicenseKey(token, { expectedMachineId: machineId });
    if (!res.ok) {
      return { valid: false, machineId, reason: res.reason };
    }
    return {
      valid: true,
      machineId,
      licensee: res.payload.licensee,
      issuedAt: res.payload.issuedAt,
      expiresAt: res.payload.expiresAt,
      source: "file",
    };
  } catch {
    return {
      valid: false,
      machineId,
      reason: "Não foi possível ler o arquivo de licença local.",
    };
  }
}

export function saveLicenseKey(token: string): LicenseCheckResult {
  const machineId = getMachineId();
  const res = verifyLicenseKey(token, { expectedMachineId: machineId });
  if (!res.ok) {
    return { valid: false, machineId, reason: res.reason };
  }

  const filePath = getLicenseFilePath();
  fs.writeFileSync(
    filePath,
    JSON.stringify(
      {
        key: token.trim(),
        machineId,
        licensee: res.payload.licensee,
        activatedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );

  return {
    valid: true,
    machineId,
    licensee: res.payload.licensee,
    issuedAt: res.payload.issuedAt,
    expiresAt: res.payload.expiresAt,
    source: "file",
  };
}
