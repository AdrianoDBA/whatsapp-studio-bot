import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { systemPool } from "@/lib/automation/pg";
import { logError } from "@/lib/logger";
import { enviarParaCanalWhatsApp } from "@/lib/whatsapp/channels";
import { type BuiltinId, type RecipeCategory, type RiskLevel, runBuiltinRecipe } from "./builtins";
import {
  buildSanitizedEnv,
  ensureWorkspaceDirectories,
  getWorkspaceRoot,
  resolveSafeScriptPath,
  sanitizeScriptArgs,
  truncateUtf8Bytes,
} from "./sandbox";

const execFileAsync = promisify(execFile);

export type LocalTaskRunner = "builtin" | "python_script" | "node_script";
export type LocalTaskTriggerSource = "panel" | "cron" | "owner_whatsapp" | "agent_tool";
export type LocalTaskRunStatus = "succeeded" | "failed" | "timeout" | "blocked" | "simulated";

export type LocalTaskRecipe = {
  id: string;
  organization_id: string;
  slug: string;
  name: string;
  description: string;
  category: RecipeCategory;
  risk_level: RiskLevel;
  runner: LocalTaskRunner;
  command_spec: Record<string, unknown>;
  timeout_ms: number;
  max_output_bytes: number;
  default_channel_code: string | null;
  allow_owner_whatsapp: boolean;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

export type LocalTaskRun = {
  id: string;
  organization_id: string;
  recipe_id: string | null;
  recipe_slug: string;
  agent_id: string | null;
  triggered_by: LocalTaskTriggerSource;
  mode: "ensaio" | "real";
  params: Record<string, unknown>;
  status: LocalTaskRunStatus;
  exit_code: number | null;
  stdout_excerpt: string | null;
  stderr_excerpt: string | null;
  duration_ms: number;
  notified_channel: string | null;
  created_at: string;
};

export type ExecuteLocalRecipeParams = {
  organizationId: string;
  recipeSlug: string;
  params?: Record<string, string | number | boolean>;
  triggeredBy: LocalTaskTriggerSource;
  agentId?: string | null;
  agentName?: string | null;
  allowLocalComputerTasks: boolean;
  mode: "ensaio" | "real";
  notifyChannelOverride?: string | null;
  /** Skips dispatching an extra standalone message to `default_channel_code` (used when group commands return the combined answer inline). */
  skipChannelNotification?: boolean;
  /** Optional injectable dependencies for offline unit testing. */
  deps?: {
    workspaceRoot?: string;
    findRecipe?: (organizationId: string, slug: string) => Promise<LocalTaskRecipe | null>;
    recordRun?: (entry: Omit<LocalTaskRun, "id" | "created_at">) => Promise<void>;
    notifyChannel?: (p: {
      organizationId: string;
      channelRef: string;
      message: string;
      agentId?: string | null;
      agentName?: string | null;
    }) => Promise<{ ok: boolean; channelCode?: string; error?: string }>;
  };
};

export type ExecuteLocalRecipeOutcome =
  | {
      ok: true;
      simulated: true;
      recipeSlug: string;
      recipeName: string;
      summary: string;
      oQueEuFaria: Record<string, unknown>;
    }
  | {
      ok: true;
      simulated: false;
      recipeSlug: string;
      recipeName: string;
      stdout: string;
      stderr: string;
      exitCode: number;
      durationMs: number;
      notifiedChannel: string | null;
      notifyError: string | null;
    }
  | {
      ok: false;
      blocked?: boolean;
      error: string;
      stderr?: string;
      exitCode?: number | null;
      notifyError?: string | null;
    };

export function isLocalAgentKillSwitchActive(): boolean {
  return process.env.LOCAL_AGENT_ENABLED === "false";
}

async function defaultFindRecipe(
  organizationId: string,
  slug: string,
): Promise<LocalTaskRecipe | null> {
  const pool = systemPool();
  const res = await pool.query<LocalTaskRecipe>(
    `SELECT * FROM public.local_task_recipes
     WHERE organization_id = $1 AND slug = $2
     LIMIT 1`,
    [organizationId, slug.trim().toLowerCase()],
  );
  return res.rows[0] ?? null;
}

async function defaultRecordRun(entry: Omit<LocalTaskRun, "id" | "created_at">): Promise<void> {
  try {
    const pool = systemPool();
    await pool.query(
      `INSERT INTO public.local_task_runs (
         organization_id, recipe_id, recipe_slug, agent_id, triggered_by,
         mode, params, status, exit_code, stdout_excerpt, stderr_excerpt,
         duration_ms, notified_channel
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $12, $13)`,
      [
        entry.organization_id,
        entry.recipe_id,
        entry.recipe_slug,
        entry.agent_id,
        entry.triggered_by,
        entry.mode,
        JSON.stringify(entry.params ?? {}),
        entry.status,
        entry.exit_code,
        entry.stdout_excerpt,
        entry.stderr_excerpt,
        entry.duration_ms,
        entry.notified_channel,
      ],
    );
  } catch (err) {
    logError("computer.executor.recordRun", err);
  }
}

export async function listLocalTaskRecipes(organizationId: string): Promise<LocalTaskRecipe[]> {
  const pool = systemPool();
  const res = await pool.query<LocalTaskRecipe>(
    `SELECT * FROM public.local_task_recipes
     WHERE organization_id = $1
     ORDER BY is_active DESC, category ASC, name ASC`,
    [organizationId],
  );
  return res.rows;
}

export async function listRecentLocalTaskRuns(
  organizationId: string,
  limit = 40,
): Promise<LocalTaskRun[]> {
  const pool = systemPool();
  const res = await pool.query<LocalTaskRun>(
    `SELECT * FROM public.local_task_runs
     WHERE organization_id = $1
     ORDER BY created_at DESC
     LIMIT $2`,
    [organizationId, limit],
  );
  return res.rows;
}

/**
 * Executes an allowlisted local computer recipe inside the sandboxed workspace
 * with strict owner authorization, dry-run ("ensaio") support, and full auditing.
 */
export async function executarReceitaLocal(
  input: ExecuteLocalRecipeParams,
): Promise<ExecuteLocalRecipeOutcome> {
  const startedAt = Date.now();
  const slug = input.recipeSlug.trim().toLowerCase();
  const params = input.params ?? {};
  const workspaceRoot = input.deps?.workspaceRoot ?? getWorkspaceRoot();
  const findRecipe = input.deps?.findRecipe ?? defaultFindRecipe;
  const recordRun = input.deps?.recordRun ?? defaultRecordRun;

  const auditAndFail = async (
    status: "blocked" | "failed" | "timeout",
    error: string,
    opts: {
      recipeId?: string | null;
      exitCode?: number | null;
      stdout?: string | null;
      stderr?: string | null;
    } = {},
  ): Promise<ExecuteLocalRecipeOutcome> => {
    await recordRun({
      organization_id: input.organizationId,
      recipe_id: opts.recipeId ?? null,
      recipe_slug: slug,
      agent_id: input.agentId ?? null,
      triggered_by: input.triggeredBy,
      mode: input.mode,
      params,
      status,
      exit_code: opts.exitCode ?? null,
      stdout_excerpt: opts.stdout ?? null,
      stderr_excerpt: opts.stderr ?? error.slice(0, 2000),
      duration_ms: Date.now() - startedAt,
      notified_channel: null,
    });
    return {
      ok: false,
      blocked: status === "blocked",
      error,
      stderr: opts.stderr ?? undefined,
      exitCode: opts.exitCode ?? null,
    };
  };

  // Security Gate 1: Global kill-switch
  if (isLocalAgentKillSwitchActive()) {
    return auditAndFail(
      "blocked",
      "Execução no computador está pausada (LOCAL_AGENT_ENABLED=false no servidor).",
    );
  }

  // Security Gate 2: Strict owner/automation authorization (blocks external WhatsApp contacts!)
  if (!input.allowLocalComputerTasks) {
    return auditAndFail(
      "blocked",
      "Ação bloqueada por segurança: tarefas no computador só podem ser executadas pelo dono ou por automações internas.",
    );
  }

  // Gate 3: Allowlist recipe lookup
  const recipe = await findRecipe(input.organizationId, slug);
  if (!recipe) {
    return auditAndFail(
      "failed",
      `Receita "${slug}" não encontrada. Cadastre ou instale as receitas prontas em Computador (Mac).`,
    );
  }

  if (!recipe.is_active) {
    return auditAndFail("blocked", `A receita "${recipe.name}" (${recipe.slug}) está pausada.`, {
      recipeId: recipe.id,
    });
  }

  if (input.triggeredBy === "owner_whatsapp" && !recipe.allow_owner_whatsapp) {
    return auditAndFail(
      "blocked",
      `A receita "${recipe.name}" não permite disparo via WhatsApp (apenas Painel/Agendamento).`,
      { recipeId: recipe.id },
    );
  }

  // Pre-validate script path even in ensaio mode so configuration errors surface immediately
  let validatedScript: { fullPath: string; relativePath: string } | null = null;
  if (recipe.runner === "python_script" || recipe.runner === "node_script") {
    const rawScriptPath = String(recipe.command_spec?.scriptPath ?? "");
    const resolved = resolveSafeScriptPath(rawScriptPath, recipe.runner, workspaceRoot);
    if (!resolved.ok) {
      return auditAndFail("blocked", resolved.error, { recipeId: recipe.id });
    }
    validatedScript = { fullPath: resolved.fullPath, relativePath: resolved.relativePath };
  }

  const targetChannel = input.skipChannelNotification
    ? null
    : input.notifyChannelOverride?.trim() || recipe.default_channel_code || null;

  // Dry-run ("ensaio"): record intent cleanly without spawning processes or sending messages
  if (input.mode === "ensaio") {
    const summary =
      `eu teria executado a tarefa "${recipe.name}" (${recipe.slug}) no Mac` +
      (targetChannel ? ` e enviado o resumo para a janela "${targetChannel}".` : ".");
    await recordRun({
      organization_id: input.organizationId,
      recipe_id: recipe.id,
      recipe_slug: recipe.slug,
      agent_id: input.agentId ?? null,
      triggered_by: input.triggeredBy,
      mode: "ensaio",
      params,
      status: "simulated",
      exit_code: 0,
      stdout_excerpt: summary,
      stderr_excerpt: null,
      duration_ms: Date.now() - startedAt,
      notified_channel: targetChannel,
    });
    return {
      ok: true,
      simulated: true,
      recipeSlug: recipe.slug,
      recipeName: recipe.name,
      summary,
      oQueEuFaria: {
        receita: recipe.slug,
        runner: recipe.runner,
        parametros: params,
        canalDestino: targetChannel,
      },
    };
  }

  // Real execution
  let ok = false;
  let exitCode = 0;
  let rawStdout = "";
  let rawStderr = "";
  let timedOut = false;

  if (recipe.runner === "builtin") {
    const builtinId = String(recipe.command_spec?.builtinId || recipe.slug) as BuiltinId;
    const outcome = await runBuiltinRecipe({
      builtinId,
      organizationId: input.organizationId,
      spec: recipe.command_spec ?? {},
      params,
      timeoutMs: recipe.timeout_ms,
    });
    ok = outcome.ok;
    exitCode = outcome.exitCode;
    rawStdout = outcome.stdout;
    rawStderr = outcome.stderr;
  } else if (validatedScript) {
    await ensureWorkspaceDirectories(workspaceRoot);
    const bin = recipe.runner === "python_script" ? "python3" : "node";
    const scriptArgs = sanitizeScriptArgs(params);
    try {
      const { stdout, stderr } = await execFileAsync(
        bin,
        [validatedScript.fullPath, ...scriptArgs],
        {
          cwd: workspaceRoot,
          env: buildSanitizedEnv(workspaceRoot),
          timeout: recipe.timeout_ms,
          maxBuffer: Math.max(recipe.max_output_bytes * 2, 32_768),
          shell: false,
        },
      );
      ok = true;
      exitCode = 0;
      rawStdout = stdout ?? "";
      rawStderr = stderr ?? "";
    } catch (err) {
      const e = err as Error & {
        code?: number | string | null;
        killed?: boolean;
        signal?: string | null;
        stdout?: string;
        stderr?: string;
      };
      timedOut = Boolean(e.killed || e.signal === "SIGTERM" || e.code === "ETIMEDOUT");
      ok = false;
      exitCode = typeof e.code === "number" ? e.code : 1;
      rawStdout = String(e.stdout ?? "");
      rawStderr = String(e.stderr || e.message || "Falha ao executar script.");
    }
  }

  const outTrunc = truncateUtf8Bytes(rawStdout.trim(), recipe.max_output_bytes);
  const errTrunc = truncateUtf8Bytes(rawStderr.trim(), Math.min(recipe.max_output_bytes, 8192));
  const durationMs = Date.now() - startedAt;

  // Optional dispatch to configured WhatsApp window
  let actuallyNotifiedChannel: string | null = null;
  let notifyError: string | null = null;
  if (targetChannel) {
    const notifyFn =
      input.deps?.notifyChannel ??
      (async (p) => {
        const res = await enviarParaCanalWhatsApp({
          organizationId: p.organizationId,
          channelRef: p.channelRef,
          message: p.message,
          priority: ok ? "info" : "alerta",
          agentId: p.agentId,
          agentName: p.agentName,
        });
        return res;
      });

    const bodyForWhatsApp = ok
      ? `✅ *${recipe.name}* concluída em ${(durationMs / 1000).toFixed(1)}s:\n\n${outTrunc.text || "(sem saída)"}`
      : `❌ *${recipe.name}* falhou (${timedOut ? "timeout" : `código ${exitCode}`}):\n\n${errTrunc.text || outTrunc.text || "Erro desconhecido"}`;

    const notifyRes = await notifyFn({
      organizationId: input.organizationId,
      channelRef: targetChannel,
      message: bodyForWhatsApp,
      agentId: input.agentId,
      agentName: input.agentName ?? recipe.name,
    });
    if (notifyRes.ok) {
      actuallyNotifiedChannel = notifyRes.channelCode || targetChannel;
    } else {
      notifyError =
        notifyRes.error || `Não foi possível enviar o resultado para a janela "${targetChannel}".`;
    }
  }

  await recordRun({
    organization_id: input.organizationId,
    recipe_id: recipe.id,
    recipe_slug: recipe.slug,
    agent_id: input.agentId ?? null,
    triggered_by: input.triggeredBy,
    mode: "real",
    params,
    status: ok ? "succeeded" : timedOut ? "timeout" : "failed",
    exit_code: exitCode,
    stdout_excerpt: outTrunc.text || null,
    stderr_excerpt: errTrunc.text || null,
    duration_ms: durationMs,
    notified_channel: actuallyNotifiedChannel,
  });

  if (!ok) {
    return {
      ok: false,
      error: timedOut
        ? `A tarefa "${recipe.name}" excedeu o limite de ${(recipe.timeout_ms / 1000).toFixed(0)}s e foi interrompida.`
        : `A tarefa "${recipe.name}" falhou (código ${exitCode}): ${errTrunc.text || outTrunc.text}`,
      stderr: errTrunc.text,
      exitCode,
      notifyError,
    };
  }

  return {
    ok: true,
    simulated: false,
    recipeSlug: recipe.slug,
    recipeName: recipe.name,
    stdout: outTrunc.text,
    stderr: errTrunc.text,
    exitCode,
    durationMs,
    notifiedChannel: actuallyNotifiedChannel,
    notifyError,
  };
}
