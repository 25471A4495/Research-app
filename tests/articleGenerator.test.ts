/**
 * Automated Test Suite — Evidence-Backed Research Article Generator
 * Run with: npx tsx tests/articleGenerator.test.ts
 *
 * Covers all 13 required scenarios:
 *  1. Correct evidence extraction & source quote verification
 *  2. Unique evidence ID generation / normalization
 *  3. Writer generation receives ONLY validated Researcher evidence
 *  4. Detection of unsupported / unlinked claims
 *  5. Detection of invalid (nonexistent) evidence references
 *  6. Critic rejection of unsupported statements & blocking of unsafe approval
 *  7. Successful Writer revision incorporating Critic feedback
 *  8. Maximum of 3 Critic review rounds enforced
 *  9. NEEDS_HUMAN_REVIEW status after 3 failed review rounds
 * 10. User ownership and authorization isolation (DB + helper level)
 * 11. Execution log persistence (including Critic logs) & secret sanitization
 * 12. Malformed Gemini/agent response handling
 * 13. Empty or insufficient research notes
 */

import 'dotenv/config';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  articleClaims,
  articleCriticReviews,
  articleDrafts,
  articleEvidence,
  articleExecutionLogs,
  articleWorkflows,
  users,
} from '../src/db/schema.ts';
import {
  buildWriterPrompt,
} from '../src/server/articleGenerator/agents.ts';
import {
  executeArticlePipeline,
  getWorkflowDetailForUser,
  MAX_REVIEW_ROUNDS,
} from '../src/server/articleGenerator/orchestrator.ts';
import {
  sanitizeLogMetadata,
  validateCriticOutput,
  validateResearcherOutput,
  validateWriterDraft,
} from '../src/server/articleGenerator/validator.ts';
import type { ArticleAgentProvider } from '../src/server/articleGenerator/types.ts';

const SAMPLE_NOTES = `
Paragraph 1: In a 2024 clinical benchmark study, retrieval-augmented generation (RAG) reduced factual hallucination rates from 28% to 11% across 450 oncology question-answer pairs.

Paragraph 2: The researchers indexed peer-reviewed PubMed abstracts using dense vector embeddings and retrieved the top 5 passages per query before generating each response.

Paragraph 3: Citation precision reached 89% when explicit passage markers were required, though multi-hop questions spanning three or more studies still showed a 23% error rate.

Paragraph 4: The authors noted that latency increased by 420ms per query due to reranking, and pediatric oncology cohorts were not evaluated in this benchmark.
`.trim();

const SUPPORTED_ARTICLE_TEXT = `
Recent benchmark evaluations demonstrate how retrieval-augmented generation improves factual reliability in specialized medical question answering [E001]. In a 2024 clinical benchmark study evaluating 450 oncology question-answer pairs, retrieval-augmented generation reduced factual hallucination rates from 28% down to 11% compared with ungrounded generation [E001].

To ground responses in verifiable literature, researchers indexed peer-reviewed PubMed abstracts using dense vector embeddings and retrieved the top 5 passages for each query prior to response synthesis [E002]. Requiring explicit passage markers supported strong attribution performance, with citation precision reaching 89% across the benchmark evaluations [E003].

Despite these reliability improvements, important limitations remain documented in the study notes. Complex multi-hop questions spanning three or more studies continued to exhibit a 23% error rate, highlighting ongoing challenges in cross-document synthesis [E003]. Additionally, the reranking step added 420ms of latency per query, creating a measurable speed trade-off for real-time workflows [E004]. Finally, the authors explicitly noted that pediatric oncology cohorts were not evaluated in this benchmark, meaning generalizability to those populations remains unverified [E004].
`.trim();

const VALID_RESEARCHER_FIXTURE = {
  facts: [
    {
      evidence_id: 'E001',
      claim: 'In a 2024 clinical benchmark study, RAG reduced factual hallucination rates from 28% to 11% across 450 oncology question-answer pairs.',
      source_text: 'In a 2024 clinical benchmark study, retrieval-augmented generation (RAG) reduced factual hallucination rates from 28% to 11% across 450 oncology question-answer pairs.',
      source_location: 'Paragraph 1',
      confidence: 0.96,
    },
    {
      evidence_id: 'E002',
      claim: 'Researchers indexed peer-reviewed PubMed abstracts using dense vector embeddings and retrieved the top 5 passages per query.',
      source_text: 'The researchers indexed peer-reviewed PubMed abstracts using dense vector embeddings and retrieved the top 5 passages per query before generating each response.',
      source_location: 'Paragraph 2',
      confidence: 0.94,
    },
    {
      evidence_id: 'E003',
      claim: 'Citation precision reached 89% with explicit passage markers, while multi-hop questions spanning three or more studies showed a 23% error rate.',
      source_text: 'Citation precision reached 89% when explicit passage markers were required, though multi-hop questions spanning three or more studies still showed a 23% error rate.',
      source_location: 'Paragraph 3',
      confidence: 0.93,
    },
    {
      evidence_id: 'E004',
      claim: 'Reranking increased query latency by 420ms, and pediatric oncology cohorts were not evaluated.',
      source_text: 'The authors noted that latency increased by 420ms per query due to reranking, and pediatric oncology cohorts were not evaluated in this benchmark.',
      source_location: 'Paragraph 4',
      confidence: 0.95,
    },
  ],
  key_concepts: ['retrieval-augmented generation', 'dense vector embeddings', 'citation precision', 'reranking'],
  contradictions: [],
  missing_information: ['Pediatric oncology cohort evaluation', 'Exact baseline model identifier'],
};

const VALID_WRITER_FIXTURE = {
  article_claims: [
    {
      claim_id: 'C001',
      text: 'In a 2024 clinical benchmark study of 450 oncology question-answer pairs, retrieval-augmented generation reduced factual hallucination rates from 28% to 11%.',
      evidence_ids: ['E001'],
    },
    {
      claim_id: 'C002',
      text: 'Researchers indexed peer-reviewed PubMed abstracts using dense vector embeddings and retrieved the top 5 passages per query.',
      evidence_ids: ['E002'],
    },
    {
      claim_id: 'C003',
      text: 'Citation precision reached 89% when explicit passage markers were required, while multi-hop questions spanning three or more studies had a 23% error rate.',
      evidence_ids: ['E003'],
    },
    {
      claim_id: 'C004',
      text: 'Reranking increased latency by 420ms per query, and pediatric oncology cohorts were not evaluated in this benchmark.',
      evidence_ids: ['E004'],
    },
  ],
  article_text: SUPPORTED_ARTICLE_TEXT,
};

const UNSUPPORTED_WRITER_FIXTURE = {
  article_claims: [
    {
      claim_id: 'C001',
      text: 'In a 2024 clinical benchmark study, retrieval-augmented generation reduced hallucination rates from 28% to 11%.',
      evidence_ids: ['E001'],
    },
    {
      claim_id: 'C002',
      text: 'The system was approved by the FDA for autonomous hospital diagnosis in 2025.',
      evidence_ids: [], // unlinked fabricated claim!
    },
    {
      claim_id: 'C003',
      text: 'Hospital costs dropped by 64% across 12 European medical centers.',
      evidence_ids: ['E999'], // invalid nonexistent evidence ID!
    },
    {
      claim_id: 'C004',
      text: 'Citation precision reached 99% across every medical specialty tested.',
      evidence_ids: ['E003'], // numeric mismatch (99% vs 89%)!
    },
  ],
  article_text: SUPPORTED_ARTICLE_TEXT,
};

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

async function runAll() {
  console.log('Running Evidence-Backed Research Article Generator tests...\n');

  // 1. Correct evidence extraction & deterministic quote verification
  await test('1. Correct evidence extraction verifies verbatim source quotes', () => {
    const res = validateResearcherOutput(VALID_RESEARCHER_FIXTURE, SAMPLE_NOTES);
    assert.equal(res.sufficient, true);
    assert.equal(res.facts.length, 4);
    assert.ok(res.facts.every((f) => f.source_verified));
    assert.deepEqual(res.key_concepts.length, 4);
  });

  // 2. Unique evidence ID generation / normalization
  await test('2. Duplicate or irregular evidence IDs are normalized to unique E### IDs', () => {
    const dupFixture = {
      ...VALID_RESEARCHER_FIXTURE,
      facts: [
        { ...VALID_RESEARCHER_FIXTURE.facts[0], evidence_id: 'E001' },
        { ...VALID_RESEARCHER_FIXTURE.facts[1], evidence_id: 'E001' }, // duplicate!
        { ...VALID_RESEARCHER_FIXTURE.facts[2], evidence_id: 'bad-id' }, // irregular!
      ],
    };
    const res = validateResearcherOutput(dupFixture, SAMPLE_NOTES);
    const ids = res.facts.map((f) => f.evidence_id);
    assert.equal(new Set(ids).size, 3, 'All evidence IDs must be unique');
    assert.ok(ids.every((id) => /^E\d{3}$/.test(id)), `Expected E### format, got ${ids.join(', ')}`);
    assert.ok(res.warnings.length >= 2);
  });

  // 3. Writer generation uses ONLY validated evidence (no raw unvalidated notes injected)
  await test('3. Writer prompt contains ONLY validated Researcher evidence', () => {
    const validated = validateResearcherOutput(VALID_RESEARCHER_FIXTURE, SAMPLE_NOTES);
    const prompt = buildWriterPrompt({
      validatedEvidence: validated,
      topic: 'RAG benchmark accuracy',
      targetWordCount: 200,
    });
    assert.ok(prompt.includes('E001'));
    assert.ok(prompt.includes('VALIDATED EVIDENCE (ONLY ALLOWED SOURCE OF FACTS)'));
    assert.ok(!prompt.includes('ORIGINAL RESEARCH NOTES'));
    assert.ok(!prompt.includes('USER-PROVIDED RESEARCH NOTES'));
  });

  // 4. Detection of unsupported / unlinked claims
  await test('4. Deterministic validator flags unlinked and numerically altered claims as unsupported', () => {
    const validatedEv = validateResearcherOutput(VALID_RESEARCHER_FIXTURE, SAMPLE_NOTES);
    const draft = validateWriterDraft(UNSUPPORTED_WRITER_FIXTURE, validatedEv, 200);
    const c2 = draft.claims.find((c) => c.claim_id === 'C002');
    const c4 = draft.claims.find((c) => c.claim_id === 'C004');
    assert.equal(c2?.verification_status, 'unsupported');
    assert.equal(c4?.verification_status, 'unsupported');
    assert.equal(draft.summary.unlinkedClaimCount, 2); // C002 + C003 (no valid refs)
    assert.equal(draft.summary.passedDeterministicChecks, false);
  });

  // 5. Detection of invalid evidence references
  await test('5. Deterministic validator rejects nonexistent evidence IDs (E999)', () => {
    const validatedEv = validateResearcherOutput(VALID_RESEARCHER_FIXTURE, SAMPLE_NOTES);
    const draft = validateWriterDraft(UNSUPPORTED_WRITER_FIXTURE, validatedEv, 200);
    const c3 = draft.claims.find((c) => c.claim_id === 'C003');
    assert.ok(c3);
    assert.deepEqual(c3.invalid_evidence_ids, ['E999']);
    assert.equal(c3.verification_status, 'unsupported');
    assert.equal(draft.summary.invalidRefCount, 1);
  });

  // 6. Critic rejection of unsupported statements + safety gate blocking false approval
  await test('6. Critic cannot approve a draft containing invalid or unsupported claims', () => {
    const validatedEv = validateResearcherOutput(VALID_RESEARCHER_FIXTURE, SAMPLE_NOTES);
    const badDraft = validateWriterDraft(UNSUPPORTED_WRITER_FIXTURE, validatedEv, 200);
    const naiveCritic = {
      approved: true, // simulates a lenient Critic mistakenly saying approved!
      overall_score: 94,
      issues: [],
      feedback_for_writer: 'Looks good.',
      missing_information: [],
      contradictions: [],
    };
    const decision = validateCriticOutput(naiveCritic, badDraft, 200);
    assert.equal(decision.raw_approved, true);
    assert.equal(decision.effective_approved, false, 'Validator gate MUST block unsafe approval');
    assert.ok(decision.overall_score <= 74);
    assert.ok(decision.override_reason);
    assert.ok(decision.issues.some((i) => i.issue_type === 'invalid_evidence_ref'));
    assert.ok(decision.issues.some((i) => i.issue_type === 'unsupported_claim'));
  });

  // 7. Successful Writer revision incorporating Critic feedback
  await test('7. Writer receives Critic feedback on revision and succeeds on Round 2', async () => {
    let writerCalls = 0;
    let receivedFeedback = '';
    let criticCalls = 0;

    const provider: ArticleAgentProvider = {
      modelName: 'test-model',
      runResearcher: async () => VALID_RESEARCHER_FIXTURE,
      runWriter: async (params) => {
        writerCalls += 1;
        if (writerCalls === 1) return UNSUPPORTED_WRITER_FIXTURE;
        receivedFeedback = params.criticFeedback ?? '';
        return VALID_WRITER_FIXTURE;
      },
      runCritic: async ({ reviewRound }) => {
        criticCalls += 1;
        if (reviewRound === 1) {
          return {
            approved: false,
            overall_score: 52,
            issues: [
              {
                claim_id: 'C002',
                issue_type: 'unsupported_claim',
                description: 'FDA approval is fabricated and absent from notes.',
                evidence_ids: [],
                suggested_correction: 'Remove FDA claim completely.',
              },
            ],
            feedback_for_writer: 'Remove the fabricated FDA claim and fix E999 citation.',
            missing_information: [],
            contradictions: [],
          };
        }
        return {
          approved: true,
          overall_score: 92,
          issues: [],
          feedback_for_writer: '',
          missing_information: [],
          contradictions: [],
        };
      },
    };

    const result = await executeArticlePipeline({
      sourceNotes: SAMPLE_NOTES,
      topic: 'RAG clinical benchmark',
      provider,
    });

    assert.equal(writerCalls, 2);
    assert.equal(criticCalls, 2);
    assert.ok(receivedFeedback.includes('Remove the fabricated FDA claim'));
    assert.equal(result.finalStatus, 'approved');
    assert.equal(result.finalApproved, true);
    assert.equal(result.reviewRoundsCompleted, 2);
    assert.ok(result.logs.some((l) => l.agentName === 'Critic' && l.status === 'rejected' && l.reviewRound === 1));
    assert.ok(result.logs.some((l) => l.agentName === 'Critic' && l.status === 'approved' && l.reviewRound === 2));
  });

  // 8 & 9. Max 3 Critic review rounds & NEEDS_HUMAN_REVIEW status
  await test('8 & 9. Enforces max 3 Critic rounds and sets NEEDS_HUMAN_REVIEW (never auto-approved)', async () => {
    let criticCalls = 0;
    let writerCalls = 0;

    const alwaysRejectProvider: ArticleAgentProvider = {
      modelName: 'test-model',
      runResearcher: async () => VALID_RESEARCHER_FIXTURE,
      runWriter: async () => {
        writerCalls += 1;
        return UNSUPPORTED_WRITER_FIXTURE;
      },
      runCritic: async ({ reviewRound }) => {
        criticCalls += 1;
        return {
          approved: false,
          overall_score: 45,
          issues: [
            {
              claim_id: 'C002',
              issue_type: 'unsupported_claim',
              description: `Round ${reviewRound}: Still unsupported.`,
              evidence_ids: [],
              suggested_correction: 'Remove unsupported claim.',
            },
          ],
          feedback_for_writer: `Please fix unsupported claims after round ${reviewRound}.`,
          missing_information: [],
          contradictions: [],
        };
      },
    };

    const result = await executeArticlePipeline({
      sourceNotes: SAMPLE_NOTES,
      topic: 'RAG benchmark',
      provider: alwaysRejectProvider,
    });

    assert.equal(criticCalls, MAX_REVIEW_ROUNDS);
    assert.equal(writerCalls, MAX_REVIEW_ROUNDS); // 1 initial + 2 revisions (no useless revision after round 3)
    assert.equal(result.finalStatus, 'needs_human_review');
    assert.equal(result.finalApproved, false);
    assert.equal(result.reviewRoundsCompleted, 3);
  });

  // 10 & 11. User ownership isolation & Execution log persistence + secret sanitization
  await test('10 & 11. DB ownership isolation, Critic log persistence, and secret sanitization', async () => {
    const cleanMeta = sanitizeLogMetadata({
      model: 'gemini-helium',
      apiKey: 'AIzaShouldBeStripped1234567890',
      authToken: 'Bearer secret-token',
      nested: { password: 'nope', note: 'Bearer abc.def.ghi kept safely' },
    });
    assert.equal('apiKey' in cleanMeta, false);
    assert.equal('authToken' in cleanMeta, false);
    assert.equal((cleanMeta.nested as Record<string, unknown>).password, undefined);
    assert.ok(String((cleanMeta.nested as Record<string, unknown>).note).includes('[REDACTED]'));

    // Create two isolated temporary users to verify strict ownership enforcement in PostgreSQL
    const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const [owner] = await db
      .insert(users)
      .values({ uid: `test_owner_${stamp}`, email: `owner_${stamp}@example.com`, name: 'Test Owner' })
      .returning();
    const [intruder] = await db
      .insert(users)
      .values({ uid: `test_other_${stamp}`, email: `other_${stamp}@example.com`, name: 'Test Other' })
      .returning();

    try {
      const [wf] = await db
        .insert(articleWorkflows)
        .values({
          userId: owner.id,
          title: 'Isolation Test Workflow',
          topic: 'Oncology RAG',
          sourceNotes: SAMPLE_NOTES,
          status: 'approved',
          finalApproved: true,
        })
        .returning();

      await db.insert(articleEvidence).values({
        workflowId: wf.id,
        userId: owner.id,
        evidenceId: 'E001',
        claim: 'Test fact',
        sourceText: 'Sample quote',
        sourceVerified: true,
      });

      const [draft] = await db
        .insert(articleDrafts)
        .values({
          workflowId: wf.id,
          userId: owner.id,
          version: 1,
          reviewRound: 0,
          articleText: SUPPORTED_ARTICLE_TEXT,
          wordCount: 185,
        })
        .returning();

      await db.insert(articleClaims).values({
        draftId: draft.id,
        workflowId: wf.id,
        userId: owner.id,
        claimId: 'C001',
        text: 'Linked test claim',
        evidenceIds: ['E001'],
        verificationStatus: 'verified',
      });

      await db.insert(articleCriticReviews).values({
        workflowId: wf.id,
        draftId: draft.id,
        userId: owner.id,
        reviewRound: 1,
        approved: true,
        effectiveApproved: true,
        overallScore: 93,
        wordCount: 185,
        wordCountOk: true,
      });

      await db.insert(articleExecutionLogs).values({
        workflowId: wf.id,
        userId: owner.id,
        agentName: 'Critic',
        status: 'approved',
        reviewRound: 1,
        extractedFactsCount: 1,
        articleClaimsCount: 1,
        supportedClaimsCount: 1,
        rejectedClaimsCount: 0,
        approvalDecision: 'approved',
        metadata: cleanMeta,
      });

      const ownerDetail = await getWorkflowDetailForUser(wf.id, owner.id);
      assert.ok(ownerDetail);
      assert.equal(ownerDetail.evidence.length, 1);
      assert.equal(ownerDetail.criticReviews.length, 1);
      assert.equal(ownerDetail.executionLogs[0].agentName, 'Critic');

      const intruderDetail = await getWorkflowDetailForUser(wf.id, intruder.id);
      assert.equal(intruderDetail, null, 'Another user MUST NOT access owner workflow');
    } finally {
      await db.delete(users).where(eq(users.id, owner.id));
      await db.delete(users).where(eq(users.id, intruder.id));
    }
  });

  // 12. Malformed Gemini/agent response handling
  await test('12. Malformed Researcher, Writer, and Critic responses throw clear schema errors', async () => {
    const malformedProvider: ArticleAgentProvider = {
      modelName: 'test-model',
      runResearcher: async () => ({ unexpected: 'payload' }),
      runWriter: async () => ({ article_text: 12345 }),
      runCritic: async () => ({ approved: 'yes' }),
    };

    await assert.rejects(
      () =>
        executeArticlePipeline({
          sourceNotes: SAMPLE_NOTES,
          topic: 'RAG',
          provider: malformedProvider,
        }),
      /Malformed Researcher agent output/
    );

    const validatedEv = validateResearcherOutput(VALID_RESEARCHER_FIXTURE, SAMPLE_NOTES);
    assert.throws(
      () => validateWriterDraft({ article_text: '' }, validatedEv, 200),
      /Malformed Writer agent output/
    );
    const validDraft = validateWriterDraft(VALID_WRITER_FIXTURE, validatedEv, 200);
    assert.throws(
      () => validateCriticOutput({ approved: 'not-a-bool' }, validDraft, 200),
      /Malformed Critic agent output/
    );
  });

  // 13. Empty or insufficient research notes
  await test('13. Empty or insufficient notes stop cleanly with insufficient_evidence status', async () => {
    let calledAgent = false;
    const provider: ArticleAgentProvider = {
      modelName: 'test-model',
      runResearcher: async () => {
        calledAgent = true;
        return { facts: [], key_concepts: [], contradictions: [], missing_information: [] };
      },
      runWriter: async () => VALID_WRITER_FIXTURE,
      runCritic: async () => ({ approved: true, overall_score: 100, issues: [], feedback_for_writer: '', missing_information: [], contradictions: [] }),
    };

    const emptyRes = await executeArticlePipeline({ sourceNotes: '   ', topic: 'Any', provider });
    assert.equal(emptyRes.finalStatus, 'insufficient_evidence');
    assert.equal(emptyRes.finalApproved, false);
    assert.equal(calledAgent, false, 'Must short-circuit before calling Gemini on empty notes');

    const tooShortRes = await executeArticlePipeline({
      sourceNotes: 'RAG improves accuracy in some tests.',
      topic: 'RAG',
      provider,
    });
    assert.equal(tooShortRes.finalStatus, 'insufficient_evidence');
    assert.equal(calledAgent, false);

    // Notes long enough, but Researcher finds zero facts
    const zeroFactRes = await executeArticlePipeline({
      sourceNotes: SAMPLE_NOTES,
      topic: 'RAG',
      provider,
    });
    assert.equal(zeroFactRes.finalStatus, 'insufficient_evidence');
    assert.equal(calledAgent, true);
  });

  console.log(`\nAll ${passed} tests passed!`);
  process.exit(0);
}

runAll().catch((err) => {
  console.error('\nTEST FAILURE:', err);
  process.exit(1);
});
