import { and, eq, sql } from 'drizzle-orm';
import { db, extractPgErrorDetails, formatPgErrorSummary } from '../../db/index.ts';
import {
  documentChunks,
  documentPages,
  documentSections,
  documents,
} from '../../db/schema.ts';
import type { ExtractedPage } from '../pdf.ts';
import {
  getAvailableDocumentChunksColumns,
  getAvailableDocumentColumns,
  getSafeDocumentSelectAsync,
  insertDocumentChunksCompat,
  normalizeDocumentRow,
  type DocumentChunkCompatInput,
} from '../dbCompat.ts';
import { retrievalCache } from '../perf/cache.ts';
import { detectResearchDomain } from '../verification/domains.ts';
import { chunkDocumentStructured, stripNullBytes } from './chunker.ts';
import {
  DEFAULT_EMBEDDING_DIMS,
  embedChunkBatch,
  getActiveEmbeddingModel,
  probeVectorBackend,
} from './embeddings.ts';
import { vectorToSqlLiteral } from './security.ts';

const SECTION_INSERT_BATCH_SIZE = 25;
const PARENT_CHUNK_INSERT_BATCH_SIZE = 25;
const CHILD_CHUNK_INSERT_BATCH_SIZE = 10;

type SectionInsertRow = typeof documentSections.$inferInsert;
type ChunkInsertRow = typeof documentChunks.$inferInsert;

function toPositiveIntOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function toStrictPositiveInt(value: unknown, label: string): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`Invalid ${label}: expected a positive integer, received ${JSON.stringify(value)}.`);
  }
  return n;
}

function toStrictInt(value: unknown, fallback: number, min = 0): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.trunc(n));
}

function sanitizeRequiredText(value: unknown, fallback: string): string {
  const raw = typeof value === 'string' ? stripNullBytes(value).trim() : '';
  return raw.length > 0 ? raw : fallback;
}

function sanitizeNullableText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = stripNullBytes(value).trim();
  return cleaned.length > 0 ? cleaned : null;
}

function sanitizeJsonValue(value: unknown, depth = 0): unknown {
  if (depth > 5 || value === undefined || typeof value === 'function' || typeof value === 'symbol') {
    return undefined;
  }
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return stripNullBytes(value);
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) {
      const cleaned = sanitizeJsonValue(item, depth + 1);
      if (cleaned !== undefined) out.push(cleaned);
    }
    return out;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const cleanedKey = stripNullBytes(k);
      if (!cleanedKey) continue;
      const cleanedVal = sanitizeJsonValue(v, depth + 1);
      if (cleanedVal !== undefined) out[cleanedKey] = cleanedVal;
    }
    return out;
  }
  return undefined;
}

function sanitizeMetadataObject(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const cleaned = sanitizeJsonValue(raw, 0);
  if (!cleaned || typeof cleaned !== 'object' || Array.isArray(cleaned)) return {};
  // Ensure strict JSON round-trip validity before sending to PostgreSQL jsonb
  try {
    return JSON.parse(JSON.stringify(cleaned)) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export function normalizeEmbeddingVector(
  raw: unknown,
  expectedDims = DEFAULT_EMBEDDING_DIMS
): number[] | null {
  if (!Array.isArray(raw) || raw.length !== expectedDims) return null;
  const out = new Array<number>(raw.length);
  for (let i = 0; i < raw.length; i++) {
    const v = raw[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    out[i] = v;
  }
  return out;
}

export function validateChunkInsertRow(row: ChunkInsertRow, expectedIndex?: number): ChunkInsertRow {
  const documentId = toStrictPositiveInt(row.documentId, 'document_id');
  const userId = toStrictPositiveInt(row.userId, 'user_id');
  const content = typeof row.content === 'string' ? stripNullBytes(row.content).trim() : '';
  if (!content) {
    throw new Error(
      `Invalid chunk content${expectedIndex !== undefined ? ` at row ${expectedIndex}` : ''}: content cannot be empty.`
    );
  }
  const pageNumber = toStrictInt(row.pageNumber, 1, 1);
  const rawPageEnd = toPositiveIntOrNull(row.pageEnd);
  const pageEnd = rawPageEnd !== null ? Math.max(pageNumber, rawPageEnd) : null;
  const chunkIndex = toStrictInt(row.chunkIndex, 0, 0);
  const tokenEstimate = toStrictInt(row.tokenEstimate, Math.max(1, Math.ceil(content.length / 4)), 0);
  const sectionId = toPositiveIntOrNull(row.sectionId);
  const parentChunkId = toPositiveIntOrNull(row.parentChunkId);
  const embedding = normalizeEmbeddingVector(row.embedding, DEFAULT_EMBEDDING_DIMS);
  const embeddingUpdatedAt =
    embedding && row.embeddingUpdatedAt instanceof Date && !Number.isNaN(row.embeddingUpdatedAt.getTime())
      ? row.embeddingUpdatedAt
      : embedding
        ? new Date()
        : null;

  return {
    documentId,
    userId,
    sectionId,
    sectionName: sanitizeRequiredText(row.sectionName, 'Document Body'),
    canonicalSection: sanitizeRequiredText(row.canonicalSection, 'other'),
    parentChunkId,
    chunkLevel: row.chunkLevel === 'parent' ? 'parent' : 'child',
    chunkType: sanitizeRequiredText(row.chunkType, 'text'),
    pageNumber,
    pageEnd,
    chunkIndex,
    content,
    contentHash: sanitizeNullableText(row.contentHash),
    tokenEstimate,
    metadata: sanitizeMetadataObject(row.metadata),
    embedding,
    embeddingModel: embedding ? sanitizeNullableText(row.embeddingModel) : null,
    embeddingDims: embedding ? embedding.length : null,
    embeddingUpdatedAt,
  };
}

function validateSectionInsertRow(row: SectionInsertRow): SectionInsertRow {
  const documentId = toStrictPositiveInt(row.documentId, 'document_id');
  const userId = toStrictPositiveInt(row.userId, 'user_id');
  const startPage = toStrictInt(row.startPage, 1, 1);
  const endPage = Math.max(startPage, toStrictInt(row.endPage, startPage, 1));
  return {
    documentId,
    userId,
    sectionOrder: toStrictInt(row.sectionOrder, 0, 0),
    sectionName: sanitizeRequiredText(row.sectionName, 'Document Header'),
    canonicalType: sanitizeRequiredText(row.canonicalType, 'other'),
    startPage,
    endPage,
    charCount: toStrictInt(row.charCount, 0, 0),
    summary: typeof row.summary === 'string' ? stripNullBytes(row.summary).trim().slice(0, 240) : '',
  };
}

async function runTxStage<T>(
  stage: string,
  meta: Record<string, unknown>,
  fn: () => Promise<T>
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const pg = extractPgErrorDetails(err);
    const summary = formatPgErrorSummary(err);
    console.error('[rag:indexer] Transaction stage failed:', {
      stage,
      ...meta,
      sqlstate: pg?.sqlstate ?? null,
      pgMessage: pg?.message ?? (err instanceof Error ? err.message.slice(0, 400) : String(err)),
      detail: pg?.detail ?? null,
      hint: pg?.hint ?? null,
      schema: pg?.schema ?? null,
      table: pg?.table ?? null,
      column: pg?.column ?? null,
      dataType: pg?.dataType ?? null,
      constraint: pg?.constraint ?? null,
      position: pg?.position ?? null,
      where: pg?.where ?? null,
      routine: pg?.routine ?? null,
    });
    const wrapped = new Error(`RAG indexing failed during "${stage}": ${summary}`, { cause: err });
    throw wrapped;
  }
}

export interface IndexDocumentResult {
  documentId: number;
  sectionsCreated: number;
  parentChunksCreated: number;
  childChunksCreated: number;
  embeddingsReused: number;
  embeddingsGenerated: number;
  embeddingsFailed: number;
  embeddingModel: string;
  embeddingDims: number;
  primaryDiscipline: string;
  secondaryDisciplines: string[];
  pgvectorStored: number;
  skippedUnchanged: boolean;
}

/**
 * Classifies a paper's primary and secondary research disciplines deterministically
 * from its extracted pages + optional metadata (zero extra LLM call).
 */
export function classifyDocumentDisciplines(params: {
  title: string;
  abstract?: string;
  methodology?: string;
  topics?: string[];
  algorithms?: string[];
  datasets?: string[];
  sampleText?: string;
}): { primary: string; secondary: string[] } {
  const detection = detectResearchDomain({
    title: params.title,
    topics: params.topics ?? [],
    abstract: params.abstract ?? params.sampleText?.slice(0, 2500) ?? '',
    methodology: params.methodology ?? params.sampleText?.slice(2500, 6000) ?? '',
    algorithms: params.algorithms ?? [],
    datasets: params.datasets ?? [],
  });

  const sorted = Object.entries(detection.scores)
    .filter(([, score]) => score >= 2)
    .sort((a, b) => b[1] - a[1]);

  const secondary = sorted
    .filter(([domain]) => domain !== detection.domain)
    .slice(0, 2)
    .map(([domain]) => domain);

  return {
    primary: detection.domain,
    secondary,
  };
}

/**
 * Idempotently indexes a user's document into structured `document_sections`,
 * parent & child `document_chunks`, and `embedding_vector` (pgvector).
 * Reuses existing embeddings whenever `contentHash` and `embeddingModel` match.
 */
export async function indexDocumentForRag(params: {
  documentId: number;
  userId: number;
  pages?: ExtractedPage[];
  forceReembed?: boolean;
  childTargetChars?: number;
  childOverlapChars?: number;
}): Promise<IndexDocumentResult> {
  const { select: safeDocSelect, hasPrimaryDiscipline } = await getSafeDocumentSelectAsync();
  const [rawDoc] = await db
    .select(safeDocSelect)
    .from(documents)
    .where(and(eq(documents.id, params.documentId), eq(documents.userId, params.userId)))
    .limit(1);
  const doc = rawDoc ? normalizeDocumentRow(rawDoc) : undefined;

  if (!doc) {
    throw new Error('Document not found or access denied.');
  }

  // Load persisted pages when caller doesn't pass extracted pages directly
  let pages: ExtractedPage[] = params.pages ?? [];
  if (pages.length === 0) {
    const dbPages = await db
      .select({
        pageNumber: documentPages.pageNumber,
        textContent: documentPages.textContent,
      })
      .from(documentPages)
      .where(eq(documentPages.documentId, params.documentId));

    pages = dbPages
      .sort((a, b) => a.pageNumber - b.pageNumber)
      .map((p) => ({ pageNumber: p.pageNumber, text: p.textContent }));
  }

  if (pages.length === 0) {
    return {
      documentId: doc.id,
      sectionsCreated: 0,
      parentChunksCreated: 0,
      childChunksCreated: 0,
      embeddingsReused: 0,
      embeddingsGenerated: 0,
      embeddingsFailed: 0,
      embeddingModel: getActiveEmbeddingModel(),
      embeddingDims: DEFAULT_EMBEDDING_DIMS,
      primaryDiscipline: doc.primaryDiscipline,
      secondaryDisciplines: doc.secondaryDisciplines ?? [],
      pgvectorStored: 0,
      skippedUnchanged: true,
    };
  }

  const embeddingModel = getActiveEmbeddingModel();
  const structured = chunkDocumentStructured(pages, {
    childTargetChars: params.childTargetChars,
    childOverlapChars: params.childOverlapChars,
  });

  const availableChunkCols = await getAvailableDocumentChunksColumns();
  const availableDocCols = await getAvailableDocumentColumns();
  const hasEmbeddingVectorCol = availableChunkCols.has('embedding_vector');

  // Load any previously stored embeddings keyed by contentHash for zero-waste idempotency
  const existingByHash = new Map<string, { vector: number[]; model: string; dims: number }>();
  if (
    !params.forceReembed &&
    availableChunkCols.has('content_hash') &&
    availableChunkCols.has('embedding')
  ) {
    const prevChunks = await db
      .select({
        contentHash: documentChunks.contentHash,
        embedding: documentChunks.embedding,
        ...(availableChunkCols.has('embedding_model') ? { embeddingModel: documentChunks.embeddingModel } : {}),
        ...(availableChunkCols.has('embedding_dims') ? { embeddingDims: documentChunks.embeddingDims } : {}),
      })
      .from(documentChunks)
      .where(
        and(
          eq(documentChunks.documentId, doc.id),
          eq(documentChunks.userId, params.userId),
          sql`${documentChunks.embedding} IS NOT NULL`
        )
      );

    for (const row of prevChunks as Array<{
      contentHash: string | null;
      embedding: number[] | null;
      embeddingModel?: string | null;
      embeddingDims?: number | null;
    }>) {
      const validVec = normalizeEmbeddingVector(row.embedding, DEFAULT_EMBEDDING_DIMS);
      if (
        row.contentHash &&
        validVec &&
        (row.embeddingModel ?? embeddingModel) === embeddingModel
      ) {
        existingByHash.set(row.contentHash, {
          vector: validVec,
          model: row.embeddingModel ?? embeddingModel,
          dims: validVec.length,
        });
      }
    }
  }

  // Classify discipline deterministically from document content
  const sampleText = pages.slice(0, 3).map((p) => p.text).join('\n').slice(0, 6500);
  const disciplines = classifyDocumentDisciplines({
    title: doc.title,
    abstract: doc.abstract,
    topics: doc.topics ?? [],
    sampleText,
  });

  // Skip full rewrite if already indexed on v2 with matching embedding model & identical child chunk hashes
  if (!params.forceReembed && doc.ragVersion === 'v2' && doc.embeddingModel === embeddingModel) {
    const childHashes = new Set(structured.childChunks.map((c) => c.contentHash));
    if (
      structured.childChunks.length > 0 &&
      doc.indexedChunkCount === structured.childChunks.length &&
      childHashes.size > 0 &&
      existingByHash.size >= structured.childChunks.length
    ) {
      const allMatched = structured.childChunks.every((c) => existingByHash.has(c.contentHash));
      if (allMatched) {
        return {
          documentId: doc.id,
          sectionsCreated: structured.sections.length,
          parentChunksCreated: structured.parentChunks.length,
          childChunksCreated: structured.childChunks.length,
          embeddingsReused: structured.childChunks.length,
          embeddingsGenerated: 0,
          embeddingsFailed: 0,
          embeddingModel,
          embeddingDims: DEFAULT_EMBEDDING_DIMS,
          primaryDiscipline: disciplines.primary,
          secondaryDisciplines: disciplines.secondary,
          pgvectorStored: doc.embeddedChunkCount ?? 0,
          skippedUnchanged: true,
        };
      }
    }
  }

  // Generate embeddings ONLY for child chunks (reusing unchanged SHA-256 matches)
  const embedRes = await embedChunkBatch(
    structured.childChunks.map((c) => c.content),
    {
      model: embeddingModel,
      existingByHash,
    }
  );

  // Validate & normalize all section, parent, and child records BEFORE opening write transaction
  const sectionRows: SectionInsertRow[] = structured.sections.map((s) =>
    validateSectionInsertRow({
      documentId: doc.id,
      userId: params.userId,
      sectionOrder: s.sectionOrder,
      sectionName: s.sectionName,
      canonicalType: s.canonicalType,
      startPage: s.startPage,
      endPage: s.endPage,
      charCount: s.charCount,
      summary: s.summary,
    })
  );

  const normalizedVectors: Array<number[] | null> = structured.childChunks.map((_c, idx) => {
    const rawVec = embedRes.vectors[idx];
    if (rawVec == null) return null;
    const valid = normalizeEmbeddingVector(rawVec, DEFAULT_EMBEDDING_DIMS);
    if (!valid) {
      console.warn(
        `[rag:indexer] Doc ${doc.id} chunk ${idx}: dropping invalid embedding vector (expected ${DEFAULT_EMBEDDING_DIMS} finite floats).`
      );
    }
    return valid;
  });

  const probe = await probeVectorBackend();
  const canWritePgvector = probe.vectorColumnReady && hasEmbeddingVectorCol;
  if (!canWritePgvector && !hasEmbeddingVectorCol) {
    console.warn(
      `[rag:indexer] Doc ${doc.id}: public.document_chunks.embedding_vector is absent in active DB; storing 3072-dim JSONB embeddings only. Apply docs/migrations/011_ensure_document_chunks_embedding_vector.sql to enable native pgvector indexing.`
    );
  }
  let pgvectorStored = 0;

  await db.transaction(async (tx) => {
    // Replace sections & chunks atomically inside a single transaction
    await runTxStage(
      'delete_existing_chunks',
      { documentId: doc.id, userId: params.userId },
      async () => {
        await tx
          .delete(documentChunks)
          .where(and(eq(documentChunks.documentId, doc.id), eq(documentChunks.userId, params.userId)));
        await tx
          .delete(documentSections)
          .where(and(eq(documentSections.documentId, doc.id), eq(documentSections.userId, params.userId)));
      }
    );

    // 1. Insert document sections in safe batches
    const sectionIdByOrder = new Map<number, number>();
    for (let offset = 0; offset < sectionRows.length; offset += SECTION_INSERT_BATCH_SIZE) {
      const batch = sectionRows.slice(offset, offset + SECTION_INSERT_BATCH_SIZE);
      const batchNum = Math.floor(offset / SECTION_INSERT_BATCH_SIZE) + 1;
      const totalBatches = Math.ceil(sectionRows.length / SECTION_INSERT_BATCH_SIZE);
      const insertedSections = await runTxStage(
        `insert_document_sections_batch_${batchNum}_of_${totalBatches}`,
        { documentId: doc.id, userId: params.userId, batchOffset: offset, batchSize: batch.length },
        () =>
          tx
            .insert(documentSections)
            .values(batch)
            .returning({ id: documentSections.id, sectionOrder: documentSections.sectionOrder })
      );

      if (insertedSections.length !== batch.length) {
        throw new Error(
          `document_sections insert count mismatch (expected ${batch.length}, inserted ${insertedSections.length}).`
        );
      }

      for (const s of insertedSections) {
        const validId = toPositiveIntOrNull(s.id);
        if (validId !== null) {
          sectionIdByOrder.set(s.sectionOrder, validId);
        }
      }
    }

    // 2. Insert parent chunks in safe batches (schema-aware — omits absent columns like embedding_vector)
    const parentIdByKey = new Map<string, number>();
    const parentRows: DocumentChunkCompatInput[] = structured.parentChunks.map((p, idx) =>
      validateChunkInsertRow(
        {
          documentId: doc.id,
          userId: params.userId,
          sectionId: sectionIdByOrder.get(p.sectionOrder) ?? null,
          sectionName: p.sectionName,
          canonicalSection: p.canonicalSection,
          parentChunkId: null,
          chunkLevel: 'parent',
          chunkType: p.chunkType,
          pageNumber: p.pageNumber,
          pageEnd: p.pageEnd,
          chunkIndex: p.chunkIndex,
          content: p.content,
          contentHash: p.contentHash,
          tokenEstimate: p.tokenEstimate,
          metadata: p.metadata,
          embedding: null,
          embeddingModel: null,
          embeddingDims: null,
          embeddingUpdatedAt: null,
        },
        idx
      ) as DocumentChunkCompatInput
    );

    for (let offset = 0; offset < parentRows.length; offset += PARENT_CHUNK_INSERT_BATCH_SIZE) {
      const batch = parentRows.slice(offset, offset + PARENT_CHUNK_INSERT_BATCH_SIZE);
      const batchNum = Math.floor(offset / PARENT_CHUNK_INSERT_BATCH_SIZE) + 1;
      const totalBatches = Math.ceil(parentRows.length / PARENT_CHUNK_INSERT_BATCH_SIZE);
      const insertedParents = await runTxStage(
        `insert_document_chunks_parents_batch_${batchNum}_of_${totalBatches}`,
        { documentId: doc.id, userId: params.userId, batchOffset: offset, batchSize: batch.length },
        () => insertDocumentChunksCompat(tx, batch)
      );

      if (insertedParents.length !== batch.length) {
        throw new Error(
          `document_chunks parent insert count mismatch (expected ${batch.length}, inserted ${insertedParents.length}).`
        );
      }

      insertedParents.forEach((row, localIdx) => {
        const draft = structured.parentChunks[offset + localIdx];
        const validId = toPositiveIntOrNull(row.id);
        if (draft && validId !== null) {
          parentIdByKey.set(draft.key, validId);
        }
      });
    }

    // 3. Insert child chunks in bounded schema-aware batches (omits absent columns like embedding_vector)
    let embeddedCount = 0;
    const childRows: DocumentChunkCompatInput[] = structured.childChunks.map((c, idx) => {
      const vec = normalizedVectors[idx];
      if (vec) embeddedCount += 1;
      return validateChunkInsertRow(
        {
          documentId: doc.id,
          userId: params.userId,
          sectionId: sectionIdByOrder.get(c.sectionOrder) ?? null,
          sectionName: c.sectionName,
          canonicalSection: c.canonicalSection,
          parentChunkId: parentIdByKey.get(c.parentKey) ?? null,
          chunkLevel: 'child',
          chunkType: c.chunkType,
          pageNumber: c.pageNumber,
          pageEnd: c.pageEnd,
          chunkIndex: c.chunkIndex,
          content: c.content,
          contentHash: c.contentHash,
          tokenEstimate: c.tokenEstimate,
          metadata: c.metadata,
          embedding: vec,
          embeddingModel: vec ? embedRes.model : null,
          embeddingDims: vec ? vec.length : null,
          embeddingUpdatedAt: vec ? new Date() : null,
        },
        idx
      ) as DocumentChunkCompatInput;
    });

    const insertedChildIds: number[] = [];
    for (let offset = 0; offset < childRows.length; offset += CHILD_CHUNK_INSERT_BATCH_SIZE) {
      const batch = childRows.slice(offset, offset + CHILD_CHUNK_INSERT_BATCH_SIZE);
      const batchNum = Math.floor(offset / CHILD_CHUNK_INSERT_BATCH_SIZE) + 1;
      const totalBatches = Math.ceil(childRows.length / CHILD_CHUNK_INSERT_BATCH_SIZE);
      const insertedBatch = await runTxStage(
        `insert_document_chunks_children_batch_${batchNum}_of_${totalBatches}`,
        {
          documentId: doc.id,
          userId: params.userId,
          batchOffset: offset,
          batchSize: batch.length,
          embeddedInBatch: batch.filter((r) => Array.isArray(r.embedding)).length,
        },
        () => insertDocumentChunksCompat(tx, batch)
      );

      if (insertedBatch.length !== batch.length) {
        throw new Error(
          `document_chunks child insert count mismatch (expected ${batch.length}, inserted ${insertedBatch.length}).`
        );
      }

      for (const row of insertedBatch) {
        insertedChildIds.push(toStrictPositiveInt(row.id, 'document_chunks.id'));
      }
    }

    // Populate pgvector column safely via parameterized SQL cast ONLY when column exists & pgvector is ready
    if (canWritePgvector && insertedChildIds.length > 0) {
      await runTxStage(
        'update_pgvector_embeddings',
        { documentId: doc.id, userId: params.userId, chunkCount: insertedChildIds.length },
        async () => {
          for (let idx = 0; idx < insertedChildIds.length; idx++) {
            const literal = vectorToSqlLiteral(normalizedVectors[idx], DEFAULT_EMBEDDING_DIMS);
            if (!literal) continue;
            await tx.execute(
              sql`UPDATE document_chunks SET embedding_vector = ${literal}::vector WHERE id = ${insertedChildIds[idx]} AND document_id = ${doc.id} AND user_id = ${params.userId}`
            );
            pgvectorStored += 1;
          }
        }
      );
    }

    // 4. Update document RAG index metadata (only existing columns on public.documents)
    const docUpdate: Record<string, unknown> = {
      updatedAt: new Date(),
    };
    if (hasPrimaryDiscipline && availableDocCols.has('primary_discipline')) {
      docUpdate.primaryDiscipline = disciplines.primary;
    }
    if (availableDocCols.has('secondary_disciplines')) {
      docUpdate.secondaryDisciplines = disciplines.secondary;
    }
    if (availableDocCols.has('rag_version')) {
      docUpdate.ragVersion = 'v2';
    }
    if (availableDocCols.has('embedding_model')) {
      docUpdate.embeddingModel = embeddedCount > 0 ? embedRes.model : doc.embeddingModel;
    }
    if (availableDocCols.has('embedding_dims')) {
      docUpdate.embeddingDims = embeddedCount > 0 ? DEFAULT_EMBEDDING_DIMS : doc.embeddingDims;
    }
    if (availableDocCols.has('indexed_chunk_count')) {
      docUpdate.indexedChunkCount = structured.childChunks.length;
    }
    if (availableDocCols.has('embedded_chunk_count')) {
      docUpdate.embeddedChunkCount = embeddedCount;
    }
    if (availableDocCols.has('last_indexed_at')) {
      docUpdate.lastIndexedAt = new Date();
    }

    await runTxStage(
      'update_document_rag_metadata',
      { documentId: doc.id, userId: params.userId },
      () =>
        tx
          .update(documents)
          .set(docUpdate)
          .where(and(eq(documents.id, doc.id), eq(documents.userId, params.userId)))
    );
  });

  // Invalidate user's retrieval cache so new chunks/embeddings apply immediately
  retrievalCache.invalidateUser(params.userId);

  return {
    documentId: doc.id,
    sectionsCreated: structured.sections.length,
    parentChunksCreated: structured.parentChunks.length,
    childChunksCreated: structured.childChunks.length,
    embeddingsReused: embedRes.cacheHits,
    embeddingsGenerated: embedRes.apiEmbedded,
    embeddingsFailed: embedRes.failedCount,
    embeddingModel: embedRes.model,
    embeddingDims: embedRes.dims,
    primaryDiscipline: disciplines.primary,
    secondaryDisciplines: disciplines.secondary,
    pgvectorStored,
    skippedUnchanged: false,
  };
}
