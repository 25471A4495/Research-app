import { Router, type Response } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import { documents, savedInsights } from '../../db/schema.ts';
import { requireAuth, type AuthRequest } from '../../middleware/auth.ts';
import { formatGeminiError } from '../gemini.ts';
import { getAvailableDashboardColumns } from '../routes.ts';
import { DL_ARCHITECTURE_CATALOG, METRIC_CATALOG, ML_ALGORITHM_CATALOG } from './catalog.ts';
import {
  analyzePaperMlIntelligence,
  askMlResearchExplainer,
  comparePaperModels,
  getSavedMlProfile,
  listMlComparisons,
} from './orchestrator.ts';

export const mlRouter = Router();
mlRouter.use(requireAuth);

const rateBuckets = new Map<number, number[]>();
function checkRateLimit(userId: number, res: Response): boolean {
  const now = Date.now();
  const windowMs = 5 * 60 * 1000;
  const maxReq = 20;
  const recent = (rateBuckets.get(userId) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= maxReq) {
    res.status(429).json({ error: 'Too many ML intelligence requests. Please wait a minute.' });
    return false;
  }
  recent.push(now);
  rateBuckets.set(userId, recent);
  return true;
}

function parseDocId(raw: string | string[] | undefined): number | null {
  const val = Array.isArray(raw) ? raw[0] : raw;
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

const AnalyzeBodySchema = z.object({
  force: z.boolean().optional(),
});

const CompareBodySchema = z.object({
  documentIds: z.array(z.number().int().positive()).min(2).max(6),
  title: z.string().max(160).optional(),
});

const AskBodySchema = z.object({
  question: z.string().min(4).max(1000),
});

mlRouter.get('/catalog', (_req: AuthRequest, res: Response) => {
  res.json({
    architectures: DL_ARCHITECTURE_CATALOG.map(({ id, name, shortName, category, defaultComponents }) => ({
      id,
      name,
      shortName,
      category,
      defaultComponents,
    })),
    algorithms: ML_ALGORITHM_CATALOG.map(({ id, name, family }) => ({
      id,
      name,
      family,
    })),
    metrics: METRIC_CATALOG.map(({ key, label, family, higherIsBetter }) => ({
      key,
      label,
      family,
      higherIsBetter,
    })),
  });
});

mlRouter.get('/papers', async (req: AuthRequest, res: Response) => {
  if (!req.dbUser) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  try {
    const cols = await getAvailableDashboardColumns();
    const hasPrimaryDiscipline = cols.has('documents.primary_discipline');
    const docSelect = {
      id: documents.id,
      title: documents.title,
      originalFilename: documents.originalFilename,
      authors: documents.authors,
      publicationYear: documents.publicationYear,
      status: documents.status,
      pageCount: documents.pageCount,
      ...(hasPrimaryDiscipline ? { primaryDiscipline: documents.primaryDiscipline } : {}),
    };

    const [docs, profiles] = await Promise.all([
      db
        .select(docSelect)
        .from(documents)
        .where(eq(documents.userId, req.dbUser.id))
        .orderBy(desc(documents.createdAt)),
      db
        .select({
          documentId: savedInsights.documentId,
          createdAt: savedInsights.createdAt,
        })
        .from(savedInsights)
        .where(
          and(
            eq(savedInsights.userId, req.dbUser.id),
            eq(savedInsights.category, 'ml_intelligence_profile')
          )
        ),
    ]);

    const profileDocs = new Set(
      profiles.filter((p) => p.documentId != null).map((p) => p.documentId as number)
    );

    res.json({
      papers: docs.map((d) => ({
        id: d.id,
        title: d.title,
        originalFilename: d.originalFilename,
        authors: Array.isArray(d.authors) ? d.authors : [],
        publicationYear: d.publicationYear ?? null,
        primaryDiscipline:
          typeof (d as { primaryDiscipline?: unknown }).primaryDiscipline === 'string'
            ? (d as { primaryDiscipline: string }).primaryDiscipline
            : 'interdisciplinary',
        status: d.status,
        pageCount: Number(d.pageCount ?? 0),
        hasMlProfile: profileDocs.has(d.id),
      })),
    });
  } catch (err) {
    const pgCode =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code ?? '')
        : '';
    console.error('[ml] GET /papers failed:', {
      userId: req.dbUser.id,
      code: pgCode || undefined,
      message: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: 'Failed to load library papers for ML Intelligence.' });
  }
});

mlRouter.get('/papers/:documentId', async (req: AuthRequest, res: Response) => {
  const docId = parseDocId(req.params.documentId);
  if (!docId) {
    res.status(400).json({ error: 'Invalid document ID.' });
    return;
  }
  if (!req.dbUser) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  try {
    const profile = await getSavedMlProfile(req.dbUser.id, docId);
    res.json({ profile });
  } catch (err) {
    console.error('[ml] GET /papers/:documentId failed:', err);
    res.status(500).json({ error: 'Failed to load ML Intelligence profile.' });
  }
});

mlRouter.post('/papers/:documentId/analyze', async (req: AuthRequest, res: Response) => {
  const docId = parseDocId(req.params.documentId);
  if (!docId) {
    res.status(400).json({ error: 'Invalid document ID.' });
    return;
  }
  if (!req.dbUser) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (!checkRateLimit(req.dbUser.id, res)) return;

  const parsed = AnalyzeBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid request body.' });
    return;
  }

  try {
    const result = await analyzePaperMlIntelligence({
      userId: req.dbUser.id,
      documentId: docId,
      force: parsed.data.force,
    });
    res.json(result);
  } catch (err) {
    const msg = formatGeminiError(err);
    const code = msg.includes('not found') || msg.includes('access denied') ? 404 : msg.includes('No extracted pages') ? 400 : 500;
    console.error('[ml] POST /analyze failed:', err);
    res.status(code).json({ error: msg });
  }
});

mlRouter.post('/papers/:documentId/ask', async (req: AuthRequest, res: Response) => {
  const docId = parseDocId(req.params.documentId);
  if (!docId) {
    res.status(400).json({ error: 'Invalid document ID.' });
    return;
  }
  if (!req.dbUser) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (!checkRateLimit(req.dbUser.id, res)) return;

  const parsed = AskBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Please enter a valid research question.' });
    return;
  }

  try {
    const result = await askMlResearchExplainer({
      userId: req.dbUser.id,
      documentId: docId,
      question: parsed.data.question,
    });
    res.json(result);
  } catch (err) {
    const msg = formatGeminiError(err);
    const code = msg.includes('not found') || msg.includes('access denied') ? 404 : 500;
    console.error('[ml] POST /ask failed:', err);
    res.status(code).json({ error: msg });
  }
});

mlRouter.get('/comparisons', async (req: AuthRequest, res: Response) => {
  if (!req.dbUser) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  try {
    const comparisons = await listMlComparisons(req.dbUser.id);
    res.json({ comparisons });
  } catch (err) {
    console.error('[ml] GET /comparisons failed:', err);
    res.status(500).json({ error: 'Failed to load model comparison history.' });
  }
});

mlRouter.post('/compare', async (req: AuthRequest, res: Response) => {
  if (!req.dbUser) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (!checkRateLimit(req.dbUser.id, res)) return;

  const parsed = CompareBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Select 2 to 6 valid papers to compare.' });
    return;
  }

  try {
    const comparison = await comparePaperModels({
      userId: req.dbUser.id,
      documentIds: parsed.data.documentIds,
      title: parsed.data.title,
    });
    res.json({ comparison });
  } catch (err) {
    const msg = formatGeminiError(err);
    const code = msg.includes('at least 2') ? 400 : 500;
    console.error('[ml] POST /compare failed:', err);
    res.status(code).json({ error: msg });
  }
});
