import path from "node:path";

const LOCAL_MODEL_ID = "Xenova/multilingual-e5-small";
export const TARGET_EMBEDDING_DIMS = 1536;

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
  return path.join(process.cwd(), ".cache", "hf-models");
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
): Promise<number[][]> {
  if (texts.length === 0) return [];
  const extractor = await getPipeline();
  const prefix = mode === "query" ? "query: " : "passage: ";
  const prepared = texts.map((t) => `${prefix}${t.replace(/\s+/g, " ").trim()}`);

  const output = await extractor(prepared, { pooling: "mean", normalize: true });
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
