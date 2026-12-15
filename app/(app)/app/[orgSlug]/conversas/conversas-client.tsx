"use client";

import {
  BellIcon,
  BellOffIcon,
  BotIcon,
  CheckCircle2Icon,
  DownloadIcon,
  ExternalLinkIcon,
  MessageSquareIcon,
  PauseCircleIcon,
  PlayCircleIcon,
  SaveIcon,
  SearchIcon,
  SendIcon,
  ShieldAlertIcon,
  Undo2Icon,
  UserCheckIcon,
  UserIcon,
  VolumeXIcon,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { classificarContatoRapidoAction } from "@/lib/contacts/actions";
import {
  CONTACT_CATEGORY_LABELS,
  type ContactBotMode,
  type ContactCategory,
} from "@/lib/contacts/schema";
import {
  alternarPausaContatoAction,
  atualizarLeadCrmAction,
  devolverParaRecepcaoAction,
  enviarMensagemManualAction,
  resolverTransbordoAction,
  silenciarContatoParaSempreAction,
  trocarAgenteConversaAction,
} from "@/lib/whatsapp/conversations-actions";
import { LEAD_STAGES, type LeadStage } from "@/lib/whatsapp/conversations-schema";
import type { Tables } from "@/types/supabase";

type Conversation = Tables<"whatsapp_conversations">;
type Message = Tables<"whatsapp_messages">;

const LEAD_STAGE_LABEL: Record<LeadStage, string> = {
  novo: "Novo",
  orcamento: "Orçamento",
  agendado: "Agendado",
  concluido: "Concluído",
  perdido: "Perdido",
};

const LEAD_STAGE_STYLE: Record<LeadStage, string> = {
  novo: "border-sky-500/40 text-sky-600",
  orcamento: "border-amber-500/40 text-amber-600",
  agendado: "border-emerald-500/40 text-emerald-600",
  concluido: "border-primary/40 text-primary",
  perdido: "border-muted-foreground/40 text-muted-foreground",
};

function playHandoffAlertSound() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.setValueAtTime(1046.5, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.36);
  } catch {
    // Ignore browser audio autoplay restrictions
  }
}

function escapeCsvCell(value: string | null | undefined): string {
  const s = (value ?? "").replace(/"/g, '""').replace(/\r?\n/g, " ");
  return `"${s}"`;
}

function getPauseBadgeInfo(conv: Conversation): {
  label: string;
  badgeClass: string;
  bannerClass: string;
  titleText: string;
  description: string;
} {
  if (conv.pause_reason === "bot_loop") {
    return {
      label: "Bot/Loop bloqueado",
      badgeClass: "border-rose-500/50 text-rose-600 dark:text-rose-400 bg-rose-500/10",
      bannerClass: "border-rose-500/35 bg-rose-500/10 text-rose-700 dark:text-rose-300",
      titleText: "Bot/Loop bloqueado automaticamente:",
      description:
        conv.pause_detail ||
        "O sistema detectou outro robô ou repetição e silenciou esta conversa para evitar loop.",
    };
  }

  if (conv.pause_reason === "human_takeover") {
    const untilMs = conv.bot_paused_until ? Date.parse(conv.bot_paused_until) : 0;
    const isFuture = Number.isFinite(untilMs) && untilMs > Date.now();
    const hhmm = isFuture
      ? new Date(untilMs).toLocaleTimeString("pt-BR", {
          hour: "2-digit",
          minute: "2-digit",
        })
      : null;

    return {
      label: hhmm ? `Você assumiu (volta ${hhmm})` : "Você assumiu",
      badgeClass: "border-sky-500/50 text-sky-600 dark:text-sky-400 bg-sky-500/10",
      bannerClass: "border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300",
      titleText: hhmm
        ? `Você assumiu o atendimento (retorna às ${hhmm}):`
        : "Você assumiu o atendimento:",
      description:
        conv.pause_detail ||
        "Enquanto você conversa pelo celular ou painel, a IA permanece em pausa automática.",
    };
  }

  return {
    label: "Pausado",
    badgeClass: "border-amber-500/40 text-amber-500",
    bannerClass: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
    titleText: "IA pausada neste contato:",
    description:
      conv.pause_detail || "A secretária não responderá novas mensagens até você reativar.",
  };
}

type AgentOption = {
  id: string;
  name: string;
  slug: string;
  status: string;
};

type ContactLite = {
  id: string;
  phone: string;
  phone_last8: string | null;
  name: string;
  nickname: string | null;
  category: string;
  relationship_label: string | null;
  bot_mode: string;
};

type Props = {
  orgSlug: string;
  initialConversations: Conversation[];
  initialMessages: Message[];
  agents: AgentOption[];
  initialContacts: ContactLite[];
};

export function ConversasClient({
  orgSlug,
  initialConversations,
  initialMessages,
  agents,
  initialContacts,
}: Props) {
  const router = useRouter();
  const [conversations, setConversations] = useState(initialConversations);
  const [messages, setMessages] = useState(initialMessages);
  const [contacts, setContacts] = useState(initialContacts);
  const [selectedId, setSelectedId] = useState<string | null>(initialConversations[0]?.id ?? null);
  const [filter, setFilter] = useState<"all" | "handoff" | "paused">("all");
  const [stageFilter, setStageFilter] = useState<LeadStage | "all">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [liveOk, setLiveOk] = useState(true);
  const [replyText, setReplyText] = useState("");
  const [pauseOnManualReply, setPauseOnManualReply] = useState(true);
  const [leadNotesDraft, setLeadNotesDraft] = useState("");
  const [isPending, startTransition] = useTransition();

  const knownHandoffsRef = useRef<Set<string>>(
    new Set(initialConversations.filter((c) => c.handoff_status === "requested").map((c) => c.id)),
  );

  const pollInbox = useCallback(async () => {
    if (typeof document !== "undefined" && document.visibilityState !== "visible") {
      return;
    }
    try {
      const res = await fetch(`/api/whatsapp/inbox?orgSlug=${encodeURIComponent(orgSlug)}`, {
        cache: "no-store",
      });
      if (!res.ok) {
        setLiveOk(false);
        return;
      }
      const data = (await res.json()) as {
        ok?: boolean;
        conversations?: Conversation[];
        messages?: Message[];
      };
      if (!data.ok || !data.conversations || !data.messages) return;
      setLiveOk(true);

      const newHandoffs = data.conversations.filter(
        (c) => c.handoff_status === "requested" && !knownHandoffsRef.current.has(c.id),
      );
      const firstHandoff = newHandoffs[0];
      if (firstHandoff) {
        for (const h of newHandoffs) {
          knownHandoffsRef.current.add(h.id);
        }
        if (soundEnabled) playHandoffAlertSound();
        toast.info(
          `${firstHandoff.contact_name || firstHandoff.contact_phone} pediu atendimento humano!`,
        );
      }

      setConversations(data.conversations);
      setMessages(data.messages);
    } catch {
      setLiveOk(false);
    }
  }, [orgSlug, soundEnabled]);

  useEffect(() => {
    const id = setInterval(() => {
      void pollInbox();
    }, 3500);
    return () => clearInterval(id);
  }, [pollInbox]);

  const filteredConversations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return conversations.filter((c) => {
      if (
        filter === "handoff" &&
        c.handoff_status !== "requested" &&
        c.handoff_status !== "in_progress"
      ) {
        return false;
      }
      if (filter === "paused" && !c.bot_paused) {
        return false;
      }
      if (stageFilter !== "all" && c.lead_stage !== stageFilter) {
        return false;
      }
      if (q) {
        const hay =
          `${c.contact_name ?? ""} ${c.contact_phone} ${c.last_message_preview ?? ""} ${c.lead_notes ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [conversations, filter, stageFilter, searchQuery]);

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === selectedId) ?? filteredConversations[0] ?? null,
    [conversations, filteredConversations, selectedId],
  );

  useEffect(() => {
    setLeadNotesDraft(activeConversation?.lead_notes ?? "");
  }, [activeConversation?.lead_notes]);

  const activeMessages = useMemo(() => {
    if (!activeConversation) return [];
    return messages.filter((m) => m.conversation_id === activeConversation.id);
  }, [activeConversation, messages]);

  const handoffCount = conversations.filter((c) => c.handoff_status === "requested").length;

  function handleTogglePause(conv: Conversation) {
    const nextPaused = !conv.bot_paused;
    startTransition(async () => {
      const res = await alternarPausaContatoAction({
        orgSlug,
        conversationId: conv.id,
        botPaused: nextPaused,
      });
      if (!res.ok) {
        toast.error(res.error || "Erro ao atualizar pausa do contato.");
        return;
      }
      setConversations((prev) =>
        prev.map((c) =>
          c.id === conv.id
            ? {
                ...c,
                bot_paused: nextPaused,
                bot_paused_until: null,
                pause_reason: nextPaused ? "manual" : null,
                pause_detail: nextPaused ? "Pausado manualmente na Inbox" : null,
                handoff_status: nextPaused ? "in_progress" : "resolved",
              }
            : c,
        ),
      );
      toast.success(
        nextPaused
          ? "Bot pausado para este contato. Você pode responder manualmente."
          : "Bot reativado para este contato.",
      );
      router.refresh();
    });
  }

  function handleSilenceForever(conv: Conversation) {
    startTransition(async () => {
      const res = await silenciarContatoParaSempreAction({
        orgSlug,
        conversationId: conv.id,
      });
      if (!res.ok) {
        toast.error(res.error || "Não foi possível silenciar este contato.");
        return;
      }
      setConversations((prev) =>
        prev.map((c) =>
          c.id === conv.id
            ? {
                ...c,
                bot_paused: true,
                bot_paused_until: null,
                pause_reason: "bot_loop",
                pause_detail: "Silenciado permanentemente na Inbox",
              }
            : c,
        ),
      );
      const last8 = conv.contact_phone.replace(/\D/g, "").slice(-8);
      setContacts((prev) => {
        const exists = prev.some((ct) => (ct.phone_last8 || ct.phone.slice(-8)) === last8);
        if (exists) {
          return prev.map((ct) =>
            (ct.phone_last8 || ct.phone.slice(-8)) === last8
              ? { ...ct, bot_mode: "silencioso" }
              : ct,
          );
        }
        return [
          ...prev,
          {
            id: `local-${Date.now()}`,
            phone: conv.contact_phone,
            phone_last8: last8 || null,
            name: conv.contact_name || conv.contact_phone,
            nickname: null,
            category: "outro",
            relationship_label: null,
            bot_mode: "silencioso",
          },
        ];
      });
      toast.success("Contato marcado como Silencioso permanentemente.");
      router.refresh();
    });
  }

  function handleResolveHandoff(conv: Conversation, reativarBot: boolean) {
    startTransition(async () => {
      const res = await resolverTransbordoAction({
        orgSlug,
        conversationId: conv.id,
        reativarBot,
      });
      if (!res.ok) {
        toast.error(res.error || "Erro ao resolver atendimento.");
        return;
      }
      setConversations((prev) =>
        prev.map((c) =>
          c.id === conv.id
            ? {
                ...c,
                handoff_status: "resolved",
                bot_paused: !reativarBot,
                ...(reativarBot
                  ? { bot_paused_until: null, pause_reason: null, pause_detail: null }
                  : { bot_paused_until: null, pause_reason: "handoff" }),
              }
            : c,
        ),
      );
      toast.success("Transbordo marcado como resolvido!");
      router.refresh();
    });
  }

  function handleSaveLeadCrm(conv: Conversation, nextStage: LeadStage, notes: string) {
    startTransition(async () => {
      const res = await atualizarLeadCrmAction({
        orgSlug,
        conversationId: conv.id,
        leadStage: nextStage,
        leadNotes: notes,
      });
      if (!res.ok) {
        toast.error(res.error || "Erro ao atualizar CRM do lead.");
        return;
      }
      setConversations((prev) =>
        prev.map((c) =>
          c.id === conv.id ? { ...c, lead_stage: nextStage, lead_notes: notes.trim() || null } : c,
        ),
      );
      toast.success("Funil e anotações do lead atualizados!");
    });
  }

  function handleSwitchAgent(conv: Conversation, agentId: string) {
    const nextAgentId = agentId || null;
    startTransition(async () => {
      const res = await trocarAgenteConversaAction({
        orgSlug,
        conversationId: conv.id,
        agentId: nextAgentId,
      });
      if (!res.ok) {
        toast.error(res.error || "Não foi possível trocar o agente.");
        return;
      }
      setConversations((prev) =>
        prev.map((c) => (c.id === conv.id ? { ...c, active_agent_id: nextAgentId } : c)),
      );
      const agentName = agents.find((a) => a.id === nextAgentId)?.name ?? "Padrão";
      toast.success(`Conversa atribuída ao agente "${agentName}".`);
    });
  }

  function handleReturnToReception(conv: Conversation) {
    startTransition(async () => {
      const res = await devolverParaRecepcaoAction({
        orgSlug,
        conversationId: conv.id,
      });
      if (!res.ok) {
        toast.error(res.error || "Não foi possível devolver para a recepção.");
        return;
      }
      const nextId = res.data?.entryAgentId ?? null;
      setConversations((prev) =>
        prev.map((c) => (c.id === conv.id ? { ...c, active_agent_id: nextId } : c)),
      );
      toast.success(`Conversa devolvida para ${res.data?.entryAgentName ?? "Recepção"}.`);
    });
  }

  function findContactForPhone(phone: string): ContactLite | undefined {
    const digits = phone.replace(/\D/g, "");
    const last8 = digits.slice(-8);
    const candidates = contacts.filter(
      (c) => c.phone === digits || (last8.length === 8 && c.phone_last8 === last8),
    );
    if (candidates.length === 0) return undefined;
    const isClassified = (c: ContactLite) =>
      c.category === "familiar" ||
      c.category === "amigo" ||
      c.category === "colega" ||
      c.bot_mode === "pessoal" ||
      c.bot_mode === "avisar_dono" ||
      c.bot_mode === "silencioso" ||
      Boolean(c.relationship_label?.trim());
    return (
      candidates.find((c) => isClassified(c) && c.phone === digits) ??
      candidates.find((c) => isClassified(c)) ??
      candidates.find((c) => c.phone === digits) ??
      candidates[0]
    );
  }

  function handleQuickClassify(conv: Conversation, modeKey: string) {
    const [catRaw, botRaw, relRaw] = modeKey.split(":");
    const category = (catRaw || "outro") as ContactCategory;
    const botMode = (botRaw || "comercial") as ContactBotMode;
    const relationshipLabel = relRaw?.trim() || "";
    startTransition(async () => {
      const res = await classificarContatoRapidoAction({
        orgSlug,
        phone: conv.contact_phone,
        name: conv.contact_name || conv.contact_phone,
        category,
        botMode,
        relationshipLabel,
      });
      if (!res.ok) {
        toast.error(res.error || "Não foi possível classificar o contato.");
        return;
      }
      const digits = conv.contact_phone.replace(/\D/g, "");
      setContacts((prev) => {
        const idx = prev.findIndex((c) => c.phone === digits || c.phone_last8 === digits.slice(-8));
        const nextRow: ContactLite = {
          id: idx >= 0 ? (prev[idx]?.id ?? digits) : digits,
          phone: digits,
          phone_last8: digits.slice(-8),
          name: conv.contact_name || conv.contact_phone,
          nickname: idx >= 0 ? (prev[idx]?.nickname ?? null) : null,
          category,
          relationship_label:
            relationshipLabel || (idx >= 0 ? (prev[idx]?.relationship_label ?? null) : null),
          bot_mode: botMode,
        };
        if (idx >= 0) return prev.map((c, i) => (i === idx ? nextRow : c));
        return [...prev, nextRow];
      });
      toast.success(
        `Contato marcado como ${relationshipLabel || CONTACT_CATEGORY_LABELS[category]}.`,
      );
    });
  }

  function handleExportCsv() {
    const header = [
      "Nome",
      "Telefone",
      "Estágio",
      "Bot Pausado",
      "Transbordo",
      "Última Mensagem",
      "Anotações",
    ];
    const rows = filteredConversations.map((c) => [
      escapeCsvCell(c.contact_name || c.contact_phone),
      escapeCsvCell(`+${c.contact_phone}`),
      escapeCsvCell(LEAD_STAGE_LABEL[(c.lead_stage as LeadStage) || "novo"] ?? c.lead_stage),
      escapeCsvCell(c.bot_paused ? "Sim" : "Não"),
      escapeCsvCell(c.handoff_status),
      escapeCsvCell(c.last_message_preview),
      escapeCsvCell(c.lead_notes),
    ]);
    const csv = [header.join(","), ...rows.map((r) => r.join(","))].join("\n");
    const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `leads-whatsapp-${orgSlug}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function handleSendReply(e: React.FormEvent) {
    e.preventDefault();
    if (!activeConversation || !replyText.trim()) return;
    const textToSend = replyText.trim();

    startTransition(async () => {
      const res = await enviarMensagemManualAction({
        orgSlug,
        conversationId: activeConversation.id,
        mensagem: textToSend,
        pausarBot: pauseOnManualReply,
      });
      if (!res.ok) {
        toast.error(res.error || "Não foi possível enviar a mensagem.");
        return;
      }
      const nowIso = new Date().toISOString();
      const optimisticMsgs: Message[] = [
        {
          id: res.data?.messageId ?? `local-${Date.now()}`,
          organization_id: activeConversation.organization_id,
          conversation_id: activeConversation.id,
          direction: "outbound",
          sender_type: "human",
          content: textToSend,
          provider_msg_id: null,
          agent_run_id: null,
          agent_id: null,
          agent_name: null,
          created_at: nowIso,
        },
      ];
      if (res.data?.aiReply) {
        optimisticMsgs.push({
          id: res.data.aiReply.id,
          organization_id: activeConversation.organization_id,
          conversation_id: activeConversation.id,
          direction: "outbound",
          sender_type: "ai",
          content: res.data.aiReply.content,
          provider_msg_id: null,
          agent_run_id: res.data.aiReply.agentRunId,
          agent_id: res.data.aiReply.agentId,
          agent_name: res.data.aiReply.agentName,
          created_at: res.data.aiReply.createdAt,
        });
      }
      setMessages((prev) => [...prev, ...optimisticMsgs]);
      const didPause = Boolean(res.data?.botPaused);
      setConversations((prev) =>
        prev.map((c) =>
          c.id === activeConversation.id
            ? {
                ...c,
                bot_paused: didPause ? true : c.bot_paused,
                pause_reason: didPause ? "human_takeover" : c.pause_reason,
                pause_detail: didPause ? "Você respondeu manualmente pela Inbox" : c.pause_detail,
                last_message_preview: (res.data?.aiReply?.content ?? textToSend).slice(0, 200),
                last_message_at: res.data?.aiReply?.createdAt ?? nowIso,
              }
            : c,
        ),
      );
      setReplyText("");
      toast.success(
        res.data?.aiReply
          ? "Mensagem enviada e respondida pela IA!"
          : didPause
            ? "Mensagem enviada e bot pausado para este contato."
            : "Mensagem enviada pelo WhatsApp!",
      );
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span className="label-mono">/ conversas whatsapp</span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-muted/40 px-2 py-0.5 text-[10px] font-medium">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  liveOk ? "bg-emerald-500 animate-pulse" : "bg-amber-500"
                }`}
              />
              {liveOk ? "Ao vivo" : "Reconectando"}
            </span>
          </div>
          <h1 className="font-semibold text-3xl tracking-tight">Conversas, Transbordo &amp; CRM</h1>
          <p className="text-muted-foreground text-sm">
            Atendimento em tempo real, transcrição automática de áudio/imagem, funil de leads e
            controle humano.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant="outline"
            onClick={() => setSoundEnabled((v) => !v)}
            className="text-xs gap-1.5"
            title="Alternar alerta sonoro quando um cliente pedir atendente humano"
          >
            {soundEnabled ? (
              <BellIcon className="h-3.5 w-3.5" />
            ) : (
              <BellOffIcon className="h-3.5 w-3.5" />
            )}
            {soundEnabled ? "Som ativo" : "Mudo"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={handleExportCsv}
            disabled={filteredConversations.length === 0}
            className="text-xs gap-1.5"
          >
            <DownloadIcon className="h-3.5 w-3.5" />
            Exportar CSV
          </Button>
        </div>
      </div>

      {/* Filtros & Busca Mini-CRM */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant={filter === "all" ? "default" : "outline"}
            onClick={() => setFilter("all")}
            className="text-xs"
          >
            Todas ({conversations.length})
          </Button>
          <Button
            size="sm"
            variant={filter === "handoff" ? "default" : "outline"}
            onClick={() => setFilter("handoff")}
            className="text-xs gap-1.5"
          >
            <UserCheckIcon className="h-3.5 w-3.5" />
            Aguardando Humano ({handoffCount})
          </Button>
          <Button
            size="sm"
            variant={filter === "paused" ? "default" : "outline"}
            onClick={() => setFilter("paused")}
            className="text-xs gap-1.5"
          >
            <PauseCircleIcon className="h-3.5 w-3.5" />
            Bot Pausado ({conversations.filter((c) => c.bot_paused).length})
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={stageFilter}
            onChange={(e) => setStageFilter(e.target.value as LeadStage | "all")}
            className="h-8 rounded-md border border-input bg-background px-2.5 text-xs"
          >
            <option value="all">Todos os estágios</option>
            {LEAD_STAGES.map((st) => (
              <option key={st} value={st}>
                {LEAD_STAGE_LABEL[st]}
              </option>
            ))}
          </select>
          <div className="relative w-56">
            <SearchIcon className="absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar nome, telefone..."
              className="h-8 pl-8 text-xs"
            />
          </div>
        </div>
      </div>

      {conversations.length === 0 ? (
        <Card className="border-dashed">
          <CardContent className="flex flex-col items-center justify-center py-16 text-center space-y-2">
            <MessageSquareIcon className="h-10 w-10 text-muted-foreground/40" />
            <p className="font-medium text-sm">Nenhuma conversa recebida no WhatsApp ainda</p>
            <p className="max-w-md text-xs text-muted-foreground">
              Assim que um cliente enviar texto, áudio ou foto para o número conectado, a conversa
              aparecerá aqui automaticamente em tempo real.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Lista de contatos */}
          <Card className="lg:col-span-4 overflow-hidden">
            <CardHeader className="border-b border-border/60 bg-muted/20 py-3">
              <CardTitle className="label-mono text-[11px]">
                Contatos ({filteredConversations.length})
              </CardTitle>
            </CardHeader>
            <CardContent className="p-0 max-h-[620px] overflow-y-auto divide-y divide-border/50">
              {filteredConversations.map((conv) => {
                const isSelected = activeConversation?.id === conv.id;
                const stage = ((conv.lead_stage as LeadStage) || "novo") as LeadStage;
                const matchedContact = findContactForPhone(conv.contact_phone);
                return (
                  <button
                    key={conv.id}
                    type="button"
                    onClick={() => setSelectedId(conv.id)}
                    className={`w-full text-left p-3.5 transition-colors hover:bg-muted/30 ${
                      isSelected ? "bg-primary/5 border-l-2 border-l-primary" : ""
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-medium text-sm truncate">
                          {matchedContact?.nickname || conv.contact_name || conv.contact_phone}
                        </p>
                        <p className="font-mono text-[11px] text-muted-foreground">
                          +{conv.contact_phone}
                        </p>
                        {matchedContact &&
                          (matchedContact.category === "familiar" ||
                            matchedContact.category === "colega" ||
                            matchedContact.category === "amigo" ||
                            matchedContact.bot_mode === "silencioso") && (
                            <p className="mt-0.5 text-[10px] font-medium text-rose-600 dark:text-rose-400 truncate">
                              {matchedContact.bot_mode === "silencioso"
                                ? "🔇 Silencioso"
                                : `${CONTACT_CATEGORY_LABELS[(matchedContact.category as ContactCategory) || "outro"]}${matchedContact.relationship_label ? ` (${matchedContact.relationship_label})` : ""}`}
                            </p>
                          )}
                        {conv.active_agent_id && (
                          <p className="mt-0.5 text-[10px] text-primary/90 truncate">
                            Agente:{" "}
                            {agents.find((a) => a.id === conv.active_agent_id)?.name ?? "IA"}
                          </p>
                        )}
                      </div>
                      <div className="flex flex-col items-end gap-1 shrink-0">
                        <Badge
                          variant="outline"
                          className={`text-[10px] ${LEAD_STAGE_STYLE[stage] ?? ""}`}
                        >
                          {LEAD_STAGE_LABEL[stage] ?? stage}
                        </Badge>
                        {conv.handoff_status === "requested" && (
                          <Badge variant="destructive" className="text-[10px]">
                            Transbordo
                          </Badge>
                        )}
                        {conv.bot_paused && (
                          <Badge
                            variant="outline"
                            title={conv.pause_detail ?? undefined}
                            className={`text-[10px] ${getPauseBadgeInfo(conv).badgeClass}`}
                          >
                            {getPauseBadgeInfo(conv).label}
                          </Badge>
                        )}
                      </div>
                    </div>
                    {conv.last_message_preview && (
                      <p className="mt-1.5 text-xs text-muted-foreground line-clamp-1">
                        {conv.last_message_preview}
                      </p>
                    )}
                  </button>
                );
              })}
            </CardContent>
          </Card>

          {/* Painel da conversa selecionada */}
          <Card className="lg:col-span-8 flex flex-col overflow-hidden">
            {activeConversation ? (
              <>
                <CardHeader className="border-b border-border/60 bg-muted/20 py-3 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <CardTitle className="text-base">
                        {activeConversation.contact_name || activeConversation.contact_phone}
                      </CardTitle>
                      <p className="font-mono text-xs text-muted-foreground">
                        +{activeConversation.contact_phone}
                        {activeConversation.handoff_reason
                          ? ` · Motivo: ${activeConversation.handoff_reason}`
                          : ""}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {activeConversation.handoff_status === "requested" && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={isPending}
                          onClick={() => handleResolveHandoff(activeConversation, true)}
                          className="h-8 text-xs gap-1.5 border-emerald-500/40 text-emerald-600"
                        >
                          <CheckCircle2Icon className="h-3.5 w-3.5" />
                          Concluir &amp; Devolver à IA
                        </Button>
                      )}
                      {findContactForPhone(activeConversation.contact_phone)?.bot_mode !==
                        "silencioso" && (
                        <Button
                          size="sm"
                          variant={
                            activeConversation.pause_reason === "bot_loop"
                              ? "destructive"
                              : "outline"
                          }
                          disabled={isPending}
                          onClick={() => handleSilenceForever(activeConversation)}
                          title="Salvar contato no modo Silencioso permanente (ideal para bots externos)"
                          className="h-8 text-xs gap-1.5"
                        >
                          <VolumeXIcon className="h-3.5 w-3.5" />
                          Silenciar sempre
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant={activeConversation.bot_paused ? "default" : "outline"}
                        disabled={isPending}
                        onClick={() => handleTogglePause(activeConversation)}
                        className="h-8 text-xs gap-1.5"
                      >
                        {activeConversation.bot_paused ? (
                          <>
                            <PlayCircleIcon className="h-3.5 w-3.5" />
                            Reativar Bot neste Contato
                          </>
                        ) : (
                          <>
                            <PauseCircleIcon className="h-3.5 w-3.5" />
                            Pausar Bot neste Contato
                          </>
                        )}
                      </Button>
                    </div>
                  </div>

                  {/* Mini-CRM inline: estágio do lead + agente ativo + notas rápidas */}
                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-border/40">
                    <span className="text-[11px] font-medium text-muted-foreground">Agente:</span>
                    <select
                      value={activeConversation.active_agent_id || ""}
                      disabled={isPending}
                      onChange={(e) => handleSwitchAgent(activeConversation, e.target.value)}
                      className="h-7 rounded-md border border-input bg-background px-2 text-xs"
                    >
                      <option value="">Padrão do número</option>
                      {agents
                        .filter((a) => a.status === "active")
                        .map((ag) => (
                          <option key={ag.id} value={ag.id}>
                            {ag.name}
                          </option>
                        ))}
                    </select>
                    {activeConversation.active_agent_id && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={isPending}
                        onClick={() => handleReturnToReception(activeConversation)}
                        title="Devolver esta conversa para o agente de recepção do número"
                        className="h-7 px-2 text-[11px] gap-1 text-muted-foreground hover:text-foreground"
                      >
                        <Undo2Icon className="h-3 w-3" />
                        Recepção
                      </Button>
                    )}
                    <span className="text-[11px] font-medium text-muted-foreground">Relação:</span>
                    <select
                      value={(() => {
                        const mc = findContactForPhone(activeConversation.contact_phone);
                        if (!mc) return "cliente:comercial:";
                        const rel = (mc.relationship_label ?? "").trim();
                        const exact = `${mc.category}:${mc.bot_mode}:${rel}`;
                        const known = new Set([
                          "cliente:comercial:",
                          "cliente_vip:comercial:",
                          "familiar:avisar_dono:Mãe",
                          "familiar:avisar_dono:Esposa",
                          "familiar:avisar_dono:Filho(a)",
                          "familiar:pessoal:Irmão(ã)",
                          "familiar:pessoal:",
                          "colega:pessoal:Colega",
                          "colega:comercial:Colega",
                          "amigo:pessoal:Amigo",
                          "familiar:silencioso:",
                        ]);
                        if (known.has(exact)) return exact;
                        if (mc.bot_mode === "silencioso") return "familiar:silencioso:";
                        if (mc.category === "colega") {
                          return mc.bot_mode === "comercial"
                            ? "colega:comercial:Colega"
                            : "colega:pessoal:Colega";
                        }
                        if (mc.category === "amigo") return "amigo:pessoal:Amigo";
                        if (mc.category === "familiar") return "familiar:pessoal:";
                        return `${mc.category}:${mc.bot_mode}:`;
                      })()}
                      disabled={isPending}
                      onChange={(e) => handleQuickClassify(activeConversation, e.target.value)}
                      className="h-7 rounded-md border border-input bg-background px-2 text-xs"
                    >
                      <option value="cliente:comercial:">Cliente (Comercial)</option>
                      <option value="cliente_vip:comercial:">Cliente VIP (Comercial)</option>
                      <option value="familiar:avisar_dono:Mãe">Mãe (Pessoal + Avisar)</option>
                      <option value="familiar:avisar_dono:Esposa">Esposa (Pessoal + Avisar)</option>
                      <option value="familiar:avisar_dono:Filho(a)">
                        Filho(a) (Pessoal + Avisar)
                      </option>
                      <option value="familiar:pessoal:Irmão(ã)">Irmão(ã) (Modo Pessoal)</option>
                      <option value="familiar:pessoal:">Outro Familiar (Modo Pessoal)</option>
                      <option value="colega:pessoal:Colega">Colega (Modo Pessoal)</option>
                      <option value="colega:comercial:Colega">Colega (Equipe Técnica)</option>
                      <option value="amigo:pessoal:Amigo">Amigo (Modo Pessoal)</option>
                      <option value="familiar:silencioso:">Silencioso (Não responder)</option>
                    </select>
                    <span className="text-[11px] font-medium text-muted-foreground">Funil:</span>
                    <select
                      value={activeConversation.lead_stage || "novo"}
                      disabled={isPending}
                      onChange={(e) =>
                        handleSaveLeadCrm(
                          activeConversation,
                          e.target.value as LeadStage,
                          leadNotesDraft,
                        )
                      }
                      className="h-7 rounded-md border border-input bg-background px-2 text-xs"
                    >
                      {LEAD_STAGES.map((st) => (
                        <option key={st} value={st}>
                          {LEAD_STAGE_LABEL[st]}
                        </option>
                      ))}
                    </select>
                    <Input
                      value={leadNotesDraft}
                      onChange={(e) => setLeadNotesDraft(e.target.value)}
                      placeholder="Anotação rápida do lead (ex: quer ensaio dia 15)..."
                      className="h-7 flex-1 min-w-[200px] text-xs"
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={isPending}
                      onClick={() =>
                        handleSaveLeadCrm(
                          activeConversation,
                          (activeConversation.lead_stage as LeadStage) || "novo",
                          leadNotesDraft,
                        )
                      }
                      className="h-7 px-2.5 text-xs gap-1"
                    >
                      <SaveIcon className="h-3 w-3" />
                      Salvar nota
                    </Button>
                  </div>
                </CardHeader>

                {activeConversation.bot_paused &&
                  (() => {
                    const pauseInfo = getPauseBadgeInfo(activeConversation);
                    const isAlreadySilent =
                      findContactForPhone(activeConversation.contact_phone)?.bot_mode ===
                      "silencioso";
                    return (
                      <div
                        className={`flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-xs ${pauseInfo.bannerClass}`}
                      >
                        <span className="flex items-center gap-1.5">
                          {activeConversation.pause_reason === "bot_loop" && (
                            <ShieldAlertIcon className="h-3.5 w-3.5 shrink-0" />
                          )}
                          <span>
                            <strong>{pauseInfo.titleText}</strong> {pauseInfo.description}
                          </span>
                        </span>
                        <div className="flex items-center gap-1.5">
                          {activeConversation.pause_reason === "bot_loop" && !isAlreadySilent && (
                            <Button
                              size="sm"
                              variant="destructive"
                              disabled={isPending}
                              onClick={() => handleSilenceForever(activeConversation)}
                              className="h-7 text-xs gap-1"
                            >
                              <VolumeXIcon className="h-3 w-3" />
                              Silenciar sempre
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={isPending}
                            onClick={() => handleTogglePause(activeConversation)}
                            className="h-7 text-xs border-current/30 bg-background"
                          >
                            <PlayCircleIcon className="h-3.5 w-3.5 mr-1" />
                            Reativar IA agora
                          </Button>
                        </div>
                      </div>
                    );
                  })()}

                <CardContent className="flex-1 p-4 space-y-3 max-h-[420px] overflow-y-auto bg-muted/5">
                  {activeMessages.length === 0 ? (
                    <p className="py-12 text-center text-xs text-muted-foreground">
                      Nenhuma mensagem registrada nesta conversa.
                    </p>
                  ) : (
                    activeMessages.map((msg) => {
                      const isInbound = msg.direction === "inbound";
                      return (
                        <div
                          key={msg.id}
                          className={`flex ${isInbound ? "justify-start" : "justify-end"}`}
                        >
                          <div
                            className={`max-w-[80%] rounded-xl px-3.5 py-2.5 text-xs space-y-1 ${
                              isInbound
                                ? "bg-card border border-border/70 text-foreground"
                                : msg.sender_type === "human"
                                  ? "bg-amber-500/15 border border-amber-500/30 text-foreground"
                                  : "bg-primary/15 border border-primary/30 text-foreground"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-3 text-[10px] text-muted-foreground">
                              <span className="flex items-center gap-1 font-medium">
                                {isInbound ? (
                                  <>
                                    <UserIcon className="h-3 w-3" /> Cliente
                                  </>
                                ) : msg.sender_type === "human" ? (
                                  <>
                                    <UserCheckIcon className="h-3 w-3 text-amber-500" /> Humano
                                  </>
                                ) : (
                                  <>
                                    <BotIcon className="h-3 w-3 text-primary" />{" "}
                                    {msg.agent_name || "Secretária IA"}
                                  </>
                                )}
                              </span>
                              <span>
                                {new Date(msg.created_at).toLocaleTimeString("pt-BR", {
                                  hour: "2-digit",
                                  minute: "2-digit",
                                })}
                              </span>
                            </div>
                            <p className="whitespace-pre-wrap leading-relaxed">{msg.content}</p>
                            {msg.agent_run_id && (
                              <Link
                                href={`/app/${orgSlug}/execucoes/${msg.agent_run_id}`}
                                className="inline-flex items-center gap-1 text-[10px] text-primary hover:underline"
                              >
                                Ver rastro da IA <ExternalLinkIcon className="h-2.5 w-2.5" />
                              </Link>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </CardContent>

                <form
                  onSubmit={handleSendReply}
                  className="border-t border-border/60 bg-card p-3 space-y-2"
                >
                  <div className="flex items-center gap-2">
                    <Input
                      value={replyText}
                      onChange={(e) => setReplyText(e.target.value)}
                      placeholder="Responder manualmente no WhatsApp..."
                      disabled={isPending}
                      className="flex-1 text-xs"
                    />
                    <Button
                      type="submit"
                      size="sm"
                      disabled={isPending || !replyText.trim()}
                      className="gap-1.5"
                    >
                      <SendIcon className="h-3.5 w-3.5" />
                      Enviar
                    </Button>
                  </div>
                  <label className="flex items-center gap-2 text-[11px] text-muted-foreground cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={pauseOnManualReply}
                      onChange={(e) => setPauseOnManualReply(e.target.checked)}
                      className="h-3.5 w-3.5 accent-primary"
                    />
                    Pausar a Secretária IA temporariamente neste contato ao enviar (assume o
                    atendimento)
                  </label>
                </form>
              </>
            ) : null}
          </Card>
        </div>
      )}
    </div>
  );
}
