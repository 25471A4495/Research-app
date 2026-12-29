import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  activityLogs,
  analysisResults,
  documentChunks,
  documentPages,
  documents,
  researchGaps,
  savedInsights,
  users,
} from '../src/db/schema.ts';
import {
  assertAcyclicPlan,
  buildExecutionPlan,
  cancelOrchestratorTask,
  createOrchestratorTask,
  decideTaskApproval,
  deleteOrchestratorTask,
  getUserTask,
  listUserTasks,
  retryOrchestratorTask,
} from '../src/server/agents/ecosystem/centralOrchestrator.ts';
import { AGENT_CATALOG, AgentResponseSchema } from '../src/server/agents/ecosystem/protocol.ts';

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed++;
  console.log(`  PASS  ${name}`);
}

async function main() {
  console.log('=== NAROKA MIND Stage 10 — Multi-Agent Ecosystem & Orchestrator Tests ===\n');

  const [{ cnt: preUsers }] = await db.select({ cnt: sql<number>`count(*)::int` }).from(users);
  const [{ cnt: preDocs }] = await db.select({ cnt: sql<number>`count(*)::int` }).from(documents);
  const [{ cnt: preChunks }] = await db.select({ cnt: sql<number>`count(*)::int` }).from(documentChunks);

  const tag = crypto.randomBytes(4).toString('hex');
  const [userA] = await db
    .insert(users)
    .values({ uid: `test-agt-a-${tag}`, email: `agt-a-${tag}@test.local`, name: 'Agent Test A', role: 'researcher' })
    .returning();
  const [userB] = await db
    .insert(users)
    .values({ uid: `test-agt-b-${tag}`, email: `agt-b-${tag}@test.local`, name: 'Agent Test B', role: 'researcher' })
    .returning();

  try {
    const [docAi] = await db
      .insert(documents)
      .values({
        userId: userA.id,
        title: `Sparse Transformer Optimization ${tag}`,
        originalFilename: 'sparse.pdf',
        storedFilename: `agt-${tag}-1.pdf`,
        fileHash: `agt-hash-1-${tag}`,
        fileSizeBytes: 2048,
        pageCount: 1,
        status: 'completed',
        authors: ['R. Scientist'],
        publicationYear: 2024,
        primaryDiscipline: 'artificial_intelligence',
        topics: ['transformers', 'sparse attention'],
        abstract: `Sparse attention transformer model reduces memory overhead by 42% on long sequence NLP benchmarks (${tag}).`,
      })
      .returning();

    const [docMed] = await db
      .insert(documents)
      .values({
        userId: userA.id,
        title: `Clinical Pharmacokinetics Dosing Study ${tag}`,
        originalFilename: 'pharma.pdf',
        storedFilename: `agt-${tag}-2.pdf`,
        fileHash: `agt-hash-2-${tag}`,
        fileSizeBytes: 2048,
        pageCount: 1,
        status: 'completed',
        authors: ['D. Clinician'],
        publicationYear: 2025,
        primaryDiscipline: 'medicine_healthcare',
        topics: ['clinical trials', 'pharmacokinetics'],
        abstract: `Randomized clinical trial evaluating dosing efficacy and safety outcomes in adult cohorts (${tag}).`,
      })
      .returning();

    const [docForeign] = await db
      .insert(documents)
      .values({
        userId: userB.id,
        title: `Private User B Study ${tag}`,
        originalFilename: 'secret.pdf',
        storedFilename: `agt-${tag}-b.pdf`,
        fileHash: `agt-hash-b-${tag}`,
        fileSizeBytes: 1024,
        pageCount: 1,
        status: 'completed',
        authors: ['B. Owner'],
        publicationYear: 2025,
        primaryDiscipline: 'computer_science',
        abstract: 'Confidential document owned strictly by User B.',
      })
      .returning();

    const pageText = `Sparse attention transformer achieves F1 = 0.91 while cutting memory overhead by 42% (${tag}).`;
    await db.insert(documentPages).values([
      { documentId: docAi.id, pageNumber: 1, textContent: pageText, charCount: pageText.length },
      { documentId: docMed.id, pageNumber: 1, textContent: `Randomized trial reported p < 0.05 in adult cohort (${tag}).`, charCount: 60 },
    ]);

    await db.insert(documentChunks).values([
      {
        documentId: docAi.id,
        userId: userA.id,
        chunkIndex: 0,
        pageNumber: 1,
        content: pageText,
        sectionName: 'Results',
        tokenEstimate: 18,
      },
      {
        documentId: docMed.id,
        userId: userA.id,
        chunkIndex: 0,
        pageNumber: 1,
        content: `Randomized clinical trial evaluating pharmacokinetics and dosing efficacy p < 0.05 (${tag}).`,
        sectionName: 'Results',
        tokenEstimate: 16,
      },
    ]);

    await db.insert(analysisResults).values([
      {
        documentId: docAi.id,
        userId: userA.id,
        title: docAi.title,
        authors: ['R. Scientist'],
        abstract: docAi.abstract,
        publicationYear: 2024,
        researchProblem: 'High quadratic memory cost in standard self-attention.',
        methodology: 'Sparse block attention evaluated on long-context NLP benchmarks.',
        algorithms: ['Sparse Transformer', 'Self-Attention'],
        datasets: ['LongBench'],
        results: 'Reduced memory overhead by 42% with F1 = 0.91.',
        limitations: ['Evaluated only on English corpora.'],
        futureDirections: ['Evaluate sparse attention on multilingual biomedical texts.'],
      },
      {
        documentId: docMed.id,
        userId: userA.id,
        title: docMed.title,
        authors: ['D. Clinician'],
        abstract: docMed.abstract,
        publicationYear: 2025,
        researchProblem: 'Variability in adult pharmacokinetic dosing response.',
        methodology: 'Double-blind randomized controlled clinical trial.',
        algorithms: ['Cox regression'],
        datasets: ['Adult Cohort Trial'],
        results: 'Dose-dependent efficacy observed with p < 0.05.',
        limitations: ['Limited sample size in elderly patients.'],
        futureDirections: ['Conduct multi-center geriatric validation trials.'],
      },
    ]);

    await db.insert(researchGaps).values({
      userId: userA.id,
      title: `Multilingual clinical sparse-attention gap ${tag}`,
      description: 'Neither paper evaluates sparse transformers on non-English clinical notes.',
      category: 'evidence_supported',
      potentialDirection: 'Benchmark cross-lingual attention on verified clinical corpora.',
      sourceDocumentIds: [docAi.id, docMed.id],
      evidence: [],
      verificationStatus: 'ai_generated',
    });

    // 1. All 9 specialized agents registered
    await test('Catalog registers all 9 distinct specialized agents', () => {
      assert.equal(AGENT_CATALOG.length, 9);
      const ids = new Set(AGENT_CATALOG.map((a) => a.id));
      assert.equal(ids.size, 9);
    });

    // 2. Intelligent agent selection & DAG dependencies
    await test('Planner selects relevant agents with valid DAG dependencies', () => {
      const plan = buildExecutionPlan({
        prompt: 'Run a literature review, verify claims, find gaps, draft an introduction, and format APA citations.',
        documentIds: [docAi.id, docMed.id],
        knowledgeLevel: 'intermediate',
        scriptMode: 'native',
        citationStyle: 'apa',
        writingSection: 'Introduction',
        executionMode: 'deterministic',
      });
      assert.ok(plan.selectedAgents.includes('literature_review'));
      assert.ok(plan.selectedAgents.includes('evidence_verification'));
      assert.ok(plan.selectedAgents.includes('research_gap_discovery'));
      assert.ok(plan.selectedAgents.includes('scientific_writing'));
      assert.ok(plan.selectedAgents.includes('citation_reference'));
      const writeStep = plan.steps.find((s) => s.agentId === 'scientific_writing')!;
      assert.ok(writeStep.dependsOn.length >= 2, 'Writing step must depend on review & verification');
    });

    // 3. Cycle / loop prevention
    await test('Cycle detector rejects circular agent dependency graphs', () => {
      assert.throws(
        () =>
          assertAcyclicPlan([
            { stepId: 'a', dependsOn: ['b'] },
            { stepId: 'b', dependsOn: ['a'] },
          ]),
        /loop detected/i
      );
    });

    // 4. Multi-agent coordinated execution + strict output validation + cross-user doc stripping
    let completedTaskId = '';
    await test('Multi-agent pipeline coordinates agents, validates outputs, strips foreign doc IDs & preserves citations', async () => {
      const { task, deduplicated } = await createOrchestratorTask({
        userId: userA.id,
        runSync: true,
        input: {
          prompt: `Run a literature review, verify claims, discover gaps, analyze ML architectures, and format IEEE citations for ${tag}`,
          documentIds: [docAi.id, docMed.id, docForeign.id],
          knowledgeLevel: 'intermediate',
          scriptMode: 'native',
          citationStyle: 'ieee',
          writingSection: 'Literature Review',
          executionMode: 'deterministic',
          budget: { maxSteps: 6, maxTokens: 20_000 },
        },
      });
      completedTaskId = task.id;
      assert.equal(deduplicated, false);
      assert.equal(task.status, 'completed');
      assert.deepEqual(task.authorizedDocumentIds.sort(), [docAi.id, docMed.id].sort());
      assert.deepEqual(task.rejectedDocumentIds, [docForeign.id]);
      assert.ok(task.steps.length >= 4);
      assert.ok(task.finalSynthesis && task.finalSynthesis.citations.length >= 1);
      assert.ok(task.tokensUsedEst > 0);

      for (const step of task.steps) {
        assert.equal(step.status, 'completed', `Step ${step.agentId} failed: ${step.errorMessage}`);
        assert.ok(step.response, `Step ${step.agentId} missing standardized response`);
        AgentResponseSchema.parse(step.response);
      }

      const citStep = task.steps.find((s) => s.agentId === 'citation_reference');
      assert.ok(citStep?.response);
      const formatted = citStep.response.structuredOutput.formattedReferences as string[];
      assert.ok(formatted.length >= 2, 'Citation agent must format both authorized papers without inventing User B paper');
      assert.ok(formatted.every((f) => !f.includes('Private User B')));
    });

    // 5. Multilingual Learning & Domain Safety workflow
    await test('Multilingual tutor & domain specialist preserve Telugu mixed script and clinical safety notice', async () => {
      const { task } = await createOrchestratorTask({
        userId: userA.id,
        runSync: true,
        input: {
          prompt: `Explain clinical pharmacokinetics dosing study at a beginner level in Telugu (${tag})`,
          documentIds: [docMed.id],
          requestedAgents: ['domain_specialist', 'learning_tutor'],
          domain: 'medicine_healthcare',
          knowledgeLevel: 'beginner',
          language: 'te',
          scriptMode: 'mixed',
          citationStyle: 'apa',
          writingSection: 'Summary',
          executionMode: 'deterministic',
        },
      });
      assert.equal(task.status, 'completed');
      assert.equal(task.language, 'te');
      const tutor = task.steps.find((s) => s.agentId === 'learning_tutor')!;
      assert.equal(tutor.response?.structuredOutput.scriptMode, 'mixed');
      const notice = tutor.response?.structuredOutput.healthSafetyNotice as string | null;
      assert.ok(notice?.includes('NOT medical advice'), 'Medical tutoring must attach safety disclaimer');
      assert.ok(task.conflicts.some((c) => c.betweenAgents.includes('domain_specialist')));
    });

    // 6. Approval gate enforcement for consequential actions + deduplication + reject flow
    await test('Consequential publish request pauses at approval gate, deduplicates repeats, and rejects safely', async () => {
      const first = await createOrchestratorTask({
        userId: userA.id,
        runSync: false,
        input: {
          prompt: `Draft summary and publish paper externally to journal portal ${tag}`,
          documentIds: [docAi.id],
          knowledgeLevel: 'intermediate',
          scriptMode: 'native',
          citationStyle: 'apa',
          writingSection: 'Abstract',
          executionMode: 'deterministic',
        },
      });
      assert.equal(first.task.status, 'awaiting_approval');
      assert.equal(first.task.approvalGate?.actionType, 'external_publish');

      const dup = await createOrchestratorTask({
        userId: userA.id,
        runSync: false,
        input: {
          prompt: `Draft summary and publish paper externally to journal portal ${tag}`,
          documentIds: [docAi.id],
          knowledgeLevel: 'intermediate',
          scriptMode: 'native',
          citationStyle: 'apa',
          writingSection: 'Abstract',
          executionMode: 'deterministic',
        },
      });
      assert.equal(dup.deduplicated, true);
      assert.equal(dup.task.id, first.task.id);

      const rejected = await decideTaskApproval(userA.id, first.task.id, 'rejected', 'Test decline');
      assert.equal(rejected?.status, 'cancelled');
      assert.equal(rejected?.approvalGate?.status, 'rejected');

      // Retry recovery on a cancelled task (non-pending gate)
      const retried = await retryOrchestratorTask(userA.id, first.task.id, true);
      assert.equal(retried?.status, 'completed');
    });

    // 7. Cancel & Strict Cross-User Isolation
    await test('User B cannot read, cancel, retry, or delete User A orchestrated tasks', async () => {
      assert.equal(await getUserTask(userB.id, completedTaskId), null);
      assert.equal(await cancelOrchestratorTask(userB.id, completedTaskId), null);
      assert.equal(await retryOrchestratorTask(userB.id, completedTaskId), null);
      assert.equal(await deleteOrchestratorTask(userB.id, completedTaskId), false);
      const userBList = await listUserTasks(userB.id);
      assert.equal(userBList.length, 0);
    });

    // 8. Real DB persistence & Audit Logs check
    await test('Orchestrator tasks persist in DB with audit trail entries', async () => {
      const stored = await getUserTask(userA.id, completedTaskId);
      assert.ok(stored && stored.auditLog.length >= 4);
      const logs = await db
        .select()
        .from(activityLogs)
        .where(eq(activityLogs.userId, userA.id));
      assert.ok(logs.some((l) => l.actionType === 'agent_task_created'));
      assert.ok(logs.some((l) => l.actionType === 'agent_task_completed'));
    });
  } finally {
    await db.delete(researchGaps).where(eq(researchGaps.userId, userA.id));
    await db.delete(activityLogs).where(eq(activityLogs.userId, userA.id));
    await db.delete(activityLogs).where(eq(activityLogs.userId, userB.id));
    await db.delete(savedInsights).where(eq(savedInsights.userId, userA.id));
    await db.delete(savedInsights).where(eq(savedInsights.userId, userB.id));
    await db.delete(analysisResults).where(eq(analysisResults.userId, userA.id));
    await db.delete(documents).where(eq(documents.userId, userA.id));
    await db.delete(documents).where(eq(documents.userId, userB.id));
    await db.delete(users).where(eq(users.id, userA.id));
    await db.delete(users).where(eq(users.id, userB.id));
  }

  const [{ cnt: postUsers }] = await db.select({ cnt: sql<number>`count(*)::int` }).from(users);
  const [{ cnt: postDocs }] = await db.select({ cnt: sql<number>`count(*)::int` }).from(documents);
  const [{ cnt: postChunks }] = await db.select({ cnt: sql<number>`count(*)::int` }).from(documentChunks);
  assert.equal(postUsers, preUsers, `users drifted: ${preUsers} -> ${postUsers}`);
  assert.equal(postDocs, preDocs, `documents drifted: ${preDocs} -> ${postDocs}`);
  assert.equal(postChunks, preChunks, `chunks drifted: ${preChunks} -> ${postChunks}`);

  console.log(`\nALL ${passed} STAGE 10 AGENT ORCHESTRATOR TESTS PASSED | DB baseline intact: users=${postUsers}, documents=${postDocs}, chunks=${postChunks}`);
  process.exit(0);
}

main().catch((err) => {
  console.error('\nSTAGE 10 TEST SUITE FAILED:', err);
  process.exit(1);
});
