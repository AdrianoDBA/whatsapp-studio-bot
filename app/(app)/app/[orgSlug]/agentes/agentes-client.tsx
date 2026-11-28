"use client";

import {
  BotIcon,
  CheckCircle2Icon,
  MessageSquareIcon,
  PauseCircleIcon,
  PlayIcon,
  PlusIcon,
  Settings2Icon,
  SmartphoneIcon,
  SparklesIcon,
  Trash2Icon,
  WrenchIcon,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  alternarStatusAgenteAction,
  criarAgenteAction,
  excluirAgenteAction,
} from "@/lib/agents/crud-actions";
import { AGENT_PRESETS, type AgentPresetId } from "@/lib/agents/crud-schema";
import type { ToolCatalogEntry } from "@/lib/agents/tools";
import type { Agent } from "@/lib/agents/queries";

type LinkedNumber = {
  id: string;
  label: string;
  phoneNumber: string | null;
  status: string;
};

type AgentCardItem = Agent & {
  modelLabel: string;
  isFreeModel: boolean;
  linkedNumbers: LinkedNumber[];
};

type Props = {
  orgSlug: string;
  agents: AgentCardItem[];
  toolCatalog: ToolCatalogEntry[];
  podeAdministrar: boolean;
};

export function AgentesClient({ orgSlug, agents: initialAgents, toolCatalog, podeAdministrar }: Props) {
  const router = useRouter();
  const [agents, setAgents] = useState(initialAgents);
  const [isPending, startTransition] = useTransition();
  const [modalOpen, setModalOpen] = useState(false);

  // New agent modal state
  const [presetId, setPresetId] = useState<AgentPresetId>("vendas");
  const firstPreset = AGENT_PRESETS.find((p) => p.id === "vendas") ?? AGENT_PRESETS[0];
  const [newName, setNewName] = useState(firstPreset?.defaultName ?? "Consultor Comercial");
  const [newDescription, setNewDescription] = useState(firstPreset?.description ?? "");
  const [newPrompt, setNewPrompt] = useState(firstPreset?.systemPrompt ?? "");
  const [selectedTools, setSelectedTools] = useState<string[]>(firstPreset?.defaultTools ?? []);

  function applyPreset(id: AgentPresetId) {
    const preset = AGENT_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    setPresetId(id);
    setNewName(preset.defaultName);
    setNewDescription(preset.description);
    setNewPrompt(preset.systemPrompt);
    setSelectedTools([...preset.defaultTools]);
  }

  function toggleTool(toolId: string) {
    setSelectedTools((prev) =>
      prev.includes(toolId) ? prev.filter((id) => id !== toolId) : [...prev, toolId],
    );
  }

  function handleCreateAgent(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      const res = await criarAgenteAction({
        orgSlug,
        presetId,
        name: newName,
        description: newDescription,
        systemPrompt: newPrompt,
        tools: selectedTools,
      });
      if (!res.ok) {
        toast.error(res.error || "Não foi possível criar o agente.");
        return;
      }
      if (!res.data) return;
      toast.success(`Agente "${newName}" criado! Você já pode atribuí-lo a um número ou conversa.`);
      setModalOpen(false);
      router.refresh();
      router.push(`/app/${orgSlug}/agentes/${res.data.slug}`);
    });
  }

  function handleToggleStatus(agent: AgentCardItem) {
    const nextActive = agent.status !== "active";
    startTransition(async () => {
      const res = await alternarStatusAgenteAction({
        orgSlug,
        agentId: agent.id,
        active: nextActive,
      });
      if (!res.ok) {
        toast.error(res.error || "Erro ao alterar status.");
        return;
      }
      setAgents((prev) =>
        prev.map((a) => (a.id === agent.id ? { ...a, status: nextActive ? "active" : "draft" } : a)),
      );
      toast.success(nextActive ? `${agent.name} ativado!` : `${agent.name} pausado.`);
      router.refresh();
    });
  }

  function handleDelete(agent: AgentCardItem) {
    if (!confirm(`Excluir o agente "${agent.name}"? Esta ação não pode ser desfeita.`)) return;
    startTransition(async () => {
      const res = await excluirAgenteAction({ orgSlug, agentId: agent.id });
      if (!res.ok) {
        toast.error(res.error || "Não foi possível excluir este agente.");
        return;
      }
      setAgents((prev) => prev.filter((a) => a.id !== agent.id));
      toast.success("Agente excluído.");
      router.refresh();
    });
  }

  return (
    <div className="space-y-6">
      {/* Header simplificado */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="font-semibold text-2xl tracking-tight">Sua Equipe de Agentes</h1>
          <p className="text-muted-foreground text-sm">
            Crie especialistas para atendimento, vendas, suporte ou financeiro. Todos podem compartilhar o mesmo WhatsApp ou usar números dedicados.
          </p>
        </div>

        {podeAdministrar && (
          <Button onClick={() => setModalOpen(true)} className="gap-1.5">
            <PlusIcon className="h-4 w-4" />
            Novo Agente
          </Button>
        )}
      </div>

      {/* Grid de Cards Limpos */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {agents.map((agent) => {
          const isActive = agent.status === "active";
          return (
            <Card
              key={agent.id}
              className={`flex flex-col justify-between transition-all ${
                isActive ? "border-border/80" : "border-dashed opacity-80"
              }`}
            >
              <CardHeader className="pb-3 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div
                      className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${
                        isActive ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground"
                      }`}
                    >
                      <BotIcon className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                      <CardTitle className="text-base truncate">{agent.name}</CardTitle>
                      <p className="font-mono text-[11px] text-muted-foreground truncate">
                        @{agent.slug}
                      </p>
                    </div>
                  </div>
                  <Badge
                    variant="outline"
                    className={
                      isActive
                        ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 shrink-0"
                        : "text-muted-foreground shrink-0"
                    }
                  >
                    {isActive ? "Ativo" : "Pausado"}
                  </Badge>
                </div>

                {agent.description ? (
                  <CardDescription className="text-xs line-clamp-2">
                    {agent.description}
                  </CardDescription>
                ) : (
                  <CardDescription className="text-xs italic">
                    Assistente configurado no workspace
                  </CardDescription>
                )}
              </CardHeader>

              <CardContent className="space-y-4 pt-0">
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <Badge variant="secondary" className="font-normal gap-1">
                    <SparklesIcon className="h-3 w-3 text-primary" />
                    {agent.modelLabel}
                  </Badge>
                  <Badge variant="outline" className="font-normal gap-1">
                    <WrenchIcon className="h-3 w-3 text-muted-foreground" />
                    {agent.tools.length} {agent.tools.length === 1 ? "ferramenta" : "ferramentas"}
                  </Badge>
                  {agent.linkedNumbers.map((num) => (
                    <Badge
                      key={num.id}
                      variant="outline"
                      className="font-normal gap-1 border-emerald-500/30 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300"
                    >
                      <SmartphoneIcon className="h-3 w-3" />
                      {num.phoneNumber || num.label}
                    </Badge>
                  ))}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-3">
                  <div className="flex items-center gap-1.5">
                    <Button
                      render={<Link href={`/app/${orgSlug}/agentes/${agent.slug}`} />}
                      nativeButton={false}
                      size="sm"
                      variant="default"
                      className="h-8 text-xs gap-1"
                    >
                      <Settings2Icon className="h-3.5 w-3.5" />
                      Configurar
                    </Button>
                    <Button
                      render={<Link href={`/app/${orgSlug}/agentes/${agent.slug}/conversar`} />}
                      nativeButton={false}
                      size="sm"
                      variant="outline"
                      className="h-8 text-xs gap-1"
                    >
                      <MessageSquareIcon className="h-3.5 w-3.5" />
                      Chat
                    </Button>
                  </div>

                  {podeAdministrar && (
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        disabled={isPending}
                        onClick={() => handleToggleStatus(agent)}
                        title={isActive ? "Pausar agente" : "Ativar agente"}
                        className="h-8 w-8"
                      >
                        {isActive ? (
                          <PauseCircleIcon className="h-4 w-4 text-amber-500" />
                        ) : (
                          <PlayIcon className="h-4 w-4 text-emerald-500" />
                        )}
                      </Button>
                      {agents.length > 1 && (
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          disabled={isPending}
                          onClick={() => handleDelete(agent)}
                          title="Excluir agente"
                          className="h-8 w-8 text-muted-foreground hover:text-destructive"
                        >
                          <Trash2Icon className="h-4 w-4" />
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* Dica simples sobre como trabalhar em equipe */}
      <Card className="border-border/60 bg-muted/20">
        <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4 text-xs text-muted-foreground">
          <div className="flex items-center gap-2">
            <CheckCircle2Icon className="h-4 w-4 text-emerald-500 shrink-0" />
            <span>
              <strong>Dica:</strong> todos os agentes usam a <strong>Agenda &amp; Registros</strong> unificada e podem transferir conversas entre si usando a ferramenta{" "}
              <code className="text-foreground">transferir-agente</code> — ou atender números exclusivos em <strong>WhatsApp</strong>.
            </span>
          </div>
          <Button
            render={<Link href={`/app/${orgSlug}/whatsapp`} />}
            nativeButton={false}
            size="sm"
            variant="outline"
            className="h-7 text-xs shrink-0"
          >
            Gerenciar Números WhatsApp
          </Button>
        </CardContent>
      </Card>

      {/* Modal "+ Novo Agente" */}
      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Criar Novo Agente</DialogTitle>
            <DialogDescription>
              Escolha um modelo pronto ou comece do zero. Já vem configurado no Gemini Gratuito.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateAgent} className="space-y-5 pt-2">
            {/* Presets */}
            <div className="space-y-2">
              <Label className="text-xs">1. Escolha a especialidade</Label>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {AGENT_PRESETS.map((preset) => {
                  const selected = presetId === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => applyPreset(preset.id)}
                      className={`rounded-lg border p-2.5 text-left transition-all ${
                        selected
                          ? "border-primary bg-primary/5 ring-1 ring-primary"
                          : "border-border/70 hover:bg-muted/30"
                      }`}
                    >
                      <p className="font-medium text-xs text-foreground">{preset.label}</p>
                      <p className="mt-0.5 text-[11px] text-muted-foreground line-clamp-2">
                        {preset.description}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="agent-name" className="text-xs">
                  2. Nome do Agente
                </Label>
                <Input
                  id="agent-name"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Ex: Consultor Comercial"
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="agent-desc" className="text-xs">
                  Descrição curta (opcional)
                </Label>
                <Input
                  id="agent-desc"
                  value={newDescription}
                  onChange={(e) => setNewDescription(e.target.value)}
                  placeholder="O que este agente resolve"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="agent-prompt" className="text-xs">
                3. Como este agente deve agir? (Instruções)
              </Label>
              <Textarea
                id="agent-prompt"
                value={newPrompt}
                onChange={(e) => setNewPrompt(e.target.value)}
                rows={4}
                className="text-xs"
                required
              />
            </div>

            <div className="space-y-2">
              <Label className="text-xs">4. Capacidades e Ferramentas Habilitadas</Label>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {toolCatalog.map((tool) => {
                  const checked = selectedTools.includes(tool.id);
                  return (
                    <label
                      key={tool.id}
                      className={`flex items-start gap-2 rounded-lg border p-2.5 text-xs cursor-pointer transition-colors ${
                        checked ? "border-primary/50 bg-primary/5" : "border-border/60"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleTool(tool.id)}
                        className="mt-0.5 h-3.5 w-3.5 accent-primary"
                      />
                      <div className="min-w-0">
                        <p className="font-medium text-foreground">{tool.label}</p>
                        <p className="text-[11px] text-muted-foreground line-clamp-2">
                          {tool.description}
                        </p>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-border/50">
              <Button type="button" variant="outline" onClick={() => setModalOpen(false)}>
                Cancelar
              </Button>
              <Button type="submit" disabled={isPending}>
                {isPending ? "Criando..." : "Criar Agente no Gemini Gratuito"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
