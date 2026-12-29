import { sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { getGeminiClient } from '../gemini.ts';
import { embeddingCache } from '../perf/cache.ts';
import { estimateCostUsdMicros, estimateTokens } from '../perf/modelRouter.ts';
import {
  isDailyQuotaError,
  isModelQuotaExhausted,
  markModelQuotaExhausted,
  retryWithBackoff,
  withTimeout,
} from '../perf/resilience.ts';
import { recordTelemetry } from '../perf/telemetry.ts';
import { sha256Content } from './chunker.ts';

export const DEFAULT_EMBEDDING_MODEL = 'gemini-embedding-2';
export const DEFAULT_EMBEDDING_DIMS = 3072;
export type EmbeddingProvider = 'gemini';

export function getActiveEmbeddingProvider(): EmbeddingProvider {
  const configured = process.env.RAG_EMBEDDING_PROVIDER?.trim().toLowerCase();
  if (configured && configured !== 'gemini') {
    console.warn(`[rag:embeddings] Unsupported RAG_EMBEDDING_PROVIDER="${configured}"; using "gemini".`);
  }
  return 'gemini';
}

export function getActiveEmbeddingModel(): string {
  const configured = process.env.GEMINI_EMBEDDING_MODEL?.trim();
  return configured && configured.length > 0 ? configured : DEFAULT_EMBEDDING_MODEL;
}

export interface VectorBackendStatus {
  pgvectorInstalled: boolean;
  pgvectorVersion: string | null;
  pgTrgmInstalled: boolean;
  pgTrgmVersion: string | null;
  embeddingProvider: EmbeddingProvider;
  embeddingModel: string;
  embeddingDims: number;
  vectorColumnReady: boolean;
  quotaCooldownActive: boolean;
}

let cachedProbe: { value: VectorBackendStatus; expiresAt: number } | null = null;

/**
 * Probes live PostgreSQL extensions and schema columns with short TTL caching.
 */
export async function probeVectorBackend(forceRefresh = false): Promise<VectorBackendStatus> {
  const now = Date.now();
  if (!forceRefresh && cachedProbe && cachedProbe.expiresAt > now) {
    return {
      ...cachedProbe.value,
      quotaCooldownActive: isModelQuotaExhausted(getActiveEmbeddingModel()),
    };
  }

  let pgvectorInstalled = false;
  let pgvectorVersion: string | null = null;
  let pgTrgmInstalled = false;
  let pgTrgmVersion: string | null = null;
  let vectorColumnReady = false;

  try {
    const extRes = await db.execute(
      sql`SELECT extname, extversion FROM pg_extension WHERE extname IN ('vector', 'pg_trgm')`
    );
    const rows = (extRes as unknown as { rows?: Array<{ extname: string; extversion: string }> }).rows ?? [];
    for (const r of rows) {
      if (r.extname === 'vector') {
        pgvectorInstalled = true;
        pgvectorVersion = r.extversion;
      } else if (r.extname === 'pg_trgm') {
        pgTrgmInstalled = true;
        pgTrgmVersion = r.extversion;
      }
    }

    const colRes = await db.execute(
      sql`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'document_chunks' AND column_name = 'embedding_vector'`
    );
    const colRows = (colRes as unknown as { rows?: Array<{ column_name: string }> }).rows ?? [];
    vectorColumnReady = colRows.length > 0 && pgvectorInstalled;
  } catch (err) {
    console.warn('[rag:embeddings] Vector backend probe warning:', err instanceof Error ? err.message : String(err));
  }

  const value: VectorBackendStatus = {
    pgvectorInstalled,
    pgvectorVersion,
    pgTrgmInstalled,
    pgTrgmVersion,
    embeddingProvider: getActiveEmbeddingProvider(),
    embeddingModel: getActiveEmbeddingModel(),
    embeddingDims: DEFAULT_EMBEDDING_DIMS,
    vectorColumnReady,
    quotaCooldownActive: isModelQuotaExhausted(getActiveEmbeddingModel()),
  };
  cachedProbe = { value, expiresAt: now + 60_000 };
  return value;
}

export interface BatchEmbedResult {
  vectors: Array<number[] | null>;
  model: string;
  dims: number;
  cacheHits: number;
  apiEmbedded: number;
  failedCount: number;
  quotaSkipped: boolean;
}

/**
 * Generates embeddings in bounded batches with SHA-256 caching keyed by model+contentHash,
 * graceful rate-limit backoff, and daily-quota protection. Never fabricates vectors.
 */
export async function embedChunkBatch(
  texts: string[],
  options?: {
    model?: string;
    batchSize?: number;
    signal?: AbortSignal;
    existingByHash?: Map<string, { vector: number[]; model: string; dims: number }>;
  }
): Promise<BatchEmbedResult> {
  const model = options?.model ?? getActiveEmbeddingModel();
  const batchSize = Math.max(1, Math.min(32, options?.batchSize ?? 16));
  const vectors: Array<number[] | null> = new Array(texts.length).fill(null);

  if (texts.length === 0) {
    return {
      vectors,
      model,
      dims: DEFAULT_EMBEDDING_DIMS,
      cacheHits: 0,
      apiEmbedded: 0,
      failedCount: 0,
      quotaSkipped: false,
    };
  }

  let cacheHits = 0;
  let dims = DEFAULT_EMBEDDING_DIMS;
  const missingIndices: number[] = [];
  const missingTexts: string[] = [];
  const missingKeys: string[] = [];

  for (let i = 0; i < texts.length; i++) {
    const normalized = texts[i].trim().slice(0, 6000);
    if (!normalized) continue;
    const hash = sha256Content(normalized);
    const cacheKey = `emb:${model}:${hash}`;

    const reused = options?.existingByHash?.get(hash);
    if (reused && reused.model === model && Array.isArray(reused.vector) && reused.vector.length > 0) {
      vectors[i] = reused.vector;
      dims = reused.vector.length;
      embeddingCache.set(cacheKey, reused.vector);
      cacheHits += 1;
      continue;
    }

    const cached = embeddingCache.get(cacheKey);
    if (cached && cached.length > 0) {
      vectors[i] = cached;
      dims = cached.length;
      cacheHits += 1;
      continue;
    }

    missingIndices.push(i);
    missingTexts.push(normalized);
    missingKeys.push(cacheKey);
  }

  if (missingTexts.length === 0) {
    return {
      vectors,
      model,
      dims,
      cacheHits,
      apiEmbedded: 0,
      failedCount: 0,
      quotaSkipped: false,
    };
  }

  if (!process.env.GEMINI_API_KEY || isModelQuotaExhausted(model)) {
    return {
      vectors,
      model,
      dims,
      cacheHits,
      apiEmbedded: 0,
      failedCount: missingTexts.length,
      quotaSkipped: isModelQuotaExhausted(model),
    };
  }

  const ai = getGeminiClient();
  const start = Date.now();
  let apiEmbedded = 0;
  let failedCount = 0;
  let quotaSkipped = false;

  const concurrency = Math.max(1, Math.min(6, batchSize));
  for (let i = 0; i < missingTexts.length; i += concurrency) {
    if (options?.signal?.aborted) {
      failedCount += missingTexts.length - i;
      break;
    }
    if (isModelQuotaExhausted(model)) {
      quotaSkipped = true;
      failedCount += missingTexts.length - i;
      break;
    }

    const slice = missingTexts.slice(i, i + concurrency);
    const settled = await Promise.all(
      slice.map(async (text, offset) => {
        try {
          const response = await retryWithBackoff(
            () =>
              withTimeout(
                ai.models.embedContent({
                  model,
                  contents: text,
                }),
                30_000,
                'rag_embed_item'
              ),
            { maxRetries: 2, signal: options?.signal }
          );
          const vals = response.embeddings?.[0]?.values;
          if (
            Array.isArray(vals) &&
            vals.length === DEFAULT_EMBEDDING_DIMS &&
            vals.every((v) => typeof v === 'number' && Number.isFinite(v))
          ) {
            return { ok: true as const, offset, vals };
          }
          if (Array.isArray(vals) && vals.length > 0 && vals.length !== DEFAULT_EMBEDDING_DIMS) {
            console.warn(
              `[rag:embeddings] Dimension mismatch for ${model}: expected ${DEFAULT_EMBEDDING_DIMS}, received ${vals.length}.`
            );
          }
          return { ok: false as const, offset, quota: false };
        } catch (err) {
          if (isDailyQuotaError(err)) {
            markModelQuotaExhausted(model, err);
            console.warn(`[rag:embeddings] ${model} reached daily quota; continuing with lexical/FTS fallback.`);
            return { ok: false as const, offset, quota: true };
          }
          console.warn(
            '[rag:embeddings] Chunk embed failed, keeping FTS/lexical retrieval active:',
            err instanceof Error ? err.message : String(err)
          );
          return { ok: false as const, offset, quota: false };
        }
      })
    );

    let hitQuota = false;
    for (const item of settled) {
      if (item.ok) {
        vectors[missingIndices[i + item.offset]] = item.vals;
        dims = item.vals.length;
        embeddingCache.set(missingKeys[i + item.offset], item.vals);
        apiEmbedded += 1;
      } else {
        failedCount += 1;
        if (item.quota) hitQuota = true;
      }
    }
    if (hitQuota) {
      quotaSkipped = true;
      failedCount += Math.max(0, missingTexts.length - (i + slice.length));
      break;
    }
  }

  const estTokens = missingTexts.reduce((acc, t) => acc + estimateTokens(t), 0);
  recordTelemetry({
    category: 'retrieval',
    operation: 'rag_embed_batch',
    model,
    latencyMs: Date.now() - start,
    inputTokensEst: estTokens,
    costUsdMicros: estimateCostUsdMicros(model, estTokens, 0),
    cacheHit: cacheHits > 0 && apiEmbedded === 0,
    status: failedCount > 0 ? 'fallback' : 'ok',
  });

  return {
    vectors,
    model,
    dims,
    cacheHits,
    apiEmbedded,
    failedCount,
    quotaSkipped,
  };
}

/**
 * Generates a single embedding vector for a search query (cached per model).
 */
export async function embedQueryText(query: string, model?: string): Promise<number[] | null> {
  const res = await embedChunkBatch([query], { model, batchSize: 1 });
  return res.vectors[0] ?? null;
}
