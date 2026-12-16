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

const GENERIC_AGENT_TOKENS = new Set([
  "secretaria",
  "recepcao",
  "atendimento",
  "agente",
  "virtual",
  "assistente",
  "especialista",
  "consultor",
  "analista",
  "engenheiro",
  "suporte",
  "tecnico",
  "comercial",
  "vendas",
  "financeiro",
  "principal",
  "sistema",
  "equipe",
  "geral",
  "saas",
  "dados",
  "software",
  "computador",
]);

function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const curr = new Array<number>(n + 1);
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1]! + 1, prev[j]! + 1, prev[j - 1]! + cost);
    }
    prev = curr;
  }
  return prev[n]!;
}

function levenshteinWithinOne(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length < 5 || b.length < 5) return false;
  if (a[0] !== b[0]) return false;
  if (Math.abs(a.length - b.length) > 1) return false;
  return levenshteinDistance(a, b) <= 1;
}

const SWITCH_STOPWORDS = new Set([
  "agora",
  "ajuda",
  "antes",
  "assim",
  "atender",
  "atendimento",
  "favor",
  "falar",
  "depois",
  "entre",
  "gente",
  "muito",
  "noite",
  "outro",
  "outra",
  "passa",
  "plano",
  "pouco",
  "preciso",
  "queria",
  "quero",
  "sistema",
  "sobre",
  "tarde",
  "tempo",
  "valor",
  "venda",
  "vendas",
  "vendedr",
  "vendedor",
  "volta",
  "voltar",
]);

function extractAgentNameTokens(member: InstanceTeamMember): string[] {
  const coreTokens: string[] = [];
  const tokens: string[] = [];
  const seen = new Set<string>();
  const addFromText = (raw: string | null | undefined) => {
    if (!raw) return;
    const normalized = normalizeRoutingText(raw);
    for (const part of normalized.split(/[^a-z0-9]+/)) {
      if (part.length < 4 || GENERIC_AGENT_TOKENS.has(part) || seen.has(part)) continue;
      seen.add(part);
      coreTokens.push(part);
      tokens.push(part);
    }
  };

  addFromText(member.agentName);
  addFromText(member.signatureLabel?.split(/[—\-•|]/)[0]);
  addFromText(member.agentSlug.replace(/-/g, " "));

  for (const kw of member.keywords) {
    const normalizedKw = normalizeRoutingText(kw);
    if (
      !normalizedKw ||
      normalizedKw.includes(" ") ||
      normalizedKw.length < 5 ||
      GENERIC_AGENT_TOKENS.has(normalizedKw) ||
      seen.has(normalizedKw)
    ) {
      continue;
    }
    if (coreTokens.some((ct) => ct.length >= 5 && levenshteinDistance(normalizedKw, ct) <= 2)) {
      seen.add(normalizedKw);
      tokens.push(normalizedKw);
    }
  }

  return tokens;
}

const STRONG_SWITCH_PHRASE_RE =
  /\b(?:quero falar com|queria falar com|preciso falar com|falar com|fala com|fale com|chama|chame|chamar|pode chamar|pode passar|pode transferir|quero a|quero o|queria a|queria o|preciso do|preciso da|voltar para|voltar pra|voltar pro|volta para|volta pra|volta pro|passa para|passa pra|passa pro|passe para|passe pra|passe pro|me passa|transfere para|transfere pra|transfere pro|transfira para|transfira pra|transfira pro|cade|coloca o|coloca a|bota o|bota a)\b/gi;

function findMemberMentionInFragment(
  fragment: string,
  members: readonly InstanceTeamMember[],
): { member: InstanceTeamMember; matchedValue: string; reason: string } | null {
  const strippedFragment = fragment.replace(/^[!?.,;:\s]+|[!?.,;:\s]+$/g, "");
  const fragmentWords = fragment
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 5 && !SWITCH_STOPWORDS.has(w) && !GENERIC_AGENT_TOKENS.has(w));

  for (const member of members) {
    if (
      member.role === "entry" &&
      (/\b(?:recepcao|secretaria|atendimento)\b/i.test(fragment) ||
        /^(?:recepcao|secretaria)$/.test(strippedFragment))
    ) {
      return {
        member,
        matchedValue: "recepcao",
        reason: "solicitação direta de retorno à recepção",
      };
    }

    const tokens = extractAgentNameTokens(member);
    for (const token of tokens) {
      const fuzzyWordMatch = fragmentWords.some((word) => levenshteinWithinOne(word, token));
      if (matchesKeywordWithBoundaries(fragment, token) || fuzzyWordMatch) {
        return {
          member,
          matchedValue: token,
          reason: `solicitação direta por "${token}"`,
        };
      }
    }
  }
  return null;
}

export function matchExplicitAgentSwitch(params: {
  messageText: string;
  currentAgentId: string | null | undefined;
  isPersonalContactMode?: boolean;
  team: readonly InstanceTeamMember[];
}): DeterministicMatchResult | null {
  const normalizedMsg = normalizeRoutingText(params.messageText ?? "");
  if (!normalizedMsg) {
    return null;
  }

  const activeTeam = [...params.team]
    .filter((m) => m.isEnabled && m.status === "active")
    .sort((a, b) => a.priority - b.priority);
  const candidates = activeTeam.filter((m) => m.agentId !== params.currentAgentId);

  if (candidates.length === 0) {
    return null;
  }

  // Prioritize the agent explicitly requested AFTER the last transfer/callout verb,
  // including checking whether the user already asked for `currentAgentId`
  // (e.g. "ok Bruno quero falar com o Marcos" while already on `marcos` stays on `marcos`).
  const phraseMatches = Array.from(normalizedMsg.matchAll(STRONG_SWITCH_PHRASE_RE));
  const lastPhraseMatch = phraseMatches[phraseMatches.length - 1];
  if (lastPhraseMatch && typeof lastPhraseMatch.index === "number") {
    const afterTarget = normalizedMsg
      .slice(lastPhraseMatch.index + lastPhraseMatch[0].length)
      .trim();
    if (afterTarget) {
      const directedMatch = findMemberMentionInFragment(afterTarget, activeTeam);
      if (directedMatch) {
        if (directedMatch.member.agentId === params.currentAgentId) {
          return null;
        }
        return {
          member: directedMatch.member,
          matchedBy: "keyword",
          matchedValue: directedMatch.matchedValue,
          reason: directedMatch.reason,
        };
      }
    }
  }

  const strippedMsg = normalizedMsg.replace(/^[!?.,;:\s]+|[!?.,;:\s]+$/g, "");
  const hasSwitchPhrase =
    /\b(?:oi|ola|ei|alo|fala|fale|chama|chame|chamar|pode chamar|pode passar|pode transferir|quero a|quero o|quero falar com|queria falar com|queria a|queria o|falar com|preciso falar com|preciso do|preciso da|voltar para|voltar pra|voltar pro|volta para|volta pra|volta pro|passa para|passa pra|passa pro|passe para|passe pra|passe pro|me passa|transfere para|transfere pra|transfere pro|transfira para|transfira pra|transfira pro|cade|coloca o|coloca a|bota o|bota a)\b/i.test(
      normalizedMsg,
    );
  const messageWords = normalizedMsg
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 5 && !SWITCH_STOPWORDS.has(w) && !GENERIC_AGENT_TOKENS.has(w));

  for (const member of candidates) {
    if (
      member.role === "entry" &&
      (/\b(?:voltar para|voltar pra|voltar pro|volta para|volta pra|volta pro|falar com a|falar com|passa para a|passa pra|passa pro|transfere para a|transfere pra|transfere pro)\s+(?:recepcao|secretaria|atendimento)\b/i.test(
        normalizedMsg,
      ) ||
        /^(?:recepcao|secretaria)$/.test(strippedMsg))
    ) {
      return {
        member,
        matchedBy: "keyword",
        matchedValue: "recepcao",
        reason: "solicitação direta de retorno à recepção",
      };
    }

    const tokens = extractAgentNameTokens(member);
    for (const token of tokens) {
      const escaped = escapeRegExp(token);
      const startsWithCallout = new RegExp(`^${escaped}[?!.,]`, "i").test(normalizedMsg);
      const endsAfterComma = new RegExp(`[,;]\\s*(?:a|o)?\\s*${escaped}[?!.,]?$`, "i").test(
        normalizedMsg,
      );
      const fuzzyWordMatch =
        hasSwitchPhrase && messageWords.some((word) => levenshteinWithinOne(word, token));
      if (
        strippedMsg === token ||
        startsWithCallout ||
        endsAfterComma ||
        (hasSwitchPhrase && (matchesKeywordWithBoundaries(normalizedMsg, token) || fuzzyWordMatch))
      ) {
        return {
          member,
          matchedBy: "keyword",
          matchedValue: token,
          reason: `solicitação direta por "${token}"`,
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
