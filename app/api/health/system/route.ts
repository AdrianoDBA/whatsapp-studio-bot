import { existsSync } from "node:fs";
import { NextResponse } from "next/server";
import { listConfiguredAiProviders } from "@/lib/ai";
import { getLocalEmbeddingCacheDir, getLocalEmbeddingStatus } from "@/lib/ai/local-embeddings";
import { trabalhadorEstaVivo } from "@/lib/automation/heartbeat";
import { systemPool } from "@/lib/automation/pg";
import { createClient } from "@/lib/supabase/server";
import { gatewayAuthHeaders, getGatewayUrl } from "@/lib/whatsapp/gateway-client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ ok: false, error: "Não autenticado" }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const orgSlug = searchParams.get("orgSlug");

  // 1. Banco PostgreSQL + pgvector
  let dbOk = false;
  let pgvectorOk = false;
  let orgId: string | null = null;
  try {
    const pool = systemPool();
    await pool.query("SELECT 1");
    dbOk = true;
    const ext = await pool.query(`SELECT 1 FROM pg_extension WHERE extname = 'vector' LIMIT 1`);
    pgvectorOk = ext.rows.length > 0;

    if (orgSlug) {
      const orgRes = await supabase
        .from("organizations")
        .select("id")
        .eq("slug", orgSlug)
        .maybeSingle();
      orgId = orgRes.data?.id ?? null;
    }
  } catch {
    dbOk = false;
  }

  // 2. Gateway do WhatsApp (porta 5006)
  let gatewayOk = false;
  try {
    const gw = await fetch(`${getGatewayUrl()}/status`, {
      headers: gatewayAuthHeaders(),
      cache: "no-store",
      signal: AbortSignal.timeout(1500),
    });
    gatewayOk = gw.ok;
  } catch {
    gatewayOk = false;
  }

  // 3. Worker de Automações & Indexação RAG
  const workerOk = trabalhadorEstaVivo();

  // 4. Motor RAG 100% Local
  const localRag = getLocalEmbeddingStatus();
  const cachePopulated = existsSync(getLocalEmbeddingCacheDir());

  // 5. Chave Google Gemini configurada (Workspace, Plataforma ou Env)
  let geminiConfigured = false;
  try {
    const providers = await listConfiguredAiProviders(orgId, supabase);
    geminiConfigured = providers.includes("google") || providers.length > 0;
  } catch {
    geminiConfigured = false;
  }

  return NextResponse.json({
    ok: dbOk && gatewayOk && workerOk,
    checks: {
      database: { ok: dbOk, pgvector: pgvectorOk },
      gateway: { ok: gatewayOk },
      worker: { ok: workerOk },
      localRag: {
        ok: true,
        warmed: localRag.ready || cachePopulated,
        model: localRag.model,
      },
      aiProvider: { ok: geminiConfigured },
    },
  });
}
