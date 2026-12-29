import 'dotenv/config';
import compression from 'compression';
import express, { type NextFunction, type Request, type Response } from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { apiRouter } from './src/server/routes.ts';
import { understandxRouter } from './src/server/understandx/routes.ts';
import { perfRouter } from './src/server/perf/routes.ts';
import { articleGeneratorRouter } from './src/server/articleGenerator/routes.ts';
import { integrationsRouter } from './src/server/connectors/routes.ts';
import { studioRouter } from './src/server/studio/routes.ts';
import { verificationRouter } from './src/server/verification/routes.ts';
import { ragRouter } from './src/server/rag/routes.ts';
import { mlRouter } from './src/server/ml/routes.ts';
import { domainsRouter } from './src/server/domains/routes.ts';
import { workspaceRouter } from './src/server/workspace/routes.ts';
import { paperStudioRouter } from './src/server/paperStudio/routes.ts';
import { learningEngineRouter } from './src/server/learning/routes.ts';
import { agentOrchestratorRouter } from './src/server/agents/ecosystem/routes.ts';
import { recoverInterruptedAgentTasks } from './src/server/agents/ecosystem/centralOrchestrator.ts';
import { classifyApiError } from './src/server/integration/contracts.ts';
import { logStartupConfigSummary } from './src/server/config/env.ts';
import { isValidGcsBucketName } from './src/server/gcs.ts';
import { attachRequestContext, flushTelemetryBuffer } from './src/server/perf/telemetry.ts';
import { getQueueSnapshot, recoverInterruptedJobs } from './src/server/perf/jobs.ts';
import { geminiCircuitBreaker, getModelQuotaCooldowns } from './src/server/perf/resilience.ts';
import {
  globalApiRateLimiter,
  securityHeadersMiddleware,
  strictApiCorsMiddleware,
} from './src/server/middleware/security.ts';
import { closeDatabase, pingDatabase } from './src/db/index.ts';

const PORT = Number(process.env.PORT ?? 3000);
const isProduction = process.env.NODE_ENV === 'production';

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.set('etag', false);
  app.disable('x-powered-by');

  app.use(securityHeadersMiddleware);
  app.use(
    compression({
      threshold: 1024,
      filter: (req, res) => {
        const fullPath = (req.originalUrl || req.path || '').split('?')[0];
        // Never compress API responses (avoids Brotli/chunked proxy issues and SSE buffering)
        if (fullPath === '/api' || fullPath.startsWith('/api/')) return false;
        if (req.headers.accept?.includes('text/event-stream')) return false;
        const ct = String(res.getHeader('Content-Type') ?? '');
        if (ct.includes('text/event-stream')) return false;
        return compression.filter(req, res);
      },
    })
  );
  app.use('/api', (req, res, next) => {
    if (req.path !== '/health') {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private, no-transform');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
    res.removeHeader('ETag');
    next();
  });
  app.use('/api', strictApiCorsMiddleware);
  app.use('/api', globalApiRateLimiter);
  app.use(attachRequestContext);
  app.use(express.json({ limit: '4mb' }));

  const REQUIRED_DASHBOARD_COLUMNS: ReadonlyArray<readonly [string, string]> = [
    ['documents', 'id'],
    ['documents', 'user_id'],
    ['documents', 'collection_id'],
    ['documents', 'title'],
    ['documents', 'original_filename'],
    ['documents', 'file_size_bytes'],
    ['documents', 'page_count'],
    ['documents', 'status'],
    ['documents', 'extraction_method'],
    ['documents', 'publication_year'],
    ['documents', 'authors'],
    ['documents', 'topics'],
    ['documents', 'review_status'],
    ['documents', 'primary_discipline'],
    ['documents', 'created_at'],
    ['documents', 'updated_at'],
    ['research_gaps', 'user_id'],
    ['research_gaps', 'verification_status'],
    ['paper_comparisons', 'user_id'],
    ['saved_insights', 'id'],
    ['saved_insights', 'user_id'],
    ['saved_insights', 'document_id'],
    ['saved_insights', 'title'],
    ['saved_insights', 'content'],
    ['saved_insights', 'category'],
    ['saved_insights', 'source_ref'],
    ['saved_insights', 'created_at'],
    ['learning_progress', 'user_id'],
    ['learning_progress', 'mastery_percent'],
    ['activity_logs', 'id'],
    ['activity_logs', 'user_id'],
    ['activity_logs', 'action_type'],
    ['activity_logs', 'description'],
    ['activity_logs', 'document_id'],
    ['activity_logs', 'created_at'],
  ];

  const REQUIRED_RAG_COLUMNS: ReadonlyArray<readonly [string, string]> = [
    ['document_chunks', 'embedding'],
    ['document_chunks', 'embedding_vector'],
    ['document_chunks', 'chunk_level'],
    ['document_chunks', 'content_hash'],
    ['document_chunks', 'metadata'],
  ];

  let ragHealthCache: {
    ts: number;
    coveragePct: number;
    totalChunks: number;
    embeddedChunks: number;
    dashboardSchemaOk: boolean;
    missingDashboardColumnCount: number;
    ragSchemaOk: boolean;
    hasEmbeddingVector: boolean;
    missingRagColumnCount: number;
  } | null = null;
  app.get('/api/health', async (_req, res) => {
    const dbPing = await pingDatabase();
    if (dbPing.ok && (!ragHealthCache || Date.now() - ragHealthCache.ts > 60_000)) {
      try {
        const { sql } = await import('drizzle-orm');
        const { db, pool } = await import('./src/db/index.ts');
        const [r, colsRes] = await Promise.all([
          db.execute(sql`
            SELECT count(*)::int AS total, count(embedding)::int AS embedded
            FROM document_chunks
          `),
          pool.query<{ table_name: string; column_name: string }>(
            `SELECT table_name, column_name
             FROM information_schema.columns
             WHERE table_schema = 'public'
               AND table_name = ANY($1)`,
            [['documents', 'document_chunks', 'research_gaps', 'paper_comparisons', 'saved_insights', 'learning_progress', 'activity_logs']]
          ),
        ]);
        const row = r.rows[0] as { total?: number; embedded?: number } | undefined;
        const total = Number(row?.total ?? 0);
        const embedded = Number(row?.embedded ?? 0);
        const present = new Set(colsRes.rows.map((c) => `${c.table_name}.${c.column_name}`));
        const missing = REQUIRED_DASHBOARD_COLUMNS
          .map(([t, c]) => `${t}.${c}`)
          .filter((key) => !present.has(key));
        const missingRag = REQUIRED_RAG_COLUMNS
          .map(([t, c]) => `${t}.${c}`)
          .filter((key) => !present.has(key));
        if (missing.length > 0) {
          console.error('[health] Missing dashboard schema columns:', missing);
        }
        if (missingRag.length > 0) {
          console.warn('[health] Missing RAG schema columns (apply docs/migrations/011_ensure_document_chunks_embedding_vector.sql):', missingRag);
        }
        ragHealthCache = {
          ts: Date.now(),
          totalChunks: total,
          embeddedChunks: embedded,
          coveragePct: total > 0 ? Math.round((embedded / total) * 1000) / 10 : 100,
          dashboardSchemaOk: missing.length === 0,
          missingDashboardColumnCount: missing.length,
          ragSchemaOk: missingRag.length === 0,
          hasEmbeddingVector: present.has('document_chunks.embedding_vector'),
          missingRagColumnCount: missingRag.length,
        };
      } catch {
        // Non-fatal readiness enrichment
      }
    }
    res.status(dbPing.ok ? 200 : 503).json({
      status: dbPing.ok ? 'ok' : 'degraded',
      service: 'NAROKA MIND',
      uptimeSeconds: Math.round(process.uptime()),
      memoryRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
      aiConfigured: Boolean(process.env.GEMINI_API_KEY),
      storageProvider: isValidGcsBucketName(process.env.GCS_BUCKET_NAME) ? 'gcs' : 'local',
      database: {
        ok: dbPing.ok,
        latencyMs: dbPing.latencyMs,
        tableCount: dbPing.tableCount,
        dashboardSchemaOk: ragHealthCache ? ragHealthCache.dashboardSchemaOk : null,
        missingDashboardColumnCount: ragHealthCache ? ragHealthCache.missingDashboardColumnCount : null,
        ragSchemaOk: ragHealthCache ? ragHealthCache.ragSchemaOk : null,
        hasEmbeddingVector: ragHealthCache ? ragHealthCache.hasEmbeddingVector : null,
        missingRagColumnCount: ragHealthCache ? ragHealthCache.missingRagColumnCount : null,
        pool: dbPing.pool,
      },
      ragHealth: ragHealthCache
        ? {
            totalChunks: ragHealthCache.totalChunks,
            embeddedChunks: ragHealthCache.embeddedChunks,
            embeddingCoveragePct: ragHealthCache.coveragePct,
          }
        : null,
      circuitBreaker: geminiCircuitBreaker.snapshot(),
      modelCooldowns: getModelQuotaCooldowns(),
      queue: getQueueSnapshot(),
    });
  });

  app.use('/api/perf', perfRouter);
  app.use('/api/understandx', understandxRouter);
  app.use('/api/articles', articleGeneratorRouter);
  app.use('/api/integrations', integrationsRouter);
  app.use('/api/studio', studioRouter);
  app.use('/api/verification', verificationRouter);
  app.use('/api/rag', ragRouter);
  app.use('/api/ml', mlRouter);
  app.use('/api/domains', domainsRouter);
  app.use('/api/workspace', workspaceRouter);
  app.use('/api/paper-studio', paperStudioRouter);
  app.use('/api/learning-engine', learningEngineRouter);
  app.use('/api/agent-orchestrator', agentOrchestratorRouter);
  app.use('/api', apiRouter);

  // Return structured JSON for API 404s instead of falling through to SPA HTML
  app.use('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Global Express error handler (handles malformed JSON, payload-too-large, unhandled errors)
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const statusCandidate =
      typeof err === 'object' && err !== null && 'status' in err
        ? Number((err as { status?: unknown }).status)
        : typeof err === 'object' && err !== null && 'statusCode' in err
          ? Number((err as { statusCode?: unknown }).statusCode)
          : 500;
    const status =
      Number.isInteger(statusCandidate) && statusCandidate >= 400 && statusCandidate < 600
        ? statusCandidate
        : 500;
    const message =
      status === 413
        ? 'Request payload is too large.'
        : status === 400 && err instanceof SyntaxError
          ? 'Malformed JSON request body.'
          : err instanceof Error && status < 500
            ? err.message
            : 'An unexpected server error occurred.';

    const classified = classifyApiError(err, status);

    console.error('[server] Unhandled request error:', {
      requestId: classified.requestId,
      method: req.method,
      path: req.path,
      status: classified.status,
      category: classified.category,
      code: classified.code,
    });

    if (res.headersSent) return;
    res.status(classified.status).json({
      error: classified.error,
      code: classified.code,
      category: classified.category,
      retryable: classified.retryable,
      requestId: classified.requestId,
    });
  });

  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      '/assets',
      express.static(path.join(distDir, 'assets'), {
        maxAge: '1y',
        immutable: true,
        fallthrough: false,
      })
    );
    app.use(
      express.static(distDir, {
        maxAge: '1d',
        setHeaders: (res, filePath) => {
          const base = path.basename(filePath);
          if (base === 'index.html' || base === 'sw.js' || base === 'manifest.webmanifest' || base === 'offline.html') {
            res.setHeader('Cache-Control', 'no-cache, must-revalidate');
          }
        },
      })
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Non-secret startup configuration verification
  logStartupConfigSummary();

  // Non-blocking startup recovery of interrupted background jobs & agent tasks
  void recoverInterruptedJobs();
  void recoverInterruptedAgentTasks();

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`NAROKA MIND server running on http://0.0.0.0:${PORT}`);
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[server] Received ${signal}, shutting down gracefully...`);
    server.close(async () => {
      try {
        await flushTelemetryBuffer();
        await closeDatabase();
        console.log('[server] Database pool closed cleanly.');
      } catch (err) {
        console.error('[server] Error during graceful shutdown:', err);
      } finally {
        process.exit(0);
      }
    });
    setTimeout(() => {
      console.error('[server] Forced shutdown after timeout.');
      process.exit(1);
    }, 10_000).unref();
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
