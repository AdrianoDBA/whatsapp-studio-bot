import { describe, expect, it } from "vitest";
import {
  formatAgentSignature,
  formatHistoryForMultiAgent,
  type InstanceTeamMember,
  matchDeterministicRule,
  matchExplicitAgentSwitch,
  normalizeRoutingText,
  parseKeywordsCsv,
  shouldResetSpecialistToEntry,
} from "../lib/whatsapp/routing";

function makeMember(overrides: Partial<InstanceTeamMember> = {}): InstanceTeamMember {
  return {
    id: "m-1",
    instanceId: "inst-1",
    agentId: "agent-fin",
    agentSlug: "financeiro",
    agentName: "Financeiro",
    agentDescription: "Boletos e cobranças",
    role: "specialist",
    routingHint: "Acionar para boletos, Pix e segunda via",
    keywords: ["boleto", "fatura", "pix"],
    contactCategories: ["fornecedor"],
    priority: 10,
    isEnabled: true,
    status: "active",
    signatureEnabled: true,
    signatureLabel: "Lucas • Financeiro",
    ...overrides,
  };
}

describe("lib/whatsapp/routing", () => {
  it("normalizes accents and whitespace cleanly", () => {
    expect(normalizeRoutingText("  Olá,   segunda via do Cartão! ")).toBe(
      "ola, segunda via do cartao!",
    );
  });

  it("parses and deduplicates keywords CSV safely", () => {
    expect(parseKeywordsCsv("Boleto, PIX, boleto; Nota Fiscal\nFatura, a")).toEqual([
      "boleto",
      "pix",
      "nota fiscal",
      "fatura",
    ]);
  });

  describe("shouldResetSpecialistToEntry", () => {
    it("returns false when already at entry agent or reset disabled", () => {
      expect(
        shouldResetSpecialistToEntry({
          activeAgentId: "entry-1",
          entryAgentId: "entry-1",
          previousMessageAt: "2026-01-01T00:00:00Z",
          inactivityResetHours: 12,
          now: new Date("2026-01-02T00:00:00Z"),
        }),
      ).toBe(false);

      expect(
        shouldResetSpecialistToEntry({
          activeAgentId: "spec-1",
          entryAgentId: "entry-1",
          previousMessageAt: "2026-01-01T00:00:00Z",
          inactivityResetHours: 0,
          now: new Date("2026-01-02T00:00:00Z"),
        }),
      ).toBe(false);
    });

    it("returns false before window expires and true at/after expiration", () => {
      expect(
        shouldResetSpecialistToEntry({
          activeAgentId: "spec-1",
          entryAgentId: "entry-1",
          previousMessageAt: "2026-01-01T10:00:00Z",
          inactivityResetHours: 12,
          now: new Date("2026-01-01T21:59:00Z"),
        }),
      ).toBe(false);

      expect(
        shouldResetSpecialistToEntry({
          activeAgentId: "spec-1",
          entryAgentId: "entry-1",
          previousMessageAt: "2026-01-01T10:00:00Z",
          inactivityResetHours: 12,
          now: new Date("2026-01-01T22:00:00Z"),
        }),
      ).toBe(true);
    });
  });

  describe("matchDeterministicRule", () => {
    const team: InstanceTeamMember[] = [
      makeMember({
        id: "m-entry",
        agentId: "agent-entry",
        agentSlug: "atendimento",
        agentName: "Secretária Karen",
        role: "entry",
        priority: 0,
        keywords: ["ola"],
        contactCategories: ["cliente"],
      }),
      makeMember({
        id: "m-suporte",
        agentId: "agent-sup",
        agentSlug: "suporte",
        agentName: "Suporte",
        priority: 20,
        keywords: ["erro", "nao abre", "orcamento"],
        contactCategories: ["trabalho"],
      }),
      makeMember({
        id: "m-fin",
        agentId: "agent-fin",
        agentSlug: "financeiro",
        agentName: "Financeiro",
        priority: 10,
        keywords: ["boleto", "pix", "orcamento"],
        contactCategories: ["fornecedor"],
      }),
    ];

    it("never routes personal contacts (family/friend/colleague) to specialists", () => {
      for (const cat of ["familiar", "familia", "amigo", "colega"]) {
        const blockedByMode = matchDeterministicRule({
          messageText: "Preciso do boleto e do pix agora",
          contactCategory: cat,
          isPersonalContactMode: true,
          team,
        });
        expect(blockedByMode).toBeNull();
      }

      const teamWithProtectedCategories: InstanceTeamMember[] = [
        ...team,
        makeMember({
          id: "m-fam",
          agentId: "agent-fam",
          agentSlug: "haward",
          agentName: "Haward",
          priority: 1,
          keywords: [],
          contactCategories: ["familiar", "colega"],
        }),
      ];

      expect(
        matchDeterministicRule({
          messageText: "Oi",
          contactCategory: "familiar",
          isPersonalContactMode: false,
          team: teamWithProtectedCategories,
        }),
      ).toBeNull();
      expect(
        matchDeterministicRule({
          messageText: "Oi",
          contactCategory: "colega",
          isPersonalContactMode: false,
          team: teamWithProtectedCategories,
        }),
      ).toBeNull();
    });

    it("matches contact category before keywords using priority order", () => {
      const match = matchDeterministicRule({
        messageText: "Oi, deu um erro no sistema",
        contactCategory: "fornecedor",
        isPersonalContactMode: false,
        team,
      });
      expect(match?.matchedBy).toBe("contact_category");
      expect(match?.member.agentSlug).toBe("financeiro");
    });

    it("matches normalized keywords with accent folding and respects priority", () => {
      const match = matchDeterministicRule({
        messageText: "Quero um orçamento para hoje",
        contactCategory: "cliente",
        isPersonalContactMode: false,
        team,
      });
      expect(match?.matchedBy).toBe("keyword");
      expect(match?.matchedValue).toBe("orcamento");
      expect(match?.member.agentSlug).toBe("financeiro");
    });

    it("avoids substring false positives like pixel matching pix", () => {
      const match = matchDeterministicRule({
        messageText: "Qual a resolução em pixel da câmera?",
        contactCategory: null,
        isPersonalContactMode: false,
        team,
      });
      expect(match).toBeNull();
    });

    it("skips paused/disabled specialists", () => {
      const pausedTeam = team.map((m) =>
        m.agentSlug === "financeiro" ? { ...m, status: "draft" } : m,
      );
      const match = matchDeterministicRule({
        messageText: "Quero meu boleto",
        isPersonalContactMode: false,
        team: pausedTeam,
      });
      expect(match).toBeNull();
    });
  });

  describe("formatAgentSignature", () => {
    it("prefixes message when enabled and prevents double signature", () => {
      const signed = formatAgentSignature({
        text: "Seu boleto vence amanhã.",
        signatureEnabled: true,
        signatureLabel: "Lucas • Financeiro",
        agentName: "Financeiro",
      });
      expect(signed).toBe("*Lucas • Financeiro*\nSeu boleto vence amanhã.");

      const alreadySigned = formatAgentSignature({
        text: "*Lucas • Financeiro*\nJá enviado!",
        signatureEnabled: true,
        signatureLabel: "Lucas • Financeiro",
        agentName: "Financeiro",
      });
      expect(alreadySigned).toBe("*Lucas • Financeiro*\nJá enviado!");
    });

    it("returns original text when signature is disabled", () => {
      expect(
        formatAgentSignature({
          text: "Olá!",
          signatureEnabled: false,
          signatureLabel: "Lucas",
          agentName: "Financeiro",
        }),
      ).toBe("Olá!");
    });
  });

  describe("formatHistoryForMultiAgent", () => {
    it("labels responses from other agents without relabeling the current agent", () => {
      const formatted = formatHistoryForMultiAgent({
        currentAgentId: "agent-fin",
        messages: [
          { direction: "inbound", content: "Oi" },
          {
            direction: "outbound",
            content: "Oi! Vou te passar para o financeiro.",
            agent_id: "agent-entry",
            agent_name: "Secretária Karen",
          },
          {
            direction: "outbound",
            content: "Aqui é o financeiro, já gerei seu Pix.",
            agent_id: "agent-fin",
            agent_name: "Lucas • Financeiro",
          },
        ],
      });

      expect(formatted).toEqual([
        { role: "user", content: "Oi" },
        {
          role: "assistant",
          content: "[Secretária Karen]: Oi! Vou te passar para o financeiro.",
        },
        {
          role: "assistant",
          content: "Aqui é o financeiro, já gerei seu Pix.",
        },
      ]);
    });
  });

  describe("matchExplicitAgentSwitch", () => {
    const teamWithNames: InstanceTeamMember[] = [
      makeMember({
        id: "m-entry",
        agentId: "ag-clara",
        agentSlug: "atendimento",
        agentName: "Secretária Clara",
        signatureLabel: "Clara — Atendimento",
        role: "entry",
        priority: 0,
      }),
      makeMember({
        id: "m-sales",
        agentId: "ag-marcos",
        agentSlug: "consultor-saas",
        agentName: "Marcos",
        signatureLabel: "Marcos — Vendas",
        role: "specialist",
        priority: 15,
      }),
      makeMember({
        id: "m-eng",
        agentId: "ag-bruno",
        agentSlug: "bruno",
        agentName: "Bruno",
        signatureLabel: "Bruno — Engenharia",
        role: "specialist",
        priority: 20,
      }),
    ];

    it("retorna para a recepção quando o cliente chama pelo nome ou pede recepção", () => {
      expect(
        matchExplicitAgentSwitch({
          messageText: "Clara",
          currentAgentId: "ag-bruno",
          isPersonalContactMode: false,
          team: teamWithNames,
        })?.member.agentId,
      ).toBe("ag-clara");

      expect(
        matchExplicitAgentSwitch({
          messageText: "Quero falar com a Clara",
          currentAgentId: "ag-bruno",
          isPersonalContactMode: false,
          team: teamWithNames,
        })?.member.agentId,
      ).toBe("ag-clara");

      expect(
        matchExplicitAgentSwitch({
          messageText: "Quero voltar pra recepção",
          currentAgentId: "ag-bruno",
          isPersonalContactMode: false,
          team: teamWithNames,
        })?.member.agentId,
      ).toBe("ag-clara");
    });

    it("troca diretamente de um especialista para outro quando chamado pelo nome", () => {
      expect(
        matchExplicitAgentSwitch({
          messageText: "Passa pro Marcos por favor",
          currentAgentId: "ag-bruno",
          isPersonalContactMode: false,
          team: teamWithNames,
        })?.member.agentId,
      ).toBe("ag-marcos");

      expect(
        matchExplicitAgentSwitch({
          messageText: "Marcos?",
          currentAgentId: "ag-bruno",
          isPersonalContactMode: false,
          team: teamWithNames,
        })?.member.agentId,
      ).toBe("ag-marcos");

      expect(
        matchExplicitAgentSwitch({
          messageText: "Chame a Clara",
          currentAgentId: "ag-bruno",
          isPersonalContactMode: false,
          team: teamWithNames,
        })?.member.agentId,
      ).toBe("ag-clara");

      expect(
        matchExplicitAgentSwitch({
          messageText: "Pode chamar o Marcos por favor",
          currentAgentId: "ag-bruno",
          isPersonalContactMode: false,
          team: teamWithNames,
        })?.member.agentId,
      ).toBe("ag-marcos");

      expect(
        matchExplicitAgentSwitch({
          messageText: "Quero a Clara",
          currentAgentId: "ag-bruno",
          isPersonalContactMode: false,
          team: teamWithNames,
        })?.member.agentId,
      ).toBe("ag-clara");

      expect(
        matchExplicitAgentSwitch({
          messageText: "eu quero falar com o Marcos",
          currentAgentId: "ag-clara",
          isPersonalContactMode: false,
          team: teamWithNames,
        })?.member.agentId,
      ).toBe("ag-marcos");

      expect(
        matchExplicitAgentSwitch({
          messageText: "falar com Markos agora",
          currentAgentId: "ag-clara",
          isPersonalContactMode: false,
          team: teamWithNames,
        })?.member.agentId,
      ).toBe("ag-marcos");

      expect(
        matchExplicitAgentSwitch({
          messageText: "quero falar com o vendedor Marcos",
          currentAgentId: "ag-clara",
          isPersonalContactMode: false,
          team: teamWithNames,
        })?.member.agentId,
      ).toBe("ag-marcos");
    });

    it("permite troca explícita quando contato pessoal chama especialista e ignora mensagens normais", () => {
      expect(
        matchExplicitAgentSwitch({
          messageText: "Qual a arquitetura recomendada para a API?",
          currentAgentId: "ag-bruno",
          isPersonalContactMode: false,
          team: teamWithNames,
        }),
      ).toBeNull();

      expect(
        matchExplicitAgentSwitch({
          messageText: "Quero falar com o Marcos",
          currentAgentId: "ag-clara",
          isPersonalContactMode: true,
          team: teamWithNames,
        })?.member.agentId,
      ).toBe("ag-marcos");

      expect(
        matchExplicitAgentSwitch({
          messageText: "ok Bruno quero falar com o Marcos",
          currentAgentId: "ag-marcos",
          isPersonalContactMode: false,
          team: teamWithNames,
        }),
      ).toBeNull();

      expect(
        matchExplicitAgentSwitch({
          messageText: "ok Bruno quero falar com o Marcos",
          currentAgentId: "ag-bruno",
          isPersonalContactMode: false,
          team: teamWithNames,
        })?.member.agentId,
      ).toBe("ag-marcos");
    });
  });
});
