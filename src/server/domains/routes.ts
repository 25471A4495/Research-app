import { Router, type Response } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db, isDatabaseConnectivityError, mapDbError, withDbRetry } from '../../db/index.ts';
import { hasDocumentsPrimaryDiscipline, normalizeDocumentRows } from '../dbCompat.ts';
import { documents, savedInsights } from '../../db/schema.ts';
import { requireAuth, type AuthRequest } from '../../middleware/auth.ts';
import { formatGeminiError } from '../gemini.ts';
import { isDailyQuotaError } from '../perf/resilience.ts';
import { requestTrace } from '../perf/telemetry.ts';
import { DomainAwareRetrievalService } from './domainAwareRetrievalService.ts';
import { OntologyIntegrationService } from './ontologyIntegrationService.ts';
import {
  buildDomainKnowledgeGraph,
  buildDomainTrends,
  classifyDocument,
  correctDocumentClassification,
  getAllDomainTemplates,
  getClassificationHistory,
  getDisciplineWorkspace,
  getSavedClassification,
  getSavedDomainAnalysis,
  listCrossDomainSyntheses,
  parseDocumentWithDomain,
  runCrossDomainSynthesis,
  runDisciplineAssist,
  runDomainSpecificAnalysis,
  saveDomainTemplateOverride,
} from './orchestrator.ts';
import { DISCIPLINE_CATALOG, HEALTH_SAFETY_NOTICE, normalizeDisciplineId } from './taxonomy.ts';
import { DISCIPLINE_IDS, DomainTemplateSchema, TEMPLATE_FAMILY_IDS, type DisciplineId, type TemplateFamilyId } from './types.ts';

export const domainsRouter = Router();
domainsRouter.use(requireAuth);

const rateBuckets = new Map<number, number[]>();
function checkRateLimit(userId: number, res: Response): boolean {
  const now = Date.now();
  const windowMs = 5 * 60 * 1000;
  const recent = (rateBuckets.get(userId) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= 25) {
    const requestId = requestTrace.getStore()?.requestId ?? 'unknown';
    res.status(429).json({
      error: 'Too many multidisciplinary analysis requests. Please wait briefly.',
      retryable: true,
      requestId,
    });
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

function parseDisciplineId(raw: string | string[] | undefined): DisciplineId | null {
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (!val) return null;
  return (DISCIPLINE_IDS as readonly string[]).includes(val) ? (val as DisciplineId) : null;
}

function handleDomainError(res: Response, err: unknown, fallback: string, routeLabel: string) {
  const requestId = requestTrace.getStore()?.requestId ?? 'unknown';
  const rawMsg = err instanceof Error ? err.message : String(err ?? '');
  const lower = rawMsg.toLowerCase();

  console.error(`[domains] ${routeLabel} failed`, {
    requestId,
    message: rawMsg.slice(0, 300),
  });

  if (lower.includes('not found') || lower.includes('access denied')) {
    res.status(404).json({ error: rawMsg || 'Requested resource not found.', retryable: false, requestId });
    return;
  }
  if (lower.includes('invalid discipline')) {
    res.status(400).json({ error: 'Invalid discipline ID. Choose one of the 31 supported disciplines.', retryable: false, requestId });
    return;
  }
  if (lower.includes('select 2 to 6') || lower.includes('at least 2 selected')) {
    res.status(400).json({ error: rawMsg, retryable: false, requestId });
    return;
  }
  if (lower.includes('no extracted pages')) {
    res.status(422).json({ error: rawMsg, retryable: false, requestId });
    return;
  }

  // Distinguish missing DB config / connectivity errors accurately
  if (!process.env.SQL_HOST || !process.env.SQL_DB_NAME || !process.env.SQL_USER) {
    res.status(503).json({
      error: 'PostgreSQL is not configured on the server (missing SQL_HOST, SQL_USER, or SQL_DB_NAME).',
      code: 'DB_NOT_CONFIGURED',
      retryable: false,
      requestId,
    });
    return;
  }
  if (isDatabaseConnectivityError(err)) {
    const mapped = mapDbError(err, fallback);
    res.status(mapped.status).json({ error: mapped.message, code: mapped.code, retryable: mapped.retryable, requestId });
    return;
  }

  // Quota & rate limit handling (never invite retries on exhausted daily quota!)
  if (isDailyQuotaError(err) || lower.includes('exceeded your current quota')) {
    res.status(429).json({
      error: formatGeminiError(err),
      code: 'GEMINI_QUOTA_EXHAUSTED',
      retryable: false,
      requestId,
    });
    return;
  }
  if (lower.includes('resource_exhausted') || lower.includes('429') || lower.includes('rate limit')) {
    res.status(429).json({
      error: formatGeminiError(err),
      code: 'GEMINI_RATE_LIMITED',
      retryable: true,
      requestId,
    });
    return;
  }
  if (lower.includes('timeout')) {
    res.status(504).json({
      error: 'The AI analysis timed out. Please retry with a shorter focus question.',
      code: 'AI_TIMEOUT',
      retryable: true,
      requestId,
    });
    return;
  }

  res.status(500).json({ error: formatGeminiError(err) || fallback, retryable: true, requestId });
}

const CorrectionSchema = z.object({
  primaryDomain: z.enum(DISCIPLINE_IDS),
  secondaryDomains: z.array(z.enum(DISCIPLINE_IDS)).max(5).optional(),
  subdisciplines: z.array(z.string().max(100)).max(6).optional(),
  reason: z.string().max(300).optional(),
});

const RetrieveSchema = z.object({
  query: z.string().min(2).max(600),
  discipline: z.union([z.literal('all'), z.enum(DISCIPLINE_IDS)]).optional(),
  subfield: z.string().max(100).optional(),
  documentIds: z.array(z.number().int().positive()).optional(),
  includeCrossDomain: z.boolean().optional(),
  topK: z.number().int().min(1).max(16).optional(),
});

const CrossDomainSchema = z
  .object({
    documentIds: z.array(z.number().int().positive()).max(6).optional(),
    disciplineIds: z.array(z.enum(DISCIPLINE_IDS)).max(6).optional(),
    title: z.string().max(160).optional(),
    focusQuestion: z.string().max(500).optional(),
  })
  .refine(
    (data) => (data.documentIds?.length ?? 0) >= 2 || (data.disciplineIds?.length ?? 0) >= 2,
    'Select at least 2 papers or 2 disciplines for cross-disciplinary synthesis.'
  );

const AssistSchema = z.object({
  mode: z.enum(['research_questions', 'explain_concept']),
  topic: z.string().max(300).optional(),
  documentIds: z.array(z.number().int().positive()).max(6).optional(),
});

const AnalyzeSchema = z.object({
  force: z.boolean().optional(),
  disciplineId: z.enum(DISCIPLINE_IDS).optional(),
});

domainsRouter.get('/taxonomy', (_req: AuthRequest, res: Response) => {
  res.json({
    disciplines: DISCIPLINE_CATALOG.map(
      ({
        id,
        name,
        familyId,
        groupLabel,
        description,
        subdisciplines,
        isHealthSensitive,
        defaultOntologies,
        terminology,
        analysisInstructions,
        methodologies,
        evaluationCriteria,
        relatedConcepts,
      }) => ({
        id,
        name,
        familyId,
        groupLabel,
        description,
        subdisciplines,
        isHealthSensitive,
        defaultOntologies,
        terminology,
        analysisInstructions,
        methodologies,
        evaluationCriteria,
        relatedConcepts,
        safetyNotice: isHealthSensitive ? HEALTH_SAFETY_NOTICE : '',
      })
    ),
    ontologyStandards: OntologyIntegrationService.getStandardsRegistry(),
  });
});

domainsRouter.get('/disciplines/:disciplineId', async (req: AuthRequest, res: Response) => {
  const disciplineId = parseDisciplineId(req.params.disciplineId);
  if (!disciplineId) {
    res.status(400).json({ error: 'Invalid discipline ID. Choose one of the 31 supported disciplines.', retryable: false });
    return;
  }
  if (!req.dbUser) {
    res.status(401).json({ error: 'Authentication required.', retryable: false });
    return;
  }
  try {
    const workspace = await getDisciplineWorkspace(req.dbUser.id, disciplineId);
    res.json(workspace);
  } catch (err) {
    handleDomainError(res, err, 'Failed to load discipline workspace.', `GET /disciplines/${disciplineId}`);
  }
});

domainsRouter.post('/disciplines/:disciplineId/assist', async (req: AuthRequest, res: Response) => {
  const disciplineId = parseDisciplineId(req.params.disciplineId);
  if (!disciplineId) {
    res.status(400).json({ error: 'Invalid discipline ID. Choose one of the 31 supported disciplines.', retryable: false });
    return;
  }
  if (!req.dbUser) {
    res.status(401).json({ error: 'Authentication required.', retryable: false });
    return;
  }
  if (!checkRateLimit(req.dbUser.id, res)) return;
  const parsed = AssistSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid assist request. Specify mode ("research_questions" or "explain_concept").', retryable: false });
    return;
  }
  try {
    const result = await runDisciplineAssist({
      userId: req.dbUser.id,
      disciplineId,
      mode: parsed.data.mode,
      topic: parsed.data.topic,
      documentIds: parsed.data.documentIds,
    });
    res.json({ result });
  } catch (err) {
    handleDomainError(res, err, 'Failed to run discipline intelligence assistant.', `POST /disciplines/${disciplineId}/assist`);
  }
});

domainsRouter.get('/ontology/search', (req: AuthRequest, res: Response) => {
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  const dom =
    typeof req.query.domain === 'string' && (DISCIPLINE_IDS as readonly string[]).includes(req.query.domain)
      ? (req.query.domain as DisciplineId)
      : undefined;
  res.json({
    terms: OntologyIntegrationService.searchTerms(q, dom),
    standards: OntologyIntegrationService.getStandardsRegistry(),
  });
});

domainsRouter.get('/templates', async (_req: AuthRequest, res: Response) => {
  try {
    const templates = await getAllDomainTemplates();
    res.json({ templates });
  } catch (err) {
    handleDomainError(res, err, 'Failed to load domain templates.', 'GET /templates');
  }
});

domainsRouter.put('/templates/:familyId', async (req: AuthRequest, res: Response) => {
  if (!req.dbUser) {
    res.status(401).json({ error: 'Authentication required.', retryable: false });
    return;
  }
  const familyId = Array.isArray(req.params.familyId) ? req.params.familyId[0] : req.params.familyId;
  if (!(TEMPLATE_FAMILY_IDS as readonly string[]).includes(familyId)) {
    res.status(400).json({ error: 'Invalid template family ID.', retryable: false });
    return;
  }
  const parsed = DomainTemplateSchema.safeParse({ ...req.body, familyId: familyId as TemplateFamilyId });
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid template configuration.', retryable: false });
    return;
  }
  try {
    const saved = await saveDomainTemplateOverride(req.dbUser.id, parsed.data);
    res.json({ template: saved });
  } catch (err) {
    handleDomainError(res, err, 'Failed to save domain template.', 'PUT /templates');
  }
});

domainsRouter.get('/papers', async (req: AuthRequest, res: Response) => {
  if (!req.dbUser) {
    res.status(401).json({ error: 'Authentication required.', retryable: false });
    return;
  }
  try {
    const hasPrimaryDiscipline = await hasDocumentsPrimaryDiscipline();
    const [rawDocs, analyses, classes] = await Promise.all([
      withDbRetry(() =>
        db
          .select({
            id: documents.id,
            title: documents.title,
            authors: documents.authors,
            publicationYear: documents.publicationYear,
            ...(hasPrimaryDiscipline ? { primaryDiscipline: documents.primaryDiscipline } : {}),
            secondaryDisciplines: documents.secondaryDisciplines,
            subfield: documents.subfield,
            status: documents.status,
            pageCount: documents.pageCount,
          })
          .from(documents)
          .where(eq(documents.userId, req.dbUser!.id))
          .orderBy(desc(documents.createdAt))
      ),
      withDbRetry(() =>
        db
          .select({ documentId: savedInsights.documentId })
          .from(savedInsights)
          .where(and(eq(savedInsights.userId, req.dbUser!.id), eq(savedInsights.category, 'domain_analysis')))
      ),
      withDbRetry(() =>
        db
          .select({ documentId: savedInsights.documentId, content: savedInsights.content })
          .from(savedInsights)
          .where(and(eq(savedInsights.userId, req.dbUser!.id), eq(savedInsights.category, 'domain_classification')))
      ),
    ]);
    const docs = normalizeDocumentRows(rawDocs);

    const analyzedSet = new Set(analyses.map((a) => a.documentId).filter((id): id is number => id != null));
    const classMap = new Map<number, { confidence?: number; source?: string; uncertaintyNote?: string }>();
    for (const c of classes) {
      if (c.documentId == null) continue;
      try {
        classMap.set(c.documentId, JSON.parse(c.content));
      } catch {
        // ignore
      }
    }

    res.json({
      papers: docs.map((d) => ({
        ...d,
        primaryDiscipline: normalizeDisciplineId(d.primaryDiscipline),
        secondaryDisciplines: (d.secondaryDisciplines ?? []).map((s) => normalizeDisciplineId(s)),
        hasDomainAnalysis: analyzedSet.has(d.id),
        classificationMeta: classMap.get(d.id) ?? null,
      })),
    });
  } catch (err) {
    handleDomainError(res, err, 'Failed to load multidisciplinary papers.', 'GET /papers');
  }
});

domainsRouter.post('/papers/:documentId/classify', async (req: AuthRequest, res: Response) => {
  const docId = parseDocId(req.params.documentId);
  if (!docId || !req.dbUser) {
    res.status(400).json({ error: 'Invalid document ID.', retryable: false });
    return;
  }
  if (!checkRateLimit(req.dbUser.id, res)) return;
  try {
    const classification = await classifyDocument({
      userId: req.dbUser.id,
      documentId: docId,
      useAiRefinement: req.body?.useAiRefinement !== false,
    });
    res.json({ classification });
  } catch (err) {
    handleDomainError(res, err, 'Classification failed.', 'POST /papers/:id/classify');
  }
});

domainsRouter.put('/papers/:documentId/classification', async (req: AuthRequest, res: Response) => {
  const docId = parseDocId(req.params.documentId);
  if (!docId || !req.dbUser) {
    res.status(400).json({ error: 'Invalid document ID.', retryable: false });
    return;
  }
  const parsed = CorrectionSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Please provide valid discipline IDs for correction.', retryable: false });
    return;
  }
  try {
    const classification = await correctDocumentClassification({
      userId: req.dbUser.id,
      documentId: docId,
      primaryDomain: parsed.data.primaryDomain,
      secondaryDomains: parsed.data.secondaryDomains,
      subdisciplines: parsed.data.subdisciplines,
      reason: parsed.data.reason,
    });
    res.json({ classification });
  } catch (err) {
    handleDomainError(res, err, 'Failed to update classification.', 'PUT /papers/:id/classification');
  }
});

domainsRouter.get('/papers/:documentId/classification-history', async (req: AuthRequest, res: Response) => {
  const docId = parseDocId(req.params.documentId);
  if (!docId || !req.dbUser) {
    res.status(400).json({ error: 'Invalid document ID.', retryable: false });
    return;
  }
  try {
    const [classification, history] = await Promise.all([
      getSavedClassification(req.dbUser.id, docId),
      getClassificationHistory(req.dbUser.id, docId),
    ]);
    res.json({ classification, history });
  } catch (err) {
    handleDomainError(res, err, 'Failed to load classification history.', 'GET /classification-history');
  }
});

domainsRouter.post('/papers/:documentId/parse', async (req: AuthRequest, res: Response) => {
  const docId = parseDocId(req.params.documentId);
  if (!docId || !req.dbUser) {
    res.status(400).json({ error: 'Invalid document ID.', retryable: false });
    return;
  }
  try {
    const artifacts = await parseDocumentWithDomain({ userId: req.dbUser.id, documentId: docId });
    res.json({ artifacts });
  } catch (err) {
    handleDomainError(res, err, 'Failed to parse document artifacts.', 'POST /papers/:id/parse');
  }
});

domainsRouter.get('/papers/:documentId/analysis', async (req: AuthRequest, res: Response) => {
  const docId = parseDocId(req.params.documentId);
  if (!docId || !req.dbUser) {
    res.status(400).json({ error: 'Invalid document ID.', retryable: false });
    return;
  }
  try {
    const analysis = await getSavedDomainAnalysis(req.dbUser.id, docId);
    res.json({ analysis });
  } catch (err) {
    handleDomainError(res, err, 'Failed to load domain analysis.', 'GET /papers/:id/analysis');
  }
});

domainsRouter.post('/papers/:documentId/analyze', async (req: AuthRequest, res: Response) => {
  const docId = parseDocId(req.params.documentId);
  if (!docId || !req.dbUser) {
    res.status(400).json({ error: 'Invalid document ID.', retryable: false });
    return;
  }
  if (!checkRateLimit(req.dbUser.id, res)) return;
  const parsed = AnalyzeSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid analysis request or discipline ID.', retryable: false });
    return;
  }
  try {
    const result = await runDomainSpecificAnalysis({
      userId: req.dbUser.id,
      documentId: docId,
      disciplineOverride: parsed.data.disciplineId,
      force: parsed.data.force === true,
    });
    res.json(result);
  } catch (err) {
    handleDomainError(res, err, 'Domain-specific analysis failed.', 'POST /papers/:id/analyze');
  }
});

domainsRouter.post('/retrieve', async (req: AuthRequest, res: Response) => {
  if (!req.dbUser) {
    res.status(401).json({ error: 'Authentication required.', retryable: false });
    return;
  }
  const parsed = RetrieveSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Please provide a valid search query (2–600 characters) and discipline ID.', retryable: false });
    return;
  }
  try {
    const result = await DomainAwareRetrievalService.retrieve({
      userId: req.dbUser.id,
      ...parsed.data,
    });
    res.json(result);
  } catch (err) {
    handleDomainError(res, err, 'Failed to execute domain-aware retrieval.', 'POST /retrieve');
  }
});

domainsRouter.get('/cross-domain', async (req: AuthRequest, res: Response) => {
  if (!req.dbUser) {
    res.status(401).json({ error: 'Authentication required.', retryable: false });
    return;
  }
  try {
    const syntheses = await listCrossDomainSyntheses(req.dbUser.id);
    res.json({ syntheses });
  } catch (err) {
    handleDomainError(res, err, 'Failed to load cross-domain syntheses.', 'GET /cross-domain');
  }
});

domainsRouter.post('/cross-domain/analyze', async (req: AuthRequest, res: Response) => {
  if (!req.dbUser) {
    res.status(401).json({ error: 'Authentication required.', retryable: false });
    return;
  }
  if (!checkRateLimit(req.dbUser.id, res)) return;
  const parsed = CrossDomainSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: 'Select 2 to 6 papers or 2 to 6 disciplines for cross-disciplinary synthesis.',
      retryable: false,
    });
    return;
  }
  try {
    const synthesis = await runCrossDomainSynthesis({
      userId: req.dbUser.id,
      documentIds: parsed.data.documentIds,
      disciplineIds: parsed.data.disciplineIds,
      title: parsed.data.title,
      focusQuestion: parsed.data.focusQuestion,
    });
    res.json({ synthesis });
  } catch (err) {
    handleDomainError(res, err, 'Cross-disciplinary synthesis failed.', 'POST /cross-domain/analyze');
  }
});

domainsRouter.get('/graph', async (req: AuthRequest, res: Response) => {
  if (!req.dbUser) {
    res.status(401).json({ error: 'Authentication required.', retryable: false });
    return;
  }
  try {
    const graph = await buildDomainKnowledgeGraph(req.dbUser.id);
    res.json(graph);
  } catch (err) {
    handleDomainError(res, err, 'Failed to build domain knowledge graph.', 'GET /graph');
  }
});

domainsRouter.get('/trends', async (req: AuthRequest, res: Response) => {
  if (!req.dbUser) {
    res.status(401).json({ error: 'Authentication required.', retryable: false });
    return;
  }
  try {
    const trends = await buildDomainTrends(req.dbUser.id);
    res.json(trends);
  } catch (err) {
    handleDomainError(res, err, 'Failed to compute multidisciplinary research trends.', 'GET /trends');
  }
});
