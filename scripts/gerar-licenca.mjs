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

const MACHINE_ID_RE = /^(\*|ATD-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4})$/;

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq !== -1) {
        args[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const k = a.slice(2);
        const v = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : "true";
        args[k] = v;
        if (v !== "true") i += 1;
      }
    }
  }
  return args;
}

function getVendorDir() {
  const override = process.env.ATENDEAI_VENDOR_DIR?.trim();
  return override || path.join(os.homedir(), ".atendeai-vendor");
}

function ensureVendorDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
}

function readLedger(ledgerPath) {
  if (!fs.existsSync(ledgerPath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(ledgerPath, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function appendLedger(ledgerPath, entry) {
  ensureVendorDir(path.dirname(ledgerPath));
  const list = readLedger(ledgerPath);
  list.push(entry);
  fs.writeFileSync(ledgerPath, JSON.stringify(list, null, 2), { mode: 0o600 });
}

function verifyToken(rawToken, publicKeyPem) {
  const token = String(rawToken || "").trim();
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "ATD1") {
    return { ok: false, reason: "Formato inválido (a chave precisa começar com ATD1.)." };
  }
  const [, payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) {
    return { ok: false, reason: "Chave incompleta." };
  }
  try {
    const pub = crypto.createPublicKey(publicKeyPem);
    const sigOk = crypto.verify(
      null,
      Buffer.from(payloadB64, "utf8"),
      pub,
      Buffer.from(sigB64, "base64url"),
    );
    if (!sigOk) {
      return { ok: false, reason: "Assinatura criptográfica inválida ou chave adulterada." };
    }
    const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    const expired = Boolean(payload.expiresAt && Date.parse(payload.expiresAt) < Date.now());
    return { ok: true, payload, expired };
  } catch (err) {
    return {
      ok: false,
      reason: `Erro ao validar chave: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

function copyToClipboardIfInteractive(text, disableCopy) {
  if (disableCopy || !process.stdout.isTTY || process.platform !== "darwin") return false;
  try {
    execFileSync("pbcopy", [], { input: text, stdio: ["pipe", "ignore", "ignore"], timeout: 1500 });
    return true;
  } catch {
    return false;
  }
}

function issueLicense({
  machineId,
  licensee,
  days,
  privKeyPath,
  ledgerPath,
  skipLedger,
  installLocal,
  disableCopy,
}) {
  if (!MACHINE_ID_RE.test(machineId)) {
    throw new Error(
      `Código do computador inválido: "${machineId}". Use ATD-XXXX-XXXX-XXXX ou * (universal).`,
    );
  }
  if (!licensee) {
    throw new Error("Nome do cliente é obrigatório.");
  }
  if (!fs.existsSync(privKeyPath)) {
    throw new Error(`Chave privada do desenvolvedor não encontrada em: ${privKeyPath}`);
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

  if (!skipLedger) {
    appendLedger(ledgerPath, {
      issuedAt: payload.issuedAt,
      licensee,
      machineId,
      expiresAt,
      tokenPreview: `${token.slice(0, 24)}...`,
    });
  }

  if (installLocal) {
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

  const copied = copyToClipboardIfInteractive(token, disableCopy);

  console.log("\n==========================================================");
  console.log("  🔑 SENHA / CHAVE DE ATIVAÇÃO GERADA (AtendeAI)");
  console.log("==========================================================");
  console.log(`  Cliente:    ${licensee}`);
  console.log(`  Computador: ${machineId === "*" ? "* (Qualquer computador)" : machineId}`);
  console.log(`  Validade:   ${expiresAt ? expiresAt.slice(0, 10) : "Vitalícia"}`);
  if (copied) {
    console.log("  Área transf.: Chave copiada para o Cmd+V!");
  }
  console.log("\n  Chave bruta:\n");
  console.log(token);
  console.log("\n----------------------------------------------------------");
  console.log("  Mensagem pronta para enviar ao usuário (WhatsApp):");
  console.log("----------------------------------------------------------");
  console.log(
    `Olá ${licensee}! Aqui está sua chave de ativação do AtendeAI:\n\n${token}\n\nPara ativar:\n1) Acesse http://localhost:3000/ativar e cole a chave acima;\n   OU no terminal da pasta do projeto rode:\n   npm run ativar-licenca -- "${token}"`,
  );
  console.log("==========================================================\n");

  return token;
}

function printLedger(ledgerPath) {
  const entries = readLedger(ledgerPath);
  if (entries.length === 0) {
    console.log(`\nNenhuma chave registrada ainda em ${ledgerPath}.\n`);
    return;
  }
  console.log(`\n📜 Chaves emitidas (${entries.length}) — ${ledgerPath}`);
  console.log("----------------------------------------------------------");
  for (const [idx, item] of entries.entries()) {
    const validStr = item.expiresAt ? `até ${String(item.expiresAt).slice(0, 10)}` : "Vitalícia";
    const dateStr = String(item.issuedAt || "").slice(0, 19).replace("T", " ");
    console.log(
      `${idx + 1}. ${item.licensee} | Máquina: ${item.machineId} | ${validStr} | ${dateStr} | ${item.tokenPreview || ""}`,
    );
  }
  console.log("----------------------------------------------------------\n");
}

function inspectAndPrint(token, publicKeyPem) {
  const res = verifyToken(token, publicKeyPem);
  if (!res.ok) {
    console.error(`\n❌ Chave inválida: ${res.reason}\n`);
    return false;
  }
  const { payload, expired } = res;
  console.log("\n🔎 Inspeção de Chave AtendeAI");
  console.log("----------------------------------------------------------");
  console.log(`  Assinatura: ✅ Autêntica (Ed25519)`);
  console.log(`  Status:     ${expired ? "⏰ EXPIRADA" : "✅ VÁLIDA"}`);
  console.log(`  Cliente:    ${payload.licensee}`);
  console.log(
    `  Computador: ${payload.machineId === "*" ? "* (Qualquer computador)" : payload.machineId}`,
  );
  console.log(`  Emitida em: ${payload.issuedAt || "N/A"}`);
  console.log(
    `  Validade:   ${payload.expiresAt ? payload.expiresAt.slice(0, 10) : "Vitalícia"}`,
  );
  console.log("----------------------------------------------------------\n");
  return true;
}

async function runInteractiveMenu({ privKeyPath, publicKeyPem, ledgerPath, disableCopy }) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    while (true) {
      console.log("\n==========================================================");
      console.log("  🔐 AtendeAI — Gerenciador de Senhas de Uso (Licenças)");
      console.log("==========================================================");
      console.log("  [1] Gerar nova chave para cliente (máquina ou universal *)");
      console.log("  [2] Gerar chave de teste rápida (7 dias, qualquer computador *)");
      console.log("  [3] Listar chaves já emitidas");
      console.log("  [4] Verificar / inspecionar uma chave (ATD1...)");
      console.log("  [0] Sair\n");

      const opt = (await rl.question("Escolha uma opção: ")).trim();

      if (opt === "0" || opt.toLowerCase() === "sair") {
        break;
      }

      if (opt === "1") {
        const licensee = (await rl.question("Nome do cliente: ")).trim();
        if (!licensee) {
          console.log("⚠️ Informe o nome do cliente.");
          continue;
        }
        const rawMachine = (
          await rl.question("Código do computador (ex: ATD-XXXX-XXXX-XXXX ou * para qualquer): ")
        )
          .trim()
          .toUpperCase();
        const machineId = rawMachine || "*";
        const daysStr = (
          await rl.question("Validade em dias (ex: 30, 90, 365 — deixe vazio para Vitalícia): ")
        ).trim();
        const days = daysStr ? Number(daysStr) : null;
        try {
          issueLicense({
            machineId,
            licensee,
            days,
            privKeyPath,
            ledgerPath,
            skipLedger: false,
            installLocal: false,
            disableCopy,
          });
        } catch (err) {
          console.error(`❌ ${err instanceof Error ? err.message : String(err)}`);
        }
      } else if (opt === "2") {
        const nameInput = (await rl.question('Nome do avaliador (Enter para "Teste Rápido"): ')).trim();
        const licensee = nameInput || "Teste Rápido";
        try {
          issueLicense({
            machineId: "*",
            licensee,
            days: 7,
            privKeyPath,
            ledgerPath,
            skipLedger: false,
            installLocal: false,
            disableCopy,
          });
        } catch (err) {
          console.error(`❌ ${err instanceof Error ? err.message : String(err)}`);
        }
      } else if (opt === "3") {
        printLedger(ledgerPath);
      } else if (opt === "4") {
        const token = (await rl.question("Cole a chave ATD1...: ")).trim();
        if (token) inspectAndPrint(token, publicKeyPem);
      } else {
        console.log("Opção inválida.");
      }
    }
  } finally {
    rl.close();
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const vendorDir = getVendorDir();
  const privKeyPath = args["private-key"] || path.join(vendorDir, "license-private.pem");
  const ledgerPath = path.join(vendorDir, "issued-licenses.json");
  const publicKeyPem = args["public-key"]
    ? fs.readFileSync(args["public-key"], "utf8")
    : DEFAULT_PUBLIC_KEY_PEM;
  const disableCopy = args["no-copy"] === "true";

  if (args.ajuda === "true" || args.help === "true") {
    console.log(`
Uso interativo:
  ./gerar-senha.sh
  npm run gerar-senha

Uso direto por flags:
  npm run gerar-licenca -- --maquina ATD-XXXX-XXXX-XXXX --cliente "Nome" [--dias 365] [--instalar]
  npm run gerar-licenca -- --maquina "*" --cliente "Demo" --dias 7
  npm run gerar-licenca -- --listar
  npm run gerar-licenca -- --inspecionar "ATD1...."
`);
    return;
  }

  if (args.listar === "true") {
    printLedger(ledgerPath);
    return;
  }

  if (args.inspecionar) {
    const ok = inspectAndPrint(args.inspecionar, publicKeyPem);
    process.exit(ok ? 0 : 1);
  }

  const hasGenerationFlags = Boolean(args.maquina || args.machine || args.cliente || args.licensee);
  if (!hasGenerationFlags) {
    await runInteractiveMenu({ privKeyPath, publicKeyPem, ledgerPath, disableCopy });
    return;
  }

  const machineId = String(args.maquina || args.machine || "").trim().toUpperCase();
  const licensee = String(args.cliente || args.licensee || "").trim();
  const days = args.dias ? Number(args.dias) : null;

  if (!machineId || !licensee) {
    console.error(
      '\nUso: npm run gerar-licenca -- --maquina ATD-XXXX-XXXX-XXXX --cliente "Nome do Cliente" [--dias 365]\n',
    );
    process.exit(1);
  }

  try {
    issueLicense({
      machineId,
      licensee,
      days,
      privKeyPath,
      ledgerPath,
      skipLedger: args["no-ledger"] === "true",
      installLocal: args.instalar === "true",
      disableCopy,
    });
  } catch (err) {
    console.error(`❌ ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

await main();
