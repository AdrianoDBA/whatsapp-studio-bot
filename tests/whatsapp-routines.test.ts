import { describe, expect, it } from "vitest";
import {
  brazilDateTimeToUtcMs,
  estaNaJanelaLembrete,
  formatarMensagemFollowup,
  formatarMensagemLembrete,
} from "@/lib/automation/whatsapp-routines";

describe("rotinas automáticas de WhatsApp (24h, 2h e follow-up)", () => {
  it("dispara lembrete 24h apenas dentro da janela correta (UTC-3)", () => {
    // Reserva: 2026-11-30 às 14:00 (America/Sao_Paulo -> 17:00 UTC)
    const targetMs = brazilDateTimeToUtcMs("2026-11-30", "14:00:00");
    const exactly24hBefore = targetMs - 24 * 60 * 60_000;
    const twoHoursBefore = targetMs - 2 * 60 * 60_000;

    expect(
      estaNaJanelaLembrete({
        scheduledDate: "2026-11-30",
        scheduledTime: "14:00:00",
        nowMs: exactly24hBefore,
        targetHours: 24,
        toleranceMinutes: 60,
      }),
    ).toBe(true);

    expect(
      estaNaJanelaLembrete({
        scheduledDate: "2026-11-30",
        scheduledTime: "14:00:00",
        nowMs: twoHoursBefore,
        targetHours: 24,
        toleranceMinutes: 60,
      }),
    ).toBe(false);

    expect(
      estaNaJanelaLembrete({
        scheduledDate: "2026-11-30",
        scheduledTime: "14:00:00",
        nowMs: twoHoursBefore,
        targetHours: 2,
        toleranceMinutes: 35,
      }),
    ).toBe(true);
  });

  it("formata mensagens de lembrete e follow-up em português claro", () => {
    const msg24 = formatarMensagemLembrete({
      clientName: "Maria",
      serviceName: "Ensaio Gestante",
      scheduledDate: "2026-11-30",
      scheduledTime: "14:30:00",
      tipo: "24h",
    });
    expect(msg24).toContain("Maria");
    expect(msg24).toContain("30/11/2026");
    expect(msg24).toContain("14:30");

    const msgFollowup = formatarMensagemFollowup({ contactName: "Carlos" });
    expect(msgFollowup).toContain("Carlos");
  });
});
