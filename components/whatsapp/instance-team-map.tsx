"use client";

import {
  ArrowUpCircleIcon,
  BotIcon,
  ClockIcon,
  GitBranchIcon,
  PencilIcon,
  PlusIcon,
  ShieldCheckIcon,
  Trash2Icon,
  UserCheckIcon,
} from "lucide-react";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { type InstanceTeamMember, parseKeywordsCsv } from "@/lib/whatsapp/routing";
import {
  definirAgenteEntradaAction,
  removerMembroEquipeAction,
  salvarPausaTakeoverAction,
  salvarResetInatividadeAction,
  vincularMembroEquipeAction,
} from "@/lib/whatsapp/team-actions";

export type TeamAgentOption = {
  id: string;
  name: string;
  slug: string;
  description?: string | null;
  routingHint?: string | null;
};

type Props = {
  orgSlug: string;
  instanceId: string;
  legacyAgentId: string | null;
  inactivityResetHours: number;
  humanTakeoverPauseMinutes: number;
  team: InstanceTeamMember[];
  availableAgents: TeamAgentOption[];
  canManage: boolean;
};

const RESET_OPTIONS = [
  { value: 0, label: "Nunca voltar sozinho" },
  { value: 4, label: "Após 4h sem resposta" },
  { value: 12, label: "Após 12h sem resposta (Padrão)" },
  { value: 24, label: "Após 24h sem resposta" },
  { value: 48, label: "Após 48h sem resposta" },
];

const TAKEOVER_PAUSE_OPTIONS = [
  { value: 30, label: "30 minutos" },
  { value: 60, label: "1 hora" },
  { value: 120, label: "2 horas (Padrão)" },
  { value: 240, label: "4 horas" },
  { value: 720, label: "12 horas" },
  { value: 0, label: "Indefinida até religar" },
];

const ROUTABLE_CATEGORIES = [
  { id: "cliente", label: "Cliente" },
  { id: "cliente_vip", label: "Cliente VIP" },
  { id: "trabalho", label: "Trabalho / Parceiro" },
  { id: "fornecedor", label: "Fornecedor" },
];

export function InstanceTeamMap({
  orgSlug,
  instanceId,
  legacyAgentId,
  inactivityResetHours,
  humanTakeoverPauseMinutes,
  team,
  availableAgents,
  canManage,
}: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const entryMember = team.find((m) => m.role === "entry") ?? null;
  const entryAgentId = entryMember?.agentId ?? legacyAgentId ?? "";
  const specialists = team
    .filter((m) => m.role === "specialist")
    .sort((a, b) => a.priority - b.priority);

  const [resetHours, setResetHours] = useState(inactivityResetHours);
  const [takeoverMinutes, setTakeoverMinutes] = useState(humanTakeoverPauseMinutes);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingAgentId, setEditingAgentId] = useState<string>("");
  const [routingHint, setRoutingHint] = useState("");
  const [keywordsRaw, setKeywordsRaw] = useState("");
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  const [priority, setPriority] = useState(100);

  const specialistIds = new Set(specialists.map((s) => s.agentId));
  const addableAgents = availableAgents.filter(
    (a) => a.id !== entryAgentId && !specialistIds.has(a.id),
  );

  function openAddModal() {
    const first = addableAgents[0] ?? availableAgents.find((a) => a.id !== entryAgentId);
    if (!first) {
      toast.info("Crie outro agente na aba Agentes para adicionar um especialista aqui.");
      return;
    }
    setEditingAgentId(first.id);
    setRoutingHint(first.routingHint ?? first.description ?? "");
    setKeywordsRaw("");
    setSelectedCategories([]);
    setPriority((specialists.length + 1) * 10);
    setModalOpen(true);
  }

  function openEditModal(member: InstanceTeamMember) {
    setEditingAgentId(member.agentId);
    setRoutingHint(member.routingHint ?? member.agentDescription ?? "");
    setKeywordsRaw(member.keywords.join(", "));
    setSelectedCategories(member.contactCategories);
    setPriority(member.priority);
    setModalOpen(true);
  }

  function handleChangeEntryAgent(nextAgentId: string) {
    startTransition(async () => {
      const res = await definirAgenteEntradaAction({
        orgSlug,
        instanceId,
        agentId: nextAgentId || null,
      });
      if (!res.ok) {
        toast.error(res.error || "Não foi possível trocar o agente de recepção.");
        return;
      }
      toast.success("Agente de recepção do número atualizado!");
      router.refresh();
    });
  }

  function handleChangeResetHours(nextHours: number) {
    setResetHours(nextHours);
    startTransition(async () => {
      const res = await salvarResetInatividadeAction({
        orgSlug,
        instanceId,
        inactivityResetHours: nextHours,
      });
      if (!res.ok) {
        toast.error(res.error || "Erro ao salvar tempo de retorno.");
        return;
      }
      toast.success("Regra de retorno para a recepção atualizada!");
      router.refresh();
    });
  }

  function handleChangeTakeoverMinutes(nextMinutes: number) {
    setTakeoverMinutes(nextMinutes);
    startTransition(async () => {
      const res = await salvarPausaTakeoverAction({
        orgSlug,
        instanceId,
        humanTakeoverPauseMinutes: nextMinutes,
      });
      if (!res.ok) {
        toast.error(res.error || "Erro ao salvar pausa ao assumir no celular.");
        return;
      }
      toast.success("Tempo de pausa ao assumir conversa atualizado!");
      router.refresh();
    });
  }

  function handleSaveSpecialist(e: React.FormEvent) {
    e.preventDefault();
    if (!editingAgentId) return;
    startTransition(async () => {
      const res = await vincularMembroEquipeAction({
        orgSlug,
        instanceId,
        agentId: editingAgentId,
        role: "specialist",
        routingHint,
        keywords: parseKeywordsCsv(keywordsRaw),
        contactCategories: selectedCategories,
        priority: Number.isFinite(priority) ? priority : 100,
        isEnabled: true,
      });
      if (!res.ok) {
        toast.error(res.error || "Não foi possível salvar o especialista.");
        return;
      }
      toast.success("Especialista configurado na equipe deste número!");
      setModalOpen(false);
      router.refresh();
    });
  }

  function handleToggleSpecialist(member: InstanceTeamMember) {
    startTransition(async () => {
      const res = await vincularMembroEquipeAction({
        orgSlug,
        instanceId,
        agentId: member.agentId,
        role: "specialist",
        routingHint: member.routingHint ?? undefined,
        keywords: member.keywords,
        contactCategories: member.contactCategories,
        priority: member.priority,
        isEnabled: !member.isEnabled,
      });
      if (!res.ok) {
        toast.error(res.error || "Erro ao alterar status na equipe.");
        return;
      }
      toast.success(
        !member.isEnabled
          ? `${member.agentName} habilitado neste número.`
          : `${member.agentName} desativado neste número.`,
      );
      router.refresh();
    });
  }

  function handleRemoveSpecialist(member: InstanceTeamMember) {
    startTransition(async () => {
      const res = await removerMembroEquipeAction({
        orgSlug,
        instanceId,
        agentId: member.agentId,
      });
      if (!res.ok) {
        toast.error(res.error || "Erro ao remover especialista.");
        return;
      }
      toast.success(`${member.agentName} removido da equipe deste número.`);
      router.refresh();
    });
  }

  return (
    <div className="space-y-3 rounded-lg border border-border/70 bg-muted/15 p-3">
      {/* Entry Agent + Inactivity Reset + Takeover Pause */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
        <div className="space-y-1">
          <Label className="text-[11px] flex items-center gap-1.5 text-muted-foreground">
            <UserCheckIcon className="h-3.5 w-3.5 text-primary" />
            Agente de Entrada (Recepção)
          </Label>
          <select
            value={entryAgentId}
            disabled={!canManage || isPending}
            onChange={(e) => handleChangeEntryAgent(e.target.value)}
            className="flex h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs"
          >
            <option value="">Padrão do workspace (Atendimento)</option>
            {availableAgents.map((ag) => (
              <option key={ag.id} value={ag.id}>
                {ag.name} (@{ag.slug})
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <Label className="text-[11px] flex items-center gap-1.5 text-muted-foreground">
            <ClockIcon className="h-3.5 w-3.5 text-muted-foreground" />
            Retorno automático p/ Recepção
          </Label>
          <select
            value={resetHours}
            disabled={!canManage || isPending}
            onChange={(e) => handleChangeResetHours(Number(e.target.value))}
            className="flex h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs"
          >
            {RESET_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <Label className="text-[11px] flex items-center gap-1.5 text-muted-foreground">
            <ClockIcon className="h-3.5 w-3.5 text-sky-500" />
            Pausa ao assumir no celular
          </Label>
          <select
            value={takeoverMinutes}
            disabled={!canManage || isPending}
            onChange={(e) => handleChangeTakeoverMinutes(Number(e.target.value))}
            className="flex h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs"
          >
            {TAKEOVER_PAUSE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Connected Specialists */}
      <div className="space-y-2 border-t border-border/50 pt-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
            <GitBranchIcon className="h-3.5 w-3.5 text-emerald-500" />
            Especialistas na equipe ({specialists.length})
          </span>
          {canManage && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={isPending}
              onClick={openAddModal}
              className="h-7 px-2 text-[11px] gap-1"
            >
              <PlusIcon className="h-3 w-3" />
              Adicionar especialista
            </Button>
          )}
        </div>

        {specialists.length === 0 ? (
          <p className="rounded-md border border-dashed border-border/70 bg-background/50 px-3 py-2 text-[11px] text-muted-foreground">
            Somente a Recepção atende este número no momento. Adicione especialistas para transferir
            assuntos automaticamente na mesma resposta.
          </p>
        ) : (
          <div className="space-y-2 pl-2 border-l-2 border-emerald-500/30">
            {specialists.map((spec) => (
              <div
                key={spec.id}
                className={`rounded-md border p-2.5 text-xs bg-background/80 space-y-1.5 ${
                  spec.isEnabled && spec.status === "active"
                    ? "border-border/80"
                    : "border-dashed opacity-65"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <BotIcon className="h-3.5 w-3.5 text-primary shrink-0" />
                    <span className="font-medium truncate">{spec.agentName}</span>
                    <span className="font-mono text-[10px] text-muted-foreground truncate">
                      @{spec.agentSlug}
                    </span>
                    {spec.status !== "active" && (
                      <Badge variant="outline" className="text-[10px] h-4 px-1">
                        Pausado em Agentes
                      </Badge>
                    )}
                  </div>

                  {canManage && (
                    <div className="flex items-center gap-1 shrink-0">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={isPending}
                        onClick={() => handleToggleSpecialist(spec)}
                        className="h-6 px-1.5 text-[10px]"
                      >
                        {spec.isEnabled ? "Ativo" : "Inativo"}
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        disabled={isPending}
                        onClick={() => openEditModal(spec)}
                        title="Editar regras de acionamento"
                        className="h-6 w-6"
                      >
                        <PencilIcon className="h-3 w-3" />
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        disabled={isPending}
                        onClick={() => handleChangeEntryAgent(spec.agentId)}
                        title="Promover para Agente de Entrada (Recepção)"
                        className="h-6 w-6"
                      >
                        <ArrowUpCircleIcon className="h-3 w-3 text-emerald-500" />
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        disabled={isPending}
                        onClick={() => handleRemoveSpecialist(spec)}
                        title="Remover da equipe deste número"
                        className="h-6 w-6 text-muted-foreground hover:text-destructive"
                      >
                        <Trash2Icon className="h-3 w-3" />
                      </Button>
                    </div>
                  )}
                </div>

                {(spec.routingHint || spec.agentDescription) && (
                  <p className="text-[11px] text-muted-foreground line-clamp-2">
                    <strong className="text-foreground/80">Quando acionar:</strong>{" "}
                    {spec.routingHint || spec.agentDescription}
                  </p>
                )}

                {(spec.keywords.length > 0 || spec.contactCategories.length > 0) && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {spec.contactCategories.map((cat) => (
                      <Badge
                        key={cat}
                        variant="secondary"
                        className="text-[10px] h-4 px-1.5 font-normal"
                      >
                        contato: {cat}
                      </Badge>
                    ))}
                    {spec.keywords.map((kw) => (
                      <Badge
                        key={kw}
                        variant="outline"
                        className="text-[10px] h-4 px-1.5 font-mono font-normal"
                      >
                        {kw}
                      </Badge>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Personal Contact Mode Protection Pill */}
      <div className="flex items-center gap-1.5 text-[11px] text-emerald-700 dark:text-emerald-300 pt-1">
        <ShieldCheckIcon className="h-3.5 w-3.5 shrink-0" />
        <span>
          Contatos <strong>Família / Amigo</strong> permanecem protegidos no Modo Pessoal da
          Secretária.
        </span>
      </div>

      {/* Add / Edit Specialist Dialog */}
      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Configurar Especialista no Número</DialogTitle>
            <DialogDescription>
              Defina quando este agente assume sozinho (regras rápidas) ou quando a Recepção
              transfere na mesma resposta.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSaveSpecialist} className="space-y-4 pt-1 text-xs">
            <div className="space-y-1.5">
              <Label className="text-xs">Agente</Label>
              <select
                value={editingAgentId}
                onChange={(e) => {
                  const id = e.target.value;
                  setEditingAgentId(id);
                  const found = availableAgents.find((a) => a.id === id);
                  if (found && !routingHint) {
                    setRoutingHint(found.routingHint ?? found.description ?? "");
                  }
                }}
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-xs"
                required
              >
                {availableAgents
                  .filter((a) => a.id !== entryAgentId)
                  .map((ag) => (
                    <option key={ag.id} value={ag.id}>
                      {ag.name} (@{ag.slug})
                    </option>
                  ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">Quando acionar este especialista</Label>
              <Textarea
                value={routingHint}
                onChange={(e) => setRoutingHint(e.target.value)}
                rows={2}
                placeholder="Ex: Dúvidas sobre boletos, Pix, cobrança, nota fiscal ou segunda via."
                className="text-xs"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">
                Palavras-chave de roteamento direto (opcional, separadas por vírgula)
              </Label>
              <Input
                value={keywordsRaw}
                onChange={(e) => setKeywordsRaw(e.target.value)}
                placeholder="Ex: boleto, pix, fatura, segunda via"
                className="text-xs"
              />
              <p className="text-[11px] text-muted-foreground">
                Se a conversa estiver na Recepção e o cliente enviar uma dessas palavras, vai direto
                para este especialista sem gasto extra de IA.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label className="text-xs">Categorias de contato diretas</Label>
                <div className="flex flex-wrap gap-1.5">
                  {ROUTABLE_CATEGORIES.map((cat) => {
                    const checked = selectedCategories.includes(cat.id);
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() =>
                          setSelectedCategories((prev) =>
                            prev.includes(cat.id)
                              ? prev.filter((c) => c !== cat.id)
                              : [...prev, cat.id],
                          )
                        }
                        className={`rounded-md border px-2 py-1 text-[11px] transition-colors ${
                          checked
                            ? "border-primary bg-primary/10 text-primary font-medium"
                            : "border-border/70 text-muted-foreground"
                        }`}
                      >
                        {cat.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs">Prioridade (menor número ganha antes)</Label>
                <Input
                  type="number"
                  min={0}
                  max={1000}
                  value={priority}
                  onChange={(e) => setPriority(Number(e.target.value))}
                  className="h-8 text-xs"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-border/50">
              <Button type="button" variant="outline" onClick={() => setModalOpen(false)}>
                Cancelar
              </Button>
              <Button type="submit" disabled={isPending}>
                {isPending ? "Salvando..." : "Salvar na Equipe"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
