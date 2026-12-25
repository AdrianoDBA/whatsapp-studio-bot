import { NextResponse } from "next/server";
import { systemPool } from "@/lib/automation/pg";
import { logError } from "@/lib/logger";
import { verifyHmacSignature } from "@/lib/whatsapp/hmac";
import { MAX_WEBHOOK_BYTES } from "@/lib/whatsapp/webhook/types";

export const runtime = "nodejs";

export async function POST(req: Request) {
  try {
    const rawBody = await req.text();
    if (Buffer.byteLength(rawBody, "utf8") > MAX_WEBHOOK_BYTES) {
      return NextResponse.json({ ok: false, error: "Payload muito grande" }, { status: 413 });
    }
    const signature = req.headers.get("x-hub-signature-256");

    if (!verifyHmacSignature(rawBody, signature)) {
      return NextResponse.json({ ok: false, error: "Assinatura inválida" }, { status: 401 });
    }

    const body = JSON.parse(rawBody) as {
      sessionId?: string;
      profile?: string;
      status?: string;
      connectedNumber?: string;
      lastConnected?: string;
    };
    const sessionId = body.sessionId || body.profile;
    const status = body.status;
    const connectedNumber = body.connectedNumber;
    const lastConnected = body.lastConnected;

    if (!sessionId) {
      return NextResponse.json({ ok: false, error: "sessionId obrigatório" }, { status: 400 });
    }

    const pool = systemPool();
    if (status === "connected") {
      await pool.query(
        `UPDATE public.whatsapp_instances
         SET status = 'connected',
             phone_number = COALESCE($1, phone_number),
             connected_at = COALESCE($2, NOW()),
             qr_code = NULL,
             updated_at = NOW()
         WHERE session_key = $3 OR organization_id::text = $3`,
        [connectedNumber || null, lastConnected || new Date().toISOString(), sessionId],
      );
    } else if (status === "disconnected") {
      await pool.query(
        `UPDATE public.whatsapp_instances
         SET status = 'disconnected',
             phone_number = NULL,
             connected_at = NULL,
             qr_code = NULL,
             updated_at = NOW()
         WHERE session_key = $1 OR organization_id::text = $1`,
        [sessionId],
      );
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    logError("whatsapp.statusWebhook", err);
    return NextResponse.json({ ok: false, error: "Erro interno" }, { status: 500 });
  }
}
