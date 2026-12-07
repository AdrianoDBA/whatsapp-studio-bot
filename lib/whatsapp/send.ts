import { systemPool } from "@/lib/automation/pg";
import { logError } from "@/lib/logger";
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
    const accessToken = inst?.cloud_access_token as string | null;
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
  kind: "handoff" | "daily_summary";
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
