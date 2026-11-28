"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ActivityIcon,
  BotIcon,
  CpuIcon,
  DatabaseIcon,
  RefreshCwIcon,
  SmartphoneIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

type HealthResponse = {
  ok: boolean;
  checks: {
    database: { ok: boolean; pgvector: boolean };
    gateway: { ok: boolean };
    worker: { ok: boolean };
    localRag: { ok: boolean; warmed: boolean; model: string };
    aiProvider: { ok: boolean };
  };
};

export function SystemHealthCard({ orgSlug }: { orgSlug: string }) {
  const [data, setData] = useState<HealthResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const loadHealth = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/health/system?orgSlug=${encodeURIComponent(orgSlug)}`, {
        cache: "no-store",
      });
      if (res.ok) {
        const json = (await res.json()) as HealthResponse;
        setData(json);
      }
    } catch {
      // ignore network error
    } finally {
      setLoading(false);
    }
  }, [orgSlug]);

  useEffect(() => {
    void loadHealth();
  }, [loadHealth]);

  const items = data
    ? [
        {
          label: "Banco + pgvector",
          ok: data.checks.database.ok && data.checks.database.pgvector,
          detail: data.checks.database.ok ? "Ativo" : "Offline",
          icon: DatabaseIcon,
        },
        {
          label: "Gateway WhatsApp",
          ok: data.checks.gateway.ok,
          detail: data.checks.gateway.ok ? "Porta 5006 OK" : "Desligado",
          icon: SmartphoneIcon,
        },
        {
          label: "Worker Automações",
          ok: data.checks.worker.ok,
          detail: data.checks.worker.ok ? "Rodando" : "Parado",
          icon: ActivityIcon,
        },
        {
          label: "RAG Local (PC)",
          ok: data.checks.localRag.ok,
          detail: data.checks.localRag.warmed ? "Pronto (cache local)" : "Sob demanda (Grátis)",
          icon: CpuIcon,
        },
        {
          label: "Gemini / IA",
          ok: data.checks.aiProvider.ok,
          detail: data.checks.aiProvider.ok ? "Chave ativa" : "Falta chave",
          icon: BotIcon,
        },
      ]
    : [];

  return (
    <Card className="border-border/70">
      <CardHeader className="flex flex-row items-center justify-between border-b border-border/60 bg-muted/15 py-2.5 px-4">
        <div className="flex items-center gap-2">
          <span
            className={`h-2 w-2 rounded-full ${
              data?.ok ? "bg-emerald-500 animate-pulse" : "bg-amber-500"
            }`}
          />
          <CardTitle className="label-mono text-[10px]">
            / saúde do sistema local (pc autônomo)
          </CardTitle>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={loadHealth}
          disabled={loading}
          className="h-7 px-2 text-xs gap-1"
        >
          <RefreshCwIcon className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
          Atualizar
        </Button>
      </CardHeader>
      <CardContent className="p-4">
        {!data ? (
          <p className="text-xs text-muted-foreground">Verificando serviços locais...</p>
        ) : (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
            {items.map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.label}
                  className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-card/50 px-3 py-2"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    <div className="min-w-0">
                      <p className="text-[11px] font-medium truncate">{item.label}</p>
                      <p className="text-[10px] text-muted-foreground truncate">{item.detail}</p>
                    </div>
                  </div>
                  <Badge
                    variant="outline"
                    className={`shrink-0 text-[9px] px-1.5 py-0 ${
                      item.ok
                        ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-600"
                        : "border-amber-500/40 bg-amber-500/10 text-amber-500"
                    }`}
                  >
                    {item.ok ? "OK" : "!"}
                  </Badge>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
