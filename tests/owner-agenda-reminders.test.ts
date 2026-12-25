import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import {
  filterCalendarEventsByQuery,
  mergeAndDedupeCalendarEvents,
  normalizeReminderMinutesList,
  type UnifiedCalendarEvent,
} from "@/lib/agenda/unified-calendar";
import { criarAcoesDoMotor, formatAgendaConsultationReport } from "@/lib/agents/acoes";
import type { ToolContext } from "@/lib/agents/tool-context";
import { consultarAgenda } from "@/lib/agents/tools/consultar-agenda";
import { gerenciarCompromisso } from "@/lib/agents/tools/gerenciar-compromisso";
import {
  formatOwnerAdvanceReminder,
  formatOwnerMorningBriefing,
  isMorningBriefingTime,
  isWithinMinuteWindow,
} from "@/lib/automation/owner-agenda-reminders";
import { parseIcsEventsForRange, validateIcsCalendarUrl } from "@/lib/personal/ics-parser";
import { resolveEventKitProjectRoot } from "@/lib/personal/macos-calendar";
import type { Database } from "@/types/supabase";

describe("Agenda Unificada e Avisos Proativos do Dono", () => {
  it("parseIcsEventsForRange expande eventos únicos, semanais com BYDAY, mensais e respeita UNTIL e LOCATION", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:ev-single",
      "SUMMARY:Consulta médica",
      "LOCATION:Clínica Central",
      "DTSTART:20261226T140000Z",
      "DTEND:20261226T150000Z",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:ev-weekly",
      "SUMMARY:Reunião semanal",
      "DTSTART:20261221T120000Z",
      "DTEND:20261221T130000Z",
      "RRULE:FREQ=WEEKLY;BYDAY=MO,FR;UNTIL=20261228T235959Z",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:ev-monthly",
      "SUMMARY:Fechamento mensal",
      "DTSTART:20261127T130000Z",
      "DTEND:20261127T140000Z",
      "RRULE:FREQ=MONTHLY",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const range = parseIcsEventsForRange(ics, "2026-12-25", "2026-12-29", "America/Sao_Paulo");

    // 2026-12-25 is Friday -> weekly event at 09:00 BRT
    expect(
      range.some(
        (e) =>
          e.dateIso === "2026-12-25" && e.title === "Reunião semanal" && e.startTime === "09:00",
      ),
    ).toBe(true);
    // 2026-12-26 is Saturday -> single event at 11:00 BRT with location
    expect(
      range.some(
        (e) =>
          e.dateIso === "2026-12-26" &&
          e.title === "Consulta médica" &&
          e.location === "Clínica Central" &&
          e.startTime === "11:00",
      ),
    ).toBe(true);
    // 2026-12-27 -> monthly event
    expect(range.some((e) => e.dateIso === "2026-12-27" && e.title === "Fechamento mensal")).toBe(
      true,
    );
    // 2026-12-28 is Monday -> weekly event inside UNTIL
    expect(range.some((e) => e.dateIso === "2026-12-28" && e.title === "Reunião semanal")).toBe(
      true,
    );
  });

  it("mergeAndDedupeCalendarEvents ordena cronologicamente e prioriza atendeai > ics > macos", () => {
    const events: UnifiedCalendarEvent[] = [
      {
        eventKey: "mac:1",
        source: "macos",
        title: "Reunião de Projeto",
        dateIso: "2026-12-26",
        startTime: "10:00",
        endTime: "11:00",
        allDay: false,
      },
      {
        eventKey: "apt:1",
        source: "atendeai",
        title: "Reuniao de Projeto",
        dateIso: "2026-12-26",
        startTime: "10:00",
        endTime: "11:00",
        allDay: false,
        protocol: "AG-123",
      },
      {
        eventKey: "ics:1",
        source: "ics",
        title: "Dentista",
        dateIso: "2026-12-26",
        startTime: "08:30",
        endTime: "09:15",
        allDay: false,
        location: "Consultório",
      },
    ];

    const merged = mergeAndDedupeCalendarEvents(events);
    expect(merged).toHaveLength(2);
    expect(merged[0]?.title).toBe("Dentista");
    expect(merged[1]?.source).toBe("atendeai");
    expect(merged[1]?.protocol).toBe("AG-123");
  });

  it("calcula corretamente janelas de alerta (60 min, 15 min) e resumo matinal (08:00)", () => {
    expect(normalizeReminderMinutesList([15, 60, 15, -5, 999999])).toEqual([60, 15]);
    expect(normalizeReminderMinutesList([])).toEqual([60, 15]);

    // 2026-12-26 10:00 BRT = 2026-12-26T13:00:00Z
    const eventAt10BrtMs = Date.parse("2026-12-26T13:00:00Z");

    expect(
      isWithinMinuteWindow({
        eventDateIso: "2026-12-26",
        eventTimeHm: "10:00",
        timezone: "America/Sao_Paulo",
        nowMs: eventAt10BrtMs - 60 * 60_000,
        targetMinutes: 60,
        toleranceMinutes: 3,
      }),
    ).toBe(true);

    expect(
      isWithinMinuteWindow({
        eventDateIso: "2026-12-26",
        eventTimeHm: "10:00",
        timezone: "America/Sao_Paulo",
        nowMs: eventAt10BrtMs - 15 * 60_000,
        targetMinutes: 15,
        toleranceMinutes: 3,
      }),
    ).toBe(true);

    expect(
      isWithinMinuteWindow({
        eventDateIso: "2026-12-26",
        eventTimeHm: "10:00",
        timezone: "America/Sao_Paulo",
        nowMs: eventAt10BrtMs - 40 * 60_000,
        targetMinutes: 15,
        toleranceMinutes: 3,
      }),
    ).toBe(false);

    expect(isMorningBriefingTime({ briefingTimeHm: "08:00", nowTimeHm: "08:02" })).toBe(true);
    expect(isMorningBriefingTime({ briefingTimeHm: "08:00", nowTimeHm: "07:55" })).toBe(false);
    expect(isMorningBriefingTime({ briefingTimeHm: "08:00", nowTimeHm: "08:12" })).toBe(false);
  });

  it("formata mensagens de lembrete e resumo matinal com clareza", () => {
    const ev: UnifiedCalendarEvent = {
      eventKey: "apt:1",
      source: "atendeai",
      title: "Revisão do sistema",
      dateIso: "2026-12-26",
      startTime: "14:00",
      endTime: "15:00",
      allDay: false,
      protocol: "AG-TESTE",
      location: "Google Meet",
    };

    const advance = formatOwnerAdvanceReminder(ev, 15);
    expect(advance).toContain("em 15 min");
    expect(advance).toContain("Revisão do sistema");
    expect(advance).toContain("AG-TESTE");
    expect(advance).toContain("Google Meet");

    const morning = formatOwnerMorningBriefing({
      ownerName: "Carlos",
      dateIso: "2026-12-26",
      weekdayPt: "sábado",
      events: [ev],
    });
    expect(morning).toContain("14:00");
    expect(morning).toContain("Revisão do sistema");
  });

  it("bloqueia consultar-agenda e gerenciar-compromisso quando allowLocalComputerTasks !== true", async () => {
    const acoesBloqueadas = criarAcoesDoMotor({
      modo: "real",
      organizationId: "11111111-1111-4111-8111-111111111111",
      supabase: {} as SupabaseClient<Database>,
      registrar: vi.fn().mockResolvedValue(undefined),
      allowLocalComputerTasks: false,
    });

    const ctx = {
      organizationId: "11111111-1111-4111-8111-111111111111",
      organizationSlug: "demo",
      organizationName: "Demo",
      userId: "22222222-2222-4222-8222-222222222222",
      role: "owner",
      runId: "33333333-3333-4333-8333-333333333333",
      agentSlug: "atendimento",
      triggerKind: "webhook",
      modo: "real",
      acao: acoesBloqueadas,
    } as unknown as ToolContext;

    const readOut = (await consultarAgenda.run({}, ctx)) as Record<string, unknown>;
    expect(String(readOut.erro)).toContain("Bloqueado por segurança");

    const writeOut = (await gerenciarCompromisso.run(
      { acao: "criar", titulo: "Teste", data: "2026-12-26", horario: "10:00" },
      ctx,
    )) as Record<string, unknown>;
    expect(String(writeOut.erro)).toContain("Bloqueado por segurança");
  });

  it("parseIcsEventsForRange suporta janela de 2 anos (2026-2027), YEARLY, COUNT e EXDATE", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:ev-next-year",
      "SUMMARY:Conferência Anual 2027",
      "LOCATION:Auditório Central",
      "DTSTART;VALUE=DATE:20270806",
      "DTEND;VALUE=DATE:20270807",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:ev-yearly",
      "SUMMARY:Renovação de domínio",
      "DTSTART:20260315T120000Z",
      "DTEND:20260315T130000Z",
      "RRULE:FREQ=YEARLY",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:ev-count-exdate",
      "SUMMARY:Sprint Review",
      "DTSTART:20261201T150000Z",
      "DTEND:20261201T160000Z",
      "RRULE:FREQ=WEEKLY;COUNT=3",
      "EXDATE:20261208T150000Z",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const range = parseIcsEventsForRange(ics, "2026-01-01", "2027-12-31", "America/Sao_Paulo");

    expect(
      range.some(
        (e) =>
          e.dateIso === "2027-08-06" &&
          e.title === "Conferência Anual 2027" &&
          e.allDay === true &&
          e.location === "Auditório Central",
      ),
    ).toBe(true);
    expect(range.filter((e) => e.title === "Renovação de domínio").map((e) => e.dateIso)).toEqual([
      "2026-03-15",
      "2027-03-15",
    ]);
    // COUNT=3 with EXDATE on 2026-12-08 yields 2026-12-01, 2026-12-15, 2026-12-22
    expect(range.filter((e) => e.title === "Sprint Review").map((e) => e.dateIso)).toEqual([
      "2026-12-01",
      "2026-12-15",
      "2026-12-22",
    ]);
  });

  it("validateIcsCalendarUrl converte webcal:// para https:// mantendo bloqueio de IPs privados", () => {
    const icloud = validateIcsCalendarUrl("webcal://p01-caldav.icloud.com/published/2/example");
    expect(icloud.ok).toBe(true);
    if (icloud.ok) {
      expect(icloud.url.toString()).toBe("https://p01-caldav.icloud.com/published/2/example");
    }

    expect(validateIcsCalendarUrl("webcal://127.0.0.1/cal.ics").ok).toBe(false);
    expect(validateIcsCalendarUrl("http://p01-caldav.icloud.com/published/2/example").ok).toBe(
      false,
    );
  });

  it("filterCalendarEventsByQuery busca sem diferenciar acentos ou maiúsculas", () => {
    const events: UnifiedCalendarEvent[] = [
      {
        eventKey: "1",
        source: "ics",
        title: "Conferência Anual 2027",
        dateIso: "2027-08-06",
        startTime: null,
        endTime: null,
        allDay: true,
        location: "Auditório Sul",
      },
      {
        eventKey: "2",
        source: "atendeai",
        title: "Alinhamento semanal",
        dateIso: "2026-12-29",
        startTime: "09:00",
        endTime: "10:00",
        allDay: false,
      },
    ];

    expect(filterCalendarEventsByQuery(events, "conferencia 2027")).toHaveLength(1);
    expect(filterCalendarEventsByQuery(events, "auditorio")).toHaveLength(1);
    expect(filterCalendarEventsByQuery(events, "inexistente")).toHaveLength(0);
  });

  it("formatAgendaConsultationReport inclui status das fontes e alerta quando sincronização externa falha ou está desativada", () => {
    const disabledReport = formatAgendaConsultationReport({
      startDateIso: "2026-01-01",
      endDateIso: "2027-12-31",
      query: "Conferência",
      events: [],
      sourcesStatus: {
        atendeaiCount: 0,
        icsEnabled: false,
        icsCount: 0,
        icsWarning: null,
        macosEnabled: false,
        macosCount: 0,
        macosStatus: "disabled",
        macosWarning: null,
      },
    });
    expect(disabledReport).toContain("Calendário externo (.ics): não configurado");
    expect(disabledReport).toContain("Calendário do Mac / iCloud: desativado");
    expect(disabledReport).toContain("AVISO IMPORTANTE DE SINCRONIZAÇÃO");

    const permissionReport = formatAgendaConsultationReport({
      startDateIso: "2026-01-01",
      endDateIso: "2027-12-31",
      events: [],
      sourcesStatus: {
        atendeaiCount: 2,
        icsEnabled: false,
        icsCount: 0,
        icsWarning: null,
        macosEnabled: true,
        macosCount: 0,
        macosStatus: "not_determined",
        macosWarning: "Permissão do Calendário do Mac ainda não autorizada.",
      },
    });
    expect(permissionReport).toContain("not_determined");
    expect(permissionReport).toContain("AVISO IMPORTANTE DE SINCRONIZAÇÃO");
  });

  it("resolveEventKitProjectRoot encontra a raiz do projeto quando executado em .next/standalone", () => {
    const projectRoot = process.cwd();
    const standaloneCwd = path.join(projectRoot, ".next", "standalone");
    expect(resolveEventKitProjectRoot(standaloneCwd)).toBe(projectRoot);
    expect(resolveEventKitProjectRoot(projectRoot)).toBe(projectRoot);
  });
});
