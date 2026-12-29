import { Router, type Response } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db, mapDbError } from '../../db/index.ts';
import {
  activityLogs,
  documents,
  savedInsights,
  understandxAssessments,
  understandxMessages,
  understandxPreferences,
  understandxSessions,
} from '../../db/schema.ts';
import { requireAuth, type AuthRequest } from '../../middleware/auth.ts';
import { formatGeminiError } from '../gemini.ts';
import { CORE_TECHNICAL_TERMS, getPublicLanguageRegistry } from './languages.ts';
import { UniversalLanguageService } from './languageService.ts';
import type {
  CodeSwitchingMode,
  ExplanationDepth,
  ExplanationLevel,
  ScriptMode,
  TeachingStyle,
  TechTermMode,
} from './prompts.ts';
import {
  evaluateUnderstandingAnswers,
  generateExplanation,
  generateUnderstandingQuiz,
  reExplainConcept,
  resolveExplanationLanguage,
  streamQuickTeachingExplanation,
  translateExplanation,
} from './service.ts';

export const understandxRouter = Router();
understandxRouter.use(requireAuth);

// Per-user in-memory sliding-window AI rate limiter (40 calls / 5 min)
const uxRateBuckets = new Map<string, number[]>();
function checkUxRateLimit(userId: number, res: Response): boolean {
  const key = `ux_${userId}`;
  const now = Date.now();
  const windowMs = 5 * 60 * 1000;
  const maxRequests = 40;
  const recent = (uxRateBuckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= maxRequests) {
    res.status(429).json({
      error: 'Too many explanation requests in a short window. Please pause briefly and try again.',
    });
    return false;
  }
  recent.push(now);
  uxRateBuckets.set(key, recent);
  return true;
}

function parsePositiveId(value: string | string[] | undefined): number | null {
  const raw = Array.isArray(value) ? value[0] : value;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

const levelSchema = z.enum(['beginner', 'intermediate', 'advanced', 'research']);
const scriptModeSchema = z.enum(['native', 'transliteration', 'mixed']);
const codeSwitchingModeSchema = z.enum(['off', 'on', 'auto']);
const explanationDepthSchema = z.enum(['concise', 'standard', 'deep']);
const teachingStyleSchema = z.enum(['teacher', 'socratic', 'practical', 'academic']);
const techTermModeSchema = z.enum(['keep_english', 'bilingual', 'translated']);
const reExplainModeSchema = z.enum([
  'simpler',
  'more_detail',
  'another_example',
  'technical',
  'alternative',
]);
const languageCodeSchema = z
  .string()
  .trim()
  .min(2)
  .max(12)
  .regex(/^[a-zA-Z-]+$/);

const DEFAULT_PREFERENCES = {
  preferredLanguage: 'en',
  scriptMode: 'native' as ScriptMode,
  codeSwitching: true,
  codeSwitchingMode: 'auto' as CodeSwitchingMode,
  techTermMode: 'keep_english' as TechTermMode,
  defaultLevel: 'intermediate' as ExplanationLevel,
  explanationDepth: 'standard' as ExplanationDepth,
  teachingStyle: 'teacher' as TeachingStyle,
};

async function getOrDefaultPreferences(userId: number) {
  const [pref] = await db
    .select()
    .from(understandxPreferences)
    .where(eq(understandxPreferences.userId, userId))
    .limit(1);

  if (!pref) return { ...DEFAULT_PREFERENCES };

  const csMode: CodeSwitchingMode =
    pref.codeSwitchingMode === 'off' ||
    pref.codeSwitchingMode === 'on' ||
    pref.codeSwitchingMode === 'auto'
      ? pref.codeSwitchingMode
      : pref.codeSwitching
        ? 'auto'
        : 'off';

  return {
    ...pref,
    codeSwitchingMode: csMode,
    explanationDepth: (pref.explanationDepth || 'standard') as ExplanationDepth,
    teachingStyle: (pref.teachingStyle || 'teacher') as TeachingStyle,
  };
}

// GET /api/understandx/languages — extensible universal language registry
understandxRouter.get('/languages', (_req, res) => {
  const languages = getPublicLanguageRegistry();
  res.json({
    languages,
    groups: {
      system: languages.filter((l) => l.group === 'system'),
      indian: languages.filter((l) => l.group === 'indian'),
      international: languages.filter((l) => l.group === 'international'),
    },
    coreTechTerms: CORE_TECHNICAL_TERMS,
  });
});

// POST /api/understandx/validate — deterministic language & script check
understandxRouter.post('/validate', (req, res) => {
  const parsed = z
    .object({
      text: z.string().min(1).max(20000),
      question: z.string().max(4000).optional(),
      language: languageCodeSchema,
      scriptMode: scriptModeSchema,
      techTermMode: techTermModeSchema.default('keep_english'),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid validation payload.' });
    return;
  }

  const detectedInput = UniversalLanguageService.detectInputLanguage(
    parsed.data.question ?? parsed.data.text
  );
  const scriptDecision = UniversalLanguageService.resolveOutputScript(
    parsed.data.language,
    parsed.data.scriptMode
  );
  const report = UniversalLanguageService.validateLanguageConsistency({
    text: parsed.data.text,
    question: parsed.data.question,
    languageCode: parsed.data.language,
    resolvedScript: scriptDecision.resolvedScript,
    techTermMode: parsed.data.techTermMode,
  });

  res.json({ detectedInput, scriptDecision, report });
});

// GET /api/understandx/preferences
understandxRouter.get('/preferences', async (req: AuthRequest, res) => {
  try {
    const userId = req.dbUser!.id;
    const preferences = await getOrDefaultPreferences(userId);
    res.json({ preferences });
  } catch (error) {
    console.error('GET /understandx/preferences failed:', error);
    res.status(500).json({ error: 'Failed to load UnderstandX preferences.' });
  }
});

// PUT /api/understandx/preferences
understandxRouter.put('/preferences', async (req: AuthRequest, res) => {
  try {
    const parsed = z
      .object({
        preferredLanguage: languageCodeSchema,
        scriptMode: scriptModeSchema,
        codeSwitching: z.boolean().optional(),
        codeSwitchingMode: codeSwitchingModeSchema.optional(),
        techTermMode: techTermModeSchema,
        defaultLevel: levelSchema,
        explanationDepth: explanationDepthSchema.optional(),
        teachingStyle: teachingStyleSchema.optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid preferences payload.' });
      return;
    }

    const csMode: CodeSwitchingMode =
      parsed.data.codeSwitchingMode ??
      (parsed.data.codeSwitching === undefined
        ? 'auto'
        : parsed.data.codeSwitching
          ? 'on'
          : 'off');

    const payload = {
      preferredLanguage: parsed.data.preferredLanguage,
      scriptMode: parsed.data.scriptMode,
      codeSwitching: csMode !== 'off',
      codeSwitchingMode: csMode,
      techTermMode: parsed.data.techTermMode,
      defaultLevel: parsed.data.defaultLevel,
      explanationDepth: parsed.data.explanationDepth ?? 'standard',
      teachingStyle: parsed.data.teachingStyle ?? 'teacher',
    };

    const userId = req.dbUser!.id;
    const [saved] = await db
      .insert(understandxPreferences)
      .values({ userId, ...payload, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: understandxPreferences.userId,
        set: { ...payload, updatedAt: new Date() },
      })
      .returning();

    res.json({ preferences: saved });
  } catch (error) {
    console.error('PUT /understandx/preferences failed:', error);
    const mapped = mapDbError(error, 'Failed to save preferences.');
    res.status(mapped.status).json({ error: mapped.message, retryable: mapped.retryable });
  }
});

// POST /api/understandx/preferences/reset
understandxRouter.post('/preferences/reset', async (req: AuthRequest, res) => {
  try {
    const userId = req.dbUser!.id;
    const [saved] = await db
      .insert(understandxPreferences)
      .values({ userId, ...DEFAULT_PREFERENCES, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: understandxPreferences.userId,
        set: { ...DEFAULT_PREFERENCES, updatedAt: new Date() },
      })
      .returning();

    res.json({ preferences: saved });
  } catch (error) {
    console.error('POST /understandx/preferences/reset failed:', error);
    const mapped = mapDbError(error, 'Failed to reset preferences.');
    res.status(mapped.status).json({ error: mapped.message, retryable: mapped.retryable });
  }
});

// POST /api/understandx/explain
understandxRouter.post('/explain', async (req: AuthRequest, res) => {
  try {
    const parsed = z
      .object({
        question: z.string().trim().min(2).max(4000),
        excerptContext: z.string().max(8000).optional().nullable(),
        documentId: z.number().int().positive().optional().nullable(),
        sectionLabel: z.string().trim().max(120).optional().nullable(),
        language: languageCodeSchema.default('auto'),
        scriptMode: scriptModeSchema.optional(),
        codeSwitching: z.boolean().optional(),
        codeSwitchingMode: codeSwitchingModeSchema.optional(),
        techTermMode: techTermModeSchema.optional(),
        level: levelSchema.optional(),
        explanationDepth: explanationDepthSchema.optional(),
        teachingStyle: teachingStyleSchema.optional(),
        sessionId: z.number().int().positive().optional().nullable(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Please enter a clear concept or question to explain.' });
      return;
    }

    const userId = req.dbUser!.id;
    if (!checkUxRateLimit(userId, res)) return;

    const data = parsed.data;

    if (data.documentId) {
      const [ownedDoc] = await db
        .select({ id: documents.id })
        .from(documents)
        .where(and(eq(documents.id, data.documentId), eq(documents.userId, userId)))
        .limit(1);
      if (!ownedDoc) {
        res.status(404).json({ error: 'Selected paper was not found in your workspace.' });
        return;
      }
    }

    const savedPrefs = await getOrDefaultPreferences(userId);
    const effective = UniversalLanguageService.resolveUserPreferences(savedPrefs, {
      language: data.language,
      scriptMode: data.scriptMode,
      codeSwitching: data.codeSwitching,
      codeSwitchingMode: data.codeSwitchingMode,
      techTermMode: data.techTermMode,
      level: data.level,
      explanationDepth: data.explanationDepth,
      teachingStyle: data.teachingStyle,
    });

    const { outputLanguage, detectedLanguage, detectedInfo } = await resolveExplanationLanguage(
      data.language,
      `${data.question} ${data.excerptContext ?? ''}`.trim(),
      savedPrefs.preferredLanguage
    );

    const recentMsgs = await db
      .select({ payload: understandxMessages.payload })
      .from(understandxMessages)
      .where(and(eq(understandxMessages.userId, userId), eq(understandxMessages.role, 'assistant')))
      .orderBy(desc(understandxMessages.createdAt))
      .limit(10);

    const priorConcepts = Array.from(
      new Set(
        recentMsgs
          .map((m) => m.payload?.conceptTitle)
          .filter((t): t is string => Boolean(t && t.length > 0))
      )
    ).slice(0, 8);

    let session: typeof understandxSessions.$inferSelect | undefined;
    let history: Array<{ role: string; question: string; conceptTitle?: string; summary?: string }> = [];

    if (data.sessionId) {
      const [existingSession] = await db
        .select()
        .from(understandxSessions)
        .where(
          and(eq(understandxSessions.id, data.sessionId), eq(understandxSessions.userId, userId))
        )
        .limit(1);
      if (!existingSession) {
        res.status(404).json({ error: 'Learning session not found.' });
        return;
      }
      session = existingSession;

      const sessionMsgs = await db
        .select()
        .from(understandxMessages)
        .where(
          and(
            eq(understandxMessages.sessionId, session.id),
            eq(understandxMessages.userId, userId)
          )
        )
        .orderBy(understandxMessages.createdAt);

      history = sessionMsgs.map((m) => ({
        role: m.role,
        question: m.question,
        conceptTitle: m.payload?.conceptTitle,
        summary: m.payload?.summary,
      }));
    }

    const explanation = await generateExplanation({
      userId,
      question: data.question,
      excerptContext: data.excerptContext ?? null,
      documentId: data.documentId ?? session?.documentId ?? null,
      sectionLabel: data.sectionLabel ?? session?.sectionLabel ?? null,
      language: outputLanguage,
      scriptMode: effective.scriptMode,
      codeSwitching: effective.codeSwitching,
      codeSwitchingMode: effective.codeSwitchingMode,
      techTermMode: effective.techTermMode,
      level: effective.defaultLevel,
      explanationDepth: effective.explanationDepth,
      teachingStyle: effective.teachingStyle,
      detectedInput: detectedInfo,
      history,
      priorConcepts,
    });

    const resolvedScript = explanation.qualityReport?.resolvedScript ?? effective.scriptMode;

    const { savedSession, userMessage, assistantMessage } = await db.transaction(async (tx) => {
      let currentSession = session;
      if (!currentSession) {
        const sessionTitle =
          explanation.conceptTitle?.trim() ||
          data.question.slice(0, 64) + (data.question.length > 64 ? '…' : '');
        [currentSession] = await tx
          .insert(understandxSessions)
          .values({
            userId,
            documentId: data.documentId ?? null,
            title: sessionTitle.slice(0, 120),
            sectionLabel: data.sectionLabel ?? null,
            language: outputLanguage,
            scriptMode: resolvedScript,
            level: effective.defaultLevel,
          })
          .returning();
      } else {
        [currentSession] = await tx
          .update(understandxSessions)
          .set({
            language: outputLanguage,
            scriptMode: resolvedScript,
            level: effective.defaultLevel,
            updatedAt: new Date(),
          })
          .where(and(eq(understandxSessions.id, currentSession.id), eq(understandxSessions.userId, userId)))
          .returning();
      }

      const [uMsg] = await tx
        .insert(understandxMessages)
        .values({
          sessionId: currentSession.id,
          userId,
          role: 'user',
          question: data.question,
          excerptContext: data.excerptContext ?? null,
          detectedLanguage,
          language: outputLanguage,
          scriptMode: resolvedScript,
          level: effective.defaultLevel,
          actionType: data.sessionId ? 'follow_up' : 'explain',
          payload: null,
        })
        .returning();

      const [aMsg] = await tx
        .insert(understandxMessages)
        .values({
          sessionId: currentSession.id,
          userId,
          role: 'assistant',
          question: data.question,
          excerptContext: data.excerptContext ?? null,
          detectedLanguage,
          language: outputLanguage,
          scriptMode: resolvedScript,
          level: effective.defaultLevel,
          actionType: data.sessionId ? 'follow_up' : 'explain',
          payload: explanation,
        })
        .returning();

      await tx.insert(activityLogs).values({
        userId,
        actionType: 'understandx_explain',
        description: `Explained "${explanation.conceptTitle}" (${outputLanguage}, ${resolvedScript}, ${effective.defaultLevel})`,
        documentId: data.documentId ?? null,
      });

      return { savedSession: currentSession, userMessage: uMsg, assistantMessage: aMsg };
    });
    session = savedSession;

    res.status(201).json({
      session,
      userMessage,
      assistantMessage,
      detectedLanguage,
      detectedInput: detectedInfo,
      outputLanguage,
      isTemporaryOverride: effective.isTemporaryOverride,
      qualityReport: explanation.qualityReport,
    });
  } catch (error) {
    console.error('POST /understandx/explain failed:', error);
    res.status(500).json({ error: formatGeminiError(error) });
  }
});

// POST /api/understandx/explain/stream — optional live SSE teaching preview
understandxRouter.post('/explain/stream', async (req: AuthRequest, res) => {
  const parsed = z
    .object({
      question: z.string().trim().min(2).max(4000),
      excerptContext: z.string().max(8000).optional().nullable(),
      documentId: z.number().int().positive().optional().nullable(),
      sectionLabel: z.string().trim().max(120).optional().nullable(),
      language: languageCodeSchema.default('auto'),
      scriptMode: scriptModeSchema.optional(),
      codeSwitchingMode: codeSwitchingModeSchema.optional(),
      techTermMode: techTermModeSchema.optional(),
      level: levelSchema.optional(),
      explanationDepth: explanationDepthSchema.optional(),
      teachingStyle: teachingStyleSchema.optional(),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Please enter a valid concept or question.' });
    return;
  }

  const userId = req.dbUser!.id;
  if (!checkUxRateLimit(userId, res)) return;

  const savedPrefs = await getOrDefaultPreferences(userId);
  const effective = UniversalLanguageService.resolveUserPreferences(savedPrefs, {
    language: parsed.data.language,
    scriptMode: parsed.data.scriptMode,
    codeSwitchingMode: parsed.data.codeSwitchingMode,
    techTermMode: parsed.data.techTermMode,
    level: parsed.data.level,
    explanationDepth: parsed.data.explanationDepth,
    teachingStyle: parsed.data.teachingStyle,
  });

  if (parsed.data.documentId) {
    const [ownedDoc] = await db
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.id, parsed.data.documentId), eq(documents.userId, userId)))
      .limit(1);
    if (!ownedDoc) {
      res.status(404).json({ error: 'Selected paper was not found in your workspace.' });
      return;
    }
  }

  const { outputLanguage, detectedInfo } = await resolveExplanationLanguage(
    parsed.data.language,
    `${parsed.data.question} ${parsed.data.excerptContext ?? ''}`.trim(),
    savedPrefs.preferredLanguage
  );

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
  req.on('close', () => {
    if (!res.writableEnded) abortController.abort();
  });

  sendEvent('meta', {
    outputLanguage,
    detectedInput: detectedInfo,
    resolvedScript: UniversalLanguageService.resolveOutputScript(outputLanguage, effective.scriptMode),
  });

  try {
    const streamed = await streamQuickTeachingExplanation({
      userId,
      question: parsed.data.question,
      excerptContext: parsed.data.excerptContext ?? null,
      documentId: parsed.data.documentId ?? null,
      sectionLabel: parsed.data.sectionLabel ?? null,
      language: outputLanguage,
      scriptMode: effective.scriptMode,
      codeSwitchingMode: effective.codeSwitchingMode,
      techTermMode: effective.techTermMode,
      level: effective.defaultLevel,
      explanationDepth: effective.explanationDepth,
      teachingStyle: effective.teachingStyle,
      detectedInput: detectedInfo,
      signal: abortController.signal,
      onToken: (delta) => sendEvent('token', { delta }),
    });

    sendEvent('done', {
      model: streamed.model,
      ttftMs: streamed.ttftMs,
      scriptDecision: streamed.scriptDecision,
      validation: streamed.validation,
    });
  } catch (error) {
    if (!abortController.signal.aborted) {
      sendEvent('error', { error: formatGeminiError(error) });
    }
  } finally {
    if (!res.writableEnded) res.end();
  }
});

// POST /api/understandx/follow-up
understandxRouter.post('/follow-up', async (req: AuthRequest, res) => {
  try {
    const parsed = z
      .object({
        sessionId: z.number().int().positive(),
        question: z.string().trim().min(2).max(4000),
        language: languageCodeSchema.default('auto'),
        scriptMode: scriptModeSchema.optional(),
        codeSwitching: z.boolean().optional(),
        codeSwitchingMode: codeSwitchingModeSchema.optional(),
        techTermMode: techTermModeSchema.optional(),
        level: levelSchema.optional(),
        explanationDepth: explanationDepthSchema.optional(),
        teachingStyle: teachingStyleSchema.optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Please enter a valid follow-up question.' });
      return;
    }

    const userId = req.dbUser!.id;
    if (!checkUxRateLimit(userId, res)) return;

    const data = parsed.data;
    const [session] = await db
      .select()
      .from(understandxSessions)
      .where(
        and(eq(understandxSessions.id, data.sessionId), eq(understandxSessions.userId, userId))
      )
      .limit(1);

    if (!session) {
      res.status(404).json({ error: 'Learning session not found.' });
      return;
    }

    const savedPrefs = await getOrDefaultPreferences(userId);
    const effective = UniversalLanguageService.resolveUserPreferences(savedPrefs, {
      language: data.language,
      scriptMode: data.scriptMode,
      codeSwitching: data.codeSwitching,
      codeSwitchingMode: data.codeSwitchingMode,
      techTermMode: data.techTermMode,
      level: data.level,
      explanationDepth: data.explanationDepth,
      teachingStyle: data.teachingStyle,
    });

    const sessionMsgs = await db
      .select()
      .from(understandxMessages)
      .where(
        and(eq(understandxMessages.sessionId, session.id), eq(understandxMessages.userId, userId))
      )
      .orderBy(understandxMessages.createdAt);

    const history = sessionMsgs.map((m) => ({
      role: m.role,
      question: m.question,
      conceptTitle: m.payload?.conceptTitle,
      summary: m.payload?.summary,
    }));

    const { outputLanguage, detectedLanguage, detectedInfo } = await resolveExplanationLanguage(
      data.language,
      data.question,
      session.language
    );

    const explanation = await generateExplanation({
      userId,
      question: data.question,
      documentId: session.documentId,
      sectionLabel: session.sectionLabel,
      language: outputLanguage,
      scriptMode: effective.scriptMode,
      codeSwitching: effective.codeSwitching,
      codeSwitchingMode: effective.codeSwitchingMode,
      techTermMode: effective.techTermMode,
      level: effective.defaultLevel,
      explanationDepth: effective.explanationDepth,
      teachingStyle: effective.teachingStyle,
      detectedInput: detectedInfo,
      history,
      allowCache: false,
    });

    const resolvedScript = explanation.qualityReport?.resolvedScript ?? effective.scriptMode;

    const { userMessage, assistantMessage, updatedSession } = await db.transaction(async (tx) => {
      const [uMsg] = await tx
        .insert(understandxMessages)
        .values({
          sessionId: session.id,
          userId,
          role: 'user',
          question: data.question,
          detectedLanguage,
          language: outputLanguage,
          scriptMode: resolvedScript,
          level: effective.defaultLevel,
          actionType: 'follow_up',
          payload: null,
        })
        .returning();

      const [aMsg] = await tx
        .insert(understandxMessages)
        .values({
          sessionId: session.id,
          userId,
          role: 'assistant',
          question: data.question,
          detectedLanguage,
          language: outputLanguage,
          scriptMode: resolvedScript,
          level: effective.defaultLevel,
          actionType: 'follow_up',
          payload: explanation,
        })
        .returning();

      const [uSession] = await tx
        .update(understandxSessions)
        .set({
          language: outputLanguage,
          scriptMode: resolvedScript,
          level: effective.defaultLevel,
          updatedAt: new Date(),
        })
        .where(and(eq(understandxSessions.id, session.id), eq(understandxSessions.userId, userId)))
        .returning();

      return { userMessage: uMsg, assistantMessage: aMsg, updatedSession: uSession };
    });

    res.status(201).json({
      session: updatedSession,
      userMessage,
      assistantMessage,
      detectedLanguage,
      outputLanguage,
      qualityReport: explanation.qualityReport,
    });
  } catch (error) {
    console.error('POST /understandx/follow-up failed:', error);
    res.status(500).json({ error: formatGeminiError(error) });
  }
});

// POST /api/understandx/re-explain
understandxRouter.post('/re-explain', async (req: AuthRequest, res) => {
  try {
    const parsed = z
      .object({
        messageId: z.number().int().positive(),
        mode: reExplainModeSchema,
        language: languageCodeSchema.optional(),
        scriptMode: scriptModeSchema.optional(),
        codeSwitching: z.boolean().optional(),
        codeSwitchingMode: codeSwitchingModeSchema.optional(),
        techTermMode: techTermModeSchema.optional(),
        level: levelSchema.optional(),
        explanationDepth: explanationDepthSchema.optional(),
        teachingStyle: teachingStyleSchema.optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid re-explain request.' });
      return;
    }

    const userId = req.dbUser!.id;
    if (!checkUxRateLimit(userId, res)) return;

    const [sourceMsg] = await db
      .select()
      .from(understandxMessages)
      .where(
        and(eq(understandxMessages.id, parsed.data.messageId), eq(understandxMessages.userId, userId))
      )
      .limit(1);

    if (!sourceMsg || sourceMsg.role !== 'assistant' || !sourceMsg.payload) {
      res.status(404).json({ error: 'Explanation message not found.' });
      return;
    }

    const prefs = await getOrDefaultPreferences(userId);
    const targetLang =
      parsed.data.language && parsed.data.language !== 'auto'
        ? parsed.data.language
        : sourceMsg.language;
    const targetScript = (parsed.data.scriptMode ?? sourceMsg.scriptMode) as ScriptMode;
    const targetCsMode: CodeSwitchingMode =
      parsed.data.codeSwitchingMode ??
      (parsed.data.codeSwitching !== undefined
        ? parsed.data.codeSwitching
          ? 'on'
          : 'off'
        : prefs.codeSwitchingMode);
    const targetTechMode = (parsed.data.techTermMode ?? prefs.techTermMode) as TechTermMode;
    const targetLevel = (parsed.data.level ??
      (parsed.data.mode === 'simpler'
        ? 'beginner'
        : parsed.data.mode === 'technical'
          ? 'advanced'
          : sourceMsg.level)) as ExplanationLevel;

    const explanation = await reExplainConcept({
      userId,
      originalQuestion: sourceMsg.question,
      previousExplanation: sourceMsg.payload,
      mode: parsed.data.mode,
      language: targetLang,
      scriptMode: targetScript,
      codeSwitching: targetCsMode !== 'off',
      codeSwitchingMode: targetCsMode,
      techTermMode: targetTechMode,
      level: targetLevel,
      explanationDepth: parsed.data.explanationDepth ?? prefs.explanationDepth,
      teachingStyle: parsed.data.teachingStyle ?? prefs.teachingStyle,
    });

    const resolvedScript = explanation.qualityReport?.resolvedScript ?? targetScript;

    const assistantMessage = await db.transaction(async (tx) => {
      const [aMsg] = await tx
        .insert(understandxMessages)
        .values({
          sessionId: sourceMsg.sessionId,
          userId,
          role: 'assistant',
          question: `${sourceMsg.question} [${parsed.data.mode.replace('_', ' ')}]`,
          excerptContext: sourceMsg.excerptContext,
          detectedLanguage: sourceMsg.detectedLanguage,
          language: targetLang,
          scriptMode: resolvedScript,
          level: targetLevel,
          actionType: 're_explain',
          payload: explanation,
        })
        .returning();

      await tx
        .update(understandxSessions)
        .set({ updatedAt: new Date() })
        .where(
          and(
            eq(understandxSessions.id, sourceMsg.sessionId),
            eq(understandxSessions.userId, userId)
          )
        );

      return aMsg;
    });

    res.status(201).json({ assistantMessage, qualityReport: explanation.qualityReport });
  } catch (error) {
    console.error('POST /understandx/re-explain failed:', error);
    res.status(500).json({ error: formatGeminiError(error) });
  }
});

// POST /api/understandx/translate
understandxRouter.post('/translate', async (req: AuthRequest, res) => {
  try {
    const parsed = z
      .object({
        messageId: z.number().int().positive(),
        targetLanguage: languageCodeSchema,
        scriptMode: scriptModeSchema.default('native'),
        codeSwitching: z.boolean().optional(),
        codeSwitchingMode: codeSwitchingModeSchema.optional(),
        techTermMode: techTermModeSchema.default('keep_english'),
        explanationDepth: explanationDepthSchema.optional(),
        teachingStyle: teachingStyleSchema.optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid translation request.' });
      return;
    }

    const userId = req.dbUser!.id;
    if (!checkUxRateLimit(userId, res)) return;

    const [sourceMsg] = await db
      .select()
      .from(understandxMessages)
      .where(
        and(eq(understandxMessages.id, parsed.data.messageId), eq(understandxMessages.userId, userId))
      )
      .limit(1);

    if (!sourceMsg || sourceMsg.role !== 'assistant' || !sourceMsg.payload) {
      res.status(404).json({ error: 'Explanation message not found.' });
      return;
    }

    const prefs = await getOrDefaultPreferences(userId);
    const targetLang = parsed.data.targetLanguage === 'auto' ? 'en' : parsed.data.targetLanguage;
    const csMode: CodeSwitchingMode =
      parsed.data.codeSwitchingMode ??
      (parsed.data.codeSwitching !== undefined
        ? parsed.data.codeSwitching
          ? 'on'
          : 'off'
        : prefs.codeSwitchingMode);

    const translated = await translateExplanation({
      previousExplanation: sourceMsg.payload,
      targetLanguage: targetLang,
      scriptMode: parsed.data.scriptMode,
      codeSwitching: csMode !== 'off',
      codeSwitchingMode: csMode,
      techTermMode: parsed.data.techTermMode,
      explanationDepth: parsed.data.explanationDepth ?? prefs.explanationDepth,
      teachingStyle: parsed.data.teachingStyle ?? prefs.teachingStyle,
    });

    const resolvedScript = translated.qualityReport?.resolvedScript ?? parsed.data.scriptMode;

    const assistantMessage = await db.transaction(async (tx) => {
      const [aMsg] = await tx
        .insert(understandxMessages)
        .values({
          sessionId: sourceMsg.sessionId,
          userId,
          role: 'assistant',
          question: sourceMsg.question,
          excerptContext: sourceMsg.excerptContext,
          detectedLanguage: sourceMsg.detectedLanguage,
          language: targetLang,
          scriptMode: resolvedScript,
          level: sourceMsg.level,
          actionType: 'translate',
          payload: translated,
        })
        .returning();

      await tx
        .update(understandxSessions)
        .set({ updatedAt: new Date() })
        .where(
          and(
            eq(understandxSessions.id, sourceMsg.sessionId),
            eq(understandxSessions.userId, userId)
          )
        );

      return aMsg;
    });

    res.status(201).json({ assistantMessage, qualityReport: translated.qualityReport });
  } catch (error) {
    console.error('POST /understandx/translate failed:', error);
    res.status(500).json({ error: formatGeminiError(error) });
  }
});

// POST /api/understandx/generate-quiz
understandxRouter.post('/generate-quiz', async (req: AuthRequest, res) => {
  try {
    const parsed = z
      .object({
        messageId: z.number().int().positive(),
        codeSwitching: z.boolean().optional(),
        codeSwitchingMode: codeSwitchingModeSchema.optional(),
        techTermMode: techTermModeSchema.optional(),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid quiz generation request.' });
      return;
    }

    const userId = req.dbUser!.id;
    if (!checkUxRateLimit(userId, res)) return;

    const [sourceMsg] = await db
      .select()
      .from(understandxMessages)
      .where(
        and(eq(understandxMessages.id, parsed.data.messageId), eq(understandxMessages.userId, userId))
      )
      .limit(1);

    if (!sourceMsg || sourceMsg.role !== 'assistant' || !sourceMsg.payload) {
      res.status(404).json({ error: 'Explanation message not found.' });
      return;
    }

    const prefs = await getOrDefaultPreferences(userId);
    const csMode: CodeSwitchingMode =
      parsed.data.codeSwitchingMode ??
      (parsed.data.codeSwitching !== undefined
        ? parsed.data.codeSwitching
          ? 'on'
          : 'off'
        : prefs.codeSwitchingMode);

    const questions = await generateUnderstandingQuiz({
      explanation: sourceMsg.payload,
      language: sourceMsg.language,
      scriptMode: sourceMsg.scriptMode as ScriptMode,
      codeSwitching: csMode !== 'off',
      codeSwitchingMode: csMode,
      techTermMode: (parsed.data.techTermMode ?? prefs.techTermMode) as TechTermMode,
      level: sourceMsg.level as ExplanationLevel,
    });

    const [assessment] = await db
      .insert(understandxAssessments)
      .values({
        userId,
        sessionId: sourceMsg.sessionId,
        messageId: sourceMsg.id,
        conceptTitle: sourceMsg.payload.conceptTitle,
        language: sourceMsg.language,
        level: sourceMsg.level,
        questions,
        userAnswers: {},
        feedback: [],
        score: null,
        total: questions.length,
      })
      .returning();

    res.status(201).json({ assessment });
  } catch (error) {
    console.error('POST /understandx/generate-quiz failed:', error);
    res.status(500).json({ error: formatGeminiError(error) });
  }
});

// POST /api/understandx/evaluate-answer
understandxRouter.post('/evaluate-answer', async (req: AuthRequest, res) => {
  try {
    const parsed = z
      .object({
        assessmentId: z.number().int().positive(),
        userAnswers: z.record(z.string(), z.number().int().min(0).max(10)),
      })
      .safeParse(req.body);

    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid quiz answers payload.' });
      return;
    }

    const userId = req.dbUser!.id;
    const [assessment] = await db
      .select()
      .from(understandxAssessments)
      .where(
        and(
          eq(understandxAssessments.id, parsed.data.assessmentId),
          eq(understandxAssessments.userId, userId)
        )
      )
      .limit(1);

    if (!assessment) {
      res.status(404).json({ error: 'Assessment not found.' });
      return;
    }

    const prefs = await getOrDefaultPreferences(userId);
    const evaluated = await evaluateUnderstandingAnswers({
      conceptTitle: assessment.conceptTitle,
      questions: assessment.questions,
      userAnswers: parsed.data.userAnswers,
      language: assessment.language,
      scriptMode: prefs.scriptMode as ScriptMode,
      codeSwitching: prefs.codeSwitching,
      codeSwitchingMode: prefs.codeSwitchingMode,
      techTermMode: prefs.techTermMode as TechTermMode,
    });

    const [updated] = await db
      .update(understandxAssessments)
      .set({
        userAnswers: parsed.data.userAnswers,
        feedback: evaluated.feedback,
        score: evaluated.score,
        total: evaluated.total,
        completedAt: new Date(),
      })
      .where(
        and(eq(understandxAssessments.id, assessment.id), eq(understandxAssessments.userId, userId))
      )
      .returning();

    res.json({ assessment: updated });
  } catch (error) {
    console.error('POST /understandx/evaluate-answer failed:', error);
    res.status(500).json({ error: formatGeminiError(error) });
  }
});

// GET /api/understandx/history
understandxRouter.get('/history', async (req: AuthRequest, res) => {
  try {
    const userId = req.dbUser!.id;
    const [sessions, savedMessages, assessments] = await Promise.all([
      db
        .select()
        .from(understandxSessions)
        .where(eq(understandxSessions.userId, userId))
        .orderBy(desc(understandxSessions.updatedAt))
        .limit(50),
      db
        .select()
        .from(understandxMessages)
        .where(
          and(
            eq(understandxMessages.userId, userId),
            eq(understandxMessages.role, 'assistant'),
            eq(understandxMessages.saved, true)
          )
        )
        .orderBy(desc(understandxMessages.createdAt))
        .limit(40),
      db
        .select()
        .from(understandxAssessments)
        .where(eq(understandxAssessments.userId, userId))
        .orderBy(desc(understandxAssessments.createdAt))
        .limit(25),
    ]);

    res.json({ sessions, savedMessages, assessments });
  } catch (error) {
    console.error('GET /understandx/history failed:', error);
    res.status(500).json({ error: 'Failed to load learning history.' });
  }
});

// GET /api/understandx/sessions/:id
understandxRouter.get('/sessions/:id', async (req: AuthRequest, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid session ID.' });
      return;
    }

    const userId = req.dbUser!.id;
    const [session] = await db
      .select()
      .from(understandxSessions)
      .where(and(eq(understandxSessions.id, id), eq(understandxSessions.userId, userId)))
      .limit(1);

    if (!session) {
      res.status(404).json({ error: 'Learning session not found.' });
      return;
    }

    const [sessionMessages, sessionAssessments] = await Promise.all([
      db
        .select()
        .from(understandxMessages)
        .where(
          and(eq(understandxMessages.sessionId, id), eq(understandxMessages.userId, userId))
        )
        .orderBy(understandxMessages.createdAt),
      db
        .select()
        .from(understandxAssessments)
        .where(
          and(eq(understandxAssessments.sessionId, id), eq(understandxAssessments.userId, userId))
        )
        .orderBy(understandxAssessments.createdAt),
    ]);

    res.json({ session, messages: sessionMessages, assessments: sessionAssessments });
  } catch (error) {
    console.error('GET /understandx/sessions/:id failed:', error);
    res.status(500).json({ error: 'Failed to load session.' });
  }
});

// PATCH /api/understandx/messages/:id/save
understandxRouter.patch('/messages/:id/save', async (req: AuthRequest, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid message ID.' });
      return;
    }

    const userId = req.dbUser!.id;
    const [msg] = await db
      .select()
      .from(understandxMessages)
      .where(and(eq(understandxMessages.id, id), eq(understandxMessages.userId, userId)))
      .limit(1);

    if (!msg || msg.role !== 'assistant' || !msg.payload) {
      res.status(404).json({ error: 'Explanation not found.' });
      return;
    }

    const updated = await db.transaction(async (tx) => {
      const nextSaved = !msg.saved;
      const [row] = await tx
        .update(understandxMessages)
        .set({ saved: nextSaved })
        .where(and(eq(understandxMessages.id, id), eq(understandxMessages.userId, userId)))
        .returning();

      const insightTitle = `UnderstandX: ${msg.payload!.conceptTitle.slice(0, 90)}`;
      const insightRef = `UnderstandX AI (${msg.language}, ${msg.scriptMode}, ${msg.level})`;

      if (nextSaved) {
        const [existingInsight] = await tx
          .select({ id: savedInsights.id })
          .from(savedInsights)
          .where(
            and(
              eq(savedInsights.userId, userId),
              eq(savedInsights.title, insightTitle),
              eq(savedInsights.sourceRef, insightRef)
            )
          )
          .limit(1);

        if (!existingInsight) {
          const [parentSession] = await tx
            .select({ documentId: understandxSessions.documentId })
            .from(understandxSessions)
            .where(and(eq(understandxSessions.id, msg.sessionId), eq(understandxSessions.userId, userId)))
            .limit(1);

          await tx.insert(savedInsights).values({
            userId,
            documentId: parentSession?.documentId ?? null,
            title: insightTitle,
            content: `${msg.payload!.simpleDefinition}\n\n${msg.payload!.summary}`,
            category: 'simplification',
            sourceRef: insightRef,
          });
        }
      } else {
        await tx
          .delete(savedInsights)
          .where(
            and(
              eq(savedInsights.userId, userId),
              eq(savedInsights.title, insightTitle),
              eq(savedInsights.sourceRef, insightRef)
            )
          );
      }

      return row;
    });

    res.json({ message: updated });
  } catch (error) {
    console.error('PATCH /understandx/messages/:id/save failed:', error);
    const mapped = mapDbError(error, 'Failed to update bookmark.');
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// DELETE /api/understandx/sessions/:id
understandxRouter.delete('/sessions/:id', async (req: AuthRequest, res) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid session ID.' });
      return;
    }

    const userId = req.dbUser!.id;
    const deleted = await db
      .delete(understandxSessions)
      .where(and(eq(understandxSessions.id, id), eq(understandxSessions.userId, userId)))
      .returning({ id: understandxSessions.id });

    if (deleted.length === 0) {
      res.status(404).json({ error: 'Learning session not found.' });
      return;
    }

    res.json({ ok: true });
  } catch (error) {
    console.error('DELETE /understandx/sessions/:id failed:', error);
    const mapped = mapDbError(error, 'Failed to delete session.');
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// DELETE /api/understandx/history
understandxRouter.delete('/history', async (req: AuthRequest, res) => {
  try {
    const userId = req.dbUser!.id;
    await db.transaction(async (tx) => {
      await tx.delete(understandxAssessments).where(eq(understandxAssessments.userId, userId));
      await tx.delete(understandxSessions).where(eq(understandxSessions.userId, userId));
    });
    res.json({ ok: true });
  } catch (error) {
    console.error('DELETE /understandx/history failed:', error);
    const mapped = mapDbError(error, 'Failed to clear learning history.');
    res.status(mapped.status).json({ error: mapped.message });
  }
});
