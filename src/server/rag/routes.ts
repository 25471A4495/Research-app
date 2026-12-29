import { Router } from 'express';
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, extractPgErrorDetails, formatPgErrorSummary } from '../../db/index.ts';
import {
  getAvailableDocumentChunksColumns,
  getAvailableDocumentColumns,
  hasDocumentsPrimaryDiscipline,
} from '../dbCompat.ts';
import {
  documentChunks,
  documentSections,
  documents,
} from '../../db/schema.ts';
import { formatGeminiError } from '../gemini.ts';
import { requireAuth, type AuthRequest } from '../../middleware/auth.ts';
import { probeVectorBackend } from './embeddings.ts';
import { runRagRetrievalEval } from './eval.ts';
import { indexDocumentForRag } from './indexer.ts';
import { askRagQuestion } from './orchestrator.ts';
import { ensureActiveRagConfig, hybridRetrieve } from './retriever.ts';
import { normalizeDocIdList } from './security.ts';

export const ragRouter = Router();
ragRouter.use(requireAuth);

function parsePositiveId(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * GET /api/rag/status
 * Reports live pgvector status, active RAG config, and current user's index coverage.
 */
ragRouter.get('/status', async (req: AuthRequest, res) => {
  try {
    const userId = req.dbUser!.id;
    const [probe, config, chunkCols, docCols] = await Promise.all([
      probeVectorBackend(),
      ensureActiveRagConfig().catch(() => null),
      getAvailableDocumentChunksColumns(),
      getAvailableDocumentColumns(),
    ]);
    const hasEmbeddingVector = chunkCols.has('embedding_vector');
    const hasChunkLevel = chunkCols.has('chunk_level');
    const hasRagVersion = docCols.has('rag_version');

    const v2DocSql = hasRagVersion
      ? sql`(SELECT count(*)::int FROM documents WHERE user_id = ${userId} AND rag_version = 'v2')`
      : sql`0::int`;
    const parentChunkSql = hasChunkLevel
      ? sql`(SELECT count(*)::int FROM document_chunks WHERE user_id = ${userId} AND chunk_level = 'parent')`
      : sql`0::int`;
    const childChunkSql = hasChunkLevel
      ? sql`(SELECT count(*)::int FROM document_chunks WHERE user_id = ${userId} AND chunk_level = 'child')`
      : sql`(SELECT count(*)::int FROM document_chunks WHERE user_id = ${userId})`;
    const pgvectorChunkSql = hasEmbeddingVector
      ? sql`(SELECT count(*)::int FROM document_chunks WHERE user_id = ${userId} AND embedding_vector IS NOT NULL)`
      : sql`0::int`;

    const statsRes = await db.execute(
      sql`SELECT
            (SELECT count(*)::int FROM documents WHERE user_id = ${userId}) AS doc_count,
            ${v2DocSql} AS v2_doc_count,
            (SELECT count(*)::int FROM document_sections WHERE user_id = ${userId}) AS section_count,
            ${parentChunkSql} AS parent_chunk_count,
            ${childChunkSql} AS child_chunk_count,
            ${pgvectorChunkSql} AS pgvector_chunk_count,
            (SELECT count(*)::int FROM document_chunks WHERE user_id = ${userId} AND embedding IS NOT NULL) AS jsonb_embedding_chunk_count,
            (SELECT count(*)::int FROM rag_evidence_refs WHERE user_id = ${userId}) AS evidence_ref_count`
    );

    const row = ((statsRes as unknown as { rows?: Array<Record<string, unknown>> }).rows?.[0]) ?? {};
    const schemaWarnings: string[] = [];
    if (!hasEmbeddingVector) {
      schemaWarnings.push(
        'document_chunks.embedding_vector column is missing — using JSONB embedding fallback until docs/migrations/011_ensure_document_chunks_embedding_vector.sql is applied.'
      );
    }

    res.json({
      backend: {
        ...probe,
        vectorColumnReady: probe.vectorColumnReady && hasEmbeddingVector,
      },
      config: config
        ? {
            version: config.version,
            embeddingModel: config.embeddingModel,
            embeddingDims: config.embeddingDims,
            chunkTargetChars: config.chunkTargetChars,
            chunkOverlapChars: config.chunkOverlapChars,
            parentTargetChars: config.parentTargetChars,
            rrfK: config.rrfK,
            vectorBackend: config.vectorBackend,
          }
        : null,
      corpus: {
        documents: Number(row.doc_count ?? 0),
        v2IndexedDocuments: Number(row.v2_doc_count ?? 0),
        sections: Number(row.section_count ?? 0),
        parentChunks: Number(row.parent_chunk_count ?? 0),
        childChunks: Number(row.child_chunk_count ?? 0),
        pgvectorEmbeddedChunks: Number(row.pgvector_chunk_count ?? 0),
        jsonbEmbeddedChunks: Number(row.jsonb_embedding_chunk_count ?? 0),
        storedEvidenceRefs: Number(row.evidence_ref_count ?? 0),
      },
      ...(schemaWarnings.length > 0 ? { schemaWarnings } : {}),
    });
  } catch (err) {
    console.error('[rag] GET /status failed:', err);
    res.status(500).json({ error: 'Unable to load RAG status.' });
  }
});

/**
 * POST /api/rag/retrieve
 * Hybrid retrieval preview endpoint with exact score breakdown and source previews.
 */
ragRouter.post('/retrieve', async (req: AuthRequest, res) => {
  try {
    const parsed = z
      .object({
        query: z.string().trim().min(1).max(1200),
        documentIds: z.array(z.number().int().positive()).optional(),
        topK: z.number().int().min(1).max(20).optional(),
        discipline: z.string().trim().max(48).optional(),
        subfield: z.string().trim().max(80).optional(),
        section: z.string().trim().max(48).optional(),
        documentType: z.string().trim().max(48).optional(),
        pageMin: z.number().int().min(1).optional(),
        pageMax: z.number().int().min(1).optional(),
        forceLexicalOnly: z.boolean().optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid retrieval query parameters.' });
      return;
    }

    const result = await hybridRetrieve({
      userId: req.dbUser!.id,
      documentIds: normalizeDocIdList(parsed.data.documentIds ?? []),
      query: parsed.data.query,
      topK: parsed.data.topK ?? 8,
      forceLexicalOnly: parsed.data.forceLexicalOnly,
      filters: {
        discipline: parsed.data.discipline,
        subfield: parsed.data.subfield,
        section: parsed.data.section,
        documentType: parsed.data.documentType,
        pageMin: parsed.data.pageMin,
        pageMax: parsed.data.pageMax,
      },
    });

    res.json({
      vectorBackend: result.vectorBackend,
      embeddingsUsed: result.embeddingsUsed,
      totalCandidateChunks: result.totalCandidateChunks,
      retrievalMs: result.retrievalMs,
      rerankProvider: result.rerankProvider,
      rerankMs: result.rerankMs,
      cacheHit: result.cacheHit,
      configVersion: result.configVersion,
      insufficientEvidence: result.insufficientEvidence,
      queryUnderstanding: result.queryUnderstanding,
      results: result.chunks.map((c, idx) => ({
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
        score: c.score,
        rrfScore: c.rrfScore,
        semanticScore: c.semanticScore,
        ftsScore: c.ftsScore,
        lexicalScore: c.lexicalScore,
        trigramScore: c.trigramScore,
        rerankBreakdown: c.rerankBreakdown,
        rankMethod: c.rankMethod,
        excerpt: c.content.slice(0, 600),
      })),
    });
  } catch (err) {
    console.error('[rag] POST /retrieve failed:', err);
    res.status(500).json({ error: 'Retrieval query failed.' });
  }
});

/**
 * POST /api/rag/ask
 * Standalone evidence-grounded RAG QA endpoint supporting filters, levels, and multilingual queries.
 */
ragRouter.post('/ask', async (req: AuthRequest, res) => {
  try {
    const parsed = z
      .object({
        question: z.string().trim().min(1).max(3000),
        documentIds: z.array(z.number().int().positive()).optional(),
        explanationLevel: z.enum(['beginner', 'intermediate', 'expert']).optional(),
        discipline: z.string().trim().max(48).optional(),
        subfield: z.string().trim().max(80).optional(),
        section: z.string().trim().max(48).optional(),
        documentType: z.string().trim().max(48).optional(),
        language: z.string().trim().min(2).max(12).regex(/^[a-zA-Z-]+$/).optional(),
        scriptMode: z.enum(['native', 'transliteration', 'mixed']).optional(),
        codeSwitchingMode: z.enum(['off', 'on', 'auto']).optional(),
        techTermMode: z.enum(['keep_english', 'bilingual', 'translated']).optional(),
        topK: z.number().int().min(1).max(16).optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid RAG question payload.' });
      return;
    }

    const out = await askRagQuestion({
      userId: req.dbUser!.id,
      documentIds: normalizeDocIdList(parsed.data.documentIds ?? []),
      question: parsed.data.question,
      explanationLevel: parsed.data.explanationLevel,
      language: parsed.data.language,
      scriptMode: parsed.data.scriptMode,
      codeSwitchingMode: parsed.data.codeSwitchingMode,
      techTermMode: parsed.data.techTermMode,
      topK: parsed.data.topK,
      filters: {
        discipline: parsed.data.discipline,
        subfield: parsed.data.subfield,
        section: parsed.data.section,
        documentType: parsed.data.documentType,
      },
    });

    const foundInPapers =
      !out.retrievalMeta.insufficientEvidence && out.citations.length > 0;

    res.json({
      question: parsed.data.question,
      answer: out.answer,
      sources: out.citations.map((c) => ({
        paper_id: c.documentId,
        title: c.title,
        page: c.pageNumber,
        section: c.sectionName ?? null,
      })),
      found_in_papers: foundInPapers,
      citations: out.citations,
      uncertaintyNote: out.uncertaintyNote,
      followUpQuestions: out.followUpQuestions,
      retrievalMeta: out.retrievalMeta,
    });
  } catch (err) {
    console.error('[rag] POST /ask failed:', err);
    res.status(500).json({ error: formatGeminiError(err) });
  }
});

/**
 * GET /api/rag/documents/:id/sections
 * Returns detected academic sections and chunk breakdown for a user-owned paper.
 */
ragRouter.get('/documents/:id/sections', async (req: AuthRequest, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid document ID.' });
      return;
    }
    const userId = req.dbUser!.id;
    const hasPrimaryDiscipline = await hasDocumentsPrimaryDiscipline();
    const [rawDoc] = await db
      .select({
        id: documents.id,
        title: documents.title,
        ...(hasPrimaryDiscipline ? { primaryDiscipline: documents.primaryDiscipline } : {}),
        secondaryDisciplines: documents.secondaryDisciplines,
        ragVersion: documents.ragVersion,
        embeddingModel: documents.embeddingModel,
        embeddingDims: documents.embeddingDims,
        indexedChunkCount: documents.indexedChunkCount,
        embeddedChunkCount: documents.embeddedChunkCount,
        lastIndexedAt: documents.lastIndexedAt,
      })
      .from(documents)
      .where(and(eq(documents.id, id), eq(documents.userId, userId)))
      .limit(1);
    const doc = rawDoc
      ? {
          ...rawDoc,
          primaryDiscipline:
            typeof (rawDoc as { primaryDiscipline?: unknown }).primaryDiscipline === 'string' &&
            (rawDoc as { primaryDiscipline: string }).primaryDiscipline.length > 0
              ? (rawDoc as { primaryDiscipline: string }).primaryDiscipline
              : 'interdisciplinary',
        }
      : undefined;

    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    const [sections, chunkStats] = await Promise.all([
      db
        .select()
        .from(documentSections)
        .where(and(eq(documentSections.documentId, id), eq(documentSections.userId, userId)))
        .orderBy(asc(documentSections.sectionOrder)),
      db
        .select({
          chunkType: documentChunks.chunkType,
          chunkLevel: documentChunks.chunkLevel,
          count: sql<number>`count(*)::int`,
        })
        .from(documentChunks)
        .where(and(eq(documentChunks.documentId, id), eq(documentChunks.userId, userId)))
        .groupBy(documentChunks.chunkType, documentChunks.chunkLevel),
    ]);

    res.json({ document: doc, sections, chunkStats });
  } catch (err) {
    console.error('[rag] GET /documents/:id/sections failed:', err);
    res.status(500).json({ error: 'Unable to load document sections.' });
  }
});

/**
 * POST /api/rag/documents/:id/reindex
 * Idempotently re-chunks and re-embeds a user-owned document into pgvector.
 */
ragRouter.post('/documents/:id/reindex', async (req: AuthRequest, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid document ID.' });
      return;
    }
    const parsed = z
      .object({
        forceReembed: z.boolean().optional(),
      })
      .safeParse(req.body ?? {});

    const result = await indexDocumentForRag({
      documentId: id,
      userId: req.dbUser!.id,
      forceReembed: parsed.success ? Boolean(parsed.data.forceReembed) : false,
    });

    res.json({ ok: true, result });
  } catch (err) {
    const pgDetails = extractPgErrorDetails(err);
    if (pgDetails) {
      console.error('[rag] POST /documents/:id/reindex database error:', pgDetails);
    } else {
      console.error('[rag] POST /documents/:id/reindex failed:', err);
    }
    const msg = err instanceof Error ? err.message : String(err);
    const status = msg.includes('not found') ? 404 : 500;
    res.status(status).json({
      error: status === 404 ? 'Document not found.' : pgDetails ? formatPgErrorSummary(err) : formatGeminiError(err),
      ...(pgDetails?.sqlstate ? { sqlstate: pgDetails.sqlstate } : {}),
    });
  }
});

/**
 * POST /api/rag/reindex-all
 * Upgrades all user-owned completed papers not yet on RAG v2 (or all when forceReembed=true).
 */
ragRouter.post('/reindex-all', async (req: AuthRequest, res) => {
  try {
    const userId = req.dbUser!.id;
    const parsed = z
      .object({
        forceReembed: z.boolean().optional(),
      })
      .safeParse(req.body ?? {});
    const forceReembed = parsed.success ? Boolean(parsed.data.forceReembed) : false;

    const candidates = await db
      .select({
        id: documents.id,
        title: documents.title,
        ragVersion: documents.ragVersion,
      })
      .from(documents)
      .where(and(eq(documents.userId, userId), eq(documents.status, 'completed')));

    const targets = forceReembed ? candidates : candidates.filter((d) => d.ragVersion !== 'v2');
    const results: Array<{ documentId: number; title: string; ok: boolean; childChunks?: number; pgvectorStored?: number; error?: string }> = [];

    for (const doc of targets.slice(0, 25)) {
      try {
        const indexed = await indexDocumentForRag({
          documentId: doc.id,
          userId,
          forceReembed,
        });
        results.push({
          documentId: doc.id,
          title: doc.title,
          ok: true,
          childChunks: indexed.childChunksCreated,
          pgvectorStored: indexed.pgvectorStored,
        });
      } catch (err) {
        const pgDetails = extractPgErrorDetails(err);
        if (pgDetails) {
          console.error('[rag] POST /reindex-all database error:', { documentId: doc.id, ...pgDetails });
        }
        results.push({
          documentId: doc.id,
          title: doc.title,
          ok: false,
          error: pgDetails
            ? formatPgErrorSummary(err)
            : err instanceof Error
              ? err.message
              : 'Indexing failed.',
        });
      }
    }

    res.json({
      ok: true,
      processed: results.length,
      succeeded: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
      results,
    });
  } catch (err) {
    console.error('[rag] POST /reindex-all failed:', err);
    res.status(500).json({ error: 'Unable to upgrade documents to RAG v2.' });
  }
});

/**
 * POST /api/rag/eval/run
 * Executes live retrieval evaluation metrics (Recall@K, MRR, NDCG@K, latency) over user's corpus.
 */
ragRouter.post('/eval/run', async (req: AuthRequest, res) => {
  try {
    const parsed = z
      .object({
        topK: z.number().int().min(1).max(15).optional(),
        forceLexicalOnly: z.boolean().optional(),
        cases: z
          .array(
            z.object({
              id: z.string().trim().min(1).max(64),
              discipline: z.string().trim().min(1).max(48),
              query: z.string().trim().min(1).max(500),
              expectedDocumentIds: z.array(z.number().int().positive()).min(1),
              expectedSections: z.array(z.string()).optional(),
              expectedKeywords: z.array(z.string()).optional(),
            })
          )
          .min(1)
          .max(50),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Provide 1 to 50 valid evaluation cases.' });
      return;
    }

    const summary = await runRagRetrievalEval({
      userId: req.dbUser!.id,
      cases: parsed.data.cases,
      topK: parsed.data.topK,
      forceLexicalOnly: parsed.data.forceLexicalOnly,
    });

    res.json(summary);
  } catch (err) {
    console.error('[rag] POST /eval/run failed:', err);
    res.status(500).json({ error: 'RAG evaluation run failed.' });
  }
});
