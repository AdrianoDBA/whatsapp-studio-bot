import { z } from "zod";
import { isKnownModelId } from "@/lib/ai/catalog";

export const alterarModeloAgenteSchema = z.object({
  orgSlug: z.string().min(1, "Workspace inválido"),
  agentId: z.string().uuid("Agente inválido"),
  modelId: z
    .string()
    .min(1, "Escolha um modelo")
    .refine((val) => isKnownModelId(val), "Modelo selecionado não faz parte do catálogo"),
});

export type AlterarModeloAgenteInput = z.infer<typeof alterarModeloAgenteSchema>;
