import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import { closeDatabase, db } from '../src/db/index.ts';
import {
  activityLogs,
  savedInsights,
  users,
} from '../src/db/schema.ts';
import { deduplicatePapers, parseArxivAtomXml } from '../src/server/connectors/registry.ts';
import {
  executeAgentTool,
  RESEARCH_AGENT_TOOLS,
} from '../src/server/agents/ecosystem/dynamicAgent.ts';
import { askRagQuestion, validateGroundedAnswer } from '../src/server/rag/orchestrator.ts';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL: ${name} ->`, err instanceof Error ? err.message : String(err));
  }
}

async function main() {
  console.log('=== NAROKA MIND — Upgraded Research Capabilities Verification ===\n');

  await test('arXiv Atom parser extracts metadata, authors, DOI, PDF link, and categories', () => {
    const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom" xmlns:opensearch="http://a9.com/-/spec/opensearch/1.1/">
  <opensearch:totalResults>42</opensearch:totalResults>
  <entry>
    <id>http://arxiv.org/abs/2401.12345v2</id>
    <published>2024-01-22T12:00:00Z</published>
    <title>Grounded Retrieval Augmented Generation\n  for Scientific Literature</title>
    <summary>We propose a citation-grounded RAG architecture evaluated on scientific PDFs.</summary>
    <author><name>Ada Lovelace</name></author>
    <author><name>Alan Turing</name></author>
    <arxiv:doi>10.1234/rag.2024.001</arxiv:doi>
    <link title="pdf" href="https://arxiv.org/pdf/2401.12345v2" rel="related" type="application/pdf"/>
    <category term="cs.CL"/>
    <category term="cs.IR"/>
  </entry>
</feed>`;

    const parsed = parseArxivAtomXml(sampleXml);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].arxivId, '2401.12345');
    assert.equal(parsed[0].year, 2024);
    assert.equal(parsed[0].doi, '10.1234/rag.2024.001');
    assert.deepEqual(parsed[0].authors, ['Ada Lovelace', 'Alan Turing']);
    assert.equal(parsed[0].openAccessPdfUrl, 'https://arxiv.org/pdf/2401.12345v2');
    assert.deepEqual(parsed[0].topics, ['cs.CL', 'cs.IR']);
    assert.ok(parsed[0].title.includes('Grounded Retrieval Augmented Generation'));
  });

  await test('deduplicatePapers removes duplicate DOIs and normalized titles', () => {
    const items = [
      {
        id: 'arxiv:1',
        source: 'arxiv' as const,
        sourceLabel: 'arXiv',
        title: 'Attention Is All You Need',
        authors: ['A. Vaswani'],
        year: 2017,
        journal: 'arXiv',
        abstract: null,
        doi: '10.5555/3295222.3295349',
        pmid: null,
        arxivId: '1706.03762',
        citationCount: null,
        topics: [],
        isOpenAccess: true,
        openAccessPdfUrl: null,
        sourceUrl: 'https://arxiv.org/abs/1706.03762',
        license: null,
      },
      {
        id: 'crossref:1',
        source: 'crossref' as const,
        sourceLabel: 'Crossref',
        title: 'Attention is All You Need!',
        authors: ['A. Vaswani'],
        year: 2017,
        journal: 'NeurIPS',
        abstract: null,
        doi: '10.5555/3295222.3295349',
        pmid: null,
        arxivId: null,
        citationCount: null,
        topics: [],
        isOpenAccess: false,
        openAccessPdfUrl: null,
        sourceUrl: 'https://doi.org/10.5555/3295222.3295349',
        license: null,
      },
    ];
    const deduped = deduplicatePapers(items);
    assert.equal(deduped.length, 1);
  });

  await test('RESEARCH_AGENT_TOOLS exposes all 9 dynamic function-calling schemas', () => {
    const names = RESEARCH_AGENT_TOOLS.map((t) => t.name);
    assert.deepEqual(names, [
      'discover_academic_papers',
      'list_research_collections',
      'list_library_papers',
      'save_discovered_paper',
      'analyze_paper_details',
      'retrieve_paper_evidence',
      'compare_library_papers',
      'discover_research_gaps',
      'generate_literature_review',
    ]);
    for (const tool of RESEARCH_AGENT_TOOLS) {
      assert.equal(tool.type, 'function');
      assert.ok(tool.description.length > 25);
      assert.equal(tool.parameters.type, 'object');
    }
  });

  await test('validateGroundedAnswer strips out-of-range citation markers cleanly', () => {
    const validation = validateGroundedAnswer(
      'Model achieved 92.5% accuracy [SOURCE 1] and 99.9% recall [SOURCE 9].',
      [
        {
          chunkId: 1,
          documentId: 101,
          title: 'Test Paper',
          authors: [],
          publicationYear: 2024,
          pageNumber: 3,
          pageEnd: 3,
          sectionName: 'Results',
          canonicalSection: 'results',
          chunkType: 'text',
          parentChunkId: null,
          documentType: 'research_paper',
          content: 'Our model achieved 92.5% accuracy on the benchmark dataset.',
          parentContent: null,
          discipline: 'computer_science',
          score: 0.91,
          rrfScore: 0.032,
          semanticScore: 0.9,
          ftsScore: 0.85,
          lexicalScore: 0.8,
          trigramScore: 0.7,
          rankMethod: 'hybrid_pgvector_fts_rrf',
        },
      ]
    );
    assert.ok(validation.validSourceNumbers.includes(1));
    assert.ok(!validation.validSourceNumbers.includes(9));
    assert.ok(validation.report.invalidCitationsRemoved.includes(9));
    assert.ok(!validation.cleanedAnswer.includes('[SOURCE 9]'));
    assert.ok(validation.report.unverifiedNumbers.some((n) => n.includes('99.9')));
  });

  // Database-isolated tests with guaranteed cleanup
  const tag = crypto.randomBytes(4).toString('hex');
  const [tmpUser] = await db
    .insert(users)
    .values({
      uid: `test-cap-${tag}`,
      email: `cap-${tag}@test.local`,
      name: 'Capabilities Test User',
      role: 'researcher',
    })
    .returning();

  try {
    const citations = new Map<string, { paper_id: number; title: string; page: number; section?: string | null }>();

    await test('executeAgentTool refuses unknown tools and validates Zod schemas', async () => {
      const unknown = await executeAgentTool({
        userId: tmpUser.id,
        toolName: 'delete_entire_database',
        rawArgs: {},
        collectedCitations: citations,
      });
      assert.equal(unknown.ok, false);

      const badUrl = await executeAgentTool({
        userId: tmpUser.id,
        toolName: 'save_discovered_paper',
        rawArgs: {
          title: 'Bad Scheme Paper',
          sourceLabel: 'Test',
          sourceUrl: 'javascript:alert(1)',
        },
        collectedCitations: citations,
      });
      assert.equal(badUrl.ok, false);

      const badDoc = await executeAgentTool({
        userId: tmpUser.id,
        toolName: 'analyze_paper_details',
        rawArgs: { documentId: -5 },
        collectedCitations: citations,
      });
      assert.equal(badDoc.ok, false);

      const tooFewCompare = await executeAgentTool({
        userId: tmpUser.id,
        toolName: 'compare_library_papers',
        rawArgs: { documentIds: [1] },
        collectedCitations: citations,
      });
      assert.equal(tooFewCompare.ok, false);

      const tooFewReview = await executeAgentTool({
        userId: tmpUser.id,
        toolName: 'generate_literature_review',
        rawArgs: { documentIds: [1] },
        collectedCitations: citations,
      });
      assert.equal(tooFewReview.ok, false);
    });

    await test('executeAgentTool save_discovered_paper prevents duplicate entries per user', async () => {
      const first = await executeAgentTool({
        userId: tmpUser.id,
        toolName: 'save_discovered_paper',
        rawArgs: {
          title: `Cap Test Duplicate Detection Paper ${tag}`,
          sourceLabel: 'arXiv',
          sourceUrl: 'https://arxiv.org/abs/2402.99999',
          authors: ['Test Author'],
          year: 2024,
          doi: `10.9999/dup.${tag}`,
          arxivId: `2402.99999-${tag}`,
          tags: ['rag', 'verification'],
        },
        collectedCitations: citations,
      });
      assert.equal(first.ok, true);
      assert.equal(first.duplicate, false);

      const second = await executeAgentTool({
        userId: tmpUser.id,
        toolName: 'save_discovered_paper',
        rawArgs: {
          title: `Cap Test Duplicate Detection Paper ${tag}`,
          sourceLabel: 'Crossref',
          sourceUrl: `https://doi.org/10.9999/dup.${tag}`,
          doi: `10.9999/dup.${tag}`,
        },
        collectedCitations: citations,
      });
      assert.equal(second.ok, true);
      assert.equal(second.duplicate, true);
    });

    await test('executeAgentTool list_library_papers enforces user isolation', async () => {
      const list = await executeAgentTool({
        userId: tmpUser.id,
        toolName: 'list_library_papers',
        rawArgs: {},
        collectedCitations: citations,
      });
      assert.equal(list.ok, true);
      assert.equal(list.count, 0);
      assert.deepEqual(list.papers, []);
    });

    await test('askRagQuestion abstains deterministically with empty citations when user has no evidence', async () => {
      const res = await askRagQuestion({
        userId: tmpUser.id,
        documentIds: [],
        question: 'What exact accuracy did the quantum widget model achieve?',
      });
      assert.deepEqual(res.citations, []);
      assert.ok(res.uncertaintyNote && res.uncertaintyNote.length > 0);
      assert.ok(
        /no relevant|insufficient|not found/i.test(`${res.answer} ${res.uncertaintyNote}`),
        `Expected abstention phrasing, got: ${res.answer}`
      );
    });
  } finally {
    await db.delete(activityLogs).where(eq(activityLogs.userId, tmpUser.id));
    await db.delete(savedInsights).where(eq(savedInsights.userId, tmpUser.id));
    await db.delete(users).where(eq(users.id, tmpUser.id));
    await closeDatabase();
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Test runner fatal error:', err);
  process.exit(1);
});
