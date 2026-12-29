import { Router, type Response } from 'express';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import { hasDocumentsPrimaryDiscipline, normalizeDocumentRows } from '../dbCompat.ts';
import {
  documents,
  evidenceVerificationClaims,
  evidenceVerificationRuns,
  type VerificationStatus,
} from '../../db/schema.ts';
import { requireAuth, type AuthRequest } from '../../middleware/auth.ts';
import { formatGeminiError } from '../gemini.ts';
import { ALL_DOMAINS, DOMAIN_PROFILES } from './domains.ts';
import {
  getLatestVerificationReport,
  hydrateVerificationClaims,
  runEvidenceVerification,
} from './engine.ts';
import {
  listSynthesisHistory,
  runCrossPaperSynthesis,
  saveSynthesisGapToLibrary,
} from './synthesis.ts';
import { runEvidenceExplorerSearch } from './explorerSearch.ts';

export const verificationRouter = Router();
verificationRouter.use(requireAuth);

// Lightweight per-user verification rate limit (16 runs / 5 min)
const runBuckets = new Map<number, number[]>();
function checkRateLimit(userId: number, res: Response): boolean {
  const now = Date.now();
  const windowMs = 5 * 60 * 1000;
  const maxRuns = 16;
  const recent = (runBuckets.get(userId) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= maxRuns) {
    res.status(429).json({
      error: 'Too many verification runs in a short period. Please wait a minute and try again.',
    });
    return false;
  }
  recent.push(now);
  runBuckets.set(userId, recent);
  return true;
}

function parseDocId(raw: string | string[] | undefined): number | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : null;
}

const RunBodySchema = z.object({
  force: z.boolean().optional(),
  domainOverride: z.string().max(40).optional(),
});

const SynthesisBodySchema = z.object({
  documentIds: z.array(z.number().int().positive()).min(2).max(8),
  title: z.string().max(160).optional(),
});

const SaveGapBodySchema = z.object({
  gap: z.object({
    id: z.string(),
    title: z.string().min(4).max(180),
    description: z.string().min(8).max(1000),
    classification: z.enum([
      'explicitly_reported',
      'evidence_derived',
      'hypothesis_for_investigation',
    ]),
    dbCategory: z.enum(['author_reported', 'evidence_supported', 'ai_hypothesis']),
    sourceDocumentIds: z.array(z.number().int().positive()).min(1).max(8),
    sourceReferences: z
      .array(
        z.object({
          documentId: z.number().int().positive(),
          documentTitle: z.string(),
          pageNumber: z.number().int().positive().nullable(),
          section: z.string(),
          quote: z.string(),
        })
      )
      .default([]),
    potentialDirection: z.string().max(500).default(''),
    rationale: z.string().max(600).default(''),
  }),
});

verificationRouter.get('/domains', (_req: AuthRequest, res: Response) => {
  res.json({
    domains: ALL_DOMAINS.map((id) => ({
      id,
      label: DOMAIN_PROFILES[id].label,
      description: DOMAIN_PROFILES[id].description,
      criteriaCount: DOMAIN_PROFILES[id].verificationCriteria.length,
    })),
  });
});

/**
 * Aggregated cross-paper Evidence Explorer endpoint:
 * Returns latest verification run per user-owned paper, all hydrated claims (5 statuses,
 * epistemicType, structured qualityAssessment), contradictions, and filterable KPIs.
 */
verificationRouter.get('/explorer', async (req: AuthRequest, res: Response) => {
  if (!req.dbUser) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  try {
    const userId = req.dbUser.id;
    const statusFilter = typeof req.query.status === 'string' ? req.query.status : 'all';
    const epistemicFilter =
      typeof req.query.epistemicType === 'string' ? req.query.epistemicType : 'all';
    const domainFilter = typeof req.query.domain === 'string' ? req.query.domain : 'all';
    const docIdFilter = req.query.documentId ? parseDocId(String(req.query.documentId)) : null;
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

    const hasPrimaryDiscipline = await hasDocumentsPrimaryDiscipline();
    const userDocs = normalizeDocumentRows(
      await db
        .select({
          id: documents.id,
          title: documents.title,
          authors: documents.authors,
          publicationYear: documents.publicationYear,
          ...(hasPrimaryDiscipline ? { primaryDiscipline: documents.primaryDiscipline } : {}),
          extractionMethod: documents.extractionMethod,
          status: documents.status,
        })
        .from(documents)
        .where(eq(documents.userId, userId))
        .orderBy(desc(documents.createdAt))
    );

    const docMap = new Map(userDocs.map((d) => [d.id, d]));

    const runs = await db
      .select()
      .from(evidenceVerificationRuns)
      .where(eq(evidenceVerificationRuns.userId, userId))
      .orderBy(desc(evidenceVerificationRuns.createdAt));

    const latestRunByDoc = new Map<number, typeof evidenceVerificationRuns.$inferSelect>();
    for (const r of runs) {
      if (!latestRunByDoc.has(r.documentId) && docMap.has(r.documentId)) {
        latestRunByDoc.set(r.documentId, r);
      }
    }

    const latestRunIds = [...latestRunByDoc.values()].map((r) => r.id);
    const rawClaims =
      latestRunIds.length > 0
        ? await db
            .select()
            .from(evidenceVerificationClaims)
            .where(
              and(
                eq(evidenceVerificationClaims.userId, userId),
                inArray(evidenceVerificationClaims.runId, latestRunIds)
              )
            )
            .orderBy(evidenceVerificationClaims.documentId, evidenceVerificationClaims.claimId)
        : [];

    const allClaims = rawClaims.flatMap((c) => {
      const run = latestRunByDoc.get(c.documentId);
      const doc = docMap.get(c.documentId);
      if (!run || !doc) return [];
      const [hydrated] = hydrateVerificationClaims(run, [c]);
      return [
        {
          ...hydrated,
          documentTitle: doc.title,
          authors: doc.authors ?? [],
          publicationYear: doc.publicationYear ?? null,
          detectedDomain: run.detectedDomain,
        },
      ];
    });

    const summary: Record<VerificationStatus, number> & {
      totalClaims: number;
      verifiedPapers: number;
      totalPapers: number;
      contradictionsCount: number;
      contextDifferencesCount: number;
    } = {
      directly_supported: 0,
      partially_supported: 0,
      not_supported: 0,
      conflicting_evidence: 0,
      insufficient_evidence: 0,
      totalClaims: allClaims.length,
      verifiedPapers: latestRunByDoc.size,
      totalPapers: userDocs.length,
      contradictionsCount: [...latestRunByDoc.values()].reduce(
        (acc, r) => acc + r.contradictionCount,
        0
      ),
      contextDifferencesCount: [...latestRunByDoc.values()].reduce(
        (acc, r) => acc + r.contextDifferenceCount,
        0
      ),
    };

    for (const c of allClaims) {
      const st = c.status as VerificationStatus;
      if (st in summary) summary[st] += 1;
    }

    const filteredClaims = allClaims.filter((c) => {
      if (statusFilter !== 'all' && c.status !== statusFilter) return false;
      if (epistemicFilter !== 'all' && c.epistemicType !== epistemicFilter) return false;
      if (domainFilter !== 'all' && c.researchDomain !== domainFilter) return false;
      if (docIdFilter && c.documentId !== docIdFilter) return false;
      if (
        search &&
        !c.claimStatement.toLowerCase().includes(search) &&
        !c.documentTitle.toLowerCase().includes(search) &&
        !c.sourceSection.toLowerCase().includes(search) &&
        !c.reasoning.toLowerCase().includes(search)
      ) {
        return false;
      }
      return true;
    });

    const contradictions = [...latestRunByDoc.values()].flatMap((r) => {
      const doc = docMap.get(r.documentId);
      return (r.contradictions ?? []).map((item) => ({
        ...item,
        documentIdA: item.documentIdA ?? r.documentId,
        documentTitleA: item.documentTitleA ?? doc?.title ?? 'Paper',
        documentIdB: item.documentIdB ?? r.documentId,
        documentTitleB: item.documentTitleB ?? doc?.title ?? 'Paper',
      }));
    });

    res.json({
      summary,
      documents: userDocs.map((d) => ({
        ...d,
        hasVerification: latestRunByDoc.has(d.id),
      })),
      claims: filteredClaims,
      contradictions,
    });
  } catch (err) {
    console.error('[verification] GET /explorer failed:', err);
    res.status(500).json({ error: 'Failed to load evidence explorer data.' });
  }
});

const ExplorerSearchBodySchema = z.object({
  query: z.string().trim().min(2).max(1000),
  documentIds: z.array(z.number().int().positive()).max(20).optional(),
  topK: z.number().int().min(1).max(12).optional(),
  synthesize: z.boolean().optional(),
  skipCache: z.boolean().optional(),
});

/**
 * Fast semantic + keyword Evidence Explorer search powered by RAG v2 (pgvector + FTS + trigram),
 * deduplication, strict insufficient-evidence abstention, and validated source-grounded synthesis.
 */
verificationRouter.post('/explorer/search', async (req: AuthRequest, res: Response) => {
  if (!req.dbUser) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  const parsed = ExplorerSearchBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Please enter a valid evidence search query (2–1000 characters).' });
    return;
  }

  try {
    const result = await runEvidenceExplorerSearch({
      userId: req.dbUser.id,
      query: parsed.data.query,
      documentIds: parsed.data.documentIds,
      topK: parsed.data.topK,
      synthesize: parsed.data.synthesize,
      skipCache: parsed.data.skipCache,
    });
    res.json(result);
  } catch (err) {
    const msg = formatGeminiError(err);
    console.error('[verification] POST /explorer/search failed:', err);
    res.status(500).json({ error: msg });
  }
});

verificationRouter.get('/synthesis/history', async (req: AuthRequest, res: Response) => {
  if (!req.dbUser) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  try {
    const syntheses = await listSynthesisHistory(req.dbUser.id);
    res.json({ syntheses });
  } catch (err) {
    console.error('[verification] GET /synthesis/history failed:', err);
    res.status(500).json({ error: 'Failed to load synthesis history.' });
  }
});

verificationRouter.post('/synthesis', async (req: AuthRequest, res: Response) => {
  if (!req.dbUser) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (!checkRateLimit(req.dbUser.id, res)) return;

  const parsed = SynthesisBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Select 2 to 8 valid research papers to synthesize.' });
    return;
  }

  try {
    const synthesis = await runCrossPaperSynthesis({
      userId: req.dbUser.id,
      documentIds: parsed.data.documentIds,
      title: parsed.data.title,
    });
    res.json({ synthesis });
  } catch (err) {
    const msg = formatGeminiError(err);
    const code = msg.includes('at least 2') ? 400 : 500;
    console.error('[verification] POST /synthesis failed:', err);
    res.status(code).json({ error: msg });
  }
});

verificationRouter.post('/synthesis/save-gap', async (req: AuthRequest, res: Response) => {
  if (!req.dbUser) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  const parsed = SaveGapBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid research gap payload.' });
    return;
  }

  try {
    const saved = await saveSynthesisGapToLibrary({
      userId: req.dbUser.id,
      gap: parsed.data.gap,
    });
    res.status(201).json({ gap: saved });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to save research gap.';
    res.status(msg.includes('belong') ? 403 : 500).json({ error: msg });
  }
});

verificationRouter.get('/:documentId', async (req: AuthRequest, res: Response) => {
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
    const report = await getLatestVerificationReport(req.dbUser.id, docId);
    if (!report) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    res.json(report);
  } catch (err) {
    console.error('[verification] GET failed:', err);
    res.status(500).json({ error: 'Failed to load evidence verification report.' });
  }
});

verificationRouter.get('/:documentId/history', async (req: AuthRequest, res: Response) => {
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
    const runs = await db
      .select({
        id: evidenceVerificationRuns.id,
        analysisVersion: evidenceVerificationRuns.analysisVersion,
        detectedDomain: evidenceVerificationRuns.detectedDomain,
        totalClaims: evidenceVerificationRuns.totalClaims,
        directlySupportedCount: evidenceVerificationRuns.directlySupportedCount,
        partiallySupportedCount: evidenceVerificationRuns.partiallySupportedCount,
        notSupportedCount: evidenceVerificationRuns.notSupportedCount,
        insufficientEvidenceCount: evidenceVerificationRuns.insufficientEvidenceCount,
        contradictionCount: evidenceVerificationRuns.contradictionCount,
        latencyMs: evidenceVerificationRuns.latencyMs,
        createdAt: evidenceVerificationRuns.createdAt,
      })
      .from(evidenceVerificationRuns)
      .where(
        and(
          eq(evidenceVerificationRuns.documentId, docId),
          eq(evidenceVerificationRuns.userId, req.dbUser.id)
        )
      )
      .orderBy(desc(evidenceVerificationRuns.createdAt))
      .limit(15);

    res.json({ runs });
  } catch (err) {
    console.error('[verification] history failed:', err);
    res.status(500).json({ error: 'Failed to load verification history.' });
  }
});

verificationRouter.post('/:documentId/run', async (req: AuthRequest, res: Response) => {
  const docId = parseDocId(req.params.documentId);
  if (!docId) {
    res.status(400).json({ error: 'Invalid document ID.' });
    return;
  }

  const parsed = RunBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid verification request body.' });
    return;
  }

  if (!req.dbUser) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  if (!checkRateLimit(req.dbUser.id, res)) return;

  try {
    const result = await runEvidenceVerification({
      userId: req.dbUser.id,
      documentId: docId,
      force: parsed.data.force,
      domainOverride: parsed.data.domainOverride,
    });
    res.json(result);
  } catch (err) {
    const msg = formatGeminiError(err);
    const statusCode =
      msg.includes('not found') || msg.includes('access denied')
        ? 404
        : msg.includes('must complete') || msg.includes('No extracted source pages')
          ? 400
          : 500;
    console.error('[verification] POST run failed:', err);
    res.status(statusCode).json({ error: msg });
  }
});
