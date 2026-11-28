"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  CalendarIcon,
  CalendarOffIcon,
  CheckCircle2Icon,
  ClockIcon,
  DownloadIcon,
  PlusIcon,
  SaveIcon,
  SearchIcon,
  Trash2Icon,
  XCircleIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  atualizarStatusReservaAction,
  criarBloqueioDataAction,
  criarReservaManualAction,
  removerBloqueioDataAction,
  salvarHorariosFuncionamentoAction,
} from "@/lib/agenda/actions";
import type { Tables } from "@/types/supabase";

type Appointment = Tables<"appointments">;
type Rule = Tables<"availability_rules">;
type BlockedDate = Tables<"blocked_dates">;

const DAY_NAMES = [
  "Domingo",
  "Segunda-feira",
  "Terça-feira",
  "Quarta-feira",
  "Quinta-feira",
  "Sexta-feira",
  "Sábado",
];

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

type Props = {
  orgSlug: string;
  initialAppointments: Appointment[];
  initialRules: Rule[];
  initialBlockedDates: BlockedDate[];
  podeEditarHorarios: boolean;
};

export function AgendaClient({
  orgSlug,
  initialAppointments,
  initialRules,
  initialBlockedDates,
  podeEditarHorarios,
}: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [appointments, setAppointments] = useState(initialAppointments);
  const [rules, setRules] = useState<DayRuleForm[]>(() => buildInitialRules(initialRules));
  const [blockedDates, setBlockedDates] = useState(initialBlockedDates);

  // Busca e filtros na agenda
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");

  // Formulário reserva manual
  const [clientName, setClientName] = useState("");
  const [clientPhone, setClientPhone] = useState("");
  const [serviceName, setServiceName] = useState("");
  const [scheduledDate, setScheduledDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [scheduledTime, setScheduledTime] = useState("10:00");

  // Formulário bloqueio de data
  const [blockDate, setBlockDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [blockReason, setBlockReason] = useState("");

  const filteredAppointments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return appointments.filter((ap) => {
      if (statusFilter !== "all" && ap.status !== statusFilter) return false;
      if (q) {
        const hay = `${ap.protocol} ${ap.client_name} ${ap.client_phone} ${ap.service_name} ${ap.scheduled_date}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [appointments, searchQuery, statusFilter]);

  function handleSaveRules() {
    startTransition(async () => {
      const res = await salvarHorariosFuncionamentoAction({ orgSlug, rules });
      if (!res.ok) {
        toast.error(res.error || "Erro ao salvar horários.");
        return;
      }
      toast.success("Horários de atendimento salvos! A secretária já consulta essa grade real.");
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
        scheduledDate,
        scheduledTime,
      });
      if (!res.ok) {
        toast.error(res.error || "Não foi possível criar reserva.");
        return;
      }
      toast.success(`Reserva ${res.data?.protocol} confirmada!`);
      setClientName("");
      setClientPhone("");
      setServiceName("");
      router.refresh();
    });
  }

  function handleStatus(appointmentId: string, status: "confirmed" | "completed" | "cancelled") {
    startTransition(async () => {
      const res = await atualizarStatusReservaAction({ orgSlug, appointmentId, status });
      if (!res.ok) {
        toast.error(res.error || "Erro ao atualizar reserva.");
        return;
      }
      setAppointments((prev) =>
        prev.map((a) => (a.id === appointmentId ? { ...a, status } : a)),
      );
      toast.success("Status da reserva atualizado.");
      router.refresh();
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
      toast.success(`Data ${blockDate} bloqueada com sucesso!`);
      setBlockReason("");
      router.refresh();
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

  function handleExportCsv() {
    const header = ["Protocolo", "Cliente", "WhatsApp", "Serviço", "Data", "Hora", "Status"];
    const rows = filteredAppointments.map((ap) => [
      escapeCsvCell(ap.protocol),
      escapeCsvCell(ap.client_name),
      escapeCsvCell(`+${ap.client_phone}`),
      escapeCsvCell(ap.service_name),
      escapeCsvCell(ap.scheduled_date),
      escapeCsvCell(ap.scheduled_time.slice(0, 5)),
      escapeCsvCell(ap.status),
    ]);
    const csv = [header.join(","), ...rows.map((r) => r.join(","))].join("\n");
    const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `agenda-${orgSlug}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <span className="label-mono">/ agenda e reservas</span>
          <h1 className="font-semibold text-3xl tracking-tight">Agenda, Horários &amp; Bloqueios</h1>
          <p className="text-muted-foreground text-sm">
            Gerencie as reservas feitas no WhatsApp, horários de funcionamento, feriados e lembretes automáticos.
          </p>
        </div>

        <Button
          size="sm"
          variant="outline"
          onClick={handleExportCsv}
          disabled={filteredAppointments.length === 0}
          className="text-xs gap-1.5"
        >
          <DownloadIcon className="h-3.5 w-3.5" />
          Exportar CSV
        </Button>
      </div>

      <Tabs defaultValue="reservas" className="w-full">
        <TabsList>
          <TabsTrigger value="reservas" className="gap-1.5 text-xs">
            <CalendarIcon className="h-3.5 w-3.5" />
            Reservas ({appointments.length})
          </TabsTrigger>
          <TabsTrigger value="horarios" className="gap-1.5 text-xs">
            <ClockIcon className="h-3.5 w-3.5" />
            Horários de Funcionamento
          </TabsTrigger>
          <TabsTrigger value="bloqueios" className="gap-1.5 text-xs">
            <CalendarOffIcon className="h-3.5 w-3.5" />
            Bloqueios &amp; Feriados ({blockedDates.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="reservas" className="mt-4 space-y-6">
          {/* Nova Reserva Manual */}
          <Card>
            <CardHeader className="py-4">
              <CardTitle className="text-sm font-medium flex items-center gap-2">
                <PlusIcon className="h-4 w-4 text-primary" />
                Nova Reserva Manual
              </CardTitle>
              <CardDescription className="text-xs">
                Agende um cliente diretamente (o horário ficará automaticamente bloqueado na IA do WhatsApp).
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleCreateManual} className="grid grid-cols-1 gap-3 sm:grid-cols-6">
                <div className="space-y-1 sm:col-span-2">
                  <Label htmlFor="apName" className="text-xs">Nome do Cliente</Label>
                  <Input
                    id="apName"
                    value={clientName}
                    onChange={(e) => setClientName(e.target.value)}
                    placeholder="Maria Silva"
                    required
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="apPhone" className="text-xs">WhatsApp</Label>
                  <Input
                    id="apPhone"
                    value={clientPhone}
                    onChange={(e) => setClientPhone(e.target.value)}
                    placeholder="11999998888"
                    required
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="apService" className="text-xs">Serviço</Label>
                  <Input
                    id="apService"
                    value={serviceName}
                    onChange={(e) => setServiceName(e.target.value)}
                    placeholder="Ensaio Gestante"
                    required
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="apDate" className="text-xs">Data</Label>
                  <Input
                    id="apDate"
                    type="date"
                    value={scheduledDate}
                    onChange={(e) => setScheduledDate(e.target.value)}
                    required
                  />
                </div>
                <div className="space-y-1 flex flex-col justify-end">
                  <div className="flex items-end gap-2">
                    <div className="space-y-1 flex-1">
                      <Label htmlFor="apTime" className="text-xs">Hora</Label>
                      <Input
                        id="apTime"
                        type="time"
                        value={scheduledTime}
                        onChange={(e) => setScheduledTime(e.target.value)}
                        required
                      />
                    </div>
                    <Button type="submit" disabled={isPending} size="sm" className="h-9">
                      Agendar
                    </Button>
                  </div>
                </div>
              </form>
            </CardContent>
          </Card>

          {/* Lista de Reservas */}
          <Card className="overflow-hidden">
            <CardHeader className="border-b border-border/60 bg-muted/20 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle className="label-mono text-[11px]">
                  Agendamentos Registrados ({filteredAppointments.length})
                </CardTitle>
                <div className="flex flex-wrap items-center gap-2">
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
                  <div className="relative w-52">
                    <SearchIcon className="absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
                    <Input
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Buscar cliente, data..."
                      className="h-8 pl-8 text-xs"
                    />
                  </div>
                </div>
              </div>
            </CardHeader>
            <CardContent className="p-0">
              {filteredAppointments.length === 0 ? (
                <p className="py-12 text-center text-xs text-muted-foreground">
                  Nenhuma reserva encontrada para esse filtro.
                </p>
              ) : (
                <div className="divide-y divide-border/60">
                  {filteredAppointments.map((ap) => (
                    <div
                      key={ap.id}
                      className="flex flex-wrap items-center justify-between gap-4 p-4"
                    >
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs text-primary font-semibold">
                            {ap.protocol}
                          </span>
                          <span className="font-medium text-sm">{ap.client_name}</span>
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
                      </div>

                      {ap.status !== "cancelled" && ap.status !== "completed" && (
                        <div className="flex items-center gap-2">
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
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="horarios" className="mt-4">
          <Card>
            <CardHeader className="border-b border-border/60 bg-muted/20 py-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-base">Grade Semanal de Disponibilidade</CardTitle>
                  <CardDescription className="text-xs">
                    A secretária IA usa exatamente estes dias, horários e duração de intervalo ao oferecer vagas.
                  </CardDescription>
                </div>
                {podeEditarHorarios && (
                  <Button size="sm" onClick={handleSaveRules} disabled={isPending} className="gap-1.5">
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
                    <span className={`text-sm font-medium ${!rule.isActive ? "text-muted-foreground line-through" : ""}`}>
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
                            r.dayOfWeek === rule.dayOfWeek ? { ...r, startTime: e.target.value } : r,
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
                    <Label className="text-xs text-muted-foreground whitespace-nowrap">Vaga (min)</Label>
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

        <TabsContent value="bloqueios" className="mt-4 space-y-6">
          {podeEditarHorarios && (
            <Card>
              <CardHeader className="py-4">
                <CardTitle className="text-sm font-medium flex items-center gap-2">
                  <CalendarOffIcon className="h-4 w-4 text-amber-500" />
                  Bloquear Data (Feriado, Folga ou Evento Externo)
                </CardTitle>
                <CardDescription className="text-xs">
                  Datas bloqueadas nunca são oferecidas nem reservadas pela secretária no WhatsApp.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleCreateBlock} className="grid grid-cols-1 gap-3 sm:grid-cols-6">
                  <div className="space-y-1 sm:col-span-2">
                    <Label htmlFor="blkDate" className="text-xs">Data</Label>
                    <Input
                      id="blkDate"
                      type="date"
                      value={blockDate}
                      onChange={(e) => setBlockDate(e.target.value)}
                      required
                    />
                  </div>
                  <div className="space-y-1 sm:col-span-3">
                    <Label htmlFor="blkReason" className="text-xs">Motivo (opcional)</Label>
                    <Input
                      id="blkReason"
                      value={blockReason}
                      onChange={(e) => setBlockReason(e.target.value)}
                      placeholder="Ex: Feriado Nacional, Casamento Externo..."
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
            <CardHeader className="border-b border-border/60 bg-muted/20 py-3">
              <CardTitle className="label-mono text-[11px]">
                Datas Bloqueadas ({blockedDates.length})
              </CardTitle>
            </CardHeader>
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
      </Tabs>
    </div>
  );
}
