"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionResult } from "@/lib/action-result";
import { requireOrgMember, requireOrgRole } from "@/lib/auth/guards";
import { systemPool } from "@/lib/automation/pg";
import { logError } from "@/lib/logger";
import {
  CHANNEL_PRESETS,
  type GatewayGroupInfo,
  type WhatsAppChannel,
  type WhatsAppChannelDelivery,
} from "./channel-presets";
import {
  enviarParaCanalWhatsApp,
  listGatewayGroups,
  listRecentChannelDeliveries,
  listWhatsAppChannels,
  normalizeChannelCode,
  normalizeTargetJid,
} from "./channels";

const saveChannelSchema = z.object({
  orgSlug: z.string().min(1),
  channelId: z.string().uuid().optional(),
  code: z.string().min(2, "Informe um código curto para o canal (ex: MAC-OPS).").max(32),
  name: z.string().min(2, "Informe o nome da janela.").max(80),
  description: z.string().max(240).optional(),
  targetType: z.enum(["group", "contact", "owner"]).default("group"),
  targetJid: z.string().min(3, "Escolha um grupo ou informe o número de destino.").max(120),
  instanceId: z.string().uuid().nullable().optional(),
  defaultAgentId: z.string().uuid().nullable().optional(),
  signaturePrefix: z.string().max(60).nullable().optional(),
  allowInboundCommands: z.boolean().default(false),
  commandLevel: z.coerce.number().int().min(1).max(3).default(1),
  requireSoloGroup: z.boolean().default(true),
  isActive: z.boolean().default(true),
  rateLimitPerHour: z.coerce.number().int().min(1).max(500).default(30),
});

export async function listarCanaisWhatsAppAction(orgSlug: string): Promise<
  ActionResult<{
    channels: WhatsAppChannel[];
    deliveries: WhatsAppChannelDelivery[];
  }>
> {
  try {
    const { org } = await requireOrgMember({ orgSlug });
    const [channels, deliveries] = await Promise.all([
      listWhatsAppChannels(org.id),
      listRecentChannelDeliveries(org.id, 30),
    ]);
    return { ok: true, data: { channels, deliveries } };
  } catch (err) {
    logError("whatsapp.channels.listarCanaisAction", err);
    return { ok: false, error: "Não foi possível carregar as janelas e canais." };
  }
}

export async function listarGruposGatewayAction(params: {
  orgSlug: string;
  sessionKey?: string;
}): Promise<ActionResult<{ groups: GatewayGroupInfo[]; sessionKey: string }>> {
  try {
    const { org } = await requireOrgRole({ orgSlug: params.orgSlug, roles: ["owner", "admin"] });
    const pool = systemPool();
    let targetSession = params.sessionKey?.trim() || "";
    if (!targetSession) {
      const inst = await pool.query<{ session_key: string }>(
        `SELECT session_key FROM public.whatsapp_instances
         WHERE organization_id = $1
         ORDER BY (status = 'connected') DESC, created_at ASC
         LIMIT 1`,
        [org.id],
      );
      targetSession = inst.rows[0]?.session_key || org.id;
    }

    const res = await listGatewayGroups(targetSession);
    if (!res.ok) {
      return {
        ok: false,
        error:
          res.error ||
          "WhatsApp não está conectado no momento. Conecte na aba Números para importar seus grupos.",
      };
    }

    return { ok: true, data: { groups: res.groups, sessionKey: targetSession } };
  } catch (err) {
    logError("whatsapp.channels.listarGruposGatewayAction", err);
    return { ok: false, error: "Erro ao consultar grupos do WhatsApp." };
  }
}

export async function salvarCanalWhatsAppAction(
  input: z.infer<typeof saveChannelSchema>,
): Promise<ActionResult<{ channel: WhatsAppChannel }>> {
  try {
    const parsed = saveChannelSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
    }

    const { org, user } = await requireOrgRole({
      orgSlug: parsed.data.orgSlug,
      roles: ["owner", "admin"],
    });

    const code = normalizeChannelCode(parsed.data.code);
    if (!/^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(code)) {
      return {
        ok: false,
        error: "Código do canal inválido. Use letras, números e hífen (ex: MAC-OPS).",
      };
    }

    const jid = normalizeTargetJid(parsed.data.targetJid, parsed.data.targetType);
    if (!jid) {
      return { ok: false, error: "Destino inválido. Escolha um grupo ou informe um telefone." };
    }

    const pool = systemPool();
    let channelId = parsed.data.channelId;

    if (channelId) {
      const upd = await pool.query<WhatsAppChannel>(
        `UPDATE public.whatsapp_channels
         SET code = $1,
             name = $2,
             description = $3,
             target_type = $4,
             target_jid = $5,
             instance_id = $6,
             default_agent_id = $7,
             signature_prefix = $8,
             allow_inbound_commands = $9,
             command_level = $10,
             require_solo_group = $11,
             is_active = $12,
             rate_limit_per_hour = $13,
             updated_at = now()
         WHERE id = $14 AND organization_id = $15
         RETURNING *`,
        [
          code,
          parsed.data.name.trim(),
          parsed.data.description?.trim() || null,
          parsed.data.targetType,
          jid,
          parsed.data.instanceId || null,
          parsed.data.defaultAgentId || null,
          parsed.data.signaturePrefix?.trim() || null,
          parsed.data.targetType === "contact" ? false : parsed.data.allowInboundCommands,
          parsed.data.targetType === "contact" ? 1 : parsed.data.commandLevel,
          parsed.data.requireSoloGroup,
          parsed.data.isActive,
          parsed.data.rateLimitPerHour,
          channelId,
          org.id,
        ],
      );
      if (!upd.rows[0]) {
        return { ok: false, error: "Canal não encontrado para atualização." };
      }
      channelId = upd.rows[0].id;
    } else {
      const ins = await pool.query<WhatsAppChannel>(
        `INSERT INTO public.whatsapp_channels (
           organization_id, code, name, description, target_type, target_jid,
           instance_id, default_agent_id, signature_prefix, allow_inbound_commands,
           command_level, require_solo_group, is_active, rate_limit_per_hour, created_by
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
         ON CONFLICT (organization_id, code) DO UPDATE SET
           name = EXCLUDED.name,
           description = EXCLUDED.description,
           target_type = EXCLUDED.target_type,
           target_jid = EXCLUDED.target_jid,
           instance_id = EXCLUDED.instance_id,
           default_agent_id = EXCLUDED.default_agent_id,
           signature_prefix = EXCLUDED.signature_prefix,
           allow_inbound_commands = EXCLUDED.allow_inbound_commands,
           command_level = EXCLUDED.command_level,
           require_solo_group = EXCLUDED.require_solo_group,
           is_active = EXCLUDED.is_active,
           rate_limit_per_hour = EXCLUDED.rate_limit_per_hour,
           updated_at = now()
         RETURNING *`,
        [
          org.id,
          code,
          parsed.data.name.trim(),
          parsed.data.description?.trim() || null,
          parsed.data.targetType,
          jid,
          parsed.data.instanceId || null,
          parsed.data.defaultAgentId || null,
          parsed.data.signaturePrefix?.trim() || null,
          parsed.data.targetType === "contact" ? false : parsed.data.allowInboundCommands,
          parsed.data.targetType === "contact" ? 1 : parsed.data.commandLevel,
          parsed.data.requireSoloGroup,
          parsed.data.isActive,
          parsed.data.rateLimitPerHour,
          user.id,
        ],
      );
      const inserted = ins.rows[0];
      if (!inserted) {
        return { ok: false, error: "Falha ao salvar o canal no banco de dados." };
      }
      channelId = inserted.id;
    }

    const channels = await listWhatsAppChannels(org.id);
    const saved = channels.find((c) => c.id === channelId);

    revalidatePath(`/app/${parsed.data.orgSlug}/whatsapp`);
    revalidatePath(`/app/${parsed.data.orgSlug}/computador`);

    if (!saved) {
      return { ok: false, error: "Canal salvo, mas não foi possível recarregar os dados." };
    }
    return { ok: true, data: { channel: saved } };
  } catch (err) {
    logError("whatsapp.channels.salvarCanalAction", err);
    return { ok: false, error: "Não foi possível salvar o canal no WhatsApp." };
  }
}

export async function removerCanalWhatsAppAction(params: {
  orgSlug: string;
  channelId: string;
}): Promise<ActionResult> {
  try {
    const { org } = await requireOrgRole({ orgSlug: params.orgSlug, roles: ["owner", "admin"] });
    const pool = systemPool();
    await pool.query(
      `DELETE FROM public.whatsapp_channels WHERE id = $1 AND organization_id = $2`,
      [params.channelId, org.id],
    );
    revalidatePath(`/app/${params.orgSlug}/whatsapp`);
    revalidatePath(`/app/${params.orgSlug}/computador`);
    return { ok: true };
  } catch (err) {
    logError("whatsapp.channels.removerCanalAction", err);
    return { ok: false, error: "Não foi possível remover o canal." };
  }
}

export async function testarCanalWhatsAppAction(params: {
  orgSlug: string;
  channelCode: string;
}): Promise<ActionResult<{ message: string }>> {
  try {
    const { org } = await requireOrgRole({ orgSlug: params.orgSlug, roles: ["owner", "admin"] });
    const res = await enviarParaCanalWhatsApp({
      organizationId: org.id,
      channelRef: params.channelCode,
      message:
        `Teste de conexão do canal *${params.channelCode}* realizado com sucesso pelo AtendeAI! ✅\n` +
        "A partir de agora, os agentes vinculados podem enviar avisos e relatórios diretamente nesta janela.",
      priority: "info",
    });
    if (!res.ok) {
      return { ok: false, error: res.error };
    }
    revalidatePath(`/app/${params.orgSlug}/whatsapp`);
    return {
      ok: true,
      data: {
        message: `Mensagem de teste enviada para "${res.channelName}" (${res.channelCode}).`,
      },
    };
  } catch (err) {
    logError("whatsapp.channels.testarCanalAction", err);
    return { ok: false, error: "Erro ao enviar mensagem de teste para esta janela." };
  }
}

const PRESET_AGENT_SLUGS: Record<string, string> = {
  "MAC-OPS": "guardiao-do-mac",
  "DADOS-ETL": "engenheiro-de-dados",
  "IA-LAB": "cientista-ia-rag",
  "IOT-LAB": "monitor-iot",
  ROTINAS: "assistente-de-backups",
};

function normalizeTextForGroupMatch(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

/**
 * Importa os grupos conectados no WhatsApp e vincula automaticamente qualquer
 * grupo cujo nome bata com os canais recomendados (ex: "Alertas do Mac" -> MAC-OPS).
 */
export async function autoVincularGruposConhecidosAction(params: {
  orgSlug: string;
  sessionKey?: string;
}): Promise<
  ActionResult<{
    linkedCodes: string[];
    totalGroupsScanned: number;
  }>
> {
  try {
    const { org, user } = await requireOrgRole({
      orgSlug: params.orgSlug,
      roles: ["owner", "admin"],
    });
    const pool = systemPool();

    const instRes = await pool.query<{ id: string; session_key: string }>(
      `SELECT id, session_key FROM public.whatsapp_instances
       WHERE organization_id = $1
       ORDER BY (status = 'connected') DESC, created_at ASC
       LIMIT 1`,
      [org.id],
    );
    const primaryInst = instRes.rows[0];
    const targetSession = params.sessionKey?.trim() || primaryInst?.session_key || org.id;

    const gwRes = await listGatewayGroups(targetSession);
    if (!gwRes.ok) {
      return {
        ok: false,
        error: gwRes.error || "WhatsApp não está conectado para listar os grupos.",
      };
    }

    const agentsRes = await pool.query<{ id: string; slug: string }>(
      `SELECT id, slug FROM public.agents WHERE organization_id = $1 AND status = 'active'`,
      [org.id],
    );
    const agentBySlug = new Map(agentsRes.rows.map((a) => [a.slug.toLowerCase(), a.id]));

    const linkedCodes: string[] = [];

    for (const preset of CHANNEL_PRESETS) {
      const targetNorm = normalizeTextForGroupMatch(preset.name);
      const codeNorm = normalizeTextForGroupMatch(preset.code);
      const matchedGroup = gwRes.groups.find((g) => {
        const gNorm = normalizeTextForGroupMatch(g.subject);
        return (
          gNorm === targetNorm ||
          gNorm.includes(targetNorm) ||
          gNorm === codeNorm ||
          (preset.code === "MAC-OPS" && gNorm.includes("alertas do mac")) ||
          (preset.code === "IOT-LAB" && (gNorm.includes("mecatronica") || gNorm.includes("iot")))
        );
      });
      if (!matchedGroup) continue;

      const defaultAgentId = agentBySlug.get(PRESET_AGENT_SLUGS[preset.code] ?? "") ?? null;

      await pool.query(
        `INSERT INTO public.whatsapp_channels (
           organization_id, code, name, description, target_type, target_jid,
           instance_id, default_agent_id, signature_prefix, allow_inbound_commands,
           command_level, require_solo_group, is_active, rate_limit_per_hour, created_by
         )
         VALUES ($1, $2, $3, $4, 'group', $5, $6, $7, $8, true, $9, $10, true, 30, $11)
         ON CONFLICT (organization_id, code) DO UPDATE SET
           target_jid = EXCLUDED.target_jid,
           instance_id = COALESCE(EXCLUDED.instance_id, public.whatsapp_channels.instance_id),
           default_agent_id = COALESCE(public.whatsapp_channels.default_agent_id, EXCLUDED.default_agent_id),
           allow_inbound_commands = true,
           command_level = COALESCE(public.whatsapp_channels.command_level, EXCLUDED.command_level),
           require_solo_group = COALESCE(public.whatsapp_channels.require_solo_group, EXCLUDED.require_solo_group),
           is_active = true,
           updated_at = now()`,
        [
          org.id,
          preset.code,
          matchedGroup.subject || preset.name,
          preset.description,
          matchedGroup.id,
          primaryInst?.id ?? null,
          defaultAgentId,
          preset.signaturePrefix,
          preset.defaultCommandLevel,
          preset.defaultRequireSoloGroup,
          user.id,
        ],
      );
      linkedCodes.push(preset.code);
    }

    revalidatePath(`/app/${params.orgSlug}/whatsapp`);
    revalidatePath(`/app/${params.orgSlug}/computador`);

    return {
      ok: true,
      data: {
        linkedCodes,
        totalGroupsScanned: gwRes.groups.length,
      },
    };
  } catch (err) {
    logError("whatsapp.channels.autoVincularGruposAction", err);
    return { ok: false, error: "Não foi possível auto-vincular os grupos." };
  }
}

const activateCommandRoomSchema = z.object({
  orgSlug: z.string().min(1),
  groupJid: z.string().min(5),
  groupName: z.string().min(1).max(80),
  instanceId: z.string().uuid().nullable().optional(),
  agentId: z.string().uuid().nullable().optional(),
  commandLevel: z.coerce.number().int().min(1).max(3).default(2),
  requireSoloGroup: z.boolean().default(true),
});

/**
 * 1-click activation of any detected WhatsApp group as an interactive Mac Command Room.
 */
export async function ativarGrupoSalaComandoAction(
  input: z.infer<typeof activateCommandRoomSchema>,
): Promise<ActionResult<{ channel: WhatsAppChannel }>> {
  try {
    const parsed = activateCommandRoomSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
    }

    const { org, user } = await requireOrgRole({
      orgSlug: parsed.data.orgSlug,
      roles: ["owner", "admin"],
    });
    const pool = systemPool();

    const jid = normalizeTargetJid(parsed.data.groupJid, "group");
    if (!jid) {
      return { ok: false, error: "ID do grupo WhatsApp inválido." };
    }

    let resolvedAgentId = parsed.data.agentId || null;
    if (!resolvedAgentId) {
      const ag = await pool.query<{ id: string }>(
        `SELECT id FROM public.agents
         WHERE organization_id = $1 AND status = 'active'
         ORDER BY (slug = 'guardiao-do-mac') DESC, created_at ASC
         LIMIT 1`,
        [org.id],
      );
      resolvedAgentId = ag.rows[0]?.id ?? null;
    }

    const existingByJid = await pool.query<{ id: string; code: string }>(
      `SELECT id, code FROM public.whatsapp_channels
       WHERE organization_id = $1 AND target_jid = $2
       LIMIT 1`,
      [org.id, jid],
    );

    let channelId: string;
    if (existingByJid.rows[0]) {
      channelId = existingByJid.rows[0].id;
      await pool.query(
        `UPDATE public.whatsapp_channels
         SET name = $1,
             instance_id = COALESCE($2, instance_id),
             default_agent_id = COALESCE($3, default_agent_id),
             allow_inbound_commands = true,
             command_level = $4,
             require_solo_group = $5,
             is_active = true,
             updated_at = now()
         WHERE id = $6 AND organization_id = $7`,
        [
          parsed.data.groupName.trim(),
          parsed.data.instanceId || null,
          resolvedAgentId,
          parsed.data.commandLevel,
          parsed.data.requireSoloGroup,
          channelId,
          org.id,
        ],
      );
    } else {
      const normName = normalizeTextForGroupMatch(parsed.data.groupName);
      const baseCode = normName.includes("alertas do mac")
        ? "MAC-OPS"
        : `CMD-${normalizeChannelCode(parsed.data.groupName).slice(0, 22) || "MAC"}`;

      const existingCodesRes = await pool.query<{ code: string }>(
        `SELECT code FROM public.whatsapp_channels WHERE organization_id = $1`,
        [org.id],
      );
      const takenCodes = new Set(existingCodesRes.rows.map((r) => r.code.toUpperCase()));
      let uniqueCode = baseCode;
      let suffix = 2;
      while (takenCodes.has(uniqueCode.toUpperCase()) && suffix < 50) {
        uniqueCode = `${baseCode.slice(0, 28)}-${suffix}`;
        suffix += 1;
      }

      const ins = await pool.query<{ id: string }>(
        `INSERT INTO public.whatsapp_channels (
           organization_id, code, name, description, target_type, target_jid,
           instance_id, default_agent_id, signature_prefix, allow_inbound_commands,
           command_level, require_solo_group, is_active, rate_limit_per_hour, created_by
         )
         VALUES ($1, $2, $3, $4, 'group', $5, $6, $7, $8, true, $9, $10, true, 60, $11)
         RETURNING id`,
        [
          org.id,
          uniqueCode,
          parsed.data.groupName.trim(),
          `Sala de Comando do Mac ativada para o grupo "${parsed.data.groupName.trim()}".`,
          jid,
          parsed.data.instanceId || null,
          resolvedAgentId,
          `🖥️ [${parsed.data.groupName.trim().slice(0, 32)}]`,
          parsed.data.commandLevel,
          parsed.data.requireSoloGroup,
          user.id,
        ],
      );
      channelId = ins.rows[0]?.id ?? "";
    }

    const channels = await listWhatsAppChannels(org.id);
    const saved = channels.find((c) => c.id === channelId);
    if (!saved) {
      return { ok: false, error: "Sala ativada, mas falhou ao recarregar dados." };
    }

    const levelTxt =
      parsed.data.commandLevel === 3
        ? "Nível 3 (Terminal Controlado + confirmação CONFIRMAR XXXX)"
        : parsed.data.commandLevel === 2
          ? "Nível 2 (Diagnóstico + Scripts Sandbox)"
          : "Nível 1 (Receitas Pré-aprovadas)";

    await enviarParaCanalWhatsApp({
      organizationId: org.id,
      channelRef: saved.code,
      message: [
        `✅ *Sala de Comando ativada neste grupo!*`,
        `• *Código:* \`${saved.code}\``,
        `• *Permissão:* ${levelTxt}`,
        `• *Trava só você:* ${parsed.data.requireSoloGroup ? "Ligada 🔒" : "Desligada"}`,
        "",
        "Envie `/ajuda`, `/status`, `/receitas` ou peça qualquer coisa em texto ou áudio!",
      ].join("\n"),
      priority: "info",
      agentId: saved.default_agent_id,
      agentName: saved.default_agent_name,
    }).catch(() => {});

    revalidatePath(`/app/${parsed.data.orgSlug}/whatsapp`);
    revalidatePath(`/app/${parsed.data.orgSlug}/computador`);

    return { ok: true, data: { channel: saved } };
  } catch (err) {
    logError("whatsapp.channels.ativarGrupoSalaComandoAction", err);
    return { ok: false, error: "Erro ao ativar grupo como Sala de Comando." };
  }
}
