#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";

const DEFAULT_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAU276DHkWmObnhUfXwiuH/ZVRgvsVr3hhLg8E7fydV0k=
-----END PUBLIC KEY-----`;

function parseArgs(argv) {
  const args = {};
  let positional = "";
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const v = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : "true";
      args[k] = v;
      if (v !== "true") i += 1;
    } else if (!positional && !a.startsWith("-")) {
      positional = a;
    }
  }
  return { args, positional };
}

function getMachineId() {
  const parts = [];
  if (process.platform === "darwin") {
    try {
      const out = execFileSync("ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], {
        encoding: "utf8",
        timeout: 2000,
      });
      const match = out.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/);
      if (match?.[1]) parts.push(`mac:${match[1].trim()}`);
    } catch {}
  } else if (process.platform === "linux") {
    for (const candidate of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
      try {
        if (fs.existsSync(candidate)) {
          const id = fs.readFileSync(candidate, "utf8").trim();
          if (id) {
            parts.push(`linux:${id}`);
            break;
          }
        }
      } catch {}
    }
  } else if (process.platform === "win32") {
    try {
      const out = execFileSync(
        "reg",
        ["query", "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"],
        { encoding: "utf8", timeout: 2000 },
      );
      const match = out.match(/MachineGuid\s+REG_SZ\s+([^\r\n]+)/i);
      if (match?.[1]) parts.push(`win:${match[1].trim()}`);
    } catch {}
  }

  if (parts.length === 0) {
    const ifaces = os.networkInterfaces();
    const macs = [];
    for (const entries of Object.values(ifaces)) {
      for (const entry of entries ?? []) {
        if (!entry.internal && entry.mac && entry.mac !== "00:00:00:00:00:00") {
          macs.push(entry.mac.toLowerCase());
        }
      }
    }
    macs.sort();
    parts.push(`${os.platform()}|${os.arch()}|${os.hostname()}|${macs[0] || "nomac"}`);
  }

  const hash = crypto
    .createHash("sha256")
    .update(`atendeai-machine-v1:${parts.join("|")}`)
    .digest("hex")
    .slice(0, 12)
    .toUpperCase();
  return `ATD-${hash.slice(0, 4)}-${hash.slice(4, 8)}-${hash.slice(8, 12)}`;
}

async function main() {
  const { args, positional } = parseArgs(process.argv.slice(2));
  const machineId = (args["machine-id"] || getMachineId()).trim().toUpperCase();
  const targetDir = args["target-dir"] ? path.resolve(args["target-dir"]) : process.cwd();
  const publicKeyPem = args["public-key"]
    ? fs.readFileSync(args["public-key"], "utf8")
    : DEFAULT_PUBLIC_KEY_PEM;

  let token = String(args.chave || args.key || positional || "").trim();

  if (!token) {
    console.log(`\n🔐 Código deste computador: ${machineId}`);
    console.log("   (Envie esse código para o administrador gerar sua chave se precisar.)\n");
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      token = (await rl.question("Cole sua chave de ativação (ATD1...): ")).trim();
    } finally {
      rl.close();
    }
  }

  if (!token) {
    console.error("❌ Nenhuma chave informada.");
    process.exit(1);
  }

  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "ATD1" || !parts[1] || !parts[2]) {
    console.error("❌ Formato de chave inválido. A chave precisa começar com ATD1.");
    process.exit(1);
  }

  let payload;
  try {
    const pub = crypto.createPublicKey(publicKeyPem);
    const sigOk = crypto.verify(
      null,
      Buffer.from(parts[1], "utf8"),
      pub,
      Buffer.from(parts[2], "base64url"),
    );
    if (!sigOk) {
      console.error("❌ Assinatura criptográfica inválida ou chave adulterada.");
      process.exit(1);
    }
    payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    console.error("❌ Não foi possível validar a chave informada.");
    process.exit(1);
  }

  if (payload.v !== 1 || typeof payload.machineId !== "string" || !payload.licensee) {
    console.error("❌ Conteúdo da licença inválido.");
    process.exit(1);
  }

  if (payload.machineId !== "*" && payload.machineId.toUpperCase() !== machineId) {
    console.error(
      `❌ Esta chave pertence a outro computador (${payload.machineId}). O código deste computador é ${machineId}.`,
    );
    process.exit(1);
  }

  if (payload.expiresAt) {
    const expMs = Date.parse(payload.expiresAt);
    if (!Number.isFinite(expMs) || expMs < Date.now()) {
      console.error("❌ Esta licença expirou. Solicite uma nova chave ao administrador.");
      process.exit(1);
    }
  }

  const outPath = path.join(targetDir, ".atendeai-license.json");
  fs.writeFileSync(
    outPath,
    JSON.stringify(
      {
        key: token,
        machineId,
        licensee: payload.licensee,
        activatedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
    { mode: 0o600 },
  );

  const validade = payload.expiresAt ? payload.expiresAt.slice(0, 10) : "Vitalícia";
  console.log(`\n✅ AtendeAI ativado com sucesso para ${payload.licensee}!`);
  console.log(`   Computador: ${machineId}`);
  console.log(`   Validade:   ${validade}`);
  console.log(`   Salvo em:   ${outPath}\n`);
}

await main();
