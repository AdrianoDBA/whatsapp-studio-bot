/**
 * EXECUTAR COMANDO / DIAGNÓSTICO NO MAC — realiza diagnósticos estruturados (Nível 2)
 * ou solicita execução de terminal/Python/apps/Docker controlados com confirmação 2FA (Nível 3).
 *
 * Toda chamada passa por `ctx.acao.comandoMac` (`lib/agents/acoes.ts`), respeitando o
 * nível da janela do WhatsApp, Kill-Switch global e lista de bloqueio absoluto.
 */
import { z } from "zod";
import { defineTool, falhaDeFerramenta } from "../define-tool";

const inputSchema = z.object({
  actionKind: z
    .enum(["diagnostic", "terminal_zsh", "python_inline", "open_app", "docker_action"])
    .describe(
      "'diagnostic' roda diagnósticos seguros Nível 2 na hora. 'terminal_zsh', 'python_inline', 'open_app' e 'docker_action' exigem janela Nível 3 e geram pedido de confirmação 2FA (CONFIRMAR XXXX).",
    ),
  diagnostic: z
    .enum([
      "mac-top-processes",
      "mac-network-ports",
      "mac-battery-disk",
      "docker-stats",
      "docker-logs",
      "git-diff-stat",
      "list-folder",
    ])
    .optional()
    .describe("Qual diagnóstico Nível 2 rodar quando actionKind='diagnostic'."),
  diagnosticArg: z
    .string()
    .max(120)
    .optional()
    .describe(
      "Argumento opcional do diagnóstico Nível 2 (ex: nome do container em 'docker-logs', ou 'downloads'/'documents'/'workspace' em 'list-folder').",
    ),
  command: z
    .string()
    .max(2000)
    .optional()
    .describe(
      "Comando zsh, código Python, nome do aplicativo macOS (ex: 'Docker' ou 'Visual Studio Code') ou subcomando Docker quando actionKind for de Nível 3.",
    ),
  workingDirAlias: z
    .enum(["workspace", "project"])
    .default("workspace")
    .describe(
      "Pasta inicial para comandos Nível 3 ('workspace' = ~/AtendeAI-Workspace, 'project' = pasta do app).",
    ),
});

export const executarComandoMac = defineTool({
  id: "executar-comando-mac",
  label: "Executar comando/diagnóstico no Mac",
  description:
    "Executa diagnósticos ao vivo (Nível 2: top processos, portas TCP, bateria/disco, docker stats/logs, git diff) ou solicita comando controlado no Mac com código 2FA (Nível 3: terminal, Python inline, abrir app, Docker).",
  requiresRole: ["owner"],
  age: true,
  inputSchema,

  async execute(input, ctx) {
    if (!ctx.acao.comandoMac) {
      return falhaDeFerramenta("Executor de comandos no Mac não está disponível nesta execução.");
    }

    const resultado = await ctx.acao.comandoMac({
      actionKind: input.actionKind,
      diagnostic: input.diagnostic,
      diagnosticArg: input.diagnosticArg,
      command: input.command,
      workingDirAlias: input.workingDirAlias,
    });

    if (!resultado.ok) {
      return falhaDeFerramenta(resultado.erro);
    }

    if (resultado.simulado) {
      return {
        ensaio: true,
        aviso:
          "Isto foi um ENSAIO: nenhum comando foi executado de verdade no Mac. Diga isso claramente na sua resposta.",
        oQueEuFaria: resultado.oQueEuFaria,
      };
    }

    const saida = resultado.detalhe ?? "Comando processado.";
    if (saida.includes("CONFIRMAR ")) {
      return {
        aguardandoConfirmacao2FA: true,
        instrucaoAoAgente:
          "O comando Nível 3 NÃO foi executado ainda. Repasse exatamente a mensagem abaixo ao dono para que ele responda com CONFIRMAR XXXX.",
        mensagemParaUsuario: saida,
      };
    }

    return {
      executado: true,
      saida,
    };
  },
});
