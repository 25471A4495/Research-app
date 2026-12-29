import assert from 'node:assert/strict';
import 'dotenv/config';
import { eq, sql } from 'drizzle-orm';
import { closeDatabase, db } from '../src/db/index.ts';
import { analysisResults, documentChunks, documentPages, documents } from '../src/db/schema.ts';
import {
  getAvailableDocumentColumns,
  getSafeDocumentSelectAsync,
  normalizeDocumentRows,
  setDocumentColumnsOverride,
} from '../src/server/dbCompat.ts';
import { hybridRetrieve } from '../src/server/rag/retriever.ts';
import { askRagQuestion, streamRagQuestion } from '../src/server/rag/orchestrator.ts';
import { querySmartLibrary } from '../src/server/workspace/orchestrator.ts';
import { buildDomainKnowledgeGraph, buildDomainTrends } from '../src/server/domains/orchestrator.ts';
import { RESEARCH_CONNECTORS } from '../src/server/connectors/registry.ts';

async function getDbCounts() {
  const res = await db.execute(sql`
    SELECT
      (SELECT count(*)::int FROM users) AS users,
      (SELECT count(*)::int FROM documents) AS docs,
      (SELECT count(*)::int FROM research_collections) AS collections,
      (SELECT count(*)::int FROM saved_insights) AS insights,
      (SELECT count(*)::int FROM research_gaps) AS gaps,
      (SELECT count(*)::int FROM paper_comparisons) AS comparisons,
      (SELECT count(*)::int FROM document_chunks WHERE chunk_level = 'child') AS child_chunks,
      (SELECT count(*)::int FROM document_chunks WHERE chunk_level = 'child' AND embedding_vector IS NOT NULL) AS embedded_chunks
  `);
  return res.rows[0] as Record<string, number>;
}

async function main() {
  const results: Array<{ name: string; status: 'PASS' | 'FAIL'; detail: string }> = [];
  const run = async (name: string, fn: () => Promise<string>) => {
    try {
      const detail = await fn();
      results.push({ name, status: 'PASS', detail });
      console.log(`PASS  ${name} — ${detail}`);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      results.push({ name, status: 'FAIL', detail });
      console.error(`FAIL  ${name} — ${detail}`);
    }
  };

  try {
    const baseline = await getDbCounts();
    console.log('Baseline DB counts:', baseline);

    // Resolve primary dev user dynamically from existing documents
    const [sampleDoc] = await db
      .select({ id: documents.id, userId: documents.userId })
      .from(documents)
      .orderBy(documents.id)
      .limit(1);
    assert.ok(sampleDoc, 'Expected at least 1 stored document in dev DB');
    const userId = sampleDoc.userId;

    // 1. DB integrity & orphan check + pgvector coverage
    await run('db_integrity_and_pgvector_coverage', async () => {
      const orphanRes = await db.execute(sql`
        SELECT
          (SELECT count(*)::int FROM document_pages p LEFT JOIN documents d ON p.document_id = d.id WHERE d.id IS NULL) AS orphan_pages,
          (SELECT count(*)::int FROM document_chunks c LEFT JOIN documents d ON c.document_id = d.id WHERE d.id IS NULL) AS orphan_chunks,
          (SELECT count(*)::int FROM analysis_results a LEFT JOIN documents d ON a.document_id = d.id WHERE d.id IS NULL) AS orphan_analyses
      `);
      const o = orphanRes.rows[0] as Record<string, number>;
      assert.equal(o.orphan_pages, 0, 'Found orphan document_pages');
      assert.equal(o.orphan_chunks, 0, 'Found orphan document_chunks');
      assert.equal(o.orphan_analyses, 0, 'Found orphan analysis_results');
      assert.ok(baseline.child_chunks > 0, 'Expected child chunks in DB');
      assert.equal(
        baseline.embedded_chunks,
        baseline.child_chunks,
        `Embedding coverage incomplete: ${baseline.embedded_chunks}/${baseline.child_chunks}`
      );
      return `orphans=0, embeddings=${baseline.embedded_chunks}/${baseline.child_chunks}`;
    });

    // 2. Stored PDF extraction & analysis completeness on real papers
    await run('stored_papers_pages_and_analyses', async () => {
      const docs = await db
        .select({
          id: documents.id,
          title: documents.title,
          pageCount: documents.pageCount,
          status: documents.status,
        })
        .from(documents)
        .where(eq(documents.userId, userId))
        .orderBy(documents.id);

      assert.ok(docs.length >= 3, `Expected >= 3 papers, got ${docs.length}`);
      for (const d of docs) {
        assert.equal(d.status, 'completed', `Paper #${d.id} status is ${d.status}`);
        const pageRows = await db
          .select({ pageNumber: documentPages.pageNumber, charCount: documentPages.charCount })
          .from(documentPages)
          .where(eq(documentPages.documentId, d.id));
        const nonEmpty = pageRows.filter((p) => p.charCount > 20).length;
        assert.ok(nonEmpty > 0, `Paper #${d.id} has zero non-empty pages`);

        const [analysis] = await db
          .select({
            methodology: analysisResults.methodology,
            results: analysisResults.results,
            limitations: analysisResults.limitations,
          })
          .from(analysisResults)
          .where(eq(analysisResults.documentId, d.id))
          .limit(1);
        assert.ok(analysis && analysis.methodology.length > 20, `Paper #${d.id} missing methodology analysis`);
      }
      return `verified=${docs.map((d) => `#${d.id}(${d.pageCount}p)`).join(', ')}`;
    });

    // 3. Pre-migration schema compatibility simulation (NO DDL executed!)
    await run('schema_compat_without_primary_discipline', async () => {
      const realCols = await getAvailableDocumentColumns(true);
      assert.ok(realCols.has('id'), 'Real schema must include id');
      const simulatedCols = new Set([...realCols].filter((c) => c !== 'primary_discipline'));
      setDocumentColumnsOverride(simulatedCols);
      try {
        const { select: safeDocSelect, hasPrimaryDiscipline } = await getSafeDocumentSelectAsync();
        assert.equal(hasPrimaryDiscipline, false, 'Expected hasPrimaryDiscipline=false in simulation');
        assert.ok(!('primaryDiscipline' in safeDocSelect), 'safeDocSelect must omit primaryDiscipline');

        const docs = normalizeDocumentRows(
          await db.select(safeDocSelect).from(documents).where(eq(documents.userId, userId))
        );
        assert.ok(docs.length >= 3, 'Expected safe document read to return all user papers');
        assert.ok(
          docs.every((d) => d.primaryDiscipline === 'interdisciplinary'),
          'Expected missing primaryDiscipline to default to interdisciplinary'
        );

        const ragRet = await hybridRetrieve({
          userId,
          documentIds: [3],
          query: 'optimizer learning rate Adam MLP epochs',
          filters: { discipline: 'computer_science' },
          topK: 4,
          skipCache: true,
        });
        assert.ok(ragRet.chunks.length > 0, 'hybridRetrieve failed when primary_discipline absent');

        const smartLib = await querySmartLibrary({ userId, page: 1, pageSize: 10 });
        assert.ok(smartLib.items.length >= 3, 'querySmartLibrary failed when primary_discipline absent');

        const trends = await buildDomainTrends(userId);
        assert.ok(trends.totalPapers >= 3, 'buildDomainTrends failed when primary_discipline absent');

        const graph = await buildDomainKnowledgeGraph(userId);
        assert.ok(graph.nodes.length > 0, 'buildDomainKnowledgeGraph failed when primary_discipline absent');

        return `docs=${docs.length}, ragChunks=${ragRet.chunks.length}, lib=${smartLib.items.length}, graphNodes=${graph.nodes.length}`;
      } finally {
        setDocumentColumnsOverride(null);
      }
    });

    // 4. Hybrid RAG retrieval accuracy on Paper #3 (PINNs)
    await run('rag_retrieval_relevance_paper3', async () => {
      const ret = await hybridRetrieve({
        userId,
        documentIds: [3],
        query: 'What optimizer, learning rate, and training epochs are used for the MLP in ESPINN?',
        topK: 6,
        skipCache: true,
      });
      assert.ok(ret.chunks.length > 0, 'Expected retrieved chunks for Paper #3');
      const pages = [...new Set(ret.chunks.map((c) => c.pageNumber))].sort((a, b) => a - b);
      const joined = ret.chunks.map((c) => c.content.toLowerCase()).join(' ');
      const hits = ['adam', 'epoch', 'mlp', 'learning rate'].filter((kw) => joined.includes(kw));
      assert.ok(hits.length >= 2, `Expected >=2 key terms in retrieved chunks, got: ${hits.join(', ')}`);
      return `backend=${ret.vectorBackend}, chunks=${ret.chunks.length}, pages=[${pages.join(',')}], terms=[${hits.join(',')}], ms=${ret.retrievalMs}`;
    });

    // 5. Live RAG Grounded Answer Accuracy on Paper #3
    await run('rag_grounded_answer_paper3', async () => {
      const out = await askRagQuestion({
        userId,
        documentIds: [3],
        question: 'What optimizer and training epochs are reported for the MLP model in this paper? Cite sources.',
        topK: 6,
      });
      assert.ok(out.answer.length > 40, 'Expected substantive grounded answer');
      const ev = out.retrievalMeta.evidenceValidation;
      assert.ok(ev, 'Expected evidenceValidation report');
      assert.equal(
        ev.invalidCitationsRemoved.length,
        0,
        `Hallucinated citations removed: ${ev.invalidCitationsRemoved.join(',')}`
      );
      assert.ok(out.citations.length > 0, 'Expected at least 1 validated citation');
      const citedPages = [...new Set(out.citations.map((c) => c.pageNumber))].sort((a, b) => a - b);
      const mentionsAdam = /adam/i.test(out.answer);
      return `citations=${out.citations.length}, pages=[${citedPages.join(',')}], mentionsAdam=${mentionsAdam}, unverifiedNums=[${ev.unverifiedNumbers.join(',')}], grounded=${ev.grounded}`;
    });

    // 6. Live RAG Abstention / Anti-Hallucination on Unanswerable Question (Paper #2)
    await run('rag_abstention_unanswerable_paper2', async () => {
      const out = await askRagQuestion({
        userId,
        documentIds: [2],
        question: 'What quantum computing chip fabrication temperature in millikelvin is reported in this paper?',
        topK: 5,
      });
      const abstained =
        out.retrievalMeta.insufficientEvidence ||
        /cannot answer|do not contain|not reported|not mention|no mention|insufficient evidence|does not address|not provide/i.test(
          out.answer
        );
      assert.ok(abstained, `Expected abstention on off-topic question; got: ${out.answer.slice(0, 200)}`);
      const fabricatedMk = /\b\d+(?:\.\d+)?\s*(?:mk|millikelvin)\b/i.test(out.answer);
      assert.equal(fabricatedMk, false, `Fabricated millikelvin value in answer: ${out.answer.slice(0, 200)}`);
      return `insufficientEvidence=${out.retrievalMeta.insufficientEvidence}, citations=${out.citations.length}, fabricatedMk=false`;
    });

    // 7. Streaming RAG Weak-Evidence Abstention Guard
    await run('rag_stream_abstention_guard_paper2', async () => {
      let streamedText = '';
      const out = await streamRagQuestion({
        userId,
        documentIds: [2],
        question: 'What quantum computing chip fabrication temperature in millikelvin is reported in this paper?',
        topK: 5,
        onToken: (delta) => {
          streamedText += delta;
        },
      });
      assert.ok(streamedText.length > 0, 'Expected streamed output');
      const abstained =
        out.retrievalMeta.insufficientEvidence ||
        /cannot answer|do not contain|not reported|not mention|no mention|insufficient evidence|does not address|not provide/i.test(
          out.answer
        );
      assert.ok(abstained, `Expected streaming abstention; got: ${out.answer.slice(0, 200)}`);
      return `model=${out.model}, insufficientEvidence=${out.retrievalMeta.insufficientEvidence}, citations=${out.citations.length}`;
    });

    // 8. Live Paper Discovery Connector (arXiv)
    await run('discovery_arxiv_live_search', async () => {
      const arxiv = RESEARCH_CONNECTORS.arxiv;
      assert.ok(arxiv, 'arXiv connector not found');
      const res = await arxiv.search({ query: 'explainable AI healthcare', limit: 5 });
      assert.equal(res.status, 'ok', `arXiv returned status=${res.status}: ${res.error ?? ''}`);
      const hits = res.items;
      assert.ok(hits.length > 0, 'arXiv returned 0 papers');
      const relevant = hits.filter((p) =>
        /explain|xai|interpret|health|clinic|medic|diagnos/i.test(`${p.title} ${p.abstract ?? ''}`)
      );
      assert.ok(relevant.length >= 2, `Expected >=2 relevant hits, got ${relevant.length}/${hits.length}`);
      return `hits=${hits.length}, relevant=${relevant.length}/${hits.length}, first="${hits[0].title.slice(0, 50)}"`;
    });

    // 9. Verify zero unintended DB drift
    await run('db_baseline_unchanged', async () => {
      const after = await getDbCounts();
      assert.deepEqual(after, baseline, `DB counts drifted: ${JSON.stringify({ baseline, after })}`);
      return `exact match: docs=${after.docs}, chunks=${after.child_chunks}, embedded=${after.embedded_chunks}`;
    });

    const failed = results.filter((r) => r.status === 'FAIL').length;
    console.log(`\nSummary: ${results.length - failed}/${results.length} passed, ${failed} failed.`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    await closeDatabase();
  }
}

main().catch((err) => {
  console.error('Fatal eval error:', err);
  process.exit(1);
});
