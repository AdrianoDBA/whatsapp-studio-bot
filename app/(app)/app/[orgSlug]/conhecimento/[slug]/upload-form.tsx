"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { FileUpIcon, TypeIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition } from "react";
import { FormProvider, useForm } from "react-hook-form";
import { toast } from "sonner";
import { TextField } from "@/components/forms/form-field";
import { TextareaField } from "@/components/forms/textarea-field";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { createTextDocumentAction, uploadDocumentAction } from "@/lib/knowledge/actions";
import { MAX_CHARS_POR_DOCUMENTO } from "@/lib/knowledge/chunk";
import { KNOWLEDGE_ACCEPT_ATTR, tamanhoMaximoLegivel } from "@/lib/knowledge/mime";
import {
  type CriarDocumentoDeTextoInput,
  criarDocumentoDeTextoSchema,
} from "@/lib/knowledge/schemas";

export type KnowledgeAgentOption = {
  id: string;
  name: string;
  slug: string;
};

function AgentScopeField({
  agents,
  selectedIds,
  onChange,
}: {
  agents: KnowledgeAgentOption[];
  selectedIds: string[];
  onChange: (ids: string[]) => void;
}) {
  if (agents.length <= 1) return null;

  const isRestricted = selectedIds.length > 0;

  function toggleAgent(agentId: string) {
    onChange(
      selectedIds.includes(agentId)
        ? selectedIds.filter((id) => id !== agentId)
        : [...selectedIds, agentId],
    );
  }

  return (
    <div className="space-y-2 rounded-lg border border-border/60 bg-muted/15 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-xs text-foreground">
          Quem pode consultar este documento?
        </span>
        <div className="flex items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => onChange([])}
            className={`rounded-md px-2 py-1 border transition-colors ${
              !isRestricted
                ? "border-primary bg-primary/10 text-primary font-medium"
                : "border-border/60 text-muted-foreground hover:text-foreground"
            }`}
          >
            Todos os agentes (padrão)
          </button>
          <button
            type="button"
            onClick={() => {
              if (!isRestricted && agents[0]) {
                onChange([agents[0].id]);
              }
            }}
            className={`rounded-md px-2 py-1 border transition-colors ${
              isRestricted
                ? "border-primary bg-primary/10 text-primary font-medium"
                : "border-border/60 text-muted-foreground hover:text-foreground"
            }`}
          >
            Apenas setores escolhidos
          </button>
        </div>
      </div>

      {isRestricted && (
        <div className="flex flex-wrap gap-2 pt-1">
          {agents.map((ag) => {
            const checked = selectedIds.includes(ag.id);
            return (
              <label
                key={ag.id}
                className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs cursor-pointer transition-colors ${
                  checked
                    ? "border-primary/60 bg-primary/10 text-foreground"
                    : "border-border/60 text-muted-foreground"
                }`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleAgent(ag.id)}
                  className="h-3.5 w-3.5 accent-primary"
                />
                <span>{ag.name}</span>
              </label>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function UploadForm({
  orgSlug,
  baseSlug,
  agents = [],
}: {
  orgSlug: string;
  baseSlug: string;
  agents?: KnowledgeAgentOption[];
}) {
  return (
    <Card>
      <CardHeader className="border-border/60 border-b bg-card/40 py-3">
        <CardTitle className="label-mono text-[10px]">/ adicionar documento</CardTitle>
      </CardHeader>
      <CardContent className="p-5">
        <Tabs defaultValue="arquivo">
          <TabsList>
            <TabsTrigger value="arquivo" className="gap-1.5">
              <FileUpIcon className="h-3.5 w-3.5" />
              Enviar arquivo
            </TabsTrigger>
            <TabsTrigger value="texto" className="gap-1.5">
              <TypeIcon className="h-3.5 w-3.5" />
              Colar texto
            </TabsTrigger>
          </TabsList>

          <TabsContent value="arquivo" className="pt-4">
            <FormularioDeArquivo orgSlug={orgSlug} baseSlug={baseSlug} agents={agents} />
          </TabsContent>
          <TabsContent value="texto" className="pt-4">
            <FormularioDeTexto orgSlug={orgSlug} baseSlug={baseSlug} agents={agents} />
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}

function FormularioDeArquivo({
  orgSlug,
  baseSlug,
  agents,
}: {
  orgSlug: string;
  baseSlug: string;
  agents: KnowledgeAgentOption[];
}) {
  const router = useRouter();
  const idDoCampo = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [enviando, startEnvio] = useTransition();
  const [nomeEscolhido, setNomeEscolhido] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [allowedAgentIds, setAllowedAgentIds] = useState<string[]>([]);

  function onSubmit(evento: React.FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    const formulario = evento.currentTarget;
    const dados = new FormData(formulario);
    dados.set("baseSlug", baseSlug);
    for (const id of allowedAgentIds) {
      dados.append("allowedAgentIds", id);
    }

    startEnvio(async () => {
      const resultado = await uploadDocumentAction(orgSlug, dados);
      if (!resultado.ok) {
        toast.error(resultado.error);
        return;
      }
      if (resultado.data?.status === "failed") {
        toast.warning("O documento entrou, mas a leitura falhou. Veja o motivo na lista abaixo.");
      } else {
        toast.success("Documento enviado para indexação local!");
      }
      formRef.current?.reset();
      setNomeEscolhido(null);
      setAllowedAgentIds([]);
      router.refresh();
    });
  }

  function handleDrop(e: React.DragEvent<HTMLLabelElement>) {
    e.preventDefault();
    setDragging(false);
    const firstFile = e.dataTransfer.files?.[0];
    if (!firstFile || !inputRef.current) return;
    const dt = new DataTransfer();
    dt.items.add(firstFile);
    inputRef.current.files = dt.files;
    setNomeEscolhido(firstFile.name);
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} className="space-y-4">
      <div className="space-y-1.5">
        <span className="font-medium text-sm">Arquivo (Arraste ou selecione)</span>
        <label
          htmlFor={idDoCampo}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          className={`block cursor-pointer rounded-lg border-2 border-dashed p-4 transition-colors ${
            dragging ? "border-primary bg-primary/5" : "border-border/70 bg-muted/10"
          }`}
        >
          <input
            ref={inputRef}
            id={idDoCampo}
            type="file"
            name="arquivo"
            required
            accept={KNOWLEDGE_ACCEPT_ATTR}
            onChange={(e) => setNomeEscolhido(e.target.files?.[0]?.name ?? null)}
            className="block w-full rounded-lg border border-input bg-transparent p-2 text-sm file:mr-3 file:rounded-md file:border-0 file:bg-secondary file:px-3 file:py-1.5 file:font-medium file:text-secondary-foreground file:text-xs dark:bg-input/30"
          />
          <p className="mt-2 text-muted-foreground text-xs">
            Arraste e solte aqui ou escolha no computador:{" "}
            <strong>PDF, Word (.docx), .txt, .md ou .csv</strong>, até {tamanhoMaximoLegivel()}.
            Indexação 100% local e gratuita.
          </p>
        </label>
      </div>

      {nomeEscolhido && (
        <p className="text-muted-foreground text-xs">
          Escolhido: <span className="font-medium">{nomeEscolhido}</span>
        </p>
      )}

      <AgentScopeField
        agents={agents}
        selectedIds={allowedAgentIds}
        onChange={setAllowedAgentIds}
      />

      <Button type="submit" disabled={enviando}>
        {enviando ? "Enviando o arquivo..." : "Enviar e indexar"}
      </Button>

      <p className="text-muted-foreground text-xs">
        Depois de enviar, a leitura acontece em segundo plano — a linha do documento aparece como
        "Na fila" e vira "Pronto" sozinha. Pode fechar a página.
      </p>
    </form>
  );
}

function FormularioDeTexto({
  orgSlug,
  baseSlug,
  agents,
}: {
  orgSlug: string;
  baseSlug: string;
  agents: KnowledgeAgentOption[];
}) {
  const router = useRouter();
  const [salvando, startSalvar] = useTransition();
  const [allowedAgentIds, setAllowedAgentIds] = useState<string[]>([]);

  const form = useForm<CriarDocumentoDeTextoInput>({
    resolver: zodResolver(criarDocumentoDeTextoSchema),
    defaultValues: { orgSlug, baseSlug, title: "", content: "" },
  });

  function onSubmit(values: CriarDocumentoDeTextoInput) {
    startSalvar(async () => {
      const resultado = await createTextDocumentAction({
        ...values,
        allowedAgentIds,
      });
      if (!resultado.ok) {
        toast.error(resultado.error);
        return;
      }
      if (resultado.data?.status === "failed") {
        toast.warning("O texto entrou, mas a leitura falhou. Veja o motivo na lista abaixo.");
      } else {
        toast.success("Texto lido e indexado.");
      }
      form.reset({ orgSlug, baseSlug, title: "", content: "" });
      setAllowedAgentIds([]);
      router.refresh();
    });
  }

  return (
    <FormProvider {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
        <TextField
          name="title"
          control={form.control}
          label="Título"
          description="Como esse texto vai aparecer na lista — e é ele que o agente cita como origem."
          inputProps={{ placeholder: "Ex: Política de férias" }}
        />
        <TextareaField
          name="content"
          control={form.control}
          label="Texto"
          description={`Cole aqui o conteúdo. Até ${MAX_CHARS_POR_DOCUMENTO / 1000} mil letras.`}
          textareaProps={{ rows: 10, placeholder: "Cole o texto do documento aqui..." }}
        />
        <AgentScopeField
          agents={agents}
          selectedIds={allowedAgentIds}
          onChange={setAllowedAgentIds}
        />
        <Button type="submit" disabled={salvando}>
          {salvando ? "Lendo o texto..." : "Guardar e indexar"}
        </Button>
      </form>
    </FormProvider>
  );
}
