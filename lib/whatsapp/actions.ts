"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionResult } from "@/lib/action-result";
import { requireOrgRole } from "@/lib/auth/guards";
import {
  coletarDadosResumoDiario,
  formatarResumoDiarioTexto,
} from "@/lib/automation/daily-summary";
import { systemPool } from "@/lib/automation/pg";
import { logError } from "@/lib/logger";
import { encryptFieldValue } from "@/lib/security/field-crypto";
import { createClient } from "@/lib/supabase/server";
import { gatewayAuthHeaders, getGatewayUrl } from "./gateway-client";
import { notificarDonoWhatsApp } from "./send";

const GATEWAY_URL = getGatewayUrl();

const cloudApiSchema = z.object({
  phoneNumberId: z.string().min(5, "Phone Number ID inválido"),
  wabaId: z.string().min(5, "WABA ID inválido"),
  accessToken: z.string().min(10, "Token de acesso inválido"),
  phoneNumber: z.string().optional(),
  sessionKey: z.string().optional(),
});

async function resolveSessionKeyForOrg(
  supabase: Awaited<ReturnType<typeof createClient>>,
  orgId: string,
  instanceId?: string,
  explicitSessionKey?: string,
): Promise<string> {
  if (explicitSessionKey?.trim()) return explicitSessionKey.trim();
  if (instanceId) {
    const { data } = await supabase
      .from("whatsapp_instances")
      .select("session_key")
      .eq("id", instanceId)
      .eq("organization_id", orgId)
      .maybeSingle();
    if (data?.session_key) return data.session_key;
  }
  const { data: first } = await supabase
    .from("whatsapp_instances")
    .select("session_key")
    .eq("organization_id", orgId)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  return first?.session_key || orgId;
}

export async function solicitarQrCodeAction({
  orgSlug,
  instanceId,
  sessionKey: explicitSessionKey,
}: {
  orgSlug: string;
  instanceId?: string;
  sessionKey?: string;
}): Promise<ActionResult<{ qrCode: string; status: string; sessionKey: string }>> {
  try {
    const { org } = await requireOrgRole({ orgSlug, roles: ["owner", "admin"] });
    const supabase = await createClient();
    const sessionKey = await resolveSessionKeyForOrg(
      supabase,
      org.id,
      instanceId,
      explicitSessionKey,
    );

    let qrCode: string | null = null;
    let status = "qr_ready";

    try {
      const res = await fetch(`${GATEWAY_URL}/session/${encodeURIComponent(sessionKey)}/qr`, {
        method: "GET",
        headers: gatewayAuthHeaders({ "Content-Type": "application/json" }),
        cache: "no-store",
      });

      if (res.ok) {
        const body = await res.json();
        qrCode = body.qr || body.qr_code || null;
        if (body.connected || body.status === "connected") {
          status = "connected";
        }
      }
    } catch (netErr) {
      logError("whatsapp.gatewayFetch", netErr);
    }

    const { error: upsertErr } = await supabase.from("whatsapp_instances").upsert(
      {
        organization_id: org.id,
        session_key: sessionKey,
        provider: "baileys",
        status: status as "qr_ready" | "connected" | "connecting" | "disconnected",
        qr_code: qrCode,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "organization_id,session_key" },
    );

    if (upsertErr) {
      logError("whatsapp.upsertInstance", upsertErr);
      return { ok: false, error: "Não foi possível registrar a instância no banco de dados." };
    }

    revalidatePath(`/app/${orgSlug}/whatsapp`);
    return {
      ok: true,
      data: {
        qrCode: qrCode || "",
        status,
        sessionKey,
      },
    };
  } catch (e: unknown) {
    logError("whatsapp.solicitarQrCodeAction", e);
    return {
      ok: false,
      error: e instanceof Error ? e.message : "Erro ao gerar QR code de conexão.",
    };
  }
}

export type WhatsAppSessionHealthStatus = {
  status: string;
  isConnected: boolean;
  wsOpen: boolean;
  receivedPendingNotifications: boolean;
  syncStuck: boolean;
  needsQrRepair: boolean;
  decryptFailures: number;
  phoneNumber?: string | null;
  qrCode?: string | null;
  sessionKey: string;
};

export async function consultarStatusWhatsAppAction({
  orgSlug,
  instanceId,
  sessionKey: explicitSessionKey,
}: {
  orgSlug: string;
  instanceId?: string;
  sessionKey?: string;
}): Promise<ActionResult<WhatsAppSessionHealthStatus>> {
  try {
    const { org } = await requireOrgRole({ orgSlug, roles: ["owner", "admin"] });
    const supabase = await createClient();
    const sessionKey = await resolveSessionKeyForOrg(
      supabase,
      org.id,
      instanceId,
      explicitSessionKey,
    );

    let isConnected = false;
    let wsOpen = false;
    let receivedPendingNotifications = false;
    let syncStuck = false;
    let needsQrRepair = false;
    let decryptFailures = 0;
    let phoneNumber: string | null = null;
    let qrCode: string | null = null;
    let currentStatus = "disconnected";
    let gatewayResponded = false;

    try {
      const res = await fetch(`${GATEWAY_URL}/session/${encodeURIComponent(sessionKey)}/status`, {
        method: "GET",
        headers: gatewayAuthHeaders({ "Content-Type": "application/json" }),
        cache: "no-store",
        signal: AbortSignal.timeout(5_000),
      });

      if (res.ok) {
        gatewayResponded = true;
        const body = (await res.json()) as {
          connected?: boolean;
          status?: string;
          wsOpen?: boolean;
          receivedPendingNotifications?: boolean;
          syncStuck?: boolean;
          needsQrRepair?: boolean;
          decryptFailures?: number;
          connectedNumber?: string | null;
          qr?: string | null;
        };
        isConnected = Boolean(body.connected || body.status === "connected");
        wsOpen = Boolean(body.wsOpen);
        receivedPendingNotifications = Boolean(body.receivedPendingNotifications);
        syncStuck = Boolean(body.syncStuck);
        needsQrRepair = Boolean(body.needsQrRepair);
        decryptFailures = Number(body.decryptFailures || 0);
        currentStatus = isConnected ? "connected" : body.status || "disconnected";
        phoneNumber = body.connectedNumber || null;
        qrCode = body.qr || null;
      }
    } catch (netErr) {
      logError("whatsapp.consultarStatusGateway", netErr);
    }

    if (isConnected) {
      const { data: existingInst } = await supabase
        .from("whatsapp_instances")
        .select("status, phone_number")
        .eq("organization_id", org.id)
        .eq("session_key", sessionKey)
        .maybeSingle();

      const statusChanged = existingInst?.status !== "connected";
      const phoneChanged = Boolean(phoneNumber && existingInst?.phone_number !== phoneNumber);

      if (!existingInst || statusChanged || phoneChanged) {
        await supabase.from("whatsapp_instances").upsert(
          {
            organization_id: org.id,
            session_key: sessionKey,
            provider: "baileys",
            status: "connected",
            phone_number: phoneNumber ?? existingInst?.phone_number ?? null,
            qr_code: null,
            connected_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
          { onConflict: "organization_id,session_key" },
        );
        revalidatePath(`/app/${orgSlug}/whatsapp`);
      }
    } else if (gatewayResponded && currentStatus === "disconnected") {
      const { data: updatedRows } = await supabase
        .from("whatsapp_instances")
        .update({
          status: "disconnected",
          updated_at: new Date().toISOString(),
        })
        .eq("organization_id", org.id)
        .eq("session_key", sessionKey)
        .eq("status", "connected")
        .select("id");

      if ((updatedRows?.length ?? 0) > 0) {
        revalidatePath(`/app/${orgSlug}/whatsapp`);
      }
    }

    return {
      ok: true,
      data: {
        status: currentStatus,
        isConnected,
        wsOpen,
        receivedPendingNotifications,
        syncStuck,
        needsQrRepair,
        decryptFailures,
        phoneNumber,
        qrCode,
        sessionKey,
      },
    };
  } catch (e: unknown) {
    logError("whatsapp.consultarStatusAction", e);
    return {
      ok: false,
      error: e instanceof Error ? e.message : "Erro ao consultar status do WhatsApp.",
    };
  }
}

/**
 * Triggers a clean WebSocket reconnect in the Baileys Gateway without removing pairing keys.
 */
export async function reconectarWhatsAppAction({
  orgSlug,
  instanceId,
  sessionKey: explicitSessionKey,
}: {
  orgSlug: string;
  instanceId?: string;
  sessionKey?: string;
}): Promise<ActionResult<{ sessionKey: string }>> {
  try {
    const { org } = await requireOrgRole({ orgSlug, roles: ["owner", "admin"] });
    const supabase = await createClient();
    const sessionKey = await resolveSessionKeyForOrg(
      supabase,
      org.id,
      instanceId,
      explicitSessionKey,
    );

    const res = await fetch(`${GATEWAY_URL}/session/${encodeURIComponent(sessionKey)}/reconnect`, {
      method: "POST",
      headers: gatewayAuthHeaders({ "Content-Type": "application/json" }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      return { ok: false, error: `Gateway respondeu HTTP ${res.status} ao reconectar.` };
    }

    revalidatePath(`/app/${orgSlug}/whatsapp`);
    return { ok: true, data: { sessionKey } };
  } catch (e: unknown) {
    logError("whatsapp.reconectarWhatsAppAction", e);
    return {
      ok: false,
      error: e instanceof Error ? e.message : "Erro ao solicitar reconexão ao Gateway.",
    };
  }
}

/**
 * Clears old linked-device pairing (preserving contacts cache) and requests a fresh QR Code.
 */
export async function renovarQrWhatsAppAction({
  orgSlug,
  instanceId,
  sessionKey: explicitSessionKey,
}: {
  orgSlug: string;
  instanceId?: string;
  sessionKey?: string;
}): Promise<ActionResult<{ qrCode: string; status: string; sessionKey: string }>> {
  try {
    const { org } = await requireOrgRole({ orgSlug, roles: ["owner", "admin"] });
    const supabase = await createClient();
    const sessionKey = await resolveSessionKeyForOrg(
      supabase,
      org.id,
      instanceId,
      explicitSessionKey,
    );

    await fetch(`${GATEWAY_URL}/session/${encodeURIComponent(sessionKey)}/disconnect`, {
      method: "POST",
      headers: gatewayAuthHeaders({ "Content-Type": "application/json" }),
      signal: AbortSignal.timeout(10_000),
    }).catch((err) => {
      logError("whatsapp.renovarQrDisconnect", err);
    });

    const updateQuery = supabase
      .from("whatsapp_instances")
      .update({
        status: "qr_ready",
        qr_code: null,
        phone_number: null,
        connected_at: null,
        updated_at: new Date().toISOString(),
      })
      .eq("organization_id", org.id);

    if (instanceId) {
      await updateQuery.eq("id", instanceId);
    } else {
      await updateQuery.eq("session_key", sessionKey);
    }

    let qrCode = "";
    let status = "qr_ready";
    try {
      const qrRes = await fetch(`${GATEWAY_URL}/session/${encodeURIComponent(sessionKey)}/qr`, {
        method: "GET",
        headers: gatewayAuthHeaders({ "Content-Type": "application/json" }),
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });
      if (qrRes.ok) {
        const body = (await qrRes.json()) as {
          qr?: string | null;
          qr_code?: string | null;
          connected?: boolean;
          status?: string;
        };
        qrCode = body.qr || body.qr_code || "";
        if (body.connected || body.status === "connected") {
          status = "connected";
        }
      }
    } catch (qrErr) {
      logError("whatsapp.renovarQrFetch", qrErr);
    }

    if (qrCode) {
      await supabase
        .from("whatsapp_instances")
        .update({ qr_code: qrCode, status: "qr_ready", updated_at: new Date().toISOString() })
        .eq("organization_id", org.id)
        .eq("session_key", sessionKey);
    }

    revalidatePath(`/app/${orgSlug}/whatsapp`);
    return {
      ok: true,
      data: {
        qrCode,
        status,
        sessionKey,
      },
    };
  } catch (e: unknown) {
    logError("whatsapp.renovarQrWhatsAppAction", e);
    return {
      ok: false,
      error: e instanceof Error ? e.message : "Erro ao renovar QR Code do WhatsApp.",
    };
  }
}

export async function desconectarWhatsAppAction({
  orgSlug,
  instanceId,
  sessionKey: explicitSessionKey,
}: {
  orgSlug: string;
  instanceId?: string;
  sessionKey?: string;
}): Promise<ActionResult> {
  try {
    const { org } = await requireOrgRole({ orgSlug, roles: ["owner", "admin"] });
    const supabase = await createClient();
    const sessionKey = await resolveSessionKeyForOrg(
      supabase,
      org.id,
      instanceId,
      explicitSessionKey,
    );

    try {
      await fetch(`${GATEWAY_URL}/session/${encodeURIComponent(sessionKey)}/disconnect`, {
        method: "POST",
        headers: gatewayAuthHeaders({ "Content-Type": "application/json" }),
      });
    } catch (e) {
      logError("whatsapp.gatewayDisconnect", e);
    }

    const q = supabase
      .from("whatsapp_instances")
      .update({
        status: "disconnected",
        qr_code: null,
        phone_number: null,
        connected_at: null,
        updated_at: new Date().toISOString(),
      })
      .eq("organization_id", org.id);

    if (instanceId) {
      await q.eq("id", instanceId);
    } else {
      await q.eq("session_key", sessionKey);
    }

    revalidatePath(`/app/${orgSlug}/whatsapp`);
    return { ok: true };
  } catch (e: unknown) {
    logError("whatsapp.desconectarAction", e);
    return { ok: false, error: e instanceof Error ? e.message : "Erro ao desconectar WhatsApp." };
  }
}

export async function salvarCloudApiAction({
  orgSlug,
  input,
}: {
  orgSlug: string;
  input: z.infer<typeof cloudApiSchema>;
}): Promise<ActionResult> {
  try {
    const { org } = await requireOrgRole({ orgSlug, roles: ["owner", "admin"] });
    const parsed = cloudApiSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados da Meta API inválidos" };
    }

    const supabase = await createClient();
    const sessionKey = await resolveSessionKeyForOrg(
      supabase,
      org.id,
      undefined,
      parsed.data.sessionKey,
    );

    const { error } = await supabase.from("whatsapp_instances").upsert(
      {
        organization_id: org.id,
        session_key: sessionKey,
        provider: "cloud_api",
        status: "connected",
        cloud_phone_number_id: parsed.data.phoneNumberId,
        cloud_waba_id: parsed.data.wabaId,
        cloud_access_token: encryptFieldValue(parsed.data.accessToken, {
          organizationId: org.id,
          field: "cloud_access_token",
        }),
        phone_number: parsed.data.phoneNumber || null,
        connected_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      { onConflict: "organization_id,session_key" },
    );

    if (error) {
      logError("whatsapp.salvarCloudApi", error);
      return { ok: false, error: "Erro ao salvar credenciais da Meta Cloud API." };
    }

    revalidatePath(`/app/${orgSlug}/whatsapp`);
    return { ok: true };
  } catch (e: unknown) {
    logError("whatsapp.salvarCloudApiAction", e);
    return {
      ok: false,
      error: e instanceof Error ? e.message : "Falha ao configurar Meta Cloud API.",
    };
  }
}

/**
 * Liga ou desliga as respostas automáticas da inteligência artificial no WhatsApp.
 */
export async function alternarBotAction({
  orgSlug,
  enabled,
  instanceId,
}: {
  orgSlug: string;
  enabled: boolean;
  instanceId?: string;
}): Promise<ActionResult<{ enabled: boolean }>> {
  try {
    const { org } = await requireOrgRole({ orgSlug, roles: ["owner", "admin"] });
    const supabase = await createClient();

    const updateQuery = supabase
      .from("whatsapp_instances")
      .update({ bot_enabled: enabled, updated_at: new Date().toISOString() })
      .eq("organization_id", org.id);

    const { error: instErr } = instanceId
      ? await updateQuery.eq("id", instanceId)
      : await updateQuery;

    if (instErr) {
      logError("whatsapp.alternarBot.instance", instErr);
    }

    const pool = systemPool();
    const nextStatus = enabled ? "active" : "draft";

    if (instanceId) {
      const { rows } = await pool.query<{ agent_id: string | null }>(
        `SELECT agent_id FROM public.whatsapp_instances WHERE id = $1 AND organization_id = $2 LIMIT 1`,
        [instanceId, org.id],
      );
      const linkedAgentId = rows[0]?.agent_id;

      if (linkedAgentId) {
        await pool.query(
          `UPDATE public.agents
           SET status = $1,
               config = jsonb_set(coalesce(config, '{}'::jsonb), '{botActive}', $2::jsonb),
               updated_at = now()
           WHERE id = $3 AND organization_id = $4`,
          [nextStatus, JSON.stringify(enabled), linkedAgentId, org.id],
        );
      } else {
        await pool.query(
          `UPDATE public.agents
           SET status = $1,
               config = jsonb_set(coalesce(config, '{}'::jsonb), '{botActive}', $2::jsonb),
               updated_at = now()
           WHERE organization_id = $3 AND slug = 'atendimento'`,
          [nextStatus, JSON.stringify(enabled), org.id],
        );
      }
    } else {
      await pool.query(
        `UPDATE public.agents
         SET status = $1,
             config = jsonb_set(coalesce(config, '{}'::jsonb), '{botActive}', $2::jsonb),
             updated_at = now()
         WHERE organization_id = $3 AND slug = 'atendimento'`,
        [nextStatus, JSON.stringify(enabled), org.id],
      );
    }

    revalidatePath(`/app/${orgSlug}/whatsapp`);
    revalidatePath(`/app/${orgSlug}/agentes`);
    revalidatePath(`/app/${orgSlug}/agentes/atendimento`);
    revalidatePath(`/app/${orgSlug}/dashboard`);

    return { ok: true, data: { enabled } };
  } catch (e: unknown) {
    logError("whatsapp.alternarBotAction", e);
    return { ok: false, error: e instanceof Error ? e.message : "Erro ao alterar status do bot." };
  }
}

export async function criarInstanciaWhatsAppAction({
  orgSlug,
  instanceName,
  agentId,
}: {
  orgSlug: string;
  instanceName: string;
  agentId: string | null;
}): Promise<ActionResult<{ id: string; sessionKey: string }>> {
  try {
    const cleanName = instanceName.trim();
    if (cleanName.length < 2) {
      return { ok: false, error: "Informe um nome para este número (ex: Comercial)." };
    }

    const { org } = await requireOrgRole({ orgSlug, roles: ["owner", "admin"] });
    const supabase = await createClient();
    const sessionKey = crypto.randomUUID();

    const { data, error } = await supabase
      .from("whatsapp_instances")
      .insert({
        organization_id: org.id,
        session_key: sessionKey,
        instance_name: cleanName,
        agent_id: agentId || null,
        provider: "baileys",
        status: "disconnected",
        bot_enabled: true,
      })
      .select("id, session_key")
      .single();

    if (error || !data) {
      logError("whatsapp.criarInstancia", error);
      return { ok: false, error: "Não foi possível adicionar este número ao workspace." };
    }

    if (agentId) {
      await systemPool().query(
        `INSERT INTO public.whatsapp_instance_agents (
           organization_id, instance_id, agent_id, role, routing_hint, priority, is_enabled
         )
         VALUES ($1, $2, $3, 'entry', 'Recepção inicial e triagem do número', 0, true)
         ON CONFLICT (instance_id, agent_id) DO NOTHING`,
        [org.id, data.id, agentId],
      );
    }

    revalidatePath(`/app/${orgSlug}/whatsapp`);
    revalidatePath(`/app/${orgSlug}/dashboard`);
    return { ok: true, data: { id: data.id, sessionKey: data.session_key } };
  } catch (err) {
    logError("whatsapp.criarInstanciaWhatsAppAction", err);
    return { ok: false, error: "Erro ao adicionar novo número de WhatsApp." };
  }
}

export async function vincularAgenteInstanciaAction({
  orgSlug,
  instanceId,
  agentId,
}: {
  orgSlug: string;
  instanceId: string;
  agentId: string | null;
}): Promise<ActionResult> {
  try {
    const { org } = await requireOrgRole({ orgSlug, roles: ["owner", "admin"] });
    const supabase = await createClient();

    const { error } = await supabase
      .from("whatsapp_instances")
      .update({
        agent_id: agentId || null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", instanceId)
      .eq("organization_id", org.id);

    if (error) {
      logError("whatsapp.vincularAgenteInstancia", error);
      return { ok: false, error: "Não foi possível vincular o agente a este número." };
    }

    const pool = systemPool();
    if (agentId) {
      await pool.query(
        `UPDATE public.whatsapp_instance_agents
         SET role = 'specialist', updated_at = now()
         WHERE instance_id = $1 AND organization_id = $2 AND role = 'entry' AND agent_id <> $3`,
        [instanceId, org.id, agentId],
      );
      await pool.query(
        `INSERT INTO public.whatsapp_instance_agents (
           organization_id, instance_id, agent_id, role, routing_hint, priority, is_enabled
         )
         VALUES ($1, $2, $3, 'entry', 'Recepção inicial e triagem do número', 0, true)
         ON CONFLICT (instance_id, agent_id) DO UPDATE SET
           role = 'entry',
           is_enabled = true,
           updated_at = now()`,
        [org.id, instanceId, agentId],
      );
    }

    revalidatePath(`/app/${orgSlug}/whatsapp`);
    revalidatePath(`/app/${orgSlug}/agentes`);
    return { ok: true };
  } catch (err) {
    logError("whatsapp.vincularAgenteInstanciaAction", err);
    return { ok: false, error: "Erro ao vincular agente." };
  }
}

export async function removerInstanciaWhatsAppAction({
  orgSlug,
  instanceId,
}: {
  orgSlug: string;
  instanceId: string;
}): Promise<ActionResult> {
  try {
    const { org } = await requireOrgRole({ orgSlug, roles: ["owner", "admin"] });
    const supabase = await createClient();

    const { data: all } = await supabase
      .from("whatsapp_instances")
      .select("id, session_key")
      .eq("organization_id", org.id);

    if ((all ?? []).length <= 1) {
      return { ok: false, error: "Mantenha pelo menos 1 número configurado no workspace." };
    }

    const target = (all ?? []).find((r) => r.id === instanceId);
    if (!target) {
      return { ok: false, error: "Número não encontrado." };
    }

    try {
      await fetch(`${GATEWAY_URL}/session/${encodeURIComponent(target.session_key)}/disconnect`, {
        method: "POST",
        headers: gatewayAuthHeaders({ "Content-Type": "application/json" }),
      });
    } catch {
      // Best effort gateway cleanup
    }

    const { error } = await supabase
      .from("whatsapp_instances")
      .delete()
      .eq("id", instanceId)
      .eq("organization_id", org.id);

    if (error) {
      logError("whatsapp.removerInstancia", error);
      return { ok: false, error: "Erro ao remover número do workspace." };
    }

    revalidatePath(`/app/${orgSlug}/whatsapp`);
    revalidatePath(`/app/${orgSlug}/dashboard`);
    return { ok: true };
  } catch (err) {
    logError("whatsapp.removerInstanciaWhatsAppAction", err);
    return { ok: false, error: "Erro ao remover número." };
  }
}

const notifySettingsSchema = z.object({
  orgSlug: z.string().min(1),
  ownerNotifyPhone: z.string().max(30),
  notifyHandoff: z.boolean(),
  notifyDailySummary: z.boolean(),
  autoRemindersEnabled: z.boolean().optional(),
  autoFollowupEnabled: z.boolean().optional(),
});

/**
 * Configura o WhatsApp do responsável pela empresa para receber alertas imediatos
 * de transbordo humano e o Resumo Diário às 19h, além das rotinas automáticas.
 */
export async function salvarNotificacoesDonoAction(
  input: z.infer<typeof notifySettingsSchema>,
): Promise<ActionResult> {
  try {
    const parsed = notifySettingsSchema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
    }

    const { org } = await requireOrgRole({
      orgSlug: parsed.data.orgSlug,
      roles: ["owner", "admin"],
    });
    const supabase = await createClient();

    const cleanedPhone = parsed.data.ownerNotifyPhone.replace(/\D/g, "") || null;
    const sessionKey = await resolveSessionKeyForOrg(supabase, org.id);

    const { error } = await supabase.from("whatsapp_instances").upsert(
      {
        organization_id: org.id,
        session_key: sessionKey,
        owner_notify_phone: cleanedPhone,
        notify_handoff: parsed.data.notifyHandoff,
        notify_daily_summary: parsed.data.notifyDailySummary,
        ...(typeof parsed.data.autoRemindersEnabled === "boolean"
          ? { auto_reminders_enabled: parsed.data.autoRemindersEnabled }
          : {}),
        ...(typeof parsed.data.autoFollowupEnabled === "boolean"
          ? { auto_followup_enabled: parsed.data.autoFollowupEnabled }
          : {}),
        updated_at: new Date().toISOString(),
      },
      { onConflict: "organization_id,session_key" },
    );

    if (error) {
      logError("whatsapp.salvarNotificacoesDono", error);
      return { ok: false, error: "Não foi possível salvar as preferências de notificação." };
    }

    // Sincroniza o agendamento "resumo-diario" (19h) para rodar em modo REAL
    // quando o resumo diário às 19h estiver habilitado e houver número de destino.
    try {
      const pool = systemPool();
      if (parsed.data.notifyDailySummary && cleanedPhone) {
        await pool.query(
          `UPDATE public.schedules
           SET is_active = true,
               modo = 'real',
               updated_at = now()
           WHERE organization_id = $1 AND slug = 'resumo-diario'`,
          [org.id],
        );
      } else if (!parsed.data.notifyDailySummary) {
        await pool.query(
          `UPDATE public.schedules
           SET is_active = false,
               updated_at = now()
           WHERE organization_id = $1 AND slug = 'resumo-diario'`,
          [org.id],
        );
      }
    } catch (syncErr) {
      logError("whatsapp.syncResumoDiarioSchedule", syncErr);
    }

    revalidatePath(`/app/${parsed.data.orgSlug}/whatsapp`);
    revalidatePath(`/app/${parsed.data.orgSlug}/automacoes`);
    return { ok: true };
  } catch (err) {
    logError("whatsapp.salvarNotificacoesDonoAction", err);
    return { ok: false, error: "Erro ao salvar notificações do responsável." };
  }
}

/**
 * Gera agora mesmo o resumo diário real dos atendimentos e envia no WhatsApp do
 * responsável para testar o funcionamento sem precisar esperar as 19h.
 */
export async function testarResumoDiarioAgoraAction(
  orgSlug: string,
): Promise<ActionResult<{ preview: string }>> {
  try {
    const { org } = await requireOrgRole({ orgSlug, roles: ["owner", "admin"] });
    const snapshot = await coletarDadosResumoDiario(org.id);
    const texto = formatarResumoDiarioTexto(snapshot);

    const envio = await notificarDonoWhatsApp({
      organizationId: org.id,
      kind: "daily_summary",
      text: texto,
    });

    if (!envio.ok) {
      return { ok: false, error: envio.error };
    }
    if (envio.skipped) {
      return {
        ok: false,
        error: `Resumo não enviado porque a opção está desligada (${envio.skipped}). Salve com "Resumo diário às 19h" marcado.`,
      };
    }

    return { ok: true, data: { preview: texto } };
  } catch (err) {
    logError("whatsapp.testarResumoDiarioAgoraAction", err);
    return { ok: false, error: "Não foi possível gerar e enviar o resumo diário agora." };
  }
}
