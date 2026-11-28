import { z } from "zod";
import { defineTool, falhaDeFerramenta } from "../define-tool";

const inputSchema = z.object({
  data: z
    .string()
    .optional()
    .describe(
      "Data opcional no formato AAAA-MM-DD para consultar horários livres. Se omitida, consulta hoje e os próximos dias úteis.",
    ),
});

function formatDateYMD(d: Date): string {
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
  return parts;
}

function getDayOfWeekBrazil(ymd: string): number {
  const [y, m, d] = ymd.split("-").map(Number);
  const utc = new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1, 12, 0, 0));
  return utc.getUTCDay();
}

function toMinutes(timeStr: string): number {
  const [hh, mm] = timeStr.split(":").map(Number);
  return (hh || 0) * 60 + (mm || 0);
}

function fromMinutes(mins: number): string {
  const h = Math.floor(mins / 60)
    .toString()
    .padStart(2, "0");
  const m = (mins % 60).toString().padStart(2, "0");
  return `${h}:${m}`;
}

export const consultarDisponibilidade = defineTool({
  id: "consultar-disponibilidade",
  label: "Consultar Disponibilidade na Agenda",
  description:
    "Consulta as regras reais de horário de funcionamento e as reservas já existentes do workspace para listar apenas horários realmente livres.",
  inputSchema,
  execute: async (input, ctx) => {
    const baseDateStr =
      input.data && /^\d{4}-\d{2}-\d{2}$/.test(input.data.trim())
        ? input.data.trim()
        : formatDateYMD(new Date());

    const { data: rules, error: rulesErr } = await ctx.db
      .from("availability_rules")
      .select()
      .order("day_of_week", { ascending: true });

    if (rulesErr) {
      return falhaDeFerramenta("Não consegui consultar os horários configurados na agenda agora.");
    }

    const datesToCheck: string[] = [];
    if (input.data && /^\d{4}-\d{2}-\d{2}$/.test(input.data.trim())) {
      datesToCheck.push(baseDateStr);
    } else {
      const [y, m, d] = baseDateStr.split("-").map(Number);
      for (let offset = 0; offset < 4; offset++) {
        const dt = new Date(Date.UTC(y || 2026, (m || 1) - 1, (d || 1) + offset, 12, 0, 0));
        datesToCheck.push(dt.toISOString().slice(0, 10));
      }
    }

    const [{ data: booked, error: bookedErr }, { data: blockedRows }] = await Promise.all([
      ctx.db
        .from("appointments")
        .select()
        .in("scheduled_date", datesToCheck)
        .in("status", ["confirmed", "pending"]),
      ctx.db.from("blocked_dates").select().in("blocked_date", datesToCheck),
    ]);

    if (bookedErr) {
      return falhaDeFerramenta("Não consegui verificar as reservas já marcadas na agenda.");
    }

    const rulesList = rules ?? [];
    const bookedList = booked ?? [];
    const blockedList = blockedRows ?? [];

    const freeSlots: string[] = [];
    for (const dateStr of datesToCheck) {
      const blocked = blockedList.find((b) => b.blocked_date === dateStr);
      if (blocked) {
        continue;
      }

      const dow = getDayOfWeekBrazil(dateStr);
      const dayRule = rulesList.find((r) => r.day_of_week === dow);

      // If workspace configured rules and marked day inactive, skip it
      if (rulesList.length > 0 && (!dayRule || !dayRule.is_active)) {
        continue;
      }

      // If no rules configured at all yet, sensible Mon–Sat default
      if (rulesList.length === 0 && dow === 0) {
        continue;
      }

      const startMins = toMinutes(dayRule?.start_time ?? "09:00");
      const endMins = toMinutes(dayRule?.end_time ?? (dow === 6 ? "13:00" : "18:00"));
      const stepMins = Math.max(15, dayRule?.slot_duration_minutes ?? 60);

      for (let t = startMins; t + stepMins <= endMins; t += stepMins) {
        const hhmm = fromMinutes(t);
        const conflict = bookedList.some(
          (ap) =>
            ap.scheduled_date === dateStr && ap.scheduled_time.slice(0, 5) === hhmm,
        );
        if (!conflict) {
          freeSlots.push(`${dateStr} às ${hhmm}`);
        }
      }
    }

    if (freeSlots.length === 0) {
      const explicitBlock = input.data
        ? blockedList.find((b) => b.blocked_date === baseDateStr)
        : undefined;
      return {
        status: "lotado",
        data_referencia: baseDateStr,
        horarios_livres: [],
        motivo_bloqueio: explicitBlock?.reason ?? null,
        instrucao: explicitBlock
          ? `A data ${baseDateStr} está bloqueada${explicitBlock.reason ? ` (${explicitBlock.reason})` : ""}. Ofereça outra data ao cliente.`
          : "Não há horários livres nessas datas. Pergunte se o cliente gostaria de consultar outra data ou fale com um atendente humano.",
      };
    }

    return {
      status: "disponivel",
      data_referencia: baseDateStr,
      horarios_livres: freeSlots.slice(0, 16),
      instrucao:
        "Apresente até 4 ou 5 dessas opções livres ao cliente e pergunte qual data e horário ele prefere confirmar.",
    };
  },
});
