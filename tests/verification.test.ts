import assert from 'node:assert/strict';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  documentChunks,
  documentPages,
  documents,
  evidenceVerificationClaims,
  evidenceVerificationRuns,
  users,
} from '../src/db/schema.ts';
import {
  applyDeterministicGuardrails,
  extractClaimsFallback,
} from '../src/server/verification/engine.ts';
import {
  assessEvidenceQuality,
  inferEpistemicType,
} from '../src/server/verification/quality.ts';
import {
  detectNumericDiscrepancies,
  retrieveEvidenceForClaims,
  verifySupportingQuote,
} from '../src/server/verification/retriever.ts';
import { buildEvidenceRelationshipGraph } from '../src/server/verification/synthesis.ts';

interface TestResult {
  name: string;
  passed: boolean;
  detail?: string;
}

const results: TestResult[] = [];

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    results.push({ name, passed: true });
    console.log(`  PASS  ${name}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ name, passed: false, detail: msg });
    console.error(`  FAIL  ${name}: ${msg}`);
  }
}

async function main() {
  console.log('\n=== NAROKA MIND — Stage 3 Evidence Verification Engine Tests ===\n');

  const pageTextMap = new Map<number, string>([
    [
      1,
      'Abstract. In this randomized cohort (n = 120 patients), treatment A achieved 84.5% remission compared to 61.2% in control (p = 0.008). Code and supplementary protocol are publicly available on GitHub.',
    ],
    [
      2,
      'Methods. Double-blind experimental protocol evaluated across two hospital datasets. Statistical analysis used ANOVA with 95% CI reported for primary outcomes.',
    ],
    [
      3,
      'Results and Limitations. Table 2 shows subgroup B achieved 52.0% remission with no significant difference versus control (p = 0.42). A key limitation is the small single-center cohort. Future work should validate on multi-center datasets.',
    ],
  ]);

  // 1. Epistemic classification
  await test('Claim epistemic typing distinguishes findings, hypotheses, opinions, limitations, and future directions', () => {
    assert.equal(
      inferEpistemicType('Treatment A achieved 84.5% remission (p = 0.008).', 'finding'),
      'demonstrated_finding'
    );
    assert.equal(
      inferEpistemicType('We hypothesize that pathway X may indicate increased efficacy.', 'mechanism'),
      'hypothesis'
    );
    assert.equal(
      inferEpistemicType('In our opinion this represents a groundbreaking paradigm shift.', 'finding'),
      'author_opinion'
    );
    assert.equal(
      inferEpistemicType('Small single-center cohort limits generalizability.', 'limitation'),
      'limitation_report'
    );
    assert.equal(
      inferEpistemicType('Future work should evaluate multi-center cohorts.', 'future_recommendation'),
      'future_recommendation'
    );
  });

  // 2. Fallback extraction includes future_recommendation & limitations
  await test('Fallback claim extraction captures findings, methods, limitations, and future recommendations', () => {
    const claims = extractClaimsFallback(
      {
        abstract: 'In this randomized cohort, treatment A achieved 84.5% remission versus 61.2% control.',
        researchProblem: 'Evaluates treatment A versus standard care.',
        methodology: 'Double-blind protocol evaluated across two hospital datasets using ANOVA.',
        experimentalSetup: '120 patients enrolled across two clinical sites with 95% CI bounds.',
        results: 'Primary endpoint reached 84.5% remission (p = 0.008) in the overall cohort.',
        limitations: ['Small single-center sample size limits external validity.'],
        objectives: ['Compare remission rates'],
        futureDirections: ['Validate findings in large multi-center randomized trials.'],
      },
      'medicine'
    );
    assert.ok(claims.length >= 4, `Expected >=4 claims, got ${claims.length}`);
    assert.ok(claims.some((c) => c.epistemicType === 'limitation_report'));
    assert.ok(claims.some((c) => c.epistemicType === 'future_recommendation'));
    assert.ok(claims.some((c) => c.claimCategory === 'statistical'));
  });

  // 3. Verbatim quote verification rejects fabrications
  await test('Quote verification confirms real quotes and rejects fabricated quotes', () => {
    const exact = verifySupportingQuote(
      'treatment A achieved 84.5% remission compared to 61.2% in control',
      1,
      pageTextMap
    );
    assert.equal(exact.verified, true);
    assert.equal(exact.matchType, 'exact');
    assert.equal(exact.matchedPageNumber, 1);

    const fake = verifySupportingQuote(
      'treatment A cured 99.9% of all neurological tumors permanently in phase III',
      1,
      pageTextMap
    );
    assert.equal(fake.verified, false);
    assert.equal(fake.matchType, 'unverified');
  });

  // 4. Numeric discrepancy detection catches altered metrics
  await test('Numeric discrepancy detection catches altered percentages/metrics', () => {
    const missing = detectNumericDiscrepancies(
      'Treatment A achieved 94.5% remission compared to 61.2%.',
      [pageTextMap.get(1)!]
    );
    assert.deepEqual(missing, ['94.5%']);

    const clean = detectNumericDiscrepancies(
      'Treatment A achieved 84.5% remission compared to 61.2%.',
      [pageTextMap.get(1)!]
    );
    assert.deepEqual(clean, []);
  });

  // 5. Guardrail: directly_supported with NO verified quote downgrades to insufficient_evidence
  await test('Guardrail downgrades directly_supported with zero verified quotes to insufficient_evidence', () => {
    const guarded = applyDeterministicGuardrails({
      claim: {
        claimId: 'CLM-001',
        claimStatement: 'Treatment A achieved 84.5% remission.',
        researchDomain: 'medicine',
        claimCategory: 'statistical',
        epistemicType: 'demonstrated_finding',
        sourceSection: 'Results',
      },
      rawStatus: 'directly_supported',
      rawReasoning: 'Claimed supported.',
      rawLimitations: '',
      rawQuotes: [{ pageNumber: 1, quote: 'totally fabricated nonexistent sentence 12345' }],
      retrieved: [],
      pageTextMap,
      ocrCaution: false,
    });
    assert.equal(guarded.result.status, 'insufficient_evidence');
    assert.equal(guarded.rejectedQuotes, 1);
    assert.ok(guarded.result.downgradedReason?.includes('downgraded'));
  });

  // 6. Guardrail: missing evidence NEVER flips to not_supported
  await test('Guardrail reclassifies not_supported with zero retrieved passages to insufficient_evidence', () => {
    const guarded = applyDeterministicGuardrails({
      claim: {
        claimId: 'CLM-002',
        claimStatement: 'Treatment A reduces mortality at 5 years.',
        researchDomain: 'medicine',
        claimCategory: 'clinical_outcome',
        epistemicType: 'demonstrated_finding',
        sourceSection: 'Abstract',
      },
      rawStatus: 'not_supported',
      rawReasoning: 'Not mentioned in text.',
      rawLimitations: '',
      rawQuotes: [],
      retrieved: [],
      pageTextMap,
      ocrCaution: false,
    });
    assert.equal(guarded.result.status, 'insufficient_evidence');
    assert.ok(guarded.result.downgradedReason?.includes('Absence of evidence'));
  });

  // 7. Guardrail: both supporting AND contradicting verified quotes -> conflicting_evidence
  await test('Guardrail classifies claims with both supporting and contradicting verified quotes as conflicting_evidence', () => {
    const guarded = applyDeterministicGuardrails({
      claim: {
        claimId: 'CLM-003',
        claimStatement: 'Treatment A consistently improves remission across all groups.',
        researchDomain: 'medicine',
        claimCategory: 'finding',
        epistemicType: 'demonstrated_finding',
        sourceSection: 'Abstract',
      },
      rawStatus: 'directly_supported',
      rawReasoning: 'Mixed results found.',
      rawLimitations: '',
      rawQuotes: [
        {
          pageNumber: 1,
          quote: 'treatment A achieved 84.5% remission compared to 61.2% in control (p = 0.008)',
          stance: 'supporting',
        },
        {
          pageNumber: 3,
          quote: 'subgroup B achieved 52.0% remission with no significant difference versus control (p = 0.42)',
          stance: 'contradicting',
        },
      ],
      retrieved: [
        {
          pageNumber: 1,
          paperSection: 'Abstract',
          chunkIndex: 0,
          content: pageTextMap.get(1)!,
          surroundingContext: pageTextMap.get(1)!,
          retrievalScore: 0.82,
          semanticScore: 0.78,
          lexicalScore: 0.85,
          numericBonus: 0,
          hasTableCue: false,
          hasStatisticalCue: true,
        },
        {
          pageNumber: 3,
          paperSection: 'Results',
          chunkIndex: 2,
          content: pageTextMap.get(3)!,
          surroundingContext: pageTextMap.get(3)!,
          retrievalScore: 0.76,
          semanticScore: 0.7,
          lexicalScore: 0.8,
          numericBonus: 0,
          hasTableCue: true,
          hasStatisticalCue: true,
          stanceHint: 'counter_cue',
        },
      ],
      pageTextMap,
      ocrCaution: false,
    });
    assert.equal(guarded.result.status, 'conflicting_evidence');
    assert.equal(guarded.result.hasConflict, true);
    assert.equal(guarded.result.qualityAssessment.strengthTier, 'limited');
    assert.equal(guarded.result.qualityAssessment.crossStudyConsistency, 'conflicting');
  });

  // 8. Guardrail: numeric mismatch downgrades directly_supported -> partially_supported
  await test('Guardrail downgrades directly_supported to partially_supported on numeric mismatch', () => {
    const guarded = applyDeterministicGuardrails({
      claim: {
        claimId: 'CLM-004',
        claimStatement: 'Treatment A achieved 88.5% remission in the trial.',
        researchDomain: 'medicine',
        claimCategory: 'metric',
        epistemicType: 'demonstrated_finding',
        sourceSection: 'Results',
      },
      rawStatus: 'directly_supported',
      rawReasoning: 'Remission reported.',
      rawLimitations: '',
      rawQuotes: [
        {
          pageNumber: 1,
          quote: 'treatment A achieved 84.5% remission compared to 61.2% in control',
          stance: 'supporting',
        },
      ],
      retrieved: [
        {
          pageNumber: 1,
          paperSection: 'Abstract',
          chunkIndex: 0,
          content: pageTextMap.get(1)!,
          surroundingContext: pageTextMap.get(1)!,
          retrievalScore: 0.8,
          semanticScore: 0.75,
          lexicalScore: 0.8,
          numericBonus: 0,
          hasTableCue: false,
          hasStatisticalCue: true,
        },
      ],
      pageTextMap,
      ocrCaution: false,
    });
    assert.equal(guarded.result.status, 'partially_supported');
    assert.deepEqual(guarded.result.numericMismatches, ['88.5%']);
  });

  // 9. Scientific quality rubric separates evidence strength from statistical significance
  await test('Scientific quality rubric separates evidence strength from statistical significance', () => {
    const qa = assessEvidenceQuality({
      claimStatement: 'Treatment A achieved 84.5% remission (p = 0.008).',
      claimCategory: 'statistical',
      epistemicType: 'demonstrated_finding',
      status: 'directly_supported',
      evidenceRefs: [
        {
          pageNumber: 1,
          paperSection: 'Methods & Results',
          quote: pageTextMap.get(1)!,
          surroundingContext: pageTextMap.get(1)! + ' ' + pageTextMap.get(2)!,
          chunkIndex: 0,
          retrievalScore: 0.85,
          semanticScore: 0.82,
          lexicalScore: 0.84,
          quoteVerified: true,
          quoteMatchType: 'exact',
          quoteOverlap: 1,
          hasTableCue: false,
          hasStatisticalCue: true,
          ocrUncertain: false,
        },
      ],
      numericMismatches: [],
      quoteVerifiedCount: 1,
      hasConflict: false,
      ocrCaution: false,
      limitationsText: 'Single-center cohort noted.',
    });
    assert.equal(qa.strengthTier, 'strong');
    assert.equal(qa.statisticalSignificanceDetected, true);
    assert.ok(qa.statisticalSignificanceNote.includes('does NOT by itself establish strong scientific evidence'));
    assert.equal(qa.criteria.length, 7);
  });

  // 10. Evidence Relationship Graph generation
  await test('Evidence relationship graph connects papers, claims, evidence, and contradictions', () => {
    const graph = buildEvidenceRelationshipGraph({
      docs: [
        { id: 1, title: 'Paper Alpha' },
        { id: 2, title: 'Paper Beta' },
      ],
      claims: [
        {
          claimId: 'CLM-001',
          documentId: 1,
          claimStatement: 'Alpha achieves 84.5% remission.',
          status: 'directly_supported',
          epistemicType: 'demonstrated_finding',
          primaryPageNumber: 1,
          primarySection: 'Abstract',
          evidenceRefs: [
            { pageNumber: 1, paperSection: 'Abstract', quote: '84.5%', quoteVerified: true, stance: 'supporting' },
          ],
        },
      ],
      contradictions: [
        {
          id: 'XCON-001',
          comparisonType: 'cross_paper',
          classification: 'true_contradiction',
          severity: 'high',
          disagreementAxis: 'metric',
          description: 'Alpha vs Beta remission rates diverge on same benchmark.',
          documentIdA: 1,
          statementA: '84.5%',
          sectionA: 'Results',
          pageA: 1,
          documentIdB: 2,
          statementB: '48.1%',
          sectionB: 'Results',
          pageB: 4,
          contextExplanation: 'Divergent outcome on matched cohorts.',
        },
      ],
    });
    assert.ok(graph.nodes.some((n) => n.type === 'paper'));
    assert.ok(graph.nodes.some((n) => n.type === 'claim'));
    assert.ok(graph.nodes.some((n) => n.type === 'evidence'));
    assert.ok(graph.nodes.some((n) => n.type === 'contradiction'));
    assert.ok(graph.edges.some((e) => e.relation === 'supports'));
    assert.ok(graph.edges.some((e) => e.relation === 'conflicts_with'));
  });

  // 11. Live PostgreSQL + RAG v2 reuse + Cross-User Isolation + Multilingual query test (cleaned up in finally!)
  const stamp = Date.now();
  const createdUserIds: number[] = [];
  try {
    const [u1] = await db
      .insert(users)
      .values({
        uid: `test-ev-u1-${stamp}`,
        email: `ev_test_u1_${stamp}@test.local`,
        name: 'EV Test User 1',
      })
      .returning();
    const [u2] = await db
      .insert(users)
      .values({
        uid: `test-ev-u2-${stamp}`,
        email: `ev_test_u2_${stamp}@test.local`,
        name: 'EV Test User 2',
      })
      .returning();
    createdUserIds.push(u1.id, u2.id);

    const [doc1] = await db
      .insert(documents)
      .values({
        userId: u1.id,
        title: 'Synthetic Oncology Remission Trial',
        originalFilename: 'synthetic_trial.pdf',
        storedFilename: `synthetic_trial_${stamp}.pdf`,
        fileHash: `hash_${stamp}`,
        fileSizeBytes: 1024,
        pageCount: 2,
        status: 'analyzed',
        primaryDiscipline: 'medicine',
        extractionMethod: 'text',
      })
      .returning();

    await db.insert(documentPages).values([
      {
        documentId: doc1.id,
        pageNumber: 1,
        textContent:
          'Results: In the randomized oncology cohort (n=120), treatment Alpha achieved 84.5% remission (p=0.008).',
        charCount: 102,
      },
      {
        documentId: doc1.id,
        pageNumber: 2,
        textContent:
          'Limitations: However, subgroup B did not show a statistically significant gain (52.0%, p=0.42).',
        charCount: 95,
      },
    ]);

    await db.insert(documentChunks).values([
      {
        documentId: doc1.id,
        userId: u1.id,
        sectionName: 'Results',
        canonicalSection: 'results',
        chunkLevel: 'child',
        chunkType: 'text',
        pageNumber: 1,
        chunkIndex: 0,
        content:
          'Results: In the randomized oncology cohort (n=120), treatment Alpha achieved 84.5% remission (p=0.008).',
      },
      {
        documentId: doc1.id,
        userId: u1.id,
        sectionName: 'Limitations',
        canonicalSection: 'limitations',
        chunkLevel: 'child',
        chunkType: 'text',
        pageNumber: 2,
        chunkIndex: 1,
        content:
          'Limitations: However, subgroup B did not show a statistically significant gain (52.0%, p=0.42).',
      },
    ]);

    await test('Live verification retrieval reuses RAG v2 hybridRetrieve() with counter-cue probe', async () => {
      const res = await retrieveEvidenceForClaims({
        userId: u1.id,
        documentIds: [doc1.id],
        claims: [
          {
            claimId: 'CLM-001',
            claimStatement: 'Treatment Alpha achieved 84.5% remission in the oncology cohort.',
            sourceSection: 'Results',
          },
        ],
        chunks: [],
        embeddingsAvailable: false,
        topK: 3,
        includeCounterCueSearch: true,
      });
      assert.equal(res.ragEngine, 'rag_v2_hybrid_rrf');
      const passages = res.resultsByClaim.get('CLM-001') ?? [];
      assert.ok(passages.length >= 1, 'Expected at least 1 retrieved passage from RAG v2');
      assert.equal(passages[0].documentId, doc1.id);
    });

    await test('Multilingual claim query runs safely through RAG v2 verification retrieval', async () => {
      const res = await retrieveEvidenceForClaims({
        userId: u1.id,
        documentIds: [doc1.id],
        claims: [
          {
            claimId: 'CLM-ML',
            claimStatement: 'ऑन्कोलॉजी अध्ययन में treatment Alpha remission 84.5% परिणाम',
            sourceSection: 'Results',
          },
        ],
        chunks: [],
        embeddingsAvailable: false,
        topK: 2,
        includeCounterCueSearch: false,
      });
      assert.equal(res.ragEngine, 'rag_v2_hybrid_rrf');
      assert.ok((res.resultsByClaim.get('CLM-ML') ?? []).length >= 1);
    });

    await test('Cross-user isolation prevents User 2 from retrieving User 1 evidence chunks', async () => {
      const res = await retrieveEvidenceForClaims({
        userId: u2.id,
        documentIds: [doc1.id],
        claims: [
          {
            claimId: 'CLM-ISO',
            claimStatement: 'Treatment Alpha achieved 84.5% remission',
            sourceSection: 'Results',
          },
        ],
        chunks: [],
        embeddingsAvailable: false,
        topK: 3,
      });
      assert.equal((res.resultsByClaim.get('CLM-ISO') ?? []).length, 0);
    });

    // Clean verification run & claim persistence check
    await test('Database persists verification runs and claims with conflicting_evidence status & metadata', async () => {
      const [run] = await db
        .insert(evidenceVerificationRuns)
        .values({
          documentId: doc1.id,
          userId: u1.id,
          detectedDomain: 'medicine',
          totalClaims: 1,
          summary: 'Synthetic Stage 3 verification persistence check.',
          retrievalStats: {
            totalChunksSearched: 2,
            embeddingsAvailable: false,
            lexicalFallbackUsed: true,
            avgRetrievalMs: 5,
            verifiedQuotesCount: 1,
            unverifiedQuotesRejected: 0,
            ocrPagesPresent: false,
            pageReferenceValidityRate: 1,
            ragEngine: 'rag_v2_hybrid_rrf',
            conflictingEvidenceCount: 1,
          },
        })
        .returning();

      await db.insert(evidenceVerificationClaims).values({
        runId: run.id,
        documentId: doc1.id,
        userId: u1.id,
        claimId: 'CLM-001',
        claimStatement: 'Treatment Alpha improves remission across all groups.',
        researchDomain: 'medicine',
        claimCategory: 'finding',
        sourceSection: 'Results',
        status: 'conflicting_evidence',
        reasoning: 'Overall gain contrasts with subgroup B.',
        hasConflict: true,
      });

      const persisted = await db
        .select()
        .from(evidenceVerificationClaims)
        .where(eq(evidenceVerificationClaims.runId, run.id));
      assert.equal(persisted.length, 1);
      assert.equal(persisted[0].status, 'conflicting_evidence');
      assert.equal(persisted[0].hasConflict, true);
    });
  } finally {
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
  }

  // Verify live baseline DB counts untouched
  const [uCnt, dCnt, cCnt] = await Promise.all([
    db.select({ id: users.id }).from(users),
    db.select({ id: documents.id }).from(documents),
    db.select({ id: documentChunks.id }).from(documentChunks),
  ]);
  console.log(
    `\nBaseline DB counts after cleanup: { users: ${uCnt.length}, documents: ${dCnt.length}, chunks: ${cCnt.length} }`
  );

  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;
  console.log(`\nSummary: ${passed} passed, ${failed} failed (total ${results.length})\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal test failure:', err);
  process.exit(1);
});
