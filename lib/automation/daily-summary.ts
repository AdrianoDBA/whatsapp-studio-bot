import { systemPool } from "@/lib/automation/pg";

export type DailySummaryConversation = {
  contactName: string;
  contactPhone: string;
  leadStage: string | null;
  botPaused: boolean;
  handoffStatus: string | null;
  lastMessagePreview: string | null;
  lastMessageAt: string | null;
};

export type DailySummaryAppointment = {
  clientName: string;
  serviceName: string;
  scheduledDate: string;
  scheduledTime: string;
  status: string;
};

export type DailySummaryRecord = {
  recordType: string;
  title: string;
  status: string;
  contactName: string | null;
};

export type DailySummarySnapshot = {
  dataReferenciaBr: string;
  conversasAtivasHoje: number;
  mensagensRecebidasHoje: number;
  mensagensEnviadasHoje: number;
  aguardandoHumano: number;
  agendamentosProximos: number;
  registrosCriadosHoje: number;
  tarefasComputadorHoje: {
    total: number;
    succeeded: number;
    failed: number;
  };
  conversas: DailySummaryConversation[];
  agendamentos: DailySummaryAppointment[];
  registros: DailySummaryRecord[];
};

function formatBrDate(isoDate: string): string {
  const parts = isoDate.slice(0, 10).split("-");
  if (parts.length !== 3) return isoDate;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

/**
 * Formats a collected daily attendance snapshot into a clean WhatsApp message
 * (used both as a deterministic 1-click preview/test and as fallback if needed).
 */
export function formatarResumoDiarioTexto(snap: DailySummarySnapshot): string {
  const lines: string[] = [
    `📊 *Resumo Diário dos Atendimentos — ${snap.dataReferenciaBr}*`,
    "",
    `• *Conversas ativas hoje:* ${snap.conversasAtivasHoje}`,
    `• *Mensagens:* ${snap.mensagensRecebidasHoje} recebida(s) | ${snap.mensagensEnviadasHoje} enviada(s)`,
    `• *Aguardando humano / pausadas:* ${snap.aguardandoHumano}`,
    `• *Agendamentos confirmados (hoje/amanhã):* ${snap.agendamentosProximos}`,
    `• *Registros/chamados abertos hoje:* ${snap.registrosCriadosHoje}`,
  ];

  if (snap.tarefasComputadorHoje.total > 0) {
    lines.push(
      `• *Tarefas no Mac hoje:* ${snap.tarefasComputadorHoje.total} (${snap.tarefasComputadorHoje.succeeded} ok, ${snap.tarefasComputadorHoje.failed} falha)`,
    );
  }

  if (snap.conversas.length > 0) {
    lines.push("", "*Principais conversas de hoje:*");
    for (const c of snap.conversas.slice(0, 6)) {
      const flag = c.botPaused || c.handoffStatus === "requested" ? " 🟡 [Humano]" : "";
      const preview = c.lastMessagePreview
        ? c.lastMessagePreview.replace(/\s+/g, " ").slice(0, 75)
        : "";
      lines.push(`- *${c.contactName || c.contactPhone}*${flag}: ${preview || "sem prévia"}`);
    }
  }

  if (snap.agendamentos.length > 0) {
    lines.push("", "*Agenda de hoje e amanhã:*");
    for (const ap of snap.agendamentos.slice(0, 5)) {
      lines.push(
        `- ${formatBrDate(ap.scheduledDate)} às ${ap.scheduledTime.slice(0, 5)} · *${ap.clientName}* (${ap.serviceName})`,
      );
    }
  }

  if (snap.registros.length > 0) {
    lines.push("", "*Registros do dia:*");
    for (const r of snap.registros.slice(0, 5)) {
      lines.push(`- [${r.recordType}] ${r.title} (${r.status})`);
    }
  }

  if (
    snap.conversasAtivasHoje === 0 &&
    snap.agendamentosProximos === 0 &&
    snap.registrosCriadosHoje === 0
  ) {
    lines.push(
      "",
      "Nenhum atendimento novo registrado hoje até este momento. Tudo tranquilo e operacional! ✅",
    );
  }

  return lines.join("\n");
}

/**
 * Queries today's real operational data (conversations, messages, handoffs,
 * appointments, records, and Mac tasks) using America/Sao_Paulo local calendar date.
 */
export async function coletarDadosResumoDiario(
  organizationId: string,
): Promise<DailySummarySnapshot> {
  const pool = systemPool();

  const dateRes = await pool.query<{ br_today: string }>(
    `SELECT to_char((now() AT TIME ZONE 'America/Sao_Paulo')::date, 'YYYY-MM-DD') AS br_today`,
  );
  const brToday = dateRes.rows[0]?.br_today || new Date().toISOString().slice(0, 10);

  const [convRes, msgRes, handoffRes, apptRes, recRes, macRes] = await Promise.all([
    pool.query<{
      contact_name: string | null;
      contact_phone: string;
      lead_stage: string | null;
      bot_paused: boolean;
      handoff_status: string | null;
      last_message_preview: string | null;
      last_message_at: string | null;
    }>(
      `SELECT contact_name, contact_phone, lead_stage, bot_paused, handoff_status,
              last_message_preview, last_message_at::text
       FROM public.whatsapp_conversations
       WHERE organization_id = $1
         AND (last_message_at AT TIME ZONE 'America/Sao_Paulo')::date = ($2::date)
       ORDER BY last_message_at DESC
       LIMIT 15`,
      [organizationId, brToday],
    ),
    pool.query<{ direction: string; total: string }>(
      `SELECT direction, count(*)::text AS total
       FROM public.whatsapp_messages
       WHERE organization_id = $1
         AND (created_at AT TIME ZONE 'America/Sao_Paulo')::date = ($2::date)
       GROUP BY direction`,
      [organizationId, brToday],
    ),
    pool.query<{ total: string }>(
      `SELECT count(*)::text AS total
       FROM public.whatsapp_conversations
       WHERE organization_id = $1
         AND (bot_paused = true OR handoff_status = 'requested')`,
      [organizationId],
    ),
    pool.query<{
      client_name: string;
      service_name: string;
      scheduled_date: string;
      scheduled_time: string;
      status: string;
    }>(
      `SELECT client_name, service_name, scheduled_date::text, scheduled_time::text, status
       FROM public.appointments
       WHERE organization_id = $1
         AND status = 'confirmed'
         AND scheduled_date BETWEEN ($2::date) AND ($2::date + INTERVAL '1 day')::date
       ORDER BY scheduled_date ASC, scheduled_time ASC
       LIMIT 10`,
      [organizationId, brToday],
    ),
    pool.query<{
      record_type: string;
      title: string;
      status: string;
      contact_name: string | null;
    }>(
      `SELECT record_type, title, status, contact_name
       FROM public.agent_records
       WHERE organization_id = $1
         AND (created_at AT TIME ZONE 'America/Sao_Paulo')::date = ($2::date)
       ORDER BY created_at DESC
       LIMIT 10`,
      [organizationId, brToday],
    ),
    pool.query<{ status: string; total: string }>(
      `SELECT status, count(*)::text AS total
       FROM public.local_task_runs
       WHERE organization_id = $1
         AND mode = 'real'
         AND (created_at AT TIME ZONE 'America/Sao_Paulo')::date = ($2::date)
       GROUP BY status`,
      [organizationId, brToday],
    ),
  ]);

  let inbound = 0;
  let outbound = 0;
  for (const row of msgRes.rows) {
    if (row.direction === "inbound") inbound = Number(row.total) || 0;
    if (row.direction === "outbound") outbound = Number(row.total) || 0;
  }

  let macTotal = 0;
  let macOk = 0;
  let macFail = 0;
  for (const row of macRes.rows) {
    const n = Number(row.total) || 0;
    macTotal += n;
    if (row.status === "succeeded") macOk += n;
    else if (row.status === "failed" || row.status === "timeout") macFail += n;
  }

  return {
    dataReferenciaBr: formatBrDate(brToday),
    conversasAtivasHoje: convRes.rows.length,
    mensagensRecebidasHoje: inbound,
    mensagensEnviadasHoje: outbound,
    aguardandoHumano: Number(handoffRes.rows[0]?.total ?? 0),
    agendamentosProximos: apptRes.rows.length,
    registrosCriadosHoje: recRes.rows.length,
    tarefasComputadorHoje: {
      total: macTotal,
      succeeded: macOk,
      failed: macFail,
    },
    conversas: convRes.rows.map((r) => ({
      contactName: r.contact_name || r.contact_phone,
      contactPhone: r.contact_phone,
      leadStage: r.lead_stage,
      botPaused: r.bot_paused,
      handoffStatus: r.handoff_status,
      lastMessagePreview: r.last_message_preview,
      lastMessageAt: r.last_message_at,
    })),
    agendamentos: apptRes.rows.map((a) => ({
      clientName: a.client_name,
      serviceName: a.service_name,
      scheduledDate: a.scheduled_date,
      scheduledTime: a.scheduled_time,
      status: a.status,
    })),
    registros: recRes.rows.map((rec) => ({
      recordType: rec.record_type,
      title: rec.title,
      status: rec.status,
      contactName: rec.contact_name,
    })),
  };
}
