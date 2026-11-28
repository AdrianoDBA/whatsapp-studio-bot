"use server";

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/action-result";
import { getModel } from "@/lib/ai/catalog";
import { requireOrgRole } from "@/lib/auth/guards";
import { systemPool } from "@/lib/automation/pg";
import { logError } from "@/lib/logger";
import { type AlterarModeloAgenteInput, alterarModeloAgenteSchema } from "./model-schema";

/**
 * Atualiza o modelo de linguagem de um agente (ex: Gemini Gratuito -> GPT/Claude ou vice-versa),
 * marcando `config.customModel = true` para que futuras semeaduras preservem a escolha.
 */
export async function alterarModeloAgenteAction(
  input: AlterarModeloAgenteInput,
): Promise<ActionResult<{ modelId: string; label: string }>> {
  try {
    const parsed = alterarModeloAgenteSchema.safeParse(input);
    if (!parsed.success) {
      return {
        ok: false,
        error: parsed.error.issues[0]?.message ?? "Dados inválidos para troca de modelo.",
      };
    }

    const { org } = await requireOrgRole({
      orgSlug: parsed.data.orgSlug,
      roles: ["owner", "admin"],
    });

    const ficha = getModel(parsed.data.modelId);
    if (!ficha) {
      return { ok: false, error: "Modelo não encontrado no catálogo oficial." };
    }

    const pool = systemPool();
    const res = await pool.query(
      `UPDATE public.agents
       SET model = $1,
           config = jsonb_set(coalesce(config, '{}'::jsonb), '{customModel}', 'true'::jsonb),
           updated_at = now()
       WHERE id = $2 AND organization_id = $3
       RETURNING slug`,
      [parsed.data.modelId, parsed.data.agentId, org.id],
    );

    if (res.rowCount === 0) {
      return { ok: false, error: "Agente não encontrado neste workspace." };
    }

    const slug = res.rows[0].slug as string;
    revalidatePath(`/app/${parsed.data.orgSlug}/agentes`);
    revalidatePath(`/app/${parsed.data.orgSlug}/agentes/${slug}`);
    revalidatePath(`/app/${parsed.data.orgSlug}/dashboard`);

    return { ok: true, data: { modelId: ficha.id, label: ficha.label } };
  } catch (err) {
    logError("agents.alterarModeloAgenteAction", err);
    return { ok: false, error: "Não foi possível atualizar o modelo agora." };
  }
}
