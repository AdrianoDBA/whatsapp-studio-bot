"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { CheckCircle2Icon, SparklesIcon, AlertTriangleIcon, CpuIcon } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { listModels } from "@/lib/ai/catalog";
import type { AiProviderName, ModelCatalogEntry } from "@/lib/ai/types";
import { alterarModeloAgenteAction } from "@/lib/agents/model-actions";
import { formatPricePerMTok, formatTokens } from "@/lib/format";

type Props = {
  orgSlug: string;
  agentId: string;
  currentModelId: string;
  configuredProviders: AiProviderName[];
  podeEditar: boolean;
};

const PROVIDER_LABELS: Record<AiProviderName, string> = {
  google: "Google (Gemini)",
  openrouter: "OpenRouter",
  openai: "OpenAI (ChatGPT)",
  anthropic: "Anthropic (Claude)",
};

export function ModelSelector({
  orgSlug,
  agentId,
  currentModelId,
  configuredProviders,
  podeEditar,
}: Props) {
  const models = listModels();
  const [selectedId, setSelectedId] = useState(currentModelId);
  const [activeModelId, setActiveModelId] = useState(currentModelId);
  const [filterProvider, setFilterProvider] = useState<AiProviderName | "all">("all");
  const [isPending, startTransition] = useTransition();

  const configuredSet = new Set(configuredProviders);
  const selectedEntry: ModelCatalogEntry | undefined = models.find((m) => m.id === selectedId);
  const hasKeyForSelected = selectedEntry ? configuredSet.has(selectedEntry.provider) : false;

  const filteredModels =
    filterProvider === "all" ? models : models.filter((m) => m.provider === filterProvider);

  function handleSave() {
    if (!podeEditar) return;
    startTransition(async () => {
      const res = await alterarModeloAgenteAction({
        orgSlug,
        agentId,
        modelId: selectedId,
      });

      if (!res.ok) {
        toast.error(res.error || "Erro ao atualizar modelo.");
        return;
      }

      setActiveModelId(selectedId);
      toast.success(`Modelo atualizado para ${res.data?.label}!`);
    });
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            variant={filterProvider === "all" ? "default" : "outline"}
            onClick={() => setFilterProvider("all")}
            className="h-7 text-xs"
          >
            Todos ({models.length})
          </Button>
          {(Object.keys(PROVIDER_LABELS) as AiProviderName[]).map((p) => {
            const temChave = configuredSet.has(p);
            return (
              <Button
                key={p}
                type="button"
                size="sm"
                variant={filterProvider === p ? "default" : "outline"}
                onClick={() => setFilterProvider(p)}
                className="h-7 text-xs gap-1.5"
              >
                <span>{PROVIDER_LABELS[p]}</span>
                {temChave && (
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" title="Chave ativa" />
                )}
              </Button>
            );
          })}
        </div>

        {podeEditar && selectedId !== activeModelId && (
          <Button
            type="button"
            size="sm"
            onClick={handleSave}
            disabled={isPending}
            className="gap-1.5"
          >
            <CpuIcon className="h-3.5 w-3.5" />
            {isPending ? "Atualizando..." : "Aplicar Modelo Selecionado"}
          </Button>
        )}
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {filteredModels.map((m) => {
          const isSelected = m.id === selectedId;
          const isCurrent = m.id === activeModelId;
          const temChave = configuredSet.has(m.provider);

          return (
            <button
              key={m.id}
              type="button"
              disabled={!podeEditar || isPending}
              onClick={() => setSelectedId(m.id)}
              className={`flex flex-col justify-between gap-2 rounded-lg border p-3 text-left transition-all ${
                isSelected
                  ? "border-primary bg-primary/5 ring-1 ring-primary"
                  : "border-border/70 bg-muted/10 hover:border-border hover:bg-muted/20"
              } ${!podeEditar ? "cursor-default opacity-80" : "cursor-pointer"}`}
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="font-medium text-xs text-foreground">{m.label}</span>
                  <div className="flex items-center gap-1">
                    {m.freeTier && (
                      <Badge
                        variant="outline"
                        className="border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-[10px]"
                      >
                        <SparklesIcon className="mr-1 h-2.5 w-2.5" />
                        Grátis
                      </Badge>
                    )}
                    {isCurrent && (
                      <Badge variant="secondary" className="text-[10px]">
                        <CheckCircle2Icon className="mr-1 h-2.5 w-2.5 text-primary" />
                        Em uso
                      </Badge>
                    )}
                  </div>
                </div>
                <p className="text-[11px] text-muted-foreground leading-snug">{m.description}</p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/40 pt-2 font-mono text-[10px] text-muted-foreground">
                <span>
                  {m.freeTier
                    ? "Cota gratuita (Google AI Studio)"
                    : `In ${formatPricePerMTok(m.inputMicrosPerMillion)} · Out ${formatPricePerMTok(m.outputMicrosPerMillion)}`}
                </span>
                <span className={temChave ? "text-emerald-600 dark:text-emerald-400" : "text-amber-500"}>
                  {temChave ? "Chave ativa" : "Sem chave"} · {formatTokens(m.contextWindow)}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {!hasKeyForSelected && selectedEntry && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-xs">
          <div className="flex items-center gap-2 text-muted-foreground">
            <AlertTriangleIcon className="h-4 w-4 shrink-0 text-amber-500" />
            <span>
              Este workspace ainda não tem chave configurada para{" "}
              <strong>{PROVIDER_LABELS[selectedEntry.provider]}</strong>.
            </span>
          </div>
          <Button
            render={<Link href={`/app/${orgSlug}/settings/integracoes`} />}
            nativeButton={false}
            size="sm"
            variant="outline"
            className="h-7 text-xs"
          >
            Cadastrar Chave
          </Button>
        </div>
      )}
    </div>
  );
}
