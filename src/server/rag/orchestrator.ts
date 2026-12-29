import { and, eq, inArray } from 'drizzle-orm';
import { db, getPgErrorCode } from '../../db/index.ts';
import { documentChunks, documents, ragEvidenceRefs, type CitationRef } from '../../db/schema.ts';
import { callJsonInteraction, streamTextInteraction } from '../gemini.ts';
import { UniversalLanguageService } from '../understandx/languageService.ts';
import type { CodeSwitchingMode, ScriptMode, TechTermMode } from '../../types/understandx.ts';
import {
  hybridRetrieve,
  type RagFilterOptions,
  type RagRetrievalResult,
  type RagRetrievedChunk,
} from './retriever.ts';
import { PROMPT_INJECTION_SYSTEM_GUARD, wrapUntrustedSourceBlock } from './security.ts';

export type RagExplanationLevel = 'beginner' | 'intermediate' | 'expert';

export interface EvidenceValidationReport {
  validCitationCount: number;
  invalidCitationsRemoved: number[];
  unverifiedNumbers: string[];
  grounded: boolean;
}

export interface RagRetrievedPreview {
  sourceNumber: number;
  chunkId: number;
  documentId: number;
  title: string;
  authors?: string[];
  publicationYear?: number | null;
  discipline: string;
  pageNumber: number;
  pageEnd: number | null;
  sectionName: string;
  canonicalSection: string;
  chunkType: string;
  excerpt: string;
  score: number;
  semanticScore: number;
  ftsScore: number;
  lexicalScore: number;
  trigramScore: number;
  rankMethod: string;
  citedInline: boolean;
}

export interface RagResponseMeta {
  vectorBackend: RagRetrievalResult['vectorBackend'];
  embeddingsUsed: boolean;
  totalCandidateChunks: number;
  retrievalMs: number;
  rerankProvider?: string;
  rerankMs?: number;
  cacheHit: boolean;
  configVersion: string;
  insufficientEvidence: boolean;
  detectedLanguage: string;
  isRomanizedInput: boolean;
  usedHistoryContext: boolean;
  isMultiDoc: boolean;
  injectionFlagged: boolean;
  evidenceValidation?: EvidenceValidationReport;
  retrievedSources: RagRetrievedPreview[];
}

export interface RagChatOutput {
  answer: string;
  citations: CitationRef[];
  uncertaintyNote: string | null;
  followUpQuestions: string[];
  retrievalMeta: RagResponseMeta;
  rawRetrieved: RagRetrievedChunk[];
}

function buildLevelDirective(level: RagExplanationLevel): string {
  switch (level) {
    case 'beginner':
      return 'EXPLANATION LEVEL — BEGINNER: Explain clearly in plain language with intuitive framing, define technical jargon on first mention, and keep findings accurate without oversimplifying numbers or claims.';
    case 'expert':
      return 'EXPLANATION LEVEL — EXPERT: Provide rigorous peer-review-level synthesis preserving statistical metrics, confidence intervals, assumptions, study design nuances, methodology trade-offs, and exact terminology.';
    default:
      return 'EXPLANATION LEVEL — INTERMEDIATE: Deliver clear academic depth balancing intuition with exact methodologies, metrics, limitations, and evidence citations.';
  }
}

function buildMultiDocDirective(documentCount: number): string {
  if (documentCount < 2) {
    return 'SINGLE-PAPER MODE: Ground every claim strictly in the provided excerpts from the selected paper.';
  }
  return (
    `MULTI-PAPER SYNTHESIS MODE (${documentCount} sources represented): ` +
    'Explicitly compare methodologies, datasets/populations, metrics, and conflicting or complementary findings across papers. ' +
    'Attribute EVERY claim to its exact source paper using [SOURCE N]. ' +
    'Highlight study-design differences (e.g., sample size, dataset, assay, population) when findings appear to conflict, and identify shared research gaps.'
  );
}

function buildCitationFromChunk(chunk: RagRetrievedChunk): CitationRef {
  return {
    documentId: chunk.documentId,
    title: chunk.title,
    authors: chunk.authors,
    publicationYear: chunk.publicationYear,
    pageNumber: chunk.pageNumber,
    pageEnd: chunk.pageEnd ?? chunk.pageNumber,
    excerpt: chunk.content.slice(0, 340),
    sectionName: chunk.sectionName,
    canonicalSection: chunk.canonicalSection,
    chunkId: chunk.chunkId,
    chunkType: chunk.chunkType,
    retrievalScore: chunk.score,
    semanticScore: chunk.semanticScore,
    lexicalScore: chunk.lexicalScore,
    ftsScore: chunk.ftsScore,
    discipline: chunk.discipline,
    rankMethod: chunk.rankMethod,
  };
}

function buildPreviewList(chunks: RagRetrievedChunk[], citedSet: Set<number>): RagRetrievedPreview[] {
  return chunks.map((c, idx) => ({
    sourceNumber: idx + 1,
    chunkId: c.chunkId,
    documentId: c.documentId,
    title: c.title,
    authors: c.authors,
    publicationYear: c.publicationYear,
    discipline: c.discipline,
    pageNumber: c.pageNumber,
    pageEnd: c.pageEnd,
    sectionName: c.sectionName,
    canonicalSection: c.canonicalSection,
    chunkType: c.chunkType,
    excerpt: c.content.slice(0, 420),
    score: c.score,
    semanticScore: c.semanticScore,
    ftsScore: c.ftsScore,
    lexicalScore: c.lexicalScore,
    trigramScore: c.trigramScore,
    rankMethod: c.rankMethod,
    citedInline: citedSet.has(idx + 1),
  }));
}

const CHAT_STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'what', 'how', 'why', 'who',
  'when', 'where', 'are', 'was', 'were', 'have', 'has', 'had', 'does', 'did',
  'about', 'into', 'paper', 'papers', 'study', 'research', 'explain', 'tell', 'give',
]);

/**
 * Shared strict abstention gate for both streaming and non-streaming RAG chat.
 * Prevents off-topic queries from slipping through on weak baseline embedding cosine similarity.
 */
export function isEvidenceTooWeakForChat(query: string, retrieval: RagRetrievalResult): boolean {
  if (retrieval.chunks.length === 0) return true;
  if (retrieval.queryUnderstanding.intent === 'summary') return false;

  const bestSemantic = retrieval.chunks.reduce((m, c) => Math.max(m, c.semanticScore), 0);
  const bestLexical = retrieval.chunks.reduce((m, c) => Math.max(m, c.lexicalScore), 0);
  const bestFts = retrieval.chunks.reduce((m, c) => Math.max(m, c.ftsScore), 0);

  const queryTerms = Array.from(
    new Set(
      query
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, ' ')
        .split(/\s+/)
        .filter((t) => t.length >= 3 && !CHAT_STOP_WORDS.has(t))
    )
  );
  const combinedText = retrieval.chunks.map((c) => c.content.toLowerCase()).join(' ');
  const matchedQueryTerms = queryTerms.filter((t) => combinedText.includes(t)).length;

  // Non-Latin / short queries won't yield ASCII queryTerms — rely on retrieval's own signal for those
  const noAsciiTermsOverlap = queryTerms.length > 0 && matchedQueryTerms === 0;

  return (
    (bestLexical === 0 && bestFts === 0 && noAsciiTermsOverlap && bestSemantic < 0.62) ||
    (retrieval.insufficientEvidence &&
      bestLexical < 0.15 &&
      bestFts === 0 &&
      (!retrieval.embeddingsUsed || bestSemantic < 0.52))
  );
}

/**
 * Deterministic post-generation evidence validator:
 * - Expands and validates grouped/single [SOURCE N] references outside [1..retrieved.length]
 * - Strips invalid/fabricated source numbers strictly
 * - Checks key numeric figures (%, decimals, p-values, sample counts) against retrieved source passages
 */
export function validateGroundedAnswer(
  answer: string,
  retrieved: RagRetrievedChunk[],
  explicitNums?: number[]
): {
  cleanedAnswer: string;
  validSourceNumbers: number[];
  report: EvidenceValidationReport;
} {
  const maxSource = retrieved.length;
  const invalidSet = new Set<number>();
  const validSet = new Set<number>();

  for (const n of explicitNums ?? []) {
    if (Number.isInteger(n) && n >= 1 && n <= maxSource) validSet.add(n);
    else if (Number.isInteger(n)) invalidSet.add(n);
  }

  const cleanedAnswer = answer
    .replace(/\[SOURCES?\s+(\d+(?:\s*(?:,|;|and)\s*(?:SOURCES?\s+)?\d+)*)\]/gi, (_match, rawList: string) => {
      const nums = (rawList.match(/\d+/g) ?? []).map((s) => Number(s));
      const kept: string[] = [];
      for (const num of nums) {
        if (Number.isInteger(num) && num >= 1 && num <= maxSource) {
          validSet.add(num);
          kept.push(`[SOURCE ${num}]`);
        } else if (Number.isInteger(num)) {
          invalidSet.add(num);
        }
      }
      return kept.join(' ');
    })
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+([.,;:!?])/g, '$1')
    .trim();

  // Compare significant quantitative tokens (percentages, decimals, p-values) against retrieved text
  const corpusText = retrieved
    .map((c) => `${c.content} ${c.parentContent ?? ''}`)
    .join(' ')
    .replace(/,/g, '')
    .toLowerCase();

  const answerNoCitations = cleanedAnswer.replace(/\[SOURCE\s+\d+\]/gi, '');
  const numericMatches = answerNoCitations.match(/\b(?:\d+\.\d+%?|\d+%)(?![a-zA-Z0-9_])/g) ?? [];
  const unverified: string[] = [];
  const seenNum = new Set<string>();
  for (const token of numericMatches) {
    const norm = token.replace(/,/g, '').toLowerCase();
    if (seenNum.has(norm)) continue;
    seenNum.add(norm);
    const bare = norm.replace(/%$/, '');
    if (!corpusText.includes(norm) && !corpusText.includes(bare)) {
      unverified.push(token);
    }
    if (unverified.length >= 6) break;
  }

  const validSourceNumbers = Array.from(validSet).sort((a, b) => a - b);
  const invalidCitationsRemoved = Array.from(invalidSet).sort((a, b) => a - b);

  return {
    cleanedAnswer,
    validSourceNumbers,
    report: {
      validCitationCount: validSourceNumbers.length,
      invalidCitationsRemoved,
      unverifiedNumbers: unverified,
      grounded: validSourceNumbers.length > 0 && invalidCitationsRemoved.length === 0 && unverified.length === 0,
    },
  };
}

function assembleUntrustedEvidenceContext(chunks: RagRetrievedChunk[]): {
  evidenceXml: string;
  injectionFlagged: boolean;
} {
  let injectionFlagged = false;
  const seenParentIds = new Set<number>();
  const blocks = chunks.map((chunk, idx) => {
    const pageLabel =
      chunk.pageEnd && chunk.pageEnd > chunk.pageNumber
        ? `${chunk.pageNumber}-${chunk.pageEnd}`
        : `${chunk.pageNumber}`;

    // Expand top 3 child chunks with unique surrounding parent context (no duplicate parent bloat!)
    let text = chunk.content;
    if (
      idx < 3 &&
      chunk.parentChunkId &&
      !seenParentIds.has(chunk.parentChunkId) &&
      chunk.parentContent &&
      chunk.parentContent.length > chunk.content.length &&
      chunk.parentContent.length <= 2600
    ) {
      seenParentIds.add(chunk.parentChunkId);
      text = `${chunk.content}\n\n[Surrounding Section Context]\n${chunk.parentContent.slice(0, 700)}`;
    }

    const wrapped = wrapUntrustedSourceBlock({
      sourceNumber: idx + 1,
      documentId: chunk.documentId,
      title: chunk.title,
      pageLabel,
      sectionName: chunk.sectionName,
      chunkType: chunk.chunkType,
      discipline: chunk.discipline,
      content: text,
    });
    if (wrapped.injectionFlagged) injectionFlagged = true;
    return wrapped.xml;
  });

  return {
    evidenceXml: blocks.join('\n\n'),
    injectionFlagged,
  };
}

function stripNullBytes(value: string): string {
  return value.includes('\u0000') ? value.replace(/\u0000/g, '') : value;
}

function toSafeBps(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.max(0, Math.min(1, value)) * 10000);
}

/**
 * Persists structured RAG evidence references linked to a persisted assistant message.
 * Safely tolerates concurrent document re-indexing or deletion during LLM streaming.
 */
export async function persistRagEvidenceRefs(params: {
  userId: number;
  conversationId: number | null;
  messageId: number;
  retrieved: RagRetrievedChunk[];
  citedChunkIds: Set<number>;
}): Promise<void> {
  if (params.retrieved.length === 0) return;

  const candidateDocIds = Array.from(
    new Set(params.retrieved.map((c) => c.documentId).filter((id) => Number.isInteger(id) && id > 0))
  );
  if (candidateDocIds.length === 0) return;

  const existingDocs = await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.userId, params.userId), inArray(documents.id, candidateDocIds)));
  const validDocIds = new Set(existingDocs.map((d) => d.id));
  if (validDocIds.size === 0) return;

  const candidateChunkIds = Array.from(
    new Set(params.retrieved.map((c) => c.chunkId).filter((id) => Number.isInteger(id) && id > 0))
  );
  const validChunkIds = new Set<number>();
  if (candidateChunkIds.length > 0) {
    const existingChunks = await db
      .select({ id: documentChunks.id })
      .from(documentChunks)
      .where(and(eq(documentChunks.userId, params.userId), inArray(documentChunks.id, candidateChunkIds)));
    for (const row of existingChunks) {
      validChunkIds.add(row.id);
    }
  }

  const rows = params.retrieved
    .filter((chunk) => validDocIds.has(chunk.documentId))
    .map((chunk) => {
      const safePage = Number.isInteger(chunk.pageNumber) && chunk.pageNumber > 0 ? chunk.pageNumber : 1;
      const safePageEnd =
        chunk.pageEnd != null && Number.isInteger(chunk.pageEnd) && chunk.pageEnd >= safePage
          ? chunk.pageEnd
          : safePage;
      return {
        userId: params.userId,
        conversationId: params.conversationId,
        messageId: params.messageId,
        documentId: chunk.documentId,
        chunkId: chunk.chunkId > 0 && validChunkIds.has(chunk.chunkId) ? chunk.chunkId : null,
        documentTitle: stripNullBytes(chunk.title || `Paper #${chunk.documentId}`),
        pageNumber: safePage,
        pageEnd: safePageEnd,
        sectionName: stripNullBytes(chunk.sectionName || 'Document Body'),
        canonicalSection: stripNullBytes(chunk.canonicalSection || 'other'),
        chunkType: stripNullBytes(chunk.chunkType || 'text'),
        passage: stripNullBytes(chunk.content.slice(0, 900)),
        retrievalScoreBps: toSafeBps(chunk.score),
        semanticScoreBps: toSafeBps(chunk.semanticScore),
        lexicalScoreBps: toSafeBps(chunk.lexicalScore),
        ftsRankBps: toSafeBps(chunk.ftsScore),
        rankMethod: stripNullBytes(chunk.rankMethod || 'hybrid_rrf'),
        citedInline: params.citedChunkIds.has(chunk.chunkId),
        metadata: {
          discipline: chunk.discipline,
          trigramScore: Number.isFinite(chunk.trigramScore) ? chunk.trigramScore : 0,
          rrfScore: Number.isFinite(chunk.rrfScore) ? chunk.rrfScore : 0,
          ...(chunk.chunkId > 0 && !validChunkIds.has(chunk.chunkId)
            ? { originalChunkId: chunk.chunkId, chunkReindexed: true }
            : {}),
        },
      };
    });

  if (rows.length === 0) return;

  try {
    await db.insert(ragEvidenceRefs).values(rows);
  } catch (err) {
    // Handle tight race where a document re-indexes between validation and INSERT
    if (getPgErrorCode(err) === '23503') {
      const fallbackRows = rows.map((r) => ({ ...r, chunkId: null }));
      await db.insert(ragEvidenceRefs).values(fallbackRows);
      return;
    }
    throw err;
  }
}

/**
 * Full Non-Streaming Structured RAG Pipeline.
 */
export async function askRagQuestion(params: {
  userId: number;
  documentIds?: number[];
  question: string;
  history?: Array<{ role: string; content: string }>;
  explanationLevel?: RagExplanationLevel;
  filters?: RagFilterOptions;
  language?: string;
  scriptMode?: ScriptMode;
  codeSwitching?: boolean;
  codeSwitchingMode?: CodeSwitchingMode;
  techTermMode?: TechTermMode;
  topK?: number;
}): Promise<RagChatOutput> {
  const retrieval = await hybridRetrieve({
    userId: params.userId,
    documentIds: params.documentIds,
    query: params.question,
    history: params.history,
    filters: params.filters,
    topK: params.topK ?? 8,
  });

  const distinctDocs = new Set(retrieval.chunks.map((c) => c.documentId));

  if (retrieval.chunks.length === 0 || isEvidenceTooWeakForChat(params.question, retrieval)) {
    const emptyMsg =
      retrieval.chunks.length === 0
        ? 'I could not find sufficient evidence for this answer in your uploaded research papers. No indexed passages matched your selected documents and filters.'
        : 'I could not find sufficient evidence for this answer in your uploaded research papers.';
    return {
      answer: emptyMsg,
      citations: [],
      uncertaintyNote:
        retrieval.chunks.length === 0
          ? 'Insufficient evidence: zero matching chunks were retrieved from your authorized documents.'
          : 'Abstained: retrieved passages showed insufficient semantic and lexical overlap to support a grounded answer.',
      followUpQuestions: [
        'Which papers are currently indexed and ready in my library?',
        'Can I rephrase my question using terms from the paper abstract or methodology?',
      ],
      rawRetrieved: retrieval.chunks,
      retrievalMeta: {
        vectorBackend: retrieval.vectorBackend,
        embeddingsUsed: retrieval.embeddingsUsed,
        totalCandidateChunks: retrieval.totalCandidateChunks,
        retrievalMs: retrieval.retrievalMs,
        cacheHit: retrieval.cacheHit,
        configVersion: retrieval.configVersion,
        insufficientEvidence: true,
        detectedLanguage: retrieval.queryUnderstanding.detectedLanguage.code,
        isRomanizedInput: retrieval.queryUnderstanding.detectedLanguage.isRomanizedNonEnglish,
        usedHistoryContext: retrieval.queryUnderstanding.usedHistoryContext,
        isMultiDoc: distinctDocs.size >= 2,
        injectionFlagged: false,
        retrievedSources: buildPreviewList(retrieval.chunks, new Set()),
      },
    };
  }

  const { evidenceXml, injectionFlagged } = assembleUntrustedEvidenceContext(retrieval.chunks);
  const recentHistory = (params.history ?? [])
    .slice(-6)
    .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content.slice(0, 600)}`)
    .join('\n');

  const detectedInput = retrieval.queryUnderstanding.detectedLanguage;
  const resolvedLang =
    !params.language || params.language === 'auto' ? detectedInput.code : params.language;
  const languageDirective =
    resolvedLang && resolvedLang !== 'en'
      ? `\n\n${UniversalLanguageService.buildPromptDirectives({
          language: resolvedLang,
          scriptMode: params.scriptMode ?? (detectedInput.isRomanizedNonEnglish ? 'transliteration' : 'native'),
          codeSwitching: params.codeSwitching,
          codeSwitchingMode: params.codeSwitchingMode,
          techTermMode: params.techTermMode ?? 'keep_english',
          detectedInput,
        }).instruction}`
      : '';

  const level = params.explanationLevel ?? 'intermediate';
  const systemInstruction = [
    'You are NAROKA MIND ("Beyond Papers. Into Intelligence."), a rigorous multidisciplinary evidence-grounded research intelligence engine.',
    PROMPT_INJECTION_SYSTEM_GUARD,
    buildLevelDirective(level),
    buildMultiDocDirective(distinctDocs.size),
    'CITATION RULE: Cite factual statements inline as [SOURCE N]. Report ONLY source numbers that actually appear in the <untrusted_source> tags. Never invent citations, page numbers, DOIs, numbers, authors, or conclusions.',
    'EVIDENCE VS INTERPRETATION: Clearly separate directly reported source findings from analytical synthesis or interpretation.',
    'INSUFFICIENT EVIDENCE RULE: If the retrieved passages do not contain enough evidence to answer the question, state clearly "I could not find sufficient evidence for this answer in your uploaded research papers." and distinguish what IS supported, what is general background, and what is unavailable in the stored papers. Never interpret missing evidence as proof that a claim is false.',
    languageDirective,
  ]
    .filter(Boolean)
    .join('\n\n');

  const aiResponse = await callJsonInteraction<{
    answer: string;
    usedSourceNumbers: number[];
    uncertaintyNote: string | null;
    followUpQuestions: string[];
  }>({
    thinkingLevel: distinctDocs.size >= 2 ? 'low' : 'minimal',
    task: distinctDocs.size >= 2 ? 'multi_doc_comparison' : 'normal_explanation',
    documentCount: distinctDocs.size,
    systemInstruction,
    prompt: `${recentHistory ? `Recent Conversation Context:\n${recentHistory}\n\n` : ''}Retrieved Sources:\n${evidenceXml}\n\nUser Question: ${params.question}`,
    schema: {
      type: 'object',
      properties: {
        answer: { type: 'string' },
        usedSourceNumbers: { type: 'array', items: { type: 'integer' } },
        uncertaintyNote: { type: ['string', 'null'] },
        followUpQuestions: { type: 'array', items: { type: 'string' } },
      },
      required: ['answer', 'usedSourceNumbers', 'followUpQuestions'],
    },
  });

  const validation = validateGroundedAnswer(
    aiResponse.answer,
    retrieval.chunks,
    aiResponse.usedSourceNumbers
  );
  const citedSet = new Set(validation.validSourceNumbers);
  const citations = validation.validSourceNumbers.map((num) =>
    buildCitationFromChunk(retrieval.chunks[num - 1])
  );

  let uncertaintyNote = aiResponse.uncertaintyNote?.trim() || null;
  const cautionParts: string[] = [];
  if (uncertaintyNote) cautionParts.push(uncertaintyNote);
  if (validation.report.invalidCitationsRemoved.length > 0) {
    cautionParts.push(
      `Removed ${validation.report.invalidCitationsRemoved.length} unverified citation marker(s) not matching retrieved passages.`
    );
  }
  if (validation.report.unverifiedNumbers.length > 0) {
    cautionParts.push(
      `Verify numeric value(s) not found verbatim in retrieved excerpts: ${validation.report.unverifiedNumbers.join(', ')}.`
    );
  }
  if (cautionParts.length === 0 && retrieval.insufficientEvidence) {
    cautionParts.push(
      'Low retrieval match strength — the selected papers may not directly address this question. Review the retrieved source previews carefully.'
    );
  } else if (cautionParts.length === 0 && citations.length === 0) {
    cautionParts.push(
      'No specific inline source passages were validated for this answer. Verify claims directly in the source viewer.'
    );
  }
  uncertaintyNote = cautionParts.length > 0 ? cautionParts.join(' ') : null;

  return {
    answer: validation.cleanedAnswer,
    citations,
    uncertaintyNote,
    followUpQuestions: (aiResponse.followUpQuestions ?? []).slice(0, 3),
    rawRetrieved: retrieval.chunks,
    retrievalMeta: {
      vectorBackend: retrieval.vectorBackend,
      embeddingsUsed: retrieval.embeddingsUsed,
      totalCandidateChunks: retrieval.totalCandidateChunks,
      retrievalMs: retrieval.retrievalMs,
      rerankProvider: retrieval.rerankProvider,
      rerankMs: retrieval.rerankMs,
      cacheHit: retrieval.cacheHit,
      configVersion: retrieval.configVersion,
      insufficientEvidence: retrieval.insufficientEvidence || citations.length === 0,
      detectedLanguage: detectedInput.code,
      isRomanizedInput: detectedInput.isRomanizedNonEnglish,
      usedHistoryContext: retrieval.queryUnderstanding.usedHistoryContext,
      isMultiDoc: distinctDocs.size >= 2,
      injectionFlagged,
      evidenceValidation: validation.report,
      retrievedSources: buildPreviewList(retrieval.chunks, citedSet),
    },
  };
}

/**
 * Full Streaming Token-by-Token RAG Pipeline (SSE).
 */
export async function streamRagQuestion(params: {
  userId: number;
  documentIds?: number[];
  question: string;
  history?: Array<{ role: string; content: string }>;
  explanationLevel?: RagExplanationLevel;
  filters?: RagFilterOptions;
  language?: string;
  scriptMode?: ScriptMode;
  codeSwitching?: boolean;
  codeSwitchingMode?: CodeSwitchingMode;
  techTermMode?: TechTermMode;
  topK?: number;
  signal?: AbortSignal;
  onToken: (delta: string) => void;
  onRetrieved?: (meta: RagResponseMeta) => void;
}): Promise<RagChatOutput & { model: string; ttftMs: number | null }> {
  const retrieval = await hybridRetrieve({
    userId: params.userId,
    documentIds: params.documentIds,
    query: params.question,
    history: params.history,
    filters: params.filters,
    topK: params.topK ?? 8,
  });

  const distinctDocs = new Set(retrieval.chunks.map((c) => c.documentId));

  if (retrieval.chunks.length === 0 || isEvidenceTooWeakForChat(params.question, retrieval)) {
    const emptyMsg =
      retrieval.chunks.length === 0
        ? 'I could not find sufficient evidence for this answer in your uploaded research papers. No indexed passages matched your selected documents and filters.'
        : 'I could not find sufficient evidence for this answer in your uploaded research papers.';
    params.onToken(emptyMsg);
    const meta: RagResponseMeta = {
      vectorBackend: retrieval.vectorBackend,
      embeddingsUsed: retrieval.embeddingsUsed,
      totalCandidateChunks: retrieval.totalCandidateChunks,
      retrievalMs: retrieval.retrievalMs,
      cacheHit: retrieval.cacheHit,
      configVersion: retrieval.configVersion,
      insufficientEvidence: true,
      detectedLanguage: retrieval.queryUnderstanding.detectedLanguage.code,
      isRomanizedInput: retrieval.queryUnderstanding.detectedLanguage.isRomanizedNonEnglish,
      usedHistoryContext: retrieval.queryUnderstanding.usedHistoryContext,
      isMultiDoc: distinctDocs.size >= 2,
      injectionFlagged: false,
      retrievedSources: buildPreviewList(retrieval.chunks, new Set()),
    };
    params.onRetrieved?.(meta);
    return {
      answer: emptyMsg,
      citations: [],
      uncertaintyNote:
        retrieval.chunks.length === 0
          ? 'Insufficient evidence: zero matching chunks retrieved from your authorized documents.'
          : 'Abstained: retrieved passages showed insufficient semantic and lexical overlap to support a grounded answer.',
      followUpQuestions: [
        'Which papers are currently ready in my library?',
        'Can I rephrase my question using terms from the paper abstract or methodology?',
      ],
      rawRetrieved: retrieval.chunks,
      retrievalMeta: meta,
      model: 'none',
      ttftMs: 0,
    };
  }

  const { evidenceXml, injectionFlagged } = assembleUntrustedEvidenceContext(retrieval.chunks);
  const detectedInput = retrieval.queryUnderstanding.detectedLanguage;

  // Send early retrieval preview so UI can show sources while tokens stream
  params.onRetrieved?.({
    vectorBackend: retrieval.vectorBackend,
    embeddingsUsed: retrieval.embeddingsUsed,
    totalCandidateChunks: retrieval.totalCandidateChunks,
    retrievalMs: retrieval.retrievalMs,
    cacheHit: retrieval.cacheHit,
    configVersion: retrieval.configVersion,
    insufficientEvidence: retrieval.insufficientEvidence,
    detectedLanguage: detectedInput.code,
    isRomanizedInput: detectedInput.isRomanizedNonEnglish,
    usedHistoryContext: retrieval.queryUnderstanding.usedHistoryContext,
    isMultiDoc: distinctDocs.size >= 2,
    injectionFlagged,
    retrievedSources: buildPreviewList(retrieval.chunks, new Set()),
  });

  const recentHistory = (params.history ?? [])
    .slice(-6)
    .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content.slice(0, 500)}`)
    .join('\n');

  const resolvedLang =
    !params.language || params.language === 'auto' ? detectedInput.code : params.language;
  const languageDirective =
    resolvedLang && resolvedLang !== 'en'
      ? `\n\n${UniversalLanguageService.buildPromptDirectives({
          language: resolvedLang,
          scriptMode: params.scriptMode ?? (detectedInput.isRomanizedNonEnglish ? 'transliteration' : 'native'),
          codeSwitching: params.codeSwitching,
          codeSwitchingMode: params.codeSwitchingMode,
          techTermMode: params.techTermMode ?? 'keep_english',
          detectedInput,
        }).instruction}`
      : '';

  const level = params.explanationLevel ?? 'intermediate';
  const systemInstruction = [
    'You are NAROKA MIND ("Beyond Papers. Into Intelligence."), a rigorous multidisciplinary evidence-grounded research assistant.',
    PROMPT_INJECTION_SYSTEM_GUARD,
    buildLevelDirective(level),
    buildMultiDocDirective(distinctDocs.size),
    'Answer clearly in Markdown using ONLY the provided <untrusted_source> excerpts and prior conversation context. Distinguish directly reported paper evidence from general background and unavailable information. Cite every factual claim inline as [SOURCE N] (e.g. [SOURCE 1]). Never fabricate citations, page numbers, DOIs, author names, or numbers. If the answer is not present in the retrieved passages, reply: "I could not find sufficient evidence for this answer in your uploaded research papers."',
    languageDirective,
  ]
    .filter(Boolean)
    .join('\n\n');

  const streamed = await streamTextInteraction({
    task: distinctDocs.size >= 2 ? 'multi_doc_comparison' : 'normal_explanation',
    documentCount: distinctDocs.size,
    signal: params.signal,
    onToken: params.onToken,
    systemInstruction,
    prompt: `${recentHistory ? `Recent Conversation Context:\n${recentHistory}\n\n` : ''}Retrieved Sources:\n${evidenceXml}\n\nUser Question: ${params.question}`,
  });

  // Deterministic inline [SOURCE N] & numeric evidence validation
  const validation = validateGroundedAnswer(streamed.text, retrieval.chunks);
  const citedIndices = validation.validSourceNumbers;
  const referenced = new Set(citedIndices);
  const citations = citedIndices.map((num) => buildCitationFromChunk(retrieval.chunks[num - 1]));

  const streamCautions: string[] = [];
  if (citedIndices.length === 0) {
    streamCautions.push('No inline [SOURCE N] references matched directly; verify this response against the retrieved source previews.');
  } else if (retrieval.insufficientEvidence) {
    streamCautions.push('Retrieved passages had relatively low overlap with your question; verify completeness against the original pages.');
  }
  if (validation.report.invalidCitationsRemoved.length > 0) {
    streamCautions.push(`Removed ${validation.report.invalidCitationsRemoved.length} invalid citation marker(s).`);
  }
  if (validation.report.unverifiedNumbers.length > 0) {
    streamCautions.push(`Verify numeric figure(s) not matched verbatim in retrieved excerpts: ${validation.report.unverifiedNumbers.join(', ')}.`);
  }
  const uncertaintyNote = streamCautions.length > 0 ? streamCautions.join(' ') : null;

  const followUpQuestions =
    distinctDocs.size >= 2
      ? [
          'Compare the sample sizes and evaluation metrics across these papers.',
          'Which findings directly contradict or qualify each other?',
          'What research gaps remain unanswered across the selected studies?',
        ]
      : [
          'Summarize the exact methodology and experimental setup.',
          'What limitations or caveats do the authors report?',
          'Which tables or equations contain the key quantitative findings?',
        ];

  return {
    answer: validation.cleanedAnswer,
    citations,
    uncertaintyNote,
    followUpQuestions,
    rawRetrieved: retrieval.chunks,
    model: streamed.model,
    ttftMs: streamed.ttftMs,
    retrievalMeta: {
      vectorBackend: retrieval.vectorBackend,
      embeddingsUsed: retrieval.embeddingsUsed,
      totalCandidateChunks: retrieval.totalCandidateChunks,
      retrievalMs: retrieval.retrievalMs,
      rerankProvider: retrieval.rerankProvider,
      rerankMs: retrieval.rerankMs,
      cacheHit: retrieval.cacheHit,
      configVersion: retrieval.configVersion,
      insufficientEvidence: retrieval.insufficientEvidence || citedIndices.length === 0,
      detectedLanguage: detectedInput.code,
      isRomanizedInput: detectedInput.isRomanizedNonEnglish,
      usedHistoryContext: retrieval.queryUnderstanding.usedHistoryContext,
      isMultiDoc: distinctDocs.size >= 2,
      injectionFlagged,
      evidenceValidation: validation.report,
      retrievedSources: buildPreviewList(retrieval.chunks, referenced),
    },
  };
}
