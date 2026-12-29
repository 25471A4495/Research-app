import { estimateTokens } from '../perf/modelRouter.ts';
import { hybridRetrieve } from './retriever.ts';

export interface RagEvalCase {
  id: string;
  discipline: string;
  query: string;
  expectedDocumentIds: number[];
  expectedSections?: string[];
  expectedKeywords?: string[];
  history?: Array<{ role: string; content: string }>;
}

export interface RagEvalCaseResult {
  id: string;
  discipline: string;
  query: string;
  recallAtK: number; // 0..1
  mrr: number; // 0..1
  ndcgAtK: number; // 0..1
  sectionHit: boolean | null;
  keywordPrecision: number; // 0..1
  latencyMs: number;
  estimatedContextTokens: number;
  retrievedCount: number;
  vectorBackend: string;
  embeddingsUsed: boolean;
  topDocIds: number[];
  topSections: string[];
}

export interface RagEvalSummary {
  topK: number;
  totalCases: number;
  avgRecallAtK: number;
  avgMrr: number;
  avgNdcgAtK: number;
  avgKeywordPrecision: number;
  sectionAccuracy: number | null;
  avgLatencyMs: number;
  p95LatencyMs: number;
  avgEstimatedContextTokens: number;
  vectorBackend: string;
  cases: RagEvalCaseResult[];
}

function computeDcg(relevances: number[]): number {
  let dcg = 0;
  for (let i = 0; i < relevances.length; i++) {
    if (relevances[i] > 0) {
      dcg += relevances[i] / Math.log2(i + 2);
    }
  }
  return dcg;
}

/**
 * Evaluates actual live RAG retrieval quality over supplied gold test cases.
 * NEVER fabricates scores; every metric comes directly from PostgreSQL retrieval outputs.
 */
export async function runRagRetrievalEval(params: {
  userId: number;
  cases: RagEvalCase[];
  topK?: number;
  forceLexicalOnly?: boolean;
}): Promise<RagEvalSummary> {
  const topK = Math.min(15, Math.max(1, params.topK ?? 5));
  const results: RagEvalCaseResult[] = [];
  let observedBackend = 'none';

  for (const tc of params.cases) {
    const ret = await hybridRetrieve({
      userId: params.userId,
      query: tc.query,
      history: tc.history,
      topK,
      skipCache: true,
      forceLexicalOnly: params.forceLexicalOnly,
    });
    observedBackend = ret.vectorBackend;

    const expectedSet = new Set(tc.expectedDocumentIds);
    const retrievedDocIds = ret.chunks.map((c) => c.documentId);
    const uniqueRetrievedDocs = new Set(retrievedDocIds);

    // Recall@K (fraction of expected documents retrieved in top K)
    let hitDocs = 0;
    for (const expId of expectedSet) {
      if (uniqueRetrievedDocs.has(expId)) hitDocs += 1;
    }
    const recallAtK = expectedSet.size > 0 ? hitDocs / expectedSet.size : 0;

    // MRR (reciprocal rank of first relevant document)
    let mrr = 0;
    for (let i = 0; i < retrievedDocIds.length; i++) {
      if (expectedSet.has(retrievedDocIds[i])) {
        mrr = 1 / (i + 1);
        break;
      }
    }

    // NDCG@K (binary relevance at document level, deduplicated by first occurrence)
    const seenDocRel = new Set<number>();
    const relevances = retrievedDocIds.map((docId) => {
      if (expectedSet.has(docId) && !seenDocRel.has(docId)) {
        seenDocRel.add(docId);
        return 1;
      }
      return 0;
    });
    const idealLen = Math.min(topK, expectedSet.size);
    const idealRels = new Array(idealLen).fill(1);
    const idcg = computeDcg(idealRels);
    const ndcgAtK = idcg > 0 ? computeDcg(relevances) / idcg : 0;

    // Section hit
    let sectionHit: boolean | null = null;
    if (tc.expectedSections && tc.expectedSections.length > 0) {
      const expSecSet = new Set(tc.expectedSections.map((s) => s.toLowerCase()));
      sectionHit = ret.chunks.some((c) => expSecSet.has(c.canonicalSection.toLowerCase()));
    }

    // Keyword/citation evidence precision across top retrieved chunks
    let keywordPrecision = 0;
    if (tc.expectedKeywords && tc.expectedKeywords.length > 0) {
      const combined = ret.chunks.map((c) => c.content.toLowerCase()).join(' ');
      const matched = tc.expectedKeywords.filter((kw) => combined.includes(kw.toLowerCase())).length;
      keywordPrecision = matched / tc.expectedKeywords.length;
    } else if (ret.chunks.length > 0) {
      keywordPrecision = ret.chunks.filter((c) => expectedSet.has(c.documentId)).length / ret.chunks.length;
    }

    const estimatedContextTokens = ret.chunks.reduce((sum, c) => sum + estimateTokens(c.content), 0);

    results.push({
      id: tc.id,
      discipline: tc.discipline,
      query: tc.query,
      recallAtK: Math.round(recallAtK * 1000) / 1000,
      mrr: Math.round(mrr * 1000) / 1000,
      ndcgAtK: Math.round(ndcgAtK * 1000) / 1000,
      sectionHit,
      keywordPrecision: Math.round(keywordPrecision * 1000) / 1000,
      latencyMs: ret.retrievalMs,
      estimatedContextTokens,
      retrievedCount: ret.chunks.length,
      vectorBackend: ret.vectorBackend,
      embeddingsUsed: ret.embeddingsUsed,
      topDocIds: retrievedDocIds,
      topSections: ret.chunks.map((c) => c.canonicalSection),
    });
  }

  const n = results.length || 1;
  const latencies = results.map((r) => r.latencyMs).sort((a, b) => a - b);
  const p95Idx = Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95));
  const sectionCases = results.filter((r) => r.sectionHit !== null);

  return {
    topK,
    totalCases: results.length,
    avgRecallAtK: Math.round((results.reduce((s, r) => s + r.recallAtK, 0) / n) * 1000) / 1000,
    avgMrr: Math.round((results.reduce((s, r) => s + r.mrr, 0) / n) * 1000) / 1000,
    avgNdcgAtK: Math.round((results.reduce((s, r) => s + r.ndcgAtK, 0) / n) * 1000) / 1000,
    avgKeywordPrecision: Math.round((results.reduce((s, r) => s + r.keywordPrecision, 0) / n) * 1000) / 1000,
    sectionAccuracy:
      sectionCases.length > 0
        ? Math.round((sectionCases.filter((r) => r.sectionHit).length / sectionCases.length) * 1000) / 1000
        : null,
    avgLatencyMs: Math.round(results.reduce((s, r) => s + r.latencyMs, 0) / n),
    p95LatencyMs: latencies[p95Idx] ?? 0,
    avgEstimatedContextTokens: Math.round(results.reduce((s, r) => s + r.estimatedContextTokens, 0) / n),
    vectorBackend: observedBackend,
    cases: results,
  };
}
