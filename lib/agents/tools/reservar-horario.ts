import { z } from "zod";
import { defineTool, falhaDeFerramenta } from "../define-tool";

const inputSchema = z.object({
  nome_cliente: z.string().min(2).describe("Nome completo do cliente (ou primeiro nome informado)."),
  telefone: z
    .string()
    .optional()
    .describe(
      "Telefone ou WhatsApp do cliente. Quando estiver no WhatsApp, use o `contato_telefone` recebido no contexto.",
    ),
  data: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use o formato AAAA-MM-DD").describe("Data da reserva no formato AAAA-MM-DD (ex: 2026-11-30)."),
  horario: z.string().regex(/^\d{2}:\d{2}$/, "Use o formato HH:MM").describe("Horário escolhido no formato HH:MM (ex: 14:30)."),
  servico: z.string().optional().describe("Nome do serviço ou pacote de interesse."),
  observacoes: z.string().max(500).optional().describe("Observações opcionais do atendimento."),
});

export const reservarHorario = defineTool({
  id: "reservar-horario",
  label: "Reservar Horário na Agenda",
  description:
    "Grava uma reserva real na agenda do workspace após o cliente confirmar a data (AAAA-MM-DD) e o horário (HH:MM). Impede conflito no mesmo horário.",
  inputSchema,
  execute: async (input, ctx) => {
    const timeNormalized = `${input.horario}:00`;

    // Verifica bloqueio de data e conflito no mesmo dia e horário
    const [{ data: blockedRows }, { data: conflitos, error: errBusca }] = await Promise.all([
      ctx.db.from("blocked_dates").select().eq("blocked_date", input.data),
      ctx.db
        .from("appointments")
        .select()
        .eq("scheduled_date", input.data)
        .in("status", ["confirmed", "pending"]),
    ]);

    const firstBlock = blockedRows?.[0];
    if (firstBlock) {
      const reason = firstBlock.reason;
      return falhaDeFerramenta(
        `A data ${input.data} está bloqueada na agenda${reason ? ` (${reason})` : ""}. Use consultar-disponibilidade para oferecer outro dia.`,
      );
    }

    if (errBusca) {
      return falhaDeFerramenta("Não consegui verificar a agenda antes de salvar a reserva.");
    }

    const ocupado = (conflitos ?? []).some(
      (c) => c.scheduled_time.slice(0, 5) === input.horario,
    );
    if (ocupado) {
      return falhaDeFerramenta(
        `O horário ${input.data} às ${input.horario} já foi reservado por outro cliente. Use consultar-disponibilidade para oferecer outro horário.`,
      );
    }

    const protocol = `AG-${Date.now().toString(36).toUpperCase()}`;
    const rawPhone = input.telefone?.trim() || "";
    const phoneDigits = rawPhone.replace(/\D/g, "") || rawPhone || "nao-informado";

    // Tenta vincular à conversa do WhatsApp se existir
    let conversationId: string | null = null;
    if (phoneDigits !== "nao-informado") {
      const { data: convs } = await ctx.db
        .from("whatsapp_conversations")
        .select()
        .eq("contact_phone", phoneDigits)
        .limit(1);
      conversationId = convs?.[0]?.id ?? null;
    }

    const { data: inserted, error: errInsert } = await ctx.db
      .from("appointments")
      .insert({
        protocol,
        client_name: input.nome_cliente.trim(),
        client_phone: phoneDigits,
        service_name: input.servico?.trim() || "Atendimento Geral",
        scheduled_date: input.data,
        scheduled_time: timeNormalized,
        duration_minutes: 60,
        status: "confirmed",
        notes: input.observacoes?.trim() || null,
        conversation_id: conversationId,
      })
      .select()
      .single();

    if (errInsert || !inserted) {
      return falhaDeFerramenta("Não consegui gravar a reserva na agenda agora. Tente novamente.");
    }

    if (conversationId) {
      await ctx.db
        .from("whatsapp_conversations")
        .update({ lead_stage: "agendado", updated_at: new Date().toISOString() })
        .eq("id", conversationId);
    }

    return {
      sucesso: true,
      id: inserted.id,
      protocolo: inserted.protocol,
      cliente: inserted.client_name,
      telefone: inserted.client_phone,
      data: inserted.scheduled_date,
      horario_confirmado: `${inserted.scheduled_date} às ${input.horario}`,
      servico: inserted.service_name,
      mensagem: `Reserva confirmada na agenda com sucesso (${inserted.protocol}) para ${inserted.client_name} em ${inserted.scheduled_date} às ${input.horario}.`,
    };
  },
});
