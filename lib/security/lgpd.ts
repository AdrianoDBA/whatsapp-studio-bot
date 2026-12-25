import type pg from "pg";
import { recordSecurityAuditEvent } from "./audit-log";
import { maskPhone } from "./pii-redactor";

export type LgpdRetentionPurgeSummary = {
  organizationsChecked: number;
  messagesDeleted: number;
  runsDeleted: number;
  agendaNotificationsDeleted: number;
};

export type DataSubjectExportBundle = {
  schemaVersion: "lgpd-export-v1";
  exportedAt: string;
  legalBasis: string;
  organizationId: string;
  queryMasked: string;
  contacts: Array<Record<string, unknown>>;
  conversations: Array<Record<string, unknown>>;
  messages: Array<Record<string, unknown>>;
  appointments: Array<Record<string, unknown>>;
  agentRecords: Array<Record<string, unknown>>;
};

export type DataSubjectErasureSummary = {
  contactsAnonymized: number;
  conversationsCleared: number;
  messagesErased: number;
  appointmentsAnonymized: number;
  agentRecordsAnonymized: number;
};

function normalizeLookupDigits(raw: string): { digits: string; last8: string } {
  const digits = raw.replace(/\D/g, "");
  return {
    digits,
    last8: digits.length >= 8 ? digits.slice(-8) : digits,
  };
}

/**
 * Exports all records belonging to a data subject (LGPD Art. 18, II & V —
 * confirmation, access, and portability) strictly scoped to `organizationId`.
 */
export async function exportDataSubjectBundle(params: {
  pool: pg.Pool;
  organizationId: string;
  phoneOrId: string;
  actorUserId?: string | null;
}): Promise<DataSubjectExportBundle> {
  const raw = params.phoneOrId.trim();
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw);
  const { digits, last8 } = normalizeLookupDigits(raw);

  const contactsRes = isUuid
    ? await params.pool.query(
        `SELECT id, name, nickname, phone, category, relationship_label, bot_mode,
                birthday::text AS birthday, personal_notes, lgpd_consent_status,
                lgpd_opt_out_at, lgpd_anonymized_at, created_at, updated_at
         FROM public.contacts
         WHERE organization_id = $1 AND id = $2`,
        [params.organizationId, raw],
      )
    : await params.pool.query(
        `SELECT id, name, nickname, phone, category, relationship_label, bot_mode,
                birthday::text AS birthday, personal_notes, lgpd_consent_status,
                lgpd_opt_out_at, lgpd_anonymized_at, created_at, updated_at
         FROM public.contacts
         WHERE organization_id = $1 AND (phone = $2 OR phone_last8 = $3)`,
        [params.organizationId, digits, last8],
      );

  const phoneCandidates = new Set<string>();
  const last8Candidates = new Set<string>();
  if (digits.length >= 8) {
    phoneCandidates.add(digits);
    last8Candidates.add(last8);
  }
  for (const row of contactsRes.rows) {
    const p = String(row.phone ?? "").replace(/\D/g, "");
    if (p.length >= 8) {
      phoneCandidates.add(p);
      last8Candidates.add(p.slice(-8));
    }
  }

  const phonesArr = Array.from(phoneCandidates);
  const last8Arr = Array.from(last8Candidates);

  if (phonesArr.length === 0) {
    await recordSecurityAuditEvent({
      organizationId: params.organizationId,
      actorUserId: params.actorUserId ?? null,
      actorType: "owner",
      eventType: "lgpd.export",
      severity: "info",
      targetRef: isUuid ? `id:${raw.slice(0, 8)}` : maskPhone(raw),
      summary: "Consulta de portabilidade LGPD concluída sem registros correspondentes.",
    });
    return {
      schemaVersion: "lgpd-export-v1",
      exportedAt: new Date().toISOString(),
      legalBasis: "LGPD (Lei nº 13.709/2018) — Art. 18, II e V (Acesso e Portabilidade)",
      organizationId: params.organizationId,
      queryMasked: isUuid ? `id:${raw.slice(0, 8)}…` : maskPhone(raw),
      contacts: contactsRes.rows as Array<Record<string, unknown>>,
      conversations: [],
      messages: [],
      appointments: [],
      agentRecords: [],
    };
  }

  const [convsRes, aptsRes, recsRes] = await Promise.all([
    params.pool.query(
      `SELECT id, contact_phone, contact_name, lead_stage, lead_notes, bot_paused,
              pause_reason, lgpd_opted_out, lgpd_notice_sent_at, last_message_at, created_at
       FROM public.whatsapp_conversations
       WHERE organization_id = $1
         AND (contact_phone = ANY($2::text[]) OR right(regexp_replace(contact_phone, '\\D', '', 'g'), 8) = ANY($3::text[]))`,
      [params.organizationId, phonesArr, last8Arr],
    ),
    params.pool.query(
      `SELECT id, protocol, client_name, client_phone, service_name,
              scheduled_date::text AS scheduled_date, scheduled_time::text AS scheduled_time,
              duration_minutes, category, status, notes, created_at
       FROM public.appointments
       WHERE organization_id = $1
         AND (client_phone = ANY($2::text[]) OR right(regexp_replace(client_phone, '\\D', '', 'g'), 8) = ANY($3::text[]))`,
      [params.organizationId, phonesArr, last8Arr],
    ),
    params.pool.query(
      `SELECT id, record_type, title, contact_name, contact_phone, summary, data, status, created_at
       FROM public.agent_records
       WHERE organization_id = $1
         AND contact_phone IS NOT NULL
         AND (contact_phone = ANY($2::text[]) OR right(regexp_replace(contact_phone, '\\D', '', 'g'), 8) = ANY($3::text[]))`,
      [params.organizationId, phonesArr, last8Arr],
    ),
  ]);

  const convIds = convsRes.rows.map((r) => String(r.id));
  const msgsRes =
    convIds.length > 0
      ? await params.pool.query(
          `SELECT id, conversation_id, direction, sender_type, agent_name, content, created_at
           FROM public.whatsapp_messages
           WHERE organization_id = $1 AND conversation_id = ANY($2::uuid[])
           ORDER BY created_at ASC`,
          [params.organizationId, convIds],
        )
      : { rows: [] };

  const maskedTarget = isUuid ? `id:${raw.slice(0, 8)}…` : maskPhone(raw);
  await recordSecurityAuditEvent({
    organizationId: params.organizationId,
    actorUserId: params.actorUserId ?? null,
    actorType: "owner",
    eventType: "lgpd.export",
    severity: "info",
    targetRef: maskedTarget,
    summary: `Exportação LGPD gerada (${contactsRes.rows.length} contato(s), ${convsRes.rows.length} conversa(s), ${msgsRes.rows.length} msg(s)).`,
    metadata: {
      contacts: contactsRes.rows.length,
      conversations: convsRes.rows.length,
      messages: msgsRes.rows.length,
      appointments: aptsRes.rows.length,
      agentRecords: recsRes.rows.length,
    },
  });

  return {
    schemaVersion: "lgpd-export-v1",
    exportedAt: new Date().toISOString(),
    legalBasis: "LGPD (Lei nº 13.709/2018) — Art. 18, II e V (Acesso e Portabilidade)",
    organizationId: params.organizationId,
    queryMasked: maskedTarget,
    contacts: contactsRes.rows as Array<Record<string, unknown>>,
    conversations: convsRes.rows as Array<Record<string, unknown>>,
    messages: msgsRes.rows as Array<Record<string, unknown>>,
    appointments: aptsRes.rows as Array<Record<string, unknown>>,
    agentRecords: recsRes.rows as Array<Record<string, unknown>>,
  };
}

/**
 * Atomically anonymizes/erases a data subject's personal data across all
 * workspace tables (LGPD Art. 18, IV & VI) while preserving aggregate metrics.
 */
export async function anonymizeOrEraseDataSubject(params: {
  pool: pg.Pool;
  organizationId: string;
  phoneOrId: string;
  actorUserId?: string | null;
  reason?: string;
}): Promise<DataSubjectErasureSummary> {
  const raw = params.phoneOrId.trim();
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw);
  const { digits, last8 } = normalizeLookupDigits(raw);

  const client = await params.pool.connect();
  try {
    await client.query("BEGIN");

    const contactsLookup = isUuid
      ? await client.query<{ id: string; phone: string }>(
          `SELECT id, phone FROM public.contacts WHERE organization_id = $1 AND id = $2`,
          [params.organizationId, raw],
        )
      : await client.query<{ id: string; phone: string }>(
          `SELECT id, phone FROM public.contacts WHERE organization_id = $1 AND (phone = $2 OR phone_last8 = $3)`,
          [params.organizationId, digits, last8],
        );

    const phoneCandidates = new Set<string>();
    const last8Candidates = new Set<string>();
    if (digits.length >= 8) {
      phoneCandidates.add(digits);
      last8Candidates.add(last8);
    }
    for (const r of contactsLookup.rows) {
      const p = String(r.phone ?? "").replace(/\D/g, "");
      if (p.length >= 8) {
        phoneCandidates.add(p);
        last8Candidates.add(p.slice(-8));
      }
    }

    const phonesArr = Array.from(phoneCandidates);
    const last8Arr = Array.from(last8Candidates);
    const summary: DataSubjectErasureSummary = {
      contactsAnonymized: 0,
      conversationsCleared: 0,
      messagesErased: 0,
      appointmentsAnonymized: 0,
      agentRecordsAnonymized: 0,
    };

    if (contactsLookup.rows.length > 0) {
      const contactIds = contactsLookup.rows.map((r) => r.id);
      const upd = await client.query(
        `UPDATE public.contacts
         SET name = 'Titular Anonimizado (LGPD)',
             nickname = NULL,
             relationship_label = NULL,
             birthday = NULL,
             personal_notes = NULL,
             phone = 'anon-' || substr(md5(id::text || now()::text), 1, 12),
             phone_last8 = NULL,
             bot_mode = 'silencioso',
             lgpd_consent_status = 'anonymized',
             lgpd_anonymized_at = now(),
             updated_at = now()
         WHERE organization_id = $1 AND id = ANY($2::uuid[])`,
        [params.organizationId, contactIds],
      );
      summary.contactsAnonymized = upd.rowCount ?? 0;
    }

    if (phonesArr.length > 0) {
      const convRes = await client.query<{ id: string }>(
        `SELECT id FROM public.whatsapp_conversations
         WHERE organization_id = $1
           AND (contact_phone = ANY($2::text[]) OR right(regexp_replace(contact_phone, '\\D', '', 'g'), 8) = ANY($3::text[]))`,
        [params.organizationId, phonesArr, last8Arr],
      );
      const convIds = convRes.rows.map((r) => r.id);

      if (convIds.length > 0) {
        const msgUpd = await client.query(
          `UPDATE public.whatsapp_messages
           SET content = '[Removido por solicitação LGPD]'
           WHERE organization_id = $1 AND conversation_id = ANY($2::uuid[])`,
          [params.organizationId, convIds],
        );
        summary.messagesErased = msgUpd.rowCount ?? 0;

        const convUpd = await client.query(
          `UPDATE public.whatsapp_conversations
           SET contact_name = 'Titular Anonimizado (LGPD)',
               contact_jid = 'anon@lgpd.invalid',
               contact_phone = 'anon-' || substr(md5(id::text || now()::text), 1, 12),
               last_message_preview = '[Anonimizado LGPD]',
               lead_notes = NULL,
               handoff_reason = NULL,
               handoff_summary = NULL,
               bot_paused = true,
               bot_paused_until = NULL,
               pause_reason = 'lgpd_erased',
               pause_detail = 'Dados anonimizados conforme LGPD Art. 18',
               lgpd_opted_out = true,
               unread_count = 0,
               updated_at = now()
           WHERE organization_id = $1 AND id = ANY($2::uuid[])`,
          [params.organizationId, convIds],
        );
        summary.conversationsCleared = convUpd.rowCount ?? 0;
      }

      const aptUpd = await client.query(
        `UPDATE public.appointments
         SET client_name = 'Titular Anonimizado (LGPD)',
             client_phone = 'anonimizado',
             notes = NULL,
             metadata = '{}'::jsonb,
             updated_at = now()
         WHERE organization_id = $1
           AND (client_phone = ANY($2::text[]) OR right(regexp_replace(client_phone, '\\D', '', 'g'), 8) = ANY($3::text[]))`,
        [params.organizationId, phonesArr, last8Arr],
      );
      summary.appointmentsAnonymized = aptUpd.rowCount ?? 0;

      const recUpd = await client.query(
        `UPDATE public.agent_records
         SET contact_name = 'Titular Anonimizado (LGPD)',
             contact_phone = NULL,
             summary = '[Anonimizado LGPD]',
             data = '{}'::jsonb,
             updated_at = now()
         WHERE organization_id = $1
           AND contact_phone IS NOT NULL
           AND (contact_phone = ANY($2::text[]) OR right(regexp_replace(contact_phone, '\\D', '', 'g'), 8) = ANY($3::text[]))`,
        [params.organizationId, phonesArr, last8Arr],
      );
      summary.agentRecordsAnonymized = recUpd.rowCount ?? 0;
    }

    await client.query("COMMIT");

    await recordSecurityAuditEvent({
      organizationId: params.organizationId,
      actorUserId: params.actorUserId ?? null,
      actorType: "owner",
      eventType: "lgpd.erasure",
      severity: "warn",
      targetRef: isUuid ? `id:${raw.slice(0, 8)}…` : maskPhone(raw),
      summary: `Anonimização/eliminação LGPD concluída (${summary.contactsAnonymized} contato(s), ${summary.messagesErased} msg(s), ${summary.appointmentsAnonymized} agenda(s)).`,
      metadata: {
        ...summary,
        reason: params.reason?.slice(0, 120) || "Solicitação do titular (Art. 18)",
      },
    });

    return summary;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Daily automatic data retention purge (LGPD Art. 15–16).
 * Deletes expired WhatsApp messages, completed/failed agent runs, and old
 * owner agenda notification dedupe keys according to each organization's policy.
 */
export async function runLgpdRetentionPurge(
  pool: pg.Pool,
  options?: { forceOrgId?: string },
): Promise<LgpdRetentionPurgeSummary> {
  const result: LgpdRetentionPurgeSummary = {
    organizationsChecked: 0,
    messagesDeleted: 0,
    runsDeleted: 0,
    agendaNotificationsDeleted: 0,
  };

  const settingsRes = options?.forceOrgId
    ? await pool.query<{
        organization_id: string;
        lgpd_retention_messages_days: number;
        lgpd_retention_runs_days: number;
        lgpd_last_purge_at: string | null;
      }>(
        `SELECT o.id AS organization_id,
                COALESCE(ops.lgpd_retention_messages_days, 180) AS lgpd_retention_messages_days,
                COALESCE(ops.lgpd_retention_runs_days, 90) AS lgpd_retention_runs_days,
                ops.lgpd_last_purge_at
         FROM public.organizations o
         LEFT JOIN public.owner_personal_settings ops ON ops.organization_id = o.id
         WHERE o.id = $1`,
        [options.forceOrgId],
      )
    : await pool.query<{
        organization_id: string;
        lgpd_retention_messages_days: number;
        lgpd_retention_runs_days: number;
        lgpd_last_purge_at: string | null;
      }>(
        `SELECT o.id AS organization_id,
                COALESCE(ops.lgpd_retention_messages_days, 180) AS lgpd_retention_messages_days,
                COALESCE(ops.lgpd_retention_runs_days, 90) AS lgpd_retention_runs_days,
                ops.lgpd_last_purge_at
         FROM public.organizations o
         LEFT JOIN public.owner_personal_settings ops ON ops.organization_id = o.id
         WHERE ops.lgpd_last_purge_at IS NULL
            OR ops.lgpd_last_purge_at < now() - interval '20 hours'`,
      );

  for (const row of settingsRes.rows) {
    result.organizationsChecked += 1;
    const msgDays = Number(row.lgpd_retention_messages_days ?? 180);
    const runDays = Number(row.lgpd_retention_runs_days ?? 90);
    let orgMsgs = 0;
    let orgRuns = 0;
    let orgNotifs = 0;

    if (msgDays > 0) {
      const delMsg = await pool.query(
        `DELETE FROM public.whatsapp_messages
         WHERE organization_id = $1
           AND created_at < now() - ($2 || ' days')::interval`,
        [row.organization_id, Math.max(30, Math.min(1825, Math.floor(msgDays)))],
      );
      orgMsgs = delMsg.rowCount ?? 0;
    }

    if (runDays > 0) {
      const delRuns = await pool.query(
        `DELETE FROM public.agent_runs
         WHERE organization_id = $1
           AND status IN ('succeeded', 'failed', 'cancelled')
           AND started_at < now() - ($2 || ' days')::interval`,
        [row.organization_id, Math.max(7, Math.min(365, Math.floor(runDays)))],
      );
      orgRuns = delRuns.rowCount ?? 0;
    }

    const delNotifs = await pool.query(
      `DELETE FROM public.owner_agenda_notifications
       WHERE organization_id = $1
         AND sent_at < now() - interval '30 days'`,
      [row.organization_id],
    );
    orgNotifs = delNotifs.rowCount ?? 0;

    await pool.query(
      `INSERT INTO public.owner_personal_settings (organization_id, lgpd_last_purge_at)
       VALUES ($1, now())
       ON CONFLICT (organization_id) DO UPDATE SET
         lgpd_last_purge_at = now()`,
      [row.organization_id],
    );

    result.messagesDeleted += orgMsgs;
    result.runsDeleted += orgRuns;
    result.agendaNotificationsDeleted += orgNotifs;

    if (orgMsgs > 0 || orgRuns > 0 || orgNotifs > 0 || options?.forceOrgId) {
      await recordSecurityAuditEvent({
        organizationId: row.organization_id,
        actorType: options?.forceOrgId ? "owner" : "system",
        eventType: "lgpd.retention_purge",
        severity: "info",
        summary: `Expurgo de retenção LGPD: ${orgMsgs} msg(s), ${orgRuns} execução(ões), ${orgNotifs} aviso(s) antigo(s).`,
        metadata: {
          msgRetentionDays: msgDays,
          runRetentionDays: runDays,
          messagesDeleted: orgMsgs,
          runsDeleted: orgRuns,
          agendaNotificationsDeleted: orgNotifs,
        },
      });
    }
  }

  return result;
}
