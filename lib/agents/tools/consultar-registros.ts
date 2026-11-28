import { z } from "zod";
import { defineTool, falhaDeFerramenta } from "../define-tool";

const RECORD_TYPES = [
  "lead",
  "orcamento",
  "ticket",
  "pedido",
  "ficha",
  "cobranca",
  "anotacao",
  "outro",
] as const;

const RECORD_STATUSES = ["aberto", "em_andamento", "concluido", "arquivado"] as const;

const inputSchema = z.object({
  telefone_contato: z
    .string()
    .optional()
    .describe("Filtra registros pelo telefone/WhatsApp do cliente."),
  tipo: z.enum(RECORD_TYPES).optional().describe("Filtra pelo tipo de registro."),
  status: z.enum(RECORD_STATUSES).optional().describe("Filtra pela situação atual."),
  busca: z
    .string()
    .max(100)
    .optional()
    .describe("Termo de busca livre no título, nome, resumo ou campos extras."),
  limite: z
    .number()
    .int()
    .min(1)
    .max(20)
    .optional()
    .default(10)
    .describe("Quantidade máxima de registros retornados (padrão 10)."),
});

export const consultarRegistros = defineTool({
  id: "consultar-registros",
  label: "Consultar Registros e Fichas",
  description:
    "Consulta fichas, leads, orçamentos, tickets, pedidos, cobranças ou anotações salvas anteriormente por qualquer agente do workspace.",
  inputSchema,
  execute: async (input, ctx) => {
    const { data: rows, error } = await ctx.db
      .from("agent_records")
      .select()
      .order("created_at", { ascending: false })
      .limit(50);

    if (error) {
      return falhaDeFerramenta("Não consegui consultar os registros salvos no workspace.");
    }

    const phoneFilter = input.telefone_contato?.replace(/\D/g, "") || "";
    const term = input.busca?.trim().toLowerCase() || "";

    const filtered = (rows ?? [])
      .filter((row) => {
        if (input.tipo && row.record_type !== input.tipo) return false;
        if (input.status && row.status !== input.status) return false;
        if (phoneFilter) {
          const rowPhone = (row.contact_phone || "").replace(/\D/g, "");
          if (!rowPhone.includes(phoneFilter)) return false;
        }
        if (term) {
          const haystack = [
            row.title,
            row.contact_name,
            row.contact_phone,
            row.summary,
            JSON.stringify(row.data ?? {}),
          ]
            .filter(Boolean)
            .join(" ")
            .toLowerCase();
          if (!haystack.includes(term)) return false;
        }
        return true;
      })
      .slice(0, input.limite);

    return {
      total: filtered.length,
      registros: filtered.map((r) => ({
        id: r.id,
        tipo: r.record_type,
        titulo: r.title,
        status: r.status,
        nome_contato: r.contact_name,
        telefone_contato: r.contact_phone,
        resumo: r.summary ? r.summary.slice(0, 280) : null,
        dados: r.data,
        data_limite: r.due_date,
        hora_limite: r.due_time ? r.due_time.slice(0, 5) : null,
        criado_em: r.created_at,
      })),
    };
  },
});
