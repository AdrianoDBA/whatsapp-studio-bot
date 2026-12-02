/**
 * Pure multi-agent WhatsApp routing, lifecycle reset, signature formatting,
 * and multi-agent history formatting helpers.
 *
 * ZERO database or server imports — safe for unit tests and client previews.
 */

export type InstanceTeamRole = "entry" | "specialist";

export type InstanceTeamMember = {
  id: string;
  instanceId: string;
  agentId: string;
  agentSlug: string;
  agentName: string;
  agentDescription: string | null;
  role: InstanceTeamRole;
  routingHint: string | null;
  keywords: string[];
  contactCategories: string[];
  priority: number;
  isEnabled: boolean;
  status: string;
  signatureEnabled: boolean;
  signatureLabel: string | null;
};

export type DeterministicMatchResult = {
  member: InstanceTeamMember;
  matchedBy: "contact_category" | "keyword";
  matchedValue: string;
  reason: string;
};

export type MultiAgentHistoryRow = {
  direction: string;
  content: string;
  agent_id?: string | null;
  agent_name?: string | null;
};

export function normalizeRoutingText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function parseKeywordsCsv(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,;\n]+/)) {
    const clean = normalizeRoutingText(part);
    if (clean.length < 2 || clean.length > 60 || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 30) break;
  }
  return out;
}

export function shouldResetSpecialistToEntry(params: {
  activeAgentId: string | null | undefined;
  entryAgentId: string | null | undefined;
  previousMessageAt: string | Date | null | undefined;
  inactivityResetHours: number | null | undefined;
  now?: Date;
}): boolean {
  const { activeAgentId, entryAgentId, previousMessageAt, inactivityResetHours } = params;
  if (!activeAgentId || !entryAgentId) return false;
  if (activeAgentId === entryAgentId) return false;
  if (!inactivityResetHours || inactivityResetHours <= 0) return false;
  if (!previousMessageAt) return false;

  const prevMs =
    previousMessageAt instanceof Date
      ? previousMessageAt.getTime()
      : Date.parse(String(previousMessageAt));
  if (!Number.isFinite(prevMs)) return false;

  const nowMs = (params.now ?? new Date()).getTime();
  return nowMs - prevMs >= inactivityResetHours * 3_600_000;
}

const PROTECTED_PERSONAL_CATEGORIES = new Set(["familiar", "familia", "amigo", "colega"]);

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchesKeywordWithBoundaries(normalizedText: string, normalizedKeyword: string): boolean {
  if (!normalizedText || !normalizedKeyword) return false;
  const escaped = escapeRegExp(normalizedKeyword);
  const re = new RegExp(`(^|[^a-z0-9])${escaped}(?=$|[^a-z0-9])`, "i");
  return re.test(normalizedText);
}

export function matchDeterministicRule(params: {
  messageText: string;
  contactCategory?: string | null;
  isPersonalContactMode: boolean;
  team: readonly InstanceTeamMember[];
}): DeterministicMatchResult | null {
  // Hard protection: personal contacts (family/friends) stay exclusively with the Personal Secretary.
  if (params.isPersonalContactMode) {
    return null;
  }

  const specialists = [...params.team]
    .filter((m) => m.role === "specialist" && m.isEnabled && m.status === "active")
    .sort((a, b) => a.priority - b.priority);

  if (specialists.length === 0) {
    return null;
  }

  const normalizedCategory = normalizeRoutingText(params.contactCategory ?? "");
  if (normalizedCategory && !PROTECTED_PERSONAL_CATEGORIES.has(normalizedCategory)) {
    for (const member of specialists) {
      for (const cat of member.contactCategories) {
        const cleanCat = normalizeRoutingText(cat);
        if (!cleanCat || PROTECTED_PERSONAL_CATEGORIES.has(cleanCat)) continue;
        if (cleanCat === normalizedCategory) {
          return {
            member,
            matchedBy: "contact_category",
            matchedValue: normalizedCategory,
            reason: `categoria de contato "${normalizedCategory}"`,
          };
        }
      }
    }
  }

  const normalizedMsg = normalizeRoutingText(params.messageText ?? "");
  if (!normalizedMsg) {
    return null;
  }

  for (const member of specialists) {
    for (const kw of member.keywords) {
      const cleanKw = normalizeRoutingText(kw);
      if (cleanKw.length < 2) continue;
      if (matchesKeywordWithBoundaries(normalizedMsg, cleanKw)) {
        return {
          member,
          matchedBy: "keyword",
          matchedValue: cleanKw,
          reason: `palavra-chave "${cleanKw}"`,
        };
      }
    }
  }

  return null;
}

export function formatAgentSignature(params: {
  text: string;
  signatureEnabled?: boolean | null;
  signatureLabel?: string | null;
  agentName: string;
}): string {
  const trimmed = params.text.trim();
  if (!trimmed || !params.signatureEnabled) return params.text;

  const label = (params.signatureLabel?.trim() || params.agentName.trim())
    .replace(/\*/g, "")
    .trim();
  if (!label) return params.text;

  const prefix = `*${label}*`;
  const leading = trimmed.slice(0, prefix.length + 4).toLowerCase();
  if (leading.startsWith(prefix.toLowerCase())) {
    return trimmed;
  }

  return `${prefix}\n${trimmed}`;
}

export function formatHistoryForMultiAgent(params: {
  messages: ReadonlyArray<MultiAgentHistoryRow>;
  currentAgentId: string;
}): Array<{ role: "user" | "assistant"; content: string }> {
  return params.messages
    .map((m) => {
      const cleanContent = String(m.content || "").slice(0, 4000) || "...";
      if (m.direction === "inbound") {
        return { role: "user" as const, content: cleanContent };
      }
      const isColleague =
        Boolean(m.agent_id) &&
        m.agent_id !== params.currentAgentId &&
        Boolean(m.agent_name?.trim());
      return {
        role: "assistant" as const,
        content: isColleague ? `[${m.agent_name?.trim()}]: ${cleanContent}` : cleanContent,
      };
    })
    .filter((m) => m.content.trim().length > 0);
}
