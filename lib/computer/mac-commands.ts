import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { systemPool } from "@/lib/automation/pg";
import { logError } from "@/lib/logger";
import { isLocalAgentKillSwitchActive } from "./executor";
import {
  buildSanitizedEnv,
  ensureWorkspaceDirectories,
  getWorkspaceRoot,
  isCommandAbsolutelyForbidden,
  resolveSafeReadOnlyDir,
  resolveSafeWorkspaceFilePath,
  truncateUtf8Bytes,
} from "./sandbox";

const execFileAsync = promisify(execFile);

export type CommandLevel = 1 | 2 | 3;

export type Level2DiagnosticKind =
  | "mac-top-processes"
  | "mac-network-ports"
  | "mac-battery-disk"
  | "docker-stats"
  | "docker-logs"
  | "git-diff-stat"
  | "list-folder";

export type LocalCommandApprovalRow = {
  id: string;
  organization_id: string;
  channel_id: string | null;
  agent_id: string | null;
  confirmation_code: string;
  command_summary: string;
  runner_kind: "level2_action" | "terminal_zsh" | "python_inline" | "open_app" | "docker_action";
  command_payload: Record<string, unknown>;
  working_dir: string;
  status: "pending" | "approved" | "executed" | "rejected" | "expired" | "failed";
  result_stdout: string | null;
  result_stderr: string | null;
  exit_code: number | null;
  expires_at: string;
  resolved_at: string | null;
  created_at: string;
};

export type SandboxFileParams = {
  mode: "ensaio" | "real";
  action: "list" | "read" | "write";
  area?: "workspace" | "downloads" | "documents" | "project";
  relativePath?: string;
  content?: string;
  allowLocalComputerTasks: boolean;
  commandLevel?: CommandLevel;
  workspaceRoot?: string;
};

export type SandboxFileOutcome =
  | { ok: true; simulated: true; oQueEuFaria: Record<string, unknown>; summary: string }
  | { ok: true; simulated: false; output: string }
  | { ok: false; error: string };

const SHELL_METACHAR_GUARD_MSG = "Caminho do arquivo inválido para leitura.";

function isSensitiveFilename(nameOrRel: string): boolean {
  const clean = nameOrRel.trim().replace(/\\/g, "/");
  const segments = clean.split("/").filter(Boolean);
  for (const seg of segments) {
    const lower = seg.toLowerCase();
    if (
      lower.startsWith(".env") ||
      lower === ".git" ||
      lower === "node_modules" ||
      lower === "auth_session" ||
      lower === "creds.json" ||
      lower === ".atendeai-license.json" ||
      lower === "id_rsa" ||
      lower === "id_ed25519" ||
      lower === ".npmrc" ||
      lower === ".netrc" ||
      lower === ".aws" ||
      lower === ".kube" ||
      lower === ".gnupg" ||
      lower === "cookies" ||
      lower === "login data" ||
      lower === "calendar.sqlitedb" ||
      lower.includes("keychain") ||
      lower.endsWith(".pem") ||
      lower.endsWith(".key") ||
      lower.endsWith(".p12") ||
      lower.endsWith(".pfx") ||
      lower.endsWith(".sqlite") ||
      lower.endsWith(".sqlite3") ||
      lower.endsWith(".db")
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Manages files strictly inside `~/AtendeAI-Workspace/` (read/write/list) or
 * read-only listing/reading in approved Mac folders (`downloads`, `documents`, `project`).
 */
export async function gerenciarArquivoSandbox(
  input: SandboxFileParams,
): Promise<SandboxFileOutcome> {
  if (isLocalAgentKillSwitchActive()) {
    return { ok: false, error: "Execução no Mac pausada por LOCAL_AGENT_ENABLED=false." };
  }
  if (!input.allowLocalComputerTasks) {
    return {
      ok: false,
      error: "Bloqueado: apenas o dono pode ler ou escrever arquivos no computador.",
    };
  }

  const level = input.commandLevel ?? 2;
  const area = input.area ?? "workspace";
  if (input.action === "write" && area !== "workspace") {
    return {
      ok: false,
      error:
        "Por segurança, agentes só podem criar ou editar arquivos dentro de ~/AtendeAI-Workspace/.",
    };
  }
  if (input.action === "write" && level < 2) {
    return {
      ok: false,
      error:
        "Esta janela está no Nível 1. Suba para o Nível 2 para criar/editar scripts na sandbox.",
    };
  }
  if (area !== "workspace" && level < 2) {
    return {
      ok: false,
      error: "Leitura de pastas como Downloads/Documents exige Nível 2 ou superior nesta janela.",
    };
  }

  const rootDir = input.workspaceRoot ?? getWorkspaceRoot();
  const rel = (input.relativePath || "").trim();

  if (input.action === "write") {
    const resolved = resolveSafeWorkspaceFilePath(rel, rootDir);
    if (!resolved.ok) return { ok: false, error: resolved.error };
    const body = input.content ?? "";
    if (Buffer.byteLength(body, "utf8") > 65_536) {
      return { ok: false, error: "Arquivo excede o limite de 64 KB para escrita por agente." };
    }

    if (input.mode === "ensaio") {
      return {
        ok: true,
        simulated: true,
        oQueEuFaria: { action: "write", path: resolved.relativePath, bytes: body.length },
        summary: `eu teria gravado o arquivo "${resolved.relativePath}" em ~/AtendeAI-Workspace/.`,
      };
    }

    await ensureWorkspaceDirectories(rootDir);
    await fsp.mkdir(path.dirname(/*turbopackIgnore: true*/ resolved.fullPath), { recursive: true });
    await fsp.writeFile(resolved.fullPath, body, "utf8");
    return {
      ok: true,
      simulated: false,
      output: `Arquivo "${resolved.relativePath}" salvo (${Buffer.byteLength(body, "utf8")} bytes) em ${rootDir}.`,
    };
  }

  if (input.action === "list") {
    const target = rel ? `${area}/${rel}` : area;
    const resolvedDir = resolveSafeReadOnlyDir(target, rootDir);
    if (!resolvedDir.ok) return { ok: false, error: resolvedDir.error };

    if (input.mode === "ensaio") {
      return {
        ok: true,
        simulated: true,
        oQueEuFaria: { action: "list", dir: resolvedDir.label, sub: rel || "." },
        summary: `eu teria listado os arquivos da pasta "${resolvedDir.label}".`,
      };
    }

    if (!fs.existsSync(resolvedDir.dirPath)) {
      return { ok: false, error: `Pasta não encontrada: ${resolvedDir.label}.` };
    }

    const baseDirInfo = resolveSafeReadOnlyDir(area, rootDir);
    if (baseDirInfo.ok && fs.existsSync(baseDirInfo.dirPath)) {
      const realBase = fs.realpathSync(/*turbopackIgnore: true*/ baseDirInfo.dirPath);
      const realListTarget = fs.realpathSync(/*turbopackIgnore: true*/ resolvedDir.dirPath);
      if (realListTarget !== realBase && !realListTarget.startsWith(realBase + path.sep)) {
        return {
          ok: false,
          error: "Symlink apontando para fora da pasta autorizada bloqueado por segurança.",
        };
      }
    }

    const entries = await fsp.readdir(/*turbopackIgnore: true*/ resolvedDir.dirPath, {
      withFileTypes: true,
    });
    const filtered = entries.filter((e) => !isSensitiveFilename(e.name) && e.name !== ".DS_Store");

    const enriched = await Promise.all(
      filtered.slice(0, 40).map(async (e) => {
        const st = await fsp
          .stat(path.join(/*turbopackIgnore: true*/ resolvedDir.dirPath, e.name))
          .catch(() => null);
        return {
          name: e.name,
          isDir: e.isDirectory(),
          size: st?.size ?? 0,
          mtimeMs: st?.mtimeMs ?? 0,
        };
      }),
    );

    enriched.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const lines = enriched.slice(0, 30).map((item) => {
      const kind = item.isDir ? "📁" : "📄";
      const sizeKb = item.isDir ? "" : ` (${Math.max(1, Math.round(item.size / 1024))} KB)`;
      return `${kind} ${item.name}${sizeKb}`;
    });

    return {
      ok: true,
      simulated: false,
      output:
        lines.length > 0
          ? `Arquivos em ${resolvedDir.label}${rel ? `/${rel}` : ""} (${filtered.length} no total):\n${lines.join("\n")}`
          : `Pasta ${resolvedDir.label}${rel ? `/${rel}` : ""} está vazia.`,
    };
  }

  if (input.action === "read" && isSensitiveFilename(rel)) {
    return {
      ok: false,
      error: "Acesso bloqueado a arquivo sensível de credenciais ou chave privada.",
    };
  }

  // Read file
  const resolved =
    area === "workspace"
      ? resolveSafeWorkspaceFilePath(rel, rootDir)
      : (() => {
          const dir = resolveSafeReadOnlyDir(area, rootDir);
          if (!dir.ok) return dir;
          if (!rel || rel.includes("..") || path.isAbsolute(rel) || isSensitiveFilename(rel)) {
            return { ok: false as const, error: SHELL_METACHAR_GUARD_MSG };
          }
          const fullPath = path.resolve(/*turbopackIgnore: true*/ dir.dirPath, rel);
          if (!fullPath.startsWith(dir.dirPath + path.sep)) {
            return { ok: false as const, error: "Arquivo fora da pasta autorizada." };
          }
          return { ok: true as const, fullPath, relativePath: `${area}/${rel}` };
        })();

  if (!resolved.ok) return { ok: false, error: resolved.error };

  if (input.mode === "ensaio") {
    return {
      ok: true,
      simulated: true,
      oQueEuFaria: { action: "read", path: resolved.relativePath },
      summary: `eu teria lido o arquivo "${resolved.relativePath}".`,
    };
  }

  if (!fs.existsSync(resolved.fullPath)) {
    return { ok: false, error: `Arquivo "${resolved.relativePath}" não encontrado.` };
  }

  // Enforce realpath containment for reads outside workspace to block symlink escapes.
  const baseCheck = resolveSafeReadOnlyDir(area, rootDir);
  if (baseCheck.ok && fs.existsSync(baseCheck.dirPath)) {
    const realBase = fs.realpathSync(/*turbopackIgnore: true*/ baseCheck.dirPath);
    const realFile = fs.realpathSync(/*turbopackIgnore: true*/ resolved.fullPath);
    if (realFile !== realBase && !realFile.startsWith(realBase + path.sep)) {
      return {
        ok: false,
        error: "Symlink apontando para fora da pasta autorizada bloqueado por segurança.",
      };
    }
    if (isSensitiveFilename(path.relative(realBase, realFile))) {
      return {
        ok: false,
        error: "Acesso bloqueado a arquivo sensível de credenciais ou chave privada.",
      };
    }
  }

  const st = await fsp.stat(/*turbopackIgnore: true*/ resolved.fullPath);
  if (!st.isFile() || st.size > 512 * 1024) {
    return { ok: false, error: "Arquivo inválido ou maior que 512 KB." };
  }
  const text = await fsp.readFile(/*turbopackIgnore: true*/ resolved.fullPath, "utf8");
  const trunc = truncateUtf8Bytes(text, 14_000);
  return {
    ok: true,
    simulated: false,
    output: `Conteúdo de ${resolved.relativePath}:\n\n${trunc.text}`,
  };
}

export async function isRemoteWhatsAppCommandsEnabled(organizationId: string): Promise<boolean> {
  try {
    const pool = systemPool();
    const res = await pool.query<{ remote_whatsapp_commands_enabled: boolean }>(
      `SELECT remote_whatsapp_commands_enabled
       FROM public.owner_personal_settings
       WHERE organization_id = $1
       LIMIT 1`,
      [organizationId],
    );
    return res.rows[0]?.remote_whatsapp_commands_enabled !== false;
  } catch {
    return true;
  }
}

export async function setRemoteWhatsAppCommandsEnabled(
  organizationId: string,
  enabled: boolean,
): Promise<void> {
  const pool = systemPool();
  await pool.query(
    `INSERT INTO public.owner_personal_settings (organization_id, remote_whatsapp_commands_enabled)
     VALUES ($1, $2)
     ON CONFLICT (organization_id) DO UPDATE SET
       remote_whatsapp_commands_enabled = EXCLUDED.remote_whatsapp_commands_enabled,
       updated_at = now()`,
    [organizationId, enabled],
  );
}

async function runLevel2Diagnostic(
  diag: Level2DiagnosticKind,
  param?: string,
  workspaceRoot = getWorkspaceRoot(),
): Promise<{ ok: boolean; output: string }> {
  const env = buildSanitizedEnv(workspaceRoot);
  try {
    switch (diag) {
      case "mac-top-processes": {
        const { stdout } = await execFileAsync("ps", ["-axo", "pid,pcpu,pmem,comm"], {
          shell: false,
          timeout: 8_000,
          env,
        });
        const top = stdout
          .trim()
          .split("\n")
          .slice(1)
          .map((line) => {
            const m = line.trim().match(/^(\d+)\s+([\d.]+)\s+([\d.]+)\s+(.+)$/);
            if (!m) return null;
            return {
              pid: m[1] ?? "",
              cpu: Number.parseFloat(m[2] ?? "0") || 0,
              mem: Number.parseFloat(m[3] ?? "0") || 0,
              cmd: path.basename(m[4] ?? ""),
            };
          })
          .filter((r): r is NonNullable<typeof r> => Boolean(r))
          .sort((a, b) => b.mem - a.mem || b.cpu - a.cpu)
          .slice(0, 12)
          .map(
            (r) =>
              `• PID ${r.pid} | RAM ${r.mem.toFixed(1)}% | CPU ${r.cpu.toFixed(1)}% — ${r.cmd}`,
          );
        return { ok: true, output: `Top processos no Mac:\n${top.join("\n")}` };
      }
      case "mac-network-ports": {
        const { stdout } = await execFileAsync("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN"], {
          shell: false,
          timeout: 8_000,
          env,
        });
        return { ok: true, output: stdout.trim().split("\n").slice(0, 25).join("\n") };
      }
      case "mac-battery-disk": {
        const [ver, batt, df] = await Promise.all([
          execFileAsync("sw_vers", [], { shell: false, timeout: 5_000, env }).catch(() => ({
            stdout: "",
          })),
          execFileAsync("pmset", ["-g", "batt"], { shell: false, timeout: 5_000, env }).catch(
            () => ({ stdout: "" }),
          ),
          execFileAsync("df", ["-h", "/"], { shell: false, timeout: 5_000, env }).catch(() => ({
            stdout: "",
          })),
        ]);
        return {
          ok: true,
          output: [ver.stdout.trim(), batt.stdout.trim(), df.stdout.trim()]
            .filter(Boolean)
            .join("\n\n"),
        };
      }
      case "docker-stats": {
        const { stdout } = await execFileAsync(
          "docker",
          ["stats", "--no-stream", "--format", "table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}"],
          { shell: false, timeout: 10_000, env },
        );
        return { ok: true, output: stdout.trim() };
      }
      case "docker-logs": {
        const container = (param || "").trim();
        if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(container)) {
          return {
            ok: false,
            output:
              "Informe o nome exato de um container válido (ex: supabase_db_Plataforma_Base).",
          };
        }
        const { stdout, stderr } = await execFileAsync(
          "docker",
          ["logs", "--tail", "40", container],
          { shell: false, timeout: 10_000, env },
        );
        return {
          ok: true,
          output: truncateUtf8Bytes((stdout || stderr || "(sem logs)").trim(), 8_000).text,
        };
      }
      case "git-diff-stat": {
        const [{ stdout: status }, { stdout: diff }] = await Promise.all([
          execFileAsync("git", ["status", "-sb"], {
            cwd: process.cwd(),
            shell: false,
            timeout: 8_000,
            env,
          }),
          execFileAsync("git", ["diff", "--stat"], {
            cwd: process.cwd(),
            shell: false,
            timeout: 8_000,
            env,
          }),
        ]);
        return { ok: true, output: `${status.trim()}\n${diff.trim()}`.trim() };
      }
      case "list-folder": {
        const res = await gerenciarArquivoSandbox({
          mode: "real",
          action: "list",
          area: "workspace",
          relativePath: param || "",
          allowLocalComputerTasks: true,
          commandLevel: 2,
          workspaceRoot,
        });
        return {
          ok: res.ok,
          output: res.ok && !res.simulated ? res.output : res.ok ? "" : res.error,
        };
      }
    }
  } catch (err) {
    return {
      ok: false,
      output: err instanceof Error ? err.message : "Erro ao executar diagnóstico no Mac.",
    };
  }
}

export type ExecuteMacCommandParams = {
  organizationId: string;
  channelId?: string | null;
  agentId?: string | null;
  commandLevel: CommandLevel;
  mode: "ensaio" | "real";
  allowLocalComputerTasks: boolean;
  actionKind: "diagnostic" | "terminal_zsh" | "python_inline" | "open_app" | "docker_action";
  diagnostic?: Level2DiagnosticKind;
  diagnosticArg?: string;
  command?: string;
  workingDirAlias?: "workspace" | "project";
  deps?: {
    workspaceRoot?: string;
    createApproval?: (
      row: Omit<
        LocalCommandApprovalRow,
        "id" | "created_at" | "resolved_at" | "result_stdout" | "result_stderr" | "exit_code"
      >,
    ) => Promise<LocalCommandApprovalRow>;
  };
};

export type ExecuteMacCommandOutcome =
  | { ok: true; simulated: true; oQueEuFaria: Record<string, unknown>; summary: string }
  | { ok: true; simulated: false; requiresApproval?: false; output: string }
  | {
      ok: true;
      simulated: false;
      requiresApproval: true;
      confirmationCode: string;
      approvalId: string;
      promptForUser: string;
    }
  | { ok: false; error: string };

export async function executarComandoMac(
  input: ExecuteMacCommandParams,
): Promise<ExecuteMacCommandOutcome> {
  if (isLocalAgentKillSwitchActive()) {
    return { ok: false, error: "Execução no Mac pausada por LOCAL_AGENT_ENABLED=false." };
  }
  if (!input.allowLocalComputerTasks) {
    return {
      ok: false,
      error: "Bloqueado por segurança: apenas o dono autorizado pode rodar comandos no Mac.",
    };
  }

  const rootDir = input.deps?.workspaceRoot ?? getWorkspaceRoot();

  // Path A: Level 2 read-only structured diagnostic
  if (input.actionKind === "diagnostic") {
    if (input.commandLevel < 2) {
      return {
        ok: false,
        error:
          "Este grupo está no Nível 1 (apenas receitas cadastradas). Suba para o Nível 2 ou 3 em WhatsApp → Janelas por Agente para usar diagnósticos livres.",
      };
    }
    const diag = input.diagnostic;
    if (!diag) {
      return { ok: false, error: "Informe qual diagnóstico Nível 2 executar." };
    }
    if (input.mode === "ensaio") {
      return {
        ok: true,
        simulated: true,
        oQueEuFaria: {
          actionKind: "diagnostic",
          diagnostic: diag,
          arg: input.diagnosticArg ?? null,
        },
        summary: `eu teria rodado o diagnóstico Nível 2 "${diag}" no Mac.`,
      };
    }
    const res = await runLevel2Diagnostic(diag, input.diagnosticArg, rootDir);
    if (!res.ok) return { ok: false, error: res.output };
    return { ok: true, simulated: false, requiresApproval: false, output: res.output };
  }

  // Path B: Level 3 controlled commands -> require 2FA confirmation!
  if (input.commandLevel < 3) {
    return {
      ok: false,
      error:
        "Comandos livres de terminal, abrir apps ou ações Docker exigem uma janela no Nível 3 (Terminal Controlado com confirmação 2FA). Você pode ativar o Nível 3 em WhatsApp → Janelas por Agente.",
    };
  }

  const rawCmd = (input.command || "").trim();
  const forbidden = isCommandAbsolutelyForbidden(rawCmd);
  if (forbidden.forbidden) {
    return { ok: false, error: `Comando bloqueado pela trava de segurança: ${forbidden.reason}` };
  }

  const workingDir =
    input.workingDirAlias === "project"
      ? process.cwd()
      : (await ensureWorkspaceDirectories(rootDir)).root;

  if (input.mode === "ensaio") {
    return {
      ok: true,
      simulated: true,
      oQueEuFaria: { actionKind: input.actionKind, command: rawCmd, workingDir },
      summary: `eu teria solicitado confirmação CONFIRMAR para executar: ${rawCmd}`,
    };
  }

  const code = String(crypto.randomInt(1000, 10000));
  const expiresAt = new Date(Date.now() + 120_000).toISOString();
  const runnerKind = input.actionKind;
  const payload: Record<string, unknown> = { command: rawCmd };

  const approval = input.deps?.createApproval
    ? await input.deps.createApproval({
        organization_id: input.organizationId,
        channel_id: input.channelId ?? null,
        agent_id: input.agentId ?? null,
        confirmation_code: code,
        command_summary: rawCmd.slice(0, 300),
        runner_kind: runnerKind,
        command_payload: payload,
        working_dir: workingDir,
        status: "pending",
        expires_at: expiresAt,
      })
    : await (async () => {
        const pool = systemPool();
        const ins = await pool.query<LocalCommandApprovalRow>(
          `INSERT INTO public.local_command_approvals (
             organization_id, channel_id, agent_id, confirmation_code, command_summary,
             runner_kind, command_payload, working_dir, status, expires_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, 'pending', $9)
           RETURNING *`,
          [
            input.organizationId,
            input.channelId ?? null,
            input.agentId ?? null,
            code,
            rawCmd.slice(0, 300),
            runnerKind,
            JSON.stringify(payload),
            workingDir,
            expiresAt,
          ],
        );
        const row = ins.rows[0];
        if (!row) throw new Error("Falha ao registrar pedido de confirmação 2FA.");
        return row;
      })();

  const promptForUser = [
    `🔐 *Confirmação necessária (Nível 3 — Terminal Controlado)*`,
    `• *Comando:* \`${rawCmd.slice(0, 220)}\``,
    `• *Pasta:* \`${workingDir}\``,
    "",
    `Responda *CONFIRMAR ${approval.confirmation_code}* em até 2 minutos para executar (ou */cancelar*).`,
  ].join("\n");

  return {
    ok: true,
    simulated: false,
    requiresApproval: true,
    confirmationCode: approval.confirmation_code,
    approvalId: approval.id,
    promptForUser,
  };
}

/**
 * Validates and executes a pending 2FA Level 3 approval atomically (single-use).
 */
export async function executarAprovacaoPendente(params: {
  organizationId: string;
  channelId?: string | null;
  confirmationCode?: string;
  approvalId?: string;
  deps?: {
    claimApproval?: () => Promise<LocalCommandApprovalRow | null>;
    finalizeApproval?: (
      id: string,
      patch: {
        status: "executed" | "failed";
        stdout: string;
        stderr: string;
        exitCode: number | null;
      },
    ) => Promise<void>;
    workspaceRoot?: string;
  };
}): Promise<{ ok: boolean; message: string; stdout?: string; stderr?: string }> {
  if (isLocalAgentKillSwitchActive()) {
    return {
      ok: false,
      message: "⏸️ Execução bloqueada: LOCAL_AGENT_ENABLED=false no servidor.",
    };
  }

  let approval: LocalCommandApprovalRow | null = null;
  const pool = params.deps?.claimApproval ? null : systemPool();

  if (params.deps?.claimApproval) {
    approval = await params.deps.claimApproval();
  } else if (pool) {
    // Expire stale pending rows first
    await pool.query(
      `UPDATE public.local_command_approvals
       SET status = 'expired', resolved_at = now()
       WHERE organization_id = $1 AND status = 'pending' AND expires_at <= now()`,
      [params.organizationId],
    );

    if (params.approvalId) {
      const upd = await pool.query<LocalCommandApprovalRow>(
        `UPDATE public.local_command_approvals
         SET status = 'approved', resolved_at = now()
         WHERE id = $1
           AND organization_id = $2
           AND status = 'pending'
           AND expires_at > now()
         RETURNING *`,
        [params.approvalId, params.organizationId],
      );
      approval = upd.rows[0] ?? null;
    } else if (params.confirmationCode) {
      const upd = await pool.query<LocalCommandApprovalRow>(
        `UPDATE public.local_command_approvals
         SET status = 'approved', resolved_at = now()
         WHERE id = (
           SELECT id FROM public.local_command_approvals
           WHERE organization_id = $1
             AND confirmation_code = $2
             AND status = 'pending'
             AND expires_at > now()
             AND ($3::uuid IS NULL OR channel_id = $3::uuid OR channel_id IS NULL)
           ORDER BY created_at DESC
           LIMIT 1
         )
         AND status = 'pending'
         RETURNING *`,
        [params.organizationId, params.confirmationCode, params.channelId ?? null],
      );
      approval = upd.rows[0] ?? null;
    }
  }

  if (!approval) {
    return {
      ok: false,
      message:
        "⚠️ Nenhum comando pendente encontrado com esse código (ele pode ter expirado em 2 minutos ou já ter sido usado).",
    };
  }

  const rawCmd = String(approval.command_payload?.command || approval.command_summary || "").trim();
  const forbidden = isCommandAbsolutelyForbidden(rawCmd);
  if (forbidden.forbidden) {
    return {
      ok: false,
      message: `🔒 Execução recusada pela trava de segurança: ${forbidden.reason}`,
    };
  }

  const rootDir = params.deps?.workspaceRoot ?? getWorkspaceRoot();
  const env = buildSanitizedEnv(rootDir);
  const startedAt = Date.now();
  let ok = false;
  let exitCode: number | null = 0;
  let stdout = "";
  let stderr = "";

  try {
    let bin = "/bin/zsh";
    let args = ["-lc", rawCmd];
    if (approval.runner_kind === "python_inline") {
      bin = "python3";
      args = ["-c", rawCmd];
    }
    const res = await execFileAsync(bin, args, {
      cwd: fs.existsSync(approval.working_dir) ? approval.working_dir : rootDir,
      env,
      shell: false,
      timeout: 60_000,
      maxBuffer: 128 * 1024,
    });
    ok = true;
    exitCode = 0;
    stdout = res.stdout ?? "";
    stderr = res.stderr ?? "";
  } catch (err) {
    const e = err as Error & { code?: number | string; stdout?: string; stderr?: string };
    ok = false;
    exitCode = typeof e.code === "number" ? e.code : 1;
    stdout = String(e.stdout ?? "");
    stderr = String(e.stderr || e.message || "Falha ao executar comando.");
  }

  const outTrunc = truncateUtf8Bytes(stdout.trim(), 12_000).text;
  const errTrunc = truncateUtf8Bytes(stderr.trim(), 4_000).text;
  const durationMs = Date.now() - startedAt;

  if (params.deps?.finalizeApproval) {
    await params.deps.finalizeApproval(approval.id, {
      status: ok ? "executed" : "failed",
      stdout: outTrunc,
      stderr: errTrunc,
      exitCode,
    });
  } else if (pool) {
    await Promise.all([
      pool.query(
        `UPDATE public.local_command_approvals
         SET status = $1, result_stdout = $2, result_stderr = $3, exit_code = $4, resolved_at = now()
         WHERE id = $5`,
        [ok ? "executed" : "failed", outTrunc || null, errTrunc || null, exitCode, approval.id],
      ),
      pool.query(
        `INSERT INTO public.local_task_runs (
           organization_id, recipe_slug, agent_id, triggered_by, mode, params,
           status, exit_code, stdout_excerpt, stderr_excerpt, duration_ms
         ) VALUES ($1, $2, $3, $4, 'real', $5::jsonb, $6, $7, $8, $9, $10)`,
        [
          approval.organization_id,
          `2fa:${approval.runner_kind}`,
          approval.agent_id,
          params.approvalId ? "panel" : "owner_whatsapp",
          JSON.stringify({ command: rawCmd, code: approval.confirmation_code }),
          ok ? "succeeded" : "failed",
          exitCode,
          outTrunc || null,
          errTrunc || null,
          durationMs,
        ],
      ),
    ]).catch((err) => logError("computer.approval.finalize", err));
  }

  const durStr = (durationMs / 1000).toFixed(1);
  if (!ok) {
    return {
      ok: false,
      stdout: outTrunc,
      stderr: errTrunc,
      message: `❌ *Comando falhou* (${durStr}s, código ${exitCode}):\n\`${rawCmd.slice(0, 140)}\`\n\n${errTrunc || outTrunc || "Sem detalhes."}`,
    };
  }

  return {
    ok: true,
    stdout: outTrunc,
    stderr: errTrunc,
    message: `✅ *Comando executado no Mac* (${durStr}s):\n\`${rawCmd.slice(0, 140)}\`\n\n${outTrunc || "(executado sem saída no terminal)"}`,
  };
}

export async function rejeitarAprovacoesPendentes(params: {
  organizationId: string;
  channelId?: string | null;
  approvalId?: string;
}): Promise<number> {
  const pool = systemPool();
  if (params.approvalId) {
    const res = await pool.query(
      `UPDATE public.local_command_approvals
       SET status = 'rejected', resolved_at = now()
       WHERE id = $1 AND organization_id = $2 AND status = 'pending'`,
      [params.approvalId, params.organizationId],
    );
    return res.rowCount ?? 0;
  }

  const res = await pool.query(
    `UPDATE public.local_command_approvals
     SET status = 'rejected', resolved_at = now()
     WHERE organization_id = $1
       AND status = 'pending'
       AND ($2::uuid IS NULL OR channel_id = $2::uuid)`,
    [params.organizationId, params.channelId ?? null],
  );
  return res.rowCount ?? 0;
}

export async function listarAprovacoesRecentes(
  organizationId: string,
  limit = 25,
): Promise<LocalCommandApprovalRow[]> {
  const pool = systemPool();
  await pool.query(
    `UPDATE public.local_command_approvals
     SET status = 'expired', resolved_at = now()
     WHERE organization_id = $1 AND status = 'pending' AND expires_at <= now()`,
    [organizationId],
  );
  const res = await pool.query<LocalCommandApprovalRow>(
    `SELECT * FROM public.local_command_approvals
     WHERE organization_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [organizationId, limit],
  );
  return res.rows;
}
