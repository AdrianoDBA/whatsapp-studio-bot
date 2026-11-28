import { z } from "zod";

export const criarServicoSchema = z.object({
  orgSlug: z.string().min(1),
  name: z.string().trim().min(2, "Nome do serviço muito curto").max(120),
  description: z.string().trim().max(400).optional(),
  priceReais: z.number().min(0, "Valor não pode ser negativo").max(1_000_000),
  durationMinutes: z.number().int().min(5).max(1440),
  isAddon: z.boolean(),
});

export const atualizarServicoSchema = z.object({
  orgSlug: z.string().min(1),
  serviceId: z.string().uuid(),
  isActive: z.boolean(),
});

export const removerServicoSchema = z.object({
  orgSlug: z.string().min(1),
  serviceId: z.string().uuid(),
});
