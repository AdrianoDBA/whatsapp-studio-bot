import { systemPool } from "@/lib/automation/pg";
import { logError } from "@/lib/logger";
import {
  CHANNEL_PRESETS,
  type ChannelSuggestedPreset,
  type GatewayGroupInfo,
  type WhatsAppChannel,
  type WhatsAppChannelDelivery,
  type WhatsAppChannelPriority,
  type WhatsAppChannelTargetType,
} from "./channel-presets";
import { gatewayAuthHeaders, getGatewayUrl } from "./gateway-client";
import { enviarMensagemWhatsApp } from "./send";

export {
  CHANNEL_PRESETS,
  type ChannelSuggestedPreset,
  type GatewayGroupInfo,
  type WhatsAppChannel,
  type WhatsAppChannelDelivery,
  type WhatsAppChannelPriority,
  type WhatsAppChannelTargetType,
};

const GATEWAY_URL = getGatewayUrl();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Normalizes a human-typed channel identifier into uppercase `[A-Z0-9_-]` format.
 */
export function normalizeChannelCode(raw: string): string {
  const normalized = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return normalized;
}

/**
 * Splits long WhatsApp text cleanly along line/word boundaries so Baileys delivery stays reliable.
 */
export function splitLongWhatsAppMessage(text: string, maxLen = 3500): string[] {
  const clean = text.trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];

  const chunks: string[] = [];
  let remaining = clean;

  while (remaining.length > maxLen) {
    let splitAt = remaining.lastIndexOf("\n", maxLen);
    if (splitAt < Math.floor(maxLen * 0.5)) {
      splitAt = remaining.lastIndexOf(" ", maxLen);
    }
    if (splitAt < Math.floor(maxLen * 0.3)) {
      splitAt = maxLen;
    }
    chunks.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }

  if (remaining.length > 0) {
    chunks.push(remaining);
  }
  return chunks;
}

/**
 * Formats an outbound message with a clear agent/window signature and priority indicator.
 */
export function formatChannelMessage(params: {
  prefix?: string | null;
  agentName?: string | null;
  channelCode: string;
  priority: WhatsAppChannelPriority;
  message: string;
}): string {
  const priorityTag =
    params.priority === "critico"
      ? "🚨 *CRÍTICO*"
      : params.priority === "alerta"
        ? "⚠️ *ALERTA*"
        : "";

  const headerParts: string[] = [];
  if (params.prefix?.trim()) {
    headerParts.push(`*${params.prefix.trim()}*`);
  } else if (params.agentName?.trim()) {
    headerParts.push(`*[${params.agentName.trim()} • ${params.channelCode}]*`);
  } else {
    headerParts.push(`*[${params.channelCode}]*`);
  }

  if (priorityTag) {
    headerParts.push(priorityTag);
  }

  return `${headerParts.join(" — ")}\n${params.message.trim()}`;
}

/**
 * Normalizes a manually entered phone number or WhatsApp JID into a valid target JID.
 */
export function normalizeTargetJid(
  rawTarget: string,
  targetType: WhatsAppChannelTargetType,
): string {
  const trimmed = rawTarget.trim();
  if (!trimmed) return "";
  if (trimmed.includes("@")) return trimmed;
  const digits = trimmed.replace(/\D/g, "");
  if (!digits) return "";
  if (targetType === "group") {
    return `${digits}@g.us`;
  }
  return `${digits}@s.whatsapp.net`;
}

export async function listWhatsAppChannels(organizationId: string): Promise<WhatsAppChannel[]> {
  const pool = systemPool();
  const res = await pool.query(
    `SELECT c.*,
            COALESCE(c.command_level, 1) AS command_level,
            COALESCE(c.require_solo_group, true) AS require_solo_group,
            a.name AS default_agent_name,
            a.slug AS default_agent_slug
     FROM public.whatsapp_channels c
     LEFT JOIN public.agents a ON a.id = c.default_agent_id
     WHERE c.organization_id = $1
     ORDER BY c.is_active DESC, c.code ASC`,
    [organizationId],
  );
  return res.rows.map((row) => ({
    ...(row as WhatsAppChannel),
    command_level: row.command_level === 3 ? 3 : row.command_level === 2 ? 2 : 1,
    require_solo_group: row.require_solo_group !== false,
  }));
}

export async function listRecentChannelDeliveries(
  organizationId: string,
  limit = 30,
): Promise<WhatsAppChannelDelivery[]> {
  const pool = systemPool();
  const res = await pool.query(
    `SELECT d.*, c.code AS channel_code, c.name AS channel_name
     FROM public.whatsapp_channel_deliveries d
     JOIN public.whatsapp_channels c ON c.id = d.channel_id
     WHERE d.organization_id = $1
     ORDER BY d.created_at DESC
     LIMIT $2`,
    [organizationId, limit],
  );
  return res.rows as WhatsAppChannelDelivery[];
}

export async function listGatewayGroups(sessionKey: string): Promise<{
  ok: boolean;
  groups: GatewayGroupInfo[];
  error?: string;
}> {
  try {
    const res = await fetch(`${GATEWAY_URL}/session/${encodeURIComponent(sessionKey)}/groups`, {
      method: "GET",
      headers: gatewayAuthHeaders({ "Content-Type": "application/json" }),
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      return { ok: false, groups: [], error: `Gateway respondeu HTTP ${res.status}.` };
    }
    const json = (await res.json()) as {
      ok?: boolean;
      groups?: GatewayGroupInfo[];
      error?: string;
    };
    return {
      ok: Boolean(json.ok),
      groups: Array.isArray(json.groups) ? json.groups : [],
      error: json.error,
    };
  } catch (err) {
    logError("whatsapp.channels.listGatewayGroups", err);
    return {
      ok: false,
      groups: [],
      error: "Não foi possível consultar o Gateway do WhatsApp agora.",
    };
  }
}

export type SendChannelResult =
  | {
      ok: true;
      channelCode: string;
      channelName: string;
      targetJid: string;
      chunksSent: number;
    }
  | { ok: false; error: string };

/**
 * Resolves a destination WhatsApp window by channel code, channel UUID, or agent ID/slug,
 * enforces per-hour rate limiting, formats signature, and dispatches via Baileys/Cloud API.
 */
export async function enviarParaCanalWhatsApp(params: {
  organizationId: string;
  channelRef: string;
  message: string;
  priority?: WhatsAppChannelPriority;
  agentId?: string | null;
  agentName?: string | null;
}): Promise<SendChannelResult> {
  const cleanMsg = params.message.trim();
  if (!cleanMsg) {
    return { ok: false, error: "Mensagem vazia." };
  }

  const ref = params.channelRef.trim();
  const normalizedCode = normalizeChannelCode(ref);
  const priority: WhatsAppChannelPriority = params.priority ?? "info";
  const pool = systemPool();

  // Resolution order: exact code -> UUID (channel id or default_agent_id) -> matching agent slug
  let channel: WhatsAppChannel | undefined;

  if (normalizedCode) {
    const byCode = await pool.query(
      `SELECT c.*, a.name AS default_agent_name, a.slug AS default_agent_slug
       FROM public.whatsapp_channels c
       LEFT JOIN public.agents a ON a.id = c.default_agent_id
       WHERE c.organization_id = $1 AND c.code = $2
       LIMIT 1`,
      [params.organizationId, normalizedCode],
    );
    channel = byCode.rows[0] as WhatsAppChannel | undefined;
  }

  if (!channel && UUID_RE.test(ref)) {
    const byUuid = await pool.query(
      `SELECT c.*, a.name AS default_agent_name, a.slug AS default_agent_slug
       FROM public.whatsapp_channels c
       LEFT JOIN public.agents a ON a.id = c.default_agent_id
       WHERE c.organization_id = $1 AND (c.id = $2::uuid OR c.default_agent_id = $2::uuid)
       ORDER BY (c.id = $2::uuid) DESC, c.created_at ASC
       LIMIT 1`,
      [params.organizationId, ref],
    );
    channel = byUuid.rows[0] as WhatsAppChannel | undefined;
  }

  if (!channel) {
    const slugGuess = ref.toLowerCase();
    const byAgentSlug = await pool.query(
      `SELECT c.*, a.name AS default_agent_name, a.slug AS default_agent_slug
       FROM public.whatsapp_channels c
       JOIN public.agents a ON a.id = c.default_agent_id
       WHERE c.organization_id = $1 AND LOWER(a.slug) = $2
       ORDER BY c.created_at ASC
       LIMIT 1`,
      [params.organizationId, slugGuess],
    );
    channel = byAgentSlug.rows[0] as WhatsAppChannel | undefined;
  }

  if (!channel && params.agentId && UUID_RE.test(params.agentId)) {
    const byCallerAgent = await pool.query(
      `SELECT c.*, a.name AS default_agent_name, a.slug AS default_agent_slug
       FROM public.whatsapp_channels c
       LEFT JOIN public.agents a ON a.id = c.default_agent_id
       WHERE c.organization_id = $1 AND c.default_agent_id = $2::uuid
       ORDER BY c.created_at ASC
       LIMIT 1`,
      [params.organizationId, params.agentId],
    );
    channel = byCallerAgent.rows[0] as WhatsAppChannel | undefined;
  }

  if (!channel) {
    return {
      ok: false,
      error:
        `Janela/canal "${params.channelRef}" não encontrado. ` +
        "Cadastre o canal em WhatsApp & Números → Janelas & Canais por Agente.",
    };
  }

  if (!channel.is_active) {
    return {
      ok: false,
      error: `O canal "${channel.name}" (${channel.code}) está pausado.`,
    };
  }

  // Enforce hourly rate limit
  const rateRes = await pool.query<{ total: string }>(
    `SELECT count(*)::text AS total
     FROM public.whatsapp_channel_deliveries
     WHERE channel_id = $1 AND status = 'sent' AND created_at > now() - interval '1 hour'`,
    [channel.id],
  );
  const recentCount = Number(rateRes.rows[0]?.total ?? 0);
  if (recentCount >= channel.rate_limit_per_hour) {
    await pool.query(
      `INSERT INTO public.whatsapp_channel_deliveries (
         organization_id, channel_id, agent_id, priority, message_preview, status, error_message
       ) VALUES ($1, $2, $3, $4, $5, 'rate_limited', $6)`,
      [
        params.organizationId,
        channel.id,
        params.agentId ?? channel.default_agent_id,
        priority,
        cleanMsg.slice(0, 200),
        `Limite por hora (${channel.rate_limit_per_hour}) atingido.`,
      ],
    );
    return {
      ok: false,
      error: `Canal ${channel.code} atingiu o limite de ${channel.rate_limit_per_hour} mensagens/hora.`,
    };
  }

  const formatted = formatChannelMessage({
    prefix: channel.signature_prefix,
    agentName: params.agentName ?? channel.default_agent_name,
    channelCode: channel.code,
    priority,
    message: cleanMsg,
  });

  const chunks = splitLongWhatsAppMessage(formatted, 3500);
  for (const chunk of chunks) {
    const sent = await enviarMensagemWhatsApp({
      organizationId: params.organizationId,
      to: channel.target_jid,
      text: chunk,
      instanceId: channel.instance_id ?? undefined,
    });
    if (!sent.ok) {
      await pool.query(
        `INSERT INTO public.whatsapp_channel_deliveries (
           organization_id, channel_id, agent_id, priority, message_preview, status, error_message
         ) VALUES ($1, $2, $3, $4, $5, 'failed', $6)`,
        [
          params.organizationId,
          channel.id,
          params.agentId ?? channel.default_agent_id,
          priority,
          cleanMsg.slice(0, 200),
          sent.error.slice(0, 400),
        ],
      );
      return { ok: false, error: sent.error };
    }
  }

  await pool.query(
    `INSERT INTO public.whatsapp_channel_deliveries (
       organization_id, channel_id, agent_id, priority, message_preview, status
     ) VALUES ($1, $2, $3, $4, $5, 'sent')`,
    [
      params.organizationId,
      channel.id,
      params.agentId ?? channel.default_agent_id,
      priority,
      cleanMsg.slice(0, 200),
    ],
  );

  return {
    ok: true,
    channelCode: channel.code,
    channelName: channel.name,
    targetJid: channel.target_jid,
    chunksSent: chunks.length,
  };
}
