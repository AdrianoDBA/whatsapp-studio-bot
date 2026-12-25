import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type MacOsCalendarAuthStatus =
  | "authorized"
  | "not_determined"
  | "denied"
  | "restricted"
  | "write_only"
  | "unsupported"
  | "error";

export type MacOsCalendarEvent = {
  title: string;
  dateIso: string;
  startTime: string | null;
  endTime: string | null;
  allDay: boolean;
  location: string | null;
  calendarName: string;
  sourceName?: string | null;
  notes?: string | null;
};

export type MacOsCalendarStatusResult = {
  ok: boolean;
  status: MacOsCalendarAuthStatus;
  calendarCount: number;
  calendars: string[];
  granted: boolean;
  reason: string | null;
};

export type MacOsCalendarFetchResult =
  | {
      ok: true;
      status: "authorized";
      calendarCount: number;
      calendars: string[];
      events: MacOsCalendarEvent[];
    }
  | {
      ok: false;
      status: Exclude<MacOsCalendarAuthStatus, "authorized">;
      reason: string;
      events: [];
    };

type RawHelperStatusOutput = {
  ok?: boolean;
  status?: string;
  calendarCount?: number;
  calendars?: string[];
  granted?: boolean;
  error?: string | null;
};

type RawHelperEvent = {
  title?: string;
  startIso?: string | null;
  endIso?: string | null;
  startDateLocal?: string | null;
  endDateLocal?: string | null;
  startTimeLocal?: string | null;
  endTimeLocal?: string | null;
  allDay?: boolean;
  location?: string | null;
  calendarName?: string;
  sourceName?: string | null;
  notes?: string | null;
};

type RawHelperRangeOutput = {
  ok?: boolean;
  status?: string;
  calendarCount?: number;
  calendars?: string[];
  events?: RawHelperEvent[];
  error?: string | null;
};

const MACOS_CACHE = new Map<string, { expiresAt: number; result: MacOsCalendarFetchResult }>();
const MACOS_CACHE_TTL_MS = 3 * 60 * 1000;
const MACOS_ERROR_CACHE_TTL_MS = 20 * 1000;

let compilePromise: Promise<{ cmd: string; prefixArgs: string[] }> | null = null;

export function resolveEventKitProjectRoot(startCwd = process.cwd()): string {
  const candidates = [
    process.env.ATENDEAI_PROJECT_ROOT?.trim() || "",
    startCwd,
    path.resolve(startCwd, ".."),
    path.resolve(startCwd, "..", ".."),
    path.resolve(startCwd, "..", "..", ".."),
  ].filter(Boolean);

  for (const dir of candidates) {
    const hasScript = fs.existsSync(
      /* turbopackIgnore: true */ path.join(dir, "scripts", "macos-calendar-eventkit.swift"),
    );
    const hasBinary = fs.existsSync(
      /* turbopackIgnore: true */ path.join(dir, ".cache", "macos-calendar-eventkit"),
    );
    if (hasScript || hasBinary) {
      return dir;
    }
  }
  return startCwd;
}

function resolvePaths() {
  const projectRoot = resolveEventKitProjectRoot();
  return {
    swiftScript: path.join(projectRoot, "scripts", "macos-calendar-eventkit.swift"),
    cacheDir: path.join(projectRoot, ".cache"),
    binaryPath: path.join(projectRoot, ".cache", "macos-calendar-eventkit"),
  };
}

function normalizeStatus(raw: string | undefined): MacOsCalendarAuthStatus {
  switch (raw) {
    case "authorized":
    case "not_determined":
    case "denied":
    case "restricted":
    case "write_only":
    case "unsupported":
      return raw;
    default:
      return "error";
  }
}

function buildPermissionReason(status: Exclude<MacOsCalendarAuthStatus, "authorized">): string {
  switch (status) {
    case "not_determined":
      return "Permissão do Calendário do Mac ainda não autorizada. Clique em 'Autorizar Calendário do Mac' em Agenda → Meus Avisos & Calendários (ou rode ./scripts/autorizar-calendario-mac.sh no Terminal), ou cole seu link iCloud/Google (.ics).";
    case "denied":
    case "restricted":
      return "Acesso ao Calendário do Mac negado no macOS. Libere em Ajustes do Sistema → Privacidade e Segurança → Calendários, ou cole seu link iCloud/Google (.ics) em Agenda → Meus Avisos & Calendários.";
    case "write_only":
      return "O macOS concedeu apenas permissão de escrita ao Calendário. Libere acesso completo em Ajustes do Sistema → Privacidade e Segurança → Calendários.";
    case "unsupported":
      return "A sincronização com o app Calendário do Mac está disponível apenas no macOS.";
    default:
      return "Não foi possível ler o Calendário do Mac via EventKit agora.";
  }
}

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

export function clearMacOsCalendarCache(): void {
  MACOS_CACHE.clear();
}

async function resolveEventKitRunner(): Promise<{ cmd: string; prefixArgs: string[] }> {
  const { swiftScript, cacheDir, binaryPath } = resolvePaths();
  const hasScript = fs.existsSync(/* turbopackIgnore: true */ swiftScript);
  const hasBinary = fs.existsSync(/* turbopackIgnore: true */ binaryPath);

  if (!hasScript) {
    if (hasBinary) {
      return { cmd: binaryPath, prefixArgs: [] };
    }
    throw new Error("Helper EventKit não encontrado em scripts/macos-calendar-eventkit.swift.");
  }

  const isBinaryFresh = (() => {
    try {
      if (!hasBinary) return false;
      const binStat = fs.statSync(/* turbopackIgnore: true */ binaryPath);
      const srcStat = fs.statSync(/* turbopackIgnore: true */ swiftScript);
      return binStat.mtimeMs >= srcStat.mtimeMs && binStat.size > 0;
    } catch {
      return false;
    }
  })();

  if (isBinaryFresh) {
    return { cmd: binaryPath, prefixArgs: [] };
  }

  if (!compilePromise) {
    compilePromise = (async () => {
      try {
        fs.mkdirSync(cacheDir, { recursive: true });
        await execFileAsync("swiftc", ["-O", swiftScript, "-o", binaryPath], {
          timeout: 45_000,
          maxBuffer: 1024 * 1024,
        });
        return { cmd: binaryPath, prefixArgs: [] };
      } catch {
        // Fallback to interpreted swift if swiftc is unavailable.
        return { cmd: "swift", prefixArgs: [swiftScript] };
      } finally {
        compilePromise = null;
      }
    })();
  }

  return compilePromise;
}

export async function checkMacOsCalendarStatus(): Promise<MacOsCalendarStatusResult> {
  if (process.platform !== "darwin") {
    return {
      ok: false,
      status: "unsupported",
      calendarCount: 0,
      calendars: [],
      granted: false,
      reason: buildPermissionReason("unsupported"),
    };
  }

  try {
    const runner = await resolveEventKitRunner();
    const { stdout } = await execFileAsync(runner.cmd, [...runner.prefixArgs, "--status"], {
      timeout: 8_000,
      maxBuffer: 1024 * 1024,
    });
    const parsed = JSON.parse((stdout || "{}").trim()) as RawHelperStatusOutput;
    const status = normalizeStatus(parsed.status);
    const calendars = Array.isArray(parsed.calendars) ? parsed.calendars : [];
    const calendarCount = Number(parsed.calendarCount ?? calendars.length) || 0;
    const granted = status === "authorized";

    return {
      ok: Boolean(parsed.ok ?? true),
      status,
      calendarCount,
      calendars,
      granted,
      reason: granted ? null : parsed.error || buildPermissionReason(status),
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      status: "error",
      calendarCount: 0,
      calendars: [],
      granted: false,
      reason: `Não foi possível verificar a permissão do Calendário do Mac (${rawMsg.slice(0, 140)}).`,
    };
  }
}

export async function requestMacOsCalendarAccess(): Promise<MacOsCalendarStatusResult> {
  if (process.platform !== "darwin") {
    return {
      ok: false,
      status: "unsupported",
      calendarCount: 0,
      calendars: [],
      granted: false,
      reason: buildPermissionReason("unsupported"),
    };
  }

  clearMacOsCalendarCache();
  try {
    const runner = await resolveEventKitRunner();
    const { stdout } = await execFileAsync(runner.cmd, [...runner.prefixArgs, "--request-access"], {
      timeout: 55_000,
      maxBuffer: 1024 * 1024,
    });
    const parsed = JSON.parse((stdout || "{}").trim()) as RawHelperStatusOutput;
    const status = normalizeStatus(parsed.status);
    const calendars = Array.isArray(parsed.calendars) ? parsed.calendars : [];
    const calendarCount = Number(parsed.calendarCount ?? calendars.length) || 0;
    const granted = status === "authorized" || Boolean(parsed.granted);

    return {
      ok: Boolean(parsed.ok ?? granted),
      status: granted ? "authorized" : status,
      calendarCount,
      calendars,
      granted,
      reason: granted ? null : parsed.error || buildPermissionReason(status),
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      status: "error",
      calendarCount: 0,
      calendars: [],
      granted: false,
      reason: `Falha ao solicitar permissão do Calendário do Mac (${rawMsg.slice(0, 140)}).`,
    };
  }
}

/**
 * Reads events from macOS Calendar (including iCloud/iOS synced calendars and recurring
 * events) via Apple's native EventKit helper. Returns immediately when permission is not
 * yet granted so callers never hang on osascript/AppleEvents.
 */
export async function fetchMacOsCalendarEvents(params: {
  startDateIso: string;
  endDateIso: string;
  timezone?: string;
  bypassCache?: boolean;
  limit?: number;
}): Promise<MacOsCalendarFetchResult> {
  if (process.platform !== "darwin") {
    return {
      ok: false,
      status: "unsupported",
      reason: buildPermissionReason("unsupported"),
      events: [],
    };
  }

  const timezone = params.timezone || "America/Sao_Paulo";
  const safeStart = params.startDateIso.replace(/[^\d-]/g, "");
  const safeEnd = params.endDateIso.replace(/[^\d-]/g, "");
  const safeLimit = Math.max(1, Math.min(2000, Math.floor(params.limit ?? 500)));
  const cacheKey = `${safeStart}:${safeEnd}:${timezone}:${safeLimit}`;

  if (!params.bypassCache) {
    const cached = MACOS_CACHE.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.result;
    }
  }

  try {
    const runner = await resolveEventKitRunner();
    const { stdout } = await execFileAsync(
      runner.cmd,
      [...runner.prefixArgs, "--range", safeStart, safeEnd, "--limit", String(safeLimit)],
      {
        timeout: 10_000,
        maxBuffer: 4 * 1024 * 1024,
      },
    );

    const parsed = JSON.parse((stdout || "{}").trim()) as RawHelperRangeOutput;
    const status = normalizeStatus(parsed.status);

    if (status !== "authorized") {
      const result: MacOsCalendarFetchResult = {
        ok: false,
        status,
        reason: parsed.error || buildPermissionReason(status),
        events: [],
      };
      MACOS_CACHE.set(cacheKey, { expiresAt: Date.now() + MACOS_ERROR_CACHE_TTL_MS, result });
      return result;
    }

    const events: MacOsCalendarEvent[] = [];
    for (const item of Array.isArray(parsed.events) ? parsed.events : []) {
      const title = item?.title?.trim();
      if (!title) continue;

      const allDay = Boolean(item.allDay);
      let dateIso = item.startDateLocal?.trim() || "";
      let startTime: string | null = allDay ? null : item.startTimeLocal?.trim() || null;
      let endTime: string | null = allDay ? null : item.endTimeLocal?.trim() || null;

      if (!allDay && item.startIso) {
        const startDate = new Date(item.startIso);
        if (!Number.isNaN(startDate.getTime())) {
          const part = formatLocalDatePart(startDate, timezone);
          dateIso = part.dateIso;
          startTime = part.timeHm;
        }
      }
      if (!allDay && item.endIso) {
        const endDate = new Date(item.endIso);
        if (!Number.isNaN(endDate.getTime())) {
          endTime = formatLocalDatePart(endDate, timezone).timeHm;
        }
      }

      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) continue;

      events.push({
        title: title.slice(0, 160),
        dateIso,
        startTime,
        endTime,
        allDay,
        location: item.location?.trim() ? item.location.trim().slice(0, 200) : null,
        calendarName: item.calendarName?.trim() || "Calendário",
        sourceName: item.sourceName?.trim() || null,
        notes: item.notes?.trim() ? item.notes.trim().slice(0, 300) : null,
      });
    }

    const calendars = Array.isArray(parsed.calendars) ? parsed.calendars : [];
    const calendarCount = Number(parsed.calendarCount ?? calendars.length) || 0;
    const result: MacOsCalendarFetchResult = {
      ok: true,
      status: "authorized",
      calendarCount,
      calendars,
      events,
    };
    MACOS_CACHE.set(cacheKey, { expiresAt: Date.now() + MACOS_CACHE_TTL_MS, result });
    return result;
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const result: MacOsCalendarFetchResult = {
      ok: false,
      status: "error",
      reason: `Não foi possível ler o Calendário do Mac agora (${rawMsg.slice(0, 140)}).`,
      events: [],
    };
    MACOS_CACHE.set(cacheKey, { expiresAt: Date.now() + MACOS_ERROR_CACHE_TTL_MS, result });
    return result;
  }
}
