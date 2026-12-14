/**
 * Comandos rápidos no chat pessoal do dono (self-chat) para reativar, pausar,
 * silenciar ou listar conversas com bot pausado — mantendo o cliente totalmente
 * isolado de qualquer comando técnico.
 */
import { systemPool } from "@/lib/automation/pg";
import { cancelarDebounceWhatsApp } from "./debounce";
import { type ContactLookupCandidate, resolveDirectWhatsAppCandidate } from "./send";

export type ParsedOwnerChatCommand =
  | { kind: "resume_bot"; target: string }
  | { kind: "pause_bot"; target: string; durationMinutes: number | null }
  | { kind: "silence_forever"; target: string }
  | { kind: "list_paused" };

function parseDurationToken(token: string): number | null {
  const m = token.trim().match(/^(\d+)(m|min|h|d)$/i);
  if (!m) return null;
  const amount = Number(m[1]);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const unit = (m[2] || "").toLowerCase();
  if (unit === "m" || unit === "min") return Math.min(amount, 10080);
  if (unit === "h") return Math.min(amount * 60, 10080);
  if (unit === "d") return Math.min(amount * 1440, 10080);
  return null;
}

/**
 * Parses `/bot <target>`, `/pausar <target> [duration]`, `/silenciar <target>`, or `/pausados`.
 */
export function parseOwnerChatCommand(text: string): ParsedOwnerChatCommand | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return null;

  if (/^\/pausados(?:\s|$)/i.test(trimmed)) {
    return { kind: "list_paused" };
  }

  const botMatch = trimmed.match(/^\/bot\s+(.+)$/i);
  if (botMatch?.[1]?.trim()) {
    return { kind: "resume_bot", target: botMatch[1].trim() };
  }

  const silenceMatch = trimmed.match(/^\/silenciar\s+(.+)$/i);
  if (silenceMatch?.[1]?.trim()) {
    return { kind: "silence_forever", target: silenceMatch[1].trim() };
  }

  const pauseMatch = trimmed.match(/^\/pausar\s+(.+)$/i);
  if (pauseMatch?.[1]?.trim()) {
    const tokens = pauseMatch[1].trim().split(/\s+/);
    const lastToken = tokens[tokens.length - 1] ?? "";
    const parsedDuration = tokens.length > 1 ? parseDurationToken(lastToken) : null;
    const target =
      parsedDuration !== null ? tokens.slice(0, -1).join(" ").trim() : pauseMatch[1].trim();
    if (target) {
      return { kind: "pause_bot", target, durationMinutes: parsedDuration };
    }
  }

  return null;
}

function normalizeTargetPhoneDigits(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10 || digits.length === 11) {
    return `55${digits}`;
  }
  return digits;
}

async function resolveTargetConversationOrContact(
  organizationId: string,
  target: string,
): Promise<
  | {
      ok: true;
      conversationId: string | null;
      phone: string;
      displayName: string;
      contactJid: string | null;
    }
  | { ok: false; error: string }
> {
  const pool = systemPool();
  const rawDigits = target.replace(/\D/g, "");
  const isPhone = rawDigits.length >= 8 && /^[\d+\s().-]+$/.test(target.trim());

  const [convRes, contactRes] = await Promise.all([
    pool.query<{
      id: string;
      instance_id: string | null;
      contact_jid: string;
      contact_phone: string;
      contact_name: string | null;
      last_message_at: string | null;
    }>(
      `SELECT id, instance_id, contact_jid, contact_phone, contact_name, last_message_at
       FROM public.whatsapp_conversations
       WHERE organization_id = $1
         AND contact_jid NOT LIKE '%@g.us'
         AND contact_jid NOT LIKE '%@broadcast'
       ORDER BY last_message_at DESC NULLS LAST
       LIMIT 200`,
      [organizationId],
    ),
    pool.query<{
      phone: string;
      name: string;
      nickname: string | null;
      relationship_label: string | null;
    }>(
      `SELECT phone, name, nickname, relationship_label
       FROM public.contacts
       WHERE organization_id = $1
       LIMIT 500`,
      [organizationId],
    ),
  ]);

  if (isPhone) {
    const normalizedPhone = normalizeTargetPhoneDigits(target);
    const last8 = normalizedPhone.slice(-8);
    const matchedConv = convRes.rows.find(
      (r) => r.contact_phone.replace(/\D/g, "").slice(-8) === last8,
    );
    const matchedContact = contactRes.rows.find(
      (r) => r.phone.replace(/\D/g, "").slice(-8) === last8,
    );
    return {
      ok: true,
      conversationId: matchedConv?.id ?? null,
      phone: matchedConv?.contact_phone ?? normalizedPhone,
      displayName: matchedConv?.contact_name || matchedContact?.name || normalizedPhone,
      contactJid: matchedConv?.contact_jid ?? `${normalizedPhone}@s.whatsapp.net`,
    };
  }

  const candidates: ContactLookupCandidate[] = [
    ...convRes.rows.map((r) => ({
      conversationId: r.id,
      instanceId: r.instance_id,
      contactJid: r.contact_jid,
      phone: r.contact_phone,
      displayName: (r.contact_name || r.contact_phone).trim(),
      aliases: [r.contact_name || "", r.contact_phone].filter(Boolean),
      lastMessageAt: r.last_message_at,
    })),
    ...contactRes.rows.map((r) => ({
      phone: r.phone,
      displayName: r.name.trim(),
      aliases: [r.name, r.nickname || "", r.relationship_label || ""].filter(Boolean),
    })),
  ];

  const resolved = resolveDirectWhatsAppCandidate(target, candidates);
  if (!resolved.ok) {
    return { ok: false, error: resolved.error };
  }

  return {
    ok: true,
    conversationId: resolved.candidate.conversationId ?? null,
    phone: resolved.candidate.phone,
    displayName: resolved.candidate.displayName,
    contactJid: resolved.candidate.contactJid ?? null,
  };
}

function formatPauseReason(reason: string | null, pausedUntil: string | null): string {
  const base =
    reason === "bot_loop"
      ? "🤖 Bot/Loop bloqueado"
      : reason === "human_takeover"
        ? "👤 Você assumiu"
        : reason === "handoff"
          ? "🙋 Transbordo"
          : "⏸️ Pausa manual";

  if (!pausedUntil) return `${base} (indefinido)`;
  const dt = new Date(pausedUntil);
  if (!Number.isFinite(dt.getTime())) return base;
  const hhmm = dt.toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Sao_Paulo",
  });
  return `${base} (volta às ${hhmm})`;
}

/**
 * Executes silent owner control commands sent from the owner's self-chat
 * (`/bot`, `/pausar`, `/silenciar`, `/pausados`). Returns `null` if the text is
 * not one of these commands.
 */
export async function processarComandoDonoSelfChat(params: {
  organizationId: string;
  text: string;
}): Promise<string | null> {
  const parsed = parseOwnerChatCommand(params.text);
  if (!parsed) return null;

  const pool = systemPool();

  if (parsed.kind === "list_paused") {
    const res = await pool.query<{
      contact_name: string | null;
      contact_phone: string;
      pause_reason: string | null;
      bot_paused_until: string | null;
    }>(
      `SELECT contact_name, contact_phone, pause_reason, bot_paused_until
       FROM public.whatsapp_conversations
       WHERE organization_id = $1 AND bot_paused = true
       ORDER BY updated_at DESC
       LIMIT 15`,
      [params.organizationId],
    );

    if (res.rows.length === 0) {
      return "✅ Nenhuma conversa está com o bot pausado no momento.";
    }

    const lines = res.rows.map((r, idx) => {
      const name = r.contact_name?.trim() || r.contact_phone;
      const info = formatPauseReason(r.pause_reason, r.bot_paused_until);
      return `${idx + 1}. *${name}* (+${r.contact_phone}) — ${info}`;
    });

    return [
      `⏸️ *Conversas com bot pausado (${res.rows.length}):*`,
      "",
      ...lines,
      "",
      "• Para religar: `/bot Nome ou Número`",
      "• Para silenciar sempre: `/silenciar Nome ou Número`",
    ].join("\n");
  }

  const targetRes = await resolveTargetConversationOrContact(params.organizationId, parsed.target);
  if (!targetRes.ok) {
    return `❌ ${targetRes.error}`;
  }

  const { conversationId, phone, displayName, contactJid } = targetRes;
  const cleanDigits = phone.replace(/\D/g, "");
  const last8 = cleanDigits.length >= 8 ? cleanDigits.slice(-8) : "";

  if (parsed.kind === "resume_bot") {
    if (conversationId) {
      await pool.query(
        `UPDATE public.whatsapp_conversations
         SET bot_paused = false,
             bot_paused_until = NULL,
             pause_reason = NULL,
             pause_detail = NULL,
             handoff_status = CASE WHEN handoff_status IN ('requested', 'in_progress') THEN 'resolved' ELSE handoff_status END,
             updated_at = now()
         WHERE id = $1 AND organization_id = $2`,
        [conversationId, params.organizationId],
      );
    }

    if (last8) {
      await pool.query(
        `UPDATE public.contacts
         SET bot_mode = 'comercial', updated_at = now()
         WHERE organization_id = $1 AND phone_last8 = $2 AND bot_mode = 'silencioso'`,
        [params.organizationId, last8],
      );
    }

    return `▶️ *Bot reativado* para *${displayName}* (+${phone}). Se o contato mandar nova mensagem, o agente voltará a responder normalmente.`;
  }

  if (parsed.kind === "pause_bot") {
    cancelarDebounceWhatsApp(`${params.organizationId}:${phone}`);
    const pausedUntil =
      parsed.durationMinutes !== null
        ? new Date(Date.now() + parsed.durationMinutes * 60_000).toISOString()
        : null;
    const pauseDetail =
      parsed.durationMinutes !== null
        ? `Pausado via comando por ${parsed.durationMinutes} min`
        : "Pausado manualmente via comando";

    if (conversationId) {
      await pool.query(
        `UPDATE public.whatsapp_conversations
         SET bot_paused = true,
             bot_paused_until = $1,
             pause_reason = 'manual',
             pause_detail = $2,
             updated_at = now()
         WHERE id = $3 AND organization_id = $4`,
        [pausedUntil, pauseDetail, conversationId, params.organizationId],
      );
    } else if (cleanDigits) {
      await pool.query(
        `INSERT INTO public.whatsapp_conversations (
           organization_id, contact_phone, contact_jid, contact_name, bot_paused, bot_paused_until, pause_reason, pause_detail
         )
         VALUES ($1, $2, $3, $4, true, $5, 'manual', $6)
         ON CONFLICT (organization_id, contact_phone) DO UPDATE SET
           bot_paused = true,
           bot_paused_until = EXCLUDED.bot_paused_until,
           pause_reason = 'manual',
           pause_detail = EXCLUDED.pause_detail,
           updated_at = now()`,
        [
          params.organizationId,
          phone,
          contactJid || `${cleanDigits}@s.whatsapp.net`,
          displayName,
          pausedUntil,
          pauseDetail,
        ],
      );
    }

    const durationLabel =
      parsed.durationMinutes !== null
        ? `por ${parsed.durationMinutes} min`
        : "até você reativar com `/bot`";
    return `⏸️ *Bot pausado* para *${displayName}* (+${phone}) ${durationLabel}.`;
  }

  // silence_forever
  cancelarDebounceWhatsApp(`${params.organizationId}:${phone}`);
  if (conversationId) {
    await pool.query(
      `UPDATE public.whatsapp_conversations
       SET bot_paused = true,
           bot_paused_until = NULL,
           pause_reason = 'bot_loop',
           pause_detail = 'Silenciado permanentemente pelo dono',
           updated_at = now()
       WHERE id = $1 AND organization_id = $2`,
      [conversationId, params.organizationId],
    );
  }

  if (cleanDigits) {
    await pool.query(
      `INSERT INTO public.contacts (
         organization_id, phone, name, category, bot_mode, source
       )
       VALUES ($1, $2, $3, 'outro', 'silencioso', 'manual')
       ON CONFLICT (organization_id, phone) DO UPDATE SET
         bot_mode = 'silencioso',
         updated_at = now()`,
      [params.organizationId, cleanDigits, displayName || cleanDigits],
    );
  }

  return `🔇 *Silenciado permanentemente:* *${displayName}* (+${phone}) foi marcado como modo *Silencioso* e o bot não responderá mais a esse contato. Use \`/bot ${phone}\` se quiser reativar um dia.`;
}
