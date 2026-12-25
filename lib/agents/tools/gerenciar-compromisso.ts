/**
 * GERENCIAR COMPROMISSO DO DONO — cria, remarca, cancela ou conclui um
 * compromisso na agenda interna do AtendeAI a pedido exclusivo do dono.
 *
 * Toda mutação passa por `ctx.acao.gerenciarCompromissoDono` (`lib/agents/acoes.ts`),
 * onde o motor exige `allowLocalComputerTasks === true` para impedir que terceiros
 * alterem a agenda via prompt injection.
 */
import { z } from "zod";
import { defineTool, falhaDeFerramenta } from "../define-tool";

const inputSchema = z.object({
  acao: z
    .enum(["criar", "remarcar", "cancelar", "concluir"])
    .describe("Ação desejada na agenda interna do dono."),
  titulo: z
    .string()
    .max(160)
    .optional()
    .describe(
      "Título ou assunto do compromisso (obrigatório ao criar; útil para localizar ao editar).",
    ),
  protocolo: z
    .string()
    .max(40)
    .optional()
    .describe("Código de protocolo (ex.: AG-XXXX) para localizar exatamente ao remarcar/cancelar."),
  data: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use o formato AAAA-MM-DD")
    .optional()
    .describe(
      "Data do compromisso (AAAA-MM-DD). Ao criar é obrigatória; ao remarcar é a data atual se souber.",
    ),
  horario: z
    .string()
    .regex(/^\d{2}:\d{2}$/, "Use o formato HH:MM")
    .optional()
    .describe(
      "Horário do compromisso (HH:MM). Ao criar é obrigatório; ao remarcar é o horário atual se souber.",
    ),
  nova_data: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use o formato AAAA-MM-DD")
    .optional()
    .describe("Nova data desejada (AAAA-MM-DD) quando `acao = 'remarcar'`."),
  novo_horario: z
    .string()
    .regex(/^\d{2}:\d{2}$/, "Use o formato HH:MM")
    .optional()
    .describe("Novo horário desejado (HH:MM) quando `acao = 'remarcar'`."),
  duracao_minutos: z
    .number()
    .int()
    .min(10)
    .max(720)
    .optional()
    .describe("Duração em minutos ao criar (padrão: 60)."),
  categoria: z
    .enum([
      "atendimento",
      "reuniao",
      "avaliacao",
      "suporte",
      "entrega",
      "cobranca",
      "tarefa",
      "pessoal",
      "familia",
      "outro",
    ])
    .optional()
    .describe("Categoria do compromisso ao criar (padrão: 'pessoal')."),
  observacoes: z.string().max(400).optional().describe("Observações opcionais do compromisso."),
});

export const gerenciarCompromisso = defineTool({
  id: "gerenciar-compromisso",
  label: "Gerenciar compromisso do dono",
  description:
    "Cria, remarca, cancela ou conclui um compromisso na agenda interna do AtendeAI. USE APENAS quando o dono pedir explicitamente (com `remetente_e_dono: true` ou no painel autenticado). Ao remarcar, os lembretes automáticos são rearmados para o novo horário.",
  requiresRole: ["owner"],
  age: true,
  inputSchema,

  async execute(input, ctx) {
    if (!ctx.acao.gerenciarCompromissoDono) {
      return falhaDeFerramenta(
        "Gerenciamento de compromissos do dono não está disponível nesta execução.",
      );
    }

    const resultado = await ctx.acao.gerenciarCompromissoDono({
      acao: input.acao,
      titulo: input.titulo,
      protocolo: input.protocolo,
      data: input.data,
      horario: input.horario,
      novaData: input.nova_data,
      novoHorario: input.novo_horario,
      duracaoMinutos: input.duracao_minutos,
      categoria: input.categoria,
      observacoes: input.observacoes,
    });

    if (!resultado.ok) {
      return falhaDeFerramenta(resultado.erro);
    }

    if (resultado.simulado) {
      return {
        ensaio: true,
        aviso:
          "Isto foi um ENSAIO: nenhuma alteração foi feita na agenda. Diga claramente que foi apenas uma simulação.",
        oQueEuFaria: resultado.oQueEuFaria,
      };
    }

    return {
      sucesso: true,
      detalhe: resultado.detalhe ?? "Agenda atualizada com sucesso.",
    };
  },
});
