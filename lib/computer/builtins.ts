import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { createImpersonatedClient } from "@/lib/automation/impersonate";
import { systemPool } from "@/lib/automation/pg";
import { extrairTexto } from "@/lib/knowledge/extract";
import { processarDocumento } from "@/lib/knowledge/ingest";
import type { SniffedMime } from "@/lib/knowledge/mime";
import { logError } from "@/lib/logger";
import {
  buildSanitizedEnv,
  ensureWorkspaceDirectories,
  getWorkspaceRoot,
  getWorkspaceSubdirs,
  validateLanProbeUrl,
} from "./sandbox";

const execFileAsync = promisify(execFile);

export type RecipeCategory =
  | "sysops"
  | "data_engineering"
  | "ai_ml_rag"
  | "mechatronics_iot"
  | "backup_files";

export type RiskLevel = "read_only" | "workspace_write" | "service_control";

export type BuiltinId =
  | "mac-health-check"
  | "mac-processes-top"
  | "mac-network-ports"
  | "mac-battery-disk"
  | "docker-status"
  | "atendeai-logs-tail"
  | "sync-inbox-pdfs"
  | "backup-postgres-local"
  | "git-workspace-status"
  | "iot-local-http-probe";

export type RecommendedRecipeTemplate = {
  slug: BuiltinId;
  name: string;
  description: string;
  category: RecipeCategory;
  risk_level: RiskLevel;
  runner: "builtin";
  command_spec: Record<string, unknown>;
  timeout_ms: number;
  max_output_bytes: number;
  default_channel_code: string;
};

export const RECOMMENDED_RECIPES: readonly RecommendedRecipeTemplate[] = [
  {
    slug: "mac-health-check",
    name: "Saúde do Mac & Serviços",
    description:
      "Verifica uso de CPU, memória RAM, disco disponível e se o servidor Next.js (:3000) e o Gateway WhatsApp (:5006) estão respondendo.",
    category: "sysops",
    risk_level: "read_only",
    runner: "builtin",
    command_spec: { builtinId: "mac-health-check" },
    timeout_ms: 15_000,
    max_output_bytes: 16_384,
    default_channel_code: "MAC-OPS",
  },
  {
    slug: "docker-status",
    name: "Status dos Containers Docker",
    description:
      "Lista todos os containers em execução (Supabase Postgres, Studio, Vector, etc.) com uptime e status de saúde.",
    category: "sysops",
    risk_level: "read_only",
    runner: "builtin",
    command_spec: { builtinId: "docker-status" },
    timeout_ms: 15_000,
    max_output_bytes: 16_384,
    default_channel_code: "MAC-OPS",
  },
  {
    slug: "atendeai-logs-tail",
    name: "Últimos Erros nos Logs do AtendeAI",
    description:
      "Lê as últimas linhas dos logs locais (/tmp/atendeai-next.log, gateway e worker) destacando falhas recentes.",
    category: "sysops",
    risk_level: "read_only",
    runner: "builtin",
    command_spec: { builtinId: "atendeai-logs-tail", lines: 30, onlyErrors: true },
    timeout_ms: 10_000,
    max_output_bytes: 16_384,
    default_channel_code: "MAC-OPS",
  },
  {
    slug: "sync-inbox-pdfs",
    name: "Indexar Documentos da Pasta Inbox (RAG)",
    description:
      "Lê arquivos PDF, DOCX, TXT e MD colocados em ~/AtendeAI-Workspace/inbox-docs/, indexa na Base de Conhecimento e move para processed-docs/.",
    category: "ai_ml_rag",
    risk_level: "workspace_write",
    runner: "builtin",
    command_spec: { builtinId: "sync-inbox-pdfs" },
    timeout_ms: 120_000,
    max_output_bytes: 16_384,
    default_channel_code: "IA-LAB",
  },
  {
    slug: "backup-postgres-local",
    name: "Backup do Banco PostgreSQL Local",
    description:
      "Gera um backup SQL datado do banco local em ~/AtendeAI-Workspace/backups/ mantendo os últimos 7 arquivos.",
    category: "backup_files",
    risk_level: "workspace_write",
    runner: "builtin",
    command_spec: { builtinId: "backup-postgres-local", keepLast: 7 },
    timeout_ms: 90_000,
    max_output_bytes: 16_384,
    default_channel_code: "ROTINAS",
  },
  {
    slug: "git-workspace-status",
    name: "Status Git do Projeto",
    description:
      "Consulta branch atual, último commit e arquivos modificados no repositório local do AtendeAI.",
    category: "data_engineering",
    risk_level: "read_only",
    runner: "builtin",
    command_spec: { builtinId: "git-workspace-status" },
    timeout_ms: 15_000,
    max_output_bytes: 16_384,
    default_channel_code: "DADOS-ETL",
  },
  {
    slug: "iot-local-http-probe",
    name: "Leitura de Bancada Mecatrônica / IoT (LAN)",
    description:
      "Consulta um endpoint HTTP na rede local ou localhost (ESP32, Raspberry Pi ou ponte MQTT) e retorna a telemetria.",
    category: "mechatronics_iot",
    risk_level: "read_only",
    runner: "builtin",
    command_spec: {
      builtinId: "iot-local-http-probe",
      url: "http://127.0.0.1:5006/status",
    },
    timeout_ms: 10_000,
    max_output_bytes: 16_384,
    default_channel_code: "IOT-LAB",
  },
  {
    slug: "mac-processes-top",
    name: "Top Processos (CPU & Memória RAM)",
    description: "Lista os 12 processos consumindo mais memória RAM e CPU no Mac neste momento.",
    category: "sysops",
    risk_level: "read_only",
    runner: "builtin",
    command_spec: { builtinId: "mac-processes-top" },
    timeout_ms: 10_000,
    max_output_bytes: 16_384,
    default_channel_code: "MAC-OPS",
  },
  {
    slug: "mac-network-ports",
    name: "Portas Locais em Escuta (TCP)",
    description:
      "Verifica quais serviços e portas TCP estão escutando no Mac (Next :3000, Gateway :5006, Postgres, etc.).",
    category: "sysops",
    risk_level: "read_only",
    runner: "builtin",
    command_spec: { builtinId: "mac-network-ports" },
    timeout_ms: 10_000,
    max_output_bytes: 16_384,
    default_channel_code: "MAC-OPS",
  },
  {
    slug: "mac-battery-disk",
    name: "Sistema macOS, Energia & Tamanho da Sandbox",
    description:
      "Mostra versão do macOS, estado de energia/bateria, uso de disco e tamanho das subpastas em ~/AtendeAI-Workspace.",
    category: "sysops",
    risk_level: "read_only",
    runner: "builtin",
    command_spec: { builtinId: "mac-battery-disk" },
    timeout_ms: 10_000,
    max_output_bytes: 16_384,
    default_channel_code: "MAC-OPS",
  },
];

export type BuiltinOutcome = {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode: number;
};

async function probeLocalHttp(url: string, timeoutMs = 3000): Promise<string> {
  try {
    const res = await fetch(url, {
      method: "GET",
      signal: AbortSignal.timeout(timeoutMs),
    });
    return `Online (HTTP ${res.status})`;
  } catch {
    return "Offline / Sem resposta";
  }
}

async function runMacHealthCheck(): Promise<BuiltinOutcome> {
  const cpus = os.cpus().length;
  const loads = os.loadavg().map((v) => v.toFixed(2));
  const totalGb = (os.totalmem() / 1024 ** 3).toFixed(1);
  const freeGb = (os.freemem() / 1024 ** 3).toFixed(1);
  const usedGb = ((os.totalmem() - os.freemem()) / 1024 ** 3).toFixed(1);
  const uptimeHours = (os.uptime() / 3600).toFixed(1);

  let diskSummary = "Não disponível";
  try {
    const { stdout } = await execFileAsync("df", ["-h", "/"], {
      shell: false,
      timeout: 5_000,
      env: buildSanitizedEnv(),
    });
    const lines = stdout.trim().split("\n");
    if (lines[1]) {
      const cols = lines[1].trim().split(/\s+/);
      diskSummary = `Tamanho ${cols[1] ?? "?"}, Usado ${cols[2] ?? "?"}, Livre ${cols[3] ?? "?"} (${cols[4] ?? "?"})`;
    }
  } catch {
    // Ignore df errors on non-standard environments
  }

  const nextPort = process.env.NEXT_PORT || "3000";
  const gwUrl = process.env.WHATSAPP_GATEWAY_URL || "http://127.0.0.1:5006";
  const [nextHealth, gwHealth] = await Promise.all([
    probeLocalHttp(`http://127.0.0.1:${nextPort}/`),
    probeLocalHttp(`${gwUrl}/status`),
  ]);

  const report = [
    `Diagnóstico do Mac (${os.hostname()} — ${os.platform()}/${os.arch()})`,
    `• Uptime do sistema: ${uptimeHours} h`,
    `• CPU (${cpus} núcleos): Load 1m=${loads[0]} | 5m=${loads[1]} | 15m=${loads[2]}`,
    `• Memória RAM: ${usedGb} GB em uso / ${totalGb} GB total (${freeGb} GB livre agora)`,
    `• Disco (/): ${diskSummary}`,
    `• Servidor Web Next.js (:${nextPort}): ${nextHealth}`,
    `• Gateway WhatsApp (${gwUrl}): ${gwHealth}`,
  ].join("\n");

  return { ok: true, stdout: report, stderr: "", exitCode: 0 };
}

async function runDockerStatus(timeoutMs: number): Promise<BuiltinOutcome> {
  try {
    const { stdout, stderr } = await execFileAsync(
      "docker",
      ["ps", "--format", "{{.Names}}\t{{.Status}}\t{{.Image}}"],
      {
        shell: false,
        timeout: Math.min(timeoutMs, 15_000),
        env: buildSanitizedEnv(),
      },
    );
    const lines = stdout
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [name, status, image] = line.split("\t");
        return `• ${name}: ${status} (${image})`;
      });
    const text =
      lines.length > 0
        ? `Containers Docker ativos (${lines.length}):\n${lines.join("\n")}`
        : "Nenhum container Docker está em execução no momento.";
    return { ok: true, stdout: text, stderr: stderr || "", exitCode: 0 };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Erro ao consultar Docker.";
    return {
      ok: false,
      stdout: "",
      stderr: `Não foi possível executar 'docker ps': ${msg}`,
      exitCode: 1,
    };
  }
}

async function runAtendeaiLogsTail(
  spec: Record<string, unknown>,
  params: Record<string, unknown>,
): Promise<BuiltinOutcome> {
  const maxLines = Math.min(Math.max(Number(params.lines ?? spec.lines ?? 30) || 30, 5), 120);
  const onlyErrors = Boolean(params.onlyErrors ?? spec.onlyErrors ?? true);

  const logsDir = path.join(/*turbopackIgnore: true*/ process.cwd(), "logs");
  const allowlistedLogs = [
    {
      label: "Next.js",
      candidates: [path.join(logsDir, "web.log"), "/tmp/atendeai-next.log"],
    },
    {
      label: "Gateway WhatsApp",
      candidates: [path.join(logsDir, "gateway.log"), "/tmp/atendeai-gateway.log"],
    },
    {
      label: "Worker Fila/RAG",
      candidates: [path.join(logsDir, "worker.log"), "/tmp/atendeai-worker.log"],
    },
  ];

  const sections: string[] = [];
  for (const logFile of allowlistedLogs) {
    const resolvedPath = logFile.candidates.find((p) => fs.existsSync(p));
    if (!resolvedPath) {
      sections.push(`[${logFile.label}] arquivo de log ainda não foi criado.`);
      continue;
    }
    const content = await fsp.readFile(resolvedPath, "utf8").catch(() => "");
    let lines = content.split("\n").filter((l) => l.trim().length > 0);
    if (onlyErrors) {
      lines = lines.filter((l) => /error|err|failed|falha|exception|crash|warn/i.test(l));
    }
    const tail = lines.slice(-maxLines);
    if (tail.length === 0) {
      sections.push(`[${logFile.label}] nenhum erro encontrado nas últimas entradas.`);
    } else {
      sections.push(`[${logFile.label}] (${tail.length} linha(s)):\n${tail.join("\n")}`);
    }
  }

  return { ok: true, stdout: sections.join("\n\n"), stderr: "", exitCode: 0 };
}

function sniffExtensionMime(ext: string): SniffedMime | null {
  switch (ext) {
    case ".pdf":
      return "application/pdf";
    case ".docx":
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    case ".md":
      return "text/markdown";
    case ".txt":
    case ".csv":
      return "text/plain";
    default:
      return null;
  }
}

async function runSyncInboxPdfs(organizationId: string): Promise<BuiltinOutcome> {
  const dirs = await ensureWorkspaceDirectories(getWorkspaceRoot());
  const pool = systemPool();

  // Resolve target knowledge base & owner user for RLS-impersonated ingestion
  const [kbRes, ownerRes] = await Promise.all([
    pool.query<{ id: string; name: string }>(
      `SELECT id, name FROM public.knowledge_bases
       WHERE organization_id = $1 AND status = 'active'
       ORDER BY created_at ASC LIMIT 1`,
      [organizationId],
    ),
    pool.query<{ user_id: string }>(
      `SELECT user_id FROM public.memberships
       WHERE organization_id = $1 AND role IN ('owner', 'admin')
       ORDER BY (role = 'owner') DESC, created_at ASC LIMIT 1`,
      [organizationId],
    ),
  ]);

  const kb = kbRes.rows[0];
  const ownerId = ownerRes.rows[0]?.user_id;
  if (!kb) {
    return {
      ok: false,
      stdout: "",
      stderr: "Nenhuma Base de Conhecimento ativa encontrada neste workspace.",
      exitCode: 1,
    };
  }
  if (!ownerId) {
    return {
      ok: false,
      stdout: "",
      stderr: "Nenhum usuário proprietário/administrador encontrado para indexação.",
      exitCode: 1,
    };
  }

  const entries = await fsp.readdir(dirs.inboxDocs, { withFileTypes: true });
  const files = entries
    .filter((e) => e.isFile() && sniffExtensionMime(path.extname(e.name).toLowerCase()) !== null)
    .slice(0, 10);

  if (files.length === 0) {
    return {
      ok: true,
      stdout: `Pasta ${dirs.inboxDocs} está vazia. Nenhum PDF/DOCX/TXT/MD novo para indexar.`,
      stderr: "",
      exitCode: 0,
    };
  }

  const imp = await createImpersonatedClient({
    jobId: "",
    userId: ownerId,
    organizationId,
  });
  if (!imp.ok) {
    return {
      ok: false,
      stdout: "",
      stderr: "Não foi possível abrir sessão autenticada para indexar documentos.",
      exitCode: 1,
    };
  }

  const reportLines: string[] = [];
  let succeededCount = 0;

  try {
    for (const file of files) {
      const fullPath = path.join(dirs.inboxDocs, file.name);
      const ext = path.extname(file.name).toLowerCase();
      const mime = sniffExtensionMime(ext);
      if (!mime) continue;

      const bytes = await fsp.readFile(fullPath);
      if (bytes.byteLength === 0 || bytes.byteLength > 15 * 1024 * 1024) {
        reportLines.push(`• ${file.name}: ignorado (vazio ou acima de 15 MB).`);
        continue;
      }

      const extracted = await extrairTexto({
        mime,
        bytes: new Uint8Array(bytes),
        textoJaDecodificado:
          mime === "text/plain" || mime === "text/markdown" ? bytes.toString("utf8") : null,
      });

      if (!extracted.ok || !extracted.texto.trim()) {
        reportLines.push(
          `• ${file.name}: falha na extração (${extracted.ok ? "sem texto" : extracted.motivo}).`,
        );
        continue;
      }

      const title = file.name.replace(/\.[^.]+$/, "").slice(0, 160);
      const docId = crypto.randomUUID();
      const { error: insertErr } = await imp.sessao.supabase.from("documents").insert({
        id: docId,
        organization_id: organizationId,
        knowledge_base_id: kb.id,
        created_by: ownerId,
        title,
        source_kind: "text",
        content: extracted.texto,
        mime_type: mime,
        byte_size: bytes.byteLength,
        status: "pending",
      });

      if (insertErr) {
        logError("computer.syncInboxPdfs.insert", insertErr);
        reportLines.push(`• ${file.name}: erro ao salvar documento no banco.`);
        continue;
      }

      const outcome = await processarDocumento({
        supabase: imp.sessao.supabase,
        documentId: docId,
      });

      if (!outcome.ok) {
        reportLines.push(`• ${file.name}: erro ao indexar (${outcome.error}).`);
        continue;
      }

      const destName = `${Date.now()}_${file.name}`;
      await fsp.rename(fullPath, path.join(dirs.processedDocs, destName));
      succeededCount += 1;
      reportLines.push(
        `• ${file.name}: indexado na base "${kb.name}" (${outcome.pedacos} trechos).`,
      );
    }
  } finally {
    await imp.sessao.close();
  }

  return {
    ok: succeededCount > 0 || reportLines.length > 0,
    stdout: `Sincronização RAG concluída (${succeededCount}/${files.length} arquivo(s)):\n${reportLines.join("\n")}`,
    stderr: "",
    exitCode: 0,
  };
}

async function runBackupPostgresLocal(
  spec: Record<string, unknown>,
  params: Record<string, unknown>,
  timeoutMs: number,
): Promise<BuiltinOutcome> {
  const dirs = await ensureWorkspaceDirectories(getWorkspaceRoot());
  const keepLast = Math.min(Math.max(Number(params.keepLast ?? spec.keepLast ?? 7) || 7, 1), 30);

  // Detect active Supabase Postgres container cleanly via docker ps
  let dbContainer = "";
  try {
    const { stdout } = await execFileAsync(
      "docker",
      ["ps", "--filter", "name=supabase_db_", "--format", "{{.Names}}"],
      { shell: false, timeout: 10_000, env: buildSanitizedEnv() },
    );
    dbContainer = stdout.trim().split("\n").find(Boolean) ?? "";
  } catch {
    // Fallback below if container lookup failed
  }

  if (!dbContainer) {
    return {
      ok: false,
      stdout: "",
      stderr: "Container PostgreSQL local (supabase_db_*) não encontrado em execução.",
      exitCode: 1,
    };
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const outFile = path.join(dirs.backups, `atendeai_db_${stamp}.sql`);

  try {
    const { stdout, stderr } = await execFileAsync(
      "docker",
      [
        "exec",
        dbContainer,
        "pg_dump",
        "-U",
        "postgres",
        "-d",
        "postgres",
        "--clean",
        "--if-exists",
      ],
      {
        shell: false,
        timeout: Math.min(timeoutMs, 120_000),
        maxBuffer: 64 * 1024 * 1024,
        env: buildSanitizedEnv(),
      },
    );

    await fsp.writeFile(outFile, stdout, "utf8");
    const stat = await fsp.stat(outFile);
    const sizeMb = (stat.size / (1024 * 1024)).toFixed(2);

    // Retention pruning inside backups/
    const existing = (await fsp.readdir(dirs.backups))
      .filter((name) => name.startsWith("atendeai_db_") && name.endsWith(".sql"))
      .sort()
      .reverse();
    let pruned = 0;
    for (const old of existing.slice(keepLast)) {
      await fsp.unlink(path.join(dirs.backups, old)).catch(() => {});
      pruned += 1;
    }

    const summary = [
      `Backup PostgreSQL concluído com sucesso:`,
      `• Container: ${dbContainer}`,
      `• Arquivo: ${outFile}`,
      `• Tamanho: ${sizeMb} MB`,
      `• Retenção: mantendo últimos ${keepLast} backups (${pruned} antigo(s) removido(s)).`,
    ].join("\n");

    return { ok: true, stdout: summary, stderr: stderr || "", exitCode: 0 };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Erro ao gerar pg_dump.";
    return { ok: false, stdout: "", stderr: msg, exitCode: 1 };
  }
}

async function runGitWorkspaceStatus(timeoutMs: number): Promise<BuiltinOutcome> {
  const repoDir = process.cwd();
  try {
    const [{ stdout: statusOut }, { stdout: logOut }] = await Promise.all([
      execFileAsync("git", ["status", "-sb"], {
        cwd: repoDir,
        shell: false,
        timeout: Math.min(timeoutMs, 15_000),
        env: buildSanitizedEnv(),
      }),
      execFileAsync("git", ["log", "-3", "--oneline"], {
        cwd: repoDir,
        shell: false,
        timeout: Math.min(timeoutMs, 15_000),
        env: buildSanitizedEnv(),
      }),
    ]);

    const text = [
      `Repositório: ${repoDir}`,
      statusOut.trim(),
      "",
      "Últimos 3 commits:",
      logOut.trim(),
    ].join("\n");
    return { ok: true, stdout: text, stderr: "", exitCode: 0 };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Erro ao consultar git.";
    return { ok: false, stdout: "", stderr: msg, exitCode: 1 };
  }
}

async function runIotLocalHttpProbe(
  spec: Record<string, unknown>,
  params: Record<string, unknown>,
): Promise<BuiltinOutcome> {
  const rawUrl = String(params.url || spec.url || "").trim();
  const validated = validateLanProbeUrl(rawUrl);
  if (!validated.ok) {
    return { ok: false, stdout: "", stderr: validated.error, exitCode: 1 };
  }

  try {
    const res = await fetch(validated.url, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
    const bodyText = (await res.text()).slice(0, 8192);
    const out = [
      `Sondagem IoT / Bancada: ${validated.url}`,
      `• HTTP Status: ${res.status} (${res.ok ? "OK" : "Falha"})`,
      `• Payload recebido:\n${bodyText || "(corpo vazio)"}`,
    ].join("\n");
    return {
      ok: res.ok,
      stdout: out,
      stderr: res.ok ? "" : `HTTP ${res.status}`,
      exitCode: res.ok ? 0 : 1,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Falha de rede na bancada local.";
    return { ok: false, stdout: "", stderr: msg, exitCode: 1 };
  }
}

async function runMacProcessesTop(timeoutMs: number): Promise<BuiltinOutcome> {
  try {
    const { stdout } = await execFileAsync("ps", ["-axo", "pid,pcpu,pmem,comm"], {
      shell: false,
      timeout: Math.min(timeoutMs, 10_000),
      env: buildSanitizedEnv(),
    });
    const rows = stdout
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
      .slice(0, 12);

    const lines = rows.map(
      (r) => `• PID ${r.pid} | RAM ${r.mem.toFixed(1)}% | CPU ${r.cpu.toFixed(1)}% — ${r.cmd}`,
    );
    return {
      ok: true,
      stdout: `Top 12 processos por RAM/CPU no Mac:\n${lines.join("\n")}`,
      stderr: "",
      exitCode: 0,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Erro ao listar processos.";
    return { ok: false, stdout: "", stderr: msg, exitCode: 1 };
  }
}

async function runMacNetworkPorts(timeoutMs: number): Promise<BuiltinOutcome> {
  try {
    const { stdout } = await execFileAsync("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN"], {
      shell: false,
      timeout: Math.min(timeoutMs, 10_000),
      env: buildSanitizedEnv(),
    });
    const lines = stdout.trim().split("\n").slice(0, 25);
    return {
      ok: true,
      stdout: `Portas TCP em escuta:\n${lines.join("\n")}`,
      stderr: "",
      exitCode: 0,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Erro ao consultar portas TCP.";
    return { ok: false, stdout: "", stderr: msg, exitCode: 1 };
  }
}

async function runMacBatteryDisk(timeoutMs: number): Promise<BuiltinOutcome> {
  const parts: string[] = [];
  try {
    const { stdout } = await execFileAsync("sw_vers", [], {
      shell: false,
      timeout: 5_000,
      env: buildSanitizedEnv(),
    });
    parts.push(`Sistema macOS:\n${stdout.trim()}`);
  } catch {}

  try {
    const { stdout } = await execFileAsync("pmset", ["-g", "batt"], {
      shell: false,
      timeout: 5_000,
      env: buildSanitizedEnv(),
    });
    parts.push(`Energia / Bateria:\n${stdout.trim()}`);
  } catch {}

  try {
    const dirs = getWorkspaceSubdirs(getWorkspaceRoot());
    if (fs.existsSync(dirs.root)) {
      const { stdout } = await execFileAsync("du", ["-sh", dirs.root], {
        shell: false,
        timeout: Math.min(timeoutMs, 8_000),
        env: buildSanitizedEnv(),
      });
      parts.push(`Espaço da Sandbox:\n${stdout.trim()}`);
    }
  } catch {}

  return {
    ok: parts.length > 0,
    stdout: parts.join("\n\n") || "Não foi possível coletar informações de sistema.",
    stderr: "",
    exitCode: parts.length > 0 ? 0 : 1,
  };
}

export async function runBuiltinRecipe(opts: {
  builtinId: BuiltinId;
  organizationId: string;
  spec: Record<string, unknown>;
  params: Record<string, unknown>;
  timeoutMs: number;
}): Promise<BuiltinOutcome> {
  switch (opts.builtinId) {
    case "mac-health-check":
      return runMacHealthCheck();
    case "mac-processes-top":
      return runMacProcessesTop(opts.timeoutMs);
    case "mac-network-ports":
      return runMacNetworkPorts(opts.timeoutMs);
    case "mac-battery-disk":
      return runMacBatteryDisk(opts.timeoutMs);
    case "docker-status":
      return runDockerStatus(opts.timeoutMs);
    case "atendeai-logs-tail":
      return runAtendeaiLogsTail(opts.spec, opts.params);
    case "sync-inbox-pdfs":
      return runSyncInboxPdfs(opts.organizationId);
    case "backup-postgres-local":
      return runBackupPostgresLocal(opts.spec, opts.params, opts.timeoutMs);
    case "git-workspace-status":
      return runGitWorkspaceStatus(opts.timeoutMs);
    case "iot-local-http-probe":
      return runIotLocalHttpProbe(opts.spec, opts.params);
    default:
      return {
        ok: false,
        stdout: "",
        stderr: `Receita builtin desconhecida: ${String(opts.builtinId)}`,
        exitCode: 1,
      };
  }
}

export function getWorkspaceRootSummary(): string {
  return getWorkspaceSubdirs(getWorkspaceRoot()).root;
}
