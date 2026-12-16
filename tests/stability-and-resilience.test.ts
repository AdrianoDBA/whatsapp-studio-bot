import fs from "node:fs";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getModel } from "@/lib/ai/catalog";
import { isTransientProviderError, withGeminiFreeFallback } from "@/lib/ai/rate-limit-guard";
import type { ResolvedModel } from "@/lib/ai/types";
import { fetchTodayIcsEvents, validateIcsCalendarUrl } from "@/lib/personal/ics-parser";
import { signHmacSha256 } from "@/lib/whatsapp/hmac";
import type { Database } from "@/types/supabase";

const mockPoolQuery = vi.fn();

vi.mock("@/lib/ai/resolve", () => ({
  resolveModel: vi.fn(async ({ modelId }: { modelId: string }): Promise<ResolvedModel> => {
    const entry = getModel(modelId);
    if (!entry) throw new Error(`Unknown model ${modelId}`);
    return {
      model: { modelId } as unknown as ResolvedModel["model"],
      modelId: entry.id,
      provider: entry.provider,
      entry,
      credentialSource: "workspace",
    };
  }),
}));

vi.mock("@/lib/automation/pg", () => ({
  systemPool: () => ({
    query: mockPoolQuery,
  }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  mockPoolQuery.mockReset();
});

describe("Estabilidade e Resiliência E2E", () => {
  describe("Fallback Gemini em 503 / high demand", () => {
    it("identifica AI_RetryError e picos 503 de alta demanda como erro transitório", () => {
      const retryErr = Object.assign(
        new Error(
          "Failed after 3 attempts. Last error: This model is currently experiencing high demand.",
        ),
        {
          name: "AI_RetryError",
          lastError: Object.assign(
            new Error(
              "This model is currently experiencing high demand. Spikes in demand are usually temporary.",
            ),
            { statusCode: 503 },
          ),
        },
      );
      expect(isTransientProviderError(retryErr)).toBe(true);
      expect(isTransientProviderError(new Error("Invalid API key provided"))).toBe(false);

      const timeoutErr = Object.assign(new Error("The operation timed out."), {
        name: "TimeoutError",
      });
      expect(isTransientProviderError(timeoutErr)).toBe(true);
    });

    it("troca automaticamente para gemini-3.1-flash-lite quando gemini-3.5-flash-lite falha com 503", async () => {
      const initialEntry = getModel("google:gemini-3.5-flash-lite");
      expect(initialEntry).not.toBeNull();
      if (!initialEntry) return;

      const initialModel: ResolvedModel = {
        model: { modelId: initialEntry.id } as unknown as ResolvedModel["model"],
        modelId: initialEntry.id,
        provider: "google",
        entry: initialEntry,
        credentialSource: "workspace",
      };

      const triedModels: string[] = [];
      const out = await withGeminiFreeFallback({
        initialModel,
        organizationId: "11111111-1111-4111-8111-111111111111",
        supabase: {} as SupabaseClient<Database>,
        backoffMs: 1,
        execute: async (candidate) => {
          triedModels.push(candidate.modelId);
          if (candidate.modelId === "google:gemini-3.5-flash-lite") {
            throw Object.assign(
              new Error(
                "Failed after 3 attempts. Last error: This model is currently experiencing high demand.",
              ),
              { statusCode: 503 },
            );
          }
          return "resposta-fallback-ok";
        },
      });

      expect(triedModels).toEqual(["google:gemini-3.5-flash-lite", "google:gemini-3.1-flash-lite"]);
      expect(out.usedModelId).toBe("google:gemini-3.1-flash-lite");
      expect(out.result).toBe("resposta-fallback-ok");
      expect(out.fallbackWarning).toContain("Gemini 3.1 Flash-Lite");
    });
  });

  describe("Validação de URL .ics da Agenda Pessoal", () => {
    it("rejeita links do Google Contatos, URLs HTTP e hosts locais", () => {
      const googleContacts = validateIcsCalendarUrl("https://contacts.google.com/");
      expect(googleContacts.ok).toBe(false);
      if (!googleContacts.ok) {
        expect(googleContacts.error).toContain("Google Contatos");
      }

      expect(validateIcsCalendarUrl("http://calendar.google.com/basic.ics").ok).toBe(false);
      expect(validateIcsCalendarUrl("https://127.0.0.1/calendar.ics").ok).toBe(false);
      expect(
        validateIcsCalendarUrl(
          "https://calendar.google.com/calendar/ical/example%40gmail.com/private-abc/basic.ics",
        ).ok,
      ).toBe(true);
    });

    it("retorna [] silenciosamente quando o endpoint responde HTML em vez de BEGIN:VCALENDAR", async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response("<!doctype html><html><body>Not a calendar</body></html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
      );
      vi.stubGlobal("fetch", fetchMock);

      const events = await fetchTodayIcsEvents({
        url: "https://example.com/not-a-calendar-regression-check.html",
        targetDateIso: "2026-12-07",
        timezone: "America/Sao_Paulo",
      });
      expect(events).toEqual([]);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Subsequent call hits negative cache and does not re-fetch HTML
      const cachedEvents = await fetchTodayIcsEvents({
        url: "https://example.com/not-a-calendar-regression-check.html",
        targetDateIso: "2026-12-07",
        timezone: "America/Sao_Paulo",
      });
      expect(cachedEvents).toEqual([]);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe("Webhook de Status WhatsApp (session_key customizada + UUID)", () => {
    it("aceita sessionId customizado sem quebrar filtro SQL UUID e suporta connected/disconnected", async () => {
      mockPoolQuery.mockResolvedValue({ rows: [], rowCount: 1 });
      const { POST } = await import("@/app/api/webhooks/whatsapp/status/route");

      const secret = process.env.APP_SECRET || "studio_bot_app_secret_2026";
      const payloadConn = JSON.stringify({
        sessionId: "comercial_2",
        status: "connected",
        connectedNumber: "5511999998888",
        lastConnected: "2026-12-07T10:00:00.000Z",
      });
      const resConn = await POST(
        new Request("http://127.0.0.1:3000/api/webhooks/whatsapp/status", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-hub-signature-256": signHmacSha256(payloadConn, secret),
          },
          body: payloadConn,
        }),
      );
      expect(resConn.status).toBe(200);
      expect(mockPoolQuery).toHaveBeenCalledTimes(1);
      const [sqlConn, paramsConn] = mockPoolQuery.mock.calls[0] as [string, unknown[]];
      expect(sqlConn).toContain("session_key = $3 OR organization_id::text = $3");
      expect(paramsConn[2]).toBe("comercial_2");

      const payloadDisc = JSON.stringify({
        sessionId: "11111111-1111-4111-8111-111111111111",
        status: "disconnected",
      });
      const resDisc = await POST(
        new Request("http://127.0.0.1:3000/api/webhooks/whatsapp/status", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-hub-signature-256": signHmacSha256(payloadDisc, secret),
          },
          body: payloadDisc,
        }),
      );
      expect(resDisc.status).toBe(200);
      expect(mockPoolQuery).toHaveBeenCalledTimes(2);
      const [sqlDisc, paramsDisc] = mockPoolQuery.mock.calls[1] as [string, unknown[]];
      expect(sqlDisc).toContain("session_key = $1 OR organization_id::text = $1");
      expect(paramsDisc[0]).toBe("11111111-1111-4111-8111-111111111111");
    });
  });

  describe("Scripts iniciar.sh e parar.sh", () => {
    it("supervisionam o servidor web em segundo plano e o encerram no parar.sh", () => {
      const root = process.cwd();
      const iniciar = fs.readFileSync(path.join(root, "iniciar.sh"), "utf8");
      const parar = fs.readFileSync(path.join(root, "parar.sh"), "utf8");

      expect(iniciar).toContain("web.supervisor.pid");
      expect(iniciar).toContain('trap "" INT HUP');
      expect(iniciar).toContain("http://127.0.0.1:3000/api/health");
      expect(iniciar).not.toContain('kill -TERM "$NEXT_CHILD_PID"');

      expect(parar).toContain("web.supervisor.pid");
    });

    it("usa makeCacheableSignalKeyStore, auto-heal Bad MAC e reset-e2e-sessions no gateway", () => {
      const gwDir = path.join(process.cwd(), "whatsapp-gateway");
      const libDir = path.join(gwDir, "lib");
      const libFiles = fs.existsSync(libDir)
        ? fs
            .readdirSync(libDir)
            .filter((f) => f.endsWith(".js"))
            .map((f) => fs.readFileSync(path.join(libDir, f), "utf8"))
        : [];
      const gw = [fs.readFileSync(path.join(gwDir, "gateway.js"), "utf8"), ...libFiles].join("\n");
      expect(gw).toContain("makeCacheableSignalKeyStore");
      expect(gw).toContain("clearCorruptedSignalSessionsForSender");
      expect(gw).toContain("/session/:id/reset-e2e-sessions");
      expect(gw).toContain("[GATEWAY DECRYPT FAIL]");
    });
  });
});
