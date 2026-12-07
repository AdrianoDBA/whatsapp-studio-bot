import { describe, expect, it, vi } from "vitest";
import { type Acoes, criarAcoes, type PassoDeAcao } from "@/lib/agents/acoes";
import { enviarCanalWhatsapp } from "@/lib/agents/tools/enviar-canal-whatsapp";
import { executarTarefaComputador } from "@/lib/agents/tools/executar-tarefa-computador";
import { entregaDeEntradaSchema, entregarResultado, entregaSchema } from "@/lib/automation/entrega";
import {
  formatChannelMessage,
  normalizeChannelCode,
  normalizeTargetJid,
  splitLongWhatsAppMessage,
} from "@/lib/whatsapp/channels";

describe("whatsapp multi-window channel formatting & helpers", () => {
  it("normalizes channel codes to uppercase slug tokens", () => {
    expect(normalizeChannelCode("  mac ops alertas! ")).toBe("MAC-OPS-ALERTAS");
    expect(normalizeChannelCode("IA Lab & Matemática")).toBe("IA-LAB-MATEMATICA");
    expect(normalizeChannelCode("DADOS-ETL")).toBe("DADOS-ETL");
  });

  it("normalizes phone numbers and group IDs into valid JIDs", () => {
    expect(normalizeTargetJid("120363000111222@g.us", "group")).toBe("120363000111222@g.us");
    expect(normalizeTargetJid("120363000111222", "group")).toBe("120363000111222@g.us");
    expect(normalizeTargetJid("+55 (11) 99999-8888", "contact")).toBe(
      "5511999998888@s.whatsapp.net",
    );
  });

  it("formats agent signature and priority tags cleanly", () => {
    const infoMsg = formatChannelMessage({
      prefix: "🖥️ [Guardião do Mac]",
      channelCode: "MAC-OPS",
      priority: "info",
      message: "CPU em 12%, containers saudáveis.",
    });
    expect(infoMsg).toBe("*🖥️ [Guardião do Mac]*\nCPU em 12%, containers saudáveis.");

    const critMsg = formatChannelMessage({
      agentName: "Monitor IoT",
      channelCode: "IOT-LAB",
      priority: "critico",
      message: "Temperatura do motor atingiu 88°C.",
    });
    expect(critMsg).toContain("*[Monitor IoT • IOT-LAB]* — 🚨 *CRÍTICO*");
    expect(critMsg).toContain("Temperatura do motor atingiu 88°C.");
  });

  it("splits long reports cleanly without dropping content", () => {
    const line = "Linha de relatório número ";
    const text = Array.from({ length: 80 }, (_, i) => `${line}${i}`).join("\n");
    const chunks = splitLongWhatsAppMessage(text, 400);
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks) {
      expect(c.length).toBeLessThanOrEqual(400);
    }
    expect(chunks.join("\n")).toBe(text);
  });
});

describe("ctx.acao multi-window & local computer dry-run behavior", () => {
  it("simulates canalWhatsApp in ensaio mode and records trace without calling gateway", async () => {
    const passos: PassoDeAcao[] = [];
    const enviarCanalWhatsApp = vi.fn(async () => ({ ok: true as const, detalhe: "sent" }));
    const acoes = criarAcoes({
      modo: "ensaio",
      organizationId: "00000000-0000-0000-0000-000000000010",
      registrar: async (p) => {
        passos.push(p);
      },
      enviarCanalWhatsApp,
    });

    const res = await acoes.canalWhatsApp?.({
      canal: "MAC-OPS",
      prioridade: "alerta",
      mensagem: "Disco em 85%",
    });

    expect(res?.ok).toBe(true);
    if (res?.ok) {
      expect(res.simulado).toBe(true);
      expect(res.detalhe).toContain("MAC-OPS");
    }
    expect(enviarCanalWhatsApp).not.toHaveBeenCalled();
    expect(passos[0]?.acao).toBe("canal_whatsapp");
    expect(passos[0]?.simulado).toBe(true);
  });

  it("handles entrega tipo whatsapp_canal in schemas and entregarResultado", async () => {
    expect(entregaSchema.safeParse({ tipo: "whatsapp_canal", canal: "MAC-OPS" }).success).toBe(
      true,
    );
    expect(
      entregaDeEntradaSchema.safeParse({ tipo: "whatsapp_canal", canal: "DADOS-ETL" }).success,
    ).toBe(true);

    const canalMock = vi.fn<NonNullable<Acoes["canalWhatsApp"]>>(async () => ({
      ok: true as const,
      simulado: false as const,
    }));
    const acoes: Acoes = {
      email: vi.fn(async () => ({ ok: true as const, simulado: false as const })),
      http: vi.fn(async () => ({ ok: true as const, simulado: false as const })),
      canalWhatsApp: canalMock,
    };

    const res = await entregarResultado({
      entrega: { tipo: "whatsapp_canal", canal: "IA-LAB" },
      acoes,
      output: "3 novos PDFs indexados.",
      nomeDaAutomacao: "Sync RAG",
      linkDaExecucao: "https://app.local/exec/1",
    });

    expect(res.ok).toBe(true);
    expect(canalMock).toHaveBeenCalledTimes(1);
    expect(canalMock.mock.calls[0]?.[0]).toMatchObject({ canal: "IA-LAB" });
  });

  it("exposes valid ToolSpec contracts for enviar-canal-whatsapp and executar-tarefa-computador", () => {
    expect(enviarCanalWhatsapp.id).toBe("enviar-canal-whatsapp");
    expect(enviarCanalWhatsapp.age).toBe(true);
    expect(enviarCanalWhatsapp.requiresRole).toEqual(["owner", "admin"]);

    expect(executarTarefaComputador.id).toBe("executar-tarefa-computador");
    expect(executarTarefaComputador.age).toBe(true);
    expect(executarTarefaComputador.requiresRole).toEqual(["owner"]);
  });
});
