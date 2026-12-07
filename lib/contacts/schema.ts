import { z } from "zod";

export const CONTACT_CATEGORIES = [
  "familiar",
  "colega",
  "amigo",
  "cliente_vip",
  "cliente",
  "outro",
] as const;

export const CONTACT_BOT_MODES = ["pessoal", "avisar_dono", "silencioso", "comercial"] as const;

export const OWNER_QUICK_STATUSES = [
  "automatico",
  "livre",
  "ocupado",
  "em_reuniao",
  "dirigindo",
  "almocando",
  "viagem",
] as const;

export type ContactCategory = (typeof CONTACT_CATEGORIES)[number];
export type ContactBotMode = (typeof CONTACT_BOT_MODES)[number];
export type OwnerQuickStatus = (typeof OWNER_QUICK_STATUSES)[number];

export const CONTACT_CATEGORY_LABELS: Record<ContactCategory, string> = {
  familiar: "Familiar",
  colega: "Colega",
  amigo: "Amigo",
  cliente_vip: "Cliente VIP",
  cliente: "Cliente",
  outro: "Outro",
};

export const RELATIONSHIP_PRESETS: ReadonlyArray<{
  id: string;
  label: string;
  category: ContactCategory;
  relationshipLabel: string;
  defaultBotMode: ContactBotMode;
}> = [
  {
    id: "mae",
    label: "Mãe",
    category: "familiar",
    relationshipLabel: "Mãe",
    defaultBotMode: "avisar_dono",
  },
  {
    id: "esposa",
    label: "Esposa",
    category: "familiar",
    relationshipLabel: "Esposa",
    defaultBotMode: "avisar_dono",
  },
  {
    id: "filho",
    label: "Filho(a)",
    category: "familiar",
    relationshipLabel: "Filho(a)",
    defaultBotMode: "avisar_dono",
  },
  {
    id: "irmao",
    label: "Irmão(ã)",
    category: "familiar",
    relationshipLabel: "Irmão(ã)",
    defaultBotMode: "pessoal",
  },
  {
    id: "pai",
    label: "Pai",
    category: "familiar",
    relationshipLabel: "Pai",
    defaultBotMode: "avisar_dono",
  },
  {
    id: "colega",
    label: "Colega",
    category: "colega",
    relationshipLabel: "Colega",
    defaultBotMode: "pessoal",
  },
  {
    id: "amigo",
    label: "Amigo(a)",
    category: "amigo",
    relationshipLabel: "Amigo(a)",
    defaultBotMode: "pessoal",
  },
];

/**
 * Infers a personal category from a free-text relationship label when `category` is `'outro'`.
 */
export function inferCategoryFromRelationshipLabel(
  label?: string | null,
): "familiar" | "colega" | "amigo" | null {
  const hint = (label ?? "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();
  if (!hint) return null;
  if (
    /\b(mae|mamae|mainha|pai|papai|esposa|esposo|marido|mulher|companheir[oa]|filho|filha|filhos|irmao|irma|irmaos|mano|mana|ti[oa]|prim[oa]|av[oó]|sogr[oa]|cunhad[oa]|sobrinh[oa]|famili[aa]?)\b/.test(
      hint,
    )
  ) {
    return "familiar";
  }
  if (/\b(colega|trabalho|equipe|facul|prof|parceir[oa]|socio|socia)\b/.test(hint)) {
    return "colega";
  }
  if (/\b(amig[oa]|best|brother|parca)\b/.test(hint)) {
    return "amigo";
  }
  return null;
}

export const CONTACT_BOT_MODE_LABELS: Record<ContactBotMode, string> = {
  pessoal: "Modo Pessoal (Caloroso)",
  avisar_dono: "Pessoal + Me Avisar na Hora",
  silencioso: "Silencioso (Não responder)",
  comercial: "Atendimento Comercial",
};

export const QUICK_STATUS_LABELS: Record<OwnerQuickStatus, string> = {
  automatico: "Automático (pela agenda)",
  livre: "Livre agora",
  ocupado: "Ocupado",
  em_reuniao: "Em reunião",
  dirigindo: "Dirigindo / Em deslocamento",
  almocando: "Almoçando",
  viagem: "Em viagem",
};

export const salvarContatoSchema = z.object({
  orgSlug: z.string().min(1),
  contactId: z.string().uuid().optional(),
  phone: z.string().trim().min(8, "Informe um telefone válido com DDD.").max(30),
  name: z.string().trim().min(2, "Informe o nome do contato.").max(120),
  nickname: z.string().trim().max(60).optional().or(z.literal("")),
  category: z.enum(CONTACT_CATEGORIES).default("outro"),
  relationshipLabel: z.string().trim().max(60).optional().or(z.literal("")),
  botMode: z.enum(CONTACT_BOT_MODES).default("pessoal"),
  birthday: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .or(z.literal("")),
  personalNotes: z.string().trim().max(600).optional().or(z.literal("")),
});

export const excluirContatoSchema = z.object({
  orgSlug: z.string().min(1),
  contactId: z.string().uuid(),
});

export const classificarContatoRapidoSchema = z.object({
  orgSlug: z.string().min(1),
  phone: z.string().trim().min(5).max(30),
  name: z.string().trim().min(1).max(120),
  category: z.enum(CONTACT_CATEGORIES),
  botMode: z.enum(CONTACT_BOT_MODES),
  relationshipLabel: z.string().trim().max(60).optional().or(z.literal("")),
});

export const importarContatosArquivoSchema = z.object({
  orgSlug: z.string().min(1),
  fileName: z.string().min(1),
  content: z.string().min(5).max(2_500_000, "Arquivo muito grande (máx 2,5 MB)."),
  defaultCategory: z.enum(CONTACT_CATEGORIES).optional(),
  defaultBotMode: z.enum(CONTACT_BOT_MODES).optional(),
});

export const salvarConfiguracaoPessoalSchema = z.object({
  orgSlug: z.string().min(1),
  ownerDisplayName: z.string().trim().max(80).optional().or(z.literal("")),
  cityName: z.string().trim().max(100).optional().or(z.literal("")),
  timezone: z.string().trim().min(3).max(60).optional(),
  icsCalendarUrl: z.string().trim().max(600).optional().or(z.literal("")),
  quickStatus: z.enum(OWNER_QUICK_STATUSES).default("automatico"),
  quickStatusNote: z.string().trim().max(200).optional().or(z.literal("")),
  quickStatusMinutes: z.number().int().min(0).max(10080).nullable().optional(),
});
