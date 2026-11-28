#!/usr/bin/env node
/**
 * Assistente interativo para configurar envio real de e-mails de autenticação
 * (confirmação de conta e recuperação de senha) no Supabase local via Gmail (Senha de App)
 * ou Resend, atualizando supabase/config.toml e .env.local com segurança.
 */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

const ROOT = process.cwd();
const CONFIG_TOML = path.join(ROOT, "supabase", "config.toml");
const ENV_LOCAL = path.join(ROOT, ".env.local");

function upsertEnvVar(content, key, value) {
  const escaped = value.replace(/\r?\n/g, "");
  const line = `${key}="${escaped}"`;
  const re = new RegExp(`^${key}=.*$`, "m");
  if (re.test(content)) return content.replace(re, line);
  return `${content.trimEnd()}\n${line}\n`;
}

async function main() {
  if (!fs.existsSync(CONFIG_TOML)) {
    console.error("Arquivo supabase/config.toml não encontrado.");
    process.exit(1);
  }

  const rl = readline.createInterface({ input, output });
  try {
    console.log("\n=== Configurador de E-mail Real (Supabase Auth SMTP) ===\n");
    console.log("1) Gmail (grátis usando Senha de App Google)");
    console.log("2) Resend (smtp.resend.com)");
    const choice = (await rl.question("\nEscolha o provedor [1/2]: ")).trim();

    let host = "smtp.gmail.com";
    let port = 465;
    let user = "";
    let senderEmail = "";
    let senderName = "AtendeAI";

    if (choice === "2") {
      host = "smtp.resend.com";
      port = 465;
      user = "resend";
      senderEmail = (await rl.question("Email remetente verificado na Resend: ")).trim();
      senderName = (await rl.question("Nome do remetente [AtendeAI]: ")).trim() || "AtendeAI";
    } else {
      user = (await rl.question("Seu email Gmail (ex: seuemail@gmail.com): ")).trim();
      senderEmail = user;
      senderName = (await rl.question("Nome do remetente [AtendeAI]: ")).trim() || "AtendeAI";
    }

    const pass = (
      await rl.question(
        choice === "2"
          ? "Chave API da Resend (re_...): "
          : "Senha de App de 16 dígitos do Google (sem espaços): ",
      )
    ).trim();

    const confirmSignup = (
      await rl.question("Exigir confirmação de email ao criar conta nova? [s/N]: ")
    )
      .trim()
      .toLowerCase();

    if (!user || !pass || !senderEmail) {
      console.error("Dados incompletos. Nenhuma alteração aplicada.");
      process.exit(1);
    }

    // Salva senha fora do git, em .env.local
    const existingEnv = fs.existsSync(ENV_LOCAL) ? fs.readFileSync(ENV_LOCAL, "utf8") : "";
    const nextEnv = upsertEnvVar(existingEnv, "SUPABASE_SMTP_PASS", pass);
    fs.writeFileSync(ENV_LOCAL, nextEnv, "utf8");

    // Atualiza supabase/config.toml
    let toml = fs.readFileSync(CONFIG_TOML, "utf8");
    toml = toml.replace(
      /^enable_confirmations = (true|false)/m,
      `enable_confirmations = ${confirmSignup === "s" ? "true" : "false"}`,
    );

    const smtpBlock = [
      "[auth.email.smtp]",
      "enabled = true",
      `host = "${host}"`,
      `port = ${port}`,
      `user = "${user}"`,
      'pass = "env(SUPABASE_SMTP_PASS)"',
      `admin_email = "${senderEmail}"`,
      `sender_name = "${senderName}"`,
    ].join("\n");

    const commentedOrActiveSmtp =
      /(?:#\s*)?\[auth\.email\.smtp\][\s\S]*?(?=\n\s*\n|#\s*Uncomment to customize email template)/;
    if (commentedOrActiveSmtp.test(toml)) {
      toml = toml.replace(commentedOrActiveSmtp, `${smtpBlock}\n`);
    } else {
      toml = `${toml.trimEnd()}\n\n${smtpBlock}\n`;
    }

    fs.writeFileSync(CONFIG_TOML, toml, "utf8");

    console.log("\n✅ SMTP configurado com sucesso!");
    console.log("   • Senha salva com segurança em .env.local (SUPABASE_SMTP_PASS)");
    console.log("   • supabase/config.toml atualizado ([auth.email.smtp])");
    console.log("\nPara aplicar no Supabase local agora, rode:");
    console.log("   npx supabase stop && npx supabase start\n");
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
