"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import type { ActionResult } from "@/lib/action-result";
import { requireOrgRole } from "@/lib/auth/guards";
import { logError } from "@/lib/logger";
import { createClient } from "@/lib/supabase/server";
import {
  atualizarServicoSchema,
  criarServicoSchema,
  removerServicoSchema,
} from "./schema";

export async function criarServicoAction(
  input: z.infer<typeof criarServicoSchema>,
): Promise<ActionResult<{ id: string }>> {
  try {
    const parsed = criarServicoSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados do serviço inválidos." };
    }

    const { org } = await requireOrgRole({
      orgSlug: parsed.data.orgSlug,
      roles: ["owner", "admin"],
    });
    const supabase = await createClient();

    const priceCents = Math.round(parsed.data.priceReais * 100);

    const { data, error } = await supabase
      .from("service_items")
      .insert({
        organization_id: org.id,
        name: parsed.data.name,
        description: parsed.data.description || null,
        price_cents: priceCents,
        duration_minutes: parsed.data.durationMinutes,
        is_addon: parsed.data.isAddon,
        is_active: true,
      })
      .select("id")
      .single();

    if (error || !data) {
      logError("services.criarServico", error);
      return { ok: false, error: "Não foi possível adicionar o serviço." };
    }

    revalidatePath(`/app/${parsed.data.orgSlug}/agentes/atendimento`);
    return { ok: true, data: { id: data.id } };
  } catch (err) {
    logError("services.criarServicoAction", err);
    return { ok: false, error: "Erro ao salvar serviço." };
  }
}

export async function atualizarServicoAction(
  input: z.infer<typeof atualizarServicoSchema>,
): Promise<ActionResult> {
  try {
    const parsed = atualizarServicoSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: "Dados inválidos." };
    }

    const { org } = await requireOrgRole({
      orgSlug: parsed.data.orgSlug,
      roles: ["owner", "admin"],
    });
    const supabase = await createClient();

    const { error } = await supabase
      .from("service_items")
      .update({ is_active: parsed.data.isActive, updated_at: new Date().toISOString() })
      .eq("id", parsed.data.serviceId)
      .eq("organization_id", org.id);

    if (error) {
      logError("services.atualizarServico", error);
      return { ok: false, error: "Não foi possível atualizar o serviço." };
    }

    revalidatePath(`/app/${parsed.data.orgSlug}/agentes/atendimento`);
    return { ok: true };
  } catch (err) {
    logError("services.atualizarServicoAction", err);
    return { ok: false, error: "Erro ao atualizar serviço." };
  }
}

export async function removerServicoAction(
  input: z.infer<typeof removerServicoSchema>,
): Promise<ActionResult> {
  try {
    const parsed = removerServicoSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: "Dados inválidos." };
    }

    const { org } = await requireOrgRole({
      orgSlug: parsed.data.orgSlug,
      roles: ["owner", "admin"],
    });
    const supabase = await createClient();

    const { error } = await supabase
      .from("service_items")
      .delete()
      .eq("id", parsed.data.serviceId)
      .eq("organization_id", org.id);

    if (error) {
      logError("services.removerServico", error);
      return { ok: false, error: "Não foi possível remover o serviço." };
    }

    revalidatePath(`/app/${parsed.data.orgSlug}/agentes/atendimento`);
    return { ok: true };
  } catch (err) {
    logError("services.removerServicoAction", err);
    return { ok: false, error: "Erro ao remover serviço." };
  }
}
