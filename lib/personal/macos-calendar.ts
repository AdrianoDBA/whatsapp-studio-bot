import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const CALENDAR_HELPER_BUNDLE_ID = "com.atendeai.calendar-helper";
const CALENDAR_HELPER_APP_NAME = "AtendeAICalendarHelper.app";
const CALENDAR_HELPER_EXEC_NAME = "AtendeAICalendarHelper";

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

let compileCliPromise: Promise<{ cmd: string; prefixArgs: string[] }> | null = null;
let compileAppPromise: Promise<string | null> | null = null;

const HELPER_INFO_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>pt_BR</string>
  <key>CFBundleExecutable</key>
  <string>${CALENDAR_HELPER_EXEC_NAME}</string>
  <key>CFBundleIdentifier</key>
  <string>${CALENDAR_HELPER_BUNDLE_ID}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>AtendeAI Calendar Helper</string>
  <key>CFBundleDisplayName</key>
  <string>AtendeAI Calendar Helper</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSCalendarsFullAccessUsageDescription</key>
  <string>O AtendeAI precisa de Acesso Total aos seus Calendários (iCloud/iOS/Mac) para consultar compromissos e enviar lembretes no seu WhatsApp.</string>
  <key>NSCalendarsUsageDescription</key>
  <string>O AtendeAI precisa ler seus Calendários (iCloud/iOS/Mac) para consultar compromissos e enviar lembretes no seu WhatsApp.</string>
</dict>
</plist>
`;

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

export function getHelperAppBundlePath(): string {
  return path.join(
    /* turbopackIgnore: true */ os.homedir(),
    "Library",
    "Application Support",
    "AtendeAI",
    CALENDAR_HELPER_APP_NAME,
  );
}

function resolvePaths() {
  const projectRoot = resolveEventKitProjectRoot();
  const appPath = getHelperAppBundlePath();
  return {
    swiftScript: path.join(projectRoot, "scripts", "macos-calendar-eventkit.swift"),
    cacheDir: path.join(projectRoot, ".cache"),
    binaryPath: path.join(projectRoot, ".cache", "macos-calendar-eventkit"),
    appPath,
    appContentsDir: path.join(/* turbopackIgnore: true */ appPath, "Contents"),
    appMacOsDir: path.join(/* turbopackIgnore: true */ appPath, "Contents", "MacOS"),
    appPlistPath: path.join(/* turbopackIgnore: true */ appPath, "Contents", "Info.plist"),
    appExecPath: path.join(
      /* turbopackIgnore: true */ appPath,
      "Contents",
      "MacOS",
      CALENDAR_HELPER_EXEC_NAME,
    ),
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
      return "Permissão do Calendário do Mac ainda não autorizada para o AtendeAI Calendar Helper. Clique em 'Autorizar Calendário do Mac' em Agenda → Meus Avisos & Calendários (ou rode ./scripts/autorizar-calendario-mac.sh no Terminal), ou cole seu link iCloud/Google (.ics).";
    case "denied":
    case "restricted":
      return "Acesso ao Calendário do Mac negado no macOS. Libere 'AtendeAI Calendar Helper' em Ajustes do Sistema → Privacidade e Segurança → Calendários com Acesso Total.";
    case "write_only":
      return "O macOS concedeu apenas permissão de escrita ao Calendário. Troque 'AtendeAI Calendar Helper' para Acesso Total em Ajustes do Sistema → Privacidade e Segurança → Calendários.";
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

/**
 * Ensures the independent headless helper bundle (`~/Library/Application Support/AtendeAI/AtendeAICalendarHelper.app`)
 * is built and ad-hoc signed with a stable bundle identifier so macOS TCC tracks
 * Calendar permission independently of Terminal / Antigravity / restarts.
 */
async function ensureHelperAppBundle(): Promise<string | null> {
  const { swiftScript, appPath, appContentsDir, appMacOsDir, appPlistPath, appExecPath } =
    resolvePaths();

  const hasExec = fs.existsSync(/* turbopackIgnore: true */ appExecPath);
  const hasPlist = fs.existsSync(/* turbopackIgnore: true */ appPlistPath);
  const hasScript = fs.existsSync(/* turbopackIgnore: true */ swiftScript);

  if (hasExec && hasPlist) {
    if (!hasScript) return appPath;
    try {
      const execStat = fs.statSync(/* turbopackIgnore: true */ appExecPath);
      const srcStat = fs.statSync(/* turbopackIgnore: true */ swiftScript);
      if (execStat.mtimeMs >= srcStat.mtimeMs && execStat.size > 0) {
        return appPath;
      }
    } catch {
      return appPath;
    }
  }

  if (!hasScript) return null;

  if (!compileAppPromise) {
    compileAppPromise = (async () => {
      try {
        fs.mkdirSync(/* turbopackIgnore: true */ appMacOsDir, { recursive: true });
        fs.mkdirSync(/* turbopackIgnore: true */ appContentsDir, { recursive: true });
        fs.writeFileSync(/* turbopackIgnore: true */ appPlistPath, HELPER_INFO_PLIST, "utf8");
        await execFileAsync("swiftc", ["-O", swiftScript, "-o", appExecPath], {
          timeout: 60_000,
          maxBuffer: 1024 * 1024,
        });
        await execFileAsync(
          "codesign",
          ["--force", "--sign", "-", "--identifier", CALENDAR_HELPER_BUNDLE_ID, appPath],
          { timeout: 15_000, maxBuffer: 1024 * 1024 },
        ).catch(() => {});
        return appPath;
      } catch {
        return null;
      } finally {
        compileAppPromise = null;
      }
    })();
  }

  return compileAppPromise;
}

/**
 * Executes the EventKit helper through macOS LaunchServices (`open -W -g -n -a`),
 * giving `AtendeAI Calendar Helper` its own stable TCC responsible-process identity.
 */
async function runViaHelperAppBundle<T>(args: string[], timeoutMs: number): Promise<T | null> {
  const appPath = await ensureHelperAppBundle();
  if (!appPath) return null;

  const tmpFile = path.join(
    /* turbopackIgnore: true */ os.tmpdir(),
    `atendeai-cal-${crypto.randomUUID()}.json`,
  );
  try {
    await execFileAsync(
      "open",
      ["-W", "-g", "-n", "-a", appPath, "--args", ...args, "--out", tmpFile],
      { timeout: timeoutMs, maxBuffer: 1024 * 1024 },
    );
    if (!fs.existsSync(/* turbopackIgnore: true */ tmpFile)) return null;
    const raw = fs.readFileSync(/* turbopackIgnore: true */ tmpFile, "utf8").trim();
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  } finally {
    try {
      if (fs.existsSync(/* turbopackIgnore: true */ tmpFile)) {
        fs.unlinkSync(/* turbopackIgnore: true */ tmpFile);
      }
    } catch {}
  }
}

async function resolveEventKitCliRunner(): Promise<{ cmd: string; prefixArgs: string[] }> {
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

  if (!compileCliPromise) {
    compileCliPromise = (async () => {
      try {
        fs.mkdirSync(/* turbopackIgnore: true */ cacheDir, { recursive: true });
        await execFileAsync("swiftc", ["-O", swiftScript, "-o", binaryPath], {
          timeout: 45_000,
          maxBuffer: 1024 * 1024,
        });
        return { cmd: binaryPath, prefixArgs: [] };
      } catch {
        return { cmd: "swift", prefixArgs: [swiftScript] };
      } finally {
        compileCliPromise = null;
      }
    })();
  }

  return compileCliPromise;
}

async function runViaDirectCli<T>(args: string[], timeoutMs: number): Promise<T> {
  const runner = await resolveEventKitCliRunner();
  const { stdout } = await execFileAsync(runner.cmd, [...runner.prefixArgs, ...args], {
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
  });
  return JSON.parse((stdout || "{}").trim()) as T;
}

function mapStatusOutput(parsed: RawHelperStatusOutput): MacOsCalendarStatusResult {
  const status = normalizeStatus(parsed.status);
  const calendars = Array.isArray(parsed.calendars) ? parsed.calendars : [];
  const calendarCount = Number(parsed.calendarCount ?? calendars.length) || 0;
  const granted = status === "authorized" || Boolean(parsed.granted);

  return {
    ok: Boolean(parsed.ok ?? true),
    status: granted ? "authorized" : status,
    calendarCount,
    calendars,
    granted,
    reason: granted ? null : parsed.error || buildPermissionReason(status),
  };
}

function mapRangeOutput(parsed: RawHelperRangeOutput, timezone: string): MacOsCalendarFetchResult {
  const status = normalizeStatus(parsed.status);
  if (status !== "authorized") {
    return {
      ok: false,
      status,
      reason: parsed.error || buildPermissionReason(status),
      events: [],
    };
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
  return {
    ok: true,
    status: "authorized",
    calendarCount,
    calendars,
    events,
  };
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
    // 1. Prefer the independent headless app bundle (stable TCC identity across all launchers).
    const bundleRaw = await runViaHelperAppBundle<RawHelperStatusOutput>(["--status"], 10_000);
    if (bundleRaw) {
      const bundleRes = mapStatusOutput(bundleRaw);
      if (bundleRes.granted) return bundleRes;

      // 2. Dual-path fallback: reuse parent app authorization (Antigravity / Terminal) if already granted.
      try {
        const cliRaw = await runViaDirectCli<RawHelperStatusOutput>(["--status"], 8_000);
        const cliRes = mapStatusOutput(cliRaw);
        if (cliRes.granted) return cliRes;
      } catch {}

      return bundleRes;
    }

    const cliRaw = await runViaDirectCli<RawHelperStatusOutput>(["--status"], 8_000);
    return mapStatusOutput(cliRaw);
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
    // Prompt specifically for `AtendeAI Calendar Helper` via LaunchServices so the grant
    // persists permanently regardless of whether AtendeAI is started from Terminal or Antigravity.
    const bundleRaw = await runViaHelperAppBundle<RawHelperStatusOutput>(
      ["--request-access"],
      55_000,
    );
    if (bundleRaw) {
      const bundleRes = mapStatusOutput(bundleRaw);
      if (bundleRes.granted) return bundleRes;

      try {
        const cliRaw = await runViaDirectCli<RawHelperStatusOutput>(["--status"], 8_000);
        const cliRes = mapStatusOutput(cliRaw);
        if (cliRes.granted) return cliRes;
      } catch {}

      return bundleRes;
    }

    const cliRaw = await runViaDirectCli<RawHelperStatusOutput>(["--request-access"], 55_000);
    return mapStatusOutput(cliRaw);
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
 * events) via the independent `AtendeAI Calendar Helper` app bundle, falling back to
 * the direct CLI binary when the parent launcher already holds Full Access.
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

  const rangeArgs = ["--range", safeStart, safeEnd, "--limit", String(safeLimit)];
  try {
    // 1. Try independent app bundle first (works identically from Terminal, Antigravity, or launchd).
    const bundleRaw = await runViaHelperAppBundle<RawHelperRangeOutput>(rangeArgs, 12_000);
    if (bundleRaw) {
      const bundleResult = mapRangeOutput(bundleRaw, timezone);
      if (bundleResult.ok) {
        MACOS_CACHE.set(cacheKey, {
          expiresAt: Date.now() + MACOS_CACHE_TTL_MS,
          result: bundleResult,
        });
        return bundleResult;
      }

      // 2. Dual-path fallback: reuse already-authorized parent process (e.g. Antigravity / Terminal).
      try {
        const cliRaw = await runViaDirectCli<RawHelperRangeOutput>(rangeArgs, 10_000);
        const cliResult = mapRangeOutput(cliRaw, timezone);
        if (cliResult.ok) {
          MACOS_CACHE.set(cacheKey, {
            expiresAt: Date.now() + MACOS_CACHE_TTL_MS,
            result: cliResult,
          });
          return cliResult;
        }
      } catch {}

      MACOS_CACHE.set(cacheKey, {
        expiresAt: Date.now() + MACOS_ERROR_CACHE_TTL_MS,
        result: bundleResult,
      });
      return bundleResult;
    }

    // Fallback when app bundle couldn't be launched
    const cliRaw = await runViaDirectCli<RawHelperRangeOutput>(rangeArgs, 10_000);
    const cliResult = mapRangeOutput(cliRaw, timezone);
    MACOS_CACHE.set(cacheKey, {
      expiresAt: Date.now() + (cliResult.ok ? MACOS_CACHE_TTL_MS : MACOS_ERROR_CACHE_TTL_MS),
      result: cliResult,
    });
    return cliResult;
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
