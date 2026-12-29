import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { documentChunks, documents, ragConfigs } from '../../db/schema.ts';
import { getDisciplineAliases, normalizeDisciplineId } from '../domains/taxonomy.ts';
import { cosineSimilarity } from '../gemini.ts';
import { hasDocumentsPrimaryDiscipline } from '../dbCompat.ts';
import { retrievalCache } from '../perf/cache.ts';
import { recordTelemetry } from '../perf/telemetry.ts';
import { UniversalLanguageService, type DetectedInputLanguage } from '../understandx/languageService.ts';
import {
  DEFAULT_EMBEDDING_DIMS,
  embedQueryText,
  getActiveEmbeddingModel,
  probeVectorBackend,
} from './embeddings.ts';
import { rerankCandidates, type RerankBreakdown, type RerankProvider } from './reranker.ts';
import { vectorToSqlLiteral } from './security.ts';

export interface RagFilterOptions {
  discipline?: string;
  subfield?: string;
  section?: string;
  documentType?: string;
  pageMin?: number;
  pageMax?: number;
}

export interface QueryUnderstanding {
  originalQuery: string;
  effectiveQuery: string;
  queryVariants: string[];
  detectedLanguage: DetectedInputLanguage;
  intent: 'factual' | 'methodology' | 'results' | 'comparison' | 'limitation' | 'definition' | 'summary' | 'general';
  sectionHints: string[];
  usedHistoryContext: boolean;
  isMultiDocIntent: boolean;
}

export interface RagRetrievedChunk {
  chunkId: number;
  documentId: number;
  title: string;
  authors: string[];
  publicationYear: number | null;
  discipline: string;
  documentType: string;
  pageNumber: number;
  pageEnd: number | null;
  sectionName: string;
  canonicalSection: string;
  chunkType: 'text' | 'table' | 'equation' | 'figure_caption' | 'references';
  parentChunkId: number | null;
  parentContent: string | null;
  content: string;
  score: number; // 0..1 normalized fused score
  rrfScore: number;
  semanticScore: number; // 0..1
  ftsScore: number; // 0..1
  lexicalScore: number; // 0..1
  trigramScore: number; // 0..1
  rerankBreakdown?: RerankBreakdown;
  rankMethod: 'hybrid_pgvector_fts_rrf' | 'hybrid_fts_trgm_rrf' | 'hybrid_jsonb_rrf' | 'lexical_fallback';
}

export interface RagRetrievalResult {
  chunks: RagRetrievedChunk[];
  queryUnderstanding: QueryUnderstanding;
  vectorBackend: 'pgvector' | 'jsonb' | 'fts_only' | 'none';
  embeddingsUsed: boolean;
  totalCandidateChunks: number;
  retrievalMs: number;
  rerankProvider: RerankProvider;
  rerankMs: number;
  cacheHit: boolean;
  configVersion: string;
  insufficientEvidence: boolean;
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'are', 'was', 'were', 'been',
  'have', 'has', 'had', 'does', 'did', 'will', 'would', 'could', 'should', 'what',
  'which', 'when', 'where', 'how', 'why', 'who', 'whom', 'into', 'about', 'over',
  'under', 'their', 'there', 'they', 'them', 'your', 'our', 'its', 'paper', 'papers',
  'study', 'studies', 'research', 'please', 'explain', 'tell', 'give', 'show', 'can',
]);

const PRONOUN_CONTEXT_RE =
  /\b(this\s+paper|the\s+paper|that\s+paper|this\s+study|that\s+method(?:ology)?|it|its|they|their|those\s+results|these\s+findings|above|earlier|previous|same\s+model|that\s+approach|the\s+authors?)\b/i;

const SECTION_HINT_MAP: Array<{ section: string; regex: RegExp }> = [
  { section: 'abstract', regex: /\b(abstract|overview|summary)\b/i },
  { section: 'methodology', regex: /\b(method(?:ology|s)?|approach|protocol|algorithm|architecture|experimental\s+setup|design|procedure|dosage|formulation)\b/i },
  { section: 'results', regex: /\b(results?|findings?|metrics?|accuracy|f1|auc|score|table|p-value|outcome|yield|efficiency|performance)\b/i },
  { section: 'limitations', regex: /\b(limitations?|weakness|drawback|threat|caveat|shortcoming)\b/i },
  { section: 'discussion', regex: /\b(discussion|implication|interpretation|why\s+did)\b/i },
  { section: 'conclusion', regex: /\b(conclusions?|takeaway|future\s+work|future\s+directions?)\b/i },
  { section: 'literature_review', regex: /\b(related\s+work|literature|prior\s+work|baseline|previous\s+work)\b/i },
];

const SYNONYM_MAP: Record<string, string[]> = {
  accuracy: ['precision', 'f1', 'performance', 'metric'],
  method: ['methodology', 'approach', 'protocol', 'design'],
  limitation: ['weakness', 'caveat', 'constraint', 'future'],
  result: ['finding', 'outcome', 'evaluation', 'table'],
  dataset: ['corpus', 'benchmark', 'cohort', 'sample'],
  dosage: ['dose', 'concentration', 'regimen', 'mg/kg'],
  toxicity: ['adverse', 'safety', 'cytotoxicity', 'side'],
  gap: ['limitation', 'future', 'unexplored', 'open'],
};

let cachedActiveRagConfig: { value: typeof ragConfigs.$inferSelect; expiresAt: number } | null = null;

/**
 * Ensures an active RAG configuration row exists in PostgreSQL (idempotent, 60s TTL cached, no secrets).
 */
export async function ensureActiveRagConfig() {
  const now = Date.now();
  if (cachedActiveRagConfig && cachedActiveRagConfig.expiresAt > now) {
    return cachedActiveRagConfig.value;
  }

  const version = 'v2-hybrid-rrf';
  const model = getActiveEmbeddingModel();
  const [existing] = await db
    .select()
    .from(ragConfigs)
    .where(eq(ragConfigs.isActive, true))
    .orderBy(desc(ragConfigs.updatedAt))
    .limit(1);

  if (existing) {
    cachedActiveRagConfig = { value: existing, expiresAt: now + 60_000 };
    return existing;
  }

  const [created] = await db
    .insert(ragConfigs)
    .values({
      version,
      description: 'Section-aware parent-child chunking with pgvector cosine + PostgreSQL FTS + pg_trgm RRF (k=60).',
      embeddingModel: model,
      embeddingDims: DEFAULT_EMBEDDING_DIMS,
      chunkTargetChars: Number(process.env.RAG_CHUNK_SIZE || 1100),
      chunkOverlapChars: Number(process.env.RAG_CHUNK_OVERLAP || 180),
      parentTargetChars: 2800,
      rrfK: Number(process.env.RAG_RRF_K || 60),
      semanticWeightBps: 5500,
      ftsWeightBps: 3000,
      trigramWeightBps: 1500,
      rerankEnabled: true,
      vectorBackend: 'pgvector',
      isActive: true,
    })
    .onConflictDoNothing()
    .returning();

  if (created) {
    cachedActiveRagConfig = { value: created, expiresAt: Date.now() + 60_000 };
    return created;
  }

  const [fallback] = await db
    .select()
    .from(ragConfigs)
    .where(eq(ragConfigs.version, version))
    .limit(1);
  if (fallback) {
    cachedActiveRagConfig = { value: fallback, expiresAt: Date.now() + 60_000 };
  }
  return fallback;
}

/**
 * Extracts significant content tokens (supports Latin + Indic/CJK/Arabic scripts).
 */
export function extractQueryTokens(text: string): string[] {
  const raw = text
    .toLowerCase()
    .split(/[^a-z0-9\u0600-\u06FF\u0900-\u0DFF\u3040-\u9FFF\uAC00-\uD7AF/%.-]+/)
    .map((t) => t.replace(/^[.-]+|[.-]+$/g, ''))
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
  return Array.from(new Set(raw)).slice(0, 18);
}

/**
 * Zero-LLM-call deterministic query understanding, pronoun resolution,
 * section-hint detection, and lightweight multi-query expansion.
 */
export function understandAndRewriteQuery(params: {
  query: string;
  history?: Array<{ role: string; content: string }>;
  documentCount: number;
}): QueryUnderstanding {
  const originalQuery = params.query.trim();
  const detectedLanguage = UniversalLanguageService.detectInputLanguage(originalQuery);

  let intent: QueryUnderstanding['intent'] = 'general';
  if (/\b(compare|difference|contrast|versus|vs\.?|conflict|contradict|agree|across\s+papers)\b/i.test(originalQuery)) {
    intent = 'comparison';
  } else if (/\b(method|methodology|how\s+(?:did|was|does)|protocol|architecture|algorithm|pipeline)\b/i.test(originalQuery)) {
    intent = 'methodology';
  } else if (/\b(result|finding|accuracy|metric|score|table|p-value|outcome|yield|effect)\b/i.test(originalQuery)) {
    intent = 'results';
  } else if (/\b(limitation|gap|weakness|future\s+work|missing|caveat)\b/i.test(originalQuery)) {
    intent = 'limitation';
  } else if (/\b(what\s+is|define|definition|meaning\s+of)\b/i.test(originalQuery)) {
    intent = 'definition';
  } else if (/\b(summarize|summary|overview|key\s+points?|takeaways?)\b/i.test(originalQuery)) {
    intent = 'summary';
  } else if (/\b(what|when|where|how\s+many|which|who)\b/i.test(originalQuery)) {
    intent = 'factual';
  }

  const sectionHints = SECTION_HINT_MAP.filter((h) => h.regex.test(originalQuery)).map((h) => h.section);
  const isMultiDocIntent = intent === 'comparison' || params.documentCount >= 2;

  // Conversation-aware pronoun / follow-up context resolution
  let effectiveQuery = originalQuery;
  let usedHistoryContext = false;
  if (params.history && params.history.length > 0) {
    const needsContext = PRONOUN_CONTEXT_RE.test(originalQuery) || originalQuery.split(/\s+/).length <= 5;
    if (needsContext) {
      const priorUser = [...params.history].reverse().find((m) => m.role === 'user' && m.content.trim().length > 6);
      if (priorUser) {
        const priorTokens = extractQueryTokens(priorUser.content).slice(0, 6);
        const curTokens = new Set(extractQueryTokens(originalQuery));
        const extraTokens = priorTokens.filter((t) => !curTokens.has(t));
        if (extraTokens.length > 0) {
          effectiveQuery = `${originalQuery} ${extraTokens.join(' ')}`.trim();
          usedHistoryContext = true;
        }
      }
    }
  }

  // Build deterministic query variants for multi-query RRF expansion
  const variants = new Set<string>([effectiveQuery]);
  if (effectiveQuery !== originalQuery) variants.add(originalQuery);

  const baseTokens = extractQueryTokens(originalQuery);
  const expandedTerms: string[] = [];
  for (const tok of baseTokens) {
    const syns = SYNONYM_MAP[tok];
    if (syns) expandedTerms.push(syns[0]);
  }
  if (expandedTerms.length > 0) {
    variants.add(`${baseTokens.join(' ')} ${expandedTerms.slice(0, 3).join(' ')}`.trim());
  }

  return {
    originalQuery,
    effectiveQuery,
    queryVariants: Array.from(variants).slice(0, 3),
    detectedLanguage,
    intent,
    sectionHints,
    usedHistoryContext,
    isMultiDocIntent,
  };
}

function computeLexicalOverlap(tokens: string[], rawQuery: string, text: string): number {
  if (tokens.length === 0) return 0;
  const lower = text.toLowerCase();
  let hits = 0;
  let tfBonus = 0;
  for (const tok of tokens) {
    const idx = lower.indexOf(tok);
    if (idx !== -1) {
      hits += 1;
      if (lower.indexOf(tok, idx + tok.length) !== -1) tfBonus += 0.15;
    }
  }
  const cleanPhrase = rawQuery.trim().toLowerCase();
  const phraseBonus = cleanPhrase.length >= 8 && lower.includes(cleanPhrase) ? 0.25 : 0;
  return Math.min(1, hits / tokens.length + tfBonus / tokens.length + phraseBonus);
}

/**
 * Production Hybrid RAG Retriever:
 * 1. Strictly enforces user_id ownership + optional document/discipline/subfield/section/type filters
 * 2. Runs pgvector cosine similarity + PostgreSQL full-text search (ts_rank_cd) + pg_trgm similarity
 * 3. Fuses ranked lists via Reciprocal Rank Fusion (k=60)
 * 4. Applies lightweight section/content-type/multi-doc diversity reranking
 * 5. Expands top chunks with parent chunk context for accurate LLM reasoning
 */
export async function hybridRetrieve(params: {
  userId: number;
  documentIds?: number[];
  query: string;
  history?: Array<{ role: string; content: string }>;
  topK?: number;
  filters?: RagFilterOptions;
  skipCache?: boolean;
  includeParentContext?: boolean;
  candidateLimit?: number;
  forceLexicalOnly?: boolean;
}): Promise<RagRetrievalResult> {
  const start = Date.now();
  const topK = Math.min(20, Math.max(1, params.topK ?? Number(process.env.RAG_TOP_K || 8)));
  const candidateLimit = Math.min(60, Math.max(topK * 3, params.candidateLimit ?? 32));
  const filters = params.filters ?? {};
  const requestedIds = [...new Set(params.documentIds ?? [])].filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b);

  // Verify ownership + resolve metadata filters in a single scoped query
  const hasPrimaryDiscipline = await hasDocumentsPrimaryDiscipline();
  const docConditions = [eq(documents.userId, params.userId)];
  if (requestedIds.length > 0) docConditions.push(inArray(documents.id, requestedIds));
  if (hasPrimaryDiscipline && filters.discipline && filters.discipline !== 'all') {
    const canonical = normalizeDisciplineId(filters.discipline);
    const aliases = getDisciplineAliases(canonical);
    const aliasArraySql = sql.join(
      aliases.map((a) => sql`${a}`),
      sql`, `
    );
    const disciplineMatch = or(
      inArray(documents.primaryDiscipline, aliases),
      sql`EXISTS (SELECT 1 FROM jsonb_array_elements_text(${documents.secondaryDisciplines}) AS sec(val) WHERE lower(sec.val) IN (${aliasArraySql}))`
    );
    if (disciplineMatch) docConditions.push(disciplineMatch);
  }
  if (filters.subfield && filters.subfield.trim().length > 0) {
    docConditions.push(sql`LOWER(${documents.subfield}) LIKE ${`%${filters.subfield.trim().toLowerCase()}%`}`);
  }
  if (filters.documentType && filters.documentType !== 'all') {
    docConditions.push(eq(documents.documentType, filters.documentType));
  }

  const rawOwnedDocs = await db
    .select({
      id: documents.id,
      title: documents.title,
      authors: documents.authors,
      publicationYear: documents.publicationYear,
      extractionMethod: documents.extractionMethod,
      ...(hasPrimaryDiscipline ? { primaryDiscipline: documents.primaryDiscipline } : {}),
      documentType: documents.documentType,
    })
    .from(documents)
    .where(and(...docConditions));

  const ownedDocs = rawOwnedDocs.map((d) => ({
    ...d,
    primaryDiscipline:
      typeof (d as { primaryDiscipline?: unknown }).primaryDiscipline === 'string' &&
      (d as { primaryDiscipline: string }).primaryDiscipline.length > 0
        ? normalizeDisciplineId((d as { primaryDiscipline: string }).primaryDiscipline)
        : 'interdisciplinary',
  }));

  const queryUnderstanding = understandAndRewriteQuery({
    query: params.query,
    history: params.history,
    documentCount: ownedDocs.length,
  });

  if (ownedDocs.length === 0) {
    return {
      chunks: [],
      queryUnderstanding,
      vectorBackend: 'none',
      embeddingsUsed: false,
      totalCandidateChunks: 0,
      retrievalMs: Date.now() - start,
      rerankProvider: 'heuristic',
      rerankMs: 0,
      cacheHit: false,
      configVersion: 'v2-hybrid-rrf',
      insufficientEvidence: true,
    };
  }

  const docMetaMap = new Map(ownedDocs.map((d) => [d.id, d]));
  const targetDocIds = ownedDocs.map((d) => d.id);

  // User+document+filter isolated cache key
  const cacheKey = [
    'ragv2',
    targetDocIds.join(','),
    topK,
    filters.discipline ?? '',
    filters.section ?? '',
    filters.pageMin ?? '',
    filters.pageMax ?? '',
    queryUnderstanding.effectiveQuery.toLowerCase(),
  ].join(':');

  if (!params.skipCache && !params.forceLexicalOnly) {
    const cached = retrievalCache.get(cacheKey, params.userId) as RagRetrievalResult | null;
    if (cached) {
      recordTelemetry({
        category: 'retrieval',
        operation: 'rag_hybrid_v2',
        latencyMs: Date.now() - start,
        retrievalMs: Date.now() - start,
        cacheHit: true,
        userId: params.userId,
        status: 'ok',
      });
      return { ...cached, cacheHit: true, retrievalMs: Date.now() - start };
    }
  }

  // Base WHERE conditions for chunk retrieval (always enforce user_id & document_id ownership)
  const chunkFilterParts = [
    sql`user_id = ${params.userId}`,
    sql`document_id = ANY(ARRAY[${sql.join(targetDocIds.map((id) => sql`${id}`), sql`, `)}]::int[])`,
    // Prefer child chunks (or legacy chunks that default to 'child') for precision
    sql`chunk_level = 'child'`,
  ];
  if (filters.section && filters.section !== 'all') {
    chunkFilterParts.push(sql`canonical_section = ${filters.section}`);
  }
  if (filters.pageMin != null && Number.isFinite(filters.pageMin)) {
    chunkFilterParts.push(sql`page_number >= ${Math.floor(filters.pageMin)}`);
  }
  if (filters.pageMax != null && Number.isFinite(filters.pageMax)) {
    chunkFilterParts.push(sql`page_number <= ${Math.floor(filters.pageMax)}`);
  }
  const whereClause = sql.join(chunkFilterParts, sql` AND `);

  // Overlap metadata checks, candidate count, and query embedding in parallel
  const [activeConfig, backendProbe, countRes, queryVec] = await Promise.all([
    ensureActiveRagConfig().catch(() => null),
    probeVectorBackend(),
    db.execute(sql`SELECT count(*)::int AS cnt FROM document_chunks WHERE ${whereClause}`),
    params.forceLexicalOnly
      ? Promise.resolve<number[] | null>(null)
      : embedQueryText(
          queryUnderstanding.effectiveQuery,
          cachedActiveRagConfig?.value.embeddingModel ?? getActiveEmbeddingModel()
        ).catch(() => null),
  ]);

  const rrfK = activeConfig?.rrfK ?? Number(process.env.RAG_RRF_K || 60);
  const wSem = (activeConfig?.semanticWeightBps ?? 5500) / 10000;
  const wFts = (activeConfig?.ftsWeightBps ?? 3000) / 10000;
  const wTrgm = (activeConfig?.trigramWeightBps ?? 1500) / 10000;

  const totalCandidateChunks = Number(
    ((countRes as unknown as { rows?: Array<{ cnt: number }> }).rows?.[0]?.cnt) ?? 0
  );

  if (totalCandidateChunks === 0) {
    return {
      chunks: [],
      queryUnderstanding,
      vectorBackend: backendProbe.vectorColumnReady ? 'pgvector' : 'fts_only',
      embeddingsUsed: false,
      totalCandidateChunks: 0,
      retrievalMs: Date.now() - start,
      rerankProvider: 'heuristic',
      rerankMs: 0,
      cacheHit: false,
      configVersion: activeConfig?.version ?? 'v2-hybrid-rrf',
      insufficientEvidence: true,
    };
  }

  const vecLiteral = queryVec ? vectorToSqlLiteral(queryVec, DEFAULT_EMBEDDING_DIMS) : null;

  type CandidateRow = {
    id: number;
    document_id: number;
    page_number: number;
    page_end: number | null;
    section_name: string;
    canonical_section: string;
    chunk_type: string;
    parent_chunk_id: number | null;
    content: string;
    score_val: number;
  };

  // Run pgvector cosine, PostgreSQL FTS, and pg_trgm queries in parallel
  const queryTokens = extractQueryTokens(queryUnderstanding.queryVariants.join(' '));
  const ftsOrQuery = queryTokens.slice(0, 12).join(' OR ');

  const [pgVecRows, ftsRows, trgmRows] = await Promise.all([
    vecLiteral && backendProbe.vectorColumnReady
      ? db
          .execute(
            sql`SELECT id, document_id, page_number, page_end, section_name, canonical_section, chunk_type, parent_chunk_id, content,
                       GREATEST(0, 1 - (embedding_vector <=> ${vecLiteral}::vector))::float8 AS score_val
                FROM document_chunks
                WHERE ${whereClause} AND embedding_vector IS NOT NULL
                ORDER BY embedding_vector <=> ${vecLiteral}::vector ASC
                LIMIT ${candidateLimit}`
          )
          .then((res) => ((res as unknown as { rows?: CandidateRow[] }).rows ?? []))
          .catch((err) => {
            console.warn('[rag:retriever] pgvector query failed, falling back:', err instanceof Error ? err.message : String(err));
            return [] as CandidateRow[];
          })
      : Promise.resolve([] as CandidateRow[]),
    ftsOrQuery.length > 0
      ? db
          .execute(
            sql`SELECT id, document_id, page_number, page_end, section_name, canonical_section, chunk_type, parent_chunk_id, content,
                       ts_rank_cd(to_tsvector('english', content), websearch_to_tsquery('english', ${ftsOrQuery}))::float8 AS score_val
                FROM document_chunks
                WHERE ${whereClause}
                  AND to_tsvector('english', content) @@ websearch_to_tsquery('english', ${ftsOrQuery})
                ORDER BY score_val DESC
                LIMIT ${candidateLimit}`
          )
          .then((res) => ((res as unknown as { rows?: CandidateRow[] }).rows ?? []))
          .catch((err) => {
            console.warn('[rag:retriever] FTS query warning:', err instanceof Error ? err.message : String(err));
            return [] as CandidateRow[];
          })
      : Promise.resolve([] as CandidateRow[]),
    backendProbe.pgTrgmInstalled && queryUnderstanding.originalQuery.length >= 3
      ? (() => {
          const qTrgm = queryUnderstanding.originalQuery.slice(0, 180);
          return db
            .execute(
              sql`SELECT id, document_id, page_number, page_end, section_name, canonical_section, chunk_type, parent_chunk_id, content,
                         similarity(content, ${qTrgm})::float8 AS score_val
                  FROM document_chunks
                  WHERE ${whereClause}
                    AND similarity(content, ${qTrgm}) > 0.03
                  ORDER BY score_val DESC
                  LIMIT ${candidateLimit}`
            )
            .then((res) => ((res as unknown as { rows?: CandidateRow[] }).rows ?? []))
            .catch((err) => {
              console.warn('[rag:retriever] pg_trgm query warning:', err instanceof Error ? err.message : String(err));
              return [] as CandidateRow[];
            });
        })()
      : Promise.resolve([] as CandidateRow[]),
  ]);

  let semanticRows: CandidateRow[] = pgVecRows;
  let vectorBackend: RagRetrievalResult['vectorBackend'] = 'fts_only';
  let embeddingsUsed = false;

  if (semanticRows.length > 0) {
    vectorBackend = 'pgvector';
    embeddingsUsed = true;
  }

  // Fallback: if pgvector returned zero rows (e.g., legacy jsonb-only embeddings)
  if (!embeddingsUsed && queryVec && !params.forceLexicalOnly && totalCandidateChunks <= 800) {
    const legacyRows = await db
      .select({
        id: documentChunks.id,
        documentId: documentChunks.documentId,
        pageNumber: documentChunks.pageNumber,
        pageEnd: documentChunks.pageEnd,
        sectionName: documentChunks.sectionName,
        canonicalSection: documentChunks.canonicalSection,
        chunkType: documentChunks.chunkType,
        parentChunkId: documentChunks.parentChunkId,
        content: documentChunks.content,
        embedding: documentChunks.embedding,
      })
      .from(documentChunks)
      .where(
        and(
          eq(documentChunks.userId, params.userId),
          inArray(documentChunks.documentId, targetDocIds),
          sql`${documentChunks.embedding} IS NOT NULL`
        )
      )
      .limit(400);

    if (legacyRows.length > 0) {
      semanticRows = legacyRows
        .map((r) => ({
          id: r.id,
          document_id: r.documentId,
          page_number: r.pageNumber,
          page_end: r.pageEnd,
          section_name: r.sectionName,
          canonical_section: r.canonicalSection,
          chunk_type: r.chunkType,
          parent_chunk_id: r.parentChunkId,
          content: r.content,
          score_val: Math.max(0, cosineSimilarity(queryVec!, r.embedding ?? [])),
        }))
        .sort((a, b) => b.score_val - a.score_val)
        .slice(0, candidateLimit);
      vectorBackend = 'jsonb';
      embeddingsUsed = true;
    }
  }

  // 4) Safety lexical fallback if FTS + vector + trgm returned zero candidates (e.g., non-English script or short overview queries)
  let fallbackRows: CandidateRow[] = [];
  if (semanticRows.length === 0 && ftsRows.length === 0 && trgmRows.length === 0) {
    const fbRes = await db.execute(
      sql`SELECT id, document_id, page_number, page_end, section_name, canonical_section, chunk_type, parent_chunk_id, content,
                 0::float8 AS score_val
          FROM document_chunks
          WHERE ${whereClause}
          ORDER BY page_number ASC, chunk_index ASC
          LIMIT ${Math.min(candidateLimit, 40)}`
    );
    fallbackRows = ((fbRes as unknown as { rows?: CandidateRow[] }).rows ?? []);
  }

  // 5) Reciprocal Rank Fusion (RRF, k=60) + Score Tracking
  type MergedEntry = {
    row: CandidateRow;
    rrf: number;
    sem: number;
    fts: number;
    trgm: number;
    lex: number;
  };
  const merged = new Map<number, MergedEntry>();
  const ensure = (row: CandidateRow): MergedEntry => {
    const existing = merged.get(row.id);
    if (existing) return existing;
    const entry: MergedEntry = {
      row,
      rrf: 0,
      sem: 0,
      fts: 0,
      trgm: 0,
      lex: computeLexicalOverlap(queryTokens, queryUnderstanding.originalQuery, row.content),
    };
    merged.set(row.id, entry);
    return entry;
  };

  semanticRows.forEach((row, idx) => {
    const entry = ensure(row);
    entry.sem = Math.max(0, Math.min(1, Number(row.score_val) || 0));
    entry.rrf += wSem * (1 / (rrfK + idx + 1));
  });

  const maxFts = ftsRows.reduce((m, r) => Math.max(m, Number(r.score_val) || 0), 0.0001);
  ftsRows.forEach((row, idx) => {
    const entry = ensure(row);
    entry.fts = Math.max(0, Math.min(1, (Number(row.score_val) || 0) / maxFts));
    entry.rrf += wFts * (1 / (rrfK + idx + 1));
  });

  trgmRows.forEach((row, idx) => {
    const entry = ensure(row);
    entry.trgm = Math.max(0, Math.min(1, Number(row.score_val) || 0));
    entry.rrf += wTrgm * (1 / (rrfK + idx + 1));
  });

  fallbackRows.forEach((row) => {
    const entry = ensure(row);
    // Boost summary/abstract/methodology chunks when falling back on generic questions
    const secBoost =
      queryUnderstanding.intent === 'summary' && ['abstract', 'conclusion', 'results'].includes(row.canonical_section)
        ? 0.01
        : 0;
    entry.rrf += entry.lex * 0.02 + secBoost;
  });

  // 6) Modular 5-dimension scientific reranking (heuristic default + optional Gemini cross-encoder)
  const maxPossibleRrf = (embeddingsUsed ? wSem : 0) * (1 / (rrfK + 1)) + wFts * (1 / (rrfK + 1)) + wTrgm * (1 / (rrfK + 1)) || 0.02;
  const rerankOut = await rerankCandidates({
    candidates: Array.from(merged.values()).map((entry) => {
      const meta = docMetaMap.get(entry.row.document_id);
      return {
        id: entry.row.id,
        documentId: entry.row.document_id,
        title: meta?.title ?? `Paper #${entry.row.document_id}`,
        content: entry.row.content,
        canonicalSection: entry.row.canonical_section || 'other',
        sectionName: entry.row.section_name || 'Document Body',
        chunkType: entry.row.chunk_type || 'text',
        extractionMethod: meta?.extractionMethod ?? 'text',
        rrf: entry.rrf,
        sem: entry.sem,
        fts: entry.fts,
        trgm: entry.trgm,
        lex: entry.lex,
      };
    }),
    queryUnderstanding,
    embeddingsUsed,
    maxPossibleRrf,
    provider: params.forceLexicalOnly ? 'heuristic' : undefined,
  });

  const reranked = rerankOut.items
    .map((item) => {
      const entry = merged.get(item.id);
      if (!entry) return null;
      return { entry, finalScore: item.finalScore, breakdown: item.breakdown };
    })
    .filter((x): x is { entry: MergedEntry; finalScore: number; breakdown: RerankBreakdown } => x !== null);

  // 7) Near-duplicate suppression + multi-document diversity guarantee
  const selected: typeof reranked = [];
  const seenSigs = new Set<string>();
  const docCounts = new Map<number, number>();
  const maxPerDoc = ownedDocs.length >= 2 ? Math.max(2, Math.ceil((topK + 1) / ownedDocs.length)) : topK;

  // First pass: enforce diversity across documents
  for (const cand of reranked) {
    const sig = cand.entry.row.content.slice(0, 140).toLowerCase().replace(/\s+/g, ' ');
    if (seenSigs.has(sig)) continue;
    const count = docCounts.get(cand.entry.row.document_id) ?? 0;
    if (ownedDocs.length >= 2 && count >= maxPerDoc && selected.length < reranked.length - 1) continue;
    seenSigs.add(sig);
    docCounts.set(cand.entry.row.document_id, count + 1);
    selected.push(cand);
    if (selected.length >= topK) break;
  }

  // Second pass: fill remaining slots if diversity cap left space
  if (selected.length < topK) {
    for (const cand of reranked) {
      if (selected.length >= topK) break;
      const sig = cand.entry.row.content.slice(0, 140).toLowerCase().replace(/\s+/g, ' ');
      if (seenSigs.has(sig)) continue;
      seenSigs.add(sig);
      selected.push(cand);
    }
  }

  // 8) Parent chunk context expansion (keeps citations exact to child chunk page/section)
  const parentMap = new Map<number, string>();
  if (params.includeParentContext !== false) {
    const parentIds = Array.from(
      new Set(
        selected
          .map((s) => s.entry.row.parent_chunk_id)
          .filter((id): id is number => Number.isInteger(id) && (id as number) > 0)
      )
    );
    if (parentIds.length > 0) {
      const pRows = await db
        .select({ id: documentChunks.id, content: documentChunks.content })
        .from(documentChunks)
        .where(and(eq(documentChunks.userId, params.userId), inArray(documentChunks.id, parentIds)));
      for (const p of pRows) {
        parentMap.set(p.id, p.content);
      }
    }
  }

  const rankMethod: RagRetrievedChunk['rankMethod'] =
    vectorBackend === 'pgvector'
      ? 'hybrid_pgvector_fts_rrf'
      : vectorBackend === 'jsonb'
        ? 'hybrid_jsonb_rrf'
        : ftsRows.length > 0 || trgmRows.length > 0
          ? 'hybrid_fts_trgm_rrf'
          : 'lexical_fallback';

  const chunks: RagRetrievedChunk[] = selected.map(({ entry, finalScore, breakdown }) => {
    const meta = docMetaMap.get(entry.row.document_id);
    const parentContent = entry.row.parent_chunk_id ? (parentMap.get(entry.row.parent_chunk_id) ?? null) : null;
    return {
      chunkId: entry.row.id,
      documentId: entry.row.document_id,
      title: meta?.title ?? `Paper #${entry.row.document_id}`,
      authors: Array.isArray(meta?.authors) ? meta.authors : [],
      publicationYear: meta?.publicationYear ?? null,
      discipline: meta?.primaryDiscipline ?? 'interdisciplinary',
      documentType: meta?.documentType ?? 'research_paper',
      pageNumber: entry.row.page_number,
      pageEnd: entry.row.page_end,
      sectionName: entry.row.section_name || 'Document Body',
      canonicalSection: entry.row.canonical_section || 'other',
      chunkType: (['text', 'table', 'equation', 'figure_caption', 'references'].includes(entry.row.chunk_type)
        ? entry.row.chunk_type
        : 'text') as RagRetrievedChunk['chunkType'],
      parentChunkId: entry.row.parent_chunk_id,
      parentContent,
      content: entry.row.content,
      score: Math.round(finalScore * 1000) / 1000,
      rrfScore: Math.round(entry.rrf * 10000) / 10000,
      semanticScore: Math.round(entry.sem * 1000) / 1000,
      ftsScore: Math.round(entry.fts * 1000) / 1000,
      lexicalScore: Math.round(entry.lex * 1000) / 1000,
      trigramScore: Math.round(entry.trgm * 1000) / 1000,
      rerankBreakdown: breakdown,
      rankMethod,
    };
  });

  // Strict insufficient-evidence flag: true when nothing semantically, lexically, or via FTS meaningfully matched
  const bestScore = chunks[0]?.score ?? 0;
  const bestSemantic = chunks.reduce((m, c) => Math.max(m, c.semanticScore), 0);
  const bestLexical = chunks.reduce((m, c) => Math.max(m, c.lexicalScore), 0);
  const bestFts = chunks.reduce((m, c) => Math.max(m, c.ftsScore), 0);
  const noMeaningfulSignal =
    (embeddingsUsed ? bestSemantic < 0.35 : true) && bestLexical < 0.15 && bestFts === 0;
  const insufficientEvidence =
    chunks.length === 0 ||
    (queryUnderstanding.intent !== 'summary' && (noMeaningfulSignal || (bestScore < 0.22 && bestLexical < 0.25 && bestSemantic < 0.35)));

  const retrievalMs = Date.now() - start;
  const result: RagRetrievalResult = {
    chunks,
    queryUnderstanding,
    vectorBackend,
    embeddingsUsed,
    totalCandidateChunks,
    retrievalMs,
    rerankProvider: rerankOut.providerUsed,
    rerankMs: rerankOut.rerankMs,
    cacheHit: false,
    configVersion: activeConfig?.version ?? 'v2-hybrid-rrf',
    insufficientEvidence,
  };

  if (!params.forceLexicalOnly) {
    retrievalCache.set(cacheKey, result, { userId: params.userId });
  }

  recordTelemetry({
    category: 'retrieval',
    operation: 'rag_hybrid_v2',
    latencyMs: retrievalMs,
    retrievalMs,
    cacheHit: false,
    userId: params.userId,
    status: embeddingsUsed ? 'ok' : 'fallback',
  });

  return result;
}
