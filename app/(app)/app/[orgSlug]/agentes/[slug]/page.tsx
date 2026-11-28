import { ArrowLeftIcon, MessageSquareIcon, PlayIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { getAgentBySlug } from "@/lib/agents/queries";
import { getToolCatalog } from "@/lib/agents/tools";
import type { AgentStatus } from "@/lib/agents/types";
import { listConfiguredAiProviders } from "@/lib/ai";
import { getModel } from "@/lib/ai/catalog";
import { requireOrgMember } from "@/lib/auth/guards";
import { getProviderInfo } from "@/lib/secrets/providers";
import { createClient } from "@/lib/supabase/server";
import { AgentPanelTabs } from "./agent-panel-tabs";

type Props = { params: Promise<{ orgSlug: string; slug: string }> };

export const metadata = { title: "Configurar Agente" };

const statusLabel: Record<AgentStatus, string> = {
  draft: "Pausado",
  active: "Ativo",
  archived: "Arquivado",
};

export default async function AgentEditorPage({ params }: Props) {
  const { orgSlug, slug } = await params;
  const { org, role } = await requireOrgMember({ orgSlug });

  const agent = await getAgentBySlug(org.id, slug);
  if (!agent) notFound();

  const ficha = getModel(agent.model);
  const provedor = ficha ? getProviderInfo(ficha.provider) : null;

  const supabase = await createClient();
  const [comChave, { data: serviceItems }] = await Promise.all([
    listConfiguredAiProviders(org.id, supabase),
    supabase
      .from("service_items")
      .select("*")
      .eq("organization_id", org.id)
      .order("is_addon", { ascending: true })
      .order("name", { ascending: true }),
  ]);

  const podeEditar = role === "owner" || role === "admin";

  return (
    <div className="max-w-5xl space-y-6 pb-12">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <Button
            render={<Link href={`/app/${orgSlug}/agentes`} />}
            nativeButton={false}
            variant="ghost"
            size="sm"
            className="-ml-2 gap-1.5 text-muted-foreground"
          >
            <ArrowLeftIcon className="h-3.5 w-3.5" />
            Voltar para Agentes
          </Button>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-semibold text-2xl tracking-tight">{agent.name}</h1>
            <Badge
              variant="outline"
              className={
                agent.status === "active"
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                  : "text-muted-foreground"
              }
            >
              {statusLabel[agent.status]}
            </Badge>
          </div>
          {agent.description && (
            <p className="text-muted-foreground text-sm">{agent.description}</p>
          )}
        </div>

        <div className="flex items-center gap-2">
          <Button
            render={<Link href={`/app/${orgSlug}/agentes/${agent.slug}/conversar`} />}
            nativeButton={false}
            size="sm"
            className="gap-1.5"
          >
            <MessageSquareIcon className="h-3.5 w-3.5" />
            Conversar
          </Button>
          <Button
            render={<Link href={`/app/${orgSlug}/agentes/${agent.slug}/testar`} />}
            nativeButton={false}
            variant="outline"
            size="sm"
            className="gap-1.5"
          >
            <PlayIcon className="h-3.5 w-3.5" />
            Testar
          </Button>
        </div>
      </div>

      <AgentPanelTabs
        orgSlug={orgSlug}
        orgName={org.name}
        agent={agent}
        serviceItems={serviceItems ?? []}
        toolCatalog={getToolCatalog()}
        configuredProviders={comChave}
        modelLabel={ficha ? ficha.label : agent.model}
        providerLabel={provedor?.label ?? null}
        podeEditar={podeEditar}
      />
    </div>
  );
}
