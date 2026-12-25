import type pg from "pg";
import {
  addDaysIso,
  loadUnifiedOwnerAgenda,
  normalizeReminderMinutesList,
  type UnifiedCalendarEvent,
} from "@/lib/agenda/unified-calendar";
import { logError } from "@/lib/logger";
import { getNowPartsInTimezone } from "@/lib/personal/personal-context";
import { notificarDonoWhatsApp } from "@/lib/whatsapp/send";

export { normalizeReminderMinutesList as parseReminderMinutes };

function getTimezoneOffsetMs(dateUtc: Date, timezone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(dateUtc);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const h = get("hour") === 24 ? 0 : get("hour");
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    h,
    get("minute"),
    get("second"),
  );
  return asUtc - dateUtc.getTime();
}

export function localDateTimeToUtcMs(
  dateIso: string,
  timeHm: string,
  timezone = "America/Sao_Paulo",
): number {
  const [y, mo, d] = dateIso.split("-").map(Number);
  const [h, mi] = timeHm.slice(0, 5).split(":").map(Number);
  if (!y || !mo || !d || !Number.isFinite(h) || !Number.isFinite(mi)) {
    return Number.NaN;
  }
  const naiveUtcMs = Date.UTC(y, mo - 1, d, h ?? 0, mi ?? 0, 0);
  const offsetMs = getTimezoneOffsetMs(new Date(naiveUtcMs), timezone);
  return naiveUtcMs - offsetMs;
}

export function isWithinMinuteWindow(params: {
  eventDateIso: string;
  eventTimeHm: string;
  timezone?: string;
  nowMs: number;
  targetMinutes: number;
  toleranceMinutes: number;
}): boolean {
  const eventUtcMs = localDateTimeToUtcMs(
    params.eventDateIso,
    params.eventTimeHm,
    params.timezone || "America/Sao_Paulo",
  );
  if (!Number.isFinite(eventUtcMs)) return false;
  const diffMinutes = (eventUtcMs - params.nowMs) / 60_000;
  return (
    diffMinutes >= params.targetMinutes - params.toleranceMinutes &&
    diffMinutes <= params.targetMinutes + params.toleranceMinutes
  );
}

function hmToMinutes(hm: string): number {
  const [h, m] = hm.slice(0, 5).split(":").map(Number);
  return (Number.isFinite(h) ? (h ?? 0) : 0) * 60 + (Number.isFinite(m) ? (m ?? 0) : 0);
}

export function isMorningBriefingTime(params: {
  briefingTimeHm: string;
  nowTimeHm: string;
  toleranceMinutes?: number;
}): boolean {
  const tol = params.toleranceMinutes ?? 4;
  const target = hmToMinutes(params.briefingTimeHm);
  const now = hmToMinutes(params.nowTimeHm);
  return now >= target && now <= target + tol;
}

export function formatOffsetLabelPt(minutesBefore: number): string {
  if (minutesBefore >= 1440 && minutesBefore % 1440 === 0) {
    const days = minutesBefore / 1440;
    return days === 1 ? "24 horas" : `${days} dias`;
  }
  if (minutesBefore >= 60 && minutesBefore % 60 === 0) {
    const hours = minutesBefore / 60;
    return hours === 1 ? "1 hora" : `${hours} horas`;
  }
  return `${minutesBefore} min`;
}

function formatDateBr(dateIso: string): string {
  const [y, m, d] = dateIso.split("-");
  return d && m && y ? `${d}/${m}/${y}` : dateIso;
}

function formatSourceTag(source: UnifiedCalendarEvent["source"]): string {
  if (source === "ics") return "Calendário .ics";
  if (source === "macos") return "Calendário do Mac";
  return "Agenda AtendeAI";
}

export function formatOwnerAdvanceReminder(
  event: UnifiedCalendarEvent,
  minutesBefore: number,
): string {
  const offsetLabel = formatOffsetLabelPt(minutesBefore);
  const timeStr = event.allDay ? "Dia inteiro" : `${event.startTime ?? "--:--"}`;
  const lines = [
    `⏰ *Lembrete de compromisso (em ${offsetLabel})*`,
    "",
    `*${event.title}*`,
    `📅 ${formatDateBr(event.dateIso)} às *${timeStr}*${event.endTime ? ` – ${event.endTime}` : ""}`,
  ];
  if (event.clientName && event.clientName !== event.title) {
    lines.push(`👤 ${event.clientName}${event.clientPhone ? ` (${event.clientPhone})` : ""}`);
  }
  if (event.location) {
    lines.push(`📍 ${event.location}`);
  }
  if (event.protocol) {
    lines.push(`🔖 Protocolo: \`${event.protocol}\``);
  }
  lines.push(`🗂 Origem: ${formatSourceTag(event.source)}`);
  return lines.join("\n");
}

export function formatOwnerMorningBriefing(params: {
  ownerName: string;
  dateIso: string;
  weekdayPt: string;
  events: readonly UnifiedCalendarEvent[];
}): string {
  const header = `☀️ *Sua agenda de hoje — ${params.weekdayPt}, ${formatDateBr(params.dateIso)}*`;
  if (params.events.length === 0) {
    return `${header}\n\nHoje você não tem compromissos registrados nas suas agendas. Bom dia, ${params.ownerName}!`;
  }

  const lines = [
    header,
    `Você tem *${params.events.length}* compromisso(s) para hoje:`,
    "",
    ...params.events.map((ev) => {
      const when = ev.allDay ? "Dia inteiro" : `${ev.startTime ?? "--:--"}`;
      const extra: string[] = [];
      if (ev.clientName && ev.clientName !== ev.title) extra.push(ev.clientName);
      if (ev.location) extra.push(ev.location);
      const suffix = extra.length > 0 ? ` — ${extra.join(" • ")}` : "";
      return `• *${when}* — ${ev.title}${suffix} _(${formatSourceTag(ev.source)})_`;
    }),
  ];
  return lines.join("\n");
}

/**
 * Sends proactive owner WhatsApp reminders (daily morning briefing + configurable advance offsets)
 * across all enabled workspaces with `owner_notify_phone` configured. Idempotent via
 * `public.owner_agenda_notifications`.
 */
export async function executarLembretesAgendaDono(pool: pg.Pool): Promise<{
  morningBriefings: number;
  advanceReminders: number;
}> {
  const stats = { morningBriefings: 0, advanceReminders: 0 };
  const nowMs = Date.now();

  try {
    const orgsRes = await pool.query<{ organization_id: string }>(
      `SELECT DISTINCT organization_id
       FROM public.whatsapp_instances
       WHERE bot_enabled = true
         AND owner_notify_phone IS NOT NULL
         AND TRIM(owner_notify_phone) <> ''`,
    );

    for (const orgRow of orgsRes.rows) {
      const organizationId = String(orgRow.organization_id);
      try {
        // Load settings first to compute today/tomorrow in the workspace's own timezone
        const preloaded = await loadUnifiedOwnerAgenda({
          pool,
          organizationId,
        });
        const { settings } = preloaded;
        if (!settings.owner_reminders_enabled && !settings.owner_morning_briefing_enabled) {
          continue;
        }

        const nowInfo = getNowPartsInTimezone(new Date(nowMs), settings.timezone);
        const tomorrowIso = addDaysIso(nowInfo.dateIso, 1);
        const maxOffsetDays = Math.min(
          7,
          Math.max(1, Math.ceil(Math.max(...settings.owner_reminder_minutes, 60) / 1440)),
        );
        const endDateIso =
          maxOffsetDays > 1 ? addDaysIso(nowInfo.dateIso, maxOffsetDays) : tomorrowIso;

        const agenda =
          endDateIso === preloaded.endDateIso && nowInfo.dateIso === preloaded.startDateIso
            ? preloaded
            : await loadUnifiedOwnerAgenda({
                pool,
                organizationId,
                startDateIso: nowInfo.dateIso,
                endDateIso,
              });

        const ownerName = settings.owner_display_name?.trim() || "chefe";

        // 1. Morning briefing (once per day around owner_morning_briefing_time)
        if (
          settings.owner_morning_briefing_enabled &&
          isMorningBriefingTime({
            briefingTimeHm: settings.owner_morning_briefing_time,
            nowTimeHm: nowInfo.timeHm,
            toleranceMinutes: 4,
          })
        ) {
          const notifyKind = `morning_${nowInfo.dateIso}`;
          const claim = await pool.query<{ id: string }>(
            `INSERT INTO public.owner_agenda_notifications
               (organization_id, event_key, notify_kind, event_title, event_date, event_time)
             VALUES ($1, 'morning_briefing', $2, 'Resumo matinal da agenda', $3::date, $4)
             ON CONFLICT (organization_id, event_key, notify_kind) DO NOTHING
             RETURNING id`,
            [organizationId, notifyKind, nowInfo.dateIso, settings.owner_morning_briefing_time],
          );

          if (claim.rows[0]?.id) {
            const todayEvents = agenda.events.filter((ev) => ev.dateIso === nowInfo.dateIso);
            const text = formatOwnerMorningBriefing({
              ownerName,
              dateIso: nowInfo.dateIso,
              weekdayPt: nowInfo.weekdayPt,
              events: todayEvents,
            });
            const sent = await notificarDonoWhatsApp({
              organizationId,
              kind: "agenda_reminder",
              text,
            });
            if (sent.ok) {
              stats.morningBriefings += 1;
            } else {
              await pool.query(`DELETE FROM public.owner_agenda_notifications WHERE id = $1`, [
                claim.rows[0].id,
              ]);
            }
          }
        }

        // 2. Advance reminders (e.g. 60 min and 15 min before each timed event)
        if (settings.owner_reminders_enabled) {
          for (const ev of agenda.events) {
            if (ev.allDay || !ev.startTime) continue;

            for (const offsetMin of settings.owner_reminder_minutes) {
              if (
                !isWithinMinuteWindow({
                  eventDateIso: ev.dateIso,
                  eventTimeHm: ev.startTime,
                  timezone: settings.timezone,
                  nowMs,
                  targetMinutes: offsetMin,
                  toleranceMinutes: 3,
                })
              ) {
                continue;
              }

              const notifyKind = `offset_${offsetMin}`;
              const claim = await pool.query<{ id: string }>(
                `INSERT INTO public.owner_agenda_notifications
                   (organization_id, event_key, notify_kind, event_title, event_date, event_time)
                 VALUES ($1, $2, $3, $4, $5::date, $6)
                 ON CONFLICT (organization_id, event_key, notify_kind) DO NOTHING
                 RETURNING id`,
                [
                  organizationId,
                  ev.eventKey,
                  notifyKind,
                  ev.title.slice(0, 120),
                  ev.dateIso,
                  ev.startTime,
                ],
              );

              if (!claim.rows[0]?.id) continue;

              const text = formatOwnerAdvanceReminder(ev, offsetMin);
              const sent = await notificarDonoWhatsApp({
                organizationId,
                kind: "agenda_reminder",
                text,
              });
              if (sent.ok) {
                stats.advanceReminders += 1;
              } else {
                await pool.query(`DELETE FROM public.owner_agenda_notifications WHERE id = $1`, [
                  claim.rows[0].id,
                ]);
              }
            }
          }
        }
      } catch (orgErr) {
        logError("whatsapp.ownerAgendaReminders.org", orgErr);
      }
    }
  } catch (err) {
    logError("whatsapp.ownerAgendaReminders", err);
  }

  return stats;
}
