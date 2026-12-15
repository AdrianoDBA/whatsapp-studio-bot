"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import type { ActionResult } from "@/lib/action-result";
import { runAgent } from "@/lib/agents/engine";
import { requireOrgMember } from "@/lib/auth/guards";
import { systemPool } from "@/lib/automation/pg";
import {
  parseGroupSlashCommand,
  processarAtalhoGrupoWhatsApp,
} from "@/lib/computer/group-commands";
import { type CommandLevel, isRemoteWhatsAppCommandsEnabled } from "@/lib/computer/mac-commands";
import { logError } from "@/lib/logger";
import { createClient } from "@/lib/supabase/server";
import { isOwnerSelfChatConversation, shouldAutoPauseOnManualInboxReply } from "./bot-guard";
import {
  alternarPausaContatoSchema,
  atualizarLeadCrmSchema,
  devolverParaRecepcaoSchema,
  enviarMensagemManualSchema,
  resolverTransbordoSchema,
  silenciarContatoParaSempreSchema,
  trocarAgenteConversaSchema,
} from "./conversations-schema";
import { cancelarDebounceWhatsApp } from "./debounce";
import { processarComandoDonoSelfChat } from "./owner-chat-commands";
import { formatAgentSignature } from "./routing";
import { enviarMensagemWhatsApp } from "./send";

export async function alternarPausaContatoAction(
  input: z.infer<typeof alternarPausaContatoSchema>,
): Promise<ActionResult<{ botPaused: boolean }>> {
  try {
    const parsed = alternarPausaContatoSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
    }

    const { org } = await requireOrgMember({ orgSlug: parsed.data.orgSlug });
    const supabase = await createClient();

    const { error } = await supabase
      .from("whatsapp_conversations")
      .update({
        bot_paused: parsed.data.botPaused,
        bot_paused_until: null,
        pause_reason: parsed.data.botPaused ? "manual" : null,
        pause_detail: parsed.data.botPaused ? "Pausado manualmente na Inbox" : null,
        handoff_status: parsed.data.botPaused ? "in_progress" : "resolved",
        updated_at: new Date().toISOString(),
      })
      .eq("id", parsed.data.conversationId)
      .eq("organization_id", org.id);

    if (error) {
      logError("whatsapp.alternarPausaContato", error);
      return { ok: false, error: "Não foi possível alterar a pausa deste contato." };
    }

    revalidatePath(`/app/${parsed.data.orgSlug}/conversas`);
    revalidatePath(`/app/${parsed.data.orgSlug}/dashboard`);
    return { ok: true, data: { botPaused: parsed.data.botPaused } };
  } catch (err) {
    logError("whatsapp.alternarPausaContatoAction", err);
    return { ok: false, error: "Erro ao atualizar status do bot na conversa." };
  }
}

export async function resolverTransbordoAction(
  input: z.infer<typeof resolverTransbordoSchema>,
): Promise<ActionResult> {
  try {
    const parsed = resolverTransbordoSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
    }

    const { org } = await requireOrgMember({ orgSlug: parsed.data.orgSlug });
    const supabase = await createClient();

    const { error } = await supabase
      .from("whatsapp_conversations")
      .update({
        handoff_status: "resolved",
        bot_paused: !parsed.data.reativarBot,
        ...(parsed.data.reativarBot
          ? { bot_paused_until: null, pause_reason: null, pause_detail: null }
          : { bot_paused_until: null, pause_reason: "handoff" }),
        updated_at: new Date().toISOString(),
      })
      .eq("id", parsed.data.conversationId)
      .eq("organization_id", org.id);

    if (error) {
      logError("whatsapp.resolverTransbordo", error);
      return { ok: false, error: "Erro ao marcar atendimento como resolvido." };
    }

    revalidatePath(`/app/${parsed.data.orgSlug}/conversas`);
    revalidatePath(`/app/${parsed.data.orgSlug}/dashboard`);
    return { ok: true };
  } catch (err) {
    logError("whatsapp.resolverTransbordoAction", err);
    return { ok: false, error: "Erro ao atualizar transbordo." };
  }
}

type InboxAiReplyPayload = {
  id: string;
  content: string;
  agentId: string | null;
  agentName: string | null;
  agentRunId: string | null;
  createdAt: string;
};

export async function enviarMensagemManualAction(
  input: z.infer<typeof enviarMensagemManualSchema>,
): Promise<
  ActionResult<{
    messageId: string;
    botPaused: boolean;
    aiReply: InboxAiReplyPayload | null;
  }>
> {
  try {
    const parsed = enviarMensagemManualSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Mensagem inválida." };
    }

    const { user, org, role } = await requireOrgMember({ orgSlug: parsed.data.orgSlug });
    const supabase = await createClient();

    const { data: conv, error: convErr } = await supabase
      .from("whatsapp_conversations")
      .select("id, contact_jid, contact_phone, contact_name, instance_id, active_agent_id")
      .eq("id", parsed.data.conversationId)
      .eq("organization_id", org.id)
      .maybeSingle();

    if (convErr || !conv) {
      return { ok: false, error: "Conversa não encontrada neste workspace." };
    }

    const pool = systemPool();
    const instRes = conv.instance_id
      ? await pool.query<{
          id: string;
          phone_number: string | null;
          owner_notify_phone: string | null;
          agent_id: string | null;
          human_takeover_pause_minutes: number | null;
        }>(
          `SELECT id, phone_number, owner_notify_phone, agent_id, human_takeover_pause_minutes
           FROM public.whatsapp_instances
           WHERE id = $1 AND organization_id = $2
           LIMIT 1`,
          [conv.instance_id, org.id],
        )
      : await pool.query<{
          id: string;
          phone_number: string | null;
          owner_notify_phone: string | null;
          agent_id: string | null;
          human_takeover_pause_minutes: number | null;
        }>(
          `SELECT id, phone_number, owner_notify_phone, agent_id, human_takeover_pause_minutes
           FROM public.whatsapp_instances
           WHERE organization_id = $1
           ORDER BY created_at ASC
           LIMIT 1`,
          [org.id],
        );
    const inst = instRes.rows[0];

    const isSelfChatConv = isOwnerSelfChatConversation({
      contactPhone: conv.contact_phone,
      contactJid: conv.contact_jid,
      instancePhone: inst?.phone_number,
      ownerNotifyPhone: inst?.owner_notify_phone,
    });

    const sent = await enviarMensagemWhatsApp({
      organizationId: org.id,
      to: conv.contact_jid || conv.contact_phone,
      text: parsed.data.mensagem,
      instanceId: conv.instance_id ?? inst?.id ?? undefined,
    });

    if (!sent.ok) {
      return { ok: false, error: sent.error };
    }

    const msgRes = await pool.query(
      `INSERT INTO public.whatsapp_messages (
         organization_id, conversation_id, direction, sender_type, content, provider_msg_id
       )
       VALUES ($1, $2, 'outbound', 'human', $3, $4)
       RETURNING id`,
      [org.id, conv.id, parsed.data.mensagem, sent.messageId ?? null],
    );

    const shouldPauseBot = shouldAutoPauseOnManualInboxReply({
      contactPhone: conv.contact_phone,
      contactJid: conv.contact_jid,
      instancePhone: inst?.phone_number,
      ownerNotifyPhone: inst?.owner_notify_phone,
      pausarBot: parsed.data.pausarBot,
    });

    let pausedUntilIso: string | null = null;
    let pauseDetail: string | null = null;
    if (shouldPauseBot) {
      cancelarDebounceWhatsApp(`${org.id}:${conv.contact_phone}`);
      const rawMin = inst?.human_takeover_pause_minutes;
      const pauseMinutes =
        typeof rawMin === "number" && Number.isFinite(rawMin)
          ? Math.min(10080, Math.max(0, Math.trunc(rawMin)))
          : 120;
      pausedUntilIso =
        pauseMinutes > 0 ? new Date(Date.now() + pauseMinutes * 60_000).toISOString() : null;
      pauseDetail =
        pauseMinutes > 0
          ? `Você respondeu pela Inbox (pausa de ${pauseMinutes} min)`
          : "Você respondeu pela Inbox (pausa indefinida)";
    }

    await pool.query(
      `UPDATE public.whatsapp_conversations
       SET last_message_at = now(),
           last_message_preview = $1,
           bot_paused = CASE
             WHEN $2 THEN true
             WHEN $6 AND pause_reason = 'human_takeover' THEN false
             ELSE bot_paused
           END,
           bot_paused_until = CASE
             WHEN $2 THEN $3
             WHEN $6 AND pause_reason = 'human_takeover' THEN NULL
             ELSE bot_paused_until
           END,
           pause_reason = CASE
             WHEN $2 THEN 'human_takeover'
             WHEN $6 AND pause_reason = 'human_takeover' THEN NULL
             ELSE pause_reason
           END,
           pause_detail = CASE
             WHEN $2 THEN $4
             WHEN $6 AND pause_reason = 'human_takeover' THEN NULL
             ELSE pause_detail
           END,
           handoff_status = CASE WHEN $2 AND handoff_status = 'requested' THEN 'in_progress' ELSE handoff_status END,
           unread_count = 0,
           updated_at = now()
       WHERE id = $5`,
      [
        parsed.data.mensagem.slice(0, 200),
        shouldPauseBot,
        pausedUntilIso,
        pauseDetail,
        conv.id,
        isSelfChatConv,
      ],
    );

    let aiReply: InboxAiReplyPayload | null = null;
    const targetJid = conv.contact_jid || "";
    const parsedSlash = parseGroupSlashCommand(parsed.data.mensagem);
    if (targetJid.endsWith("@g.us") && parsedSlash) {
      const chRes = await pool.query<{
        id: string;
        code: string;
        name: string;
        default_agent_id: string | null;
        default_agent_name: string | null;
        command_level: number | null;
      }>(
        `SELECT c.id, c.code, c.name, c.default_agent_id,
                a.name AS default_agent_name,
                c.command_level
         FROM public.whatsapp_channels c
         LEFT JOIN public.agents a ON a.id = c.default_agent_id
         WHERE c.organization_id = $1
           AND c.target_jid = $2
           AND c.is_active = true
           AND c.allow_inbound_commands = true
         LIMIT 1`,
        [org.id, targetJid],
      );
      const ch = chRes.rows[0];
      if (ch) {
        let replyText: string | null = null;
        const remoteEnabled = await isRemoteWhatsAppCommandsEnabled(org.id);
        if (!remoteEnabled) {
          replyText = "Execução remota pelo WhatsApp está pausada (Kill-Switch ativo).";
        } else {
          replyText = await processarAtalhoGrupoWhatsApp({
            organizationId: org.id,
            channelId: ch.id,
            channelCode: ch.code,
            channelName: ch.name,
            commandLevel: (ch.command_level ?? 1) as CommandLevel,
            agentId: ch.default_agent_id,
            agentName: ch.default_agent_name,
            text: parsed.data.mensagem,
          });
        }

        if (replyText) {
          const replySent = await enviarMensagemWhatsApp({
            organizationId: org.id,
            to: targetJid,
            text: replyText,
            instanceId: conv.instance_id ?? inst?.id ?? undefined,
          });
          const aiMsgRes = await pool.query<{ id: string; created_at: string }>(
            `INSERT INTO public.whatsapp_messages (
               organization_id, conversation_id, direction, sender_type, content, provider_msg_id, agent_id, agent_name
             )
             VALUES ($1, $2, 'outbound', 'ai', $3, $4, $5, $6)
             RETURNING id, created_at::text`,
            [
              org.id,
              conv.id,
              replyText,
              replySent.ok ? (replySent.messageId ?? null) : null,
              ch.default_agent_id,
              ch.default_agent_name || "Controle Mac",
            ],
          );
          await pool.query(
            `UPDATE public.whatsapp_conversations
             SET last_message_at = now(),
                 last_message_preview = $1,
                 updated_at = now()
             WHERE id = $2`,
            [replyText.slice(0, 200), conv.id],
          );
          aiReply = {
            id: aiMsgRes.rows[0]?.id ?? `ai-${Date.now()}`,
            content: replyText,
            agentId: ch.default_agent_id,
            agentName: ch.default_agent_name || "Controle Mac",
            agentRunId: null,
            createdAt: aiMsgRes.rows[0]?.created_at ?? new Date().toISOString(),
          };
        }
      }
    } else if (isSelfChatConv) {
      // Self-chat sent from Inbox: run slash control commands or the active AI agent immediately
      const cmdReply = await processarComandoDonoSelfChat({
        organizationId: org.id,
        text: parsed.data.mensagem,
      });

      if (cmdReply !== null) {
        const cmdSent = await enviarMensagemWhatsApp({
          organizationId: org.id,
          to: conv.contact_jid || conv.contact_phone,
          text: cmdReply,
          instanceId: conv.instance_id ?? inst?.id ?? undefined,
        });
        const aiMsgRes = await pool.query<{ id: string; created_at: string }>(
          `INSERT INTO public.whatsapp_messages (
             organization_id, conversation_id, direction, sender_type, content, provider_msg_id, agent_name
           )
           VALUES ($1, $2, 'outbound', 'ai', $3, $4, 'Controle Rápido')
           RETURNING id, created_at::text`,
          [org.id, conv.id, cmdReply, cmdSent.ok ? (cmdSent.messageId ?? null) : null],
        );
        await pool.query(
          `UPDATE public.whatsapp_conversations
           SET last_message_at = now(),
               last_message_preview = $1,
               updated_at = now()
           WHERE id = $2`,
          [cmdReply.slice(0, 200), conv.id],
        );
        aiReply = {
          id: aiMsgRes.rows[0]?.id ?? `ai-${Date.now()}`,
          content: cmdReply,
          agentId: null,
          agentName: "Controle Rápido",
          agentRunId: null,
          createdAt: aiMsgRes.rows[0]?.created_at ?? new Date().toISOString(),
        };
      } else {
        type ActiveAgentRow = Parameters<typeof runAgent>[0]["agent"];
        const candidateAgentId = conv.active_agent_id || inst?.agent_id || null;
        let targetAgent: ActiveAgentRow | null = null;
        if (candidateAgentId) {
          const agRes = await pool.query(
            `SELECT * FROM public.agents WHERE id = $1 AND organization_id = $2 AND status = 'active' LIMIT 1`,
            [candidateAgentId, org.id],
          );
          targetAgent = (agRes.rows[0] as ActiveAgentRow | undefined) ?? null;
        }
        if (!targetAgent) {
          const fallbackAg = await pool.query(
            `SELECT * FROM public.agents WHERE organization_id = $1 AND status = 'active' ORDER BY (slug = 'atendimento') DESC, created_at ASC LIMIT 1`,
            [org.id],
          );
          targetAgent = (fallbackAg.rows[0] as ActiveAgentRow | undefined) ?? null;
        }

        if (targetAgent) {
          const histRes = await pool.query<{
            direction: string;
            sender_type: string;
            content: string;
          }>(
            `SELECT direction, sender_type, content
             FROM public.whatsapp_messages
             WHERE conversation_id = $1
             ORDER BY created_at DESC
             LIMIT 16`,
            [conv.id],
          );
          const historyMessages = [...histRes.rows]
            .reverse()
            .map((m) => ({
              role: (m.direction === "inbound" || m.sender_type === "human"
                ? "user"
                : "assistant") as "user" | "assistant",
              content: String(m.content || "").slice(0, 4000) || "...",
            }))
            .filter((m) => m.content.trim().length > 0);

          const outcome = await runAgent({
            supabase,
            agent: targetAgent,
            organization: { id: org.id, slug: org.slug, name: org.name },
            user: { id: user.id, role },
            triggerKind: "chat",
            modo: "real",
            allowLocalComputerTasks: role === "owner",
            input: {
              messages: historyMessages,
              data: {
                canal: "whatsapp",
                agente_atual: { slug: targetAgent.slug, nome: targetAgent.name },
                conversation_id: conv.id,
                contato_telefone: conv.contact_phone,
                contato_nome: conv.contact_name || "Você",
                contato_jid: conv.contact_jid,
                remetente_e_dono: true,
                conversa_proprio_dono: true,
              },
            },
          });

          if (outcome.ok && outcome.data.output.trim()) {
            const signedReply = formatAgentSignature({
              text: outcome.data.output.trim(),
              signatureEnabled: Boolean(targetAgent.signature_enabled),
              signatureLabel: targetAgent.signature_label
                ? String(targetAgent.signature_label)
                : null,
              agentName: String(targetAgent.name || "Atendente"),
            });
            const replySent = await enviarMensagemWhatsApp({
              organizationId: org.id,
              to: conv.contact_jid || conv.contact_phone,
              text: signedReply,
              instanceId: conv.instance_id ?? inst?.id ?? undefined,
            });
            const agentLabel =
              (targetAgent.signature_label ? String(targetAgent.signature_label).trim() : "") ||
              String(targetAgent.name || "IA");
            const aiMsgRes = await pool.query<{ id: string; created_at: string }>(
              `INSERT INTO public.whatsapp_messages (
                 organization_id, conversation_id, direction, sender_type, content, provider_msg_id, agent_run_id, agent_id, agent_name
               )
               VALUES ($1, $2, 'outbound', 'ai', $3, $4, $5, $6, $7)
               RETURNING id, created_at::text`,
              [
                org.id,
                conv.id,
                signedReply,
                replySent.ok ? (replySent.messageId ?? null) : null,
                outcome.data.runId,
                targetAgent.id,
                agentLabel,
              ],
            );
            await pool.query(
              `UPDATE public.whatsapp_conversations
               SET last_message_at = now(),
                   last_message_preview = $1,
                   updated_at = now()
               WHERE id = $2`,
              [signedReply.slice(0, 200), conv.id],
            );
            aiReply = {
              id: aiMsgRes.rows[0]?.id ?? `ai-${Date.now()}`,
              content: signedReply,
              agentId: targetAgent.id,
              agentName: agentLabel,
              agentRunId: outcome.data.runId,
              createdAt: aiMsgRes.rows[0]?.created_at ?? new Date().toISOString(),
            };
          } else if (!outcome.ok) {
            logError("whatsapp.selfChatInboxRunFailed", new Error(outcome.error));
          }
        }
      }
    }

    revalidatePath(`/app/${parsed.data.orgSlug}/conversas`);
    return {
      ok: true,
      data: {
        messageId: msgRes.rows[0]?.id as string,
        botPaused: shouldPauseBot,
        aiReply,
      },
    };
  } catch (err) {
    logError("whatsapp.enviarMensagemManualAction", err);
    return { ok: false, error: "Falha ao enviar mensagem manual pelo WhatsApp." };
  }
}

export async function atualizarLeadCrmAction(
  input: z.infer<typeof atualizarLeadCrmSchema>,
): Promise<ActionResult> {
  try {
    const parsed = atualizarLeadCrmSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados do lead inválidos." };
    }

    const { org } = await requireOrgMember({ orgSlug: parsed.data.orgSlug });
    const supabase = await createClient();

    const { error } = await supabase
      .from("whatsapp_conversations")
      .update({
        lead_stage: parsed.data.leadStage,
        lead_notes: parsed.data.leadNotes?.trim() || null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", parsed.data.conversationId)
      .eq("organization_id", org.id);

    if (error) {
      logError("whatsapp.atualizarLeadCrm", error);
      return { ok: false, error: "Erro ao atualizar funil/anotações do lead." };
    }

    revalidatePath(`/app/${parsed.data.orgSlug}/conversas`);
    return { ok: true };
  } catch (err) {
    logError("whatsapp.atualizarLeadCrmAction", err);
    return { ok: false, error: "Erro ao salvar dados do lead." };
  }
}

export async function trocarAgenteConversaAction(
  input: z.infer<typeof trocarAgenteConversaSchema>,
): Promise<ActionResult> {
  try {
    const parsed = trocarAgenteConversaSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
    }

    const { org } = await requireOrgMember({ orgSlug: parsed.data.orgSlug });
    const supabase = await createClient();

    const { error } = await supabase
      .from("whatsapp_conversations")
      .update({
        active_agent_id: parsed.data.agentId,
        active_agent_assigned_at: parsed.data.agentId ? new Date().toISOString() : null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", parsed.data.conversationId)
      .eq("organization_id", org.id);

    if (error) {
      logError("whatsapp.trocarAgenteConversa", error);
      return { ok: false, error: "Não foi possível trocar o agente desta conversa." };
    }

    revalidatePath(`/app/${parsed.data.orgSlug}/conversas`);
    return { ok: true };
  } catch (err) {
    logError("whatsapp.trocarAgenteConversaAction", err);
    return { ok: false, error: "Erro ao trocar o agente da conversa." };
  }
}

export async function devolverParaRecepcaoAction(
  input: z.infer<typeof devolverParaRecepcaoSchema>,
): Promise<ActionResult<{ entryAgentId: string | null; entryAgentName: string }>> {
  try {
    const parsed = devolverParaRecepcaoSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
    }

    const { org } = await requireOrgMember({ orgSlug: parsed.data.orgSlug });
    const pool = systemPool();

    const convRes = await pool.query<{ instance_id: string | null }>(
      `SELECT instance_id FROM public.whatsapp_conversations WHERE id = $1 AND organization_id = $2 LIMIT 1`,
      [parsed.data.conversationId, org.id],
    );
    if (!convRes.rows[0]) {
      return { ok: false, error: "Conversa não encontrada neste workspace." };
    }

    const instanceId = convRes.rows[0].instance_id;
    let entryAgent: { id: string; name: string } | null = null;

    if (instanceId) {
      const entryRes = await pool.query<{ id: string; name: string }>(
        `SELECT a.id, a.name
         FROM public.whatsapp_instance_agents wia
         JOIN public.agents a ON a.id = wia.agent_id
         WHERE wia.instance_id = $1 AND wia.organization_id = $2 AND wia.role = 'entry' AND a.status = 'active'
         LIMIT 1`,
        [instanceId, org.id],
      );
      entryAgent = entryRes.rows[0] ?? null;
    }

    if (!entryAgent) {
      const fallbackRes = await pool.query<{ id: string; name: string }>(
        `SELECT id, name FROM public.agents
         WHERE organization_id = $1 AND status = 'active'
         ORDER BY (slug = 'atendimento') DESC, created_at ASC
         LIMIT 1`,
        [org.id],
      );
      entryAgent = fallbackRes.rows[0] ?? null;
    }

    await pool.query(
      `UPDATE public.whatsapp_conversations
       SET active_agent_id = $1,
           active_agent_assigned_at = now(),
           handoff_summary = NULL,
           updated_at = now()
       WHERE id = $2 AND organization_id = $3`,
      [entryAgent?.id ?? null, parsed.data.conversationId, org.id],
    );

    revalidatePath(`/app/${parsed.data.orgSlug}/conversas`);
    return {
      ok: true,
      data: {
        entryAgentId: entryAgent?.id ?? null,
        entryAgentName: entryAgent?.name ?? "Recepção",
      },
    };
  } catch (err) {
    logError("whatsapp.devolverParaRecepcaoAction", err);
    return { ok: false, error: "Não foi possível devolver a conversa para a recepção." };
  }
}

export async function silenciarContatoParaSempreAction(
  input: z.infer<typeof silenciarContatoParaSempreSchema>,
): Promise<ActionResult> {
  try {
    const parsed = silenciarContatoParaSempreSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
    }

    const { org } = await requireOrgMember({ orgSlug: parsed.data.orgSlug });
    const pool = systemPool();

    const convRes = await pool.query<{
      id: string;
      contact_phone: string;
      contact_name: string | null;
    }>(
      `SELECT id, contact_phone, contact_name
       FROM public.whatsapp_conversations
       WHERE id = $1 AND organization_id = $2
       LIMIT 1`,
      [parsed.data.conversationId, org.id],
    );
    const conv = convRes.rows[0];
    if (!conv) {
      return { ok: false, error: "Conversa não encontrada neste workspace." };
    }

    cancelarDebounceWhatsApp(`${org.id}:${conv.contact_phone}`);

    await pool.query(
      `UPDATE public.whatsapp_conversations
       SET bot_paused = true,
           bot_paused_until = NULL,
           pause_reason = 'bot_loop',
           pause_detail = 'Silenciado permanentemente na Inbox',
           updated_at = now()
       WHERE id = $1 AND organization_id = $2`,
      [conv.id, org.id],
    );

    const cleanDigits = conv.contact_phone.replace(/\D/g, "");
    if (cleanDigits.length >= 8) {
      const displayName = conv.contact_name?.trim() || cleanDigits;
      await pool.query(
        `INSERT INTO public.contacts (
           organization_id, phone, name, category, bot_mode, source
         )
         VALUES ($1, $2, $3, 'outro', 'silencioso', 'manual')
         ON CONFLICT (organization_id, phone) DO UPDATE SET
           bot_mode = 'silencioso',
           updated_at = now()`,
        [org.id, cleanDigits, displayName],
      );
    }

    revalidatePath(`/app/${parsed.data.orgSlug}/conversas`);
    revalidatePath(`/app/${parsed.data.orgSlug}/contatos`);
    return { ok: true };
  } catch (err) {
    logError("whatsapp.silenciarContatoParaSempreAction", err);
    return { ok: false, error: "Não foi possível silenciar este contato agora." };
  }
}
