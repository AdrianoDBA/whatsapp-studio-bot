"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import type { ActionResult } from "@/lib/action-result";
import { getToolCatalog } from "@/lib/agents/tools";
import { DEFAULT_MODEL_ID } from "@/lib/ai/catalog";
import { requireOrgRole } from "@/lib/auth/guards";
import { systemPool } from "@/lib/automation/pg";
import { logError } from "@/lib/logger";
import { createClient } from "@/lib/supabase/server";
import {
  alternarStatusAgenteSchema,
  atualizarAgenteConfigSchema,
  criarAgenteSchema,
  excluirAgenteSchema,
} from "./crud-schema";

function toAgentSlug(name: string): string {
  const clean = name
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return clean.length >= 2 ? clean : `agente-${clean || "novo"}`;
}

function sanitizeTools(toolIds: readonly string[]): string[] {
  const validIds = new Set(getToolCatalog().map((t) => t.id));
  return [...new Set(toolIds.filter((id) => validIds.has(id)))];
}

export async function criarAgenteAction(
  input: z.infer<typeof criarAgenteSchema>,
): Promise<ActionResult<{ id: string; slug: string }>> {
  try {
    const parsed = criarAgenteSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados do agente inválidos." };
    }

    const { org, user } = await requireOrgRole({
      orgSlug: parsed.data.orgSlug,
      roles: ["owner", "admin"],
    });
    const supabase = await createClient();

    const baseSlug = toAgentSlug(parsed.data.name);
    const { data: existingSlugs } = await supabase
      .from("agents")
      .select("slug")
      .eq("organization_id", org.id);

    const used = new Set((existingSlugs ?? []).map((r) => r.slug));
    let finalSlug = baseSlug;
    let suffix = 2;
    while (used.has(finalSlug)) {
      finalSlug = `${baseSlug.slice(0, 52)}-${suffix}`;
      suffix += 1;
    }

    const tools = sanitizeTools(parsed.data.tools);

    const { data: created, error } = await supabase
      .from("agents")
      .insert({
        organization_id: org.id,
        slug: finalSlug,
        name: parsed.data.name,
        description: parsed.data.description?.trim() || null,
        system_prompt: parsed.data.systemPrompt,
        model: DEFAULT_MODEL_ID,
        temperature: 0.4,
        max_steps: 6,
        max_output_tokens: 2048,
        tools,
        status: "active",
        config: { presetId: parsed.data.presetId, botActive: true },
        created_by: user.id,
      })
      .select("id, slug")
      .single();

    if (error || !created) {
      logError("agents.criarAgente", error);
      return { ok: false, error: "Não foi possível criar o agente neste workspace." };
    }

    revalidatePath(`/app/${parsed.data.orgSlug}/agentes`);
    revalidatePath(`/app/${parsed.data.orgSlug}/whatsapp`);
    revalidatePath(`/app/${parsed.data.orgSlug}/conversas`);
    revalidatePath(`/app/${parsed.data.orgSlug}/agenda`);
    revalidatePath(`/app/${parsed.data.orgSlug}/dashboard`);

    return { ok: true, data: { id: created.id, slug: created.slug } };
  } catch (err) {
    logError("agents.criarAgenteAction", err);
    return { ok: false, error: "Erro inesperado ao criar agente." };
  }
}

export async function atualizarAgenteConfigAction(
  input: z.infer<typeof atualizarAgenteConfigSchema>,
): Promise<ActionResult> {
  try {
    const parsed = atualizarAgenteConfigSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
    }

    const { org } = await requireOrgRole({
      orgSlug: parsed.data.orgSlug,
      roles: ["owner", "admin"],
    });
    const supabase = await createClient();
    const tools = sanitizeTools(parsed.data.tools);

    const { data: updated, error } = await supabase
      .from("agents")
      .update({
        name: parsed.data.name,
        description: parsed.data.description?.trim() || null,
        system_prompt: parsed.data.systemPrompt,
        tools,
        updated_at: new Date().toISOString(),
      })
      .eq("id", parsed.data.agentId)
      .eq("organization_id", org.id)
      .select("slug")
      .maybeSingle();

    if (error || !updated) {
      logError("agents.atualizarAgenteConfig", error);
      return { ok: false, error: "Não foi possível salvar as alterações do agente." };
    }

    revalidatePath(`/app/${parsed.data.orgSlug}/agentes`);
    revalidatePath(`/app/${parsed.data.orgSlug}/agentes/${updated.slug}`);
    return { ok: true };
  } catch (err) {
    logError("agents.atualizarAgenteConfigAction", err);
    return { ok: false, error: "Erro ao atualizar agente." };
  }
}

export async function alternarStatusAgenteAction(
  input: z.infer<typeof alternarStatusAgenteSchema>,
): Promise<ActionResult<{ status: "active" | "draft" }>> {
  try {
    const parsed = alternarStatusAgenteSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
    }

    const { org } = await requireOrgRole({
      orgSlug: parsed.data.orgSlug,
      roles: ["owner", "admin"],
    });
    const nextStatus = parsed.data.active ? "active" : "draft";
    const pool = systemPool();

    const updatedRes = await pool.query<{ slug: string }>(
      `UPDATE public.agents
       SET status = $1,
           config = jsonb_set(coalesce(config, '{}'::jsonb), '{botActive}', $2::jsonb),
           updated_at = now()
       WHERE id = $3 AND organization_id = $4
       RETURNING slug`,
      [nextStatus, JSON.stringify(parsed.data.active), parsed.data.agentId, org.id],
    );

    const updatedSlug = updatedRes.rows[0]?.slug;
    if (!updatedSlug) {
      return { ok: false, error: "Agente não encontrado." };
    }

    await pool.query(
      `UPDATE public.whatsapp_instances
       SET bot_enabled = $1,
           updated_at = now()
       WHERE organization_id = $2
         AND (agent_id = $3 OR (agent_id IS NULL AND $4 = 'atendimento'))`,
      [parsed.data.active, org.id, parsed.data.agentId, updatedSlug],
    );

    revalidatePath(`/app/${parsed.data.orgSlug}/agentes`);
    revalidatePath(`/app/${parsed.data.orgSlug}/whatsapp`);
    revalidatePath(`/app/${parsed.data.orgSlug}/dashboard`);
    return { ok: true, data: { status: nextStatus } };
  } catch (err) {
    logError("agents.alternarStatusAgenteAction", err);
    return { ok: false, error: "Erro ao alterar status." };
  }
}

export async function excluirAgenteAction(
  input: z.infer<typeof excluirAgenteSchema>,
): Promise<ActionResult> {
  try {
    const parsed = excluirAgenteSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
    }

    const { org } = await requireOrgRole({
      orgSlug: parsed.data.orgSlug,
      roles: ["owner", "admin"],
    });
    const supabase = await createClient();

    const { count } = await supabase
      .from("agents")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", org.id);

    if ((count ?? 0) <= 1) {
      return {
        ok: false,
        error: "Você precisa manter pelo menos 1 agente ativo no workspace.",
      };
    }

    const { error } = await supabase
      .from("agents")
      .delete()
      .eq("id", parsed.data.agentId)
      .eq("organization_id", org.id);

    if (error) {
      logError("agents.excluirAgente", error);
      return { ok: false, error: "Não foi possível excluir este agente." };
    }

    revalidatePath(`/app/${parsed.data.orgSlug}/agentes`);
    revalidatePath(`/app/${parsed.data.orgSlug}/whatsapp`);
    revalidatePath(`/app/${parsed.data.orgSlug}/conversas`);
    revalidatePath(`/app/${parsed.data.orgSlug}/dashboard`);
    return { ok: true };
  } catch (err) {
    logError("agents.excluirAgenteAction", err);
    return { ok: false, error: "Erro ao excluir agente." };
  }
}
