import type { Metadata } from "next";
import { listAgents } from "@/lib/agents/queries";
import { requireOrgMember } from "@/lib/auth/guards";
import { listRecentChannelDeliveries, listWhatsAppChannels } from "@/lib/whatsapp/channels";
import { listInstanceTeams, listWhatsAppInstances } from "@/lib/whatsapp/queries";
import { WhatsAppClient } from "./whatsapp-client";

export const metadata: Metadata = {
  title: "WhatsApp & Números | AtendeAI",
  description:
    "Conecte um ou vários números de WhatsApp e gerencie a equipe de agentes de cada número",
};

type Props = {
  params: Promise<{ orgSlug: string }>;
};

export default async function WhatsAppPage({ params }: Props) {
  const { orgSlug } = await params;
  const { org, role } = await requireOrgMember({ orgSlug });
  const [instances, agents, teams, channels, deliveries] = await Promise.all([
    listWhatsAppInstances(org.id),
    listAgents(org.id),
    listInstanceTeams(org.id),
    listWhatsAppChannels(org.id),
    listRecentChannelDeliveries(org.id, 30),
  ]);

  const agentOptions = agents
    .filter((a) => a.status === "active")
    .map((a) => ({
      id: a.id,
      name: a.name,
      slug: a.slug,
      description: a.description,
      routingHint: a.routing_hint,
    }));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-semibold text-2xl tracking-tight">WhatsApp &amp; Números</h1>
        <p className="text-muted-foreground text-sm">
          Conecte seus números e organize qual agente faz a Recepção e quais Especialistas atendem
          na equipe de cada número.
        </p>
      </div>

      <WhatsAppClient
        orgSlug={orgSlug}
        initialInstances={instances}
        initialTeams={teams}
        initialChannels={channels}
        initialDeliveries={deliveries}
        agents={agentOptions}
        canManage={role === "owner" || role === "admin"}
      />
    </div>
  );
}
