"use client";

import { CpuIcon, SaveIcon, SignatureIcon, SparklesIcon, WrenchIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { atualizarAgenteConfigAction } from "@/lib/agents/crud-actions";
import type { Agent } from "@/lib/agents/queries";
import type { ToolCatalogEntry } from "@/lib/agents/tools";
import type { AiProviderName } from "@/lib/ai/types";
import { formatTokens } from "@/lib/format";
import type { SecretaryConfig } from "@/lib/whatsapp/secretary-prompt";
import type { Tables } from "@/types/supabase";
import { ModelSelector } from "./model-selector";
import { SecretaryCustomizer } from "./secretary-customizer";

type Props = {
  orgSlug: string;
  orgName: string;
  agent: Agent;
  serviceItems: Tables<"service_items">[];
  toolCatalog: ToolCatalogEntry[];
  configuredProviders: AiProviderName[];
  modelLabel: string;
  providerLabel: string | null;
  podeEditar: boolean;
};

export function AgentPanelTabs({
  orgSlug,
  orgName,
  agent,
  serviceItems,
  toolCatalog,
  configuredProviders,
  modelLabel,
  providerLabel,
  podeEditar,
}: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const isSecretary = agent.slug === "atendimento";

  const [name, setName] = useState(agent.name);
  const [description, setDescription] = useState(agent.description ?? "");
  const [routingHint, setRoutingHint] = useState(agent.routing_hint ?? "");
  const [signatureEnabled, setSignatureEnabled] = useState(Boolean(agent.signature_enabled));
  const [signatureLabel, setSignatureLabel] = useState(agent.signature_label ?? agent.name);
  const [systemPrompt, setSystemPrompt] = useState(agent.system_prompt);
  const [selectedTools, setSelectedTools] = useState<string[]>(agent.tools ?? []);

  function toggleTool(toolId: string) {
    if (!podeEditar) return;
    setSelectedTools((prev) =>
      prev.includes(toolId) ? prev.filter((id) => id !== toolId) : [...prev, toolId],
    );
  }

  function handleSaveConfig(e?: React.FormEvent) {
    if (e) e.preventDefault();
    startTransition(async () => {
      const res = await atualizarAgenteConfigAction({
        orgSlug,
        agentId: agent.id,
        name: name.trim() || agent.name,
        description,
        routingHint,
        signatureEnabled,
        signatureLabel: signatureLabel.trim() || undefined,
        systemPrompt: systemPrompt.trim() || agent.system_prompt,
        tools: selectedTools,
      });
      if (!res.ok) {
        toast.error(res.error || "Não foi possível salvar.");
        return;
      }
      toast.success("Configurações do agente salvas!");
      router.refresh();
    });
  }

  return (
    <Tabs defaultValue="geral" className="space-y-6">
      <TabsList className="grid w-full max-w-xl grid-cols-3">
        <TabsTrigger value="geral" className="gap-1.5 text-xs">
          <SparklesIcon className="h-3.5 w-3.5" />
          Identidade &amp; Prompt
        </TabsTrigger>
        <TabsTrigger value="ferramentas" className="gap-1.5 text-xs">
          <WrenchIcon className="h-3.5 w-3.5" />
          Ferramentas ({selectedTools.length})
        </TabsTrigger>
        <TabsTrigger value="modelo" className="gap-1.5 text-xs">
          <CpuIcon className="h-3.5 w-3.5" />
          Modelo IA &amp; Técnico
        </TabsTrigger>
      </TabsList>

      {/* Aba 1: Personalidade / Instruções */}
      <TabsContent value="geral" className="space-y-6">
        {isSecretary ? (
          <SecretaryCustomizer
            orgSlug={orgSlug}
            orgName={orgName}
            agentId={agent.id}
            initialPrompt={agent.system_prompt}
            initialConfig={(agent.config as Partial<SecretaryConfig>) ?? null}
            initialServices={serviceItems}
            podeEditar={podeEditar}
          />
        ) : (
          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Instruções do Especialista</CardTitle>
              <CardDescription>
                Defina como este agente responde, o que ele coleta dos clientes e quando deve
                agendar ou salvar registros.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleSaveConfig} className="space-y-4">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="edit-agent-name" className="text-xs">
                      Nome do Agente
                    </Label>
                    <Input
                      id="edit-agent-name"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      disabled={!podeEditar || isPending}
                      required
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="edit-agent-desc" className="text-xs">
                      Especialidade / Descrição
                    </Label>
                    <Input
                      id="edit-agent-desc"
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      disabled={!podeEditar || isPending}
                      placeholder="Ex: Qualifica leads comerciais e envia orçamentos"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="edit-agent-prompt" className="text-xs">
                    Prompt de Comportamento
                  </Label>
                  <Textarea
                    id="edit-agent-prompt"
                    value={systemPrompt}
                    onChange={(e) => setSystemPrompt(e.target.value)}
                    rows={10}
                    disabled={!podeEditar || isPending}
                    className="font-mono text-xs"
                    required
                  />
                </div>

                {podeEditar && (
                  <Button type="submit" disabled={isPending} className="gap-1.5">
                    <SaveIcon className="h-4 w-4" />
                    {isPending ? "Salvando..." : "Salvar Instruções"}
                  </Button>
                )}
              </form>
            </CardContent>
          </Card>
        )}

        {/* Roteamento & Identidade visual no WhatsApp (vale para Secretária e Especialistas) */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <SignatureIcon className="h-4 w-4 text-primary" />
              Roteamento &amp; Assinatura no WhatsApp
            </CardTitle>
            <CardDescription>
              Ajude outros agentes a saber quando transferir para este agente e escolha se ele
              assina as respostas no WhatsApp.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="routing-hint-input" className="text-xs">
                Quando acionar este agente
              </Label>
              <Input
                id="routing-hint-input"
                value={routingHint}
                onChange={(e) => setRoutingHint(e.target.value)}
                disabled={!podeEditar || isPending}
                placeholder="Ex: Boletos, Pix, segunda via de fatura e emissão de recibo"
              />
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 items-start">
              <div className="space-y-2">
                <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={signatureEnabled}
                    disabled={!podeEditar || isPending}
                    onChange={(e) => setSignatureEnabled(e.target.checked)}
                    className="h-4 w-4 accent-primary"
                  />
                  <span>Assinar mensagens enviadas no WhatsApp</span>
                </label>
                {signatureEnabled && (
                  <Input
                    value={signatureLabel}
                    onChange={(e) => setSignatureLabel(e.target.value)}
                    disabled={!podeEditar || isPending}
                    placeholder="Ex: Lucas • Financeiro"
                    className="text-xs"
                  />
                )}
              </div>

              {signatureEnabled && (
                <div className="rounded-lg border border-border/70 bg-muted/20 p-3 text-xs space-y-1">
                  <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
                    Prévia no WhatsApp do cliente
                  </p>
                  <p className="font-semibold text-foreground">*{signatureLabel.trim() || name}*</p>
                  <p className="text-muted-foreground">
                    Olá! Recebi seu pedido aqui no setor e já estou verificando para você.
                  </p>
                </div>
              )}
            </div>

            {podeEditar && (
              <Button
                type="button"
                size="sm"
                onClick={() => handleSaveConfig()}
                disabled={isPending}
                className="gap-1.5"
              >
                <SaveIcon className="h-3.5 w-3.5" />
                {isPending ? "Salvando..." : "Salvar Roteamento e Assinatura"}
              </Button>
            )}
          </CardContent>
        </Card>
      </TabsContent>

      {/* Aba 2: Seleção de Ferramentas */}
      <TabsContent value="ferramentas" className="space-y-4">
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="text-lg">Ferramentas &amp; Ações Disponíveis</CardTitle>
              <CardDescription>
                Marque quais ações este agente pode executar sozinho (consultar agenda, gravar
                fichas, transferir ou devolver atendimento).
              </CardDescription>
            </div>
            {podeEditar && (
              <Button
                size="sm"
                onClick={() => handleSaveConfig()}
                disabled={isPending}
                className="gap-1.5"
              >
                <SaveIcon className="h-3.5 w-3.5" />
                {isPending ? "Salvando..." : "Salvar Ferramentas"}
              </Button>
            )}
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {toolCatalog.map((tool) => {
              const checked = selectedTools.includes(tool.id);
              return (
                <label
                  key={tool.id}
                  className={`flex items-start gap-2.5 rounded-lg border p-3 transition-colors ${
                    checked ? "border-primary/50 bg-primary/5" : "border-border/70 bg-muted/10"
                  } ${podeEditar ? "cursor-pointer" : "cursor-default"}`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={!podeEditar || isPending}
                    onChange={() => toggleTool(tool.id)}
                    className="mt-0.5 h-4 w-4 accent-primary"
                  />
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <p className="font-medium text-xs text-foreground">{tool.label}</p>
                      <code className="text-[10px] text-muted-foreground">{tool.id}</code>
                    </div>
                    <p className="text-[11px] text-muted-foreground leading-snug">
                      {tool.description}
                    </p>
                  </div>
                </label>
              );
            })}
          </CardContent>
        </Card>
      </TabsContent>

      {/* Aba 3: Modelo IA e parâmetros técnicos */}
      <TabsContent value="modelo" className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Modelo de Inteligência Artificial</CardTitle>
            <CardDescription>
              Atual: <strong>{modelLabel}</strong>
              {providerLabel ? ` · Provedor: ${providerLabel}` : ""}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <ModelSelector
              orgSlug={orgSlug}
              agentId={agent.id}
              currentModelId={agent.model}
              configuredProviders={configuredProviders}
              podeEditar={podeEditar}
            />

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 border-t border-border/50 pt-4">
              <div>
                <p className="text-[11px] text-muted-foreground">Criatividade (Temperatura)</p>
                <p className="font-mono text-sm font-semibold">
                  {agent.temperature.toLocaleString("pt-BR", { minimumFractionDigits: 1 })}
                </p>
              </div>
              <div>
                <p className="text-[11px] text-muted-foreground">Passos por execução</p>
                <p className="font-mono text-sm font-semibold">{agent.max_steps}</p>
              </div>
              <div>
                <p className="text-[11px] text-muted-foreground">Teto de resposta</p>
                <p className="font-mono text-sm font-semibold">
                  {formatTokens(agent.max_output_tokens)} tokens
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      </TabsContent>
    </Tabs>
  );
}
