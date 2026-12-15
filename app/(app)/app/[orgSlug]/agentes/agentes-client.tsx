"use client";

import {
  BotIcon,
  CheckCircle2Icon,
  MessageSquareIcon,
  PauseCircleIcon,
  PlayIcon,
  PlusIcon,
  Settings2Icon,
  SignatureIcon,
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
import {
  AGENT_PRESET_CATEGORIES,
  AGENT_PRESETS,
  type AgentPresetCategory,
  type AgentPresetId,
} from "@/lib/agents/crud-schema";
import type { Agent } from "@/lib/agents/queries";
import type { ToolCatalogEntry } from "@/lib/agents/tools";
import { parseKeywordsCsv } from "@/lib/whatsapp/routing";

type LinkedNumber = {
  id: string;
  label: string;
  phoneNumber: string | null;
  status: string;
  role: "entry" | "specialist";
};

type AgentCardItem = Agent & {
  modelLabel: string;
  isFreeModel: boolean;
  linkedNumbers: LinkedNumber[];
};

type InstanceOption = {
  id: string;
  label: string;
  phoneNumber: string | null;
};

type Props = {
  orgSlug: string;
  agents: AgentCardItem[];
  instances: InstanceOption[];
  toolCatalog: ToolCatalogEntry[];
  podeAdministrar: boolean;
};

export function AgentesClient({
  orgSlug,
  agents: initialAgents,
  instances,
  toolCatalog,
  podeAdministrar,
}: Props) {
  const router = useRouter();
  const [agents, setAgents] = useState(initialAgents);
  const [isPending, startTransition] = useTransition();
  const [modalOpen, setModalOpen] = useState(false);

  // New agent modal state
  const [presetCategory, setPresetCategory] = useState<"todas" | AgentPresetCategory>("todas");
  const [presetId, setPresetId] = useState<AgentPresetId>("vendas");
  const firstPreset = AGENT_PRESETS.find((p) => p.id === "vendas") ?? AGENT_PRESETS[0];
  const [newName, setNewName] = useState(firstPreset?.defaultName ?? "Consultor Comercial");
  const [newDescription, setNewDescription] = useState(firstPreset?.description ?? "");
  const [newRoutingHint, setNewRoutingHint] = useState(firstPreset?.routingHint ?? "");
  const [newPrompt, setNewPrompt] = useState(firstPreset?.systemPrompt ?? "");
  const [selectedTools, setSelectedTools] = useState<string[]>(firstPreset?.defaultTools ?? []);

  const filteredPresets =
    presetCategory === "todas"
      ? AGENT_PRESETS
      : AGENT_PRESETS.filter((p) => p.category === presetCategory);

  function openCreateModal() {
    setPresetCategory("todas");
    setModalOpen(true);
  }

  // Optional immediate WhatsApp team link
  const [bindInstanceId, setBindInstanceId] = useState<string>(instances[0]?.id ?? "");
  const [bindRole, setBindRole] = useState<"specialist" | "entry">("specialist");
  const [bindKeywordsRaw, setBindKeywordsRaw] = useState("");
  const [signatureEnabled, setSignatureEnabled] = useState(true);
  const [signatureLabel, setSignatureLabel] = useState("Consultor • Comercial");

  function applyPreset(id: AgentPresetId) {
    const preset = AGENT_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    setPresetId(id);
    setNewName(preset.defaultName);
    setNewDescription(preset.description);
    setNewRoutingHint(preset.routingHint);
    setNewPrompt(preset.systemPrompt);
    setSelectedTools([...preset.defaultTools]);
    setBindRole(id === "secretaria" ? "entry" : "specialist");
    setSignatureLabel(`${preset.defaultName} • ${preset.badge}`);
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
        routingHint: newRoutingHint,
        signatureEnabled,
        signatureLabel: signatureEnabled ? signatureLabel.trim() || newName : undefined,
        systemPrompt: newPrompt,
        tools: selectedTools,
        instanceBinding: bindInstanceId
          ? {
              instanceId: bindInstanceId,
              role: bindRole,
              keywords: parseKeywordsCsv(bindKeywordsRaw),
              contactCategories: [],
            }
          : undefined,
      });
      if (!res.ok) {
        toast.error(res.error || "Não foi possível criar o agente.");
        return;
      }
      if (!res.data) return;
      toast.success(
        bindInstanceId
          ? `Agente "${newName}" criado e conectado à equipe do WhatsApp!`
          : `Agente "${newName}" criado!`,
      );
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
        prev.map((a) =>
          a.id === agent.id ? { ...a, status: nextActive ? "active" : "draft" } : a,
        ),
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
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="font-semibold text-2xl tracking-tight">Sua Equipe de Agentes</h1>
          <p className="text-muted-foreground text-sm">
            Crie especialistas para atendimento, vendas, suporte ou financeiro. Todos compartilham o
            mesmo número de WhatsApp com transferência instantânea na mesma resposta.
          </p>
        </div>

        {podeAdministrar && (
          <Button onClick={openCreateModal} className="gap-1.5">
            <PlusIcon className="h-4 w-4" />
            Novo Agente
          </Button>
        )}
      </div>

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

                {agent.routing_hint || agent.description ? (
                  <CardDescription className="text-xs line-clamp-2">
                    {agent.routing_hint || agent.description}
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
                  {agent.signature_enabled && (
                    <Badge variant="outline" className="font-normal gap-1">
                      <SignatureIcon className="h-3 w-3 text-primary" />
                      {agent.signature_label || agent.name}
                    </Badge>
                  )}
                  {agent.linkedNumbers.map((num) => (
                    <Badge
                      key={`${num.id}-${num.role}`}
                      variant="outline"
                      className="font-normal gap-1 border-emerald-500/30 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300"
                    >
                      <SmartphoneIcon className="h-3 w-3" />
                      {num.role === "entry" ? "Recepção" : "Especialista"} ·{" "}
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

      <Card className="border-border/60 bg-muted/20">
        <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4 text-xs text-muted-foreground">
          <div className="flex items-center gap-2">
            <CheckCircle2Icon className="h-4 w-4 text-emerald-500 shrink-0" />
            <span>
              <strong>Modo Hub-and-Spoke:</strong> defina quem é a <strong>Recepção</strong> e quais{" "}
              <strong>Especialistas</strong> atendem no mesmo número usando palavras-chave ou
              transferência instantânea no mapa da equipe em <strong>WhatsApp</strong>.
            </span>
          </div>
          <Button
            render={<Link href={`/app/${orgSlug}/whatsapp`} />}
            nativeButton={false}
            size="sm"
            variant="outline"
            className="h-7 text-xs shrink-0"
          >
            Mapa da Equipe no WhatsApp
          </Button>
        </CardContent>
      </Card>

      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Criar Novo Agente</DialogTitle>
            <DialogDescription>
              Escolha a especialidade, conecte direto ao seu número de WhatsApp e ative assinatura
              opcional. Já vem no Gemini Gratuito.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateAgent} className="space-y-5 pt-2">
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label className="text-xs">1. Escolha a especialidade</Label>
                <span className="text-[11px] text-muted-foreground">
                  {filteredPresets.length} especialidade{filteredPresets.length === 1 ? "" : "s"}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {AGENT_PRESET_CATEGORIES.map((category) => {
                  const isCategoryActive = presetCategory === category.id;
                  const count =
                    category.id === "todas"
                      ? AGENT_PRESETS.length
                      : AGENT_PRESETS.filter((p) => p.category === category.id).length;
                  return (
                    <button
                      key={category.id}
                      type="button"
                      onClick={() => setPresetCategory(category.id)}
                      className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        isCategoryActive
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border/70 bg-background text-muted-foreground hover:bg-muted/40 hover:text-foreground"
                      }`}
                    >
                      {category.label} ({count})
                    </button>
                  );
                })}
              </div>
              <div className="grid max-h-72 grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-3">
                {filteredPresets.map((preset) => {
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
                      <div className="flex items-start justify-between gap-1.5">
                        <p className="font-medium text-xs text-foreground leading-snug">
                          {preset.label}
                        </p>
                        <Badge
                          variant="secondary"
                          className="shrink-0 px-1.5 py-0 text-[10px] font-normal"
                        >
                          {preset.badge}
                        </Badge>
                      </div>
                      <p className="mt-1 text-[11px] text-muted-foreground line-clamp-2">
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
                  placeholder="Ex: Lucas (Financeiro)"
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
              <Label htmlFor="agent-routing-hint" className="text-xs">
                3. Quando acionar este agente? (Ajuda a Recepção a transferir certo)
              </Label>
              <Input
                id="agent-routing-hint"
                value={newRoutingHint}
                onChange={(e) => setNewRoutingHint(e.target.value)}
                placeholder="Ex: Boletos, Pix, segunda via de fatura e notas fiscais"
              />
            </div>

            {/* Direct WhatsApp Binding + Optional Signature */}
            <div className="grid grid-cols-1 gap-3 rounded-lg border border-border/70 bg-muted/15 p-3 sm:grid-cols-2">
              <div className="space-y-2">
                <Label className="text-xs">4. Número do WhatsApp (Opcional)</Label>
                <select
                  value={bindInstanceId}
                  onChange={(e) => setBindInstanceId(e.target.value)}
                  className="flex h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs"
                >
                  <option value="">Não vincular a nenhum número agora</option>
                  {instances.map((inst) => (
                    <option key={inst.id} value={inst.id}>
                      {inst.label} {inst.phoneNumber ? `(${inst.phoneNumber})` : ""}
                    </option>
                  ))}
                </select>
                {bindInstanceId && (
                  <div className="space-y-1.5">
                    <select
                      value={bindRole}
                      onChange={(e) =>
                        setBindRole(e.target.value === "entry" ? "entry" : "specialist")
                      }
                      className="flex h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs"
                    >
                      <option value="specialist">Especialista na equipe deste número</option>
                      <option value="entry">Agente de Entrada (Recepção principal)</option>
                    </select>
                    {bindRole === "specialist" && (
                      <Input
                        value={bindKeywordsRaw}
                        onChange={(e) => setBindKeywordsRaw(e.target.value)}
                        placeholder="Palavras-chave diretas: boleto, pix, orçamento"
                        className="h-8 text-xs"
                      />
                    )}
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <Label className="text-xs">Assinatura nas respostas do WhatsApp</Label>
                <label className="flex items-center gap-2 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={signatureEnabled}
                    onChange={(e) => setSignatureEnabled(e.target.checked)}
                    className="h-3.5 w-3.5 accent-primary"
                  />
                  <span>Mostrar nome/setor no topo da mensagem</span>
                </label>
                {signatureEnabled && (
                  <>
                    <Input
                      value={signatureLabel}
                      onChange={(e) => setSignatureLabel(e.target.value)}
                      placeholder="Ex: Lucas • Financeiro"
                      className="h-8 text-xs"
                    />
                    <p className="rounded border border-border/60 bg-background px-2.5 py-1.5 text-[11px] text-muted-foreground">
                      <strong className="text-foreground">*{signatureLabel || newName}*</strong>
                      <br />
                      Olá! Já vou resolver isso para você agora mesmo.
                    </p>
                  </>
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="agent-prompt" className="text-xs">
                5. Como este agente deve agir? (Instruções)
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
              <Label className="text-xs">6. Capacidades e Ferramentas Habilitadas</Label>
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
