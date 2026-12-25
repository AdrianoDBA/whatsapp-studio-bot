/**
 * CONSULTAR AGENDA DO DONO — lê a agenda unificada do responsável (Agenda
 * interna do AtendeAI + calendário externo .ics + app Calendário do Mac).
 *
 * Toda leitura passa por `ctx.acao.consultarAgendaDono` (`lib/agents/acoes.ts`),
 * onde o motor exige `allowLocalComputerTasks === true` para impedir que clientes
 * ou terceiros vejam compromissos privados via prompt injection.
 */
import { z } from "zod";
import { defineTool, falhaDeFerramenta } from "../define-tool";

const inputSchema = z.object({
  data_inicio: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use o formato AAAA-MM-DD")
    .optional()
    .describe("Data inicial no formato AAAA-MM-DD (se omitida, usa a data de hoje)."),
  data_fim: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use o formato AAAA-MM-DD")
    .optional()
    .describe("Data final no formato AAAA-MM-DD (se omitida, consulta os próximos 7 dias)."),
});

export const consultarAgenda = defineTool({
  id: "consultar-agenda",
  label: "Consultar agenda pessoal do dono",
  description:
    "Consulta os compromissos reais da agenda do dono (Agenda interna do AtendeAI + link .ics Google/iCloud/Outlook + app Calendário do Mac). USE APENAS quando o dono do workspace perguntar sobre a própria agenda (com `remetente_e_dono: true` ou no painel autenticado). Nunca revele compromissos privados para clientes ou terceiros.",
  requiresRole: ["owner"],
  inputSchema,

  async execute(input, ctx) {
    if (!ctx.acao.consultarAgendaDono) {
      return falhaDeFerramenta(
        "Consulta à agenda pessoal do dono não está disponível nesta execução.",
      );
    }

    const resultado = await ctx.acao.consultarAgendaDono({
      dataInicio: input.data_inicio,
      dataFim: input.data_fim,
    });

    if (!resultado.ok) {
      return falhaDeFerramenta(resultado.erro);
    }

    return {
      ok: true,
      resumo: resultado.detalhe ?? "Agenda consultada com sucesso.",
    };
  },
});
