"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { ArrowUpRightIcon, DownloadIcon, RefreshCwIcon, Trash2Icon, UsersIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatDateTime, formatUsdFromMicros } from "@/lib/format";
import {
  atualizarAgentesDocumentoAction,
  deleteDocumentAction,
  retryDocumentAction,
  signedDocumentUrlAction,
} from "@/lib/knowledge/actions";
import type { DocumentListItem, DocumentStatus } from "@/lib/knowledge/types";
import type { KnowledgeAgentOption } from "./upload-form";

const MINUTOS_ATE_CONSIDERAR_ABANDONADA = 10;

function leituraAbandonada(documento: DocumentListItem): boolean {
  const parado = Date.now() - new Date(documento.updatedAt).getTime();
  return parado > MINUTOS_ATE_CONSIDERAR_ABANDONADA * 60_000;
}

const SITUACAO_LABEL: Record<DocumentStatus, string> = {
  pending: "Na fila",
  processing: "Lendo...",
  ready: "Pronto",
  failed: "Falhou",
};

const SITUACAO_ESTILO: Record<DocumentStatus, string> = {
  pending: "border-border text-muted-foreground",
  processing: "border-border text-muted-foreground",
  ready: "border-primary/40 bg-primary/10 text-primary",
  failed: "border-destructive/40 bg-destructive/10 text-destructive",
};

const ORIGEM_LABEL: Record<DocumentListItem["sourceKind"], string> = {
  upload: "arquivo",
  text: "texto colado",
  url: "endereço",
};

export function getDocumentColumns(
  orgSlug: string,
  baseSlug: string,
  podeAdministrar: boolean,
  agents: KnowledgeAgentOption[] = [],
): ColumnDef<DocumentListItem>[] {
  const agentMap = new Map(agents.map((a) => [a.id, a.name]));

  const colunas: ColumnDef<DocumentListItem>[] = [
    {
      accessorKey: "title",
      header: "Documento",
      cell: ({ row }) => (
        <Link
          href={`/app/${orgSlug}/conhecimento/${baseSlug}/${row.original.id}`}
          className="group flex flex-col gap-0.5"
        >
          <span className="flex items-center gap-1.5 font-medium text-sm group-hover:text-primary">
            <span className="truncate">{row.original.title}</span>
            <ArrowUpRightIcon className="h-3 w-3 opacity-0 transition-opacity group-hover:opacity-60" />
          </span>
          <span className="text-muted-foreground text-xs">
            {ORIGEM_LABEL[row.original.sourceKind]}
            {row.original.byteSize
              ? ` · ${Math.max(1, Math.round(row.original.byteSize / 1024))} KB`
              : ""}
          </span>
        </Link>
      ),
    },
    {
      accessorKey: "status",
      header: "Situação",
      cell: ({ row }) => (
        <div className="flex max-w-xs flex-col gap-1">
          <Badge variant="outline" className={SITUACAO_ESTILO[row.original.status]}>
            {SITUACAO_LABEL[row.original.status]}
          </Badge>
          {row.original.errorMessage && (
            <span className="text-balance text-destructive text-xs">
              {row.original.errorMessage}
            </span>
          )}
        </div>
      ),
    },
    {
      id: "visibilidade",
      header: "Visível para",
      cell: ({ row }) => {
        const ids = row.original.allowedAgentIds;
        if (!ids || ids.length === 0) {
          return (
            <Badge variant="outline" className="font-normal text-[11px] text-muted-foreground">
              Todos os agentes
            </Badge>
          );
        }
        return (
          <div className="flex flex-wrap gap-1 max-w-[200px]">
            {ids.map((id) => (
              <Badge key={id} variant="secondary" className="font-normal text-[10px]">
                {agentMap.get(id) ?? "Agente"}
              </Badge>
            ))}
          </div>
        );
      },
    },
    {
      accessorKey: "chunkCount",
      header: "Trechos",
      cell: ({ row }) => (
        <span className="font-mono text-muted-foreground text-xs">
          {row.original.chunkCount === 0 ? "—" : row.original.chunkCount}
        </span>
      ),
    },
    {
      accessorKey: "embedCostMicros",
      header: "Custo da leitura",
      cell: ({ row }) => (
        <span className="font-mono text-muted-foreground text-xs">
          {formatUsdFromMicros(row.original.embedCostMicros)}
        </span>
      ),
    },
    {
      accessorKey: "createdAt",
      header: "Enviado",
      cell: ({ row }) => (
        <span className="font-mono text-muted-foreground text-xs">
          {formatDateTime(row.original.createdAt)}
        </span>
      ),
    },
  ];

  if (podeAdministrar) {
    colunas.push({
      id: "acoes",
      header: "",
      cell: ({ row }) => (
        <AcoesDoDocumento
          orgSlug={orgSlug}
          baseSlug={baseSlug}
          documento={row.original}
          agents={agents}
        />
      ),
    });
  }

  return colunas;
}

function AcoesDoDocumento({
  orgSlug,
  baseSlug,
  documento,
  agents,
}: {
  orgSlug: string;
  baseSlug: string;
  documento: DocumentListItem;
  agents: KnowledgeAgentOption[];
}) {
  const router = useRouter();
  const [ocupado, start] = useTransition();
  const [scopeOpen, setScopeOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>(documento.allowedAgentIds ?? []);

  function baixar() {
    start(async () => {
      const r = await signedDocumentUrlAction({ orgSlug, documentId: documento.id });
      if (!r.ok) {
        toast.error(r.error);
        return;
      }
      if (r.data?.url) window.open(r.data.url, "_blank", "noopener,noreferrer");
    });
  }

  function reler() {
    start(async () => {
      const r = await retryDocumentAction({ orgSlug, documentId: documento.id });
      router.refresh();
      if (!r.ok) {
        toast.error(r.error);
        return;
      }
      toast.success("Documento lido de novo.");
    });
  }

  function apagar() {
    if (
      !window.confirm(
        `Apagar "${documento.title}"? Os trechos indexados e o arquivo original somem junto. ` +
          "Não tem desfazer.",
      )
    ) {
      return;
    }
    start(async () => {
      const r = await deleteDocumentAction({ orgSlug, documentId: documento.id });
      if (!r.ok) {
        toast.error(r.error);
        return;
      }
      toast.success("Documento apagado.");
      router.refresh();
    });
  }

  function salvarEscopo() {
    start(async () => {
      const r = await atualizarAgentesDocumentoAction({
        orgSlug,
        baseSlug,
        documentId: documento.id,
        allowedAgentIds: selectedIds,
      });
      if (!r.ok) {
        toast.error(r.error);
        return;
      }
      toast.success("Visibilidade do documento atualizada!");
      setScopeOpen(false);
      router.refresh();
    });
  }

  return (
    <>
      <div className="flex justify-end gap-1">
        {agents.length > 1 && (
          <Button
            size="sm"
            variant="ghost"
            disabled={ocupado}
            onClick={() => {
              setSelectedIds(documento.allowedAgentIds ?? []);
              setScopeOpen(true);
            }}
            title="Definir quais agentes podem consultar este documento"
          >
            <UsersIcon className="h-3.5 w-3.5" />
          </Button>
        )}
        {documento.temArquivo && (
          <Button
            size="sm"
            variant="ghost"
            disabled={ocupado}
            onClick={baixar}
            title="Baixar o arquivo original"
          >
            <DownloadIcon className="h-3.5 w-3.5" />
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          disabled={ocupado || (documento.status === "processing" && !leituraAbandonada(documento))}
          onClick={reler}
          title={
            documento.status === "processing" && leituraAbandonada(documento)
              ? "Essa leitura travou. Clique pra tentar de novo."
              : "Ler de novo (apaga os trechos antigos)"
          }
        >
          <RefreshCwIcon className="h-3.5 w-3.5" />
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={ocupado}
          onClick={apagar}
          title="Apagar documento"
          className="text-destructive hover:text-destructive"
        >
          <Trash2Icon className="h-3.5 w-3.5" />
        </Button>
      </div>

      <Dialog open={scopeOpen} onOpenChange={setScopeOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Quem pode ler este documento?</DialogTitle>
            <DialogDescription className="truncate">{documento.title}</DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2 text-xs">
            <label className="flex items-center gap-2 rounded-md border p-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={selectedIds.length === 0}
                onChange={() => setSelectedIds([])}
                className="h-4 w-4 accent-primary"
              />
              <div>
                <p className="font-medium text-foreground">Todos os agentes (padrão)</p>
                <p className="text-[11px] text-muted-foreground">
                  Qualquer agente do workspace encontra este material nas buscas.
                </p>
              </div>
            </label>

            <div className="space-y-1.5">
              <p className="font-medium text-muted-foreground">Ou restrinja aos setores:</p>
              {agents.map((ag) => {
                const checked = selectedIds.includes(ag.id);
                return (
                  <label
                    key={ag.id}
                    className="flex items-center gap-2 rounded-md border border-border/70 p-2 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setSelectedIds((prev) =>
                          prev.includes(ag.id)
                            ? prev.filter((id) => id !== ag.id)
                            : [...prev, ag.id],
                        )
                      }
                      className="h-3.5 w-3.5 accent-primary"
                    />
                    <span className="font-medium text-foreground">{ag.name}</span>
                    <span className="font-mono text-[11px] text-muted-foreground">@{ag.slug}</span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setScopeOpen(false)}>
              Cancelar
            </Button>
            <Button type="button" size="sm" disabled={ocupado} onClick={salvarEscopo}>
              {ocupado ? "Salvando..." : "Salvar"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
