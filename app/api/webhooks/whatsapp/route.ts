import { NextResponse } from "next/server";
import { runAgent } from "@/lib/agents/engine";
import type { AgentRunMessage } from "@/lib/agents/schemas";
import { createImpersonatedClient } from "@/lib/automation/impersonate";
import { systemPool } from "@/lib/automation/pg";
import { logError } from "@/lib/logger";
import { verifyHmacSignature } from "@/lib/whatsapp/hmac";
import { enviarMensagemWhatsApp } from "@/lib/whatsapp/send";

export const runtime = "nodejs";

const VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN || "studio_verify_token_2026";

function normalizeContactPhone(from: string): string {
  const base = from.split("@")[0]?.split(":")[0] || from;
  return base.replace(/\D/g, "") || base;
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

    // 1. Baileys Gateway payload
    if (body.from && (body.text || body.message)) {
      from = String(body.from);
      incomingText =
        typeof body.text === "string"
          ? body.text
          : body.text?.body || body.message?.body || "";
      sessionId = String(body.sessionId || body.profile || "default");
      senderName = String(body.name || (body.is_self_chat ? "Você" : "Cliente"));
      providerMsgId = body.id ? String(body.id) : null;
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
        incomingText = String(message.text?.body || "");
        sessionId = String(value?.metadata?.phone_number_id || "default");
        senderName = String(contact?.profile?.name || "Cliente");
        providerMsgId = message.id ? String(message.id) : null;
      }
    }

    if (!from || !incomingText.trim()) {
      return NextResponse.json({ ok: true, ignored: true });
    }

    const cleanText = incomingText.trim();
    const contactPhone = normalizeContactPhone(from);

    // Processa em segundo plano pelo motor oficial runAgent (RAG + ferramentas + /execucoes + limites)
    (async () => {
      const pool = systemPool();
      try {
        // 1. Resolve a organização (por UUID, slug ou cloud_phone_number_id da Meta)
        let orgRow: { id: string; slug: string; name: string } | undefined;

        if (isCloudApi) {
          const byPhone = await pool.query(
            `SELECT o.id, o.slug, o.name
             FROM public.whatsapp_instances wi
             JOIN public.organizations o ON o.id = wi.organization_id
             WHERE wi.cloud_phone_number_id = $1
             LIMIT 1`,
            [sessionId],
          );
          orgRow = byPhone.rows[0];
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
          logError("whatsapp.noOrganization", new Error(`Nenhuma organização encontrada para ${sessionId}`));
          return;
        }

        const org = { id: orgRow.id, slug: orgRow.slug, name: orgRow.name };

        // 2. Registra/atualiza a conversa e salva a mensagem recebida na Inbox
        const convRes = await pool.query(
          `INSERT INTO public.whatsapp_conversations (
             organization_id, contact_phone, contact_jid, contact_name,
             last_message_at, last_message_preview, unread_count
           )
           VALUES ($1, $2, $3, $4, now(), $5, 1)
           ON CONFLICT (organization_id, contact_phone) DO UPDATE SET
             contact_jid = EXCLUDED.contact_jid,
             contact_name = COALESCE(NULLIF(EXCLUDED.contact_name, 'Cliente'), public.whatsapp_conversations.contact_name, EXCLUDED.contact_name),
             last_message_at = now(),
             last_message_preview = EXCLUDED.last_message_preview,
             unread_count = public.whatsapp_conversations.unread_count + 1,
             updated_at = now()
           RETURNING id, bot_paused, handoff_status`,
          [org.id, contactPhone, from, senderName, cleanText.slice(0, 200)],
        );

        const conversation = convRes.rows[0] as {
          id: string;
          bot_paused: boolean;
          handoff_status: string;
        };

        await pool.query(
          `INSERT INTO public.whatsapp_messages (
             organization_id, conversation_id, direction, sender_type, content, provider_msg_id
           )
           VALUES ($1, $2, 'inbound', 'contact', $3, $4)`,
          [org.id, conversation.id, cleanText, providerMsgId],
        );

        // 3. Verifica travas de pausa: global (instância/agente) e individual (por contato)
        const instRes = await pool.query(
          `SELECT bot_enabled FROM public.whatsapp_instances WHERE organization_id = $1 LIMIT 1`,
          [org.id],
        );
        if (instRes.rows.length > 0 && instRes.rows[0].bot_enabled === false) {
          console.log(`[webhook/whatsapp] Bot global desligado (org=${org.id}). Mensagem salva na Inbox.`);
          return;
        }

        if (conversation.bot_paused) {
          console.log(
            `[webhook/whatsapp] Bot pausado para o contato ${contactPhone} (org=${org.id}). Mensagem salva na Inbox.`,
          );
          return;
        }

        // 4. Localiza o agente e o dono/admin que representa o workspace na execução
        const agentRowRes = await pool.query(
          `SELECT *
           FROM public.agents
           WHERE organization_id = $1 AND (slug = 'atendimento' OR status = 'active')
           ORDER BY (slug = 'atendimento') DESC, created_at ASC
           LIMIT 1`,
          [org.id],
        );
        const agent = agentRowRes.rows[0];
        if (!agent) {
          logError("whatsapp.noAgent", new Error(`Nenhum agente encontrado para org ${org.id}`));
          return;
        }

        const cfg = (agent.config || {}) as { botActive?: boolean; enabled?: boolean; assistantName?: string; companyName?: string };
        if (cfg.botActive === false || cfg.enabled === false) {
          console.log(`[webhook/whatsapp] Bot desligado na configuração do agente (org=${org.id}).`);
          return;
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
        if (!runAsUserId) {
          logError("whatsapp.noOwner", new Error(`Sem owner/admin em ${org.id}`));
          return;
        }

        // 5. Carrega memória recente da conversa (últimas 12 mensagens)
        const historyRes = await pool.query(
          `SELECT direction, content
           FROM public.whatsapp_messages
           WHERE conversation_id = $1
           ORDER BY created_at DESC
           LIMIT 12`,
          [conversation.id],
        );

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

        // 6. Roda pelo motor oficial runAgent() com sessão impersonada (RLS + RAG + ferramentas + /execucoes + teto)
        const imp = await createImpersonatedClient({
          jobId: "",
          userId: runAsUserId,
          organizationId: org.id,
        });

        let respostaTexto = "";
        let runId: string | null = null;

        if (imp.ok) {
          try {
            const outcome = await runAgent({
              supabase: imp.sessao.supabase,
              agent,
              organization: org,
              user: { id: imp.sessao.userId, role: imp.sessao.role },
              triggerKind: "webhook",
              input: {
                messages: historyMessages,
                data: {
                  canal: "whatsapp",
                  conversation_id: conversation.id,
                  contato_telefone: contactPhone,
                  contato_nome: senderName,
                  contato_jid: from,
                },
              },
              modo: "real",
            });

            if (outcome.ok) {
              respostaTexto = outcome.data.output.trim();
              runId = outcome.data.runId;
            } else {
              runId = outcome.runId;
              logError("whatsapp.runAgentFailed", new Error(outcome.error));
            }
          } finally {
            await imp.sessao.close();
          }
        }

        if (!respostaTexto) {
          const nomeAssistente = cfg.assistantName || "Sofia";
          const nomeEmpresa = cfg.companyName || org.name;
          respostaTexto = `Olá! Aqui é ${nomeAssistente}, da ${nomeEmpresa}. Recebi sua mensagem e já vou te ajudar! Como posso auxiliar você hoje?`;
        }

        // 7. Envia a resposta pelo provedor ativo (Baileys ou Meta Cloud API) e grava na Inbox
        const envio = await enviarMensagemWhatsApp({
          organizationId: org.id,
          to: from,
          text: respostaTexto,
        });

        if (!envio.ok) {
          logError("whatsapp.sendReplyFailed", new Error(envio.error));
          return;
        }

        await pool.query(
          `INSERT INTO public.whatsapp_messages (
             organization_id, conversation_id, direction, sender_type, content, provider_msg_id, agent_run_id
           )
           VALUES ($1, $2, 'outbound', 'ai', $3, $4, $5)`,
          [org.id, conversation.id, respostaTexto, envio.messageId ?? null, runId],
        );

        await pool.query(
          `UPDATE public.whatsapp_conversations
           SET last_message_at = now(),
               last_message_preview = $1,
               unread_count = 0,
               updated_at = now()
           WHERE id = $2`,
          [respostaTexto.slice(0, 200), conversation.id],
        );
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
