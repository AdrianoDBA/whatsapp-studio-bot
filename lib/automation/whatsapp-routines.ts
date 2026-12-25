import { executarLembretesAgendaDono } from "@/lib/automation/owner-agenda-reminders";
import { systemPool } from "@/lib/automation/pg";
import { logError } from "@/lib/logger";
import { runLgpdRetentionPurge } from "@/lib/security/lgpd";
import { enviarMensagemWhatsApp } from "@/lib/whatsapp/send";

/**
 * Computes UTC epoch ms for a Brazilian wall-clock date/time (`America/Sao_Paulo`, UTC-03:00).
 */
export function brazilDateTimeToUtcMs(ymd: string, hhmmss: string): number {
  const timePart = hhmmss.slice(0, 5) || "00:00";
  return Date.parse(`${ymd}T${timePart}:00-03:00`);
}

export function estaNaJanelaLembrete(params: {
  scheduledDate: string;
  scheduledTime: string;
  nowMs: number;
  targetHours: number;
  toleranceMinutes: number;
}): boolean {
  const targetMs = brazilDateTimeToUtcMs(params.scheduledDate, params.scheduledTime);
  if (!Number.isFinite(targetMs)) return false;
  const diffMinutes = (targetMs - params.nowMs) / 60_000;
  const center = params.targetHours * 60;
  return (
    diffMinutes >= center - params.toleranceMinutes &&
    diffMinutes <= center + params.toleranceMinutes
  );
}

export function formatarMensagemLembrete(params: {
  clientName: string;
  serviceName: string;
  scheduledDate: string;
  scheduledTime: string;
  tipo: "24h" | "2h";
}): string {
  const timeStr = params.scheduledTime.slice(0, 5);
  const [y, m, d] = params.scheduledDate.split("-");
  const dateBr = d && m && y ? `${d}/${m}/${y}` : params.scheduledDate;

  if (params.tipo === "2h") {
    return (
      `Olá ${params.clientName}! Tudo bem?\n` +
      `Passando para lembrar que hoje (${dateBr}) às *${timeStr}* é o seu horário de *${params.serviceName}*.\n` +
      `Estamos te esperando!`
    );
  }

  return (
    `Olá ${params.clientName}! Passando para confirmar seu agendamento de *${params.serviceName}* ` +
    `amanhã, dia *${dateBr}* às *${timeStr}*.\n` +
    `Caso precise remarcar ou tenha qualquer dúvida, é só responder por aqui!`
  );
}

export function formatarMensagemFollowup(params: { contactName: string | null }): string {
  const nome = params.contactName?.trim() || "por aí";
  return (
    `Olá ${nome}! Passando rapidinho para saber se ficou alguma dúvida sobre nosso atendimento ou valores. ` +
    `Se quiser, posso verificar os horários livres desta semana para você.`
  );
}

/**
 * Executes automated WhatsApp reminders (24h and 2h before confirmed appointments)
 * and 24h follow-ups for inactive leads. Safe and idempotent; never throws.
 */
export async function executarRotinasWhatsApp(): Promise<{
  reminders24h: number;
  reminders2h: number;
  followups: number;
  ownerMorningBriefings: number;
  ownerAdvanceReminders: number;
}> {
  const stats = {
    reminders24h: 0,
    reminders2h: 0,
    followups: 0,
    ownerMorningBriefings: 0,
    ownerAdvanceReminders: 0,
  };
  const pool = systemPool();
  const nowMs = Date.now();

  try {
    // 1. Lembretes 24h e 2h antes de agendamentos confirmados
    const apRes = await pool.query(
      `SELECT a.id, a.organization_id, a.client_name, a.client_phone, a.service_name,
              a.scheduled_date::text AS scheduled_date, a.scheduled_time::text AS scheduled_time,
              a.conversation_id, a.reminder_24h_sent_at, a.reminder_2h_sent_at
       FROM public.appointments a
       JOIN public.whatsapp_instances wi ON wi.organization_id = a.organization_id
       WHERE a.status = 'confirmed'
         AND wi.bot_enabled = true
         AND wi.auto_reminders_enabled = true
         AND (a.reminder_24h_sent_at IS NULL OR a.reminder_2h_sent_at IS NULL)
         AND a.scheduled_date >= (CURRENT_DATE - INTERVAL '1 day')
         AND a.scheduled_date <= (CURRENT_DATE + INTERVAL '3 days')
       ORDER BY a.scheduled_date ASC, a.scheduled_time ASC
       LIMIT 100`,
    );

    for (const ap of apRes.rows) {
      if (
        !ap.reminder_24h_sent_at &&
        estaNaJanelaLembrete({
          scheduledDate: ap.scheduled_date,
          scheduledTime: ap.scheduled_time,
          nowMs,
          targetHours: 24,
          toleranceMinutes: 60,
        })
      ) {
        const text = formatarMensagemLembrete({
          clientName: ap.client_name,
          serviceName: ap.service_name,
          scheduledDate: ap.scheduled_date,
          scheduledTime: ap.scheduled_time,
          tipo: "24h",
        });
        const sent = await enviarMensagemWhatsApp({
          organizationId: ap.organization_id,
          to: ap.client_phone,
          text,
        });
        if (sent.ok) {
          stats.reminders24h += 1;
          await pool.query(
            `UPDATE public.appointments SET reminder_24h_sent_at = now() WHERE id = $1`,
            [ap.id],
          );
          if (ap.conversation_id) {
            await pool.query(
              `INSERT INTO public.whatsapp_messages (organization_id, conversation_id, direction, sender_type, content, provider_msg_id)
               VALUES ($1, $2, 'outbound', 'ai', $3, $4)`,
              [ap.organization_id, ap.conversation_id, text, sent.messageId ?? null],
            );
          }
        }
      }

      if (
        !ap.reminder_2h_sent_at &&
        estaNaJanelaLembrete({
          scheduledDate: ap.scheduled_date,
          scheduledTime: ap.scheduled_time,
          nowMs,
          targetHours: 2,
          toleranceMinutes: 35,
        })
      ) {
        const text = formatarMensagemLembrete({
          clientName: ap.client_name,
          serviceName: ap.service_name,
          scheduledDate: ap.scheduled_date,
          scheduledTime: ap.scheduled_time,
          tipo: "2h",
        });
        const sent = await enviarMensagemWhatsApp({
          organizationId: ap.organization_id,
          to: ap.client_phone,
          text,
        });
        if (sent.ok) {
          stats.reminders2h += 1;
          await pool.query(
            `UPDATE public.appointments SET reminder_2h_sent_at = now() WHERE id = $1`,
            [ap.id],
          );
          if (ap.conversation_id) {
            await pool.query(
              `INSERT INTO public.whatsapp_messages (organization_id, conversation_id, direction, sender_type, content, provider_msg_id)
               VALUES ($1, $2, 'outbound', 'ai', $3, $4)`,
              [ap.organization_id, ap.conversation_id, text, sent.messageId ?? null],
            );
          }
        }
      }
    }

    // 2. Follow-up automático 24h após última resposta sem retorno do cliente
    const leadRes = await pool.query(
      `SELECT c.id, c.organization_id, c.contact_jid, c.contact_phone, c.contact_name
       FROM public.whatsapp_conversations c
       JOIN public.whatsapp_instances wi ON wi.organization_id = c.organization_id
       WHERE wi.bot_enabled = true
         AND wi.auto_followup_enabled = true
         AND c.bot_paused = false
         AND c.followup_sent_at IS NULL
         AND c.contact_jid NOT LIKE '%@g.us'
         AND c.lead_stage IN ('novo', 'orcamento')
         AND c.last_message_at BETWEEN (now() - INTERVAL '48 hours') AND (now() - INTERVAL '24 hours')
         AND NOT EXISTS (
           SELECT 1
           FROM public.contacts ct
           WHERE ct.organization_id = c.organization_id
             AND (
               ct.phone = regexp_replace(c.contact_phone, '\\D', '', 'g')
               OR ct.phone_last8 = right(regexp_replace(c.contact_phone, '\\D', '', 'g'), 8)
             )
             AND (
               ct.category IN ('familiar', 'amigo', 'colega')
               OR ct.bot_mode IN ('pessoal', 'avisar_dono', 'silencioso')
               OR NULLIF(TRIM(COALESCE(ct.relationship_label, '')), '') IS NOT NULL
             )
         )
         AND EXISTS (
           SELECT 1
           FROM public.whatsapp_messages m
           WHERE m.conversation_id = c.id
           ORDER BY m.created_at DESC
           LIMIT 1
         )
         AND (
           SELECT m.direction
           FROM public.whatsapp_messages m
           WHERE m.conversation_id = c.id
           ORDER BY m.created_at DESC
           LIMIT 1
         ) = 'outbound'
       LIMIT 30`,
    );

    for (const conv of leadRes.rows) {
      const text = formatarMensagemFollowup({ contactName: conv.contact_name });
      const sent = await enviarMensagemWhatsApp({
        organizationId: conv.organization_id,
        to: conv.contact_jid || conv.contact_phone,
        text,
      });
      if (sent.ok) {
        stats.followups += 1;
        await pool.query(
          `UPDATE public.whatsapp_conversations
           SET followup_sent_at = now(), last_message_preview = $1, updated_at = now()
           WHERE id = $2`,
          [text.slice(0, 200), conv.id],
        );
        await pool.query(
          `INSERT INTO public.whatsapp_messages (organization_id, conversation_id, direction, sender_type, content, provider_msg_id)
           VALUES ($1, $2, 'outbound', 'ai', $3, $4)`,
          [conv.organization_id, conv.id, text, sent.messageId ?? null],
        );
      }
    }
    // 3. Lembretes proativos da agenda pessoal do dono (resumo matinal + antecedências configuradas)
    const ownerStats = await executarLembretesAgendaDono(pool);
    stats.ownerMorningBriefings = ownerStats.morningBriefings;
    stats.ownerAdvanceReminders = ownerStats.advanceReminders;

    // 4. Expurgo automático diário de retenção LGPD (Art. 15–16)
    await runLgpdRetentionPurge(pool).catch((lgpdErr) => {
      logError("whatsapp.routines.lgpdPurge", lgpdErr);
    });
  } catch (err) {
    logError("whatsapp.routines", err);
  }

  return stats;
}
