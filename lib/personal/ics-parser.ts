export type IcsDayEvent = {
  title: string;
  startTime: string | null; // "HH:MM" or null if all-day
  endTime: string | null;
  allDay: boolean;
};

const ICS_CACHE = new Map<string, { expiresAt: number; rawText: string }>();
const ICS_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_ICS_BYTES = 2 * 1024 * 1024;

function isPrivateOrLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal")) return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h)) return true;
  if (/^169\.254\./.test(h) || h === "0.0.0.0" || h === "::1") return true;
  const m172 = h.match(/^172\.(\d+)\./);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  return false;
}

export function validatePublicHttpsUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "https:") return null;
    if (!parsed.hostname || isPrivateOrLocalHostname(parsed.hostname)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function formatDateInTimezone(date: Date, timezone: string): { dateIso: string; timeHm: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);

  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  const hour = get("hour") === "24" ? "00" : get("hour");
  return {
    dateIso: `${get("year")}-${get("month")}-${get("day")}`,
    timeHm: `${hour}:${get("minute")}`,
  };
}

function parseIcsDateValue(
  rawVal: string,
  timezone: string,
): { dateIso: string; timeHm: string | null; allDay: boolean } | null {
  const v = rawVal.trim();
  const dateOnly = v.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (dateOnly) {
    return {
      dateIso: `${dateOnly[1]}-${dateOnly[2]}-${dateOnly[3]}`,
      timeHm: null,
      allDay: true,
    };
  }

  const dtMatch = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
  if (!dtMatch) return null;

  const [, y, mo, d, h, mi, s, isUtc] = dtMatch;
  if (isUtc === "Z") {
    const utcDate = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)));
    const converted = formatDateInTimezone(utcDate, timezone);
    return { dateIso: converted.dateIso, timeHm: converted.timeHm, allDay: false };
  }

  return {
    dateIso: `${y}-${mo}-${d}`,
    timeHm: `${h}:${mi}`,
    allDay: false,
  };
}

/**
 * Parses VEVENT blocks from an iCalendar (.ics) feed and returns events occurring on `targetDateIso`.
 */
export function parseIcsEventsForDate(
  icsText: string,
  targetDateIso: string,
  timezone = "America/Sao_Paulo",
): IcsDayEvent[] {
  const unfolded = icsText.replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "");
  const eventBlocks = unfolded.split(/BEGIN:VEVENT/i).slice(1);
  const targetWeekday = new Date(`${targetDateIso}T12:00:00Z`).getUTCDay();
  const events: IcsDayEvent[] = [];

  for (const rawBlock of eventBlocks) {
    const endIdx = rawBlock.search(/END:VEVENT/i);
    const block = endIdx >= 0 ? rawBlock.slice(0, endIdx) : rawBlock;
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);

    let summary = "";
    let dtStartRaw = "";
    let dtEndRaw = "";
    let rrule = "";
    let status = "";

    for (const line of lines) {
      const colonIdx = line.indexOf(":");
      if (colonIdx === -1) continue;
      const key = line.slice(0, colonIdx).toUpperCase().split(";")[0] ?? "";
      const val = line.slice(colonIdx + 1).trim();
      if (key === "SUMMARY") summary = val.replace(/\\n/gi, " ").replace(/\\,/g, ",");
      else if (key === "DTSTART") dtStartRaw = val;
      else if (key === "DTEND") dtEndRaw = val;
      else if (key === "RRULE") rrule = val.toUpperCase();
      else if (key === "STATUS") status = val.toUpperCase();
    }

    if (!summary || !dtStartRaw || status === "CANCELLED") continue;
    const start = parseIcsDateValue(dtStartRaw, timezone);
    if (!start) continue;

    let matchesToday = start.dateIso === targetDateIso;
    if (!matchesToday && rrule && start.dateIso <= targetDateIso) {
      if (rrule.includes("FREQ=DAILY")) {
        matchesToday = true;
      } else if (rrule.includes("FREQ=WEEKLY")) {
        const startWeekday = new Date(`${start.dateIso}T12:00:00Z`).getUTCDay();
        matchesToday = startWeekday === targetWeekday;
      }
    }
    if (!matchesToday) continue;

    const end = dtEndRaw ? parseIcsDateValue(dtEndRaw, timezone) : null;
    events.push({
      title: summary.slice(0, 120),
      startTime: start.timeHm,
      endTime: end?.timeHm ?? null,
      allDay: start.allDay,
    });
  }

  return events.sort((a, b) => (a.startTime ?? "00:00").localeCompare(b.startTime ?? "00:00"));
}

export async function fetchTodayIcsEvents(params: {
  url: string | null | undefined;
  targetDateIso: string;
  timezone: string;
}): Promise<IcsDayEvent[]> {
  if (!params.url?.trim()) return [];
  const validUrl = validatePublicHttpsUrl(params.url);
  if (!validUrl) return [];

  const cacheKey = validUrl.toString();
  const cached = ICS_CACHE.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return parseIcsEventsForDate(cached.rawText, params.targetDateIso, params.timezone);
  }

  try {
    const res = await fetch(cacheKey, {
      signal: AbortSignal.timeout(5000),
      headers: { Accept: "text/calendar,text/plain" },
    });
    if (!res.ok) return [];
    const buf = await res.arrayBuffer();
    if (buf.byteLength > MAX_ICS_BYTES) return [];
    const text = new TextDecoder("utf-8").decode(buf);
    ICS_CACHE.set(cacheKey, { expiresAt: Date.now() + ICS_CACHE_TTL_MS, rawText: text });
    return parseIcsEventsForDate(text, params.targetDateIso, params.timezone);
  } catch {
    return [];
  }
}
