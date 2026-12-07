/**
 * GERENCIAR ARQUIVOS NO MAC (SANDBOX + LEITURA AUTORIZADA) — lista, lê e grava
 * scripts/notas dentro de `~/AtendeAI-Workspace/`, e permite leitura somente-leitura
 * de `Downloads`, `Documents` ou pasta do projeto quando a janela está no Nível 2+.
 */
import { z } from "zod";
import { defineTool, falhaDeFerramenta } from "../define-tool";

const inputSchema = z.object({
  action: z
    .enum(["list", "read", "write"])
    .describe(
      "'list' para listar pasta, 'read' para ler arquivo (até 512 KB), 'write' para criar/editar arquivo em ~/AtendeAI-Workspace/.",
    ),
  area: z
    .enum(["workspace", "downloads", "documents", "project"])
    .default("workspace")
    .describe(
      "Pasta base: 'workspace' (~/AtendeAI-Workspace, leitura/escrita), ou 'downloads', 'documents', 'project' (somente leitura).",
    ),
  relativePath: z
    .string()
    .max(240)
    .optional()
    .describe(
      "Caminho relativo dentro da pasta escolhida (ex: 'scripts/meu_script.py' ou 'notas/resumo.md').",
    ),
  content: z
    .string()
    .max(120_000)
    .optional()
    .describe("Conteúdo completo do arquivo (obrigatório quando action='write')."),
});

export const gerenciarArquivosSandbox = defineTool({
  id: "gerenciar-arquivos-sandbox",
  label: "Ler/escrever arquivos no Mac",
  description:
    "Lista ou lê arquivos em ~/AtendeAI-Workspace, Downloads, Documents ou projeto, e cria/edita scripts/arquivos na sandbox ~/AtendeAI-Workspace (requer Nível 2+ para escrita ou pastas externas).",
  requiresRole: ["owner"],
  age: true,
  inputSchema,

  async execute(input, ctx) {
    if (!ctx.acao.arquivoSandbox) {
      return falhaDeFerramenta(
        "Gerenciador de arquivos do Mac não está disponível nesta execução.",
      );
    }

    const resultado = await ctx.acao.arquivoSandbox({
      action: input.action,
      area: input.area,
      relativePath: input.relativePath,
      content: input.content,
    });

    if (!resultado.ok) {
      return falhaDeFerramenta(resultado.erro);
    }

    if (resultado.simulado) {
      return {
        ensaio: true,
        aviso:
          "Isto foi um ENSAIO: nenhum arquivo foi lido ou gravado de verdade no Mac. Diga isso claramente na sua resposta.",
        oQueEuFaria: resultado.oQueEuFaria,
      };
    }

    return {
      ok: true,
      saida: resultado.detalhe ?? "Operação concluída.",
    };
  },
});
