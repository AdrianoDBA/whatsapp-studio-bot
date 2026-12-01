import type pg from "pg";
import { normalizeBrazilianPhone } from "@/lib/contacts/import-parser";
import { QUICK_STATUS_LABELS, type OwnerQuickStatus } from "@/lib/contacts/schema";
import { fetchTodayIcsEvents, type IcsDayEvent } from "./ics-parser";
import { getCurrentWeatherSummary, type WeatherSummary } from "./weather";

export type ResolvedContactRow = {
  id: string;
  phone: string;
  name: string;
  nickname: string | null;
  category: "familiar" | "amigo" | "cliente_vip" | "cliente" | "outro";
  relationship_label: string | null;
  bot_mode: "pessoal" | "avisar_dono" | "silencioso" | "comercial";
  birthday: string | null;
  personal_notes: string | null;
};

export type OwnerPersonalSettingsRow = {
  owner_display_name: string | null;
  city_name: string | null;
  city_lat: number | null;
  city_lon: number | null;
  timezone: string;
  ics_calendar_url: string | null;
  quick_status: OwnerQuickStatus;
  quick_status_note: string | null;
  quick_status_until: string | null;
};

export type LocalAppointmentLite = {
  service_name: string;
  scheduled_time: string;
  duration_minutes: number;
  category: string;
  status: string;
};

export type ScheduleSnapshot = {
  status_agora: "livre" | "ocupado";
  detalhe_status: string;
  compromisso_atual?: string | null;
  livre_a_partir_de: string | null;
  proximos_hoje?: Array<{ horario: string; resumo: string }>;
};

const FRIENDLY_CATEGORY_TITLE: Record<string, string> = {
  atendimento: "Em atendimento profissional",
  reuniao: "Em reunião",
  avaliacao: "Em avaliação",
  suporte: "Em atendimento de suporte",
  entrega: "Em entrega / compromisso externo",
  cobranca: "Em compromisso administrativo",
  tarefa: "Ocupado com atividade agendada",
  pessoal: "Compromisso pessoal",
  familia: "Compromisso familiar",
  outro: "Compromisso agendado",
};

function hmToMinutes(hm: string): number {
  const parts = hm.split(":");
  const h = Number(parts[0] ?? 0);
  const m = Number(parts[1] ?? 0);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

function minutesToHm(total: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, total));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function getNowPartsInTimezone(date: Date, timezone = "America/Sao_Paulo"): {
  dateIso: string;
  timeHm: string;
  weekdayPt: string;
  monthDayMmDd: string;
} {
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
  const weekdayPt = new Intl.DateTimeFormat("pt-BR", {
    timeZone: timezone,
    weekday: "long",
  }).format(date);

  return {
    dateIso: `${get("year")}-${get("month")}-${get("day")}`,
    timeHm: `${hour}:${get("minute")}`,
    weekdayPt,
    monthDayMmDd: `${get("month")}-${get("day")}`,
  };
}

/**
 * Resolves a contact by exact normalized phone number or by last 8 digits
 * (handling Brazilian numbers with or without the extra 9th digit or country prefix).
 */
export async function resolveContactByPhone(
  pool: pg.Pool,
  organizationId: string,
  contactPhone: string,
): Promise<ResolvedContactRow | null> {
  const normalized = normalizeBrazilianPhone(contactPhone);
  if (normalized.length < 8) return null;
  const last8 = normalized.slice(-8);

  const res = await pool.query(
    `SELECT id, phone, name, nickname, category, relationship_label, bot_mode, birthday::text AS birthday, personal_notes
     FROM public.contacts
     WHERE organization_id = $1
       AND (phone = $2 OR phone_last8 = $3)
     ORDER BY (phone = $2) DESC, updated_at DESC
     LIMIT 1`,
    [organizationId, normalized, last8],
  );

  return (res.rows[0] as ResolvedContactRow | undefined) ?? null;
}

/**
 * Pure privacy-filtered builder combining quick status, local appointments, and optional .ics events.
 * Strictly enforces:
 * - `familiar`: current status, sanitized commitment title/category (never client PII), next free time, upcoming sanitized items.
 * - `amigo`: ONLY current busy/free status and next free time (never commitment titles or categories).
 */
export function buildOwnerScheduleSnapshot(params: {
  audience: "familiar" | "amigo";
  settings: Partial<OwnerPersonalSettingsRow> | null;
  appointments: LocalAppointmentLite[];
  icsEvents: IcsDayEvent[];
  nowTimeHm: string;
  nowDateIso: string;
  now?: Date;
}): ScheduleSnapshot {
  const nowDate = params.now ?? new Date();
  const quickStatus = params.settings?.quick_status ?? "automatico";
  const quickUntil = params.settings?.quick_status_until;
  const quickActive =
    quickStatus !== "automatico" &&
    (!quickUntil || Date.parse(quickUntil) > nowDate.getTime());

  // Normalize all timed busy blocks for today (never storing client names or phone numbers)
  type BusyBlock = { startMin: number; endMin: number; label: string };
  const blocks: BusyBlock[] = [];

  for (const ap of params.appointments) {
    if (ap.status === "cancelled" || ap.status === "completed") continue;
    const startHm = ap.scheduled_time.slice(0, 5);
    const startMin = hmToMinutes(startHm);
    const endMin = startMin + Math.max(15, ap.duration_minutes || 60);
    const isPersonal = ap.category === "pessoal" || ap.category === "familia";
    const label = isPersonal
      ? ap.service_name
      : (FRIENDLY_CATEGORY_TITLE[ap.category] ?? "Compromisso profissional");
    blocks.push({ startMin, endMin, label });
  }

  for (const ev of params.icsEvents) {
    if (ev.allDay || !ev.startTime) continue;
    const startMin = hmToMinutes(ev.startTime);
    const endMin = ev.endTime ? Math.max(startMin + 30, hmToMinutes(ev.endTime)) : startMin + 60;
    blocks.push({ startMin, endMin, label: ev.title });
  }

  blocks.sort((a, b) => a.startMin - b.startMin);
  const nowMin = hmToMinutes(params.nowTimeHm);

  const activeBlock = blocks.find((b) => nowMin >= b.startMin && nowMin < b.endMin);
  const upcomingBlocks = blocks.filter((b) => b.startMin > nowMin);

  if (quickActive) {
    const busyNow = quickStatus !== "livre";
    const quickLabel = QUICK_STATUS_LABELS[quickStatus] ?? "Ocupado";
    const freeHint =
      quickUntil && busyNow
        ? getNowPartsInTimezone(new Date(quickUntil), params.settings?.timezone || "America/Sao_Paulo").timeHm
        : activeBlock
          ? minutesToHm(activeBlock.endMin)
          : null;

    if (params.audience === "amigo") {
      return {
        status_agora: busyNow ? "ocupado" : "livre",
        detalhe_status: busyNow
          ? params.settings?.quick_status_note?.trim() || "Ocupado no momento"
          : "Livre no momento",
        livre_a_partir_de: busyNow ? freeHint : "Agora",
      };
    }

    return {
      status_agora: busyNow ? "ocupado" : "livre",
      detalhe_status: `${quickLabel}${params.settings?.quick_status_note ? ` — ${params.settings.quick_status_note}` : ""}`,
      compromisso_atual: busyNow ? quickLabel : null,
      livre_a_partir_de: busyNow ? freeHint : "Agora",
      proximos_hoje: upcomingBlocks.slice(0, 3).map((b) => ({
        horario: `${minutesToHm(b.startMin)}–${minutesToHm(b.endMin)}`,
        resumo: b.label,
      })),
    };
  }

  const busyNow = Boolean(activeBlock);
  const freeAt = activeBlock ? minutesToHm(activeBlock.endMin) : "Agora";

  if (params.audience === "amigo") {
    return {
      status_agora: busyNow ? "ocupado" : "livre",
      detalhe_status: busyNow
        ? `Ocupado até cerca de ${freeAt}`
        : upcomingBlocks[0]
          ? `Livre agora (próximo compromisso às ${minutesToHm(upcomingBlocks[0].startMin)})`
          : "Livre no momento",
      livre_a_partir_de: freeAt,
    };
  }

  return {
    status_agora: busyNow ? "ocupado" : "livre",
    detalhe_status: activeBlock
      ? `${activeBlock.label} (até ${freeAt})`
      : upcomingBlocks[0]
        ? `Livre agora (próximo compromisso às ${minutesToHm(upcomingBlocks[0].startMin)})`
        : "Agenda tranquila no momento",
    compromisso_atual: activeBlock ? activeBlock.label : null,
    livre_a_partir_de: freeAt,
    proximos_hoje: upcomingBlocks.slice(0, 3).map((b) => ({
      horario: `${minutesToHm(b.startMin)}–${minutesToHm(b.endMin)}`,
      resumo: b.label,
    })),
  };
}

export function buildPersonalModePrompt(params: {
  assistantName: string;
  ownerName: string;
  contact: ResolvedContactRow;
  schedule: ScheduleSnapshot;
  weather: WeatherSummary | null;
  nowInfo: { dateIso: string; timeHm: string; weekdayPt: string; monthDayMmDd: string };
}): string {
  const displayTarget = params.contact.nickname || params.contact.name;
  const rel = params.contact.relationship_label
    ? `${params.contact.category} (${params.contact.relationship_label})`
    : params.contact.category;
  const isBirthdayToday =
    Boolean(params.contact.birthday) &&
    params.contact.birthday?.slice(5, 10) === params.nowInfo.monthDayMmDd;

  const weatherLine = params.weather
    ? `Clima real hoje em ${params.weather.city}: ${params.weather.temperatureC}°C (${params.weather.conditionPt}), sensação de ${params.weather.apparentTemperatureC}°C${
        params.weather.tempMinC !== null && params.weather.tempMaxC !== null
          ? `, mín ${params.weather.tempMinC}°C / máx ${params.weather.tempMaxC}°C`
          : ""
      }${
        params.weather.precipitationProbability !== null
          ? `, chance de chuva ${params.weather.precipitationProbability}%`
          : ""
      }.`
    : "Clima: não configurado no momento (não invente previsão do tempo).";

  const lines = [
    `Você é ${params.assistantName}, secretária pessoal e acolhedora de ${params.ownerName}.`,
    `Quem está falando com você agora no WhatsApp NÃO é cliente comercial: é ${displayTarget}, vínculo: ${rel}.`,
    "",
    "=== CONTEXTO DE HOJE ===",
    `- Data e hora atuais: ${params.nowInfo.weekdayPt}, ${params.nowInfo.dateIso}, ${params.nowInfo.timeHm}.`,
    `- ${weatherLine}`,
    isBirthdayToday ? `- 🎉 HOJE É ANIVERSÁRIO DE ${displayTarget.toUpperCase()}! Dê os parabéns com muito carinho na conversa!` : "",
    params.contact.personal_notes ? `- Anotações pessoais sobre ${displayTarget}: ${params.contact.personal_notes}` : "",
    "",
    "=== AGENDA E DISPONIBILIDADE DO DONO (RESPEITE ESTAS REGRAS DE PRIVACIDADE) ===",
    `- Status agora: ${params.schedule.status_agora} (${params.schedule.detalhe_status})`,
    `- Livre a partir de: ${params.schedule.livre_a_partir_de ?? "Agora"}`,
    params.schedule.compromisso_atual ? `- Compromisso atual: ${params.schedule.compromisso_atual}` : "",
    params.schedule.proximos_hoje && params.schedule.proximos_hoje.length > 0
      ? `- Próximos horários de hoje: ${params.schedule.proximos_hoje.map((p) => `${p.horario} (${p.resumo})`).join("; ")}`
      : "",
    "",
    "=== COMO VOCÊ DEVE CONVERSAR ===",
    `1. Seja humana, afetuosa, leve e natural como quem conhece ${displayTarget} da vida pessoal de ${params.ownerName}. Use o nome/apelido (${displayTarget}) com simpatia.`,
    "2. PROIBIDO oferecer serviços comerciais, preços, pacotes ou links de venda. Nunca aja como vendedora.",
    "3. Se perguntar se está ocupado, livre ou onde está, responda usando EXATAMENTE os dados de disponibilidade acima, respeitando a privacidade (jamais cite nomes de clientes ou detalhes confidenciais que não estejam acima).",
    "4. NÃO seja uma secretária eletrônica fria só pedindo recado! Além de responder ao que a pessoa perguntou, puxe um papo simpático e breve — por exemplo, comentando naturalmente como está o tempo hoje (se houver clima real acima), o dia da semana, ou algo das anotações pessoais — e pergunte se quer deixar algum recado ou combinar algo com ele.",
    "5. Se a pessoa deixar um recado, pedido ou aviso importante para você repassar, salve com a ferramenta `salvar-registro` (tipo 'anotacao') para ficar guardado no painel.",
    "6. Respostas curtas, naturais de WhatsApp (2 a 4 frases, sem listas formais longas).",
  ].filter(Boolean);

  return lines.join("\n");
}

export async function loadPersonalReplyContext(params: {
  pool: pg.Pool;
  organizationId: string;
  orgName: string;
  assistantName: string;
  contact: ResolvedContactRow;
}): Promise<{
  systemPrompt: string;
  ownerName: string;
  schedule: ScheduleSnapshot;
  weather: WeatherSummary | null;
}> {
  const settingsRes = await params.pool.query(
    `SELECT owner_display_name, city_name, city_lat, city_lon, timezone, ics_calendar_url,
            quick_status, quick_status_note, quick_status_until
     FROM public.owner_personal_settings
     WHERE organization_id = $1
     LIMIT 1`,
    [params.organizationId],
  );
  const settings = (settingsRes.rows[0] as OwnerPersonalSettingsRow | undefined) ?? null;
  const timezone = settings?.timezone || "America/Sao_Paulo";
  const nowInfo = getNowPartsInTimezone(new Date(), timezone);

  const [aptsRes, icsEvents, weather] = await Promise.all([
    params.pool.query(
      `SELECT service_name, scheduled_time::text AS scheduled_time, duration_minutes, category, status
       FROM public.appointments
       WHERE organization_id = $1
         AND scheduled_date = $2::date
         AND status IN ('confirmed', 'pending')
       ORDER BY scheduled_time ASC`,
      [params.organizationId, nowInfo.dateIso],
    ),
    fetchTodayIcsEvents({
      url: settings?.ics_calendar_url,
      targetDateIso: nowInfo.dateIso,
      timezone,
    }),
    getCurrentWeatherSummary({
      lat: settings?.city_lat ?? null,
      lon: settings?.city_lon ?? null,
      cityName: settings?.city_name ?? null,
      timezone,
    }),
  ]);

  const audience = params.contact.category === "familiar" ? "familiar" : "amigo";
  const schedule = buildOwnerScheduleSnapshot({
    audience,
    settings,
    appointments: (aptsRes.rows ?? []) as LocalAppointmentLite[],
    icsEvents,
    nowTimeHm: nowInfo.timeHm,
    nowDateIso: nowInfo.dateIso,
  });

  const ownerName = settings?.owner_display_name?.trim() || params.orgName;
  const systemPrompt = buildPersonalModePrompt({
    assistantName: params.assistantName,
    ownerName,
    contact: params.contact,
    schedule,
    weather,
    nowInfo,
  });

  return { systemPrompt, ownerName, schedule, weather };
}
