/**
 * EXECUTAR TAREFA NO COMPUTADOR (MAC) — dispara uma receita pré-aprovada em allowlist
 * (diagnóstico do Mac, Docker, ETL Python, ingestão RAG, backup ou IoT LAN) dentro da sandbox.
 *
 * Toda execução passa obrigatoriamente por `ctx.acao.tarefaLocal` (`lib/agents/acoes.ts`),
 * que exige autorização explícita de dono/automação e respeita o modo ensaio.
 */
import { z } from "zod";
import { defineTool, falhaDeFerramenta } from "../define-tool";

const inputSchema = z.object({
  receitaSlug: z
    .string()
    .min(2)
    .max(48)
    .describe(
      "Slug da receita cadastrada em Computador (Mac), ex: 'mac-health-check', 'docker-status', 'sync-inbox-pdfs', 'backup-postgres-local', 'git-workspace-status', 'iot-local-http-probe' ou um script Python customizado.",
    ),
  parametros: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .optional()
    .describe("Parâmetros opcionais chave/valor aceitos pela receita ou script."),
  enviarParaCanal: z
    .string()
    .max(64)
    .optional()
    .describe(
      "Código opcional de uma janela do WhatsApp (ex: 'MAC-OPS') para despachar automaticamente o resultado após concluir.",
    ),
});

export const executarTarefaComputador = defineTool({
  id: "executar-tarefa-computador",
  label: "Executar tarefa no computador (Mac)",
  description:
    "Executa uma receita ou script Python/Node autorizado no computador Mac local (apenas para o dono do workspace ou automações internas).",
  requiresRole: ["owner"],
  age: true,
  inputSchema,

  async execute(input, ctx) {
    if (!ctx.acao.tarefaLocal) {
      return falhaDeFerramenta(
        "Executor de tarefas no computador não está disponível nesta execução.",
      );
    }

    const resultado = await ctx.acao.tarefaLocal({
      receitaSlug: input.receitaSlug,
      parametros: input.parametros,
      enviarParaCanal: input.enviarParaCanal,
      agentName: ctx.agentSlug,
    });

    if (!resultado.ok) {
      return falhaDeFerramenta(resultado.erro);
    }

    if (resultado.simulado) {
      return {
        ensaio: true,
        aviso:
          "Isto foi um ENSAIO: nenhuma tarefa foi executada de verdade no Mac. Diga isso claramente na sua resposta.",
        oQueEuFaria: resultado.oQueEuFaria,
      };
    }

    return {
      executado: true,
      receitaSlug: input.receitaSlug,
      saida: resultado.detalhe ?? "Tarefa concluída com sucesso.",
    };
  },
});
