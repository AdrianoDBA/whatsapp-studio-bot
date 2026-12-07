import { requireOrgMember } from "@/lib/auth/guards";
import { createClient } from "@/lib/supabase/server";
import { ConversasClient } from "./conversas-client";

type Props = { params: Promise<{ orgSlug: string }> };

export const metadata = { title: "Conversas do WhatsApp" };

export default async function ConversasPage({ params }: Props) {
  const { orgSlug } = await params;
  const { org } = await requireOrgMember({ orgSlug });

  const supabase = await createClient();

  const [{ data: conversations }, { data: agents }, { data: contacts }] = await Promise.all([
    supabase
      .from("whatsapp_conversations")
      .select("*")
      .eq("organization_id", org.id)
      .order("last_message_at", { ascending: false })
      .limit(100),
    supabase
      .from("agents")
      .select("id, name, slug, status")
      .eq("organization_id", org.id)
      .order("name", { ascending: true }),
    supabase
      .from("contacts")
      .select("id, phone, phone_last8, name, nickname, category, relationship_label, bot_mode")
      .eq("organization_id", org.id),
  ]);

  const firstId = conversations?.[0]?.id ?? null;
  const { data: rawMessages } = firstId
    ? await supabase
        .from("whatsapp_messages")
        .select("*")
        .eq("organization_id", org.id)
        .in(
          "conversation_id",
          (conversations ?? []).slice(0, 30).map((c) => c.id),
        )
        .order("created_at", { ascending: false })
        .limit(500)
    : { data: [] };

  const initialMessages = [...(rawMessages ?? [])].reverse();

  return (
    <ConversasClient
      orgSlug={orgSlug}
      initialConversations={conversations ?? []}
      initialMessages={initialMessages}
      agents={agents ?? []}
      initialContacts={contacts ?? []}
    />
  );
}
