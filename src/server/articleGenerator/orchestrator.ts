import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  activityLogs,
  articleClaims,
  articleCriticReviews,
  articleDrafts,
  articleEvidence,
  articleExecutionLogs,
  articleRevisions,
  articleWorkflows,
} from '../../db/schema.ts';
import { formatGeminiError } from '../gemini.ts';
import { geminiArticleAgentProvider } from './agents.ts';
import {
  hasMinimumNotesContent,
  sanitizeLogMetadata,
  validateCriticOutput,
  validateResearcherOutput,
  validateWriterDraft,
} from './validator.ts';
import type {
  ArticleAgentProvider,
  ValidatedArticleClaim,
  ValidatedCriticDecision,
  ValidatedResearcherResult,
  ValidatedWriterDraft,
  WorkflowStatus,
} from './types.ts';

export const MAX_REVIEW_ROUNDS = 3;

const ACTIVE_STATUSES = new Set<WorkflowStatus>([
  'queued',
  'researching',
  'validating_evidence',
  'writing',
  'critiquing',
  'revising',
]);

// Active AbortControllers keyed by workflowId for cancellation support
const activeControllers = new Map<number, AbortController>();

export function isWorkflowActive(status: string): boolean {
  return ACTIVE_STATUSES.has(status as WorkflowStatus);
}

export function cancelWorkflowExecution(workflowId: number): boolean {
  const controller = activeControllers.get(workflowId);
  if (controller) {
    controller.abort();
    activeControllers.delete(workflowId);
    return true;
  }
  return false;
}

export class WorkflowCancelledError extends Error {
  constructor() {
    super('Workflow cancelled by user.');
    this.name = 'AbortError';
  }
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new WorkflowCancelledError();
  }
}

// ==========================================
// PURE PIPELINE RUNNER (DI-friendly for tests)
// ==========================================

export interface PipelineExecutionLogEntry {
  agentName: 'Orchestrator' | 'Researcher' | 'EvidenceValidator' | 'Writer' | 'Critic';
  status: 'started' | 'completed' | 'rejected' | 'approved' | 'failed' | 'cancelled';
  reviewRound: number;
  extractedFactsCount: number;
  articleClaimsCount: number;
  supportedClaimsCount: number;
  rejectedClaimsCount: number;
  approvalDecision: string | null;
  revisionFeedback: string | null;
  metadata: Record<string, unknown>;
  errorMessage: string | null;
  startedAt: Date;
  completedAt: Date | null;
}

export interface PipelineCallbacks {
  onStatus?: (status: WorkflowStatus, stage: string, reviewRound: number) => Promise<void> | void;
  onLog?: (entry: PipelineExecutionLogEntry) => Promise<void> | void;
  onResearcherValidated?: (result: ValidatedResearcherResult) => Promise<void> | void;
  onDraftCreated?: (params: {
    version: number;
    reviewRound: number;
    draft: ValidatedWriterDraft;
    previousFeedback: string | null;
    previousReviewRound: number | null;
    modelUsed: string;
  }) => Promise<number> | number;
  onCriticReviewed?: (params: {
    reviewRound: number;
    draftId: number;
    decision: ValidatedCriticDecision;
    modelUsed: string;
  }) => Promise<number> | number;
}

export interface PipelineOutput {
  finalStatus: 'approved' | 'needs_human_review' | 'insufficient_evidence';
  finalApproved: boolean;
  reviewRoundsCompleted: number;
  evidence: ValidatedResearcherResult;
  drafts: Array<{ version: number; reviewRound: number; draft: ValidatedWriterDraft; draftId?: number }>;
  reviews: Array<{ reviewRound: number; decision: ValidatedCriticDecision }>;
  logs: PipelineExecutionLogEntry[];
}

/**
 * Pure multi-agent state machine:
 * User Notes -> Researcher -> Evidence Validation -> Writer (initial draft, round 0)
 *   -> Critic Review (round 1..3) -> Approved OR Revision -> ... -> NEEDS_HUMAN_REVIEW
 */
export async function executeArticlePipeline(params: {
  sourceNotes: string;
  topic: string;
  targetWordCount?: number;
  maxReviewRounds?: number;
  provider: ArticleAgentProvider;
  signal?: AbortSignal;
  callbacks?: PipelineCallbacks;
}): Promise<PipelineOutput> {
  const targetWordCount = params.targetWordCount ?? 200;
  const maxRounds = Math.min(MAX_REVIEW_ROUNDS, Math.max(1, params.maxReviewRounds ?? MAX_REVIEW_ROUNDS));
  const logs: PipelineExecutionLogEntry[] = [];
  const drafts: PipelineOutput['drafts'] = [];
  const reviews: PipelineOutput['reviews'] = [];

  const emitLog = async (entry: Omit<PipelineExecutionLogEntry, 'metadata'> & { metadata?: Record<string, unknown> }) => {
    const clean: PipelineExecutionLogEntry = {
      ...entry,
      metadata: sanitizeLogMetadata(entry.metadata ?? {}),
    };
    logs.push(clean);
    await params.callbacks?.onLog?.(clean);
  };

  // Pre-check minimum notes length before invoking any LLM
  const minCheck = hasMinimumNotesContent(params.sourceNotes);
  if (!minCheck.ok) {
    const emptyEv: ValidatedResearcherResult = {
      sufficient: false,
      insufficiencyReason: minCheck.reason,
      facts: [],
      key_concepts: [],
      contradictions: [],
      missing_information: [],
      warnings: [minCheck.reason ?? 'Insufficient notes.'],
    };
    await emitLog({
      agentName: 'EvidenceValidator',
      status: 'rejected',
      reviewRound: 0,
      extractedFactsCount: 0,
      articleClaimsCount: 0,
      supportedClaimsCount: 0,
      rejectedClaimsCount: 0,
      approvalDecision: 'insufficient_evidence',
      revisionFeedback: null,
      metadata: { reason: minCheck.reason },
      errorMessage: minCheck.reason,
      startedAt: new Date(),
      completedAt: new Date(),
    });
    await params.callbacks?.onResearcherValidated?.(emptyEv);
    await params.callbacks?.onStatus?.('insufficient_evidence', 'insufficient_evidence', 0);
    return {
      finalStatus: 'insufficient_evidence',
      finalApproved: false,
      reviewRoundsCompleted: 0,
      evidence: emptyEv,
      drafts,
      reviews,
      logs,
    };
  }

  // 1) RESEARCHER AGENT
  throwIfAborted(params.signal);
  await params.callbacks?.onStatus?.('researching', 'Extracting evidence from research notes', 0);
  const resStart = new Date();
  let rawResearcher: unknown;
  try {
    rawResearcher = await params.provider.runResearcher(params.sourceNotes, params.topic, {
      signal: params.signal,
    });
  } catch (err) {
    await emitLog({
      agentName: 'Researcher',
      status: params.signal?.aborted ? 'cancelled' : 'failed',
      reviewRound: 0,
      extractedFactsCount: 0,
      articleClaimsCount: 0,
      supportedClaimsCount: 0,
      rejectedClaimsCount: 0,
      approvalDecision: null,
      revisionFeedback: null,
      metadata: { model: params.provider.modelName },
      errorMessage: err instanceof Error ? err.message : String(err),
      startedAt: resStart,
      completedAt: new Date(),
    });
    throw err;
  }

  // 2) EVIDENCE VALIDATION (must succeed before Writer executes)
  throwIfAborted(params.signal);
  await params.callbacks?.onStatus?.('validating_evidence', 'Validating extracted facts against notes', 0);
  const valStart = new Date();
  let validatedEvidence: ValidatedResearcherResult;
  try {
    validatedEvidence = validateResearcherOutput(rawResearcher, params.sourceNotes);
  } catch (err) {
    await emitLog({
      agentName: 'Researcher',
      status: 'failed',
      reviewRound: 0,
      extractedFactsCount: 0,
      articleClaimsCount: 0,
      supportedClaimsCount: 0,
      rejectedClaimsCount: 0,
      approvalDecision: null,
      revisionFeedback: null,
      metadata: { model: params.provider.modelName, stage: 'schema_validation' },
      errorMessage: err instanceof Error ? err.message : String(err),
      startedAt: resStart,
      completedAt: new Date(),
    });
    throw err;
  }

  await emitLog({
    agentName: 'Researcher',
    status: 'completed',
    reviewRound: 0,
    extractedFactsCount: validatedEvidence.facts.length,
    articleClaimsCount: 0,
    supportedClaimsCount: validatedEvidence.facts.filter((f) => f.source_verified).length,
    rejectedClaimsCount: validatedEvidence.facts.filter((f) => !f.source_verified).length,
    approvalDecision: validatedEvidence.sufficient ? 'approved' : 'insufficient_evidence',
    revisionFeedback: null,
    metadata: {
      model: params.provider.modelName,
      keyConceptsCount: validatedEvidence.key_concepts.length,
      contradictionsCount: validatedEvidence.contradictions.length,
      missingInfoCount: validatedEvidence.missing_information.length,
    },
    errorMessage: null,
    startedAt: resStart,
    completedAt: valStart,
  });

  await emitLog({
    agentName: 'EvidenceValidator',
    status: validatedEvidence.sufficient ? 'completed' : 'rejected',
    reviewRound: 0,
    extractedFactsCount: validatedEvidence.facts.length,
    articleClaimsCount: 0,
    supportedClaimsCount: validatedEvidence.facts.filter((f) => f.source_verified).length,
    rejectedClaimsCount: validatedEvidence.facts.filter((f) => !f.source_verified).length,
    approvalDecision: validatedEvidence.sufficient ? 'approved' : 'insufficient_evidence',
    revisionFeedback: null,
    metadata: { warnings: validatedEvidence.warnings },
    errorMessage: validatedEvidence.insufficiencyReason,
    startedAt: valStart,
    completedAt: new Date(),
  });

  await params.callbacks?.onResearcherValidated?.(validatedEvidence);

  if (!validatedEvidence.sufficient) {
    await params.callbacks?.onStatus?.('insufficient_evidence', 'Insufficient verified evidence', 0);
    return {
      finalStatus: 'insufficient_evidence',
      finalApproved: false,
      reviewRoundsCompleted: 0,
      evidence: validatedEvidence,
      drafts,
      reviews,
      logs,
    };
  }

  // 3) WRITER AGENT (Initial Draft = version 1, reviewRound 0)
  throwIfAborted(params.signal);
  await params.callbacks?.onStatus?.('writing', 'Writing initial evidence-backed draft', 0);
  const writeStart = new Date();
  const rawInitialDraft = await params.provider.runWriter({
    validatedEvidence,
    topic: params.topic,
    targetWordCount,
    opts: { signal: params.signal },
  });
  let currentDraft = validateWriterDraft(rawInitialDraft, validatedEvidence, targetWordCount);
  let currentDraftId = (await params.callbacks?.onDraftCreated?.({
    version: 1,
    reviewRound: 0,
    draft: currentDraft,
    previousFeedback: null,
    previousReviewRound: null,
    modelUsed: params.provider.modelName,
  })) ?? 1;
  drafts.push({ version: 1, reviewRound: 0, draft: currentDraft, draftId: currentDraftId });

  await emitLog({
    agentName: 'Writer',
    status: 'completed',
    reviewRound: 0,
    extractedFactsCount: validatedEvidence.facts.length,
    articleClaimsCount: currentDraft.summary.totalClaims,
    supportedClaimsCount: currentDraft.summary.verifiedClaims,
    rejectedClaimsCount: currentDraft.summary.unsupportedClaims,
    approvalDecision: null,
    revisionFeedback: null,
    metadata: {
      model: params.provider.modelName,
      draftVersion: 1,
      wordCount: currentDraft.word_count,
      uncertainClaims: currentDraft.summary.uncertainClaims,
      invalidRefs: currentDraft.summary.invalidRefCount,
      passedDeterministicChecks: currentDraft.summary.passedDeterministicChecks,
    },
    errorMessage: null,
    startedAt: writeStart,
    completedAt: new Date(),
  });

  // 4) CRITIC REVIEW LOOP (max 3 rounds)
  for (let round = 1; round <= maxRounds; round++) {
    throwIfAborted(params.signal);
    await params.callbacks?.onStatus?.('critiquing', `Critic reviewing draft (Round ${round}/${maxRounds})`, round);
    const criticStart = new Date();

    let rawCritic: unknown;
    try {
      rawCritic = await params.provider.runCritic({
        originalNotes: params.sourceNotes,
        validatedEvidence,
        draft: currentDraft,
        topic: params.topic,
        targetWordCount,
        reviewRound: round,
        opts: { signal: params.signal },
      });
    } catch (err) {
      await emitLog({
        agentName: 'Critic',
        status: params.signal?.aborted ? 'cancelled' : 'failed',
        reviewRound: round,
        extractedFactsCount: validatedEvidence.facts.length,
        articleClaimsCount: currentDraft.summary.totalClaims,
        supportedClaimsCount: currentDraft.summary.verifiedClaims,
        rejectedClaimsCount: currentDraft.summary.unsupportedClaims,
        approvalDecision: null,
        revisionFeedback: null,
        metadata: { model: params.provider.modelName, draftVersion: drafts.length },
        errorMessage: err instanceof Error ? err.message : String(err),
        startedAt: criticStart,
        completedAt: new Date(),
      });
      throw err;
    }

    const decision = validateCriticOutput(rawCritic, currentDraft, targetWordCount);
    reviews.push({ reviewRound: round, decision });

    await params.callbacks?.onCriticReviewed?.({
      reviewRound: round,
      draftId: currentDraftId,
      decision,
      modelUsed: params.provider.modelName,
    });

    await emitLog({
      agentName: 'Critic',
      status: decision.effective_approved ? 'approved' : 'rejected',
      reviewRound: round,
      extractedFactsCount: validatedEvidence.facts.length,
      articleClaimsCount: currentDraft.summary.totalClaims,
      supportedClaimsCount: currentDraft.summary.verifiedClaims,
      rejectedClaimsCount: currentDraft.summary.unsupportedClaims,
      approvalDecision: decision.effective_approved
        ? 'approved'
        : round >= maxRounds
          ? 'needs_human_review'
          : 'rejected',
      revisionFeedback: decision.feedback_for_writer || null,
      metadata: {
        model: params.provider.modelName,
        rawApproved: decision.raw_approved,
        effectiveApproved: decision.effective_approved,
        overallScore: decision.overall_score,
        wordCount: decision.word_count,
        wordCountOk: decision.word_count_ok,
        issueCount: decision.issues.length,
        overrideReason: decision.override_reason,
      },
      errorMessage: null,
      startedAt: criticStart,
      completedAt: new Date(),
    });

    if (decision.effective_approved) {
      await params.callbacks?.onStatus?.('approved', 'Approved by automated Critic review', round);
      return {
        finalStatus: 'approved',
        finalApproved: true,
        reviewRoundsCompleted: round,
        evidence: validatedEvidence,
        drafts,
        reviews,
        logs,
      };
    }

    if (round >= maxRounds) {
      // Never auto-approve after 3 failed review rounds
      await params.callbacks?.onStatus?.(
        'needs_human_review',
        'Escalated for human review after 3 review rounds',
        round
      );
      return {
        finalStatus: 'needs_human_review',
        finalApproved: false,
        reviewRoundsCompleted: round,
        evidence: validatedEvidence,
        drafts,
        reviews,
        logs,
      };
    }

    // 5) WRITER REVISION (incorporating Critic's feedback)
    throwIfAborted(params.signal);
    await params.callbacks?.onStatus?.('revising', `Writer revising draft from Round ${round} feedback`, round);
    const revStart = new Date();
    const rawRevised = await params.provider.runWriter({
      validatedEvidence,
      topic: params.topic,
      targetWordCount,
      criticFeedback: decision.feedback_for_writer,
      previousDraft: {
        article_text: currentDraft.article_text,
        claims: currentDraft.claims as ValidatedArticleClaim[],
      },
      issuesToFix: decision.issues,
      opts: { signal: params.signal },
    });

    currentDraft = validateWriterDraft(rawRevised, validatedEvidence, targetWordCount);
    const nextVersion = drafts.length + 1;
    currentDraftId = (await params.callbacks?.onDraftCreated?.({
      version: nextVersion,
      reviewRound: round,
      draft: currentDraft,
      previousFeedback: decision.feedback_for_writer,
      previousReviewRound: round,
      modelUsed: params.provider.modelName,
    })) ?? nextVersion;
    drafts.push({ version: nextVersion, reviewRound: round, draft: currentDraft, draftId: currentDraftId });

    await emitLog({
      agentName: 'Writer',
      status: 'completed',
      reviewRound: round,
      extractedFactsCount: validatedEvidence.facts.length,
      articleClaimsCount: currentDraft.summary.totalClaims,
      supportedClaimsCount: currentDraft.summary.verifiedClaims,
      rejectedClaimsCount: currentDraft.summary.unsupportedClaims,
      approvalDecision: null,
      revisionFeedback: decision.feedback_for_writer || null,
      metadata: {
        model: params.provider.modelName,
        draftVersion: nextVersion,
        isRevision: true,
        wordCount: currentDraft.word_count,
        passedDeterministicChecks: currentDraft.summary.passedDeterministicChecks,
      },
      errorMessage: null,
      startedAt: revStart,
      completedAt: new Date(),
    });
  }

  return {
    finalStatus: 'needs_human_review',
    finalApproved: false,
    reviewRoundsCompleted: maxRounds,
    evidence: validatedEvidence,
    drafts,
    reviews,
    logs,
  };
}

// ==========================================
// DATABASE-BACKED WORKFLOW LAUNCHER
// ==========================================

export function launchArticleWorkflow(workflowId: number, userId: number): void {
  const controller = new AbortController();
  activeControllers.set(workflowId, controller);

  void (async () => {
    let lastDraftId: number | null = null;
    let lastReviewId: number | null = null;
    const workflowStart = new Date();

    try {
      const [wf] = await db
        .select()
        .from(articleWorkflows)
        .where(and(eq(articleWorkflows.id, workflowId), eq(articleWorkflows.userId, userId)))
        .limit(1);

      if (!wf) {
        activeControllers.delete(workflowId);
        return;
      }

      await db
        .update(articleWorkflows)
        .set({ startedAt: workflowStart, updatedAt: new Date() })
        .where(eq(articleWorkflows.id, workflowId));

      await db.insert(articleExecutionLogs).values({
        workflowId,
        userId,
        agentName: 'Orchestrator',
        status: 'started',
        reviewRound: 0,
        metadata: sanitizeLogMetadata({
          targetWordCount: wf.targetWordCount,
          maxReviewRounds: wf.maxReviewRounds,
          notesLength: wf.sourceNotes.length,
        }),
        startedAt: workflowStart,
        completedAt: new Date(),
      });

      const result = await executeArticlePipeline({
        sourceNotes: wf.sourceNotes,
        topic: wf.topic,
        targetWordCount: wf.targetWordCount,
        maxReviewRounds: wf.maxReviewRounds,
        provider: geminiArticleAgentProvider,
        signal: controller.signal,
        callbacks: {
          onStatus: async (status, stage, reviewRound) => {
            await db
              .update(articleWorkflows)
              .set({
                status,
                currentStage: stage,
                currentReviewRound: reviewRound,
                updatedAt: new Date(),
              })
              .where(eq(articleWorkflows.id, workflowId));
          },
          onLog: async (entry) => {
            await db.insert(articleExecutionLogs).values({
              workflowId,
              userId,
              agentName: entry.agentName,
              status: entry.status,
              reviewRound: entry.reviewRound,
              extractedFactsCount: entry.extractedFactsCount,
              articleClaimsCount: entry.articleClaimsCount,
              supportedClaimsCount: entry.supportedClaimsCount,
              rejectedClaimsCount: entry.rejectedClaimsCount,
              approvalDecision: entry.approvalDecision,
              revisionFeedback: entry.revisionFeedback,
              metadata: entry.metadata,
              errorMessage: entry.errorMessage,
              startedAt: entry.startedAt,
              completedAt: entry.completedAt,
            });
          },
          onResearcherValidated: async (evidence) => {
            await db.transaction(async (tx) => {
              await tx
                .delete(articleEvidence)
                .where(and(eq(articleEvidence.workflowId, workflowId), eq(articleEvidence.userId, userId)));

              if (evidence.facts.length > 0) {
                await tx.insert(articleEvidence).values(
                  evidence.facts.map((f) => ({
                    workflowId,
                    userId,
                    evidenceId: f.evidence_id,
                    claim: f.claim,
                    sourceText: f.source_text,
                    sourceLocation: f.source_location,
                    confidenceBps: Math.round(f.confidence * 10000),
                    sourceVerified: f.source_verified,
                    verificationNote: f.verification_note,
                    isAmbiguous: f.is_ambiguous,
                  }))
                );
              }

              await tx
                .update(articleWorkflows)
                .set({
                  extractedFactCount: evidence.facts.length,
                  keyConcepts: evidence.key_concepts,
                  contradictions: evidence.contradictions,
                  missingInformation: evidence.missing_information,
                  errorMessage: evidence.sufficient ? null : evidence.insufficiencyReason,
                  updatedAt: new Date(),
                })
                .where(eq(articleWorkflows.id, workflowId));
            });
          },
          onDraftCreated: async ({ version, reviewRound, draft, previousFeedback, previousReviewRound, modelUsed }) => {
            const prevDraftId = lastDraftId;
            const prevRevId = lastReviewId;
            const insertedId = await db.transaction(async (tx) => {
              const [createdDraft] = await tx
                .insert(articleDrafts)
                .values({
                  workflowId,
                  userId,
                  version,
                  reviewRound,
                  articleText: draft.article_text,
                  wordCount: draft.word_count,
                  modelUsed,
                  validationSummary: draft.summary,
                })
                .returning();

              if (draft.claims.length > 0) {
                await tx.insert(articleClaims).values(
                  draft.claims.map((c) => ({
                    draftId: createdDraft.id,
                    workflowId,
                    userId,
                    claimId: c.claim_id,
                    text: c.text,
                    evidenceIds: c.evidence_ids,
                    invalidEvidenceIds: c.invalid_evidence_ids,
                    verificationStatus: c.verification_status,
                    verificationNote: c.verification_note,
                  }))
                );
              }

              if (prevDraftId && previousReviewRound !== null) {
                await tx.insert(articleRevisions).values({
                  workflowId,
                  userId,
                  fromDraftId: prevDraftId,
                  toDraftId: createdDraft.id,
                  reviewId: prevRevId,
                  reviewRound: previousReviewRound,
                  feedbackApplied: previousFeedback ?? '',
                  changeSummary: `Revised to v${version} (${draft.summary.verifiedClaims}/${draft.summary.totalClaims} claims verified, ${draft.word_count} words)`,
                });
              }

              await tx
                .update(articleWorkflows)
                .set({
                  activeDraftId: createdDraft.id,
                  totalClaimCount: draft.summary.totalClaims,
                  supportedClaimCount: draft.summary.verifiedClaims,
                  rejectedClaimCount: draft.summary.unsupportedClaims,
                  updatedAt: new Date(),
                })
                .where(eq(articleWorkflows.id, workflowId));

              return createdDraft.id;
            });

            lastDraftId = insertedId;
            return insertedId;
          },
          onCriticReviewed: async ({ reviewRound, draftId, decision, modelUsed }) => {
            const [createdReview] = await db
              .insert(articleCriticReviews)
              .values({
                workflowId,
                draftId,
                userId,
                reviewRound,
                approved: decision.raw_approved,
                effectiveApproved: decision.effective_approved,
                overallScore: decision.overall_score,
                wordCount: decision.word_count,
                wordCountOk: decision.word_count_ok,
                issues: decision.issues,
                feedbackForWriter: decision.feedback_for_writer,
                missingInformation: decision.missing_information,
                contradictions: decision.contradictions,
                modelUsed,
              })
              .returning();

            lastReviewId = createdReview.id;

            await db
              .update(articleWorkflows)
              .set({
                latestScore: decision.overall_score,
                currentReviewRound: reviewRound,
                updatedAt: new Date(),
              })
              .where(eq(articleWorkflows.id, workflowId));

            return createdReview.id;
          },
        },
      });

      await db
        .update(articleWorkflows)
        .set({
          status: result.finalStatus,
          finalApproved: result.finalApproved,
          currentReviewRound: result.reviewRoundsCompleted,
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(articleWorkflows.id, workflowId));

      await db.insert(articleExecutionLogs).values({
        workflowId,
        userId,
        agentName: 'Orchestrator',
        status: result.finalApproved
          ? 'approved'
          : result.finalStatus === 'insufficient_evidence'
            ? 'rejected'
            : 'completed',
        reviewRound: result.reviewRoundsCompleted,
        extractedFactsCount: result.evidence.facts.length,
        articleClaimsCount: result.drafts.at(-1)?.draft.summary.totalClaims ?? 0,
        supportedClaimsCount: result.drafts.at(-1)?.draft.summary.verifiedClaims ?? 0,
        rejectedClaimsCount: result.drafts.at(-1)?.draft.summary.unsupportedClaims ?? 0,
        approvalDecision: result.finalStatus,
        metadata: sanitizeLogMetadata({
          totalDrafts: result.drafts.length,
          totalReviews: result.reviews.length,
          automatedOnly: true,
        }),
        startedAt: workflowStart,
        completedAt: new Date(),
      });

      await db.insert(activityLogs).values({
        userId,
        actionType: 'article_generated',
        description:
          result.finalStatus === 'approved'
            ? `Evidence-backed article "${wf.title}" approved after ${result.reviewRoundsCompleted} Critic round(s)`
            : result.finalStatus === 'needs_human_review'
              ? `Article "${wf.title}" flagged for human review after ${result.reviewRoundsCompleted} rounds`
              : `Article "${wf.title}" halted due to insufficient evidence`,
      });
    } catch (error) {
      const isCancelled =
        controller.signal.aborted || (error instanceof Error && error.name === 'AbortError');
      const friendlyError = isCancelled ? 'Workflow cancelled by user.' : formatGeminiError(error);

      await db
        .update(articleWorkflows)
        .set({
          status: isCancelled ? 'cancelled' : 'failed',
          currentStage: isCancelled ? 'Cancelled' : 'Failed',
          finalApproved: false,
          errorMessage: friendlyError,
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(articleWorkflows.id, workflowId));

      await db.insert(articleExecutionLogs).values({
        workflowId,
        userId,
        agentName: 'Orchestrator',
        status: isCancelled ? 'cancelled' : 'failed',
        reviewRound: 0,
        approvalDecision: isCancelled ? 'cancelled' : null,
        errorMessage: friendlyError,
        metadata: {},
        startedAt: workflowStart,
        completedAt: new Date(),
      });
    } finally {
      activeControllers.delete(workflowId);
    }
  })();
}

// ==========================================
// OWNERSHIP-ENFORCED QUERY HELPERS
// ==========================================

export async function getWorkflowDetailForUser(workflowId: number, userId: number) {
  const [workflow] = await db
    .select()
    .from(articleWorkflows)
    .where(and(eq(articleWorkflows.id, workflowId), eq(articleWorkflows.userId, userId)))
    .limit(1);

  if (!workflow) return null;

  const [evidence, drafts, claims, criticReviews, revisions, executionLogs] = await Promise.all([
    db
      .select()
      .from(articleEvidence)
      .where(and(eq(articleEvidence.workflowId, workflowId), eq(articleEvidence.userId, userId)))
      .orderBy(articleEvidence.evidenceId),
    db
      .select()
      .from(articleDrafts)
      .where(and(eq(articleDrafts.workflowId, workflowId), eq(articleDrafts.userId, userId)))
      .orderBy(articleDrafts.version),
    db
      .select()
      .from(articleClaims)
      .where(and(eq(articleClaims.workflowId, workflowId), eq(articleClaims.userId, userId)))
      .orderBy(articleClaims.draftId, articleClaims.claimId),
    db
      .select()
      .from(articleCriticReviews)
      .where(and(eq(articleCriticReviews.workflowId, workflowId), eq(articleCriticReviews.userId, userId)))
      .orderBy(articleCriticReviews.reviewRound),
    db
      .select()
      .from(articleRevisions)
      .where(and(eq(articleRevisions.workflowId, workflowId), eq(articleRevisions.userId, userId)))
      .orderBy(articleRevisions.reviewRound),
    db
      .select()
      .from(articleExecutionLogs)
      .where(and(eq(articleExecutionLogs.workflowId, workflowId), eq(articleExecutionLogs.userId, userId)))
      .orderBy(articleExecutionLogs.createdAt, articleExecutionLogs.id),
  ]);

  return {
    workflow,
    evidence,
    drafts,
    claims,
    criticReviews,
    revisions,
    executionLogs,
  };
}

export async function findActiveUserWorkflow(userId: number) {
  const [active] = await db
    .select({ id: articleWorkflows.id, status: articleWorkflows.status })
    .from(articleWorkflows)
    .where(
      and(
        eq(articleWorkflows.userId, userId),
        inArray(articleWorkflows.status, [...ACTIVE_STATUSES])
      )
    )
    .orderBy(desc(articleWorkflows.createdAt))
    .limit(1);
  return active ?? null;
}
