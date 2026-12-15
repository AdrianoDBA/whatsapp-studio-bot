"use client";

import {
  ActivityIcon,
  AlertCircleIcon,
  AlertTriangleIcon,
  CheckCircle2Icon,
  PlugIcon,
  PlusIcon,
  QrCodeIcon,
  RadioIcon,
  RefreshCwIcon,
  RotateCwIcon,
  SmartphoneIcon,
  Trash2Icon,
} from "lucide-react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { BotToggle } from "@/components/whatsapp/bot-toggle";
import { ChannelsManager } from "@/components/whatsapp/channels-manager";
import { InstanceTeamMap, type TeamAgentOption } from "@/components/whatsapp/instance-team-map";
import {
  consultarStatusWhatsAppAction,
  criarInstanciaWhatsAppAction,
  desconectarWhatsAppAction,
  reconectarWhatsAppAction,
  removerInstanciaWhatsAppAction,
  renovarQrWhatsAppAction,
  salvarCloudApiAction,
  salvarNotificacoesDonoAction,
  solicitarQrCodeAction,
  testarResumoDiarioAgoraAction,
  type WhatsAppSessionHealthStatus,
} from "@/lib/whatsapp/actions";
import type { WhatsAppChannel, WhatsAppChannelDelivery } from "@/lib/whatsapp/channel-presets";
import type { InstanceTeamMember } from "@/lib/whatsapp/routing";
import type { WhatsAppInstance } from "@/lib/whatsapp/types";

type Props = {
  orgSlug: string;
  initialInstances: WhatsAppInstance[];
  initialTeams: InstanceTeamMember[];
  initialChannels: WhatsAppChannel[];
  initialDeliveries: WhatsAppChannelDelivery[];
  agents: TeamAgentOption[];
  canManage: boolean;
};

export function WhatsAppClient({
  orgSlug,
  initialInstances,
  initialTeams,
  initialChannels,
  initialDeliveries,
  agents,
  canManage,
}: Props) {
  const router = useRouter();
  const [instances, setInstances] = useState<WhatsAppInstance[]>(initialInstances);
  const [selectedQrInstanceId, setSelectedQrInstanceId] = useState<string | null>(
    initialInstances.find((i) => i.status !== "connected")?.id ?? initialInstances[0]?.id ?? null,
  );
  const [qrMap, setQrMap] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const inst of initialInstances) {
      if (inst.qr_code) initial[inst.id] = inst.qr_code;
    }
    return initial;
  });
  const [isLoading, setIsLoading] = useState(false);
  const [waitingForQr, setWaitingForQr] = useState(false);
  const [healthMap, setHealthMap] = useState<Record<string, WhatsAppSessionHealthStatus>>({});

  // Add new number form
  const [showAddForm, setShowAddForm] = useState(false);
  const [newInstanceName, setNewInstanceName] = useState("");
  const [newInstanceAgentId, setNewInstanceAgentId] = useState<string>(agents[0]?.id ?? "");

  // Cloud API (advanced tab)
  const primary = instances[0] ?? null;
  const [phoneNumberId, setPhoneNumberId] = useState(primary?.cloud_phone_number_id || "");
  const [wabaId, setWabaId] = useState(primary?.cloud_waba_id || "");
  const [accessToken, setAccessToken] = useState(primary?.cloud_access_token || "");
  const [phoneNumber, setPhoneNumber] = useState(primary?.phone_number || "");

  // Owner notifications & background routines
  const [ownerNotifyPhone, setOwnerNotifyPhone] = useState(primary?.owner_notify_phone || "");
  const [notifyHandoff, setNotifyHandoff] = useState(primary?.notify_handoff ?? true);
  const [notifyDailySummary, setNotifyDailySummary] = useState(
    primary?.notify_daily_summary ?? true,
  );
  const [autoRemindersEnabled, setAutoRemindersEnabled] = useState(
    primary?.auto_reminders_enabled ?? true,
  );
  const [autoFollowupEnabled, setAutoFollowupEnabled] = useState(
    primary?.auto_followup_enabled ?? false,
  );

  const selectedQrInstance =
    instances.find((i) => i.id === selectedQrInstanceId) ?? instances[0] ?? null;
  const activeQr = selectedQrInstance ? qrMap[selectedQrInstance.id] || null : null;

  const verificarStatus = useCallback(
    async (instance: WhatsAppInstance | null, silencioso = true) => {
      if (!instance) return false;
      try {
        const res = await consultarStatusWhatsAppAction({
          orgSlug,
          instanceId: instance.id,
          sessionKey: instance.session_key,
        });
        if (res.ok && res.data) {
          const data = res.data;
          setHealthMap((prev) => ({ ...prev, [instance.id]: data }));
          if (data.isConnected) {
            setInstances((prev) =>
              prev.map((item) =>
                item.id === instance.id
                  ? {
                      ...item,
                      status: "connected",
                      phone_number: data.phoneNumber || item.phone_number,
                      qr_code: null,
                    }
                  : item,
              ),
            );
            setQrMap((prev) => {
              const next = { ...prev };
              delete next[instance.id];
              return next;
            });
            if (!silencioso) {
              toast.success(`${instance.instance_name || "WhatsApp"} conectado com sucesso!`);
            }
            return true;
          }
          if (data.status === "disconnected") {
            setInstances((prev) =>
              prev.map((item) =>
                item.id === instance.id && item.status === "connected"
                  ? { ...item, status: "disconnected" }
                  : item,
              ),
            );
          }
          if (data.qrCode) {
            setQrMap((prev) => ({ ...prev, [instance.id]: data.qrCode || "" }));
          }
        }
      } catch {
        // Ignore transient polling error
      }
      return false;
    },
    [orgSlug],
  );

  const didInitialHealthCheck = useRef(false);

  // Check live Gateway health once on mount for all Baileys instances
  useEffect(() => {
    if (didInitialHealthCheck.current) return;
    didInitialHealthCheck.current = true;
    for (const inst of initialInstances) {
      if (inst.provider !== "cloud_api") {
        void verificarStatus(inst, true);
      }
    }
  }, [initialInstances, verificarStatus]);

  // Auto-poll while an instance is waiting for QR generation or scan
  useEffect(() => {
    if (!selectedQrInstance || selectedQrInstance.status === "connected") return;
    if (!qrMap[selectedQrInstance.id] && !waitingForQr) return;

    let cancelled = false;
    const timer = setInterval(async () => {
      if (cancelled) return;
      const done = await verificarStatus(selectedQrInstance, true);
      if (done) setWaitingForQr(false);
    }, 2500);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [selectedQrInstance, qrMap, waitingForQr, verificarStatus]);

  async function handleGerarQr(inst?: WhatsAppInstance) {
    setIsLoading(true);
    try {
      const target = inst ?? selectedQrInstance ?? undefined;
      if (target) setSelectedQrInstanceId(target.id);
      const res = await solicitarQrCodeAction({
        orgSlug,
        instanceId: target?.id,
        sessionKey: target?.session_key,
      });
      if (!res.ok) {
        toast.error(res.error || "Erro ao gerar QR Code.");
      } else if (res.data) {
        if (target && res.data.status === "connected") {
          setWaitingForQr(false);
          setInstances((prev) =>
            prev.map((item) =>
              item.id === target.id ? { ...item, status: "connected", qr_code: null } : item,
            ),
          );
          toast.success("Este WhatsApp já está conectado!");
        } else if (target && res.data.qrCode) {
          setWaitingForQr(false);
          setQrMap((prev) => ({ ...prev, [target.id]: res.data?.qrCode || "" }));
          toast.success("QR Code pronto! Escaneie com o WhatsApp do aparelho.");
        } else {
          setWaitingForQr(true);
          toast.info("Solicitando novo QR Code ao WhatsApp... Aguarde alguns segundos.");
        }
        router.refresh();
      }
    } catch {
      toast.error("Erro inesperado de conexão com o gateway.");
    } finally {
      setIsLoading(false);
    }
  }

  async function handleDesconectar(inst: WhatsAppInstance) {
    if (!confirm(`Desconectar o aparelho "${inst.instance_name || "Principal"}"?`)) return;
    setIsLoading(true);
    try {
      const res = await desconectarWhatsAppAction({
        orgSlug,
        instanceId: inst.id,
        sessionKey: inst.session_key,
      });
      if (res.ok) {
        setInstances((prev) =>
          prev.map((item) =>
            item.id === inst.id
              ? { ...item, status: "disconnected", phone_number: null, qr_code: null }
              : item,
          ),
        );
        toast.success("Aparelho desconectado.");
        router.refresh();
      } else {
        toast.error(res.error || "Erro ao desconectar.");
      }
    } finally {
      setIsLoading(false);
    }
  }

  async function handleReconectar(inst: WhatsAppInstance) {
    setIsLoading(true);
    try {
      const res = await reconectarWhatsAppAction({
        orgSlug,
        instanceId: inst.id,
        sessionKey: inst.session_key,
      });
      if (!res.ok) {
        toast.error(res.error || "Erro ao reconectar.");
        return;
      }
      toast.info("Reconexão iniciada. Verificando status em alguns segundos...");
      setTimeout(() => {
        void verificarStatus(inst, true);
      }, 2500);
    } finally {
      setIsLoading(false);
    }
  }

  async function handleRenovarQr(inst: WhatsAppInstance) {
    if (
      !confirm(
        `Renovar o QR Code de "${inst.instance_name || "Principal"}"? Isso limpa o pareamento atual e gera um novo QR para destravar a sincronização.`,
      )
    ) {
      return;
    }
    setIsLoading(true);
    try {
      setSelectedQrInstanceId(inst.id);
      const res = await renovarQrWhatsAppAction({
        orgSlug,
        instanceId: inst.id,
        sessionKey: inst.session_key,
      });
      if (!res.ok) {
        toast.error(res.error || "Erro ao renovar QR Code.");
        return;
      }
      setInstances((prev) =>
        prev.map((item) =>
          item.id === inst.id
            ? { ...item, status: "qr_ready", phone_number: null, qr_code: res.data?.qrCode || null }
            : item,
        ),
      );
      if (res.data?.qrCode) {
        setQrMap((prev) => ({ ...prev, [inst.id]: res.data?.qrCode || "" }));
        setWaitingForQr(false);
        toast.success("Novo QR Code gerado! Escaneie com o WhatsApp do celular.");
      } else {
        setWaitingForQr(true);
        toast.info("Gerando novo QR Code limpo... Aguarde alguns segundos.");
      }
      router.refresh();
    } finally {
      setIsLoading(false);
    }
  }

  async function handleCriarNumero(e: React.FormEvent) {
    e.preventDefault();
    setIsLoading(true);
    try {
      const res = await criarInstanciaWhatsAppAction({
        orgSlug,
        instanceName: newInstanceName,
        agentId: newInstanceAgentId || null,
      });
      if (!res.ok) {
        toast.error(res.error || "Erro ao adicionar número.");
        return;
      }
      if (!res.data) return;
      toast.success(
        `Número "${newInstanceName}" criado! Clique em Conectar QR Code para vincular o aparelho.`,
      );
      setNewInstanceName("");
      setShowAddForm(false);
      router.refresh();
      // Reload clean state from server
      window.location.reload();
    } finally {
      setIsLoading(false);
    }
  }

  async function handleRemoverNumero(inst: WhatsAppInstance) {
    if (!confirm(`Remover "${inst.instance_name || "este número"}" do workspace?`)) return;
    setIsLoading(true);
    try {
      const res = await removerInstanciaWhatsAppAction({ orgSlug, instanceId: inst.id });
      if (!res.ok) {
        toast.error(res.error || "Erro ao remover número.");
        return;
      }
      setInstances((prev) => prev.filter((item) => item.id !== inst.id));
      toast.success("Número removido.");
      router.refresh();
    } finally {
      setIsLoading(false);
    }
  }

  async function handleSalvarCloudApi(e: React.FormEvent) {
    e.preventDefault();
    setIsLoading(true);
    try {
      const res = await salvarCloudApiAction({
        orgSlug,
        input: {
          phoneNumberId,
          wabaId,
          accessToken,
          phoneNumber,
          sessionKey: primary?.session_key,
        },
      });
      if (res.ok) {
        toast.success("Credenciais da Meta Cloud API salvas!");
        router.refresh();
      } else {
        toast.error(res.error || "Falha ao validar credenciais.");
      }
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <Tabs defaultValue="numeros" className="space-y-6">
      <TabsList className="grid w-full max-w-2xl grid-cols-3">
        <TabsTrigger value="numeros" className="gap-1.5 text-xs">
          <QrCodeIcon className="h-3.5 w-3.5" />
          Números &amp; Notificações
        </TabsTrigger>
        <TabsTrigger value="janelas" className="gap-1.5 text-xs">
          <RadioIcon className="h-3.5 w-3.5" />
          Janelas por Agente ({initialChannels.length})
        </TabsTrigger>
        <TabsTrigger value="avancado" className="gap-1.5 text-xs">
          <PlugIcon className="h-3.5 w-3.5" />
          Avançado (Cloud API)
        </TabsTrigger>
      </TabsList>

      {/* Tab 1: Números Conectados + QR Code + Notificações */}
      <TabsContent value="numeros" className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold text-base">Aparelhos Conectados ({instances.length})</h2>
            <p className="text-xs text-muted-foreground">
              Cada número pode ter um agente exclusivo (ex: Recepção no principal, Vendas em outro
              número).
            </p>
          </div>
          {canManage && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setShowAddForm((v) => !v)}
              className="gap-1.5 text-xs"
            >
              <PlusIcon className="h-3.5 w-3.5" />
              Adicionar Outro Número
            </Button>
          )}
        </div>

        {showAddForm && canManage && (
          <Card className="border-primary/40 bg-primary/5">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">Novo Número de WhatsApp no Workspace</CardTitle>
              <CardDescription className="text-xs">
                Crie um novo canal e escolha qual agente responderá mensagens enviadas para ele.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form
                onSubmit={handleCriarNumero}
                className="grid grid-cols-1 gap-3 sm:grid-cols-3 items-end"
              >
                <div className="space-y-1.5">
                  <Label className="text-xs">Nome de identificação</Label>
                  <Input
                    value={newInstanceName}
                    onChange={(e) => setNewInstanceName(e.target.value)}
                    placeholder="Ex: Comercial / Suporte"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs">Agente responsável</Label>
                  <select
                    value={newInstanceAgentId}
                    onChange={(e) => setNewInstanceAgentId(e.target.value)}
                    className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-xs"
                  >
                    <option value="">Padrão do workspace (Atendimento)</option>
                    {agents.map((ag) => (
                      <option key={ag.id} value={ag.id}>
                        {ag.name} (@{ag.slug})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex gap-2">
                  <Button type="submit" disabled={isLoading} className="flex-1 text-xs">
                    {isLoading ? "Criando..." : "Criar Canal"}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setShowAddForm(false)}
                    className="text-xs"
                  >
                    Cancelar
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>
        )}

        {/* Lista limpa de instâncias */}
        {instances.length === 0 ? (
          <Card className="border-dashed">
            <CardContent className="py-10 text-center space-y-3">
              <SmartphoneIcon className="h-10 w-10 text-muted-foreground/40 mx-auto" />
              <p className="text-sm font-medium">Nenhum WhatsApp conectado ainda</p>
              <Button
                onClick={() => handleGerarQr()}
                disabled={isLoading}
                className="bg-emerald-600 hover:bg-emerald-700 text-white gap-1.5"
              >
                <QrCodeIcon className="h-4 w-4" />
                Conectar WhatsApp Principal
              </Button>
            </CardContent>
          </Card>
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {instances.map((inst) => {
              const isConn = inst.status === "connected";
              const health = healthMap[inst.id];
              const isSyncStuck = Boolean(
                isConn && health && (health.syncStuck || health.needsQrRepair),
              );
              const isRealtimeOk = Boolean(
                isConn && health?.wsOpen && health.receivedPendingNotifications && !isSyncStuck,
              );
              return (
                <Card key={inst.id} className="border-border/80">
                  <CardHeader className="pb-3 flex flex-row items-start justify-between gap-2">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <SmartphoneIcon className="h-4 w-4 text-emerald-500 shrink-0" />
                        <CardTitle className="text-base truncate">
                          {inst.instance_name || "WhatsApp Principal"}
                        </CardTitle>
                      </div>
                      <p className="font-mono text-xs text-muted-foreground">
                        {inst.phone_number || "Aguardando leitura do QR Code"}
                      </p>
                    </div>
                    {isConn ? (
                      <Badge
                        variant="outline"
                        className="bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30 gap-1 shrink-0"
                      >
                        <CheckCircle2Icon className="h-3.5 w-3.5" />
                        Conectado
                      </Badge>
                    ) : (
                      <Badge
                        variant="outline"
                        className="bg-amber-500/10 text-amber-600 border-amber-500/30 gap-1 shrink-0"
                      >
                        <AlertCircleIcon className="h-3.5 w-3.5" />
                        Desconectado
                      </Badge>
                    )}
                  </CardHeader>

                  <CardContent className="space-y-4">
                    {isConn && health && (
                      <div className="space-y-2">
                        {isSyncStuck ? (
                          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-300 space-y-2">
                            <div className="flex items-start gap-2 font-medium">
                              <AlertTriangleIcon className="h-4 w-4 shrink-0 mt-0.5 text-amber-500" />
                              <span>
                                Fila offline do WhatsApp travada — mensagens novas podem não chegar
                                no celular.
                              </span>
                            </div>
                            <p className="text-[11px] opacity-90">
                              Clique em &quot;Renovar QR Code&quot; para criar um pareamento limpo
                              (seus contatos continuam salvos).
                            </p>
                          </div>
                        ) : isRealtimeOk ? (
                          <div className="flex items-center justify-between rounded-md border border-emerald-500/25 bg-emerald-500/5 px-2.5 py-1.5 text-[11px] text-emerald-600 dark:text-emerald-400">
                            <span className="flex items-center gap-1.5 font-medium">
                              <ActivityIcon className="h-3.5 w-3.5" />
                              Sincronizado em tempo real
                            </span>
                            {health.decryptFailures > 0 && (
                              <span className="text-[10px] text-muted-foreground">
                                Falhas E2E: {health.decryptFailures}
                              </span>
                            )}
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5 rounded-md border border-border/60 bg-muted/30 px-2.5 py-1.5 text-[11px] text-muted-foreground">
                            <RefreshCwIcon className="h-3 w-3 animate-spin" />
                            {health.wsOpen
                              ? "Sincronizando fila inicial do WhatsApp..."
                              : "Verificando conexão com o Gateway..."}
                          </div>
                        )}
                      </div>
                    )}

                    <InstanceTeamMap
                      orgSlug={orgSlug}
                      instanceId={inst.id}
                      legacyAgentId={inst.agent_id}
                      inactivityResetHours={inst.inactivity_reset_hours ?? 12}
                      humanTakeoverPauseMinutes={inst.human_takeover_pause_minutes ?? 120}
                      team={initialTeams.filter((t) => t.instanceId === inst.id)}
                      availableAgents={agents}
                      canManage={canManage}
                    />

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-3">
                      <BotToggle
                        orgSlug={orgSlug}
                        instanceId={inst.id}
                        initialEnabled={inst.bot_enabled}
                        variant="compact"
                      />

                      <div className="flex flex-wrap items-center gap-1.5">
                        {isConn ? (
                          <>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => handleReconectar(inst)}
                              disabled={isLoading}
                              title="Reiniciar WebSocket mantendo pareamento"
                              className="h-7 text-xs gap-1"
                            >
                              <RotateCwIcon className="h-3 w-3" />
                              Reconectar
                            </Button>
                            <Button
                              variant={isSyncStuck ? "default" : "outline"}
                              size="sm"
                              onClick={() => handleRenovarQr(inst)}
                              disabled={isLoading}
                              className={
                                isSyncStuck
                                  ? "h-7 text-xs gap-1 bg-amber-600 hover:bg-amber-700 text-white"
                                  : "h-7 text-xs gap-1"
                              }
                            >
                              <QrCodeIcon className="h-3 w-3" />
                              Renovar QR Code
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => handleDesconectar(inst)}
                              disabled={isLoading}
                              className="h-7 text-xs text-destructive hover:text-destructive"
                            >
                              Desconectar
                            </Button>
                          </>
                        ) : (
                          <Button
                            size="sm"
                            onClick={() => handleGerarQr(inst)}
                            disabled={isLoading}
                            className="h-7 text-xs bg-emerald-600 hover:bg-emerald-700 text-white gap-1"
                          >
                            <QrCodeIcon className="h-3.5 w-3.5" />
                            Gerar QR Code
                          </Button>
                        )}
                        {canManage && instances.length > 1 && (
                          <Button
                            size="icon"
                            variant="ghost"
                            disabled={isLoading}
                            onClick={() => handleRemoverNumero(inst)}
                            title="Remover número"
                            className="h-7 w-7 text-muted-foreground hover:text-destructive"
                          >
                            <Trash2Icon className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}

        {/* Área do QR Code ativo (apenas quando o selecionado não está conectado) */}
        {selectedQrInstance && selectedQrInstance.status !== "connected" && (
          <Card className="border-border/70">
            <CardHeader>
              <CardTitle className="text-base">
                Conectar "{selectedQrInstance.instance_name || "WhatsApp"}" por QR Code
              </CardTitle>
              <CardDescription className="text-xs">
                No WhatsApp do celular: Menu (⋮) / Configurações → Aparelhos conectados → Conectar
                um aparelho.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col items-center justify-center py-6 space-y-3">
              {activeQr ? (
                <>
                  <div className="bg-white p-3 rounded-lg border shadow-sm">
                    <Image
                      src={
                        activeQr.startsWith("data:")
                          ? activeQr
                          : `data:image/png;base64,${activeQr}`
                      }
                      alt="QR Code WhatsApp"
                      width={208}
                      height={208}
                      unoptimized
                      className="w-52 h-52 object-contain"
                    />
                  </div>
                  <p className="text-xs text-muted-foreground animate-pulse">
                    Aguardando leitura pelo celular...
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => verificarStatus(selectedQrInstance, false)}
                    disabled={isLoading}
                    className="gap-1.5 text-xs"
                  >
                    <RefreshCwIcon className="h-3.5 w-3.5" />
                    Verificar Conexão Agora
                  </Button>
                </>
              ) : (
                <Button
                  onClick={() => handleGerarQr(selectedQrInstance)}
                  disabled={isLoading}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white gap-1.5"
                >
                  <QrCodeIcon className="h-4 w-4" />
                  Gerar QR Code de Conexão
                </Button>
              )}
            </CardContent>
          </Card>
        )}

        {/* Alertas do Responsável e Rotinas Automáticas */}
        <Card className="border-border/70">
          <CardHeader>
            <CardTitle className="text-base">
              Alertas do Responsável &amp; Rotinas Automáticas
            </CardTitle>
            <CardDescription className="text-xs">
              Defina seu WhatsApp pessoal/gerencial para receber avisos de transbordo, resumo diário
              às 19h e lembretes para clientes.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setIsLoading(true);
                const res = await salvarNotificacoesDonoAction({
                  orgSlug,
                  ownerNotifyPhone,
                  notifyHandoff,
                  notifyDailySummary,
                  autoRemindersEnabled,
                  autoFollowupEnabled,
                });
                setIsLoading(false);
                if (res.ok) toast.success("Preferências de notificação salvas!");
                else toast.error(res.error || "Erro ao salvar preferências.");
              }}
              className="space-y-4 max-w-xl"
            >
              <div className="space-y-1.5">
                <Label htmlFor="ownerNotifyPhone" className="text-xs">
                  WhatsApp do Responsável (DDI + DDD + número)
                </Label>
                <Input
                  id="ownerNotifyPhone"
                  value={ownerNotifyPhone}
                  onChange={(e) => setOwnerNotifyPhone(e.target.value)}
                  placeholder="Ex: 5511999998888"
                />
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 text-xs">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={notifyHandoff}
                    onChange={(e) => setNotifyHandoff(e.target.checked)}
                    className="accent-primary h-4 w-4"
                  />
                  Avisar quando pedir humano
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={notifyDailySummary}
                    onChange={(e) => setNotifyDailySummary(e.target.checked)}
                    className="accent-primary h-4 w-4"
                  />
                  Resumo diário às 19h
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoRemindersEnabled}
                    onChange={(e) => setAutoRemindersEnabled(e.target.checked)}
                    className="accent-primary h-4 w-4"
                  />
                  Lembretes 24h e 2h antes
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoFollowupEnabled}
                    onChange={(e) => setAutoFollowupEnabled(e.target.checked)}
                    className="accent-primary h-4 w-4"
                  />
                  Follow-up 24h para leads
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" disabled={isLoading} variant="outline" size="sm">
                  {isLoading ? "Salvando..." : "Salvar Preferências"}
                </Button>
                <Button
                  type="button"
                  disabled={isLoading}
                  variant="secondary"
                  size="sm"
                  onClick={async () => {
                    setIsLoading(true);
                    try {
                      const res = await testarResumoDiarioAgoraAction(orgSlug);
                      if (!res.ok) {
                        toast.error(res.error || "Não foi possível enviar o resumo de teste.");
                        return;
                      }
                      toast.success("Resumo diário enviado agora para o WhatsApp do responsável!");
                    } finally {
                      setIsLoading(false);
                    }
                  }}
                >
                  Testar Resumo 19h Agora
                </Button>
              </div>
              <p className="text-[11px] text-muted-foreground">
                Ao salvar com &quot;Resumo diário às 19h&quot; marcado, a automação das 19:00 passa
                automaticamente para o modo real.
              </p>
            </form>
          </CardContent>
        </Card>
      </TabsContent>

      {/* Tab 2: Janelas Separadas por Agente / Código */}
      <TabsContent value="janelas">
        <ChannelsManager
          orgSlug={orgSlug}
          initialChannels={initialChannels}
          initialDeliveries={initialDeliveries}
          agents={agents}
          instances={instances}
          canManage={canManage}
        />
      </TabsContent>

      {/* Tab 3: Meta Cloud API Oficial (avançado) */}
      <TabsContent value="avancado">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Meta Cloud API Oficial (Avançado)</CardTitle>
            <CardDescription className="text-xs">
              Opcional: use somente se sua empresa utilizar a API oficial da Meta em vez do QR Code
              local.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSalvarCloudApi} className="space-y-4 max-w-xl">
              <div className="space-y-1.5">
                <Label htmlFor="phoneNumberId" className="text-xs">
                  Phone Number ID da Meta
                </Label>
                <Input
                  id="phoneNumberId"
                  value={phoneNumberId}
                  onChange={(e) => setPhoneNumberId(e.target.value)}
                  placeholder="Ex: 109283746592837"
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="wabaId" className="text-xs">
                  WhatsApp Business Account ID (WABA ID)
                </Label>
                <Input
                  id="wabaId"
                  value={wabaId}
                  onChange={(e) => setWabaId(e.target.value)}
                  placeholder="Ex: 928374659283746"
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="accessToken" className="text-xs">
                  Token de Acesso Permanente
                </Label>
                <Input
                  id="accessToken"
                  type="password"
                  value={accessToken}
                  onChange={(e) => setAccessToken(e.target.value)}
                  placeholder="EAA..."
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="phoneNumber" className="text-xs">
                  Número de Telefone (opcional)
                </Label>
                <Input
                  id="phoneNumber"
                  value={phoneNumber}
                  onChange={(e) => setPhoneNumber(e.target.value)}
                  placeholder="Ex: +55 (11) 98765-4321"
                />
              </div>
              <Button type="submit" disabled={isLoading}>
                {isLoading ? "Salvando..." : "Salvar Configuração Meta"}
              </Button>
            </form>
          </CardContent>
        </Card>
      </TabsContent>
    </Tabs>
  );
}
