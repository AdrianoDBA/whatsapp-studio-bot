import { z } from "zod";
import { defineTool, falhaDeFerramenta } from "../define-tool";

const APPOINTMENT_CATEGORIES = [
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
] as const;

const inputSchema = z.object({
  nome_cliente: z
    .string()
    .min(2)
    .describe("Nome completo do cliente (ou primeiro nome informado)."),
  telefone: z
    .string()
    .optional()
    .describe(
      "Telefone ou WhatsApp do cliente. Quando estiver no WhatsApp, use o `contato_telefone` recebido no contexto.",
    ),
  data: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use o formato AAAA-MM-DD")
    .describe("Data da reserva no formato AAAA-MM-DD (ex: 2026-11-30)."),
  horario: z
    .string()
    .regex(/^\d{2}:\d{2}$/, "Use o formato HH:MM")
    .describe("Horário escolhido no formato HH:MM (ex: 14:30)."),
  servico: z.string().optional().describe("Nome do serviço, assunto ou compromisso."),
  categoria: z
    .enum(APPOINTMENT_CATEGORIES)
    .optional()
    .default("atendimento")
    .describe(
      "Categoria do compromisso na agenda universal: atendimento, reuniao, avaliacao, suporte, entrega, cobranca, tarefa ou outro.",
    ),
  observacoes: z.string().max(500).optional().describe("Observações opcionais do atendimento."),
  dados_extras: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .optional()
    .describe("Informações adicionais estruturadas coletadas pelo agente para este compromisso."),
});

export const reservarHorario = defineTool({
  id: "reservar-horario",
  label: "Reservar Horário na Agenda",
  description:
    "Grava um compromisso real na agenda universal do workspace após confirmação da data (AAAA-MM-DD) e horário (HH:MM), aceitando qualquer categoria e dados extras. Impede conflito no mesmo horário.",
  inputSchema,
  execute: async (input, ctx) => {
    const timeNormalized = `${input.horario}:00`;

    // Verifica bloqueio de data, conflito no mesmo dia/horário e resolve o ID do agente
    const [{ data: blockedRows }, { data: conflitos, error: errBusca }, { data: agentRows }] =
      await Promise.all([
        ctx.db.from("blocked_dates").select().eq("blocked_date", input.data),
        ctx.db
          .from("appointments")
          .select()
          .eq("scheduled_date", input.data)
          .in("status", ["confirmed", "pending"]),
        ctx.db.from("agents").select().eq("slug", ctx.agentSlug).limit(1),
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

    const rawPhone = input.telefone?.trim() || "";
    const phoneDigits = rawPhone.replace(/\D/g, "") || rawPhone || "nao-informado";

    const existingSlot = (conflitos ?? []).find(
      (c) => c.scheduled_time.slice(0, 5) === input.horario,
    );
    if (existingSlot) {
      const existingDigits = String(existingSlot.client_phone || "").replace(/\D/g, "");
      const sameClient =
        phoneDigits.length >= 8 &&
        existingDigits.length >= 8 &&
        phoneDigits.slice(-8) === existingDigits.slice(-8);

      if (sameClient) {
        return {
          sucesso: true,
          ja_confirmado: true,
          id: existingSlot.id,
          protocolo: existingSlot.protocol,
          categoria: existingSlot.category,
          cliente: existingSlot.client_name,
          telefone: existingSlot.client_phone,
          data: existingSlot.scheduled_date,
          horario_confirmado: `${existingSlot.scheduled_date} às ${input.horario}`,
          servico: existingSlot.service_name,
          mensagem: `Este horário (${existingSlot.scheduled_date} às ${input.horario}) já está confirmado na agenda para ${existingSlot.client_name} (protocolo ${existingSlot.protocol}).`,
        };
      }

      return falhaDeFerramenta(
        `O horário ${input.data} às ${input.horario} já foi reservado por outro cliente. Use consultar-disponibilidade para oferecer outro horário.`,
      );
    }

    const agentId = agentRows?.[0]?.id ?? null;
    const protocol = `AG-${Date.now().toString(36).toUpperCase()}`;

    // Tenta vincular à conversa do WhatsApp se existir
    let conversationId: string | null = null;
    if (phoneDigits !== "nao-informado") {
      const { data: convs } = await ctx.db
        .from("whatsapp_conversations")
        .select()
        .eq("contact_phone", phoneDigits)
        .limit(1);
      conversationId = convs?.[0]?.id ?? null;
      if (!conversationId && phoneDigits.length >= 8) {
        const targetLast8 = phoneDigits.slice(-8);
        const { data: recentConvs } = await ctx.db
          .from("whatsapp_conversations")
          .select()
          .limit(50);
        const fuzzyConv = recentConvs?.find(
          (c) =>
            String(c.contact_phone || "")
              .replace(/\D/g, "")
              .slice(-8) === targetLast8,
        );
        conversationId = fuzzyConv?.id ?? null;
      }
    }

    const { data: inserted, error: errInsert } = await ctx.db
      .from("appointments")
      .insert({
        protocol,
        agent_id: agentId,
        category: input.categoria ?? "atendimento",
        metadata: input.dados_extras ?? {},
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
      categoria: inserted.category,
      cliente: inserted.client_name,
      telefone: inserted.client_phone,
      data: inserted.scheduled_date,
      horario_confirmado: `${inserted.scheduled_date} às ${input.horario}`,
      servico: inserted.service_name,
      mensagem: `Compromisso confirmado na agenda (${inserted.protocol}) para ${inserted.client_name} em ${inserted.scheduled_date} às ${input.horario}.`,
    };
  },
});
