import { requirePlatformAdmin } from "@/lib/auth/guards";
import { createClient } from "@/lib/supabase/server";
import { WorkspacesTable } from "./workspaces-table";

export const metadata = { title: "Workspaces — Clientes" };

export default async function PlataformaWorkspacesPage() {
  await requirePlatformAdmin();
  const supabase = await createClient();

  const { data } = await supabase.rpc("get_platform_workspaces_overview");
  const workspaces = data ?? [];

  return (
    <div className="space-y-8">
      <div className="space-y-1.5">
        <span className="label-mono">/ plataforma / workspaces</span>
        <h1 className="font-semibold text-3xl tracking-tight">Visão Geral de Clientes</h1>
        <p className="text-muted-foreground text-sm">
          Acompanhe o status do WhatsApp, Bot IA, modelo ativo, base RAG, reservas e consumo de todos os workspaces.
        </p>
      </div>

      <WorkspacesTable workspaces={workspaces} />
    </div>
  );
}
