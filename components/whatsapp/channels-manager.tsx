"use client";

import {
  CheckCircle2Icon,
  DownloadCloudIcon,
  LockIcon,
  MessageSquarePlusIcon,
  PencilIcon,
  PlusIcon,
  RadioIcon,
  SendIcon,
  ShieldCheckIcon,
  SparklesIcon,
  TerminalIcon,
  Trash2Icon,
  UsersIcon,
} from "lucide-react";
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
import type { TeamAgentOption } from "@/components/whatsapp/instance-team-map";
import {
  ativarGrupoSalaComandoAction,
  autoVincularGruposConhecidosAction,
  listarCanaisWhatsAppAction,
  listarGruposGatewayAction,
  removerCanalWhatsAppAction,
  salvarCanalWhatsAppAction,
  testarCanalWhatsAppAction,
} from "@/lib/whatsapp/channel-actions";
import {
  CHANNEL_PRESETS,
  type GatewayGroupInfo,
  type WhatsAppChannel,
  type WhatsAppChannelDelivery,
  type WhatsAppChannelTargetType,
} from "@/lib/whatsapp/channel-presets";
import type { WhatsAppInstance } from "@/lib/whatsapp/types";

type Props = {
  orgSlug: string;
  initialChannels: WhatsAppChannel[];
  initialDeliveries: WhatsAppChannelDelivery[];
  agents: TeamAgentOption[];
  instances: WhatsAppInstance[];
  canManage: boolean;
};

export function ChannelsManager({
  orgSlug,
  initialChannels,
  initialDeliveries,
  agents,
  instances,
  canManage,
}: Props) {
  const router = useRouter();
  const [channels, setChannels] = useState<WhatsAppChannel[]>(initialChannels);
  const [deliveries, setDeliveries] = useState<WhatsAppChannelDelivery[]>(initialDeliveries);
  const [groups, setGroups] = useState<GatewayGroupInfo[]>([]);
  const [groupsLoaded, setGroupsLoaded] = useState(false);

  const [isPending, startTransition] = useTransition();
  const [loadingGroups, setLoadingGroups] = useState(false);
  const [testingCode, setTestingCode] = useState<string | null>(null);

  // Modal form state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [code, setCode] = useState("MAC-OPS");
  const [name, setName] = useState("Alertas do Mac");
  const [description, setDescription] = useState(
    "Saúde do sistema, Docker, logs e alertas de infraestrutura local.",
  );
  const [targetType, setTargetType] = useState<WhatsAppChannelTargetType>("group");
  const [targetJid, setTargetJid] = useState("");
  const [instanceId, setInstanceId] = useState<string>(instances[0]?.id ?? "");
  const [defaultAgentId, setDefaultAgentId] = useState<string>("");
  const [signaturePrefix, setSignaturePrefix] = useState("🖥️ [Guardião do Mac]");
  const [allowInboundCommands, setAllowInboundCommands] = useState(true);
  const [commandLevel, setCommandLevel] = useState<1 | 2 | 3>(2);
  const [requireSoloGroup, setRequireSoloGroup] = useState(true);
  const [rateLimitPerHour, setRateLimitPerHour] = useState("30");
  const [isActive, setIsActive] = useState(true);
  const [activatingGroupJid, setActivatingGroupJid] = useState<string | null>(null);
  const [quickLevelByJid, setQuickLevelByJid] = useState<Record<string, 1 | 2 | 3>>({});
  const [quickAgentByJid, setQuickAgentByJid] = useState<Record<string, string>>({});

  const connectedInstance = instances.find((i) => i.status === "connected") ?? instances[0];
  const defaultMacAgentId =
    agents.find((a) => a.slug === "guardiao-do-mac")?.id ?? agents[0]?.id ?? "";

  function openNewModal(presetCode?: string) {
    const preset = CHANNEL_PRESETS.find((p) => p.code === presetCode) ?? CHANNEL_PRESETS[0];
    if (!preset) return;
    setEditingId(undefined);
    setCode(preset.code);
    setName(preset.name);
    setDescription(preset.description);
    setSignaturePrefix(preset.signaturePrefix);
    setTargetType("group");
    setTargetJid(groups[0]?.id ?? "");
    setInstanceId(connectedInstance?.id ?? "");
    setDefaultAgentId(defaultMacAgentId);
    setAllowInboundCommands(true);
    setCommandLevel(preset.defaultCommandLevel);
    setRequireSoloGroup(preset.defaultRequireSoloGroup);
    setRateLimitPerHour("30");
    setIsActive(true);
    setModalOpen(true);
    if (!groupsLoaded && connectedInstance) {
      void handleImportGroups(true);
    }
  }

  function openEditModal(ch: WhatsAppChannel) {
    setEditingId(ch.id);
    setCode(ch.code);
    setName(ch.name);
    setDescription(ch.description ?? "");
    setTargetType(ch.target_type);
    setTargetJid(ch.target_jid);
    setInstanceId(ch.instance_id ?? "");
    setDefaultAgentId(ch.default_agent_id ?? "");
    setSignaturePrefix(ch.signature_prefix ?? "");
    setAllowInboundCommands(ch.allow_inbound_commands);
    setCommandLevel(ch.command_level ?? 1);
    setRequireSoloGroup(ch.require_solo_group !== false);
    setRateLimitPerHour(String(ch.rate_limit_per_hour));
    setIsActive(ch.is_active);
    setModalOpen(true);
    if (!groupsLoaded && connectedInstance) {
      void handleImportGroups(true);
    }
  }

  function applyPreset(presetCode: string) {
    const preset = CHANNEL_PRESETS.find((p) => p.code === presetCode);
    if (!preset) return;
    setCode(preset.code);
    setName(preset.name);
    setDescription(preset.description);
    setSignaturePrefix(preset.signaturePrefix);
    setCommandLevel(preset.defaultCommandLevel);
    setRequireSoloGroup(preset.defaultRequireSoloGroup);
  }

  async function refreshData() {
    const res = await listarCanaisWhatsAppAction(orgSlug);
    if (res.ok && res.data) {
      setChannels(res.data.channels);
      setDeliveries(res.data.deliveries);
    }
  }

  async function handleImportGroups(silent = false) {
    setLoadingGroups(true);
    try {
      const res = await listarGruposGatewayAction({
        orgSlug,
        sessionKey: connectedInstance?.session_key,
      });
      if (!res.ok) {
        if (!silent) {
          toast.error(res.error || "Conecte seu WhatsApp primeiro para listar os grupos.");
        }
        return;
      }
      if (!res.data) return;
      setGroups(res.data.groups);
      setGroupsLoaded(true);
      if (!silent) {
        toast.success(`${res.data.groups.length} grupo(s) encontrado(s) no seu WhatsApp!`);
      }
    } finally {
      setLoadingGroups(false);
    }
  }

  async function handleAutoLinkGroups() {
    setLoadingGroups(true);
    try {
      const res = await autoVincularGruposConhecidosAction({
        orgSlug,
        sessionKey: connectedInstance?.session_key,
      });
      if (!res.ok || !res.data) {
        toast.error(
          (!res.ok ? res.error : undefined) ||
            "Conecte seu WhatsApp primeiro para auto-vincular grupos.",
        );
        return;
      }
      if (res.data.linkedCodes.length === 0) {
        toast.info(
          `Li ${res.data.totalGroupsScanned} grupo(s), mas nenhum tinha nome padrão (ex: "Alertas do Mac"). Clique em Nova Janela para escolher manualmente.`,
        );
      } else {
        toast.success(
          `Vinculado(s) automaticamente: ${res.data.linkedCodes.join(", ")} (comandos do dono liberados)!`,
        );
      }
      await refreshData();
      router.refresh();
    } finally {
      setLoadingGroups(false);
    }
  }

  function handleSave(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      const res = await salvarCanalWhatsAppAction({
        orgSlug,
        channelId: editingId,
        code,
        name,
        description,
        targetType,
        targetJid,
        instanceId: instanceId || null,
        defaultAgentId: defaultAgentId || null,
        signaturePrefix: signaturePrefix || null,
        allowInboundCommands,
        commandLevel,
        requireSoloGroup,
        isActive,
        rateLimitPerHour: Number(rateLimitPerHour) || 30,
      });

      if (!res.ok) {
        toast.error(res.error || "Não foi possível salvar a janela.");
        return;
      }
      toast.success(`Janela "${name}" (${res.data?.channel.code}) salva!`);
      setModalOpen(false);
      await refreshData();
      router.refresh();
    });
  }

  async function handleActivateGroupRoom(g: GatewayGroupInfo) {
    setActivatingGroupJid(g.id);
    try {
      const existing = channels.find((c) => c.target_jid === g.id);
      const level = quickLevelByJid[g.id] ?? existing?.command_level ?? 2;
      const agentId = quickAgentByJid[g.id] ?? existing?.default_agent_id ?? defaultMacAgentId;
      const res = await ativarGrupoSalaComandoAction({
        orgSlug,
        groupJid: g.id,
        groupName: g.subject,
        instanceId: connectedInstance?.id ?? null,
        agentId: agentId || null,
        commandLevel: level,
        requireSoloGroup: true,
      });
      if (!res.ok || !res.data) {
        toast.error((!res.ok ? res.error : undefined) || "Erro ao ativar Sala de Comando.");
        return;
      }
      toast.success(
        `Grupo "${g.subject}" ativado como Sala de Comando Nível ${level} (${res.data.channel.code})!`,
      );
      await refreshData();
      router.refresh();
    } finally {
      setActivatingGroupJid(null);
    }
  }

  async function handleTestSend(channelCode: string) {
    setTestingCode(channelCode);
    try {
      const res = await testarCanalWhatsAppAction({ orgSlug, channelCode });
      if (!res.ok) {
        toast.error(res.error || "Falha ao enviar teste.");
        return;
      }
      toast.success(res.data?.message || "Mensagem de teste enviada!");
      await refreshData();
    } finally {
      setTestingCode(null);
    }
  }

  function handleDelete(ch: WhatsAppChannel) {
    if (!confirm(`Remover a janela "${ch.name}" (${ch.code})?`)) return;
    startTransition(async () => {
      const res = await removerCanalWhatsAppAction({ orgSlug, channelId: ch.id });
      if (!res.ok) {
        toast.error(res.error || "Erro ao remover canal.");
        return;
      }
      toast.success("Janela removida.");
      await refreshData();
      router.refresh();
    });
  }

  return (
    <div className="space-y-6">
      {/* Guia visual de 3 passos */}
      <Card className="border-emerald-500/30 bg-emerald-500/5">
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <CardTitle className="flex items-center gap-2 text-base">
                <RadioIcon className="h-4 w-4 text-emerald-500" />
                Janelas Separadas no WhatsApp por Agente / Código
              </CardTitle>
              <CardDescription className="text-xs">
                Separe alertas do Mac, relatórios de Dados/IA, telemetria IoT e backups em janelas
                exclusivas do seu WhatsApp sem misturar com conversas pessoais ou clientes.
              </CardDescription>
            </div>
            {canManage && (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={handleAutoLinkGroups}
                  disabled={loadingGroups}
                  className="gap-1.5 text-xs"
                >
                  <SparklesIcon className="h-3.5 w-3.5" />
                  Auto-vincular pelo nome
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => handleImportGroups(false)}
                  disabled={loadingGroups}
                  className="gap-1.5 text-xs"
                >
                  <DownloadCloudIcon className="h-3.5 w-3.5" />
                  {loadingGroups ? "Buscando grupos..." : "Importar grupos do WhatsApp"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => openNewModal()}
                  className="gap-1.5 text-xs"
                >
                  <PlusIcon className="h-3.5 w-3.5" />
                  Nova Janela
                </Button>
              </div>
            )}
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 text-xs">
            <div className="rounded-md border border-border/60 bg-background/70 p-3">
              <p className="font-medium text-foreground">1. Crie um grupo só seu no WhatsApp</p>
              <p className="mt-1 text-muted-foreground">
                Ex.: <span className="font-medium">🖥️ Alertas do Mac</span> ou{" "}
                <span className="font-medium">📊 Engenharia &amp; Dados</span>. Sem custo de novo
                chip.
              </p>
            </div>
            <div className="rounded-md border border-border/60 bg-background/70 p-3">
              <p className="font-medium text-foreground">2. Importe e vincule a um Agente</p>
              <p className="mt-1 text-muted-foreground">
                Clique em <span className="font-medium">Importar grupos</span>, escolha o código
                (ex.: <span className="font-mono">MAC-OPS</span>) e o agente responsável.
              </p>
            </div>
            <div className="rounded-md border border-border/60 bg-background/70 p-3">
              <p className="font-medium text-foreground">
                3. Receba tudo organizado com assinatura
              </p>
              <p className="mt-1 text-muted-foreground">
                Os agentes usam o código da janela ou o próprio ID para mandar cada assunto no lugar
                certo.
              </p>
            </div>
          </div>

          {canManage && (
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-muted-foreground mr-1">
                Atalhos rápidos de janelas:
              </span>
              {CHANNEL_PRESETS.map((p) => {
                const alreadyExists = channels.some((c) => c.code === p.code);
                return (
                  <Button
                    key={p.code}
                    type="button"
                    size="sm"
                    variant={alreadyExists ? "secondary" : "outline"}
                    onClick={() => openNewModal(p.code)}
                    className="h-7 px-2.5 text-[11px] gap-1"
                  >
                    {alreadyExists ? (
                      <CheckCircle2Icon className="h-3 w-3 text-emerald-500" />
                    ) : (
                      <SparklesIcon className="h-3 w-3 text-amber-500" />
                    )}
                    {p.code} · {p.name}
                  </Button>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Grupos detectados no WhatsApp para ativação em 1 clique */}
      {groupsLoaded && groups.length > 0 && canManage && (
        <Card className="border-sky-500/30 bg-sky-500/5">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-sm">
              <TerminalIcon className="h-4 w-4 text-sky-500" />
              Grupos do seu WhatsApp — Ativar Sala de Comando do Mac em 1 clique
            </CardTitle>
            <CardDescription className="text-xs">
              Grupos marcados como <strong>Só você</strong> têm 1 participante (você mesmo) e são o
              jeito mais seguro de mandar comandos no Mac pelo WhatsApp.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {groups.map((g) => {
              const linked = channels.find((c) => c.target_jid === g.id);
              const isSolo = g.participantsCount <= 1;
              const selectedLvl = quickLevelByJid[g.id] ?? linked?.command_level ?? 2;
              const selectedAg =
                quickAgentByJid[g.id] ?? linked?.default_agent_id ?? defaultMacAgentId;
              return (
                <div
                  key={g.id}
                  className="flex flex-col gap-2 rounded-lg border border-border/70 bg-background/80 p-3 text-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-medium truncate">{g.subject}</p>
                      <p className="text-[11px] text-muted-foreground font-mono truncate">{g.id}</p>
                    </div>
                    <Badge
                      variant="outline"
                      className={
                        isSolo
                          ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 shrink-0 text-[10px]"
                          : "border-amber-500/40 bg-amber-500/10 text-amber-600 dark:text-amber-400 shrink-0 text-[10px]"
                      }
                    >
                      {isSolo ? "Só você · Seguro 🔒" : `${g.participantsCount} participantes`}
                    </Badge>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={selectedLvl}
                      onChange={(e) =>
                        setQuickLevelByJid((prev) => ({
                          ...prev,
                          [g.id]: Number(e.target.value) as 1 | 2 | 3,
                        }))
                      }
                      className="h-8 rounded-md border border-input bg-background px-2 text-[11px]"
                    >
                      <option value={1}>Nível 1 · Receitas</option>
                      <option value={2}>Nível 2 · Diagnóstico + Sandbox</option>
                      <option value={3}>Nível 3 · Terminal + 2FA</option>
                    </select>

                    <select
                      value={selectedAg}
                      onChange={(e) =>
                        setQuickAgentByJid((prev) => ({ ...prev, [g.id]: e.target.value }))
                      }
                      className="h-8 min-w-[140px] flex-1 rounded-md border border-input bg-background px-2 text-[11px]"
                    >
                      {agents.map((ag) => (
                        <option key={ag.id} value={ag.id}>
                          {ag.name}
                        </option>
                      ))}
                    </select>

                    <Button
                      type="button"
                      size="sm"
                      variant={linked?.allow_inbound_commands ? "secondary" : "default"}
                      disabled={activatingGroupJid === g.id}
                      onClick={() => handleActivateGroupRoom(g)}
                      className="h-8 gap-1 text-[11px]"
                    >
                      <TerminalIcon className="h-3 w-3" />
                      {activatingGroupJid === g.id
                        ? "Ativando..."
                        : linked?.allow_inbound_commands
                          ? `Atualizar (${linked.code})`
                          : "Ativar Sala"}
                    </Button>
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}

      {/* Lista de janelas configuradas */}
      {channels.length === 0 ? (
        <Card className="border-dashed">
          <CardContent className="py-10 text-center space-y-3">
            <MessageSquarePlusIcon className="h-10 w-10 text-muted-foreground/40 mx-auto" />
            <div className="space-y-1">
              <p className="text-sm font-medium">Nenhuma janela dedicada configurada ainda</p>
              <p className="text-xs text-muted-foreground max-w-md mx-auto">
                Crie um grupo exclusivo no seu WhatsApp e clique em <strong>Nova Janela</strong> ou
                em um dos atalhos acima para começar.
              </p>
            </div>
            {canManage && (
              <Button size="sm" onClick={() => openNewModal()} className="gap-1.5">
                <PlusIcon className="h-4 w-4" />
                Configurar Primeira Janela
              </Button>
            )}
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {channels.map((ch) => (
            <Card key={ch.id} className={!ch.is_active ? "opacity-65" : ""}>
              <CardHeader className="pb-3 flex flex-row items-start justify-between gap-2">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="default" className="font-mono text-[11px]">
                      {ch.code}
                    </Badge>
                    <CardTitle className="text-base truncate">{ch.name}</CardTitle>
                  </div>
                  {ch.description && (
                    <p className="text-xs text-muted-foreground line-clamp-2">{ch.description}</p>
                  )}
                </div>
                <Badge
                  variant="outline"
                  className={
                    ch.is_active
                      ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 shrink-0"
                      : "shrink-0"
                  }
                >
                  {ch.is_active ? "Ativo" : "Pausado"}
                </Badge>
              </CardHeader>

              <CardContent className="space-y-3 text-xs">
                <div className="rounded-md bg-muted/40 p-2.5 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">Destino WhatsApp:</span>
                    <span className="font-mono text-[11px] truncate max-w-[230px]">
                      {ch.target_jid}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">Agente vinculado:</span>
                    <span className="font-medium">
                      {ch.default_agent_name
                        ? `${ch.default_agent_name} (@${ch.default_agent_slug})`
                        : "Qualquer agente autorizado"}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">Assinatura:</span>
                    <span className="truncate max-w-[230px]">
                      {ch.signature_prefix || `[${ch.code}]`}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="secondary" className="text-[11px] gap-1 font-normal">
                    <UsersIcon className="h-3 w-3" />
                    {ch.target_type === "group" ? "Grupo WhatsApp" : "Contato direto"}
                  </Badge>
                  <Badge variant="secondary" className="text-[11px] font-normal">
                    Teto: {ch.rate_limit_per_hour}/hora
                  </Badge>
                  {ch.allow_inbound_commands && (
                    <>
                      <Badge
                        variant="outline"
                        className="text-[11px] gap-1 border-amber-500/30 text-amber-600 dark:text-amber-400"
                      >
                        <ShieldCheckIcon className="h-3 w-3" />
                        {ch.command_level === 3
                          ? "Nível 3 · Terminal + 2FA"
                          : ch.command_level === 2
                            ? "Nível 2 · Diagnóstico + Sandbox"
                            : "Nível 1 · Receitas"}
                      </Badge>
                      <Badge variant="secondary" className="text-[11px] gap-1 font-normal">
                        <LockIcon className="h-3 w-3" />
                        {ch.require_solo_group ? "Só você no grupo 🔒" : "Multiusuário"}
                      </Badge>
                    </>
                  )}
                </div>

                {canManage && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => handleTestSend(ch.code)}
                      disabled={testingCode === ch.code || !ch.is_active}
                      className="gap-1.5 text-xs"
                    >
                      <SendIcon className="h-3.5 w-3.5" />
                      {testingCode === ch.code ? "Enviando..." : "Testar envio"}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => openEditModal(ch)}
                      className="gap-1.5 text-xs"
                    >
                      <PencilIcon className="h-3.5 w-3.5" />
                      Editar
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => handleDelete(ch)}
                      disabled={isPending}
                      className="gap-1 text-xs text-destructive hover:text-destructive"
                    >
                      <Trash2Icon className="h-3.5 w-3.5" />
                      Remover
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {/* Histórico recente de entregas */}
      {deliveries.length > 0 && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-sm">Últimos Avisos Enviados por Janela</CardTitle>
            <CardDescription className="text-xs">
              Auditoria dos últimos disparos feitos pelos agentes em cada canal do WhatsApp.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              {deliveries.slice(0, 12).map((d) => (
                <div
                  key={d.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 px-3 py-2 text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <Badge variant="outline" className="font-mono text-[10px] shrink-0">
                      {d.channel_code || "CANAL"}
                    </Badge>
                    <span className="truncate text-muted-foreground">{d.message_preview}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Badge
                      variant={d.status === "sent" ? "secondary" : "destructive"}
                      className="text-[10px]"
                    >
                      {d.status === "sent"
                        ? "Entregue"
                        : d.status === "rate_limited"
                          ? "Limite/hora"
                          : d.status === "simulated"
                            ? "Ensaio"
                            : "Erro"}
                    </Badge>
                    <span className="text-[11px] text-muted-foreground">
                      {new Date(d.created_at).toLocaleString("pt-BR", {
                        dateStyle: "short",
                        timeStyle: "short",
                      })}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Modal Criar/Editar Janela */}
      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {editingId ? "Editar Janela no WhatsApp" : "Nova Janela no WhatsApp"}
            </DialogTitle>
            <DialogDescription>
              Vincule um grupo ou contato do WhatsApp a um código curto para os agentes enviarem
              informações no lugar certo.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSave} className="space-y-4 pt-1">
            {!editingId && (
              <div className="space-y-1.5">
                <Label className="text-xs">Modelos prontos (opcional)</Label>
                <div className="flex flex-wrap gap-1.5">
                  {CHANNEL_PRESETS.map((p) => (
                    <button
                      key={p.code}
                      type="button"
                      onClick={() => applyPreset(p.code)}
                      className={`rounded-md border px-2 py-1 text-[11px] transition-colors ${
                        code === p.code
                          ? "border-primary bg-primary/10 font-medium text-primary"
                          : "border-border hover:bg-muted/50"
                      }`}
                    >
                      {p.code}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="ch-code" className="text-xs">
                  Código da Janela (ID)
                </Label>
                <Input
                  id="ch-code"
                  value={code}
                  onChange={(e) => setCode(e.target.value.toUpperCase())}
                  placeholder="Ex: MAC-OPS"
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ch-name" className="text-xs">
                  Nome amigável
                </Label>
                <Input
                  id="ch-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Ex: Alertas do Mac"
                  required
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="ch-desc" className="text-xs">
                Para que serve essa janela (opcional)
              </Label>
              <Input
                id="ch-desc"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Ex: Logs do sistema, containers Docker e alertas críticos"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="ch-type" className="text-xs">
                  Tipo de janela
                </Label>
                <select
                  id="ch-type"
                  value={targetType}
                  onChange={(e) => setTargetType(e.target.value as WhatsAppChannelTargetType)}
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-xs"
                >
                  <option value="group">Grupo dedicado no WhatsApp (@g.us)</option>
                  <option value="contact">Contato / Número individual</option>
                  <option value="owner">Meu próprio WhatsApp</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="ch-agent" className="text-xs">
                  Agente dono desta janela (opcional)
                </Label>
                <select
                  id="ch-agent"
                  value={defaultAgentId}
                  onChange={(e) => setDefaultAgentId(e.target.value)}
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-xs"
                >
                  <option value="">Qualquer agente autorizado</option>
                  {agents.map((ag) => (
                    <option key={ag.id} value={ag.id}>
                      {ag.name} (@{ag.slug})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {targetType === "group" && (
              <div className="space-y-2 rounded-md border border-border/70 bg-muted/20 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label className="text-xs">Escolher grupo do WhatsApp conectado</Label>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => handleImportGroups(false)}
                    disabled={loadingGroups}
                    className="h-7 gap-1 text-[11px]"
                  >
                    <DownloadCloudIcon className="h-3 w-3" />
                    {loadingGroups ? "Buscando..." : "Atualizar lista de grupos"}
                  </Button>
                </div>

                {groups.length > 0 ? (
                  <select
                    value={targetJid}
                    onChange={(e) => {
                      const chosen = groups.find((g) => g.id === e.target.value);
                      setTargetJid(e.target.value);
                      if (chosen && !editingId && !name.trim()) {
                        setName(chosen.subject);
                      }
                    }}
                    className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-xs"
                  >
                    <option value="">Selecione um grupo importado...</option>
                    {groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.subject} ({g.participantsCount} participante(s))
                      </option>
                    ))}
                  </select>
                ) : (
                  <p className="text-[11px] text-muted-foreground">
                    Clique em &quot;Atualizar lista de grupos&quot; com o WhatsApp conectado ou cole
                    o JID do grupo abaixo.
                  </p>
                )}

                <div className="space-y-1">
                  <Label htmlFor="ch-jid" className="text-[11px] text-muted-foreground">
                    ID do grupo (@g.us) ou JID manual
                  </Label>
                  <Input
                    id="ch-jid"
                    value={targetJid}
                    onChange={(e) => setTargetJid(e.target.value)}
                    placeholder="Ex: 120363000000000000@g.us"
                    className="font-mono text-xs"
                    required
                  />
                </div>
              </div>
            )}

            {targetType !== "group" && (
              <div className="space-y-1.5">
                <Label htmlFor="ch-phone" className="text-xs">
                  Número de destino com DDI + DDD
                </Label>
                <Input
                  id="ch-phone"
                  value={targetJid}
                  onChange={(e) => setTargetJid(e.target.value)}
                  placeholder="Ex: 5511999998888"
                  required
                />
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="ch-sig" className="text-xs">
                  Prefixo de assinatura na mensagem
                </Label>
                <Input
                  id="ch-sig"
                  value={signaturePrefix}
                  onChange={(e) => setSignaturePrefix(e.target.value)}
                  placeholder="Ex: 🖥️ [Guardião do Mac]"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ch-rate" className="text-xs">
                  Limite msgs/hora
                </Label>
                <Input
                  id="ch-rate"
                  type="number"
                  min={1}
                  max={500}
                  value={rateLimitPerHour}
                  onChange={(e) => setRateLimitPerHour(e.target.value)}
                />
              </div>
            </div>

            {instances.length > 1 && (
              <div className="space-y-1.5">
                <Label htmlFor="ch-inst" className="text-xs">
                  Qual número conectado faz o envio
                </Label>
                <select
                  id="ch-inst"
                  value={instanceId}
                  onChange={(e) => setInstanceId(e.target.value)}
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-xs"
                >
                  <option value="">Número principal do workspace</option>
                  {instances.map((inst) => (
                    <option key={inst.id} value={inst.id}>
                      {inst.instance_name || "WhatsApp"} ({inst.phone_number || inst.session_key})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="space-y-2 pt-1 text-xs">
              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isActive}
                  onChange={(e) => setIsActive(e.target.checked)}
                  className="accent-primary h-4 w-4 mt-0.5"
                />
                <span>Canal ativo para receber disparos dos agentes</span>
              </label>

              {targetType === "group" && (
                <div className="space-y-3 rounded-md border border-border/70 bg-muted/20 p-3">
                  <label className="flex items-start gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={allowInboundCommands}
                      onChange={(e) => setAllowInboundCommands(e.target.checked)}
                      className="accent-primary h-4 w-4 mt-0.5"
                    />
                    <span>
                      Permitir que <strong>você (dono)</strong> envie comandos dentro deste grupo
                      para o agente executar e responder aqui (terceiros sempre são bloqueados).
                    </span>
                  </label>

                  {allowInboundCommands && (
                    <div className="space-y-2.5 border-t border-border/60 pt-2.5">
                      <div className="space-y-1">
                        <Label htmlFor="ch-cmd-level" className="text-xs font-medium">
                          Nível de Poder dos Comandos no Mac
                        </Label>
                        <select
                          id="ch-cmd-level"
                          value={commandLevel}
                          onChange={(e) => setCommandLevel(Number(e.target.value) as 1 | 2 | 3)}
                          className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-xs"
                        >
                          <option value={1}>
                            Nível 1 — Apenas receitas pré-aprovadas (/status, /receitas, /rodar)
                          </option>
                          <option value={2}>
                            Nível 2 — Receitas + Diagnósticos ao vivo + Ler/escrever scripts na
                            sandbox
                          </option>
                          <option value={3}>
                            Nível 3 — Tudo acima + Terminal controlado / Docker / Abrir apps com
                            código CONFIRMAR XXXX (2FA)
                          </option>
                        </select>
                      </div>

                      <label className="flex items-start gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={requireSoloGroup}
                          onChange={(e) => setRequireSoloGroup(e.target.checked)}
                          className="accent-primary h-4 w-4 mt-0.5"
                        />
                        <span>
                          <strong>Trava de segurança (Recomendado):</strong> exigir que{" "}
                          <strong>só você</strong> esteja neste grupo (bloqueia se outra pessoa
                          entrar).
                        </span>
                      </label>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setModalOpen(false)}
                className="text-xs"
              >
                Cancelar
              </Button>
              <Button type="submit" disabled={isPending} className="text-xs">
                {isPending ? "Salvando..." : editingId ? "Salvar alterações" : "Criar Janela"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
