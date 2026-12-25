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
    .describe(
      "Data inicial no formato AAAA-MM-DD (ex.: 2026-01-01 ou 2027-01-01). Se omitida com busca, pesquisa o ano atual e o próximo ano inteiros.",
    ),
  data_fim: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use o formato AAAA-MM-DD")
    .optional()
    .describe(
      "Data final no formato AAAA-MM-DD (suporta períodos de até 2 anos, ex.: 2027-12-31). Se omitida com data_inicio, consulta 30 dias à frente.",
    ),
  busca: z
    .string()
    .trim()
    .max(100)
    .optional()
    .describe(
      "Termo opcional para buscar no título, local, cliente, notas ou categoria (ex.: 'Congresso', 'consulta', 'reunião').",
    ),
  forcar_atualizacao: z
    .boolean()
    .optional()
    .describe("Se true, ignora o cache temporário e relê as fontes externas agora."),
});

export const consultarAgenda = defineTool({
  id: "consultar-agenda",
  label: "Consultar agenda pessoal do dono",
  description:
    "Consulta os compromissos reais da agenda do dono (Agenda interna do AtendeAI + link .ics Google/iCloud/Outlook + Calendário do Mac/iCloud via EventKit). Aceita busca por palavra-chave (`busca`), períodos amplos de até 2 anos (ex.: este ano e ano que vem) e `forcar_atualizacao`. USE APENAS quando o dono do workspace perguntar sobre a própria agenda (com `remetente_e_dono: true` ou no painel autenticado). Sempre leia e repasse com transparência o status/avisos de sincronização retornados — nunca diga que a sincronização externa está concluída se alguma fonte estiver desativada ou sem permissão.",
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
      busca: input.busca,
      forcarAtualizacao: input.forcar_atualizacao,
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
