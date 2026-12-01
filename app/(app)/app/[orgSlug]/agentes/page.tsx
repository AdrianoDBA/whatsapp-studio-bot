import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { listAgents } from "@/lib/agents/queries";
import { getToolCatalog } from "@/lib/agents/tools";
import { hasAnyAiCredential } from "@/lib/ai";
import { getModel } from "@/lib/ai/catalog";
import { requireOrgMember } from "@/lib/auth/guards";
import { createClient } from "@/lib/supabase/server";
import { listInstanceTeams } from "@/lib/whatsapp/queries";
import { AgentesClient } from "./agentes-client";

type Props = { params: Promise<{ orgSlug: string }> };

export const metadata = { title: "Agentes" };

export default async function AgentsPage({ params }: Props) {
  const { orgSlug } = await params;
  const { org, role } = await requireOrgMember({ orgSlug });

  const podeAdministrar = role === "owner" || role === "admin";
  const supabase = await createClient();
  const [agents, temChave, { data: instances }, teams] = await Promise.all([
    listAgents(org.id),
    hasAnyAiCredential(org.id, supabase),
    supabase
      .from("whatsapp_instances")
      .select("id, instance_name, phone_number, status, agent_id")
      .eq("organization_id", org.id)
      .order("created_at", { ascending: true }),
    listInstanceTeams(org.id),
  ]);

  const instanceList = instances ?? [];
  const instanceMap = new Map(instanceList.map((i) => [i.id, i]));

  const cardItems = agents.map((agent) => {
    const ficha = getModel(agent.model);
    const seenInstIds = new Set<string>();
    const linked: Array<{
      id: string;
      label: string;
      phoneNumber: string | null;
      status: string;
      role: "entry" | "specialist";
    }> = [];

    for (const member of teams) {
      if (member.agentId !== agent.id) continue;
      const inst = instanceMap.get(member.instanceId);
      if (!inst) continue;
      seenInstIds.add(inst.id);
      linked.push({
        id: inst.id,
        label: inst.instance_name || "WhatsApp",
        phoneNumber: inst.phone_number,
        status: inst.status,
        role: member.role,
      });
    }

    for (const inst of instanceList) {
      if (inst.agent_id === agent.id && !seenInstIds.has(inst.id)) {
        linked.push({
          id: inst.id,
          label: inst.instance_name || "WhatsApp",
          phoneNumber: inst.phone_number,
          status: inst.status,
          role: "entry",
        });
      }
    }

    return {
      ...agent,
      modelLabel: ficha?.freeTier ? `${ficha.label} (Grátis)` : (ficha?.label ?? agent.model),
      isFreeModel: Boolean(ficha?.freeTier),
      linkedNumbers: linked,
    };
  });

  const instanceOptions = instanceList.map((inst) => ({
    id: inst.id,
    label: inst.instance_name || "WhatsApp Principal",
    phoneNumber: inst.phone_number,
  }));

  return (
    <div className="space-y-6">
      {!temChave && (
        <Card className="border-amber-500/40 bg-amber-500/5">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
            <p className="text-xs sm:text-sm">
              Nenhuma chave de IA cadastrada ainda — cadastre sua chave gratuita do Google Gemini
              para os agentes responderem.
            </p>
            {podeAdministrar && (
              <Button
                render={<Link href={`/app/${orgSlug}/settings/integracoes`} />}
                nativeButton={false}
                size="sm"
                variant="outline"
              >
                Cadastrar chave
              </Button>
            )}
          </CardContent>
        </Card>
      )}

      <AgentesClient
        orgSlug={orgSlug}
        agents={cardItems}
        instances={instanceOptions}
        toolCatalog={getToolCatalog()}
        podeAdministrar={podeAdministrar}
      />
    </div>
  );
}
