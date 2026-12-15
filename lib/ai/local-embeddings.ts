import os from "node:os";
import path from "node:path";

const LOCAL_MODEL_ID = "Xenova/multilingual-e5-small";
export const TARGET_EMBEDDING_DIMS = 1536;
export const LOCAL_EMBEDDING_QUERY_TIMEOUT_MS = 25_000;
export const LOCAL_EMBEDDING_PASSAGE_TIMEOUT_MS = 90_000;

type FeatureExtractionPipeline = (
  texts: string[],
  options?: { pooling?: "mean" | "cls" | "none"; normalize?: boolean },
) => Promise<{ data: Float32Array | number[]; dims: number[] }>;

let pipelinePromise: Promise<FeatureExtractionPipeline> | null = null;
let lastStatus: { ready: boolean; loading: boolean; error: string | null } = {
  ready: false,
  loading: false,
  error: null,
};

export function getLocalEmbeddingCacheDir(): string {
  const custom = process.env.ATENDEAI_HF_CACHE_DIR?.trim();
  if (custom) return custom;
  return path.join(os.homedir(), ".cache", "atendeai", "hf-models");
}

function withTimeoutAndSignal<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) {
    return Promise.reject(
      new Error("A busca local foi cancelada antes de iniciar. Tente novamente em instantes."),
    );
  }
  // Evita UnhandledPromiseRejection caso o timeout vença antes da promise terminar.
  promise.catch(() => {});

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      if (signal && onAbort) {
        signal.removeEventListener("abort", onAbort);
      }
    };
    const finishResolve = (val: T) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(val);
    };
    const finishReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const timer = setTimeout(() => {
      finishReject(
        new Error("O motor de busca local demorou para responder. Tente novamente em instantes."),
      );
    }, timeoutMs);

    const onAbort = signal
      ? () => {
          finishReject(new Error("A busca local foi cancelada pelo tempo limite da execução."));
        }
      : null;

    if (signal && onAbort) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    promise.then(finishResolve, finishReject);
  });
}

/**
 * Normalizes a vector to L2 unit length and deterministically zero-pads it to 1536 dimensions
 * so that cosine similarity with pgvector HNSW (`vector(1536)`) is mathematically preserved.
 */
export function padEmbeddingVector(vec: number[], targetDims = TARGET_EMBEDDING_DIMS): number[] {
  let normSq = 0;
  for (let i = 0; i < vec.length; i++) {
    const val = vec[i] ?? 0;
    normSq += Number.isFinite(val) ? val * val : 0;
  }
  const norm = Math.sqrt(normSq);

  const out = new Array<number>(targetDims).fill(0);
  const copyLen = Math.min(vec.length, targetDims);
  for (let i = 0; i < copyLen; i++) {
    const val = vec[i] ?? 0;
    out[i] = Number.isFinite(val) && norm > 0 ? val / norm : 0;
  }
  return out;
}

async function getPipeline(): Promise<FeatureExtractionPipeline> {
  if (!pipelinePromise) {
    lastStatus = { ready: false, loading: true, error: null };
    pipelinePromise = (async () => {
      try {
        const transformers = await import("@huggingface/transformers");
        transformers.env.cacheDir = getLocalEmbeddingCacheDir();
        transformers.env.allowLocalModels = true;
        const extractor = await transformers.pipeline("feature-extraction", LOCAL_MODEL_ID, {
          dtype: "q8",
        });
        lastStatus = { ready: true, loading: false, error: null };
        return extractor as unknown as FeatureExtractionPipeline;
      } catch (err) {
        lastStatus = {
          ready: false,
          loading: false,
          error: err instanceof Error ? err.message : String(err),
        };
        pipelinePromise = null;
        throw err;
      }
    })();
  }
  return pipelinePromise;
}

/**
 * Generates 1536-dimensional embeddings locally on the machine's CPU using
 * `Xenova/multilingual-e5-small` (supports Portuguese natively, zero API cost).
 */
export async function embedLocalTexts(
  texts: string[],
  mode: "passage" | "query" = "passage",
  options?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<number[][]> {
  if (texts.length === 0) return [];
  const defaultTimeout =
    mode === "query" ? LOCAL_EMBEDDING_QUERY_TIMEOUT_MS : LOCAL_EMBEDDING_PASSAGE_TIMEOUT_MS;
  const effectiveTimeout = options?.timeoutMs ?? defaultTimeout;

  const extractor = await withTimeoutAndSignal(getPipeline(), effectiveTimeout, options?.signal);
  const prefix = mode === "query" ? "query: " : "passage: ";
  const prepared = texts.map((t) => `${prefix}${t.replace(/\s+/g, " ").trim()}`);

  const output = await withTimeoutAndSignal(
    extractor(prepared, { pooling: "mean", normalize: true }),
    effectiveTimeout,
    options?.signal,
  );
  const batchSize = output.dims[0] ?? texts.length;
  const hiddenSize = output.dims[1] ?? 384;
  const flat = output.data;

  const vectors: number[][] = [];
  for (let b = 0; b < batchSize; b++) {
    const start = b * hiddenSize;
    const rawVec: number[] = [];
    for (let j = 0; j < hiddenSize; j++) {
      rawVec.push(Number(flat[start + j] ?? 0));
    }
    vectors.push(padEmbeddingVector(rawVec, TARGET_EMBEDDING_DIMS));
  }
  return vectors;
}

export function getLocalEmbeddingStatus() {
  return {
    ...lastStatus,
    model: LOCAL_MODEL_ID,
    cacheDir: getLocalEmbeddingCacheDir(),
  };
}
