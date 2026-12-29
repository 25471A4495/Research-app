import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { eq, sql } from 'drizzle-orm';
import { extractText } from 'unpdf';
import { db } from '../src/db/index.ts';
import { analysisResults, documentChunks, documents, users } from '../src/db/schema.ts';
import { buildObservatoryGraph, invalidateObservatoryCache } from '../src/server/observatory.ts';
import { exportResearchPaperDocx, exportResearchPaperPdf } from '../src/server/paperStudio/export.ts';
import {
  addCitation,
  addReference,
  createPaper,
  createVersionSnapshot,
  deletePaper,
  deleteReference,
  duplicatePaper,
  getPaperDetail,
  listPapers,
  restoreVersion,
  retrieveLibraryPassages,
  runPaperReview,
  runWritingAssistant,
  saveSection,
  searchLibraryPapers,
  syncReferencesSection,
  updatePaperMeta,
} from '../src/server/paperStudio/service.ts';
import { sanitizeRichHtml } from '../src/server/paperStudio/types.ts';
import { DocumentExportService } from '../src/server/workspace/exportService.ts';
import type { AcademicReference } from '../src/server/workspace/types.ts';

interface TestOutcome {
  name: string;
  status: 'PASS' | 'FAIL' | 'PARTIAL';
  detail: string;
}

const outcomes: TestOutcome[] = [];

async function runTest(name: string, fn: () => Promise<string>) {
  try {
    const detail = await fn();
    outcomes.push({ name, status: 'PASS', detail });
    console.log(`[PASS] ${name} — ${detail}`);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    outcomes.push({ name, status: 'FAIL', detail });
    console.error(`[FAIL] ${name} — ${detail}`);
  }
}

/** Minimal ZIP entry extractor for verifying DOCX OOXML contents in Node. */
function readZipEntryText(zipBuf: Buffer, entryName: string): string | null {
  let offset = 0;
  while (offset + 30 <= zipBuf.length) {
    if (zipBuf.readUInt32LE(offset) !== 0x04034b50) break;
    const method = zipBuf.readUInt16LE(offset + 8);
    const compSize = zipBuf.readUInt32LE(offset + 18);
    const nameLen = zipBuf.readUInt16LE(offset + 26);
    const extraLen = zipBuf.readUInt16LE(offset + 28);
    const name = zipBuf.subarray(offset + 30, offset + 30 + nameLen).toString('utf8');
    const dataStart = offset + 30 + nameLen + extraLen;
    const compData = zipBuf.subarray(dataStart, dataStart + compSize);
    if (name === entryName) {
      if (method === 0) return compData.toString('utf8');
      if (method === 8) return zlib.inflateRawSync(compData).toString('utf8');
      return null;
    }
    offset = dataStart + compSize;
  }
  return null;
}

async function getBaselineCounts() {
  const [r] = await db.execute(sql`
    SELECT
      (SELECT count(*)::int FROM users) AS users_cnt,
      (SELECT count(*)::int FROM documents) AS docs_cnt,
      (SELECT count(*)::int FROM document_chunks) AS chunks_cnt,
      (SELECT count(*)::int FROM document_chunks WHERE embedding_vector IS NOT NULL) AS vec_cnt,
      (SELECT count(*)::int FROM research_papers) AS papers_cnt
  `).then((res) => res.rows as Array<{
    users_cnt: number;
    docs_cnt: number;
    chunks_cnt: number;
    vec_cnt: number;
    papers_cnt: number;
  }>);
  return r;
}

async function main() {
  const before = await getBaselineCounts();
  console.log('Baseline DB counts:', before);

  const tag = crypto.randomBytes(4).toString('hex');
  const [userA] = await db
    .insert(users)
    .values({
      uid: `test-obs-ps-a-${tag}`,
      email: `test-obs-ps-a-${tag}@example.test`,
      name: 'Test Author A',
    })
    .returning();
  const [userB] = await db
    .insert(users)
    .values({
      uid: `test-obs-ps-b-${tag}`,
      email: `test-obs-ps-b-${tag}@example.test`,
      name: 'Test Author B',
    })
    .returning();

  let doc1Id = 0;
  let doc2Id = 0;
  let paperId = 0;
  let createdRefId = 0;
  let dupRefId = 0;
  let v1Id = 0;
  let copiedPaperId = 0;

  try {
    // =========================================================================
    // PART 1: 3D OBSERVATORY TESTS
    // =========================================================================
    await runTest('Observatory 1: Empty library returns zero fake nodes', async () => {
      const g = await buildObservatoryGraph(userA.id, { bypassCache: true });
      assert.equal(g.nodes.length, 0, 'Expected 0 nodes for empty library');
      assert.equal(g.edges.length, 0, 'Expected 0 edges for empty library');
      assert.equal(g.stats.totalPapers, 0);
      return `nodes=${g.nodes.length}, edges=${g.edges.length}`;
    });

    const [doc1] = await db
      .insert(documents)
      .values({
        userId: userA.id,
        title: 'Grounded RAG Verification in Clinical Trials',
        originalFilename: `rag-clinical-${tag}.pdf`,
        storedFilename: `rag-clinical-${tag}.pdf`,
        fileSizeBytes: 2048,
        fileHash: `hash-a1-${tag}`,
        pageCount: 12,
        indexedChunkCount: 1,
        status: 'ready',
        primaryDiscipline: 'medicine',
        subfield: 'clinical AI',
        authors: ['Alice Smith', 'Bob Lee'],
        publicationYear: 2024,
        abstract: 'Evaluates retrieval-augmented verification against clinical guideline passages.',
      })
      .returning();
    doc1Id = doc1.id;

    await db.insert(documentChunks).values({
      userId: userA.id,
      documentId: doc1.id,
      chunkIndex: 0,
      pageNumber: 3,
      sectionName: 'Results',
      canonicalSection: 'results',
      content:
        'Our grounded retrieval pipeline achieved 92.4% citation precision on randomized clinical trial summaries with strict page-level attribution.',
    });

    await runTest('Observatory 2: Single paper without analysis has no fake edges', async () => {
      invalidateObservatoryCache(userA.id);
      const g = await buildObservatoryGraph(userA.id, { bypassCache: true });
      assert.equal(g.stats.totalPapers, 1);
      const fakeNodes = g.nodes.filter((n) => /Research Node|Vector Retrieval/i.test(n.label));
      assert.equal(fakeNodes.length, 0, 'Found fabricated placeholder node');
      const sharedEdges = g.edges.filter((e) => e.relation === 'shared_topic' || e.relation === 'shared_concept');
      assert.equal(sharedEdges.length, 0, 'Unexpected fabricated shared edges');
      return `nodes=${g.nodes.length}, edges=${g.edges.length}, shared=0`;
    });

    const [doc2] = await db
      .insert(documents)
      .values({
        userId: userA.id,
        title: 'Citation Grounding Benchmarks for Biomedical QA',
        originalFilename: `bio-qa-${tag}.pdf`,
        storedFilename: `bio-qa-${tag}.pdf`,
        fileSizeBytes: 2048,
        fileHash: `hash-a2-${tag}`,
        pageCount: 10,
        indexedChunkCount: 0,
        status: 'ready',
        primaryDiscipline: 'medicine',
        subfield: 'clinical AI',
        authors: ['Carol Tan'],
        publicationYear: 2025,
        abstract: 'Benchmarks retrieval-augmented attribution across biomedical QA corpora.',
      })
      .returning();
    doc2Id = doc2.id;

    await db.insert(analysisResults).values([
      {
        userId: userA.id,
        documentId: doc1.id,
        title: doc1.title,
        abstract: 'Clinical RAG verification study.',
        topics: ['Citation Grounding', 'Clinical NLP'],
        keyTerms: [
          { term: 'Retrieval', definition: 'Fetching grounded source passages.' },
          { term: 'Attribution', definition: 'Linking claims to exact pages.' },
        ],
      },
      {
        userId: userA.id,
        documentId: doc2.id,
        title: doc2.title,
        abstract: 'Biomedical QA grounding benchmark.',
        topics: ['Citation Grounding', 'Benchmarking'],
        keyTerms: [
          { term: 'Retrieval', definition: 'Fetching grounded source passages.' },
          { term: 'Biomedical QA', definition: 'Question answering on medical texts.' },
        ],
      },
    ]);

    await runTest('Observatory 3: Multiple papers create real shared topic & concept links', async () => {
      invalidateObservatoryCache(userA.id);
      const g = await buildObservatoryGraph(userA.id, { bypassCache: true });
      assert.equal(g.stats.totalPapers, 2);
      const sharedTopic = g.edges.filter((e) => e.relation === 'shared_topic');
      const conceptNode = g.nodes.find((n) => n.type === 'concept' && /retrieval/i.test(n.label));
      assert.ok(sharedTopic.length >= 1, 'Expected real shared_topic edge');
      assert.ok(conceptNode, 'Expected real Retrieval concept node');
      const conceptLinks = g.edges.filter((e) => e.relation === 'extracts_concept' && e.target === conceptNode.id);
      assert.equal(conceptLinks.length, 2, 'Expected both papers linked to shared Retrieval concept');
      return `papers=2, nodes=${g.nodes.length}, sharedTopics=${sharedTopic.length}, sharedConceptLinks=${conceptLinks.length}`;
    });

    await runTest('Observatory 4: Strict cross-user isolation', async () => {
      const gB = await buildObservatoryGraph(userB.id, { bypassCache: true });
      assert.equal(gB.nodes.length, 0, 'User B must not see User A observatory nodes');
      assert.equal(gB.edges.length, 0);
      return 'userB sees 0 nodes / 0 edges';
    });

    // =========================================================================
    // PART 2: RESEARCH PAPER STUDIO (ALL 13 WORKFLOWS)
    // =========================================================================
    await runTest('Paper Studio 1: Create new paper with 12 sections & v1 snapshot', async () => {
      const detail = await createPaper(userA.id, {
        title: 'Evaluating Evidence-Grounded Academic Writing Workflows',
        domain: 'Computer Science',
        topic: 'RAG citation integrity',
        objectives: [
          'Evaluate citation grounding accuracy across peer-reviewed manuscripts',
          'Measure structural completeness of draft sections',
        ],
        keywords: ['RAG', 'Academic Writing', 'Citations'],
        paperType: 'research_article',
        citationStyle: 'ieee',
      });
      assert.ok(detail);
      paperId = detail.paper.id;
      v1Id = detail.versions[0].id;
      assert.equal(detail.sections.length, 12, 'Expected 12 default academic sections');
      assert.equal(detail.versions.length, 1, 'Expected initial v1 snapshot');
      return `paperId=${paperId}, sections=${detail.sections.length}, words=${detail.paper.wordCount}`;
    });

    await runTest('Paper Studio 2: Sanitize HTML & edit rich sections (headings, list, table)', async () => {
      const dirty = `<script>alert(1)</script><p onclick="evil()">This study evaluates citation grounding accuracy.</p><h3>Key Metrics</h3><ul><li>Precision</li><li>Recall</li></ul><table><thead><tr><th>Method</th><th>Precision</th></tr></thead><tbody><tr><td>Baseline</td><td>74.2%</td></tr><tr><td>Grounded RAG</td><td>92.4%</td></tr></tbody></table>`;
      const sanitized = sanitizeRichHtml(dirty);
      assert.ok(!sanitized.includes('<script'), 'Script tag must be stripped');
      assert.ok(!sanitized.includes('onclick'), 'Event handler must be stripped');
      assert.ok(sanitized.includes('<table>') && sanitized.includes('<th>Method</th>'), 'Table must be preserved');

      const res1 = await saveSection(userA.id, paperId, 'abstract', {
        contentHtml: `<p>This paper evaluates citation grounding accuracy and structural completeness in academic manuscripts using controlled experiments and empirical evaluation metrics.</p>`,
        saveKind: 'manual',
        createSnapshot: true,
        snapshotNote: 'Added abstract',
      });
      assert.ok(res1 && res1.section.wordCount >= 15);

      const res2 = await saveSection(userA.id, paperId, 'results', {
        contentHtml: dirty,
        saveKind: 'autosave',
      });
      assert.ok(res2 && res2.section.contentHtml.includes('<table>'));
      assert.ok(!res2.section.contentHtml.includes('<script'));

      const res3 = await saveSection(userA.id, paperId, 'methodology', {
        contentHtml:
          '<p>We evaluate the RAG pipeline on a benchmark corpus of clinical trial articles using precision and recall metrics against human annotations.</p>',
        saveKind: 'manual',
      });
      assert.ok(res3 && res3.section.wordCount > 10);
      return `abstract=${res1.section.wordCount}w, results=${res2.section.wordCount}w (table preserved, XSS stripped)`;
    });

    await runTest('Paper Studio 3: Fresh read persists edits & autosave state', async () => {
      const fresh = await getPaperDetail(userA.id, paperId);
      assert.ok(fresh);
      const resultsSec = fresh.sections.find((s) => s.sectionKey === 'results')!;
      assert.ok(resultsSec.contentHtml.includes('92.4%'));
      assert.ok(fresh.paper.wordCount > 30);
      return `persistedWords=${fresh.paper.wordCount}, versions=${fresh.versions.length}`;
    });

    await runTest('Paper Studio 4: Library paper search & RAG passage retrieval (+ not-found)', async () => {
      const docs = await searchLibraryPapers(userA.id, 'Clinical');
      assert.ok(docs.some((d) => d.id === doc1Id), 'Expected uploaded doc1 in library search');

      const found = await retrieveLibraryPassages(userA.id, {
        query: 'citation precision clinical trial',
        topK: 3,
      });
      assert.equal(found.found, true, 'Expected real RAG passage match');
      assert.ok(found.passages.some((p) => p.documentId === doc1Id && p.pageNumber === 3));

      const unrelated = await retrieveLibraryPassages(userA.id, {
        query: 'xylophone submarine volcano origami',
        documentIds: [doc2Id], // doc2 has 0 chunks -> guaranteed not found
        topK: 3,
      });
      assert.equal(unrelated.found, false, 'Expected explicit not-found response');
      assert.equal(unrelated.passages.length, 0);
      return `found=${found.passages.length} (p.${found.passages[0].pageNumber}), emptyCheck=explicit_not_found`;
    });

    await runTest('Paper Studio 5: Add verified library ref, duplicate detection, metadata check', async () => {
      const added = await addReference(userA.id, paperId, { documentId: doc1Id });
      assert.ok(added?.reference);
      createdRefId = added.reference.id;
      assert.equal(added.reference.title, 'Grounded RAG Verification in Clinical Trials');
      assert.deepEqual(added.reference.authors, ['Alice Smith', 'Bob Lee']);
      assert.equal(added.reference.year, 2024);
      assert.ok(added.reference.incompleteFields.includes('doi'), 'Missing DOI must be flagged, not fabricated');

      // Add duplicate intentionally
      const dup = await addReference(userA.id, paperId, {
        title: 'Grounded RAG Verification in Clinical Trials',
        authors: ['Alice Smith', 'Bob Lee'],
        year: 2024,
      });
      assert.ok(dup?.reference);
      dupRefId = dup.reference.id;
      assert.equal(dup.reference.duplicateOfId, createdRefId, 'Duplicate reference must be detected');
      return `refId=${createdRefId}, missing=${added.reference.incompleteFields.join(',')}, dupDetected=${dup.reference.duplicateOfId}`;
    });

    await runTest('Paper Studio 6: Insert citation & sync IEEE/APA/MLA/Chicago bibliographies', async () => {
      const cite = await addCitation(userA.id, paperId, {
        referenceId: createdRefId,
        sectionKey: 'abstract',
        documentId: doc1Id,
        pageNumber: 3,
        excerpt: '92.4% citation precision',
      });
      assert.ok(cite.inlineMarker.includes('1') && cite.inlineMarker.includes('p. 3'));

      // Remove duplicate before bibliography sync test
      await deleteReference(userA.id, paperId, dupRefId);

      for (const style of ['ieee', 'apa', 'mla', 'chicago'] as const) {
        const synced = await syncReferencesSection(userA.id, paperId, style);
        assert.ok(synced);
        assert.ok(
          synced.formattedBibliography.includes('Grounded RAG Verification'),
          `${style} bibliography missing title`
        );
      }
      return `marker="${cite.inlineMarker}", styles=ieee,apa,mla,chicago`;
    });

    await runTest('Paper Studio 7: Gemini AI writing assistant returns preview without overwrite', async () => {
      const beforeSec = (await getPaperDetail(userA.id, paperId))!.sections.find(
        (s) => s.sectionKey === 'abstract'
      )!;
      try {
        const ai = await runWritingAssistant(userA.id, paperId, {
          action: 'improve_language',
          sectionKey: 'abstract',
          includeLibraryContext: true,
        });
        assert.ok(ai && ai.suggestion.length > 20, 'AI returned empty suggestion');
        const afterSec = (await getPaperDetail(userA.id, paperId))!.sections.find(
          (s) => s.sectionKey === 'abstract'
        )!;
        assert.equal(afterSec.contentHtml, beforeSec.contentHtml, 'AI must NEVER overwrite draft silently');
        return `suggestionChars=${ai.suggestion.length}, draftUnchanged=true, sources=${ai.groundedSources.length}`;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/quota|timeout|429|RESOURCE_EXHAUSTED|GEMINI_API_KEY/i.test(msg)) {
          outcomes.push({
            name: 'Paper Studio 7: Gemini AI writing assistant',
            status: 'PARTIAL',
            detail: `Live Gemini unavailable/rate-limited: ${msg.slice(0, 120)}`,
          });
          return `skipped_quota: ${msg.slice(0, 60)}`;
        }
        throw err;
      }
    });

    await runTest('Paper Studio 8: Paper Review separates verifiedFindings & writingSuggestions', async () => {
      const rev = await runPaperReview(userA.id, paperId, { includeAi: false });
      assert.ok(rev);
      assert.ok(rev.verifiedFindings.length > 0, 'Expected missing-section findings on partial draft');
      assert.ok(rev.disclaimer.toLowerCase().includes('plagiarism'), 'Must include non-plagiarism disclaimer');
      assert.ok(rev.readinessScore >= 0 && rev.readinessScore <= 100);
      return `score=${rev.readinessScore}, verifiedFindings=${rev.verifiedFindings.length}, suggestions=${rev.writingSuggestions.length}`;
    });

    await runTest('Paper Studio 9: DOCX export valid OOXML with <w:tbl>, headings & refs', async () => {
      const detail = (await getPaperDetail(userA.id, paperId))!;
      const refs: AcademicReference[] = detail.references.map((r) => ({
        id: String(r.id),
        userId: r.userId,
        documentId: r.documentId,
        entryType: 'article',
        title: r.title,
        authors: r.authors,
        year: r.year,
        journal: r.journal,
        volume: r.volume,
        issue: r.issue,
        pages: r.pages,
        publisher: r.publisher,
        doi: r.doi,
        url: r.url,
        abstract: r.abstract,
        metadataVerified: r.metadataVerified,
        incompleteFields: r.incompleteFields,
        duplicateOfId: r.duplicateOfId ? String(r.duplicateOfId) : null,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      }));

      const docx = exportResearchPaperDocx({
        paper: detail.paper,
        sections: detail.sections,
        references: refs,
        citationStyle: 'ieee',
      });
      const val = DocumentExportService.validateExport('docx', docx.buffer);
      assert.equal(val.valid, true, val.reason);

      const docXml = readZipEntryText(docx.buffer, 'word/document.xml');
      assert.ok(docXml, 'Failed to decompress word/document.xml');
      assert.ok(docXml.includes('Evaluating Evidence-Grounded Academic Writing Workflows'), 'Missing title');
      assert.ok(docXml.includes('<w:tbl>'), 'Missing OOXML table');
      assert.ok(docXml.includes('92.4%'), 'Missing table cell data');
      assert.ok(docXml.includes('Grounded RAG Verification in Clinical Trials'), 'Missing reference');
      return `bytes=${docx.buffer.length}, tableXml=ok, refs=ok`;
    });

    await runTest('Paper Studio 10: PDF export valid %PDF-1.4 & readable via unpdf', async () => {
      const detail = (await getPaperDetail(userA.id, paperId))!;
      const refs: AcademicReference[] = detail.references.map((r) => ({
        id: String(r.id),
        userId: r.userId,
        documentId: r.documentId,
        entryType: 'article',
        title: r.title,
        authors: r.authors,
        year: r.year,
        journal: r.journal,
        volume: r.volume,
        issue: r.issue,
        pages: r.pages,
        publisher: r.publisher,
        doi: r.doi,
        url: r.url,
        abstract: r.abstract,
        metadataVerified: r.metadataVerified,
        incompleteFields: r.incompleteFields,
        duplicateOfId: r.duplicateOfId ? String(r.duplicateOfId) : null,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      }));

      const pdf = exportResearchPaperPdf({
        paper: detail.paper,
        sections: detail.sections,
        references: refs,
        citationStyle: 'apa',
      });
      const val = DocumentExportService.validateExport('pdf', pdf.buffer);
      assert.equal(val.valid, true, val.reason);

      const extracted = await extractText(new Uint8Array(pdf.buffer), { mergePages: true });
      const text = Array.isArray(extracted.text) ? extracted.text.join('\n') : String(extracted.text);
      assert.ok(text.includes('Evaluating Evidence-Grounded'), 'PDF missing title text');
      assert.ok(text.includes('92.4%'), 'PDF missing table cell value');
      assert.ok(text.includes('Grounded RAG Verification'), 'PDF missing bibliography');
      return `bytes=${pdf.buffer.length}, pages=${extracted.totalPages}, extractedChars=${text.length}`;
    });

    await runTest('Paper Studio 11: Version snapshot, restore, duplicate & metadata update', async () => {
      const snap = await createVersionSnapshot(userA.id, paperId, 'Checkpoint before restore');
      assert.ok(snap);
      const restored = await restoreVersion(userA.id, paperId, v1Id);
      assert.ok(restored);
      const absAfterRestore = restored.sections.find((s) => s.sectionKey === 'abstract')!;
      assert.equal(absAfterRestore.wordCount, 0, 'Restoring v1 should clear later abstract edit');

      const upd = await updatePaperMeta(userA.id, paperId, { status: 'completed' });
      assert.equal(upd?.paper.status, 'completed');

      const copy = await duplicatePaper(userA.id, paperId);
      assert.ok(copy);
      copiedPaperId = copy.paper.id;
      assert.ok(copy.paper.title.includes('(Copy)'));
      return `restoredToV1=ok, copiedId=${copiedPaperId}`;
    });

    await runTest('Paper Studio 12: Strict cross-user isolation', async () => {
      const listB = await listPapers(userB.id);
      assert.equal(listB.length, 0);
      const detailB = await getPaperDetail(userB.id, paperId);
      assert.equal(detailB, null, 'User B must NOT access User A paper');
      const delB = await deletePaper(userB.id, paperId);
      assert.equal(delB, false, 'User B must NOT delete User A paper');
      return 'userB list=0, read=null, delete=false';
    });
  } finally {
    // Cleanup strictly temporary test records (cascade removes sections/refs/citations/versions/docs/chunks/analysis)
    await db.delete(users).where(eq(users.id, userA.id));
    await db.delete(users).where(eq(users.id, userB.id));
    invalidateObservatoryCache(userA.id);
    invalidateObservatoryCache(userB.id);
  }

  const after = await getBaselineCounts();
  console.log('Post-cleanup DB counts:', after);
  assert.equal(after.users_cnt, before.users_cnt, 'Users count drift detected after cleanup');
  assert.equal(after.docs_cnt, before.docs_cnt, 'Documents count drift detected after cleanup');
  assert.equal(after.chunks_cnt, before.chunks_cnt, 'Chunks count drift detected after cleanup');
  assert.equal(after.papers_cnt, before.papers_cnt, 'Research papers count drift detected after cleanup');

  const failed = outcomes.filter((o) => o.status === 'FAIL');
  console.log(`\nSummary: ${outcomes.length - failed.length}/${outcomes.length} passed, ${failed.length} failed.`);
  if (failed.length > 0) process.exit(1);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('Fatal test failure:', err);
    process.exit(1);
  });
