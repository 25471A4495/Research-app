import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db, extractPgErrorDetails, formatPgErrorSummary } from '../../db/index.ts';
import {
  activityLogs,
  analysisResults,
  documentChunks,
  documentPages,
  documents,
  paperComparisons,
  researchGaps,
  type CitationRef,
  type ComparisonDimension,
  type GapEvidenceRef,
  type KeyTermEntry,
  type SimplificationLevel,
} from '../../db/schema.ts';
import {
  callJsonInteraction,
  callTextInteraction,
  cosineSimilarity,
  embedTexts,
  formatGeminiError,
  streamTextInteraction,
} from '../gemini.ts';
import { chunkPages, extractPdfPagesWithOcrFallback } from '../pdf.ts';
import { getSafeDocumentSelectAsync, normalizeDocumentRow } from '../dbCompat.ts';
import { readDocumentBuffer } from '../storage.ts';
import { UniversalLanguageService } from '../understandx/languageService.ts';
import {
  type CodeSwitchingMode,
  type ScriptMode,
  type TechTermMode,
} from '../understandx/prompts.ts';
import { dashboardCache, invalidateDocumentCaches, retrievalCache } from '../perf/cache.ts';
import { enqueueBackgroundJob, registerJobHandler } from '../perf/jobs.ts';
import { recordTelemetry } from '../perf/telemetry.ts';
import { indexDocumentForRag } from '../rag/indexer.ts';
import {
  askRagQuestion,
  streamRagQuestion,
  type RagExplanationLevel,
  type RagResponseMeta,
} from '../rag/orchestrator.ts';
import type { RagFilterOptions, RagRetrievedChunk } from '../rag/retriever.ts';

async function logActivity(
  userId: number,
  actionType: string,
  description: string,
  documentId?: number | null
) {
  try {
    await db.insert(activityLogs).values({
      userId,
      actionType,
      description,
      documentId: documentId ?? null,
    });
    dashboardCache.invalidateUser(userId);
  } catch (err) {
    console.error('Failed to log activity:', err);
  }
}

function buildCompactContext(
  pages: Array<{ pageNumber: number; textContent: string }>,
  maxChars = 48000
): string {
  const parts: string[] = [];
  let total = 0;
  for (const p of pages) {
    const header = `\n--- PAGE ${p.pageNumber} ---\n`;
    const available = maxChars - total - header.length;
    if (available <= 200) break;
    const text = p.textContent.slice(0, available);
    parts.push(header + text);
    total += header.length + text.length;
  }
  return parts.join('\n');
}

// ==========================================
// 1. RESEARCH ANALYSIS AGENT
// ==========================================
interface StructuredPaperAnalysis {
  title: string;
  authors: string[];
  publicationYear: number | null;
  abstract: string;
  researchProblem: string;
  objectives: string[];
  researchQuestions: string[];
  methodology: string;
  algorithms: string[];
  datasets: string[];
  experimentalSetup: string;
  results: string;
  keyFindings: string[];
  researchContributions: string[];
  limitations: string[];
  futureDirections: string[];
  conclusion: string;
  topics: string[];
  keyTerms: KeyTermEntry[];
  prerequisites: string[];
}

export async function runResearchAnalysisAgent(
  pages: Array<{ pageNumber: number; textContent: string }>,
  fallbackTitle: string
): Promise<StructuredPaperAnalysis> {
  const context = buildCompactContext(pages, 52000);

  return callJsonInteraction<StructuredPaperAnalysis>({
    task: 'research_analysis',
    thinkingLevel: 'low',
    systemInstruction:
      'You are the Research Analysis Agent inside NAROKA MIND. Extract strictly factual, evidence-grounded metadata and structural analysis from the provided academic paper text. Never fabricate citations, authors, datasets, metrics, findings, contributions, conclusions, or publication years. If a field is not stated in the paper, return an empty array, null (for publicationYear), or explicitly note "Not explicitly reported in the extracted text."',
    prompt: `Analyze the following extracted academic paper (fallback filename title: "${fallbackTitle}"). Extract every requested field accurately, including keyFindings, researchContributions, and conclusion:\n\n${context}`,
    schema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        authors: { type: 'array', items: { type: 'string' } },
        publicationYear: { type: ['integer', 'null'] },
        abstract: { type: 'string' },
        researchProblem: { type: 'string' },
        objectives: { type: 'array', items: { type: 'string' } },
        researchQuestions: { type: 'array', items: { type: 'string' } },
        methodology: { type: 'string' },
        algorithms: { type: 'array', items: { type: 'string' } },
        datasets: { type: 'array', items: { type: 'string' } },
        experimentalSetup: { type: 'string' },
        results: { type: 'string' },
        keyFindings: { type: 'array', items: { type: 'string' } },
        researchContributions: { type: 'array', items: { type: 'string' } },
        limitations: { type: 'array', items: { type: 'string' } },
        futureDirections: { type: 'array', items: { type: 'string' } },
        conclusion: { type: 'string' },
        topics: { type: 'array', items: { type: 'string' } },
        keyTerms: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              term: { type: 'string' },
              definition: { type: 'string' },
              prerequisite: { type: 'string' },
            },
            required: ['term', 'definition'],
          },
        },
        prerequisites: { type: 'array', items: { type: 'string' } },
      },
      required: [
        'title',
        'authors',
        'abstract',
        'researchProblem',
        'objectives',
        'researchQuestions',
        'methodology',
        'algorithms',
        'datasets',
        'experimentalSetup',
        'results',
        'keyFindings',
        'researchContributions',
        'limitations',
        'futureDirections',
        'conclusion',
        'topics',
        'keyTerms',
        'prerequisites',
      ],
    },
  });
}

// ==========================================
// 2. CONCEPT EXPLANATION AGENT
// ==========================================
export async function runConceptExplanationAgent(
  level: 'beginner' | 'intermediate' | 'advanced',
  analysis: {
    title: string;
    abstract: string;
    researchProblem: string;
    methodology: string;
    algorithms: string[];
    results: string;
    limitations: string[];
    keyTerms: KeyTermEntry[];
  },
  pagesSample: string
): Promise<SimplificationLevel> {
  const audienceGuide = {
    beginner:
      'Explain for a motivated undergraduate or newcomer using plain everyday analogies, avoiding unexplained jargon, and breaking concepts step-by-step.',
    intermediate:
      'Explain for a graduate student or engineer familiar with foundational concepts, emphasizing how methods fit together and why design choices were made.',
    advanced:
      'Explain for a domain researcher focusing on algorithmic assumptions, mathematical formulation, experimental rigor, subtle trade-offs, and validity threats.',
  }[level];

  return callJsonInteraction<SimplificationLevel>({
    task: 'normal_explanation',
    thinkingLevel: 'low',
    systemInstruction: `You are the Concept Explanation Agent inside NAROKA MIND. ${audienceGuide} Stay strictly faithful to the paper without inventing findings or metrics.`,
    prompt: `Create a ${level}-level simplification of this paper:\nTitle: ${analysis.title}\nAbstract: ${analysis.abstract}\nProblem: ${analysis.researchProblem}\nMethodology: ${analysis.methodology}\nAlgorithms: ${analysis.algorithms.join(', ')}\nResults: ${analysis.results}\nLimitations: ${analysis.limitations.join('; ')}\n\nExcerpt:\n${pagesSample.slice(0, 14000)}`,
    schema: {
      type: 'object',
      properties: {
        summary: { type: 'string' },
        keyConcepts: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              term: { type: 'string' },
              explanation: { type: 'string' },
            },
            required: ['term', 'explanation'],
          },
        },
        methodologyExplained: { type: 'string' },
        mathAndAlgorithms: { type: 'string' },
        takeaways: { type: 'array', items: { type: 'string' } },
      },
      required: [
        'summary',
        'keyConcepts',
        'methodologyExplained',
        'mathAndAlgorithms',
        'takeaways',
      ],
    },
  });
}

export async function runSectionDeepDiveAgent(params: {
  title: string;
  sectionName: string;
  sectionContent: string;
  level: 'beginner' | 'intermediate' | 'advanced';
  question?: string;
}): Promise<string> {
  return callTextInteraction({
    thinkingLevel: 'low',
    systemInstruction: `You are the Concept Explanation Agent inside NAROKA MIND. Provide a clear, structured ${params.level}-level deeper explanation of the specified paper section in Markdown. Never invent citations or experimental numbers not present in the source section.`,
    prompt: `Paper: "${params.title}"\nSection: ${params.sectionName}\nContent:\n${params.sectionContent}\n\n${
      params.question
        ? `User's specific question: ${params.question}`
        : 'Provide a thorough explanation breaking down technical terminology, intuition, any underlying math/algorithms, and why this section matters.'
    }`,
  });
}

export interface GeneratedQuizQuestion {
  id: string;
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
  concept: string;
}

export async function runQuizGeneratorAgent(params: {
  title: string;
  abstract: string;
  methodology: string;
  algorithms: string[];
  results: string;
  limitations: string[];
  keyTerms: KeyTermEntry[];
  level: 'beginner' | 'intermediate' | 'advanced';
}): Promise<GeneratedQuizQuestion[]> {
  const result = await callJsonInteraction<{ questions: GeneratedQuizQuestion[] }>({
    thinkingLevel: 'low',
    systemInstruction:
      'You are an academic tutor creating concept-check multiple choice questions strictly grounded in the provided research paper summary. Generate 5 clear questions with exactly 4 options each and a concise educational explanation referencing the paper concept.',
    prompt: `Level: ${params.level}\nPaper: ${params.title}\nAbstract: ${params.abstract}\nMethodology: ${params.methodology}\nAlgorithms: ${params.algorithms.join(', ')}\nResults: ${params.results}\nLimitations: ${params.limitations.join('; ')}\nKey Terms: ${params.keyTerms.map((t) => `${t.term}: ${t.definition}`).join('; ')}`,
    schema: {
      type: 'object',
      properties: {
        questions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              question: { type: 'string' },
              options: { type: 'array', items: { type: 'string' } },
              correctIndex: { type: 'integer' },
              explanation: { type: 'string' },
              concept: { type: 'string' },
            },
            required: ['id', 'question', 'options', 'correctIndex', 'explanation', 'concept'],
          },
        },
      },
      required: ['questions'],
    },
  });
  return (result.questions ?? []).slice(0, 6);
}

// ==========================================
// 3. KNOWLEDGE RETRIEVAL AGENT (Cached Hybrid Semantic + Lexical RAG)
// ==========================================
function lexicalScore(queryTokens: string[], rawQuery: string, text: string): number {
  if (queryTokens.length === 0) return 0;
  const lower = text.toLowerCase();
  let matches = 0;
  let tfBonus = 0;
  for (const tok of queryTokens) {
    const idx = lower.indexOf(tok);
    if (idx !== -1) {
      matches += 1;
      if (lower.indexOf(tok, idx + tok.length) !== -1) tfBonus += 0.15;
    }
  }
  const phraseBonus = rawQuery.length >= 8 && lower.includes(rawQuery.toLowerCase()) ? 0.25 : 0;
  return Math.min(1, matches / queryTokens.length + tfBonus / queryTokens.length + phraseBonus);
}

export interface RetrievedChunk {
  documentId: number;
  title: string;
  pageNumber: number;
  content: string;
  score: number;
}

export async function retrieveRelevantChunks(params: {
  userId: number;
  documentIds: number[];
  query: string;
  topK?: number;
  pageMin?: number;
  pageMax?: number;
  minScore?: number;
}): Promise<RetrievedChunk[]> {
  const start = Date.now();
  const topK = Math.min(20, Math.max(1, params.topK ?? 8));
  const sortedIds = [...new Set(params.documentIds)].sort((a, b) => a - b);
  const cacheKey = `ret:${sortedIds.join(',')}:${topK}:${params.pageMin ?? 0}:${params.pageMax ?? 0}:${params.query.trim().toLowerCase()}`;

  const cached = retrievalCache.get(cacheKey, params.userId) as RetrievedChunk[] | null;
  if (cached) {
    recordTelemetry({
      category: 'retrieval',
      operation: 'hybrid_rag',
      latencyMs: Date.now() - start,
      cacheHit: true,
      userId: params.userId,
      status: 'ok',
    });
    return cached;
  }

  const dbStart = Date.now();
  const docs = await db
    .select({ id: documents.id, title: documents.title })
    .from(documents)
    .where(
      and(
        eq(documents.userId, params.userId),
        sortedIds.length > 0 ? inArray(documents.id, sortedIds) : undefined
      )
    );

  if (docs.length === 0) return [];
  const docTitleMap = new Map(docs.map((d) => [d.id, d.title]));
  const targetDocIds = docs.map((d) => d.id);

  const chunks = await db
    .select({
      documentId: documentChunks.documentId,
      pageNumber: documentChunks.pageNumber,
      content: documentChunks.content,
      embedding: documentChunks.embedding,
    })
    .from(documentChunks)
    .where(
      and(eq(documentChunks.userId, params.userId), inArray(documentChunks.documentId, targetDocIds))
    );

  recordTelemetry({
    category: 'db',
    operation: 'load_chunks_for_rag',
    latencyMs: Date.now() - dbStart,
    userId: params.userId,
    status: 'ok',
  });

  if (chunks.length === 0) return [];

  const filtered = chunks.filter((c) => {
    if (params.pageMin != null && c.pageNumber < params.pageMin) return false;
    if (params.pageMax != null && c.pageNumber > params.pageMax) return false;
    return true;
  });

  if (filtered.length === 0) return [];

  let queryEmbedding: number[] | null = null;
  try {
    const [emb] = await embedTexts([params.query]);
    queryEmbedding = emb;
  } catch {
    queryEmbedding = null;
  }

  const queryTokens = params.query
    .toLowerCase()
    .split(/[^a-z0-9\u0900-\u0C7F]+/)
    .filter((w) => w.length >= 3);

  const scored: RetrievedChunk[] = filtered.map((chunk) => {
    const lex = lexicalScore(queryTokens, params.query.trim(), chunk.content);
    let sem = 0;
    if (queryEmbedding && Array.isArray(chunk.embedding) && chunk.embedding.length > 0) {
      sem = Math.max(0, cosineSimilarity(queryEmbedding, chunk.embedding));
    }
    const score = queryEmbedding && chunk.embedding ? sem * 0.68 + lex * 0.32 : lex;
    return {
      documentId: chunk.documentId,
      title: docTitleMap.get(chunk.documentId) ?? `Paper #${chunk.documentId}`,
      pageNumber: chunk.pageNumber,
      content: chunk.content,
      score,
    };
  });

  scored.sort((a, b) => b.score - a.score);

  // Suppress near-duplicate passages & enforce minimum relevance floor
  const minScore = params.minScore ?? 0;
  const deduped: RetrievedChunk[] = [];
  const seen = new Set<string>();
  for (const item of scored) {
    if (item.score < minScore && deduped.length >= 2) continue;
    const sig = item.content.slice(0, 140).toLowerCase().replace(/\s+/g, ' ');
    if (seen.has(sig)) continue;
    seen.add(sig);
    deduped.push(item);
    if (deduped.length >= topK) break;
  }

  retrievalCache.set(cacheKey, deduped, { userId: params.userId });
  recordTelemetry({
    category: 'retrieval',
    operation: 'hybrid_rag',
    latencyMs: Date.now() - start,
    retrievalMs: Date.now() - start,
    cacheHit: false,
    userId: params.userId,
    status: 'ok',
  });
  return deduped;
}

// ==========================================
// 4. DOCUMENT-GROUNDED RAG CHAT ORCHESTRATOR
// ==========================================
export async function runGroundedChatAgent(params: {
  userId: number;
  documentIds: number[];
  question: string;
  history: Array<{ role: string; content: string }>;
  explanationLevel?: RagExplanationLevel;
  filters?: RagFilterOptions;
  language?: string;
  scriptMode?: ScriptMode;
  codeSwitching?: boolean;
  codeSwitchingMode?: CodeSwitchingMode;
  techTermMode?: TechTermMode;
}): Promise<{
  answer: string;
  citations: CitationRef[];
  uncertaintyNote: string | null;
  followUpQuestions: string[];
  retrievalMeta?: RagResponseMeta;
  rawRetrieved?: RagRetrievedChunk[];
}> {
  const out = await askRagQuestion({
    userId: params.userId,
    documentIds: params.documentIds,
    question: params.question,
    history: params.history,
    explanationLevel: params.explanationLevel,
    filters: params.filters,
    language: params.language,
    scriptMode: params.scriptMode,
    codeSwitching: params.codeSwitching,
    codeSwitchingMode: params.codeSwitchingMode,
    techTermMode: params.techTermMode,
    topK: 10,
  });

  return {
    answer: out.answer,
    citations: out.citations,
    uncertaintyNote: out.uncertaintyNote,
    followUpQuestions: out.followUpQuestions,
    retrievalMeta: out.retrievalMeta,
    rawRetrieved: out.rawRetrieved,
  };
}

/**
 * True token-streaming RAG chat agent using Server-Sent Events backed by RAG v2 hybrid retrieval.
 */
export async function streamGroundedChatAgent(params: {
  userId: number;
  documentIds: number[];
  question: string;
  history: Array<{ role: string; content: string }>;
  explanationLevel?: RagExplanationLevel;
  filters?: RagFilterOptions;
  language?: string;
  scriptMode?: ScriptMode;
  codeSwitching?: boolean;
  codeSwitchingMode?: CodeSwitchingMode;
  techTermMode?: TechTermMode;
  signal?: AbortSignal;
  onToken: (delta: string) => void;
  onRetrieved?: (meta: RagResponseMeta) => void;
}): Promise<{
  answer: string;
  citations: CitationRef[];
  uncertaintyNote: string | null;
  followUpQuestions: string[];
  model: string;
  ttftMs: number | null;
  retrievalMs: number;
  retrievalMeta: RagResponseMeta;
  rawRetrieved: RagRetrievedChunk[];
}> {
  const out = await streamRagQuestion({
    userId: params.userId,
    documentIds: params.documentIds,
    question: params.question,
    history: params.history,
    explanationLevel: params.explanationLevel,
    filters: params.filters,
    language: params.language,
    scriptMode: params.scriptMode,
    codeSwitching: params.codeSwitching,
    codeSwitchingMode: params.codeSwitchingMode,
    techTermMode: params.techTermMode,
    topK: 8,
    signal: params.signal,
    onToken: params.onToken,
    onRetrieved: params.onRetrieved,
  });

  return {
    answer: out.answer,
    citations: out.citations,
    uncertaintyNote: out.uncertaintyNote,
    followUpQuestions: out.followUpQuestions,
    model: out.model,
    ttftMs: out.ttftMs,
    retrievalMs: out.retrievalMeta.retrievalMs,
    retrievalMeta: out.retrievalMeta,
    rawRetrieved: out.rawRetrieved,
  };
}

// ==========================================
// 5. RESEARCH COMPARISON AGENT
// ==========================================
export async function runComparisonAgent(userId: number, documentIds: number[]) {
  const uniqueIds = Array.from(new Set(documentIds));
  if (uniqueIds.length < 2) {
    throw new Error('Select at least 2 analyzed papers to run a comparison.');
  }

  const analyses = await db
    .select()
    .from(analysisResults)
    .where(and(eq(analysisResults.userId, userId), inArray(analysisResults.documentId, uniqueIds)));

  if (analyses.length < 2) {
    throw new Error('At least 2 of the selected papers must finish analysis before comparing.');
  }

  const validDocIds = new Set(analyses.map((a) => a.documentId));

  // Fetch representative chunk page numbers per paper to ground pageRef hints
  const pageChunks = await db
    .select({
      documentId: documentChunks.documentId,
      pageNumber: documentChunks.pageNumber,
      canonicalSection: documentChunks.canonicalSection,
    })
    .from(documentChunks)
    .where(and(eq(documentChunks.userId, userId), inArray(documentChunks.documentId, uniqueIds)));

  const pageMap = new Map<number, number>();
  for (const ch of pageChunks) {
    if (!pageMap.has(ch.documentId) && ch.pageNumber > 0) {
      pageMap.set(ch.documentId, ch.pageNumber);
    }
  }

  const papersContext = analyses
    .map(
      (a) =>
        `PAPER documentId=${a.documentId}: "${a.title}" (${a.publicationYear ?? 'Year N/A'})\n` +
        `Authors: ${a.authors.join(', ') || 'Not listed'}\n` +
        `Problem: ${a.researchProblem}\n` +
        `Objectives: ${a.objectives.join('; ')}\n` +
        `Models/Algorithms: ${a.algorithms.join(', ')}\n` +
        `Methodology: ${a.methodology}\n` +
        `Datasets: ${a.datasets.join(', ')}\n` +
        `Experimental Setup & Metrics: ${a.experimentalSetup}\n` +
        `Findings/Results: ${a.results}\n` +
        `Limitations: ${a.limitations.join('; ')}\n` +
        `Future Directions / Gaps: ${a.futureDirections.join('; ')}`
    )
    .join('\n\n---\n\n');

  const generated = await callJsonInteraction<{
    title: string;
    summary: string;
    matrix: ComparisonDimension[];
  }>({
    thinkingLevel: 'medium',
    systemInstruction:
      'You are the Research Comparison Agent inside NAROKA MIND. Compare the provided papers systematically across these exact 8 dimensions: "Research Objectives", "Methodologies", "Datasets", "Models and Techniques", "Evaluation Metrics", "Findings", "Limitations", and "Research Gaps". Only cite exact documentIds provided in the input. Never fabricate findings, datasets, or metrics; write "Not explicitly reported" when absent.',
    prompt: `Produce a structured comparative synthesis across these papers:\n\n${papersContext}`,
    schema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        summary: { type: 'string' },
        matrix: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              dimension: { type: 'string' },
              values: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    documentId: { type: 'integer' },
                    title: { type: 'string' },
                    finding: { type: 'string' },
                    pageRef: { type: ['integer', 'null'] },
                  },
                  required: ['documentId', 'title', 'finding'],
                },
              },
              synthesis: { type: 'string' },
            },
            required: ['dimension', 'values', 'synthesis'],
          },
        },
      },
      required: ['title', 'summary', 'matrix'],
    },
  });

  const validTitleMap = new Map(analyses.map((a) => [a.documentId, a.title]));

  // Sanitize documentId references and canonical titles so fabricated values can never enter the DB
  const sanitizedMatrix: ComparisonDimension[] = (generated.matrix ?? []).map((row) => ({
    dimension: row.dimension,
    synthesis: row.synthesis,
    values: (row.values ?? [])
      .filter((v) => validDocIds.has(v.documentId))
      .map((v) => ({
        documentId: v.documentId,
        title: validTitleMap.get(v.documentId) ?? v.title,
        finding: v.finding,
        pageRef:
          typeof v.pageRef === 'number' && v.pageRef > 0
            ? Math.round(v.pageRef)
            : (pageMap.get(v.documentId) ?? null),
      })),
  }));

  const [saved] = await db
    .insert(paperComparisons)
    .values({
      userId,
      title: generated.title || `Comparison of ${analyses.length} papers`,
      documentIds: analyses.map((a) => a.documentId),
      matrix: sanitizedMatrix,
      summary: generated.summary,
      reviewStatus: 'ai_generated',
    })
    .returning();

  await logActivity(
    userId,
    'comparison_created',
    `Compared ${analyses.length} papers: ${saved.title}`
  );

  return saved;
}

// ==========================================
// 6. RESEARCH GAP ANALYSIS AGENT
// ==========================================
export async function runGapAnalysisAgent(userId: number, documentIds?: number[]) {
  const queryDocs =
    documentIds && documentIds.length > 0
      ? and(eq(analysisResults.userId, userId), inArray(analysisResults.documentId, documentIds))
      : eq(analysisResults.userId, userId);

  const analyses = await db.select().from(analysisResults).where(queryDocs);

  if (analyses.length === 0) {
    throw new Error('Upload and analyze at least one paper before exploring research gaps.');
  }

  const context = analyses
    .map(
      (a) =>
        `PAPER documentId=${a.documentId}: "${a.title}" (${a.publicationYear ?? 'N/A'})\n` +
        `Problem: ${a.researchProblem}\n` +
        `Methodology: ${a.methodology}\n` +
        `Algorithms: ${a.algorithms.join(', ')}\n` +
        `Datasets: ${a.datasets.join(', ')}\n` +
        `Results: ${a.results}\n` +
        `Author-reported Limitations: ${a.limitations.join(' | ')}\n` +
        `Future Directions: ${a.futureDirections.join(' | ')}`
    )
    .join('\n\n---\n\n');

  const validDocMap = new Map(analyses.map((a) => [a.documentId, a.title]));

  const generated = await callJsonInteraction<{
    gaps: Array<{
      title: string;
      description: string;
      category: 'author_reported' | 'evidence_supported' | 'ai_hypothesis';
      potentialDirection: string;
      evidence: GapEvidenceRef[];
    }>;
  }>({
    thinkingLevel: 'medium',
    systemInstruction:
      'You are the Research Gap Analysis Agent. Identify repeated limitations, underexplored areas, methodological differences, contradictory findings, and promising directions grounded strictly in the provided analyses. Classify every gap into exactly one category: "author_reported" (explicitly stated limitation/future work by the authors), "evidence_supported" (observable pattern across multiple papers in the set), or "ai_hypothesis" (speculative AI-generated opportunity requiring human verification). Use only provided documentIds. Set pageNumber to 1 if an exact page number is unavailable from the summary.',
    prompt: `Identify 4 to 7 distinct, well-evidenced research gaps from these ${analyses.length} analyzed papers:\n\n${context}`,
    schema: {
      type: 'object',
      properties: {
        gaps: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              description: { type: 'string' },
              category: {
                type: 'string',
                enum: ['author_reported', 'evidence_supported', 'ai_hypothesis'],
              },
              potentialDirection: { type: 'string' },
              evidence: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    documentId: { type: 'integer' },
                    title: { type: 'string' },
                    pageNumber: { type: 'integer' },
                    quote: { type: 'string' },
                  },
                  required: ['documentId', 'title', 'pageNumber', 'quote'],
                },
              },
            },
            required: ['title', 'description', 'category', 'potentialDirection', 'evidence'],
          },
        },
      },
      required: ['gaps'],
    },
  });

  const created = [];
  for (const gap of generated.gaps ?? []) {
    const cleanEvidence = (gap.evidence ?? [])
      .filter((e) => validDocMap.has(e.documentId))
      .map((e) => ({
        documentId: e.documentId,
        title: validDocMap.get(e.documentId)!,
        pageNumber: typeof e.pageNumber === 'number' && e.pageNumber >= 1 ? Math.round(e.pageNumber) : 1,
        quote: e.quote,
      }));
    const sourceDocIds = Array.from(new Set(cleanEvidence.map((e) => e.documentId)));
    const [row] = await db
      .insert(researchGaps)
      .values({
        userId,
        title: gap.title,
        description: gap.description,
        category: gap.category,
        potentialDirection: gap.potentialDirection,
        evidence: cleanEvidence,
        sourceDocumentIds: sourceDocIds,
        verificationStatus: 'ai_generated',
      })
      .returning();
    created.push(row);
  }

  await logActivity(
    userId,
    'gaps_discovered',
    `Discovered ${created.length} candidate research gaps across ${analyses.length} paper(s)`
  );

  return created;
}

// ==========================================
// 7. BACKGROUND DOCUMENT INTELLIGENCE PIPELINE (Persistent Job Queue)
// ==========================================
registerJobHandler('document_process', async (payload, ctx) => {
  const documentId = Number(payload.documentId);
  await ctx.updateProgress(10, 'extracting_pdf');
  try {
    await processDocumentPipeline(documentId, ctx.userId, async (p, stage) => {
      await ctx.updateProgress(p, stage);
    });
    invalidateDocumentCaches(ctx.userId, documentId);
    return { documentId, status: 'completed' };
  } catch (error) {
    const pgDetails = extractPgErrorDetails(error);
    const message = pgDetails ? formatPgErrorSummary(error) : formatGeminiError(error);
    if (pgDetails) {
      console.error('[orchestrator] document_process database failure:', {
        documentId,
        userId: ctx.userId,
        ...pgDetails,
      });
    }
    await db
      .update(documents)
      .set({
        status: 'failed',
        errorMessage: message.slice(0, 1200),
        updatedAt: new Date(),
      })
      .where(and(eq(documents.id, documentId), eq(documents.userId, ctx.userId)));
    await logActivity(ctx.userId, 'processing_failed', `Processing failed: ${message.slice(0, 600)}`, documentId);
    invalidateDocumentCaches(ctx.userId, documentId);
    if (pgDetails) {
      throw new Error(message, { cause: error });
    }
    throw error;
  }
});

registerJobHandler('compare', async (payload, ctx) => {
  const documentIds = Array.isArray(payload.documentIds)
    ? payload.documentIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : [];
  await ctx.updateProgress(25, 'synthesizing_comparison');
  const saved = await runComparisonAgent(ctx.userId, documentIds);
  return { comparisonId: saved.id, title: saved.title };
});

registerJobHandler('gap_analysis', async (payload, ctx) => {
  const documentIds = Array.isArray(payload.documentIds)
    ? payload.documentIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : undefined;
  await ctx.updateProgress(25, 'analyzing_gaps');
  const created = await runGapAnalysisAgent(ctx.userId, documentIds);
  return { count: created.length };
});

registerJobHandler('evolution', async (_payload, ctx) => {
  await ctx.updateProgress(30, 'projecting_evolution');
  const projection = await runEvolutionProjectionAgent(ctx.userId);
  return projection as unknown as Record<string, unknown>;
});

export function enqueueDocumentProcessing(documentId: number, userId: number): void {
  void enqueueBackgroundJob({
    userId,
    jobType: 'document_process',
    documentId,
    payload: { documentId },
    maxAttempts: 2,
  }).catch((err) => {
    console.error('Failed to enqueue document processing job:', err);
  });
}

export async function processDocumentPipeline(
  documentId: number,
  userId: number,
  onProgress?: (progress: number, stage: string) => Promise<void>
): Promise<void> {
  const { select: safeDocSelect } = await getSafeDocumentSelectAsync();
  const [rawDoc] = await db
    .select(safeDocSelect)
    .from(documents)
    .where(and(eq(documents.id, documentId), eq(documents.userId, userId)))
    .limit(1);
  const doc = rawDoc ? normalizeDocumentRow(rawDoc) : undefined;

  if (!doc) {
    throw new Error('Document record not found.');
  }

  // Stage 1: Extracting text
  await db
    .update(documents)
    .set({ status: 'extracting', errorMessage: null, updatedAt: new Date() })
    .where(eq(documents.id, documentId));

  const buffer = await readDocumentBuffer(doc);
  let extracted: {
    pages: Array<{ pageNumber: number; text: string }>;
    extractionMethod: 'text' | 'ocr_gemini' | 'hybrid';
    pageCount: number;
  };
  let reusedPersistedPages = false;

  if (buffer) {
    extracted = await extractPdfPagesWithOcrFallback(buffer);
    const nonEmptyPages = extracted.pages.filter((p) => p.text.trim().length > 0);
    if (nonEmptyPages.length === 0) {
      throw new Error(
        'No readable text could be extracted from this PDF. Please verify the file is not corrupted or password-protected.'
      );
    }

    if (extracted.extractionMethod !== 'text') {
      await db
        .update(documents)
        .set({ status: 'ocr_fallback', extractionMethod: extracted.extractionMethod, updatedAt: new Date() })
        .where(eq(documents.id, documentId));
    }

    // Persist pages atomically so a failed insert never wipes existing pages
    await db.transaction(async (tx) => {
      await tx.delete(documentPages).where(eq(documentPages.documentId, documentId));
      await tx.insert(documentPages).values(
        extracted.pages.map((p) => ({
          documentId,
          pageNumber: p.pageNumber,
          textContent: p.text,
          charCount: p.text.length,
        }))
      );

      await tx
        .update(documents)
        .set({
          pageCount: extracted.pageCount,
          extractionMethod: extracted.extractionMethod,
          status: 'embedding',
          updatedAt: new Date(),
        })
        .where(and(eq(documents.id, documentId), eq(documents.userId, userId)));
    });
  } else {
    // Graceful recovery when ephemeral local disk was reset: reuse persisted extracted pages
    const persistedPages = await db
      .select({
        pageNumber: documentPages.pageNumber,
        textContent: documentPages.textContent,
      })
      .from(documentPages)
      .where(eq(documentPages.documentId, documentId));

    const sortedPages = persistedPages
      .sort((a, b) => a.pageNumber - b.pageNumber)
      .map((p) => ({ pageNumber: p.pageNumber, text: p.textContent }));

    if (sortedPages.length === 0) {
      throw new Error(
        doc.storageProvider === 'gcs'
          ? 'Stored PDF object could not be retrieved from Google Cloud Storage.'
          : 'Original PDF file could not be found in local storage and no extracted pages were saved. Please re-upload this PDF to analyze it.'
      );
    }

    reusedPersistedPages = true;
    const savedMethod: 'text' | 'ocr_gemini' | 'hybrid' =
      doc.extractionMethod === 'ocr_gemini' || doc.extractionMethod === 'hybrid'
        ? doc.extractionMethod
        : 'text';
    extracted = {
      pages: sortedPages,
      extractionMethod: savedMethod,
      pageCount: Math.max(doc.pageCount || 0, sortedPages.length),
    };
    await db
      .update(documents)
      .set({ status: 'embedding', updatedAt: new Date() })
      .where(and(eq(documents.id, documentId), eq(documents.userId, userId)));
  }

  await onProgress?.(45, 'chunking_and_embedding');
  // Stage 2: Section-aware parent/child chunking, discipline tagging & idempotent pgvector embeddings
  const indexRes = await indexDocumentForRag({
    documentId,
    userId,
    pages: extracted.pages,
  });
  const chunksCount = indexRes.childChunksCreated;
  if (chunksCount === 0) {
    throw new Error(
      'Document indexing produced zero searchable chunks. Please reprocess or upload a text-searchable PDF.'
    );
  }
  const warningParts: string[] = [];
  if (reusedPersistedPages) {
    warningParts.push('Re-analyzed from persisted text (original local PDF binary unavailable).');
  }
  if (indexRes.embeddingsFailed > 0) {
    warningParts.push(
      `Partial vector indexing: ${indexRes.embeddingsFailed} of ${chunksCount} chunks fell back to lexical search.`
    );
  }
  const embeddingWarning = warningParts.length > 0 ? warningParts.join(' ') : null;
  if (embeddingWarning) {
    console.warn(`[orchestrator] Doc ${documentId}: ${embeddingWarning}`);
  }

  // Stage 3: Structured Research Analysis
  await onProgress?.(75, 'structured_analysis');
  await db
    .update(documents)
    .set({ status: 'analyzing', updatedAt: new Date() })
    .where(eq(documents.id, documentId));

  const storedPages = extracted.pages.map((p) => ({
    pageNumber: p.pageNumber,
    textContent: p.text,
  }));

  const rawAnalysis = await runResearchAnalysisAgent(storedPages, doc.title);
  if (!rawAnalysis || typeof rawAnalysis !== 'object') {
    throw new Error('AI returned an invalid structured analysis response.');
  }

  const cleanStr = (val: unknown, fallback = ''): string =>
    typeof val === 'string' && val.trim().length > 0 ? val.trim() : fallback;
  const cleanStrList = (val: unknown): string[] =>
    Array.isArray(val)
      ? val
          .map((item) => (typeof item === 'string' ? item.trim() : ''))
          .filter(Boolean)
      : [];
  const cleanKeyTerms = (val: unknown): KeyTermEntry[] =>
    Array.isArray(val)
      ? val
          .filter(
            (item): item is { term: string; definition: string; prerequisite?: string } =>
              Boolean(item) &&
              typeof item === 'object' &&
              typeof (item as { term?: unknown }).term === 'string' &&
              typeof (item as { definition?: unknown }).definition === 'string'
          )
          .map((item) => ({
            term: item.term.trim(),
            definition: item.definition.trim(),
            ...(typeof item.prerequisite === 'string' && item.prerequisite.trim()
              ? { prerequisite: item.prerequisite.trim() }
              : {}),
          }))
          .filter((item) => item.term.length > 0 && item.definition.length > 0)
      : [];

  const analysis: StructuredPaperAnalysis = {
    title: cleanStr(rawAnalysis.title, doc.title),
    authors: cleanStrList(rawAnalysis.authors),
    publicationYear:
      typeof rawAnalysis.publicationYear === 'number' &&
      Number.isInteger(rawAnalysis.publicationYear) &&
      rawAnalysis.publicationYear >= 1800 &&
      rawAnalysis.publicationYear <= 2100
        ? rawAnalysis.publicationYear
        : null,
    abstract: cleanStr(rawAnalysis.abstract),
    researchProblem: cleanStr(rawAnalysis.researchProblem),
    objectives: cleanStrList(rawAnalysis.objectives),
    researchQuestions: cleanStrList(rawAnalysis.researchQuestions),
    methodology: cleanStr(rawAnalysis.methodology),
    algorithms: cleanStrList(rawAnalysis.algorithms),
    datasets: cleanStrList(rawAnalysis.datasets),
    experimentalSetup: cleanStr(rawAnalysis.experimentalSetup),
    results: cleanStr(rawAnalysis.results),
    keyFindings: cleanStrList(rawAnalysis.keyFindings),
    researchContributions: cleanStrList(rawAnalysis.researchContributions),
    limitations: cleanStrList(rawAnalysis.limitations),
    futureDirections: cleanStrList(rawAnalysis.futureDirections),
    conclusion: cleanStr(rawAnalysis.conclusion),
    topics: cleanStrList(rawAnalysis.topics),
    keyTerms: cleanKeyTerms(rawAnalysis.keyTerms),
    prerequisites: cleanStrList(rawAnalysis.prerequisites),
  };

  const hasSubstantiveContent = Boolean(
    analysis.abstract ||
      analysis.researchProblem ||
      analysis.methodology ||
      analysis.results ||
      analysis.conclusion ||
      analysis.keyFindings.length > 0
  );
  if (!hasSubstantiveContent) {
    throw new Error('AI returned an incomplete analysis with no extracted paper findings. Please retry.');
  }

  // Also pre-generate Intermediate simplification so it's instant on first open
  const sampleText = buildCompactContext(storedPages, 14000);
  let intermediateSimplification: SimplificationLevel | undefined;
  try {
    intermediateSimplification = await runConceptExplanationAgent('intermediate', analysis, sampleText);
  } catch (simpErr) {
    const msg = simpErr instanceof Error ? simpErr.message : String(simpErr);
    console.warn(`[orchestrator] Pre-simplification skipped: ${msg.slice(0, 220)}`);
  }

  const extendedAnalysis = {
    keyFindings: analysis.keyFindings,
    researchContributions: analysis.researchContributions,
    conclusion: analysis.conclusion,
  };
  const simplificationsPatch: Record<string, unknown> = { extendedAnalysis };
  if (intermediateSimplification) {
    simplificationsPatch.intermediate = intermediateSimplification;
  }

  await db
    .insert(analysisResults)
    .values({
      documentId,
      userId,
      title: analysis.title,
      authors: analysis.authors,
      abstract: analysis.abstract,
      publicationYear: analysis.publicationYear,
      researchProblem: analysis.researchProblem,
      objectives: analysis.objectives,
      researchQuestions: analysis.researchQuestions,
      methodology: analysis.methodology,
      algorithms: analysis.algorithms,
      datasets: analysis.datasets,
      experimentalSetup: analysis.experimentalSetup,
      results: analysis.results,
      limitations: analysis.limitations,
      futureDirections: analysis.futureDirections,
      topics: analysis.topics,
      keyTerms: analysis.keyTerms,
      prerequisites: analysis.prerequisites,
      simplifications: {
        extendedAnalysis,
        ...(intermediateSimplification ? { intermediate: intermediateSimplification } : {}),
      },
      reviewStatus: 'ai_generated',
    })
    .onConflictDoUpdate({
      target: analysisResults.documentId,
      set: {
        title: analysis.title,
        authors: analysis.authors,
        abstract: analysis.abstract,
        publicationYear: analysis.publicationYear,
        researchProblem: analysis.researchProblem,
        objectives: analysis.objectives,
        researchQuestions: analysis.researchQuestions,
        methodology: analysis.methodology,
        algorithms: analysis.algorithms,
        datasets: analysis.datasets,
        experimentalSetup: analysis.experimentalSetup,
        results: analysis.results,
        limitations: analysis.limitations,
        futureDirections: analysis.futureDirections,
        topics: analysis.topics,
        keyTerms: analysis.keyTerms,
        prerequisites: analysis.prerequisites,
        simplifications: sql`COALESCE(${analysisResults.simplifications}, '{}'::jsonb) || ${JSON.stringify(simplificationsPatch)}::jsonb`,
        reviewStatus: 'ai_generated',
        updatedAt: new Date(),
      },
    });

  await db
    .update(documents)
    .set({
      title: analysis.title,
      authors: analysis.authors,
      topics: analysis.topics,
      abstract: analysis.abstract,
      publicationYear: analysis.publicationYear,
      status: 'completed',
      errorMessage: embeddingWarning,
      updatedAt: new Date(),
    })
    .where(eq(documents.id, documentId));

  const ocrNote =
    extracted.extractionMethod !== 'text' ? ', OCR applied for scanned PDF' : '';
  await logActivity(
    userId,
    'analysis_completed',
    `Completed extraction & analysis for "${analysis.title}" (${extracted.pageCount} pages, ${chunksCount} indexed chunks, ${indexRes.sectionsCreated} sections${ocrNote}${embeddingWarning ? `; ${embeddingWarning}` : ''})`,
    documentId
  );
  invalidateDocumentCaches(userId, documentId);
}

export async function runEvolutionProjectionAgent(userId: number) {
  const docs = await db
    .select({
      title: documents.title,
      publicationYear: documents.publicationYear,
      topics: documents.topics,
      abstract: documents.abstract,
    })
    .from(documents)
    .where(and(eq(documents.userId, userId), eq(documents.status, 'completed')))
    .orderBy(desc(documents.publicationYear));

  if (docs.length === 0) {
    throw new Error('Add and analyze papers before generating evolution insights.');
  }

  const analyses = await db
    .select({
      title: analysisResults.title,
      publicationYear: analysisResults.publicationYear,
      algorithms: analysisResults.algorithms,
      methodology: analysisResults.methodology,
      futureDirections: analysisResults.futureDirections,
    })
    .from(analysisResults)
    .where(eq(analysisResults.userId, userId));

  const digest = analyses
    .map(
      (a) =>
        `[${a.publicationYear ?? 'N/A'}] ${a.title} | Algorithms: ${a.algorithms.join(', ')} | Future work: ${a.futureDirections.slice(0, 3).join('; ')}`
    )
    .join('\n');

  return callJsonInteraction<{
    observedSummary: string;
    emergingHypotheses: Array<{ theme: string; rationale: string; basis: string }>;
    methodologicalShifts: string[];
  }>({
    thinkingLevel: 'low',
    systemInstruction:
      'You are a research trend analyst. Strictly separate observed trends grounded in the uploaded papers from speculative forward-looking hypotheses. Clearly acknowledge small sample sizes when fewer than 5 papers are provided.',
    prompt: `Analyze the evolution of research across these ${analyses.length} uploaded paper(s):\n\n${digest}`,
    schema: {
      type: 'object',
      properties: {
        observedSummary: { type: 'string' },
        emergingHypotheses: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              theme: { type: 'string' },
              rationale: { type: 'string' },
              basis: { type: 'string' },
            },
            required: ['theme', 'rationale', 'basis'],
          },
        },
        methodologicalShifts: { type: 'array', items: { type: 'string' } },
      },
      required: ['observedSummary', 'emergingHypotheses', 'methodologicalShifts'],
    },
  });
}
