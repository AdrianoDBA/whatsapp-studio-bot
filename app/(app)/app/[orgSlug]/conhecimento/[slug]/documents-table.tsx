"use client";

import { FileTextIcon } from "lucide-react";
import { DataTable } from "@/components/app/data-table";
import { EmptyState } from "@/components/app/empty-state";
import type { DocumentListItem } from "@/lib/knowledge/types";
import { getDocumentColumns } from "./document-columns";
import type { KnowledgeAgentOption } from "./upload-form";

export function DocumentsTable({
  orgSlug,
  baseSlug,
  documentos,
  podeAdministrar,
  agents = [],
}: {
  orgSlug: string;
  baseSlug: string;
  documentos: DocumentListItem[];
  podeAdministrar: boolean;
  agents?: KnowledgeAgentOption[];
}) {
  return (
    <DataTable
      columns={getDocumentColumns(orgSlug, baseSlug, podeAdministrar, agents)}
      data={documentos}
      searchColumn="title"
      searchPlaceholder="Buscar por título..."
      empty={
        <EmptyState
          icon={FileTextIcon}
          title="Nenhum documento nesta base"
          description={
            podeAdministrar
              ? "Envie um arquivo ou cole um texto aqui em cima. Enquanto a base estiver vazia, o agente não tem o que consultar."
              : "Peça pra quem administra este workspace subir os documentos desta base."
          }
        />
      }
    />
  );
}
