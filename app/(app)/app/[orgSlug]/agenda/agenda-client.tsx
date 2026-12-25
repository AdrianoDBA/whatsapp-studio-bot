"use client";

import {
  BellIcon,
  BotIcon,
  CalendarIcon,
  CalendarOffIcon,
  CheckCircle2Icon,
  ClipboardListIcon,
  ClockIcon,
  DownloadIcon,
  PlusIcon,
  SaveIcon,
  SearchIcon,
  Trash2Icon,
  XCircleIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  atualizarStatusRegistroAction,
  atualizarStatusReservaAction,
  criarBloqueioDataAction,
  criarRegistroAgenteAction,
  criarReservaManualAction,
  excluirRegistroAgenteAction,
  removerBloqueioDataAction,
  salvarHorariosFuncionamentoAction,
} from "@/lib/agenda/actions";
import {
  APPOINTMENT_CATEGORIES,
  type AppointmentCategory,
  RECORD_STATUSES,
  RECORD_TYPES,
  type RecordStatus,
  type RecordType,
} from "@/lib/agenda/schema";
import type { Tables } from "@/types/supabase";
import { type OwnerRemindersInitialSettings, OwnerRemindersTab } from "./owner-reminders-tab";

type Appointment = Tables<"appointments">;
type AgentRecordItem = Tables<"agent_records">;
type Rule = Tables<"availability_rules">;
type BlockedDate = Tables<"blocked_dates">;
type AgentOption = { id: string; name: string; slug: string };

const DAY_NAMES = [
  "Domingo",
  "Segunda-feira",
  "Terça-feira",
  "Quarta-feira",
  "Quinta-feira",
  "Sexta-feira",
  "Sábado",
];

const CATEGORY_LABELS: Record<AppointmentCategory, string> = {
  atendimento: "Atendimento",
  reuniao: "Reunião",
  avaliacao: "Avaliação",
  suporte: "Suporte",
  entrega: "Entrega",
  cobranca: "Cobrança",
  tarefa: "Tarefa",
  pessoal: "Pessoal",
  familia: "Família",
  outro: "Outro",
};

const RECORD_TYPE_LABELS: Record<RecordType, string> = {
  lead: "Lead / Contato",
  orcamento: "Orçamento",
  ticket: "Ticket / Chamado",
  pedido: "Pedido",
  ficha: "Ficha Cadastral",
  cobranca: "Cobrança",
  anotacao: "Anotação",
  outro: "Outro",
};

const RECORD_STATUS_LABELS: Record<RecordStatus, string> = {
  aberto: "Aberto",
  em_andamento: "Em andamento",
  concluido: "Concluído",
  arquivado: "Arquivado",
};

type DayRuleForm = {
  dayOfWeek: number;
  isActive: boolean;
  startTime: string;
  endTime: string;
  slotDurationMinutes: number;
};

function buildInitialRules(existing: Rule[]): DayRuleForm[] {
  return Array.from({ length: 7 }, (_, dow) => {
    const found = existing.find((r) => r.day_of_week === dow);
    if (found) {
      return {
        dayOfWeek: dow,
        isActive: found.is_active,
        startTime: found.start_time.slice(0, 5),
        endTime: found.end_time.slice(0, 5),
        slotDurationMinutes: found.slot_duration_minutes,
      };
    }
    return {
      dayOfWeek: dow,
      isActive: dow >= 1 && dow <= 6,
      startTime: "09:00",
      endTime: dow === 6 ? "13:00" : "18:00",
      slotDurationMinutes: 60,
    };
  });
}

function escapeCsvCell(value: string | null | undefined): string {
  const s = (value ?? "").replace(/"/g, '""').replace(/\r?\n/g, " ");
  return `"${s}"`;
}

function renderKeyValueChips(raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const entries = Object.entries(raw as Record<string, unknown>).filter(
    ([, v]) => v !== null && v !== undefined && String(v).trim() !== "",
  );
  if (entries.length === 0) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {entries.map(([key, val]) => (
        <span
          key={key}
          className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-muted/40 px-2 py-0.5 text-[11px]"
        >
          <span className="text-muted-foreground">{key}:</span>
          <span className="font-medium text-foreground">
            {typeof val === "boolean" ? (val ? "Sim" : "Não") : String(val)}
          </span>
        </span>
      ))}
    </div>
  );
}

type Props = {
  orgSlug: string;
  initialAppointments: Appointment[];
  initialRecords: AgentRecordItem[];
  agents: AgentOption[];
  initialRules: Rule[];
  initialBlockedDates: BlockedDate[];
  podeEditarHorarios: boolean;
  initialOwnerSettings: OwnerRemindersInitialSettings;
  hasOwnerNotifyPhone: boolean;
};

export function AgendaClient({
  orgSlug,
  initialAppointments,
  initialRecords,
  agents,
  initialRules,
  initialBlockedDates,
  podeEditarHorarios,
  initialOwnerSettings,
  hasOwnerNotifyPhone,
}: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [appointments, setAppointments] = useState(initialAppointments);
  const [records, setRecords] = useState(initialRecords);
  const [rules, setRules] = useState<DayRuleForm[]>(() => buildInitialRules(initialRules));
  const [blockedDates, setBlockedDates] = useState(initialBlockedDates);

  const agentMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of agents) m.set(a.id, a.name);
    return m;
  }, [agents]);

  // Filters: Compromissos
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [agentFilterAp, setAgentFilterAp] = useState<string>("all");
  const [categoryFilterAp, setCategoryFilterAp] = useState<string>("all");

  // Manual Appointment Form
  const [showNewAppointment, setShowNewAppointment] = useState(false);
  const [clientName, setClientName] = useState("");
  const [clientPhone, setClientPhone] = useState("");
  const [serviceName, setServiceName] = useState("");
  const [apCategory, setApCategory] = useState<AppointmentCategory>("atendimento");
  const [apAgentId, setApAgentId] = useState<string>(agents[0]?.id ?? "");
  const [scheduledDate, setScheduledDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [scheduledTime, setScheduledTime] = useState("10:00");
  const [apNotes, setApNotes] = useState("");

  // Filters: Registros & Fichas
  const [recSearch, setRecSearch] = useState("");
  const [recAgentFilter, setRecAgentFilter] = useState<string>("all");
  const [recTypeFilter, setRecTypeFilter] = useState<string>("all");
  const [recStatusFilter, setRecStatusFilter] = useState<string>("all");

  // Manual Record Form
  const [showNewRecord, setShowNewRecord] = useState(false);
  const [recType, setRecType] = useState<RecordType>("ficha");
  const [recAgentId, setRecAgentId] = useState<string>(agents[0]?.id ?? "");
  const [recTitle, setRecTitle] = useState("");
  const [recContactName, setRecContactName] = useState("");
  const [recContactPhone, setRecContactPhone] = useState("");
  const [recSummary, setRecSummary] = useState("");
  const [recExtraFieldsText, setRecExtraFieldsText] = useState("");
  const [recDueDate, setRecDueDate] = useState("");

  // Block Date Form
  const [blockDate, setBlockDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [blockReason, setBlockReason] = useState("");

  const filteredAppointments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return appointments.filter((ap) => {
      if (statusFilter !== "all" && ap.status !== statusFilter) return false;
      if (agentFilterAp !== "all" && ap.agent_id !== agentFilterAp) return false;
      if (categoryFilterAp !== "all" && ap.category !== categoryFilterAp) return false;
      if (q) {
        const hay =
          `${ap.protocol} ${ap.client_name} ${ap.client_phone} ${ap.service_name} ${ap.notes ?? ""} ${JSON.stringify(ap.metadata ?? {})}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [appointments, searchQuery, statusFilter, agentFilterAp, categoryFilterAp]);

  const filteredRecords = useMemo(() => {
    const q = recSearch.trim().toLowerCase();
    return records.filter((rec) => {
      if (recAgentFilter !== "all" && rec.agent_id !== recAgentFilter) return false;
      if (recTypeFilter !== "all" && rec.record_type !== recTypeFilter) return false;
      if (recStatusFilter !== "all" && rec.status !== recStatusFilter) return false;
      if (q) {
        const hay =
          `${rec.title} ${rec.contact_name ?? ""} ${rec.contact_phone ?? ""} ${rec.summary ?? ""} ${JSON.stringify(rec.data ?? {})}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [records, recSearch, recAgentFilter, recTypeFilter, recStatusFilter]);

  function handleSaveRules() {
    startTransition(async () => {
      const res = await salvarHorariosFuncionamentoAction({ orgSlug, rules });
      if (!res.ok) {
        toast.error(res.error || "Erro ao salvar horários.");
        return;
      }
      toast.success("Grade de horários salva!");
      router.refresh();
    });
  }

  function handleCreateManual(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      const res = await criarReservaManualAction({
        orgSlug,
        clientName,
        clientPhone,
        serviceName,
        category: apCategory,
        agentId: apAgentId || null,
        scheduledDate,
        scheduledTime,
        notes: apNotes,
      });
      if (!res.ok) {
        toast.error(res.error || "Não foi possível salvar o compromisso.");
        return;
      }
      toast.success(`Compromisso ${res.data?.protocol} salvo na agenda!`);
      setClientName("");
      setClientPhone("");
      setServiceName("");
      setApNotes("");
      setShowNewAppointment(false);
      router.refresh();
      window.location.reload();
    });
  }

  function handleCreateRecord(e: React.FormEvent) {
    e.preventDefault();
    const extraData: Record<string, string> = {};
    for (const line of recExtraFieldsText.split("\n")) {
      const idx = line.indexOf(":");
      if (idx > 0) {
        const k = line.slice(0, idx).trim();
        const v = line.slice(idx + 1).trim();
        if (k && v) extraData[k] = v;
      }
    }

    startTransition(async () => {
      const res = await criarRegistroAgenteAction({
        orgSlug,
        agentId: recAgentId || null,
        recordType: recType,
        title: recTitle,
        contactName: recContactName,
        contactPhone: recContactPhone,
        summary: recSummary,
        data: extraData,
        status: "aberto",
        dueDate: recDueDate || undefined,
      });
      if (!res.ok) {
        toast.error(res.error || "Erro ao salvar registro.");
        return;
      }
      toast.success("Registro salvo na central!");
      setRecTitle("");
      setRecContactName("");
      setRecContactPhone("");
      setRecSummary("");
      setRecExtraFieldsText("");
      setRecDueDate("");
      setShowNewRecord(false);
      router.refresh();
      window.location.reload();
    });
  }

  function handleStatus(appointmentId: string, status: "confirmed" | "completed" | "cancelled") {
    startTransition(async () => {
      const res = await atualizarStatusReservaAction({ orgSlug, appointmentId, status });
      if (!res.ok) {
        toast.error(res.error || "Erro ao atualizar compromisso.");
        return;
      }
      setAppointments((prev) => prev.map((a) => (a.id === appointmentId ? { ...a, status } : a)));
      toast.success("Status atualizado.");
      router.refresh();
    });
  }

  function handleRecordStatus(recordId: string, status: RecordStatus) {
    startTransition(async () => {
      const res = await atualizarStatusRegistroAction({ orgSlug, recordId, status });
      if (!res.ok) {
        toast.error(res.error || "Erro ao atualizar registro.");
        return;
      }
      setRecords((prev) => prev.map((r) => (r.id === recordId ? { ...r, status } : r)));
      toast.success("Situação atualizada.");
    });
  }

  function handleDeleteRecord(recordId: string) {
    if (!confirm("Excluir este registro permanentemente?")) return;
    startTransition(async () => {
      const res = await excluirRegistroAgenteAction({ orgSlug, recordId });
      if (!res.ok) {
        toast.error(res.error || "Erro ao excluir registro.");
        return;
      }
      setRecords((prev) => prev.filter((r) => r.id !== recordId));
      toast.success("Registro excluído.");
    });
  }

  function handleCreateBlock(e: React.FormEvent) {
    e.preventDefault();
    startTransition(async () => {
      const res = await criarBloqueioDataAction({
        orgSlug,
        blockedDate: blockDate,
        reason: blockReason,
      });
      if (!res.ok) {
        toast.error(res.error || "Erro ao bloquear data.");
        return;
      }
      toast.success(`Data ${blockDate} bloqueada!`);
      setBlockReason("");
      router.refresh();
      window.location.reload();
    });
  }

  function handleRemoveBlock(blockId: string) {
    startTransition(async () => {
      const res = await removerBloqueioDataAction({ orgSlug, blockId });
      if (!res.ok) {
        toast.error(res.error || "Erro ao remover bloqueio.");
        return;
      }
      setBlockedDates((prev) => prev.filter((b) => b.id !== blockId));
      toast.success("Bloqueio removido!");
      router.refresh();
    });
  }

  function handleExportAppointmentsCsv() {
    const header = [
      "Protocolo",
      "Categoria",
      "Agente",
      "Cliente",
      "WhatsApp",
      "Serviço/Assunto",
      "Data",
      "Hora",
      "Status",
      "Extras",
    ];
    const rows = filteredAppointments.map((ap) => [
      escapeCsvCell(ap.protocol),
      escapeCsvCell(
        CATEGORY_LABELS[(ap.category as AppointmentCategory) || "atendimento"] ?? ap.category,
      ),
      escapeCsvCell(ap.agent_id ? (agentMap.get(ap.agent_id) ?? "Agente") : "Manual"),
      escapeCsvCell(ap.client_name),
      escapeCsvCell(`+${ap.client_phone}`),
      escapeCsvCell(ap.service_name),
      escapeCsvCell(ap.scheduled_date),
      escapeCsvCell(ap.scheduled_time.slice(0, 5)),
      escapeCsvCell(ap.status),
      escapeCsvCell(JSON.stringify(ap.metadata ?? {})),
    ]);
    const csv = [header.join(","), ...rows.map((r) => r.join(","))].join("\n");
    const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `compromissos-${orgSlug}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function handleExportRecordsCsv() {
    const header = [
      "Tipo",
      "Título",
      "Agente",
      "Contato",
      "Telefone",
      "Situação",
      "Prazo",
      "Resumo",
      "Dados Estruturados",
    ];
    const rows = filteredRecords.map((r) => [
      escapeCsvCell(
        RECORD_TYPE_LABELS[(r.record_type as RecordType) || "anotacao"] ?? r.record_type,
      ),
      escapeCsvCell(r.title),
      escapeCsvCell(r.agent_id ? (agentMap.get(r.agent_id) ?? "Agente") : "Manual"),
      escapeCsvCell(r.contact_name),
      escapeCsvCell(r.contact_phone),
      escapeCsvCell(RECORD_STATUS_LABELS[(r.status as RecordStatus) || "aberto"] ?? r.status),
      escapeCsvCell(r.due_date),
      escapeCsvCell(r.summary),
      escapeCsvCell(JSON.stringify(r.data ?? {})),
    ]);
    const csv = [header.join(","), ...rows.map((r) => r.join(","))].join("\n");
    const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `registros-agentes-${orgSlug}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="font-semibold text-2xl tracking-tight">Agenda &amp; Registros</h1>
        <p className="text-muted-foreground text-sm">
          Central universal para compromissos com data/hora e qualquer ficha, orçamento, ticket ou
          informação armazenada pelos seus agentes.
        </p>
      </div>

      <Tabs defaultValue="compromissos" className="w-full space-y-5">
        <TabsList className="flex flex-wrap h-auto gap-1">
          <TabsTrigger value="compromissos" className="gap-1.5 text-xs">
            <CalendarIcon className="h-3.5 w-3.5" />
            Compromissos ({appointments.length})
          </TabsTrigger>
          <TabsTrigger value="registros" className="gap-1.5 text-xs">
            <ClipboardListIcon className="h-3.5 w-3.5" />
            Registros &amp; Fichas ({records.length})
          </TabsTrigger>
          <TabsTrigger value="horarios" className="gap-1.5 text-xs">
            <ClockIcon className="h-3.5 w-3.5" />
            Horários
          </TabsTrigger>
          <TabsTrigger value="bloqueios" className="gap-1.5 text-xs">
            <CalendarOffIcon className="h-3.5 w-3.5" />
            Bloqueios ({blockedDates.length})
          </TabsTrigger>
          <TabsTrigger value="avisos" className="gap-1.5 text-xs">
            <BellIcon className="h-3.5 w-3.5" />
            Meus Avisos &amp; Calendários
          </TabsTrigger>
        </TabsList>

        {/* ABA 1: COMPROMISSOS */}
        <TabsContent value="compromissos" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-52">
                <SearchIcon className="absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
                <Input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Buscar cliente, assunto..."
                  className="h-8 pl-8 text-xs"
                />
              </div>
              <select
                value={agentFilterAp}
                onChange={(e) => setAgentFilterAp(e.target.value)}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="all">Todos os agentes</option>
                {agents.map((ag) => (
                  <option key={ag.id} value={ag.id}>
                    {ag.name}
                  </option>
                ))}
              </select>
              <select
                value={categoryFilterAp}
                onChange={(e) => setCategoryFilterAp(e.target.value)}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="all">Todas as categorias</option>
                {APPOINTMENT_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {CATEGORY_LABELS[cat]}
                  </option>
                ))}
              </select>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="all">Todos os status</option>
                <option value="confirmed">Confirmado</option>
                <option value="pending">Pendente</option>
                <option value="completed">Concluído</option>
                <option value="cancelled">Cancelado</option>
              </select>
            </div>

            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={handleExportAppointmentsCsv}
                disabled={filteredAppointments.length === 0}
                className="h-8 text-xs gap-1.5"
              >
                <DownloadIcon className="h-3.5 w-3.5" />
                CSV
              </Button>
              <Button
                size="sm"
                onClick={() => setShowNewAppointment((v) => !v)}
                className="h-8 text-xs gap-1.5"
              >
                <PlusIcon className="h-3.5 w-3.5" />
                Novo Compromisso
              </Button>
            </div>
          </div>

          {showNewAppointment && (
            <Card className="border-primary/40 bg-primary/5">
              <CardHeader className="py-3">
                <CardTitle className="text-sm">Agendar Compromisso</CardTitle>
              </CardHeader>
              <CardContent>
                <form
                  onSubmit={handleCreateManual}
                  className="grid grid-cols-1 gap-3 sm:grid-cols-4"
                >
                  <div className="space-y-1">
                    <Label className="text-xs">Cliente / Contato</Label>
                    <Input
                      value={clientName}
                      onChange={(e) => setClientName(e.target.value)}
                      placeholder="Nome completo"
                      required
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">WhatsApp</Label>
                    <Input
                      value={clientPhone}
                      onChange={(e) => setClientPhone(e.target.value)}
                      placeholder="11999998888"
                      required
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Assunto / Serviço</Label>
                    <Input
                      value={serviceName}
                      onChange={(e) => setServiceName(e.target.value)}
                      placeholder="Ex: Reunião / Avaliação"
                      required
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Categoria</Label>
                    <select
                      value={apCategory}
                      onChange={(e) => setApCategory(e.target.value as AppointmentCategory)}
                      className="flex h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                    >
                      {APPOINTMENT_CATEGORIES.map((cat) => (
                        <option key={cat} value={cat}>
                          {CATEGORY_LABELS[cat]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Agente responsável</Label>
                    <select
                      value={apAgentId}
                      onChange={(e) => setApAgentId(e.target.value)}
                      className="flex h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                    >
                      <option value="">Sem agente específico</option>
                      {agents.map((ag) => (
                        <option key={ag.id} value={ag.id}>
                          {ag.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Data</Label>
                    <Input
                      type="date"
                      value={scheduledDate}
                      onChange={(e) => setScheduledDate(e.target.value)}
                      required
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Hora</Label>
                    <Input
                      type="time"
                      value={scheduledTime}
                      onChange={(e) => setScheduledTime(e.target.value)}
                      required
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Observações</Label>
                    <Input
                      value={apNotes}
                      onChange={(e) => setApNotes(e.target.value)}
                      placeholder="Detalhes opcionais"
                    />
                  </div>
                  <div className="sm:col-span-4 flex justify-end gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setShowNewAppointment(false)}
                    >
                      Cancelar
                    </Button>
                    <Button type="submit" size="sm" disabled={isPending}>
                      Salvar Compromisso
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>
          )}

          <Card className="overflow-hidden">
            <CardContent className="p-0">
              {filteredAppointments.length === 0 ? (
                <p className="py-12 text-center text-xs text-muted-foreground">
                  Nenhum compromisso encontrado para esse filtro.
                </p>
              ) : (
                <div className="divide-y divide-border/60">
                  {filteredAppointments.map((ap) => {
                    const cat = (ap.category as AppointmentCategory) || "atendimento";
                    const agentName = ap.agent_id ? agentMap.get(ap.agent_id) : null;
                    return (
                      <div
                        key={ap.id}
                        className="flex flex-wrap items-start justify-between gap-4 p-4"
                      >
                        <div className="space-y-1 min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs text-primary font-semibold">
                              {ap.protocol}
                            </span>
                            <span className="font-medium text-sm">{ap.client_name}</span>
                            <Badge variant="secondary" className="text-[10px] font-normal">
                              {CATEGORY_LABELS[cat] ?? cat}
                            </Badge>
                            {agentName && (
                              <Badge variant="outline" className="text-[10px] gap-1 font-normal">
                                <BotIcon className="h-2.5 w-2.5 text-primary" />
                                {agentName}
                              </Badge>
                            )}
                            <Badge
                              variant="outline"
                              className={
                                ap.status === "confirmed"
                                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-600"
                                  : ap.status === "completed"
                                    ? "border-primary/40 bg-primary/10 text-primary"
                                    : ap.status === "cancelled"
                                      ? "border-destructive/40 bg-destructive/10 text-destructive"
                                      : "border-amber-500/40 text-amber-500"
                              }
                            >
                              {ap.status === "confirmed"
                                ? "Confirmado"
                                : ap.status === "completed"
                                  ? "Concluído"
                                  : ap.status === "cancelled"
                                    ? "Cancelado"
                                    : "Pendente"}
                            </Badge>
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {ap.service_name} ·{" "}
                            <strong className="text-foreground">
                              {ap.scheduled_date} às {ap.scheduled_time.slice(0, 5)}
                            </strong>{" "}
                            · WhatsApp: +{ap.client_phone}
                          </p>
                          {ap.notes && (
                            <p className="text-xs text-muted-foreground/90">{ap.notes}</p>
                          )}
                          {renderKeyValueChips(ap.metadata)}
                        </div>

                        {ap.status !== "cancelled" && ap.status !== "completed" && (
                          <div className="flex items-center gap-2 shrink-0">
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={isPending}
                              onClick={() => handleStatus(ap.id, "completed")}
                              className="h-7 text-xs gap-1"
                            >
                              <CheckCircle2Icon className="h-3.5 w-3.5 text-emerald-500" />
                              Concluir
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={isPending}
                              onClick={() => handleStatus(ap.id, "cancelled")}
                              className="h-7 text-xs gap-1 text-destructive"
                            >
                              <XCircleIcon className="h-3.5 w-3.5" />
                              Cancelar
                            </Button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ABA 2: REGISTROS & FICHAS ESTRUTURADAS DE QUALQUER AGENTE */}
        <TabsContent value="registros" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-52">
                <SearchIcon className="absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
                <Input
                  value={recSearch}
                  onChange={(e) => setRecSearch(e.target.value)}
                  placeholder="Buscar título, contato, campo..."
                  className="h-8 pl-8 text-xs"
                />
              </div>
              <select
                value={recAgentFilter}
                onChange={(e) => setRecAgentFilter(e.target.value)}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="all">Todos os agentes</option>
                {agents.map((ag) => (
                  <option key={ag.id} value={ag.id}>
                    {ag.name}
                  </option>
                ))}
              </select>
              <select
                value={recTypeFilter}
                onChange={(e) => setRecTypeFilter(e.target.value)}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="all">Todos os tipos</option>
                {RECORD_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {RECORD_TYPE_LABELS[t]}
                  </option>
                ))}
              </select>
              <select
                value={recStatusFilter}
                onChange={(e) => setRecStatusFilter(e.target.value)}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="all">Todas as situações</option>
                {RECORD_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {RECORD_STATUS_LABELS[st]}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={handleExportRecordsCsv}
                disabled={filteredRecords.length === 0}
                className="h-8 text-xs gap-1.5"
              >
                <DownloadIcon className="h-3.5 w-3.5" />
                CSV
              </Button>
              <Button
                size="sm"
                onClick={() => setShowNewRecord((v) => !v)}
                className="h-8 text-xs gap-1.5"
              >
                <PlusIcon className="h-3.5 w-3.5" />
                Novo Registro
              </Button>
            </div>
          </div>

          {showNewRecord && (
            <Card className="border-primary/40 bg-primary/5">
              <CardHeader className="py-3">
                <CardTitle className="text-sm">Armazenar Informação / Ficha Manual</CardTitle>
                <CardDescription className="text-xs">
                  Guarde leads, orçamentos, tickets, pedidos, cobranças ou qualquer campo
                  personalizado.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <form
                  onSubmit={handleCreateRecord}
                  className="grid grid-cols-1 gap-3 sm:grid-cols-3"
                >
                  <div className="space-y-1">
                    <Label className="text-xs">Tipo</Label>
                    <select
                      value={recType}
                      onChange={(e) => setRecType(e.target.value as RecordType)}
                      className="flex h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                    >
                      {RECORD_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {RECORD_TYPE_LABELS[t]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Título</Label>
                    <Input
                      value={recTitle}
                      onChange={(e) => setRecTitle(e.target.value)}
                      placeholder="Ex: Orçamento Site Institucional"
                      required
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Agente associado</Label>
                    <select
                      value={recAgentId}
                      onChange={(e) => setRecAgentId(e.target.value)}
                      className="flex h-9 w-full rounded-md border border-input bg-background px-2 text-xs"
                    >
                      <option value="">Sem agente específico</option>
                      {agents.map((ag) => (
                        <option key={ag.id} value={ag.id}>
                          {ag.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Nome do contato</Label>
                    <Input
                      value={recContactName}
                      onChange={(e) => setRecContactName(e.target.value)}
                      placeholder="Ex: João Pereira"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Telefone / WhatsApp</Label>
                    <Input
                      value={recContactPhone}
                      onChange={(e) => setRecContactPhone(e.target.value)}
                      placeholder="11999998888"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Data limite (opcional)</Label>
                    <Input
                      type="date"
                      value={recDueDate}
                      onChange={(e) => setRecDueDate(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1 sm:col-span-2">
                    <Label className="text-xs">Resumo</Label>
                    <Textarea
                      value={recSummary}
                      onChange={(e) => setRecSummary(e.target.value)}
                      rows={2}
                      placeholder="Contexto ou observações principais..."
                      className="text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Campos extras (chave: valor por linha)</Label>
                    <Textarea
                      value={recExtraFieldsText}
                      onChange={(e) => setRecExtraFieldsText(e.target.value)}
                      rows={2}
                      placeholder={"valor: R$ 1.200\nprioridade: alta"}
                      className="text-xs font-mono"
                    />
                  </div>
                  <div className="sm:col-span-3 flex justify-end gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setShowNewRecord(false)}
                    >
                      Cancelar
                    </Button>
                    <Button type="submit" size="sm" disabled={isPending}>
                      Salvar Registro
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>
          )}

          <Card className="overflow-hidden">
            <CardContent className="p-0">
              {filteredRecords.length === 0 ? (
                <div className="py-12 text-center space-y-1.5">
                  <ClipboardListIcon className="h-8 w-8 text-muted-foreground/40 mx-auto" />
                  <p className="text-sm font-medium">Nenhum registro salvo ainda</p>
                  <p className="text-xs text-muted-foreground max-w-md mx-auto">
                    Quando qualquer agente usar{" "}
                    <code className="text-foreground">salvar-registro</code> para guardar fichas,
                    pedidos, chamados ou orçamentos, tudo aparecerá organizado aqui.
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-border/60">
                  {filteredRecords.map((rec) => {
                    const rType = (rec.record_type as RecordType) || "anotacao";
                    const rStatus = (rec.status as RecordStatus) || "aberto";
                    const agentName = rec.agent_id ? agentMap.get(rec.agent_id) : null;
                    return (
                      <div
                        key={rec.id}
                        className="flex flex-wrap items-start justify-between gap-4 p-4"
                      >
                        <div className="space-y-1 min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant="secondary" className="text-[10px]">
                              {RECORD_TYPE_LABELS[rType] ?? rType}
                            </Badge>
                            <span className="font-medium text-sm">{rec.title}</span>
                            {agentName && (
                              <Badge variant="outline" className="text-[10px] gap-1 font-normal">
                                <BotIcon className="h-2.5 w-2.5 text-primary" />
                                {agentName}
                              </Badge>
                            )}
                            {rec.due_date && (
                              <span className="font-mono text-[11px] text-amber-600 dark:text-amber-400">
                                Prazo: {rec.due_date}
                                {rec.due_time ? ` ${rec.due_time.slice(0, 5)}` : ""}
                              </span>
                            )}
                          </div>

                          {(rec.contact_name || rec.contact_phone) && (
                            <p className="text-xs text-muted-foreground">
                              Contato:{" "}
                              <strong className="text-foreground">
                                {rec.contact_name || "Sem nome"}
                              </strong>
                              {rec.contact_phone ? ` · +${rec.contact_phone}` : ""}
                            </p>
                          )}

                          {rec.summary && (
                            <p className="text-xs text-muted-foreground/90 whitespace-pre-wrap">
                              {rec.summary}
                            </p>
                          )}

                          {renderKeyValueChips(rec.data)}
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <select
                            value={rStatus}
                            disabled={isPending}
                            onChange={(e) =>
                              handleRecordStatus(rec.id, e.target.value as RecordStatus)
                            }
                            className="h-7 rounded-md border border-input bg-background px-2 text-xs"
                          >
                            {RECORD_STATUSES.map((st) => (
                              <option key={st} value={st}>
                                {RECORD_STATUS_LABELS[st]}
                              </option>
                            ))}
                          </select>
                          <Button
                            size="icon"
                            variant="ghost"
                            disabled={isPending}
                            onClick={() => handleDeleteRecord(rec.id)}
                            title="Excluir registro"
                            className="h-7 w-7 text-muted-foreground hover:text-destructive"
                          >
                            <Trash2Icon className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ABA 3: HORÁRIOS DE FUNCIONAMENTO */}
        <TabsContent value="horarios">
          <Card>
            <CardHeader className="border-b border-border/60 bg-muted/20 py-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-base">Grade Semanal de Disponibilidade</CardTitle>
                  <CardDescription className="text-xs">
                    Os agentes usam exatamente estes dias e intervalos ao consultar horários livres.
                  </CardDescription>
                </div>
                {podeEditarHorarios && (
                  <Button
                    size="sm"
                    onClick={handleSaveRules}
                    disabled={isPending}
                    className="gap-1.5"
                  >
                    <SaveIcon className="h-4 w-4" />
                    {isPending ? "Salvando..." : "Salvar Grade"}
                  </Button>
                )}
              </div>
            </CardHeader>
            <CardContent className="p-0 divide-y divide-border/50">
              {rules.map((rule) => (
                <div
                  key={rule.dayOfWeek}
                  className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-12 sm:items-center"
                >
                  <div className="sm:col-span-3 flex items-center gap-2.5">
                    <input
                      type="checkbox"
                      checked={rule.isActive}
                      disabled={!podeEditarHorarios || isPending}
                      onChange={(e) =>
                        setRules((prev) =>
                          prev.map((r) =>
                            r.dayOfWeek === rule.dayOfWeek
                              ? { ...r, isActive: e.target.checked }
                              : r,
                          ),
                        )
                      }
                      className="h-4 w-4 accent-primary"
                    />
                    <span
                      className={`text-sm font-medium ${!rule.isActive ? "text-muted-foreground line-through" : ""}`}
                    >
                      {DAY_NAMES[rule.dayOfWeek]}
                    </span>
                  </div>

                  <div className="sm:col-span-3 flex items-center gap-2">
                    <Label className="text-xs text-muted-foreground w-12">Início</Label>
                    <Input
                      type="time"
                      value={rule.startTime}
                      disabled={!rule.isActive || !podeEditarHorarios || isPending}
                      onChange={(e) =>
                        setRules((prev) =>
                          prev.map((r) =>
                            r.dayOfWeek === rule.dayOfWeek
                              ? { ...r, startTime: e.target.value }
                              : r,
                          ),
                        )
                      }
                      className="h-8 text-xs"
                    />
                  </div>

                  <div className="sm:col-span-3 flex items-center gap-2">
                    <Label className="text-xs text-muted-foreground w-10">Fim</Label>
                    <Input
                      type="time"
                      value={rule.endTime}
                      disabled={!rule.isActive || !podeEditarHorarios || isPending}
                      onChange={(e) =>
                        setRules((prev) =>
                          prev.map((r) =>
                            r.dayOfWeek === rule.dayOfWeek ? { ...r, endTime: e.target.value } : r,
                          ),
                        )
                      }
                      className="h-8 text-xs"
                    />
                  </div>

                  <div className="sm:col-span-3 flex items-center gap-2">
                    <Label className="text-xs text-muted-foreground whitespace-nowrap">
                      Vaga (min)
                    </Label>
                    <Input
                      type="number"
                      min={15}
                      max={480}
                      step={15}
                      value={rule.slotDurationMinutes}
                      disabled={!rule.isActive || !podeEditarHorarios || isPending}
                      onChange={(e) =>
                        setRules((prev) =>
                          prev.map((r) =>
                            r.dayOfWeek === rule.dayOfWeek
                              ? { ...r, slotDurationMinutes: Number(e.target.value) || 60 }
                              : r,
                          ),
                        )
                      }
                      className="h-8 text-xs"
                    />
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ABA 4: BLOQUEIOS E FERIADOS */}
        <TabsContent value="bloqueios" className="space-y-4">
          {podeEditarHorarios && (
            <Card>
              <CardHeader className="py-4">
                <CardTitle className="text-sm font-medium flex items-center gap-2">
                  <CalendarOffIcon className="h-4 w-4 text-amber-500" />
                  Bloquear Data (Feriado, Folga ou Evento)
                </CardTitle>
              </CardHeader>
              <CardContent>
                <form
                  onSubmit={handleCreateBlock}
                  className="grid grid-cols-1 gap-3 sm:grid-cols-6"
                >
                  <div className="space-y-1 sm:col-span-2">
                    <Label htmlFor="blkDate" className="text-xs">
                      Data
                    </Label>
                    <Input
                      id="blkDate"
                      type="date"
                      value={blockDate}
                      onChange={(e) => setBlockDate(e.target.value)}
                      required
                    />
                  </div>
                  <div className="space-y-1 sm:col-span-3">
                    <Label htmlFor="blkReason" className="text-xs">
                      Motivo (opcional)
                    </Label>
                    <Input
                      id="blkReason"
                      value={blockReason}
                      onChange={(e) => setBlockReason(e.target.value)}
                      placeholder="Ex: Feriado Nacional"
                    />
                  </div>
                  <div className="flex items-end">
                    <Button type="submit" disabled={isPending} className="w-full h-9">
                      Bloquear
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>
          )}

          <Card className="overflow-hidden">
            <CardContent className="p-0">
              {blockedDates.length === 0 ? (
                <p className="py-12 text-center text-xs text-muted-foreground">
                  Nenhuma data específica bloqueada.
                </p>
              ) : (
                <div className="divide-y divide-border/60">
                  {blockedDates.map((b) => (
                    <div key={b.id} className="flex items-center justify-between gap-4 p-4">
                      <div>
                        <p className="font-mono text-sm font-medium">{b.blocked_date}</p>
                        <p className="text-xs text-muted-foreground">
                          {b.reason || "Dia sem atendimento"}
                        </p>
                      </div>
                      {podeEditarHorarios && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={isPending}
                          onClick={() => handleRemoveBlock(b.id)}
                          className="h-7 text-xs gap-1 text-destructive"
                        >
                          <Trash2Icon className="h-3.5 w-3.5" />
                          Liberar
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ABA 5: MEUS AVISOS & CALENDÁRIOS */}
        <TabsContent value="avisos" className="space-y-4">
          <OwnerRemindersTab
            orgSlug={orgSlug}
            initialSettings={initialOwnerSettings}
            hasOwnerNotifyPhone={hasOwnerNotifyPhone}
            podeEditar={podeEditarHorarios}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
