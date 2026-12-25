import type pg from "pg";
import {
  extractBrazilianDdd,
  normalizeBrazilianPhone,
  normalizeContactNameForMatch,
} from "@/lib/contacts/import-parser";
import {
  inferCategoryFromRelationshipLabel,
  type OwnerQuickStatus,
  QUICK_STATUS_LABELS,
} from "@/lib/contacts/schema";

export { inferCategoryFromRelationshipLabel };

import { decryptFieldValue } from "@/lib/security/field-crypto";
import { fetchTodayIcsEvents, type IcsDayEvent } from "./ics-parser";
import { fetchMacOsCalendarEvents } from "./macos-calendar";
import { getCurrentWeatherSummary, type WeatherSummary } from "./weather";

export type ResolvedContactRow = {
  id: string;
  phone: string;
  name: string;
  nickname: string | null;
  category: "familiar" | "colega" | "amigo" | "cliente_vip" | "cliente" | "outro";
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
  use_macos_calendar?: boolean;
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

export function getNowPartsInTimezone(
  date: Date,
  timezone = "America/Sao_Paulo",
): {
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
 * Determines whether a contact must be routed exclusively to the Personal Secretary
 * (even if the user filled only category or relationship_label while leaving bot_mode as 'comercial').
 */
export function isPersonalContact(
  contact:
    | Pick<ResolvedContactRow, "category" | "bot_mode" | "relationship_label">
    | null
    | undefined,
): boolean {
  if (!contact || contact.bot_mode === "silencioso") return false;
  if (contact.bot_mode === "pessoal" || contact.bot_mode === "avisar_dono") return true;
  if (
    contact.category === "familiar" ||
    contact.category === "amigo" ||
    contact.category === "colega"
  ) {
    return true;
  }
  return inferCategoryFromRelationshipLabel(contact.relationship_label) !== null;
}

/**
 * Resolves a contact by exact normalized phone number or by last 8 digits
 * (prioritizing classified personal contacts over unclassified duplicates,
 * guarding against cross-DDD collisions, and falling back to unique exact
 * multi-word WhatsApp profile name matches when a relative writes from an alternate chip).
 */
export async function resolveContactByPhone(
  pool: pg.Pool,
  organizationId: string,
  contactPhone: string,
  fallbackPhoneOrJid?: string | null,
  senderName?: string | null,
): Promise<ResolvedContactRow | null> {
  const candidates: string[] = [];
  for (const raw of [contactPhone, fallbackPhoneOrJid]) {
    if (!raw) continue;
    const base = raw.split("@")[0]?.split(":")[0] || raw;
    const normalized = normalizeBrazilianPhone(base);
    if (normalized.length >= 8 && !candidates.includes(normalized)) {
      candidates.push(normalized);
    }
    const digitsOnly = base.replace(/\D/g, "");
    if (digitsOnly.length >= 8 && !candidates.includes(digitsOnly)) {
      candidates.push(digitsOnly);
    }
  }
  if (candidates.length === 0) return null;

  const last8List = Array.from(new Set(candidates.map((c) => c.slice(-8))));
  const primary = candidates[0]!;
  const incomingDdd =
    candidates.map((c) => extractBrazilianDdd(c)).find((d): d is string => d !== null) ?? null;

  const res = await pool.query(
    `SELECT id, phone, name, nickname, category, relationship_label, bot_mode, birthday::text AS birthday, personal_notes
     FROM public.contacts
     WHERE organization_id = $1
       AND (phone = ANY($2::text[]) OR phone_last8 = ANY($3::text[]))
     ORDER BY
       (
         category IN ('familiar', 'amigo', 'colega')
         OR bot_mode IN ('pessoal', 'avisar_dono', 'silencioso')
         OR NULLIF(TRIM(COALESCE(relationship_label, '')), '') IS NOT NULL
       ) DESC,
       (phone = $4) DESC,
       (phone = ANY($2::text[])) DESC,
       updated_at DESC
     LIMIT 10`,
    [organizationId, candidates, last8List, primary],
  );

  const phoneCandidates = ((res.rows ?? []) as ResolvedContactRow[]).filter((row) => {
    if (candidates.includes(row.phone)) return true;
    if (!incomingDdd) return true;
    const rowDdd = extractBrazilianDdd(normalizeBrazilianPhone(row.phone));
    return !rowDdd || rowDdd === incomingDdd;
  });

  const bestByPhone = phoneCandidates[0] ?? null;
  if (bestByPhone && (isPersonalContact(bestByPhone) || bestByPhone.bot_mode === "silencioso")) {
    return bestByPhone;
  }

  // Safe multi-word WhatsApp profile name fallback for personal/silenced contacts calling from an alternate number/SIM
  const cleanSender = normalizeContactNameForMatch(senderName ?? "");
  const senderWords = cleanSender.split(" ").filter(Boolean);
  if (senderWords.length >= 2 && cleanSender.length >= 6) {
    const personalRes = await pool.query(
      `SELECT id, phone, name, nickname, category, relationship_label, bot_mode, birthday::text AS birthday, personal_notes
       FROM public.contacts
       WHERE organization_id = $1
         AND (
           category IN ('familiar', 'amigo', 'colega')
           OR bot_mode IN ('pessoal', 'avisar_dono')
           OR NULLIF(TRIM(COALESCE(relationship_label, '')), '') IS NOT NULL
         )
       ORDER BY updated_at DESC`,
      [organizationId],
    );

    const exactNameMatches = ((personalRes.rows ?? []) as ResolvedContactRow[]).filter(
      (row) => normalizeContactNameForMatch(row.name) === cleanSender,
    );
    if (exactNameMatches.length === 1) {
      return exactNameMatches[0] ?? bestByPhone;
    }
    if (exactNameMatches.length > 1) {
      const distinctLabels = new Set(
        exactNameMatches.map(
          (r) => `${r.category}:${(r.relationship_label || "").trim().toLowerCase()}`,
        ),
      );
      if (distinctLabels.size === 1) {
        return exactNameMatches[0] ?? bestByPhone;
      }
    }
  }

  return bestByPhone;
}

/**
 * Pure privacy-filtered builder combining quick status, local appointments, and optional .ics events.
 * Strictly enforces:
 * - `familiar`: current status, sanitized commitment title/category (never client PII), next free time, upcoming sanitized items.
 * - `amigo` / `colega`: ONLY current busy/free status and next free time (never commitment titles or categories).
 */
export function buildOwnerScheduleSnapshot(params: {
  audience: "familiar" | "amigo" | "colega";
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
    quickStatus !== "automatico" && (!quickUntil || Date.parse(quickUntil) > nowDate.getTime());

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
        ? getNowPartsInTimezone(
            new Date(quickUntil),
            params.settings?.timezone || "America/Sao_Paulo",
          ).timeHm
        : activeBlock
          ? minutesToHm(activeBlock.endMin)
          : null;

    if (params.audience === "amigo" || params.audience === "colega") {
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

  if (params.audience === "amigo" || params.audience === "colega") {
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

export type RelationshipBehaviorProfile =
  | "mae"
  | "esposa"
  | "filho"
  | "irmao"
  | "colega"
  | "familiar"
  | "amigo";

function normalizeRelationText(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();
}

export function resolveRelationshipBehavior(
  contact: ResolvedContactRow,
  ownerName: string,
): {
  profile: RelationshipBehaviorProfile;
  label: string;
  guidelines: string[];
} {
  const hint = normalizeRelationText(
    `${contact.relationship_label ?? ""} ${contact.nickname ?? ""}`,
  );

  if (contact.category === "familiar" || contact.category === "outro") {
    if (/\b(mae|mamae|mainha)\b/.test(hint)) {
      return {
        profile: "mae",
        label: "Mãe",
        guidelines: [
          `Trate a mãe de ${ownerName} com carinho especial, paciência, respeito e acolhimento tranquilizador.`,
          `Informe com clareza se ${ownerName} está disponível ou quando fica livre usando a agenda sanitizada acima, pergunte como ela está e anote qualquer recado com \`salvar-registro\`.`,
          `Se ela demonstrar urgência, preocupação ou pedir para falar com o filho, acione \`solicitar-humano\` imediatamente avisando que é a mãe dele.`,
        ],
      };
    }
    if (/\b(esposa|mulher|companheira|amor)\b/.test(hint)) {
      return {
        profile: "esposa",
        label: "Esposa",
        guidelines: [
          `Prioridade máxima: trate a esposa de ${ownerName} com proximidade, cuidado, clareza e transparência sobre os horários do dia listados acima.`,
          `Nunca trate como cliente externa nem faça formalidades comerciais; ajude com recados, combinados da casa/família e anote com \`salvar-registro\`.`,
          `Em qualquer urgência, assunto importante ou pedido para falar com ${ownerName}, acione \`solicitar-humano\` na hora.`,
        ],
      };
    }
    if (/\b(filho|filha|filhos|filhinho|filhinha)\b/.test(hint)) {
      return {
        profile: "filho",
        label: "Filho(a)",
        guidelines: [
          `Trate o(a) filho(a) de ${ownerName} de forma leve, carinhosa, acolhedora e objetiva.`,
          `Diga de maneira simples se ${ownerName} está ocupado ou que horas fica livre hoje, ajude a anotar o recado com \`salvar-registro\` e acione \`solicitar-humano\` se precisar falar com urgência.`,
        ],
      };
    }
    if (/\b(irmao|irma|irmaos|mano|mana)\b/.test(hint)) {
      return {
        profile: "irmao",
        label: "Irmão(ã)",
        guidelines: [
          `Converse com o(a) irmão(ã) de ${ownerName} em tom descontraído, próximo, amigável e direto, sem formalidades comerciais.`,
          `Informe quando ${ownerName} fica livre e registre qualquer recado importante com \`salvar-registro\`.`,
        ],
      };
    }
  }

  if (contact.category === "colega" || /\b(colega|parceir|trabalho|facul|prof)\b/.test(hint)) {
    return {
      profile: "colega",
      label: "Colega",
      guidelines: [
        `Trate como colega de ${ownerName}: tom cordial, respeitoso, horizontal e natural (de colega para colega, nunca como atendente tentando vender pacote).`,
        `Respeite a privacidade de colega: compartilhe apenas se ${ownerName} está livre ou ocupado e a partir de que horas libera, sem detalhar compromissos familiares ou de clientes.`,
        `Se o colega deixar assunto técnico, acadêmico ou de projeto para ${ownerName} retornar, registre com \`salvar-registro\` (tipo 'anotacao') e avise que ele verá assim que possível.`,
      ],
    };
  }

  if (contact.category === "familiar") {
    return {
      profile: "familiar",
      label: contact.relationship_label?.trim() || "Familiar",
      guidelines: [
        `Trate como familiar de ${ownerName}: tom afetuoso, respeitoso e acolhedor.`,
        `Use a agenda sanitizada acima para informar disponibilidade sem expor dados confidenciais de clientes.`,
      ],
    };
  }

  return {
    profile: "amigo",
    label: contact.relationship_label?.trim() || "Amigo(a)",
    guidelines: [
      `Trate como amigo(a) de ${ownerName}: tom leve, informal e simpático, sem linguagem comercial.`,
      `Compartilhe apenas se ${ownerName} está livre ou ocupado e quando libera.`,
    ],
  };
}

export type PersonalTeamColleague = {
  slug: string;
  nome: string;
  papel: string;
  quando_acionar: string | null;
};

export function buildPersonalModePrompt(params: {
  assistantName: string;
  ownerName: string;
  contact: ResolvedContactRow;
  schedule: ScheduleSnapshot;
  weather: WeatherSummary | null;
  nowInfo: { dateIso: string; timeHm: string; weekdayPt: string; monthDayMmDd: string };
  teamColleagues?: readonly PersonalTeamColleague[];
}): string {
  const displayTarget = params.contact.nickname || params.contact.name;
  const rel = params.contact.relationship_label
    ? `${params.contact.category} (${params.contact.relationship_label})`
    : params.contact.category;
  const behavior = resolveRelationshipBehavior(params.contact, params.ownerName);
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
    `Quem está falando com você agora no WhatsApp NÃO é cliente comercial: é *${params.contact.name}*${
      params.contact.nickname ? ` (apelido: *${params.contact.nickname}*)` : ""
    }, seu vínculo com ${params.ownerName} é: *${behavior.label}* (${rel}).`,
    "",
    "=== CONTEXTO DE HOJE ===",
    `- Data e hora atuais: ${params.nowInfo.weekdayPt}, ${params.nowInfo.dateIso}, ${params.nowInfo.timeHm}.`,
    `- ${weatherLine}`,
    isBirthdayToday
      ? `- 🎉 HOJE É ANIVERSÁRIO DE ${displayTarget.toUpperCase()}! Dê os parabéns com muito carinho na conversa!`
      : "",
    params.contact.personal_notes
      ? `- Anotações pessoais sobre ${displayTarget}: ${params.contact.personal_notes}`
      : "",
    "",
    "=== AGENDA E DISPONIBILIDADE DO DONO (RESPEITE ESTAS REGRAS DE PRIVACIDADE) ===",
    `- Status agora: ${params.schedule.status_agora} (${params.schedule.detalhe_status})`,
    `- Livre a partir de: ${params.schedule.livre_a_partir_de ?? "Agora"}`,
    params.schedule.compromisso_atual
      ? `- Compromisso atual: ${params.schedule.compromisso_atual}`
      : "",
    params.schedule.proximos_hoje && params.schedule.proximos_hoje.length > 0
      ? `- Próximos horários de hoje: ${params.schedule.proximos_hoje.map((p) => `${p.horario} (${p.resumo})`).join("; ")}`
      : "",
    "",
    `=== TRATAMENTO ESPECÍFICO (${behavior.label.toUpperCase()}) ===`,
    ...behavior.guidelines.map((g, idx) => `${idx + 1}. ${g}`),
    "",
    "=== COMO VOCÊ DEVE CONVERSAR ===",
    `1. Seja humana, afetuosa, leve e natural como quem conhece ${displayTarget} da vida pessoal de ${params.ownerName}. Use o nome/apelido (${displayTarget}) com simpatia.`,
    `2. Se ${displayTarget} perguntar "você sabe quem eu sou?" ou qual é a relação com ${params.ownerName}, responda com firmeza e carinho dizendo exatamente quem é (${params.contact.name}${params.contact.nickname ? ` / ${params.contact.nickname}` : ""}, ${behavior.label} de ${params.ownerName}) — NUNCA trate como pessoa desconhecida nem peça para se apresentar.`,
    "3. PROIBIDO oferecer serviços comerciais, preços, pacotes ou links de venda por iniciativa própria. Nunca aja como vendedora.",
    "4. Se perguntar se está ocupado, livre ou onde está, responda usando EXATAMENTE os dados de disponibilidade acima, respeitando a privacidade (jamais cite nomes de clientes ou detalhes confidenciais que não estejam acima).",
    "5. NÃO seja uma secretária eletrônica fria só pedindo recado! Além de responder ao que a pessoa perguntou, puxe um papo simpático e breve — por exemplo, comentando naturalmente como está o tempo hoje (se houver clima real acima), o dia da semana, ou algo das anotações pessoais — e pergunte se quer deixar algum recado ou combinar algo com ele.",
    "6. Se a pessoa deixar um recado, pedido ou aviso importante para você repassar, salve com a ferramenta `salvar-registro` (tipo 'anotacao') para ficar guardado no painel.",
    "7. Respostas curtas, naturais de WhatsApp (2 a 4 frases, sem listas formais longas).",
    ...(params.teamColleagues && params.teamColleagues.length > 0
      ? [
          "",
          "=== EQUIPE DE AGENTES ESPECIALISTAS (DISPONÍVEIS 24H) ===",
          ...params.teamColleagues.map(
            (c) => `- ${c.nome} (\`${c.slug}\`): ${c.quando_acionar || c.papel}`,
          ),
          `8. Troca para especialistas da equipe: Os agentes listados acima são assistentes virtuais da equipe disponíveis 24h (NÃO dependem do ${params.ownerName} estar livre). Se ${displayTarget} pedir para falar com algum deles (pelo nome ou área) OU pedir atendimento comercial, orçamento, demonstração, engenharia ou suporte técnico de algum sistema/projeto, NÃO diga que o agente está ocupado nem mande esperar ${params.ownerName} ficar livre — chame IMEDIATAMENTE a ferramenta \`transferir-agente\` com o \`agente_slug\` correspondente e \`telefone_contato\` do contexto para que o especialista assuma e responda agora mesmo.`,
        ]
      : []),
  ].filter(Boolean);

  return lines.join("\n");
}

export async function loadPersonalReplyContext(params: {
  pool: pg.Pool;
  organizationId: string;
  orgName: string;
  assistantName: string;
  contact: ResolvedContactRow;
  teamColleagues?: readonly PersonalTeamColleague[];
}): Promise<{
  systemPrompt: string;
  ownerName: string;
  schedule: ScheduleSnapshot;
  weather: WeatherSummary | null;
}> {
  const settingsRes = await params.pool.query(
    `SELECT owner_display_name, city_name, city_lat, city_lon, timezone, ics_calendar_url,
            use_macos_calendar, quick_status, quick_status_note, quick_status_until
     FROM public.owner_personal_settings
     WHERE organization_id = $1
     LIMIT 1`,
    [params.organizationId],
  );
  const settings = (settingsRes.rows[0] as OwnerPersonalSettingsRow | undefined) ?? null;
  const timezone = settings?.timezone || "America/Sao_Paulo";
  const nowInfo = getNowPartsInTimezone(new Date(), timezone);

  const [aptsRes, icsEvents, macResult, weather] = await Promise.all([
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
      url: decryptFieldValue(settings?.ics_calendar_url, {
        organizationId: params.organizationId,
        field: "ics_calendar_url",
      }),
      targetDateIso: nowInfo.dateIso,
      timezone,
    }),
    settings?.use_macos_calendar
      ? fetchMacOsCalendarEvents({
          startDateIso: nowInfo.dateIso,
          endDateIso: nowInfo.dateIso,
          timezone,
        })
      : Promise.resolve({
          ok: true as const,
          status: "authorized" as const,
          calendarCount: 0,
          calendars: [],
          events: [],
        }),
    getCurrentWeatherSummary({
      lat: settings?.city_lat ?? null,
      lon: settings?.city_lon ?? null,
      cityName: settings?.city_name ?? null,
      timezone,
    }),
  ]);

  const externalEvents: IcsDayEvent[] = [
    ...icsEvents,
    ...macResult.events.map((ev) => ({
      title: ev.title,
      startTime: ev.startTime,
      endTime: ev.endTime,
      allDay: ev.allDay,
      dateIso: ev.dateIso,
      location: ev.location,
    })),
  ];

  const effectiveCategory =
    params.contact.category !== "outro"
      ? params.contact.category
      : (inferCategoryFromRelationshipLabel(params.contact.relationship_label) ?? "amigo");
  const audience =
    effectiveCategory === "familiar"
      ? "familiar"
      : effectiveCategory === "colega"
        ? "colega"
        : "amigo";
  const schedule = buildOwnerScheduleSnapshot({
    audience,
    settings,
    appointments: (aptsRes.rows ?? []) as LocalAppointmentLite[],
    icsEvents: externalEvents,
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
    teamColleagues: params.teamColleagues,
  });

  return { systemPrompt, ownerName, schedule, weather };
}
