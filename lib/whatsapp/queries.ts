/**
 * Leitura das instâncias de WhatsApp associadas à organização (suporte a 1 ou vários números).
 */
import { logError } from "@/lib/logger";
import { createClient } from "@/lib/supabase/server";
import type { WhatsAppInstance } from "./types";

const GATEWAY_URL = process.env.WHATSAPP_GATEWAY_URL || "http://127.0.0.1:5006";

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
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(1200),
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

export async function listWhatsAppInstances(orgId: string): Promise<WhatsAppInstance[]> {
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
