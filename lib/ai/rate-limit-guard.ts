import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/supabase";
import { GEMINI_FREE_FALLBACK_CHAIN } from "./catalog";
import { resolveModel } from "./resolve";
import type { ResolvedModel } from "./types";

const TRANSIENT_STATUS_CODES = new Set([408, 429, 502, 503, 504]);

const TRANSIENT_PROVIDER_PHRASES = [
  "429",
  "503",
  "resource_exhausted",
  "quota exceeded",
  "rate limit",
  "too many requests",
  "high demand",
  "spikes in demand",
  "overloaded",
  "service unavailable",
  "temporarily unavailable",
  "try again later",
  "unavailable",
  "timed out",
  "timeout",
  "step timeout",
  "aborted due to timeout",
];

/**
 * Identifies transient HTTP 429/5xx quota exhaustion or high-demand spikes returned
 * by Google Gemini or other AI providers (including AI SDK `AI_RetryError` wrappers).
 */
export function isTransientProviderError(err: unknown, visited = new Set<unknown>()): boolean {
  if (!err || typeof err !== "object") {
    if (typeof err === "string") {
      const lower = err.toLowerCase();
      return TRANSIENT_PROVIDER_PHRASES.some((phrase) => lower.includes(phrase));
    }
    return false;
  }
  if (visited.has(err)) return false;
  visited.add(err);

  const anyErr = err as {
    name?: string;
    statusCode?: number;
    status?: number;
    message?: string;
    cause?: unknown;
    lastError?: unknown;
    errors?: unknown[];
  };
  if (anyErr.name === "TimeoutError") {
    return true;
  }
  if (
    (typeof anyErr.statusCode === "number" && TRANSIENT_STATUS_CODES.has(anyErr.statusCode)) ||
    (typeof anyErr.status === "number" && TRANSIENT_STATUS_CODES.has(anyErr.status))
  ) {
    return true;
  }
  const msg = String(anyErr.message ?? "").toLowerCase();
  if (msg && TRANSIENT_PROVIDER_PHRASES.some((phrase) => msg.includes(phrase))) {
    return true;
  }
  if (anyErr.lastError && isTransientProviderError(anyErr.lastError, visited)) {
    return true;
  }
  if (Array.isArray(anyErr.errors)) {
    for (const inner of anyErr.errors) {
      if (isTransientProviderError(inner, visited)) return true;
    }
  }
  if (anyErr.cause && isTransientProviderError(anyErr.cause, visited)) {
    return true;
  }
  return false;
}

/**
 * Backward-compatible alias for transient rate-limit / high-demand provider errors.
 */
export function isRateLimitError(err: unknown): boolean {
  return isTransientProviderError(err);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * Executes an LLM call with automatic retry + fallback along Gemini's free-tier models
 * if a 429 / RESOURCE_EXHAUSTED spike occurs.
 */
export async function withGeminiFreeFallback<T>(p: {
  initialModel: ResolvedModel;
  organizationId: string;
  supabase: SupabaseClient<Database>;
  signal?: AbortSignal;
  backoffMs?: number;
  execute: (model: ResolvedModel) => Promise<T>;
}): Promise<{ result: T; usedModelId: string; fallbackWarning: string | null }> {
  try {
    const result = await p.execute(p.initialModel);
    return { result, usedModelId: p.initialModel.modelId, fallbackWarning: null };
  } catch (firstErr) {
    if (!isRateLimitError(firstErr) || p.initialModel.provider !== "google" || p.signal?.aborted) {
      throw firstErr;
    }

    const backoff = p.backoffMs ?? 1200;
    await sleep(backoff, p.signal);
    if (p.signal?.aborted) throw firstErr;

    // 1. Try alternate Gemini free-tier models first
    const alternates = GEMINI_FREE_FALLBACK_CHAIN.filter((id) => id !== p.initialModel.modelId);
    for (const altId of alternates) {
      try {
        const altResolved = await resolveModel({
          modelId: altId,
          organizationId: p.organizationId,
          supabase: p.supabase,
        });
        const result = await p.execute(altResolved);
        return {
          result,
          usedModelId: altId,
          fallbackWarning: `Pico temporário na cota gratuita; resposta concluída automaticamente com ${altResolved.entry.label}.`,
        };
      } catch (altErr) {
        if (!isRateLimitError(altErr)) throw altErr;
      }
    }

    // 2. Final short retry on the original model
    await sleep(backoff, p.signal);
    if (p.signal?.aborted) throw firstErr;
    const retryResult = await p.execute(p.initialModel);
    return {
      result: retryResult,
      usedModelId: p.initialModel.modelId,
      fallbackWarning: null,
    };
  }
}
