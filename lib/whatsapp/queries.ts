/**
 * Leitura das instâncias de WhatsApp associadas à organização (suporte a 1 ou vários números).
 */
import { logError } from "@/lib/logger";
import { createClient } from "@/lib/supabase/server";
import { gatewayAuthHeaders, getGatewayUrl } from "./gateway-client";
import type { InstanceTeamMember, InstanceTeamRole } from "./routing";
import type { WhatsAppInstance } from "./types";

const GATEWAY_URL = getGatewayUrl();

async function syncGatewayStatusIfNeeded(
  supabase: Awaited<ReturnType<typeof createClient>>,
  orgId: string,
  row: WhatsAppInstance | null,
): Promise<WhatsAppInstance | null> {
  const sessionKey = row?.session_key || orgId;
  if (row && row.status === "connected") {
    return row;
  }

  try {
    const res = await fetch(`${GATEWAY_URL}/session/${encodeURIComponent(sessionKey)}/status`, {
      method: "GET",
      headers: gatewayAuthHeaders({ "Content-Type": "application/json" }),
      cache: "no-store",
      signal: AbortSignal.timeout(350),
    });

    if (res.ok) {
      const body = await res.json();
      if (body.connected || body.status === "connected") {
        const updated = {
          organization_id: orgId,
          session_key: sessionKey,
          provider: "baileys" as const,
          status: "connected" as const,
          phone_number: body.connectedNumber || row?.phone_number || null,
          qr_code: null,
          connected_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        const { data: saved } = await supabase
          .from("whatsapp_instances")
          .upsert(updated, { onConflict: "organization_id,session_key" })
          .select("*")
          .single();
        return (saved ?? { ...(row || {}), ...updated }) as WhatsAppInstance;
      }
    }
  } catch {
    // Ignora erro de rede com o gateway na leitura inicial
  }

  return row;
}

export async function listWhatsAppInstances(
  orgId: string,
  opts?: { skipGatewaySync?: boolean },
): Promise<WhatsAppInstance[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("whatsapp_instances")
    .select("*")
    .eq("organization_id", orgId)
    .order("created_at", { ascending: true });

  if (error) {
    logError("whatsapp.listWhatsAppInstances", error);
    return [];
  }

  const rows = (data ?? []) as WhatsAppInstance[];
  if (opts?.skipGatewaySync) {
    return rows;
  }

  if (rows.length === 0) {
    const synced = await syncGatewayStatusIfNeeded(supabase, orgId, null);
    return synced ? [synced] : [];
  }

  const syncedRows = await Promise.all(
    rows.map((row) => syncGatewayStatusIfNeeded(supabase, orgId, row)),
  );
  return syncedRows.filter((r): r is WhatsAppInstance => r !== null);
}

export async function getWhatsAppInstance(orgId: string): Promise<WhatsAppInstance | null> {
  const instances = await listWhatsAppInstances(orgId);
  return instances[0] ?? null;
}

export async function listInstanceTeams(orgId: string): Promise<InstanceTeamMember[]> {
  const supabase = await createClient();
  const [{ data: bindings, error: bindErr }, { data: agents, error: agErr }] = await Promise.all([
    supabase
      .from("whatsapp_instance_agents")
      .select("*")
      .eq("organization_id", orgId)
      .order("priority", { ascending: true }),
    supabase.from("agents").select("*").eq("organization_id", orgId),
  ]);

  if (bindErr || agErr) {
    logError("whatsapp.listInstanceTeams", bindErr ?? agErr);
    return [];
  }

  const agentMap = new Map((agents ?? []).map((a) => [a.id, a]));
  const result: InstanceTeamMember[] = [];

  for (const row of bindings ?? []) {
    const ag = agentMap.get(row.agent_id);
    if (!ag) continue;
    result.push({
      id: row.id,
      instanceId: row.instance_id,
      agentId: row.agent_id,
      agentSlug: ag.slug,
      agentName: ag.name,
      agentDescription: ag.description ?? null,
      role: (row.role === "entry" ? "entry" : "specialist") as InstanceTeamRole,
      routingHint: row.routing_hint ?? ag.routing_hint ?? null,
      keywords: Array.isArray(row.keywords) ? row.keywords : [],
      contactCategories: Array.isArray(row.contact_categories) ? row.contact_categories : [],
      priority: row.priority,
      isEnabled: row.is_enabled,
      status: ag.status,
      signatureEnabled: Boolean(ag.signature_enabled),
      signatureLabel: ag.signature_label ?? null,
    });
  }

  return result;
}
