"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import type { ActionResult } from "@/lib/action-result";
import {
  addDaysIso,
  loadUnifiedOwnerAgenda,
  normalizeReminderMinutesList,
  type UnifiedCalendarEvent,
} from "@/lib/agenda/unified-calendar";
import { requireOrgMember, requireOrgRole } from "@/lib/auth/guards";
import { formatOwnerMorningBriefing } from "@/lib/automation/owner-agenda-reminders";
import { systemPool } from "@/lib/automation/pg";
import { logError } from "@/lib/logger";
import { validateIcsCalendarUrl } from "@/lib/personal/ics-parser";
import { getNowPartsInTimezone } from "@/lib/personal/personal-context";
import { createClient } from "@/lib/supabase/server";
import { notificarDonoWhatsApp } from "@/lib/whatsapp/send";
import {
  atualizarStatusRegistroSchema,
  atualizarStatusReservaSchema,
  criarBloqueioDataSchema,
  criarRegistroAgenteSchema,
  criarReservaManualSchema,
  excluirRegistroAgenteSchema,
  ownerAgendaSettingsSchema,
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
      return {
        ok: false,
        error: parsed.error.issues[0]?.message ?? "Dados do registro inválidos.",
      };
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

export type AgendaPreviewResult = {
  startDateIso: string;
  endDateIso: string;
  events: UnifiedCalendarEvent[];
  sourcesStatus: {
    atendeaiCount: number;
    icsCount: number;
    macosCount: number;
    macosWarning: string | null;
  };
};

export async function salvarConfiguracaoAvisosAgendaAction(
  input: z.infer<typeof ownerAgendaSettingsSchema>,
): Promise<ActionResult> {
  try {
    const parsed = ownerAgendaSettingsSchema.safeParse(input);
    if (!parsed.success) {
      return {
        ok: false,
        error: parsed.error.issues[0]?.message ?? "Configurações de avisos inválidas.",
      };
    }

    const icsRaw = parsed.data.icsCalendarUrl.trim();
    if (icsRaw) {
      const check = validateIcsCalendarUrl(icsRaw);
      if (!check.ok) {
        return { ok: false, error: check.error };
      }
    }

    const { org } = await requireOrgRole({
      orgSlug: parsed.data.orgSlug,
      roles: ["owner", "admin"],
    });
    const supabase = await createClient();

    const minutes = normalizeReminderMinutesList(parsed.data.ownerReminderMinutes);
    const { error } = await supabase.from("owner_personal_settings").upsert(
      {
        organization_id: org.id,
        owner_reminders_enabled: parsed.data.ownerRemindersEnabled,
        owner_reminder_minutes: minutes,
        owner_morning_briefing_enabled: parsed.data.ownerMorningBriefingEnabled,
        owner_morning_briefing_time: parsed.data.ownerMorningBriefingTime,
        ics_calendar_url: icsRaw || null,
        use_macos_calendar: parsed.data.useMacosCalendar,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "organization_id" },
    );

    if (error) {
      logError("agenda.salvarConfiguracaoAvisos", error);
      return { ok: false, error: "Não foi possível salvar suas configurações de avisos." };
    }

    revalidatePath(`/app/${parsed.data.orgSlug}/agenda`);
    revalidatePath(`/app/${parsed.data.orgSlug}/contatos`);
    return { ok: true };
  } catch (err) {
    logError("agenda.salvarConfiguracaoAvisosAgendaAction", err);
    return { ok: false, error: "Erro inesperado ao salvar configurações de avisos." };
  }
}

export async function testarLeituraAgendaUnificadaAction(input: {
  orgSlug: string;
}): Promise<ActionResult<AgendaPreviewResult>> {
  try {
    const { org } = await requireOrgRole({
      orgSlug: input.orgSlug,
      roles: ["owner", "admin"],
    });
    const pool = systemPool();
    const nowInfo = getNowPartsInTimezone(new Date(), "America/Sao_Paulo");
    const loaded = await loadUnifiedOwnerAgenda({
      pool,
      organizationId: org.id,
      startDateIso: nowInfo.dateIso,
      endDateIso: addDaysIso(nowInfo.dateIso, 7),
      bypassCache: true,
    });
    return {
      ok: true,
      data: {
        startDateIso: loaded.startDateIso,
        endDateIso: loaded.endDateIso,
        events: loaded.events,
        sourcesStatus: loaded.sourcesStatus,
      },
    };
  } catch (err) {
    logError("agenda.testarLeituraAgendaUnificadaAction", err);
    return { ok: false, error: "Não foi possível ler sua agenda unificada agora." };
  }
}

export async function enviarTesteAvisoAgendaAction(input: {
  orgSlug: string;
}): Promise<ActionResult<{ sentEvents: number }>> {
  try {
    const { org } = await requireOrgRole({
      orgSlug: input.orgSlug,
      roles: ["owner", "admin"],
    });
    const pool = systemPool();
    const loaded = await loadUnifiedOwnerAgenda({
      pool,
      organizationId: org.id,
      bypassCache: true,
    });
    const nowInfo = getNowPartsInTimezone(new Date(), loaded.settings.timezone);
    const todayEvents = loaded.events.filter((ev) => ev.dateIso === nowInfo.dateIso);
    const ownerName = loaded.settings.owner_display_name?.trim() || "chefe";
    const text = `${formatOwnerMorningBriefing({
      ownerName,
      dateIso: nowInfo.dateIso,
      weekdayPt: nowInfo.weekdayPt,
      events: todayEvents,
    })}\n\n_Mensagem de teste enviada pela tela de Agenda do AtendeAI._`;

    const sent = await notificarDonoWhatsApp({
      organizationId: org.id,
      kind: "agenda_reminder",
      text,
    });
    if (!sent.ok) {
      return { ok: false, error: sent.error };
    }
    return { ok: true, data: { sentEvents: todayEvents.length } };
  } catch (err) {
    logError("agenda.enviarTesteAvisoAgendaAction", err);
    return { ok: false, error: "Erro ao enviar aviso de teste no WhatsApp." };
  }
}
