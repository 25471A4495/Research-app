import { callJsonInteraction } from '../gemini.ts';
import type { QueryUnderstanding } from './retriever.ts';

export type RerankProvider = 'heuristic' | 'gemini';

export interface RerankCandidateInput {
  id: number;
  documentId: number;
  title: string;
  content: string;
  canonicalSection: string;
  sectionName: string;
  chunkType: string;
  extractionMethod: string;
  rrf: number;
  sem: number;
  fts: number;
  trgm: number;
  lex: number;
}

export interface RerankBreakdown {
  queryRelevance: number;    // 0..1
  semanticSimilarity: number; // 0..1
  scientificContext: number; // 0..1
  sectionImportance: number; // 0..1
  sourceQuality: number;     // 0..1
  llmBoost: number;          // -0.2..0.2
}

export interface RerankedCandidate {
  id: number;
  finalScore: number; // 0..1
  breakdown: RerankBreakdown;
  providerUsed: RerankProvider;
}

export interface RerankResult {
  items: RerankedCandidate[];
  providerConfigured: RerankProvider;
  providerUsed: RerankProvider;
  rerankMs: number;
  fallbackUsed: boolean;
}

const QUANT_CUE_RE = /\b(table|figure|fig\.?|equation|formula|exact|value|percentage|score|dosage|ic50|p-value|accuracy|f1|auc|rmse)\b/i;
const STAT_CONTENT_RE = /(?:\bp\s*[<=>]\s*0?\.\d+|\b95%\s*ci\b|±|\b\d+(?:\.\d+)?%\b|\bn\s*=\s*\d+|\bauroc\b|\bauc\b|\bf1\b|\brmse\b|\bmae\b|\baccuracy\b)/i;

const INTENT_SECTION_WEIGHTS: Record<string, Record<string, number>> = {
  methodology: { methodology: 1, appendix: 0.7, abstract: 0.55, introduction: 0.45, results: 0.45, discussion: 0.4, limitations: 0.35, conclusion: 0.3, literature_review: 0.35, references: 0.05, other: 0.5 },
  results: { results: 1, abstract: 0.75, discussion: 0.7, conclusion: 0.65, methodology: 0.45, limitations: 0.4, appendix: 0.5, introduction: 0.35, literature_review: 0.3, references: 0.05, other: 0.5 },
  limitation: { limitations: 1, discussion: 0.85, conclusion: 0.75, results: 0.45, methodology: 0.45, abstract: 0.4, introduction: 0.3, literature_review: 0.3, appendix: 0.35, references: 0.05, other: 0.45 },
  summary: { abstract: 1, conclusion: 0.9, results: 0.75, discussion: 0.7, introduction: 0.6, methodology: 0.55, limitations: 0.55, literature_review: 0.4, appendix: 0.3, references: 0.05, other: 0.5 },
  comparison: { results: 0.95, methodology: 0.85, discussion: 0.85, abstract: 0.75, conclusion: 0.7, limitations: 0.65, literature_review: 0.6, introduction: 0.45, appendix: 0.4, references: 0.05, other: 0.5 },
  definition: { introduction: 0.9, literature_review: 0.85, methodology: 0.75, abstract: 0.7, discussion: 0.6, appendix: 0.6, results: 0.45, limitations: 0.35, conclusion: 0.4, references: 0.05, other: 0.55 },
  factual: { results: 0.85, methodology: 0.8, abstract: 0.8, discussion: 0.7, conclusion: 0.65, introduction: 0.6, limitations: 0.55, literature_review: 0.55, appendix: 0.55, references: 0.35, other: 0.55 },
  general: { abstract: 0.85, results: 0.8, methodology: 0.75, discussion: 0.7, conclusion: 0.7, introduction: 0.65, limitations: 0.6, literature_review: 0.55, appendix: 0.45, references: 0.05, other: 0.55 },
};

export function getActiveRerankProvider(): RerankProvider {
  const raw = process.env.RAG_RERANK_PROVIDER?.trim().toLowerCase();
  return raw === 'gemini' ? 'gemini' : 'heuristic';
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function computeSourceQuality(c: RerankCandidateInput): number {
  let score = 0.75;
  const len = c.content.trim().length;
  if (len < 80) score -= 0.25;
  else if (len >= 220 && len <= 1800) score += 0.15;

  // Prefer native text extraction slightly over OCR when tied
  if (c.extractionMethod === 'text') score += 0.1;
  else if (c.extractionMethod === 'hybrid') score += 0.04;
  else if (c.extractionMethod === 'ocr_gemini') score -= 0.05;

  // Penalize noisy reference lists unless intent explicitly asks for factual/citation lookup
  if (c.chunkType === 'references') score -= 0.3;

  return clamp01(score);
}

function computeScientificContext(c: RerankCandidateInput, wantsQuant: boolean): number {
  let score = 0.45;
  const hasStats = STAT_CONTENT_RE.test(c.content);
  if (c.chunkType === 'table') score += wantsQuant ? 0.45 : 0.2;
  else if (c.chunkType === 'equation') score += wantsQuant ? 0.4 : 0.18;
  else if (c.chunkType === 'figure_caption') score += wantsQuant ? 0.25 : 0.1;
  if (hasStats) score += wantsQuant ? 0.2 : 0.12;
  if (c.chunkType === 'references') score = 0.1;
  return clamp01(score);
}

function computeSectionImportance(
  canonicalSection: string,
  intent: QueryUnderstanding['intent'],
  hintSet: Set<string>
): number {
  const table = INTENT_SECTION_WEIGHTS[intent] ?? INTENT_SECTION_WEIGHTS.general;
  let score = table[canonicalSection] ?? 0.5;
  if (hintSet.has(canonicalSection)) {
    score = Math.min(1, score + 0.22);
  }
  return clamp01(score);
}

/**
 * Modular 5-dimension scientific reranker supporting:
 * - 'heuristic' (default): deterministic, zero-latency academic scoring
 * - 'gemini': optional cross-encoder relevance refinement over top candidates (auto-falls back to heuristic)
 */
export async function rerankCandidates(params: {
  candidates: RerankCandidateInput[];
  queryUnderstanding: QueryUnderstanding;
  embeddingsUsed: boolean;
  maxPossibleRrf: number;
  provider?: RerankProvider;
}): Promise<RerankResult> {
  const start = Date.now();
  const providerConfigured = params.provider ?? getActiveRerankProvider();
  const hintSet = new Set(params.queryUnderstanding.sectionHints);
  const wantsQuant = QUANT_CUE_RE.test(params.queryUnderstanding.originalQuery);
  const denomRrf = params.maxPossibleRrf > 0 ? params.maxPossibleRrf : 0.02;

  const scored: RerankedCandidate[] = params.candidates.map((c) => {
    const queryRelevance = clamp01(
      params.embeddingsUsed
        ? c.fts * 0.45 + c.lex * 0.35 + c.trgm * 0.2
        : c.fts * 0.42 + c.lex * 0.4 + c.trgm * 0.18
    );
    const semanticSimilarity = clamp01(params.embeddingsUsed ? c.sem : queryRelevance * 0.85);
    const scientificContext = computeScientificContext(c, wantsQuant);
    const sectionImportance = computeSectionImportance(
      c.canonicalSection,
      params.queryUnderstanding.intent,
      hintSet
    );
    const sourceQuality = computeSourceQuality(c);
    const rrfNorm = clamp01(c.rrf / denomRrf);

    const composite = params.embeddingsUsed
      ? rrfNorm * 0.34 +
        semanticSimilarity * 0.26 +
        queryRelevance * 0.16 +
        sectionImportance * 0.11 +
        scientificContext * 0.08 +
        sourceQuality * 0.05
      : rrfNorm * 0.34 +
        queryRelevance * 0.34 +
        sectionImportance * 0.14 +
        scientificContext * 0.1 +
        sourceQuality * 0.08;

    return {
      id: c.id,
      finalScore: Math.round(clamp01(composite) * 10000) / 10000,
      breakdown: {
        queryRelevance: Math.round(queryRelevance * 1000) / 1000,
        semanticSimilarity: Math.round(semanticSimilarity * 1000) / 1000,
        scientificContext: Math.round(scientificContext * 1000) / 1000,
        sectionImportance: Math.round(sectionImportance * 1000) / 1000,
        sourceQuality: Math.round(sourceQuality * 1000) / 1000,
        llmBoost: 0,
      },
      providerUsed: 'heuristic',
    };
  });

  scored.sort((a, b) => b.finalScore - a.finalScore);

  let providerUsed: RerankProvider = 'heuristic';
  let fallbackUsed = false;

  // Optional Gemini cross-encoder reranking over top 14 candidates
  if (providerConfigured === 'gemini' && scored.length >= 2 && process.env.GEMINI_API_KEY) {
    const topSlice = scored.slice(0, 14);
    const byId = new Map(params.candidates.map((c) => [c.id, c]));
    try {
      const promptItems = topSlice
        .map((item, idx) => {
          const cand = byId.get(item.id)!;
          return `[${idx + 1}] id=${cand.id} section=${cand.sectionName} type=${cand.chunkType}\n${cand.content.slice(0, 360)}`;
        })
        .join('\n\n');

      const rerankRes = await callJsonInteraction<{
        scores: Array<{ id: number; relevance: number }>;
      }>({
        thinkingLevel: 'minimal',
        systemInstruction:
          'Score each candidate passage for how directly it answers the scientific research question on a scale from 0.0 (irrelevant) to 1.0 (directly answers with exact evidence). Return JSON only.',
        prompt: `Question: ${params.queryUnderstanding.originalQuery}\n\nPassages:\n${promptItems}`,
        schema: {
          type: 'object',
          properties: {
            scores: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'integer' },
                  relevance: { type: 'number' },
                },
                required: ['id', 'relevance'],
              },
            },
          },
          required: ['scores'],
        },
      });

      const llmScoreById = new Map<number, number>();
      for (const s of rerankRes.scores ?? []) {
        if (Number.isInteger(s.id) && Number.isFinite(s.relevance)) {
          llmScoreById.set(s.id, clamp01(s.relevance));
        }
      }

      if (llmScoreById.size > 0) {
        for (const item of topSlice) {
          const rel = llmScoreById.get(item.id);
          if (rel !== undefined) {
            const boost = Math.max(-0.18, Math.min(0.18, (rel - 0.5) * 0.36));
            item.breakdown.llmBoost = Math.round(boost * 1000) / 1000;
            item.finalScore = Math.round(clamp01(item.finalScore * 0.72 + rel * 0.28 + boost * 0.25) * 10000) / 10000;
            item.providerUsed = 'gemini';
          }
        }
        scored.sort((a, b) => b.finalScore - a.finalScore);
        providerUsed = 'gemini';
      }
    } catch (err) {
      fallbackUsed = true;
      console.warn(
        '[rag:reranker] Gemini reranker unavailable, falling back to heuristic reranker:',
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  return {
    items: scored,
    providerConfigured,
    providerUsed,
    rerankMs: Date.now() - start,
    fallbackUsed,
  };
}
