"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  BotIcon,
  CheckCircle2Icon,
  ExternalLinkIcon,
  MessageSquareIcon,
  PauseCircleIcon,
  PlayCircleIcon,
  SendIcon,
  UserCheckIcon,
  UserIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  alternarPausaContatoAction,
  enviarMensagemManualAction,
  resolverTransbordoAction,
} from "@/lib/whatsapp/conversations-actions";
import type { Tables } from "@/types/supabase";

type Conversation = Tables<"whatsapp_conversations">;
type Message = Tables<"whatsapp_messages">;

type Props = {
  orgSlug: string;
  initialConversations: Conversation[];
  initialMessages: Message[];
};

export function ConversasClient({
  orgSlug,
  initialConversations,
  initialMessages,
}: Props) {
  const router = useRouter();
  const [conversations, setConversations] = useState(initialConversations);
  const [messages, setMessages] = useState(initialMessages);
  const [selectedId, setSelectedId] = useState<string | null>(
    initialConversations[0]?.id ?? null,
  );
  const [filter, setFilter] = useState<"all" | "handoff" | "paused">("all");
  const [replyText, setReplyText] = useState("");
  const [isPending, startTransition] = useTransition();

  const filteredConversations = useMemo(() => {
    if (filter === "handoff") {
      return conversations.filter((c) => c.handoff_status === "requested" || c.handoff_status === "in_progress");
    }
    if (filter === "paused") {
      return conversations.filter((c) => c.bot_paused);
    }
    return conversations;
  }, [conversations, filter]);

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === selectedId) ?? filteredConversations[0] ?? null,
    [conversations, filteredConversations, selectedId],
  );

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
            ? { ...c, handoff_status: "resolved", bot_paused: !reativarBot }
            : c,
        ),
      );
      toast.success("Transbordo marcado como resolvido!");
      router.refresh();
    });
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
      });
      if (!res.ok) {
        toast.error(res.error || "Não foi possível enviar a mensagem.");
        return;
      }
      setMessages((prev) => [
        ...prev,
        {
          id: res.data?.messageId ?? `local-${Date.now()}`,
          organization_id: activeConversation.organization_id,
          conversation_id: activeConversation.id,
          direction: "outbound",
          sender_type: "human",
          content: textToSend,
          provider_msg_id: null,
          agent_run_id: null,
          created_at: new Date().toISOString(),
        },
      ]);
      setConversations((prev) =>
        prev.map((c) =>
          c.id === activeConversation.id
            ? {
                ...c,
                bot_paused: true,
                last_message_preview: textToSend,
                last_message_at: new Date().toISOString(),
              }
            : c,
        ),
      );
      setReplyText("");
      toast.success("Mensagem enviada! (Bot pausado automaticamente para este contato.)");
    });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <span className="label-mono">/ conversas whatsapp</span>
          <h1 className="font-semibold text-3xl tracking-tight">Conversas &amp; Transbordo</h1>
          <p className="text-muted-foreground text-sm">
            Acompanhe atendimentos em tempo real, pause a IA por contato específico e responda manualmente.
          </p>
        </div>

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
      </div>

      {conversations.length === 0 ? (
        <Card className="border-dashed">
          <CardContent className="flex flex-col items-center justify-center py-16 text-center space-y-2">
            <MessageSquareIcon className="h-10 w-10 text-muted-foreground/40" />
            <p className="font-medium text-sm">Nenhuma conversa recebida no WhatsApp ainda</p>
            <p className="max-w-md text-xs text-muted-foreground">
              Assim que um cliente enviar mensagem para o número conectado, o histórico completo,
              a memória da IA e o controle individual de pausa aparecerão aqui.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Lista de contatos */}
          <Card className="lg:col-span-4 overflow-hidden">
            <CardHeader className="border-b border-border/60 bg-muted/20 py-3">
              <CardTitle className="label-mono text-[11px]">Contatos ({filteredConversations.length})</CardTitle>
            </CardHeader>
            <CardContent className="p-0 max-h-[600px] overflow-y-auto divide-y divide-border/50">
              {filteredConversations.map((conv) => {
                const isSelected = activeConversation?.id === conv.id;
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
                          {conv.contact_name || conv.contact_phone}
                        </p>
                        <p className="font-mono text-[11px] text-muted-foreground">
                          +{conv.contact_phone}
                        </p>
                      </div>
                      <div className="flex flex-col items-end gap-1 shrink-0">
                        {conv.handoff_status === "requested" && (
                          <Badge variant="destructive" className="text-[10px]">
                            Transbordo
                          </Badge>
                        )}
                        {conv.bot_paused && (
                          <Badge variant="outline" className="border-amber-500/40 text-amber-500 text-[10px]">
                            Pausado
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
                <CardHeader className="border-b border-border/60 bg-muted/20 py-3">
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
                </CardHeader>

                <CardContent className="flex-1 p-4 space-y-3 max-h-[460px] overflow-y-auto bg-muted/5">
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
                                    <BotIcon className="h-3 w-3 text-primary" /> Secretária IA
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
                  className="border-t border-border/60 bg-card p-3 flex items-center gap-2"
                >
                  <Input
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    placeholder="Responder manualmente no WhatsApp (pausa o bot automaticamente)..."
                    disabled={isPending}
                    className="flex-1 text-xs"
                  />
                  <Button type="submit" size="sm" disabled={isPending || !replyText.trim()} className="gap-1.5">
                    <SendIcon className="h-3.5 w-3.5" />
                    Enviar
                  </Button>
                </form>
              </>
            ) : null}
          </Card>
        </div>
      )}
    </div>
  );
}
