import { Router, type Response } from 'express';
import multer from 'multer';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, getPgErrorCode, mapDbError, pool, withDbRetry } from '../db/index.ts';
import {
  activityLogs,
  analysisResults,
  articleWorkflows,
  backgroundJobs,
  conversations,
  documentChunks,
  documentPages,
  documents,
  evalRuns,
  evidenceVerificationRuns,
  learningProgress,
  messages,
  paperComparisons,
  ragEvidenceRefs,
  researchCollections,
  researchGaps,
  savedInsights,
  understandxAssessments,
  understandxPreferences,
  understandxSessions,
  userProfiles,
  users,
  type QuizAttempt,
} from '../db/schema.ts';
import { invalidateUserSyncCache, requireAuth, type AuthRequest } from '../middleware/auth.ts';
import {
  enqueueDocumentProcessing,
  runComparisonAgent,
  runConceptExplanationAgent,
  runEvolutionProjectionAgent,
  runGapAnalysisAgent,
  runGroundedChatAgent,
  runQuizGeneratorAgent,
  runSectionDeepDiveAgent,
  streamGroundedChatAgent,
} from './agents/orchestrator.ts';
import { dashboardCache, invalidateDocumentCaches, invalidateUserCaches } from './perf/cache.ts';
import {
  getSafeDocumentSelectAsync,
  insertDocumentCompat,
  invalidateDocumentColumnsCache,
  normalizeDocumentRow,
  normalizeDocumentRows,
} from './dbCompat.ts';
import { persistRagEvidenceRefs } from './rag/orchestrator.ts';
import { listProjectsForUser } from './workspace/orchestrator.ts';
import { recordTelemetry, requestTrace } from './perf/telemetry.ts';
import { buildObservatoryGraph } from './observatory.ts';
import { formatGeminiError } from './gemini.ts';
import {
  assertUserScopedObjectKey,
  createResumableUploadSession,
  deletePdfFromGcs,
  downloadPdfFromGcs,
  downloadPdfRangeFromGcs,
  getGcsConfig,
  getGcsFileMetadata,
  getPublicGcsHealth,
  getSignedDownloadUrl,
  isGcsConfigured,
} from './gcs.ts';
import {
  computeSha256,
  deleteDocumentStorage,
  isValidPdfBuffer,
  openDocumentStream,
  saveUploadedPdf,
  verifyDocumentStorage,
} from './storage.ts';

export const apiRouter = Router();

// Lightweight in-memory per-user AI rate limiter (30 AI calls / 5 min)
const rateBuckets = new Map<string, number[]>();
function checkAiRateLimit(userId: number, res: Response): boolean {
  const key = `u_${userId}`;
  const now = Date.now();
  const windowMs = 5 * 60 * 1000;
  const maxRequests = 35;
  const recent = (rateBuckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= maxRequests) {
    res.status(429).json({
      error: 'Too many AI requests in a short period. Please wait a minute and try again.',
    });
    return false;
  }
  recent.push(now);
  rateBuckets.set(key, recent);
  return true;
}

const gcsStartupCfg = getGcsConfig();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: gcsStartupCfg.maxUploadFileBytes, // configurable, default 100 MB per file
    files: 8,
  },
  fileFilter: (_req, file, cb) => {
    const normalizedMime = (file.mimetype || '').toLowerCase().trim();
    const isPdfMime =
      normalizedMime === 'application/pdf' ||
      normalizedMime === 'application/x-pdf' ||
      normalizedMime === 'application/octet-stream' ||
      normalizedMime === '';
    const isPdfExt = file.originalname.toLowerCase().endsWith('.pdf');
    // Authentic %PDF- magic bytes are still strictly verified in the upload handler before saving.
    if (isPdfMime && isPdfExt) {
      cb(null, true);
    } else {
      cb(new Error('Only valid PDF files (.pdf) are supported.'));
    }
  },
});

function classifyUploadError(error: unknown): {
  status: number;
  message: string;
  code: string;
  retryable: boolean;
} {
  const errCode = (error as { code?: unknown })?.code;
  const rawMsg = error instanceof Error ? error.message : String(error ?? '');
  const lower = rawMsg.toLowerCase();

  if (
    lower.includes('google cloud storage is required') ||
    lower.includes('gcs_bucket_name is not configured')
  ) {
    return {
      status: 503,
      code: 'STORAGE_NOT_CONFIGURED',
      retryable: false,
      message:
        'Cloud storage is required in this environment, but GCS_BUCKET_NAME or valid credentials are not configured.',
    };
  }
  if (
    errCode === 403 ||
    lower.includes('permission') ||
    lower.includes('could not load the default credentials') ||
    lower.includes('invalid_grant')
  ) {
    return {
      status: 503,
      code: 'STORAGE_PERMISSION_DENIED',
      retryable: false,
      message:
        'Storage credentials or bucket permissions denied saving this PDF. Check server storage configuration.',
    };
  }
  if (errCode === 'ENOSPC') {
    return {
      status: 507,
      code: 'STORAGE_FULL',
      retryable: false,
      message: 'Server storage is temporarily full. Configure Google Cloud Storage or free space.',
    };
  }
  if (errCode === 'EACCES' || errCode === 'EROFS') {
    return {
      status: 503,
      code: 'STORAGE_READ_ONLY',
      retryable: false,
      message: 'Server local storage path is not writable. Configure Google Cloud Storage.',
    };
  }

  const mapped = mapDbError(error, 'Unable to save uploaded PDF files.');
  return {
    status: mapped.status,
    code: mapped.code ?? 'UPLOAD_FAILED',
    retryable: mapped.retryable,
    message: mapped.message,
  };
}

async function getUserStorageTotals(userId: number) {
  const cfg = getGcsConfig();
  const userDocs = await db
    .select({
      fileSizeBytes: documents.fileSizeBytes,
      storageProvider: documents.storageProvider,
    })
    .from(documents)
    .where(eq(documents.userId, userId));

  let usedBytes = 0;
  let cloudDocuments = 0;
  let localDocuments = 0;
  for (const d of userDocs) {
    usedBytes += Number(d.fileSizeBytes || 0);
    if (d.storageProvider === 'gcs') cloudDocuments += 1;
    else localDocuments += 1;
  }

  const remainingBytes = Math.max(0, cfg.userQuotaBytes - usedBytes);
  const usagePercent =
    cfg.userQuotaBytes > 0
      ? Math.min(100, Math.round((usedBytes / cfg.userQuotaBytes) * 1000) / 10)
      : 0;

  return {
    usedBytes,
    quotaBytes: cfg.userQuotaBytes,
    remainingBytes,
    usagePercent,
    maxUploadFileBytes: cfg.maxUploadFileBytes,
    totalDocuments: userDocs.length,
    cloudDocuments,
    localDocuments,
  };
}

async function logUserActivity(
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
    console.error('Activity log insert failed:', err);
  }
}

function parsePositiveId(raw: string | string[] | undefined): number | null {
  const s = Array.isArray(raw) ? raw[0] : raw;
  if (!s) return null;
  const n = Number(s);
  return Number.isInteger(n) && n > 0 ? n : null;
}

apiRouter.use(requireAuth);

// ==========================================
// PROFILE & ACCOUNT
// ==========================================
apiRouter.get('/me', async (req: AuthRequest, res) => {
  try {
    const user = req.dbUser!;
    const [profile] = await db
      .select()
      .from(userProfiles)
      .where(eq(userProfiles.userId, user.id))
      .limit(1);

    res.json({ user, profile: profile ?? null });
  } catch (error) {
    console.error('GET /me failed:', error);
    const mapped = mapDbError(error, 'Unable to load account profile.');
    res.status(mapped.status).json({ error: mapped.message, retryable: mapped.retryable });
  }
});

const profileUpdateSchema = z.object({
  displayName: z.string().trim().min(1).max(100),
  institution: z.string().trim().max(150).optional().default(''),
  researchField: z.string().trim().max(150).optional().default(''),
  bio: z.string().trim().max(600).optional().default(''),
  preferredLevel: z.enum(['beginner', 'intermediate', 'advanced']).optional().default('intermediate'),
  themePreference: z.enum(['light', 'dark', 'system']).optional().default('dark'),
});

apiRouter.put('/profile', async (req: AuthRequest, res) => {
  try {
    const parsed = profileUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid profile details.', details: parsed.error.flatten() });
      return;
    }

    const userId = req.dbUser!.id;
    const now = new Date();
    const updated = await db.transaction(async (tx) => {
      const [profileRow] = await tx
        .insert(userProfiles)
        .values({
          userId,
          ...parsed.data,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: userProfiles.userId,
          set: {
            ...parsed.data,
            updatedAt: now,
          },
        })
        .returning();

      await tx
        .update(users)
        .set({ name: parsed.data.displayName, updatedAt: now })
        .where(eq(users.id, userId));

      return profileRow;
    });

    invalidateUserSyncCache(req.dbUser!.uid);
    res.json({ profile: updated });
  } catch (error) {
    console.error('PUT /profile failed:', error);
    const mapped = mapDbError(error, 'Failed to update profile.');
    res.status(mapped.status).json({ error: mapped.message, retryable: mapped.retryable });
  }
});

apiRouter.get('/export', async (req: AuthRequest, res) => {
  try {
    const userId = req.dbUser!.id;
    const { select: safeDocSelect } = await getSafeDocumentSelectAsync();
    const [rawDocs, analyses, comparisons, gaps, insights, collections, learning] = await Promise.all([
      db.select(safeDocSelect).from(documents).where(eq(documents.userId, userId)),
      db.select().from(analysisResults).where(eq(analysisResults.userId, userId)),
      db.select().from(paperComparisons).where(eq(paperComparisons.userId, userId)),
      db.select().from(researchGaps).where(eq(researchGaps.userId, userId)),
      db.select().from(savedInsights).where(eq(savedInsights.userId, userId)),
      db.select().from(researchCollections).where(eq(researchCollections.userId, userId)),
      db.select().from(learningProgress).where(eq(learningProgress.userId, userId)),
    ]);
    const docs = normalizeDocumentRows(rawDocs);

    res.json({
      exportedAt: new Date().toISOString(),
      platform: 'NAROKA MIND',
      documents: docs.map(({ storedFilename: _hidden, ...rest }) => rest),
      analyses,
      comparisons,
      gaps,
      insights,
      collections,
      learningProgress: learning,
    });
  } catch (error) {
    console.error('GET /export failed:', error);
    res.status(500).json({ error: 'Failed to export research library.' });
  }
});

apiRouter.delete('/account-data', async (req: AuthRequest, res) => {
  try {
    const userId = req.dbUser!.id;
    const userDocs = await db
      .select({
        userId: documents.userId,
        storedFilename: documents.storedFilename,
        storageProvider: documents.storageProvider,
        storageBucket: documents.storageBucket,
        storageObjectKey: documents.storageObjectKey,
      })
      .from(documents)
      .where(eq(documents.userId, userId));

    await db.transaction(async (tx) => {
      await tx.delete(evidenceVerificationRuns).where(eq(evidenceVerificationRuns.userId, userId));
      await tx.delete(articleWorkflows).where(eq(articleWorkflows.userId, userId));
      await tx.delete(understandxAssessments).where(eq(understandxAssessments.userId, userId));
      await tx.delete(understandxSessions).where(eq(understandxSessions.userId, userId));
      await tx.delete(understandxPreferences).where(eq(understandxPreferences.userId, userId));
      await tx.delete(learningProgress).where(eq(learningProgress.userId, userId));
      await tx.delete(backgroundJobs).where(eq(backgroundJobs.userId, userId));
      await tx.delete(evalRuns).where(eq(evalRuns.userId, userId));
      await tx.delete(documents).where(eq(documents.userId, userId));
      await tx.delete(conversations).where(eq(conversations.userId, userId));
      await tx.delete(paperComparisons).where(eq(paperComparisons.userId, userId));
      await tx.delete(researchGaps).where(eq(researchGaps.userId, userId));
      await tx.delete(savedInsights).where(eq(savedInsights.userId, userId));
      await tx.delete(researchCollections).where(eq(researchCollections.userId, userId));
      await tx.delete(activityLogs).where(eq(activityLogs.userId, userId));
      await tx.insert(activityLogs).values({
        userId,
        actionType: 'data_cleared',
        description: 'Cleared all saved research documents and history',
      });
    });

    // Only remove stored files after the DB transaction commits
    for (const d of userDocs) {
      await deleteDocumentStorage(d);
    }

    invalidateUserCaches(userId);
    res.json({ ok: true });
  } catch (error) {
    console.error('DELETE /account-data failed:', error);
    const mapped = mapDbError(error, 'Failed to delete account data.');
    res.status(mapped.status).json({ error: mapped.message, retryable: mapped.retryable });
  }
});

// ==========================================
// DASHBOARD
// ==========================================
const DASHBOARD_TRANSIENT_PG_CODES = new Set([
  '57P01',
  '57P02',
  '57P03',
  '53300',
  '08000',
  '08003',
  '08006',
  '57014',
  'ECONNRESET',
  'ETIMEDOUT',
  'ECONNREFUSED',
]);

async function runDashboardStage<T>(stage: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const code = getPgErrorCode(err);
    const msg = err instanceof Error ? err.message.toLowerCase() : '';
    const isTransient =
      (code !== null && DASHBOARD_TRANSIENT_PG_CODES.has(code)) ||
      msg.includes('connection terminated') ||
      msg.includes('econnreset') ||
      msg.includes('timeout');

    if (!isTransient) {
      throw Object.assign(err instanceof Error ? err : new Error(String(err)), { _stage: stage });
    }

    await new Promise((resolve) => setTimeout(resolve, 150));
    try {
      return await fn();
    } catch (retryErr) {
      throw Object.assign(retryErr instanceof Error ? retryErr : new Error(String(retryErr)), {
        _stage: stage,
      });
    }
  }
}

const DASHBOARD_SCHEMA_TABLES = [
  'documents',
  'research_collections',
  'research_gaps',
  'paper_comparisons',
  'saved_insights',
  'learning_progress',
  'activity_logs',
] as const;

let dashboardColsCache: { cols: Set<string>; ts: number; loggedMissingKey: string } | null = null;
const DASHBOARD_COLS_TTL_MS = 5 * 60 * 1000;

export async function getAvailableDashboardColumns(forceRefresh = false): Promise<Set<string>> {
  if (!forceRefresh && dashboardColsCache && Date.now() - dashboardColsCache.ts < DASHBOARD_COLS_TTL_MS) {
    return dashboardColsCache.cols;
  }
  const colsRes = await pool.query<{ table_name: string; column_name: string }>(
    `SELECT table_name, column_name
     FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = ANY($1)`,
    [DASHBOARD_SCHEMA_TABLES]
  );
  const cols = new Set(colsRes.rows.map((r) => `${r.table_name}.${r.column_name}`));
  dashboardColsCache = { cols, ts: Date.now(), loggedMissingKey: dashboardColsCache?.loggedMissingKey ?? '' };
  return cols;
}

export async function loadDashboardPayload(
  userId: number,
  userEmail: string,
  availableCols?: Set<string>
) {
  const USER_INSIGHT_CATEGORIES = [
    'insight',
    'note',
    'simplification',
    'comparison',
    'gap',
    'literature_reference',
  ] as const;
  const cols = availableCols ?? (await getAvailableDashboardColumns());
  const hasCol = (table: string, column: string) => cols.has(`${table}.${column}`);

  const trackedOptional: ReadonlyArray<readonly [string, string]> = [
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
  const missing = trackedOptional
    .filter(([t, c]) => !hasCol(t, c))
    .map(([t, c]) => `${t}.${c}`);
  if (missing.length > 0) {
    const missingKey = missing.join(',');
    if (!dashboardColsCache || dashboardColsCache.loggedMissingKey !== missingKey) {
      if (dashboardColsCache) dashboardColsCache.loggedMissingKey = missingKey;
      console.warn('[dashboard] Active database missing schema columns (using safe compatibility projection):', missing);
    }
  }

  const docSelect = {
    id: documents.id,
    userId: documents.userId,
    title: documents.title,
    originalFilename: documents.originalFilename,
    status: documents.status,
    createdAt: documents.createdAt,
    ...(hasCol('documents', 'collection_id') ? { collectionId: documents.collectionId } : {}),
    ...(hasCol('documents', 'file_size_bytes') ? { fileSizeBytes: documents.fileSizeBytes } : {}),
    ...(hasCol('documents', 'page_count') ? { pageCount: documents.pageCount } : {}),
    ...(hasCol('documents', 'extraction_method') ? { extractionMethod: documents.extractionMethod } : {}),
    ...(hasCol('documents', 'publication_year') ? { publicationYear: documents.publicationYear } : {}),
    ...(hasCol('documents', 'authors') ? { authors: documents.authors } : {}),
    ...(hasCol('documents', 'topics') ? { topics: documents.topics } : {}),
    ...(hasCol('documents', 'review_status') ? { reviewStatus: documents.reviewStatus } : {}),
    ...(hasCol('documents', 'primary_discipline') ? { primaryDiscipline: documents.primaryDiscipline } : {}),
    ...(hasCol('documents', 'updated_at') ? { updatedAt: documents.updatedAt } : {}),
  };

  const insightSelect = {
    id: savedInsights.id,
    userId: savedInsights.userId,
    title: savedInsights.title,
    content: savedInsights.content,
    createdAt: savedInsights.createdAt,
    ...(hasCol('saved_insights', 'document_id') ? { documentId: savedInsights.documentId } : {}),
    ...(hasCol('saved_insights', 'category') ? { category: savedInsights.category } : {}),
    ...(hasCol('saved_insights', 'source_ref') ? { sourceRef: savedInsights.sourceRef } : {}),
  };

  const activitySelect = {
    id: activityLogs.id,
    userId: activityLogs.userId,
    actionType: activityLogs.actionType,
    description: activityLogs.description,
    createdAt: activityLogs.createdAt,
    ...(hasCol('activity_logs', 'document_id') ? { documentId: activityLogs.documentId } : {}),
  };

  const hasGapUser = hasCol('research_gaps', 'user_id');
  const hasGapStatus = hasGapUser && hasCol('research_gaps', 'verification_status');
  const hasCompUser = hasCol('paper_comparisons', 'user_id');
  const hasInsightsUserCat = hasCol('saved_insights', 'user_id') && hasCol('saved_insights', 'category');
  const hasMastery = hasCol('learning_progress', 'user_id') && hasCol('learning_progress', 'mastery_percent');

  const hasCollectionsUser = hasCol('research_collections', 'user_id');

  const aggSelect = sql`
    SELECT
      ${hasGapUser ? sql`(SELECT count(*)::int FROM research_gaps WHERE user_id = ${userId})` : sql`0::int`} AS research_gaps,
      ${hasGapStatus ? sql`(SELECT count(*)::int FROM research_gaps WHERE user_id = ${userId} AND verification_status = 'verified')` : sql`0::int`} AS verified_gaps,
      ${hasCompUser ? sql`(SELECT count(*)::int FROM paper_comparisons WHERE user_id = ${userId})` : sql`0::int`} AS comparisons,
      ${hasCollectionsUser ? sql`(SELECT count(*)::int FROM research_collections WHERE user_id = ${userId})` : sql`0::int`} AS collections,
      ${hasInsightsUserCat ? sql`(SELECT count(*)::int FROM saved_insights WHERE user_id = ${userId} AND category IN ('insight', 'note', 'simplification', 'comparison', 'gap', 'literature_reference'))` : sql`0::int`} AS saved_insights,
      ${hasMastery ? sql`(SELECT coalesce(round(avg(greatest(0, least(100, mastery_percent)))), 0)::int FROM learning_progress WHERE user_id = ${userId})` : sql`0::int`} AS avg_mastery
  `;

  // Single parallel batch with lean schema-safe projections and one consolidated SQL aggregate query
  const [rawDocs, aggRes, rawInsights, rawActivities, projects] = await Promise.all([
    runDashboardStage('documents', () =>
      db
        .select(docSelect)
        .from(documents)
        .where(eq(documents.userId, userId))
        .orderBy(desc(documents.createdAt))
    ),
    runDashboardStage('aggregates', () => db.execute(aggSelect)),
    runDashboardStage('saved_insights', () =>
      hasInsightsUserCat
        ? db
            .select(insightSelect)
            .from(savedInsights)
            .where(
              and(
                eq(savedInsights.userId, userId),
                inArray(savedInsights.category, [...USER_INSIGHT_CATEGORIES])
              )
            )
            .orderBy(desc(savedInsights.createdAt))
            .limit(5)
        : Promise.resolve([])
    ),
    runDashboardStage('activity_logs', () =>
      db
        .select(activitySelect)
        .from(activityLogs)
        .where(eq(activityLogs.userId, userId))
        .orderBy(desc(activityLogs.createdAt))
        .limit(12)
    ),
    runDashboardStage('workspace_projects', () =>
      hasInsightsUserCat && hasCol('saved_insights', 'content')
        ? listProjectsForUser(userId, userEmail)
        : Promise.resolve([])
    ),
  ]);

  const docs = rawDocs as Array<Record<string, unknown>>;
  const aggRow =
    ((aggRes as unknown as { rows?: Array<Record<string, unknown>> }).rows?.[0]) ?? {};

  const topicCounts = new Map<string, number>();
  const yearCounts = new Map<number, number>();
  let completedCount = 0;
  let pendingCount = 0;
  let failedCount = 0;

  for (const d of docs) {
    if (d.status === 'completed') completedCount++;
    else if (d.status === 'failed') failedCount++;
    else pendingCount++;

    const safeTopics = Array.isArray(d.topics) ? d.topics : [];
    for (const topic of safeTopics) {
      if (typeof topic !== 'string') continue;
      const clean = topic.trim();
      if (clean) topicCounts.set(clean, (topicCounts.get(clean) ?? 0) + 1);
    }
    if (
      typeof d.publicationYear === 'number' &&
      Number.isFinite(d.publicationYear) &&
      d.publicationYear >= 1950 &&
      d.publicationYear <= 2035
    ) {
      yearCounts.set(d.publicationYear, (yearCounts.get(d.publicationYear) ?? 0) + 1);
    }
  }

  const topTopics = Array.from(topicCounts.entries())
    .map(([topic, count]) => ({ topic, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);

  const publicationsByYear = Array.from(yearCounts.entries())
    .map(([year, count]) => ({ year, count }))
    .sort((a, b) => a.year - b.year);

  const activeProjects = projects.filter((p) => p.status === 'active').length;
  const archivedProjects = projects.filter((p) => p.status === 'archived').length;

  const recentPapers = docs.slice(0, 6).map((rest) => ({
    id: rest.id,
    userId: rest.userId,
    collectionId: (rest.collectionId as number | null | undefined) ?? null,
    title: rest.title,
    originalFilename: rest.originalFilename,
    fileSizeBytes: Number(rest.fileSizeBytes ?? 0),
    pageCount: Number(rest.pageCount ?? 0),
    status: rest.status,
    extractionMethod: typeof rest.extractionMethod === 'string' ? rest.extractionMethod : 'text',
    publicationYear: (rest.publicationYear as number | null | undefined) ?? null,
    authors: Array.isArray(rest.authors)
      ? rest.authors.filter((a): a is string => typeof a === 'string')
      : [],
    topics: Array.isArray(rest.topics)
      ? rest.topics.filter((t): t is string => typeof t === 'string')
      : [],
    reviewStatus: typeof rest.reviewStatus === 'string' ? rest.reviewStatus : 'ai_generated',
    ...(typeof rest.primaryDiscipline === 'string' ? { primaryDiscipline: rest.primaryDiscipline } : {}),
    createdAt: rest.createdAt,
    updatedAt: rest.updatedAt ?? rest.createdAt,
  }));

  const recentInsights = (rawInsights as Array<Record<string, unknown>>).map((row) => ({
    id: row.id,
    userId: row.userId,
    documentId: (row.documentId as number | null | undefined) ?? null,
    title: row.title,
    content: row.content,
    category: typeof row.category === 'string' ? row.category : 'insight',
    sourceRef: typeof row.sourceRef === 'string' ? row.sourceRef : '',
    createdAt: row.createdAt,
  }));

  const recentActivities = (rawActivities as Array<Record<string, unknown>>).map((row) => ({
    id: row.id,
    userId: row.userId,
    actionType: row.actionType,
    description: row.description,
    documentId: (row.documentId as number | null | undefined) ?? null,
    createdAt: row.createdAt,
  }));

  return {
    stats: {
      totalPapers: docs.length,
      analyzedPapers: completedCount,
      activeProjects,
      totalProjects: projects.length,
      archivedProjects,
      pendingTasks: pendingCount,
      failedTasks: failedCount,
      uniqueTopics: topicCounts.size,
      savedInsights: Number(aggRow.saved_insights ?? 0),
      collections: Number(aggRow.collections ?? 0),
      comparisons: Number(aggRow.comparisons ?? 0),
      researchGaps: Number(aggRow.research_gaps ?? 0),
      verifiedGaps: Number(aggRow.verified_gaps ?? 0),
      averageMastery: Number(aggRow.avg_mastery ?? 0),
    },
    topTopics,
    publicationsByYear,
    recentPapers,
    recentInsights,
    recentActivities,
  };
}

apiRouter.get('/dashboard', async (req: AuthRequest, res) => {
  const startedAt = Date.now();
  const requestId = requestTrace.getStore()?.requestId ?? (res.getHeader('X-Request-Id') as string | undefined) ?? 'unknown';
  const userId = req.dbUser?.id;

  if (typeof userId !== 'number' || !Number.isInteger(userId) || userId <= 0) {
    res.status(401).json({
      error: 'Authentication required to load dashboard analytics.',
      requestId,
    });
    return;
  }

  const userEmail = typeof req.dbUser?.email === 'string' ? req.dbUser.email : '';
  const skipCache = req.query.refresh === '1';

  if (!skipCache) {
    const cached = dashboardCache.get('summary', userId);
    if (cached) {
      res.status(200).json(cached);
      recordTelemetry({
        category: 'cache',
        operation: 'GET /api/dashboard',
        latencyMs: Date.now() - startedAt,
        userId,
        cacheHit: true,
        status: 'ok',
      });
      return;
    }
  }

  try {
    const payload = await loadDashboardPayload(userId, userEmail);

    dashboardCache.set('summary', payload, { userId });
    res.status(200).json(payload);

    recordTelemetry({
      category: 'db',
      operation: 'GET /api/dashboard',
      latencyMs: Date.now() - startedAt,
      userId,
      cacheHit: false,
      status: 'ok',
    });
  } catch (error) {
    const ALLOWED_STAGES = new Set([
      'documents',
      'aggregates',
      'saved_insights',
      'activity_logs',
      'workspace_projects',
    ]);
    const rawStage =
      typeof error === 'object' && error !== null && '_stage' in error
        ? String((error as { _stage?: unknown })._stage ?? 'aggregate')
        : 'aggregate';
    const stage = ALLOWED_STAGES.has(rawStage) ? rawStage : 'aggregate';
    const errorName = error instanceof Error ? error.name : typeof error;
    const mapped = mapDbError(error, 'Unable to load dashboard analytics.');
    const latencyMs = Date.now() - startedAt;

    // Structured redacted error log — never logs tokens, emails, credentials, or raw SQL payloads
    console.error(
      JSON.stringify({
        ts: new Date().toISOString(),
        level: 'error',
        event: 'dashboard_analytics_failed',
        requestId,
        userId,
        stage,
        errorName,
        pgCode: mapped.code,
        status: mapped.status,
        retryable: mapped.retryable,
        latencyMs,
      })
    );

    recordTelemetry({
      category: 'db',
      operation: 'GET /api/dashboard',
      latencyMs,
      userId,
      status: 'error',
      errorMessage: `stage=${stage} err=${errorName} code=${mapped.code ?? 'none'} status=${mapped.status}`,
    });

    if (!res.headersSent) {
      res.status(mapped.status).json({
        error: mapped.message,
        stage,
        code: mapped.code,
        retryable: mapped.retryable,
        requestId,
      });
    }
  }
});

// ==========================================
// COLLECTIONS
// ==========================================
apiRouter.get('/collections', async (req: AuthRequest, res) => {
  try {
    const userId = req.dbUser!.id;
    const rows = await db
      .select()
      .from(researchCollections)
      .where(eq(researchCollections.userId, userId))
      .orderBy(desc(researchCollections.createdAt));
    res.json({ collections: rows });
  } catch (error) {
    console.error('GET /collections failed:', error);
    const mapped = mapDbError(error, 'Failed to load collections.');
    res.status(mapped.status).json({ error: mapped.message, retryable: mapped.retryable });
  }
});

const collectionSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(300).optional().default(''),
});

apiRouter.post('/collections', async (req: AuthRequest, res) => {
  try {
    const parsed = collectionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please provide a valid collection name.' });
      return;
    }
    const userId = req.dbUser!.id;
    const [created] = await db
      .insert(researchCollections)
      .values({ userId, ...parsed.data })
      .returning();
    await logUserActivity(userId, 'collection_created', `Created collection "${created.name}"`);
    res.status(201).json({ collection: created });
  } catch (error) {
    console.error('POST /collections failed:', error);
    const mapped = mapDbError(error, 'Failed to create collection.');
    res.status(mapped.status).json({ error: mapped.message, retryable: mapped.retryable });
  }
});

apiRouter.delete('/collections/:id', async (req: AuthRequest, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid collection ID.' });
      return;
    }
    const userId = req.dbUser!.id;
    const deleted = await db
      .delete(researchCollections)
      .where(and(eq(researchCollections.id, id), eq(researchCollections.userId, userId)))
      .returning();
    if (deleted.length === 0) {
      res.status(404).json({ error: 'Collection not found.' });
      return;
    }
    invalidateUserCaches(userId);
    res.json({ ok: true });
  } catch (error) {
    console.error('DELETE /collections/:id failed:', error);
    const mapped = mapDbError(error, 'Failed to delete collection.');
    res.status(mapped.status).json({ error: mapped.message, retryable: mapped.retryable });
  }
});

// ==========================================
// DOCUMENTS & UPLOAD
// ==========================================
apiRouter.get('/documents', async (req: AuthRequest, res) => {
  try {
    const userId = req.dbUser!.id;
    const loadDocs = async (forceRefresh: boolean) => {
      const { select: safeDocSelect } = await withDbRetry(() =>
        getSafeDocumentSelectAsync(forceRefresh)
      );
      return withDbRetry(() =>
        db
          .select(safeDocSelect)
          .from(documents)
          .where(eq(documents.userId, userId))
          .orderBy(desc(documents.createdAt))
      );
    };

    let rawDocs;
    try {
      rawDocs = await loadDocs(false);
    } catch (err) {
      if (getPgErrorCode(err) === '42703') {
        invalidateDocumentColumnsCache();
        rawDocs = await loadDocs(true);
      } else {
        throw err;
      }
    }

    const docs = normalizeDocumentRows(rawDocs as Array<Record<string, unknown>>);

    // Annotate each document with whether a persisted analysis_results record exists
    const analyzedRows = await withDbRetry(() =>
      db
        .select({ documentId: analysisResults.documentId })
        .from(analysisResults)
        .where(eq(analysisResults.userId, userId))
    ).catch(() => [] as Array<{ documentId: number }>);
    const analyzedDocIds = new Set(analyzedRows.map((r) => r.documentId));

    res.json({
      documents: docs.map(({ storedFilename: _hidden, ...rest }) => {
        const docId = Number(rest.id);
        return {
          ...rest,
          authors: Array.isArray(rest.authors) ? rest.authors : [],
          topics: Array.isArray(rest.topics) ? rest.topics : [],
          secondaryDisciplines: Array.isArray(rest.secondaryDisciplines)
            ? rest.secondaryDisciplines
            : [],
          hasAnalysis: analyzedDocIds.has(docId),
        };
      }),
    });
  } catch (error) {
    console.error('GET /documents failed:', error);
    const mapped = mapDbError(error, 'Failed to fetch documents.');
    res.status(mapped.status).json({ error: mapped.message, retryable: mapped.retryable });
  }
});

// Storage quota & cloud status endpoint (no secrets exposed)
apiRouter.get('/storage/usage', async (req: AuthRequest, res) => {
  try {
    const userId = req.dbUser!.id;
    const [totals, gcsHealth] = await Promise.all([
      getUserStorageTotals(userId),
      getPublicGcsHealth(),
    ]);
    res.json({
      ...totals,
      gcs: {
        configured: gcsHealth.configured,
        bucketConfigured: gcsHealth.bucketConfigured,
        bucketName: gcsHealth.bucketName,
        projectId: gcsHealth.projectId,
        signedUrlTtlSeconds: gcsHealth.signedUrlTtlSeconds,
        allowLocalFallback: gcsHealth.allowLocalFallback,
      },
    });
  } catch (error) {
    console.error('GET /storage/usage failed:', error);
    res.status(500).json({ error: 'Failed to retrieve storage usage.' });
  }
});

// Initiate a true GCS resumable upload session (recommended for large PDFs up to 100 MB)
apiRouter.post('/documents/resumable/init', async (req: AuthRequest, res) => {
  try {
    if (!isGcsConfigured()) {
      res.status(503).json({
        error:
          'Google Cloud Storage is not configured yet. Set GCS_BUCKET_NAME and GCP credentials to enable resumable cloud uploads.',
      });
      return;
    }

    const parsed = z
      .object({
        filename: z.string().trim().min(1).max(240),
        fileSizeBytes: z.number().int().positive(),
        mimeType: z.string().trim().default('application/pdf'),
        fileHash: z.string().regex(/^[a-fA-F0-9]{64}$/).optional(),
        collectionId: z.number().int().positive().nullable().optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid resumable upload initiation payload.' });
      return;
    }

    const userId = req.dbUser!.id;
    const { filename, fileSizeBytes, mimeType, fileHash } = parsed.data;
    const cfg = getGcsConfig();

    const normMime = mimeType.toLowerCase().trim();
    const validInitMime =
      normMime === 'application/pdf' ||
      normMime === 'application/x-pdf' ||
      normMime === 'application/octet-stream' ||
      normMime === '';
    if (!validInitMime || !filename.toLowerCase().endsWith('.pdf')) {
      res.status(400).json({ error: 'Only PDF files (.pdf) are supported.' });
      return;
    }
    if (fileSizeBytes > cfg.maxUploadFileBytes) {
      res.status(413).json({
        error: `File exceeds the maximum allowed size of ${Math.round(cfg.maxUploadFileBytes / (1024 * 1024))} MB.`,
      });
      return;
    }

    // Duplicate pre-check if client provided SHA-256
    if (fileHash) {
      const [existing] = await db
        .select({ id: documents.id, title: documents.title })
        .from(documents)
        .where(and(eq(documents.userId, userId), eq(documents.fileHash, fileHash.toLowerCase())))
        .limit(1);
      if (existing) {
        res.status(409).json({
          duplicate: true,
          existingId: existing.id,
          existingTitle: existing.title,
          error: `Duplicate PDF matches existing paper "${existing.title}".`,
        });
        return;
      }
    }

    // Enforce user storage quota
    const totals = await getUserStorageTotals(userId);
    if (totals.usedBytes + fileSizeBytes > cfg.userQuotaBytes) {
      res.status(413).json({
        error: 'Uploading this file would exceed your configured storage quota.',
        usedBytes: totals.usedBytes,
        quotaBytes: cfg.userQuotaBytes,
        remainingBytes: totals.remainingBytes,
      });
      return;
    }

    const session = await createResumableUploadSession({
      userId,
      originalFilename: filename,
      contentType: 'application/pdf',
      origin: req.headers.origin,
      expectedSha256: fileHash?.toLowerCase(),
    });

    res.status(201).json(session);
  } catch (error) {
    console.error('POST /documents/resumable/init failed:', error);
    res.status(500).json({ error: 'Failed to initiate resumable cloud upload session.' });
  }
});

// Finalize a completed GCS resumable upload: verify object existence, %PDF- header, SHA-256, and ownership
apiRouter.post('/documents/resumable/complete', async (req: AuthRequest, res) => {
  try {
    const parsed = z
      .object({
        objectKey: z.string().trim().min(5).max(300),
        filename: z.string().trim().min(1).max(240),
        collectionId: z.number().int().positive().nullable().optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid resumable upload completion payload.' });
      return;
    }

    const userId = req.dbUser!.id;
    const { objectKey, filename } = parsed.data;
    assertUserScopedObjectKey(userId, objectKey);

    const meta = await getGcsFileMetadata(objectKey);
    if (!meta) {
      res.status(404).json({ error: 'Uploaded file was not found in Google Cloud Storage.' });
      return;
    }

    const cfg = getGcsConfig();
    if (meta.sizeBytes <= 0 || meta.sizeBytes > cfg.maxUploadFileBytes) {
      await deletePdfFromGcs(objectKey, meta.bucket).catch(() => {});
      res.status(400).json({ error: 'Uploaded file size is invalid or exceeds configured limit.' });
      return;
    }

    // Verify authentic %PDF- magic bytes
    const header = await downloadPdfRangeFromGcs(objectKey, 0, Math.min(7, meta.sizeBytes - 1), meta.bucket);
    if (!isValidPdfBuffer(header)) {
      await deletePdfFromGcs(objectKey, meta.bucket).catch(() => {});
      res.status(400).json({ error: 'Uploaded object header is not a valid PDF document.' });
      return;
    }

    // Server-side SHA-256 integrity hash verification
    const fullBuffer = await downloadPdfFromGcs(objectKey, meta.bucket);
    const hash = computeSha256(fullBuffer);

    const [existing] = await db
      .select({ id: documents.id, title: documents.title })
      .from(documents)
      .where(and(eq(documents.userId, userId), eq(documents.fileHash, hash)))
      .limit(1);

    if (existing) {
      await deletePdfFromGcs(objectKey, meta.bucket).catch(() => {});
      res.status(409).json({
        duplicate: true,
        existingId: existing.id,
        existingTitle: existing.title,
        error: `Duplicate PDF matches existing paper "${existing.title}".`,
      });
      return;
    }

    // Re-check quota atomically before DB insert
    const totals = await getUserStorageTotals(userId);
    if (totals.usedBytes + meta.sizeBytes > cfg.userQuotaBytes) {
      await deletePdfFromGcs(objectKey, meta.bucket).catch(() => {});
      res.status(413).json({ error: 'Storage quota exceeded.' });
      return;
    }

    let collectionId: number | null = null;
    if (parsed.data.collectionId) {
      const [col] = await db
        .select({ id: researchCollections.id })
        .from(researchCollections)
        .where(
          and(
            eq(researchCollections.id, parsed.data.collectionId),
            eq(researchCollections.userId, userId)
          )
        )
        .limit(1);
      if (col) collectionId = col.id;
    }

    const cleanTitle =
      filename
        .replace(/\.pdf$/i, '')
        .replace(/[_-]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim() || 'Untitled Research Paper';

    let doc;
    try {
      doc = await insertDocumentCompat({
        userId,
        collectionId,
        title: cleanTitle,
        originalFilename: filename,
        storedFilename: objectKey.split('/').pop() || filename,
        storageProvider: 'gcs',
        storageBucket: meta.bucket,
        storageObjectKey: objectKey,
        mimeType: 'application/pdf',
        fileHash: hash,
        fileSizeBytes: meta.sizeBytes,
        status: 'queued',
        extractionMethod: 'text',
        reviewStatus: 'ai_generated',
      });
    } catch (insertErr) {
      await deletePdfFromGcs(objectKey, meta.bucket).catch(() => {});
      if (getPgErrorCode(insertErr) === '23505') {
        const [dup] = await db
          .select({ id: documents.id, title: documents.title })
          .from(documents)
          .where(and(eq(documents.userId, userId), eq(documents.fileHash, hash)))
          .limit(1);
        res.status(409).json({
          duplicate: true,
          existingId: dup?.id ?? 0,
          existingTitle: dup?.title ?? cleanTitle,
          error: `Duplicate PDF matches existing paper "${dup?.title ?? cleanTitle}".`,
        });
        return;
      }
      throw insertErr;
    }

    await logUserActivity(userId, 'document_uploaded', `Uploaded "${filename}" to Google Cloud Storage`, doc.id);
    invalidateDocumentCaches(userId, doc.id);
    enqueueDocumentProcessing(doc.id, userId);

    const { storedFilename: _hidden, ...safeDoc } = doc;
    res.status(201).json({ document: safeDoc });
  } catch (error) {
    console.error('POST /documents/resumable/complete failed:', error);
    const mapped = mapDbError(error, 'Failed to finalize resumable cloud upload.');
    res.status(mapped.status).json({ error: mapped.message, retryable: mapped.retryable });
  }
});

apiRouter.post('/documents/upload', (req: AuthRequest, res: Response) => {
  // Allow sufficient time for large multi-page PDF uploads on slower Chrome connections
  req.setTimeout(180_000);
  res.setTimeout(180_000);

  upload.array('files', 8)(req, res, async (multerErr) => {
    if (multerErr) {
      const isMulterErr = multerErr instanceof multer.MulterError;
      const status = isMulterErr && multerErr.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      const maxMb = Math.round(getGcsConfig().maxUploadFileBytes / (1024 * 1024));
      const message =
        isMulterErr && multerErr.code === 'LIMIT_FILE_SIZE'
          ? `File exceeds the ${maxMb} MB per-file upload limit.`
          : isMulterErr && multerErr.code === 'LIMIT_FILE_COUNT'
            ? 'You can upload up to 8 PDFs per batch.'
            : multerErr.message || 'File upload failed.';
      console.warn('[upload] Multer rejected upload:', {
        requestId: requestTrace.getStore()?.requestId ?? null,
        userId: req.dbUser?.id ?? null,
        code: isMulterErr ? multerErr.code : 'INVALID_FILE',
        status,
      });
      res.status(status).json({
        error: message,
        code: isMulterErr ? multerErr.code : 'INVALID_FILE',
        requestId: requestTrace.getStore()?.requestId,
      });
      return;
    }

    const files = (req.files as Express.Multer.File[]) ?? [];
    if (files.length === 0) {
      res.status(400).json({
        error: 'Please select at least one PDF file to upload.',
        requestId: requestTrace.getStore()?.requestId,
      });
      return;
    }

    const userId = req.dbUser!.id;
    try {
      const rawCollectionId = req.body?.collectionId ? Number(req.body.collectionId) : null;
      let collectionId: number | null = null;

      if (rawCollectionId && Number.isInteger(rawCollectionId) && rawCollectionId > 0) {
        const [col] = await db
          .select({ id: researchCollections.id })
          .from(researchCollections)
          .where(and(eq(researchCollections.id, rawCollectionId), eq(researchCollections.userId, userId)))
          .limit(1);
        if (col) collectionId = col.id;
      }

      const cfg = getGcsConfig();
      const quotaState = await getUserStorageTotals(userId);
      let runningUsedBytes = quotaState.usedBytes;

      const uploaded: Array<Record<string, unknown>> = [];
      const duplicates: Array<{ filename: string; existingTitle: string; existingId: number }> = [];
      const rejected: Array<{ filename: string; reason: string }> = [];

      for (const file of files) {
        if (!isValidPdfBuffer(file.buffer)) {
          rejected.push({
            filename: file.originalname,
            reason: 'File header is not a valid PDF document.',
          });
          continue;
        }

        if (file.size > cfg.maxUploadFileBytes) {
          rejected.push({
            filename: file.originalname,
            reason: `Exceeds the ${Math.round(cfg.maxUploadFileBytes / (1024 * 1024))} MB per-file limit.`,
          });
          continue;
        }

        const hash = computeSha256(file.buffer);
        const [existing] = await db
          .select({ id: documents.id, title: documents.title })
          .from(documents)
          .where(and(eq(documents.userId, userId), eq(documents.fileHash, hash)))
          .limit(1);

        if (existing) {
          duplicates.push({
            filename: file.originalname,
            existingTitle: existing.title,
            existingId: existing.id,
          });
          continue;
        }

        if (runningUsedBytes + file.size > cfg.userQuotaBytes) {
          rejected.push({
            filename: file.originalname,
            reason: 'Would exceed your configured storage quota.',
          });
          continue;
        }

        const saved = await saveUploadedPdf({
          userId,
          buffer: file.buffer,
          originalFilename: file.originalname,
          sha256: hash,
          mimeType: 'application/pdf',
        });

        runningUsedBytes += file.size;

        const cleanTitle =
          file.originalname
            .replace(/\.pdf$/i, '')
            .replace(/[_-]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim() || 'Untitled Research Paper';

        let doc;
        try {
          doc = await insertDocumentCompat({
            userId,
            collectionId,
            title: cleanTitle,
            originalFilename: file.originalname,
            storedFilename: saved.storedFilename,
            storageProvider: saved.storageProvider,
            storageBucket: saved.storageBucket,
            storageObjectKey: saved.storageObjectKey,
            mimeType: saved.mimeType,
            fileHash: hash,
            fileSizeBytes: file.size,
            status: 'queued',
            extractionMethod: 'text',
            reviewStatus: 'ai_generated',
          });
        } catch (insertErr) {
          // Clean up uploaded file so storage does not accumulate orphans
          await deleteDocumentStorage({
            userId,
            storedFilename: saved.storedFilename,
            storageProvider: saved.storageProvider,
            storageBucket: saved.storageBucket,
            storageObjectKey: saved.storageObjectKey,
          });
          if (getPgErrorCode(insertErr) === '23505') {
            runningUsedBytes -= file.size;
            const [dup] = await db
              .select({ id: documents.id, title: documents.title })
              .from(documents)
              .where(and(eq(documents.userId, userId), eq(documents.fileHash, hash)))
              .limit(1);
            duplicates.push({
              filename: file.originalname,
              existingTitle: dup?.title ?? cleanTitle,
              existingId: dup?.id ?? 0,
            });
            continue;
          }
          throw insertErr;
        }

        await logUserActivity(
          userId,
          'document_uploaded',
          `Uploaded "${file.originalname}" (${saved.storageProvider.toUpperCase()})`,
          doc.id
        );
        invalidateDocumentCaches(userId, doc.id);
        enqueueDocumentProcessing(doc.id, userId);

        const { storedFilename: _hidden, ...safeDoc } = doc;
        uploaded.push(safeDoc);
      }

      res.status(uploaded.length > 0 ? 201 : 200).json({
        uploaded,
        duplicates,
        rejected,
      });
    } catch (error) {
      const classified = classifyUploadError(error);
      console.error('[upload] Upload handler failed:', {
        requestId: requestTrace.getStore()?.requestId ?? null,
        userId,
        fileCount: files.length,
        totalBytes: files.reduce((sum, f) => sum + (f.size || 0), 0),
        storageProvider: isGcsConfigured() ? 'gcs' : 'local',
        status: classified.status,
        code: classified.code,
        message: error instanceof Error ? error.message : String(error),
      });
      res.status(classified.status).json({
        error: classified.message,
        code: classified.code,
        retryable: classified.retryable,
        requestId: requestTrace.getStore()?.requestId,
      });
    }
  });
});

// Verify cloud/local file existence and retrieve safe metadata
apiRouter.get('/documents/:id/storage', async (req: AuthRequest, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid document ID.' });
      return;
    }
    const userId = req.dbUser!.id;
    const { select: safeDocSelect } = await withDbRetry(() => getSafeDocumentSelectAsync());
    const [doc] = await withDbRetry(() =>
      db
        .select(safeDocSelect)
        .from(documents)
        .where(and(eq(documents.id, id), eq(documents.userId, userId)))
        .limit(1)
    );

    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    const storage = await verifyDocumentStorage(doc);
    res.json({
      documentId: doc.id,
      originalFilename: doc.originalFilename,
      fileHash: doc.fileHash,
      fileSizeBytes: doc.fileSizeBytes,
      mimeType: doc.mimeType,
      storageMigratedAt: doc.storageMigratedAt,
      storage,
    });
  } catch (error) {
    console.error('GET /documents/:id/storage failed:', error);
    const mapped = mapDbError(error, 'Failed to verify document storage metadata.');
    res.status(mapped.status).json({ error: mapped.message, retryable: mapped.retryable });
  }
});

// Secure authenticated PDF download (streaming proxy by default, optional short-lived v4 signed URL)
apiRouter.get('/documents/:id/download', async (req: AuthRequest, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid document ID.' });
      return;
    }
    const userId = req.dbUser!.id;
    const { select: safeDocSelect } = await getSafeDocumentSelectAsync();
    const [doc] = await db
      .select(safeDocSelect)
      .from(documents)
      .where(and(eq(documents.id, id), eq(documents.userId, userId)))
      .limit(1);

    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    const inline = req.query.view === '1' || req.query.view === 'true';

    if (req.query.mode === 'signed') {
      if (doc.storageProvider !== 'gcs' || !doc.storageObjectKey) {
        res.status(400).json({
          error: 'Signed URLs are only available for documents stored in Google Cloud Storage.',
        });
        return;
      }
      assertUserScopedObjectKey(userId, doc.storageObjectKey);
      const signed = await getSignedDownloadUrl({
        objectKey: doc.storageObjectKey,
        originalFilename: doc.originalFilename,
        bucketOverride: doc.storageBucket,
        inline,
      });
      res.json(signed);
      return;
    }

    const stream = openDocumentStream(doc);
    if (!stream) {
      res.status(404).json({
        error:
          doc.storageProvider === 'gcs'
            ? 'Underlying PDF object could not be found in Google Cloud Storage.'
            : 'Original PDF file is no longer available in local container storage. Your extracted text and analysis remain intact; configure Google Cloud Storage or re-upload the PDF for permanent downloads.',
      });
      return;
    }

    const safeName = doc.originalFilename.replace(/[\r\n"]/g, '_');
    res.setHeader('Content-Type', doc.mimeType || 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename="${safeName}"`
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');

    stream.on('error', (err) => {
      console.error(`Download stream error for doc ${id}:`, err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to stream PDF document.' });
      } else {
        res.end();
      }
    });
    stream.pipe(res);
  } catch (error) {
    console.error('GET /documents/:id/download failed:', error);
    const mapped = mapDbError(error, 'Failed to download document.');
    res.status(mapped.status).json({ error: mapped.message, retryable: mapped.retryable });
  }
});

apiRouter.get('/documents/:id', async (req: AuthRequest, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid document ID.' });
      return;
    }
    const userId = req.dbUser!.id;
    const loadDoc = async (forceRefresh: boolean) => {
      const { select: safeDocSelect } = await withDbRetry(() =>
        getSafeDocumentSelectAsync(forceRefresh)
      );
      return withDbRetry(() =>
        db
          .select(safeDocSelect)
          .from(documents)
          .where(and(eq(documents.id, id), eq(documents.userId, userId)))
          .limit(1)
      );
    };
    let rawRows;
    try {
      rawRows = await loadDoc(false);
    } catch (err) {
      if (getPgErrorCode(err) === '42703') {
        invalidateDocumentColumnsCache();
        rawRows = await loadDoc(true);
      } else {
        throw err;
      }
    }
    const rawDoc = rawRows[0];
    const doc = rawDoc ? normalizeDocumentRow(rawDoc as Record<string, unknown>) : undefined;

    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    const [analysis] = await withDbRetry(() =>
      db
        .select()
        .from(analysisResults)
        .where(and(eq(analysisResults.documentId, id), eq(analysisResults.userId, userId)))
        .limit(1)
    );

    const { storedFilename: _hidden, ...safeDoc } = doc;
    res.json({
      document: {
        ...safeDoc,
        authors: Array.isArray(safeDoc.authors) ? safeDoc.authors : [],
        topics: Array.isArray(safeDoc.topics) ? safeDoc.topics : [],
        secondaryDisciplines: Array.isArray(safeDoc.secondaryDisciplines)
          ? safeDoc.secondaryDisciplines
          : [],
        hasAnalysis: Boolean(analysis),
      },
      analysis: analysis ?? null,
    });
  } catch (error) {
    console.error('GET /documents/:id failed:', error);
    const mapped = mapDbError(error, 'Failed to load document details.');
    res.status(mapped.status).json({ error: mapped.message, retryable: mapped.retryable });
  }
});

apiRouter.get('/documents/:id/pages', async (req: AuthRequest, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid document ID.' });
      return;
    }
    const userId = req.dbUser!.id;
    const [doc] = await withDbRetry(() =>
      db
        .select({ id: documents.id, title: documents.title })
        .from(documents)
        .where(and(eq(documents.id, id), eq(documents.userId, userId)))
        .limit(1)
    );

    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    const pages = await withDbRetry(() =>
      db
        .select()
        .from(documentPages)
        .where(eq(documentPages.documentId, id))
        .orderBy(documentPages.pageNumber)
    );

    res.json({ document: doc, pages });
  } catch (error) {
    console.error('GET /documents/:id/pages failed:', error);
    const mapped = mapDbError(error, 'Failed to load extracted pages.');
    res.status(mapped.status).json({ error: mapped.message, retryable: mapped.retryable });
  }
});

apiRouter.patch('/documents/:id', async (req: AuthRequest, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid document ID.' });
      return;
    }
    const schema = z.object({
      title: z.string().trim().min(1).max(240).optional(),
      collectionId: z.number().int().positive().nullable().optional(),
      publicationYear: z.number().int().min(1900).max(2035).nullable().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success || Object.keys(parsed.data).length === 0) {
      res.status(400).json({ error: 'Provide at least one valid field to update.' });
      return;
    }

    const userId = req.dbUser!.id;
    if (parsed.data.collectionId) {
      const [col] = await db
        .select({ id: researchCollections.id })
        .from(researchCollections)
        .where(
          and(
            eq(researchCollections.id, parsed.data.collectionId),
            eq(researchCollections.userId, userId)
          )
        )
        .limit(1);
      if (!col) {
        res.status(404).json({ error: 'Collection not found.' });
        return;
      }
    }

    const { select: safeDocSelect } = await getSafeDocumentSelectAsync();
    const [rawUpdated] = await db
      .update(documents)
      .set({ ...parsed.data, updatedAt: new Date() })
      .where(and(eq(documents.id, id), eq(documents.userId, userId)))
      .returning(safeDocSelect);
    const updated = rawUpdated ? normalizeDocumentRow(rawUpdated) : undefined;

    if (!updated) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    invalidateDocumentCaches(userId, id);
    const { storedFilename: _hidden, ...safeDoc } = updated;
    res.json({ document: safeDoc });
  } catch (error) {
    console.error('PATCH /documents/:id failed:', error);
    const mapped = mapDbError(error, 'Failed to update document.');
    res.status(mapped.status).json({ error: mapped.message, retryable: mapped.retryable });
  }
});

apiRouter.post('/documents/:id/reprocess', async (req: AuthRequest, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid document ID.' });
      return;
    }
    const userId = req.dbUser!.id;
    if (!checkAiRateLimit(userId, res)) return;

    const [doc] = await db
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.id, id), eq(documents.userId, userId)))
      .limit(1);

    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    await db
      .update(documents)
      .set({ status: 'queued', errorMessage: null, updatedAt: new Date() })
      .where(and(eq(documents.id, id), eq(documents.userId, userId)));

    invalidateDocumentCaches(userId, id);
    enqueueDocumentProcessing(id, userId);
    res.json({ ok: true, status: 'queued' });
  } catch (error) {
    console.error('POST /documents/:id/reprocess failed:', error);
    const mapped = mapDbError(error, 'Failed to reprocess document.');
    res.status(mapped.status).json({ error: mapped.message, retryable: mapped.retryable });
  }
});

apiRouter.delete('/documents/:id', async (req: AuthRequest, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid document ID.' });
      return;
    }
    const userId = req.dbUser!.id;
    const { select: safeDocSelect } = await getSafeDocumentSelectAsync();
    const [deleted] = await db
      .delete(documents)
      .where(and(eq(documents.id, id), eq(documents.userId, userId)))
      .returning(safeDocSelect);

    if (!deleted) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    try {
      await deleteDocumentStorage(deleted);
    } catch (storageErr) {
      console.error('[documents] Storage cleanup warning after DB delete:', storageErr);
    }
    invalidateDocumentCaches(userId, id);
    await logUserActivity(userId, 'document_deleted', `Deleted "${deleted.title}" and associated data`);
    res.json({ ok: true });
  } catch (error) {
    console.error('DELETE /documents/:id failed:', error);
    const mapped = mapDbError(error, 'Failed to delete document.');
    res.status(mapped.status).json({ error: mapped.message, retryable: mapped.retryable });
  }
});

// ==========================================
// ANALYSIS, SIMPLIFICATION & HUMAN REVIEW
// ==========================================
apiRouter.post('/documents/:id/simplify', async (req: AuthRequest, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid document ID.' });
      return;
    }
    const parsed = z.object({ level: z.enum(['beginner', 'intermediate', 'advanced']) }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Choose beginner, intermediate, or advanced.' });
      return;
    }

    const userId = req.dbUser!.id;
    if (!checkAiRateLimit(userId, res)) return;

    const [analysis] = await db
      .select()
      .from(analysisResults)
      .where(and(eq(analysisResults.documentId, id), eq(analysisResults.userId, userId)))
      .limit(1);

    if (!analysis) {
      res.status(404).json({ error: 'Paper analysis is not available yet.' });
      return;
    }

    const pages = await db
      .select({ textContent: documentPages.textContent })
      .from(documentPages)
      .where(eq(documentPages.documentId, id))
      .orderBy(documentPages.pageNumber)
      .limit(6);

    const sample = pages.map((p) => p.textContent).join('\n\n');
    const simplification = await runConceptExplanationAgent(parsed.data.level, analysis, sample);

    const patchJson = JSON.stringify({ [parsed.data.level]: simplification });
    const [updated] = await db
      .update(analysisResults)
      .set({
        simplifications: sql`COALESCE(${analysisResults.simplifications}, '{}'::jsonb) || ${patchJson}::jsonb`,
        updatedAt: new Date(),
      })
      .where(and(eq(analysisResults.id, analysis.id), eq(analysisResults.userId, userId)))
      .returning();

    res.json({ level: parsed.data.level, simplification, analysis: updated });
  } catch (error) {
    console.error('POST /documents/:id/simplify failed:', error);
    res.status(500).json({ error: formatGeminiError(error) });
  }
});

apiRouter.post('/documents/:id/explain-section', async (req: AuthRequest, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid document ID.' });
      return;
    }
    const parsed = z
      .object({
        sectionName: z.string().trim().min(1).max(120),
        sectionContent: z.string().trim().min(1).max(8000),
        level: z.enum(['beginner', 'intermediate', 'advanced']).default('intermediate'),
        question: z.string().trim().max(400).optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid section explanation request.' });
      return;
    }

    const userId = req.dbUser!.id;
    if (!checkAiRateLimit(userId, res)) return;

    const [doc] = await db
      .select({ title: documents.title })
      .from(documents)
      .where(and(eq(documents.id, id), eq(documents.userId, userId)))
      .limit(1);

    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    const explanation = await runSectionDeepDiveAgent({
      title: doc.title,
      ...parsed.data,
    });

    res.json({ explanation });
  } catch (error) {
    console.error('POST /documents/:id/explain-section failed:', error);
    res.status(500).json({ error: formatGeminiError(error) });
  }
});

apiRouter.patch('/documents/:id/review', async (req: AuthRequest, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid document ID.' });
      return;
    }
    const parsed = z
      .object({ reviewStatus: z.enum(['ai_generated', 'reviewed', 'approved']) })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid review status.' });
      return;
    }

    const userId = req.dbUser!.id;
    const now = parsed.data.reviewStatus === 'ai_generated' ? null : new Date();

    const { select: safeDocSelect } = await getSafeDocumentSelectAsync();
    const doc = await db.transaction(async (tx) => {
      const [updatedDoc] = await tx
        .update(documents)
        .set({ reviewStatus: parsed.data.reviewStatus, reviewedAt: now, updatedAt: new Date() })
        .where(and(eq(documents.id, id), eq(documents.userId, userId)))
        .returning(safeDocSelect);

      if (!updatedDoc) return null;

      await tx
        .update(analysisResults)
        .set({
          reviewStatus: parsed.data.reviewStatus,
          approvedAt: parsed.data.reviewStatus === 'approved' ? new Date() : null,
          updatedAt: new Date(),
        })
        .where(and(eq(analysisResults.documentId, id), eq(analysisResults.userId, userId)));

      await tx.insert(activityLogs).values({
        userId,
        actionType: 'analysis_reviewed',
        description: `Marked "${updatedDoc.title}" analysis as ${parsed.data.reviewStatus.replace('_', ' ')}`,
        documentId: updatedDoc.id,
      });

      return updatedDoc;
    });

    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    res.json({ reviewStatus: doc.reviewStatus, reviewedAt: doc.reviewedAt });
  } catch (error) {
    console.error('PATCH /documents/:id/review failed:', error);
    res.status(500).json({ error: 'Failed to update verification status.' });
  }
});

// ==========================================
// AI RESEARCH CHAT (RAG)
// ==========================================
apiRouter.get('/conversations', async (req: AuthRequest, res) => {
  try {
    const userId = req.dbUser!.id;
    const rows = await db
      .select()
      .from(conversations)
      .where(eq(conversations.userId, userId))
      .orderBy(desc(conversations.updatedAt));
    res.json({ conversations: rows });
  } catch (error) {
    console.error('GET /conversations failed:', error);
    const mapped = mapDbError(error, 'Failed to load conversations.');
    res.status(mapped.status).json({ error: mapped.message, retryable: mapped.retryable });
  }
});

apiRouter.post('/conversations', async (req: AuthRequest, res) => {
  try {
    const parsed = z
      .object({
        title: z.string().trim().min(1).max(160).optional(),
        documentIds: z.array(z.number().int().positive()).default([]),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid conversation request.' });
      return;
    }

    const userId = req.dbUser!.id;
    let validDocIds: number[] = [];
    if (parsed.data.documentIds.length > 0) {
      const owned = await db
        .select({ id: documents.id })
        .from(documents)
        .where(and(eq(documents.userId, userId), inArray(documents.id, parsed.data.documentIds)));
      validDocIds = owned.map((d) => d.id);
    }

    const [conv] = await db
      .insert(conversations)
      .values({
        userId,
        title: parsed.data.title || 'New Research Discussion',
        documentIds: validDocIds,
      })
      .returning();

    res.status(201).json({ conversation: conv });
  } catch (error) {
    console.error('POST /conversations failed:', error);
    const mapped = mapDbError(error, 'Failed to start conversation.');
    res.status(mapped.status).json({ error: mapped.message, retryable: mapped.retryable });
  }
});

apiRouter.get('/conversations/:id', async (req: AuthRequest, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid conversation ID.' });
      return;
    }
    const userId = req.dbUser!.id;
    const [conv] = await db
      .select()
      .from(conversations)
      .where(and(eq(conversations.id, id), eq(conversations.userId, userId)))
      .limit(1);

    if (!conv) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }

    const msgs = await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, id))
      .orderBy(messages.createdAt);

    const evRows =
      msgs.length > 0
        ? await db
            .select()
            .from(ragEvidenceRefs)
            .where(and(eq(ragEvidenceRefs.conversationId, id), eq(ragEvidenceRefs.userId, userId)))
        : [];

    const evByMessage = new Map<number, typeof evRows>();
    for (const ev of evRows) {
      if (!ev.messageId) continue;
      const list = evByMessage.get(ev.messageId) ?? [];
      list.push(ev);
      evByMessage.set(ev.messageId, list);
    }

    const enrichedMessages = msgs.map((m) => ({
      ...m,
      evidenceRefs: (evByMessage.get(m.id) ?? []).map((ev, idx) => ({
        sourceNumber: idx + 1,
        chunkId: ev.chunkId,
        documentId: ev.documentId,
        title: ev.documentTitle,
        pageNumber: ev.pageNumber,
        pageEnd: ev.pageEnd,
        sectionName: ev.sectionName,
        canonicalSection: ev.canonicalSection,
        chunkType: ev.chunkType,
        excerpt: ev.passage,
        score: ev.retrievalScoreBps / 10000,
        semanticScore: ev.semanticScoreBps / 10000,
        ftsScore: ev.ftsRankBps / 10000,
        lexicalScore: ev.lexicalScoreBps / 10000,
        rankMethod: ev.rankMethod,
        citedInline: ev.citedInline,
      })),
    }));

    res.json({ conversation: conv, messages: enrichedMessages });
  } catch (error) {
    console.error('GET /conversations/:id failed:', error);
    const mapped = mapDbError(error, 'Failed to load messages.');
    res.status(mapped.status).json({ error: mapped.message, retryable: mapped.retryable });
  }
});

apiRouter.post('/conversations/:id/messages', async (req: AuthRequest, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid conversation ID.' });
      return;
    }
    const parsed = z
      .object({
        content: z.string().trim().min(1).max(3000),
        documentIds: z.array(z.number().int().positive()).optional(),
        explanationLevel: z.enum(['beginner', 'intermediate', 'expert']).optional(),
        discipline: z.string().trim().max(48).optional(),
        section: z.string().trim().max(48).optional(),
        documentType: z.string().trim().max(48).optional(),
        subfield: z.string().trim().max(80).optional(),
        language: z.string().trim().min(2).max(12).regex(/^[a-zA-Z-]+$/).optional(),
        scriptMode: z.enum(['native', 'transliteration', 'mixed']).optional(),
        codeSwitching: z.boolean().optional(),
        codeSwitchingMode: z.enum(['off', 'on', 'auto']).optional(),
        techTermMode: z.enum(['keep_english', 'bilingual', 'translated']).optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Please enter a valid question.' });
      return;
    }

    const userId = req.dbUser!.id;
    if (!checkAiRateLimit(userId, res)) return;

    const [conv] = await db
      .select()
      .from(conversations)
      .where(and(eq(conversations.id, id), eq(conversations.userId, userId)))
      .limit(1);

    if (!conv) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }

    const requestedScopeIds = parsed.data.documentIds ?? conv.documentIds ?? [];
    let scopeIds: number[] = [];
    if (requestedScopeIds.length > 0) {
      const ownedDocs = await db
        .select({ id: documents.id })
        .from(documents)
        .where(and(eq(documents.userId, userId), inArray(documents.id, requestedScopeIds)));
      scopeIds = ownedDocs.map((d) => d.id);
    }

    const [userMsg] = await db
      .insert(messages)
      .values({
        conversationId: id,
        role: 'user',
        content: parsed.data.content,
      })
      .returning();

    const history = await db
      .select({ role: messages.role, content: messages.content })
      .from(messages)
      .where(eq(messages.conversationId, id))
      .orderBy(messages.createdAt);

    const rag = await runGroundedChatAgent({
      userId,
      documentIds: scopeIds,
      question: parsed.data.content,
      history: history.slice(0, -1),
      explanationLevel: parsed.data.explanationLevel,
      filters: {
        discipline: parsed.data.discipline,
        section: parsed.data.section,
        documentType: parsed.data.documentType,
        subfield: parsed.data.subfield,
      },
      language: parsed.data.language,
      scriptMode: parsed.data.scriptMode,
      codeSwitching: parsed.data.codeSwitching,
      codeSwitchingMode: parsed.data.codeSwitchingMode,
      techTermMode: parsed.data.techTermMode,
    });

    const autoTitle =
      conv.title === 'New Research Discussion'
        ? parsed.data.content.slice(0, 56) + (parsed.data.content.length > 56 ? '…' : '')
        : conv.title;

    const assistantMsg = await db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(messages)
        .values({
          conversationId: id,
          role: 'assistant',
          content: rag.answer,
          citations: rag.citations,
          uncertaintyNote: rag.uncertaintyNote,
          followUpQuestions: rag.followUpQuestions,
        })
        .returning();

      await tx
        .update(conversations)
        .set({ title: autoTitle, documentIds: scopeIds, updatedAt: new Date() })
        .where(and(eq(conversations.id, id), eq(conversations.userId, userId)));

      return inserted;
    });

    if (rag.rawRetrieved && rag.rawRetrieved.length > 0) {
      const citedIds = new Set(
        rag.citations.map((c) => c.chunkId).filter((cid): cid is number => typeof cid === 'number' && cid > 0)
      );
      await persistRagEvidenceRefs({
        userId,
        conversationId: id,
        messageId: assistantMsg.id,
        retrieved: rag.rawRetrieved,
        citedChunkIds: citedIds,
      }).catch((evErr) => console.warn('[rag] Failed to persist evidence refs:', evErr));
    }

    res.status(201).json({
      userMessage: userMsg,
      assistantMessage: assistantMsg,
      title: autoTitle,
      retrievalMeta: rag.retrievalMeta,
    });
  } catch (error) {
    console.error('POST /conversations/:id/messages failed:', error);
    res.status(500).json({ error: formatGeminiError(error) });
  }
});

// True SSE token-streaming grounded RAG chat endpoint
apiRouter.post('/conversations/:id/messages/stream', async (req: AuthRequest, res) => {
  const id = parsePositiveId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid conversation ID.' });
    return;
  }

  const parsed = z
    .object({
      content: z.string().trim().min(1).max(3000),
      documentIds: z.array(z.number().int().positive()).optional(),
      explanationLevel: z.enum(['beginner', 'intermediate', 'expert']).optional(),
      discipline: z.string().trim().max(48).optional(),
      section: z.string().trim().max(48).optional(),
      documentType: z.string().trim().max(48).optional(),
      subfield: z.string().trim().max(80).optional(),
      language: z.string().trim().min(2).max(12).regex(/^[a-zA-Z-]+$/).optional(),
      scriptMode: z.enum(['native', 'transliteration', 'mixed']).optional(),
      codeSwitching: z.boolean().optional(),
      codeSwitchingMode: z.enum(['off', 'on', 'auto']).optional(),
      techTermMode: z.enum(['keep_english', 'bilingual', 'translated']).optional(),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Please enter a valid question.' });
    return;
  }

  const userId = req.dbUser!.id;
  if (!checkAiRateLimit(userId, res)) return;

  const [conv] = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.id, id), eq(conversations.userId, userId)))
    .limit(1);

  if (!conv) {
    res.status(404).json({ error: 'Conversation not found.' });
    return;
  }

  const requestedScopeIds = parsed.data.documentIds ?? conv.documentIds ?? [];
  let scopeIds: number[] = [];
  if (requestedScopeIds.length > 0) {
    const ownedDocs = await db
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.userId, userId), inArray(documents.id, requestedScopeIds)));
    scopeIds = ownedDocs.map((d) => d.id);
  }

  const [userMsg] = await db
    .insert(messages)
    .values({
      conversationId: id,
      role: 'user',
      content: parsed.data.content,
    })
    .returning();

  const history = await db
    .select({ role: messages.role, content: messages.content })
    .from(messages)
    .where(eq(messages.conversationId, id))
    .orderBy(messages.createdAt);

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const sendEvent = (event: string, data: unknown) => {
    if (res.writableEnded) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  const abortController = new AbortController();
  const handleClose = () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  };
  req.on('close', handleClose);

  sendEvent('meta', { userMessage: userMsg, stage: 'retrieving' });

  try {
    const rag = await streamGroundedChatAgent({
      userId,
      documentIds: scopeIds,
      question: parsed.data.content,
      history: history.slice(0, -1),
      explanationLevel: parsed.data.explanationLevel,
      filters: {
        discipline: parsed.data.discipline,
        section: parsed.data.section,
        documentType: parsed.data.documentType,
        subfield: parsed.data.subfield,
      },
      language: parsed.data.language,
      scriptMode: parsed.data.scriptMode,
      codeSwitching: parsed.data.codeSwitching,
      codeSwitchingMode: parsed.data.codeSwitchingMode,
      techTermMode: parsed.data.techTermMode,
      signal: abortController.signal,
      onToken: (delta) => sendEvent('token', { delta }),
      onRetrieved: (meta) => sendEvent('retrieved', { retrievalMeta: meta }),
    });

    const autoTitle =
      conv.title === 'New Research Discussion'
        ? parsed.data.content.slice(0, 56) + (parsed.data.content.length > 56 ? '…' : '')
        : conv.title;

    const assistantMsg = await db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(messages)
        .values({
          conversationId: id,
          role: 'assistant',
          content: rag.answer,
          citations: rag.citations,
          uncertaintyNote: rag.uncertaintyNote,
          followUpQuestions: rag.followUpQuestions,
        })
        .returning();

      await tx
        .update(conversations)
        .set({ title: autoTitle, documentIds: scopeIds, updatedAt: new Date() })
        .where(and(eq(conversations.id, id), eq(conversations.userId, userId)));

      return inserted;
    });

    if (rag.rawRetrieved && rag.rawRetrieved.length > 0) {
      const citedIds = new Set(
        rag.citations.map((c) => c.chunkId).filter((cid): cid is number => typeof cid === 'number' && cid > 0)
      );
      await persistRagEvidenceRefs({
        userId,
        conversationId: id,
        messageId: assistantMsg.id,
        retrieved: rag.rawRetrieved,
        citedChunkIds: citedIds,
      }).catch((evErr) => console.warn('[rag] Failed to persist streamed evidence refs:', evErr));
    }

    sendEvent('done', {
      userMessage: userMsg,
      assistantMessage: assistantMsg,
      title: autoTitle,
      retrievalMeta: rag.retrievalMeta,
      telemetry: {
        model: rag.model,
        ttftMs: rag.ttftMs,
        retrievalMs: rag.retrievalMs,
      },
    });
  } catch (error) {
    if (!abortController.signal.aborted) {
      console.error('SSE stream error:', error);
      sendEvent('error', { error: formatGeminiError(error), userMessageId: userMsg.id });
    }
  } finally {
    req.off('close', handleClose);
    if (!res.writableEnded) {
      res.end();
    }
  }
});

apiRouter.delete('/conversations/:id', async (req: AuthRequest, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid conversation ID.' });
      return;
    }
    const userId = req.dbUser!.id;
    const deleted = await db
      .delete(conversations)
      .where(and(eq(conversations.id, id), eq(conversations.userId, userId)))
      .returning({ id: conversations.id });
    if (deleted.length === 0) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }
    res.json({ ok: true });
  } catch (error) {
    console.error('DELETE /conversations/:id failed:', error);
    const mapped = mapDbError(error, 'Failed to delete conversation.');
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// ==========================================
// PAPER COMPARISON
// ==========================================
apiRouter.get('/comparisons', async (req: AuthRequest, res) => {
  try {
    const userId = req.dbUser!.id;
    const rows = await db
      .select()
      .from(paperComparisons)
      .where(eq(paperComparisons.userId, userId))
      .orderBy(desc(paperComparisons.createdAt));
    res.json({ comparisons: rows });
  } catch (error) {
    console.error('GET /comparisons failed:', error);
    res.status(500).json({ error: 'Failed to load paper comparisons.' });
  }
});

apiRouter.post('/comparisons', async (req: AuthRequest, res) => {
  try {
    const parsed = z
      .object({ documentIds: z.array(z.number().int().positive()).min(2).max(5) })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Select between 2 and 5 analyzed papers to compare.' });
      return;
    }
    const userId = req.dbUser!.id;
    if (!checkAiRateLimit(userId, res)) return;

    const comparison = await runComparisonAgent(userId, parsed.data.documentIds);
    res.status(201).json({ comparison });
  } catch (error) {
    console.error('POST /comparisons failed:', error);
    res.status(500).json({ error: formatGeminiError(error) });
  }
});

apiRouter.patch('/comparisons/:id/review', async (req: AuthRequest, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid comparison ID.' });
      return;
    }
    const parsed = z
      .object({ reviewStatus: z.enum(['ai_generated', 'reviewed', 'approved']) })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid status.' });
      return;
    }
    const userId = req.dbUser!.id;
    const [updated] = await db
      .update(paperComparisons)
      .set({
        reviewStatus: parsed.data.reviewStatus,
        approvedAt: parsed.data.reviewStatus === 'approved' ? new Date() : null,
      })
      .where(and(eq(paperComparisons.id, id), eq(paperComparisons.userId, userId)))
      .returning();
    if (!updated) {
      res.status(404).json({ error: 'Comparison not found.' });
      return;
    }
    res.json({ comparison: updated });
  } catch (error) {
    console.error('PATCH /comparisons/:id/review failed:', error);
    res.status(500).json({ error: 'Failed to update comparison review status.' });
  }
});

apiRouter.delete('/comparisons/:id', async (req: AuthRequest, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid comparison ID.' });
      return;
    }
    const userId = req.dbUser!.id;
    const deleted = await db
      .delete(paperComparisons)
      .where(and(eq(paperComparisons.id, id), eq(paperComparisons.userId, userId)))
      .returning({ id: paperComparisons.id });
    if (deleted.length === 0) {
      res.status(404).json({ error: 'Comparison not found.' });
      return;
    }
    dashboardCache.invalidateUser(userId);
    res.json({ ok: true });
  } catch (error) {
    console.error('DELETE /comparisons/:id failed:', error);
    const mapped = mapDbError(error, 'Failed to delete comparison.');
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// ==========================================
// RESEARCH GAPS
// ==========================================
apiRouter.get('/gaps', async (req: AuthRequest, res) => {
  try {
    const userId = req.dbUser!.id;
    const rows = await db
      .select()
      .from(researchGaps)
      .where(eq(researchGaps.userId, userId))
      .orderBy(desc(researchGaps.createdAt));
    res.json({ gaps: rows });
  } catch (error) {
    console.error('GET /gaps failed:', error);
    res.status(500).json({ error: 'Failed to load research gaps.' });
  }
});

apiRouter.post('/gaps/discover', async (req: AuthRequest, res) => {
  try {
    const parsed = z
      .object({ documentIds: z.array(z.number().int().positive()).optional() })
      .safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid paper selection.' });
      return;
    }
    const userId = req.dbUser!.id;
    if (!checkAiRateLimit(userId, res)) return;

    const gaps = await runGapAnalysisAgent(userId, parsed.data.documentIds);
    res.status(201).json({ gaps });
  } catch (error) {
    console.error('POST /gaps/discover failed:', error);
    res.status(500).json({ error: formatGeminiError(error) });
  }
});

apiRouter.patch('/gaps/:id/status', async (req: AuthRequest, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid gap ID.' });
      return;
    }
    const parsed = z
      .object({ verificationStatus: z.enum(['ai_generated', 'reviewed', 'verified']) })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid verification status.' });
      return;
    }
    const userId = req.dbUser!.id;
    const [updated] = await db
      .update(researchGaps)
      .set({
        verificationStatus: parsed.data.verificationStatus,
        verifiedAt: parsed.data.verificationStatus === 'verified' ? new Date() : null,
      })
      .where(and(eq(researchGaps.id, id), eq(researchGaps.userId, userId)))
      .returning();

    if (!updated) {
      res.status(404).json({ error: 'Research gap not found.' });
      return;
    }

    await logUserActivity(
      userId,
      'gap_verified',
      `Marked research gap "${updated.title}" as ${parsed.data.verificationStatus.replace('_', ' ')}`
    );
    res.json({ gap: updated });
  } catch (error) {
    console.error('PATCH /gaps/:id/status failed:', error);
    res.status(500).json({ error: 'Failed to update research gap status.' });
  }
});

apiRouter.delete('/gaps/:id', async (req: AuthRequest, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid gap ID.' });
      return;
    }
    const userId = req.dbUser!.id;
    const deleted = await db
      .delete(researchGaps)
      .where(and(eq(researchGaps.id, id), eq(researchGaps.userId, userId)))
      .returning({ id: researchGaps.id });
    if (deleted.length === 0) {
      res.status(404).json({ error: 'Research gap not found.' });
      return;
    }
    dashboardCache.invalidateUser(userId);
    res.json({ ok: true });
  } catch (error) {
    console.error('DELETE /gaps/:id failed:', error);
    const mapped = mapDbError(error, 'Failed to delete research gap.');
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// ==========================================
// SAVED INSIGHTS
// ==========================================
apiRouter.get('/insights', async (req: AuthRequest, res) => {
  try {
    const userId = req.dbUser!.id;
    const rows = await db
      .select()
      .from(savedInsights)
      .where(eq(savedInsights.userId, userId))
      .orderBy(desc(savedInsights.createdAt));
    res.json({ insights: rows });
  } catch (error) {
    console.error('GET /insights failed:', error);
    const mapped = mapDbError(error, 'Failed to load saved insights.');
    res.status(mapped.status).json({ error: mapped.message });
  }
});

apiRouter.post('/insights', async (req: AuthRequest, res) => {
  try {
    const parsed = z
      .object({
        title: z.string().trim().min(1).max(160),
        content: z.string().trim().min(1).max(4000),
        category: z.enum(['insight', 'note', 'simplification', 'comparison', 'gap']).default('insight'),
        sourceRef: z.string().trim().max(240).optional().default(''),
        documentId: z.number().int().positive().nullable().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please provide a valid title and insight content.' });
      return;
    }
    const userId = req.dbUser!.id;
    let verifiedDocId: number | null = null;
    if (parsed.data.documentId) {
      const [owned] = await db
        .select({ id: documents.id })
        .from(documents)
        .where(and(eq(documents.id, parsed.data.documentId), eq(documents.userId, userId)))
        .limit(1);
      if (!owned) {
        res.status(404).json({ error: 'Referenced document was not found in your library.' });
        return;
      }
      verifiedDocId = owned.id;
    }

    const created = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(savedInsights)
        .values({
          userId,
          title: parsed.data.title,
          content: parsed.data.content,
          category: parsed.data.category,
          sourceRef: parsed.data.sourceRef,
          documentId: verifiedDocId,
        })
        .returning();

      await tx.insert(activityLogs).values({
        userId,
        actionType: 'insight_saved',
        description: `Saved insight: "${row.title}"`,
        documentId: verifiedDocId,
      });

      return row;
    });

    dashboardCache.invalidateUser(userId);
    res.status(201).json({ insight: created });
  } catch (error) {
    console.error('POST /insights failed:', error);
    const mapped = mapDbError(error, 'Failed to save insight.');
    res.status(mapped.status).json({ error: mapped.message, retryable: mapped.retryable });
  }
});

apiRouter.delete('/insights/:id', async (req: AuthRequest, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid insight ID.' });
      return;
    }
    const userId = req.dbUser!.id;
    const deleted = await db
      .delete(savedInsights)
      .where(and(eq(savedInsights.id, id), eq(savedInsights.userId, userId)))
      .returning({ id: savedInsights.id });
    if (deleted.length === 0) {
      res.status(404).json({ error: 'Insight not found.' });
      return;
    }
    dashboardCache.invalidateUser(userId);
    res.json({ ok: true });
  } catch (error) {
    console.error('DELETE /insights/:id failed:', error);
    const mapped = mapDbError(error, 'Failed to delete insight.');
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// ==========================================
// KNOWLEDGE GRAPH
// ==========================================
apiRouter.get('/knowledge-graph', async (req: AuthRequest, res) => {
  try {
    const userId = req.dbUser!.id;
    const analyses = await db
      .select({
        documentId: analysisResults.documentId,
        title: analysisResults.title,
        authors: analysisResults.authors,
        topics: analysisResults.topics,
        algorithms: analysisResults.algorithms,
        datasets: analysisResults.datasets,
        methodology: analysisResults.methodology,
        publicationYear: analysisResults.publicationYear,
      })
      .from(analysisResults)
      .where(eq(analysisResults.userId, userId));

    type NodeType = 'paper' | 'author' | 'topic' | 'algorithm' | 'dataset' | 'methodology';
    const nodesMap = new Map<
      string,
      { id: string; label: string; type: NodeType; documentId?: number; weight: number; detail?: string }
    >();
    const edges: Array<{ source: string; target: string; relation: string }> = [];

    const addNode = (
      id: string,
      label: string,
      type: NodeType,
      documentId?: number,
      detail?: string
    ) => {
      const existing = nodesMap.get(id);
      if (existing) {
        existing.weight += 1;
      } else {
        nodesMap.set(id, { id, label, type, documentId, weight: 1, detail });
      }
    };

    const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

    for (const a of analyses) {
      const paperNodeId = `paper:${a.documentId}`;
      addNode(
        paperNodeId,
        a.title.length > 48 ? a.title.slice(0, 46) + '…' : a.title,
        'paper',
        a.documentId,
        a.publicationYear ? `${a.title} (${a.publicationYear})` : a.title
      );

      for (const author of (a.authors ?? []).slice(0, 5)) {
        const key = `author:${norm(author)}`;
        if (!norm(author)) continue;
        addNode(key, author.trim(), 'author', undefined, 'Author');
        edges.push({ source: paperNodeId, target: key, relation: 'authored by' });
      }

      for (const topic of (a.topics ?? []).slice(0, 5)) {
        const key = `topic:${norm(topic)}`;
        if (!norm(topic)) continue;
        addNode(key, topic.trim(), 'topic', undefined, 'Research Topic');
        edges.push({ source: paperNodeId, target: key, relation: 'covers topic' });
      }

      for (const algo of (a.algorithms ?? []).slice(0, 4)) {
        const key = `algorithm:${norm(algo)}`;
        if (!norm(algo)) continue;
        addNode(key, algo.trim(), 'algorithm', undefined, 'Algorithm / Model');
        edges.push({ source: paperNodeId, target: key, relation: 'uses algorithm' });
      }

      for (const ds of (a.datasets ?? []).slice(0, 4)) {
        const key = `dataset:${norm(ds)}`;
        if (!norm(ds)) continue;
        addNode(key, ds.trim(), 'dataset', undefined, 'Dataset / Benchmark');
        edges.push({ source: paperNodeId, target: key, relation: 'evaluated on' });
      }

      if (a.methodology && a.methodology.length > 10) {
        const shortMethod = a.methodology.split(/[.;]/)[0].trim().slice(0, 42);
        if (shortMethod.length > 6) {
          const key = `methodology:${norm(shortMethod)}`;
          addNode(key, shortMethod, 'methodology', undefined, a.methodology.slice(0, 200));
          edges.push({ source: paperNodeId, target: key, relation: 'applies method' });
        }
      }
    }

    res.json({
      nodes: Array.from(nodesMap.values()),
      edges,
      paperCount: analyses.length,
    });
  } catch (error) {
    console.error('GET /knowledge-graph failed:', error);
    res.status(500).json({ error: 'Failed to build knowledge graph.' });
  }
});

// ==========================================
// 3D RESEARCH KNOWLEDGE OBSERVATORY
// ==========================================
apiRouter.get('/observatory', async (req: AuthRequest, res) => {
  try {
    const userId = req.dbUser!.id;
    const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const payload = await buildObservatoryGraph(userId, { bypassCache: refresh });
    res.json(payload);
  } catch (error) {
    console.error('GET /observatory failed:', error);
    const mapped = mapDbError(error, 'Failed to load 3D Observatory knowledge data.');
    res.status(mapped.status).json({ error: mapped.message, retryable: mapped.retryable });
  }
});

// ==========================================
// RESEARCH EVOLUTION
// ==========================================
apiRouter.get('/evolution', async (req: AuthRequest, res) => {
  try {
    const userId = req.dbUser!.id;
    const analyses = await db
      .select({
        documentId: analysisResults.documentId,
        title: analysisResults.title,
        publicationYear: analysisResults.publicationYear,
        topics: analysisResults.topics,
        algorithms: analysisResults.algorithms,
        methodology: analysisResults.methodology,
        authors: analysisResults.authors,
      })
      .from(analysisResults)
      .where(eq(analysisResults.userId, userId));

    const byYearMap = new Map<number, { year: number; count: number; papers: string[] }>();
    const topicByYear = new Map<string, Map<number, number>>();
    const algoCounts = new Map<string, { algorithm: string; count: number; years: number[] }>();

    const timeline = [...analyses].sort(
      (a, b) => (a.publicationYear ?? 0) - (b.publicationYear ?? 0)
    );

    for (const a of analyses) {
      const y = a.publicationYear;
      if (y && y >= 1950 && y <= 2035) {
        const entry = byYearMap.get(y) ?? { year: y, count: 0, papers: [] };
        entry.count += 1;
        entry.papers.push(a.title);
        byYearMap.set(y, entry);

        for (const t of a.topics ?? []) {
          const clean = t.trim();
          if (!clean) continue;
          const m = topicByYear.get(clean) ?? new Map<number, number>();
          m.set(y, (m.get(y) ?? 0) + 1);
          topicByYear.set(clean, m);
        }
      }

      for (const algo of a.algorithms ?? []) {
        const clean = algo.trim();
        if (!clean) continue;
        const key = clean.toLowerCase();
        const curr = algoCounts.get(key) ?? { algorithm: clean, count: 0, years: [] };
        curr.count += 1;
        if (y && !curr.years.includes(y)) curr.years.push(y);
        algoCounts.set(key, curr);
      }
    }

    const publicationsByYear = Array.from(byYearMap.values()).sort((a, b) => a.year - b.year);
    const allYears = publicationsByYear.map((p) => p.year);

    const topTopics = Array.from(topicByYear.entries())
      .map(([topic, yMap]) => ({
        topic,
        total: Array.from(yMap.values()).reduce((s, v) => s + v, 0),
        series: allYears.map((yr) => ({ year: yr, count: yMap.get(yr) ?? 0 })),
      }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 6);

    const algorithmAdoption = Array.from(algoCounts.values())
      .sort((a, b) => b.count - a.count)
      .slice(0, 12)
      .map((a) => ({
        ...a,
        years: a.years.sort((x, y) => x - y),
      }));

    res.json({
      publicationsByYear,
      years: allYears,
      topTopics,
      algorithmAdoption,
      timeline,
      undatedCount: analyses.filter((a) => !a.publicationYear).length,
    });
  } catch (error) {
    console.error('GET /evolution failed:', error);
    res.status(500).json({ error: 'Failed to load research evolution data.' });
  }
});

apiRouter.post('/evolution/projections', async (req: AuthRequest, res) => {
  try {
    const userId = req.dbUser!.id;
    if (!checkAiRateLimit(userId, res)) return;
    const projections = await runEvolutionProjectionAgent(userId);
    res.json({ projections });
  } catch (error) {
    console.error('POST /evolution/projections failed:', error);
    res.status(500).json({ error: formatGeminiError(error) });
  }
});

// ==========================================
// STUDENT LEARNING MODE
// ==========================================
apiRouter.get('/learning/:documentId', async (req: AuthRequest, res) => {
  try {
    const documentId = parsePositiveId(req.params.documentId);
    if (!documentId) {
      res.status(400).json({ error: 'Invalid document ID.' });
      return;
    }
    const userId = req.dbUser!.id;

    const [analysis] = await db
      .select()
      .from(analysisResults)
      .where(and(eq(analysisResults.documentId, documentId), eq(analysisResults.userId, userId)))
      .limit(1);

    if (!analysis) {
      res.status(404).json({ error: 'Paper analysis not found.' });
      return;
    }

    await db
      .insert(learningProgress)
      .values({ userId, documentId })
      .onConflictDoNothing({ target: [learningProgress.userId, learningProgress.documentId] });

    const [progress] = await db
      .select()
      .from(learningProgress)
      .where(and(eq(learningProgress.documentId, documentId), eq(learningProgress.userId, userId)))
      .limit(1);

    res.json({ analysis, progress });
  } catch (error) {
    console.error('GET /learning/:documentId failed:', error);
    const mapped = mapDbError(error, 'Failed to load learning module.');
    res.status(mapped.status).json({ error: mapped.message, retryable: mapped.retryable });
  }
});

function computeMastery(params: {
  conceptsExploredCount: number;
  totalConcepts: number;
  prereqCheckedCount: number;
  totalPrereqs: number;
  attempts: QuizAttempt[];
}): number {
  const conceptPart =
    params.totalConcepts > 0
      ? Math.min(1, params.conceptsExploredCount / params.totalConcepts) * 35
      : 35;
  const prereqPart =
    params.totalPrereqs > 0
      ? Math.min(1, params.prereqCheckedCount / params.totalPrereqs) * 25
      : 25;
  const bestQuiz =
    params.attempts.length > 0
      ? Math.max(...params.attempts.map((a) => (a.total > 0 ? a.score / a.total : 0)))
      : 0;
  const quizPart = bestQuiz * 40;
  return Math.round(conceptPart + prereqPart + quizPart);
}

apiRouter.put('/learning/:documentId', async (req: AuthRequest, res) => {
  try {
    const documentId = parsePositiveId(req.params.documentId);
    if (!documentId) {
      res.status(400).json({ error: 'Invalid document ID.' });
      return;
    }
    const parsed = z
      .object({
        conceptsExplored: z.array(z.string().max(120)).optional(),
        prerequisitesChecked: z.array(z.string().max(200)).optional(),
        notes: z.string().max(8000).optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid learning progress payload.' });
      return;
    }

    const userId = req.dbUser!.id;
    const [analysis] = await db
      .select({ keyTerms: analysisResults.keyTerms, prerequisites: analysisResults.prerequisites })
      .from(analysisResults)
      .where(and(eq(analysisResults.documentId, documentId), eq(analysisResults.userId, userId)))
      .limit(1);

    if (!analysis) {
      res.status(404).json({ error: 'Paper analysis not found.' });
      return;
    }

    const updated = await db.transaction(async (tx) => {
      await tx
        .insert(learningProgress)
        .values({ userId, documentId })
        .onConflictDoNothing({ target: [learningProgress.userId, learningProgress.documentId] });

      const [existing] = await tx
        .select()
        .from(learningProgress)
        .where(and(eq(learningProgress.documentId, documentId), eq(learningProgress.userId, userId)))
        .limit(1);

      const concepts = parsed.data.conceptsExplored ?? existing?.conceptsExplored ?? [];
      const prereqs = parsed.data.prerequisitesChecked ?? existing?.prerequisitesChecked ?? [];
      const notes = parsed.data.notes ?? existing?.notes ?? '';
      const attempts = existing?.quizAttempts ?? [];

      const masteryPercent = computeMastery({
        conceptsExploredCount: concepts.length,
        totalConcepts: analysis.keyTerms.length,
        prereqCheckedCount: prereqs.length,
        totalPrereqs: analysis.prerequisites.length,
        attempts,
      });

      const [row] = await tx
        .update(learningProgress)
        .set({
          conceptsExplored: concepts,
          prerequisitesChecked: prereqs,
          notes,
          masteryPercent,
          completed: masteryPercent >= 85,
          updatedAt: new Date(),
        })
        .where(and(eq(learningProgress.documentId, documentId), eq(learningProgress.userId, userId)))
        .returning();

      return row;
    });

    res.json({ progress: updated });
  } catch (error) {
    console.error('PUT /learning/:documentId failed:', error);
    const mapped = mapDbError(error, 'Failed to save learning progress.');
    res.status(mapped.status).json({ error: mapped.message, retryable: mapped.retryable });
  }
});

apiRouter.post('/learning/:documentId/quiz', async (req: AuthRequest, res) => {
  try {
    const documentId = parsePositiveId(req.params.documentId);
    if (!documentId) {
      res.status(400).json({ error: 'Invalid document ID.' });
      return;
    }
    const parsed = z
      .object({ level: z.enum(['beginner', 'intermediate', 'advanced']).default('beginner') })
      .safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid difficulty level.' });
      return;
    }

    const userId = req.dbUser!.id;
    if (!checkAiRateLimit(userId, res)) return;

    const [analysis] = await db
      .select()
      .from(analysisResults)
      .where(and(eq(analysisResults.documentId, documentId), eq(analysisResults.userId, userId)))
      .limit(1);

    if (!analysis) {
      res.status(404).json({ error: 'Paper analysis not found.' });
      return;
    }

    const questions = await runQuizGeneratorAgent({
      title: analysis.title,
      abstract: analysis.abstract,
      methodology: analysis.methodology,
      algorithms: analysis.algorithms,
      results: analysis.results,
      limitations: analysis.limitations,
      keyTerms: analysis.keyTerms,
      level: parsed.data.level,
    });

    res.json({ questions });
  } catch (error) {
    console.error('POST /learning/:documentId/quiz failed:', error);
    res.status(500).json({ error: formatGeminiError(error) });
  }
});

apiRouter.post('/learning/:documentId/quiz-attempt', async (req: AuthRequest, res) => {
  try {
    const documentId = parsePositiveId(req.params.documentId);
    if (!documentId) {
      res.status(400).json({ error: 'Invalid document ID.' });
      return;
    }
    const parsed = z
      .object({
        score: z.number().int().min(0),
        total: z.number().int().min(1).max(20),
        topicFocus: z.string().max(120).optional(),
      })
      .safeParse(req.body);

    if (!parsed.success || parsed.data.score > parsed.data.total) {
      res.status(400).json({ error: 'Invalid quiz score submission.' });
      return;
    }

    const userId = req.dbUser!.id;
    const [analysis] = await db
      .select({ keyTerms: analysisResults.keyTerms, prerequisites: analysisResults.prerequisites })
      .from(analysisResults)
      .where(and(eq(analysisResults.documentId, documentId), eq(analysisResults.userId, userId)))
      .limit(1);

    if (!analysis) {
      res.status(404).json({ error: 'Paper analysis not found.' });
      return;
    }

    const updated = await db.transaction(async (tx) => {
      await tx
        .insert(learningProgress)
        .values({ userId, documentId })
        .onConflictDoNothing({ target: [learningProgress.userId, learningProgress.documentId] });

      const [existing] = await tx
        .select()
        .from(learningProgress)
        .where(and(eq(learningProgress.documentId, documentId), eq(learningProgress.userId, userId)))
        .limit(1);

      const newAttempt: QuizAttempt = {
        id: `q_${Date.now()}`,
        score: parsed.data.score,
        total: parsed.data.total,
        completedAt: new Date().toISOString(),
        topicFocus: parsed.data.topicFocus,
      };

      const nextAttempts = [newAttempt, ...(existing?.quizAttempts ?? [])].slice(0, 20);
      const masteryPercent = computeMastery({
        conceptsExploredCount: existing?.conceptsExplored.length ?? 0,
        totalConcepts: analysis.keyTerms.length,
        prereqCheckedCount: existing?.prerequisitesChecked.length ?? 0,
        totalPrereqs: analysis.prerequisites.length,
        attempts: nextAttempts,
      });

      const [row] = await tx
        .update(learningProgress)
        .set({
          quizAttempts: nextAttempts,
          masteryPercent,
          completed: masteryPercent >= 85,
          updatedAt: new Date(),
        })
        .where(and(eq(learningProgress.documentId, documentId), eq(learningProgress.userId, userId)))
        .returning();

      await tx.insert(activityLogs).values({
        userId,
        actionType: 'quiz_completed',
        description: `Scored ${parsed.data.score}/${parsed.data.total} on a concept quiz`,
        documentId,
      });

      return row;
    });

    res.json({ progress: updated });
  } catch (error) {
    console.error('POST /learning/:documentId/quiz-attempt failed:', error);
    const mapped = mapDbError(error, 'Failed to record quiz attempt.');
    res.status(mapped.status).json({ error: mapped.message, retryable: mapped.retryable });
  }
});

// Keep reference to documentChunks exported cleanly if needed
void documentChunks;
