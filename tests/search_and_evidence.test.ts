import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import { documents, users } from '../src/db/schema.ts';
import {
  classifyWebSearchIntent,
  runLiveWebSearch,
  validateWebAnswerCitations,
} from '../src/server/search/liveSearchService.ts';
import {
  deduplicateRetrievedChunks,
  runEvidenceExplorerSearch,
} from '../src/server/verification/explorerSearch.ts';
import type { RagRetrievedChunk } from '../src/server/rag/retriever.ts';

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
    console.log(`PASS: ${name}`);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    results.push({ name, passed: false, detail });
    console.error(`FAIL: ${name} -> ${detail}`);
  }
}

function makeFakeChunk(overrides: Partial<RagRetrievedChunk>): RagRetrievedChunk {
  return {
    chunkId: 1,
    documentId: 1,
    documentTitle: 'Test Doc',
    authors: [],
    publicationYear: 2024,
    discipline: 'computer_science',
    pageNumber: 1,
    pageEnd: 1,
    sectionName: 'Methods',
    canonicalSection: 'methodology',
    chunkType: 'text',
    content: 'Default sample passage about neural networks and gradient descent optimization.',
    relevanceScore: 0.8,
    semanticScore: 0.8,
    lexicalScore: 0.5,
    ftsScore: 0.5,
    rankMethod: 'hybrid',
    ...overrides,
  } as RagRetrievedChunk;
}

async function main() {
  // ── Unit tests ──────────────────────────────────────────────────────────────
  await test('Web search intent classifier identifies academic, time-sensitive, and general queries', () => {
    const acad = classifyWebSearchIntent('physics informed neural networks benchmark', 'academic');
    assert.equal(acad.preferredType, 'academic');
    assert.ok(acad.keywords.includes('physics'));
    assert.ok(acad.keywords.includes('neural'));

    const news = classifyWebSearchIntent('latest AI benchmark updates 2026', 'recent_news');
    assert.equal(news.timeSensitive, true);

    const gen = classifyWebSearchIntent('CRISPR gene editing mechanism', 'general');
    assert.ok(gen.keywords.includes('crispr'));
  });

  await test('Web answer citation validator strips invalid [SOURCE N] markers and retains valid ones', () => {
    const cleaned = validateWebAnswerCitations(
      'Supported claim [SOURCE 1]. Second claim [SOURCE 2] and bad claim [SOURCE 99]. Also [SOURCE 0].',
      2
    );
    assert.ok(cleaned.cleanedAnswer.includes('[SOURCE 1]'));
    assert.ok(cleaned.cleanedAnswer.includes('[SOURCE 2]'));
    assert.ok(!cleaned.cleanedAnswer.includes('[SOURCE 99]'));
    assert.ok(!cleaned.cleanedAnswer.includes('[SOURCE 0]'));
    assert.ok(cleaned.invalidCitationsRemoved.includes(99));
    assert.ok(cleaned.invalidCitationsRemoved.includes(0));
  });

  await test('Evidence deduplicator removes exact and same-page near-duplicates while keeping distinct pages', () => {
    const c1 = makeFakeChunk({
      chunkId: 10,
      documentId: 3,
      pageNumber: 5,
      content: 'The Adam optimizer computes adaptive learning rates using first and second moment estimates across epochs.',
    });
    const c2 = makeFakeChunk({
      chunkId: 11,
      documentId: 3,
      pageNumber: 5,
      content: 'The Adam optimizer computes adaptive learning rates using first and second moment estimates across epochs.',
    });
    const c3 = makeFakeChunk({
      chunkId: 12,
      documentId: 3,
      pageNumber: 5,
      content: 'The Adam optimizer computes adaptive learning rates using first and second moment estimates across epoch runs.',
    });
    const c4 = makeFakeChunk({
      chunkId: 13,
      documentId: 3,
      pageNumber: 6,
      content: 'Empirical benchmarks demonstrate faster convergence on nonlinear PDE phase-field tasks when pairing spectral bases with Adam.',
    });
    const dedup = deduplicateRetrievedChunks([c1, c2, c3, c4]);
    assert.equal(dedup.unique.length, 2, `Expected 2 unique chunks, got ${dedup.unique.length}`);
    assert.equal(dedup.duplicatesRemoved, 2);
  });

  // ── Live Evidence Explorer tests (non-destructive) ─────────────────────────
  const userDocs = await db
    .select({ id: documents.id, userId: documents.userId, title: documents.title })
    .from(documents);

  const primaryUserId = userDocs[0]?.userId ?? null;
  assert.ok(primaryUserId !== null, 'Expected at least one user with documents in DB');

  console.log(`\nINFO: Primary userId=${primaryUserId}, docs=${userDocs.length}`);
  for (const d of userDocs) {
    console.log(`  - doc #${d.id}: ${d.title}`);
  }

  let evEvalPass = 0;
  let evEvalTotal = 0;
  const evLatencies: number[] = [];

  await test('Evidence Explorer live semantic search returns grounded cited passages on Paper #3 (Adam)', async () => {
    const res = await runEvidenceExplorerSearch({
      userId: primaryUserId!,
      query: 'Adam optimizer learning rate epoch',
      documentIds: [3],
      topK: 6,
      skipCache: true,
    });
    evLatencies.push(res.timing.totalMs);
    console.log(
      `  METRIC[ev:adam]: total=${res.timing.totalMs}ms retrieval=${res.timing.retrievalMs}ms synthesis=${res.timing.synthesisMs}ms backend=${res.vectorBackend} sufficient=${res.sufficientEvidence} passages=${res.evidence.length} dupsRemoved=${res.duplicatesRemoved} status=${res.synthesisStatus} invalidCites=${res.invalidCitationsRemoved.length} unverifiedNums=${res.unverifiedNumbers.length}`
    );
    assert.ok(res.evidence.length > 0, 'Expected retrieved evidence passages for Paper #3');
    const pages = res.evidence.map((e) => e.pageNumber);
    const hasAdam = res.evidence.some((e) => /adam/i.test(e.passage));
    console.log(`  INFO[ev:adam]: pages=[${pages.join(', ')}] hasAdam=${hasAdam}`);
    evEvalTotal += 1;
    if (hasAdam && res.sufficientEvidence && res.invalidCitationsRemoved.length === 0) evEvalPass += 1;
    assert.equal(hasAdam, true, 'Expected retrieved passages to actually mention Adam');
    assert.equal(res.invalidCitationsRemoved.length, 0, 'Expected no invalid citations remaining');
    assert.ok(res.evidence.every((e) => e.documentId === 3), 'Scope leak: expected only doc #3');
  });

  await test('Evidence Explorer caching serves repeat query from tenant-isolated cache', async () => {
    const q = 'Adam optimizer learning rate epoch';
    const first = await runEvidenceExplorerSearch({
      userId: primaryUserId!,
      query: q,
      documentIds: [3],
      topK: 6,
    });
    const second = await runEvidenceExplorerSearch({
      userId: primaryUserId!,
      query: q,
      documentIds: [3],
      topK: 6,
    });
    console.log(
      `  METRIC[ev:cache]: first=${first.timing.totalMs}ms(hit=${first.timing.cacheHit}) second=${second.timing.totalMs}ms(hit=${second.timing.cacheHit})`
    );
    assert.equal(second.timing.cacheHit, true, 'Expected cacheHit=true on repeated query');
    assert.ok(second.timing.totalMs < 100, `Expected cached response <100ms, got ${second.timing.totalMs}ms`);
  });

  await test('Evidence Explorer abstains on completely irrelevant query scoped to Paper #2', async () => {
    const res = await runEvidenceExplorerSearch({
      userId: primaryUserId!,
      query: 'quantum banana toaster refrigerator 99123',
      documentIds: [2],
      topK: 5,
      skipCache: true,
    });
    evLatencies.push(res.timing.totalMs);
    console.log(
      `  METRIC[ev:irrelevant]: total=${res.timing.totalMs}ms sufficient=${res.sufficientEvidence} status=${res.synthesisStatus} passages=${res.evidence.length}`
    );
    evEvalTotal += 1;
    if (!res.sufficientEvidence) evEvalPass += 1;
    assert.equal(res.sufficientEvidence, false, 'Expected abstention for unrelated query');
    assert.equal(res.synthesisStatus, 'insufficient_evidence');
  });

  await test('Evidence Explorer cross-library query returns valid document/page attribution', async () => {
    const res = await runEvidenceExplorerSearch({
      userId: primaryUserId!,
      query: 'methodology architecture dataset results evaluation',
      topK: 6,
      skipCache: true,
    });
    evLatencies.push(res.timing.totalMs);
    console.log(
      `  METRIC[ev:cross]: total=${res.timing.totalMs}ms retrieval=${res.timing.retrievalMs}ms synthesis=${res.timing.synthesisMs}ms docs=[${[...new Set(res.evidence.map((e) => e.documentId))].join(',')}] passages=${res.evidence.length} status=${res.synthesisStatus}`
    );
    evEvalTotal += 1;
    if (
      res.evidence.length > 0 &&
      res.evidence.every((e) => e.pageNumber >= 1 && e.documentTitle.length > 0) &&
      res.invalidCitationsRemoved.length === 0
    ) {
      evEvalPass += 1;
    }
    assert.ok(res.evidence.length > 0, 'Expected passages across user library');
    assert.ok(res.evidence.every((e) => e.pageNumber >= 1), 'Every passage must have pageNumber >= 1');
    assert.ok(res.evidence.every((e) => e.documentTitle.length > 0), 'Every passage must have documentTitle');
  });

  await test('Evidence Explorer enforces strict tenant isolation for a zero-document user', async () => {
    const tmpUid = `test_iso_${Date.now()}`;
    const [tmpUser] = await db
      .insert(users)
      .values({
        uid: tmpUid,
        email: `${tmpUid}@example.invalid`,
        name: 'Temp Isolation User',
      })
      .returning({ id: users.id });

    try {
      const res = await runEvidenceExplorerSearch({
        userId: tmpUser.id,
        query: 'Adam optimizer learning rate epoch',
        topK: 6,
        skipCache: true,
      });
      assert.equal(res.evidence.length, 0, 'Zero-doc user must never see another user chunks');
      assert.equal(res.sufficientEvidence, false);
      assert.equal(res.synthesisStatus, 'insufficient_evidence');
    } finally {
      await db.delete(users).where(eq(users.id, tmpUser.id));
    }
  });

  // ── Live Web Search tests ───────────────────────────────────────────────────
  const webLatencies: number[] = [];

  await test('Live Web Search academic query returns real multi-provider sources and grounded summary', async () => {
    const res = await runLiveWebSearch({
      query: 'physics informed neural networks',
      focus: 'academic',
      maxResults: 8,
      synthesize: true,
      skipCache: true,
    });
    webLatencies.push(res.timing.totalMs);
    console.log(
      `  METRIC[web:academic]: total=${res.timing.totalMs}ms retrieval=${res.timing.retrievalMs}ms synthesis=${res.timing.synthesisMs}ms sources=${res.sources.length} status=${res.synthesisStatus} model=${res.modelUsed} google=${res.googleGroundingStatus} invalidCites=${res.invalidCitationsRemoved.length}`
    );
    console.log(
      `  PROVIDERS[web:academic]: ${res.providerStatus.map((p) => `${p.provider}=${p.status}(${p.resultCount},${p.latencyMs}ms)`).join(' | ')}`
    );
    assert.ok(res.sources.length >= 2, `Expected >=2 real sources, got ${res.sources.length}`);
    assert.ok(
      res.sources.every((s) => /^https?:\/\//i.test(s.url) && s.title.length > 0 && s.domain.length > 0),
      'Every source must have valid http(s) URL, title, and domain'
    );
    assert.ok(res.retrievedAt.length > 0, 'Expected retrievedAt timestamp');
    assert.equal(res.invalidCitationsRemoved.length, 0, 'Expected invalid citations stripped');
  });

  await test('Live Web Search caching returns identical query in <100ms with cacheHit=true', async () => {
    const first = await runLiveWebSearch({
      query: 'physics informed neural networks',
      focus: 'academic',
      maxResults: 8,
      synthesize: true,
    });
    const second = await runLiveWebSearch({
      query: 'physics informed neural networks',
      focus: 'academic',
      maxResults: 8,
      synthesize: true,
    });
    console.log(
      `  METRIC[web:cache]: first=${first.timing.totalMs}ms(hit=${first.timing.cacheHit}) second=${second.timing.totalMs}ms(hit=${second.timing.cacheHit})`
    );
    assert.equal(second.timing.cacheHit, true, 'Expected cacheHit=true on repeated live web query');
    assert.ok(second.timing.totalMs < 100, `Expected cached latency <100ms, got ${second.timing.totalMs}ms`);
  });

  await test('Live Web Search general query (retrieval-only) returns verified domains and snippets quickly', async () => {
    const res = await runLiveWebSearch({
      query: 'CRISPR gene editing',
      focus: 'general',
      maxResults: 6,
      synthesize: false,
      skipCache: true,
    });
    webLatencies.push(res.timing.totalMs);
    console.log(
      `  METRIC[web:general-ret]: total=${res.timing.totalMs}ms retrieval=${res.timing.retrievalMs}ms sources=${res.sources.length} status=${res.synthesisStatus}`
    );
    console.log(
      `  PROVIDERS[web:general-ret]: ${res.providerStatus.map((p) => `${p.provider}=${p.status}(${p.resultCount},${p.latencyMs}ms)`).join(' | ')}`
    );
    assert.ok(res.sources.length >= 2, 'Expected real sources for general query');
    assert.ok(res.sources.some((s) => s.snippet.length > 20), 'Expected non-empty snippets');
  });

  await test('Live Web Search handles gibberish query without inventing sources', async () => {
    const res = await runLiveWebSearch({
      query: 'zzzzqqqqxxxx99887766nonexistent',
      focus: 'academic',
      maxResults: 6,
      synthesize: true,
      skipCache: true,
    });
    console.log(
      `  METRIC[web:gibberish]: total=${res.timing.totalMs}ms sources=${res.sources.length} status=${res.synthesisStatus}`
    );
    assert.equal(res.sources.length, 0, 'Expected 0 fabricated sources for gibberish query');
    assert.equal(res.synthesisStatus, 'no_results');
    assert.equal(res.grounded, false);
  });

  const failed = results.filter((r) => !r.passed);
  console.log(`\n=== SUMMARY: ${results.length - failed.length}/${results.length} passed ===`);
  console.log(`Evidence Eval Accuracy: ${evEvalPass}/${evEvalTotal}`);
  console.log(`Evidence Latencies (ms): [${evLatencies.join(', ')}]`);
  console.log(`Web Search Latencies (ms): [${webLatencies.join(', ')}]`);

  if (failed.length > 0) {
    console.error('Failed tests:', failed);
    process.exit(1);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
