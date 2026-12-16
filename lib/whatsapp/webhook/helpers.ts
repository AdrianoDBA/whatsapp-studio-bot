import type { systemPool } from "@/lib/automation/pg";
import { logError } from "@/lib/logger";
import { cancelarDebounceWhatsApp } from "@/lib/whatsapp/debounce";
import type { WhatsAppIncomingMedia } from "@/lib/whatsapp/media";
import type { InstanceTeamRole } from "@/lib/whatsapp/routing";
import { notificarDonoWhatsApp } from "@/lib/whatsapp/send";
import {
  type InstanceRouteRow,
  MAX_MEDIA_BASE64_LEN,
  type TeamMemberWithRaw,
  type WebhookAgentRow,
  type WebhookIncomingBody,
} from "./types";

/** Normalizes a WhatsApp JID or phone string to digits when possible. */
export function normalizeContactPhone(from: string): string {
  const base = from.split("@")[0]?.split(":")[0] || from;
  return base.replace(/\D/g, "") || base;
}

/** Matches two phone strings on full digits or last 10 digits (BR 9th-digit tolerant). */
export function phonesMatchForOwner(a: string, b: string): boolean {
  const da = a.replace(/\D/g, "");
  const db = b.replace(/\D/g, "");
  if (da.length < 10 || db.length < 10) return false;
  return da === db || da.slice(-10) === db.slice(-10);
}

/** Clamps human-takeover pause minutes to the supported range `[0, 10080]`. */
export function sanitizePauseMinutes(raw: number | null | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 120;
  return Math.min(10080, Math.max(0, Math.trunc(raw)));
}

/** Pauses a conversation flagged as external bot/loop and alerts the owner (1h cooldown). */
export async function pausarPorBotLoop(
  pool: ReturnType<typeof systemPool>,
  params: {
    organizationId: string;
    conversationId: string;
    contactName: string;
    contactPhone: string;
    debounceKey: string;
    lastLoopAlertAt: string | null | undefined;
  },
  reason: string,
  opts?: { pauseMinutes?: number | null },
): Promise<void> {
  cancelarDebounceWhatsApp(params.debounceKey);

  const pauseMinutes =
    typeof opts?.pauseMinutes === "number" &&
    Number.isFinite(opts.pauseMinutes) &&
    opts.pauseMinutes > 0
      ? Math.trunc(opts.pauseMinutes)
      : null;
  const pausedUntilIso = pauseMinutes
    ? new Date(Date.now() + pauseMinutes * 60_000).toISOString()
    : null;

  await pool.query(
    `UPDATE public.whatsapp_conversations
     SET bot_paused = true,
         bot_paused_until = $4,
         pause_reason = 'bot_loop',
         pause_detail = $1,
         updated_at = now()
     WHERE id = $2 AND organization_id = $3`,
    [reason.slice(0, 240), params.conversationId, params.organizationId, pausedUntilIso],
  );

  const lastAlertMs = params.lastLoopAlertAt ? Date.parse(params.lastLoopAlertAt) : 0;
  const alertCooldownElapsed = !lastAlertMs || Date.now() - lastAlertMs >= 60 * 60_000;
  if (!alertCooldownElapsed) return;

  const alertClaim = await pool.query<{ id: string }>(
    `UPDATE public.whatsapp_conversations
     SET last_loop_alert_at = now()
     WHERE id = $1
       AND (last_loop_alert_at IS NULL OR last_loop_alert_at <= now() - interval '60 minutes')
     RETURNING id`,
    [params.conversationId],
  );
  if (alertClaim.rows.length === 0) return;

  const label = params.contactName?.trim() || params.contactPhone;
  const durationLine = pauseMinutes
    ? `O bot ficou em silêncio e foi pausado por ${pauseMinutes} minutos (reativa automaticamente depois).`
    : "O bot ficou em silêncio e foi pausado nessa conversa para evitar vai-e-vem de respostas.";
  await notificarDonoWhatsApp({
    organizationId: params.organizationId,
    kind: "handoff",
    text: [
      "🤖 *Bot externo / loop bloqueado automaticamente*",
      "",
      `Contato: *${label}* (+${params.contactPhone})`,
      `Motivo: ${reason}`,
      "",
      durationLine,
      `• Para reativar agora: envie \`/bot ${params.contactPhone}\` aqui no seu chat pessoal`,
      `• Para silenciar sempre: envie \`/silenciar ${params.contactPhone}\` ou clique em *"Silenciar sempre"* na Inbox.`,
    ].join("\n"),
  }).catch((err) => logError("whatsapp.botLoopAlert", err));
}

/** Resolve active team members scoped to a WhatsApp instance, with legacy fallback. */
export async function loadInstanceTeam(
  pool: ReturnType<typeof systemPool>,
  opts: {
    organizationId: string;
    instanceId?: string | null;
    instanceAgentId?: string | null;
  },
): Promise<{
  members: TeamMemberWithRaw[];
  entryAgent: WebhookAgentRow | null;
}> {
  const members: TeamMemberWithRaw[] = [];
  let entryAgent: WebhookAgentRow | null = null;

  if (opts.instanceId) {
    const teamRes = await pool.query(
      `SELECT wia.id AS binding_id, wia.instance_id, wia.role, wia.routing_hint AS binding_hint,
              wia.keywords, wia.contact_categories, wia.priority, wia.is_enabled,
              a.*
       FROM public.whatsapp_instance_agents wia
       JOIN public.agents a ON a.id = wia.agent_id
       WHERE wia.organization_id = $1 AND wia.instance_id = $2
       ORDER BY (wia.role = 'entry') DESC, wia.priority ASC, a.created_at ASC`,
      [opts.organizationId, opts.instanceId],
    );

    for (const row of teamRes.rows) {
      const typedRow = row as unknown as WebhookAgentRow;
      const member: TeamMemberWithRaw = {
        id: String(row.binding_id),
        instanceId: String(row.instance_id),
        agentId: String(row.id),
        agentSlug: String(row.slug),
        agentName: String(row.name),
        agentDescription: row.description ? String(row.description) : null,
        role: (row.role === "entry" ? "entry" : "specialist") as InstanceTeamRole,
        routingHint: row.binding_hint
          ? String(row.binding_hint)
          : row.routing_hint
            ? String(row.routing_hint)
            : null,
        keywords: Array.isArray(row.keywords) ? row.keywords.map(String) : [],
        contactCategories: Array.isArray(row.contact_categories)
          ? row.contact_categories.map(String)
          : [],
        priority: Number(row.priority ?? 100),
        isEnabled: Boolean(row.is_enabled),
        status: String(row.status),
        signatureEnabled: Boolean(row.signature_enabled),
        signatureLabel: row.signature_label ? String(row.signature_label) : null,
        rawAgent: typedRow,
      };
      if (member.isEnabled && member.status === "active") {
        members.push(member);
        if (member.role === "entry" && !entryAgent) {
          entryAgent = typedRow;
        }
      }
    }
  }

  if (!entryAgent) {
    entryAgent = await resolveActiveWebhookAgent(pool, {
      organizationId: opts.organizationId,
      instanceAgentId: opts.instanceAgentId,
    });
  }

  return { members, entryAgent };
}

/** Resolve the first active agent for a WhatsApp conversation/instance in priority order. */
export async function resolveActiveWebhookAgent(
  pool: ReturnType<typeof systemPool>,
  opts: {
    organizationId: string;
    activeAgentId?: string | null;
    instanceAgentId?: string | null;
  },
) {
  const candidateAgentIds = [opts.activeAgentId, opts.instanceAgentId].filter((id): id is string =>
    Boolean(id),
  );

  for (const candidateId of candidateAgentIds) {
    const candRes = await pool.query<WebhookAgentRow>(
      `SELECT * FROM public.agents WHERE id = $1 AND organization_id = $2 AND status = 'active' LIMIT 1`,
      [candidateId, opts.organizationId],
    );
    if (candRes.rows[0]) {
      return candRes.rows[0];
    }
  }

  const fallbackRes = await pool.query<WebhookAgentRow>(
    `SELECT *
     FROM public.agents
     WHERE organization_id = $1 AND status = 'active'
     ORDER BY (slug = 'atendimento') DESC, created_at ASC
     LIMIT 1`,
    [opts.organizationId],
  );
  return fallbackRes.rows[0] ?? null;
}

export type ParsedIncomingPayload = {
  from: string;
  resolvedPhoneRaw: string;
  incomingText: string;
  sessionId: string;
  senderName: string;
  providerMsgId: string | null;
  isCloudApi: boolean;
  isSelfChat: boolean;
  isGroup: boolean;
  isFromMe: boolean;
  gatewayPhoneDigits: string;
  senderParticipant: string;
  groupParticipantsCount: number | null;
  groupSubject: string;
  inlineMedia: WhatsAppIncomingMedia | null;
  cloudMediaRef: { id: string; kind: "audio" | "image"; caption?: string } | null;
};

/** Parses Baileys Gateway or Meta Cloud API webhook payload into a unified structure. */
export function parseIncomingWebhookPayload(body: WebhookIncomingBody): ParsedIncomingPayload {
  let from = "";
  let resolvedPhoneRaw = "";
  let incomingText = "";
  let sessionId = "default";
  let senderName = "Cliente";
  let providerMsgId: string | null = null;
  let isCloudApi = false;
  let isSelfChat = false;
  let isGroup = false;
  let isFromMe = false;
  let gatewayPhoneDigits = "";
  let senderParticipant = "";
  let groupParticipantsCount: number | null = null;
  let groupSubject = "";
  let inlineMedia: WhatsAppIncomingMedia | null = null;
  let cloudMediaRef: { id: string; kind: "audio" | "image"; caption?: string } | null = null;

  if (body.from && (body.text || body.message || body.media)) {
    from = String(body.from);
    resolvedPhoneRaw = body.resolvedPhone ? String(body.resolvedPhone) : "";
    incomingText =
      typeof body.text === "string" ? body.text : body.text?.body || body.message?.body || "";
    sessionId = String(body.sessionId || body.profile || "default");
    isSelfChat = Boolean(body.is_self_chat);
    isGroup = Boolean(body.is_group) || from.includes("@g.us");
    isFromMe = Boolean(body.from_me);
    gatewayPhoneDigits = String(body.phone_number_id || body.phoneNumberId || "").replace(
      /\D/g,
      "",
    );
    senderParticipant = body.sender_participant ? String(body.sender_participant) : "";
    groupParticipantsCount =
      typeof body.group_participants_count === "number" ? body.group_participants_count : null;
    groupSubject = body.group_subject ? String(body.group_subject) : "";
    senderName = String(body.name || (isSelfChat ? "Você" : "Cliente"));
    providerMsgId = body.id ? String(body.id) : null;

    if (
      typeof body.media?.base64 === "string" &&
      body.media.base64.length > 0 &&
      body.media.base64.length <= MAX_MEDIA_BASE64_LEN &&
      (body.media.kind === "audio" || body.media.kind === "image")
    ) {
      const expectedPrefix = body.media.kind === "audio" ? "audio/" : "image/";
      const rawMime = String(
        body.media.mimeType || (body.media.kind === "audio" ? "audio/ogg" : "image/jpeg"),
      )
        .trim()
        .toLowerCase();
      const safeMime = rawMime.startsWith(expectedPrefix)
        ? rawMime
        : body.media.kind === "audio"
          ? "audio/ogg"
          : "image/jpeg";
      inlineMedia = {
        kind: body.media.kind,
        mimeType: safeMime,
        base64: body.media.base64,
      };
    }
  } else {
    const entry = body.entry?.[0];
    const change = entry?.changes?.[0];
    const value = change?.value;
    const message = value?.messages?.[0];
    const contact = value?.contacts?.[0];

    if (message?.from) {
      isCloudApi = true;
      from = String(message.from);
      sessionId = String(value?.metadata?.phone_number_id || "default");
      senderName = String(contact?.profile?.name || "Cliente");
      providerMsgId = message.id ? String(message.id) : null;

      if (message.type === "audio" && message.audio?.id) {
        cloudMediaRef = { id: String(message.audio.id), kind: "audio" };
        incomingText = "[Mensagem de Áudio]";
      } else if (message.type === "image" && message.image?.id) {
        const cap = String(message.image?.caption || "").trim();
        cloudMediaRef = { id: String(message.image.id), kind: "image", caption: cap };
        incomingText = cap || "[Imagem recebida]";
      } else {
        incomingText = String(message.text?.body || "");
      }
    }
  }

  return {
    from,
    resolvedPhoneRaw,
    incomingText,
    sessionId,
    senderName,
    providerMsgId,
    isCloudApi,
    isSelfChat,
    isGroup,
    isFromMe,
    gatewayPhoneDigits,
    senderParticipant,
    groupParticipantsCount,
    groupSubject,
    inlineMedia,
    cloudMediaRef,
  };
}

/** Resolves the organization and WhatsApp instance matching the incoming webhook session. */
export async function resolveWebhookOrgAndInstance(
  pool: ReturnType<typeof systemPool>,
  opts: { isCloudApi: boolean; sessionId: string },
): Promise<{
  org: { id: string; slug: string; name: string };
  matchedInstance: InstanceRouteRow | undefined;
} | null> {
  let orgRow: { id: string; slug: string; name: string } | undefined;
  let matchedInstance: InstanceRouteRow | undefined;

  const mapJoinedRow = (row: Record<string, unknown>) => {
    orgRow = { id: String(row.id), slug: String(row.slug), name: String(row.name) };
    matchedInstance = {
      id: String(row.wi_id),
      session_key: String(row.wi_session_key),
      agent_id: row.wi_agent_id ? String(row.wi_agent_id) : null,
      bot_enabled: Boolean(row.wi_bot_enabled),
      cloud_access_token: row.wi_cloud_access_token ? String(row.wi_cloud_access_token) : null,
      phone_number: row.wi_phone_number ? String(row.wi_phone_number) : null,
      owner_notify_phone: row.wi_owner_notify_phone ? String(row.wi_owner_notify_phone) : null,
      human_takeover_pause_minutes:
        typeof row.wi_human_takeover_pause_minutes === "number"
          ? row.wi_human_takeover_pause_minutes
          : null,
    };
  };

  if (opts.isCloudApi) {
    const byPhone = await pool.query(
      `SELECT o.id, o.slug, o.name,
              wi.id AS wi_id, wi.session_key AS wi_session_key,
              wi.agent_id AS wi_agent_id, wi.bot_enabled AS wi_bot_enabled,
              wi.cloud_access_token AS wi_cloud_access_token,
              wi.phone_number AS wi_phone_number,
              wi.owner_notify_phone AS wi_owner_notify_phone,
              wi.human_takeover_pause_minutes AS wi_human_takeover_pause_minutes
       FROM public.whatsapp_instances wi
       JOIN public.organizations o ON o.id = wi.organization_id
       WHERE wi.cloud_phone_number_id = $1
       LIMIT 1`,
      [opts.sessionId],
    );
    if (byPhone.rows[0]) mapJoinedRow(byPhone.rows[0]);
  }

  if (!orgRow) {
    const bySessionKey = await pool.query(
      `SELECT o.id, o.slug, o.name,
              wi.id AS wi_id, wi.session_key AS wi_session_key,
              wi.agent_id AS wi_agent_id, wi.bot_enabled AS wi_bot_enabled,
              wi.cloud_access_token AS wi_cloud_access_token,
              wi.phone_number AS wi_phone_number,
              wi.owner_notify_phone AS wi_owner_notify_phone,
              wi.human_takeover_pause_minutes AS wi_human_takeover_pause_minutes
       FROM public.whatsapp_instances wi
       JOIN public.organizations o ON o.id = wi.organization_id
       WHERE wi.session_key = $1
       LIMIT 1`,
      [opts.sessionId],
    );
    if (bySessionKey.rows[0]) mapJoinedRow(bySessionKey.rows[0]);
  }

  if (!orgRow) {
    const bySession = await pool.query(
      `SELECT id, slug, name FROM public.organizations WHERE id::text = $1 OR slug = $1 LIMIT 1`,
      [opts.sessionId],
    );
    orgRow = bySession.rows[0];
  }

  if (!orgRow) {
    const firstOrg = await pool.query(
      `SELECT id, slug, name FROM public.organizations ORDER BY created_at ASC LIMIT 1`,
    );
    orgRow = firstOrg.rows[0];
  }

  if (!orgRow) {
    return null;
  }

  const org = { id: orgRow.id, slug: orgRow.slug, name: orgRow.name };

  if (!matchedInstance) {
    const instRes = await pool.query(
      `SELECT id, session_key, agent_id, bot_enabled, cloud_access_token, phone_number, owner_notify_phone, human_takeover_pause_minutes
       FROM public.whatsapp_instances
       WHERE organization_id = $1
       ORDER BY created_at ASC
       LIMIT 1`,
      [org.id],
    );
    matchedInstance = instRes.rows[0] as InstanceRouteRow | undefined;
  }

  return { org, matchedInstance };
}
