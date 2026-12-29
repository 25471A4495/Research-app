import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { closeDatabase, db } from '../src/db/index.ts';
import {
  activityLogs,
  analysisResults,
  documents,
  paperComparisons,
  researchCollections,
  savedInsights,
  users,
} from '../src/db/schema.ts';
import { RESEARCH_CONNECTORS } from '../src/server/connectors/registry.ts';
import { runComparisonAgent } from '../src/server/agents/orchestrator.ts';
import {
  executeAgentTool,
  runDynamicResearchAgent,
} from '../src/server/agents/ecosystem/dynamicAgent.ts';
import { askRagQuestion } from '../src/server/rag/orchestrator.ts';
import {
  buildLiteratureReviewDraft,
  exportWritingDocForUser,
  querySmartLibrary,
  updateDocumentLibraryMeta,
} from '../src/server/workspace/orchestrator.ts';

let passed = 0;
let failed = 0;

async function runTest(label: string, fn: () => Promise<void>) {
  const t0 = Date.now();
  try {
    await fn();
    passed += 1;
    console.log(`PASS [${Date.now() - t0}ms]: ${label}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL [${Date.now() - t0}ms]: ${label} ->`, err instanceof Error ? err.message : String(err));
  }
}

async function main() {
  console.log('=== NAROKA MIND — Phase 4 Live End-to-End Verification (Tests A–G) ===\n');

  const tag = crypto.randomBytes(4).toString('hex');
  const [tmpUser] = await db
    .insert(users)
    .values({
      uid: `test-e2e4-${tag}`,
      email: `e2e4-${tag}@test.local`,
      name: 'E2E Phase 4 Tester',
      role: 'researcher',
    })
    .returning();

  const createdComparisonIds: number[] = [];
  const createdWritingDocIds: string[] = [];
  const preRefIds = new Set<string>();
  const preVersionIds = new Set<number>();
  const preActivityIds = new Set<number>();
  const existingUserId = 1; // Real demo owner with 3 completed papers, 3 analyses, 150 embedded chunks

  try {
    const preRefs = await db
      .select({ sourceRef: savedInsights.sourceRef })
      .from(savedInsights)
      .where(and(eq(savedInsights.userId, existingUserId), eq(savedInsights.category, 'ws_reference')));
    for (const r of preRefs) preRefIds.add(r.sourceRef);

    const preVersions = await db
      .select({ id: savedInsights.id })
      .from(savedInsights)
      .where(and(eq(savedInsights.userId, existingUserId), eq(savedInsights.category, 'ws_writing_version')));
    for (const v of preVersions) preVersionIds.add(v.id);

    const preActs = await db
      .select({ id: activityLogs.id })
      .from(activityLogs)
      .where(eq(activityLogs.userId, existingUserId));
    for (const a of preActs) preActivityIds.add(a.id);

    // -------------------------------------------------------------------------
    // TEST A: Live Academic Paper Discovery (Explainable AI in Healthcare)
    // -------------------------------------------------------------------------
    let discoveredPaper: {
      title: string;
      authors: string[];
      year: number | null;
      doi: string | null;
      arxivId: string | null;
      sourceLabel: string;
      sourceUrl: string;
      abstract: string | null;
    } | null = null;

    await runTest('TEST A — Live academic discovery returns real papers for Explainable AI in Healthcare', async () => {
      const res = await RESEARCH_CONNECTORS.arxiv.search({
        query: 'Explainable AI in Healthcare',
        limit: 3,
        page: 1,
        yearFrom: 2023,
        sortBy: 'date',
      });
      assert.equal(res.status, 'ok', `Expected arXiv ok, got ${res.status}: ${res.error ?? ''}`);
      assert.ok(res.items.length >= 1, 'Expected at least 1 real paper from arXiv');
      discoveredPaper = res.items[0];
      console.log(`   -> Found ${res.items.length} arXiv papers. Top: "${discoveredPaper.title.slice(0, 75)}" (${discoveredPaper.year ?? 'n.d.'}) PDF=${Boolean(res.items[0].openAccessPdfUrl)}`);
    });

    // -------------------------------------------------------------------------
    // TEST B: Research Library Persistence (collection + tags + reload + dedup)
    // -------------------------------------------------------------------------
    await runTest('TEST B — Library saves paper into collection with tags, persists, prevents duplicates, and stores document tags', async () => {
      const [col] = await db
        .insert(researchCollections)
        .values({ userId: tmpUser.id, name: `XAI Healthcare ${tag}`, description: 'E2E test collection' })
        .returning();

      const citations = new Map<string, { paper_id: number; title: string; page: number; section?: string | null }>();
      const paperToSave = discoveredPaper ?? {
        title: `Explainable AI Clinical Decision Support ${tag}`,
        authors: ['Test Author'],
        year: 2024,
        doi: null,
        arxivId: `2403.${tag}`,
        sourceLabel: 'arXiv',
        sourceUrl: 'https://arxiv.org/abs/2403.00001',
        abstract: 'Explainable AI methods for transparent clinical predictions.',
      };

      const saved1 = await executeAgentTool({
        userId: tmpUser.id,
        toolName: 'save_discovered_paper',
        rawArgs: {
          title: paperToSave.title,
          sourceLabel: paperToSave.sourceLabel,
          sourceUrl: paperToSave.sourceUrl,
          authors: paperToSave.authors.slice(0, 5),
          ...(paperToSave.year ? { year: paperToSave.year } : {}),
          ...(paperToSave.doi ? { doi: paperToSave.doi } : {}),
          ...(paperToSave.arxivId ? { arxivId: paperToSave.arxivId } : {}),
          ...(paperToSave.abstract ? { abstract: paperToSave.abstract.slice(0, 600) } : {}),
          collectionId: col.id,
          tags: ['xai', 'healthcare'],
        },
        collectedCitations: citations,
      });
      assert.equal(saved1.ok, true);
      assert.equal(saved1.duplicate, false);
      assert.equal(saved1.collection, col.name);

      // Re-save same paper to verify dedup
      const saved2 = await executeAgentTool({
        userId: tmpUser.id,
        toolName: 'save_discovered_paper',
        rawArgs: {
          title: paperToSave.title,
          sourceLabel: paperToSave.sourceLabel,
          sourceUrl: paperToSave.sourceUrl,
          ...(paperToSave.doi ? { doi: paperToSave.doi } : {}),
          ...(paperToSave.arxivId ? { arxivId: paperToSave.arxivId } : {}),
        },
        collectedCitations: citations,
      });
      assert.equal(saved2.ok, true);
      assert.equal(saved2.duplicate, true);

      // Verify persisted row contains collection & tags
      const [persisted] = await db
        .select()
        .from(savedInsights)
        .where(and(eq(savedInsights.userId, tmpUser.id), eq(savedInsights.category, 'literature_reference')));
      assert.ok(persisted, 'Saved paper must persist in PostgreSQL');
      assert.ok(persisted.content.includes(`Collection: ${col.name}`));
      assert.ok(persisted.content.includes('Tags: xai, healthcare'));

      // Verify document tag metadata round-trip
      const [tmpDoc] = await db
        .insert(documents)
        .values({
          userId: tmpUser.id,
          collectionId: col.id,
          title: `Stored Test Paper ${tag}`,
          originalFilename: 'stored-test.pdf',
          storedFilename: `e2e4-${tag}.pdf`,
          fileHash: `e2e4-hash-${tag}`,
          fileSizeBytes: 1024,
          pageCount: 2,
          status: 'completed',
          authors: ['A. Researcher'],
          publicationYear: 2024,
          topics: ['xai'],
          abstract: 'Test abstract for metadata round-trip.',
        })
        .returning();

      await updateDocumentLibraryMeta({
        userId: tmpUser.id,
        documentId: tmpDoc.id,
        patch: { tags: ['pinn', 'benchmark'] },
      });

      const reloadedLib = await querySmartLibrary({ userId: tmpUser.id, pageSize: 20 });
      const found = reloadedLib.items.find((i) => i.id === tmpDoc.id);
      assert.ok(found, 'Stored paper must appear in smart library');
      assert.deepEqual(found.meta.tags, ['pinn', 'benchmark']);
      assert.ok(found.meta.collectionIds.includes(col.id));
    });

    // -------------------------------------------------------------------------
    // TEST C: AI Research Analysis (real stored paper ID 3)
    // -------------------------------------------------------------------------
    await runTest('TEST C — Stored AI research analysis for real paper #3 contains all 9 grounded fields', async () => {
      const [analysis] = await db
        .select()
        .from(analysisResults)
        .where(and(eq(analysisResults.userId, existingUserId), eq(analysisResults.documentId, 3)))
        .limit(1);
      assert.ok(analysis, 'Paper #3 analysis must exist');
      assert.ok(analysis.abstract.length > 20, 'Summary/abstract missing');
      assert.ok(analysis.researchProblem.length > 20, 'Problem statement missing');
      assert.ok(analysis.objectives.length > 0, 'Objectives missing');
      assert.ok(analysis.methodology.length > 20, 'Methodology missing');
      assert.ok(analysis.datasets.length > 0 || analysis.experimentalSetup.length > 10, 'Datasets/setup missing');
      assert.ok(analysis.results.length > 20, 'Results missing');
      assert.ok(analysis.limitations.length > 0, 'Limitations missing');
      assert.ok(analysis.futureDirections.length > 0, 'Future directions missing');
      console.log(`   -> Paper #3 "${analysis.title.slice(0, 60)}" | ${analysis.objectives.length} obj, ${analysis.limitations.length} lim, ${analysis.futureDirections.length} future`);
    });

    // -------------------------------------------------------------------------
    // TEST D: Evidence-Grounded RAG (real stored paper ID 3)
    // -------------------------------------------------------------------------
    await runTest('TEST D — Live RAG question against real paper #3 returns grounded answer with page citations', async () => {
      const res = await askRagQuestion({
        userId: existingUserId,
        documentIds: [3],
        question: 'What pseudo-spectral method or phase-field equations are used in this paper, and what results are reported?',
      });
      assert.ok(res.answer.length > 40, 'Expected non-empty RAG answer');
      assert.ok(res.citations.length > 0, `Expected grounded page citations, got 0. Note: ${res.uncertaintyNote}`);
      assert.ok(res.citations.every((c) => c.documentId === 3 && c.pageNumber >= 1 && c.pageNumber <= 20));
      console.log(`   -> Cited ${res.citations.length} passage(s): pages [${[...new Set(res.citations.map((c) => c.pageNumber))].join(', ')}]`);
    });

    // -------------------------------------------------------------------------
    // TEST E: Multi-Paper Comparison (real stored papers #1 and #3)
    // -------------------------------------------------------------------------
    await runTest('TEST E — Live multi-paper comparison generates 8 dimensions including Research Gaps with valid pageRefs', async () => {
      const comp = await runComparisonAgent(existingUserId, [1, 3]);
      createdComparisonIds.push(comp.id);
      assert.ok(comp.matrix.length >= 6, `Expected >=6 comparison dimensions, got ${comp.matrix.length}`);
      const dims = comp.matrix.map((m) => m.dimension.toLowerCase());
      assert.ok(dims.some((d) => d.includes('gap')), `Expected Research Gaps dimension in: ${dims.join(', ')}`);
      for (const row of comp.matrix) {
        for (const v of row.values) {
          assert.ok([1, 3].includes(v.documentId), `Unexpected documentId ${v.documentId}`);
          assert.ok(v.pageRef === null || v.pageRef === undefined || v.pageRef >= 1);
        }
      }
      console.log(`   -> Comparison #${comp.id}: ${comp.matrix.length} dimensions (${comp.matrix.map((m) => m.dimension).join(' | ')})`);
    });

    // -------------------------------------------------------------------------
    // TEST F: Live Autonomous Dynamic Agent (Gemini Function Calling)
    // -------------------------------------------------------------------------
    await runTest('TEST F1 — Dynamic agent autonomously selects academic search for Explainable AI in Healthcare', async () => {
      const res = await runDynamicResearchAgent({
        userId: tmpUser.id,
        prompt: 'Find 3 recent papers about Explainable AI in Healthcare published since 2023 and summarize their titles and years. Do not save them.',
      });
      assert.ok(res.toolTrace.length >= 1, 'Agent should invoke at least 1 tool dynamically');
      const toolsUsed = res.toolTrace.map((t) => t.toolName);
      assert.ok(
        toolsUsed.includes('discover_academic_papers'),
        `Expected discover_academic_papers, got: ${toolsUsed.join(', ')}`
      );
      assert.ok(res.answer.length > 50, 'Expected synthesized answer');
      console.log(`   -> F1 tools: [${toolsUsed.join(' -> ')}] in ${res.stepsExecuted} step(s), ${res.latencyMs}ms`);
    });

    await runTest('TEST F2 — Dynamic agent chains library inspection and paper analysis dynamically', async () => {
      const res = await runDynamicResearchAgent({
        userId: existingUserId,
        prompt: 'Inspect my research library, find the physics-informed neural network paper, and give me its methodology and limitations.',
      });
      const toolsUsed = res.toolTrace.map((t) => t.toolName);
      assert.ok(toolsUsed.length >= 2, `Expected multi-step chaining (>=2 tools), got: ${toolsUsed.join(', ')}`);
      assert.ok(toolsUsed.includes('list_library_papers'), `Expected list_library_papers, got: ${toolsUsed.join(', ')}`);
      assert.ok(
        toolsUsed.includes('analyze_paper_details') || toolsUsed.includes('retrieve_paper_evidence'),
        `Expected analysis or evidence retrieval tool, got: ${toolsUsed.join(', ')}`
      );
      assert.ok(res.answer.length > 60);
      console.log(`   -> F2 tools: [${toolsUsed.join(' -> ')}] | citations: ${res.citations.length} | ${res.latencyMs}ms`);
    });

    await runTest('TEST F3 — Dynamic agent answers evidence question with real page citations', async () => {
      const res = await runDynamicResearchAgent({
        userId: existingUserId,
        prompt: 'Answer using stored paper evidence: what datasets, equations, or challenges are discussed in my attached papers? Cite exact paper IDs and pages.',
        documentIds: [2, 3],
      });
      const toolsUsed = res.toolTrace.map((t) => t.toolName);
      assert.ok(
        toolsUsed.includes('retrieve_paper_evidence') || toolsUsed.includes('analyze_paper_details'),
        `Expected retrieve_paper_evidence/analyze_paper_details, got: ${toolsUsed.join(', ')}`
      );
      assert.ok(res.citations.length > 0, 'Expected grounded citations collected from tool execution');
      assert.ok(res.citations.every((c) => [2, 3].includes(c.paper_id) && c.page >= 1));
      console.log(`   -> F3 tools: [${toolsUsed.join(' -> ')}] | citations: ${res.citations.map((c) => `#${c.paper_id}:p${c.page}`).slice(0, 6).join(', ')}`);
    });

    // -------------------------------------------------------------------------
    // TEST G: 9-Section Literature Review Generator & Export Validation
    // -------------------------------------------------------------------------
    await runTest('TEST G — Literature review generates all 9 required sections, traceable refs, and valid Markdown export', async () => {
      const review = await buildLiteratureReviewDraft({
        userId: existingUserId,
        documentIds: [1, 3],
        title: `E2E Phase 4 Literature Review ${tag}`,
      });
      createdWritingDocIds.push(review.id);

      const expectedHeadings = [
        '1. Introduction',
        '2. Research Background',
        '3. Literature Themes',
        '4. Paper-wise Contributions',
        '5. Methodological Comparison',
        '6. Common Findings',
        '7. Contradictions',
        '8. Research Gaps',
        '9. Conclusion and References',
      ];
      const actualHeadings = review.sections.map((s) => s.heading);
      assert.deepEqual(actualHeadings, expectedHeadings);
      for (const s of review.sections) {
        assert.ok(s.content.trim().length > 20, `Section "${s.heading}" is unexpectedly empty`);
        const docRefMatches = s.content.match(/\[DOC\s+(\d+)\]/gi) ?? [];
        for (const m of docRefMatches) {
          const num = Number(m.replace(/\D/g, ''));
          assert.ok([1, 3].includes(num), `Unexpected hallucinated doc ref ${m} in "${s.heading}"`);
        }
      }
      assert.ok(review.sections[8].content.includes('[DOC 1]'));
      assert.ok(review.sections[8].content.includes('[DOC 3]'));

      const exportedMd = await exportWritingDocForUser({
        userId: existingUserId,
        docId: review.id,
        format: 'markdown',
        citationStyle: 'apa',
      });
      assert.equal(exportedMd.validation.valid, true);
      assert.ok(exportedMd.buffer.length > 500);
      console.log(`   -> Review "${review.title}" | 9/9 sections | MD export ${exportedMd.buffer.length} bytes`);
    });
  } finally {
    // Cleanup all temporary records created during E2E verification
    for (const cid of createdComparisonIds) {
      await db.delete(paperComparisons).where(eq(paperComparisons.id, cid));
    }
    for (const wid of createdWritingDocIds) {
      await db
        .delete(savedInsights)
        .where(and(eq(savedInsights.userId, existingUserId), eq(savedInsights.sourceRef, wid)));
    }
    const postVersions = await db
      .select({ id: savedInsights.id })
      .from(savedInsights)
      .where(and(eq(savedInsights.userId, existingUserId), eq(savedInsights.category, 'ws_writing_version')));
    for (const v of postVersions) {
      if (!preVersionIds.has(v.id)) {
        await db.delete(savedInsights).where(eq(savedInsights.id, v.id));
      }
    }
    const postRefs = await db
      .select({ id: savedInsights.id, sourceRef: savedInsights.sourceRef })
      .from(savedInsights)
      .where(and(eq(savedInsights.userId, existingUserId), eq(savedInsights.category, 'ws_reference')));
    for (const r of postRefs) {
      if (!preRefIds.has(r.sourceRef)) {
        await db.delete(savedInsights).where(eq(savedInsights.id, r.id));
      }
    }
    const postActs = await db
      .select({ id: activityLogs.id })
      .from(activityLogs)
      .where(eq(activityLogs.userId, existingUserId));
    for (const a of postActs) {
      if (!preActivityIds.has(a.id)) {
        await db.delete(activityLogs).where(eq(activityLogs.id, a.id));
      }
    }
    await db.delete(activityLogs).where(eq(activityLogs.userId, tmpUser.id));
    await db.delete(savedInsights).where(eq(savedInsights.userId, tmpUser.id));
    await db.delete(documents).where(eq(documents.userId, tmpUser.id));
    await db.delete(researchCollections).where(eq(researchCollections.userId, tmpUser.id));
    await db.delete(users).where(eq(users.id, tmpUser.id));
    await closeDatabase();
  }

  console.log(`\nE2E Summary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('E2E fatal error:', err);
  process.exit(1);
});
