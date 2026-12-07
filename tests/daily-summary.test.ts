import { describe, expect, it } from "vitest";
import {
  type DailySummarySnapshot,
  formatarResumoDiarioTexto,
} from "@/lib/automation/daily-summary";

describe("formatarResumoDiarioTexto", () => {
  it("formats conversations, pending handoffs, appointments, records, and Mac tasks cleanly", () => {
    const snap: DailySummarySnapshot = {
      dataReferenciaBr: "04/12/2026",
      conversasAtivasHoje: 2,
      mensagensRecebidasHoje: 9,
      mensagensEnviadasHoje: 11,
      aguardandoHumano: 1,
      agendamentosProximos: 1,
      registrosCriadosHoje: 1,
      tarefasComputadorHoje: { total: 3, succeeded: 2, failed: 1 },
      conversas: [
        {
          contactName: "Maria Silva",
          contactPhone: "5511999990001",
          leadStage: "orcamento",
          botPaused: true,
          handoffStatus: "requested",
          lastMessagePreview: "Quero falar sobre arquitetura RAG",
          lastMessageAt: "2026-12-04T15:00:00Z",
        },
      ],
      agendamentos: [
        {
          clientName: "Carlos Souza",
          serviceName: "Consultoria IA",
          scheduledDate: "2026-12-04",
          scheduledTime: "16:30:00",
          status: "confirmed",
        },
      ],
      registros: [
        {
          recordType: "lead",
          title: "Projeto RAG Corporativo",
          status: "pendente",
          contactName: "Maria Silva",
        },
      ],
    };

    const texto = formatarResumoDiarioTexto(snap);
    expect(texto).toContain("Resumo Diário dos Atendimentos — 04/12/2026");
    expect(texto).toContain("*Conversas ativas hoje:* 2");
    expect(texto).toContain("9 recebida(s) | 11 enviada(s)");
    expect(texto).toContain("*Maria Silva* 🟡 [Humano]");
    expect(texto).toContain("04/12/2026 às 16:30 · *Carlos Souza* (Consultoria IA)");
    expect(texto).toContain("[lead] Projeto RAG Corporativo (pendente)");
    expect(texto).toContain("*Tarefas no Mac hoje:* 3 (2 ok, 1 falha)");
  });

  it("produces calm zero-activity message when no events occurred", () => {
    const empty: DailySummarySnapshot = {
      dataReferenciaBr: "04/12/2026",
      conversasAtivasHoje: 0,
      mensagensRecebidasHoje: 0,
      mensagensEnviadasHoje: 0,
      aguardandoHumano: 0,
      agendamentosProximos: 0,
      registrosCriadosHoje: 0,
      tarefasComputadorHoje: { total: 0, succeeded: 0, failed: 0 },
      conversas: [],
      agendamentos: [],
      registros: [],
    };

    const texto = formatarResumoDiarioTexto(empty);
    expect(texto).toContain("Nenhum atendimento novo registrado hoje");
  });
});
