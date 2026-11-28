"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import type { ActionResult } from "@/lib/action-result";
import { requireOrgMember, requireOrgRole } from "@/lib/auth/guards";
import { logError } from "@/lib/logger";
import { createClient } from "@/lib/supabase/server";
import {
  atualizarStatusRegistroSchema,
  atualizarStatusReservaSchema,
  criarBloqueioDataSchema,
  criarRegistroAgenteSchema,
  criarReservaManualSchema,
  excluirRegistroAgenteSchema,
  removerBloqueioDataSchema,
  salvarHorariosSchema,
} from "./schema";

export async function salvarHorariosFuncionamentoAction(
  input: z.infer<typeof salvarHorariosSchema>,
): Promise<ActionResult> {
  try {
    const parsed = salvarHorariosSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Horários inválidos." };
    }

    const { org } = await requireOrgRole({
      orgSlug: parsed.data.orgSlug,
      roles: ["owner", "admin"],
    });
    const supabase = await createClient();

    const rows = parsed.data.rules.map((r) => ({
      organization_id: org.id,
      day_of_week: r.dayOfWeek,
      is_active: r.isActive,
      start_time: `${r.startTime}:00`,
      end_time: `${r.endTime}:00`,
      slot_duration_minutes: r.slotDurationMinutes,
      updated_at: new Date().toISOString(),
    }));

    const { error } = await supabase
      .from("availability_rules")
      .upsert(rows, { onConflict: "organization_id,day_of_week" });

    if (error) {
      logError("agenda.salvarHorarios", error);
      return { ok: false, error: "Não foi possível salvar os horários de atendimento." };
    }

    revalidatePath(`/app/${parsed.data.orgSlug}/agenda`);
    return { ok: true };
  } catch (err) {
    logError("agenda.salvarHorariosFuncionamentoAction", err);
    return { ok: false, error: "Erro inesperado ao salvar horários." };
  }
}

export async function criarReservaManualAction(
  input: z.infer<typeof criarReservaManualSchema>,
): Promise<ActionResult<{ protocol: string }>> {
  try {
    const parsed = criarReservaManualSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados da reserva inválidos." };
    }

    const { org } = await requireOrgMember({ orgSlug: parsed.data.orgSlug });
    const supabase = await createClient();

    const { data: existing } = await supabase
      .from("appointments")
      .select("id, scheduled_time")
      .eq("organization_id", org.id)
      .eq("scheduled_date", parsed.data.scheduledDate)
      .in("status", ["confirmed", "pending"]);

    const conflict = (existing ?? []).some(
      (a) => a.scheduled_time.slice(0, 5) === parsed.data.scheduledTime,
    );
    if (conflict) {
      return { ok: false, error: "Já existe um compromisso ativo nesse dia e horário." };
    }

    const protocol = `AG-${Date.now().toString(36).toUpperCase()}`;
    const phoneDigits = parsed.data.clientPhone.replace(/\D/g, "") || parsed.data.clientPhone;

    const { error } = await supabase.from("appointments").insert({
      organization_id: org.id,
      protocol,
      agent_id: parsed.data.agentId || null,
      category: parsed.data.category ?? "atendimento",
      metadata: parsed.data.metadata ?? {},
      client_name: parsed.data.clientName,
      client_phone: phoneDigits,
      service_name: parsed.data.serviceName,
      scheduled_date: parsed.data.scheduledDate,
      scheduled_time: `${parsed.data.scheduledTime}:00`,
      duration_minutes: 60,
      status: "confirmed",
      notes: parsed.data.notes?.trim() || null,
    });

    if (error) {
      logError("agenda.criarReservaManual", error);
      return { ok: false, error: "Não foi possível salvar o compromisso." };
    }

    revalidatePath(`/app/${parsed.data.orgSlug}/agenda`);
    revalidatePath(`/app/${parsed.data.orgSlug}/dashboard`);
    return { ok: true, data: { protocol } };
  } catch (err) {
    logError("agenda.criarReservaManualAction", err);
    return { ok: false, error: "Erro ao criar compromisso." };
  }
}

export async function atualizarStatusReservaAction(
  input: z.infer<typeof atualizarStatusReservaSchema>,
): Promise<ActionResult> {
  try {
    const parsed = atualizarStatusReservaSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
    }

    const { org } = await requireOrgMember({ orgSlug: parsed.data.orgSlug });
    const supabase = await createClient();

    const { error } = await supabase
      .from("appointments")
      .update({
        status: parsed.data.status,
        updated_at: new Date().toISOString(),
      })
      .eq("id", parsed.data.appointmentId)
      .eq("organization_id", org.id);

    if (error) {
      logError("agenda.atualizarStatusReserva", error);
      return { ok: false, error: "Erro ao atualizar status do compromisso." };
    }

    revalidatePath(`/app/${parsed.data.orgSlug}/agenda`);
    revalidatePath(`/app/${parsed.data.orgSlug}/dashboard`);
    return { ok: true };
  } catch (err) {
    logError("agenda.atualizarStatusReservaAction", err);
    return { ok: false, error: "Erro ao atualizar compromisso." };
  }
}

export async function criarBloqueioDataAction(
  input: z.infer<typeof criarBloqueioDataSchema>,
): Promise<ActionResult<{ id: string }>> {
  try {
    const parsed = criarBloqueioDataSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Data inválida." };
    }

    const { org } = await requireOrgRole({
      orgSlug: parsed.data.orgSlug,
      roles: ["owner", "admin"],
    });
    const supabase = await createClient();

    const { data, error } = await supabase
      .from("blocked_dates")
      .upsert(
        {
          organization_id: org.id,
          blocked_date: parsed.data.blockedDate,
          reason: parsed.data.reason?.trim() || null,
        },
        { onConflict: "organization_id,blocked_date" },
      )
      .select("id")
      .single();

    if (error || !data) {
      logError("agenda.criarBloqueioData", error);
      return { ok: false, error: "Não foi possível bloquear essa data." };
    }

    revalidatePath(`/app/${parsed.data.orgSlug}/agenda`);
    return { ok: true, data: { id: data.id } };
  } catch (err) {
    logError("agenda.criarBloqueioDataAction", err);
    return { ok: false, error: "Erro ao bloquear data." };
  }
}

export async function removerBloqueioDataAction(
  input: z.infer<typeof removerBloqueioDataSchema>,
): Promise<ActionResult> {
  try {
    const parsed = removerBloqueioDataSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
    }

    const { org } = await requireOrgRole({
      orgSlug: parsed.data.orgSlug,
      roles: ["owner", "admin"],
    });
    const supabase = await createClient();

    const { error } = await supabase
      .from("blocked_dates")
      .delete()
      .eq("id", parsed.data.blockId)
      .eq("organization_id", org.id);

    if (error) {
      logError("agenda.removerBloqueioData", error);
      return { ok: false, error: "Não foi possível remover o bloqueio." };
    }

    revalidatePath(`/app/${parsed.data.orgSlug}/agenda`);
    return { ok: true };
  } catch (err) {
    logError("agenda.removerBloqueioDataAction", err);
    return { ok: false, error: "Erro ao remover bloqueio." };
  }
}

export async function criarRegistroAgenteAction(
  input: z.infer<typeof criarRegistroAgenteSchema>,
): Promise<ActionResult<{ id: string }>> {
  try {
    const parsed = criarRegistroAgenteSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados do registro inválidos." };
    }

    const { org } = await requireOrgMember({ orgSlug: parsed.data.orgSlug });
    const supabase = await createClient();
    const rawPhone = parsed.data.contactPhone?.trim() || "";
    const phoneDigits = rawPhone.replace(/\D/g, "") || rawPhone || null;

    const { data, error } = await supabase
      .from("agent_records")
      .insert({
        organization_id: org.id,
        agent_id: parsed.data.agentId || null,
        record_type: parsed.data.recordType,
        title: parsed.data.title,
        contact_name: parsed.data.contactName?.trim() || null,
        contact_phone: phoneDigits,
        summary: parsed.data.summary?.trim() || null,
        data: parsed.data.data ?? {},
        status: parsed.data.status ?? "aberto",
        due_date: parsed.data.dueDate ? parsed.data.dueDate : null,
        due_time: parsed.data.dueTime ? `${parsed.data.dueTime}:00` : null,
      })
      .select("id")
      .single();

    if (error || !data) {
      logError("agenda.criarRegistroAgente", error);
      return { ok: false, error: "Não foi possível salvar o registro." };
    }

    revalidatePath(`/app/${parsed.data.orgSlug}/agenda`);
    revalidatePath(`/app/${parsed.data.orgSlug}/dashboard`);
    return { ok: true, data: { id: data.id } };
  } catch (err) {
    logError("agenda.criarRegistroAgenteAction", err);
    return { ok: false, error: "Erro ao criar registro." };
  }
}

export async function atualizarStatusRegistroAction(
  input: z.infer<typeof atualizarStatusRegistroSchema>,
): Promise<ActionResult> {
  try {
    const parsed = atualizarStatusRegistroSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
    }

    const { org } = await requireOrgMember({ orgSlug: parsed.data.orgSlug });
    const supabase = await createClient();

    const { error } = await supabase
      .from("agent_records")
      .update({
        status: parsed.data.status,
        updated_at: new Date().toISOString(),
      })
      .eq("id", parsed.data.recordId)
      .eq("organization_id", org.id);

    if (error) {
      logError("agenda.atualizarStatusRegistro", error);
      return { ok: false, error: "Não foi possível atualizar o registro." };
    }

    revalidatePath(`/app/${parsed.data.orgSlug}/agenda`);
    revalidatePath(`/app/${parsed.data.orgSlug}/dashboard`);
    return { ok: true };
  } catch (err) {
    logError("agenda.atualizarStatusRegistroAction", err);
    return { ok: false, error: "Erro ao atualizar status do registro." };
  }
}

export async function excluirRegistroAgenteAction(
  input: z.infer<typeof excluirRegistroAgenteSchema>,
): Promise<ActionResult> {
  try {
    const parsed = excluirRegistroAgenteSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
    }

    const { org } = await requireOrgMember({ orgSlug: parsed.data.orgSlug });
    const supabase = await createClient();

    const { error } = await supabase
      .from("agent_records")
      .delete()
      .eq("id", parsed.data.recordId)
      .eq("organization_id", org.id);

    if (error) {
      logError("agenda.excluirRegistroAgente", error);
      return { ok: false, error: "Não foi possível excluir este registro." };
    }

    revalidatePath(`/app/${parsed.data.orgSlug}/agenda`);
    revalidatePath(`/app/${parsed.data.orgSlug}/dashboard`);
    return { ok: true };
  } catch (err) {
    logError("agenda.excluirRegistroAgenteAction", err);
    return { ok: false, error: "Erro ao excluir registro." };
  }
}
