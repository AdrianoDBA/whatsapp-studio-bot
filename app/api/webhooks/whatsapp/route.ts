import { NextResponse } from "next/server";
import { createImpersonatedClient } from "@/lib/automation/impersonate";
import { systemPool } from "@/lib/automation/pg";
import type { CommandLevel } from "@/lib/computer/mac-commands";
import { getLicenseStatus } from "@/lib/license/verify";
import { logError } from "@/lib/logger";
import { isPersonalContact, resolveContactByPhone } from "@/lib/personal/personal-context";
import { recordSecurityAuditEvent } from "@/lib/security/audit-log";
import { decryptFieldValue } from "@/lib/security/field-crypto";
import { maskPhone } from "@/lib/security/pii-redactor";
import { checkWebhookContactRateLimit } from "@/lib/security/webhook-rate-limit";
import { detectAutomatedBotSignature, detectConversationLoop } from "@/lib/whatsapp/bot-guard";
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
  enviarMensagemWhatsApp,
  enviarPresencaWhatsApp,
  notificarDonoWhatsApp,
} from "@/lib/whatsapp/send";
import {
  handleGroupDirectShortcuts,
  resolveAuthorizedGroupChannel,
} from "@/lib/whatsapp/webhook/group-handler";
import {
  normalizeContactPhone,
  parseIncomingWebhookPayload,
  pausarPorBotLoop,
  phonesMatchForOwner,
  resolveActiveWebhookAgent,
  resolveWebhookOrgAndInstance,
  sanitizePauseMinutes,
} from "@/lib/whatsapp/webhook/helpers";
import { executeDebouncedWhatsAppReply } from "@/lib/whatsapp/webhook/reply-pipeline";
import {
  type AgentConfigShape,
  type AuthorizedGroupChannel,
  MAX_WEBHOOK_BYTES,
  type WebhookConversationRow,
  type WebhookIncomingBody,
} from "@/lib/whatsapp/webhook/types";

export const runtime = "nodejs";

const VERIFY_TOKEN =
  process.env.WHATSAPP_VERIFY_TOKEN?.trim() ||
  (process.env.NODE_ENV !== "production" ? "studio_verify_token_2026" : "");

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const mode = searchParams.get("hub.mode");
  const token = searchParams.get("hub.verify_token");
  const challenge = searchParams.get("hub.challenge");

  if (mode === "subscribe" && VERIFY_TOKEN && timingSafeStringEqual(token, VERIFY_TOKEN)) {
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
    const parsed = parseIncomingWebhookPayload(body);

    const {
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
    } = parsed;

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
        const resolved = await resolveWebhookOrgAndInstance(pool, { isCloudApi, sessionId });
        if (!resolved) {
          logError(
            "whatsapp.noOrganization",
            new Error(`Nenhuma organização encontrada para ${sessionId}`),
          );
          return;
        }
        const { org, matchedInstance } = resolved;

        // Early idempotency guard for inbound retries (before media download/LLM).
        if (!isGroup && !isSelfChat && !isFromMe && !body.human_takeover && providerMsgId) {
          const dupMsgRes = await pool.query<{ id: string }>(
            `SELECT id FROM public.whatsapp_messages
             WHERE organization_id = $1 AND provider_msg_id = $2
             LIMIT 1`,
            [org.id, providerMsgId],
          );
          if (dupMsgRes.rows[0]) {
            return;
          }
        }

        // Human Takeover: owner replied manually from phone/Web -> pause bot & log outbound message.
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
            `[webhook/whatsapp] Human Takeover: ${maskPhone(contactPhone)} pausado (${pauseMinutes > 0 ? `${pauseMinutes} min` : "indefinido"}, org=${org.id}).`,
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

        // Opt-in Group Gate
        let authorizedGroupChannel: AuthorizedGroupChannel | null = null;
        let authorizedCommandLevel: CommandLevel = 1;
        if (isGroup) {
          const groupAuth = await resolveAuthorizedGroupChannel(pool, {
            organizationId: org.id,
            groupJid: from,
            isOwnerSender,
            isFromMe,
          });
          if (!groupAuth) return;
          authorizedGroupChannel = groupAuth.channel;
          authorizedCommandLevel = groupAuth.commandLevel;
        }

        const activeSessionKey = matchedInstance?.session_key || org.id;

        // 2. Se veio áudio/imagem da Meta Cloud API, baixa os bytes agora
        let mediaToProcess: WhatsAppIncomingMedia | null = inlineMedia;
        if (!mediaToProcess && cloudMediaRef) {
          const accessToken = decryptFieldValue(matchedInstance?.cloud_access_token, {
            organizationId: org.id,
            field: "cloud_access_token",
          });
          if (accessToken) {
            mediaToProcess = await baixarMidiaMetaCloud({
              mediaId: cloudMediaRef.id,
              accessToken,
              kind: cloudMediaRef.kind,
            });
          }
        }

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

        // Upgrade legacy @lid conversation row when real phone is resolved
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
           RETURNING id, bot_paused, bot_paused_until, pause_reason, last_loop_alert_at, handoff_status, active_agent_id, instance_id, lgpd_opted_out, lgpd_notice_sent_at`,
          [
            org.id,
            contactPhone,
            from,
            senderName,
            matchedInstance?.id ?? null,
            cleanText.slice(0, 200),
          ],
        );

        const conversation = convRes.rows[0] as WebhookConversationRow & {
          lgpd_opted_out?: boolean;
          lgpd_notice_sent_at?: string | null;
        };

        const insertedInboundRes = await pool.query<{ id: string }>(
          `INSERT INTO public.whatsapp_messages (
             organization_id, conversation_id, direction, sender_type, content, provider_msg_id
           )
           VALUES ($1, $2, 'inbound', 'contact', $3, $4)
           ON CONFLICT (organization_id, provider_msg_id) WHERE provider_msg_id IS NOT NULL DO NOTHING
           RETURNING id`,
          [org.id, conversation.id, cleanText, providerMsgId],
        );
        const insertedInboundId = insertedInboundRes.rows[0]?.id ?? "";
        if (providerMsgId && !insertedInboundId) {
          // Concurrent duplicate delivery already inserted by another worker.
          return;
        }

        // Per-contact sliding-window rate limiter for external individual chats
        if (!isGroup && !isOwnerSender && !isSelfChat) {
          const rl = checkWebhookContactRateLimit(`${org.id}:${contactPhone}`, 12);
          if (!rl.allowed) {
            console.warn(
              `[webhook/whatsapp] Rate limit excedido para ${maskPhone(contactPhone)} (org=${org.id}).`,
            );
            void recordSecurityAuditEvent({
              organizationId: org.id,
              actorType: "contact",
              eventType: "security.rate_limited",
              severity: "warn",
              targetRef: maskPhone(contactPhone),
              summary: "Excesso de mensagens por minuto bloqueado pelo rate limit do webhook.",
            });
            return;
          }

          // LGPD titular commands (/privacidade, /esquecer, /descadastrar)
          const lowerCmd = cleanText.trim().toLowerCase();
          if (lowerCmd === "/privacidade" || lowerCmd === "privacidade lgpd") {
            const dpoRes = await pool.query<{ lgpd_dpo_contact: string | null }>(
              `SELECT lgpd_dpo_contact FROM public.owner_personal_settings WHERE organization_id = $1 LIMIT 1`,
              [org.id],
            );
            const dpoContact = dpoRes.rows[0]?.lgpd_dpo_contact?.trim();
            const privacyReply =
              `🔒 *Aviso de Privacidade & LGPD — ${org.name}*\n\n` +
              `Este atendimento utiliza assistência automatizada por IA para responder suas mensagens e registrar solicitações ou agendamentos.\n` +
              `Seus dados (nome, telefone e histórico da conversa) são usados apenas para esse atendimento e protegidos com controle de acesso e retenção limitada.\n` +
              (dpoContact ? `• Encarregado/Contato de Privacidade: ${dpoContact}\n` : "") +
              `• Para interromper o atendimento automático e solicitar remoção/anonimização dos seus dados, envie */esquecer*.`;
            const privSent = await enviarMensagemWhatsApp({
              organizationId: org.id,
              to: from,
              text: privacyReply,
              instanceId: matchedInstance?.id,
              sessionKey: activeSessionKey,
            });
            if (privSent.ok) {
              await pool.query(
                `INSERT INTO public.whatsapp_messages (organization_id, conversation_id, direction, sender_type, content, provider_msg_id, agent_name)
                 VALUES ($1, $2, 'outbound', 'ai', $3, $4, 'Privacidade & LGPD')`,
                [org.id, conversation.id, privacyReply, privSent.messageId ?? null],
              );
              await pool.query(
                `UPDATE public.whatsapp_conversations SET lgpd_notice_sent_at = COALESCE(lgpd_notice_sent_at, now()), updated_at = now() WHERE id = $1`,
                [conversation.id],
              );
            }
            return;
          }

          if (lowerCmd === "/esquecer" || lowerCmd === "/descadastrar" || lowerCmd === "/sair") {
            await pool.query(
              `UPDATE public.whatsapp_conversations
               SET lgpd_opted_out = true,
                   bot_paused = true,
                   bot_paused_until = NULL,
                   pause_reason = 'lgpd_opt_out',
                   pause_detail = 'Titular solicitou opt-out/esquecimento via WhatsApp (LGPD Art. 18)',
                   updated_at = now()
               WHERE id = $1`,
              [conversation.id],
            );
            await pool.query(
              `UPDATE public.contacts
               SET lgpd_consent_status = 'opted_out',
                   lgpd_opt_out_at = now(),
                   bot_mode = 'silencioso',
                   updated_at = now()
               WHERE organization_id = $1 AND (phone = $2 OR phone_last8 = $3)`,
              [org.id, contactPhone, contactPhone.slice(-8)],
            );
            void recordSecurityAuditEvent({
              organizationId: org.id,
              actorType: "contact",
              eventType: "lgpd.opt_out",
              severity: "warn",
              targetRef: maskPhone(contactPhone),
              summary: "Titular solicitou opt-out/exclusão via comando no WhatsApp.",
            });
            const optOutReply =
              `✅ *Solicitação registrada (LGPD)*\n\n` +
              `O atendimento automático foi pausado imediatamente para o seu número e nossa equipe foi notificada para concluir a exclusão/anonimização dos seus dados, se desejar.`;
            const optSent = await enviarMensagemWhatsApp({
              organizationId: org.id,
              to: from,
              text: optOutReply,
              instanceId: matchedInstance?.id,
              sessionKey: activeSessionKey,
            });
            if (optSent.ok) {
              await pool.query(
                `INSERT INTO public.whatsapp_messages (organization_id, conversation_id, direction, sender_type, content, provider_msg_id, agent_name)
                 VALUES ($1, $2, 'outbound', 'ai', $3, $4, 'Privacidade & LGPD')`,
                [org.id, conversation.id, optOutReply, optSent.messageId ?? null],
              );
            }
            void notificarDonoWhatsApp({
              organizationId: org.id,
              kind: "handoff",
              text: `🔒 *Solicitação LGPD (/esquecer)*\nO contato ${maskPhone(contactPhone)} pediu opt-out/exclusão de dados pelo WhatsApp. A IA foi pausada automaticamente.\nVocê pode exportar ou anonimizar os dados em *Configurações → Segurança & LGPD*.`,
            }).catch(() => {});
            return;
          }

          if (conversation.lgpd_opted_out) {
            console.log(
              `[webhook/whatsapp] Contato ${maskPhone(contactPhone)} está em opt-out LGPD. Mensagem salva apenas na Inbox.`,
            );
            return;
          }
        }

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

        // 4. Verifica licença + travas de pausa + modo silencioso de contato pessoal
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
              `[webhook/whatsapp] ${isStaleSelfChatTakeover ? "Auto-conversa do dono liberada de human_takeover" : "Pausa temporária expirada"}: bot reativado automaticamente para ${maskPhone(contactPhone)} (org=${org.id}).`,
            );
          } else {
            console.log(
              `[webhook/whatsapp] Bot pausado (${conversation.pause_reason || "manual"}) para o contato ${maskPhone(contactPhone)} (org=${org.id}). Mensagem salva na Inbox.`,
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
              skipBurstCheck: isPersonalContact(matchedContact),
            });
          }

          if (guardVerdict.blocked) {
            console.warn(
              `[webhook/whatsapp] BotGuard (${guardVerdict.kind}) acionado para ${maskPhone(contactPhone)}: ${guardVerdict.reason}`,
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
              {
                pauseMinutes: guardVerdict.kind === "ping_pong_burst" ? 15 : null,
              },
            );
            return;
          }
        }

        if (!runAsUserId) {
          logError("whatsapp.noOwner", new Error(`Sem owner/admin em ${org.id}`));
          return;
        }

        if (authorizedGroupChannel) {
          const handledGroup = await handleGroupDirectShortcuts(pool, {
            organizationId: org.id,
            conversationId: conversation.id,
            from,
            instanceId: matchedInstance?.id,
            activeSessionKey,
            channel: authorizedGroupChannel,
            commandLevel: authorizedCommandLevel,
            groupParticipantsCount,
            groupSubject,
            cleanText,
          });
          if (handledGroup) return;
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

        void enviarPresencaWhatsApp({
          organizationId: org.id,
          to: from,
          state: "composing",
          sessionKey: activeSessionKey,
        }).catch(() => {});

        agendarRespostaComDebounce(debounceKey, getWhatsAppDebounceMs(), () =>
          executeDebouncedWhatsAppReply({
            org,
            matchedInstance,
            activeSessionKey,
            conversation,
            from,
            contactPhone,
            senderName,
            cleanText,
            debounceKey,
            previousLastMessageAt,
            isSelfChat,
            isGroup,
            isOwnerSender,
            runAsUserId,
            matchedContact,
            authorizedGroupChannel,
            authorizedCommandLevel,
          }),
        );
      } catch (procErr) {
        logError("whatsapp.processMessageError", procErr);
      }
    })().catch((bgErr) => logError("whatsapp.backgroundRunner", bgErr));

    return NextResponse.json({ ok: true, status: "queued" });
  } catch (err) {
    logError("whatsapp.webhook", err);
    return NextResponse.json(
      { ok: false, error: "Erro interno no processamento do webhook." },
      { status: 500 },
    );
  }
}
