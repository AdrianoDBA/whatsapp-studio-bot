import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const DEFAULT_WORKSPACE_DIRNAME = "AtendeAI-Workspace";

const FORBIDDEN_ENV_KEYS = new Set([
  "DATABASE_URL",
  "SUPABASE_DB_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "GEMINI_API_KEY",
  "RESEND_API_KEY",
  "SECRETS_ENCRYPTION_KEY",
  "WHATSAPP_WEBHOOK_SECRET",
  "WHATSAPP_VERIFY_TOKEN",
  "META_APP_SECRET",
  "APP_SECRET",
  "WHATSAPP_GATEWAY_SECRET",
  "ENCRYPTION_KEY",
  "BACKUP_PASSWORD",
  "DEFAULT_DASHBOARD_TOKEN",
  "SECRET_KEY",
  "WHATSAPP_TOKEN",
  "ATENDEAI_LICENSE_KEY",
  "LOCAL_AGENT_ENABLED",
]);

const FORBIDDEN_ENV_PREFIXES = [
  "SUPABASE_",
  "OPENAI_",
  "ANTHROPIC_",
  "GOOGLE_GENERATIVE",
  "GEMINI_",
  "RESEND_",
  "DATABASE_",
  "POSTGRES_",
  "PGPASSWORD",
  "SECRET",
  "ATENDEAI_",
  "WHATSAPP_",
];

const SHELL_METACHAR_RE = /[`$();|&<>]/;
const VALID_PARAM_KEY_RE = /^[a-zA-Z0-9_-]{1,32}$/;

export type ScriptRunnerKind = "python_script" | "node_script";

export function getWorkspaceRoot(): string {
  const configured = process.env.ATENDEAI_LOCAL_WORKSPACE?.trim();
  if (configured) {
    return path.resolve(
      /*turbopackIgnore: true*/ configured.replace(/^~(?=$|[\\/])/, os.homedir()),
    );
  }
  return path.join(/*turbopackIgnore: true*/ os.homedir(), DEFAULT_WORKSPACE_DIRNAME);
}

export function getWorkspaceSubdirs(rootDir = getWorkspaceRoot()) {
  return {
    root: rootDir,
    scripts: path.join(/*turbopackIgnore: true*/ rootDir, "scripts"),
    inboxDocs: path.join(/*turbopackIgnore: true*/ rootDir, "inbox-docs"),
    processedDocs: path.join(/*turbopackIgnore: true*/ rootDir, "processed-docs"),
    backups: path.join(/*turbopackIgnore: true*/ rootDir, "backups"),
    outputs: path.join(/*turbopackIgnore: true*/ rootDir, "outputs"),
  };
}

const SAMPLE_PYTHON_SCRIPT = `#!/usr/bin/env python3
"""Exemplo de script seguro para rodar pelo AtendeAI no seu Mac."""
import os
import platform
import sys
from datetime import datetime

def main():
    print(f"Relatório Python AtendeAI — {datetime.now().strftime('%d/%m/%Y %H:%M:%S')}")
    print(f"Sistema: {platform.system()} {platform.release()} ({platform.machine()})")
    print(f"Python: {sys.version.split()[0]}")
    print(f"Workspace: {os.environ.get('ATENDEAI_WORKSPACE', 'N/A')}")
    if len(sys.argv) > 1:
        print(f"Parâmetros recebidos: {' '.join(sys.argv[1:])}")

if __name__ == "__main__":
    main()
`;

const WORKSPACE_README = `AtendeAI — Pasta Isolada de Automação no Mac
==============================================

Pastas criadas automaticamente:
- scripts/        -> Coloque aqui seus scripts .py, .js ou .mjs autorizados.
- inbox-docs/     -> Jogue aqui PDFs/TXTs/MDs para o agente indexar na Base de Conhecimento.
- processed-docs/ -> Documentos já indexados são movidos para cá.
- backups/        -> Backups locais do PostgreSQL gerados pelo agente.
- outputs/        -> Relatórios ou arquivos gerados pelos seus scripts.

Por segurança, os agentes do AtendeAI só podem executar scripts salvos dentro de scripts/.
`;

export async function ensureWorkspaceDirectories(rootDir = getWorkspaceRoot()) {
  const dirs = getWorkspaceSubdirs(rootDir);
  await fsp.mkdir(dirs.root, { recursive: true });
  await fsp.mkdir(dirs.scripts, { recursive: true });
  await fsp.mkdir(dirs.inboxDocs, { recursive: true });
  await fsp.mkdir(dirs.processedDocs, { recursive: true });
  await fsp.mkdir(dirs.backups, { recursive: true });
  await fsp.mkdir(dirs.outputs, { recursive: true });

  const readmePath = path.join(/*turbopackIgnore: true*/ dirs.root, "README.txt");
  if (!fs.existsSync(readmePath)) {
    await fsp.writeFile(readmePath, WORKSPACE_README, "utf8");
  }

  const samplePath = path.join(/*turbopackIgnore: true*/ dirs.scripts, "exemplo_diagnostico.py");
  if (!fs.existsSync(samplePath)) {
    await fsp.writeFile(samplePath, SAMPLE_PYTHON_SCRIPT, "utf8");
  }

  return dirs;
}

export async function listAvailableScriptsInSandbox(
  rootDir = getWorkspaceRoot(),
): Promise<Array<{ filename: string; runner: ScriptRunnerKind; sizeBytes: number }>> {
  const { scripts } = getWorkspaceSubdirs(rootDir);
  if (!fs.existsSync(scripts)) return [];
  const entries = await fsp.readdir(scripts, { withFileTypes: true });
  const results: Array<{ filename: string; runner: ScriptRunnerKind; sizeBytes: number }> = [];

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (ext !== ".py" && ext !== ".js" && ext !== ".mjs") continue;
    const full = path.join(/*turbopackIgnore: true*/ scripts, entry.name);
    const stat = await fsp.stat(full).catch(() => null);
    results.push({
      filename: entry.name,
      runner: ext === ".py" ? "python_script" : "node_script",
      sizeBytes: stat?.size ?? 0,
    });
  }

  return results.sort((a, b) => a.filename.localeCompare(b.filename, "pt-BR"));
}

/**
 * Resolves a relative script path strictly inside `~/AtendeAI-Workspace/scripts/`,
 * blocking path traversal (`..`), absolute paths, wrong extensions, and symlink escapes.
 */
export function resolveSafeScriptPath(
  relativePath: string,
  runner: ScriptRunnerKind,
  rootDir = getWorkspaceRoot(),
): { ok: true; fullPath: string; relativePath: string } | { ok: false; error: string } {
  const cleaned = relativePath.trim();
  if (!cleaned || cleaned.includes("\0")) {
    return { ok: false, error: "Caminho do script inválido." };
  }
  if (
    path.isAbsolute(cleaned) ||
    cleaned.startsWith("~") ||
    /^[a-zA-Z]:/.test(cleaned) ||
    SHELL_METACHAR_RE.test(cleaned)
  ) {
    return {
      ok: false,
      error: "Informe apenas o nome relativo do script dentro da pasta scripts/.",
    };
  }

  const segments = cleaned.split(/[\\/]+/).filter(Boolean);
  if (segments.length === 0 || segments.some((seg) => seg === "." || seg === "..")) {
    return { ok: false, error: "Navegação entre pastas (..) não é permitida por segurança." };
  }

  const ext = path.extname(cleaned).toLowerCase();
  if (runner === "python_script" && ext !== ".py") {
    return { ok: false, error: "Scripts Python devem terminar com extensão .py." };
  }
  if (runner === "node_script" && ext !== ".js" && ext !== ".mjs") {
    return { ok: false, error: "Scripts Node.js devem terminar com extensão .js ou .mjs." };
  }

  const { scripts } = getWorkspaceSubdirs(rootDir);
  if (!fs.existsSync(scripts)) {
    return {
      ok: false,
      error: `A pasta de scripts (${scripts}) ainda não foi criada. Clique em "Preparar pasta de scripts".`,
    };
  }

  const candidate = path.resolve(/*turbopackIgnore: true*/ scripts, cleaned);
  if (!candidate.startsWith(scripts + path.sep)) {
    return { ok: false, error: "Script fora do diretório sandbox permitido." };
  }

  if (!fs.existsSync(candidate)) {
    return { ok: false, error: `Script "${cleaned}" não encontrado em ${scripts}.` };
  }

  const realScriptsDir = fs.realpathSync(/*turbopackIgnore: true*/ scripts);
  const realCandidate = fs.realpathSync(/*turbopackIgnore: true*/ candidate);
  if (!realCandidate.startsWith(realScriptsDir + path.sep)) {
    return { ok: false, error: "Symlink apontando para fora do sandbox bloqueado por segurança." };
  }

  const stat = fs.statSync(/*turbopackIgnore: true*/ realCandidate);
  if (!stat.isFile()) {
    return { ok: false, error: "O caminho informado não é um arquivo executável válido." };
  }

  return { ok: true, fullPath: realCandidate, relativePath: segments.join("/") };
}

/**
 * Converts validated parameters into safe CLI flag arguments (`--key=value`) for `execFile`.
 */
export function sanitizeScriptArgs(params?: Record<string, string | number | boolean>): string[] {
  if (!params || typeof params !== "object") return [];
  const args: string[] = [];

  for (const [key, rawVal] of Object.entries(params)) {
    if (args.length >= 15) break;
    if (!VALID_PARAM_KEY_RE.test(key)) continue;
    const valStr = String(rawVal ?? "")
      .replace(/[\r\n\0]/g, " ")
      .trim()
      .slice(0, 500);
    args.push(`--${key}=${valStr}`);
  }

  return args;
}

/**
 * Builds a minimal child-process environment without leaking database credentials or AI API keys.
 */
export function buildSanitizedEnv(rootDir = getWorkspaceRoot()): NodeJS.ProcessEnv {
  const safeEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!v) continue;
    if (FORBIDDEN_ENV_KEYS.has(k)) continue;
    if (FORBIDDEN_ENV_PREFIXES.some((prefix) => k.startsWith(prefix))) continue;
    if (
      k === "PATH" ||
      k === "HOME" ||
      k === "USER" ||
      k === "LANG" ||
      k === "LC_ALL" ||
      k === "TZ" ||
      k === "TMPDIR" ||
      k === "SHELL"
    ) {
      safeEnv[k] = v;
    }
  }
  safeEnv.PYTHONUNBUFFERED = "1";
  safeEnv.ATENDEAI_WORKSPACE = rootDir;
  return safeEnv as NodeJS.ProcessEnv;
}

export function truncateUtf8Bytes(
  text: string,
  maxBytes: number,
): { text: string; truncated: boolean } {
  const buf = Buffer.from(text, "utf8");
  if (buf.byteLength <= maxBytes) {
    return { text, truncated: false };
  }
  const sliced = buf
    .subarray(0, maxBytes)
    .toString("utf8")
    .replace(/\uFFFD+$/g, "");
  return {
    text: `${sliced}\n… (saída truncada em ${maxBytes} bytes)`,
    truncated: true,
  };
}

/**
 * Restricts IoT / bench HTTP probes exclusively to localhost or private LAN ranges.
 */
export function validateLanProbeUrl(
  rawUrl: string,
): { ok: true; url: string } | { ok: false; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: "URL da bancada/sensor inválida." };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "Apenas http:// ou https:// são permitidos na sondagem IoT." };
  }

  const host = parsed.hostname.toLowerCase();
  const isLocalHost = host === "localhost" || host === "127.0.0.1" || host === "::1";
  const isDotLocal = host.endsWith(".local") && !host.startsWith(".");
  const is192 = /^192\.168\.\d{1,3}\.\d{1,3}$/.test(host);
  const is10 = /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
  const is172 = /^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(host);

  if (!isLocalHost && !isDotLocal && !is192 && !is10 && !is172) {
    return {
      ok: false,
      error:
        "Por segurança, a sondagem IoT aceita apenas endereços locais ou da rede LAN (localhost, 192.168.x.x, 10.x.x.x, 172.16-31.x.x ou *.local).",
    };
  }

  return { ok: true, url: parsed.toString() };
}

const ABSOLUTE_FORBIDDEN_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern: /(^|[\s;|&])sudo(\s|$)/i,
    reason: "Uso de 'sudo' / escalonamento de privilégio é bloqueado.",
  },
  { pattern: /(^|[\s;|&])(su|doas)\s+/i, reason: "Troca de usuário (su/doas) é bloqueada." },
  {
    pattern: /\b(shutdown|reboot|halt|poweroff)\b/i,
    reason: "Comandos de desligamento/reinicialização do Mac são bloqueados.",
  },
  {
    pattern: /\b(mkfs|fdisk|diskutil\s+erase|newfs)\b/i,
    reason: "Formatação/apagamento de disco é bloqueado.",
  },
  {
    pattern: /\bdd\s+[^#\n]*of=\/dev\//i,
    reason: "Escrita direta em dispositivos (/dev/*) é bloqueada.",
  },
  {
    pattern:
      /rm\s+-[a-zA-Z]*[rf][a-zA-Z]*\s+(\/|~\/?\s*$|\/Users|\/System|\/etc|\/usr|\/var|\$HOME)/i,
    reason: "Remoção recursiva em diretórios críticos é bloqueada.",
  },
  { pattern: /:\(\)\s*\{/, reason: "Fork bomb bloqueada." },
  {
    pattern: /\bchmod\s+(-R\s+)?777\s+\//i,
    reason: "Alteração global de permissões na raiz é bloqueada.",
  },
  {
    pattern: /(curl|wget)\b[^|\n]*\|\s*(sh|bash|zsh)\b/i,
    reason: "Execução remota via pipe para shell é bloqueada.",
  },
  {
    pattern:
      /((^|[\s/~])\.ssh(\/|[\s;|&]|$)|id_rsa|id_ed25519|known_hosts|\.env(\.local|\.production)?\b)/i,
    reason: "Acesso a chaves SSH e arquivos .env é bloqueado.",
  },
  {
    pattern: /\bsecurity\s+find-(generic|internet)-password\b/i,
    reason: "Acesso ao Keychain de senhas é bloqueado.",
  },
  {
    pattern:
      /\b(DATABASE_URL|SUPABASE_SERVICE_ROLE_KEY|OPENAI_API_KEY|SECRETS_ENCRYPTION_KEY|PGPASSWORD)\b/,
    reason: "Leitura/exposição de variáveis secretas é bloqueada.",
  },
];

/**
 * Hard security denylist applied EVEN in Level 3 with 2FA confirmation.
 */
export function isCommandAbsolutelyForbidden(
  rawCommand: string,
): { forbidden: false } | { forbidden: true; reason: string } {
  const cmd = rawCommand.trim();
  if (!cmd || cmd.includes("\0")) {
    return { forbidden: true, reason: "Comando vazio ou inválido." };
  }
  for (const rule of ABSOLUTE_FORBIDDEN_PATTERNS) {
    if (rule.pattern.test(cmd)) {
      return { forbidden: true, reason: rule.reason };
    }
  }
  return { forbidden: false };
}

/**
 * Resolves a file path strictly inside `~/AtendeAI-Workspace/` for Level 2 read/write
 * (allowing scripts/, outputs/, inbox-docs/, etc. while blocking .env files and symlinks out).
 */
export function resolveSafeWorkspaceFilePath(
  relativePath: string,
  rootDir = getWorkspaceRoot(),
): { ok: true; fullPath: string; relativePath: string } | { ok: false; error: string } {
  const cleaned = relativePath.trim();
  if (!cleaned || cleaned.includes("\0")) {
    return { ok: false, error: "Caminho do arquivo inválido." };
  }
  if (path.isAbsolute(cleaned) || cleaned.startsWith("~") || /^[a-zA-Z]:/.test(cleaned)) {
    return {
      ok: false,
      error: "Informe um caminho relativo dentro da pasta ~/AtendeAI-Workspace/.",
    };
  }
  const segments = cleaned.split(/[\\/]+/).filter(Boolean);
  if (segments.length === 0 || segments.some((s) => s === "." || s === "..")) {
    return { ok: false, error: "Navegação '..' não é permitida." };
  }
  const baseName = segments[segments.length - 1]?.toLowerCase() ?? "";
  if (baseName.startsWith(".env") || baseName.includes("secret")) {
    return { ok: false, error: "Arquivos .env ou credenciais são protegidos por segurança." };
  }

  const normalizedRoot = path.resolve(/*turbopackIgnore: true*/ rootDir);
  const candidate = path.resolve(/*turbopackIgnore: true*/ normalizedRoot, cleaned);
  if (!candidate.startsWith(normalizedRoot + path.sep)) {
    return { ok: false, error: "Caminho fora da pasta sandbox permitida." };
  }

  if (
    fs.existsSync(/*turbopackIgnore: true*/ normalizedRoot) &&
    fs.existsSync(/*turbopackIgnore: true*/ candidate)
  ) {
    const realRoot = fs.realpathSync(/*turbopackIgnore: true*/ normalizedRoot);
    const realCandidate = fs.realpathSync(/*turbopackIgnore: true*/ candidate);
    if (realCandidate !== realRoot && !realCandidate.startsWith(realRoot + path.sep)) {
      return { ok: false, error: "Symlink para fora da sandbox bloqueado." };
    }
  }

  return { ok: true, fullPath: candidate, relativePath: segments.join("/") };
}

export type ReadOnlyDirAlias = "workspace" | "downloads" | "documents" | "project";

/**
 * Resolves a safe read-only folder inside approved areas (workspace, Downloads, Documents, project).
 */
export function resolveSafeReadOnlyDir(
  target: string,
  rootDir = getWorkspaceRoot(),
): { ok: true; dirPath: string; label: string } | { ok: false; error: string } {
  const cleaned = target.trim().toLowerCase();
  const home = os.homedir();
  const baseMap: Record<ReadOnlyDirAlias, { base: string; label: string }> = {
    workspace: {
      base: path.resolve(/*turbopackIgnore: true*/ rootDir),
      label: "AtendeAI-Workspace",
    },
    downloads: { base: path.join(/*turbopackIgnore: true*/ home, "Downloads"), label: "Downloads" },
    documents: { base: path.join(/*turbopackIgnore: true*/ home, "Documents"), label: "Documents" },
    project: {
      base: path.join(/*turbopackIgnore: true*/ process.cwd(), "."),
      label: "Projeto AtendeAI",
    },
  };

  // Match either pure alias ("downloads") or alias + subfolder ("downloads/pdfs")
  const [aliasRaw, ...rest] = target
    .trim()
    .split(/[\\/]+/)
    .filter(Boolean);
  const aliasKey = (aliasRaw || "workspace").toLowerCase() as ReadOnlyDirAlias;
  const entry = baseMap[aliasKey] ?? (cleaned === "" ? baseMap.workspace : undefined);
  if (!entry) {
    return {
      ok: false,
      error: "Pasta não permitida. Use 'workspace', 'downloads', 'documents' ou 'project'.",
    };
  }

  if (rest.some((seg) => seg === "." || seg === ".." || seg.startsWith(".env") || seg === ".ssh")) {
    return { ok: false, error: "Subpasta bloqueada por segurança." };
  }

  const candidate =
    rest.length > 0 ? path.resolve(/*turbopackIgnore: true*/ entry.base, ...rest) : entry.base;
  if (candidate !== entry.base && !candidate.startsWith(entry.base + path.sep)) {
    return { ok: false, error: "Tentativa de sair da pasta autorizada bloqueada." };
  }

  return { ok: true, dirPath: candidate, label: entry.label };
}
