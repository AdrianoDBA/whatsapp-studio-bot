"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionResult } from "@/lib/action-result";
import { requireOrgMember } from "@/lib/auth/guards";
import { systemPool } from "@/lib/automation/pg";
import { logError } from "@/lib/logger";
import { createClient } from "@/lib/supabase/server";
import {
  alternarPausaContatoSchema,
  atualizarLeadCrmSchema,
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
