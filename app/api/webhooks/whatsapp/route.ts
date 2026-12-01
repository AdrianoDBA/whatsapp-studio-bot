import { NextResponse } from "next/server";
import { runAgent } from "@/lib/agents/engine";
import type { AgentRunMessage } from "@/lib/agents/schemas";
import { DEFAULT_MODEL_ID } from "@/lib/ai/catalog";
import { createImpersonatedClient } from "@/lib/automation/impersonate";
import { systemPool } from "@/lib/automation/pg";
import { getLicenseStatus } from "@/lib/license/verify";
import { logError } from "@/lib/logger";
import { loadPersonalReplyContext, resolveContactByPhone } from "@/lib/personal/personal-context";
import { agendarRespostaComDebounce, getWhatsAppDebounceMs } from "@/lib/whatsapp/debounce";
import { verifyHmacSignature } from "@/lib/whatsapp/hmac";
import {
  baixarMidiaMetaCloud,
  entenderMidiaWhatsApp,
  type WhatsAppIncomingMedia,
} from "@/lib/whatsapp/media";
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

type InstanceRouteRow = {
  id: string;
  session_key: string;
  agent_id: string | null;
  bot_enabled: boolean;
  cloud_access_token: string | null;
};

type AgentConfigShape = {
  botActive?: boolean;
  enabled?: boolean;
  assistantName?: string;
  companyName?: string;
};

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
    const candRes = await pool.query(
      `SELECT * FROM public.agents WHERE id = $1 AND organization_id = $2 AND status = 'active' LIMIT 1`,
      [candidateId, opts.organizationId],
    );
    if (candRes.rows[0]) {
      return candRes.rows[0];
    }
  }

  const fallbackRes = await pool.query(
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

  if (mode === "subscribe" && token === VERIFY_TOKEN) {
    return new Response(challenge || "", { status: 200 });
  }

  return NextResponse.json({ error: "Token de verificação inválido" }, { status: 403 });
}

export async function POST(req: Request) {
  try {
    const rawBody = await req.text();
    const signature = req.headers.get("x-hub-signature-256");

    if (!verifyHmacSignature(rawBody, signature)) {
      return NextResponse.json({ ok: false, error: "Assinatura HMAC inválida" }, { status: 401 });
    }

    const body = JSON.parse(rawBody) as Record<string, any>;

    let from = "";
    let incomingText = "";
    let sessionId = "default";
    let senderName = "Cliente";
    let providerMsgId: string | null = null;
    let isCloudApi = false;
    let inlineMedia: WhatsAppIncomingMedia | null = null;
    let cloudMediaRef: { id: string; kind: "audio" | "image"; caption?: string } | null = null;

    // 1. Baileys Gateway payload
    if (body.from && (body.text || body.message || body.media)) {
      from = String(body.from);
      incomingText =
        typeof body.text === "string" ? body.text : body.text?.body || body.message?.body || "";
      sessionId = String(body.sessionId || body.profile || "default");
      senderName = String(body.name || (body.is_self_chat ? "Você" : "Cliente"));
      providerMsgId = body.id ? String(body.id) : null;

      if (body.media?.base64 && (body.media.kind === "audio" || body.media.kind === "image")) {
        inlineMedia = {
          kind: body.media.kind,
          mimeType: String(
            body.media.mimeType || (body.media.kind === "audio" ? "audio/ogg" : "image/jpeg"),
          ),
          base64: String(body.media.base64),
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
    const contactPhone = normalizeContactPhone(from);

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
                    wi.cloud_access_token AS wi_cloud_access_token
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
            };
          }
        }

        if (!orgRow) {
          const bySessionKey = await pool.query(
            `SELECT o.id, o.slug, o.name,
                    wi.id AS wi_id, wi.session_key AS wi_session_key,
                    wi.agent_id AS wi_agent_id, wi.bot_enabled AS wi_bot_enabled,
                    wi.cloud_access_token AS wi_cloud_access_token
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
            `SELECT id, session_key, agent_id, bot_enabled, cloud_access_token
             FROM public.whatsapp_instances
             WHERE organization_id = $1
             ORDER BY created_at ASC
             LIMIT 1`,
            [org.id],
          );
          matchedInstance = instRes.rows[0] as InstanceRouteRow | undefined;
        }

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
           RETURNING id, bot_paused, handoff_status, active_agent_id, instance_id`,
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
          handoff_status: string;
          active_agent_id: string | null;
          instance_id: string | null;
        };

        await pool.query(
          `INSERT INTO public.whatsapp_messages (
             organization_id, conversation_id, direction, sender_type, content, provider_msg_id
           )
           VALUES ($1, $2, 'inbound', 'contact', $3, $4)`,
          [org.id, conversation.id, cleanText, providerMsgId],
        );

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
          console.log(
            `[webhook/whatsapp] Bot pausado para o contato ${contactPhone} (org=${org.id}). Mensagem salva na Inbox.`,
          );
          return;
        }

        const matchedContact = await resolveContactByPhone(pool, org.id, contactPhone);
        if (matchedContact?.bot_mode === "silencioso") {
          console.log(
            `[webhook/whatsapp] Contato ${matchedContact.name} (${matchedContact.category}) em modo silencioso. Salvo na Inbox.`,
          );
          return;
        }

        if (!runAsUserId) {
          logError("whatsapp.noOwner", new Error(`Sem owner/admin em ${org.id}`));
          return;
        }

        const preflightAgent = await resolveActiveWebhookAgent(pool, {
          organizationId: org.id,
          activeAgentId: conversation.active_agent_id,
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

        const debounceKey = `${org.id}:${contactPhone}`;
        agendarRespostaComDebounce(debounceKey, getWhatsAppDebounceMs(), async () => {
          const innerPool = systemPool();
          try {
            // Re-verifica se humano pausou ou mudou o agente durante a janela de debounce
            const [recheckInst, recheckConv] = await Promise.all([
              matchedInstance
                ? innerPool.query(
                    `SELECT id, session_key, agent_id, bot_enabled FROM public.whatsapp_instances WHERE id = $1 LIMIT 1`,
                    [matchedInstance.id],
                  )
                : innerPool.query(
                    `SELECT id, session_key, agent_id, bot_enabled FROM public.whatsapp_instances WHERE organization_id = $1 ORDER BY created_at ASC LIMIT 1`,
                    [org.id],
                  ),
              innerPool.query(
                `SELECT bot_paused, active_agent_id, instance_id FROM public.whatsapp_conversations WHERE id = $1 LIMIT 1`,
                [conversation.id],
              ),
            ]);

            const currentInstance = recheckInst.rows[0] as
              | { id: string; session_key: string; agent_id: string | null; bot_enabled: boolean }
              | undefined;
            const currentConv = recheckConv.rows[0] as
              | { bot_paused: boolean; active_agent_id: string | null; instance_id: string | null }
              | undefined;
            const replySessionKey = currentInstance?.session_key || activeSessionKey;
            const replyInstanceId = currentInstance?.id || matchedInstance?.id;

            if (
              (currentInstance && currentInstance.bot_enabled === false) ||
              currentConv?.bot_paused
            ) {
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

            // Resolução Multi-Agente (mesmo número OU vários números):
            // 1) Agente ativo atribuído à conversa (via transferência ou escolha na Inbox)
            // 2) Agente padrão vinculado a este número do WhatsApp (whatsapp_instances.agent_id)
            // 3) Agente 'atendimento' ou primeiro agente ativo do workspace
            const agent = await resolveActiveWebhookAgent(innerPool, {
              organizationId: org.id,
              activeAgentId: currentConv?.active_agent_id,
              instanceAgentId: currentInstance?.agent_id,
            });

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

            // Garante que a conversa exiba na Inbox qual agente assumiu o atendimento
            if (!currentConv?.active_agent_id) {
              await innerPool.query(
                `UPDATE public.whatsapp_conversations SET active_agent_id = $1 WHERE id = $2 AND active_agent_id IS NULL`,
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

            const isPersonalContactMode =
              matchedContact &&
              (matchedContact.bot_mode === "pessoal" || matchedContact.bot_mode === "avisar_dono");

            // Carrega serviços ativos, histórico da conversa e colegas (ou contexto pessoal caloroso)
            const [servicesRes, historyRes, teamAgentsRes] = await Promise.all([
              innerPool.query(
                `SELECT name, description, price_cents, duration_minutes, is_addon
                 FROM public.service_items
                 WHERE organization_id = $1 AND is_active = true
                 ORDER BY is_addon ASC, name ASC`,
                [org.id],
              ),
              innerPool.query(
                `SELECT direction, content
                 FROM public.whatsapp_messages
                 WHERE conversation_id = $1
                 ORDER BY created_at DESC
                 LIMIT 14`,
                [conversation.id],
              ),
              innerPool.query(
                `SELECT slug, name, description
                 FROM public.agents
                 WHERE organization_id = $1 AND status = 'active' AND id <> $2
                 ORDER BY name ASC`,
                [org.id, agent.id],
              ),
            ]);

            let effectiveAgent = agent;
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
                modo_atendimento: "pessoal_familiar_amigo",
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

            const equipeAgentesDisponiveis = teamAgentsRes.rows.map((t) => ({
              slug: String(t.slug),
              nome: String(t.name),
              especialidade: t.description ? String(t.description) : null,
            }));

            const historyMessages: AgentRunMessage[] = historyRes.rows
              .reverse()
              .map((m) => ({
                role: m.direction === "inbound" ? ("user" as const) : ("assistant" as const),
                content: String(m.content || "").slice(0, 4000) || "...",
              }))
              .filter((m) => m.content.trim().length > 0);

            if (historyMessages.length === 0) {
              historyMessages.push({ role: "user", content: cleanText });
            }

            const imp = await createImpersonatedClient({
              jobId: "",
              userId: runAsUserId,
              organizationId: org.id,
            });

            let respostaTexto = "";
            let runId: string | null = null;
            let lastRunError = "";

            if (imp.ok) {
              try {
                const runPayload = {
                  messages: historyMessages,
                  data: {
                    canal: "whatsapp",
                    agente_atual: { slug: effectiveAgent.slug, nome: effectiveAgent.name },
                    conversation_id: conversation.id,
                    contato_telefone: contactPhone,
                    contato_nome: matchedContact?.name || senderName,
                    contato_jid: from,
                    ...(personalMeta ?? {}),
                    ...(!isPersonalContactMode && catalogoServicosAtivos.length > 0
                      ? { catalogo_servicos_ativos: catalogoServicosAtivos }
                      : {}),
                    ...(!isPersonalContactMode && equipeAgentesDisponiveis.length > 0
                      ? { equipe_agentes_disponiveis: equipeAgentesDisponiveis }
                      : {}),
                  },
                };

                let outcome = await runAgent({
                  supabase: imp.sessao.supabase,
                  agent: effectiveAgent,
                  organization: org,
                  user: { id: imp.sessao.userId, role: imp.sessao.role },
                  triggerKind: "webhook",
                  input: runPayload,
                  modo: "real",
                });

                // Self-healing: se falhou por falta de chave em outro provedor mas o workspace
                // já possui chave gratuita do Google Gemini, corrige o agente e re-executa.
                if (
                  !outcome.ok &&
                  !String(effectiveAgent.model || "").startsWith("google:") &&
                  outcome.error.toLowerCase().includes("falta cadastrar a chave")
                ) {
                  const hasGoogleKey = await innerPool.query(
                    `SELECT 1 FROM public.credentials WHERE organization_id = $1 AND provider = 'google' LIMIT 1`,
                    [org.id],
                  );
                  if (hasGoogleKey.rows.length > 0) {
                    await innerPool.query(
                      `UPDATE public.agents SET model = $1, updated_at = now() WHERE id = $2`,
                      [DEFAULT_MODEL_ID, effectiveAgent.id],
                    );
                    outcome = await runAgent({
                      supabase: imp.sessao.supabase,
                      agent: { ...effectiveAgent, model: DEFAULT_MODEL_ID },
                      organization: org,
                      user: { id: imp.sessao.userId, role: imp.sessao.role },
                      triggerKind: "webhook",
                      input: runPayload,
                      modo: "real",
                    });
                  }
                }

                if (outcome.ok) {
                  respostaTexto = outcome.data.output.trim();
                  runId = outcome.data.runId;
                } else {
                  runId = outcome.runId;
                  lastRunError = outcome.error;
                  logError("whatsapp.runAgentFailed", new Error(outcome.error));
                }
              } finally {
                await imp.sessao.close();
              }
            }

            if (!respostaTexto) {
              const nomeAssistente = cfg.assistantName || agent.name || "Atendente Virtual";
              if (lastRunError) {
                respostaTexto = `Desculpe, tive uma instabilidade técnica momentânea para consultar o sistema (${lastRunError.split(".")[0]}). Nossa equipe já foi sinalizada e você pode tentar novamente em instantes.`;
              } else {
                const nomeEmpresa = cfg.companyName || org.name;
                respostaTexto = `Olá! Aqui é ${nomeAssistente}, da ${nomeEmpresa}. Como posso te ajudar hoje?`;
              }
            }

            const envio = await enviarMensagemWhatsApp({
              organizationId: org.id,
              to: from,
              text: respostaTexto,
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

            await innerPool.query(
              `INSERT INTO public.whatsapp_messages (
                 organization_id, conversation_id, direction, sender_type, content, provider_msg_id, agent_run_id
               )
               VALUES ($1, $2, 'outbound', 'ai', $3, $4, $5)`,
              [org.id, conversation.id, respostaTexto, envio.messageId ?? null, runId],
            );

            await innerPool.query(
              `UPDATE public.whatsapp_conversations
               SET last_message_at = now(),
                   last_message_preview = $1,
                   unread_count = 0,
                   updated_at = now()
               WHERE id = $2`,
              [respostaTexto.slice(0, 200), conversation.id],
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
