import { getGeminiClient } from '../gemini.ts';
import { evidenceSearchCache } from '../perf/cache.ts';
import { estimateTokens } from '../perf/modelRouter.ts';
import {
  isDailyQuotaError,
  isModelQuotaExhausted,
  isTimeoutError,
  markModelQuotaExhausted,
  markModelTransientTimeout,
  withTimeout,
} from '../perf/resilience.ts';
import { recordTelemetry } from '../perf/telemetry.ts';
import { validateGroundedAnswer } from '../rag/orchestrator.ts';
import { hybridRetrieve, type RagRetrievedChunk } from '../rag/retriever.ts';
import { PROMPT_INJECTION_SYSTEM_GUARD, wrapUntrustedSourceBlock } from '../rag/security.ts';

export interface EvidenceSearchItem {
  sourceNumber: number;
  documentId: number;
  documentTitle: string;
  authors: string[];
  publicationYear: number | null;
  discipline: string;
  chunkId: number;
  pageNumber: number;
  pageEnd: number | null;
  sectionName: string;
  canonicalSection: string;
  chunkType: string;
  passage: string;
  relevanceScore: number;
  semanticScore: number;
  lexicalScore: number;
  ftsScore: number;
  rankMethod: string;
  citedInline: boolean;
}

export interface EvidenceExplorerSearchResponse {
  query: string;
  sufficientEvidence: boolean;
  answer: string;
  synthesisStatus: 'ok' | 'fallback' | 'insufficient_evidence' | 'unavailable' | 'retrieval_only';
  synthesisNotice?: string;
  modelUsed: string;
  grounded: boolean;
  unverifiedNumbers: string[];
  invalidCitationsRemoved: number[];
  vectorBackend: string;
  embeddingsUsed: boolean;
  totalCandidateChunks: number;
  duplicatesRemoved: number;
  evidence: EvidenceSearchItem[];
  timing: {
    retrievalMs: number;
    synthesisMs: number;
    totalMs: number;
    cacheHit: boolean;
  };
}

function normalizePassageSignature(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenJaccard(a: string, b: string): number {
  const setA = new Set(a.split(' ').filter((t) => t.length >= 3));
  const setB = new Set(b.split(' ').filter((t) => t.length >= 3));
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersect = 0;
  for (const tok of setA) {
    if (setB.has(tok)) intersect += 1;
  }
  return intersect / (setA.size + setB.size - intersect);
}

export function deduplicateRetrievedChunks(chunks: RagRetrievedChunk[]): {
  unique: RagRetrievedChunk[];
  duplicatesRemoved: number;
} {
  const unique: RagRetrievedChunk[] = [];
  const sigs: Array<{ docId: number; page: number; sig: string }> = [];
  let duplicatesRemoved = 0;

  for (const chunk of chunks) {
    const content = (chunk.content ?? '').trim();
    if (!content) {
      duplicatesRemoved += 1;
      continue;
    }
    const sig = normalizePassageSignature(content);
    if (!sig) {
      duplicatesRemoved += 1;
      continue;
    }
    const isDup = sigs.some(
      (prev) =>
        prev.docId === chunk.documentId &&
        (prev.sig === sig || (prev.page === chunk.pageNumber && tokenJaccard(prev.sig, sig) >= 0.82))
    );
    if (isDup) {
      duplicatesRemoved += 1;
      continue;
    }
    sigs.push({ docId: chunk.documentId, page: chunk.pageNumber, sig });
    unique.push(chunk);
  }

  return { unique, duplicatesRemoved };
}

export async function runEvidenceExplorerSearch(params: {
  userId: number;
  query: string;
  documentIds?: number[];
  topK?: number;
  synthesize?: boolean;
  skipCache?: boolean;
  forceLexicalOnly?: boolean;
  synthesisTimeoutMs?: number;
}): Promise<EvidenceExplorerSearchResponse> {
  const totalStart = Date.now();
  const query = params.query.trim();
  const topK = Math.min(12, Math.max(1, params.topK ?? 8));
  const synthesize = params.synthesize !== false;
  const synthesisTimeoutMs = params.synthesisTimeoutMs ?? 9_000;
  const scopedIds =
    params.documentIds && params.documentIds.length > 0
      ? Array.from(new Set(params.documentIds)).sort((a, b) => a - b)
      : [];
  const cacheKey = `evsearch:v1:${scopedIds.join(',') || 'all'}:${topK}:${synthesize ? 'syn' : 'raw'}:${
    params.forceLexicalOnly ? 'lex' : 'hyb'
  }:${query.toLowerCase()}`;

  if (!params.skipCache) {
    const cached = evidenceSearchCache.get(cacheKey, params.userId) as EvidenceExplorerSearchResponse | null;
    if (cached) {
      return {
        ...cached,
        timing: {
          ...cached.timing,
          totalMs: Date.now() - totalStart,
          cacheHit: true,
        },
      };
    }
  }

  const retrieval = await hybridRetrieve({
    userId: params.userId,
    documentIds: scopedIds.length > 0 ? scopedIds : undefined,
    query,
    topK: Math.min(16, topK + 4),
    forceLexicalOnly: params.forceLexicalOnly,
  });

  const { unique: dedupedChunks, duplicatesRemoved } = deduplicateRetrievedChunks(retrieval.chunks);
  const selected = dedupedChunks.slice(0, topK);

  const bestSemantic = selected.reduce((m, c) => Math.max(m, c.semanticScore), 0);
  const bestLexical = selected.reduce((m, c) => Math.max(m, c.lexicalScore), 0);
  const bestFts = selected.reduce((m, c) => Math.max(m, c.ftsScore), 0);

  const queryTerms = Array.from(
    new Set(
      query
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, ' ')
        .split(/\s+/)
        .filter((t) => t.length >= 3 && !['the', 'and', 'for', 'with', 'that', 'this', 'from', 'what', 'how', 'why', 'who', 'when', 'where', 'are', 'was', 'were', 'have', 'has', 'had', 'does', 'did', 'about', 'into', 'paper', 'papers', 'study', 'research'].includes(t))
    )
  );
  const combinedText = selected.map((c) => c.content.toLowerCase()).join(' ');
  const matchedQueryTerms = queryTerms.filter((t) => combinedText.includes(t)).length;

  const weakEvidence =
    (bestLexical === 0 && bestFts === 0 && matchedQueryTerms === 0 && bestSemantic < 0.62) ||
    (retrieval.insufficientEvidence &&
      bestLexical < 0.15 &&
      bestFts === 0 &&
      (!retrieval.embeddingsUsed || bestSemantic < 0.52));

  if (selected.length === 0 || weakEvidence) {
    const emptyMsg =
      selected.length === 0
        ? 'No indexed evidence passages matched your query in the selected papers. Confirm your papers have finished processing or try broader terms.'
        : 'Insufficient supporting evidence found in your library to reliably answer this question. Review the closest retrieved passages below (if any) or upload a relevant paper.';

    const response: EvidenceExplorerSearchResponse = {
      query,
      sufficientEvidence: false,
      answer: emptyMsg,
      synthesisStatus: 'insufficient_evidence',
      modelUsed: 'none',
      grounded: false,
      unverifiedNumbers: [],
      invalidCitationsRemoved: [],
      vectorBackend: retrieval.vectorBackend,
      embeddingsUsed: retrieval.embeddingsUsed,
      totalCandidateChunks: retrieval.totalCandidateChunks,
      duplicatesRemoved,
      evidence: selected.map((c, idx) => ({
        sourceNumber: idx + 1,
        documentId: c.documentId,
        documentTitle: c.title,
        authors: c.authors,
        publicationYear: c.publicationYear,
        discipline: c.discipline,
        chunkId: c.chunkId,
        pageNumber: c.pageNumber,
        pageEnd: c.pageEnd,
        sectionName: c.sectionName,
        canonicalSection: c.canonicalSection,
        chunkType: c.chunkType,
        passage: c.content.slice(0, 700),
        relevanceScore: c.score,
        semanticScore: c.semanticScore,
        lexicalScore: c.lexicalScore,
        ftsScore: c.ftsScore,
        rankMethod: c.rankMethod,
        citedInline: false,
      })),
      timing: {
        retrievalMs: retrieval.retrievalMs,
        synthesisMs: 0,
        totalMs: Date.now() - totalStart,
        cacheHit: false,
      },
    };

    evidenceSearchCache.set(cacheKey, response, { userId: params.userId });
    return response;
  }

  let answer = '';
  let synthesisStatus: EvidenceExplorerSearchResponse['synthesisStatus'] = 'retrieval_only';
  let synthesisNotice: string | undefined;
  let modelUsed = 'retrieval_only';
  let unverifiedNumbers: string[] = [];
  let invalidCitationsRemoved: number[] = [];
  let citedNumbers = new Set<number>();
  let grounded = false;
  let synthesisMs = 0;

  if (synthesize) {
    const synthStart = Date.now();
    const evidenceXml = selected
      .map((chunk, idx) => {
        const pageLabel =
          chunk.pageEnd && chunk.pageEnd > chunk.pageNumber
            ? `${chunk.pageNumber}-${chunk.pageEnd}`
            : `${chunk.pageNumber}`;
        return wrapUntrustedSourceBlock({
          sourceNumber: idx + 1,
          documentId: chunk.documentId,
          title: chunk.title,
          pageLabel,
          sectionName: chunk.sectionName,
          chunkType: chunk.chunkType,
          discipline: chunk.discipline,
          content: chunk.content.slice(0, 950),
        }).xml;
      })
      .join('\n\n');

    const systemInstruction = `${PROMPT_INJECTION_SYSTEM_GUARD}
You are NAROKA MIND Evidence Explorer.
Answer strictly from the provided [SOURCE N] excerpts.
Format your response with two brief Markdown sections:
### Direct Evidence
- Bullet points stating only facts directly supported by the excerpts, each citing [SOURCE N].
### Interpretation & Gaps
- Briefly note what the evidence does NOT cover or any uncertainty.
Never invent paper titles, page numbers, quotations, or numbers not present in the excerpts.`;

    const prompt = `User question: ${query}\n\nRetrieved evidence excerpts:\n\n${evidenceXml}\n\nProvide a concise, accurate, evidence-grounded answer (max ~170 words).`;

    const primarySynth = 'gemini-3.5-flash-lite';
    const fallbackSynth = 'gemini-helium';
    const candidates = isModelQuotaExhausted(primarySynth)
      ? [fallbackSynth]
      : [primarySynth, fallbackSynth];

    for (const model of candidates) {
      if (isModelQuotaExhausted(model) && candidates.length > 1) continue;
      try {
        const ai = getGeminiClient();
        const interaction = await withTimeout(
          ai.interactions.create({
            model,
            input: prompt,
            system_instruction: systemInstruction,
            generation_config: {
              thinking_level: model === primarySynth ? 'minimal' : 'low',
            },
            store: false,
          }),
          synthesisTimeoutMs,
          `evidence_search_synth:${model}`
        );

        const rawText = (interaction.output_text ?? '').trim();
        if (!rawText) throw new Error('Empty synthesis response.');

        const validated = validateGroundedAnswer(rawText, selected);
        answer = validated.cleanedAnswer;
        citedNumbers = new Set(validated.validSourceNumbers);
        unverifiedNumbers = validated.report.unverifiedNumbers;
        invalidCitationsRemoved = validated.report.invalidCitationsRemoved;
        grounded = validated.report.grounded;
        modelUsed = model;
        synthesisStatus = model === primarySynth ? 'ok' : 'fallback';
        break;
      } catch (err) {
        if (isDailyQuotaError(err)) {
          markModelQuotaExhausted(model, err);
        } else if (isTimeoutError(err)) {
          markModelTransientTimeout(model);
        }
      }
    }

    synthesisMs = Date.now() - synthStart;
    if (!answer) {
      synthesisStatus = 'unavailable';
      synthesisNotice = 'AI interpretation was temporarily unavailable; showing exact retrieved evidence passages below.';
      answer = `Retrieved **${selected.length} verified evidence passage${selected.length === 1 ? '' : 's'}** from your library. Inspect the source-linked excerpts below for exact quotes, page numbers, and sections.`;
    }
  } else {
    answer = `Retrieved **${selected.length} verified evidence passage${selected.length === 1 ? '' : 's'}** from your library.`;
  }

  const evidence: EvidenceSearchItem[] = selected.map((c, idx) => ({
    sourceNumber: idx + 1,
    documentId: c.documentId,
    documentTitle: c.title,
    authors: c.authors,
    publicationYear: c.publicationYear,
    discipline: c.discipline,
    chunkId: c.chunkId,
    pageNumber: c.pageNumber,
    pageEnd: c.pageEnd,
    sectionName: c.sectionName,
    canonicalSection: c.canonicalSection,
    chunkType: c.chunkType,
    passage: c.content.slice(0, 700),
    relevanceScore: c.score,
    semanticScore: c.semanticScore,
    lexicalScore: c.lexicalScore,
    ftsScore: c.ftsScore,
    rankMethod: c.rankMethod,
    citedInline: citedNumbers.has(idx + 1),
  }));

  const response: EvidenceExplorerSearchResponse = {
    query,
    sufficientEvidence: true,
    answer,
    synthesisStatus,
    synthesisNotice,
    modelUsed,
    grounded: grounded || synthesisStatus === 'retrieval_only',
    unverifiedNumbers,
    invalidCitationsRemoved,
    vectorBackend: retrieval.vectorBackend,
    embeddingsUsed: retrieval.embeddingsUsed,
    totalCandidateChunks: retrieval.totalCandidateChunks,
    duplicatesRemoved,
    evidence,
    timing: {
      retrievalMs: retrieval.retrievalMs,
      synthesisMs,
      totalMs: Date.now() - totalStart,
      cacheHit: false,
    },
  };

  if (synthesisStatus === 'ok' || synthesisStatus === 'fallback' || synthesisStatus === 'retrieval_only') {
    evidenceSearchCache.set(cacheKey, response, { userId: params.userId });
  }

  recordTelemetry({
    category: 'retrieval',
    operation: 'evidence_explorer:search',
    model: modelUsed,
    latencyMs: response.timing.totalMs,
    inputTokensEst: estimateTokens(query),
    outputTokensEst: estimateTokens(answer),
    status: synthesisStatus === 'ok' ? 'ok' : synthesisStatus === 'fallback' ? 'fallback' : 'ok',
    cacheHit: false,
  });

  return response;
}
