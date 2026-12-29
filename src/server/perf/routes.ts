import { Router } from 'express';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, pool } from '../../db/index.ts';
import { requireAuth, type AuthRequest } from '../../middleware/auth.ts';
import { getAllCacheStats, invalidateUserCaches } from './cache.ts';
import { EVAL_THRESHOLDS, EVALUATION_DATASET, listEvalRuns, runEvaluationSuite } from './evaluator.ts';
import {
  cancelBackgroundJob,
  enqueueBackgroundJob,
  getQueueSnapshot,
  listUserJobs,
} from './jobs.ts';
import { getRouterConfigSnapshot } from './modelRouter.ts';
import { geminiCircuitBreaker, getModelQuotaCooldowns } from './resilience.ts';
import { flushTelemetryBuffer, getAggregatedMetrics } from './telemetry.ts';

export const perfRouter = Router();
perfRouter.use(requireAuth);

// GET /api/perf/metrics — protected engineering metrics dashboard endpoint
perfRouter.get('/metrics', async (req: AuthRequest, res) => {
  try {
    const rawWindow = Number(req.query.windowMinutes);
    const windowMinutes =
      Number.isFinite(rawWindow) && rawWindow >= 5 && rawWindow <= 1440 ? Math.round(rawWindow) : 60;

    await flushTelemetryBuffer();
    const isAdmin = req.dbUser!.role === 'admin';
    const [metrics, jobs] = await Promise.all([
      getAggregatedMetrics(windowMinutes, isAdmin ? undefined : req.dbUser!.id),
      listUserJobs(req.dbUser!.id, 20),
    ]);

    res.json({
      metrics,
      cache: getAllCacheStats(),
      router: getRouterConfigSnapshot(),
      circuitBreaker: geminiCircuitBreaker.snapshot(),
      queue: getQueueSnapshot(),
      jobs,
      uptimeSeconds: Math.round(process.uptime()),
      memoryMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
    });
  } catch (error) {
    console.error('GET /perf/metrics failed:', error);
    res.status(500).json({ error: 'Failed to load performance telemetry.' });
  }
});

// GET /api/perf/jobs — list authenticated user's background tasks
perfRouter.get('/jobs', async (req: AuthRequest, res) => {
  try {
    const jobs = await listUserJobs(req.dbUser!.id, 30);
    res.json({ jobs, queue: getQueueSnapshot() });
  } catch (error) {
    console.error('GET /perf/jobs failed:', error);
    res.status(500).json({ error: 'Failed to load background jobs.' });
  }
});

// POST /api/perf/jobs — enqueue long-running compare / gap_analysis / evolution job
perfRouter.post('/jobs', async (req: AuthRequest, res) => {
  try {
    const parsed = z
      .object({
        jobType: z.enum(['compare', 'gap_analysis', 'evolution']),
        documentIds: z.array(z.number().int().positive()).optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid background job payload.' });
      return;
    }

    const job = await enqueueBackgroundJob({
      userId: req.dbUser!.id,
      jobType: parsed.data.jobType,
      payload: { documentIds: parsed.data.documentIds ?? [] },
      maxAttempts: 2,
    });

    res.status(202).json({ job });
  } catch (error) {
    console.error('POST /perf/jobs failed:', error);
    res.status(500).json({ error: 'Failed to enqueue job.' });
  }
});

// POST /api/perf/jobs/:jobUid/cancel — cooperatively cancel user's own job
perfRouter.post('/jobs/:jobUid/cancel', async (req: AuthRequest, res) => {
  try {
    const rawUid = Array.isArray(req.params.jobUid) ? req.params.jobUid[0] : req.params.jobUid;
    if (!rawUid || !/^job_[a-zA-Z0-9]{6,32}$/.test(rawUid)) {
      res.status(400).json({ error: 'Invalid job ID.' });
      return;
    }
    const cancelled = await cancelBackgroundJob(req.dbUser!.id, rawUid);
    if (!cancelled) {
      res.status(404).json({ error: 'Active job not found for your account.' });
      return;
    }
    res.json({ ok: true, jobUid: rawUid });
  } catch (error) {
    console.error('POST /perf/jobs/:jobUid/cancel failed:', error);
    res.status(500).json({ error: 'Failed to cancel job.' });
  }
});

// POST /api/perf/cache/clear — clears ONLY the calling user's scoped cache entries
perfRouter.post('/cache/clear', (req: AuthRequest, res) => {
  invalidateUserCaches(req.dbUser!.id);
  res.json({ ok: true, cache: getAllCacheStats() });
});

// GET /api/perf/eval/runs — list evaluation benchmark history + thresholds
perfRouter.get('/eval/runs', async (req: AuthRequest, res) => {
  try {
    const runs = await listEvalRuns(15, req.dbUser!.id);
    res.json({
      runs,
      thresholds: EVAL_THRESHOLDS,
      datasetSize: EVALUATION_DATASET.length,
    });
  } catch (error) {
    console.error('GET /perf/eval/runs failed:', error);
    res.status(500).json({ error: 'Failed to load evaluation runs.' });
  }
});

// POST /api/perf/eval/run — run AI quality regression suite
perfRouter.post('/eval/run', async (req: AuthRequest, res) => {
  try {
    const parsed = z
      .object({
        mode: z.enum(['live', 'retrieval_only']).default('retrieval_only'),
        runName: z.string().trim().max(120).optional(),
      })
      .safeParse(req.body ?? {});

    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid evaluation run options.' });
      return;
    }

    const run = await runEvaluationSuite({
      userId: req.dbUser!.id,
      mode: parsed.data.mode,
      runName: parsed.data.runName,
    });

    res.status(201).json({ run });
  } catch (error) {
    console.error('POST /perf/eval/run failed:', error);
    res.status(500).json({ error: 'Evaluation suite failed to execute.' });
  }
});

const TRACKED_DIAGNOSTIC_COLUMNS: ReadonlyArray<readonly [string, string]> = [
  ['documents', 'collection_id'],
  ['documents', 'file_size_bytes'],
  ['documents', 'page_count'],
  ['documents', 'extraction_method'],
  ['documents', 'publication_year'],
  ['documents', 'authors'],
  ['documents', 'topics'],
  ['documents', 'review_status'],
  ['documents', 'primary_discipline'],
  ['documents', 'updated_at'],
  ['research_gaps', 'user_id'],
  ['research_gaps', 'verification_status'],
  ['paper_comparisons', 'user_id'],
  ['saved_insights', 'document_id'],
  ['saved_insights', 'category'],
  ['saved_insights', 'source_ref'],
  ['learning_progress', 'user_id'],
  ['learning_progress', 'mastery_percent'],
  ['activity_logs', 'document_id'],
];

// GET /api/perf/diagnostics — admin-only deep DB schema & AI health diagnostics (no secrets exposed)
perfRouter.get('/diagnostics', async (req: AuthRequest, res) => {
  if (req.dbUser?.role !== 'admin') {
    res.status(403).json({ error: 'Admin access required for system diagnostics.' });
    return;
  }

  try {
    const dbStart = Date.now();
    const [tablesRes, colsRes] = await Promise.all([
      db.execute(sql`
        SELECT count(*)::int AS table_count
        FROM information_schema.tables
        WHERE table_schema = 'public'
      `),
      db.execute(sql`
        SELECT table_name, column_name
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name IN ('documents', 'document_chunks', 'research_gaps', 'paper_comparisons', 'saved_insights', 'learning_progress', 'activity_logs')
      `),
    ]);

    const existing = new Set<string>();
    for (const row of colsRes.rows as Array<{ table_name?: unknown; column_name?: unknown }>) {
      if (typeof row.table_name === 'string' && typeof row.column_name === 'string') {
        existing.add(`${row.table_name}.${row.column_name}`);
      }
    }
    const missingColumns = TRACKED_DIAGNOSTIC_COLUMNS
      .map(([t, c]) => `${t}.${c}`)
      .filter((key) => !existing.has(key));

    const hasEmbeddingVector = existing.has('document_chunks.embedding_vector');
    const hasEmbeddingJsonb = existing.has('document_chunks.embedding');
    const hasChunkLevel = existing.has('document_chunks.chunk_level');
    const missingRagColumns = [
      'document_chunks.embedding_vector',
      'document_chunks.embedding',
      'document_chunks.chunk_level',
      'document_chunks.content_hash',
      'document_chunks.metadata',
    ].filter((key) => !existing.has(key));

    const embeddedExpr = hasEmbeddingVector
      ? sql`count(*) FILTER (WHERE embedding_vector IS NOT NULL)::int`
      : hasEmbeddingJsonb
        ? sql`count(*) FILTER (WHERE embedding IS NOT NULL)::int`
        : sql`0::int`;
    const whereChildSql = hasChunkLevel ? sql`WHERE chunk_level = 'child'` : sql``;

    const ragRes = await db.execute(sql`
      SELECT
        count(*)::int AS total_chunks,
        ${embeddedExpr} AS embedded_chunks
      FROM document_chunks
      ${whereChildSql}
    `);
    const dbLatencyMs = Date.now() - dbStart;

    const tableCount = Number((tablesRes.rows[0] as { table_count?: number } | undefined)?.table_count ?? 0);
    const ragRow = (ragRes.rows[0] as { total_chunks?: number; embedded_chunks?: number } | undefined) ?? {};
    const totalChunks = Number(ragRow.total_chunks ?? 0);
    const embeddedChunks = Number(ragRow.embedded_chunks ?? 0);

    res.json({
      checkedAt: new Date().toISOString(),
      schema: {
        ok: true,
        dashboardSchemaOk: missingColumns.length === 0,
        missingColumnCount: missingColumns.length,
        missingColumns,
        hasDocumentsPrimaryDiscipline: existing.has('documents.primary_discipline'),
        hasEmbeddingVector,
        ragSchemaOk: missingRagColumns.length === 0,
        missingRagColumns,
        tableCount,
        latencyMs: dbLatencyMs,
        pool: {
          total: pool.totalCount,
          idle: pool.idleCount,
          waiting: pool.waitingCount,
        },
      },
      rag: {
        totalChunks,
        embeddedChunks,
        embeddingBackend: hasEmbeddingVector ? 'pgvector' : hasEmbeddingJsonb ? 'jsonb_fallback' : 'none',
        embeddingCoveragePct: totalChunks > 0 ? Math.round((embeddedChunks / totalChunks) * 100) : 100,
      },
      ai: {
        configured: Boolean(process.env.GEMINI_API_KEY),
        circuitBreaker: geminiCircuitBreaker.snapshot(),
        modelCooldowns: getModelQuotaCooldowns(),
        router: getRouterConfigSnapshot(),
      },
      queue: getQueueSnapshot(),
      uptimeSeconds: Math.round(process.uptime()),
      memoryMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
    });
  } catch (error) {
    console.error('GET /perf/diagnostics failed:', error);
    res.status(500).json({ error: 'Failed to collect system diagnostics.' });
  }
});
