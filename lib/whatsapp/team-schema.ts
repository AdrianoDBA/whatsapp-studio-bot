import { z } from "zod";

export const vincularMembroEquipeSchema = z.object({
  orgSlug: z.string().min(1),
  instanceId: z.string().uuid(),
  agentId: z.string().uuid(),
  role: z.enum(["entry", "specialist"]).default("specialist"),
  routingHint: z.string().trim().max(400).optional(),
  keywords: z.array(z.string().trim().min(2).max(60)).max(30).default([]),
  contactCategories: z.array(z.string().trim().min(1).max(40)).max(15).default([]),
  priority: z.number().int().min(0).max(1000).default(100),
  isEnabled: z.boolean().default(true),
});

export const definirAgenteEntradaSchema = z.object({
  orgSlug: z.string().min(1),
  instanceId: z.string().uuid(),
  agentId: z.string().uuid().nullable(),
});

export const removerMembroEquipeSchema = z.object({
  orgSlug: z.string().min(1),
  instanceId: z.string().uuid(),
  agentId: z.string().uuid(),
});

export const salvarResetInatividadeSchema = z.object({
  orgSlug: z.string().min(1),
  instanceId: z.string().uuid(),
  inactivityResetHours: z.number().int().min(0).max(720),
});

export const salvarPausaTakeoverSchema = z.object({
  orgSlug: z.string().min(1),
  instanceId: z.string().uuid(),
  humanTakeoverPauseMinutes: z.number().int().min(0).max(10080),
});
