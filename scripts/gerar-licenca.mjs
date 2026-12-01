#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const v = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : "true";
      args[k] = v;
      if (v !== "true") i += 1;
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const machineId = String(args.maquina || args.machine || "").trim().toUpperCase();
const licensee = String(args.cliente || args.licensee || "").trim();
const days = args.dias ? Number(args.dias) : null;
const privKeyPath =
  args["private-key"] || path.join(os.homedir(), ".atendeai-vendor", "license-private.pem");

if (!machineId || !licensee) {
  console.error(
    "\nUso: npm run gerar-licenca -- --maquina ATD-XXXX-XXXX-XXXX --cliente \"Nome do Cliente\" [--dias 365]\n",
  );
  process.exit(1);
}

if (!fs.existsSync(privKeyPath)) {
  console.error(`❌ Chave privada do desenvolvedor não encontrada em: ${privKeyPath}`);
  process.exit(1);
}

const privateKeyPem = fs.readFileSync(privKeyPath, "utf8");
const privateKey = crypto.createPrivateKey(privateKeyPem);

const now = new Date();
const expiresAt =
  days && Number.isFinite(days) && days > 0
    ? new Date(now.getTime() + days * 86_400_000).toISOString()
    : null;

const payload = {
  v: 1,
  machineId,
  licensee,
  issuedAt: now.toISOString(),
  expiresAt,
};

const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
const sigBuf = crypto.sign(null, Buffer.from(payloadB64, "utf8"), privateKey);
const token = `ATD1.${payloadB64}.${sigBuf.toString("base64url")}`;

if (args.instalar === "true") {
  const outPath = path.join(process.cwd(), ".atendeai-license.json");
  fs.writeFileSync(
    outPath,
    JSON.stringify(
      {
        key: token,
        machineId,
        licensee,
        activatedAt: now.toISOString(),
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );
  console.log(`✅ Licença instalada diretamente em ${outPath}`);
}

console.log("\n==========================================================");
console.log("  🔑 CHAVE DE ATIVAÇÃO GERADA (AtendeAI)");
console.log("==========================================================");
console.log(`  Cliente:    ${licensee}`);
console.log(`  Computador: ${machineId}`);
console.log(`  Validade:   ${expiresAt ? expiresAt.slice(0, 10) : "Vitalícia"}`);
console.log("\n  Chave para enviar ao cliente:\n");
console.log(token);
console.log("\n==========================================================\n");
