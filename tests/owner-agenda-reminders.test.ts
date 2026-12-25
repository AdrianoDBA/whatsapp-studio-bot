import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import {
  mergeAndDedupeCalendarEvents,
  normalizeReminderMinutesList,
  type UnifiedCalendarEvent,
} from "@/lib/agenda/unified-calendar";
import { criarAcoesDoMotor } from "@/lib/agents/acoes";
import type { ToolContext } from "@/lib/agents/tool-context";
import { consultarAgenda } from "@/lib/agents/tools/consultar-agenda";
import { gerenciarCompromisso } from "@/lib/agents/tools/gerenciar-compromisso";
import {
  formatOwnerAdvanceReminder,
  formatOwnerMorningBriefing,
  isMorningBriefingTime,
  isWithinMinuteWindow,
} from "@/lib/automation/owner-agenda-reminders";
import { parseIcsEventsForRange } from "@/lib/personal/ics-parser";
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
});
