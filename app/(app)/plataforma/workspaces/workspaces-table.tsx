"use client";

import Link from "next/link";
import { ArrowUpRightIcon, BotIcon, BookOpenIcon, CalendarIcon, SmartphoneIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { formatTetoUsd } from "@/lib/limits/money";
import type { Database } from "@/types/supabase";

type WorkspaceRow = Database["public"]["Functions"]["get_platform_workspaces_overview"]["Returns"][number];

export function WorkspacesTable({ workspaces }: { workspaces: WorkspaceRow[] }) {
  if (workspaces.length === 0) {
    return (
      <Card>
        <CardContent className="py-12 text-center text-sm text-muted-foreground">
          Nenhum workspace cadastrado ainda.
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-border/60 bg-muted/30 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
            <tr>
              <th className="p-4">Empresa / Slug</th>
              <th className="p-4">WhatsApp</th>
              <th className="p-4">Bot &amp; Modelo IA</th>
              <th className="p-4">RAG / Agenda</th>
              <th className="p-4">Uso no Mês</th>
              <th className="p-4 text-right">Acesso</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/50">
            {workspaces.map((ws) => (
              <tr key={ws.organization_id} className="hover:bg-muted/20">
                <td className="p-4">
                  <p className="font-semibold text-sm text-foreground">{ws.name}</p>
                  <p className="font-mono text-[11px] text-muted-foreground">
                    /{ws.slug} · {ws.member_count} membro(s)
                  </p>
                </td>

                <td className="p-4">
                  <div className="flex items-center gap-1.5">
                    <SmartphoneIcon className="h-3.5 w-3.5 text-muted-foreground" />
                    <Badge
                      variant="outline"
                      className={
                        ws.whatsapp_status === "connected"
                          ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-600"
                          : "border-border/60 text-muted-foreground"
                      }
                    >
                      {ws.whatsapp_status === "connected" ? "Conectado" : "Desconectado"}
                    </Badge>
                  </div>
                  {ws.whatsapp_phone && (
                    <p className="mt-1 font-mono text-[11px] text-muted-foreground">
                      +{ws.whatsapp_phone}
                    </p>
                  )}
                </td>

                <td className="p-4 space-y-1">
                  <div className="flex items-center gap-1.5">
                    <BotIcon className="h-3.5 w-3.5 text-primary" />
                    <Badge
                      variant="outline"
                      className={
                        ws.bot_enabled
                          ? "border-emerald-500/40 text-emerald-600"
                          : "border-amber-500/40 text-amber-500"
                      }
                    >
                      {ws.bot_enabled ? "Bot Ativo" : "Bot Pausado"}
                    </Badge>
                  </div>
                  <p className="font-mono text-[11px] text-muted-foreground">
                    {ws.active_model || "Sem agente"}
                  </p>
                </td>

                <td className="p-4 space-y-1 text-muted-foreground">
                  <p className="flex items-center gap-1.5">
                    <BookOpenIcon className="h-3 w-3" /> {ws.docs_count} doc(s) pronto(s)
                  </p>
                  <p className="flex items-center gap-1.5">
                    <CalendarIcon className="h-3 w-3" /> {ws.appointments_count} reserva(s)
                  </p>
                </td>

                <td className="p-4 font-mono">
                  <p className="text-foreground font-medium">{ws.month_runs} execuções</p>
                  <p className="text-[11px] text-muted-foreground">
                    {formatTetoUsd(Number(ws.month_spent_micros ?? 0))}
                  </p>
                </td>

                <td className="p-4 text-right">
                  <Button
                    render={<Link href={`/app/${ws.slug}/dashboard`} />}
                    nativeButton={false}
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs gap-1"
                  >
                    Abrir
                    <ArrowUpRightIcon className="h-3 w-3" />
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
