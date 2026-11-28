import { z } from "zod";

export const dayRuleSchema = z.object({
  dayOfWeek: z.number().int().min(0).max(6),
  isActive: z.boolean(),
  startTime: z.string().regex(/^\d{2}:\d{2}$/, "Horário inicial inválido (HH:MM)"),
  endTime: z.string().regex(/^\d{2}:\d{2}$/, "Horário final inválido (HH:MM)"),
  slotDurationMinutes: z.number().int().min(15).max(480),
});

export const salvarHorariosSchema = z.object({
  orgSlug: z.string().min(1),
  rules: z.array(dayRuleSchema).length(7),
});

export const criarReservaManualSchema = z.object({
  orgSlug: z.string().min(1),
  clientName: z.string().trim().min(2, "Informe o nome do cliente").max(100),
  clientPhone: z.string().trim().min(8, "Informe o telefone").max(30),
  serviceName: z.string().trim().min(1, "Informe o serviço").max(120),
  scheduledDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida"),
  scheduledTime: z.string().regex(/^\d{2}:\d{2}$/, "Horário inválido"),
  notes: z.string().max(500).optional(),
});

export const atualizarStatusReservaSchema = z.object({
  orgSlug: z.string().min(1),
  appointmentId: z.string().uuid(),
  status: z.enum(["confirmed", "pending", "cancelled", "completed"]),
});

export const criarBloqueioDataSchema = z.object({
  orgSlug: z.string().min(1),
  blockedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida"),
  reason: z.string().max(150).optional(),
});

export const removerBloqueioDataSchema = z.object({
  orgSlug: z.string().min(1),
  blockId: z.string().uuid(),
});
