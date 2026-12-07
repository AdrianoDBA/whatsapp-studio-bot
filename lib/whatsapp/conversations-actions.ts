"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";
import type { ActionResult } from "@/lib/action-result";
import { requireOrgMember } from "@/lib/auth/guards";
import { systemPool } from "@/lib/automation/pg";
import {
  parseGroupSlashCommand,
  processarAtalhoGrupoWhatsApp,
} from "@/lib/computer/group-commands";
import { type CommandLevel, isRemoteWhatsAppCommandsEnabled } from "@/lib/computer/mac-commands";
import { logError } from "@/lib/logger";
import { createClient } from "@/lib/supabase/server";
import {
  alternarPausaContatoSchema,
  atualizarLeadCrmSchema,
  devolverParaRecepcaoSchema,
  enviarMensagemManualSchema,
  resolverTransbordoSchema,
  trocarAgenteConversaSchema,
} from "./conversations-schema";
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

export async function enviarMensagemManualAction(
  input: z.infer<typeof enviarMensagemManualSchema>,
): Promise<ActionResult<{ messageId: string }>> {
  try {
    const parsed = enviarMensagemManualSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Mensagem inválida." };
    }

    const { org } = await requireOrgMember({ orgSlug: parsed.data.orgSlug });
    const supabase = await createClient();

    const { data: conv, error: convErr } = await supabase
      .from("whatsapp_conversations")
      .select("id, contact_jid, contact_phone, instance_id")
      .eq("id", parsed.data.conversationId)
      .eq("organization_id", org.id)
      .maybeSingle();

    if (convErr || !conv) {
      return { ok: false, error: "Conversa não encontrada neste workspace." };
    }

    const sent = await enviarMensagemWhatsApp({
      organizationId: org.id,
      to: conv.contact_jid || conv.contact_phone,
      text: parsed.data.mensagem,
      instanceId: conv.instance_id ?? undefined,
    });

    if (!sent.ok) {
      return { ok: false, error: sent.error };
    }

    const pool = systemPool();
    const msgRes = await pool.query(
      `INSERT INTO public.whatsapp_messages (
         organization_id, conversation_id, direction, sender_type, content, provider_msg_id
       )
       VALUES ($1, $2, 'outbound', 'human', $3, $4)
       RETURNING id`,
      [org.id, conv.id, parsed.data.mensagem, sent.messageId ?? null],
    );

    const shouldPauseBot = parsed.data.pausarBot === true;

    await pool.query(
      `UPDATE public.whatsapp_conversations
       SET last_message_at = now(),
           last_message_preview = $1,
           bot_paused = CASE WHEN $2 THEN true ELSE bot_paused END,
           handoff_status = CASE WHEN $2 AND handoff_status = 'requested' THEN 'in_progress' ELSE handoff_status END,
           unread_count = 0,
           updated_at = now()
       WHERE id = $3`,
      [parsed.data.mensagem.slice(0, 200), shouldPauseBot, conv.id],
    );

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
            instanceId: conv.instance_id ?? undefined,
          });
          await pool.query(
            `INSERT INTO public.whatsapp_messages (
               organization_id, conversation_id, direction, sender_type, content, provider_msg_id
             )
             VALUES ($1, $2, 'outbound', 'ai', $3, $4)`,
            [org.id, conv.id, replyText, replySent.ok ? (replySent.messageId ?? null) : null],
          );
          await pool.query(
            `UPDATE public.whatsapp_conversations
             SET last_message_at = now(),
                 last_message_preview = $1,
                 updated_at = now()
             WHERE id = $2`,
            [replyText.slice(0, 200), conv.id],
          );
        }
      }
    }

    revalidatePath(`/app/${parsed.data.orgSlug}/conversas`);
    return { ok: true, data: { messageId: msgRes.rows[0]?.id as string } };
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
