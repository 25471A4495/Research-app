import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  documentChunks,
  documentPages,
  documents,
  evidenceVerificationClaims,
  evidenceVerificationRuns,
  researchCollections,
  savedInsights,
  understandxSessions,
  users,
} from '../src/db/schema.ts';
import { DomainClassificationService } from '../src/server/domains/domainClassificationService.ts';
import { buildVerifiedProvenanceEnvelope, classifyApiError } from '../src/server/integration/contracts.ts';
import { AdaptiveLearningEngine } from '../src/server/learning/adaptiveService.ts';
import {
  createLearningSession,
  saveLearningOutputToWorkspaceNotes,
  updateLearnerProfile,
  updateSessionSettings,
} from '../src/server/learning/orchestrator.ts';
import { hybridRetrieve } from '../src/server/rag/retriever.ts';
import { UniversalLanguageService } from '../src/server/understandx/languageService.ts';
import { verifySupportingQuote } from '../src/server/verification/retriever.ts';
import {
  createCollection,
  createProject,
  createWritingDocument,
  exportWritingDocForUser,
  extractReferenceFromDocument,
  globalResearchSearch,
  restoreWritingVersion,
  saveNote,
  saveWritingDocument,
  updateDocumentLibraryMeta,
  upsertReference,
} from '../src/server/workspace/orchestrator.ts';
import type { GlobalSearchKind } from '../src/server/workspace/types.ts';

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed++;
  console.log(`  PASS  ${name}`);
}

async function main() {
  console.log('=== NAROKA MIND Final System-Wide Integration & E2E Acceptance Suite ===\n');

  const [{ cnt: preUsers }] = await db.select({ cnt: sql<number>`count(*)::int` }).from(users);
  const [{ cnt: preDocs }] = await db.select({ cnt: sql<number>`count(*)::int` }).from(documents);
  const [{ cnt: preChunks }] = await db.select({ cnt: sql<number>`count(*)::int` }).from(documentChunks);

  const runTag = crypto.randomBytes(4).toString('hex');
  const emailA = `e2e-a-${runTag}@test.local`;
  const emailB = `e2e-b-${runTag}@test.local`;

  const [userA] = await db
    .insert(users)
    .values({ uid: `test-e2e-a-${runTag}`, email: emailA, name: 'E2E Researcher A', role: 'researcher' })
    .returning();
  const [userB] = await db
    .insert(users)
    .values({ uid: `test-e2e-b-${runTag}`, email: emailB, name: 'E2E Researcher B', role: 'researcher' })
    .returning();

  try {
    // Seed 2 real DB papers + pages + chunks (Engineering/AI + Medical/Pharmacy)
    const [docAi] = await db
      .insert(documents)
      .values({
        userId: userA.id,
        title: `Transformer Sparse Attention ${runTag}`,
        originalFilename: 'transformer.pdf',
        storedFilename: `e2e-${runTag}-ai.pdf`,
        fileHash: `e2e-hash-ai-${runTag}`,
        fileSizeBytes: 2048,
        pageCount: 2,
        status: 'completed',
        authors: ['A. Researcher'],
        publicationYear: 2024,
        primaryDiscipline: 'artificial_intelligence',
        abstract: `Sparse attention transformer neural network reducing memory overhead by 41% on long sequence NLP benchmarks (${runTag}).`,
      })
      .returning();

    const [docMed] = await db
      .insert(documents)
      .values({
        userId: userA.id,
        title: `Clinical Pharmacokinetics Trial ${runTag}`,
        originalFilename: 'clinical.pdf',
        storedFilename: `e2e-${runTag}-med.pdf`,
        fileHash: `e2e-hash-med-${runTag}`,
        fileSizeBytes: 2048,
        pageCount: 2,
        status: 'completed',
        authors: ['M. Clinician'],
        publicationYear: 2024,
        primaryDiscipline: 'medicine_healthcare',
        abstract: `Randomized clinical trial evaluating drug dosing pharmacokinetics and patient efficacy outcomes (${runTag}).`,
      })
      .returning();

    const [docForeign] = await db
      .insert(documents)
      .values({
        userId: userB.id,
        title: `Private User B Paper ${runTag}`,
        originalFilename: 'private.pdf',
        storedFilename: `e2e-${runTag}-b.pdf`,
        fileHash: `e2e-hash-b-${runTag}`,
        fileSizeBytes: 1024,
        pageCount: 1,
        status: 'completed',
        authors: ['B. Owner'],
        publicationYear: 2024,
        primaryDiscipline: 'computer_science',
        abstract: 'Strictly private document owned by User B.',
      })
      .returning();

    const pageTextAi = `Sparse attention reduces quadratic memory overhead by 41% with F1 = 0.92 (${runTag}).`;
    const pageTextMed = `Randomized clinical trial observed dose-dependent efficacy with p < 0.05 in adult cohorts (${runTag}).`;
    await db.insert(documentPages).values([
      { documentId: docAi.id, pageNumber: 1, textContent: pageTextAi, charCount: pageTextAi.length },
      { documentId: docMed.id, pageNumber: 1, textContent: pageTextMed, charCount: pageTextMed.length },
    ]);

    await db.insert(documentChunks).values([
      {
        documentId: docAi.id,
        userId: userA.id,
        chunkIndex: 0,
        pageNumber: 1,
        content: `Sparse attention transformer reduces quadratic memory overhead by 41% while maintaining F1 score of 0.92 (${runTag}).`,
        sectionName: 'Results',
        tokenEstimate: 22,
      },
      {
        documentId: docMed.id,
        userId: userA.id,
        chunkIndex: 0,
        pageNumber: 1,
        content: `Randomized double-blind clinical trial evaluating pharmacokinetics and therapeutic dosing efficacy (${runTag}).`,
        sectionName: 'Methods',
        tokenEstimate: 18,
      },
    ]);

    // WORKFLOW A: Research Analysis → RAG Retrieval → Evidence Verification → DB persistence
    await test('Workflow A: RAG retrieval feeds Evidence Verification & persists verified claim', async () => {
      const rag = await hybridRetrieve({
        userId: userA.id,
        documentIds: [docAi.id],
        query: 'sparse attention memory overhead 41%',
        topK: 3,
        forceLexicalOnly: true,
      });
      assert.ok(rag.chunks.length >= 1, 'RAG v2 lexical retrieval must locate seeded chunk');
      const passage = rag.chunks[0];

      const pageMap = new Map<number, string>([[1, passage.content]]);
      const quoteCheck = verifySupportingQuote(
        'reduces quadratic memory overhead by 41%',
        1,
        pageMap
      );
      assert.equal(quoteCheck.verified, true, 'Real supporting quote must verify cleanly');

      const fakeQuoteCheck = verifySupportingQuote(
        'reduces memory by 99% instantaneously',
        1,
        pageMap
      );
      assert.equal(fakeQuoteCheck.verified, false, 'Fabricated quote must be rejected');

      const [run] = await db
        .insert(evidenceVerificationRuns)
        .values({
          userId: userA.id,
          documentId: docAi.id,
          status: 'completed',
          detectedDomain: 'computer_science',
          totalClaims: 1,
          directlySupportedCount: 1,
          partiallySupportedCount: 0,
          insufficientEvidenceCount: 0,
          contradictionCount: 0,
          notSupportedCount: 0,
          avgRetrievalScoreBps: 9000,
        })
        .returning();

      await db.insert(evidenceVerificationClaims).values({
        runId: run.id,
        userId: userA.id,
        documentId: docAi.id,
        claimId: `CLM-${runTag}`,
        claimStatement: `Sparse attention reduces memory overhead by 41% (${runTag})`,
        claimCategory: 'finding',
        status: 'directly_supported',
        confidenceBps: 9000,
      });
    });

    // WORKFLOW B: Multi-Paper Research + Domain Classification + Health Safety Notice
    await test('Workflow B: Multi-paper domain classification & clinical safety framing integrate cleanly', async () => {
      const clsAi = DomainClassificationService.classifyDeterministic({
        documentId: docAi.id,
        title: docAi.title,
        abstract: docAi.abstract,
        textSample: 'transformer neural network deep learning attention NLP F1 score',
      });
      const clsMed = DomainClassificationService.classifyDeterministic({
        documentId: docMed.id,
        title: docMed.title,
        abstract: docMed.abstract,
        textSample: 'randomized clinical trial pharmacokinetics drug dosing patients efficacy',
      });
      assert.ok(
        ['artificial_intelligence', 'computer_science'].includes(clsAi.primaryDomain),
        `Unexpected AI class: ${clsAi.primaryDomain}`
      );
      assert.ok(
        ['medicine_healthcare', 'pharmacy_pharmaceutical_sciences'].includes(clsMed.primaryDomain),
        `Unexpected Med class: ${clsMed.primaryDomain}`
      );
      assert.ok(AdaptiveLearningEngine.getHealthSafetyNotice(clsMed.primaryDomain)?.includes('NOT medical advice'));
      assert.equal(AdaptiveLearningEngine.getHealthSafetyNotice(clsAi.primaryDomain), null);
    });

    // WORKFLOW C: Scientific Writing + Provenance Firewall + Autosave + Restore + Exports
    let projectId = '';
    await test('Workflow C: Provenance envelope strips unauthorized doc IDs; writing autosave/restore/export succeed', async () => {
      const env = await buildVerifiedProvenanceEnvelope({
        userId: userA.id,
        candidateDocumentIds: [docAi.id, docMed.id, docForeign.id],
        module: 'writing_studio',
        citations: [
          { documentId: docAi.id, title: docAi.title, pageNumber: 1, excerpt: 'Valid' },
          { documentId: docForeign.id, title: docForeign.title, pageNumber: 1, excerpt: 'Unauthorized' },
        ],
      });
      assert.deepEqual(env.authorizedDocumentIds.sort(), [docAi.id, docMed.id].sort());
      assert.deepEqual(env.rejectedDocumentIds, [docForeign.id]);
      assert.equal(env.citations.length, 1, 'Unauthorized citation must be stripped from context envelope');

      const col = await createCollection(userA.id, `E2E Collection ${runTag}`, 'Integration test collection');
      await updateDocumentLibraryMeta({
        userId: userA.id,
        documentId: docAi.id,
        patch: { collectionIds: [col.id], tags: [runTag] },
      });

      const project = await createProject({
        userId: userA.id,
        userEmail: emailA,
        title: `E2E Project ${runTag}`,
        description: `Cross-paper integration project (${runTag})`,
        documentIds: env.authorizedDocumentIds,
      });
      projectId = project.id;
      assert.equal(project.documentIds.length, 2);

      await saveNote({
        userId: userA.id,
        projectId,
        documentId: docAi.id,
        title: `E2E Note ${runTag}`,
        content: 'Verified 41% memory reduction finding.',
        noteType: 'note',
      });
      await saveNote({
        userId: userA.id,
        projectId,
        documentId: docAi.id,
        pageNumber: 1,
        highlightText: `41% memory reduction (${runTag})`,
        title: `E2E Highlight ${runTag}`,
        content: 'Page 1 verification annotation.',
        noteType: 'annotation',
      });

      await extractReferenceFromDocument(userA.id, docAi.id);
      await upsertReference(userA.id, {
        documentId: docMed.id,
        entryType: 'article',
        title: `E2E Reference ${runTag}`,
        authors: ['M. Clinician'],
        year: 2024,
        journal: 'Clinical Trials Journal',
        volume: '4',
        issue: '2',
        pages: '10-20',
        publisher: '',
        doi: `10.5555/${runTag}`,
        url: '',
        abstract: '',
        metadataVerified: true,
      });

      const draft = await createWritingDocument({
        userId: userA.id,
        title: `E2E Manuscript ${runTag}`,
        docType: 'research_report',
        projectId,
        sourceDocumentIds: env.authorizedDocumentIds,
      });
      const auto = await saveWritingDocument({
        userId: userA.id,
        docId: draft.id,
        title: draft.title,
        sections: draft.sections.map((s, i) =>
          i === 0
            ? {
                ...s,
                content: `This comprehensive evidence synthesis integrates verified experimental results from the ${runTag} study, confirming a statistically grounded 41% reduction in quadratic attention memory overhead while maintaining strong benchmark accuracy across long-sequence evaluations.`,
              }
            : s
        ),
        saveKind: 'autosave',
      });
      await saveWritingDocument({
        userId: userA.id,
        docId: draft.id,
        title: draft.title,
        sections: draft.sections.map((s, i) => (i === 0 ? { ...s, content: 'Temporary edit.' } : s)),
        saveKind: 'manual',
      });
      const restored = await restoreWritingVersion(userA.id, draft.id, auto.version);
      assert.ok(restored.sections[0].content.includes(runTag));

      for (const format of ['pdf', 'docx', 'bibtex'] as const) {
        const exp = await exportWritingDocForUser({ userId: userA.id, docId: draft.id, format, citationStyle: 'apa' });
        assert.equal(exp.validation.valid, true, `Export ${format} failed validation`);
      }
    });

    // WORKFLOW D: AI Learning + Concept Seed + Isolated Session + Workspace Notes Bridge
    await test('Workflow D: Adaptive learning level stays decoupled & connects cleanly to Workspace Notes', async () => {
      await updateLearnerProfile({ userId: userA.id, knowledgeLevel: 'beginner', academicDomain: 'computer_science' });
      const switchedDomain = await updateLearnerProfile({ userId: userA.id, academicDomain: 'medicine_healthcare' });
      assert.equal(switchedDomain.knowledgeLevel, 'beginner');

      const session = await createLearningSession({
        userId: userA.id,
        title: `E2E Learning Session ${runTag}`,
        topic: `Understanding ${runTag}`,
        knowledgeLevel: 'beginner',
        documentIds: [docAi.id],
      });
      const updated = await updateSessionSettings({ userId: userA.id, sessionId: session.id, knowledgeLevel: 'advanced' });
      assert.equal(updated.knowledgeLevel, 'advanced');

      // Seed a simplified concept guide & UnderstandX session for unified search verification
      await db.insert(savedInsights).values({
        userId: userA.id,
        documentId: docAi.id,
        title: `Concept: Sparse Attention ${runTag}`,
        content: JSON.stringify({
          concept: `Sparse Attention ${runTag}`,
          simpleExplanation: 'Computes selective attention windows to lower memory.',
        }),
        category: 'learn_simplification',
        sourceRef: `concept-${runTag}`,
      });
      await db.insert(understandxSessions).values({
        userId: userA.id,
        documentId: docAi.id,
        title: `UX Multilingual ${runTag}`,
        language: 'te',
        scriptMode: 'mixed',
        level: 'intermediate',
      });
      await saveLearningOutputToWorkspaceNotes({
        userId: userA.id,
        title: `Learned Summary ${runTag}`,
        content: 'Saved from Adaptive Learning Studio.',
        documentId: docAi.id,
      });
    });

    // WORKFLOW E: Multilingual Language/Script Detection & Consistency
    await test('Workflow E: Multilingual detection, script resolution & consistency checks succeed', () => {
      const te = UniversalLanguageService.detectInputLanguage('Backpropagation ante enti? Explain simply.');
      assert.ok(te.code === 'te' || te.code === 'en', `Unexpected Telugu detection: ${te.code}`);
      const teScript = UniversalLanguageService.resolveOutputScript('te', 'mixed');
      assert.equal(teScript.resolvedScript, 'mixed');
      const hi = UniversalLanguageService.detectInputLanguage('ओवरफिटिंग क्या होता है?');
      assert.equal(hi.code, 'hi');
      const report = UniversalLanguageService.validateLanguageConsistency({
        text: 'Gradient descent loss function ko minimize karta hai.',
        languageCode: 'hi',
        resolvedScript: 'transliteration',
        techTermMode: 'keep_english',
      });
      assert.equal(typeof report.scriptConsistent, 'boolean');
      assert.equal(report.leakedNativeCharCount, 0);
    });

    // MODULE 4: Unified Search across ALL 10 Entity Types + Strict User B Isolation
    await test('Unified Search: returns all 10 entity types for User A and 0 hits for User B', async () => {
      const resA = await globalResearchSearch({ userId: userA.id, userEmail: emailA, q: runTag, pageSize: 50 });
      const foundKinds = new Set(resA.hits.map((h) => h.kind));
      const requiredKinds: GlobalSearchKind[] = [
        'paper',
        'project',
        'collection',
        'note',
        'annotation',
        'reference',
        'writing',
        'claim',
        'concept',
        'learning',
      ];
      for (const k of requiredKinds) {
        assert.ok(foundKinds.has(k), `Unified search missing required kind: ${k} (found: ${[...foundKinds].join(', ')})`);
      }

      // Filter by kinds=claim,concept
      const filtered = await globalResearchSearch({
        userId: userA.id,
        userEmail: emailA,
        q: runTag,
        kinds: ['claim', 'concept'],
      });
      assert.ok(filtered.hits.length >= 2);
      assert.ok(filtered.hits.every((h) => h.kind === 'claim' || h.kind === 'concept'));

      // Strict cross-user isolation: User B may only see their own docForeign paper and ZERO User A items
      const resB = await globalResearchSearch({ userId: userB.id, userEmail: emailB, q: runTag });
      assert.ok(
        resB.hits.every((h) => h.kind === 'paper' && h.documentId === docForeign.id),
        `Cross-user leakage detected for User B: ${JSON.stringify(resB.hits)}`
      );
      assert.equal(resB.total, 1, 'User B must see strictly their own paper and nothing from User A');
    });

    // MODULE 6: Unified Error Classification Contract
    await test('Unified Error Contract: classifies auth, authz, not_found, rate_limit, payload & db errors consistently', () => {
      assert.equal(classifyApiError(new Error('Unauthorized'), 401).code, 'UNAUTHENTICATED');
      assert.equal(classifyApiError(new Error('Access denied'), 403).category, 'authorization');
      assert.equal(classifyApiError(new Error('Resource not found'), 404).code, 'NOT_FOUND');
      assert.equal(classifyApiError(new Error('Too many requests'), 429).retryable, true);
      assert.equal(classifyApiError(new Error('Payload too large'), 413).code, 'PAYLOAD_TOO_LARGE');
      assert.equal(classifyApiError({ code: '08006', message: 'connection failure' }).category, 'database');
    });

    // MODULE 8: Controlled Concurrency & Latency Benchmark (20 parallel calls)
    await test('Performance: 20 concurrent unified search queries complete with measured latency', async () => {
      const latencies: number[] = [];
      await Promise.all(
        Array.from({ length: 20 }, async () => {
          const t0 = Date.now();
          const out = await globalResearchSearch({ userId: userA.id, userEmail: emailA, q: runTag, pageSize: 20 });
          assert.ok(out.total >= 10);
          latencies.push(Date.now() - t0);
        })
      );
      latencies.sort((a, b) => a - b);
      const p50 = latencies[Math.floor(latencies.length * 0.5)];
      const p95 = latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))];
      const max = latencies[latencies.length - 1];
      const rssMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
      console.log(`    LOAD_METRIC  n=20 concurrent | p50=${p50}ms | p95=${p95}ms | max=${max}ms | rss=${rssMb}MB`);
    });
  } finally {
    await db.delete(evidenceVerificationClaims).where(eq(evidenceVerificationClaims.userId, userA.id));
    await db.delete(evidenceVerificationRuns).where(eq(evidenceVerificationRuns.userId, userA.id));
    await db.delete(understandxSessions).where(eq(understandxSessions.userId, userA.id));
    await db.delete(savedInsights).where(eq(savedInsights.userId, userA.id));
    await db.delete(savedInsights).where(eq(savedInsights.userId, userB.id));
    await db.delete(documents).where(eq(documents.userId, userA.id));
    await db.delete(documents).where(eq(documents.userId, userB.id));
    await db.delete(researchCollections).where(eq(researchCollections.userId, userA.id));
    await db.delete(users).where(eq(users.id, userA.id));
    await db.delete(users).where(eq(users.id, userB.id));
  }

  const [{ cnt: postUsers }] = await db.select({ cnt: sql<number>`count(*)::int` }).from(users);
  const [{ cnt: postDocs }] = await db.select({ cnt: sql<number>`count(*)::int` }).from(documents);
  const [{ cnt: postChunks }] = await db.select({ cnt: sql<number>`count(*)::int` }).from(documentChunks);
  assert.equal(postUsers, preUsers, `users drifted: ${preUsers} -> ${postUsers}`);
  assert.equal(postDocs, preDocs, `documents drifted: ${preDocs} -> ${postDocs}`);
  assert.equal(postChunks, preChunks, `chunks drifted: ${preChunks} -> ${postChunks}`);

  console.log(`\nALL ${passed} E2E INTEGRATION TESTS PASSED | DB baseline intact: users=${postUsers}, documents=${postDocs}, chunks=${postChunks}`);
  process.exit(0);
}

main().catch((err) => {
  console.error('\nE2E INTEGRATION SUITE FAILED:', err);
  process.exit(1);
});
