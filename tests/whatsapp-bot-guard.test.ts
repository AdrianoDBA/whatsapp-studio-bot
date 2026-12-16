import { afterEach, describe, expect, it, vi } from "vitest";
import {
  detectAutomatedBotSignature,
  detectConversationLoop,
  isOwnerSelfChatConversation,
  normalizeBotGuardText,
  parseSilentAiDirective,
  type RecentConversationMessage,
  shouldAutoPauseOnManualInboxReply,
} from "@/lib/whatsapp/bot-guard";
import {
  agendarRespostaComDebounce,
  cancelarDebounceWhatsApp,
  clearWhatsAppDebounceForTests,
} from "@/lib/whatsapp/debounce";
import { parseOwnerChatCommand } from "@/lib/whatsapp/owner-chat-commands";
import { buildSecretaryPrompt } from "@/lib/whatsapp/secretary-prompt";

afterEach(() => {
  clearWhatsAppDebounceForTests();
  vi.useRealTimers();
});

describe("Protecao Anti-Bot / Anti-Loop (3 camadas)", () => {
  it("normaliza acentos e espacos no texto de entrada", () => {
    expect(normalizeBotGuardText("  Mensagem   Automática!  ")).toBe("mensagem automatica!");
  });

  it("Camada 1: detecta assinaturas de bot e menus URA sem bloquear clientes humanos", () => {
    expect(
      detectAutomatedBotSignature(
        "Esta é uma mensagem automática. Por favor, não responda a esta mensagem.",
      ).blocked,
    ).toBe(true);

    expect(
      detectAutomatedBotSignature(
        "Entendemos. Se precisar de algo sobre o seu cadastro ou atendimento, é só falar por aqui.",
      ).blocked,
    ).toBe(true);

    expect(
      detectAutomatedBotSignature(
        "Olá! Escolha uma opção:\n1 - Financeiro\n2 - Suporte\n3 - Vendas",
      ).blocked,
    ).toBe(true);

    expect(
      detectAutomatedBotSignature("Oi, tudo bem? Quanto custa o orçamento para sexta-feira?")
        .blocked,
    ).toBe(false);

    expect(
      detectAutomatedBotSignature("Qual o número de protocolo do meu agendamento?").blocked,
    ).toBe(false);

    expect(detectAutomatedBotSignature("Ok, obrigado!").blocked).toBe(false);
  });

  it("Camada 2: bloqueia repeticao longa (>=25 chars) e protege cumprimentos curtos humanos", () => {
    const nowMs = Date.UTC(2026, 11, 14, 15, 0, 0);
    const iso = (secAgo: number) => new Date(nowMs - secAgo * 1000).toISOString();

    const longCanned = "Protocolo registrado. Nosso sistema retornará em breve por aqui.";
    const recentWithRepeat: RecentConversationMessage[] = [
      {
        direction: "inbound",
        sender_type: "contact",
        content: longCanned,
        created_at: iso(40),
      },
      {
        direction: "outbound",
        sender_type: "ai",
        content: "Certo, ficamos à disposição!",
        created_at: iso(30),
      },
    ];

    const verdictRepeat = detectConversationLoop({
      currentText: longCanned,
      recentMessages: recentWithRepeat,
      nowMs,
    });
    expect(verdictRepeat.blocked).toBe(true);
    if (verdictRepeat.blocked) {
      expect(verdictRepeat.kind).toBe("repeated_message");
    }

    // Short human greetings repeated twice must NEVER be blocked
    const recentShort: RecentConversationMessage[] = [
      {
        direction: "inbound",
        sender_type: "contact",
        content: "Oi",
        created_at: iso(45),
      },
    ];
    expect(
      detectConversationLoop({
        currentText: "Oi",
        recentMessages: recentShort,
        nowMs,
      }).blocked,
    ).toBe(false);
  });

  it("Camada 2: bloqueia apenas loop extremo de robô (<6s, 8+ trocas em 2min), protege humanos e contatos pessoais", () => {
    const nowMs = Date.UTC(2026, 11, 14, 15, 0, 0);
    const iso = (secAgo: number) => new Date(nowMs - secAgo * 1000).toISOString();

    // Conversa humana normal (4 trocas em ~2 min com intervalo de 15s) NÃO deve ser bloqueada
    const normalHumanChat: RecentConversationMessage[] = [
      { direction: "inbound", sender_type: "contact", content: "Oi", created_at: iso(110) },
      { direction: "outbound", sender_type: "ai", content: "Olá!", created_at: iso(100) },
      {
        direction: "inbound",
        sender_type: "contact",
        content: "Quero saber preço",
        created_at: iso(85),
      },
      { direction: "outbound", sender_type: "ai", content: "Temos planos...", created_at: iso(75) },
      { direction: "inbound", sender_type: "contact", content: "Tem teste?", created_at: iso(60) },
      { direction: "outbound", sender_type: "ai", content: "Sim!", created_at: iso(50) },
      {
        direction: "inbound",
        sender_type: "contact",
        content: "Qual dia livre?",
        created_at: iso(35),
      },
      { direction: "outbound", sender_type: "ai", content: "Terça às 14h.", created_at: iso(20) },
    ];
    expect(
      detectConversationLoop({
        currentText: "Fechado",
        recentMessages: normalHumanChat,
        nowMs,
      }).blocked,
    ).toBe(false);

    // Loop extremo de robô-vs-robô: 8+ entradas e 8+ saídas IA em <2 min com intervalo médio <6s
    const extremePingPong: RecentConversationMessage[] = [];
    for (let i = 0; i < 8; i += 1) {
      const sec = 80 - i * 10;
      extremePingPong.push(
        {
          direction: "inbound",
          sender_type: "contact",
          content: `Auto item ${i}`,
          created_at: iso(sec),
        },
        {
          direction: "outbound",
          sender_type: "ai",
          content: `Auto reply ${i}`,
          created_at: iso(sec - 4),
        },
      );
    }

    const burstVerdict = detectConversationLoop({
      currentText: "Auto item 8",
      recentMessages: extremePingPong,
      nowMs,
    });
    expect(burstVerdict.blocked).toBe(true);
    if (burstVerdict.blocked) {
      expect(burstVerdict.kind).toBe("ping_pong_burst");
    }

    // Contatos pessoais têm skipBurstCheck = true
    expect(
      detectConversationLoop({
        currentText: "Auto item 8",
        recentMessages: extremePingPong,
        nowMs,
        skipBurstCheck: true,
      }).blocked,
    ).toBe(false);

    // If a human agent intervened recently, earlier burst is reset
    const withHumanInMiddle: RecentConversationMessage[] = [
      ...extremePingPong.slice(0, 10),
      {
        direction: "outbound",
        sender_type: "human",
        content: "Oi, assumi aqui!",
        created_at: iso(32),
      },
      ...extremePingPong.slice(10),
    ];
    expect(
      detectConversationLoop({
        currentText: "Auto item 8",
        recentMessages: withHumanInMiddle,
        nowMs,
      }).blocked,
    ).toBe(false);
  });

  it("Camada 3: reconhece diretiva de silencio [NAO_RESPONDER] e [NAO_RESPONDER:bot]", () => {
    expect(parseSilentAiDirective("[NAO_RESPONDER]")).toEqual({ silent: true, isBot: false });
    expect(parseSilentAiDirective("  [NAO_RESPONDER:bot]  ")).toEqual({
      silent: true,
      isBot: true,
    });
    expect(parseSilentAiDirective("Olá! Como posso ajudar?")).toEqual({ silent: false });
  });

  it("cancela debounce pendente quando o dono assume manualmente a conversa", async () => {
    vi.useFakeTimers();
    const task = vi.fn();

    agendarRespostaComDebounce("org1:5511999990001", 3500, task);
    const canceled = cancelarDebounceWhatsApp("org1:5511999990001");
    expect(canceled).toBe(true);

    await vi.advanceTimersByTimeAsync(5000);
    expect(task).not.toHaveBeenCalled();
    expect(cancelarDebounceWhatsApp("org1:5511999990001")).toBe(false);
  });

  it("interpreta comandos silenciosos do self-chat (/bot, /pausar, /silenciar, /pausados)", () => {
    expect(parseOwnerChatCommand("/bot Clara")).toEqual({
      kind: "resume_bot",
      target: "Clara",
    });
    expect(parseOwnerChatCommand("/pausar 5511999990001 30m")).toEqual({
      kind: "pause_bot",
      target: "5511999990001",
      durationMinutes: 30,
    });
    expect(parseOwnerChatCommand("/pausar Clara Silva 2h")).toEqual({
      kind: "pause_bot",
      target: "Clara Silva",
      durationMinutes: 120,
    });
    expect(parseOwnerChatCommand("/silenciar 5511999990002")).toEqual({
      kind: "silence_forever",
      target: "5511999990002",
    });
    expect(parseOwnerChatCommand("/pausados")).toEqual({ kind: "list_paused" });
    expect(parseOwnerChatCommand("Oi, tudo bem?")).toBeNull();
  });

  it("instrui o prompt da secretaria a usar [NAO_RESPONDER:bot] contra robos externos e nunca silenciar o dono", () => {
    const prompt = buildSecretaryPrompt({
      assistantName: "Assistente",
      companyName: "Empresa Exemplo",
    });
    expect(prompt).toContain("[NAO_RESPONDER:bot]");
    expect(prompt).toContain("[NAO_RESPONDER]");
    expect(prompt).toContain("NUNCA responda `[NAO_RESPONDER]`");
  });

  it("nunca auto-pausa a auto-conversa do dono nem grupos ao enviar pela Inbox", () => {
    // Self-chat must NEVER auto-pause even with pausarBot: true
    expect(
      isOwnerSelfChatConversation({
        contactPhone: "5511999990001",
        contactJid: "12345678901234@lid",
        instancePhone: "5511999990001",
        ownerNotifyPhone: "5511999990001",
      }),
    ).toBe(true);
    expect(
      shouldAutoPauseOnManualInboxReply({
        contactPhone: "5511999990001",
        contactJid: "12345678901234@lid",
        instancePhone: "5511999990001",
        ownerNotifyPhone: "5511999990001",
        pausarBot: true,
      }),
    ).toBe(false);

    // Group chats must NEVER auto-pause even with pausarBot: true
    expect(
      shouldAutoPauseOnManualInboxReply({
        contactPhone: "120363000000000",
        contactJid: "120363000000000@g.us",
        instancePhone: "5511999990001",
        pausarBot: true,
      }),
    ).toBe(false);

    // Normal external customer chats DO auto-pause when pausarBot: true
    expect(
      shouldAutoPauseOnManualInboxReply({
        contactPhone: "5511988887777",
        contactJid: "5511988887777@s.whatsapp.net",
        instancePhone: "5511999990001",
        pausarBot: true,
      }),
    ).toBe(true);
    expect(
      shouldAutoPauseOnManualInboxReply({
        contactPhone: "5511988887777",
        contactJid: "5511988887777@s.whatsapp.net",
        instancePhone: "5511999990001",
        pausarBot: false,
      }),
    ).toBe(false);
  });
});
