import type pg from "pg";
import { describe, expect, it } from "vitest";
import {
  extractBrazilianDdd,
  normalizeBrazilianPhone,
  normalizeContactNameForMatch,
  parseGoogleCsvContacts,
  parseVCardContacts,
} from "@/lib/contacts/import-parser";
import { parseIcsEventsForDate, validatePublicHttpsUrl } from "@/lib/personal/ics-parser";
import {
  buildOwnerScheduleSnapshot,
  buildPersonalModePrompt,
  inferCategoryFromRelationshipLabel,
  isPersonalContact,
  type ResolvedContactRow,
  resolveContactByPhone,
  resolveRelationshipBehavior,
} from "@/lib/personal/personal-context";
import { describeWmoWeatherCodePt } from "@/lib/personal/weather";

describe("Agenda de Contatos — Importação & Normalização", () => {
  it("normaliza telefones brasileiros com e sem DDI, além de códigos de operadora (041/012)", () => {
    expect(normalizeBrazilianPhone("(11) 99988-7766")).toBe("5511999887766");
    expect(normalizeBrazilianPhone("+55 11 98888-1111")).toBe("5511988881111");
    expect(normalizeBrazilianPhone("01132321010")).toBe("551132321010");
    expect(normalizeBrazilianPhone("04111999991111")).toBe("5511999991111");
    expect(normalizeBrazilianPhone("0411132000001")).toBe("551132000001");
    expect(extractBrazilianDdd("5511999991111")).toBe("11");
    expect(extractBrazilianDdd("11999991111")).toBe("11");
    expect(normalizeContactNameForMatch("❤️Dona Clara")).toBe("dona clara");
    expect(normalizeContactNameForMatch("Dona Clara🌸")).toBe("dona clara");
  });

  it("interpreta arquivos vCard (.vcf) com múltiplos contatos, aniversário e notas", () => {
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:3.0",
      "FN:Dona Maria (Mãe)",
      "TEL;TYPE=CELL:+55 11 99999-1111",
      "BDAY:1965-05-12",
      "CATEGORIES:Familia",
      "NOTE:Gosta de jardinagem",
      "END:VCARD",
      "BEGIN:VCARD",
      "VERSION:3.0",
      "N:Silva;Carlos;;;",
      "TEL:(11) 98877-2233",
      "END:VCARD",
    ].join("\r\n");

    const parsed = parseVCardContacts(vcf);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({
      phone: "5511999991111",
      name: "Dona Maria (Mãe)",
      birthday: "1965-05-12",
      suggestedCategory: "familiar",
      personalNotes: "Gosta de jardinagem",
    });
    expect(parsed[1]).toMatchObject({
      phone: "5511988772233",
      name: "Carlos Silva",
    });
  });

  it("interpreta CSV exportado do Google Contacts", () => {
    const csv = [
      "Name,Given Name,Group Membership,Phone 1 - Value,Birthday,Notes",
      '"João Amigo",João,"* myContacts ::: Amigos","(11) 97777-3344",1990-12-01,"Colega de faculdade"',
    ].join("\n");

    const parsed = parseGoogleCsvContacts(csv);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      phone: "5511977773344",
      name: "João Amigo",
      birthday: "1990-12-01",
      suggestedCategory: "amigo",
    });
  });
});

describe("Agenda Pessoal, Clima & Regras Estritas de Privacidade", () => {
  it("valida apenas URLs HTTPS públicas para .ics (anti-SSRF)", () => {
    expect(
      validatePublicHttpsUrl("https://calendar.google.com/calendar/ical/abc/basic.ics"),
    ).not.toBeNull();
    expect(validatePublicHttpsUrl("http://calendar.google.com/basic.ics")).toBeNull();
    expect(validatePublicHttpsUrl("https://127.0.0.1/cal.ics")).toBeNull();
    expect(validatePublicHttpsUrl("https://localhost:3000/cal.ics")).toBeNull();
    expect(validatePublicHttpsUrl("https://192.168.1.10/cal.ics")).toBeNull();
  });

  it("extrai eventos de hoje em um feed .ics", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "SUMMARY:Almoço em família",
      "DTSTART:20261201T123000",
      "DTEND:20261201T140000",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "SUMMARY:Reunião semanal",
      "DTSTART:20261124T150000",
      "DTEND:20261124T160000",
      "RRULE:FREQ=WEEKLY",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\n");

    const events = parseIcsEventsForDate(ics, "2026-12-01", "America/Sao_Paulo");
    expect(events).toHaveLength(2);
    expect(events[0]?.title).toBe("Almoço em família");
    expect(events[0]?.startTime).toBe("12:30");
    expect(events[1]?.title).toBe("Reunião semanal");
  });

  it("NUNCA vaza nome/telefone de clientes comerciais para Familiares e oculta títulos para Amigos", () => {
    const commercialAppointments = [
      {
        service_name: "Ensaio Gestante — Cliente Secreto Fulana (+5511999990000)",
        scheduled_time: "14:00:00",
        duration_minutes: 90,
        category: "atendimento",
        status: "confirmed",
      },
      {
        service_name: "Buscar filho na escola",
        scheduled_time: "17:00:00",
        duration_minutes: 30,
        category: "familia",
        status: "confirmed",
      },
    ];

    const famSnapshot = buildOwnerScheduleSnapshot({
      audience: "familiar",
      settings: { quick_status: "automatico" },
      appointments: commercialAppointments,
      icsEvents: [],
      nowTimeHm: "14:30",
      nowDateIso: "2026-12-01",
    });

    const famJson = JSON.stringify(famSnapshot);
    expect(famSnapshot.status_agora).toBe("ocupado");
    expect(famSnapshot.livre_a_partir_de).toBe("15:30");
    expect(famSnapshot.compromisso_atual).toBe("Em atendimento profissional");
    // Must NEVER expose client PII from commercial appointments
    expect(famJson).not.toContain("Fulana");
    expect(famJson).not.toContain("999990000");
    // Personal/family commitments CAN show their friendly title to family
    expect(famJson).toContain("Buscar filho na escola");

    const friendSnapshot = buildOwnerScheduleSnapshot({
      audience: "amigo",
      settings: { quick_status: "automatico" },
      appointments: commercialAppointments,
      icsEvents: [],
      nowTimeHm: "14:30",
      nowDateIso: "2026-12-01",
    });

    const friendJson = JSON.stringify(friendSnapshot);
    expect(friendSnapshot.status_agora).toBe("ocupado");
    expect(friendSnapshot.livre_a_partir_de).toBe("15:30");
    // Friends must NEVER see titles or upcoming event lists
    expect(friendSnapshot.compromisso_atual).toBeUndefined();
    expect(friendSnapshot.proximos_hoje).toBeUndefined();
    expect(friendJson).not.toContain("Fulana");
    expect(friendJson).not.toContain("Buscar filho");
    expect(friendJson).not.toContain("atendimento");
  });

  it("monta prompt pessoal caloroso com clima real, aniversário e bloqueio de vendas", () => {
    const contact: ResolvedContactRow = {
      id: "c1",
      phone: "5511999991111",
      name: "Dona Maria",
      nickname: "Mãe",
      category: "familiar",
      relationship_label: "Mãe",
      bot_mode: "pessoal",
      birthday: "1965-12-01",
      personal_notes: "Ama falar das plantas",
    };

    const prompt = buildPersonalModePrompt({
      assistantName: "Sofia",
      ownerName: "Carlos",
      contact,
      schedule: {
        status_agora: "ocupado",
        detalhe_status: "Em atendimento profissional (até 15:30)",
        compromisso_atual: "Em atendimento profissional",
        livre_a_partir_de: "15:30",
      },
      weather: {
        city: "São Paulo, SP",
        temperatureC: 27,
        apparentTemperatureC: 28,
        conditionPt: describeWmoWeatherCodePt(2),
        tempMinC: 19,
        tempMaxC: 30,
        precipitationProbability: 20,
      },
      nowInfo: {
        dateIso: "2026-12-01",
        timeHm: "14:20",
        weekdayPt: "terça-feira",
        monthDayMmDd: "12-01",
      },
    });

    expect(prompt).toContain("Mãe");
    expect(prompt).toContain("Carlos");
    expect(prompt).toContain("PROIBIDO oferecer serviços comerciais");
    expect(prompt).toContain("27°C (parcialmente nublado)");
    expect(prompt).toContain("ANIVERSÁRIO");
    expect(prompt).toContain("Ama falar das plantas");
    expect(prompt).toContain("puxe um papo simpático");
  });

  it("diferencia corretamente Mãe, Esposa, Filho(a), Irmão(ã) e Colega com privacidade", () => {
    const csv = [
      "Name,Given Name,Group Membership,Phone 1 - Value,Notes",
      '"Carlos Trabalho",Carlos,"* myContacts ::: Trabalho","(11) 98888-1234","Colega de trabalho"',
    ].join("\n");
    const parsed = parseGoogleCsvContacts(csv);
    expect(parsed[0]?.suggestedCategory).toBe("colega");

    const colleagueSnapshot = buildOwnerScheduleSnapshot({
      audience: "colega",
      settings: { quick_status: "automatico" },
      appointments: [
        {
          service_name: "Buscar filho na escola",
          scheduled_time: "14:00:00",
          duration_minutes: 60,
          category: "familia",
          status: "confirmed",
        },
      ],
      icsEvents: [],
      nowTimeHm: "14:15",
      nowDateIso: "2026-12-01",
    });
    expect(colleagueSnapshot.status_agora).toBe("ocupado");
    expect(colleagueSnapshot.compromisso_atual).toBeUndefined();
    expect(colleagueSnapshot.proximos_hoje).toBeUndefined();
    expect(JSON.stringify(colleagueSnapshot)).not.toContain("Buscar filho");

    const cases: Array<{
      cat: ResolvedContactRow["category"];
      rel: string;
      expectedProfile: string;
      expectedText: string;
    }> = [
      { cat: "familiar", rel: "Mãe", expectedProfile: "mae", expectedText: "mãe de Carlos" },
      {
        cat: "familiar",
        rel: "Esposa",
        expectedProfile: "esposa",
        expectedText: "Prioridade máxima",
      },
      {
        cat: "familiar",
        rel: "Filho(a)",
        expectedProfile: "filho",
        expectedText: "filho(a) de Carlos",
      },
      {
        cat: "familiar",
        rel: "Irmão(ã)",
        expectedProfile: "irmao",
        expectedText: "irmão(ã) de Carlos",
      },
      {
        cat: "colega",
        rel: "Colega",
        expectedProfile: "colega",
        expectedText: "privacidade de colega",
      },
    ];

    for (const c of cases) {
      const row: ResolvedContactRow = {
        id: "id-1",
        phone: "5511999990001",
        name: "Teste",
        nickname: null,
        category: c.cat,
        relationship_label: c.rel,
        bot_mode: "pessoal",
        birthday: null,
        personal_notes: null,
      };
      const behavior = resolveRelationshipBehavior(row, "Carlos");
      expect(behavior.profile).toBe(c.expectedProfile);

      const prompt = buildPersonalModePrompt({
        assistantName: "Penny",
        ownerName: "Carlos",
        contact: row,
        schedule: {
          status_agora: "livre",
          detalhe_status: "Livre agora",
          livre_a_partir_de: "Agora",
        },
        weather: null,
        nowInfo: {
          dateIso: "2026-12-02",
          timeHm: "14:00",
          weekdayPt: "quarta-feira",
          monthDayMmDd: "12-02",
        },
      });
      expect(prompt).toContain(behavior.label.toUpperCase());
      expect(prompt).toContain(c.expectedText);
      expect(prompt).toContain("PROIBIDO oferecer serviços comerciais");
    }

    const promptWithTeam = buildPersonalModePrompt({
      assistantName: "Clara",
      ownerName: "Carlos",
      contact: {
        id: "c-team",
        phone: "551199990011",
        name: "Bruno Silva",
        nickname: null,
        category: "familiar",
        relationship_label: "Irmão(ã)",
        bot_mode: "pessoal",
        birthday: null,
        personal_notes: null,
      },
      schedule: {
        status_agora: "ocupado",
        detalhe_status: "Ocupado até 15:00",
        livre_a_partir_de: "15:00",
      },
      weather: null,
      nowInfo: {
        dateIso: "2026-12-02",
        timeHm: "14:00",
        weekdayPt: "quarta-feira",
        monthDayMmDd: "12-02",
      },
      teamColleagues: [
        {
          slug: "vendas-saas",
          nome: "Marcos",
          papel: "especialista",
          quando_acionar: "Vendas e orçamentos de SaaS",
        },
      ],
    });
    expect(promptWithTeam).toContain("PROIBIDO oferecer serviços comerciais");
    expect(promptWithTeam).toContain("EQUIPE DE AGENTES ESPECIALISTAS (DISPONÍVEIS 24H)");
    expect(promptWithTeam).toContain("`vendas-saas`");
    expect(promptWithTeam).toContain("`transferir-agente`");
  });

  it("classifica e resolve contatos pessoais mesmo com bot_mode comercial, categoria outro ou duplicata não classificada", async () => {
    expect(inferCategoryFromRelationshipLabel("Esposa")).toBe("familiar");
    expect(inferCategoryFromRelationshipLabel("Mãe")).toBe("familiar");
    expect(inferCategoryFromRelationshipLabel("Colega de faculdade")).toBe("colega");
    expect(inferCategoryFromRelationshipLabel("Amigo do futebol")).toBe("amigo");

    expect(
      isPersonalContact({
        category: "familiar",
        bot_mode: "comercial",
        relationship_label: null,
      }),
    ).toBe(true);
    expect(
      isPersonalContact({
        category: "outro",
        bot_mode: "comercial",
        relationship_label: "Esposa",
      }),
    ).toBe(true);
    expect(
      isPersonalContact({
        category: "familiar",
        bot_mode: "silencioso",
        relationship_label: "Mãe",
      }),
    ).toBe(false);

    // Mock pg Pool: first query returns an unclassified phone match, second returns classified contacts for name fallback
    const momClassified: ResolvedContactRow = {
      id: "mom-id",
      phone: "551199990001",
      name: "❤️Dona Clara",
      nickname: "Mami",
      category: "familiar",
      relationship_label: "Mãe",
      bot_mode: "avisar_dono",
      birthday: null,
      personal_notes: null,
    };

    const queriesCalled: string[] = [];
    const mockPool = {
      query: async (sql: string) => {
        queriesCalled.push(sql);
        if (queriesCalled.length === 1) {
          // Simulates SQL result with an unclassified "outro/comercial" contact matching phone_last8 first
          return {
            rows: [
              {
                id: "other-31",
                phone: "5531999691612",
                name: "Outro DDD",
                nickname: null,
                category: "familiar",
                relationship_label: "Irmão(ã)",
                bot_mode: "pessoal",
                birthday: null,
                personal_notes: null,
              },
              {
                id: "dup-id",
                phone: "5511999990002",
                name: "Contato Duplicado",
                nickname: null,
                category: "outro",
                relationship_label: null,
                bot_mode: "comercial",
                birthday: null,
                personal_notes: null,
              },
            ],
          };
        }
        return { rows: [momClassified] };
      },
    } as unknown as pg.Pool;

    // Cross-DDD row (31) is rejected for incoming DDD 11, and profile name "Dona Clara🌸" resolves to momClassified
    const resolved = await resolveContactByPhone(
      mockPool,
      "org-1",
      "551199990002",
      null,
      "Dona Clara🌸",
    );
    expect(resolved?.id).toBe("mom-id");
    expect(resolved?.relationship_label).toBe("Mãe");
  });
});
