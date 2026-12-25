import { z } from "zod";

export const APPOINTMENT_CATEGORIES = [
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

export const RECORD_TYPES = [
  "lead",
  "orcamento",
  "ticket",
  "pedido",
  "ficha",
  "cobranca",
  "anotacao",
  "outro",
] as const;

export const RECORD_STATUSES = ["aberto", "em_andamento", "concluido", "arquivado"] as const;

export type AppointmentCategory = (typeof APPOINTMENT_CATEGORIES)[number];
export type RecordType = (typeof RECORD_TYPES)[number];
export type RecordStatus = (typeof RECORD_STATUSES)[number];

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
  serviceName: z.string().trim().min(1, "Informe o assunto ou serviço").max(120),
  scheduledDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida"),
  scheduledTime: z.string().regex(/^\d{2}:\d{2}$/, "Horário inválido"),
  category: z.enum(APPOINTMENT_CATEGORIES).optional().default("atendimento"),
  agentId: z.string().uuid().nullable().optional(),
  notes: z.string().max(500).optional(),
  metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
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

export const criarRegistroAgenteSchema = z.object({
  orgSlug: z.string().min(1),
  agentId: z.string().uuid().nullable().optional(),
  recordType: z.enum(RECORD_TYPES).default("anotacao"),
  title: z.string().trim().min(2, "Informe o título do registro").max(160),
  contactName: z.string().trim().max(120).optional(),
  contactPhone: z.string().trim().max(40).optional(),
  summary: z.string().trim().max(1000).optional(),
  data: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  status: z.enum(RECORD_STATUSES).optional().default("aberto"),
  dueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .or(z.literal("")),
  dueTime: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .optional()
    .or(z.literal("")),
});

export const atualizarStatusRegistroSchema = z.object({
  orgSlug: z.string().min(1),
  recordId: z.string().uuid(),
  status: z.enum(RECORD_STATUSES),
});

export const excluirRegistroAgenteSchema = z.object({
  orgSlug: z.string().min(1),
  recordId: z.string().uuid(),
});

export const ownerAgendaSettingsSchema = z.object({
  orgSlug: z.string().min(1),
  ownerRemindersEnabled: z.boolean(),
  ownerReminderMinutes: z
    .array(z.number().int().min(1).max(10_080))
    .min(1, "Escolha pelo menos uma antecedência para os avisos")
    .max(6),
  ownerMorningBriefingEnabled: z.boolean(),
  ownerMorningBriefingTime: z
    .string()
    .regex(/^\d{2}:\d{2}$/, "Use o formato HH:MM para o resumo matinal"),
  icsCalendarUrl: z.string().max(1200).optional().default(""),
  useMacosCalendar: z.boolean(),
});
