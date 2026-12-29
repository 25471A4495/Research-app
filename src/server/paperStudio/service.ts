import { and, asc, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  analysisResults,
  documents,
  researchPaperCitations,
  researchPaperReferences,
  researchPaperSections,
  researchPaperVersions,
  researchPapers,
  type PaperVersionSectionSnapshot,
} from '../../db/schema.ts';
import { getSafeDocumentSelectAsync, normalizeDocumentRows } from '../dbCompat.ts';
import { callJsonInteraction } from '../gemini.ts';
import { hybridRetrieve } from '../rag/retriever.ts';
import { CitationEngineService } from '../workspace/citationService.ts';
import type { AcademicReference } from '../workspace/types.ts';
import {
  PAPER_SECTIONS,
  countWords,
  escapeHtml,
  htmlToPlainText,
  plainTextToSafeHtml,
  sanitizeRichHtml,
  type AiWritingAction,
  type PaperCitationStyle,
  type PaperReviewFinding,
  type PaperReviewResult,
  type PaperReviewSuggestion,
  type PaperStatus,
  type PaperType,
  type SectionStatus,
} from './types.ts';

function toAcademicRef(row: typeof researchPaperReferences.$inferSelect): AcademicReference {
  const entryType =
    row.entryType === 'article' ||
    row.entryType === 'inproceedings' ||
    row.entryType === 'book' ||
    row.entryType === 'techreport' ||
    row.entryType === 'misc'
      ? row.entryType
      : 'article';

  return {
    id: String(row.id),
    userId: row.userId,
    documentId: row.documentId ?? null,
    entryType,
    title: row.title,
    authors: Array.isArray(row.authors) ? row.authors : [],
    year: row.year ?? null,
    journal: row.journal ?? '',
    volume: row.volume ?? '',
    issue: row.issue ?? '',
    pages: row.pages ?? '',
    publisher: row.publisher ?? '',
    doi: row.doi ?? '',
    url: row.url ?? '',
    abstract: row.abstract ?? '',
    metadataVerified: row.metadataVerified,
    incompleteFields: [],
    duplicateOfId: null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function buildSnapshot(
  sections: Array<typeof researchPaperSections.$inferSelect>
): PaperVersionSectionSnapshot[] {
  return [...sections]
    .sort((a, b) => a.sectionOrder - b.sectionOrder)
    .map((s) => ({
      sectionKey: s.sectionKey,
      heading: s.heading,
      contentHtml: s.contentHtml,
      contentText: s.contentText,
      sectionOrder: s.sectionOrder,
      status:
        s.status === 'completed' || s.status === 'draft' || s.status === 'empty' ? s.status : 'empty',
      wordCount: s.wordCount,
    }));
}

function computePaperWordCount(sections: Array<{ sectionKey: string; wordCount: number }>): number {
  return sections.reduce((sum, s) => (s.sectionKey === 'references' ? sum : sum + s.wordCount), 0);
}

function formatBibliographyHtml(
  refs: AcademicReference[],
  style: PaperCitationStyle
): { html: string; text: string } {
  if (refs.length === 0) return { html: '', text: '' };
  const text = CitationEngineService.formatBibliography(refs, style);
  const items = text
    .split(/\n{2,}/)
    .map((line) => line.trim())
    .filter(Boolean);
  const html = items.map((line) => `<p>${escapeHtml(line)}</p>`).join('\n');
  return { html, text };
}

function buildInitialTitleHtml(title: string): { html: string; text: string; wordCount: number } {
  const html = `<h1>${escapeHtml(title)}</h1>`;
  const text = title.trim();
  return { html, text, wordCount: countWords(text) };
}

function buildInitialKeywordsHtml(keywords: string[]): {
  html: string;
  text: string;
  wordCount: number;
} {
  if (keywords.length === 0) return { html: '', text: '', wordCount: 0 };
  const text = keywords.join(', ');
  return { html: `<p>${escapeHtml(text)}</p>`, text, wordCount: countWords(text) };
}

function buildInitialObjectivesHtml(objectives: string[]): {
  html: string;
  text: string;
  wordCount: number;
} {
  if (objectives.length === 0) return { html: '', text: '', wordCount: 0 };
  const html = `<ol>${objectives.map((o) => `<li>${escapeHtml(o)}</li>`).join('')}</ol>`;
  const text = htmlToPlainText(html);
  return { html, text, wordCount: countWords(text) };
}

export async function assertPaperOwnership(userId: number, paperId: number) {
  const [paper] = await db
    .select()
    .from(researchPapers)
    .where(and(eq(researchPapers.id, paperId), eq(researchPapers.userId, userId)))
    .limit(1);
  return paper ?? null;
}

export async function listPapers(userId: number, opts?: { search?: string; status?: string }) {
  const conditions = [eq(researchPapers.userId, userId)];
  if (opts?.status && ['draft', 'in_review', 'completed'].includes(opts.status)) {
    conditions.push(eq(researchPapers.status, opts.status));
  }
  if (opts?.search && opts.search.trim().length > 0) {
    const pattern = `%${opts.search.trim()}%`;
    conditions.push(
      or(ilike(researchPapers.title, pattern), ilike(researchPapers.topic, pattern), ilike(researchPapers.domain, pattern))!
    );
  }

  const rows = await db
    .select()
    .from(researchPapers)
    .where(and(...conditions))
    .orderBy(desc(researchPapers.updatedAt));

  if (rows.length === 0) return [];

  const paperIds = rows.map((r) => r.id);
  const [sectionRows, refRows] = await Promise.all([
    db
      .select({
        paperId: researchPaperSections.paperId,
        status: researchPaperSections.status,
      })
      .from(researchPaperSections)
      .where(and(eq(researchPaperSections.userId, userId), inArray(researchPaperSections.paperId, paperIds))),
    db
      .select({
        paperId: researchPaperReferences.paperId,
      })
      .from(researchPaperReferences)
      .where(and(eq(researchPaperReferences.userId, userId), inArray(researchPaperReferences.paperId, paperIds))),
  ]);

  const secCounts = new Map<number, { total: number; filled: number; completed: number }>();
  for (const s of sectionRows) {
    const cur = secCounts.get(s.paperId) ?? { total: 0, filled: 0, completed: 0 };
    cur.total += 1;
    if (s.status !== 'empty') cur.filled += 1;
    if (s.status === 'completed') cur.completed += 1;
    secCounts.set(s.paperId, cur);
  }

  const refCounts = new Map<number, number>();
  for (const r of refRows) {
    refCounts.set(r.paperId, (refCounts.get(r.paperId) ?? 0) + 1);
  }

  return rows.map((p) => {
    const sc = secCounts.get(p.id) ?? { total: PAPER_SECTIONS.length, filled: 0, completed: 0 };
    return {
      ...p,
      referenceCount: refCounts.get(p.id) ?? 0,
      sectionCount: sc.total,
      filledSectionCount: sc.filled,
      completedSectionCount: sc.completed,
    };
  });
}

export async function createPaper(
  userId: number,
  input: {
    title: string;
    domain: string;
    topic: string;
    objectives: string[];
    keywords: string[];
    paperType: PaperType;
    citationStyle: PaperCitationStyle;
  }
) {
  return db.transaction(async (tx) => {
    const titleSeed = buildInitialTitleHtml(input.title);
    const kwSeed = buildInitialKeywordsHtml(input.keywords);
    const objSeed = buildInitialObjectivesHtml(input.objectives);
    const initialWordCount = titleSeed.wordCount + kwSeed.wordCount + objSeed.wordCount;

    const [paper] = await tx
      .insert(researchPapers)
      .values({
        userId,
        title: input.title,
        domain: input.domain,
        topic: input.topic,
        objectives: input.objectives,
        keywords: input.keywords,
        paperType: input.paperType,
        status: 'draft',
        citationStyle: input.citationStyle,
        wordCount: initialWordCount,
        activeVersion: 1,
        saveKind: 'manual',
      })
      .returning();

    const sectionValues = PAPER_SECTIONS.map((def) => {
      if (def.key === 'title') {
        return {
          paperId: paper.id,
          userId,
          sectionKey: def.key,
          heading: def.heading,
          contentHtml: titleSeed.html,
          contentText: titleSeed.text,
          sectionOrder: def.order,
          status: 'draft' as SectionStatus,
          wordCount: titleSeed.wordCount,
        };
      }
      if (def.key === 'keywords' && kwSeed.wordCount > 0) {
        return {
          paperId: paper.id,
          userId,
          sectionKey: def.key,
          heading: def.heading,
          contentHtml: kwSeed.html,
          contentText: kwSeed.text,
          sectionOrder: def.order,
          status: 'draft' as SectionStatus,
          wordCount: kwSeed.wordCount,
        };
      }
      if (def.key === 'research_objectives' && objSeed.wordCount > 0) {
        return {
          paperId: paper.id,
          userId,
          sectionKey: def.key,
          heading: def.heading,
          contentHtml: objSeed.html,
          contentText: objSeed.text,
          sectionOrder: def.order,
          status: 'draft' as SectionStatus,
          wordCount: objSeed.wordCount,
        };
      }
      return {
        paperId: paper.id,
        userId,
        sectionKey: def.key,
        heading: def.heading,
        contentHtml: '',
        contentText: '',
        sectionOrder: def.order,
        status: 'empty' as SectionStatus,
        wordCount: 0,
      };
    });

    const createdSections = await tx.insert(researchPaperSections).values(sectionValues).returning();

    await tx.insert(researchPaperVersions).values({
      paperId: paper.id,
      userId,
      versionNumber: 1,
      title: paper.title,
      note: 'Initial draft created',
      wordCount: initialWordCount,
      snapshot: buildSnapshot(createdSections),
    });

    return getPaperDetailWithClient(tx, userId, paper.id);
  });
}

async function getPaperDetailWithClient(
  client: Pick<typeof db, 'select'>,
  userId: number,
  paperId: number
) {
  const [paper] = await client
    .select()
    .from(researchPapers)
    .where(and(eq(researchPapers.id, paperId), eq(researchPapers.userId, userId)))
    .limit(1);
  if (!paper) return null;

  const [sections, refRows, citations, versions] = await Promise.all([
    client
      .select()
      .from(researchPaperSections)
      .where(and(eq(researchPaperSections.paperId, paperId), eq(researchPaperSections.userId, userId)))
      .orderBy(asc(researchPaperSections.sectionOrder)),
    client
      .select()
      .from(researchPaperReferences)
      .where(and(eq(researchPaperReferences.paperId, paperId), eq(researchPaperReferences.userId, userId)))
      .orderBy(asc(researchPaperReferences.citationOrder), asc(researchPaperReferences.id)),
    client
      .select()
      .from(researchPaperCitations)
      .where(and(eq(researchPaperCitations.paperId, paperId), eq(researchPaperCitations.userId, userId)))
      .orderBy(asc(researchPaperCitations.createdAt)),
    client
      .select({
        id: researchPaperVersions.id,
        paperId: researchPaperVersions.paperId,
        versionNumber: researchPaperVersions.versionNumber,
        title: researchPaperVersions.title,
        note: researchPaperVersions.note,
        wordCount: researchPaperVersions.wordCount,
        createdAt: researchPaperVersions.createdAt,
      })
      .from(researchPaperVersions)
      .where(and(eq(researchPaperVersions.paperId, paperId), eq(researchPaperVersions.userId, userId)))
      .orderBy(desc(researchPaperVersions.versionNumber))
      .limit(30),
  ]);

  const annotatedAcademic = CitationEngineService.annotateDuplicatesAndCompleteness(
    refRows.map(toAcademicRef)
  );
  const metaById = new Map(annotatedAcademic.map((r) => [Number(r.id), r]));
  const style: PaperCitationStyle =
    paper.citationStyle === 'apa' ||
    paper.citationStyle === 'mla' ||
    paper.citationStyle === 'chicago' ||
    paper.citationStyle === 'ieee'
      ? paper.citationStyle
      : 'ieee';

  const citationCountByRef = new Map<number, number>();
  for (const c of citations) {
    citationCountByRef.set(c.referenceId, (citationCountByRef.get(c.referenceId) ?? 0) + 1);
  }

  const references = refRows.map((row, idx) => {
    const ann = metaById.get(row.id);
    const academic = ann ?? toAcademicRef(row);
    return {
      ...row,
      incompleteFields: ann?.incompleteFields ?? [],
      duplicateOfId: ann?.duplicateOfId ? Number(ann.duplicateOfId) : null,
      formattedCitation: CitationEngineService.formatReference(academic, style, idx + 1),
      citationCount: citationCountByRef.get(row.id) ?? 0,
    };
  });

  const formattedBibliography =
    annotatedAcademic.length > 0 ? CitationEngineService.formatBibliography(annotatedAcademic, style) : '';

  return {
    paper,
    sections,
    references,
    citations,
    versions,
    formattedBibliography,
  };
}

export async function getPaperDetail(userId: number, paperId: number) {
  return getPaperDetailWithClient(db, userId, paperId);
}

export async function updatePaperMeta(
  userId: number,
  paperId: number,
  patch: {
    title?: string;
    domain?: string;
    topic?: string;
    objectives?: string[];
    keywords?: string[];
    paperType?: PaperType;
    status?: PaperStatus;
    citationStyle?: PaperCitationStyle;
  }
) {
  const existing = await assertPaperOwnership(userId, paperId);
  if (!existing) return null;

  const updates: Partial<typeof researchPapers.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (patch.title !== undefined) updates.title = patch.title;
  if (patch.domain !== undefined) updates.domain = patch.domain;
  if (patch.topic !== undefined) updates.topic = patch.topic;
  if (patch.objectives !== undefined) updates.objectives = patch.objectives;
  if (patch.keywords !== undefined) updates.keywords = patch.keywords;
  if (patch.paperType !== undefined) updates.paperType = patch.paperType;
  if (patch.status !== undefined) updates.status = patch.status;
  if (patch.citationStyle !== undefined) updates.citationStyle = patch.citationStyle;

  await db
    .update(researchPapers)
    .set(updates)
    .where(and(eq(researchPapers.id, paperId), eq(researchPapers.userId, userId)));

  return getPaperDetail(userId, paperId);
}

export async function deletePaper(userId: number, paperId: number): Promise<boolean> {
  const deleted = await db
    .delete(researchPapers)
    .where(and(eq(researchPapers.id, paperId), eq(researchPapers.userId, userId)))
    .returning({ id: researchPapers.id });
  return deleted.length > 0;
}

export async function duplicatePaper(userId: number, paperId: number) {
  const detail = await getPaperDetail(userId, paperId);
  if (!detail) return null;

  return db.transaction(async (tx) => {
    const [copiedPaper] = await tx
      .insert(researchPapers)
      .values({
        userId,
        title: `${detail.paper.title} (Copy)`.slice(0, 260),
        domain: detail.paper.domain,
        topic: detail.paper.topic,
        objectives: detail.paper.objectives,
        keywords: detail.paper.keywords,
        paperType: detail.paper.paperType,
        status: 'draft',
        citationStyle: detail.paper.citationStyle,
        wordCount: detail.paper.wordCount,
        activeVersion: 1,
        saveKind: 'manual',
      })
      .returning();

    const copiedSections = await tx
      .insert(researchPaperSections)
      .values(
        detail.sections.map((s) => ({
          paperId: copiedPaper.id,
          userId,
          sectionKey: s.sectionKey,
          heading: s.heading,
          contentHtml: s.contentHtml,
          contentText: s.contentText,
          sectionOrder: s.sectionOrder,
          status: s.status,
          wordCount: s.wordCount,
        }))
      )
      .returning();

    const refIdMap = new Map<number, number>();
    for (const r of detail.references) {
      const [inserted] = await tx
        .insert(researchPaperReferences)
        .values({
          paperId: copiedPaper.id,
          userId,
          documentId: r.documentId,
          entryType: r.entryType,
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
          citedPageRef: r.citedPageRef,
          citationOrder: r.citationOrder,
          metadataVerified: r.metadataVerified,
        })
        .returning({ id: researchPaperReferences.id });
      refIdMap.set(r.id, inserted.id);
    }

    if (detail.citations.length > 0) {
      const mapped = detail.citations
        .map((c) => {
          const nextRefId = refIdMap.get(c.referenceId);
          if (!nextRefId) return null;
          return {
            paperId: copiedPaper.id,
            userId,
            referenceId: nextRefId,
            sectionKey: c.sectionKey,
            documentId: c.documentId,
            pageNumber: c.pageNumber,
            excerpt: c.excerpt,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
      if (mapped.length > 0) {
        await tx.insert(researchPaperCitations).values(mapped);
      }
    }

    await tx.insert(researchPaperVersions).values({
      paperId: copiedPaper.id,
      userId,
      versionNumber: 1,
      title: copiedPaper.title,
      note: `Duplicated from paper #${paperId}`,
      wordCount: copiedPaper.wordCount,
      snapshot: buildSnapshot(copiedSections),
    });

    return getPaperDetailWithClient(tx, userId, copiedPaper.id);
  });
}

export async function saveSection(
  userId: number,
  paperId: number,
  sectionKey: string,
  payload: {
    heading?: string;
    contentHtml: string;
    status?: SectionStatus;
    saveKind: 'manual' | 'autosave';
    createSnapshot?: boolean;
    snapshotNote?: string;
  }
) {
  const existingPaper = await assertPaperOwnership(userId, paperId);
  if (!existingPaper) return null;

  const cleanHtml = sanitizeRichHtml(payload.contentHtml);
  const plainText = htmlToPlainText(cleanHtml);
  const words = countWords(plainText);

  const [existingSec] = await db
    .select()
    .from(researchPaperSections)
    .where(
      and(
        eq(researchPaperSections.paperId, paperId),
        eq(researchPaperSections.userId, userId),
        eq(researchPaperSections.sectionKey, sectionKey)
      )
    )
    .limit(1);

  if (!existingSec) {
    throw new Error(`Section "${sectionKey}" does not exist on this paper.`);
  }

  const nextStatus: SectionStatus =
    payload.status ?? (words === 0 ? 'empty' : existingSec.status === 'completed' ? 'completed' : 'draft');
  const now = new Date();

  const [updatedSection] = await db
    .update(researchPaperSections)
    .set({
      heading: payload.heading ?? existingSec.heading,
      contentHtml: cleanHtml,
      contentText: plainText,
      status: nextStatus,
      wordCount: words,
      updatedAt: now,
    })
    .where(eq(researchPaperSections.id, existingSec.id))
    .returning();

  const allSections = await db
    .select()
    .from(researchPaperSections)
    .where(and(eq(researchPaperSections.paperId, paperId), eq(researchPaperSections.userId, userId)))
    .orderBy(asc(researchPaperSections.sectionOrder));

  const totalWordCount = computePaperWordCount(allSections);
  let nextVersion = existingPaper.activeVersion;

  if (payload.createSnapshot) {
    const [latest] = await db
      .select({ versionNumber: researchPaperVersions.versionNumber })
      .from(researchPaperVersions)
      .where(and(eq(researchPaperVersions.paperId, paperId), eq(researchPaperVersions.userId, userId)))
      .orderBy(desc(researchPaperVersions.versionNumber))
      .limit(1);
    nextVersion = (latest?.versionNumber ?? 0) + 1;
    await db.insert(researchPaperVersions).values({
      paperId,
      userId,
      versionNumber: nextVersion,
      title: existingPaper.title,
      note: payload.snapshotNote || `Saved ${updatedSection.heading}`,
      wordCount: totalWordCount,
      snapshot: buildSnapshot(allSections),
    });
  }

  const nextTitle =
    sectionKey === 'title' && plainText.length >= 2 ? plainText.slice(0, 260) : existingPaper.title;

  const [updatedPaper] = await db
    .update(researchPapers)
    .set({
      title: nextTitle,
      wordCount: totalWordCount,
      activeVersion: nextVersion,
      lastSavedAt: now,
      saveKind: payload.saveKind,
      updatedAt: now,
    })
    .where(and(eq(researchPapers.id, paperId), eq(researchPapers.userId, userId)))
    .returning();

  return {
    section: updatedSection,
    paper: updatedPaper,
  };
}

export async function bulkSavePaper(
  userId: number,
  paperId: number,
  payload: {
    title?: string;
    saveKind: 'manual' | 'autosave';
    createSnapshot?: boolean;
    snapshotNote?: string;
    sections: Array<{
      sectionKey: string;
      heading?: string;
      contentHtml: string;
      status?: SectionStatus;
    }>;
  }
) {
  const existingPaper = await assertPaperOwnership(userId, paperId);
  if (!existingPaper) return null;

  const now = new Date();
  await db.transaction(async (tx) => {
    const currentSections = await tx
      .select()
      .from(researchPaperSections)
      .where(and(eq(researchPaperSections.paperId, paperId), eq(researchPaperSections.userId, userId)));
    const byKey = new Map(currentSections.map((s) => [s.sectionKey, s]));

    for (const incoming of payload.sections) {
      const target = byKey.get(incoming.sectionKey);
      if (!target) continue;
      const cleanHtml = sanitizeRichHtml(incoming.contentHtml);
      const plainText = htmlToPlainText(cleanHtml);
      const words = countWords(plainText);
      const nextStatus: SectionStatus =
        incoming.status ?? (words === 0 ? 'empty' : target.status === 'completed' ? 'completed' : 'draft');

      await tx
        .update(researchPaperSections)
        .set({
          heading: incoming.heading ?? target.heading,
          contentHtml: cleanHtml,
          contentText: plainText,
          status: nextStatus,
          wordCount: words,
          updatedAt: now,
        })
        .where(eq(researchPaperSections.id, target.id));
    }

    const updatedSections = await tx
      .select()
      .from(researchPaperSections)
      .where(and(eq(researchPaperSections.paperId, paperId), eq(researchPaperSections.userId, userId)))
      .orderBy(asc(researchPaperSections.sectionOrder));

    const totalWords = computePaperWordCount(updatedSections);
    let nextVersion = existingPaper.activeVersion;

    if (payload.createSnapshot) {
      const [latest] = await tx
        .select({ versionNumber: researchPaperVersions.versionNumber })
        .from(researchPaperVersions)
        .where(and(eq(researchPaperVersions.paperId, paperId), eq(researchPaperVersions.userId, userId)))
        .orderBy(desc(researchPaperVersions.versionNumber))
        .limit(1);
      nextVersion = (latest?.versionNumber ?? 0) + 1;
      await tx.insert(researchPaperVersions).values({
        paperId,
        userId,
        versionNumber: nextVersion,
        title: payload.title ?? existingPaper.title,
        note: payload.snapshotNote || 'Manual snapshot',
        wordCount: totalWords,
        snapshot: buildSnapshot(updatedSections),
      });
    }

    await tx
      .update(researchPapers)
      .set({
        title: payload.title ?? existingPaper.title,
        wordCount: totalWords,
        activeVersion: nextVersion,
        lastSavedAt: now,
        saveKind: payload.saveKind,
        updatedAt: now,
      })
      .where(and(eq(researchPapers.id, paperId), eq(researchPapers.userId, userId)));
  });

  return getPaperDetail(userId, paperId);
}

export async function createVersionSnapshot(userId: number, paperId: number, note?: string) {
  const paper = await assertPaperOwnership(userId, paperId);
  if (!paper) return null;

  const sections = await db
    .select()
    .from(researchPaperSections)
    .where(and(eq(researchPaperSections.paperId, paperId), eq(researchPaperSections.userId, userId)))
    .orderBy(asc(researchPaperSections.sectionOrder));

  const [latest] = await db
    .select({ versionNumber: researchPaperVersions.versionNumber })
    .from(researchPaperVersions)
    .where(and(eq(researchPaperVersions.paperId, paperId), eq(researchPaperVersions.userId, userId)))
    .orderBy(desc(researchPaperVersions.versionNumber))
    .limit(1);

  const nextVersion = (latest?.versionNumber ?? 0) + 1;
  const totalWords = computePaperWordCount(sections);

  const [version] = await db
    .insert(researchPaperVersions)
    .values({
      paperId,
      userId,
      versionNumber: nextVersion,
      title: paper.title,
      note: note?.trim() || `Version ${nextVersion} snapshot`,
      wordCount: totalWords,
      snapshot: buildSnapshot(sections),
    })
    .returning({
      id: researchPaperVersions.id,
      paperId: researchPaperVersions.paperId,
      versionNumber: researchPaperVersions.versionNumber,
      title: researchPaperVersions.title,
      note: researchPaperVersions.note,
      wordCount: researchPaperVersions.wordCount,
      createdAt: researchPaperVersions.createdAt,
    });

  await db
    .update(researchPapers)
    .set({ activeVersion: nextVersion, lastSavedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(researchPapers.id, paperId), eq(researchPapers.userId, userId)));

  return version;
}

export async function restoreVersion(userId: number, paperId: number, versionId: number) {
  const paper = await assertPaperOwnership(userId, paperId);
  if (!paper) return null;

  const [version] = await db
    .select()
    .from(researchPaperVersions)
    .where(
      and(
        eq(researchPaperVersions.id, versionId),
        eq(researchPaperVersions.paperId, paperId),
        eq(researchPaperVersions.userId, userId)
      )
    )
    .limit(1);

  if (!version) return null;

  const snapshot = Array.isArray(version.snapshot) ? version.snapshot : [];
  if (snapshot.length === 0) return getPaperDetail(userId, paperId);

  const now = new Date();
  await db.transaction(async (tx) => {
    for (const item of snapshot) {
      const cleanHtml = sanitizeRichHtml(item.contentHtml);
      const plainText = htmlToPlainText(cleanHtml);
      const words = countWords(plainText);
      await tx
        .update(researchPaperSections)
        .set({
          heading: item.heading,
          contentHtml: cleanHtml,
          contentText: plainText,
          status: item.status,
          wordCount: words,
          updatedAt: now,
        })
        .where(
          and(
            eq(researchPaperSections.paperId, paperId),
            eq(researchPaperSections.userId, userId),
            eq(researchPaperSections.sectionKey, item.sectionKey)
          )
        );
    }

    const [latest] = await tx
      .select({ versionNumber: researchPaperVersions.versionNumber })
      .from(researchPaperVersions)
      .where(and(eq(researchPaperVersions.paperId, paperId), eq(researchPaperVersions.userId, userId)))
      .orderBy(desc(researchPaperVersions.versionNumber))
      .limit(1);
    const nextVersion = (latest?.versionNumber ?? 0) + 1;

    await tx.insert(researchPaperVersions).values({
      paperId,
      userId,
      versionNumber: nextVersion,
      title: version.title,
      note: `Restored from v${version.versionNumber}`,
      wordCount: version.wordCount,
      snapshot,
    });

    await tx
      .update(researchPapers)
      .set({
        title: version.title,
        wordCount: version.wordCount,
        activeVersion: nextVersion,
        lastSavedAt: now,
        saveKind: 'manual',
        updatedAt: now,
      })
      .where(and(eq(researchPapers.id, paperId), eq(researchPapers.userId, userId)));
  });

  return getPaperDetail(userId, paperId);
}

// =============================================================================
// REFERENCES, CITATIONS & RESEARCH LIBRARY INTEGRATION
// =============================================================================

export async function addReference(
  userId: number,
  paperId: number,
  input: {
    documentId?: number | null;
    entryType?: 'article' | 'inproceedings' | 'book' | 'techreport' | 'misc';
    title?: string;
    authors?: string[];
    year?: number | null;
    journal?: string;
    volume?: string;
    issue?: string;
    pages?: string;
    publisher?: string;
    doi?: string;
    url?: string;
    abstract?: string;
    citedPageRef?: string;
  }
) {
  const paper = await assertPaperOwnership(userId, paperId);
  if (!paper) return null;

  let docTitle = '';
  let docAuthors: string[] = [];
  let docYear: number | null = null;
  let docAbstract = '';
  let verifiedDocId: number | null = null;
  let metadataVerified = false;

  // When referencing a Research Library document, pull ONLY real DB fields — never invent metadata.
  if (input.documentId) {
    const { select: safeCols } = await getSafeDocumentSelectAsync();
    const rawDocs = await db
      .select(safeCols)
      .from(documents)
      .where(and(eq(documents.id, input.documentId), eq(documents.userId, userId)))
      .limit(1);
    const [doc] = normalizeDocumentRows(rawDocs);
    if (!doc) {
      throw new Error('Selected Research Library document was not found in your account.');
    }
    verifiedDocId = doc.id;
    docTitle = doc.title || doc.originalFilename || '';
    docAuthors = Array.isArray(doc.authors)
      ? doc.authors.map((a) => String(a).trim()).filter(Boolean)
      : [];
    docYear = typeof doc.publicationYear === 'number' && doc.publicationYear >= 1400 ? doc.publicationYear : null;
    docAbstract = doc.abstract ?? '';
    metadataVerified = Boolean(docTitle && docAuthors.length > 0 && docYear);
  }

  const finalTitle = (input.title?.trim() || docTitle).trim();
  if (!finalTitle) {
    throw new Error('Reference title is required.');
  }

  const finalAuthors =
    input.authors && input.authors.length > 0
      ? input.authors.map((a) => a.trim()).filter(Boolean)
      : docAuthors;

  const existingRefs = await db
    .select({ id: researchPaperReferences.id, citationOrder: researchPaperReferences.citationOrder })
    .from(researchPaperReferences)
    .where(and(eq(researchPaperReferences.paperId, paperId), eq(researchPaperReferences.userId, userId)));

  const nextOrder = existingRefs.reduce((max, r) => Math.max(max, r.citationOrder), 0) + 1;

  const [inserted] = await db
    .insert(researchPaperReferences)
    .values({
      paperId,
      userId,
      documentId: verifiedDocId,
      entryType: input.entryType ?? 'article',
      title: finalTitle,
      authors: finalAuthors,
      year: input.year !== undefined ? input.year : docYear,
      journal: input.journal?.trim() ?? '',
      volume: input.volume?.trim() ?? '',
      issue: input.issue?.trim() ?? '',
      pages: input.pages?.trim() ?? '',
      publisher: input.publisher?.trim() ?? '',
      doi: input.doi?.trim() ?? '',
      url: input.url?.trim() ?? '',
      abstract: input.abstract?.trim() || docAbstract,
      citedPageRef: input.citedPageRef?.trim() ?? '',
      citationOrder: nextOrder,
      metadataVerified,
    })
    .returning();

  const detail = await getPaperDetail(userId, paperId);
  const annotated = detail?.references.find((r) => r.id === inserted.id) ?? null;
  return { reference: annotated, detail };
}

export async function updateReference(
  userId: number,
  paperId: number,
  refId: number,
  patch: Partial<{
    entryType: 'article' | 'inproceedings' | 'book' | 'techreport' | 'misc';
    title: string;
    authors: string[];
    year: number | null;
    journal: string;
    volume: string;
    issue: string;
    pages: string;
    publisher: string;
    doi: string;
    url: string;
    abstract: string;
    citedPageRef: string;
  }>
) {
  const [existing] = await db
    .select()
    .from(researchPaperReferences)
    .where(
      and(
        eq(researchPaperReferences.id, refId),
        eq(researchPaperReferences.paperId, paperId),
        eq(researchPaperReferences.userId, userId)
      )
    )
    .limit(1);
  if (!existing) return null;

  await db
    .update(researchPaperReferences)
    .set({
      ...(patch.entryType !== undefined ? { entryType: patch.entryType } : {}),
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.authors !== undefined ? { authors: patch.authors } : {}),
      ...(patch.year !== undefined ? { year: patch.year } : {}),
      ...(patch.journal !== undefined ? { journal: patch.journal } : {}),
      ...(patch.volume !== undefined ? { volume: patch.volume } : {}),
      ...(patch.issue !== undefined ? { issue: patch.issue } : {}),
      ...(patch.pages !== undefined ? { pages: patch.pages } : {}),
      ...(patch.publisher !== undefined ? { publisher: patch.publisher } : {}),
      ...(patch.doi !== undefined ? { doi: patch.doi } : {}),
      ...(patch.url !== undefined ? { url: patch.url } : {}),
      ...(patch.abstract !== undefined ? { abstract: patch.abstract } : {}),
      ...(patch.citedPageRef !== undefined ? { citedPageRef: patch.citedPageRef } : {}),
      updatedAt: new Date(),
    })
    .where(eq(researchPaperReferences.id, refId));

  return getPaperDetail(userId, paperId);
}

export async function deleteReference(userId: number, paperId: number, refId: number): Promise<boolean> {
  const deleted = await db
    .delete(researchPaperReferences)
    .where(
      and(
        eq(researchPaperReferences.id, refId),
        eq(researchPaperReferences.paperId, paperId),
        eq(researchPaperReferences.userId, userId)
      )
    )
    .returning({ id: researchPaperReferences.id });
  return deleted.length > 0;
}

export async function syncReferencesSection(userId: number, paperId: number, styleOverride?: PaperCitationStyle) {
  const detail = await getPaperDetail(userId, paperId);
  if (!detail) return null;

  const style: PaperCitationStyle =
    styleOverride ??
    (detail.paper.citationStyle === 'apa' ||
    detail.paper.citationStyle === 'mla' ||
    detail.paper.citationStyle === 'chicago' ||
    detail.paper.citationStyle === 'ieee'
      ? detail.paper.citationStyle
      : 'ieee');

  if (styleOverride && styleOverride !== detail.paper.citationStyle) {
    await db
      .update(researchPapers)
      .set({ citationStyle: styleOverride, updatedAt: new Date() })
      .where(and(eq(researchPapers.id, paperId), eq(researchPapers.userId, userId)));
  }

  const academicRefs = detail.references.map(toAcademicRef);
  const { html, text } = formatBibliographyHtml(academicRefs, style);
  const now = new Date();

  await db
    .update(researchPaperSections)
    .set({
      contentHtml: html,
      contentText: text,
      wordCount: countWords(text),
      status: academicRefs.length > 0 ? 'draft' : 'empty',
      updatedAt: now,
    })
    .where(
      and(
        eq(researchPaperSections.paperId, paperId),
        eq(researchPaperSections.userId, userId),
        eq(researchPaperSections.sectionKey, 'references')
      )
    );

  return getPaperDetail(userId, paperId);
}

export async function addCitation(
  userId: number,
  paperId: number,
  input: {
    referenceId: number;
    sectionKey: string;
    documentId?: number | null;
    pageNumber?: number | null;
    excerpt?: string;
  }
) {
  const [ref] = await db
    .select()
    .from(researchPaperReferences)
    .where(
      and(
        eq(researchPaperReferences.id, input.referenceId),
        eq(researchPaperReferences.paperId, paperId),
        eq(researchPaperReferences.userId, userId)
      )
    )
    .limit(1);
  if (!ref) throw new Error('Referenced entry not found in this paper.');

  const allRefs = await db
    .select({ id: researchPaperReferences.id, citationOrder: researchPaperReferences.citationOrder })
    .from(researchPaperReferences)
    .where(and(eq(researchPaperReferences.paperId, paperId), eq(researchPaperReferences.userId, userId)))
    .orderBy(asc(researchPaperReferences.citationOrder), asc(researchPaperReferences.id));
  const refIndex = Math.max(1, allRefs.findIndex((r) => r.id === ref.id) + 1);

  const [paper] = await db
    .select({ citationStyle: researchPapers.citationStyle })
    .from(researchPapers)
    .where(and(eq(researchPapers.id, paperId), eq(researchPapers.userId, userId)))
    .limit(1);

  const [citation] = await db
    .insert(researchPaperCitations)
    .values({
      paperId,
      userId,
      referenceId: ref.id,
      sectionKey: input.sectionKey,
      documentId: input.documentId ?? ref.documentId ?? null,
      pageNumber: input.pageNumber ?? null,
      excerpt: input.excerpt?.trim() ?? '',
    })
    .returning();

  const style = paper?.citationStyle ?? 'ieee';
  const lastName = (() => {
    const first = ref.authors?.[0]?.trim() || '';
    if (!first) return ref.title.split(/\s+/).slice(0, 2).join(' ');
    if (first.includes(',')) return first.split(',')[0].trim();
    const parts = first.split(/\s+/);
    return parts[parts.length - 1];
  })();
  const yearLabel = ref.year ? String(ref.year) : 'n.d.';
  const pageSuffix = input.pageNumber ? `, p. ${input.pageNumber}` : '';

  const inlineMarker =
    style === 'ieee'
      ? `[${refIndex}${pageSuffix}]`
      : style === 'mla'
        ? `(${lastName}${input.pageNumber ? ` ${input.pageNumber}` : ''})`
        : style === 'chicago'
          ? `(${lastName} ${yearLabel}${pageSuffix})`
          : `(${lastName}, ${yearLabel}${pageSuffix})`;

  return { citation, inlineMarker, refIndex };
}

export async function deleteCitation(userId: number, paperId: number, citeId: number): Promise<boolean> {
  const deleted = await db
    .delete(researchPaperCitations)
    .where(
      and(
        eq(researchPaperCitations.id, citeId),
        eq(researchPaperCitations.paperId, paperId),
        eq(researchPaperCitations.userId, userId)
      )
    )
    .returning({ id: researchPaperCitations.id });
  return deleted.length > 0;
}

export async function searchLibraryPapers(userId: number, query: string) {
  const { select: safeCols } = await getSafeDocumentSelectAsync();
  const q = query.trim();
  const whereCond = q
    ? and(
        eq(documents.userId, userId),
        or(
          ilike(documents.title, `%${q}%`),
          ilike(documents.originalFilename, `%${q}%`),
          ilike(documents.abstract, `%${q}%`),
          sql`COALESCE(${documents.subfield}, '') ILIKE ${`%${q}%`}`
        )
      )
    : eq(documents.userId, userId);

  const rawRows = await db
    .select(safeCols)
    .from(documents)
    .where(whereCond)
    .orderBy(desc(documents.createdAt))
    .limit(40);

  const docs = normalizeDocumentRows(rawRows);
  if (docs.length === 0) return [];

  const docIds = docs.map((d) => d.id);
  const analyses = await db
    .select({
      documentId: analysisResults.documentId,
      abstract: analysisResults.abstract,
      results: analysisResults.results,
      objectives: analysisResults.objectives,
    })
    .from(analysisResults)
    .where(and(eq(analysisResults.userId, userId), inArray(analysisResults.documentId, docIds)));
  const analysisByDoc = new Map(analyses.map((a) => [a.documentId, a]));

  return docs.map((d) => {
    const an = analysisByDoc.get(d.id);
    const findings: string[] = [];
    if (an?.results?.trim()) findings.push(an.results.trim().slice(0, 220));
    if (Array.isArray(an?.objectives)) findings.push(...an.objectives.slice(0, 3));
    return {
      id: d.id,
      title: d.title || d.originalFilename,
      originalFilename: d.originalFilename,
      authors: Array.isArray(d.authors) ? d.authors : [],
      publicationYear: d.publicationYear ?? null,
      primaryDiscipline: d.primaryDiscipline || 'interdisciplinary',
      subfield: d.subfield || '',
      abstract: d.abstract || an?.abstract || '',
      pageCount: d.pageCount ?? 0,
      chunkCount: d.indexedChunkCount ?? 0,
      status: d.status,
      keyFindings: findings.slice(0, 5),
    };
  });
}

export async function retrieveLibraryPassages(
  userId: number,
  input: { query: string; documentIds?: number[]; topK?: number }
) {
  const result = await hybridRetrieve({
    userId,
    query: input.query,
    documentIds: input.documentIds,
    topK: input.topK ?? 6,
    includeParentContext: false,
  });

  if (result.chunks.length === 0) {
    return {
      found: false,
      message:
        'No supporting evidence passages were found in your Research Library for this query. Try uploading relevant papers or broadening your search terms.',
      passages: [],
      vectorBackend: result.vectorBackend,
      retrievalMs: result.retrievalMs,
    };
  }

  return {
    found: true,
    message: `Found ${result.chunks.length} passage(s) from your Research Library.`,
    passages: result.chunks.map((c) => ({
      chunkId: c.chunkId,
      documentId: c.documentId,
      title: c.title,
      authors: c.authors,
      publicationYear: c.publicationYear,
      pageNumber: c.pageNumber,
      pageEnd: c.pageEnd,
      sectionName: c.sectionName,
      score: Math.round(c.score * 100) / 100,
      rankMethod: c.rankMethod,
      excerpt: c.content.trim(),
    })),
    vectorBackend: result.vectorBackend,
    retrievalMs: result.retrievalMs,
  };
}

// =============================================================================
// GEMINI AI WRITING ASSISTANT (NON-DESTRUCTIVE SUGGESTIONS ONLY)
// =============================================================================

const ACTION_INSTRUCTIONS: Record<AiWritingAction, string> = {
  outline:
    'Generate a crisp, logical academic outline (headings and bullet points) for this section tailored to the paper title, objectives, and domain.',
  improve_language:
    'Polish grammar, clarity, academic precision, and sentence flow while strictly preserving the author’s meaning and any existing citation markers like [1] or (Author, Year).',
  rewrite:
    'Rewrite the provided passage in clear, concise, publication-quality academic prose without altering factual meaning or adding unverified claims.',
  simplify:
    'Simplify overly dense phrasing so an interdisciplinary academic reader can follow the argument effortlessly without losing technical rigor.',
  expand:
    'Expand the provided draft with deeper analytical framing, transition sentences, and structure — explicitly mark [VERIFY CITATION] wherever external evidence would be needed; NEVER invent citations, statistics, authors, DOIs, or years.',
  summarize_findings:
    'Synthesize the core points or findings from the provided text into a tight academic summary suitable for a results/abstract/conclusion passage.',
  suggest_improvements:
    'Provide concrete, actionable editing suggestions to strengthen clarity, rigor, argument flow, and academic tone. Do not invent facts.',
  identify_missing_arguments:
    'Identify missing logical links, unaddressed counterarguments, absent baselines/controls, or methodological details that should be addressed in this section.',
  check_consistency:
    'Compare this section against the paper title, objectives, and neighboring sections to flag terminology drift, objective mismatches, or contradictory phrasing.',
  suggest_research_questions:
    'Propose 4–6 sharp, testable, scope-appropriate research questions grounded in the paper topic, problem statement, and objectives.',
};

export async function runWritingAssistant(
  userId: number,
  paperId: number,
  input: {
    action: AiWritingAction;
    sectionKey: string;
    selectedText?: string;
    instructions?: string;
    includeLibraryContext?: boolean;
  }
) {
  const detail = await getPaperDetail(userId, paperId);
  if (!detail) return null;

  const activeSection = detail.sections.find((s) => s.sectionKey === input.sectionKey);
  if (!activeSection) {
    throw new Error(`Section "${input.sectionKey}" was not found.`);
  }

  const targetText = (input.selectedText?.trim() || activeSection.contentText.trim()).slice(0, 12_000);
  const otherSummary = detail.sections
    .filter((s) => s.sectionKey !== input.sectionKey && s.contentText.trim().length > 0 && s.sectionKey !== 'references')
    .slice(0, 8)
    .map((s) => `## ${s.heading}\n${s.contentText.slice(0, 500)}`)
    .join('\n\n');

  let libraryBlock = '';
  let usedPassages: Array<{ documentId: number; title: string; pageNumber: number; sectionName: string }> = [];
  if (input.includeLibraryContext) {
    const retrievalQuery = [detail.paper.topic || detail.paper.title, activeSection.heading, targetText.slice(0, 200)]
      .filter(Boolean)
      .join(' ');
    const rag = await hybridRetrieve({
      userId,
      query: retrievalQuery,
      topK: 4,
      includeParentContext: false,
    });
    if (rag.chunks.length > 0) {
      usedPassages = rag.chunks.map((c) => ({
        documentId: c.documentId,
        title: c.title,
        pageNumber: c.pageNumber,
        sectionName: c.sectionName,
      }));
      libraryBlock = rag.chunks
        .map(
          (c, i) =>
            `[Source ${i + 1}: "${c.title}", p. ${c.pageNumber}, ${c.sectionName}]\n${c.content.slice(0, 650)}`
        )
        .join('\n\n');
    }
  }

  const systemInstruction =
    'You are an academic writing assistant inside NAROKA MIND Research Paper Studio. ' +
    'Follow strict academic integrity: NEVER fabricate citations, authors, publication years, DOIs, statistics, datasets, or experimental results. ' +
    'Whenever empirical support is absent, write [CITATION NEEDED] or note it in warnings. ' +
    'Return ONLY valid JSON matching the requested schema.';

  const prompt = [
    `ACTION: ${input.action}`,
    `TASK: ${ACTION_INSTRUCTIONS[input.action]}`,
    `PAPER TITLE: ${detail.paper.title}`,
    `DOMAIN: ${detail.paper.domain}`,
    `PAPER TYPE: ${detail.paper.paperType.replace(/_/g, ' ')}`,
    detail.paper.topic ? `TOPIC: ${detail.paper.topic}` : '',
    detail.paper.objectives.length > 0
      ? `OBJECTIVES:\n${detail.paper.objectives.map((o, i) => `${i + 1}. ${o}`).join('\n')}`
      : '',
    `ACTIVE SECTION: ${activeSection.heading} (${activeSection.sectionKey})`,
    input.instructions?.trim() ? `USER INSTRUCTIONS: ${input.instructions.trim()}` : '',
    input.selectedText?.trim()
      ? `SELECTED PASSAGE TO PROCESS:\n${targetText}`
      : `CURRENT SECTION CONTENT:\n${targetText || '(Section is currently empty.)'}`,
    otherSummary ? `OTHER PAPER SECTIONS (FOR CONSISTENCY CONTEXT):\n${otherSummary}` : '',
    libraryBlock
      ? `VERIFIED RESEARCH LIBRARY EXCERPTS (cite ONLY if directly relevant; do not invent extra references):\n${libraryBlock}`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const schema = {
    type: 'object',
    properties: {
      suggestion: {
        type: 'string',
        description: 'Plain academic text or bulleted outline ready for user review and optional insertion.',
      },
      rationale: {
        type: 'string',
        description: 'Brief explanation of why these edits or suggestions help.',
      },
      warnings: {
        type: 'array',
        items: { type: 'string' },
        description: 'Honest caveats where claims need verified citations or empirical data.',
      },
    },
    required: ['suggestion', 'rationale', 'warnings'],
  };

  const result = await callJsonInteraction<{
    suggestion: string;
    rationale: string;
    warnings: string[];
  }>({
    prompt,
    systemInstruction,
    schema,
    thinkingLevel: 'low',
    task: 'normal_explanation',
  });

  const suggestionText = (result.suggestion ?? '').trim();
  return {
    action: input.action,
    sectionKey: input.sectionKey,
    appliedToSelection: Boolean(input.selectedText?.trim()),
    suggestion: suggestionText,
    suggestionHtml: sanitizeRichHtml(plainTextToSafeHtml(suggestionText)),
    rationale: (result.rationale ?? '').trim(),
    warnings: Array.isArray(result.warnings) ? result.warnings.map(String).slice(0, 8) : [],
    groundedSources: usedPassages,
    note: 'AI suggestion only — your draft was NOT modified. Review and choose Apply/Insert to update the editor.',
  };
}

// =============================================================================
// PAPER REVIEW ASSISTANT (SEPARATES VERIFIED FINDINGS FROM ADVISORY SUGGESTIONS)
// =============================================================================

function normalizeSentence(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
}

export async function runPaperReview(
  userId: number,
  paperId: number,
  opts?: { includeAi?: boolean }
): Promise<PaperReviewResult | null> {
  const detail = await getPaperDetail(userId, paperId);
  if (!detail) return null;

  const verifiedFindings: PaperReviewFinding[] = [];
  const writingSuggestions: PaperReviewSuggestion[] = [];

  const bodySections = detail.sections.filter((s) => s.sectionKey !== 'references');
  const completedSections = detail.sections.filter((s) => s.status === 'completed').length;
  const draftSections = detail.sections.filter((s) => s.status === 'draft').length;
  const emptySections = detail.sections.filter((s) => s.status === 'empty').length;

  // 1. Missing / empty sections
  for (const sec of detail.sections) {
    if (sec.sectionKey === 'references') {
      if (detail.references.length === 0 && sec.wordCount === 0) {
        verifiedFindings.push({
          id: `missing-${sec.sectionKey}`,
          category: 'missing_section',
          severity: 'high',
          sectionKey: sec.sectionKey,
          title: 'References section is empty',
          detail: 'No references are stored or formatted in this paper yet.',
        });
      }
      continue;
    }
    if (sec.wordCount === 0) {
      const high = ['abstract', 'introduction', 'methodology', 'results', 'conclusion'].includes(sec.sectionKey);
      verifiedFindings.push({
        id: `missing-${sec.sectionKey}`,
        category: 'missing_section',
        severity: high ? 'high' : 'medium',
        sectionKey: sec.sectionKey,
        title: `Missing content in ${sec.heading}`,
        detail: `The "${sec.heading}" section currently contains 0 words.`,
      });
    }
  }

  // 2. Repeated sentences across sections
  const seenSentences = new Map<string, { sectionKey: string; heading: string; raw: string }>();
  const reportedRepeats = new Set<string>();
  for (const sec of bodySections) {
    const sentences = sec.contentText
      .split(/(?<=[.!?])\s+|\n+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 45);
    for (const s of sentences) {
      const norm = normalizeSentence(s);
      if (norm.split(' ').length < 8) continue;
      const prev = seenSentences.get(norm);
      if (prev && !reportedRepeats.has(norm)) {
        reportedRepeats.add(norm);
        verifiedFindings.push({
          id: `repeat-${reportedRepeats.size}`,
          category: 'repeated_content',
          severity: 'medium',
          sectionKey: sec.sectionKey,
          title: 'Repeated sentence detected',
          detail: `A substantially identical sentence appears in "${prev.heading}" and "${sec.heading}": "${s.slice(0, 120)}${s.length > 120 ? '…' : ''}"`,
        });
      } else if (!prev) {
        seenSentences.set(norm, { sectionKey: sec.sectionKey, heading: sec.heading, raw: s });
      }
    }
  }

  // 3. Reference metadata completeness & duplicates
  let incompleteRefCount = 0;
  let duplicateRefCount = 0;
  const citedRefIds = new Set(detail.citations.map((c) => c.referenceId));
  for (const ref of detail.references) {
    if (ref.incompleteFields.length > 0) {
      incompleteRefCount += 1;
      verifiedFindings.push({
        id: `incomplete-ref-${ref.id}`,
        category: 'incomplete_metadata',
        severity: ref.incompleteFields.includes('authors') || ref.incompleteFields.includes('year') ? 'medium' : 'low',
        sectionKey: 'references',
        title: `Incomplete metadata: "${ref.title.slice(0, 60)}"`,
        detail: `Missing fields: ${ref.incompleteFields.join(', ')}. Verify against the original publication.`,
      });
    }
    if (ref.duplicateOfId) {
      duplicateRefCount += 1;
      verifiedFindings.push({
        id: `dup-ref-${ref.id}`,
        category: 'duplicate_reference',
        severity: 'medium',
        sectionKey: 'references',
        title: `Possible duplicate reference`,
        detail: `"${ref.title.slice(0, 70)}" matches an earlier entry (#${ref.duplicateOfId}).`,
      });
    }
    if (!citedRefIds.has(ref.id)) {
      verifiedFindings.push({
        id: `uncited-ref-${ref.id}`,
        category: 'uncited_reference',
        severity: 'low',
        sectionKey: 'references',
        title: 'Reference has no linked in-text citation',
        detail: `"${ref.title.slice(0, 70)}" is listed in your references but not yet cited in a section.`,
      });
    }
  }

  // 4. Citation coverage in literature review / introduction
  const litSec = detail.sections.find((s) => s.sectionKey === 'literature_review');
  const introSec = detail.sections.find((s) => s.sectionKey === 'introduction');
  for (const sec of [litSec, introSec]) {
    if (!sec || sec.wordCount < 40) continue;
    const inlineMatches = sec.contentText.match(/\[\d+(?:[^\]]*)\]|\([A-Z][A-Za-z-]+(?:\s+et\s+al\.)?,?\s+\d{4}/g);
    const linked = detail.citations.filter((c) => c.sectionKey === sec.sectionKey).length;
    if (!inlineMatches && linked === 0) {
      verifiedFindings.push({
        id: `nocite-${sec.sectionKey}`,
        category: 'citation_coverage',
        severity: 'medium',
        sectionKey: sec.sectionKey,
        title: `No citations detected in ${sec.heading}`,
        detail: `${sec.heading} contains ${sec.wordCount} words with no linked citation records or standard inline markers.`,
      });
    }
  }

  // 5. Objective alignment check
  const allBodyLower = bodySections.map((s) => s.contentText.toLowerCase()).join(' ');
  const objectives = Array.isArray(detail.paper.objectives) ? detail.paper.objectives : [];
  for (let i = 0; i < objectives.length; i++) {
    const obj = objectives[i];
    const terms = obj
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 5 && !['using', 'study', 'paper', 'model', 'based', 'across', 'their', 'about', 'which'].includes(t));
    if (terms.length === 0) continue;
    const matched = terms.filter((t) => allBodyLower.includes(t));
    if (matched.length === 0) {
      verifiedFindings.push({
        id: `obj-align-${i + 1}`,
        category: 'objective_alignment',
        severity: 'medium',
        sectionKey: 'research_objectives',
        title: `Objective #${i + 1} keywords not found in draft`,
        detail: `Key terms from "${obj.slice(0, 90)}" (${terms.slice(0, 4).join(', ')}) do not appear in your draft sections.`,
      });
    }
  }

  // 6. Methodology clarity cues (deterministic)
  const methodSec = detail.sections.find((s) => s.sectionKey === 'methodology');
  if (methodSec && methodSec.wordCount > 20) {
    const mt = methodSec.contentText.toLowerCase();
    const hasDataCue = /\b(dataset|sample|participants?|cohort|corpus|materials?|survey|benchmark|experiment|protocol)\b/.test(mt);
    const hasEvalCue = /\b(metric|evaluat|measure|accuracy|f1|p-value|statistical|analysis|validation|baseline|comparison)\b/.test(mt);
    if (!hasDataCue) {
      writingSuggestions.push({
        id: 'method-data-cue',
        sectionKey: 'methodology',
        title: 'Consider specifying dataset, sample, or materials',
        suggestion:
          'Add clear details about your data sources, sample size, selection criteria, or experimental materials so readers can assess reproducibility.',
        source: 'deterministic',
      });
    }
    if (!hasEvalCue) {
      writingSuggestions.push({
        id: 'method-eval-cue',
        sectionKey: 'methodology',
        title: 'Consider defining evaluation metrics or validation approach',
        suggestion:
          'Describe the statistical tests, benchmarks, or qualitative criteria used to evaluate your results.',
        source: 'deterministic',
      });
    }
  }

  // Deterministic structural completeness score
  const filledRatio = detail.sections.filter((s) => s.wordCount > 0).length / Math.max(1, detail.sections.length);
  const highIssues = verifiedFindings.filter((f) => f.severity === 'high').length;
  const medIssues = verifiedFindings.filter((f) => f.severity === 'medium').length;
  const readinessScore = Math.max(
    0,
    Math.min(100, Math.round(filledRatio * 80 + Math.min(20, detail.references.length * 4) - highIssues * 5 - medIssues * 2))
  );

  // 7. Optional Gemini advisory writing critique (never alters verifiedFindings)
  let aiSummary: string | null = null;
  if (opts?.includeAi !== false && detail.paper.wordCount >= 30) {
    try {
      const digest = bodySections
        .filter((s) => s.wordCount > 0)
        .slice(0, 10)
        .map((s) => `## ${s.heading} (${s.wordCount} words)\n${s.contentText.slice(0, 650)}`)
        .join('\n\n');

      const aiRes = await callJsonInteraction<{
        summary: string;
        suggestions: Array<{ sectionKey: string; title: string; suggestion: string }>;
      }>({
        systemInstruction:
          'You are an academic writing reviewer. Offer constructive, honest advisory suggestions about clarity, unsupported claims, argument flow, and section consistency. ' +
          'NEVER claim a paper is plagiarism-free or guaranteed acceptance. NEVER invent facts or citations.',
        prompt: [
          `TITLE: ${detail.paper.title}`,
          `DOMAIN: ${detail.paper.domain}`,
          objectives.length > 0 ? `OBJECTIVES: ${objectives.join(' | ')}` : '',
          `REFERENCE COUNT: ${detail.references.length}`,
          `DRAFT EXCERPTS:\n${digest}`,
        ]
          .filter(Boolean)
          .join('\n\n'),
        schema: {
          type: 'object',
          properties: {
            summary: { type: 'string' },
            suggestions: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  sectionKey: { type: 'string' },
                  title: { type: 'string' },
                  suggestion: { type: 'string' },
                },
                required: ['sectionKey', 'title', 'suggestion'],
              },
            },
          },
          required: ['summary', 'suggestions'],
        },
        thinkingLevel: 'low',
        task: 'normal_explanation',
      });

      aiSummary = (aiRes.summary ?? '').trim() || null;
      if (Array.isArray(aiRes.suggestions)) {
        aiRes.suggestions.slice(0, 6).forEach((s, idx) => {
          writingSuggestions.push({
            id: `ai-sug-${idx + 1}`,
            sectionKey: s.sectionKey || null,
            title: String(s.title || 'Editorial suggestion').slice(0, 140),
            suggestion: String(s.suggestion || '').slice(0, 600),
            source: 'ai',
          });
        });
      }
    } catch {
      aiSummary = null;
    }
  }

  return {
    paperId,
    reviewedAt: new Date().toISOString(),
    readinessScore,
    stats: {
      totalWords: detail.paper.wordCount,
      completedSections,
      draftSections,
      emptySections,
      referenceCount: detail.references.length,
      citationCount: detail.citations.length,
      incompleteReferenceCount: incompleteRefCount,
      duplicateReferenceCount: duplicateRefCount,
    },
    verifiedFindings,
    writingSuggestions,
    aiSummary,
    disclaimer:
      'Verified Findings reflect deterministic checks on your stored draft and reference metadata. Writing Suggestions are advisory only. This review does NOT certify plagiarism status, originality, or journal/conference acceptance.',
  };
}
