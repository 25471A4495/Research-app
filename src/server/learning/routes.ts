import { Router, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, type AuthRequest } from '../../middleware/auth.ts';
import { DISCIPLINE_CATALOG } from '../domains/taxonomy.ts';
import { formatGeminiError } from '../gemini.ts';
import { getPublicLanguageRegistry } from '../understandx/languages.ts';
import {
  askLearningAssistant,
  createLearningSession,
  deleteLearningSession,
  deleteSimplification,
  getLearnerProfile,
  getLearningSession,
  listLearningSessions,
  listSimplifications,
  saveLearningOutputToWorkspaceNotes,
  simplifyConcept,
  updateLearnerProfile,
  updateSessionSettings,
} from './orchestrator.ts';
import {
  ADAPTIVE_LEVEL_CONTRACTS,
  KnowledgeLevelSchema,
  LearningIntentSchema,
  LearningScriptModeSchema,
} from './types.ts';

export const learningEngineRouter = Router();
learningEngineRouter.use(requireAuth);

const rateBuckets = new Map<string, number[]>();
function checkLearningRateLimit(userId: number, res: Response): boolean {
  const key = `le_${userId}`;
  const now = Date.now();
  const windowMs = 5 * 60 * 1000;
  const maxRequests = 40;
  const recent = (rateBuckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= maxRequests) {
    res.status(429).json({ error: 'Too many learning requests in a short window. Please pause briefly.' });
    return false;
  }
  recent.push(now);
  rateBuckets.set(key, recent);
  return true;
}

const langSchema = z
  .string()
  .trim()
  .min(2)
  .max(12)
  .regex(/^[a-zA-Z-]+$/);

// GET /api/learning-engine/meta — levels, disciplines (reused from Stage 5), languages (reused from UnderstandX)
learningEngineRouter.get('/meta', (_req, res) => {
  res.json({
    levels: Object.values(ADAPTIVE_LEVEL_CONTRACTS),
    disciplines: [
      { id: 'interdisciplinary', name: 'Interdisciplinary', groupLabel: 'General', isHealthSensitive: false },
      ...DISCIPLINE_CATALOG.map((d) => ({
        id: d.id,
        name: d.name,
        groupLabel: d.groupLabel,
        isHealthSensitive: d.isHealthSensitive,
      })),
    ],
    languages: getPublicLanguageRegistry().filter((l) => l.code !== 'auto'),
  });
});

// GET /api/learning-engine/preferences
learningEngineRouter.get('/preferences', async (req: AuthRequest, res) => {
  const userId = req.dbUser?.id;
  if (!userId) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  try {
    res.json({ profile: await getLearnerProfile(userId) });
  } catch (err) {
    console.error('[learning] GET /preferences failed:', err);
    res.status(500).json({ error: 'Failed to load learner profile.' });
  }
});

// PUT /api/learning-engine/preferences
learningEngineRouter.put('/preferences', async (req: AuthRequest, res) => {
  const userId = req.dbUser?.id;
  if (!userId) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const parsed = z
    .object({
      knowledgeLevel: KnowledgeLevelSchema.optional(),
      academicDomain: z.string().max(100).optional(),
      preferredLanguage: langSchema.optional(),
      scriptMode: LearningScriptModeSchema.optional(),
    })
    .safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid learner preferences payload.' });
    return;
  }
  try {
    res.json({ profile: await updateLearnerProfile({ userId, ...parsed.data }) });
  } catch (err) {
    console.error('[learning] PUT /preferences failed:', err);
    res.status(500).json({ error: 'Failed to save learner preferences.' });
  }
});

// Sessions CRUD (isolated learning contexts)
learningEngineRouter.get('/sessions', async (req: AuthRequest, res) => {
  const userId = req.dbUser?.id;
  if (!userId) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  try {
    res.json({ sessions: await listLearningSessions(userId) });
  } catch (err) {
    console.error('[learning] GET /sessions failed:', err);
    res.status(500).json({ error: 'Failed to load learning sessions.' });
  }
});

learningEngineRouter.post('/sessions', async (req: AuthRequest, res) => {
  const userId = req.dbUser?.id;
  if (!userId) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const parsed = z
    .object({
      title: z.string().max(120).optional(),
      topic: z.string().max(200).optional(),
      knowledgeLevel: KnowledgeLevelSchema.optional(),
      disciplineId: z.string().max(100).optional(),
      documentIds: z.array(z.number().int().positive()).max(8).optional(),
      language: langSchema.optional(),
      scriptMode: LearningScriptModeSchema.optional(),
    })
    .safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid learning session payload.' });
    return;
  }
  try {
    res.status(201).json({ session: await createLearningSession({ userId, ...parsed.data }) });
  } catch (err) {
    console.error('[learning] POST /sessions failed:', err);
    res.status(500).json({ error: 'Failed to create learning session.' });
  }
});

learningEngineRouter.get('/sessions/:sessionId', async (req: AuthRequest, res) => {
  const userId = req.dbUser?.id;
  if (!userId) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const session = await getLearningSession(userId, String(req.params.sessionId));
  if (!session) {
    res.status(404).json({ error: 'Learning session not found.' });
    return;
  }
  res.json({ session });
});

learningEngineRouter.patch('/sessions/:sessionId/level', async (req: AuthRequest, res) => {
  const userId = req.dbUser?.id;
  if (!userId) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const parsed = z
    .object({
      knowledgeLevel: KnowledgeLevelSchema.optional(),
      language: langSchema.optional(),
      scriptMode: LearningScriptModeSchema.optional(),
      disciplineId: z.string().max(100).optional(),
      documentIds: z.array(z.number().int().positive()).max(8).optional(),
    })
    .safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid session setting update.' });
    return;
  }
  try {
    const session = await updateSessionSettings({
      userId,
      sessionId: String(req.params.sessionId),
      ...parsed.data,
    });
    res.json({ session });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to update session.';
    res.status(msg.includes('not found') ? 404 : 500).json({ error: msg });
  }
});

learningEngineRouter.delete('/sessions/:sessionId', async (req: AuthRequest, res) => {
  const userId = req.dbUser?.id;
  if (!userId) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const ok = await deleteLearningSession(userId, String(req.params.sessionId));
  if (!ok) {
    res.status(404).json({ error: 'Learning session not found.' });
    return;
  }
  res.json({ ok: true });
});

// POST /api/learning-engine/sessions/:sessionId/ask
learningEngineRouter.post('/sessions/:sessionId/ask', async (req: AuthRequest, res) => {
  const userId = req.dbUser?.id;
  if (!userId) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (!checkLearningRateLimit(userId, res)) return;

  const parsed = z
    .object({
      question: z.string().trim().min(2).max(4000),
      intent: LearningIntentSchema.optional(),
      overrideLevel: KnowledgeLevelSchema.optional(),
      overrideLanguage: langSchema.optional(),
      overrideScriptMode: LearningScriptModeSchema.optional(),
      overrideDisciplineId: z.string().max(100).optional(),
      overrideDocumentIds: z.array(z.number().int().positive()).max(8).optional(),
    })
    .safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Please enter a valid question (2–4000 characters).' });
    return;
  }
  try {
    const out = await askLearningAssistant({
      userId,
      sessionId: String(req.params.sessionId),
      ...parsed.data,
    });
    res.status(201).json(out);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('not found')) {
      res.status(404).json({ error: msg });
      return;
    }
    res.status(500).json({ error: formatGeminiError(err) });
  }
});

// Concept Simplification Engine
learningEngineRouter.post('/simplify', async (req: AuthRequest, res) => {
  const userId = req.dbUser?.id;
  if (!userId) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (!checkLearningRateLimit(userId, res)) return;

  const parsed = z
    .object({
      concept: z.string().trim().min(2).max(1200),
      knowledgeLevel: KnowledgeLevelSchema.optional(),
      disciplineId: z.string().max(100).optional(),
      documentIds: z.array(z.number().int().positive()).max(8).optional(),
      language: langSchema.optional(),
      scriptMode: LearningScriptModeSchema.optional(),
      persist: z.boolean().optional(),
    })
    .safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Please provide a concept or term to simplify.' });
    return;
  }
  try {
    const result = await simplifyConcept({ userId, ...parsed.data });
    res.status(201).json({ simplification: result });
  } catch (err) {
    res.status(500).json({ error: formatGeminiError(err) });
  }
});

learningEngineRouter.get('/simplifications', async (req: AuthRequest, res) => {
  const userId = req.dbUser?.id;
  if (!userId) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  try {
    res.json({ simplifications: await listSimplifications(userId) });
  } catch (err) {
    console.error('[learning] GET /simplifications failed:', err);
    res.status(500).json({ error: 'Failed to load simplified concepts.' });
  }
});

learningEngineRouter.delete('/simplifications/:id', async (req: AuthRequest, res) => {
  const userId = req.dbUser?.id;
  if (!userId) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const ok = await deleteSimplification(userId, String(req.params.id));
  if (!ok) {
    res.status(404).json({ error: 'Saved simplification not found.' });
    return;
  }
  res.json({ ok: true });
});

// Save explanation/simplification straight into Stage 6 Research Workspace Notes
learningEngineRouter.post('/save-to-notes', async (req: AuthRequest, res) => {
  const userId = req.dbUser?.id;
  if (!userId) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const parsed = z
    .object({
      title: z.string().trim().min(2).max(160),
      content: z.string().trim().min(5).max(20000),
      documentId: z.number().int().positive().nullable().optional(),
    })
    .safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Title and note content are required.' });
    return;
  }
  try {
    const note = await saveLearningOutputToWorkspaceNotes({ userId, ...parsed.data });
    res.status(201).json({ note });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to save note.';
    res.status(msg.includes('not found') ? 404 : 500).json({ error: msg });
  }
});
