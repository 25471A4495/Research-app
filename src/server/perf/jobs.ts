import crypto from 'crypto';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db, extractPgErrorDetails, formatPgErrorSummary } from '../../db/index.ts';
import { backgroundJobs } from '../../db/schema.ts';
import { isRetryableError } from './resilience.ts';

export type BackgroundJobType =
  | 'document_process'
  | 'compare'
  | 'gap_analysis'
  | 'evolution';

export interface JobContext {
  jobId: number;
  jobUid: string;
  userId: number;
  signal: AbortSignal;
  updateProgress: (progress: number, stage: string) => Promise<void>;
}

type JobHandler = (
  payload: Record<string, unknown>,
  ctx: JobContext
) => Promise<Record<string, unknown>>;

const MAX_CONCURRENCY = 2;
const handlers = new Map<BackgroundJobType, JobHandler>();
const queue: Array<{
  jobId: number;
  jobUid: string;
  userId: number;
  jobType: BackgroundJobType;
  payload: Record<string, unknown>;
}> = [];
const activeControllers = new Map<string, AbortController>();
let runningCount = 0;

export function registerJobHandler(jobType: BackgroundJobType, handler: JobHandler): void {
  handlers.set(jobType, handler);
}

export async function recoverInterruptedJobs(): Promise<void> {
  try {
    const stale = await db
      .select({ id: backgroundJobs.id })
      .from(backgroundJobs)
      .where(inArray(backgroundJobs.status, ['running', 'queued']));

    if (stale.length > 0) {
      await db
        .update(backgroundJobs)
        .set({
          status: 'failed',
          stage: 'interrupted',
          errorMessage: 'Server restarted before this job completed. You can retry safely.',
          updatedAt: new Date(),
        })
        .where(inArray(backgroundJobs.status, ['running', 'queued']));
    }
  } catch (err) {
    console.error('Job recovery check skipped:', err instanceof Error ? err.message : String(err));
  }
}

export async function enqueueBackgroundJob(params: {
  userId: number;
  jobType: BackgroundJobType;
  documentId?: number | null;
  payload?: Record<string, unknown>;
  maxAttempts?: number;
}) {
  const jobUid = `job_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
  const [created] = await db
    .insert(backgroundJobs)
    .values({
      jobUid,
      userId: params.userId,
      jobType: params.jobType,
      documentId: params.documentId ?? null,
      status: 'queued',
      progress: 0,
      stage: 'queued',
      attempts: 0,
      maxAttempts: params.maxAttempts ?? 2,
      payload: params.payload ?? {},
      result: null,
    })
    .returning();

  queue.push({
    jobId: created.id,
    jobUid: created.jobUid,
    userId: created.userId,
    jobType: params.jobType,
    payload: params.payload ?? {},
  });
  drainQueue();
  return created;
}

function drainQueue(): void {
  while (runningCount < MAX_CONCURRENCY && queue.length > 0) {
    const item = queue.shift();
    if (!item) break;
    runningCount += 1;
    void executeJob(item).finally(() => {
      runningCount = Math.max(0, runningCount - 1);
      drainQueue();
    });
  }
}

async function executeJob(item: {
  jobId: number;
  jobUid: string;
  userId: number;
  jobType: BackgroundJobType;
  payload: Record<string, unknown>;
}): Promise<void> {
  const handler = handlers.get(item.jobType);
  if (!handler) {
    await db
      .update(backgroundJobs)
      .set({
        status: 'failed',
        stage: 'configuration_error',
        errorMessage: `No handler registered for job type "${item.jobType}".`,
        updatedAt: new Date(),
      })
      .where(eq(backgroundJobs.id, item.jobId));
    return;
  }

  const controller = new AbortController();
  activeControllers.set(item.jobUid, controller);

  const [jobRow] = await db
    .select()
    .from(backgroundJobs)
    .where(eq(backgroundJobs.id, item.jobId))
    .limit(1);

  if (!jobRow || jobRow.status === 'cancelled') {
    activeControllers.delete(item.jobUid);
    return;
  }

  const maxAttempts = jobRow.maxAttempts || 2;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (controller.signal.aborted) break;
    try {
      await db
        .update(backgroundJobs)
        .set({
          status: 'running',
          attempts: attempt,
          startedAt: attempt === 1 ? new Date() : jobRow.startedAt ?? new Date(),
          stage: attempt === 1 ? 'starting' : `retrying_attempt_${attempt}`,
          errorMessage: null,
          updatedAt: new Date(),
        })
        .where(eq(backgroundJobs.id, item.jobId));

      const result = await handler(item.payload, {
        jobId: item.jobId,
        jobUid: item.jobUid,
        userId: item.userId,
        signal: controller.signal,
        updateProgress: async (progress: number, stage: string) => {
          if (controller.signal.aborted) {
            const abortErr = new Error('Job cancelled by user.');
            abortErr.name = 'AbortError';
            throw abortErr;
          }
          await db
            .update(backgroundJobs)
            .set({
              progress: Math.max(0, Math.min(100, Math.round(progress))),
              stage,
              updatedAt: new Date(),
            })
            .where(eq(backgroundJobs.id, item.jobId));
        },
      });

      await db
        .update(backgroundJobs)
        .set({
          status: 'completed',
          progress: 100,
          stage: 'completed',
          result,
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(backgroundJobs.id, item.jobId));

      activeControllers.delete(item.jobUid);
      return;
    } catch (err) {
      lastError = err;
      if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        await db
          .update(backgroundJobs)
          .set({
            status: 'cancelled',
            stage: 'cancelled',
            errorMessage: 'Cancelled by user.',
            updatedAt: new Date(),
          })
          .where(eq(backgroundJobs.id, item.jobId));
        activeControllers.delete(item.jobUid);
        return;
      }
      if (attempt < maxAttempts && isRetryableError(err)) {
        const delay = 750 * Math.pow(2, attempt - 1);
        await new Promise((r) => setTimeout(r, delay));
        continue;
      }
      break;
    }
  }

  const pgDetails = extractPgErrorDetails(lastError);
  const msg = pgDetails
    ? formatPgErrorSummary(lastError)
    : lastError instanceof Error
      ? lastError.message
      : String(lastError ?? 'Job failed');
  await db
    .update(backgroundJobs)
    .set({
      status: 'failed',
      stage: 'failed',
      errorMessage: msg.slice(0, 1000),
      updatedAt: new Date(),
    })
    .where(eq(backgroundJobs.id, item.jobId));

  activeControllers.delete(item.jobUid);
}

export async function cancelBackgroundJob(userId: number, jobUid: string): Promise<boolean> {
  const [job] = await db
    .select()
    .from(backgroundJobs)
    .where(and(eq(backgroundJobs.jobUid, jobUid), eq(backgroundJobs.userId, userId)))
    .limit(1);

  if (!job) return false;
  if (job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') {
    return false;
  }

  const controller = activeControllers.get(jobUid);
  if (controller) {
    controller.abort();
  }

  await db
    .update(backgroundJobs)
    .set({
      status: 'cancelled',
      stage: 'cancelled',
      errorMessage: 'Cancelled by user.',
      updatedAt: new Date(),
    })
    .where(eq(backgroundJobs.id, job.id));

  return true;
}

export async function listUserJobs(userId: number, limit = 25) {
  return db
    .select()
    .from(backgroundJobs)
    .where(eq(backgroundJobs.userId, userId))
    .orderBy(desc(backgroundJobs.createdAt))
    .limit(limit);
}

export function getQueueSnapshot() {
  return {
    running: runningCount,
    queued: queue.length,
    maxConcurrency: MAX_CONCURRENCY,
  };
}
