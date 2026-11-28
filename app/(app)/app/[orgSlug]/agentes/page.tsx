import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { listAgents } from "@/lib/agents/queries";
import { getToolCatalog } from "@/lib/agents/tools";
import { hasAnyAiCredential } from "@/lib/ai";
import { getModel } from "@/lib/ai/catalog";
import { requireOrgMember } from "@/lib/auth/guards";
import { createClient } from "@/lib/supabase/server";
import { AgentesClient } from "./agentes-client";

type Props = { params: Promise<{ orgSlug: string }> };

export const metadata = { title: "Agentes" };

export default async function AgentsPage({ params }: Props) {
  const { orgSlug } = await params;
  const { org, role } = await requireOrgMember({ orgSlug });

  const podeAdministrar = role === "owner" || role === "admin";
  const supabase = await createClient();
  const [agents, temChave, { data: instances }] = await Promise.all([
    listAgents(org.id),
    hasAnyAiCredential(org.id, supabase),
    supabase
      .from("whatsapp_instances")
      .select("id, instance_name, phone_number, status, agent_id")
      .eq("organization_id", org.id)
      .order("created_at", { ascending: true }),
  ]);

  const cardItems = agents.map((agent) => {
    const ficha = getModel(agent.model);
    const linked = (instances ?? [])
      .filter((inst) => inst.agent_id === agent.id)
      .map((inst) => ({
        id: inst.id,
        label: inst.instance_name || "WhatsApp",
        phoneNumber: inst.phone_number,
        status: inst.status,
      }));
    return {
      ...agent,
      modelLabel: ficha?.freeTier ? `${ficha.label} (Grátis)` : (ficha?.label ?? agent.model),
      isFreeModel: Boolean(ficha?.freeTier),
      linkedNumbers: linked,
    };
  });

  return (
    <div className="space-y-6">
      {!temChave && (
        <Card className="border-amber-500/40 bg-amber-500/5">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
            <p className="text-xs sm:text-sm">
              Nenhuma chave de IA cadastrada ainda — cadastre sua chave gratuita do Google Gemini para os agentes responderem.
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
        toolCatalog={getToolCatalog()}
        podeAdministrar={podeAdministrar}
      />
    </div>
  );
}
