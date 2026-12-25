import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type MacOsCalendarEvent = {
  title: string;
  dateIso: string;
  startTime: string | null;
  endTime: string | null;
  allDay: boolean;
  location: string | null;
  calendarName: string;
};

export type MacOsCalendarFetchResult =
  | { ok: true; events: MacOsCalendarEvent[] }
  | { ok: false; reason: string; events: [] };

const MACOS_CACHE = new Map<string, { expiresAt: number; result: MacOsCalendarFetchResult }>();
const MACOS_CACHE_TTL_MS = 3 * 60 * 1000;

function formatLocalDatePart(date: Date, timezone: string): { dateIso: string; timeHm: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  const hour = get("hour") === "24" ? "00" : get("hour");
  return {
    dateIso: `${get("year")}-${get("month")}-${get("day")}`,
    timeHm: `${hour}:${get("minute")}`,
  };
}

/**
 * Reads upcoming events directly from the macOS Calendar.app via read-only JXA (`osascript`).
 * Degrades gracefully on non-macOS hosts or when macOS Automation permission is not granted.
 */
export async function fetchMacOsCalendarEvents(params: {
  startDateIso: string;
  endDateIso: string;
  timezone?: string;
  bypassCache?: boolean;
}): Promise<MacOsCalendarFetchResult> {
  if (process.platform !== "darwin") {
    return {
      ok: false,
      reason: "A sincronização com o app Calendário do Mac está disponível apenas no macOS.",
      events: [],
    };
  }

  const timezone = params.timezone || "America/Sao_Paulo";
  const cacheKey = `${params.startDateIso}:${params.endDateIso}:${timezone}`;
  if (!params.bypassCache) {
    const cached = MACOS_CACHE.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.result;
    }
  }

  const safeStart = params.startDateIso.replace(/[^\d-]/g, "");
  const safeEnd = params.endDateIso.replace(/[^\d-]/g, "");

  // Read-only JXA query across macOS Calendar.app calendars using strict date arguments.
  const jxaScript = `
    function run(argv) {
      const startParts = argv[0].split("-").map(Number);
      const endParts = argv[1].split("-").map(Number);
      const startDt = new Date(startParts[0], startParts[1] - 1, startParts[2], 0, 0, 0);
      const endDt = new Date(endParts[0], endParts[1] - 1, endParts[2], 23, 59, 59);
      const calApp = Application("Calendar");
      const out = [];
      const calendars = calApp.calendars();
      for (let i = 0; i < calendars.length; i += 1) {
        const cal = calendars[i];
        let calName = "Calendário";
        try { calName = String(cal.name() || "Calendário"); } catch (e) {}
        let events = [];
        try {
          events = cal.events.whose({
            _and: [
              { startDate: { _greaterThanEquals: startDt } },
              { startDate: { _lessThanEquals: endDt } }
            ]
          })();
        } catch (e) { continue; }
        for (let j = 0; j < events.length; j += 1) {
          if (out.length >= 120) break;
          const ev = events[j];
          try {
            const title = String(ev.summary() || "").trim();
            if (!title) continue;
            const s = ev.startDate();
            const e = ev.endDate();
            const allDay = Boolean(ev.alldayEvent());
            let loc = "";
            try { loc = String(ev.location() || "").trim(); } catch (err) {}
            out.push({
              title: title.slice(0, 120),
              startIso: s ? s.toISOString() : null,
              endIso: e ? e.toISOString() : null,
              allDay: allDay,
              location: loc ? loc.slice(0, 160) : null,
              calendarName: calName.slice(0, 60)
            });
          } catch (e) {}
        }
      }
      return JSON.stringify(out);
    }
  `;

  try {
    const { stdout } = await execFileAsync(
      "osascript",
      ["-l", "JavaScript", "-e", jxaScript, safeStart, safeEnd],
      { timeout: 8000, maxBuffer: 1024 * 1024 },
    );

    const parsed = JSON.parse((stdout || "[]").trim()) as Array<{
      title: string;
      startIso: string | null;
      endIso: string | null;
      allDay: boolean;
      location: string | null;
      calendarName: string;
    }>;

    const events: MacOsCalendarEvent[] = [];
    for (const item of Array.isArray(parsed) ? parsed : []) {
      if (!item?.title || !item.startIso) continue;
      const startDate = new Date(item.startIso);
      if (Number.isNaN(startDate.getTime())) continue;
      const startPart = formatLocalDatePart(startDate, timezone);
      let endTime: string | null = null;
      if (item.endIso) {
        const endDate = new Date(item.endIso);
        if (!Number.isNaN(endDate.getTime())) {
          endTime = formatLocalDatePart(endDate, timezone).timeHm;
        }
      }
      events.push({
        title: item.title,
        dateIso: startPart.dateIso,
        startTime: item.allDay ? null : startPart.timeHm,
        endTime: item.allDay ? null : endTime,
        allDay: Boolean(item.allDay),
        location: item.location ?? null,
        calendarName: item.calendarName || "Calendário",
      });
    }

    const result: MacOsCalendarFetchResult = { ok: true, events };
    MACOS_CACHE.set(cacheKey, { expiresAt: Date.now() + MACOS_CACHE_TTL_MS, result });
    return result;
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const isPermissionError = /not authorized|permission|1743|osascript|assistive|automation/i.test(
      rawMsg,
    );
    const reason = isPermissionError
      ? "Permissão necessária no macOS: abra Ajustes do Sistema → Privacidade e Segurança → Automação e libere o acesso ao app Calendário."
      : `Não foi possível ler o app Calendário do Mac agora (${rawMsg.slice(0, 120)}).`;
    const result: MacOsCalendarFetchResult = { ok: false, reason, events: [] };
    MACOS_CACHE.set(cacheKey, { expiresAt: Date.now() + 30_000, result });
    return result;
  }
}
