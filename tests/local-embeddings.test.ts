import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  calcEmbeddingCostMicros,
  DEFAULT_EMBEDDING_MODEL_ID,
  getEmbeddingModelEntry,
} from "@/lib/ai/embeddings";
import {
  getLocalEmbeddingCacheDir,
  LOCAL_EMBEDDING_QUERY_TIMEOUT_MS,
  padEmbeddingVector,
  TARGET_EMBEDDING_DIMS,
} from "@/lib/ai/local-embeddings";

function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    s += (a[i] ?? 0) * (b[i] ?? 0);
  }
  return s;
}

describe("Motor RAG 100% Local", () => {
  const prevCacheEnv = process.env.ATENDEAI_HF_CACHE_DIR;

  afterEach(() => {
    if (prevCacheEnv === undefined) {
      delete process.env.ATENDEAI_HF_CACHE_DIR;
    } else {
      process.env.ATENDEAI_HF_CACHE_DIR = prevCacheEnv;
    }
  });

  it("padrão de embedding aponta para local:multilingual-e5-small com custo zero", () => {
    expect(DEFAULT_EMBEDDING_MODEL_ID).toBe("local:multilingual-e5-small");
    const entry = getEmbeddingModelEntry(DEFAULT_EMBEDDING_MODEL_ID);
    expect(entry?.provider).toBe("local");
    expect(entry?.dimensions).toBe(1536);
    expect(calcEmbeddingCostMicros(DEFAULT_EMBEDDING_MODEL_ID, 50_000)).toBe(0);
    expect(LOCAL_EMBEDDING_QUERY_TIMEOUT_MS).toBeGreaterThanOrEqual(15_000);
  });

  it("usa diretório persistente fora de .next para o cache do modelo e aceita override via env", () => {
    delete process.env.ATENDEAI_HF_CACHE_DIR;
    const defaultDir = getLocalEmbeddingCacheDir();
    expect(defaultDir).not.toContain(`${path.sep}.next`);
    expect(defaultDir).toContain("atendeai");

    process.env.ATENDEAI_HF_CACHE_DIR = "/tmp/custom-hf-cache";
    expect(getLocalEmbeddingCacheDir()).toBe("/tmp/custom-hf-cache");
  });

  it("padEmbeddingVector normaliza L2 e preenche para 1536 dimensões preservando similaridade de cosseno", () => {
    const a = Array.from({ length: 384 }, (_, i) => Math.sin(i + 1));
    const b = Array.from({ length: 384 }, (_, i) => Math.cos(i + 2));

    const normA = Math.sqrt(dot(a, a));
    const normB = Math.sqrt(dot(b, b));
    const expectedCos = dot(a, b) / (normA * normB);

    const paddedA = padEmbeddingVector(a, TARGET_EMBEDDING_DIMS);
    const paddedB = padEmbeddingVector(b, TARGET_EMBEDDING_DIMS);

    expect(paddedA).toHaveLength(1536);
    expect(paddedB).toHaveLength(1536);
    expect(dot(paddedA, paddedA)).toBeCloseTo(1, 6);
    expect(dot(paddedB, paddedB)).toBeCloseTo(1, 6);
    expect(paddedA.slice(384).every((v) => v === 0)).toBe(true);
    expect(dot(paddedA, paddedB)).toBeCloseTo(expectedCos, 6);
  });
});
