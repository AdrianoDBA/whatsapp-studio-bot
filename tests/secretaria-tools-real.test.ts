import { describe, expect, it, vi } from "vitest";
import type { ToolContext } from "@/lib/agents/tool-context";
import { calcularOrcamento } from "@/lib/agents/tools/calcular-orcamento";
import { consultarDisponibilidade } from "@/lib/agents/tools/consultar-disponibilidade";
import { reservarHorario } from "@/lib/agents/tools/reservar-horario";
import { solicitarHumano } from "@/lib/agents/tools/solicitar-humano";

type RowRecord = Record<string, unknown>;
type QueryResponse = { data: RowRecord[] | RowRecord | null; error: null };

interface MockQueryChain extends PromiseLike<QueryResponse> {
  select: () => MockQueryChain;
  insert: (v: RowRecord) => MockQueryChain;
  update: () => MockQueryChain;
  delete: () => MockQueryChain;
  eq: () => MockQueryChain;
  in: () => MockQueryChain;
  order: () => MockQueryChain;
  limit: () => MockQueryChain;
  single: () => Promise<{ data: RowRecord | null; error: null }>;
}

function createQueryChain(rows: RowRecord[], singleRow?: RowRecord): MockQueryChain {
  const res: QueryResponse = { data: singleRow !== undefined ? singleRow : rows, error: null };
  const chain: MockQueryChain = {
    select: () => chain,
    insert: (v) => {
      const inserted: RowRecord = { id: "new-id-1", ...v };
      return createQueryChain([inserted], inserted);
    },
    update: () => chain,
    delete: () => chain,
    eq: () => chain,
    in: () => chain,
    order: () => chain,
    limit: () => chain,
    single: async () => ({
      data: singleRow !== undefined ? singleRow : (rows[0] ?? null),
      error: null,
    }),
    // biome-ignore lint/suspicious/noThenProperty: imita o PostgREST
    then: (onfulfilled, onrejected) => Promise.resolve(res).then(onfulfilled, onrejected),
  };
  return chain;
}

function mockToolContext(tableData: Record<string, RowRecord[]>): ToolContext {
  return {
    organizationId: "11111111-1111-4111-8111-111111111111",
    organizationSlug: "clinica-demo",
    organizationName: "Clínica Demo",
    userId: "22222222-2222-4222-8222-222222222222",
    role: "owner",
    runId: "33333333-3333-4333-8333-333333333333",
    agentSlug: "atendimento",
    triggerKind: "webhook",
    signal: undefined,
    modo: "real",
    db: {
      organizationId: "11111111-1111-4111-8111-111111111111",
      from: (table: string) => createQueryChain(tableData[table] ?? []),
    } as unknown as ToolContext["db"],
    knowledge: {
      listBases: async () => [],
      search: async () => ({ base: null, hits: [] }),
    },
    acao: {
      email: vi.fn(async () => ({ ok: true as const, simulado: false as const })),
      http: vi.fn(async () => ({ ok: true as const, simulado: false as const })),
      whatsappDono: vi.fn(async () => ({ ok: true as const, simulado: false as const })),
    },
  };
}

describe("Ferramentas Reais da Secretária", () => {
  it("consultarDisponibilidade remove horários já reservados na data", async () => {
    const ctx = mockToolContext({
      availability_rules: [
        {
          day_of_week: 1,
          is_active: true,
          start_time: "09:00:00",
          end_time: "12:00:00",
          slot_duration_minutes: 60,
        },
      ],
      appointments: [
        { scheduled_date: "2026-11-30", scheduled_time: "10:00:00", status: "confirmed" },
      ],
    });

    // 2026-11-30 é segunda-feira (day_of_week = 1)
    const out = (await consultarDisponibilidade.run({ data: "2026-11-30" }, ctx)) as Record<
      string,
      unknown
    >;
    expect(out.status).toBe("disponivel");
    expect(out.horarios_livres).toContain("2026-11-30 às 09:00");
    expect(out.horarios_livres).not.toContain("2026-11-30 às 10:00");
    expect(out.horarios_livres).toContain("2026-11-30 às 11:00");
  });

  it("consultarDisponibilidade ignora datas bloqueadas em blocked_dates", async () => {
    const ctx = mockToolContext({
      availability_rules: [
        {
          day_of_week: 1,
          is_active: true,
          start_time: "09:00:00",
          end_time: "12:00:00",
          slot_duration_minutes: 60,
        },
      ],
      blocked_dates: [{ blocked_date: "2026-11-30", reason: "Feriado Local" }],
      appointments: [],
    });

    const out = (await consultarDisponibilidade.run({ data: "2026-11-30" }, ctx)) as Record<
      string,
      unknown
    >;
    expect(out.status).toBe("lotado");
    expect(out.horarios_livres).toEqual([]);
    expect(out.motivo_bloqueio).toBe("Feriado Local");
  });

  it("reservarHorario impede conflito quando horário já existe", async () => {
    const ctx = mockToolContext({
      appointments: [
        { scheduled_date: "2026-11-30", scheduled_time: "14:00:00", status: "confirmed" },
      ],
    });

    const out = (await reservarHorario.run(
      {
        nome_cliente: "João",
        telefone: "11999998888",
        data: "2026-11-30",
        horario: "14:00",
      },
      ctx,
    )) as Record<string, unknown>;

    expect(out.erro).toContain("já foi reservado");
  });

  it("reservarHorario é idempotente quando o mesmo cliente confirma o próprio horário novamente", async () => {
    const ctx = mockToolContext({
      appointments: [
        {
          id: "apt-1",
          protocol: "AG-MESMO1",
          category: "reuniao",
          client_name: "João Silva",
          client_phone: "5511988887777",
          service_name: "Demonstração",
          scheduled_date: "2026-11-30",
          scheduled_time: "14:00:00",
          status: "confirmed",
        },
      ],
      blocked_dates: [],
    });

    const out = (await reservarHorario.run(
      {
        nome_cliente: "João Silva",
        telefone: "551188887777",
        data: "2026-11-30",
        horario: "14:00",
        servico: "Demonstração",
      },
      ctx,
    )) as Record<string, unknown>;

    expect(out.sucesso).toBe(true);
    expect(out.ja_confirmado).toBe(true);
    expect(out.protocolo).toBe("AG-MESMO1");
  });

  it("calcularOrcamento soma exatamente os centavos dos itens do catálogo", async () => {
    const ctx = mockToolContext({
      service_items: [
        { name: "Ensaio Gestante", price_cents: 45000, is_addon: false, is_active: true },
        { name: "Foto Extra", price_cents: 2500, is_addon: true, is_active: true },
      ],
    });

    const out = (await calcularOrcamento.run(
      { servico_principal: "Gestante", itens_adicionais: ["Foto Extra"] },
      ctx,
    )) as Record<string, unknown>;

    expect(out.status).toBe("calculado");
    expect(out.total_centavos).toBe(47500);
  });

  it("calcularOrcamento lista todo o catálogo quando chamado sem serviço específico ou com 'todos'", async () => {
    const ctx = mockToolContext({
      service_items: [
        {
          name: "LLM Personal (Avaliação)",
          description: "Avaliação sob medida",
          price_cents: 50000,
          duration_minutes: 60,
          is_addon: false,
          is_active: true,
        },
        {
          name: "SaaS (Avaliação)",
          description: null,
          price_cents: 65000,
          duration_minutes: 60,
          is_addon: false,
          is_active: true,
        },
      ],
    });

    const out = (await calcularOrcamento.run({ servico_principal: "todos" }, ctx)) as {
      status: string;
      itens_disponiveis: Array<{ nome: string }>;
    };
    expect(out.status).toBe("catalogo_listado");
    expect(out.itens_disponiveis).toHaveLength(2);
    expect(out.itens_disponiveis[0]?.nome).toBe("LLM Personal (Avaliação)");
  });

  it("reservarHorario aceita reserva mesmo sem telefone explícito no argumento", async () => {
    const ctx = mockToolContext({ appointments: [], blocked_dates: [] });

    const out = (await reservarHorario.run(
      {
        nome_cliente: "Maria Teste",
        data: "2026-11-30",
        horario: "10:00",
        servico: "LLM Personal (Avaliação)",
      },
      ctx,
    )) as Record<string, unknown>;

    expect(out.sucesso).toBe(true);
    expect(out.protocolo).toMatch(/^AG-/);
  });

  it("solicitarHumano pausa contato e chama acao.whatsappDono", async () => {
    const ctx = mockToolContext({ whatsapp_conversations: [] });

    const out = (await solicitarHumano.run(
      {
        motivo: "Cliente pediu desconto especial",
        telefone_cliente: "5511999998888",
        nome_cliente: "Maria",
      },
      ctx,
    )) as Record<string, unknown>;

    expect(out.status).toBe("transferido");
    expect(out.bot_pausado_para_contato).toBe(true);
    expect(ctx.acao.whatsappDono).toHaveBeenCalledTimes(1);
  });
});
