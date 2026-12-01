#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAU276DHkWmObnhUfXwiuH/ZVRgvsVr3hhLg8E7fydV0k=
-----END PUBLIC KEY-----`;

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
      if (fs.existsSync(candidate)) {
        const id = fs.readFileSync(candidate, "utf8").trim();
        if (id) {
          parts.push(`linux:${id}`);
          break;
        }
      }
    }
  }
  if (parts.length === 0) {
    parts.push(`${os.platform()}|${os.arch()}|${os.hostname()}`);
  }
  const hash = crypto
    .createHash("sha256")
    .update(`atendeai-machine-v1:${parts.join("|")}`)
    .digest("hex")
    .slice(0, 12)
    .toUpperCase();
  return `ATD-${hash.slice(0, 4)}-${hash.slice(4, 8)}-${hash.slice(8, 12)}`;
}

const machineId = getMachineId();
const licPath = path.join(process.cwd(), ".atendeai-license.json");
let token = process.env.ATENDEAI_LICENSE_KEY?.trim() || "";
if (!token && fs.existsSync(licPath)) {
  try {
    const raw = JSON.parse(fs.readFileSync(licPath, "utf8"));
    token = String(raw.key || "").trim();
  } catch {}
}

let valid = false;
let info = "Instalação não ativada. Acesse http://localhost:3000/ativar para desbloquear.";

if (token) {
  const parts = token.split(".");
  if (parts.length === 3 && parts[0] === "ATD1") {
    try {
      const pub = crypto.createPublicKey(PUBLIC_KEY_PEM);
      const okSig = crypto.verify(
        null,
        Buffer.from(parts[1], "utf8"),
        pub,
        Buffer.from(parts[2], "base64url"),
      );
      if (okSig) {
        const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
        const matchMachine =
          payload.machineId === "*" || payload.machineId.toUpperCase() === machineId;
        const notExpired = !payload.expiresAt || Date.parse(payload.expiresAt) >= Date.now();
        if (matchMachine && notExpired) {
          valid = true;
          info = `Licenciada para ${payload.licensee}${payload.expiresAt ? ` (até ${payload.expiresAt.slice(0, 10)})` : " (Vitalícia)"}`;
        } else if (!matchMachine) {
          info = `Chave pertence a outro computador (${payload.machineId}).`;
        } else {
          info = "Chave expirada.";
        }
      }
    } catch {}
  }
}

console.log(`🔐 Licença AtendeAI [${machineId}]: ${valid ? "✅ ATIVA" : "🔒 BLOQUEADA"} — ${info}`);
