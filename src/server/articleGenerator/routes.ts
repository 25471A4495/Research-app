import { Router, type Response } from 'express';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { db, mapDbError } from '../../db/index.ts';
import {
  activityLogs,
  analysisResults,
  articleExecutionLogs,
  articleWorkflows,
  documents,
  savedInsights,
} from '../../db/schema.ts';
import { requireAuth, type AuthRequest } from '../../middleware/auth.ts';
import {
  cancelWorkflowExecution,
  findActiveUserWorkflow,
  getWorkflowDetailForUser,
  isWorkflowActive,
  launchArticleWorkflow,
  MAX_REVIEW_ROUNDS,
} from './orchestrator.ts';
import { hasMinimumNotesContent, sanitizeLogMetadata } from './validator.ts';

export const articleGeneratorRouter = Router();
articleGeneratorRouter.use(requireAuth);

// Lightweight per-user workflow launch rate limiter (10 workflows / 10 min)
const launchBuckets = new Map<string, number[]>();
function checkLaunchRateLimit(userId: number, res: Response): boolean {
  const key = `art_${userId}`;
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const maxLaunches = 10;
  const recent = (launchBuckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= maxLaunches) {
    res.status(429).json({
      error: 'Too many article generation workflows started recently. Please wait a few minutes.',
    });
    return false;
  }
  recent.push(now);
  launchBuckets.set(key, recent);
  return true;
}

function parsePositiveId(raw: string | undefined): number | null {
  if (!raw || !/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

const createWorkflowSchema = z.object({
  title: z.string().trim().min(2).max(160).optional(),
  topic: z.string().trim().max(300).optional().default(''),
  sourceNotes: z.string().trim().max(40_000),
  sourceDocumentIds: z.array(z.number().int().positive()).max(10).optional().default([]),
  targetWordCount: z.number().int().min(150).max(300).optional().default(200),
  idempotencyKey: z.string().trim().min(8).max(120).optional(),
});

const humanReviewSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  note: z.string().trim().max(1500).optional().default(''),
});

/**
 * GET /api/articles/workflows
 * Lists all workflows owned by the authenticated user.
 */
articleGeneratorRouter.get('/workflows', async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.dbUser!.id;
    const rows = await db
      .select({
        id: articleWorkflows.id,
        title: articleWorkflows.title,
        topic: articleWorkflows.topic,
        targetWordCount: articleWorkflows.targetWordCount,
        status: articleWorkflows.status,
        currentStage: articleWorkflows.currentStage,
        currentReviewRound: articleWorkflows.currentReviewRound,
        maxReviewRounds: articleWorkflows.maxReviewRounds,
        finalApproved: articleWorkflows.finalApproved,
        humanReviewStatus: articleWorkflows.humanReviewStatus,
        extractedFactCount: articleWorkflows.extractedFactCount,
        totalClaimCount: articleWorkflows.totalClaimCount,
        supportedClaimCount: articleWorkflows.supportedClaimCount,
        rejectedClaimCount: articleWorkflows.rejectedClaimCount,
        latestScore: articleWorkflows.latestScore,
        errorMessage: articleWorkflows.errorMessage,
        startedAt: articleWorkflows.startedAt,
        completedAt: articleWorkflows.completedAt,
        createdAt: articleWorkflows.createdAt,
        updatedAt: articleWorkflows.updatedAt,
      })
      .from(articleWorkflows)
      .where(eq(articleWorkflows.userId, userId))
      .orderBy(desc(articleWorkflows.createdAt))
      .limit(50);

    res.json({ workflows: rows });
  } catch (error) {
    console.error('GET /api/articles/workflows failed:', error);
    res.status(500).json({ error: 'Failed to load article workflows.' });
  }
});

/**
 * GET /api/articles/importable-sources
 * Lists completed papers & saved insights belonging to the user so they can
 * import real research notes into the article generator editor.
 */
articleGeneratorRouter.get('/importable-sources', async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.dbUser!.id;
    const [docs, analyses, insights] = await Promise.all([
      db
        .select({
          id: documents.id,
          title: documents.title,
          abstract: documents.abstract,
          publicationYear: documents.publicationYear,
          authors: documents.authors,
        })
        .from(documents)
        .where(and(eq(documents.userId, userId), eq(documents.status, 'completed')))
        .orderBy(desc(documents.updatedAt))
        .limit(40),
      db
        .select({
          documentId: analysisResults.documentId,
          researchProblem: analysisResults.researchProblem,
          methodology: analysisResults.methodology,
          results: analysisResults.results,
          limitations: analysisResults.limitations,
        })
        .from(analysisResults)
        .where(eq(analysisResults.userId, userId))
        .limit(40),
      db
        .select({
          id: savedInsights.id,
          documentId: savedInsights.documentId,
          title: savedInsights.title,
          content: savedInsights.content,
          sourceRef: savedInsights.sourceRef,
        })
        .from(savedInsights)
        .where(eq(savedInsights.userId, userId))
        .orderBy(desc(savedInsights.createdAt))
        .limit(40),
    ]);

    const analysisMap = new Map(analyses.map((a) => [a.documentId, a]));

    const papers = docs.map((d) => {
      const a = analysisMap.get(d.id);
      const chunks: string[] = [];
      chunks.push(`Paper Title: ${d.title}`);
      if (d.authors?.length) chunks.push(`Authors: ${d.authors.join(', ')}`);
      if (d.publicationYear) chunks.push(`Year: ${d.publicationYear}`);
      if (d.abstract?.trim()) chunks.push(`Abstract:\n${d.abstract.trim()}`);
      if (a?.researchProblem?.trim()) chunks.push(`Research Problem:\n${a.researchProblem.trim()}`);
      if (a?.methodology?.trim()) chunks.push(`Methodology:\n${a.methodology.trim()}`);
      if (a?.results?.trim()) chunks.push(`Results:\n${a.results.trim()}`);
      if (a?.limitations?.length) {
        chunks.push(`Limitations:\n- ${a.limitations.join('\n- ')}`);
      }
      return {
        id: d.id,
        title: d.title,
        publicationYear: d.publicationYear,
        content: chunks.join('\n\n'),
      };
    });

    res.json({ papers, insights });
  } catch (error) {
    console.error('GET /api/articles/importable-sources failed:', error);
    res.status(500).json({ error: 'Failed to load importable research content.' });
  }
});

/**
 * POST /api/articles/workflows
 * Creates and launches a new multi-agent article generation workflow.
 */
articleGeneratorRouter.post('/workflows', async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.dbUser!.id;
    const parsed = createWorkflowSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid article generation request.',
      });
      return;
    }

    const { sourceNotes, topic, targetWordCount, sourceDocumentIds, idempotencyKey } = parsed.data;
    const minCheck = hasMinimumNotesContent(sourceNotes);
    if (!minCheck.ok) {
      res.status(400).json({ error: minCheck.reason });
      return;
    }

    // Deduplicate explicit idempotency key submissions
    if (idempotencyKey) {
      const [existing] = await db
        .select({ id: articleWorkflows.id, status: articleWorkflows.status })
        .from(articleWorkflows)
        .where(
          and(
            eq(articleWorkflows.userId, userId),
            eq(articleWorkflows.idempotencyKey, idempotencyKey)
          )
        )
        .limit(1);
      if (existing) {
        const detail = await getWorkflowDetailForUser(existing.id, userId);
        res.status(200).json({ duplicate: true, ...detail });
        return;
      }
    }

    // Prevent concurrent duplicate runs for the same user
    const active = await findActiveUserWorkflow(userId);
    if (active) {
      res.status(409).json({
        error: 'An article generation workflow is already running. Please wait for it to finish or cancel it first.',
        activeWorkflowId: active.id,
      });
      return;
    }

    if (!checkLaunchRateLimit(userId, res)) return;

    let verifiedSourceDocIds: number[] = [];
    if (sourceDocumentIds.length > 0) {
      const owned = await db
        .select({ id: documents.id })
        .from(documents)
        .where(and(eq(documents.userId, userId), inArray(documents.id, sourceDocumentIds)));
      verifiedSourceDocIds = owned.map((d) => d.id);
    }

    const derivedTitle =
      parsed.data.title ||
      (topic ? topic.slice(0, 90) : sourceNotes.split('\n')[0].trim().slice(0, 80)) ||
      'Untitled Evidence-Backed Article';

    const [created] = await db
      .insert(articleWorkflows)
      .values({
        userId,
        title: derivedTitle,
        topic,
        sourceNotes,
        sourceDocumentIds: verifiedSourceDocIds,
        targetWordCount,
        status: 'queued',
        currentStage: 'Queued for Researcher Agent',
        currentReviewRound: 0,
        maxReviewRounds: MAX_REVIEW_ROUNDS,
        finalApproved: false,
        idempotencyKey: idempotencyKey ?? null,
      })
      .returning();

    // Execute sequentially in background so HTTP response returns immediately
    launchArticleWorkflow(created.id, userId);

    const detail = await getWorkflowDetailForUser(created.id, userId);
    res.status(202).json(detail);
  } catch (error) {
    console.error('POST /api/articles/workflows failed:', error);
    const mapped = mapDbError(error, 'Failed to start article generation workflow.');
    res.status(mapped.status).json({ error: mapped.message, retryable: mapped.retryable });
  }
});

/**
 * GET /api/articles/workflows/:id
 * Returns full workflow state, evidence, drafts, claims, critic reviews, revisions, and execution logs.
 */
articleGeneratorRouter.get('/workflows/:id', async (req: AuthRequest, res: Response) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid workflow ID.' });
      return;
    }
    const detail = await getWorkflowDetailForUser(id, req.dbUser!.id);
    if (!detail) {
      res.status(404).json({ error: 'Workflow not found.' });
      return;
    }
    res.json(detail);
  } catch (error) {
    console.error('GET /api/articles/workflows/:id failed:', error);
    res.status(500).json({ error: 'Failed to load workflow details.' });
  }
});

/**
 * POST /api/articles/workflows/:id/cancel
 * Cancels an active workflow belonging to the authenticated user.
 */
articleGeneratorRouter.post('/workflows/:id/cancel', async (req: AuthRequest, res: Response) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid workflow ID.' });
      return;
    }
    const userId = req.dbUser!.id;
    const [wf] = await db
      .select()
      .from(articleWorkflows)
      .where(and(eq(articleWorkflows.id, id), eq(articleWorkflows.userId, userId)))
      .limit(1);

    if (!wf) {
      res.status(404).json({ error: 'Workflow not found.' });
      return;
    }
    if (!isWorkflowActive(wf.status)) {
      res.status(400).json({ error: 'This workflow is no longer running.' });
      return;
    }

    const abortedInMemory = cancelWorkflowExecution(id);
    if (!abortedInMemory) {
      // Stale/interrupted record cleanup
      await db
        .update(articleWorkflows)
        .set({
          status: 'cancelled',
          currentStage: 'Cancelled',
          finalApproved: false,
          errorMessage: 'Workflow cancelled by user.',
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(and(eq(articleWorkflows.id, id), eq(articleWorkflows.userId, userId)));

      await db.insert(articleExecutionLogs).values({
        workflowId: id,
        userId,
        agentName: 'Orchestrator',
        status: 'cancelled',
        reviewRound: wf.currentReviewRound,
        approvalDecision: 'cancelled',
        metadata: sanitizeLogMetadata({ reason: 'user_cancel_stale_workflow' }),
        startedAt: new Date(),
        completedAt: new Date(),
      });
    }

    const detail = await getWorkflowDetailForUser(id, userId);
    res.json(detail);
  } catch (error) {
    console.error('POST /api/articles/workflows/:id/cancel failed:', error);
    res.status(500).json({ error: 'Failed to cancel workflow.' });
  }
});

/**
 * POST /api/articles/workflows/:id/human-review
 * Records an explicit human review decision (separate from automated Critic verification).
 */
articleGeneratorRouter.post('/workflows/:id/human-review', async (req: AuthRequest, res: Response) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid workflow ID.' });
      return;
    }
    const parsed = humanReviewSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid human review payload.' });
      return;
    }

    const userId = req.dbUser!.id;
    const [wf] = await db
      .select()
      .from(articleWorkflows)
      .where(and(eq(articleWorkflows.id, id), eq(articleWorkflows.userId, userId)))
      .limit(1);

    if (!wf) {
      res.status(404).json({ error: 'Workflow not found.' });
      return;
    }
    if (isWorkflowActive(wf.status)) {
      res.status(400).json({ error: 'Wait until the workflow finishes before recording a human review.' });
      return;
    }

    const now = new Date();
    await db.transaction(async (tx) => {
      await tx
        .update(articleWorkflows)
        .set({
          humanReviewStatus: parsed.data.decision,
          humanReviewNote: parsed.data.note || null,
          humanReviewedAt: now,
          updatedAt: now,
        })
        .where(and(eq(articleWorkflows.id, id), eq(articleWorkflows.userId, userId)));

      await tx.insert(articleExecutionLogs).values({
        workflowId: id,
        userId,
        agentName: 'HumanReview',
        status: parsed.data.decision,
        reviewRound: wf.currentReviewRound,
        articleClaimsCount: wf.totalClaimCount,
        supportedClaimsCount: wf.supportedClaimCount,
        rejectedClaimsCount: wf.rejectedClaimCount,
        approvalDecision: `human_${parsed.data.decision}`,
        revisionFeedback: parsed.data.note || null,
        metadata: sanitizeLogMetadata({ automatedFinalApproved: wf.finalApproved }),
        startedAt: now,
        completedAt: now,
      });

      await tx.insert(activityLogs).values({
        userId,
        actionType: 'article_human_review',
        description: `Human review marked "${wf.title}" as ${parsed.data.decision}`,
      });
    });

    const detail = await getWorkflowDetailForUser(id, userId);
    res.json(detail);
  } catch (error) {
    console.error('POST /api/articles/workflows/:id/human-review failed:', error);
    const mapped = mapDbError(error, 'Failed to save human review.');
    res.status(mapped.status).json({ error: mapped.message });
  }
});

/**
 * DELETE /api/articles/workflows/:id
 * Deletes a workflow and all its cascaded evidence, drafts, claims, reviews, revisions, and logs.
 */
articleGeneratorRouter.delete('/workflows/:id', async (req: AuthRequest, res: Response) => {
  try {
    const id = parsePositiveId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid workflow ID.' });
      return;
    }
    const userId = req.dbUser!.id;
    const [wf] = await db
      .select({ id: articleWorkflows.id, status: articleWorkflows.status })
      .from(articleWorkflows)
      .where(and(eq(articleWorkflows.id, id), eq(articleWorkflows.userId, userId)))
      .limit(1);

    if (!wf) {
      res.status(404).json({ error: 'Workflow not found.' });
      return;
    }

    if (isWorkflowActive(wf.status)) {
      cancelWorkflowExecution(id);
    }

    await db
      .delete(articleWorkflows)
      .where(and(eq(articleWorkflows.id, id), eq(articleWorkflows.userId, userId)));

    res.json({ deleted: true, id });
  } catch (error) {
    console.error('DELETE /api/articles/workflows/:id failed:', error);
    res.status(500).json({ error: 'Failed to delete workflow.' });
  }
});
