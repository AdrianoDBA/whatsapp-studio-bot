"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionResult } from "@/lib/action-result";
import { criarAgenteAction } from "@/lib/agents/crud-actions";
import { AGENT_PRESETS } from "@/lib/agents/crud-schema";
import { requireOrgRole } from "@/lib/auth/guards";
import { systemPool } from "@/lib/automation/pg";
import { logError } from "@/lib/logger";
import { RECOMMENDED_RECIPES } from "./builtins";
import {
  type ExecuteLocalRecipeOutcome,
  executarReceitaLocal,
  type LocalTaskRecipe,
  type LocalTaskRun,
  listLocalTaskRecipes,
  listRecentLocalTaskRuns,
} from "./executor";
import {
  executarAprovacaoPendente,
  type LocalCommandApprovalRow,
  listarAprovacoesRecentes,
  rejeitarAprovacoesPendentes,
  setRemoteWhatsAppCommandsEnabled,
} from "./mac-commands";
import {
  ensureWorkspaceDirectories,
  getWorkspaceRoot,
  listAvailableScriptsInSandbox,
  resolveSafeScriptPath,
  validateLanProbeUrl,
} from "./sandbox";

const saveRecipeSchema = z.object({
  orgSlug: z.string().min(1),
  recipeId: z.string().uuid().optional(),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{1,47}$/, "Slug deve usar letras minúsculas, números e hífen."),
  name: z.string().trim().min(2, "Dê um nome para a receita.").max(100),
  description: z.string().trim().min(5, "Descreva o que esta tarefa faz.").max(400),
  category: z.enum(["sysops", "data_engineering", "ai_ml_rag", "mechatronics_iot", "backup_files"]),
  riskLevel: z.enum(["read_only", "workspace_write", "service_control"]).default("read_only"),
  runner: z.enum(["builtin", "python_script", "node_script"]),
  builtinId: z.string().optional(),
  scriptPath: z.string().optional(),
  iotProbeUrl: z.string().optional(),
  timeoutSeconds: z.coerce.number().int().min(5).max(300).default(30),
  defaultChannelCode: z.string().max(32).nullable().optional(),
  allowOwnerWhatsapp: z.boolean().default(true),
  isActive: z.boolean().default(true),
});

export async function prepararPastaSandboxAction(orgSlug: string): Promise<
  ActionResult<{
    rootPath: string;
    scripts: Array<{
      filename: string;
      runner: "python_script" | "node_script";
      sizeBytes: number;
    }>;
  }>
> {
  try {
    await requireOrgRole({ orgSlug, roles: ["owner", "admin"] });
    const dirs = await ensureWorkspaceDirectories(getWorkspaceRoot());
    const scripts = await listAvailableScriptsInSandbox(dirs.root);
    revalidatePath(`/app/${orgSlug}/computador`);
    return { ok: true, data: { rootPath: dirs.root, scripts } };
  } catch (err) {
    logError("computer.actions.prepararPastaSandbox", err);
    return { ok: false, error: "Não foi possível preparar a pasta de trabalho no Mac." };
  }
}

export async function instalarReceitasRecomendadasAction(
  orgSlug: string,
): Promise<ActionResult<{ installedCount: number; recipes: LocalTaskRecipe[] }>> {
  try {
    const { org, user } = await requireOrgRole({ orgSlug, roles: ["owner", "admin"] });
    await ensureWorkspaceDirectories(getWorkspaceRoot());
    const pool = systemPool();

    for (const r of RECOMMENDED_RECIPES) {
      await pool.query(
        `INSERT INTO public.local_task_recipes (
           organization_id, slug, name, description, category, risk_level, runner,
           command_spec, timeout_ms, max_output_bytes, default_channel_code,
           allow_owner_whatsapp, is_active, created_by
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, true, true, $12)
         ON CONFLICT (organization_id, slug) DO UPDATE SET
           name = EXCLUDED.name,
           description = EXCLUDED.description,
           category = EXCLUDED.category,
           risk_level = EXCLUDED.risk_level,
           runner = EXCLUDED.runner,
           command_spec = EXCLUDED.command_spec,
           timeout_ms = EXCLUDED.timeout_ms,
           default_channel_code = COALESCE(public.local_task_recipes.default_channel_code, EXCLUDED.default_channel_code),
           updated_at = now()`,
        [
          org.id,
          r.slug,
          r.name,
          r.description,
          r.category,
          r.risk_level,
          r.runner,
          JSON.stringify(r.command_spec),
          r.timeout_ms,
          r.max_output_bytes,
          r.default_channel_code,
          user.id,
        ],
      );
    }

    const recipes = await listLocalTaskRecipes(org.id);
    revalidatePath(`/app/${orgSlug}/computador`);
    return { ok: true, data: { installedCount: RECOMMENDED_RECIPES.length, recipes } };
  } catch (err) {
    logError("computer.actions.instalarReceitas", err);
    return { ok: false, error: "Erro ao instalar receitas recomendadas." };
  }
}

export async function salvarReceitaComputadorAction(
  input: z.infer<typeof saveRecipeSchema>,
): Promise<ActionResult<{ recipe: LocalTaskRecipe }>> {
  try {
    const parsed = saveRecipeSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
    }

    const { org, user } = await requireOrgRole({
      orgSlug: parsed.data.orgSlug,
      roles: ["owner", "admin"],
    });

    let commandSpec: Record<string, unknown> = {};
    if (parsed.data.runner === "builtin") {
      const bid = parsed.data.builtinId?.trim() || parsed.data.slug;
      commandSpec = { builtinId: bid };
      if (bid === "iot-local-http-probe" && parsed.data.iotProbeUrl?.trim()) {
        const checked = validateLanProbeUrl(parsed.data.iotProbeUrl);
        if (!checked.ok) {
          return { ok: false, error: checked.error };
        }
        commandSpec.url = checked.url;
      }
    } else {
      const rel = parsed.data.scriptPath?.trim() || "";
      await ensureWorkspaceDirectories(getWorkspaceRoot());
      const resolved = resolveSafeScriptPath(rel, parsed.data.runner, getWorkspaceRoot());
      if (!resolved.ok) {
        return { ok: false, error: resolved.error };
      }
      commandSpec = { scriptPath: resolved.relativePath };
    }

    const cleanChannel = parsed.data.defaultChannelCode?.trim().toUpperCase() || null;
    const timeoutMs = parsed.data.timeoutSeconds * 1000;
    const pool = systemPool();

    let savedId: string;
    if (parsed.data.recipeId) {
      const upd = await pool.query<LocalTaskRecipe>(
        `UPDATE public.local_task_recipes
         SET slug = $1,
             name = $2,
             description = $3,
             category = $4,
             risk_level = $5,
             runner = $6,
             command_spec = $7::jsonb,
             timeout_ms = $8,
             default_channel_code = $9,
             allow_owner_whatsapp = $10,
             is_active = $11,
             updated_at = now()
         WHERE id = $12 AND organization_id = $13
         RETURNING *`,
        [
          parsed.data.slug,
          parsed.data.name,
          parsed.data.description,
          parsed.data.category,
          parsed.data.riskLevel,
          parsed.data.runner,
          JSON.stringify(commandSpec),
          timeoutMs,
          cleanChannel,
          parsed.data.allowOwnerWhatsapp,
          parsed.data.isActive,
          parsed.data.recipeId,
          org.id,
        ],
      );
      const row = upd.rows[0];
      if (!row) return { ok: false, error: "Receita não encontrada para atualização." };
      savedId = row.id;
    } else {
      const ins = await pool.query<LocalTaskRecipe>(
        `INSERT INTO public.local_task_recipes (
           organization_id, slug, name, description, category, risk_level, runner,
           command_spec, timeout_ms, max_output_bytes, default_channel_code,
           allow_owner_whatsapp, is_active, created_by
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, 16384, $10, $11, $12, $13)
         ON CONFLICT (organization_id, slug) DO UPDATE SET
           name = EXCLUDED.name,
           description = EXCLUDED.description,
           category = EXCLUDED.category,
           risk_level = EXCLUDED.risk_level,
           runner = EXCLUDED.runner,
           command_spec = EXCLUDED.command_spec,
           timeout_ms = EXCLUDED.timeout_ms,
           default_channel_code = EXCLUDED.default_channel_code,
           allow_owner_whatsapp = EXCLUDED.allow_owner_whatsapp,
           is_active = EXCLUDED.is_active,
           updated_at = now()
         RETURNING *`,
        [
          org.id,
          parsed.data.slug,
          parsed.data.name,
          parsed.data.description,
          parsed.data.category,
          parsed.data.riskLevel,
          parsed.data.runner,
          JSON.stringify(commandSpec),
          timeoutMs,
          cleanChannel,
          parsed.data.allowOwnerWhatsapp,
          parsed.data.isActive,
          user.id,
        ],
      );
      const row = ins.rows[0];
      if (!row) return { ok: false, error: "Falha ao salvar a receita." };
      savedId = row.id;
    }

    const all = await listLocalTaskRecipes(org.id);
    const saved = all.find((r) => r.id === savedId);
    revalidatePath(`/app/${parsed.data.orgSlug}/computador`);
    if (!saved) return { ok: false, error: "Receita salva, mas não encontrada ao recarregar." };
    return { ok: true, data: { recipe: saved } };
  } catch (err) {
    logError("computer.actions.salvarReceita", err);
    return { ok: false, error: "Erro ao salvar receita do computador." };
  }
}

export async function alternarReceitaAction(params: {
  orgSlug: string;
  recipeId: string;
  isActive: boolean;
}): Promise<ActionResult> {
  try {
    const { org } = await requireOrgRole({ orgSlug: params.orgSlug, roles: ["owner", "admin"] });
    const pool = systemPool();
    await pool.query(
      `UPDATE public.local_task_recipes
       SET is_active = $1, updated_at = now()
       WHERE id = $2 AND organization_id = $3`,
      [params.isActive, params.recipeId, org.id],
    );
    revalidatePath(`/app/${params.orgSlug}/computador`);
    return { ok: true };
  } catch (err) {
    logError("computer.actions.alternarReceita", err);
    return { ok: false, error: "Erro ao alterar status da receita." };
  }
}

export async function removerReceitaAction(params: {
  orgSlug: string;
  recipeId: string;
}): Promise<ActionResult> {
  try {
    const { org } = await requireOrgRole({ orgSlug: params.orgSlug, roles: ["owner", "admin"] });
    const pool = systemPool();
    await pool.query(
      `DELETE FROM public.local_task_recipes WHERE id = $1 AND organization_id = $2`,
      [params.recipeId, org.id],
    );
    revalidatePath(`/app/${params.orgSlug}/computador`);
    return { ok: true };
  } catch (err) {
    logError("computer.actions.removerReceita", err);
    return { ok: false, error: "Erro ao remover receita." };
  }
}

export async function executarReceitaPainelAction(params: {
  orgSlug: string;
  recipeSlug: string;
  mode: "ensaio" | "real";
  notifyChannelOverride?: string | null;
}): Promise<
  ActionResult<{
    outcome: ExecuteLocalRecipeOutcome;
    recentRuns: LocalTaskRun[];
  }>
> {
  try {
    const { org, role } = await requireOrgRole({
      orgSlug: params.orgSlug,
      roles: ["owner", "admin"],
    });
    const outcome = await executarReceitaLocal({
      organizationId: org.id,
      recipeSlug: params.recipeSlug,
      triggeredBy: "panel",
      allowLocalComputerTasks: role === "owner",
      mode: params.mode,
      notifyChannelOverride: params.notifyChannelOverride ?? null,
    });
    const recentRuns = await listRecentLocalTaskRuns(org.id, 40);
    revalidatePath(`/app/${params.orgSlug}/computador`);
    return { ok: true, data: { outcome, recentRuns } };
  } catch (err) {
    logError("computer.actions.executarPainel", err);
    return { ok: false, error: "Erro ao executar tarefa no computador." };
  }
}

export async function criarAgenteComputadorRapidoAction(params: {
  orgSlug: string;
  presetId: "sysops-mac" | "engenharia-dados" | "lab-ia-rag" | "mecatronica-iot" | "rotinas-backup";
}): Promise<ActionResult<{ id: string; slug: string; name: string }>> {
  const preset = AGENT_PRESETS.find((p) => p.id === params.presetId);
  if (!preset) {
    return { ok: false, error: "Modelo de agente não encontrado." };
  }

  const created = await criarAgenteAction({
    orgSlug: params.orgSlug,
    presetId: preset.id,
    name: preset.defaultName,
    description: preset.description,
    routingHint: preset.routingHint,
    signatureEnabled: true,
    signatureLabel: preset.defaultName,
    systemPrompt: preset.systemPrompt,
    tools: [...preset.defaultTools],
  });

  if (!created.ok) {
    return { ok: false, error: created.error || "Não foi possível criar o agente." };
  }
  if (!created.data) {
    return { ok: false, error: "Não foi possível criar o agente." };
  }

  revalidatePath(`/app/${params.orgSlug}/computador`);
  revalidatePath(`/app/${params.orgSlug}/agentes`);
  return {
    ok: true,
    data: { id: created.data.id, slug: created.data.slug, name: preset.defaultName },
  };
}

export async function alternarKillSwitchWhatsAppAction(params: {
  orgSlug: string;
  enabled: boolean;
}): Promise<ActionResult<{ enabled: boolean }>> {
  try {
    const { org } = await requireOrgRole({ orgSlug: params.orgSlug, roles: ["owner"] });
    await setRemoteWhatsAppCommandsEnabled(org.id, params.enabled);
    revalidatePath(`/app/${params.orgSlug}/computador`);
    revalidatePath(`/app/${params.orgSlug}/whatsapp`);
    return { ok: true, data: { enabled: params.enabled } };
  } catch (err) {
    logError("computer.actions.alternarKillSwitch", err);
    return { ok: false, error: "Erro ao alterar o Kill-Switch remoto do WhatsApp." };
  }
}

export async function resolverAprovacaoPainelAction(params: {
  orgSlug: string;
  approvalId: string;
  decision: "approve" | "reject";
}): Promise<
  ActionResult<{
    message: string;
    approvals: LocalCommandApprovalRow[];
  }>
> {
  try {
    const { org } = await requireOrgRole({ orgSlug: params.orgSlug, roles: ["owner"] });
    let message = "";

    if (params.decision === "approve") {
      const res = await executarAprovacaoPendente({
        organizationId: org.id,
        approvalId: params.approvalId,
      });
      message = res.message;
      const approvals = await listarAprovacoesRecentes(org.id, 30);
      revalidatePath(`/app/${params.orgSlug}/computador`);
      if (!res.ok) {
        return { ok: false, error: res.message };
      }
      return { ok: true, data: { message, approvals } };
    }

    const cancelled = await rejeitarAprovacoesPendentes({
      organizationId: org.id,
      approvalId: params.approvalId,
    });
    const approvals = await listarAprovacoesRecentes(org.id, 30);
    revalidatePath(`/app/${params.orgSlug}/computador`);
    message = cancelled > 0 ? "Solicitação cancelada." : "Solicitação já havia sido encerrada.";
    return { ok: true, data: { message, approvals } };
  } catch (err) {
    logError("computer.actions.resolverAprovacao", err);
    return { ok: false, error: "Erro ao processar confirmação de comando." };
  }
}
