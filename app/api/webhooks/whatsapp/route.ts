import { NextResponse } from "next/server";
import { runAgent } from "@/lib/agents/engine";
import type { AgentRunMessage } from "@/lib/agents/schemas";
import { DEFAULT_MODEL_ID } from "@/lib/ai/catalog";
import { createImpersonatedClient } from "@/lib/automation/impersonate";
import { systemPool } from "@/lib/automation/pg";
import { processarAtalhoGrupoWhatsApp } from "@/lib/computer/group-commands";
import {
  type CommandLevel,
  gerenciarArquivoSandbox,
  isRemoteWhatsAppCommandsEnabled,
} from "@/lib/computer/mac-commands";
import { getLicenseStatus } from "@/lib/license/verify";
import { logError } from "@/lib/logger";
import {
  isPersonalContact,
  loadPersonalReplyContext,
  resolveContactByPhone,
} from "@/lib/personal/personal-context";
import {
  detectAutomatedBotSignature,
  detectConversationLoop,
  parseSilentAiDirective,
} from "@/lib/whatsapp/bot-guard";
import {
  agendarRespostaComDebounce,
  cancelarDebounceWhatsApp,
  getWhatsAppDebounceMs,
} from "@/lib/whatsapp/debounce";
import { timingSafeStringEqual, verifyHmacSignature } from "@/lib/whatsapp/hmac";
import {
  baixarMidiaMetaCloud,
  entenderMidiaWhatsApp,
  type WhatsAppIncomingMedia,
} from "@/lib/whatsapp/media";
import { processarComandoDonoSelfChat } from "@/lib/whatsapp/owner-chat-commands";
import {
  formatAgentSignature,
  formatHistoryForMultiAgent,
  type InstanceTeamMember,
  type InstanceTeamRole,
  matchDeterministicRule,
  matchExplicitAgentSwitch,
  shouldResetSpecialistToEntry,
} from "@/lib/whatsapp/routing";
import {
  enviarMensagemWhatsApp,
  enviarPresencaWhatsApp,
  notificarDonoWhatsApp,
} from "@/lib/whatsapp/send";

export const runtime = "nodejs";

const VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN || "studio_verify_token_2026";

function normalizeContactPhone(from: string): string {
  const base = from.split("@")[0]?.split(":")[0] || from;
  return base.replace(/\D/g, "") || base;
}

function phonesMatchForOwner(a: string, b: string): boolean {
  const da = a.replace(/\D/g, "");
  const db = b.replace(/\D/g, "");
  if (da.length < 10 || db.length < 10) return false;
  return da === db || da.slice(-10) === db.slice(-10);
}

function sanitizePauseMinutes(raw: number | null | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 120;
  return Math.min(10080, Math.max(0, Math.trunc(raw)));
}

async function pausarPorBotLoop(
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
): Promise<void> {
  cancelarDebounceWhatsApp(params.debounceKey);

  await pool.query(
    `UPDATE public.whatsapp_conversations
     SET bot_paused = true,
         bot_paused_until = NULL,
         pause_reason = 'bot_loop',
         pause_detail = $1,
         updated_at = now()
     WHERE id = $2 AND organization_id = $3`,
    [reason.slice(0, 240), params.conversationId, params.organizationId],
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
  await notificarDonoWhatsApp({
    organizationId: params.organizationId,
    kind: "handoff",
    text: [
      "🤖 *Bot externo / loop bloqueado automaticamente*",
      "",
      `Contato: *${label}* (+${params.contactPhone})`,
      `Motivo: ${reason}`,
      "",
      "O bot ficou em silêncio e foi pausado nessa conversa para evitar vai-e-vem de respostas.",
      `• Para reativar: envie \`/bot ${params.contactPhone}\` aqui no seu chat pessoal`,
      `• Para silenciar sempre: envie \`/silenciar ${params.contactPhone}\` ou clique em *"Silenciar sempre"* na Inbox.`,
    ].join("\n"),
  }).catch((err) => logError("whatsapp.botLoopAlert", err));
}

type InstanceRouteRow = {
  id: string;
  session_key: string;
  agent_id: string | null;
  bot_enabled: boolean;
  cloud_access_token: string | null;
  phone_number?: string | null;
  owner_notify_phone?: string | null;
  human_takeover_pause_minutes?: number | null;
};

type AgentConfigShape = {
  botActive?: boolean;
  enabled?: boolean;
  assistantName?: string;
  companyName?: string;
};

type WebhookAgentRow = Parameters<typeof runAgent>[0]["agent"];

type WebhookIncomingBody = {
  from?: unknown;
  resolvedPhone?: unknown;
  text?: string | { body?: string };
  message?: { body?: string };
  media?: { kind?: string; mimeType?: unknown; base64?: unknown };
  sessionId?: unknown;
  profile?: unknown;
  is_self_chat?: unknown;
  is_group?: unknown;
  from_me?: unknown;
  human_takeover?: unknown;
  phone_number_id?: unknown;
  phoneNumberId?: unknown;
  sender_participant?: unknown;
  group_participants_count?: unknown;
  group_subject?: unknown;
  name?: unknown;
  id?: unknown;
  entry?: Array<{
    changes?: Array<{
      value?: {
        metadata?: { phone_number_id?: unknown };
        messages?: Array<{
          from?: unknown;
          id?: unknown;
          type?: string;
          audio?: { id?: unknown };
          image?: { id?: unknown; caption?: unknown };
          text?: { body?: unknown };
        }>;
        contacts?: Array<{ profile?: { name?: unknown } }>;
      };
    }>;
  }>;
};

const MAX_WEBHOOK_BYTES = 5 * 1024 * 1024;
const MAX_MEDIA_BASE64_LEN = 7_500_000;

type TeamMemberWithRaw = InstanceTeamMember & {
  rawAgent: WebhookAgentRow;
};

/** Resolve active team members scoped to a WhatsApp instance, with legacy fallback. */
async function loadInstanceTeam(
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
async function resolveActiveWebhookAgent(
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

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const mode = searchParams.get("hub.mode");
  const token = searchParams.get("hub.verify_token");
  const challenge = searchParams.get("hub.challenge");

  if (mode === "subscribe" && timingSafeStringEqual(token, VERIFY_TOKEN)) {
    return new Response(challenge || "", { status: 200 });
  }

  return NextResponse.json({ error: "Token de verificação inválido" }, { status: 403 });
}

export async function POST(req: Request) {
  try {
    const rawBody = await req.text();
    if (Buffer.byteLength(rawBody, "utf8") > MAX_WEBHOOK_BYTES) {
      return NextResponse.json({ ok: false, error: "Payload muito grande" }, { status: 413 });
    }

    const signature = req.headers.get("x-hub-signature-256");

    if (!verifyHmacSignature(rawBody, signature)) {
      return NextResponse.json({ ok: false, error: "Assinatura HMAC inválida" }, { status: 401 });
    }

    const body = JSON.parse(rawBody) as WebhookIncomingBody;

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

    // 1. Baileys Gateway payload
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
      // 2. Meta Cloud API payload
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

    if (!from || (!incomingText.trim() && !inlineMedia && !cloudMediaRef)) {
      return NextResponse.json({ ok: true, ignored: true });
    }

    const rawText = incomingText.trim();
    const jidPhone = normalizeContactPhone(from);
    const normalizedResolved = resolvedPhoneRaw ? normalizeContactPhone(resolvedPhoneRaw) : "";
    const contactPhone = !isGroup && normalizedResolved.length >= 8 ? normalizedResolved : jidPhone;

    // Processa em segundo plano com transcrição multimodal, seleção de instância/agente
    // e agrupamento de mensagens picadas (debounce).
    (async () => {
      const pool = systemPool();
      try {
        // 1. Resolve a instância + organização correspondente ao número/sessão
        let orgRow: { id: string; slug: string; name: string } | undefined;
        let matchedInstance: InstanceRouteRow | undefined;

        if (isCloudApi) {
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
            [sessionId],
          );
          const row = byPhone.rows[0];
          if (row) {
            orgRow = { id: row.id, slug: row.slug, name: row.name };
            matchedInstance = {
              id: row.wi_id,
              session_key: row.wi_session_key,
              agent_id: row.wi_agent_id,
              bot_enabled: row.wi_bot_enabled,
              cloud_access_token: row.wi_cloud_access_token,
              phone_number: row.wi_phone_number,
              owner_notify_phone: row.wi_owner_notify_phone,
              human_takeover_pause_minutes: row.wi_human_takeover_pause_minutes,
            };
          }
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
            [sessionId],
          );
          const row = bySessionKey.rows[0];
          if (row) {
            orgRow = { id: row.id, slug: row.slug, name: row.name };
            matchedInstance = {
              id: row.wi_id,
              session_key: row.wi_session_key,
              agent_id: row.wi_agent_id,
              bot_enabled: row.wi_bot_enabled,
              cloud_access_token: row.wi_cloud_access_token,
              phone_number: row.wi_phone_number,
              owner_notify_phone: row.wi_owner_notify_phone,
              human_takeover_pause_minutes: row.wi_human_takeover_pause_minutes,
            };
          }
        }

        if (!orgRow) {
          const bySession = await pool.query(
            `SELECT id, slug, name FROM public.organizations WHERE id::text = $1 OR slug = $1 LIMIT 1`,
            [sessionId],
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
          logError(
            "whatsapp.noOrganization",
            new Error(`Nenhuma organização encontrada para ${sessionId}`),
          );
          return;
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

        // Human Takeover: when the workspace owner replies manually from their phone
        // or WhatsApp Web to another individual contact, save the message in the Inbox,
        // cancel any queued AI reply, and temporarily pause the bot in this chat.
        const isHumanTakeover =
          !isGroup && !isSelfChat && (isFromMe || Boolean(body.human_takeover));
        if (isHumanTakeover) {
          const takeoverKey = `${org.id}:${contactPhone}`;
          cancelarDebounceWhatsApp(takeoverKey);

          const pauseMinutes = sanitizePauseMinutes(matchedInstance?.human_takeover_pause_minutes);
          const pausedUntilIso =
            pauseMinutes > 0 ? new Date(Date.now() + pauseMinutes * 60_000).toISOString() : null;
          const pauseDetail =
            pauseMinutes > 0
              ? `Você assumiu manualmente pelo WhatsApp (pausa de ${pauseMinutes} min)`
              : "Você assumiu manualmente pelo WhatsApp (pausa indefinida)";
          const manualText = rawText || "[Mensagem enviada manualmente]";

          if (providerMsgId) {
            const existingMsgRes = await pool.query<{ conversation_id: string }>(
              `SELECT conversation_id FROM public.whatsapp_messages
               WHERE organization_id = $1 AND provider_msg_id = $2
               LIMIT 1`,
              [org.id, providerMsgId],
            );
            if (existingMsgRes.rows[0]) {
              await pool.query(
                `UPDATE public.whatsapp_conversations
                 SET bot_paused = true,
                     bot_paused_until = $1,
                     pause_reason = 'human_takeover',
                     pause_detail = $2,
                     updated_at = now()
                 WHERE id = $3 AND organization_id = $4`,
                [pausedUntilIso, pauseDetail, existingMsgRes.rows[0].conversation_id, org.id],
              );
              return;
            }
          }

          const takeoverConvRes = await pool.query<{ id: string }>(
            `INSERT INTO public.whatsapp_conversations (
               organization_id, contact_phone, contact_jid, contact_name, instance_id,
               bot_paused, bot_paused_until, pause_reason, pause_detail,
               last_message_at, last_message_preview, unread_count
             )
             VALUES ($1, $2, $3, $4, $5, true, $6, 'human_takeover', $7, now(), $8, 0)
             ON CONFLICT (organization_id, contact_phone) DO UPDATE SET
               contact_jid = EXCLUDED.contact_jid,
               contact_name = COALESCE(public.whatsapp_conversations.contact_name, NULLIF(EXCLUDED.contact_name, 'Cliente'), EXCLUDED.contact_name),
               instance_id = COALESCE(EXCLUDED.instance_id, public.whatsapp_conversations.instance_id),
               bot_paused = true,
               bot_paused_until = EXCLUDED.bot_paused_until,
               pause_reason = 'human_takeover',
               pause_detail = EXCLUDED.pause_detail,
               handoff_status = CASE WHEN public.whatsapp_conversations.handoff_status = 'requested' THEN 'in_progress' ELSE public.whatsapp_conversations.handoff_status END,
               last_message_at = now(),
               last_message_preview = EXCLUDED.last_message_preview,
               unread_count = 0,
               updated_at = now()
             RETURNING id`,
            [
              org.id,
              contactPhone,
              from,
              senderName,
              matchedInstance?.id ?? null,
              pausedUntilIso,
              pauseDetail,
              manualText.slice(0, 200),
            ],
          );

          const takeoverConvId = takeoverConvRes.rows[0]?.id;
          if (takeoverConvId) {
            await pool.query(
              `INSERT INTO public.whatsapp_messages (
                 organization_id, conversation_id, direction, sender_type, content, provider_msg_id
               )
               VALUES ($1, $2, 'outbound', 'human', $3, $4)`,
              [org.id, takeoverConvId, manualText, providerMsgId],
            );
          }

          console.log(
            `[webhook/whatsapp] Human Takeover: ${contactPhone} pausado (${pauseMinutes > 0 ? `${pauseMinutes} min` : "indefinido"}, org=${org.id}).`,
          );
          return;
        }

        const ownerPhones = [
          matchedInstance?.owner_notify_phone,
          matchedInstance?.phone_number,
          gatewayPhoneDigits,
        ]
          .filter((v): v is string => Boolean(v))
          .map((v) => v.replace(/\D/g, ""))
          .filter((v) => v.length >= 10);

        const participantPhone = senderParticipant ? normalizeContactPhone(senderParticipant) : "";
        const senderCandidates = [
          contactPhone,
          jidPhone,
          normalizedResolved,
          participantPhone,
        ].filter((v) => v.replace(/\D/g, "").length >= 10);

        const isOwnerSender =
          isSelfChat ||
          (isGroup && isFromMe) ||
          ownerPhones.some((op) => senderCandidates.some((sc) => phonesMatchForOwner(op, sc)));

        // Opt-in Group Gate: random WhatsApp groups are NEVER saved or answered unless
        // explicitly registered as an interactive channel AND sent by the workspace owner.
        let authorizedGroupChannel: {
          id: string;
          code: string;
          name: string;
          default_agent_id: string | null;
          command_level: number;
          require_solo_group: boolean;
        } | null = null;
        if (isGroup) {
          const chRes = await pool.query<{
            id: string;
            code: string;
            name: string;
            default_agent_id: string | null;
            command_level: number;
            require_solo_group: boolean;
          }>(
            `SELECT id, code, name, default_agent_id,
                    COALESCE(command_level, 1) AS command_level,
                    COALESCE(require_solo_group, true) AS require_solo_group
             FROM public.whatsapp_channels
             WHERE organization_id = $1
               AND target_jid = $2
               AND is_active = true
               AND allow_inbound_commands = true
             LIMIT 1`,
            [org.id, from],
          );
          const chRow = chRes.rows[0];
          if (!chRow || !isOwnerSender) {
            console.log(
              `[webhook/whatsapp] Grupo ignorado: jid=${from} canalEncontrado=${Boolean(chRow)} isOwnerSender=${isOwnerSender} fromMe=${isFromMe}`,
            );
            return;
          }
          authorizedGroupChannel = chRow;
        }
        const authorizedCommandLevel: CommandLevel =
          authorizedGroupChannel?.command_level === 3
            ? 3
            : authorizedGroupChannel?.command_level === 2
              ? 2
              : 1;

        const activeSessionKey = matchedInstance?.session_key || org.id;

        // 2. Se veio áudio/imagem da Meta Cloud API, baixa os bytes agora
        let mediaToProcess: WhatsAppIncomingMedia | null = inlineMedia;
        if (!mediaToProcess && cloudMediaRef) {
          const accessToken = matchedInstance?.cloud_access_token || undefined;
          if (accessToken) {
            mediaToProcess = await baixarMidiaMetaCloud({
              mediaId: cloudMediaRef.id,
              accessToken,
              kind: cloudMediaRef.kind,
            });
          }
        }

        // Localiza owner/admin do workspace
        const ownerRes = await pool.query(
          `SELECT user_id
           FROM public.memberships
           WHERE organization_id = $1 AND role IN ('owner', 'admin')
           ORDER BY (role = 'owner') DESC, created_at ASC
           LIMIT 1`,
          [org.id],
        );
        const runAsUserId = ownerRes.rows[0]?.user_id as string | undefined;

        // Se há mídia (áudio/imagem), interpreta via Gemini gratuito antes de salvar na Inbox
        let finalInboundContent = rawText;
        if (mediaToProcess && runAsUserId) {
          const mediaImp = await createImpersonatedClient({
            jobId: "",
            userId: runAsUserId,
            organizationId: org.id,
          });
          if (mediaImp.ok) {
            try {
              const captionText =
                cloudMediaRef?.caption ??
                (rawText === "[Mensagem de Áudio]" || rawText === "[Imagem recebida]"
                  ? ""
                  : rawText);
              finalInboundContent = await entenderMidiaWhatsApp({
                supabase: mediaImp.sessao.supabase,
                organizationId: org.id,
                media: mediaToProcess,
                caption: captionText,
              });
            } finally {
              await mediaImp.sessao.close();
            }
          }
        }

        const cleanText = finalInboundContent.trim() || "[Mensagem recebida]";

        // Upgrade any legacy @lid conversation row seamlessly when real phone is now resolved
        if (!isGroup && normalizedResolved.length >= 8 && normalizedResolved !== jidPhone) {
          const [legacyConvRes, existingRealRes] = await Promise.all([
            pool.query<{ id: string }>(
              `SELECT id FROM public.whatsapp_conversations
               WHERE organization_id = $1 AND contact_phone = $2
               LIMIT 1`,
              [org.id, jidPhone],
            ),
            pool.query<{ id: string }>(
              `SELECT id FROM public.whatsapp_conversations
               WHERE organization_id = $1 AND contact_phone = $2
               LIMIT 1`,
              [org.id, contactPhone],
            ),
          ]);
          if (legacyConvRes.rows[0] && !existingRealRes.rows[0]) {
            await pool.query(
              `UPDATE public.whatsapp_conversations
               SET contact_phone = $1, updated_at = now()
               WHERE id = $2`,
              [contactPhone, legacyConvRes.rows[0].id],
            );
          }
        }

        // Capture previous activity timestamp BEFORE updating last_message_at to now()
        const prevConvRes = await pool.query<{ last_message_at: string | null }>(
          `SELECT last_message_at
           FROM public.whatsapp_conversations
           WHERE organization_id = $1 AND contact_phone = $2
           LIMIT 1`,
          [org.id, contactPhone],
        );
        const previousLastMessageAt = prevConvRes.rows[0]?.last_message_at ?? null;

        // 3. Registra/atualiza a conversa e salva a mensagem recebida na Inbox
        const convRes = await pool.query(
          `INSERT INTO public.whatsapp_conversations (
             organization_id, contact_phone, contact_jid, contact_name,
             instance_id, last_message_at, last_message_preview, unread_count
           )
           VALUES ($1, $2, $3, $4, $5, now(), $6, 1)
           ON CONFLICT (organization_id, contact_phone) DO UPDATE SET
             contact_jid = EXCLUDED.contact_jid,
             contact_name = COALESCE(NULLIF(EXCLUDED.contact_name, 'Cliente'), public.whatsapp_conversations.contact_name, EXCLUDED.contact_name),
             instance_id = COALESCE(EXCLUDED.instance_id, public.whatsapp_conversations.instance_id),
             last_message_at = now(),
             last_message_preview = EXCLUDED.last_message_preview,
             unread_count = public.whatsapp_conversations.unread_count + 1,
             updated_at = now()
           RETURNING id, bot_paused, bot_paused_until, pause_reason, last_loop_alert_at, handoff_status, active_agent_id, instance_id`,
          [
            org.id,
            contactPhone,
            from,
            senderName,
            matchedInstance?.id ?? null,
            cleanText.slice(0, 200),
          ],
        );

        const conversation = convRes.rows[0] as {
          id: string;
          bot_paused: boolean;
          bot_paused_until: string | null;
          pause_reason: string | null;
          last_loop_alert_at: string | null;
          handoff_status: string;
          active_agent_id: string | null;
          instance_id: string | null;
        };

        const insertedInboundRes = await pool.query<{ id: string }>(
          `INSERT INTO public.whatsapp_messages (
             organization_id, conversation_id, direction, sender_type, content, provider_msg_id
           )
           VALUES ($1, $2, 'inbound', 'contact', $3, $4)
           RETURNING id`,
          [org.id, conversation.id, cleanText, providerMsgId],
        );
        const insertedInboundId = insertedInboundRes.rows[0]?.id ?? "";

        // Self-chat silent owner control commands (/bot, /pausar, /silenciar, /pausados)
        if (isSelfChat && isOwnerSender) {
          const quickCmdReply = await processarComandoDonoSelfChat({
            organizationId: org.id,
            text: cleanText,
          });
          if (quickCmdReply !== null) {
            const cmdSent = await enviarMensagemWhatsApp({
              organizationId: org.id,
              to: from,
              text: quickCmdReply,
              instanceId: matchedInstance?.id,
              sessionKey: activeSessionKey,
            });
            if (cmdSent.ok) {
              await pool.query(
                `INSERT INTO public.whatsapp_messages (
                   organization_id, conversation_id, direction, sender_type, content, provider_msg_id, agent_name
                 )
                 VALUES ($1, $2, 'outbound', 'ai', $3, $4, 'Controle Rápido')`,
                [org.id, conversation.id, quickCmdReply, cmdSent.messageId ?? null],
              );
              await pool.query(
                `UPDATE public.whatsapp_conversations
                 SET last_message_at = now(), last_message_preview = $1, unread_count = 0, updated_at = now()
                 WHERE id = $2`,
                [quickCmdReply.slice(0, 200), conversation.id],
              );
            }
            return;
          }
        }

        // 4. Verifica licença deste computador + travas de pausa + modo silencioso de contato pessoal
        const license = getLicenseStatus();
        if (!license.valid) {
          console.warn(
            `[webhook/whatsapp] Licença bloqueada (${license.reason}). Resposta automática pausada.`,
          );
          return;
        }

        if (matchedInstance && matchedInstance.bot_enabled === false) {
          console.log(
            `[webhook/whatsapp] Bot desligado na instância ${activeSessionKey} (org=${org.id}). Mensagem salva na Inbox.`,
          );
          return;
        }

        if (conversation.bot_paused) {
          const isStaleSelfChatTakeover =
            isSelfChat && conversation.pause_reason === "human_takeover";
          const pauseExpired =
            Boolean(conversation.bot_paused_until) &&
            new Date(conversation.bot_paused_until as string).getTime() <= Date.now();

          if (pauseExpired || isStaleSelfChatTakeover) {
            await pool.query(
              `UPDATE public.whatsapp_conversations
               SET bot_paused = false,
                   bot_paused_until = NULL,
                   pause_reason = NULL,
                   pause_detail = NULL,
                   updated_at = now()
               WHERE id = $1`,
              [conversation.id],
            );
            conversation.bot_paused = false;
            conversation.bot_paused_until = null;
            conversation.pause_reason = null;
            console.log(
              `[webhook/whatsapp] ${isStaleSelfChatTakeover ? "Auto-conversa do dono liberada de human_takeover" : "Pausa temporária expirada"}: bot reativado automaticamente para ${contactPhone} (org=${org.id}).`,
            );
          } else {
            console.log(
              `[webhook/whatsapp] Bot pausado (${conversation.pause_reason || "manual"}) para o contato ${contactPhone} (org=${org.id}). Mensagem salva na Inbox.`,
            );
            return;
          }
        }

        const matchedContact = isGroup
          ? null
          : await resolveContactByPhone(pool, org.id, contactPhone, jidPhone, senderName);
        if (matchedContact?.bot_mode === "silencioso") {
          console.log(
            `[webhook/whatsapp] Contato ${matchedContact.name} (${matchedContact.category}) em modo silencioso. Salvo na Inbox.`,
          );
          return;
        }

        const debounceKey = `${org.id}:${contactPhone}`;

        // Layers 1 & 2 Anti-Bot / Anti-Loop guard for non-owner individual chats
        if (!isGroup && !isOwnerSender && !isSelfChat) {
          let guardVerdict = detectAutomatedBotSignature(cleanText);
          if (!guardVerdict.blocked) {
            const recentRes = await pool.query<{
              direction: string;
              sender_type: string;
              content: string;
              created_at: string;
            }>(
              `SELECT direction, sender_type, content, created_at::text
               FROM public.whatsapp_messages
               WHERE conversation_id = $1
                 AND ($2 = '' OR id::text <> $2)
                 AND created_at > now() - interval '10 minutes'
               ORDER BY created_at DESC
               LIMIT 20`,
              [conversation.id, insertedInboundId],
            );
            guardVerdict = detectConversationLoop({
              currentText: cleanText,
              recentMessages: recentRes.rows,
            });
          }

          if (guardVerdict.blocked) {
            console.warn(
              `[webhook/whatsapp] BotGuard (${guardVerdict.kind}) acionado para ${contactPhone}: ${guardVerdict.reason}`,
            );
            await pausarPorBotLoop(
              pool,
              {
                organizationId: org.id,
                conversationId: conversation.id,
                contactName: matchedContact?.name || senderName,
                contactPhone,
                debounceKey,
                lastLoopAlertAt: conversation.last_loop_alert_at,
              },
              guardVerdict.reason,
            );
            return;
          }
        }

        if (!runAsUserId) {
          logError("whatsapp.noOwner", new Error(`Sem owner/admin em ${org.id}`));
          return;
        }

        if (authorizedGroupChannel) {
          const enviarRespostaDiretaGrupo = async (
            textoResposta: string,
            agentInfo?: { id: string | null; name: string | null },
          ) => {
            const envio = await enviarMensagemWhatsApp({
              organizationId: org.id,
              to: from,
              text: textoResposta,
              instanceId: matchedInstance?.id,
              sessionKey: activeSessionKey,
            });
            if (!envio.ok) {
              logError("whatsapp.groupDirectReplyFailed", new Error(envio.error));
              return;
            }
            await pool.query(
              `INSERT INTO public.whatsapp_messages (
                 organization_id, conversation_id, direction, sender_type, content, provider_msg_id, agent_id, agent_name
               )
               VALUES ($1, $2, 'outbound', 'ai', $3, $4, $5, $6)`,
              [
                org.id,
                conversation.id,
                textoResposta,
                envio.messageId ?? null,
                agentInfo?.id ?? authorizedGroupChannel.default_agent_id,
                agentInfo?.name || "Sala de Comando Mac",
              ],
            );
            await pool.query(
              `UPDATE public.whatsapp_conversations
               SET last_message_at = now(),
                   last_message_preview = $1,
                   unread_count = 0,
                   updated_at = now()
               WHERE id = $2`,
              [textoResposta.slice(0, 200), conversation.id],
            );
          };

          if (
            authorizedGroupChannel.require_solo_group &&
            groupParticipantsCount !== null &&
            groupParticipantsCount > 1
          ) {
            await enviarRespostaDiretaGrupo(
              `🔒 *Trava de segurança do grupo ativa:* o grupo "${groupSubject || authorizedGroupChannel.name}" tem ${groupParticipantsCount} participantes.\n\nPor proteção, comandos no Mac só rodam quando *apenas você* está no grupo. Remova os outros participantes ou desative a trava "Apenas eu no grupo" em *WhatsApp → Janelas por Agente*.`,
            );
            return;
          }

          if (!(await isRemoteWhatsAppCommandsEnabled(org.id))) {
            await enviarRespostaDiretaGrupo(
              "🛑 *Comandos remotos no Mac estão pausados* pelo Kill-Switch global no painel (*Computador → Comandos WhatsApp*).\n\nReative a chave no painel para voltar a executar comandos por aqui.",
            );
            return;
          }

          let groupAgentName: string | null = null;
          if (authorizedGroupChannel.default_agent_id) {
            const agRes = await pool.query<{ name: string }>(
              `SELECT name FROM public.agents WHERE id = $1 AND organization_id = $2 LIMIT 1`,
              [authorizedGroupChannel.default_agent_id, org.id],
            );
            groupAgentName = agRes.rows[0]?.name ?? null;
          }

          const shortcutReply = await processarAtalhoGrupoWhatsApp({
            organizationId: org.id,
            channelId: authorizedGroupChannel.id,
            channelCode: authorizedGroupChannel.code,
            channelName: authorizedGroupChannel.name,
            commandLevel: authorizedCommandLevel,
            agentId: authorizedGroupChannel.default_agent_id,
            agentName: groupAgentName,
            text: cleanText,
          });

          if (shortcutReply !== null) {
            console.log(
              `[webhook/whatsapp] Grupo ${authorizedGroupChannel.code}: atalho "${cleanText.slice(0, 40)}" respondido diretamente.`,
            );
            await enviarRespostaDiretaGrupo(shortcutReply, {
              id: authorizedGroupChannel.default_agent_id,
              name: groupAgentName,
            });
            return;
          }
        }

        const preflightAgent = await resolveActiveWebhookAgent(pool, {
          organizationId: org.id,
          activeAgentId: authorizedGroupChannel?.default_agent_id ?? conversation.active_agent_id,
          instanceAgentId: matchedInstance?.agent_id,
        });
        const preflightCfg = (preflightAgent?.config || {}) as AgentConfigShape;
        if (
          !preflightAgent ||
          preflightAgent.status !== "active" ||
          preflightCfg.enabled === false
        ) {
          console.log(
            `[webhook/whatsapp] Nenhum agente ativo para responder (org=${org.id}, instance=${activeSessionKey}). Mensagem salva na Inbox.`,
          );
          return;
        }

        // Indica "digitando..." enquanto aguarda eventuais mensagens picadas no debounce
        await enviarPresencaWhatsApp({
          organizationId: org.id,
          to: from,
          state: "composing",
          sessionKey: activeSessionKey,
        });

        agendarRespostaComDebounce(debounceKey, getWhatsAppDebounceMs(), async () => {
          const innerPool = systemPool();
          try {
            // Re-verifica se humano pausou ou mudou o agente durante a janela de debounce
            const [recheckInst, recheckConv] = await Promise.all([
              matchedInstance
                ? innerPool.query(
                    `SELECT id, session_key, agent_id, bot_enabled, inactivity_reset_hours
                     FROM public.whatsapp_instances WHERE id = $1 LIMIT 1`,
                    [matchedInstance.id],
                  )
                : innerPool.query(
                    `SELECT id, session_key, agent_id, bot_enabled, inactivity_reset_hours
                     FROM public.whatsapp_instances WHERE organization_id = $1 ORDER BY created_at ASC LIMIT 1`,
                    [org.id],
                  ),
              innerPool.query(
                `SELECT bot_paused, bot_paused_until, pause_reason, last_loop_alert_at, active_agent_id, active_agent_assigned_at, handoff_summary, lead_notes, instance_id
                 FROM public.whatsapp_conversations WHERE id = $1 LIMIT 1`,
                [conversation.id],
              ),
            ]);

            const currentInstance = recheckInst.rows[0] as
              | {
                  id: string;
                  session_key: string;
                  agent_id: string | null;
                  bot_enabled: boolean;
                  inactivity_reset_hours: number | null;
                }
              | undefined;
            const currentConv = recheckConv.rows[0] as
              | {
                  bot_paused: boolean;
                  bot_paused_until: string | null;
                  pause_reason: string | null;
                  last_loop_alert_at: string | null;
                  active_agent_id: string | null;
                  active_agent_assigned_at: string | null;
                  handoff_summary: string | null;
                  lead_notes: string | null;
                  instance_id: string | null;
                }
              | undefined;
            const replySessionKey = currentInstance?.session_key || activeSessionKey;
            const replyInstanceId = currentInstance?.id || matchedInstance?.id;

            const isStillPaused =
              Boolean(currentConv?.bot_paused) &&
              !(isSelfChat && currentConv?.pause_reason === "human_takeover") &&
              !(
                currentConv?.bot_paused_until &&
                new Date(currentConv.bot_paused_until).getTime() <= Date.now()
              );

            if ((currentInstance && currentInstance.bot_enabled === false) || isStillPaused) {
              console.log(
                `[webhook/whatsapp] Debounce cancelado: bot desligado/pausado para ${contactPhone} (org=${org.id}).`,
              );
              await enviarPresencaWhatsApp({
                organizationId: org.id,
                to: from,
                state: "paused",
                sessionKey: replySessionKey,
              });
              return;
            }

            const isPersonalContactMode = isPersonalContact(matchedContact);

            const teamCtx = await loadInstanceTeam(innerPool, {
              organizationId: org.id,
              instanceId: replyInstanceId ?? currentConv?.instance_id,
              instanceAgentId: currentInstance?.agent_id,
            });

            let agent: WebhookAgentRow | null = null;
            let effectiveHandoffSummary = currentConv?.handoff_summary ?? null;

            if (authorizedGroupChannel?.default_agent_id) {
              agent =
                teamCtx.members.find((m) => m.agentId === authorizedGroupChannel.default_agent_id)
                  ?.rawAgent ??
                (await resolveActiveWebhookAgent(innerPool, {
                  organizationId: org.id,
                  activeAgentId: authorizedGroupChannel.default_agent_id,
                  instanceAgentId: currentInstance?.agent_id,
                }));
            } else if (isPersonalContactMode) {
              // Personal contacts (family/friends) stay exclusively with Personal Secretary / Reception.
              agent =
                teamCtx.entryAgent ??
                (await resolveActiveWebhookAgent(innerPool, {
                  organizationId: org.id,
                  activeAgentId: currentConv?.active_agent_id,
                  instanceAgentId: currentInstance?.agent_id,
                }));
            } else {
              let assignedAgentId = currentConv?.active_agent_id ?? null;

              if (
                shouldResetSpecialistToEntry({
                  activeAgentId: assignedAgentId,
                  entryAgentId: teamCtx.entryAgent?.id,
                  previousMessageAt: previousLastMessageAt,
                  inactivityResetHours: currentInstance?.inactivity_reset_hours ?? 12,
                })
              ) {
                assignedAgentId = teamCtx.entryAgent?.id ?? null;
                effectiveHandoffSummary = null;
                await innerPool.query(
                  `UPDATE public.whatsapp_conversations
                   SET active_agent_id = $1,
                       active_agent_assigned_at = now(),
                       handoff_summary = NULL,
                       updated_at = now()
                   WHERE id = $2`,
                  [assignedAgentId, conversation.id],
                );
                console.log(
                  `[webhook/whatsapp] Inatividade atingida: conversa ${conversation.id} retornou para recepção (${teamCtx.entryAgent?.slug}).`,
                );
              }

              // Resolve currently active specialist (if assigned and still active)
              let currentMember = assignedAgentId
                ? (teamCtx.members.find((m) => m.agentId === assignedAgentId)?.rawAgent ?? null)
                : null;
              if (!currentMember && assignedAgentId) {
                currentMember = await resolveActiveWebhookAgent(innerPool, {
                  organizationId: org.id,
                  activeAgentId: assignedAgentId,
                  instanceAgentId: currentInstance?.agent_id,
                });
              }

              const atEntryOrUnassigned =
                !currentMember ||
                (teamCtx.entryAgent && currentMember.id === teamCtx.entryAgent.id);

              if (!atEntryOrUnassigned) {
                const explicitSwitch = matchExplicitAgentSwitch({
                  messageText: cleanText,
                  currentAgentId: currentMember?.id,
                  isPersonalContactMode: false,
                  team: teamCtx.members,
                });

                if (explicitSwitch) {
                  const switchedRaw =
                    teamCtx.members.find((m) => m.agentId === explicitSwitch.member.agentId)
                      ?.rawAgent ?? null;
                  if (switchedRaw) {
                    agent = switchedRaw;
                    effectiveHandoffSummary = `Troca direta (${explicitSwitch.reason})`;
                    await innerPool.query(
                      `UPDATE public.whatsapp_conversations
                       SET active_agent_id = $1,
                           active_agent_assigned_at = now(),
                           handoff_summary = $2,
                           updated_at = now()
                       WHERE id = $3`,
                      [switchedRaw.id, effectiveHandoffSummary, conversation.id],
                    );
                    console.log(
                      `[webhook/whatsapp] Troca direta solicitada: ${currentMember?.slug} -> ${switchedRaw.slug} (${explicitSwitch.reason}).`,
                    );
                  }
                }
              }

              if (!agent && atEntryOrUnassigned) {
                const fastMatch = matchDeterministicRule({
                  messageText: cleanText,
                  contactCategory: matchedContact?.category ?? null,
                  isPersonalContactMode: false,
                  team: teamCtx.members,
                });

                if (fastMatch) {
                  const matchedRaw =
                    teamCtx.members.find((m) => m.agentId === fastMatch.member.agentId)?.rawAgent ??
                    null;
                  if (matchedRaw) {
                    agent = matchedRaw;
                    effectiveHandoffSummary = `Roteamento automático (${fastMatch.reason})`;
                    await innerPool.query(
                      `UPDATE public.whatsapp_conversations
                       SET active_agent_id = $1,
                           active_agent_assigned_at = now(),
                           handoff_summary = $2,
                           updated_at = now()
                       WHERE id = $3`,
                      [matchedRaw.id, effectiveHandoffSummary, conversation.id],
                    );
                    console.log(
                      `[webhook/whatsapp] Roteamento rápido: ${matchedRaw.slug} assumiu por ${fastMatch.reason}.`,
                    );
                  }
                }
              }

              if (!agent) {
                agent =
                  currentMember ??
                  teamCtx.entryAgent ??
                  (await resolveActiveWebhookAgent(innerPool, {
                    organizationId: org.id,
                    activeAgentId: currentConv?.active_agent_id,
                    instanceAgentId: currentInstance?.agent_id,
                  }));
              }
            }

            if (!agent) {
              console.log(
                `[webhook/whatsapp] Debounce cancelado: nenhum agente ativo encontrado para org=${org.id}.`,
              );
              await enviarPresencaWhatsApp({
                organizationId: org.id,
                to: from,
                state: "paused",
                sessionKey: replySessionKey,
              });
              return;
            }

            if (!currentConv?.active_agent_id) {
              await innerPool.query(
                `UPDATE public.whatsapp_conversations
                 SET active_agent_id = $1,
                     active_agent_assigned_at = COALESCE(active_agent_assigned_at, now())
                 WHERE id = $2 AND active_agent_id IS NULL`,
                [agent.id, conversation.id],
              );
            }

            const cfg = (agent.config || {}) as AgentConfigShape;
            if (agent.status !== "active" || cfg.enabled === false) {
              console.log(
                `[webhook/whatsapp] Debounce cancelado: agente ${agent.slug} (${agent.id}) inativo (status=${agent.status}, enabled=${String(cfg.enabled)}).`,
              );
              await enviarPresencaWhatsApp({
                organizationId: org.id,
                to: from,
                state: "paused",
                sessionKey: replySessionKey,
              });
              return;
            }

            // Carrega serviços ativos e histórico recente identificado por agente
            const [servicesRes, historyRes] = await Promise.all([
              innerPool.query(
                `SELECT name, description, price_cents, duration_minutes, is_addon
                 FROM public.service_items
                 WHERE organization_id = $1 AND is_active = true
                 ORDER BY is_addon ASC, name ASC`,
                [org.id],
              ),
              innerPool.query(
                `SELECT direction, content, agent_id, agent_name
                 FROM public.whatsapp_messages
                 WHERE conversation_id = $1
                 ORDER BY created_at DESC
                 LIMIT 14`,
                [conversation.id],
              ),
            ]);

            const rawHistoryRows = historyRes.rows.reverse() as Array<{
              direction: string;
              content: string;
              agent_id: string | null;
              agent_name: string | null;
            }>;

            const buildColleaguesList = (excludeAgentId: string) => {
              const scopedTeam = teamCtx.members.filter((m) => m.agentId !== excludeAgentId);
              return scopedTeam.map((m) => ({
                slug: m.agentSlug,
                nome: m.agentName,
                papel: m.role === "entry" ? "recepcao" : "especialista",
                quando_acionar: m.routingHint || m.agentDescription || null,
              }));
            };

            let effectiveAgent: WebhookAgentRow = agent;
            let personalMeta: Record<string, unknown> | null = null;
            if (isPersonalContactMode && matchedContact) {
              const personalCtx = await loadPersonalReplyContext({
                pool: innerPool,
                organizationId: org.id,
                orgName: cfg.companyName || org.name,
                assistantName: cfg.assistantName || agent.name || "Secretária",
                contact: matchedContact,
              });
              effectiveAgent = {
                ...agent,
                system_prompt: personalCtx.systemPrompt,
                tools: ["salvar-registro", "consultar-registros", "solicitar-humano"],
              };
              personalMeta = {
                modo_atendimento:
                  matchedContact.category === "colega"
                    ? "pessoal_colega"
                    : "pessoal_familiar_amigo",
                contato_categoria: matchedContact.category,
                parentesco_relacao: matchedContact.relationship_label,
                apelido: matchedContact.nickname,
              };
            }

            const catalogoServicosAtivos = servicesRes.rows.map((s) => ({
              nome: String(s.name),
              descricao: s.description ? String(s.description) : null,
              valor: (Number(s.price_cents || 0) / 100).toLocaleString("pt-BR", {
                style: "currency",
                currency: "BRL",
              }),
              duracao_minutos: Number(s.duration_minutes || 60),
              adicional: Boolean(s.is_addon),
            }));

            const buildHistory = (forAgentId: string): AgentRunMessage[] => {
              const msgs = formatHistoryForMultiAgent({
                messages: rawHistoryRows,
                currentAgentId: forAgentId,
              });
              if (msgs.length === 0) {
                msgs.push({ role: "user", content: cleanText });
              }
              return msgs;
            };

            let groupMacRecipes: Array<{
              slug: string;
              name: string;
              category: string;
              description: string;
            }> = [];
            let groupSandboxFiles: string | null = null;
            if (authorizedGroupChannel) {
              const [recListRes, sandboxListRes] = await Promise.all([
                innerPool.query<{
                  slug: string;
                  name: string;
                  category: string;
                  description: string;
                }>(
                  `SELECT slug, name, category, description
                   FROM public.local_task_recipes
                   WHERE organization_id = $1 AND is_active = true
                   ORDER BY category ASC, name ASC`,
                  [org.id],
                ),
                gerenciarArquivoSandbox({
                  mode: "real",
                  action: "list",
                  area: "workspace",
                  allowLocalComputerTasks: true,
                  commandLevel: authorizedCommandLevel,
                }).catch(() => null),
              ]);
              groupMacRecipes = recListRes.rows;
              if (sandboxListRes?.ok && !sandboxListRes.simulated) {
                groupSandboxFiles = sandboxListRes.output;
              }
            }

            const buildPayload = (
              targetAgent: WebhookAgentRow,
              extra: Record<string, unknown> = {},
            ) => {
              const colegas = !isPersonalContactMode
                ? buildColleaguesList(String(targetAgent.id))
                : [];
              return {
                messages: buildHistory(String(targetAgent.id)),
                data: {
                  canal: "whatsapp",
                  agente_atual: { slug: targetAgent.slug, nome: targetAgent.name },
                  conversation_id: conversation.id,
                  contato_telefone: contactPhone,
                  contato_nome: matchedContact?.name || senderName,
                  contato_jid: from,
                  ...(isOwnerSender
                    ? { remetente_e_dono: true, conversa_proprio_dono: isSelfChat }
                    : {}),
                  ...(authorizedGroupChannel
                    ? {
                        canal_grupo_autorizado: {
                          id: authorizedGroupChannel.id,
                          codigo: authorizedGroupChannel.code,
                          nome: authorizedGroupChannel.name,
                          nivel_comando: authorizedCommandLevel,
                          apenas_dono_no_grupo: authorizedGroupChannel.require_solo_group,
                        },
                        ...(groupMacRecipes.length > 0
                          ? { receitas_disponiveis_mac: groupMacRecipes }
                          : {}),
                        ...(groupSandboxFiles ? { scripts_sandbox_mac: groupSandboxFiles } : {}),
                      }
                    : {}),
                  ...(personalMeta ?? {}),
                  ...(matchedContact && !isPersonalContactMode
                    ? {
                        contato_categoria: matchedContact.category,
                        parentesco_relacao: matchedContact.relationship_label,
                        apelido: matchedContact.nickname,
                        anotacoes_pessoais: matchedContact.personal_notes,
                      }
                    : {}),
                  ...(!isPersonalContactMode && effectiveHandoffSummary
                    ? { resumo_transferencia: effectiveHandoffSummary }
                    : {}),
                  ...(!isPersonalContactMode && currentConv?.lead_notes
                    ? { anotacoes_atendimento: currentConv.lead_notes }
                    : {}),
                  ...(!isPersonalContactMode && catalogoServicosAtivos.length > 0
                    ? { catalogo_servicos_ativos: catalogoServicosAtivos }
                    : {}),
                  ...(!isPersonalContactMode && colegas.length > 0
                    ? { equipe_agentes_disponiveis: colegas }
                    : {}),
                  ...extra,
                },
              };
            };

            const imp = await createImpersonatedClient({
              jobId: "",
              userId: runAsUserId,
              organizationId: org.id,
            });

            let respostaTexto = "";
            let runId: string | null = null;
            let lastRunError = "";
            let respondingAgent: WebhookAgentRow = effectiveAgent;

            if (imp.ok) {
              const runWithSelfHeal = async (
                targetAgent: WebhookAgentRow,
                payload: ReturnType<typeof buildPayload>,
              ) => {
                let res = await runAgent({
                  supabase: imp.sessao.supabase,
                  agent: targetAgent,
                  organization: org,
                  user: { id: imp.sessao.userId, role: imp.sessao.role },
                  triggerKind: "webhook",
                  input: payload,
                  modo: "real",
                  allowLocalComputerTasks: isOwnerSender,
                  localCommandLevel: authorizedGroupChannel ? authorizedCommandLevel : undefined,
                  localChannelId: authorizedGroupChannel?.id ?? null,
                });

                if (
                  !res.ok &&
                  !String(targetAgent.model || "").startsWith("google:") &&
                  res.error.toLowerCase().includes("falta cadastrar a chave")
                ) {
                  const hasGoogleKey = await innerPool.query(
                    `SELECT 1 FROM public.credentials WHERE organization_id = $1 AND provider = 'google' LIMIT 1`,
                    [org.id],
                  );
                  if (hasGoogleKey.rows.length > 0) {
                    await innerPool.query(
                      `UPDATE public.agents SET model = $1, updated_at = now() WHERE id = $2`,
                      [DEFAULT_MODEL_ID, targetAgent.id],
                    );
                    res = await runAgent({
                      supabase: imp.sessao.supabase,
                      agent: { ...targetAgent, model: DEFAULT_MODEL_ID },
                      organization: org,
                      user: { id: imp.sessao.userId, role: imp.sessao.role },
                      triggerKind: "webhook",
                      input: payload,
                      modo: "real",
                      allowLocalComputerTasks: isOwnerSender,
                      localCommandLevel: authorizedGroupChannel
                        ? authorizedCommandLevel
                        : undefined,
                      localChannelId: authorizedGroupChannel?.id ?? null,
                    });
                  }
                }
                return res;
              };

              try {
                const outcome = await runWithSelfHeal(effectiveAgent, buildPayload(effectiveAgent));

                if (outcome.ok) {
                  respostaTexto = outcome.data.output.trim();
                  runId = outcome.data.runId;

                  // Single-turn instant handoff (max 1 hop): if agent transferred or returned to reception,
                  // immediately dispatch the destination agent within this same reply turn.
                  if (
                    !isPersonalContactMode &&
                    (outcome.data.toolsUsed.includes("transferir-agente") ||
                      outcome.data.toolsUsed.includes("devolver-recepcao"))
                  ) {
                    const postTransferRes = await innerPool.query<{
                      active_agent_id: string | null;
                      handoff_summary: string | null;
                    }>(
                      `SELECT active_agent_id, handoff_summary FROM public.whatsapp_conversations WHERE id = $1 LIMIT 1`,
                      [conversation.id],
                    );
                    const nextAgentId = postTransferRes.rows[0]?.active_agent_id;
                    if (nextAgentId && nextAgentId !== effectiveAgent.id) {
                      const nextAgent =
                        teamCtx.members.find((m) => m.agentId === nextAgentId)?.rawAgent ??
                        (await resolveActiveWebhookAgent(innerPool, {
                          organizationId: org.id,
                          activeAgentId: nextAgentId,
                        }));

                      const nextCfg = (nextAgent?.config || {}) as AgentConfigShape;
                      if (nextAgent && nextAgent.status === "active" && nextCfg.enabled !== false) {
                        const handoffPayload = buildPayload(nextAgent, {
                          handoff_origem: {
                            agente_anterior_nome: effectiveAgent.name,
                            agente_anterior_slug: effectiveAgent.slug,
                            resumo:
                              postTransferRes.rows[0]?.handoff_summary ||
                              effectiveHandoffSummary ||
                              "",
                          },
                          resumo_transferencia:
                            postTransferRes.rows[0]?.handoff_summary ||
                            effectiveHandoffSummary ||
                            null,
                        });
                        const secondOutcome = await runWithSelfHeal(nextAgent, handoffPayload);
                        if (secondOutcome.ok && secondOutcome.data.output.trim()) {
                          respostaTexto = secondOutcome.data.output.trim();
                          runId = secondOutcome.data.runId;
                          respondingAgent = nextAgent;
                          console.log(
                            `[webhook/whatsapp] Handoff instantâneo em turno único: ${effectiveAgent.slug} -> ${nextAgent.slug}.`,
                          );
                        }
                      }
                    }
                  }
                } else {
                  runId = outcome.runId;
                  lastRunError = outcome.error;
                  logError("whatsapp.runAgentFailed", new Error(outcome.error));
                }
              } finally {
                await imp.sessao.close();
              }
            }

            // Layer 3: AI chose explicit silence ([NAO_RESPONDER] / [NAO_RESPONDER:bot])
            if (respostaTexto) {
              const silentDirective = parseSilentAiDirective(respostaTexto);
              if (silentDirective.silent) {
                if (isGroup || isOwnerSender || isSelfChat) {
                  console.log(
                    `[webhook/whatsapp] Ignorando [NAO_RESPONDER] em conversa do dono/grupo (${contactPhone}).`,
                  );
                  respostaTexto = "Tudo certo por aqui! Se precisar de algo, é só chamar.";
                } else {
                  console.log(
                    `[webhook/whatsapp] Silêncio inteligente (${silentDirective.isBot ? "bot_loop" : "silent"}) para ${contactPhone} (org=${org.id}).`,
                  );
                  await enviarPresencaWhatsApp({
                    organizationId: org.id,
                    to: from,
                    state: "paused",
                    sessionKey: replySessionKey,
                  });
                  if (silentDirective.isBot) {
                    await pausarPorBotLoop(
                      innerPool,
                      {
                        organizationId: org.id,
                        conversationId: conversation.id,
                        contactName: matchedContact?.name || senderName,
                        contactPhone,
                        debounceKey,
                        lastLoopAlertAt:
                          currentConv?.last_loop_alert_at ?? conversation.last_loop_alert_at,
                      },
                      "Bot externo ou mensagem automática identificada pela IA",
                    );
                  }
                  return;
                }
              }
            }

            if (!respostaTexto) {
              const nomeAssistente =
                cfg.assistantName || respondingAgent.name || "Atendente Virtual";
              if (lastRunError) {
                respostaTexto = `Desculpe, tive uma instabilidade técnica momentânea para consultar o sistema (${lastRunError.split(".")[0]}). Nossa equipe já foi sinalizada e você pode tentar novamente em instantes.`;
              } else {
                const nomeEmpresa = cfg.companyName || org.name;
                respostaTexto = `Olá! Aqui é ${nomeAssistente}, da ${nomeEmpresa}. Como posso te ajudar hoje?`;
              }
            }

            const finalReplyText = isPersonalContactMode
              ? respostaTexto
              : formatAgentSignature({
                  text: respostaTexto,
                  signatureEnabled: Boolean(respondingAgent.signature_enabled),
                  signatureLabel: respondingAgent.signature_label
                    ? String(respondingAgent.signature_label)
                    : null,
                  agentName: String(respondingAgent.name || "Atendente"),
                });

            const envio = await enviarMensagemWhatsApp({
              organizationId: org.id,
              to: from,
              text: finalReplyText,
              instanceId: replyInstanceId,
              sessionKey: replySessionKey,
            });

            await enviarPresencaWhatsApp({
              organizationId: org.id,
              to: from,
              state: "paused",
              sessionKey: replySessionKey,
            });

            if (!envio.ok) {
              logError("whatsapp.sendReplyFailed", new Error(envio.error));
              return;
            }

            const recordedAgentName =
              (respondingAgent.signature_label
                ? String(respondingAgent.signature_label).trim()
                : "") || String(respondingAgent.name || "IA");

            await innerPool.query(
              `INSERT INTO public.whatsapp_messages (
                 organization_id, conversation_id, direction, sender_type, content, provider_msg_id, agent_run_id, agent_id, agent_name
               )
               VALUES ($1, $2, 'outbound', 'ai', $3, $4, $5, $6, $7)`,
              [
                org.id,
                conversation.id,
                finalReplyText,
                envio.messageId ?? null,
                runId,
                respondingAgent.id ?? null,
                recordedAgentName,
              ],
            );

            await innerPool.query(
              `UPDATE public.whatsapp_conversations
               SET last_message_at = now(),
                   last_message_preview = $1,
                   unread_count = 0,
                   updated_at = now()
               WHERE id = $2`,
              [finalReplyText.slice(0, 200), conversation.id],
            );

            if (matchedContact?.bot_mode === "avisar_dono") {
              const who = matchedContact.nickname || matchedContact.name;
              const rel = matchedContact.relationship_label
                ? ` (${matchedContact.relationship_label})`
                : "";
              await notificarDonoWhatsApp({
                organizationId: org.id,
                kind: "handoff",
                text: `💬 *${who}${rel}* mandou mensagem agora no WhatsApp:\n"${cleanText.slice(0, 240)}"\n\n🤖 Respondi em modo pessoal: "${respostaTexto.slice(0, 200)}"`,
              }).catch(() => {});
            }
          } catch (debouncedErr) {
            logError("whatsapp.debouncedReplyError", debouncedErr);
          }
        });
      } catch (procErr) {
        logError("whatsapp.processMessageError", procErr);
      }
    })().catch((bgErr) => logError("whatsapp.backgroundRunner", bgErr));

    return NextResponse.json({ ok: true, status: "queued" });
  } catch (err) {
    logError("whatsapp.webhook", err);
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Erro interno" },
      { status: 500 },
    );
  }
}
