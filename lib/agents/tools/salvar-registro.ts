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
  tipo: z
    .enum(RECORD_TYPES)
    .optional()
    .default("anotacao")
    .describe(
      "Tipo do registro: lead, orcamento, ticket (suporte), pedido, ficha (cadastro), cobranca, anotacao ou outro.",
    ),
  titulo: z.string().min(2).max(160).describe("Título curto e claro do registro."),
  nome_contato: z.string().max(120).optional().describe("Nome do cliente ou contato, se houver."),
  telefone_contato: z
    .string()
    .max(40)
    .optional()
    .describe(
      "Telefone ou WhatsApp do contato. Quando estiver no WhatsApp, use `contato_telefone` do contexto.",
    ),
  resumo: z
    .string()
    .max(1000)
    .optional()
    .describe("Resumo do contexto, necessidade do cliente ou observações principais."),
  dados: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .optional()
    .describe(
      "Campos estruturados chave-valor coletados pelo agente (ex: cpf, valor, produto, prioridade, endereco, vencimento).",
    ),
  status: z
    .enum(RECORD_STATUSES)
    .optional()
    .default("aberto")
    .describe("Situação inicial do registro."),
  data_limite: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use o formato AAAA-MM-DD")
    .optional()
    .describe("Data limite ou vencimento opcional (AAAA-MM-DD)."),
  hora_limite: z
    .string()
    .regex(/^\d{2}:\d{2}$/, "Use o formato HH:MM")
    .optional()
    .describe("Horário limite opcional (HH:MM)."),
});

export const salvarRegistro = defineTool({
  id: "salvar-registro",
  label: "Salvar Registro / Ficha",
  description:
    "Salva qualquer informação estruturada coletada pelo agente (lead, orçamento, ticket de suporte, pedido, ficha cadastral, cobrança ou anotação) na central Agenda & Registros do workspace.",
  inputSchema,
  execute: async (input, ctx) => {
    const { data: agentRows } = await ctx.db
      .from("agents")
      .select()
      .eq("slug", ctx.agentSlug)
      .limit(1);
    const agentId = agentRows?.[0]?.id ?? null;

    const rawPhone = input.telefone_contato?.trim() || "";
    const phoneDigits = rawPhone.replace(/\D/g, "") || rawPhone || null;

    let conversationId: string | null = null;
    if (phoneDigits) {
      const { data: convs } = await ctx.db
        .from("whatsapp_conversations")
        .select()
        .eq("contact_phone", phoneDigits)
        .limit(1);
      conversationId = convs?.[0]?.id ?? null;
    }

    const { data: inserted, error } = await ctx.db
      .from("agent_records")
      .insert({
        agent_id: agentId,
        conversation_id: conversationId,
        record_type: input.tipo,
        title: input.titulo.trim(),
        contact_name: input.nome_contato?.trim() || null,
        contact_phone: phoneDigits,
        summary: input.resumo?.trim() || null,
        data: input.dados ?? {},
        status: input.status,
        due_date: input.data_limite ?? null,
        due_time: input.hora_limite ? `${input.hora_limite}:00` : null,
      })
      .select()
      .single();

    if (error || !inserted) {
      return falhaDeFerramenta("Não consegui gravar o registro agora. Tente novamente.");
    }

    return {
      sucesso: true,
      id: inserted.id,
      tipo: inserted.record_type,
      titulo: inserted.title,
      status: inserted.status,
      mensagem: `Registro salvo com sucesso na central (${inserted.record_type}: ${inserted.title}).`,
    };
  },
});
