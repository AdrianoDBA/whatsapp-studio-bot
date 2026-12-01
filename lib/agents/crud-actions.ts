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
import type { TablesUpdate } from "@/types/supabase";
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
        routing_hint: parsed.data.routingHint?.trim() || null,
        signature_enabled: parsed.data.signatureEnabled,
        signature_label: parsed.data.signatureLabel?.trim() || null,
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

    if (parsed.data.instanceBinding?.instanceId) {
      const pool = systemPool();
      const binding = parsed.data.instanceBinding;
      if (binding.role === "entry") {
        await pool.query(
          `UPDATE public.whatsapp_instance_agents
           SET role = 'specialist', updated_at = now()
           WHERE instance_id = $1 AND organization_id = $2 AND role = 'entry'`,
          [binding.instanceId, org.id],
        );
        await pool.query(
          `UPDATE public.whatsapp_instances
           SET agent_id = $1, updated_at = now()
           WHERE id = $2 AND organization_id = $3`,
          [created.id, binding.instanceId, org.id],
        );
      }

      await pool.query(
        `INSERT INTO public.whatsapp_instance_agents (
           organization_id, instance_id, agent_id, role, routing_hint, keywords, contact_categories, priority, is_enabled
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true)
         ON CONFLICT (instance_id, agent_id) DO UPDATE SET
           role = EXCLUDED.role,
           routing_hint = EXCLUDED.routing_hint,
           keywords = EXCLUDED.keywords,
           contact_categories = EXCLUDED.contact_categories,
           is_enabled = true,
           updated_at = now()`,
        [
          org.id,
          binding.instanceId,
          created.id,
          binding.role,
          parsed.data.routingHint?.trim() || parsed.data.description?.trim() || null,
          binding.keywords,
          binding.contactCategories,
          binding.role === "entry" ? 0 : 100,
        ],
      );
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

    const updatePayload: TablesUpdate<"agents"> = {
      name: parsed.data.name,
      description: parsed.data.description?.trim() || null,
      system_prompt: parsed.data.systemPrompt,
      tools,
      updated_at: new Date().toISOString(),
    };

    if (parsed.data.routingHint !== undefined) {
      updatePayload.routing_hint = parsed.data.routingHint.trim() || null;
    }
    if (parsed.data.signatureEnabled !== undefined) {
      updatePayload.signature_enabled = parsed.data.signatureEnabled;
    }
    if (parsed.data.signatureLabel !== undefined) {
      updatePayload.signature_label = parsed.data.signatureLabel.trim() || null;
    }

    const { data: updated, error } = await supabase
      .from("agents")
      .update(updatePayload)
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

    const affectedInstances = await pool.query<{ id: string }>(
      `SELECT DISTINCT wi.id
       FROM public.whatsapp_instances wi
       LEFT JOIN public.whatsapp_instance_agents wia
         ON wia.instance_id = wi.id AND wia.agent_id = $2
       WHERE wi.organization_id = $1
         AND (wi.agent_id = $2 OR wia.agent_id = $2 OR (wi.agent_id IS NULL AND $3 = 'atendimento'))`,
      [org.id, parsed.data.agentId, updatedSlug],
    );

    for (const inst of affectedInstances.rows) {
      if (parsed.data.active) {
        await pool.query(
          `UPDATE public.whatsapp_instances SET bot_enabled = true, updated_at = now()
           WHERE id = $1 AND organization_id = $2`,
          [inst.id, org.id],
        );
      } else {
        // Keep the number ON if another active, enabled agent remains on its team.
        const remainingRes = await pool.query<{ cnt: string }>(
          `SELECT count(*)::text AS cnt
           FROM public.whatsapp_instance_agents wia
           JOIN public.agents a ON a.id = wia.agent_id
           WHERE wia.instance_id = $1
             AND wia.is_enabled = true
             AND a.status = 'active'
             AND a.id <> $2`,
          [inst.id, parsed.data.agentId],
        );
        const remaining = Number(remainingRes.rows[0]?.cnt ?? "0");
        if (remaining === 0) {
          await pool.query(
            `UPDATE public.whatsapp_instances SET bot_enabled = false, updated_at = now()
             WHERE id = $1 AND organization_id = $2`,
            [inst.id, org.id],
          );
        }
      }
    }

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
