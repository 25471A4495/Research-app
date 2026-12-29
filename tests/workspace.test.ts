import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { eq, sql } from 'drizzle-orm';
import { extractText, getDocumentProxy } from 'unpdf';
import { db } from '../src/db/index.ts';
import {
  activityLogs,
  documentChunks,
  documents,
  researchCollections,
  savedInsights,
  users,
} from '../src/db/schema.ts';
import { CitationEngineService } from '../src/server/workspace/citationService.ts';
import { DocumentExportService } from '../src/server/workspace/exportService.ts';
import {
  addProjectComment,
  createCollection,
  createProject,
  createWritingDocument,
  deleteNote,
  deleteReference,
  exportWritingDocForUser,
  extractReferenceFromDocument,
  getProjectAuthorized,
  getWritingDocument,
  globalResearchSearch,
  listNotes,
  listProjectsForUser,
  listReferences,
  manageProjectCollaborator,
  querySmartLibrary,
  restoreWritingVersion,
  saveMilestone,
  saveNote,
  saveWritingDocument,
  updateDocumentLibraryMeta,
  updateProject,
  upsertReference,
} from '../src/server/workspace/orchestrator.ts';
import type { AcademicReference, CitationStyle, ExportFormat, WritingDocument } from '../src/server/workspace/types.ts';

function verifyZipAndReadEntry(zipBuf: Buffer, entryName: string): string {
  // Parse End of Central Directory (last 22 bytes)
  const eocdOffset = zipBuf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(eocdOffset >= 0, 'ZIP EOCD marker missing');
  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);

  let pos = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    assert.equal(zipBuf.readUInt32LE(pos), 0x02014b50, 'Central dir header signature mismatch');
    const crcExpected = zipBuf.readUInt32LE(pos + 16);
    const compSize = zipBuf.readUInt32LE(pos + 20);
    const nameLen = zipBuf.readUInt16LE(pos + 28);
    const extraLen = zipBuf.readUInt16LE(pos + 30);
    const commentLen = zipBuf.readUInt16LE(pos + 32);
    const localHeaderOffset = zipBuf.readUInt32LE(pos + 42);
    const name = zipBuf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    if (name === entryName) {
      assert.equal(zipBuf.readUInt32LE(localHeaderOffset), 0x04034b50, 'Local header signature mismatch');
      const lhNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
      const lhExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
      const inflated = zlib.inflateRawSync(zipBuf.subarray(dataStart, dataStart + compSize));
      const actualCrc = zlib.crc32(inflated) >>> 0;
      assert.equal(actualCrc, crcExpected, `CRC32 mismatch for ${entryName}`);
      return inflated.toString('utf8');
    }
    pos += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error(`Entry ${entryName} not found in DOCX ZIP`);
}

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    console.error(`  FAIL  ${name}`);
    console.error(err);
    throw err;
  }
}

async function main() {
  console.log('=== NAROKA MIND Stage 6 Workspace, Library & Writing Studio Test Suite ===\n');

  const [{ cnt: preUsers }] = await db.select({ cnt: sql<number>`count(*)::int` }).from(users);
  const [{ cnt: preDocs }] = await db.select({ cnt: sql<number>`count(*)::int` }).from(documents);
  const [{ cnt: preChunks }] = await db.select({ cnt: sql<number>`count(*)::int` }).from(documentChunks);

  const runTag = crypto.randomBytes(4).toString('hex');
  const emailA = `ws-owner-${runTag}@test.local`;
  const emailB = `ws-collab-${runTag}@test.local`;

  const [userA] = await db
    .insert(users)
    .values({
      uid: `test-ws-a-${runTag}`,
      email: emailA,
      name: 'WS Test Owner',
      role: 'researcher',
    })
    .returning();

  const [userB] = await db
    .insert(users)
    .values({
      uid: `test-ws-b-${runTag}`,
      email: emailB,
      name: 'WS Test Collaborator',
      role: 'researcher',
    })
    .returning();

  try {
    // -------------------------------------------------------------------------
    // 1. CITATION ENGINE TESTS (No DB required)
    // -------------------------------------------------------------------------
    const sampleRef: AcademicReference = {
      id: 'ref-1',
      userId: userA.id,
      documentId: null,
      entryType: 'article',
      title: 'Attention Is All You Need',
      authors: ['Ashish Vaswani', 'Noam Shazeer'],
      year: 2017,
      journal: 'Advances in Neural Information Processing Systems',
      volume: '30',
      issue: '',
      pages: '5998-6008',
      publisher: 'Curran Associates',
      doi: '10.48550/arXiv.1706.03762',
      url: '',
      abstract: 'A sequence transduction architecture based solely on attention mechanisms.',
      metadataVerified: true,
      incompleteFields: [],
      duplicateOfId: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await test('Citations: formats APA, MLA, IEEE, Chicago, Harvard, Vancouver accurately', () => {
      const styles: CitationStyle[] = ['apa', 'mla', 'ieee', 'chicago', 'harvard', 'vancouver'];
      for (const s of styles) {
        const formatted = CitationEngineService.formatReference(sampleRef, s, 1);
        assert.ok(formatted.includes('Vaswani'), `${s} missing author`);
        assert.ok(formatted.includes('2017'), `${s} missing year`);
        assert.ok(formatted.includes('Attention Is All You Need'), `${s} missing title`);
      }
      assert.ok(CitationEngineService.formatReference(sampleRef, 'apa').includes('(2017).'));
      assert.ok(CitationEngineService.formatReference(sampleRef, 'ieee', 3).startsWith('[3]'));
      assert.ok(CitationEngineService.formatReference(sampleRef, 'vancouver', 2).startsWith('2. '));
    });

    await test('Citations: flags incomplete metadata & never fabricates missing fields', () => {
      const sparse: AcademicReference = {
        ...sampleRef,
        id: 'ref-sparse',
        authors: [],
        year: null,
        journal: '',
        publisher: '',
        doi: '',
      };
      const missing = CitationEngineService.findIncompleteFields(sparse);
      assert.deepEqual(missing, ['authors', 'year', 'journal/publisher', 'doi']);
      const apa = CitationEngineService.formatReference(sparse, 'apa');
      assert.ok(apa.includes('[Author not reported]'), 'Should explicitly state author missing');
      assert.ok(apa.includes('(n.d.)'), 'Should use n.d. when year missing');
      assert.ok(!apa.includes('doi.org/10.'), 'Must not fabricate DOI');
    });

    await test('Citations: detects duplicates by normalized DOI and title+year', () => {
      const dupDoi: AcademicReference = {
        ...sampleRef,
        id: 'ref-dup-doi',
        title: 'Slightly Different Formatting Title',
        doi: 'https://doi.org/10.48550/ARXIV.1706.03762',
      };
      const dupTitle: AcademicReference = {
        ...sampleRef,
        id: 'ref-dup-title',
        doi: '',
        title: 'Attention is all you need!',
        year: 2017,
      };
      const annotated = CitationEngineService.annotateDuplicatesAndCompleteness([sampleRef, dupDoi, dupTitle]);
      assert.equal(annotated[0].duplicateOfId, null);
      assert.equal(annotated[1].duplicateOfId, 'ref-1');
      assert.equal(annotated[2].duplicateOfId, 'ref-1');
    });

    await test('Citations: BibTeX & RIS export/import round-trip cleanly', () => {
      const bib = CitationEngineService.exportBibtex([sampleRef]);
      assert.ok(bib.startsWith('@article{'));
      const parsedBib = CitationEngineService.parseBibtex(bib);
      assert.equal(parsedBib.length, 1);
      assert.equal(parsedBib[0].title, sampleRef.title);
      assert.equal(parsedBib[0].year, 2017);
      assert.equal(parsedBib[0].authors.length, 2);
      assert.equal(parsedBib[0].doi, sampleRef.doi);

      const ris = CitationEngineService.exportRis([sampleRef]);
      assert.ok(ris.includes('TY  - JOUR') && ris.includes('ER  -'));
      const parsedRis = CitationEngineService.parseRis(ris);
      assert.equal(parsedRis.length, 1);
      assert.equal(parsedRis[0].title, sampleRef.title);
      assert.equal(parsedRis[0].year, 2017);
      assert.equal(parsedRis[0].authors.length, 2);
      assert.equal(parsedRis[0].doi, sampleRef.doi);
    });

    // -------------------------------------------------------------------------
    // 2. EXPORT ENGINE TESTS (PDF, DOCX, MD, TXT, BibTeX, RIS)
    // -------------------------------------------------------------------------
    const sampleDraft: WritingDocument = {
      id: 'draft-exp-1',
      userId: userA.id,
      projectId: null,
      title: `Quantum Sensor Calibration ${runTag}`,
      docType: 'research_report',
      sections: [
        {
          id: 's1',
          heading: 'Executive Summary',
          content: 'This report evaluates noise reduction methods across optical magnetometers using verified experimental benchmarks.',
          order: 0,
          sourceDocIds: [],
        },
        {
          id: 's2',
          heading: 'Methodology',
          content: 'We calibrated dual-axis bias coils under shielded ambient conditions and logged drift across 120 minutes.',
          order: 1,
          sourceDocIds: [],
        },
      ],
      referenceIds: ['ref-1'],
      sourceDocumentIds: [],
      version: 2,
      wordCount: 30,
      lastSavedAt: new Date().toISOString(),
      saveKind: 'manual',
      versions: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await test('Exports: PDF, DOCX, MD, TXT, BibTeX, RIS pass structural validation & deep parsing', async () => {
      const formats: ExportFormat[] = ['pdf', 'docx', 'markdown', 'txt', 'bibtex', 'ris'];
      for (const format of formats) {
        const out = DocumentExportService.exportWritingDocument({
          doc: sampleDraft,
          references: [sampleRef],
          format,
          citationStyle: 'ieee',
        });
        const v = DocumentExportService.validateExport(format, out.buffer);
        assert.ok(v.valid, `${format} validation failed: ${v.reason}`);
        assert.ok(v.bytes > 0, `${format} produced empty buffer`);

        if (format === 'pdf') {
          const proxy = await getDocumentProxy(new Uint8Array(out.buffer));
          const { text } = await extractText(proxy, { mergePages: true });
          assert.ok(text.includes(`Quantum Sensor Calibration ${runTag}`), 'PDF text missing title');
          assert.ok(text.includes('optical magnetometers'), 'PDF text missing body content');
          assert.ok(text.includes('Vaswani'), 'PDF text missing bibliography');
        }
        if (format === 'docx') {
          const xml = verifyZipAndReadEntry(out.buffer, 'word/document.xml');
          assert.ok(xml.includes(`Quantum Sensor Calibration ${runTag}`), 'DOCX XML missing title');
          assert.ok(xml.includes('Executive Summary'), 'DOCX XML missing heading');
          assert.ok(xml.includes('optical magnetometers'), 'DOCX XML missing body');
          assert.ok(xml.includes('Vaswani'), 'DOCX XML missing bibliography');
          const contentTypes = verifyZipAndReadEntry(out.buffer, '[Content_Types].xml');
          assert.ok(contentTypes.includes('wordprocessingml.document.main+xml'));
        }
        if (format === 'markdown') {
          const md = out.buffer.toString('utf8');
          assert.ok(md.startsWith(`# Quantum Sensor Calibration ${runTag}`));
          assert.ok(md.includes('## References (IEEE)'));
        }
        if (format === 'txt') {
          const txt = out.buffer.toString('utf8');
          assert.ok(txt.includes('Executive Summary'));
          assert.ok(txt.includes('REFERENCES (IEEE)'));
        }
      }
    });

    // -------------------------------------------------------------------------
    // 3. SMART LIBRARY, MULTI-COLLECTION & DUPLICATE DETECTION
    // -------------------------------------------------------------------------
    const [docA1] = await db
      .insert(documents)
      .values({
        userId: userA.id,
        title: `Unique Research Paper ${runTag}`,
        originalFilename: 'paper1.pdf',
        storedFilename: `test-ws-${runTag}-1.pdf`,
        fileHash: `hash-${runTag}-1`,
        fileSizeBytes: 1024,
        pageCount: 5,
        status: 'ready',
        authors: ['Elena Vance'],
        publicationYear: 2024,
        primaryDiscipline: 'computer_science',
        abstract: 'Exploring adaptive graph retrieval techniques for scientific discovery.',
      })
      .returning();

    const [docA2] = await db
      .insert(documents)
      .values({
        userId: userA.id,
        title: `Unique Research Paper ${runTag}!`, // intentional normalized-title duplicate
        originalFilename: 'paper1-copy.pdf',
        storedFilename: `test-ws-${runTag}-2.pdf`,
        fileHash: `hash-${runTag}-2`,
        fileSizeBytes: 1024,
        pageCount: 5,
        status: 'ready',
        authors: ['Elena Vance'],
        publicationYear: 2024,
        primaryDiscipline: 'computer_science',
        abstract: 'Duplicate title copy.',
      })
      .returning();

    await test('Library & Collections: multi-collection assignment, metadata filters & duplicate detection', async () => {
      const col1 = await createCollection(userA.id, `Core Reading ${runTag}`, 'Primary papers');
      const col2 = await createCollection(userA.id, `Survey Set ${runTag}`, 'Literature review pool');

      await updateDocumentLibraryMeta({
        userId: userA.id,
        documentId: docA1.id,
        patch: {
          doi: '10.1000/test.2024.001',
          tags: ['graphs', 'retrieval'],
          isFavorite: true,
          readingStatus: 'reading',
          collectionIds: [col1.id, col2.id],
        },
      });

      const inCol1 = await querySmartLibrary({ userId: userA.id, collectionId: col1.id });
      const inCol2 = await querySmartLibrary({ userId: userA.id, collectionId: col2.id });
      assert.equal(inCol1.total, 1);
      assert.equal(inCol2.total, 1);
      assert.equal(inCol1.items[0].id, inCol2.items[0].id, 'Same document shared across 2 collections without duplication');

      const favs = await querySmartLibrary({ userId: userA.id, favoritesOnly: true, readingStatus: 'reading', q: '10.1000/test' });
      assert.equal(favs.total, 1);
      assert.equal(favs.items[0].isDuplicate, true, 'Duplicate normalized title should be flagged');

      // Archive docA2 and confirm excluded by default, included with includeArchived
      await updateDocumentLibraryMeta({ userId: userA.id, documentId: docA2.id, patch: { isArchived: true } });
      const activeOnly = await querySmartLibrary({ userId: userA.id, includeArchived: false });
      assert.equal(activeOnly.total, 1);
      const withArch = await querySmartLibrary({ userId: userA.id, includeArchived: true });
      assert.equal(withArch.total, 2);

      // User B must NOT see User A's documents or collections
      const libB = await querySmartLibrary({ userId: userB.id });
      assert.equal(libB.total, 0);
      assert.equal(libB.collections.length, 0);
    });

    // -------------------------------------------------------------------------
    // 4. PROJECTS, COLLABORATION RBAC, COMMENTS, ACTIVITY & MILESTONES
    // -------------------------------------------------------------------------
    let projectId = '';
    await test('Projects & Collaboration: RBAC (owner/editor/viewer), revoke, comments & milestones', async () => {
      const proj = await createProject({
        userId: userA.id,
        userEmail: emailA,
        title: `Multimodal Synthesis ${runTag}`,
        description: 'Collaborative benchmark tracking project.',
        objectives: ['Benchmark retrieval precision', 'Verify citations'],
        domains: ['computer_science'],
        documentIds: [docA1.id],
      });
      projectId = proj.id;

      // User B denied before invite
      await assert.rejects(() => getProjectAuthorized(projectId, userB.id, emailB), /Access denied/);

      // Invite User B as viewer
      await manageProjectCollaborator({
        projectId,
        ownerUserId: userA.id,
        ownerEmail: emailA,
        collaboratorEmail: emailB,
        role: 'viewer',
      });
      const listBViewer = await listProjectsForUser(userB.id, emailB);
      assert.equal(listBViewer.length, 1);
      assert.equal(listBViewer[0].myRole, 'viewer');

      // Viewer cannot edit
      await assert.rejects(
        () => updateProject({ projectId, userId: userB.id, userEmail: emailB, patch: { title: 'Hacked' } }),
        /viewer role cannot edit/
      );

      // Viewer cannot manage collaborators
      await assert.rejects(
        () =>
          manageProjectCollaborator({
            projectId,
            ownerUserId: userB.id,
            ownerEmail: emailB,
            collaboratorEmail: emailA,
            role: 'viewer',
          }),
        /only the project owner/
      );

      // Upgrade User B to editor → can edit & comment
      await manageProjectCollaborator({
        projectId,
        ownerUserId: userA.id,
        ownerEmail: emailA,
        collaboratorEmail: emailB,
        role: 'editor',
      });
      const edited = await updateProject({
        projectId,
        userId: userB.id,
        userEmail: emailB,
        patch: { description: 'Updated by editor collaborator.' },
        actionNote: 'Refined project description',
      });
      assert.equal(edited.description, 'Updated by editor collaborator.');

      const commented = await addProjectComment({
        projectId,
        userId: userB.id,
        userEmail: emailB,
        content: 'Added baseline evaluation criteria.',
      });
      assert.equal(commented.comments.length, 1);
      assert.ok(commented.activity.length >= 4);

      // Archive & restore by owner
      const archived = await updateProject({ projectId, userId: userA.id, userEmail: emailA, patch: { status: 'archived' } });
      assert.equal(archived.status, 'archived');
      const restored = await updateProject({ projectId, userId: userA.id, userEmail: emailA, patch: { status: 'active' } });
      assert.equal(restored.status, 'active');

      // Revoke User B access → immediately blocked
      await manageProjectCollaborator({
        projectId,
        ownerUserId: userA.id,
        ownerEmail: emailA,
        collaboratorEmail: emailB,
        role: 'editor',
        revoke: true,
      });
      await assert.rejects(() => getProjectAuthorized(projectId, userB.id, emailB), /Access denied/);

      // Milestones & progressPercent calculation
      const m1 = await saveMilestone({ userId: userA.id, projectId, title: 'Literature screening', status: 'pending' });
      await saveMilestone({ userId: userA.id, projectId, title: 'Draft submission', status: 'pending' });
      await saveMilestone({ userId: userA.id, id: m1.id, projectId, title: 'Literature screening', status: 'completed' });
      const listA = await listProjectsForUser(userA.id, emailA);
      assert.equal(listA.find((p) => p.id === projectId)?.progressPercent, 50);
    });

    // -------------------------------------------------------------------------
    // 5. NOTES & ANNOTATIONS (WITH VERSIONING & ISOLATION)
    // -------------------------------------------------------------------------
    await test('Notes & Annotations: page highlight, version history, search, delete & isolation', async () => {
      const note = await saveNote({
        userId: userA.id,
        projectId,
        documentId: docA1.id,
        pageNumber: 3,
        highlightText: 'Adaptive pruning reduced latency by 38%.',
        title: `Latency observation ${runTag}`,
        content: 'Check if dataset scale impacts pruning ratio.',
        noteType: 'annotation',
      });
      assert.equal(note.version, 1);

      const edited = await saveNote({
        userId: userA.id,
        noteId: note.id,
        title: `Latency observation ${runTag}`,
        content: 'Confirmed across medium and large graphs.',
      });
      assert.equal(edited.version, 2);
      assert.equal(edited.versionHistory.length, 1);
      assert.equal(edited.versionHistory[0].content, 'Check if dataset scale impacts pruning ratio.');

      const found = await listNotes(userA.id, { documentId: docA1.id, q: '38%' });
      assert.equal(found.length, 1);

      // Isolation: User B sees 0 notes and cannot overwrite User A's note
      assert.equal((await listNotes(userB.id)).length, 0);
      await assert.rejects(
        () => saveNote({ userId: userB.id, noteId: note.id, title: 'Tamper', content: 'Bad' }),
        /not found or access denied/
      );

      // Keep one note for global search, test delete on a throwaway note
      const tempNote = await saveNote({ userId: userA.id, title: 'Disposable', content: 'Delete me' });
      await deleteNote(userA.id, tempNote.id);
      const afterDel = await listNotes(userA.id, { q: 'Disposable' });
      assert.equal(afterDel.length, 0);
    });

    // -------------------------------------------------------------------------
    // 6. WRITING STUDIO AUTOSAVE, VERSION HISTORY, RESTORE & EXPORT
    // -------------------------------------------------------------------------
    await test('Writing Studio: DB-confirmed autosave, manual snapshots, version restore & isolation', async () => {
      const created = await createWritingDocument({
        userId: userA.id,
        title: `Graph Retrieval Manuscript ${runTag}`,
        docType: 'research_proposal',
        projectId,
        sourceDocumentIds: [docA1.id],
      });
      assert.equal(created.version, 1);

      const updatedSections = created.sections.map((s, idx) =>
        idx === 0
          ? {
              ...s,
              content:
                'This proposal examines adaptive retrieval mechanisms across heterogeneous scientific corpora while preserving exact source attribution and verifiable evidence links across every paragraph.',
            }
          : s
      );

      const autoSaved = await saveWritingDocument({
        userId: userA.id,
        docId: created.id,
        title: created.title,
        sections: updatedSections,
        saveKind: 'autosave',
      });
      assert.equal(autoSaved.version, 2);
      assert.equal(autoSaved.saveKind, 'autosave');

      // Re-fetch directly from PostgreSQL to verify persistence
      const persisted = await getWritingDocument(userA.id, created.id);
      assert.ok(persisted);
      assert.equal(persisted.version, 2);
      assert.equal(persisted.saveKind, 'autosave');
      assert.ok(persisted.sections[0].content.includes('exact source attribution'));

      // Manual save snapshot
      const editedV3 = updatedSections.map((s, idx) =>
        idx === 0 ? { ...s, content: 'Revised v3 draft text for rollback verification.' } : s
      );
      await saveWritingDocument({
        userId: userA.id,
        docId: created.id,
        title: created.title,
        sections: editedV3,
        saveKind: 'manual',
        versionNote: 'Pre-restore checkpoint',
      });

      // Restore v2 snapshot
      const restored = await restoreWritingVersion(userA.id, created.id, 2);
      assert.equal(restored.version, 4);
      assert.ok(restored.sections[0].content.includes('exact source attribution'), 'Rollback must restore v2 content');

      // User B isolation
      assert.equal(await getWritingDocument(userB.id, created.id), null);
      await assert.rejects(
        () => exportWritingDocForUser({ userId: userB.id, docId: created.id, format: 'pdf' }),
        /not found or access denied/
      );

      // Extract unverified ref from docA1 & export for User A
      const extractedRef = await extractReferenceFromDocument(userA.id, docA1.id);
      assert.equal(extractedRef.metadataVerified, false);
      const pdfExport = await exportWritingDocForUser({
        userId: userA.id,
        docId: created.id,
        format: 'pdf',
        citationStyle: 'apa',
      });
      assert.ok(pdfExport.validation.valid);
      assert.ok(pdfExport.buffer.length > 500);
    });

    // -------------------------------------------------------------------------
    // 7. GLOBAL SEARCH ACROSS ALL ENTITIES & CLEAN REFERENCE CRUD
    // -------------------------------------------------------------------------
    await test('References & Global Search: returns cross-entity hits strictly scoped to owner', async () => {
      const ref = await upsertReference(userA.id, {
        documentId: docA1.id,
        entryType: 'article',
        title: `Cross-Entity Search Target ${runTag}`,
        authors: ['Elena Vance'],
        year: 2024,
        journal: 'Journal of Test Evidence',
        volume: '12',
        issue: '1',
        pages: '1-10',
        publisher: '',
        doi: `10.1234/${runTag}`,
        url: '',
        abstract: '',
        metadataVerified: true,
      });
      const refsA = await listReferences(userA.id);
      assert.ok(refsA.some((r) => r.id === ref.id));
      assert.equal((await listReferences(userB.id)).length, 0);

      const searchA = await globalResearchSearch({ userId: userA.id, userEmail: emailA, q: runTag });
      const kinds = new Set(searchA.hits.map((h) => h.kind));
      assert.ok(kinds.has('paper'), 'Global search missing paper hit');
      assert.ok(kinds.has('collection'), 'Global search missing collection hit');
      assert.ok(kinds.has('project'), 'Global search missing project hit');
      assert.ok(kinds.has('annotation'), 'Global search missing annotation hit');
      assert.ok(kinds.has('reference'), 'Global search missing reference hit');
      assert.ok(kinds.has('writing'), 'Global search missing writing hit');

      // User B searching exact same tag sees 0 hits (strict isolation)
      const searchB = await globalResearchSearch({ userId: userB.id, userEmail: emailB, q: runTag });
      assert.equal(searchB.total, 0);

      await deleteReference(userA.id, ref.id);
      const afterDel = await listReferences(userA.id);
      assert.ok(!afterDel.some((r) => r.id === ref.id));
    });
  } finally {
    // Cleanup synthetic test records in reverse FK order
    await db.delete(activityLogs).where(eq(activityLogs.userId, userA.id));
    await db.delete(activityLogs).where(eq(activityLogs.userId, userB.id));
    await db.delete(savedInsights).where(eq(savedInsights.userId, userA.id));
    await db.delete(savedInsights).where(eq(savedInsights.userId, userB.id));
    await db.delete(documents).where(eq(documents.userId, userA.id));
    await db.delete(documents).where(eq(documents.userId, userB.id));
    await db.delete(researchCollections).where(eq(researchCollections.userId, userA.id));
    await db.delete(researchCollections).where(eq(researchCollections.userId, userB.id));
    await db.delete(users).where(eq(users.id, userA.id));
    await db.delete(users).where(eq(users.id, userB.id));
  }

  // Baseline DB integrity verification
  const [{ cnt: postUsers }] = await db.select({ cnt: sql<number>`count(*)::int` }).from(users);
  const [{ cnt: postDocs }] = await db.select({ cnt: sql<number>`count(*)::int` }).from(documents);
  const [{ cnt: postChunks }] = await db.select({ cnt: sql<number>`count(*)::int` }).from(documentChunks);

  assert.equal(postUsers, preUsers, `users count drifted: ${preUsers} -> ${postUsers}`);
  assert.equal(postDocs, preDocs, `documents count drifted: ${preDocs} -> ${postDocs}`);
  assert.equal(postChunks, preChunks, `document_chunks count drifted: ${preChunks} -> ${postChunks}`);

  console.log(`\nALL ${passed} TESTS PASSED | DB baseline intact: users=${postUsers}, documents=${postDocs}, chunks=${postChunks}`);
  process.exit(0);
}

main().catch((err) => {
  console.error('\nTEST SUITE FAILED:', err);
  process.exit(1);
});
