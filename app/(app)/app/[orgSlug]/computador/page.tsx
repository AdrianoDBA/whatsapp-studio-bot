import type { Metadata } from "next";
import { listAgents } from "@/lib/agents/queries";
import { requireOrgRole } from "@/lib/auth/guards";
import {
  isLocalAgentKillSwitchActive,
  listLocalTaskRecipes,
  listRecentLocalTaskRuns,
} from "@/lib/computer/executor";
import {
  isRemoteWhatsAppCommandsEnabled,
  listarAprovacoesRecentes,
} from "@/lib/computer/mac-commands";
import { getWorkspaceRoot, listAvailableScriptsInSandbox } from "@/lib/computer/sandbox";
import { listWhatsAppChannels } from "@/lib/whatsapp/channels";
import { ComputadorClient } from "./computador-client";

export const metadata: Metadata = {
  title: "Computador (Mac) | AtendeAI",
  description:
    "Gerencie receitas seguras, scripts Python/Node, agentes operacionais e envios para janelas do WhatsApp.",
};

type Props = {
  params: Promise<{ orgSlug: string }>;
};

export default async function ComputadorPage({ params }: Props) {
  const { orgSlug } = await params;
  const { org, role } = await requireOrgRole({ orgSlug, roles: ["owner", "admin"] });

  const workspaceRoot = getWorkspaceRoot();
  const [recipes, runs, scripts, channels, agents, remoteWhatsappEnabled, recentApprovals] =
    await Promise.all([
      listLocalTaskRecipes(org.id),
      listRecentLocalTaskRuns(org.id, 40),
      listAvailableScriptsInSandbox(workspaceRoot),
      listWhatsAppChannels(org.id),
      listAgents(org.id),
      isRemoteWhatsAppCommandsEnabled(org.id),
      listarAprovacoesRecentes(org.id, 30),
    ]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-semibold text-2xl tracking-tight">
          Computador (Mac) &amp; Tarefas Locais
        </h1>
        <p className="text-muted-foreground text-sm">
          Execute diagnósticos do Mac, Docker, scripts Python de Dados/IA, leituras IoT e backups
          com segurança por allowlist e envie os resultados em janelas separadas no WhatsApp.
        </p>
      </div>

      <ComputadorClient
        orgSlug={orgSlug}
        workspaceRoot={workspaceRoot}
        killSwitchActive={isLocalAgentKillSwitchActive()}
        initialRemoteWhatsappEnabled={remoteWhatsappEnabled}
        canExecuteReal={role === "owner"}
        initialRecipes={recipes}
        initialRuns={runs}
        initialScripts={scripts}
        initialApprovals={recentApprovals}
        channels={channels.map((c) => ({ code: c.code, name: c.name }))}
        commandChannels={channels
          .filter((c) => c.allow_inbound_commands && c.is_active)
          .map((c) => ({
            code: c.code,
            name: c.name,
            commandLevel: c.command_level,
            requireSoloGroup: c.require_solo_group,
            defaultAgentName: c.default_agent_name ?? null,
          }))}
        existingAgents={agents.map((a) => ({
          id: a.id,
          name: a.name,
          slug: a.slug,
          presetId:
            typeof a.config === "object" && a.config && "presetId" in a.config
              ? String((a.config as { presetId?: unknown }).presetId ?? "")
              : "",
        }))}
      />
    </div>
  );
}
