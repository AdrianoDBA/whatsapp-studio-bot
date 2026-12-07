/**
 * ENVIAR EM JANELA DO WHATSAPP — despacha mensagens para um canal/grupo dedicado
 * identificado por código (ex.: MAC-OPS, DADOS-ETL, IA-LAB) ou pelo ID/slug do agente.
 *
 * Toda ação passa obrigatoriamente por `ctx.acao.canalWhatsApp` (`lib/agents/acoes.ts`).
 */
import { z } from "zod";
import { defineTool, falhaDeFerramenta } from "../define-tool";

const inputSchema = z.object({
  canal: z
    .string()
    .min(1)
    .max(80)
    .describe(
      "Código da janela/canal cadastrado (ex: 'MAC-OPS', 'DADOS-ETL', 'IA-LAB', 'IOT-LAB', 'ROTINAS') ou ID/slug do agente dono da janela.",
    ),
  mensagem: z
    .string()
    .min(1)
    .max(3500)
    .describe("Texto da mensagem ou relatório para enviar nessa janela do WhatsApp."),
  prioridade: z
    .enum(["info", "alerta", "critico"])
    .default("info")
    .describe("Nível do aviso: info (normal), alerta (atenção) ou critico (urgente)."),
});

export const enviarCanalWhatsapp = defineTool({
  id: "enviar-canal-whatsapp",
  label: "Enviar em janela do WhatsApp",
  description:
    "Envia um relatório, alerta ou resultado para uma janela/grupo específico no WhatsApp identificado pelo código do canal (ex: MAC-OPS, DADOS-ETL, IA-LAB) ou ID do agente.",
  requiresRole: ["owner", "admin"],
  age: true,
  inputSchema,

  async execute(input, ctx) {
    if (!ctx.acao.canalWhatsApp) {
      return falhaDeFerramenta(
        "Envio para janelas do WhatsApp não está disponível nesta execução.",
      );
    }

    const resultado = await ctx.acao.canalWhatsApp({
      canal: input.canal,
      mensagem: input.mensagem,
      prioridade: input.prioridade,
      agentName: ctx.agentSlug,
    });

    if (!resultado.ok) {
      return falhaDeFerramenta(resultado.erro);
    }

    if (resultado.simulado) {
      return {
        ensaio: true,
        aviso:
          "Isto foi um ENSAIO: nenhuma mensagem foi enviada para o WhatsApp. Diga claramente que foi apenas uma simulação.",
        oQueEuFaria: resultado.oQueEuFaria,
      };
    }

    return {
      enviado: true,
      canal: input.canal,
      detalhe: resultado.detalhe ?? "Mensagem entregue na janela.",
    };
  },
});
