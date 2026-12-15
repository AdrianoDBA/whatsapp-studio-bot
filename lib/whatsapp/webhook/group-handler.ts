import type { systemPool } from "@/lib/automation/pg";
import { processarAtalhoGrupoWhatsApp } from "@/lib/computer/group-commands";
import { type CommandLevel, isRemoteWhatsAppCommandsEnabled } from "@/lib/computer/mac-commands";
import { logError } from "@/lib/logger";
import { enviarMensagemWhatsApp } from "@/lib/whatsapp/send";
import type { AuthorizedGroupChannel } from "./types";

/** Authorizes an inbound WhatsApp group against registered `whatsapp_channels`. */
export async function resolveAuthorizedGroupChannel(
  pool: ReturnType<typeof systemPool>,
  opts: {
    organizationId: string;
    groupJid: string;
    isOwnerSender: boolean;
    isFromMe: boolean;
  },
): Promise<{
  channel: AuthorizedGroupChannel;
  commandLevel: CommandLevel;
} | null> {
  const chRes = await pool.query<AuthorizedGroupChannel>(
    `SELECT id, code, name, default_agent_id,
            COALESCE(command_level, 1) AS command_level,
            COALESCE(require_solo_group, true) AS require_solo_group
     FROM public.whatsapp_channels
     WHERE organization_id = $1
       AND target_jid = $2
       AND is_active = true
       AND allow_inbound_commands = true
     LIMIT 1`,
    [opts.organizationId, opts.groupJid],
  );
  const chRow = chRes.rows[0];
  if (!chRow || !opts.isOwnerSender) {
    console.log(
      `[webhook/whatsapp] Grupo ignorado: jid=${opts.groupJid} canalEncontrado=${Boolean(chRow)} isOwnerSender=${opts.isOwnerSender} fromMe=${opts.isFromMe}`,
    );
    return null;
  }

  const commandLevel: CommandLevel =
    chRow.command_level === 3 ? 3 : chRow.command_level === 2 ? 2 : 1;

  return { channel: chRow, commandLevel };
}

/** Handles solo-group security checks, kill-switch and instant MAC-OPS slash shortcuts. */
export async function handleGroupDirectShortcuts(
  pool: ReturnType<typeof systemPool>,
  opts: {
    organizationId: string;
    conversationId: string;
    from: string;
    instanceId?: string;
    activeSessionKey: string;
    channel: AuthorizedGroupChannel;
    commandLevel: CommandLevel;
    groupParticipantsCount: number | null;
    groupSubject: string;
    cleanText: string;
  },
): Promise<boolean> {
  const enviarRespostaDiretaGrupo = async (
    textoResposta: string,
    agentInfo?: { id: string | null; name: string | null },
  ) => {
    const envio = await enviarMensagemWhatsApp({
      organizationId: opts.organizationId,
      to: opts.from,
      text: textoResposta,
      instanceId: opts.instanceId,
      sessionKey: opts.activeSessionKey,
    });
    if (!envio.ok) {
      logError("whatsapp.groupDirectReplyFailed", new Error(envio.error));
      return;
    }
    await pool.query(
      `INSERT INTO public.whatsapp_messages (
         organization_id, conversation_id, direction, sender_type, content, provider_msg_id, agent_id, agent_name
       )
       VALUES ($1, $2, 'outbound', 'ai', $3, $4, $5, $6)`,
      [
        opts.organizationId,
        opts.conversationId,
        textoResposta,
        envio.messageId ?? null,
        agentInfo?.id ?? opts.channel.default_agent_id,
        agentInfo?.name || "Sala de Comando Mac",
      ],
    );
    await pool.query(
      `UPDATE public.whatsapp_conversations
       SET last_message_at = now(),
           last_message_preview = $1,
           unread_count = 0,
           updated_at = now()
       WHERE id = $2`,
      [textoResposta.slice(0, 200), opts.conversationId],
    );
  };

  if (
    opts.channel.require_solo_group &&
    opts.groupParticipantsCount !== null &&
    opts.groupParticipantsCount > 1
  ) {
    await enviarRespostaDiretaGrupo(
      `🔒 *Trava de segurança do grupo ativa:* o grupo "${opts.groupSubject || opts.channel.name}" tem ${opts.groupParticipantsCount} participantes.\n\nPor proteção, comandos no Mac só rodam quando *apenas você* está no grupo. Remova os outros participantes ou desative a trava "Apenas eu no grupo" em *WhatsApp → Janelas por Agente*.`,
    );
    return true;
  }

  if (!(await isRemoteWhatsAppCommandsEnabled(opts.organizationId))) {
    await enviarRespostaDiretaGrupo(
      "🛑 *Comandos remotos no Mac estão pausados* pelo Kill-Switch global no painel (*Computador → Comandos WhatsApp*).\n\nReative a chave no painel para voltar a executar comandos por aqui.",
    );
    return true;
  }

  let groupAgentName: string | null = null;
  if (opts.channel.default_agent_id) {
    const agRes = await pool.query<{ name: string }>(
      `SELECT name FROM public.agents WHERE id = $1 AND organization_id = $2 LIMIT 1`,
      [opts.channel.default_agent_id, opts.organizationId],
    );
    groupAgentName = agRes.rows[0]?.name ?? null;
  }

  const shortcutReply = await processarAtalhoGrupoWhatsApp({
    organizationId: opts.organizationId,
    channelId: opts.channel.id,
    channelCode: opts.channel.code,
    channelName: opts.channel.name,
    commandLevel: opts.commandLevel,
    agentId: opts.channel.default_agent_id,
    agentName: groupAgentName,
    text: opts.cleanText,
  });

  if (shortcutReply !== null) {
    console.log(
      `[webhook/whatsapp] Grupo ${opts.channel.code}: atalho "${opts.cleanText.slice(0, 40)}" respondido diretamente.`,
    );
    await enviarRespostaDiretaGrupo(shortcutReply, {
      id: opts.channel.default_agent_id,
      name: groupAgentName,
    });
    return true;
  }

  return false;
}
