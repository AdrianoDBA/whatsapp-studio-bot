import { chamadaVeioDeFora } from "@/lib/automation/chamada-interna";
import { executarRotinasWhatsApp } from "@/lib/automation/whatsapp-routines";
import { internalJobSecret } from "@/lib/env";
import { logError } from "@/lib/logger";
import { conferirAssinatura } from "@/scripts/lib/segredo-interno.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const JANELA_MS = 60_000;

export async function POST(req: Request): Promise<Response> {
  if (chamadaVeioDeFora(req.headers)) {
    return new Response("Não encontrado.", { status: 404 });
  }

  const assinatura = req.headers.get("x-job-signature") ?? "";
  const workerId = req.headers.get("x-worker-id") ?? "";
  const momento = Number.parseInt(req.headers.get("x-job-ts") ?? "", 10);

  if (!workerId || !Number.isFinite(momento) || Math.abs(Date.now() - momento) > JANELA_MS) {
    return new Response("Assinatura expirada ou inválida.", { status: 401 });
  }

  let segredo: string;
  try {
    segredo = internalJobSecret();
  } catch (err) {
    logError("api/internal/whatsapp-routines/segredo", err);
    return new Response("Falta ENCRYPTION_KEY.", { status: 500 });
  }

  if (!conferirAssinatura(segredo, "whatsapp-routines", workerId, momento, assinatura)) {
    return new Response("Assinatura inválida.", { status: 401 });
  }

  const stats = await executarRotinasWhatsApp();
  return new Response(JSON.stringify({ ok: true, stats }), {
    status: 200,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
