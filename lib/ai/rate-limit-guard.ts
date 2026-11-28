import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/supabase";
import { GEMINI_FREE_FALLBACK_CHAIN } from "./catalog";
import { resolveModel } from "./resolve";
import type { ResolvedModel } from "./types";

/**
 * Identifies transient HTTP 429 / quota exhaustion errors returned by Google Gemini or other providers.
 */
export function isRateLimitError(err: unknown): boolean {
  if (!err) return false;
  const anyErr = err as { statusCode?: number; status?: number; message?: string; cause?: unknown };
  if (anyErr.statusCode === 429 || anyErr.status === 429) return true;
  const msg = String(anyErr.message ?? err).toLowerCase();
  if (
    msg.includes("429") ||
    msg.includes("resource_exhausted") ||
    msg.includes("quota exceeded") ||
    msg.includes("rate limit") ||
    msg.includes("too many requests")
  ) {
    return true;
  }
  if (anyErr.cause && anyErr.cause !== err) {
    return isRateLimitError(anyErr.cause);
  }
  return false;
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
