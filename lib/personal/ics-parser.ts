import dns from "node:dns";
import net from "node:net";

export type IcsDayEvent = {
  title: string;
  startTime: string | null; // "HH:MM" or null if all-day
  endTime: string | null;
  allDay: boolean;
};

const ICS_CACHE = new Map<string, { expiresAt: number; rawText: string }>();
const ICS_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_ICS_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 2;

/**
 * Checks whether an IPv4 or IPv6 literal belongs to loopback, private, link-local,
 * CGNAT (`100.64.0.0/10`), multicast, or unspecified space.
 */
export function isPrivateOrLocalIp(rawIp: string): boolean {
  const cleaned =
    rawIp
      .trim()
      .replace(/^\[|\]$/g, "")
      .split("%")[0]
      ?.toLowerCase() ?? "";
  if (!cleaned) return true;

  if (net.isIPv4(cleaned)) {
    const octets = cleaned.split(".").map(Number);
    if (octets.length !== 4 || octets.some((o) => Number.isNaN(o))) return true;
    const [a, b] = octets as [number, number, number, number];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a === 169 && b === 254) return true; // Link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
    if (a === 192 && b === 168) return true; // RFC1918
    if (a >= 224) return true; // Multicast / reserved
    return false;
  }

  if (net.isIPv6(cleaned)) {
    if (cleaned === "::" || cleaned === "::1") return true;
    if (cleaned.startsWith("::ffff:")) {
      const mapped = cleaned.slice("::ffff:".length);
      if (net.isIPv4(mapped)) {
        return isPrivateOrLocalIp(mapped);
      }
      const hexPair = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
      if (hexPair?.[1] && hexPair[2]) {
        const hi = Number.parseInt(hexPair[1], 16);
        const lo = Number.parseInt(hexPair[2], 16);
        const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPrivateOrLocalIp(ipv4);
      }
      return true;
    }
    const firstHextet = Number.parseInt(cleaned.split(":")[0] || "0", 16);
    if (Number.isNaN(firstHextet)) return true;
    // fc00::/7 (ULA) and fe80::/10 (link-local) and ff00::/8 (multicast)
    if ((firstHextet & 0xfe00) === 0xfc00) return true;
    if ((firstHextet & 0xffc0) === 0xfe80) return true;
    if ((firstHextet & 0xff00) === 0xff00) return true;
    return false;
  }

  return false;
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const h = hostname
    .trim()
    .replace(/^\[|\]$/g, "")
    .toLowerCase();
  if (!h || h === "localhost" || h.endsWith(".local") || h.endsWith(".internal")) return true;
  if (net.isIP(h) !== 0) {
    return isPrivateOrLocalIp(h);
  }
  return false;
}

async function resolvesOnlyToPublicIps(hostname: string): Promise<boolean> {
  const cleanHost = hostname.trim().replace(/^\[|\]$/g, "");
  if (net.isIP(cleanHost) !== 0) {
    return !isPrivateOrLocalIp(cleanHost);
  }
  try {
    const records = await dns.promises.lookup(cleanHost, { all: true });
    if (!records || records.length === 0) return false;
    return records.every((rec) => !isPrivateOrLocalIp(rec.address));
  } catch {
    return false;
  }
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

export function validateIcsCalendarUrl(
  rawUrl: string,
): { ok: true; url: URL } | { ok: false; error: string } {
  const parsed = validatePublicHttpsUrl(rawUrl);
  if (!parsed) {
    return {
      ok: false,
      error:
        "O link do calendário (.ics) precisa começar com https:// e apontar para um endereço público válido.",
    };
  }
  const host = parsed.hostname.toLowerCase();
  if (host === "contacts.google.com") {
    return {
      ok: false,
      error:
        "Esse link é do Google Contatos, não do Google Agenda. Use o 'Endereço secreto no formato iCal (.ics)' em Configurações da Agenda.",
    };
  }
  return { ok: true, url: parsed };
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
    const utcDate = new Date(
      Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)),
    );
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
    const lines = block
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);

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
  const check = validateIcsCalendarUrl(params.url);
  if (!check.ok) return [];

  const cacheKey = check.url.toString();
  const cached = ICS_CACHE.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.rawText
      ? parseIcsEventsForDate(cached.rawText, params.targetDateIso, params.timezone)
      : [];
  }

  try {
    let currentUrl = check.url;
    let res: Response | null = null;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      if (!(await resolvesOnlyToPublicIps(currentUrl.hostname))) {
        return [];
      }
      const attemptRes = await fetch(currentUrl.toString(), {
        redirect: "manual",
        signal: AbortSignal.timeout(5000),
        headers: { Accept: "text/calendar,text/plain" },
      });
      if (attemptRes.status >= 300 && attemptRes.status < 400) {
        const location = attemptRes.headers.get("location");
        if (!location || hop === MAX_REDIRECTS) return [];
        const nextUrlRaw = new URL(location, currentUrl).toString();
        const nextCheck = validateIcsCalendarUrl(nextUrlRaw);
        if (!nextCheck.ok) return [];
        currentUrl = nextCheck.url;
        continue;
      }
      res = attemptRes;
      break;
    }
    if (!res?.ok) return [];
    const buf = await res.arrayBuffer();
    if (buf.byteLength > MAX_ICS_BYTES) return [];
    const text = new TextDecoder("utf-8").decode(buf);
    if (!/BEGIN:VCALENDAR/i.test(text)) {
      ICS_CACHE.set(cacheKey, { expiresAt: Date.now() + ICS_CACHE_TTL_MS, rawText: "" });
      return [];
    }
    ICS_CACHE.set(cacheKey, { expiresAt: Date.now() + ICS_CACHE_TTL_MS, rawText: text });
    return parseIcsEventsForDate(text, params.targetDateIso, params.timezone);
  } catch {
    return [];
  }
}
