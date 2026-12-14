"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import type { ActionResult } from "@/lib/action-result";
import { requireOrgRole } from "@/lib/auth/guards";
import { systemPool } from "@/lib/automation/pg";
import { logError } from "@/lib/logger";
import { normalizeRoutingText } from "./routing";
import {
  definirAgenteEntradaSchema,
  removerMembroEquipeSchema,
  salvarPausaTakeoverSchema,
  salvarResetInatividadeSchema,
  vincularMembroEquipeSchema,
} from "./team-schema";

const PROTECTED_CATEGORIES = new Set(["familia", "amigo"]);

export async function vincularMembroEquipeAction(
  input: z.infer<typeof vincularMembroEquipeSchema>,
): Promise<ActionResult> {
  try {
    const parsed = vincularMembroEquipeSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
    }

    const { org } = await requireOrgRole({
      orgSlug: parsed.data.orgSlug,
      roles: ["owner", "admin"],
    });

    const cleanKeywords = Array.from(
      new Set(
        parsed.data.keywords.map((k) => normalizeRoutingText(k)).filter((k) => k.length >= 2),
      ),
    ).slice(0, 30);

    const cleanCategories = Array.from(
      new Set(
        parsed.data.contactCategories
          .map((c) => normalizeRoutingText(c))
          .filter((c) => c.length > 0 && !PROTECTED_CATEGORIES.has(c)),
      ),
    ).slice(0, 15);

    const pool = systemPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      const instCheck = await client.query<{ id: string }>(
        `SELECT id FROM public.whatsapp_instances WHERE id = $1 AND organization_id = $2 LIMIT 1`,
        [parsed.data.instanceId, org.id],
      );
      if (!instCheck.rows[0]) {
        await client.query("ROLLBACK");
        return { ok: false, error: "Número de WhatsApp não encontrado neste workspace." };
      }

      const agentCheck = await client.query<{ id: string }>(
        `SELECT id FROM public.agents WHERE id = $1 AND organization_id = $2 LIMIT 1`,
        [parsed.data.agentId, org.id],
      );
      if (!agentCheck.rows[0]) {
        await client.query("ROLLBACK");
        return { ok: false, error: "Agente não encontrado neste workspace." };
      }

      if (parsed.data.role === "entry") {
        await client.query(
          `UPDATE public.whatsapp_instance_agents
           SET role = 'specialist', updated_at = now()
           WHERE instance_id = $1 AND organization_id = $2 AND role = 'entry' AND agent_id <> $3`,
          [parsed.data.instanceId, org.id, parsed.data.agentId],
        );
        await client.query(
          `UPDATE public.whatsapp_instances
           SET agent_id = $1, updated_at = now()
           WHERE id = $2 AND organization_id = $3`,
          [parsed.data.agentId, parsed.data.instanceId, org.id],
        );
      }

      await client.query(
        `INSERT INTO public.whatsapp_instance_agents (
           organization_id, instance_id, agent_id, role, routing_hint,
           keywords, contact_categories, priority, is_enabled
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (instance_id, agent_id) DO UPDATE SET
           role = EXCLUDED.role,
           routing_hint = COALESCE(EXCLUDED.routing_hint, public.whatsapp_instance_agents.routing_hint),
           keywords = EXCLUDED.keywords,
           contact_categories = EXCLUDED.contact_categories,
           priority = EXCLUDED.priority,
           is_enabled = EXCLUDED.is_enabled,
           updated_at = now()`,
        [
          org.id,
          parsed.data.instanceId,
          parsed.data.agentId,
          parsed.data.role,
          parsed.data.routingHint?.trim() || null,
          cleanKeywords,
          cleanCategories,
          parsed.data.priority,
          parsed.data.isEnabled,
        ],
      );

      await client.query("COMMIT");
    } catch (txErr) {
      await client.query("ROLLBACK");
      throw txErr;
    } finally {
      client.release();
    }

    revalidatePath(`/app/${parsed.data.orgSlug}/whatsapp`);
    revalidatePath(`/app/${parsed.data.orgSlug}/agentes`);
    return { ok: true };
  } catch (err) {
    logError("whatsapp.vincularMembroEquipeAction", err);
    return { ok: false, error: "Não foi possível salvar o membro na equipe deste número." };
  }
}

export async function definirAgenteEntradaAction(
  input: z.infer<typeof definirAgenteEntradaSchema>,
): Promise<ActionResult> {
  try {
    const parsed = definirAgenteEntradaSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
    }

    const { org } = await requireOrgRole({
      orgSlug: parsed.data.orgSlug,
      roles: ["owner", "admin"],
    });
    const pool = systemPool();
    const client = await pool.connect();

    try {
      await client.query("BEGIN");

      await client.query(
        `UPDATE public.whatsapp_instances
         SET agent_id = $1, updated_at = now()
         WHERE id = $2 AND organization_id = $3`,
        [parsed.data.agentId, parsed.data.instanceId, org.id],
      );

      if (parsed.data.agentId) {
        await client.query(
          `UPDATE public.whatsapp_instance_agents
           SET role = 'specialist', updated_at = now()
           WHERE instance_id = $1 AND organization_id = $2 AND role = 'entry' AND agent_id <> $3`,
          [parsed.data.instanceId, org.id, parsed.data.agentId],
        );

        await client.query(
          `INSERT INTO public.whatsapp_instance_agents (
             organization_id, instance_id, agent_id, role, routing_hint, priority, is_enabled
           )
           VALUES ($1, $2, $3, 'entry', 'Recepção inicial e triagem do número', 0, true)
           ON CONFLICT (instance_id, agent_id) DO UPDATE SET
             role = 'entry',
             is_enabled = true,
             updated_at = now()`,
          [org.id, parsed.data.instanceId, parsed.data.agentId],
        );
      } else {
        await client.query(
          `UPDATE public.whatsapp_instance_agents
           SET role = 'specialist', updated_at = now()
           WHERE instance_id = $1 AND organization_id = $2 AND role = 'entry'`,
          [parsed.data.instanceId, org.id],
        );
      }

      await client.query("COMMIT");
    } catch (txErr) {
      await client.query("ROLLBACK");
      throw txErr;
    } finally {
      client.release();
    }

    revalidatePath(`/app/${parsed.data.orgSlug}/whatsapp`);
    revalidatePath(`/app/${parsed.data.orgSlug}/agentes`);
    return { ok: true };
  } catch (err) {
    logError("whatsapp.definirAgenteEntradaAction", err);
    return { ok: false, error: "Não foi possível definir o agente de recepção do número." };
  }
}

export async function removerMembroEquipeAction(
  input: z.infer<typeof removerMembroEquipeSchema>,
): Promise<ActionResult> {
  try {
    const parsed = removerMembroEquipeSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
    }

    const { org } = await requireOrgRole({
      orgSlug: parsed.data.orgSlug,
      roles: ["owner", "admin"],
    });
    const pool = systemPool();

    const check = await pool.query<{ role: string }>(
      `SELECT role FROM public.whatsapp_instance_agents
       WHERE instance_id = $1 AND agent_id = $2 AND organization_id = $3 LIMIT 1`,
      [parsed.data.instanceId, parsed.data.agentId, org.id],
    );

    if (check.rows[0]?.role === "entry") {
      return {
        ok: false,
        error: "Escolha outro agente de Recepção antes de remover este.",
      };
    }

    await pool.query(
      `DELETE FROM public.whatsapp_instance_agents
       WHERE instance_id = $1 AND agent_id = $2 AND organization_id = $3`,
      [parsed.data.instanceId, parsed.data.agentId, org.id],
    );

    revalidatePath(`/app/${parsed.data.orgSlug}/whatsapp`);
    revalidatePath(`/app/${parsed.data.orgSlug}/agentes`);
    return { ok: true };
  } catch (err) {
    logError("whatsapp.removerMembroEquipeAction", err);
    return { ok: false, error: "Não foi possível remover o especialista deste número." };
  }
}

export async function salvarResetInatividadeAction(
  input: z.infer<typeof salvarResetInatividadeSchema>,
): Promise<ActionResult> {
  try {
    const parsed = salvarResetInatividadeSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
    }

    const { org } = await requireOrgRole({
      orgSlug: parsed.data.orgSlug,
      roles: ["owner", "admin"],
    });
    const pool = systemPool();

    await pool.query(
      `UPDATE public.whatsapp_instances
       SET inactivity_reset_hours = $1, updated_at = now()
       WHERE id = $2 AND organization_id = $3`,
      [parsed.data.inactivityResetHours, parsed.data.instanceId, org.id],
    );

    revalidatePath(`/app/${parsed.data.orgSlug}/whatsapp`);
    return { ok: true };
  } catch (err) {
    logError("whatsapp.salvarResetInatividadeAction", err);
    return { ok: false, error: "Não foi possível salvar o tempo de retorno para a recepção." };
  }
}

export async function salvarPausaTakeoverAction(
  input: z.infer<typeof salvarPausaTakeoverSchema>,
): Promise<ActionResult> {
  try {
    const parsed = salvarPausaTakeoverSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
    }

    const { org } = await requireOrgRole({
      orgSlug: parsed.data.orgSlug,
      roles: ["owner", "admin"],
    });
    const pool = systemPool();

    await pool.query(
      `UPDATE public.whatsapp_instances
       SET human_takeover_pause_minutes = $1, updated_at = now()
       WHERE id = $2 AND organization_id = $3`,
      [parsed.data.humanTakeoverPauseMinutes, parsed.data.instanceId, org.id],
    );

    revalidatePath(`/app/${parsed.data.orgSlug}/whatsapp`);
    return { ok: true };
  } catch (err) {
    logError("whatsapp.salvarPausaTakeoverAction", err);
    return { ok: false, error: "Não foi possível salvar o tempo de pausa ao assumir no celular." };
  }
}
