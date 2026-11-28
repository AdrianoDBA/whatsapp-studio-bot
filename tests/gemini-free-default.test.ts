import { describe, expect, it } from "vitest";
import { DEFAULT_MODEL_ID, GEMINI_FREE_FALLBACK_CHAIN, getModel } from "@/lib/ai/catalog";
import { isRateLimitError } from "@/lib/ai/rate-limit-guard";
import { alterarModeloAgenteSchema } from "@/lib/agents/model-schema";

describe("Padrão Gemini Gratuito + Guardião Anti-429 + Seletor Multi-Modelo", () => {
  it("define Gemini 3.5 Flash-Lite gratuito como padrão do sistema", () => {
    expect(DEFAULT_MODEL_ID).toBe("google:gemini-3.5-flash-lite");
    const entry = getModel(DEFAULT_MODEL_ID);
    expect(entry?.freeTier).toBe(true);
    expect(GEMINI_FREE_FALLBACK_CHAIN).toContain("google:gemini-3.1-flash-lite");
  });

  it("detecta erros 429 / RESOURCE_EXHAUSTED corretamente", () => {
    expect(isRateLimitError({ statusCode: 429, message: "Too Many Requests" })).toBe(true);
    expect(isRateLimitError(new Error("RESOURCE_EXHAUSTED: Quota exceeded for requests"))).toBe(
      true,
    );
    expect(isRateLimitError(new Error("Invalid API key"))).toBe(false);
  });

  it("valida troca de modelo pelo seletor no catálogo completo", () => {
    expect(
      alterarModeloAgenteSchema.safeParse({
        orgSlug: "adriao",
        agentId: "11111111-1111-4111-8111-111111111111",
        modelId: "openai:gpt-5.6-luna",
      }).success,
    ).toBe(true);

    expect(
      alterarModeloAgenteSchema.safeParse({
        orgSlug: "adriao",
        agentId: "11111111-1111-4111-8111-111111111111",
        modelId: "inventado:modelo-x",
      }).success,
    ).toBe(false);
  });
});
