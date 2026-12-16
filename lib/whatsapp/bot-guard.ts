/**
 * Proteção anti-bot / anti-loop em 3 camadas equilibradas para o WhatsApp:
 *  1. Assinaturas e menus típicos de robôs/URAs/avisos automáticos.
 *  2. Repetição de mensagem longa (>= 25 chars) ou ping-pong rápido (4+ trocas em 3 min).
 *  3. Diretiva explícita de silêncio retornada pela própria IA ([NAO_RESPONDER] / [NAO_RESPONDER:bot]).
 */

export type BotGuardVerdict =
  | { blocked: false }
  | {
      blocked: true;
      kind: "bot_signature" | "repeated_message" | "ping_pong_burst";
      reason: string;
    };

export type RecentConversationMessage = {
  direction: string;
  sender_type: string;
  content: string;
  created_at: string;
};

export function normalizeBotGuardText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

const STRONG_BOT_PHRASES = [
  "mensagem automatica",
  "atendimento automatico",
  "resposta automatica",
  "nao responda esta mensagem",
  "nao responda a esta mensagem",
  "favor nao responder",
  "este numero nao recebe respostas",
  "canal exclusivo para notificacoes",
  "chat automatico",
  "robo de atendimento",
  "sou um assistente virtual",
  "sou uma assistente virtual",
  "fora do horario de atendimento",
  "se precisar de algo sobre o seu cadastro ou atendimento",
  "para encerrar o atendimento",
  "para falar com um atendente, digite",
  "para falar com um atendente digite",
  "seu protocolo de atendimento",
  "numero de protocolo:",
  "seu codigo de verificacao",
  "codigo de verificacao",
] as const;

const URA_MENU_PHRASES = [
  "digite 1",
  "tecle 1",
  "digite a opcao",
  "escolha uma opcao",
  "escolha a opcao",
  "responda com o numero",
  "selecione uma das opcoes",
] as const;

/**
 * Layer 1: Detects clear automated system notices, URA menus, and canned bot replies
 * while avoiding false positives on normal human client messages.
 */
export function detectAutomatedBotSignature(text: string): BotGuardVerdict {
  const normalized = normalizeBotGuardText(text);
  if (!normalized) return { blocked: false };

  for (const phrase of STRONG_BOT_PHRASES) {
    if (normalized.includes(phrase)) {
      return {
        blocked: true,
        kind: "bot_signature",
        reason: `Aviso/resposta automática detectada ("${phrase}")`,
      };
    }
  }

  for (const phrase of URA_MENU_PHRASES) {
    if (normalized.includes(phrase)) {
      return {
        blocked: true,
        kind: "bot_signature",
        reason: `Menu automático / URA detectado ("${phrase}")`,
      };
    }
  }

  // Interactive numbered menu list (at least 3 numbered options such as "1 - ...", "2 - ...", "3 - ...")
  const numberedLines = text.match(/(?:^|\n)\s*[1-9]\s*[-.)\]]\s+\S+/g) ?? [];
  if (numberedLines.length >= 3) {
    return {
      blocked: true,
      kind: "bot_signature",
      reason: "Menu interativo numerado detectado",
    };
  }

  return { blocked: false };
}

function tokenizeWords(normalized: string): Set<string> {
  return new Set(
    normalized
      .split(/[^a-z0-9]+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2),
  );
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/**
 * Layer 2: Detects repeated canned messages (>= 25 chars, so short human pings
 * like "oi"/"ok" are never blocked) and rapid bot-vs-bot ping-pong bursts.
 */
export function detectConversationLoop(params: {
  currentText: string;
  recentMessages: readonly RecentConversationMessage[];
  nowMs?: number;
  skipBurstCheck?: boolean;
}): BotGuardVerdict {
  const nowMs = params.nowMs ?? Date.now();
  const normalizedCurrent = normalizeBotGuardText(params.currentText);

  const window10m = params.recentMessages
    .map((m) => ({
      ...m,
      ts: Date.parse(m.created_at),
    }))
    .filter((m) => Number.isFinite(m.ts) && nowMs - m.ts <= 10 * 60_000)
    .sort((a, b) => a.ts - b.ts);

  // 1) Long message repeated identically (or >= 90% similar) within 10 minutes
  if (normalizedCurrent.length >= 25) {
    const currentTokens = tokenizeWords(normalizedCurrent);
    for (const prev of window10m) {
      if (prev.direction !== "inbound") continue;
      const normalizedPrev = normalizeBotGuardText(prev.content);
      if (!normalizedPrev) continue;

      if (normalizedPrev === normalizedCurrent) {
        return {
          blocked: true,
          kind: "repeated_message",
          reason: "Mensagem automática idêntica repetida em sequência",
        };
      }

      if (currentTokens.size >= 5) {
        const prevTokens = tokenizeWords(normalizedPrev);
        if (prevTokens.size >= 5 && jaccardSimilarity(currentTokens, prevTokens) >= 0.9) {
          return {
            blocked: true,
            kind: "repeated_message",
            reason: "Mensagem quase idêntica repetida em loop",
          };
        }
      }
    }
  }

  // 2) Rapid alternating ping-pong burst within 2 minutes (bot-vs-bot speed only: 8+ each side, <6s avg gap)
  if (params.skipBurstCheck) {
    return { blocked: false };
  }

  const window2m = window10m.filter((m) => nowMs - m.ts <= 2 * 60_000);
  if (window2m.length >= 16) {
    // Only analyze messages strictly after the last human reply
    let startIdx = 0;
    for (let i = window2m.length - 1; i >= 0; i -= 1) {
      const msg = window2m[i];
      if (msg && msg.sender_type === "human") {
        startIdx = i + 1;
        break;
      }
    }

    const slice = window2m.slice(startIdx);
    const aiCount = slice.filter(
      (m) => m.direction === "outbound" && m.sender_type === "ai",
    ).length;
    const inboundCount = slice.filter((m) => m.direction === "inbound").length;

    if (aiCount >= 8 && inboundCount >= 8) {
      const first = slice[0];
      const last = slice[slice.length - 1];
      const avgGapMs =
        first && last && slice.length > 1 ? (last.ts - first.ts) / (slice.length - 1) : 60_000;
      if (avgGapMs < 6_000) {
        return {
          blocked: true,
          kind: "ping_pong_burst",
          reason: `Loop extremo detectado (${inboundCount} entradas e ${aiCount} respostas IA em menos de 2 min)`,
        };
      }
    }
  }

  return { blocked: false };
}

/**
 * Layer 3: Recognizes the explicit AI silence token so the agent can stay silent
 * instead of replying to another bot or generating a greeting/closing ping-pong.
 */
export function parseSilentAiDirective(
  text: string,
): { silent: false } | { silent: true; isBot: boolean } {
  const trimmed = text.trim();
  if (!trimmed) return { silent: false };

  const match = trimmed.match(/^\[NAO_RESPONDER(?::([a-z0-9_-]+))?\]$/i);
  if (match) {
    return {
      silent: true,
      isBot: (match[1] || "").toLowerCase() === "bot",
    };
  }

  // Also tolerate when the model outputs the directive on its own line with surrounding backticks/whitespace
  const stripped = trimmed.replace(/[`*_\s]+/g, "");
  const looseMatch = stripped.match(/^\[NAO_RESPONDER(?::([a-z0-9_-]+))?\]$/i);
  if (looseMatch) {
    return {
      silent: true,
      isBot: (looseMatch[1] || "").toLowerCase() === "bot",
    };
  }

  return { silent: false };
}

export function isSamePhoneLast8(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const da = (a ?? "").replace(/\D/g, "");
  const db = (b ?? "").replace(/\D/g, "");
  if (da.length < 8 || db.length < 8) return false;
  return da.slice(-8) === db.slice(-8);
}

export function isOwnerSelfChatConversation(params: {
  contactPhone: string | null | undefined;
  contactJid: string | null | undefined;
  instancePhone: string | null | undefined;
  ownerNotifyPhone?: string | null | undefined;
}): boolean {
  const jid = (params.contactJid ?? "").trim().toLowerCase();
  if (jid.endsWith("@g.us") || jid.endsWith("@broadcast")) return false;
  if (isSamePhoneLast8(params.contactPhone, params.instancePhone)) return true;
  if (
    !params.instancePhone?.trim() &&
    isSamePhoneLast8(params.contactPhone, params.ownerNotifyPhone)
  ) {
    return true;
  }
  return false;
}

/**
 * Decides whether sending a manual reply from the Web Inbox should auto-pause
 * the bot on that conversation. Owner self-chats and groups must NEVER auto-pause.
 */
export function shouldAutoPauseOnManualInboxReply(params: {
  contactPhone: string | null | undefined;
  contactJid: string | null | undefined;
  instancePhone: string | null | undefined;
  ownerNotifyPhone?: string | null | undefined;
  pausarBot?: boolean;
}): boolean {
  if (params.pausarBot !== true) return false;
  const jid = (params.contactJid ?? "").trim().toLowerCase();
  if (jid.endsWith("@g.us") || jid.endsWith("@broadcast")) return false;
  if (isOwnerSelfChatConversation(params)) return false;
  return true;
}
