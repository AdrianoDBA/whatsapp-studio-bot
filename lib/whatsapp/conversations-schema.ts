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
});
