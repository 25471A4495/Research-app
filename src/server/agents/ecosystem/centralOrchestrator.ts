import crypto from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../../db/index.ts';
import { activityLogs, savedInsights } from '../../../db/schema.ts';
import { buildVerifiedProvenanceEnvelope } from '../../integration/contracts.ts';
import { isRetryableError } from '../../perf/resilience.ts';
import { UniversalLanguageService } from '../../understandx/languageService.ts';
import {
  AGENT_CATALOG,
  AGENT_MAP,
  ExecutionBudgetSchema,
  type AgentConflictItem,
  type AgentEvidenceRef,
  type AgentId,
  type AgentTaskStatus,
  type ApprovalGate,
  type CreateOrchestratorTaskInput,
  type ExecutionBudget,
  type OrchestratorAuditEvent,
  type OrchestratorStep,
  type OrchestratorTask,
} from './protocol.ts';
import { invokeSpecializedAgent } from './specialists.ts';

const CAT_AGENT_TASK = 'agent_task';
const MAX_CONCURRENT_TASKS = 3;
const MAX_AGENT_INVOCATIONS_PER_TASK = 12;

const activeControllers = new Map<string, AbortController>();
const taskQueue: Array<{ taskId: string; userId: number }> = [];
let activeRunning = 0;

function safeParse<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function hashRequest(userId: number, input: CreateOrchestratorTaskInput): string {
  const payload = JSON.stringify({
    userId,
    prompt: input.prompt.trim().toLowerCase(),
    docIds: [...new Set(input.documentIds)].sort((a, b) => a - b),
    agents: input.requestedAgents ? [...new Set(input.requestedAgents)].sort() : null,
    mode: input.executionMode,
  });
  return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 24);
}

async function auditDbLog(userId: number, actionType: string, description: string, docId?: number | null) {
  try {
    await db.insert(activityLogs).values({
      userId,
      actionType,
      description: description.slice(0, 500),
      documentId: docId ?? null,
    });
  } catch {
    // Audit DB write failure must never crash orchestrator state machine
  }
}

async function persistTask(task: OrchestratorTask): Promise<void> {
  task.updatedAt = new Date().toISOString();
  const title = `Agent Task [${task.status}]: ${task.prompt.slice(0, 88)}`;
  const serialized = JSON.stringify(task);

  const [existing] = await db
    .select({ id: savedInsights.id })
    .from(savedInsights)
    .where(
      and(
        eq(savedInsights.userId, task.userId),
        eq(savedInsights.category, CAT_AGENT_TASK),
        eq(savedInsights.sourceRef, task.id)
      )
    )
    .limit(1);

  if (existing) {
    await db
      .update(savedInsights)
      .set({ title, content: serialized })
      .where(eq(savedInsights.id, existing.id));
  } else {
    await db.insert(savedInsights).values({
      userId: task.userId,
      documentId: task.authorizedDocumentIds[0] ?? null,
      title,
      content: serialized,
      category: CAT_AGENT_TASK,
      sourceRef: task.id,
    });
  }
}

// =============================================================================
// CONSEQUENTIAL ACTION / APPROVAL GATE DETECTION
// =============================================================================

const APPROVAL_PATTERNS: Array<{
  regex: RegExp;
  actionType: ApprovalGate['actionType'];
  description: string;
}> = [
  {
    regex: /\b(publish|upload publicly|post to|submit paper|submit manuscript|email journal)\b/i,
    actionType: 'external_publish',
    description: 'External publishing or manuscript submission requires explicit researcher confirmation.',
  },
  {
    regex: /\b(share document|invite collaborator|send to colleague|make public)\b/i,
    actionType: 'share_document',
    description: 'Sharing documents or granting external access requires explicit researcher approval.',
  },
  {
    regex: /\b(delete all|permanently delete|wipe library|remove papers|erase data)\b/i,
    actionType: 'delete_data',
    description: 'Destructive deletion operations are blocked unless explicitly approved by the account owner.',
  },
  {
    regex: /\b(reindex all|re-index everything|bulk embed all)\b/i,
    actionType: 'expensive_operation',
    description: 'Bulk embedding/re-indexing consumes substantial AI quota and requires explicit confirmation.',
  },
];

export function detectApprovalGate(prompt: string): ApprovalGate | null {
  for (const rule of APPROVAL_PATTERNS) {
    if (rule.regex.test(prompt)) {
      return {
        id: `apr_${crypto.randomBytes(6).toString('hex')}`,
        actionType: rule.actionType,
        description: rule.description,
        status: 'pending',
        requestedAt: new Date().toISOString(),
      };
    }
  }
  return null;
}

// =============================================================================
// INTELLIGENT PLANNER & DAG DEPENDENCY ORDERING (WITH CYCLE PREVENTION)
// =============================================================================

const CANONICAL_STAGE_ORDER: AgentId[] = [
  'domain_specialist',
  'research_discovery',
  'ml_dl_research',
  'literature_review',
  'evidence_verification',
  'research_gap_discovery',
  'scientific_writing',
  'citation_reference',
  'learning_tutor',
];

export interface ExecutionPlanPreview {
  detectedIntent: string;
  language: string;
  scriptMode: 'native' | 'transliteration' | 'mixed';
  selectedAgents: AgentId[];
  rationale: string;
  approvalGate: ApprovalGate | null;
  steps: Array<{
    stepId: string;
    agentId: AgentId;
    agentName: string;
    title: string;
    objective: string;
    dependsOn: string[];
    requiredOutputSchema: string;
  }>;
}

export function buildExecutionPlan(input: CreateOrchestratorTaskInput): ExecutionPlanPreview {
  const lower = input.prompt.toLowerCase();
  const detectedLang = input.language
    ? input.language.toLowerCase()
    : UniversalLanguageService.detectInputLanguage(input.prompt).code;
  const resolvedLang = detectedLang === 'auto' ? 'en' : detectedLang;

  const selected = new Set<AgentId>();

  if (input.requestedAgents && input.requestedAgents.length > 0) {
    for (const a of input.requestedAgents) selected.add(a);
  } else {
    for (const spec of AGENT_CATALOG) {
      if (spec.triggerKeywords.some((kw) => lower.includes(kw))) {
        selected.add(spec.id);
      }
    }
    // Always add sensible cross-agent grounding when complex goals are requested
    if (selected.has('scientific_writing') && !selected.has('evidence_verification') && input.documentIds.length > 0) {
      selected.add('evidence_verification');
    }
    if (selected.has('scientific_writing') && !selected.has('citation_reference') && input.documentIds.length > 0) {
      selected.add('citation_reference');
    }
    if (selected.has('literature_review') && !selected.has('citation_reference') && input.documentIds.length > 0) {
      selected.add('citation_reference');
    }
    if (selected.has('literature_review') && !selected.has('evidence_verification') && input.documentIds.length > 0) {
      selected.add('evidence_verification');
    }
    // Default multidisciplinary research workflow if prompt is broad/ambiguous
    if (selected.size === 0) {
      selected.add('domain_specialist');
      selected.add('research_discovery');
      if (input.documentIds.length >= 2) selected.add('literature_review');
      if (input.documentIds.length >= 1) selected.add('evidence_verification');
    }
  }

  const maxSteps = input.budget?.maxSteps ?? 6;
  const orderedAgents = CANONICAL_STAGE_ORDER.filter((id) => selected.has(id)).slice(0, maxSteps);

  // Build explicit DAG dependencies based on canonical data-flow
  const stepIdByAgent = new Map<AgentId, string>();
  orderedAgents.forEach((agentId, idx) => stepIdByAgent.set(agentId, `step_${idx + 1}_${agentId}`));

  const getDeps = (agentId: AgentId): string[] => {
    const deps: string[] = [];
    const has = (id: AgentId) => stepIdByAgent.has(id);
    if (agentId === 'literature_review') {
      if (has('domain_specialist')) deps.push(stepIdByAgent.get('domain_specialist')!);
      if (has('research_discovery')) deps.push(stepIdByAgent.get('research_discovery')!);
    } else if (agentId === 'evidence_verification') {
      if (has('literature_review')) deps.push(stepIdByAgent.get('literature_review')!);
      else if (has('research_discovery')) deps.push(stepIdByAgent.get('research_discovery')!);
    } else if (agentId === 'research_gap_discovery') {
      if (has('literature_review')) deps.push(stepIdByAgent.get('literature_review')!);
      if (has('evidence_verification')) deps.push(stepIdByAgent.get('evidence_verification')!);
    } else if (agentId === 'scientific_writing') {
      if (has('literature_review')) deps.push(stepIdByAgent.get('literature_review')!);
      if (has('evidence_verification')) deps.push(stepIdByAgent.get('evidence_verification')!);
      if (has('research_gap_discovery')) deps.push(stepIdByAgent.get('research_gap_discovery')!);
    } else if (agentId === 'citation_reference') {
      if (has('literature_review')) deps.push(stepIdByAgent.get('literature_review')!);
    } else if (agentId === 'learning_tutor') {
      if (has('domain_specialist')) deps.push(stepIdByAgent.get('domain_specialist')!);
    }
    return deps;
  };

  const steps = orderedAgents.map((agentId) => {
    const spec = AGENT_MAP.get(agentId)!;
    return {
      stepId: stepIdByAgent.get(agentId)!,
      agentId,
      agentName: spec.name,
      title: spec.name,
      objective: spec.shortRole,
      dependsOn: getDeps(agentId),
      requiredOutputSchema: spec.requiredOutputSchema,
    };
  });

  // Topological cycle assertion (defensive loop prevention)
  assertAcyclicPlan(steps);

  const detectedIntent = orderedAgents.includes('scientific_writing')
    ? 'evidence_grounded_writing'
    : orderedAgents.includes('literature_review')
      ? 'multi_paper_literature_review'
      : orderedAgents.includes('evidence_verification')
        ? 'claim_evidence_verification'
        : orderedAgents.includes('ml_dl_research')
          ? 'ml_dl_method_analysis'
          : orderedAgents.includes('learning_tutor')
            ? 'adaptive_learning_tutoring'
            : orderedAgents.includes('citation_reference')
              ? 'citation_formatting_validation'
              : 'research_discovery_and_framing';

  const approvalGate = detectApprovalGate(input.prompt);
  const rationale =
    `Selected ${orderedAgents.length} specialist agent(s) (${orderedAgents.map((id) => AGENT_MAP.get(id)!.shortRole).join(' → ')}) ` +
    `with explicit DAG dependencies and ${resolvedLang.toUpperCase()} language routing.` +
    (approvalGate ? ' Execution is paused pending explicit user approval for a consequential action.' : '');

  return {
    detectedIntent,
    language: resolvedLang,
    scriptMode: input.scriptMode,
    selectedAgents: orderedAgents,
    rationale,
    approvalGate,
    steps,
  };
}

export function assertAcyclicPlan(steps: Array<{ stepId: string; dependsOn: string[] }>): void {
  const byId = new Map(steps.map((s) => [s.stepId, s]));
  const visiting = new Set<string>();
  const visited = new Set<string>();

  const visit = (id: string) => {
    if (visited.has(id)) return;
    if (visiting.has(id)) throw new Error(`Orchestrator loop detected at step "${id}".`);
    visiting.add(id);
    const node = byId.get(id);
    if (node) {
      for (const dep of node.dependsOn) {
        if (!byId.has(dep)) throw new Error(`Missing dependency "${dep}" for step "${id}".`);
        visit(dep);
      }
    }
    visiting.delete(id);
    visited.add(id);
  };

  for (const s of steps) visit(s.stepId);
}

// =============================================================================
// CONFLICT DETECTION & UNIFIED SYNTHESIS
// =============================================================================

function detectConflicts(task: OrchestratorTask): AgentConflictItem[] {
  const conflicts: AgentConflictItem[] = [];
  const byAgent = new Map<AgentId, OrchestratorStep>();
  for (const s of task.steps) {
    if (s.response?.status === 'completed') byAgent.set(s.agentId, s);
  }

  const verify = byAgent.get('evidence_verification')?.response?.structuredOutput as
    | { conflictingCount?: number; insufficientOrUnsupportedCount?: number }
    | undefined;
  const writing = byAgent.get('scientific_writing');
  const review = byAgent.get('literature_review');

  if (verify && (verify.conflictingCount ?? 0) > 0) {
    conflicts.push({
      id: `cnf_${crypto.randomBytes(4).toString('hex')}`,
      betweenAgents: ['evidence_verification', review ? 'literature_review' : 'scientific_writing'],
      severity: 'critical',
      description: `Evidence Verification flagged ${verify.conflictingCount} conflicting claim(s) across the reviewed sources.`,
      resolution: 'Prioritized verification findings in the final synthesis and marked conflicting claims for manual researcher review.',
    });
  }
  if (verify && (verify.insufficientOrUnsupportedCount ?? 0) > 0 && writing) {
    conflicts.push({
      id: `cnf_${crypto.randomBytes(4).toString('hex')}`,
      betweenAgents: ['evidence_verification', 'scientific_writing'],
      severity: 'warning',
      description: `${verify.insufficientOrUnsupportedCount} claim(s) lacked full direct support while drafting "${(writing.response?.structuredOutput as { sectionHeading?: string })?.sectionHeading ?? 'section'}".`,
      resolution: 'Draft output includes explicit evidence-integrity notes; avoid presenting unsupported statements as verified facts.',
    });
  }

  const domain = byAgent.get('domain_specialist')?.response?.structuredOutput as
    | { healthSafetyNotice?: string | null }
    | undefined;
  if (domain?.healthSafetyNotice) {
    conflicts.push({
      id: `cnf_${crypto.randomBytes(4).toString('hex')}`,
      betweenAgents: ['domain_specialist', 'research_discovery'],
      severity: 'info',
      description: 'Health/clinical domain detected — educational safety disclaimer is required on downstream outputs.',
      resolution: 'Attached clinical non-advice notice to final synthesis limitations.',
    });
  }

  return conflicts;
}

function buildFinalSynthesis(task: OrchestratorTask) {
  const completedSteps = task.steps.filter((s) => s.response && (s.response.status === 'completed' || s.response.status === 'partial'));
  const keyFindings: string[] = [];
  const citations: AgentEvidenceRef[] = [];
  const limitations: string[] = [];
  const seenCit = new Set<string>();

  for (const s of completedSteps) {
    if (!s.response) continue;
    keyFindings.push(`${AGENT_MAP.get(s.agentId)?.name ?? s.agentId}: ${s.response.summary}`);
    for (const ref of s.response.evidenceReferences) {
      const key = `${ref.documentId ?? 'ext'}|${ref.title}|${ref.pageNumber ?? 0}`;
      if (!seenCit.has(key)) {
        seenCit.add(key);
        citations.push(ref);
      }
    }
    for (const lim of s.response.limitations) {
      if (!limitations.includes(lim)) limitations.push(lim);
    }
  }

  for (const c of task.conflicts) {
    limitations.push(`[${c.severity.toUpperCase()}] ${c.description} Resolution: ${c.resolution}`);
  }

  const failedSteps = task.steps.filter((s) => s.status === 'failed');
  const executiveSummary =
    completedSteps.length === 0
      ? 'No agents completed successfully. Inspect step errors below and retry.'
      : `Coordinated ${completedSteps.length} of ${task.steps.length} specialist agent(s)` +
        (failedSteps.length > 0 ? ` (${failedSteps.length} failed)` : '') +
        ` grounded in ${citations.length} traceable reference(s) with ${task.conflicts.length} conflict/safety flag(s).`;

  const nextSteps: string[] = [];
  if (failedSteps.length > 0) nextSteps.push('Retry failed steps after reviewing their error messages.');
  if (task.conflicts.some((c) => c.severity === 'critical')) {
    nextSteps.push('Inspect conflicting claims in Evidence Explorer before citing them in a manuscript.');
  }
  if (citations.some((c) => !c.verified)) {
    nextSteps.push('Review incomplete/unverified citation metadata before exporting bibliography.');
  }
  if (nextSteps.length === 0) {
    nextSteps.push('Export verified outputs into Research Studio or save study takeaways to Adaptive Learning.');
  }

  return {
    executiveSummary,
    keyFindings,
    citations: citations.slice(0, 30),
    limitations: limitations.slice(0, 12),
    nextSteps,
  };
}

// =============================================================================
// TASK LIFECYCLE: CREATE, QUEUE, EXECUTE, CANCEL, RETRY, APPROVE, DELETE
// =============================================================================

export async function createOrchestratorTask(params: {
  userId: number;
  input: CreateOrchestratorTaskInput;
  runSync?: boolean;
}): Promise<{ task: OrchestratorTask; deduplicated: boolean }> {
  const requestHash = hashRequest(params.userId, params.input);

  // Deduplicate identical already-running/queued requests for the same user
  const existingRows = await listUserTasks(params.userId, 20);
  const duplicateActive = existingRows.find(
    (t) =>
      t.requestHash === requestHash &&
      (t.status === 'queued' || t.status === 'running' || t.status === 'planning' || t.status === 'awaiting_approval')
  );
  if (duplicateActive) {
    return { task: duplicateActive, deduplicated: true };
  }

  // Verify document ownership strictly BEFORE planning/running any agent
  const provenance = await buildVerifiedProvenanceEnvelope({
    userId: params.userId,
    candidateDocumentIds: params.input.documentIds,
    language: params.input.language ?? 'en',
    scriptMode: params.input.scriptMode,
    module: 'agent_orchestrator',
  });

  const plan = buildExecutionPlan({
    ...params.input,
    documentIds: provenance.authorizedDocumentIds,
  });

  const budget: ExecutionBudget = ExecutionBudgetSchema.parse({
    maxTokens: params.input.budget?.maxTokens ?? 24_000,
    maxDurationMs: params.input.budget?.maxDurationMs ?? 90_000,
    maxRetriesPerStep: params.input.budget?.maxRetriesPerStep ?? 1,
    maxSteps: params.input.budget?.maxSteps ?? 6,
  });

  const now = new Date().toISOString();
  const initialStatus: AgentTaskStatus = plan.approvalGate ? 'awaiting_approval' : 'queued';

  const task: OrchestratorTask = {
    id: `agt_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
    userId: params.userId,
    requestHash,
    prompt: params.input.prompt.trim(),
    detectedIntent: plan.detectedIntent,
    language: plan.language,
    scriptMode: plan.scriptMode,
    domain: params.input.domain ?? 'interdisciplinary',
    knowledgeLevel: params.input.knowledgeLevel,
    citationStyle: params.input.citationStyle,
    authorizedDocumentIds: provenance.authorizedDocumentIds,
    rejectedDocumentIds: provenance.rejectedDocumentIds,
    executionMode: params.input.executionMode,
    status: initialStatus,
    progressPercent: 0,
    currentStage: plan.approvalGate ? 'awaiting_user_approval' : 'queued',
    budget,
    tokensUsedEst: 0,
    planRationale: plan.rationale,
    steps: plan.steps.map((s) => ({
      stepId: s.stepId,
      agentId: s.agentId,
      taskType: s.objective,
      title: s.title,
      objective: s.objective,
      dependsOn: s.dependsOn,
      requiredOutputSchema: s.requiredOutputSchema,
      status: 'pending',
      attempts: 0,
      maxAttempts: budget.maxRetriesPerStep + 1,
      startedAt: null,
      completedAt: null,
      durationMs: 0,
      estimatedTokens: 0,
      errorMessage: null,
      response: null,
    })),
    conflicts: [],
    approvalGate: plan.approvalGate,
    finalSynthesis: null,
    errorMessage: null,
    auditLog: [
      {
        timestamp: now,
        actor: 'user',
        action: 'task_created',
        detail: `Submitted request (${plan.steps.length} planned step(s), ${provenance.authorizedDocumentIds.length} authorized paper(s), ${provenance.rejectedDocumentIds.length} rejected ID(s)).`,
      },
      ...(plan.approvalGate
        ? [
            {
              timestamp: now,
              actor: 'orchestrator' as const,
              action: 'approval_required',
              detail: `Paused for explicit approval: ${plan.approvalGate.actionType}.`,
            },
          ]
        : []),
    ],
    createdAt: now,
    updatedAt: now,
    completedAt: null,
  };

  await persistTask(task);
  await auditDbLog(
    params.userId,
    'agent_task_created',
    `Created orchestrated task ${task.id} (${plan.detectedIntent}, ${task.steps.length} agents)`,
    task.authorizedDocumentIds[0] ?? null
  );

  if (!plan.approvalGate) {
    if (params.runSync) {
      await executeTask(task.id, params.userId);
      const refreshed = await getUserTask(params.userId, task.id);
      return { task: refreshed ?? task, deduplicated: false };
    }
    taskQueue.push({ taskId: task.id, userId: params.userId });
    drainTaskQueue();
  }

  return { task, deduplicated: false };
}

function drainTaskQueue() {
  while (activeRunning < MAX_CONCURRENT_TASKS && taskQueue.length > 0) {
    const next = taskQueue.shift();
    if (!next) break;
    activeRunning++;
    void executeTask(next.taskId, next.userId).finally(() => {
      activeRunning = Math.max(0, activeRunning - 1);
      drainTaskQueue();
    });
  }
}

async function executeTask(taskId: string, userId: number): Promise<void> {
  const task = await getUserTask(userId, taskId);
  if (!task) return;
  if (task.status === 'cancelled' || task.status === 'completed' || task.status === 'awaiting_approval') return;

  const controller = new AbortController();
  activeControllers.set(taskId, controller);
  const taskStartMs = Date.now();
  let totalInvocations = 0;

  try {
    assertAcyclicPlan(task.steps);
    task.status = 'running';
    task.currentStage = 'executing_plan';
    task.errorMessage = null;
    task.auditLog.push({
      timestamp: new Date().toISOString(),
      actor: 'orchestrator',
      action: 'execution_started',
      detail: `Executing ${task.steps.length} step(s) with budget maxTokens=${task.budget.maxTokens}, maxDurationMs=${task.budget.maxDurationMs}.`,
    });
    await persistTask(task);

    const upstreamOutputs: Record<string, unknown> = {};
    const collectedRefs: AgentEvidenceRef[] = [];

    for (let i = 0; i < task.steps.length; i++) {
      const step = task.steps[i];
      if (step.status === 'completed' && step.response) {
        upstreamOutputs[step.agentId] = step.response.structuredOutput;
        collectedRefs.push(...step.response.evidenceReferences);
        continue;
      }

      if (controller.signal.aborted) {
        step.status = 'cancelled';
        continue;
      }

      // Check execution duration budget
      if (Date.now() - taskStartMs >= task.budget.maxDurationMs) {
        step.status = 'skipped';
        step.errorMessage = `Skipped: overall task duration budget (${task.budget.maxDurationMs}ms) reached.`;
        task.auditLog.push({
          timestamp: new Date().toISOString(),
          actor: 'orchestrator',
          action: 'budget_exceeded',
          detail: step.errorMessage,
        });
        continue;
      }

      // Check token budget
      if (task.tokensUsedEst >= task.budget.maxTokens) {
        step.status = 'skipped';
        step.errorMessage = `Skipped: task token budget (${task.budget.maxTokens}) reached.`;
        task.auditLog.push({
          timestamp: new Date().toISOString(),
          actor: 'orchestrator',
          action: 'token_budget_exceeded',
          detail: step.errorMessage,
        });
        continue;
      }

      // Enforce hard invocation ceiling (anti-loop safeguard)
      if (totalInvocations >= MAX_AGENT_INVOCATIONS_PER_TASK) {
        throw new Error('Maximum agent invocation limit reached; aborting to prevent loop.');
      }

      const spec = AGENT_MAP.get(step.agentId)!;
      step.status = 'running';
      step.startedAt = new Date().toISOString();
      step.errorMessage = null;
      task.currentStage = `running:${step.agentId}`;
      task.progressPercent = Math.round((i / Math.max(1, task.steps.length)) * 90);
      await persistTask(task);

      const remainingTokens = Math.max(200, task.budget.maxTokens - task.tokensUsedEst);
      const stepTimeout = Math.min(spec.defaultTimeoutMs, Math.max(2_000, task.budget.maxDurationMs - (Date.now() - taskStartMs)));

      let lastErr: unknown = null;
      for (let attempt = 1; attempt <= step.maxAttempts; attempt++) {
        if (controller.signal.aborted) break;
        step.attempts = attempt;
        totalInvocations++;
        try {
          const response = await invokeSpecializedAgent(
            {
              taskId: task.id,
              stepId: step.stepId,
              userId: task.userId,
              agentId: step.agentId,
              taskType: step.taskType,
              prompt: task.prompt,
              inputContext: {
                authorizedDocumentIds: task.authorizedDocumentIds,
                domain: task.domain,
                knowledgeLevel: task.knowledgeLevel,
                language: task.language,
                scriptMode: task.scriptMode,
                citationStyle: task.citationStyle,
                writingSection: 'Literature Review',
                executionMode: task.executionMode,
                upstreamOutputs,
              },
              requiredOutputSchema: step.requiredOutputSchema,
              sourceReferences: collectedRefs.slice(0, 12),
              executionLimits: {
                timeoutMs: stepTimeout,
                maxTokens: Math.min(spec.defaultMaxTokens, remainingTokens),
              },
            },
            controller.signal,
            attempt
          );

          step.response = response;
          step.status = 'completed';
          step.completedAt = response.executionMeta.completedAt;
          step.durationMs = response.executionMeta.durationMs;
          step.estimatedTokens = response.executionMeta.estimatedTokens;
          task.tokensUsedEst += response.executionMeta.estimatedTokens;
          upstreamOutputs[step.agentId] = response.structuredOutput;
          collectedRefs.push(...response.evidenceReferences);

          task.auditLog.push({
            timestamp: new Date().toISOString(),
            actor: step.agentId,
            action: 'step_completed',
            detail: `${spec.name} completed in ${step.durationMs}ms (~${step.estimatedTokens} tokens, ${response.executionMeta.mode}).`,
          });
          lastErr = null;
          break;
        } catch (err) {
          lastErr = err;
          if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
            step.status = 'cancelled';
            step.errorMessage = 'Cancelled by user.';
            break;
          }
          if (attempt < step.maxAttempts && isRetryableError(err)) {
            await new Promise((r) => setTimeout(r, 400 * attempt));
            continue;
          }
          break;
        }
      }

      if (lastErr && step.status !== 'cancelled') {
        step.status = 'failed';
        step.completedAt = new Date().toISOString();
        step.durationMs = step.startedAt ? Date.now() - new Date(step.startedAt).getTime() : 0;
        step.errorMessage = lastErr instanceof Error ? lastErr.message.slice(0, 360) : String(lastErr).slice(0, 360);
        task.auditLog.push({
          timestamp: new Date().toISOString(),
          actor: step.agentId,
          action: 'step_failed',
          detail: step.errorMessage,
        });
      }

      task.progressPercent = Math.round(((i + 1) / Math.max(1, task.steps.length)) * 92);
      await persistTask(task);
    }

    if (controller.signal.aborted) {
      task.status = 'cancelled';
      task.currentStage = 'cancelled';
      task.errorMessage = 'Task cancelled by user.';
      task.auditLog.push({
        timestamp: new Date().toISOString(),
        actor: 'user',
        action: 'task_cancelled',
        detail: 'Execution stopped cleanly via abort signal.',
      });
    } else {
      task.conflicts = detectConflicts(task);
      task.finalSynthesis = buildFinalSynthesis(task);
      const anyCompleted = task.steps.some((s) => s.status === 'completed');
      const allFailed = task.steps.every((s) => s.status === 'failed');
      task.status = allFailed ? 'failed' : anyCompleted ? 'completed' : 'failed';
      task.progressPercent = 100;
      task.currentStage = task.status;
      task.completedAt = new Date().toISOString();
      task.auditLog.push({
        timestamp: task.completedAt,
        actor: 'orchestrator',
        action: `task_${task.status}`,
        detail: task.finalSynthesis.executiveSummary,
      });
      await auditDbLog(
        userId,
        `agent_task_${task.status}`,
        `Task ${task.id} ${task.status} (${task.tokensUsedEst} est. tokens, ${task.conflicts.length} conflict flag(s))`,
        task.authorizedDocumentIds[0] ?? null
      );
    }

    await persistTask(task);
  } catch (err) {
    task.status = controller.signal.aborted ? 'cancelled' : 'failed';
    task.currentStage = task.status;
    task.errorMessage = err instanceof Error ? err.message.slice(0, 400) : String(err).slice(0, 400);
    task.auditLog.push({
      timestamp: new Date().toISOString(),
      actor: 'orchestrator',
      action: 'task_error',
      detail: task.errorMessage,
    });
    await persistTask(task);
  } finally {
    activeControllers.delete(taskId);
  }
}

export async function listUserTasks(userId: number, limit = 30): Promise<OrchestratorTask[]> {
  const rows = await db
    .select()
    .from(savedInsights)
    .where(and(eq(savedInsights.userId, userId), eq(savedInsights.category, CAT_AGENT_TASK)))
    .orderBy(desc(savedInsights.createdAt))
    .limit(limit);
  return rows.map((r) => safeParse<OrchestratorTask>(r.content)).filter((x): x is OrchestratorTask => Boolean(x));
}

export async function getUserTask(userId: number, taskId: string): Promise<OrchestratorTask | null> {
  const [row] = await db
    .select()
    .from(savedInsights)
    .where(
      and(
        eq(savedInsights.userId, userId),
        eq(savedInsights.category, CAT_AGENT_TASK),
        eq(savedInsights.sourceRef, taskId)
      )
    )
    .limit(1);
  return row ? safeParse<OrchestratorTask>(row.content) : null;
}

export async function cancelOrchestratorTask(userId: number, taskId: string): Promise<OrchestratorTask | null> {
  const task = await getUserTask(userId, taskId);
  if (!task) return null;
  if (task.status === 'completed' || task.status === 'failed' || task.status === 'cancelled') return task;

  const ctrl = activeControllers.get(taskId);
  if (ctrl) ctrl.abort();

  task.status = 'cancelled';
  task.currentStage = 'cancelled';
  task.errorMessage = 'Cancelled by user.';
  for (const s of task.steps) {
    if (s.status === 'pending' || s.status === 'running') s.status = 'cancelled';
  }
  task.auditLog.push({
    timestamp: new Date().toISOString(),
    actor: 'user',
    action: 'task_cancelled',
    detail: 'Cancellation requested via API.',
  });
  await persistTask(task);
  await auditDbLog(userId, 'agent_task_cancelled', `Cancelled task ${task.id}`);
  return task;
}

export async function retryOrchestratorTask(userId: number, taskId: string, runSync = false): Promise<OrchestratorTask | null> {
  const task = await getUserTask(userId, taskId);
  if (!task) return null;
  if (task.status === 'running' || task.status === 'queued') return task;
  if (task.approvalGate?.status === 'pending') {
    throw new Error('This task requires explicit approval before it can run.');
  }

  for (const s of task.steps) {
    if (s.status === 'failed' || s.status === 'cancelled' || s.status === 'skipped') {
      s.status = 'pending';
      s.attempts = 0;
      s.errorMessage = null;
      s.startedAt = null;
      s.completedAt = null;
      s.response = null;
    }
  }
  task.status = 'queued';
  task.currentStage = 'retry_queued';
  task.errorMessage = null;
  task.auditLog.push({
    timestamp: new Date().toISOString(),
    actor: 'user',
    action: 'task_retried',
    detail: 'Re-queued failed/cancelled steps for retry.',
  });
  await persistTask(task);

  if (runSync) {
    await executeTask(task.id, userId);
    return getUserTask(userId, task.id);
  }
  taskQueue.push({ taskId: task.id, userId });
  drainTaskQueue();
  return task;
}

export async function decideTaskApproval(
  userId: number,
  taskId: string,
  decision: 'approved' | 'rejected',
  note?: string,
  runSync = false
): Promise<OrchestratorTask | null> {
  const task = await getUserTask(userId, taskId);
  if (!task || !task.approvalGate) return null;
  if (task.approvalGate.status !== 'pending') return task;

  task.approvalGate.status = decision;
  task.approvalGate.decidedAt = new Date().toISOString();
  task.approvalGate.decisionNote = note?.slice(0, 300);

  if (decision === 'rejected') {
    task.status = 'cancelled';
    task.currentStage = 'approval_rejected';
    task.errorMessage = 'Rejected by user at approval gate.';
    task.auditLog.push({
      timestamp: new Date().toISOString(),
      actor: 'user',
      action: 'approval_rejected',
      detail: note || 'User declined consequential action.',
    });
    await persistTask(task);
    await auditDbLog(userId, 'agent_task_rejected', `Rejected gated action on task ${task.id}`);
    return task;
  }

  task.status = 'queued';
  task.currentStage = 'approved_queued';
  task.auditLog.push({
    timestamp: new Date().toISOString(),
    actor: 'user',
    action: 'approval_granted',
    detail: note || 'User explicitly approved execution.',
  });
  await persistTask(task);
  await auditDbLog(userId, 'agent_task_approved', `Approved gated action on task ${task.id}`);

  if (runSync) {
    await executeTask(task.id, userId);
    return getUserTask(userId, task.id);
  }
  taskQueue.push({ taskId: task.id, userId });
  drainTaskQueue();
  return task;
}

export async function deleteOrchestratorTask(userId: number, taskId: string): Promise<boolean> {
  const ctrl = activeControllers.get(taskId);
  if (ctrl) ctrl.abort();
  const [deleted] = await db
    .delete(savedInsights)
    .where(
      and(
        eq(savedInsights.userId, userId),
        eq(savedInsights.category, CAT_AGENT_TASK),
        eq(savedInsights.sourceRef, taskId)
      )
    )
    .returning({ id: savedInsights.id });
  return Boolean(deleted);
}

export function getOrchestratorQueueStats() {
  return {
    activeTasks: activeRunning,
    queuedTasks: taskQueue.length,
    maxConcurrentTasks: MAX_CONCURRENT_TASKS,
    registeredAgents: AGENT_CATALOG.length,
  };
}

/**
 * Startup recovery matching background_jobs: marks any task orphaned in
 * running/queued/planning state across a server restart as failed so the
 * user sees an honest error and can click Retry cleanly.
 */
export async function recoverInterruptedAgentTasks(): Promise<number> {
  try {
    const rows = await db
      .select()
      .from(savedInsights)
      .where(eq(savedInsights.category, CAT_AGENT_TASK));

    let recovered = 0;
    for (const row of rows) {
      const task = safeParse<OrchestratorTask>(row.content);
      if (!task) continue;
      if (task.status === 'running' || task.status === 'queued' || task.status === 'planning') {
        const now = new Date().toISOString();
        task.status = 'failed';
        task.currentStage = 'interrupted';
        task.errorMessage = 'Server restarted before this agent workflow completed. Click Retry to resume.';
        for (const s of task.steps) {
          if (s.status === 'running') {
            s.status = 'failed';
            s.errorMessage = 'Interrupted by server restart.';
          }
        }
        task.auditLog.push({
          timestamp: now,
          actor: 'orchestrator',
          action: 'task_interrupted',
          detail: 'Marked failed during startup recovery so user can retry safely.',
        });
        await persistTask(task);
        recovered++;
      }
    }
    if (recovered > 0) {
      console.warn(`[agent-orchestrator] Recovered ${recovered} interrupted task(s) on startup.`);
    }
    return recovered;
  } catch (err) {
    console.warn('[agent-orchestrator] Startup recovery skipped:', err instanceof Error ? err.message : String(err));
    return 0;
  }
}
