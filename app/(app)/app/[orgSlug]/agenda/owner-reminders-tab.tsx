"use client";

import {
  BellIcon,
  CalendarSyncIcon,
  CheckCircle2Icon,
  Loader2Icon,
  RefreshCwIcon,
  SaveIcon,
  SendIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  type AgendaPreviewResult,
  enviarTesteAvisoAgendaAction,
  salvarConfiguracaoAvisosAgendaAction,
  testarLeituraAgendaUnificadaAction,
} from "@/lib/agenda/actions";

const OFFSET_PRESETS = [
  { minutes: 5, label: "5 min" },
  { minutes: 15, label: "15 min" },
  { minutes: 30, label: "30 min" },
  { minutes: 60, label: "1h (60 min)" },
  { minutes: 120, label: "2h (120 min)" },
  { minutes: 1440, label: "24h" },
];

export type OwnerRemindersInitialSettings = {
  ownerRemindersEnabled: boolean;
  ownerReminderMinutes: number[];
  ownerMorningBriefingEnabled: boolean;
  ownerMorningBriefingTime: string;
  icsCalendarUrl: string;
  useMacosCalendar: boolean;
};

type Props = {
  orgSlug: string;
  initialSettings: OwnerRemindersInitialSettings;
  hasOwnerNotifyPhone: boolean;
  podeEditar: boolean;
};

function sourceBadgeLabel(source: "atendeai" | "ics" | "macos"): string {
  if (source === "ics") return "Calendário .ics";
  if (source === "macos") return "Calendário do Mac";
  return "AtendeAI";
}

export function OwnerRemindersTab({
  orgSlug,
  initialSettings,
  hasOwnerNotifyPhone,
  podeEditar,
}: Props) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [remindersEnabled, setRemindersEnabled] = useState(initialSettings.ownerRemindersEnabled);
  const [reminderMinutes, setReminderMinutes] = useState<number[]>(
    initialSettings.ownerReminderMinutes.length > 0
      ? initialSettings.ownerReminderMinutes
      : [60, 15],
  );
  const [morningEnabled, setMorningEnabled] = useState(initialSettings.ownerMorningBriefingEnabled);
  const [morningTime, setMorningTime] = useState(
    initialSettings.ownerMorningBriefingTime || "08:00",
  );
  const [icsUrl, setIcsUrl] = useState(initialSettings.icsCalendarUrl);
  const [useMacos, setUseMacos] = useState(initialSettings.useMacosCalendar);
  const [preview, setPreview] = useState<AgendaPreviewResult | null>(null);

  function toggleOffset(minutes: number) {
    setReminderMinutes((prev) => {
      if (prev.includes(minutes)) {
        if (prev.length === 1) return prev;
        return prev.filter((m) => m !== minutes);
      }
      return [...prev, minutes].sort((a, b) => b - a);
    });
  }

  function handleSave() {
    startTransition(async () => {
      const res = await salvarConfiguracaoAvisosAgendaAction({
        orgSlug,
        ownerRemindersEnabled: remindersEnabled,
        ownerReminderMinutes: reminderMinutes,
        ownerMorningBriefingEnabled: morningEnabled,
        ownerMorningBriefingTime: morningTime,
        icsCalendarUrl: icsUrl,
        useMacosCalendar: useMacos,
      });
      if (!res.ok) {
        toast.error(res.error || "Não foi possível salvar as configurações.");
        return;
      }
      toast.success("Avisos da agenda e fontes de calendário salvos!");
      router.refresh();
    });
  }

  function handleTestRead() {
    startTransition(async () => {
      const res = await testarLeituraAgendaUnificadaAction({ orgSlug });
      if (!res.ok) {
        toast.error(res.error || "Não foi possível ler sua agenda.");
        return;
      }
      if (res.data) {
        setPreview(res.data);
        toast.success(`${res.data.events.length} compromisso(s) encontrados nos próximos 7 dias.`);
      }
    });
  }

  function handleSendTestAlert() {
    startTransition(async () => {
      const res = await enviarTesteAvisoAgendaAction({ orgSlug });
      if (!res.ok) {
        toast.error(res.error || "Não foi possível enviar o aviso de teste.");
        return;
      }
      toast.success("Aviso de teste enviado no seu WhatsApp!");
    });
  }

  return (
    <div className="space-y-4">
      {!hasOwnerNotifyPhone && (
        <Card className="border-amber-500/40 bg-amber-500/10">
          <CardContent className="flex items-start gap-3 p-4 text-xs">
            <TriangleAlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
            <div>
              <p className="font-medium text-foreground">
                Número do WhatsApp do responsável não configurado
              </p>
              <p className="mt-0.5 text-muted-foreground">
                Defina o seu número pessoal em{" "}
                <span className="font-medium text-foreground">
                  WhatsApp &amp; Celular → Notificações
                </span>{" "}
                para receber os avisos e o resumo matinal automaticamente.
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <BellIcon className="h-4 w-4 text-primary" />
            Meus Avisos no WhatsApp
          </CardTitle>
          <CardDescription className="text-xs">
            O worker verifica sua agenda a cada 1 minuto e te avisa no seu WhatsApp pessoal antes de
            cada compromisso — sem duplicar alertas.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="flex items-center justify-between gap-4 rounded-lg border border-border/70 p-3">
            <div>
              <p className="font-medium text-sm">Avisos automáticos de antecedência</p>
              <p className="text-muted-foreground text-xs">
                Envia alerta no seu WhatsApp antes de compromissos com horário marcado.
              </p>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={remindersEnabled}
                disabled={!podeEditar || isPending}
                onChange={(e) => setRemindersEnabled(e.target.checked)}
                className="h-4 w-4 accent-primary"
              />
              {remindersEnabled ? "Ativo" : "Desativado"}
            </label>
          </div>

          <div className="space-y-2">
            <Label className="text-xs">Avisar com quanto tempo de antecedência?</Label>
            <div className="flex flex-wrap gap-2">
              {OFFSET_PRESETS.map((preset) => {
                const selected = reminderMinutes.includes(preset.minutes);
                return (
                  <Button
                    key={preset.minutes}
                    type="button"
                    size="sm"
                    variant={selected ? "default" : "outline"}
                    disabled={!podeEditar || isPending || !remindersEnabled}
                    onClick={() => toggleOffset(preset.minutes)}
                    className="h-8 text-xs"
                  >
                    {selected && <CheckCircle2Icon className="mr-1 h-3.5 w-3.5" />}
                    {preset.label}
                  </Button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-col gap-3 rounded-lg border border-border/70 p-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-medium text-sm">Resumo matinal da agenda</p>
              <p className="text-muted-foreground text-xs">
                Receba todos os dias sua lista de compromissos do dia no WhatsApp.
              </p>
            </div>
            <div className="flex items-center gap-3">
              <Input
                type="time"
                value={morningTime}
                disabled={!podeEditar || isPending || !morningEnabled}
                onChange={(e) => setMorningTime(e.target.value)}
                className="h-8 w-28 text-xs"
              />
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={morningEnabled}
                  disabled={!podeEditar || isPending}
                  onChange={(e) => setMorningEnabled(e.target.checked)}
                  className="h-4 w-4 accent-primary"
                />
                {morningEnabled ? "Ativo" : "Desativado"}
              </label>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <CalendarSyncIcon className="h-4 w-4 text-primary" />
            Fontes de Calendário Externas
          </CardTitle>
          <CardDescription className="text-xs">
            Além da agenda interna do AtendeAI, você pode unificar Google Agenda / iCloud / Outlook
            (.ics) e o app Calendário do seu Mac.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="ics-calendar-url" className="text-xs">
              Link secreto iCal (.ics) — Google Agenda / Apple iCloud / Outlook
            </Label>
            <Input
              id="ics-calendar-url"
              type="url"
              placeholder="https://calendar.google.com/calendar/ical/.../basic.ics"
              value={icsUrl}
              disabled={!podeEditar || isPending}
              onChange={(e) => setIcsUrl(e.target.value)}
              className="text-xs"
            />
            <p className="text-[11px] text-muted-foreground">
              No Google Agenda: Configurações → sua agenda → Integrar agenda → copie{" "}
              <span className="font-medium text-foreground">
                “Endereço secreto no formato iCal”
              </span>
              . No iCloud: compartilhe o calendário como público somente-leitura e troque{" "}
              <code>webcal://</code> por <code>https://</code>.
            </p>
          </div>

          <div className="flex items-center justify-between gap-4 rounded-lg border border-border/70 p-3">
            <div>
              <p className="font-medium text-sm">Ler app Calendário do Mac (Calendar.app)</p>
              <p className="text-muted-foreground text-xs">
                Somente leitura local no macOS. Na primeira execução, libere a permissão em Ajustes
                do Sistema → Privacidade → Automação.
              </p>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={useMacos}
                disabled={!podeEditar || isPending}
                onChange={(e) => setUseMacos(e.target.checked)}
                className="h-4 w-4 accent-primary"
              />
              {useMacos ? "Ativo" : "Desativado"}
            </label>
          </div>

          <div className="flex flex-wrap gap-2 pt-1">
            {podeEditar && (
              <Button
                size="sm"
                disabled={isPending}
                onClick={handleSave}
                className="gap-1.5 text-xs"
              >
                {isPending ? (
                  <Loader2Icon className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <SaveIcon className="h-3.5 w-3.5" />
                )}
                Salvar configurações
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={!podeEditar || isPending}
              onClick={handleTestRead}
              className="gap-1.5 text-xs"
            >
              <RefreshCwIcon className="h-3.5 w-3.5" />
              Testar leitura da agenda
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!podeEditar || isPending || !hasOwnerNotifyPhone}
              onClick={handleSendTestAlert}
              className="gap-1.5 text-xs"
            >
              <SendIcon className="h-3.5 w-3.5" />
              Enviar aviso de teste no WhatsApp
            </Button>
          </div>

          {preview && (
            <div className="mt-3 space-y-2 rounded-lg border border-border/70 bg-muted/30 p-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-medium">
                  Próximos 7 dias ({preview.startDateIso} → {preview.endDateIso}):
                </span>
                <Badge variant="outline" className="text-[11px]">
                  AtendeAI: {preview.sourcesStatus.atendeaiCount}
                </Badge>
                <Badge variant="outline" className="text-[11px]">
                  .ics: {preview.sourcesStatus.icsCount}
                </Badge>
                <Badge variant="outline" className="text-[11px]">
                  Mac: {preview.sourcesStatus.macosCount}
                </Badge>
              </div>
              {preview.sourcesStatus.macosWarning && (
                <p className="text-[11px] text-amber-500">{preview.sourcesStatus.macosWarning}</p>
              )}
              {preview.events.length === 0 ? (
                <p className="text-muted-foreground text-xs">
                  Nenhum compromisso encontrado neste período.
                </p>
              ) : (
                <div className="divide-y divide-border/50">
                  {preview.events.slice(0, 15).map((ev) => (
                    <div
                      key={ev.eventKey}
                      className="flex flex-wrap items-center justify-between gap-2 py-1.5 text-xs"
                    >
                      <div>
                        <span className="font-mono text-muted-foreground">
                          {ev.dateIso} {ev.allDay ? "dia todo" : (ev.startTime ?? "--:--")}
                        </span>{" "}
                        <span className="font-medium">{ev.title}</span>
                        {ev.location ? (
                          <span className="text-muted-foreground"> • {ev.location}</span>
                        ) : null}
                      </div>
                      <Badge variant="secondary" className="text-[10px]">
                        {sourceBadgeLabel(ev.source)}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
