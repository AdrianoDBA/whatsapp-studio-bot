import type pg from "pg";
import { fetchIcsEventsForRangeDetailed } from "@/lib/personal/ics-parser";
import {
  fetchMacOsCalendarEvents,
  type MacOsCalendarAuthStatus,
} from "@/lib/personal/macos-calendar";
import { getNowPartsInTimezone } from "@/lib/personal/personal-context";
import { decryptFieldValue } from "@/lib/security/field-crypto";

export type CalendarEventSource = "atendeai" | "ics" | "macos";

export type UnifiedCalendarEvent = {
  eventKey: string;
  source: CalendarEventSource;
  title: string;
  dateIso: string;
  startTime: string | null; // "HH:MM" or null when allDay
  endTime: string | null;
  allDay: boolean;
  category?: string | null;
  clientName?: string | null;
  clientPhone?: string | null;
  protocol?: string | null;
  location?: string | null;
  status?: string | null;
  notes?: string | null;
  appointmentId?: string | null;
};

export type OwnerAgendaSettings = {
  owner_display_name: string | null;
  timezone: string;
  ics_calendar_url: string | null;
  owner_reminders_enabled: boolean;
  owner_reminder_minutes: number[];
  owner_morning_briefing_enabled: boolean;
  owner_morning_briefing_time: string;
  use_macos_calendar: boolean;
};

const SOURCE_PRIORITY: Record<CalendarEventSource, number> = {
  atendeai: 0,
  ics: 1,
  macos: 2,
};

function normalizeTitleForDedupe(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function normalizeReminderMinutesList(raw: unknown): number[] {
  const fallback = [60, 15];
  if (!Array.isArray(raw)) return fallback;
  const unique = new Set<number>();
  for (const item of raw) {
    const n = Number(item);
    if (Number.isInteger(n) && n >= 1 && n <= 10_080) {
      unique.add(n);
    }
  }
  if (unique.size === 0) return fallback;
  return Array.from(unique).sort((a, b) => b - a);
}

/**
 * Merges calendar events from multiple sources, sorts chronologically, and drops
 * exact duplicates sharing date, startTime, and normalized title (preferring
 * `atendeai` > `ics` > `macos`).
 */
export function mergeAndDedupeCalendarEvents(
  events: readonly UnifiedCalendarEvent[],
): UnifiedCalendarEvent[] {
  const ordered = [...events].sort((a, b) => {
    const dateCmp = a.dateIso.localeCompare(b.dateIso);
    if (dateCmp !== 0) return dateCmp;
    const timeCmp = (a.startTime ?? "00:00").localeCompare(b.startTime ?? "00:00");
    if (timeCmp !== 0) return timeCmp;
    return SOURCE_PRIORITY[a.source] - SOURCE_PRIORITY[b.source];
  });

  const seen = new Set<string>();
  const out: UnifiedCalendarEvent[] = [];
  for (const ev of ordered) {
    const sig = `${ev.dateIso}|${ev.allDay ? "ALLDAY" : (ev.startTime ?? "")}|${normalizeTitleForDedupe(ev.title)}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push(ev);
  }
  return out;
}

function normalizeSearchText(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function filterCalendarEventsByQuery(
  events: readonly UnifiedCalendarEvent[],
  query: string | null | undefined,
): UnifiedCalendarEvent[] {
  const normalizedQuery = normalizeSearchText(query ?? "");
  if (!normalizedQuery) return [...events];
  const tokens = normalizedQuery.split(" ").filter(Boolean);
  if (tokens.length === 0) return [...events];

  return events.filter((ev) => {
    const haystack = normalizeSearchText(
      [
        ev.title,
        ev.location ?? "",
        ev.clientName ?? "",
        ev.notes ?? "",
        ev.category ?? "",
        ev.protocol ?? "",
      ].join(" "),
    );
    return haystack.includes(normalizedQuery) || tokens.every((tok) => haystack.includes(tok));
  });
}

export function addDaysIso(dateIso: string, deltaDays: number): string {
  const dt = new Date(`${dateIso}T12:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

const MAX_UNIFIED_RANGE_DAYS = 735;

export function buildMinutesEndTime(startHm: string, durationMinutes: number): string {
  const [hStr, mStr] = startHm.split(":");
  const total = Math.min(
    23 * 60 + 59,
    Math.max(0, Number(hStr ?? 0) * 60 + Number(mStr ?? 0) + (durationMinutes || 60)),
  );
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

export async function loadOwnerAgendaSettings(
  pool: pg.Pool,
  organizationId: string,
): Promise<OwnerAgendaSettings> {
  const res = await pool.query(
    `SELECT owner_display_name, timezone, ics_calendar_url,
            owner_reminders_enabled, owner_reminder_minutes,
            owner_morning_briefing_enabled, owner_morning_briefing_time,
            use_macos_calendar
     FROM public.owner_personal_settings
     WHERE organization_id = $1
     LIMIT 1`,
    [organizationId],
  );
  const row = res.rows[0];
  return {
    owner_display_name: row?.owner_display_name ? String(row.owner_display_name) : null,
    timezone: row?.timezone ? String(row.timezone) : "America/Sao_Paulo",
    ics_calendar_url: decryptFieldValue(
      row?.ics_calendar_url ? String(row.ics_calendar_url) : null,
      { organizationId, field: "ics_calendar_url" },
    ),
    owner_reminders_enabled:
      typeof row?.owner_reminders_enabled === "boolean" ? row.owner_reminders_enabled : true,
    owner_reminder_minutes: normalizeReminderMinutesList(row?.owner_reminder_minutes),
    owner_morning_briefing_enabled:
      typeof row?.owner_morning_briefing_enabled === "boolean"
        ? row.owner_morning_briefing_enabled
        : true,
    owner_morning_briefing_time:
      typeof row?.owner_morning_briefing_time === "string" &&
      /^\d{2}:\d{2}$/.test(row.owner_morning_briefing_time)
        ? row.owner_morning_briefing_time
        : "08:00",
    use_macos_calendar: Boolean(row?.use_macos_calendar),
  };
}

export async function loadUnifiedOwnerAgenda(params: {
  pool: pg.Pool;
  organizationId: string;
  startDateIso?: string;
  endDateIso?: string;
  query?: string;
  bypassCache?: boolean;
}): Promise<{
  settings: OwnerAgendaSettings;
  startDateIso: string;
  endDateIso: string;
  events: UnifiedCalendarEvent[];
  sourcesStatus: {
    atendeaiCount: number;
    icsEnabled: boolean;
    icsCount: number;
    icsWarning: string | null;
    macosEnabled: boolean;
    macosCount: number;
    macosStatus: "disabled" | MacOsCalendarAuthStatus;
    macosWarning: string | null;
  };
}> {
  const settings = await loadOwnerAgendaSettings(params.pool, params.organizationId);
  const nowInfo = getNowPartsInTimezone(new Date(), settings.timezone);
  const rawStart = params.startDateIso || nowInfo.dateIso;
  const rawEnd = params.endDateIso || addDaysIso(rawStart, 7);
  const startDateIso = rawStart <= rawEnd ? rawStart : rawEnd;
  const unorderedEnd = rawStart <= rawEnd ? rawEnd : rawStart;
  const maxAllowedEnd = addDaysIso(startDateIso, MAX_UNIFIED_RANGE_DAYS);
  const endDateIso = unorderedEnd > maxAllowedEnd ? maxAllowedEnd : unorderedEnd;
  const icsEnabled = Boolean(settings.ics_calendar_url?.trim());
  const macosEnabled = Boolean(settings.use_macos_calendar);

  const [aptsRes, icsResult, macResult] = await Promise.all([
    params.pool.query(
      `SELECT id, protocol, client_name, client_phone, service_name,
              scheduled_date::text AS scheduled_date,
              scheduled_time::text AS scheduled_time,
              duration_minutes, category, status, notes
       FROM public.appointments
       WHERE organization_id = $1
         AND status IN ('confirmed', 'pending')
         AND scheduled_date >= $2::date
         AND scheduled_date <= $3::date
       ORDER BY scheduled_date ASC, scheduled_time ASC
       LIMIT 500`,
      [params.organizationId, startDateIso, endDateIso],
    ),
    icsEnabled
      ? fetchIcsEventsForRangeDetailed({
          url: settings.ics_calendar_url,
          startDateIso,
          endDateIso,
          timezone: settings.timezone,
          bypassCache: params.bypassCache,
        })
      : Promise.resolve({ ok: true, events: [], warning: null }),
    macosEnabled
      ? fetchMacOsCalendarEvents({
          startDateIso,
          endDateIso,
          timezone: settings.timezone,
          bypassCache: params.bypassCache,
        })
      : Promise.resolve({ ok: true as const, status: "authorized" as const, events: [] }),
  ]);

  const atendeaiEvents: UnifiedCalendarEvent[] = (aptsRes.rows ?? []).map((row) => {
    const startHm = String(row.scheduled_time || "00:00").slice(0, 5);
    const dateIso = String(row.scheduled_date);
    const dur = Number(row.duration_minutes || 60);
    const svc = String(row.service_name || "Compromisso");
    const client = row.client_name ? String(row.client_name) : null;
    return {
      eventKey: `apt:${row.id}:${dateIso}:${startHm}`,
      source: "atendeai",
      title: svc,
      dateIso,
      startTime: startHm,
      endTime: buildMinutesEndTime(startHm, dur),
      allDay: false,
      category: row.category ? String(row.category) : null,
      clientName: client,
      clientPhone: row.client_phone ? String(row.client_phone) : null,
      protocol: row.protocol ? String(row.protocol) : null,
      location: null,
      status: row.status ? String(row.status) : null,
      notes: row.notes ? String(row.notes) : null,
      appointmentId: String(row.id),
    };
  });

  const externalIcsEvents: UnifiedCalendarEvent[] = icsResult.events.map((ev) => {
    const dateIso = ev.dateIso || startDateIso;
    const stableId = ev.uid || normalizeTitleForDedupe(ev.title);
    return {
      eventKey: `ics:${stableId}:${dateIso}:${ev.startTime || "allday"}`,
      source: "ics",
      title: ev.title,
      dateIso,
      startTime: ev.startTime,
      endTime: ev.endTime,
      allDay: ev.allDay,
      location: ev.location ?? null,
    };
  });

  const macosEvents: UnifiedCalendarEvent[] = macResult.events.map((ev) => ({
    eventKey: `mac:${normalizeTitleForDedupe(ev.title)}:${ev.dateIso}:${ev.startTime || "allday"}`,
    source: "macos",
    title: ev.title,
    dateIso: ev.dateIso,
    startTime: ev.startTime,
    endTime: ev.endTime,
    allDay: ev.allDay,
    location: ev.location ?? null,
    category: ev.calendarName,
    notes: ev.notes ?? null,
  }));

  const mergedEvents = mergeAndDedupeCalendarEvents([
    ...atendeaiEvents,
    ...externalIcsEvents,
    ...macosEvents,
  ]);
  const events = params.query?.trim()
    ? filterCalendarEventsByQuery(mergedEvents, params.query)
    : mergedEvents;

  return {
    settings,
    startDateIso,
    endDateIso,
    events,
    sourcesStatus: {
      atendeaiCount: atendeaiEvents.length,
      icsEnabled,
      icsCount: externalIcsEvents.length,
      icsWarning: icsEnabled ? icsResult.warning : null,
      macosEnabled,
      macosCount: macosEvents.length,
      macosStatus: macosEnabled ? macResult.status : "disabled",
      macosWarning: macosEnabled && !macResult.ok ? macResult.reason : null,
    },
  };
}
