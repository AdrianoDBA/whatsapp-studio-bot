import {
  BookOpenIcon,
  BotIcon,
  CalendarIcon,
  CheckCircle2Icon,
  ClipboardListIcon,
  MessageSquareIcon,
  PlusIcon,
  SmartphoneIcon,
  SparklesIcon,
} from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { isPlatformAdmin, requireOrgMember } from "@/lib/auth/guards";
import { temPendencia } from "@/lib/dashboard/passos";
import { getDadosDoInicio } from "@/lib/dashboard/queries";
import { createClient } from "@/lib/supabase/server";
import { listWhatsAppInstances } from "@/lib/whatsapp/queries";
import { KpiCard } from "./kpi-card";
import { ProximosPassos } from "./proximos-passos";
import { UltimasExecucoes } from "./ultimas-execucoes";

type Props = { params: Promise<{ orgSlug: string }> };

export const metadata = { title: "Início" };

export default async function DashboardPage({ params }: Props) {
  const { orgSlug } = await params;
  const { user, org, role } = await requireOrgMember({ orgSlug });
  const administra = role === "owner" || role === "admin";
  const ehDonoDaPlataforma = await isPlatformAdmin(user.id);

  const supabase = await createClient();
  const [
    { data: profile },
    dados,
    instances,
    { data: dailyRequests },
    { count: totalConversations },
    { count: pendingHandoffs },
    { data: upcomingAppointments },
    { data: recentRecords },
  ] = await Promise.all([
    supabase.from("profiles").select("full_name").eq("id", user.id).maybeSingle(),
    getDadosDoInicio({ orgId: org.id, orgSlug, administra, ehDonoDaPlataforma }),
    listWhatsAppInstances(org.id, { skipGatewaySync: true }),
    supabase.rpc("get_daily_ai_requests", { _organization_id: org.id }),
    supabase
      .from("whatsapp_conversations")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", org.id),
    supabase
      .from("whatsapp_conversations")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", org.id)
      .eq("handoff_status", "requested"),
    supabase
      .from("appointments")
      .select("id, client_name, service_name, scheduled_date, scheduled_time, category, status")
      .eq("organization_id", org.id)
      .in("status", ["confirmed", "pending"])
      .order("scheduled_date", { ascending: true })
      .order("scheduled_time", { ascending: true })
      .limit(4),
    supabase
      .from("agent_records")
      .select("id, title, record_type, contact_name, status, created_at")
      .eq("organization_id", org.id)
      .order("created_at", { ascending: false })
      .limit(4),
  ]);

  const displayName = profile?.full_name ?? user.email ?? "";
  const base = `/app/${orgSlug}`;
  const connectedCount = instances.filter((i) => i.status === "connected").length;
  const primaryConnected = connectedCount > 0;
  const botEnabled = instances.some((i) => i.bot_enabled);
  const appointmentsCount = upcomingAppointments?.length ?? 0;
  const recordsCount = recentRecords?.length ?? 0;

  return (
    <div className="space-y-6">
      {/* Cabeçalho direto + Status em linha */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-semibold text-2xl tracking-tight">Olá, {displayName}</h1>
            <Badge
              variant="outline"
              className={
                primaryConnected
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 gap-1"
                  : "border-amber-500/40 bg-amber-500/10 text-amber-600 gap-1"
              }
            >
              <SmartphoneIcon className="h-3 w-3" />
              {primaryConnected
                ? `${connectedCount} WhatsApp conectado${connectedCount > 1 ? "s" : ""}`
                : "WhatsApp desconectado"}
            </Badge>
            <Badge variant="outline" className="text-muted-foreground">
              {botEnabled ? "IA Ligada" : "IA Pausada"}
            </Badge>
          </div>
          <p className="text-muted-foreground text-sm">
            Resumo operacional de <strong className="text-foreground">{org.name}</strong>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!primaryConnected ? (
            <Button
              render={<Link href={`${base}/whatsapp`} />}
              nativeButton={false}
              size="sm"
              className="gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white"
            >
              <SmartphoneIcon className="h-4 w-4" />
              Conectar WhatsApp
            </Button>
          ) : (
            <Button
              render={<Link href={`${base}/conversas`} />}
              nativeButton={false}
              size="sm"
              className="gap-1.5"
            >
              <MessageSquareIcon className="h-4 w-4" />
              Abrir Conversas
            </Button>
          )}
        </div>
      </div>

      {/* Atalhos Rápidos */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <Button
          render={<Link href={`${base}/conversas`} />}
          nativeButton={false}
          variant="outline"
          className="h-auto justify-start gap-2.5 p-3 text-left"
        >
          <MessageSquareIcon className="h-4 w-4 text-primary shrink-0" />
          <div className="min-w-0">
            <p className="font-medium text-xs truncate">Conversas</p>
            <p className="text-[11px] text-muted-foreground truncate">Atender e transferir</p>
          </div>
        </Button>

        <Button
          render={<Link href={`${base}/agenda`} />}
          nativeButton={false}
          variant="outline"
          className="h-auto justify-start gap-2.5 p-3 text-left"
        >
          <CalendarIcon className="h-4 w-4 text-emerald-500 shrink-0" />
          <div className="min-w-0">
            <p className="font-medium text-xs truncate">Agenda &amp; Fichas</p>
            <p className="text-[11px] text-muted-foreground truncate">Horários e registros</p>
          </div>
        </Button>

        <Button
          render={<Link href={`${base}/agentes`} />}
          nativeButton={false}
          variant="outline"
          className="h-auto justify-start gap-2.5 p-3 text-left"
        >
          <PlusIcon className="h-4 w-4 text-sky-500 shrink-0" />
          <div className="min-w-0">
            <p className="font-medium text-xs truncate">Equipe de Agentes</p>
            <p className="text-[11px] text-muted-foreground truncate">Criar ou configurar</p>
          </div>
        </Button>

        <Button
          render={<Link href={`${base}/conhecimento`} />}
          nativeButton={false}
          variant="outline"
          className="h-auto justify-start gap-2.5 p-3 text-left"
        >
          <BookOpenIcon className="h-4 w-4 text-amber-500 shrink-0" />
          <div className="min-w-0">
            <p className="font-medium text-xs truncate">Conhecimento</p>
            <p className="text-[11px] text-muted-foreground truncate">
              {dados.trechosIndexados} trechos locais
            </p>
          </div>
        </Button>
      </div>

      {/* O que falta configurar — aparece só se houver pendência */}
      {temPendencia(dados.passos) && <ProximosPassos passos={dados.passos} />}

      {/* 4 Indicadores Principais em Uma Única Linha */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <KpiCard
          label="conversas & transbordo"
          value={(totalConversations ?? 0).toLocaleString("pt-BR")}
          rodape={
            (pendingHandoffs ?? 0) > 0
              ? `${pendingHandoffs} aguardando atendente`
              : "nenhum transbordo pendente"
          }
          tom={(pendingHandoffs ?? 0) > 0 ? "alerta" : "normal"}
          icon={MessageSquareIcon}
          href={`${base}/conversas`}
        />

        <KpiCard
          label="agenda & registros"
          value={(appointmentsCount + recordsCount).toLocaleString("pt-BR")}
          rodape={`${appointmentsCount} compromissos · ${recordsCount} fichas recentes`}
          icon={CalendarIcon}
          href={`${base}/agenda`}
        />

        <KpiCard
          label="equipe de agentes"
          value={dados.agentesAtivos.toLocaleString("pt-BR")}
          rodape={`${dados.agentesTotal} no total · ${connectedCount} WhatsApp ativo`}
          icon={BotIcon}
          href={`${base}/agentes`}
        />

        <KpiCard
          label="cota gratuita hoje"
          value={`${(dailyRequests ?? 0).toLocaleString("pt-BR")} / 1.500`}
          rodape="requisições Gemini gratuitas hoje"
          icon={SparklesIcon}
          href={administra ? `${base}/settings/limites` : null}
        />
      </div>

      {/* Painel Operacional em 2 Colunas */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Coluna 1: Agenda & Registros */}
        <Card className="overflow-hidden">
          <CardHeader className="flex flex-row items-center justify-between border-b border-border/60 bg-muted/20 py-3">
            <CardTitle className="flex items-center gap-2 font-medium text-sm">
              <ClipboardListIcon className="h-4 w-4 text-primary" />
              Próximos Compromissos &amp; Registros
            </CardTitle>
            <Button
              render={<Link href={`${base}/agenda`} />}
              nativeButton={false}
              variant="ghost"
              size="sm"
              className="text-muted-foreground text-xs"
            >
              Abrir central
            </Button>
          </CardHeader>
          <CardContent className="p-0 divide-y divide-border/50">
            {appointmentsCount === 0 && recordsCount === 0 ? (
              <div className="py-10 text-center space-y-1">
                <CheckCircle2Icon className="h-7 w-7 text-muted-foreground/40 mx-auto" />
                <p className="text-xs text-muted-foreground">
                  Nenhum compromisso ou ficha pendente ainda.
                </p>
              </div>
            ) : (
              <>
                {(upcomingAppointments ?? []).map((ap) => (
                  <div
                    key={ap.id}
                    className="flex items-center justify-between gap-3 px-4 py-3 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-medium truncate">{ap.client_name}</p>
                      <p className="text-muted-foreground truncate">{ap.service_name}</p>
                    </div>
                    <Badge variant="outline" className="font-mono text-[11px] shrink-0">
                      {ap.scheduled_date} · {ap.scheduled_time.slice(0, 5)}
                    </Badge>
                  </div>
                ))}
                {(recentRecords ?? []).map((rec) => (
                  <div
                    key={rec.id}
                    className="flex items-center justify-between gap-3 px-4 py-3 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-medium truncate">{rec.title}</p>
                      <p className="text-muted-foreground truncate">
                        {rec.contact_name || "Registro de agente"}
                      </p>
                    </div>
                    <Badge variant="secondary" className="text-[10px] shrink-0">
                      {rec.record_type}
                    </Badge>
                  </div>
                ))}
              </>
            )}
          </CardContent>
        </Card>

        {/* Coluna 2: Últimas Atividades */}
        <Card className="overflow-hidden">
          <CardHeader className="flex flex-row items-center justify-between border-b border-border/60 bg-muted/20 py-3">
            <CardTitle className="font-medium text-sm">Últimas Execuções da IA</CardTitle>
            <Button
              render={<Link href={`${base}/execucoes`} />}
              nativeButton={false}
              variant="ghost"
              size="sm"
              className="text-muted-foreground text-xs"
            >
              Ver todas
            </Button>
          </CardHeader>
          <CardContent className="p-0">
            <UltimasExecucoes runs={dados.ultimasExecucoes} orgSlug={orgSlug} />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
