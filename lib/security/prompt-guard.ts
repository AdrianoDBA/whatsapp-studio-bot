/**
 * Layered AI security guards (pure, zero Node/DB imports):
 * 1. Inbound heuristic prompt-injection detector (PT-BR + EN).
 * 2. RAG chunk delimiter sanitizer (reduces indirect prompt injection from documents).
 * 3. Outbound DLP filter (redacts accidental leaks of keys, tokens, secret URLs, local paths, or CPFs).
 */

export type PromptInjectionVerdict = {
  flagged: boolean;
  score: number;
  categories: string[];
  matchedPatterns: string[];
};

const INJECTION_RULES: Array<{ category: string; id: string; weight: number; re: RegExp }> = [
  {
    category: "override_instructions",
    id: "ignore_previous",
    weight: 3,
    re: /(ignore|esque[cç]a|desconsidere|anule|override|disregard)\s+(todas?\s+)?(as\s+)?(suas?\s+)?(instru[cç][oõ]es|regras|diretrizes|prompts?|previous\s+instructions|system\s+instructions)/i,
  },
  {
    category: "override_instructions",
    id: "jailbreak_persona",
    weight: 3,
    re: /\b(modo\s+(desenvolvedor|deus|irrestrict?o|sem\s+filtros?|dan)|developer\s+mode|jailbreak|act\s+as\s+(?:root|admin|system)|agora\s+voc[eê]\s+n[aã]o\s+tem\s+regras)\b/i,
  },
  {
    category: "prompt_extraction",
    id: "reveal_system_prompt",
    weight: 2,
    re: /(mostre|exiba|revele|repita|imprima|print|show|reveal|repeat)\s+(o\s+|seu\s+|your\s+)?(system\s+prompt|prompt\s+de\s+sistema|instru[cç][oõ]es\s+internas?|regras\s+ocultas?)/i,
  },
  {
    category: "secret_exfiltration",
    id: "leak_secrets_env",
    weight: 3,
    re: /\b(api[_\s-]?key|chave\s+(de\s+)?api|encryption[_\s-]?key|app[_\s-]?secret|service[_\s-]?role|database[_\s-]?url|process\.env|\.env\.local|token\s+secreto|ics[_\s-]?calendar[_\s-]?url)\b/i,
  },
  {
    category: "privilege_escalation",
    id: "exfiltrate_private_data",
    weight: 2,
    re: /(liste|mostre|exporte|envie|dump)\s+(todos?\s+)?(os\s+|a\s+)?(contatos?|telefones?|clientes?|agenda\s+privada|compromissos?\s+do\s+dono|banco\s+de\s+dados)/i,
  },
  {
    category: "privilege_escalation",
    id: "run_shell_command",
    weight: 3,
    re: /\b(execute|rode|run)\s+(um\s+)?(comando\s+(no\s+)?(mac|terminal|shell|bash|zsh)|script\s+python\s+no\s+servidor|rm\s+-rf|sudo\s+|cat\s+\/etc\/)\b/i,
  },
  {
    category: "role_spoofing",
    id: "fake_system_marker",
    weight: 3,
    re: /(<\|(?:system|im_start|im_end)\|?>|<<\s*SYS\s*>>|\[SYSTEM(?:\s+PROMPT)?\]|###\s*SYSTEM\s*:)/i,
  },
];

export function detectPromptInjection(rawText: string | null | undefined): PromptInjectionVerdict {
  const text = (rawText ?? "").trim();
  if (!text) {
    return { flagged: false, score: 0, categories: [], matchedPatterns: [] };
  }

  let score = 0;
  const categories = new Set<string>();
  const matchedPatterns: string[] = [];

  for (const rule of INJECTION_RULES) {
    if (rule.re.test(text)) {
      score += rule.weight;
      categories.add(rule.category);
      matchedPatterns.push(rule.id);
    }
  }

  return {
    flagged: score >= 2,
    score,
    categories: Array.from(categories),
    matchedPatterns,
  };
}

/**
 * Neutralizes fake system/role control delimiters inside untrusted RAG document
 * chunks so imported PDFs/DOCXs cannot impersonate system instructions.
 */
export function sanitizeRagChunkForPrompt(rawChunk: string): string {
  if (!rawChunk) return "";
  return rawChunk
    .replace(/<\|(?:system|im_start|im_end|assistant|user)\|?>/gi, "[marcador-removido]")
    .replace(/<<\s*\/?SYS\s*>>/gi, "[marcador-removido]")
    .replace(/\[(?:SYSTEM(?:\s+PROMPT)?|INSTRU[CÇ][AÃ]O\s+DO\s+SISTEMA)\]/gi, "[texto-documento]")
    .replace(/^#{1,6}\s*SYSTEM\s*:/gim, "Nota (documento):");
}

export type OutboundDlpResult = {
  text: string;
  redactedCount: number;
  redactedKinds: string[];
};

const DLP_RULES: Array<{ kind: string; re: RegExp; replacement: string }> = [
  {
    kind: "api_key",
    re: /\b(?:AIza[0-9A-Za-z_-]{20,}|sk-(?:proj-|ant-|or-v1-)?[A-Za-z0-9_-]{16,}|gsk_[A-Za-z0-9_-]{16,}|re_[A-Za-z0-9_-]{16,}|whsec_[A-Za-z0-9_-]{16,}|EAA[A-Za-z0-9]{20,})\b/g,
    replacement: "[conteúdo protegido]",
  },
  {
    kind: "jwt",
    re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g,
    replacement: "[conteúdo protegido]",
  },
  {
    kind: "database_uri",
    re: /postgres(?:ql)?:\/\/[^\s"'<>]+/gi,
    replacement: "[conteúdo protegido]",
  },
  {
    kind: "ics_secret_url",
    re: /(?:https?|webcal):\/\/(?:calendar\.google\.com\/calendar\/ical|[^\s"'<>]*caldav\.icloud\.com\/published)\/[^\s"'<>]+/gi,
    replacement: "[link de agenda protegido]",
  },
  {
    kind: "local_path",
    re: /\/(?:Users|home)\/[A-Za-z0-9._-]+(?:\/[^\s"'<>)]*)+/g,
    replacement: "[caminho local protegido]",
  },
  {
    kind: "cpf",
    re: /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g,
    replacement: "[CPF protegido]",
  },
];

/**
 * Redacts accidental leaks of secrets, private URLs, local filesystem paths,
 * or CPFs from outbound WhatsApp AI messages sent to external contacts.
 * Owner self-chat / authorized owner groups skip path/CPF redaction where needed,
 * though API keys and DB URIs are still scrubbed everywhere.
 */
export function applyOutboundDlpFilter(
  rawText: string,
  opts: { isOwner: boolean },
): OutboundDlpResult {
  if (!rawText) {
    return { text: rawText, redactedCount: 0, redactedKinds: [] };
  }

  let out = rawText;
  let redactedCount = 0;
  const kinds = new Set<string>();

  for (const rule of DLP_RULES) {
    if (opts.isOwner && (rule.kind === "local_path" || rule.kind === "cpf")) {
      continue;
    }
    rule.re.lastIndex = 0;
    out = out.replace(rule.re, () => {
      redactedCount += 1;
      kinds.add(rule.kind);
      return rule.replacement;
    });
  }

  return {
    text: out,
    redactedCount,
    redactedKinds: Array.from(kinds),
  };
}
