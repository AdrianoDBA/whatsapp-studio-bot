import { systemPool } from "@/lib/automation/pg";
import { logError } from "@/lib/logger";
import { decryptFieldValue } from "@/lib/security/field-crypto";
import { gatewayAuthHeaders, getGatewayUrl } from "./gateway-client";

const GATEWAY_URL = getGatewayUrl();

export type SendWhatsAppResult =
  | { ok: true; provider: "baileys" | "cloud_api"; messageId?: string }
  | { ok: false; error: string };

/**
 * Sends a WhatsApp text message using the organization's configured provider
 * (Baileys local gateway or official Meta Cloud API), targeting a specific
 * instanceId or sessionKey when multiple numbers exist.
 */
export async function enviarMensagemWhatsApp(params: {
  organizationId: string;
  to: string;
  text: string;
  instanceId?: string;
  sessionKey?: string;
}): Promise<SendWhatsAppResult> {
  const cleanText = params.text.trim();
  if (!cleanText) {
    return { ok: false, error: "Mensagem vazia." };
  }

  const pool = systemPool();
  const res = params.instanceId
    ? await pool.query(
        `SELECT id, session_key, provider, status, cloud_phone_number_id, cloud_access_token
         FROM public.whatsapp_instances
         WHERE organization_id = $1 AND id = $2
         LIMIT 1`,
        [params.organizationId, params.instanceId],
      )
    : params.sessionKey
      ? await pool.query(
          `SELECT id, session_key, provider, status, cloud_phone_number_id, cloud_access_token
           FROM public.whatsapp_instances
           WHERE organization_id = $1 AND session_key = $2
           LIMIT 1`,
          [params.organizationId, params.sessionKey],
        )
      : await pool.query(
          `SELECT id, session_key, provider, status, cloud_phone_number_id, cloud_access_token
           FROM public.whatsapp_instances
           WHERE organization_id = $1
           ORDER BY created_at ASC
           LIMIT 1`,
          [params.organizationId],
        );

  const inst = res.rows[0];
  const provider: "baileys" | "cloud_api" =
    inst?.provider === "cloud_api" ? "cloud_api" : "baileys";

  if (provider === "cloud_api") {
    const phoneNumberId = inst?.cloud_phone_number_id as string | null;
    const accessToken = decryptFieldValue(inst?.cloud_access_token as string | null, {
      organizationId: params.organizationId,
      field: "cloud_access_token",
    });
    if (!phoneNumberId || !accessToken) {
      return {
        ok: false,
        error: "Meta Cloud API não possui Phone Number ID ou Token configurados.",
      };
    }

    const toDigits = params.to.replace(/\D/g, "");
    try {
      const apiRes = await fetch(
        `https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId)}/messages`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            messaging_product: "whatsapp",
            recipient_type: "individual",
            to: toDigits,
            type: "text",
            text: { preview_url: false, body: cleanText },
          }),
          signal: AbortSignal.timeout(15_000),
        },
      );

      if (!apiRes.ok) {
        const errBody = await apiRes.text().catch(() => "");
        return {
          ok: false,
          error: `Meta Cloud API erro ${apiRes.status}: ${errBody.slice(0, 200)}`,
        };
      }

      const json = (await apiRes.json().catch(() => ({}))) as {
        messages?: Array<{ id?: string }>;
      };
      return {
        ok: true,
        provider: "cloud_api",
        messageId: json.messages?.[0]?.id,
      };
    } catch (err) {
      logError("whatsapp.send.cloudApi", err);
      return { ok: false, error: "Falha de rede ao enviar pela Meta Cloud API." };
    }
  }

  // Baileys Gateway
  const targetSession = String(params.sessionKey || inst?.session_key || params.organizationId);
  const sendUrl = `${GATEWAY_URL}/session/${encodeURIComponent(targetSession)}/send`;
  const payload = JSON.stringify({ to: params.to, text: cleanText });

  const postToGateway = () =>
    fetch(sendUrl, {
      method: "POST",
      headers: gatewayAuthHeaders({ "Content-Type": "application/json" }),
      body: payload,
      signal: AbortSignal.timeout(15_000),
    });

  try {
    let gwRes = await postToGateway();

    if (!gwRes.ok) {
      const errBody = (await gwRes.json().catch(() => ({}))) as { error?: string };
      const errMsg = errBody.error || `Gateway erro ${gwRes.status}`;

      // If the gateway was mid-reconnect (400 before sendMessage), nudge health-sync and retry once
      if (gwRes.status === 400 && errMsg.toLowerCase().includes("não está conectado")) {
        await fetch(`${GATEWAY_URL}/health-sync`, {
          method: "POST",
          headers: gatewayAuthHeaders(),
          signal: AbortSignal.timeout(2_500),
        }).catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, 1500));
        gwRes = await postToGateway();
        if (gwRes.ok) {
          const retryData = (await gwRes.json().catch(() => ({}))) as { msgId?: string };
          return {
            ok: true,
            provider: "baileys",
            messageId: retryData.msgId,
          };
        }
        const retryErrBody = (await gwRes.json().catch(() => ({}))) as { error?: string };
        return {
          ok: false,
          error: retryErrBody.error || `Gateway erro ${gwRes.status}`,
        };
      }

      return {
        ok: false,
        error: errMsg,
      };
    }

    const data = (await gwRes.json().catch(() => ({}))) as { msgId?: string };
    return {
      ok: true,
      provider: "baileys",
      messageId: data.msgId,
    };
  } catch (err) {
    logError("whatsapp.send.baileys", err);
    return {
      ok: false,
      error: "Não foi possível conectar ao Gateway do WhatsApp para enviar a mensagem.",
    };
  }
}

/**
 * Notifies the organization's configured owner WhatsApp number (for human handoffs
 * or daily executive summaries), respecting notification toggles.
 */
export async function notificarDonoWhatsApp(params: {
  organizationId: string;
  text: string;
  kind: "handoff" | "daily_summary" | "agenda_reminder";
}): Promise<{ ok: true; skipped?: string } | { ok: false; error: string }> {
  const pool = systemPool();
  const res = await pool.query(
    `SELECT id, session_key, owner_notify_phone, notify_handoff, notify_daily_summary
     FROM public.whatsapp_instances
     WHERE organization_id = $1 AND owner_notify_phone IS NOT NULL
     ORDER BY created_at ASC
     LIMIT 1`,
    [params.organizationId],
  );

  const row = res.rows[0];
  const phone = (row?.owner_notify_phone as string | null)?.trim();
  if (!phone) {
    return {
      ok: false,
      error:
        "Número do WhatsApp do responsável não configurado. Defina em WhatsApp & Celular → Notificações.",
    };
  }

  if (params.kind === "handoff" && row?.notify_handoff === false) {
    return { ok: true, skipped: "notificação de transbordo desligada" };
  }
  if (params.kind === "daily_summary" && row?.notify_daily_summary === false) {
    return { ok: true, skipped: "notificação de resumo diário desligada" };
  }

  const sent = await enviarMensagemWhatsApp({
    organizationId: params.organizationId,
    to: phone,
    text: params.text,
    instanceId: row?.id ? String(row.id) : undefined,
    sessionKey: row?.session_key ? String(row.session_key) : undefined,
  });

  if (!sent.ok) {
    return { ok: false, error: sent.error };
  }
  return { ok: true };
}

/**
 * Normalizes a contact name, nickname, or relationship label for case-insensitive
 * accent-free lookup across WhatsApp conversations and saved contacts.
 */
export function normalizeContactLookupText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export type ContactLookupCandidate = {
  conversationId?: string | null;
  instanceId?: string | null;
  contactJid?: string | null;
  phone: string;
  displayName: string;
  aliases: string[];
  lastMessageAt?: string | null;
};

function candidateDedupeKey(c: ContactLookupCandidate): string {
  const digits = c.phone.replace(/\D/g, "");
  if (digits.length >= 8) return `p:${digits.slice(-8)}`;
  const jid = (c.contactJid || "").trim().toLowerCase();
  if (jid) return `j:${jid}`;
  return `n:${normalizeContactLookupText(c.displayName || c.phone)}`;
}

/**
 * Merges conversation + saved-contact entries that refer to the same person
 * and selects the best unambiguous match for a free-text recipient query.
 */
export function resolveDirectWhatsAppCandidate(
  query: string,
  candidates: readonly ContactLookupCandidate[],
): { ok: true; candidate: ContactLookupCandidate } | { ok: false; error: string } {
  const cleanQuery = query.trim();
  const normalizedQuery = normalizeContactLookupText(cleanQuery);
  if (!normalizedQuery) {
    return {
      ok: false,
      error: "Informe o nome, apelido ou número com DDD do contato que deve receber a mensagem.",
    };
  }

  const mergedMap = new Map<string, ContactLookupCandidate>();
  for (const raw of candidates) {
    const jid = (raw.contactJid || "").trim();
    if (/@g\.us$/i.test(jid) || /@broadcast$/i.test(jid)) continue;

    const key = candidateDedupeKey(raw);
    const existing = mergedMap.get(key);
    const aliasPool = [raw.displayName, ...raw.aliases]
      .map((a) => a.trim())
      .filter((a) => a.length > 0);

    if (!existing) {
      mergedMap.set(key, {
        conversationId: raw.conversationId ?? null,
        instanceId: raw.instanceId ?? null,
        contactJid: jid || null,
        phone: raw.phone.trim(),
        displayName: raw.displayName.trim() || raw.phone.trim(),
        aliases: Array.from(new Set(aliasPool)),
        lastMessageAt: raw.lastMessageAt ?? null,
      });
      continue;
    }

    const combinedAliases = Array.from(new Set([...existing.aliases, ...aliasPool]));
    const preferIncomingConv = !existing.conversationId && Boolean(raw.conversationId);
    const preferredDisplay =
      preferIncomingConv && raw.displayName.trim()
        ? raw.displayName.trim()
        : existing.displayName || raw.displayName.trim() || existing.phone;

    mergedMap.set(key, {
      conversationId: existing.conversationId ?? raw.conversationId ?? null,
      instanceId: existing.instanceId ?? raw.instanceId ?? null,
      contactJid: existing.contactJid || jid || null,
      phone: existing.phone || raw.phone.trim(),
      displayName: preferredDisplay,
      aliases: combinedAliases,
      lastMessageAt: existing.lastMessageAt ?? raw.lastMessageAt ?? null,
    });
  }

  const scored: Array<{ candidate: ContactLookupCandidate; score: number }> = [];
  for (const candidate of mergedMap.values()) {
    const terms = Array.from(new Set([candidate.displayName, ...candidate.aliases]))
      .map((t) => normalizeContactLookupText(t))
      .filter((t) => t.length > 0);

    let bestScore = 0;
    for (const term of terms) {
      if (term === normalizedQuery) {
        bestScore = Math.max(bestScore, 4);
      } else if (
        term.startsWith(normalizedQuery) ||
        term.split(" ").some((token) => token === normalizedQuery)
      ) {
        bestScore = Math.max(bestScore, 3);
      } else if (normalizedQuery.length >= 3 && term.includes(normalizedQuery)) {
        bestScore = Math.max(bestScore, 2);
      } else if (term.length >= 3 && normalizedQuery.includes(term)) {
        bestScore = Math.max(bestScore, 1);
      }
    }

    if (bestScore > 0) {
      scored.push({ candidate, score: bestScore });
    }
  }

  if (scored.length === 0) {
    return {
      ok: false,
      error: `Não encontrei nenhum contato ou conversa recente com "${cleanQuery}". Informe o nome completo ou o número com DDD.`,
    };
  }

  const maxScore = Math.max(...scored.map((s) => s.score));
  const topMatches = scored.filter((s) => s.score === maxScore);

  if (topMatches.length > 1) {
    const names = topMatches
      .slice(0, 4)
      .map((m) => m.candidate.displayName)
      .join(", ");
    return {
      ok: false,
      error: `Encontrei mais de um contato parecido com "${cleanQuery}" (${names}). Informe o nome completo ou o número com DDD para evitar envio errado.`,
    };
  }

  const bestMatch = topMatches[0];
  if (!bestMatch) {
    return {
      ok: false,
      error: `Não encontrei nenhum contato ou conversa recente com "${cleanQuery}". Informe o nome completo ou o número com DDD.`,
    };
  }

  return { ok: true, candidate: bestMatch.candidate };
}

function normalizePhoneForLookup(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10 || digits.length === 11) {
    return `55${digits}`;
  }
  return digits;
}

/**
 * Resolves a contact by name, nickname, phone, or direct JID, sends a WhatsApp
 * text message, and records the outbound message in the conversation timeline.
 */
export async function enviarMensagemParaContatoWhatsApp(params: {
  organizationId: string;
  destinatario: string;
  mensagem: string;
  agentId?: string | null;
  agentName?: string | null;
  instanceId?: string;
}): Promise<
  | { ok: true; contactName: string; targetTo: string; messageId?: string }
  | { ok: false; error: string }
> {
  const destinatario = params.destinatario.trim();
  const cleanMessage = params.mensagem.trim();

  if (!destinatario) {
    return { ok: false, error: "Informe o destinatário da mensagem." };
  }
  if (!cleanMessage) {
    return { ok: false, error: "A mensagem para enviar não pode estar vazia." };
  }

  if (/@g\.us$/i.test(destinatario) || /@broadcast$/i.test(destinatario)) {
    return {
      ok: false,
      error: "Para enviar em grupos ou canais do WhatsApp, use a ferramenta enviar-canal-whatsapp.",
    };
  }

  const pool = systemPool();
  const isDirectJid = /@s\.whatsapp\.net$/i.test(destinatario) || /@lid$/i.test(destinatario);
  const rawDigits = destinatario.replace(/\D/g, "");
  const isPhoneTarget =
    !isDirectJid && rawDigits.length >= 10 && /^[\d+\s().-]+$/.test(destinatario);

  let targetTo = "";
  let contactName = destinatario;
  let conversationId: string | null = null;
  let resolvedInstanceId: string | undefined = params.instanceId;
  let contactPhoneForRecord = "";

  if (isDirectJid || isPhoneTarget) {
    const normalizedPhone = isPhoneTarget ? normalizePhoneForLookup(destinatario) : rawDigits;
    targetTo = isDirectJid ? destinatario : normalizedPhone;
    contactPhoneForRecord = normalizedPhone;

    const last8 = normalizedPhone.length >= 8 ? normalizedPhone.slice(-8) : "";
    const convRes = await pool.query<{
      id: string;
      instance_id: string | null;
      contact_jid: string;
      contact_phone: string;
      contact_name: string | null;
    }>(
      `SELECT id, instance_id, contact_jid, contact_phone, contact_name
       FROM public.whatsapp_conversations
       WHERE organization_id = $1
         AND contact_jid NOT LIKE '%@g.us'
         AND contact_jid NOT LIKE '%@broadcast'
         AND (
           contact_jid = $2
           OR ($3 <> '' AND right(regexp_replace(contact_phone, '\\D', '', 'g'), 8) = $3)
         )
       ORDER BY last_message_at DESC NULLS LAST
       LIMIT 1`,
      [params.organizationId, destinatario, last8],
    );

    const existingConv = convRes.rows[0];
    if (existingConv) {
      conversationId = existingConv.id;
      resolvedInstanceId = resolvedInstanceId ?? (existingConv.instance_id || undefined);
      targetTo = existingConv.contact_jid || targetTo;
      contactPhoneForRecord = existingConv.contact_phone || contactPhoneForRecord;
      contactName = existingConv.contact_name?.trim() || contactName;
    }
  } else {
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
        [params.organizationId],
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
        [params.organizationId],
      ),
    ]);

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

    const resolved = resolveDirectWhatsAppCandidate(destinatario, candidates);
    if (!resolved.ok) {
      return { ok: false, error: resolved.error };
    }

    const best = resolved.candidate;
    conversationId = best.conversationId ?? null;
    resolvedInstanceId = resolvedInstanceId ?? (best.instanceId || undefined);
    contactName = best.displayName || destinatario;
    contactPhoneForRecord = best.phone.replace(/\D/g, "") || best.phone;
    targetTo =
      best.contactJid && !/@g\.us$/i.test(best.contactJid) && !/@broadcast$/i.test(best.contactJid)
        ? best.contactJid
        : normalizePhoneForLookup(best.phone);
  }

  if (!targetTo) {
    return {
      ok: false,
      error: `Não foi possível determinar um número ou JID válido para "${destinatario}".`,
    };
  }

  const sent = await enviarMensagemWhatsApp({
    organizationId: params.organizationId,
    to: targetTo,
    text: cleanMessage,
    instanceId: resolvedInstanceId,
  });

  if (!sent.ok) {
    return { ok: false, error: sent.error };
  }

  try {
    const preview = cleanMessage.slice(0, 200);
    if (conversationId) {
      await pool.query(
        `UPDATE public.whatsapp_conversations
         SET last_message_at = now(),
             last_message_preview = $1,
             handoff_status = CASE WHEN handoff_status = 'requested' THEN 'resolved' ELSE handoff_status END,
             updated_at = now()
         WHERE id = $2`,
        [preview, conversationId],
      );
    } else if (contactPhoneForRecord) {
      const jidForInsert = targetTo.includes("@")
        ? targetTo
        : `${contactPhoneForRecord}@s.whatsapp.net`;
      const upsertRes = await pool.query<{ id: string }>(
        `INSERT INTO public.whatsapp_conversations (
           organization_id, instance_id, contact_phone, contact_jid, contact_name, last_message_at, last_message_preview
         )
         VALUES ($1, $2, $3, $4, $5, now(), $6)
         ON CONFLICT (organization_id, contact_phone) DO UPDATE
           SET last_message_at = now(),
               last_message_preview = EXCLUDED.last_message_preview,
               handoff_status = CASE WHEN public.whatsapp_conversations.handoff_status = 'requested' THEN 'resolved' ELSE public.whatsapp_conversations.handoff_status END,
               updated_at = now()
         RETURNING id`,
        [
          params.organizationId,
          resolvedInstanceId ?? null,
          contactPhoneForRecord,
          jidForInsert,
          contactName || contactPhoneForRecord,
          preview,
        ],
      );
      conversationId = upsertRes.rows[0]?.id ?? null;
    }

    if (conversationId) {
      await pool.query(
        `INSERT INTO public.whatsapp_messages (
           organization_id, conversation_id, direction, sender_type, content, provider_msg_id, agent_id, agent_name
         )
         VALUES ($1, $2, 'outbound', 'ai', $3, $4, $5, $6)`,
        [
          params.organizationId,
          conversationId,
          cleanMessage,
          sent.messageId ?? null,
          params.agentId ?? null,
          params.agentName?.trim() || "IA",
        ],
      );
    }
  } catch (err) {
    logError("whatsapp.sendDirectContact.record", err);
  }

  return {
    ok: true,
    contactName,
    targetTo,
    messageId: sent.messageId,
  };
}

/**
 * Best-effort typing indicator ("digitando...") on Baileys local sessions.
 * Silently no-ops on Meta Cloud API or offline sessions.
 */
export async function enviarPresencaWhatsApp(params: {
  organizationId: string;
  to: string;
  state: "composing" | "paused";
  sessionKey?: string;
}): Promise<void> {
  const targetSession = params.sessionKey || params.organizationId;
  try {
    await fetch(`${GATEWAY_URL}/session/${encodeURIComponent(targetSession)}/presence`, {
      method: "POST",
      headers: gatewayAuthHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ to: params.to, state: params.state }),
      signal: AbortSignal.timeout(3_000),
    });
  } catch {
    // Non-critical presence update; ignore failures.
  }
}
