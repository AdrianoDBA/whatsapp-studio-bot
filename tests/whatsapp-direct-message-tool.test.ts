import { describe, expect, it, vi } from "vitest";
import { criarAcoes, criarAcoesDoMotor, type PassoDeAcao } from "@/lib/agents/acoes";
import { atendimentoAgente } from "@/lib/agents/atendimento";
import { getTool, TOOL_REGISTRY } from "@/lib/agents/tools";
import { buildSecretaryPrompt } from "@/lib/whatsapp/secretary-prompt";
import {
  type ContactLookupCandidate,
  normalizeContactLookupText,
  resolveDirectWhatsAppCandidate,
} from "@/lib/whatsapp/send";

describe("Ferramenta enviar-mensagem-whatsapp e envio direto para contatos", () => {
  it("registra enviar-mensagem-whatsapp no TOOL_REGISTRY restrita ao owner e marcada como age: true", () => {
    const tool = getTool("enviar-mensagem-whatsapp");
    expect(tool).toBeDefined();
    expect(tool?.requiresRole).toEqual(["owner"]);
    expect(tool?.age).toBe(true);
    expect(TOOL_REGISTRY.filter((t) => t.id === "enviar-mensagem-whatsapp")).toHaveLength(1);
    expect(atendimentoAgente.tools).toContain("enviar-mensagem-whatsapp");
  });

  it("normaliza acentos e pontuacao na busca de contatos", () => {
    expect(normalizeContactLookupText("  Joao-Café ❤️  ")).toBe("joao cafe");
  });

  it("resolve contato pelo primeiro nome e mescla conversa ativa com agenda pelo telefone", () => {
    const candidates: ContactLookupCandidate[] = [
      {
        conversationId: "11111111-1111-4111-8111-111111111111",
        instanceId: "22222222-2222-4222-8222-222222222222",
        contactJid: "999888777666@lid",
        phone: "5511999990001",
        displayName: "Clara",
        aliases: ["Clara"],
      },
      {
        phone: "5511999990001",
        displayName: "Ana Clara Silva",
        aliases: ["Ana Clara Silva", "Clarinha", "Cliente VIP"],
      },
      {
        phone: "5511999990002",
        displayName: "Roberto Santos",
        aliases: ["Roberto Santos"],
      },
    ];

    const res = resolveDirectWhatsAppCandidate("Clara", candidates);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.candidate.contactJid).toBe("999888777666@lid");
      expect(res.candidate.conversationId).toBe("11111111-1111-4111-8111-111111111111");
      expect(res.candidate.aliases).toContain("Clarinha");
    }
  });

  it("resolve contato por apelido ou rotulo de parentesco e bloqueia grupos", () => {
    const candidates: ContactLookupCandidate[] = [
      {
        contactJid: "120363000000000@g.us",
        phone: "120363000000000@g.us",
        displayName: "Grupo da Familia",
        aliases: ["Familia"],
      },
      {
        contactJid: "5511999990003@s.whatsapp.net",
        phone: "5511999990003",
        displayName: "Helena Costa",
        aliases: ["Helena Costa", "Helena", "Mãe"],
      },
    ];

    const byNickname = resolveDirectWhatsAppCandidate("mãe", candidates);
    expect(byNickname.ok).toBe(true);
    if (byNickname.ok) {
      expect(byNickname.candidate.phone).toBe("5511999990003");
    }

    const blockedGroup = resolveDirectWhatsAppCandidate("Familia", candidates);
    expect(blockedGroup.ok).toBe(false);
  });

  it("recusa envio quando ha ambiguidade entre duas pessoas distintas", () => {
    const candidates: ContactLookupCandidate[] = [
      {
        phone: "5511999990010",
        displayName: "João Silva",
        aliases: ["João Silva"],
      },
      {
        phone: "5511999990011",
        displayName: "Maria Silva",
        aliases: ["Maria Silva"],
      },
    ];

    const res = resolveDirectWhatsAppCandidate("Silva", candidates);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain("mais de um contato parecido");
    }
  });

  it("devolve erro claro quando nenhum contato corresponde", () => {
    const res = resolveDirectWhatsAppCandidate("Contato Inexistente", []);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain("Não encontrei nenhum contato");
    }
  });

  it("simula envio em modo ensaio sem chamar envio real e recusa JID de grupo mesmo em ensaio", async () => {
    const passos: PassoDeAcao[] = [];
    const mockSend = vi.fn();

    const acoes = criarAcoes({
      modo: "ensaio",
      organizationId: "11111111-1111-4111-8111-111111111111",
      registrar: async (p) => {
        passos.push(p);
      },
      enviarMensagemWhatsAppContato: mockSend,
    });

    const dryRun = await acoes.mensagemWhatsAppContato?.({
      destinatario: "Clara",
      mensagem: "Sua mercadoria foi entregue hoje.",
    });
    expect(dryRun?.ok).toBe(true);
    if (dryRun?.ok) {
      expect(dryRun.simulado).toBe(true);
      expect(dryRun.detalhe).toContain("eu teria enviado uma mensagem no WhatsApp");
    }
    expect(mockSend).not.toHaveBeenCalled();
    expect(passos[0]?.acao).toBe("mensagem_whatsapp_contato");
    expect(passos[0]?.simulado).toBe(true);

    const groupAttempt = await acoes.mensagemWhatsAppContato?.({
      destinatario: "120363000000000@g.us",
      mensagem: "Oi grupo",
    });
    expect(groupAttempt?.ok).toBe(false);
  });

  it("bloqueia mensagemWhatsAppContato no motor quando allowLocalComputerTasks nao e true", async () => {
    const passos: PassoDeAcao[] = [];
    const acoes = criarAcoesDoMotor({
      modo: "real",
      organizationId: "11111111-1111-4111-8111-111111111111",
      supabase: {} as never,
      registrar: async (p) => {
        passos.push(p);
      },
      allowLocalComputerTasks: false,
    });

    const blocked = await acoes.mensagemWhatsAppContato?.({
      destinatario: "Clara",
      mensagem: "Tentativa por cliente externo",
    });
    expect(blocked?.ok).toBe(false);
    if (blocked && !blocked.ok) {
      expect(blocked.erro).toContain("Bloqueado por segurança");
    }
    expect(passos[0]?.erro).toContain("Bloqueado por segurança");
  });

  it("instrui a secretaria a usar enviar-mensagem-whatsapp e proibe mentir com salvar-registro", () => {
    const prompt = buildSecretaryPrompt({
      assistantName: "Assistente",
      companyName: "Empresa Exemplo",
    });
    expect(prompt).toContain("enviar-mensagem-whatsapp");
    expect(prompt).toContain("remetente_e_dono: true");
    expect(prompt).toContain("NUNCA use `salvar-registro`");
  });
});
