import { and, eq, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  documentChunks,
  documentPages,
  documentSections,
  documents,
} from '../../db/schema.ts';
import type { ExtractedPage } from '../pdf.ts';
import { getSafeDocumentSelectAsync, normalizeDocumentRow } from '../dbCompat.ts';
import { retrievalCache } from '../perf/cache.ts';
import { detectResearchDomain } from '../verification/domains.ts';
import { chunkDocumentStructured } from './chunker.ts';
import {
  DEFAULT_EMBEDDING_DIMS,
  embedChunkBatch,
  getActiveEmbeddingModel,
  probeVectorBackend,
} from './embeddings.ts';
import { vectorToSqlLiteral } from './security.ts';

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

  // Load any previously stored embeddings keyed by contentHash for zero-waste idempotency
  const existingByHash = new Map<string, { vector: number[]; model: string; dims: number }>();
  if (!params.forceReembed) {
    const prevChunks = await db
      .select({
        contentHash: documentChunks.contentHash,
        embedding: documentChunks.embedding,
        embeddingModel: documentChunks.embeddingModel,
        embeddingDims: documentChunks.embeddingDims,
      })
      .from(documentChunks)
      .where(
        and(
          eq(documentChunks.documentId, doc.id),
          eq(documentChunks.userId, params.userId),
          sql`${documentChunks.embedding} IS NOT NULL`
        )
      );

    for (const row of prevChunks) {
      if (
        row.contentHash &&
        Array.isArray(row.embedding) &&
        row.embedding.length > 0 &&
        (row.embeddingModel ?? embeddingModel) === embeddingModel
      ) {
        existingByHash.set(row.contentHash, {
          vector: row.embedding,
          model: row.embeddingModel ?? embeddingModel,
          dims: row.embeddingDims ?? row.embedding.length,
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

  const probe = await probeVectorBackend();
  let pgvectorStored = 0;

  await db.transaction(async (tx) => {
    // Replace sections & chunks atomically inside a single transaction
    await tx.delete(documentChunks).where(and(eq(documentChunks.documentId, doc.id), eq(documentChunks.userId, params.userId)));
    await tx.delete(documentSections).where(and(eq(documentSections.documentId, doc.id), eq(documentSections.userId, params.userId)));

    // 1. Insert document sections
    const sectionIdByOrder = new Map<number, number>();
    if (structured.sections.length > 0) {
      const insertedSections = await tx
        .insert(documentSections)
        .values(
          structured.sections.map((s) => ({
            documentId: doc.id,
            userId: params.userId,
            sectionOrder: s.sectionOrder,
            sectionName: s.sectionName,
            canonicalType: s.canonicalType,
            startPage: s.startPage,
            endPage: s.endPage,
            charCount: s.charCount,
            summary: s.summary,
          }))
        )
        .returning({ id: documentSections.id, sectionOrder: documentSections.sectionOrder });

      for (const s of insertedSections) {
        sectionIdByOrder.set(s.sectionOrder, s.id);
      }
    }

    // 2. Insert parent chunks
    const parentIdByKey = new Map<string, number>();
    if (structured.parentChunks.length > 0) {
      const insertedParents = await tx
        .insert(documentChunks)
        .values(
          structured.parentChunks.map((p) => ({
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
          }))
        )
        .returning({ id: documentChunks.id });

      structured.parentChunks.forEach((p, idx) => {
        if (insertedParents[idx]) parentIdByKey.set(p.key, insertedParents[idx].id);
      });
    }

    // 3. Insert child chunks + optional pgvector embeddings
    let embeddedCount = 0;
    if (structured.childChunks.length > 0) {
      const insertedChildren = await tx
        .insert(documentChunks)
        .values(
          structured.childChunks.map((c, idx) => {
            const vec = embedRes.vectors[idx];
            if (Array.isArray(vec) && vec.length > 0) embeddedCount += 1;
            return {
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
              embedding: vec ?? null,
              embeddingModel: vec ? embedRes.model : null,
              embeddingDims: vec ? vec.length : null,
              embeddingUpdatedAt: vec ? new Date() : null,
            };
          })
        )
        .returning({ id: documentChunks.id });

      // Populate pgvector column safely via parameterized SQL cast
      if (probe.vectorColumnReady) {
        for (let idx = 0; idx < insertedChildren.length; idx++) {
          const literal = vectorToSqlLiteral(embedRes.vectors[idx], DEFAULT_EMBEDDING_DIMS);
          if (!literal) continue;
          await tx.execute(
            sql`UPDATE document_chunks SET embedding_vector = ${literal}::vector WHERE id = ${insertedChildren[idx].id}`
          );
          pgvectorStored += 1;
        }
      }
    }

    // 4. Update document RAG index metadata
    await tx
      .update(documents)
      .set({
        ...(hasPrimaryDiscipline ? { primaryDiscipline: disciplines.primary } : {}),
        secondaryDisciplines: disciplines.secondary,
        ragVersion: 'v2',
        embeddingModel: embeddedCount > 0 ? embedRes.model : doc.embeddingModel,
        embeddingDims: embeddedCount > 0 ? embedRes.dims : doc.embeddingDims,
        indexedChunkCount: structured.childChunks.length,
        embeddedChunkCount: embeddedCount,
        lastIndexedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(documents.id, doc.id), eq(documents.userId, params.userId)));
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
