import { describe, expect, it, vi } from "vitest";
import type { ToolContext } from "@/lib/agents/tool-context";
import { consultarRegistros } from "@/lib/agents/tools/consultar-registros";
import { reservarHorario } from "@/lib/agents/tools/reservar-horario";
import { salvarRegistro } from "@/lib/agents/tools/salvar-registro";
import { transferirAgente } from "@/lib/agents/tools/transferir-agente";

type RowRecord = Record<string, unknown>;
type QueryResponse = { data: RowRecord[] | RowRecord | null; error: null };

interface MockQueryChain extends PromiseLike<QueryResponse> {
  select: () => MockQueryChain;
  insert: (v: RowRecord) => MockQueryChain;
  update: (v: RowRecord) => MockQueryChain;
  delete: () => MockQueryChain;
  eq: (col: string, val: unknown) => MockQueryChain;
  in: () => MockQueryChain;
  order: () => MockQueryChain;
  limit: (n: number) => MockQueryChain;
  single: () => Promise<{ data: RowRecord | null; error: null }>;
}

function createQueryChain(
  rows: RowRecord[],
  options?: {
    singleRow?: RowRecord;
    onInsert?: (val: RowRecord) => void;
    onUpdate?: (val: RowRecord) => void;
  },
): MockQueryChain {
  const res: QueryResponse = {
    data: options?.singleRow !== undefined ? options.singleRow : rows,
    error: null,
  };
  const chain: MockQueryChain = {
    select: () => chain,
    insert: (v) => {
      options?.onInsert?.(v);
      const inserted: RowRecord = { id: "new-record-1", ...v };
      return createQueryChain([inserted], { singleRow: inserted });
    },
    update: (v) => {
      options?.onUpdate?.(v);
      return chain;
    },
    delete: () => chain,
    eq: (col, val) => {
      if (options?.singleRow !== undefined) return chain;
      const filtered = rows.filter((r) => r?.[col] === val);
      return createQueryChain(filtered, options);
    },
    in: () => chain,
    order: () => chain,
    limit: (n) => createQueryChain(rows.slice(0, n), options),
    single: async () => ({
      data: options?.singleRow !== undefined ? options.singleRow : (rows[0] ?? null),
      error: null,
    }),
    // biome-ignore lint/suspicious/noThenProperty: mimics PostgREST PromiseLike builder
    then: (onfulfilled, onrejected) => Promise.resolve(res).then(onfulfilled, onrejected),
  };
  return chain;
}

function mockToolContext(
  tableData: Record<string, RowRecord[]>,
  hooks?: {
    onInsert?: Record<string, (val: RowRecord) => void>;
    onUpdate?: Record<string, (val: RowRecord) => void>;
  },
): ToolContext {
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
      from: (table: string) =>
        createQueryChain(tableData[table] ?? [], {
          onInsert: hooks?.onInsert?.[table],
          onUpdate: hooks?.onUpdate?.[table],
        }),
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

describe("Ferramentas Universais e Multi-Agente", () => {
  it("salvarRegistro grava informações estruturadas arbitrárias vinculadas ao agente", async () => {
    let insertedRow: RowRecord | null = null;
    const ctx = mockToolContext(
      {
        agents: [{ id: "agent-sec-1", slug: "atendimento", name: "Secretária", status: "active" }],
        whatsapp_conversations: [{ id: "conv-1", contact_phone: "5511999990000" }],
      },
      {
        onInsert: {
          agent_records: (v) => {
            insertedRow = v;
          },
        },
      },
    );

    const out = (await salvarRegistro.run(
      {
        tipo: "ficha",
        titulo: "Cadastro de Paciente - Ana",
        nome_contato: "Ana Silva",
        telefone_contato: "5511999990000",
        resumo: "Preferência por atendimento matinal",
        dados: { cpf: "123.456.789-00", plano: "Particular", retorno: true },
        data_limite: "2026-12-05",
      },
      ctx,
    )) as Record<string, unknown>;

    expect(out.sucesso).toBe(true);
    expect(out.tipo).toBe("ficha");
    expect(insertedRow).toMatchObject({
      agent_id: "agent-sec-1",
      conversation_id: "conv-1",
      record_type: "ficha",
      title: "Cadastro de Paciente - Ana",
      data: { cpf: "123.456.789-00", plano: "Particular", retorno: true },
      due_date: "2026-12-05",
    });
  });

  it("consultarRegistros filtra por tipo e termo livre nos dados extras", async () => {
    const ctx = mockToolContext({
      agent_records: [
        {
          id: "rec-1",
          record_type: "ticket",
          title: "Erro no boleto",
          status: "aberto",
          contact_name: "Carlos",
          contact_phone: "5511888887777",
          summary: "Boleto vencido",
          data: { protocolo_externo: "SUP-991" },
          due_date: null,
          due_time: null,
          created_at: "2026-11-28T10:00:00Z",
        },
        {
          id: "rec-2",
          record_type: "orcamento",
          title: "Pacote Completo",
          status: "aberto",
          contact_name: "Maria",
          contact_phone: "5511777776666",
          summary: "Valor R$ 900",
          data: {},
          due_date: null,
          due_time: null,
          created_at: "2026-11-28T09:00:00Z",
        },
      ],
    });

    const out = (await consultarRegistros.run({ tipo: "ticket", busca: "SUP-991" }, ctx)) as {
      total: number;
      registros: Array<{ id: string }>;
    };
    expect(out.total).toBe(1);
    expect(out.registros[0]?.id).toBe("rec-1");
  });

  it("transferirAgente atualiza active_agent_id quando o agente destino está ativo", async () => {
    const captured: { updatedConv?: RowRecord } = {};
    const ctx = mockToolContext(
      {
        agents: [
          { id: "ag-1", slug: "atendimento", name: "Secretária", status: "active" },
          { id: "ag-2", slug: "comercial", name: "Consultor Comercial", status: "active" },
        ],
        whatsapp_conversations: [
          { id: "conv-1", contact_phone: "5511999998888", contact_name: "Marcos", lead_notes: "" },
        ],
      },
      {
        onUpdate: {
          whatsapp_conversations: (v) => {
            captured.updatedConv = v;
          },
        },
      },
    );

    const out = (await transferirAgente.run(
      {
        agente_slug: "comercial",
        telefone_contato: "5511999998888",
        motivo: "Cliente pediu negociação de pacote empresarial",
        resumo_contexto: "Quer 10 licenças",
      },
      ctx,
    )) as Record<string, unknown>;

    expect(out.sucesso).toBe(true);
    expect(out.agente_slug).toBe("comercial");
    expect(captured.updatedConv?.active_agent_id).toBe("ag-2");
    expect(captured.updatedConv?.lead_notes).toContain("comercial");
  });

  it("transferirAgente retorna erro amigável com slugs disponíveis se destino não existir", async () => {
    const ctx = mockToolContext({
      agents: [
        { id: "ag-1", slug: "atendimento", name: "Secretária", status: "active" },
        { id: "ag-2", slug: "suporte", name: "Suporte Técnico", status: "active" },
      ],
    });

    const out = (await transferirAgente.run(
      {
        agente_slug: "inexistente",
        telefone_contato: "5511999998888",
        motivo: "Teste",
      },
      ctx,
    )) as Record<string, unknown>;

    expect(out.erro).toContain("suporte (Suporte Técnico)");
  });

  it("transferirAgente resolve por nome/typo e por últimos 8 dígitos do telefone", async () => {
    const captured: { updatedConv?: RowRecord } = {};
    const ctx = mockToolContext(
      {
        agents: [
          { id: "ag-1", slug: "atendimento", name: "Clara", status: "active" },
          {
            id: "ag-2",
            slug: "suporte-tecnico",
            name: "Rafael",
            signature_label: "Rafael — Suporte Técnico",
            status: "active",
          },
        ],
        whatsapp_conversations: [
          {
            id: "conv-12",
            instance_id: "inst-1",
            contact_name: "Cliente Demo",
            contact_phone: "551199998888",
            active_agent_id: "ag-1",
            lead_notes: "",
          },
        ],
        whatsapp_instance_agents: [
          { instance_id: "inst-1", agent_id: "ag-1", is_enabled: true },
          { instance_id: "inst-1", agent_id: "ag-2", is_enabled: true },
        ],
        agent_records: [],
      },
      {
        onUpdate: {
          whatsapp_conversations: (v) => {
            captured.updatedConv = v;
          },
        },
      },
    );

    const byName = (await transferirAgente.run(
      {
        agente_slug: "rafaell",
        telefone_contato: "5511999998888",
        motivo: "Cliente pediu suporte técnico",
      },
      ctx,
    )) as Record<string, unknown>;

    expect(byName.sucesso).toBe(true);
    expect(byName.agente_slug).toBe("suporte-tecnico");
    expect(captured.updatedConv?.active_agent_id).toBe("ag-2");
  });

  it("reservarHorario salva categoria, dados_extras e agent_id na agenda universal", async () => {
    let insertedApt: RowRecord | null = null;
    const ctx = mockToolContext(
      {
        agents: [{ id: "ag-sup", slug: "atendimento", name: "Atendimento", status: "active" }],
        appointments: [],
        blocked_dates: [],
      },
      {
        onInsert: {
          appointments: (v) => {
            insertedApt = v;
          },
        },
      },
    );

    const out = (await reservarHorario.run(
      {
        nome_cliente: "Pedro Henrique",
        telefone: "5511988887777",
        data: "2026-12-01",
        horario: "15:00",
        servico: "Avaliação Técnica",
        categoria: "avaliacao",
        dados_extras: { equipamento: "MacBook Pro", urgente: true },
      },
      ctx,
    )) as Record<string, unknown>;

    expect(out.sucesso).toBe(true);
    expect(out.categoria).toBe("avaliacao");
    expect(insertedApt).toMatchObject({
      agent_id: "ag-sup",
      category: "avaliacao",
      metadata: { equipamento: "MacBook Pro", urgente: true },
    });
  });
});
