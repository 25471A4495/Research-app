import { AsyncLocalStorage } from 'async_hooks';
import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import { desc, gte } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { telemetryEvents } from '../../db/schema.ts';

export interface RequestTraceContext {
  requestId: string;
  userId?: number;
  startTime: number;
}

export const requestTrace = new AsyncLocalStorage<RequestTraceContext>();

export type TelemetryCategory = 'api' | 'db' | 'llm' | 'retrieval' | 'pdf' | 'cache';
export type TelemetryStatus = 'ok' | 'error' | 'fallback' | 'cancelled';

export interface TelemetryEntry {
  requestId: string;
  userId?: number | null;
  category: TelemetryCategory;
  operation: string;
  model?: string | null;
  latencyMs: number;
  ttftMs?: number | null;
  retrievalMs?: number | null;
  dbMs?: number | null;
  inputTokensEst?: number | null;
  outputTokensEst?: number | null;
  costUsdMicros: number;
  cacheHit: boolean;
  status: TelemetryStatus;
  errorMessage?: string | null;
  createdAt: number;
}

const MAX_RING_SIZE = 2000;
const FLUSH_INTERVAL_MS = 5000;
const FLUSH_BATCH_SIZE = 25;

const ringBuffer: TelemetryEntry[] = [];
const pendingDbWrites: TelemetryEntry[] = [];
let flushTimer: NodeJS.Timeout | null = null;
let flushing = false;

function scheduleFlush(): void {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushTelemetryBuffer();
  }, FLUSH_INTERVAL_MS);
  if (typeof flushTimer.unref === 'function') {
    flushTimer.unref();
  }
}

export async function flushTelemetryBuffer(): Promise<void> {
  if (flushing || pendingDbWrites.length === 0) return;
  flushing = true;
  const batch = pendingDbWrites.splice(0, 50);
  try {
    await db.insert(telemetryEvents).values(
      batch.map((e) => ({
        requestId: e.requestId.slice(0, 64),
        userId: e.userId ?? null,
        category: e.category,
        operation: e.operation.slice(0, 120),
        model: e.model ? e.model.slice(0, 64) : null,
        latencyMs: Math.max(0, Math.round(e.latencyMs)),
        ttftMs: e.ttftMs != null ? Math.max(0, Math.round(e.ttftMs)) : null,
        retrievalMs: e.retrievalMs != null ? Math.max(0, Math.round(e.retrievalMs)) : null,
        dbMs: e.dbMs != null ? Math.max(0, Math.round(e.dbMs)) : null,
        inputTokensEst: e.inputTokensEst ?? null,
        outputTokensEst: e.outputTokensEst ?? null,
        costUsdMicros: Math.max(0, Math.round(e.costUsdMicros)),
        cacheHit: e.cacheHit,
        status: e.status,
        errorMessage: e.errorMessage ? e.errorMessage.slice(0, 400) : null,
        createdAt: new Date(e.createdAt),
      }))
    );
  } catch (err) {
    const pgCode =
      (err as { code?: string; cause?: { code?: string } })?.code ??
      (err as { cause?: { code?: string } })?.cause?.code;
    if (pgCode === '23503') {
      try {
        await db.insert(telemetryEvents).values(
          batch.map((e) => ({
            requestId: e.requestId.slice(0, 64),
            userId: null,
            category: e.category,
            operation: e.operation.slice(0, 120),
            model: e.model ? e.model.slice(0, 64) : null,
            latencyMs: Math.max(0, Math.round(e.latencyMs)),
            ttftMs: e.ttftMs != null ? Math.max(0, Math.round(e.ttftMs)) : null,
            retrievalMs: e.retrievalMs != null ? Math.max(0, Math.round(e.retrievalMs)) : null,
            dbMs: e.dbMs != null ? Math.max(0, Math.round(e.dbMs)) : null,
            inputTokensEst: e.inputTokensEst ?? null,
            outputTokensEst: e.outputTokensEst ?? null,
            costUsdMicros: Math.max(0, Math.round(e.costUsdMicros)),
            cacheHit: e.cacheHit,
            status: e.status,
            errorMessage: e.errorMessage ? e.errorMessage.slice(0, 400) : null,
            createdAt: new Date(e.createdAt),
          }))
        );
      } catch {
        // Non-fatal fallback
      }
    } else {
      // Non-fatal: never crash request handling because telemetry write failed
      console.error('Telemetry flush failed:', err instanceof Error ? err.message : String(err));
    }
  } finally {
    flushing = false;
    if (pendingDbWrites.length >= FLUSH_BATCH_SIZE) {
      scheduleFlush();
    }
  }
}

export function recordTelemetry(
  partial: Omit<TelemetryEntry, 'requestId' | 'createdAt' | 'costUsdMicros' | 'cacheHit' | 'status'> & {
    requestId?: string;
    costUsdMicros?: number;
    cacheHit?: boolean;
    status?: TelemetryStatus;
  }
): void {
  const ctx = requestTrace.getStore();
  const entry: TelemetryEntry = {
    requestId: partial.requestId ?? ctx?.requestId ?? 'bg',
    userId: partial.userId ?? ctx?.userId ?? null,
    category: partial.category,
    operation: partial.operation,
    model: partial.model ?? null,
    latencyMs: Math.max(0, Math.round(partial.latencyMs)),
    ttftMs: partial.ttftMs != null ? Math.round(partial.ttftMs) : null,
    retrievalMs: partial.retrievalMs != null ? Math.round(partial.retrievalMs) : null,
    dbMs: partial.dbMs != null ? Math.round(partial.dbMs) : null,
    inputTokensEst: partial.inputTokensEst ?? null,
    outputTokensEst: partial.outputTokensEst ?? null,
    costUsdMicros: partial.costUsdMicros ?? 0,
    cacheHit: partial.cacheHit ?? false,
    status: partial.status ?? 'ok',
    errorMessage: partial.errorMessage ?? null,
    createdAt: Date.now(),
  };

  ringBuffer.push(entry);
  if (ringBuffer.length > MAX_RING_SIZE) {
    ringBuffer.shift();
  }

  pendingDbWrites.push(entry);
  if (pendingDbWrites.length >= FLUSH_BATCH_SIZE) {
    void flushTelemetryBuffer();
  } else {
    scheduleFlush();
  }

  // Structured JSON log for slow or failing operations (>1500ms API, >4000ms LLM, or any error)
  const isSlow =
    (entry.category === 'api' && entry.latencyMs > 1500) ||
    (entry.category === 'retrieval' && entry.latencyMs > 800) ||
    (entry.category === 'db' && entry.latencyMs > 300) ||
    entry.status === 'error' ||
    entry.status === 'fallback';
  if (isSlow) {
    console.log(
      JSON.stringify({
        ts: new Date(entry.createdAt).toISOString(),
        level: entry.status === 'error' ? 'error' : 'warn',
        event: 'perf_trace',
        requestId: entry.requestId,
        category: entry.category,
        operation: entry.operation,
        model: entry.model,
        latencyMs: entry.latencyMs,
        ttftMs: entry.ttftMs,
        status: entry.status,
      })
    );
  }
}

export function attachRequestContext(req: Request, res: Response, next: NextFunction): void {
  const incomingId = req.headers['x-request-id'];
  const requestId =
    typeof incomingId === 'string' && /^[a-zA-Z0-9_-]{6,64}$/.test(incomingId)
      ? incomingId
      : crypto.randomUUID().replace(/-/g, '').slice(0, 16);

  res.setHeader('X-Request-Id', requestId);
  const startTime = Date.now();

  requestTrace.run({ requestId, startTime }, () => {
    res.on('finish', () => {
      const fullPath = (req.originalUrl || req.path || '').split('?')[0];
      if (fullPath === '/api/health' || !fullPath.startsWith('/api/')) return;
      const elapsed = Date.now() - startTime;
      const ctx = requestTrace.getStore();
      const normalizedPath = fullPath.replace(/\/\d+/g, '/:id');
      recordTelemetry({
        requestId,
        userId: ctx?.userId ?? null,
        category: 'api',
        operation: `${req.method} ${normalizedPath}`,
        latencyMs: elapsed,
        status: res.statusCode >= 500 ? 'error' : 'ok',
        errorMessage: res.statusCode >= 400 ? `HTTP ${res.statusCode}` : null,
      });
    });
    next();
  });
}

export function setTraceUserId(userId: number): void {
  const ctx = requestTrace.getStore();
  if (ctx) {
    ctx.userId = userId;
  }
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export function avg(values: number[]): number {
  if (values.length === 0) return 0;
  return Math.round(values.reduce((s, v) => s + v, 0) / values.length);
}

export interface AggregatedMetrics {
  windowMinutes: number;
  totalEvents: number;
  api: { count: number; avgMs: number; p50Ms: number; p95Ms: number; errorRatePct: number };
  llm: {
    count: number;
    avgMs: number;
    p50Ms: number;
    p95Ms: number;
    avgTtftMs: number;
    errorRatePct: number;
    fallbackRatePct: number;
    estimatedCostUsd: number;
    totalInputTokensEst: number;
    totalOutputTokensEst: number;
  };
  retrieval: { count: number; avgMs: number; p95Ms: number; cacheHitRatePct: number };
  db: { count: number; avgMs: number; p95Ms: number };
  modelBreakdown: Array<{
    model: string;
    calls: number;
    avgMs: number;
    errorCount: number;
    costUsd: number;
  }>;
  recentEvents: Array<{
    requestId: string;
    category: string;
    operation: string;
    model: string | null;
    latencyMs: number;
    ttftMs: number | null;
    cacheHit: boolean;
    status: string;
    createdAt: string;
  }>;
  latencySeries: Array<{
    label: string;
    apiMs: number;
    llmMs: number;
    retrievalMs: number;
  }>;
}

export async function getAggregatedMetrics(
  windowMinutes = 60,
  scopeUserId?: number
): Promise<AggregatedMetrics> {
  const cutoffMs = Date.now() - windowMinutes * 60 * 1000;
  let rows = ringBuffer.filter(
    (e) => e.createdAt >= cutoffMs && (scopeUserId === undefined || e.userId === scopeUserId)
  );

  // Merge DB rows if in-memory buffer is sparse (e.g., right after server restart)
  if (rows.length < 10) {
    try {
      const { and: andOp, eq: eqOp } = await import('drizzle-orm');
      const cond =
        scopeUserId !== undefined
          ? andOp(gte(telemetryEvents.createdAt, new Date(cutoffMs)), eqOp(telemetryEvents.userId, scopeUserId))
          : gte(telemetryEvents.createdAt, new Date(cutoffMs));
      const dbRows = await db
        .select()
        .from(telemetryEvents)
        .where(cond)
        .orderBy(desc(telemetryEvents.createdAt))
        .limit(500);
      if (dbRows.length > rows.length) {
        rows = dbRows.map((r) => ({
          requestId: r.requestId,
          userId: r.userId,
          category: r.category as TelemetryCategory,
          operation: r.operation,
          model: r.model,
          latencyMs: r.latencyMs,
          ttftMs: r.ttftMs,
          retrievalMs: r.retrievalMs,
          dbMs: r.dbMs,
          inputTokensEst: r.inputTokensEst,
          outputTokensEst: r.outputTokensEst,
          costUsdMicros: r.costUsdMicros,
          cacheHit: r.cacheHit,
          status: r.status as TelemetryStatus,
          errorMessage: r.errorMessage,
          createdAt: r.createdAt.getTime(),
        }));
      }
    } catch {
      // Fallback cleanly to in-memory buffer
    }
  }

  const apiRows = rows.filter((r) => r.category === 'api');
  const llmRows = rows.filter((r) => r.category === 'llm');
  const retRows = rows.filter((r) => r.category === 'retrieval');
  const dbRows = rows.filter((r) => r.category === 'db');

  const apiLat = apiRows.map((r) => r.latencyMs);
  const llmLat = llmRows.map((r) => r.latencyMs);
  const ttftVals = llmRows.map((r) => r.ttftMs).filter((v): v is number => typeof v === 'number');
  const retLat = retRows.map((r) => r.latencyMs);
  const dbLat = dbRows.map((r) => r.latencyMs);

  const modelMap = new Map<
    string,
    { calls: number; totalMs: number; errorCount: number; costMicros: number }
  >();
  for (const r of llmRows) {
    const key = r.model || 'unknown';
    const cur = modelMap.get(key) ?? { calls: 0, totalMs: 0, errorCount: 0, costMicros: 0 };
    cur.calls += 1;
    cur.totalMs += r.latencyMs;
    if (r.status === 'error') cur.errorCount += 1;
    cur.costMicros += r.costUsdMicros;
    modelMap.set(key, cur);
  }

  // Build 12 time buckets for latency trend chart
  const bucketCount = 12;
  const bucketSize = (windowMinutes * 60 * 1000) / bucketCount;
  const startCutoff = Date.now() - windowMinutes * 60 * 1000;
  const latencySeries = Array.from({ length: bucketCount }, (_, i) => {
    const bStart = startCutoff + i * bucketSize;
    const bEnd = bStart + bucketSize;
    const inBucket = rows.filter((r) => r.createdAt >= bStart && r.createdAt < bEnd);
    const labelDate = new Date(bStart);
    const label = `${String(labelDate.getHours()).padStart(2, '0')}:${String(labelDate.getMinutes()).padStart(2, '0')}`;
    return {
      label,
      apiMs: avg(inBucket.filter((r) => r.category === 'api').map((r) => r.latencyMs)),
      llmMs: avg(inBucket.filter((r) => r.category === 'llm').map((r) => r.latencyMs)),
      retrievalMs: avg(inBucket.filter((r) => r.category === 'retrieval').map((r) => r.latencyMs)),
    };
  });

  const pct = (part: number, total: number) =>
    total === 0 ? 0 : Math.round((part / total) * 1000) / 10;

  return {
    windowMinutes,
    totalEvents: rows.length,
    api: {
      count: apiRows.length,
      avgMs: avg(apiLat),
      p50Ms: percentile(apiLat, 50),
      p95Ms: percentile(apiLat, 95),
      errorRatePct: pct(apiRows.filter((r) => r.status === 'error').length, apiRows.length),
    },
    llm: {
      count: llmRows.length,
      avgMs: avg(llmLat),
      p50Ms: percentile(llmLat, 50),
      p95Ms: percentile(llmLat, 95),
      avgTtftMs: avg(ttftVals),
      errorRatePct: pct(llmRows.filter((r) => r.status === 'error').length, llmRows.length),
      fallbackRatePct: pct(llmRows.filter((r) => r.status === 'fallback').length, llmRows.length),
      estimatedCostUsd:
        Math.round(llmRows.reduce((s, r) => s + r.costUsdMicros, 0) / 100) / 10000,
      totalInputTokensEst: llmRows.reduce((s, r) => s + (r.inputTokensEst ?? 0), 0),
      totalOutputTokensEst: llmRows.reduce((s, r) => s + (r.outputTokensEst ?? 0), 0),
    },
    retrieval: {
      count: retRows.length,
      avgMs: avg(retLat),
      p95Ms: percentile(retLat, 95),
      cacheHitRatePct: pct(retRows.filter((r) => r.cacheHit).length, retRows.length),
    },
    db: {
      count: dbRows.length,
      avgMs: avg(dbLat),
      p95Ms: percentile(dbLat, 95),
    },
    modelBreakdown: Array.from(modelMap.entries()).map(([model, v]) => ({
      model,
      calls: v.calls,
      avgMs: v.calls > 0 ? Math.round(v.totalMs / v.calls) : 0,
      errorCount: v.errorCount,
      costUsd: Math.round(v.costMicros / 100) / 10000,
    })),
    recentEvents: [...rows]
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 35)
      .map((r) => ({
        requestId: r.requestId,
        category: r.category,
        operation: r.operation,
        model: r.model ?? null,
        latencyMs: r.latencyMs,
        ttftMs: r.ttftMs ?? null,
        cacheHit: r.cacheHit,
        status: r.status,
        createdAt: new Date(r.createdAt).toISOString(),
      })),
    latencySeries,
  };
}
