/**
 * LISTAR CAPACIDADES DO MAC — consulta as receitas cadastradas no banco e os
 * scripts/arquivos disponíveis na sandbox (`~/AtendeAI-Workspace/`) para o agente
 * descobrir o que já existe antes de rodar ou criar um script.
 */
import { z } from "zod";
import { defineTool, falhaDeFerramenta } from "../define-tool";

const inputSchema = z.object({
  incluirSandbox: z
    .boolean()
    .default(true)
    .describe("Se verdadeiro, também lista os arquivos na pasta ~/AtendeAI-Workspace/."),
});

export const listarCapacidadesMac = defineTool({
  id: "listar-capacidades-mac",
  label: "Listar receitas e arquivos do Mac",
  description:
    "Lista todas as receitas de tarefas locais cadastradas para o Mac e os arquivos disponíveis em ~/AtendeAI-Workspace/.",
  requiresRole: ["owner"],
  age: false,
  inputSchema,

  async execute(input, ctx) {
    const { data, error } = await ctx.db
      .from("local_task_recipes")
      .select()
      .order("name", { ascending: true });

    if (error) {
      return falhaDeFerramenta("Não consegui consultar as receitas cadastradas para o Mac.");
    }

    const receitas = (data ?? []).filter((r) => r.is_active);
    let arquivosSandbox: string | null = null;

    if (input.incluirSandbox && ctx.acao.arquivoSandbox) {
      const lista = await ctx.acao.arquivoSandbox({
        action: "list",
        area: "workspace",
      });
      if (lista.ok && !lista.simulado) {
        arquivosSandbox = lista.detalhe ?? null;
      }
    }

    return {
      receitasAtivas: receitas.map((r) => ({
        slug: r.slug,
        nome: r.name,
        categoria: r.category,
        descricao: r.description,
        tipo: r.runner,
      })),
      arquivosSandbox:
        arquivosSandbox ?? "Use `gerenciar-arquivos-sandbox` se precisar explorar pastas.",
    };
  },
});
