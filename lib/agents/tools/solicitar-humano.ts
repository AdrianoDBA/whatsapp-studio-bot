import { z } from "zod";
import { defineTool } from "../define-tool";

const inputSchema = z.object({
  motivo: z
    .string()
    .describe("Motivo pelo qual o cliente pediu para falar com um humano ou precisa de suporte especial."),
  telefone_cliente: z.string().optional().describe("Telefone ou WhatsApp do cliente."),
  nome_cliente: z.string().optional().describe("Nome do cliente."),
});

export const solicitarHumano = defineTool({
  id: "solicitar-humano",
  label: "Transferir para Atendimento Humano",
  description:
    "Transfere o atendimento para a equipe humana: pausa automaticamente o bot para este contato específico na Inbox e notifica o responsável no WhatsApp.",
  inputSchema,
  execute: async (input, ctx) => {
    const cleanPhone = input.telefone_cliente?.replace(/\D/g, "") || "";
    const nowIso = new Date().toISOString();

    if (cleanPhone) {
      await ctx.db
        .from("whatsapp_conversations")
        .update({
          bot_paused: true,
          handoff_status: "requested",
          handoff_reason: input.motivo.slice(0, 500),
          handoff_requested_at: nowIso,
        })
        .eq("contact_phone", cleanPhone);
    }

    const clienteLabel = input.nome_cliente
      ? `${input.nome_cliente}${cleanPhone ? ` (${cleanPhone})` : ""}`
      : cleanPhone || "Cliente no WhatsApp";

    let alertaEnviado = false;
    if (ctx.acao.whatsappDono) {
      const aviso = await ctx.acao.whatsappDono({
        tipo: "handoff",
        mensagem: `🔔 *Atendimento Humano Solicitado*\n\nCliente: ${clienteLabel}\nMotivo: ${input.motivo}\n\nO bot foi pausado automaticamente para esse contato. Responda diretamente pelo WhatsApp ou pela tela Conversas do painel.`,
      });
      alertaEnviado = aviso.ok && !aviso.simulado;
    }

    return {
      status: "transferido",
      protocolo_atendimento: `SUP-${Date.now().toString(36).toUpperCase()}`,
      bot_pausado_para_contato: Boolean(cleanPhone),
      responsavel_notificado: alertaEnviado,
      motivo: input.motivo,
      aviso_ao_cliente:
        "Perfeito! Já acionei nossa equipe humana e passei todo o resumo do seu atendimento. Em instantes uma pessoa continuará a conversa com você por aqui!",
    };
  },
});
