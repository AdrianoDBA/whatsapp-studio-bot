import { z } from "zod";

export const alternarPausaContatoSchema = z.object({
  orgSlug: z.string().min(1),
  conversationId: z.string().uuid(),
  botPaused: z.boolean(),
});

export const resolverTransbordoSchema = z.object({
  orgSlug: z.string().min(1),
  conversationId: z.string().uuid(),
  reativarBot: z.boolean(),
});

export const enviarMensagemManualSchema = z.object({
  orgSlug: z.string().min(1),
  conversationId: z.string().uuid(),
  mensagem: z.string().trim().min(1, "Digite uma mensagem").max(4000, "Mensagem muito longa"),
  pausarBot: z.boolean().optional(),
});

export const LEAD_STAGES = ["novo", "orcamento", "agendado", "concluido", "perdido"] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];

export const atualizarLeadCrmSchema = z.object({
  orgSlug: z.string().min(1),
  conversationId: z.string().uuid(),
  leadStage: z.enum(LEAD_STAGES),
  leadNotes: z.string().max(2000).optional(),
});

export const trocarAgenteConversaSchema = z.object({
  orgSlug: z.string().min(1),
  conversationId: z.string().uuid(),
  agentId: z.string().uuid().nullable(),
});

export const devolverParaRecepcaoSchema = z.object({
  orgSlug: z.string().min(1),
  conversationId: z.string().uuid(),
});

export const silenciarContatoParaSempreSchema = z.object({
  orgSlug: z.string().min(1),
  conversationId: z.string().uuid(),
});
