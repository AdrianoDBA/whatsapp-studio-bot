import { NextResponse } from "next/server";
import { requireOrgMember } from "@/lib/auth/guards";
import { getLicenseStatus } from "@/lib/license/verify";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const license = getLicenseStatus();
    if (!license.valid) {
      return NextResponse.json(
        { ok: false, error: "Sistema aguardando chave de ativação (/ativar)." },
        { status: 403 },
      );
    }

    const { searchParams } = new URL(req.url);
    const orgSlug = searchParams.get("orgSlug") ?? "";
    if (!orgSlug) {
      return NextResponse.json({ ok: false, error: "orgSlug ausente" }, { status: 400 });
    }

    const { org } = await requireOrgMember({ orgSlug });
    const supabase = await createClient();

    const [{ data: conversations, error: convErr }, { data: messages, error: msgErr }] =
      await Promise.all([
        supabase
          .from("whatsapp_conversations")
          .select("*")
          .eq("organization_id", org.id)
          .order("last_message_at", { ascending: false })
          .limit(100),
        supabase
          .from("whatsapp_messages")
          .select("*")
          .eq("organization_id", org.id)
          .order("created_at", { ascending: false })
          .limit(500),
      ]);

    if (convErr || msgErr) {
      return NextResponse.json({ ok: false, error: "Falha ao atualizar inbox" }, { status: 500 });
    }

    return NextResponse.json({
      ok: true,
      conversations: conversations ?? [],
      messages: [...(messages ?? [])].reverse(),
    });
  } catch {
    return NextResponse.json({ ok: false, error: "Não autenticado" }, { status: 401 });
  }
}
