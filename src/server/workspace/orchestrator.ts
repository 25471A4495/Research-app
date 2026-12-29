import crypto from 'node:crypto';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  activityLogs,
  analysisResults,
  documents,
  evidenceVerificationClaims,
  researchCollections,
  savedInsights,
  understandxSessions,
  users,
} from '../../db/schema.ts';
import { callJsonInteraction } from '../gemini.ts';
import { getSafeDocumentSelectAsync, normalizeDocumentRow, normalizeDocumentRows } from '../dbCompat.ts';
import { hybridRetrieve } from '../rag/retriever.ts';
import { CitationEngineService } from './citationService.ts';
import { DocumentExportService } from './exportService.ts';
import type {
  AcademicReference,
  CitationStyle,
  DocumentLibraryMeta,
  ExportFormat,
  GlobalSearchHit,
  ProjectMilestone,
  ReadingStatus,
  ResearchNote,
  ResearchProject,
  WritingDocType,
  WritingDocument,
  WritingSection,
} from './types.ts';

const CAT_PROJECT = 'ws_project';
const CAT_LIB_META = 'ws_library_meta';
const CAT_NOTE = 'ws_note';
const CAT_REF = 'ws_reference';
const CAT_WRITING = 'ws_writing_doc';
const CAT_MILESTONE = 'ws_milestone';

const DEFAULT_SECTIONS: Record<WritingDocType, Array<{ heading: string }>> = {
  research_proposal: [
    { heading: 'Abstract' },
    { heading: 'Introduction & Problem Statement' },
    { heading: 'Objectives' },
    { heading: 'Literature Context' },
    { heading: 'Proposed Methodology' },
    { heading: 'Expected Outcomes & Timeline' },
  ],
  literature_review: [
    { heading: 'Introduction & Scope' },
    { heading: 'Thematic Synthesis of Findings' },
    { heading: 'Methodological Comparison' },
    { heading: 'Contradictions & Research Gaps' },
    { heading: 'Conclusion' },
  ],
  abstract: [{ heading: 'Abstract' }],
  introduction: [{ heading: 'Background' }, { heading: 'Problem Statement' }, { heading: 'Contributions' }],
  methodology: [{ heading: 'Study Design' }, { heading: 'Materials & Data' }, { heading: 'Analytical Procedure' }],
  results_discussion: [{ heading: 'Key Findings' }, { heading: 'Discussion & Interpretation' }, { heading: 'Limitations' }],
  conclusion: [{ heading: 'Summary of Findings' }, { heading: 'Future Work' }],
  research_report: [{ heading: 'Executive Summary' }, { heading: 'Background' }, { heading: 'Analysis' }, { heading: 'Recommendations' }],
  technical_documentation: [{ heading: 'Overview' }, { heading: 'Architecture' }, { heading: 'Implementation Details' }, { heading: 'Verification' }],
};

function countWords(sections: WritingSection[]): number {
  const joined = sections.map((s) => `${s.heading} ${s.content}`).join(' ');
  const tokens = joined.trim().split(/\s+/).filter(Boolean);
  return tokens.length;
}

function parseJson<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

// =============================================================================
// 1. RESEARCH PROJECTS & COLLABORATIVE RBAC
// =============================================================================

async function loadAllProjectRows() {
  return db
    .select({
      id: savedInsights.id,
      content: savedInsights.content,
    })
    .from(savedInsights)
    .where(eq(savedInsights.category, CAT_PROJECT))
    .orderBy(desc(savedInsights.createdAt));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getRoleForUser(project: ResearchProject, userId: number, userEmail: string): 'owner' | 'editor' | 'viewer' | null {
  if (!isPlainObject(project)) return null;
  if (project.ownerUserId === userId) return 'owner';
  const normalizedEmail = (typeof userEmail === 'string' ? userEmail : '').trim().toLowerCase();
  if (!Array.isArray(project.collaborators)) return null;
  const match = project.collaborators.find((c) => {
    if (!isPlainObject(c)) return false;
    if (c.status !== 'active') return false;
    if (c.role !== 'editor' && c.role !== 'viewer') return false;
    if (typeof c.userId === 'number' && c.userId === userId) return true;
    const collabEmail = typeof c.email === 'string' ? c.email.trim().toLowerCase() : '';
    return normalizedEmail.length > 0 && collabEmail.length > 0 && collabEmail === normalizedEmail;
  });
  return match ? match.role : null;
}

export async function listProjectsForUser(userId: number, userEmail: string): Promise<ResearchProject[]> {
  const [rows, milestones] = await Promise.all([
    loadAllProjectRows(),
    listMilestones(userId),
  ]);

  const safeEmail = typeof userEmail === 'string' ? userEmail : '';
  const out: ResearchProject[] = [];
  for (const row of rows) {
    if (typeof row.content !== 'string') continue;
    const p = parseJson<ResearchProject>(row.content);
    if (!isPlainObject(p)) continue;
    const role = getRoleForUser(p, userId, safeEmail);
    if (!role) continue;
    const pMiles = milestones.filter((m) => m.projectId === p.id);
    const done = pMiles.filter((m) => m.status === 'completed').length;
    const progressPercent = pMiles.length > 0 ? Math.round((done / pMiles.length) * 100) : 0;
    out.push({
      ...p,
      collaborators: Array.isArray(p.collaborators) ? p.collaborators : [],
      myRole: role,
      progressPercent,
    });
  }
  return out;
}

export async function getProjectAuthorized(projectId: string, userId: number, userEmail: string): Promise<{ project: ResearchProject; rowId: number; role: 'owner' | 'editor' | 'viewer' }> {
  const [row] = await db
    .select()
    .from(savedInsights)
    .where(and(eq(savedInsights.category, CAT_PROJECT), eq(savedInsights.sourceRef, projectId)))
    .limit(1);
  if (!row) throw new Error('Project not found.');
  const project = parseJson<ResearchProject>(row.content);
  if (!project) throw new Error('Project record is corrupted.');
  const role = getRoleForUser(project, userId, userEmail);
  if (!role) throw new Error('Access denied: you do not have permission to view this project.');
  return { project, rowId: row.id, role };
}

export async function createProject(params: {
  userId: number;
  userEmail: string;
  title: string;
  description?: string;
  objectives?: string[];
  domains?: string[];
  documentIds?: number[];
  deadline?: string | null;
}): Promise<ResearchProject> {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  // Only allow attaching documents owned by this user
  let validDocIds: number[] = [];
  if (params.documentIds && params.documentIds.length > 0) {
    const owned = await db
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.userId, params.userId), inArray(documents.id, params.documentIds)));
    validDocIds = owned.map((d) => d.id);
  }

  const project: ResearchProject = {
    id,
    ownerUserId: params.userId,
    title: params.title.trim(),
    description: params.description?.trim() ?? '',
    objectives: (params.objectives ?? []).map((o) => o.trim()).filter(Boolean).slice(0, 15),
    domains: (params.domains ?? []).map((d) => d.trim()).filter(Boolean).slice(0, 8),
    documentIds: validDocIds,
    status: 'active',
    deadline: params.deadline ?? null,
    collaborators: [],
    comments: [],
    activity: [{ id: crypto.randomUUID(), actorEmail: params.userEmail, action: 'Created project', createdAt: now }],
    createdAt: now,
    updatedAt: now,
    myRole: 'owner',
    progressPercent: 0,
  };

  await db.insert(savedInsights).values({
    userId: params.userId,
    documentId: null,
    title: `Project: ${project.title.slice(0, 120)}`,
    content: JSON.stringify(project),
    category: CAT_PROJECT,
    sourceRef: id,
  });

  await db
    .insert(activityLogs)
    .values({
      userId: params.userId,
      actionType: 'project_created',
      description: `Created research project "${project.title}"`,
    })
    .catch(() => {});

  return project;
}

export async function updateProject(params: {
  projectId: string;
  userId: number;
  userEmail: string;
  patch: Partial<Pick<ResearchProject, 'title' | 'description' | 'objectives' | 'domains' | 'documentIds' | 'status' | 'deadline'>>;
  actionNote?: string;
}): Promise<ResearchProject> {
  const { project, rowId, role } = await getProjectAuthorized(params.projectId, params.userId, params.userEmail);
  if (role === 'viewer') throw new Error('Access denied: viewer role cannot edit this project.');

  let nextDocIds = project.documentIds;
  if (params.patch.documentIds) {
    const owned = await db
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.userId, params.userId), inArray(documents.id, params.patch.documentIds)));
    const ownedSet = new Set(owned.map((d) => d.id));
    nextDocIds = [...new Set(params.patch.documentIds.filter((id) => ownedSet.has(id) || project.documentIds.includes(id)))];
  }

  const now = new Date().toISOString();
  const updated: ResearchProject = {
    ...project,
    title: params.patch.title?.trim() || project.title,
    description: params.patch.description !== undefined ? params.patch.description.trim() : project.description,
    objectives: params.patch.objectives ?? project.objectives,
    domains: params.patch.domains ?? project.domains,
    documentIds: nextDocIds,
    status: params.patch.status ?? project.status,
    deadline: params.patch.deadline !== undefined ? params.patch.deadline : project.deadline,
    activity: [
      { id: crypto.randomUUID(), actorEmail: params.userEmail, action: params.actionNote ?? 'Updated project details', createdAt: now },
      ...project.activity.slice(0, 49),
    ],
    updatedAt: now,
  };

  await db
    .update(savedInsights)
    .set({ title: `Project: ${updated.title.slice(0, 120)}`, content: JSON.stringify(updated) })
    .where(eq(savedInsights.id, rowId));

  return { ...updated, myRole: role };
}

export async function manageProjectCollaborator(params: {
  projectId: string;
  ownerUserId: number;
  ownerEmail: string;
  collaboratorEmail: string;
  role: 'viewer' | 'editor';
  revoke?: boolean;
}): Promise<ResearchProject> {
  const { project, rowId, role } = await getProjectAuthorized(params.projectId, params.ownerUserId, params.ownerEmail);
  if (role !== 'owner') throw new Error('Access denied: only the project owner can manage collaborator permissions.');

  const email = params.collaboratorEmail.trim().toLowerCase();
  const [targetUser] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
  const now = new Date().toISOString();

  const collaborators = project.collaborators.filter((c) => c.email.toLowerCase() !== email);
  collaborators.push({
    email,
    userId: targetUser?.id ?? null,
    role: params.role,
    status: params.revoke ? 'revoked' : 'active',
    invitedAt: now,
  });

  const updated: ResearchProject = {
    ...project,
    collaborators,
    activity: [
      {
        id: crypto.randomUUID(),
        actorEmail: params.ownerEmail,
        action: params.revoke ? `Revoked access for ${email}` : `Invited ${email} as ${params.role}`,
        createdAt: now,
      },
      ...project.activity.slice(0, 49),
    ],
    updatedAt: now,
  };

  await db.update(savedInsights).set({ content: JSON.stringify(updated) }).where(eq(savedInsights.id, rowId));
  return { ...updated, myRole: 'owner' };
}

export async function addProjectComment(params: {
  projectId: string;
  userId: number;
  userEmail: string;
  content: string;
}): Promise<ResearchProject> {
  const { project, rowId, role } = await getProjectAuthorized(params.projectId, params.userId, params.userEmail);
  const now = new Date().toISOString();
  const updated: ResearchProject = {
    ...project,
    comments: [
      ...project.comments,
      {
        id: crypto.randomUUID(),
        authorUserId: params.userId,
        authorEmail: params.userEmail,
        content: params.content.trim().slice(0, 2000),
        createdAt: now,
      },
    ].slice(-100),
    activity: [
      { id: crypto.randomUUID(), actorEmail: params.userEmail, action: 'Posted a comment', createdAt: now },
      ...project.activity.slice(0, 49),
    ],
    updatedAt: now,
  };
  await db.update(savedInsights).set({ content: JSON.stringify(updated) }).where(eq(savedInsights.id, rowId));
  return { ...updated, myRole: role };
}

// =============================================================================
// 2. SMART RESEARCH LIBRARY & MULTI-COLLECTION MEMBERSHIP
// =============================================================================

async function getLibraryMetaMap(userId: number): Promise<Map<number, DocumentLibraryMeta>> {
  const rows = await db
    .select()
    .from(savedInsights)
    .where(and(eq(savedInsights.userId, userId), eq(savedInsights.category, CAT_LIB_META)));
  const map = new Map<number, DocumentLibraryMeta>();
  for (const r of rows) {
    if (!r.documentId) continue;
    const m = parseJson<DocumentLibraryMeta>(r.content);
    if (m) map.set(r.documentId, m);
  }
  return map;
}

export async function querySmartLibrary(params: {
  userId: number;
  q?: string;
  discipline?: string;
  year?: number | null;
  documentType?: string;
  collectionId?: number | null;
  readingStatus?: ReadingStatus | 'all';
  favoritesOnly?: boolean;
  includeArchived?: boolean;
  sort?: 'date' | 'title' | 'relevance';
  page?: number;
  pageSize?: number;
}) {
  const { select: safeDocSelect } = await getSafeDocumentSelectAsync();
  const [rawDocs, metaMap, collections] = await Promise.all([
    db.select(safeDocSelect).from(documents).where(eq(documents.userId, params.userId)).orderBy(desc(documents.createdAt)),
    getLibraryMetaMap(params.userId),
    db.select().from(researchCollections).where(eq(researchCollections.userId, params.userId)).orderBy(desc(researchCollections.createdAt)),
  ]);
  const docs = normalizeDocumentRows(rawDocs);

  const hashCount = new Map<string, number>();
  const titleCount = new Map<string, number>();
  for (const d of docs) {
    hashCount.set(d.fileHash, (hashCount.get(d.fileHash) ?? 0) + 1);
    const tk = d.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    titleCount.set(tk, (titleCount.get(tk) ?? 0) + 1);
  }

  const q = (params.q ?? '').trim().toLowerCase();
  const enriched = docs.map((d) => {
    const meta = metaMap.get(d.id) ?? {
      documentId: d.id,
      doi: '',
      tags: [],
      isFavorite: false,
      readingStatus: 'unread' as ReadingStatus,
      isArchived: false,
      collectionIds: d.collectionId ? [d.collectionId] : [],
      updatedAt: (d.updatedAt ?? d.createdAt).toISOString(),
    };
    if (d.collectionId && !meta.collectionIds.includes(d.collectionId)) {
      meta.collectionIds = [...meta.collectionIds, d.collectionId];
    }
    const tk = d.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const isDuplicate = (hashCount.get(d.fileHash) ?? 0) > 1 || (tk.length > 6 && (titleCount.get(tk) ?? 0) > 1);
    let score = 0;
    if (q) {
      if (d.title.toLowerCase().includes(q)) score += 5;
      if ((d.authors ?? []).some((a) => a.toLowerCase().includes(q))) score += 3;
      if ((d.topics ?? []).some((t) => t.toLowerCase().includes(q))) score += 2;
      if (meta.doi.toLowerCase().includes(q)) score += 4;
      if (meta.tags.some((t) => t.toLowerCase().includes(q))) score += 2;
      if (d.primaryDiscipline.toLowerCase().includes(q)) score += 2;
      if ((d.abstract ?? '').toLowerCase().includes(q)) score += 1;
    }
    return {
      id: d.id,
      title: d.title,
      authors: d.authors ?? [],
      topics: d.topics ?? [],
      publicationYear: d.publicationYear,
      primaryDiscipline: d.primaryDiscipline,
      documentType: d.documentType,
      pageCount: d.pageCount,
      status: d.status,
      originalFilename: d.originalFilename,
      createdAt: d.createdAt.toISOString(),
      meta,
      isDuplicate,
      relevanceScore: score,
    };
  });

  const filtered = enriched.filter((item) => {
    if (!params.includeArchived && item.meta.isArchived) return false;
    if (params.favoritesOnly && !item.meta.isFavorite) return false;
    if (params.readingStatus && params.readingStatus !== 'all' && item.meta.readingStatus !== params.readingStatus) return false;
    if (params.discipline && params.discipline !== 'all' && item.primaryDiscipline !== params.discipline) return false;
    if (params.year && item.publicationYear !== params.year) return false;
    if (params.documentType && params.documentType !== 'all' && item.documentType !== params.documentType) return false;
    if (params.collectionId && !item.meta.collectionIds.includes(params.collectionId)) return false;
    if (q && item.relevanceScore === 0) return false;
    return true;
  });

  const sort = params.sort ?? (q ? 'relevance' : 'date');
  filtered.sort((a, b) => {
    if (sort === 'title') return a.title.localeCompare(b.title);
    if (sort === 'relevance') return b.relevanceScore - a.relevanceScore || b.createdAt.localeCompare(a.createdAt);
    return b.createdAt.localeCompare(a.createdAt);
  });

  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(50, Math.max(5, params.pageSize ?? 20));
  const start = (page - 1) * pageSize;

  return {
    items: filtered.slice(start, start + pageSize),
    total: filtered.length,
    page,
    pageSize,
    collections: collections.map((c) => ({
      id: c.id,
      name: c.name,
      description: c.description,
      paperCount: enriched.filter((d) => d.meta.collectionIds.includes(c.id)).length,
    })),
    readingStats: {
      total: docs.length,
      unread: enriched.filter((i) => i.meta.readingStatus === 'unread').length,
      reading: enriched.filter((i) => i.meta.readingStatus === 'reading').length,
      completed: enriched.filter((i) => i.meta.readingStatus === 'completed').length,
      favorites: enriched.filter((i) => i.meta.isFavorite).length,
      duplicates: enriched.filter((i) => i.isDuplicate).length,
    },
  };
}

export async function updateDocumentLibraryMeta(params: {
  userId: number;
  documentId: number;
  patch: Partial<Pick<DocumentLibraryMeta, 'doi' | 'tags' | 'isFavorite' | 'readingStatus' | 'isArchived' | 'collectionIds'>>;
}): Promise<DocumentLibraryMeta> {
  const [doc] = await db
    .select({ id: documents.id, collectionId: documents.collectionId })
    .from(documents)
    .where(and(eq(documents.id, params.documentId), eq(documents.userId, params.userId)))
    .limit(1);
  if (!doc) throw new Error('Document not found or access denied.');

  const map = await getLibraryMetaMap(params.userId);
  const existing = map.get(doc.id) ?? {
    documentId: doc.id,
    doi: '',
    tags: [],
    isFavorite: false,
    readingStatus: 'unread' as ReadingStatus,
    isArchived: false,
    collectionIds: doc.collectionId ? [doc.collectionId] : [],
    updatedAt: new Date().toISOString(),
  };

  let nextCollections = existing.collectionIds;
  if (params.patch.collectionIds) {
    const ownedCols = await db
      .select({ id: researchCollections.id })
      .from(researchCollections)
      .where(and(eq(researchCollections.userId, params.userId), inArray(researchCollections.id, params.patch.collectionIds)));
    nextCollections = ownedCols.map((c) => c.id);
  }

  const next: DocumentLibraryMeta = {
    ...existing,
    doi: params.patch.doi !== undefined ? params.patch.doi.trim() : existing.doi,
    tags: params.patch.tags !== undefined ? [...new Set(params.patch.tags.map((t) => t.trim()).filter(Boolean))].slice(0, 20) : existing.tags,
    isFavorite: params.patch.isFavorite ?? existing.isFavorite,
    readingStatus: params.patch.readingStatus ?? existing.readingStatus,
    isArchived: params.patch.isArchived ?? existing.isArchived,
    collectionIds: nextCollections,
    updatedAt: new Date().toISOString(),
  };

  await db
    .delete(savedInsights)
    .where(and(eq(savedInsights.userId, params.userId), eq(savedInsights.documentId, doc.id), eq(savedInsights.category, CAT_LIB_META)));

  await db.insert(savedInsights).values({
    userId: params.userId,
    documentId: doc.id,
    title: `Library Meta: doc ${doc.id}`,
    content: JSON.stringify(next),
    category: CAT_LIB_META,
    sourceRef: String(doc.id),
  });

  return next;
}

export async function createCollection(userId: number, name: string, description = '') {
  const [created] = await db
    .insert(researchCollections)
    .values({ userId, name: name.trim(), description: description.trim() })
    .returning();
  return created;
}

// =============================================================================
// 3. RESEARCH NOTES & PAGE ANNOTATIONS (WITH VERSION HISTORY)
// =============================================================================

export async function listNotes(userId: number, filters?: { documentId?: number; projectId?: string; q?: string }): Promise<ResearchNote[]> {
  const rows = await db
    .select()
    .from(savedInsights)
    .where(and(eq(savedInsights.userId, userId), eq(savedInsights.category, CAT_NOTE)))
    .orderBy(desc(savedInsights.createdAt));

  const q = (filters?.q ?? '').trim().toLowerCase();
  const out: ResearchNote[] = [];
  for (const r of rows) {
    const n = parseJson<ResearchNote>(r.content);
    if (!n) continue;
    if (filters?.documentId && n.documentId !== filters.documentId) continue;
    if (filters?.projectId && n.projectId !== filters.projectId) continue;
    if (q && !`${n.title} ${n.content} ${n.highlightText ?? ''}`.toLowerCase().includes(q)) continue;
    out.push(n);
  }
  return out;
}

export async function saveNote(params: {
  userId: number;
  noteId?: string;
  projectId?: string | null;
  documentId?: number | null;
  pageNumber?: number | null;
  highlightText?: string | null;
  title: string;
  content: string;
  noteType?: 'note' | 'annotation' | 'highlight';
}): Promise<ResearchNote> {
  let docTitle: string | null = null;
  if (params.documentId) {
    const [doc] = await db
      .select({ id: documents.id, title: documents.title })
      .from(documents)
      .where(and(eq(documents.id, params.documentId), eq(documents.userId, params.userId)))
      .limit(1);
    if (!doc) throw new Error('Attached document not found or access denied.');
    docTitle = doc.title;
  }

  const now = new Date().toISOString();
  if (params.noteId) {
    const [row] = await db
      .select()
      .from(savedInsights)
      .where(and(eq(savedInsights.userId, params.userId), eq(savedInsights.category, CAT_NOTE), eq(savedInsights.sourceRef, params.noteId)))
      .limit(1);
    if (!row) throw new Error('Note not found or access denied.');
    const prev = parseJson<ResearchNote>(row.content)!;
    const nextVersion = prev.version + 1;
    const updated: ResearchNote = {
      ...prev,
      title: params.title.trim(),
      content: params.content,
      projectId: params.projectId !== undefined ? params.projectId : prev.projectId,
      documentId: params.documentId !== undefined ? params.documentId : prev.documentId,
      documentTitle: docTitle ?? prev.documentTitle,
      pageNumber: params.pageNumber !== undefined ? params.pageNumber : prev.pageNumber,
      highlightText: params.highlightText !== undefined ? params.highlightText : prev.highlightText,
      noteType: params.noteType ?? prev.noteType,
      version: nextVersion,
      versionHistory: [
        { version: prev.version, title: prev.title, content: prev.content, savedAt: prev.updatedAt },
        ...prev.versionHistory.slice(0, 14),
      ],
      updatedAt: now,
    };
    await db
      .update(savedInsights)
      .set({ title: updated.title.slice(0, 140), content: JSON.stringify(updated), documentId: updated.documentId })
      .where(eq(savedInsights.id, row.id));
    return updated;
  }

  const id = crypto.randomUUID();
  const created: ResearchNote = {
    id,
    userId: params.userId,
    projectId: params.projectId ?? null,
    documentId: params.documentId ?? null,
    documentTitle: docTitle,
    pageNumber: params.pageNumber ?? null,
    highlightText: params.highlightText ?? null,
    title: params.title.trim(),
    content: params.content,
    noteType: params.noteType ?? (params.pageNumber ? 'annotation' : 'note'),
    version: 1,
    versionHistory: [],
    createdAt: now,
    updatedAt: now,
  };
  await db.insert(savedInsights).values({
    userId: params.userId,
    documentId: created.documentId,
    title: created.title.slice(0, 140),
    content: JSON.stringify(created),
    category: CAT_NOTE,
    sourceRef: id,
  });
  return created;
}

export async function deleteNote(userId: number, noteId: string) {
  await db
    .delete(savedInsights)
    .where(and(eq(savedInsights.userId, userId), eq(savedInsights.category, CAT_NOTE), eq(savedInsights.sourceRef, noteId)));
}

// =============================================================================
// 4. ACADEMIC REFERENCES & CITATIONS
// =============================================================================

export async function listReferences(userId: number): Promise<AcademicReference[]> {
  const rows = await db
    .select()
    .from(savedInsights)
    .where(and(eq(savedInsights.userId, userId), eq(savedInsights.category, CAT_REF)))
    .orderBy(desc(savedInsights.createdAt));

  const raw: AcademicReference[] = [];
  for (const r of rows) {
    const parsed = parseJson<AcademicReference>(r.content);
    if (parsed) raw.push(parsed);
  }
  return CitationEngineService.annotateDuplicatesAndCompleteness(raw);
}

export async function upsertReference(
  userId: number,
  input: Omit<AcademicReference, 'id' | 'userId' | 'incompleteFields' | 'duplicateOfId' | 'createdAt' | 'updatedAt'> & { id?: string }
): Promise<AcademicReference> {
  const now = new Date().toISOString();
  const id = input.id || CitationEngineService.newId();

  if (input.id) {
    await db
      .delete(savedInsights)
      .where(and(eq(savedInsights.userId, userId), eq(savedInsights.category, CAT_REF), eq(savedInsights.sourceRef, input.id)));
  }

  const ref: AcademicReference = {
    ...input,
    id,
    userId,
    incompleteFields: CitationEngineService.findIncompleteFields(input),
    duplicateOfId: null,
    createdAt: now,
    updatedAt: now,
  };

  await db.insert(savedInsights).values({
    userId,
    documentId: ref.documentId,
    title: ref.title.slice(0, 140),
    content: JSON.stringify(ref),
    category: CAT_REF,
    sourceRef: id,
  });

  return ref;
}

export async function deleteReference(userId: number, refId: string) {
  await db
    .delete(savedInsights)
    .where(and(eq(savedInsights.userId, userId), eq(savedInsights.category, CAT_REF), eq(savedInsights.sourceRef, refId)));
}

export async function extractReferenceFromDocument(userId: number, documentId: number): Promise<AcademicReference> {
  const { select: safeDocSelect } = await getSafeDocumentSelectAsync();
  const [rawDoc] = await db
    .select(safeDocSelect)
    .from(documents)
    .where(and(eq(documents.id, documentId), eq(documents.userId, userId)))
    .limit(1);
  const doc = rawDoc ? normalizeDocumentRow(rawDoc) : undefined;
  if (!doc) throw new Error('Document not found or access denied.');

  const doiMatch = `${doc.originalFilename} ${doc.abstract}`.match(/\b(10\.\d{4,9}\/[-._;()/:A-Z0-9]+)\b/i);
  return upsertReference(userId, {
    documentId: doc.id,
    entryType: 'article',
    title: doc.title,
    authors: doc.authors ?? [],
    year: doc.publicationYear ?? null,
    journal: '',
    volume: '',
    issue: '',
    pages: '',
    publisher: '',
    doi: doiMatch?.[1] ?? '',
    url: '',
    abstract: (doc.abstract ?? '').slice(0, 1500),
    metadataVerified: false, // explicitly unverified until researcher confirms
  });
}

// =============================================================================
// 5. SCIENTIFIC WRITING STUDIO (AUTOSAVE, VERSIONING, GROUNDED AI ASSIST)
// =============================================================================

export async function listWritingDocuments(userId: number, projectId?: string): Promise<WritingDocument[]> {
  const rows = await db
    .select()
    .from(savedInsights)
    .where(and(eq(savedInsights.userId, userId), eq(savedInsights.category, CAT_WRITING)))
    .orderBy(desc(savedInsights.createdAt));

  const out: WritingDocument[] = [];
  for (const r of rows) {
    const doc = parseJson<WritingDocument>(r.content);
    if (!doc) continue;
    if (projectId && doc.projectId !== projectId) continue;
    out.push(doc);
  }
  return out;
}

export async function getWritingDocument(userId: number, docId: string): Promise<WritingDocument | null> {
  const [row] = await db
    .select()
    .from(savedInsights)
    .where(and(eq(savedInsights.userId, userId), eq(savedInsights.category, CAT_WRITING), eq(savedInsights.sourceRef, docId)))
    .limit(1);
  return row ? parseJson<WritingDocument>(row.content) : null;
}

export async function createWritingDocument(params: {
  userId: number;
  title: string;
  docType: WritingDocType;
  projectId?: string | null;
  sourceDocumentIds?: number[];
  initialSections?: WritingSection[];
}): Promise<WritingDocument> {
  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  const sections: WritingSection[] =
    params.initialSections && params.initialSections.length > 0
      ? params.initialSections
      : DEFAULT_SECTIONS[params.docType].map((s, idx) => ({
          id: crypto.randomUUID(),
          heading: s.heading,
          content: '',
          order: idx,
          sourceDocIds: [],
        }));

  const doc: WritingDocument = {
    id,
    userId: params.userId,
    projectId: params.projectId ?? null,
    title: params.title.trim(),
    docType: params.docType,
    sections,
    referenceIds: [],
    sourceDocumentIds: params.sourceDocumentIds ?? [],
    version: 1,
    wordCount: countWords(sections),
    lastSavedAt: now,
    saveKind: 'manual',
    versions: [{ version: 1, title: params.title.trim(), sections, note: 'Initial draft created', wordCount: countWords(sections), savedAt: now }],
    createdAt: now,
    updatedAt: now,
  };

  await db.insert(savedInsights).values({
    userId: params.userId,
    documentId: null,
    title: `Draft: ${doc.title.slice(0, 120)}`,
    content: JSON.stringify(doc),
    category: CAT_WRITING,
    sourceRef: id,
  });

  return doc;
}

export async function saveWritingDocument(params: {
  userId: number;
  docId: string;
  title: string;
  sections: WritingSection[];
  referenceIds?: string[];
  sourceDocumentIds?: number[];
  saveKind: 'manual' | 'autosave';
  versionNote?: string;
}): Promise<WritingDocument> {
  const [row] = await db
    .select()
    .from(savedInsights)
    .where(and(eq(savedInsights.userId, params.userId), eq(savedInsights.category, CAT_WRITING), eq(savedInsights.sourceRef, params.docId)))
    .limit(1);
  if (!row) throw new Error('Writing document not found or access denied.');
  const prev = parseJson<WritingDocument>(row.content)!;

  const now = new Date().toISOString();
  const nextVersion = prev.version + 1;
  const wc = countWords(params.sections);

  // Store snapshot on every manual save, and periodically on autosave (every 3 saves or >=20 word delta)
  const shouldSnapshot =
    params.saveKind === 'manual' ||
    Math.abs(wc - prev.wordCount) >= 20 ||
    nextVersion % 3 === 0;

  const versions = shouldSnapshot
    ? [
        {
          version: nextVersion,
          title: params.title.trim(),
          sections: params.sections,
          note: params.versionNote || (params.saveKind === 'manual' ? 'Manual save' : 'Autosave checkpoint'),
          wordCount: wc,
          savedAt: now,
        },
        ...prev.versions.slice(0, 24),
      ]
    : prev.versions;

  const updated: WritingDocument = {
    ...prev,
    title: params.title.trim(),
    sections: params.sections,
    referenceIds: params.referenceIds ?? prev.referenceIds,
    sourceDocumentIds: params.sourceDocumentIds ?? prev.sourceDocumentIds,
    version: nextVersion,
    wordCount: wc,
    lastSavedAt: now,
    saveKind: params.saveKind,
    versions,
    updatedAt: now,
  };

  await db
    .update(savedInsights)
    .set({ title: `Draft: ${updated.title.slice(0, 120)}`, content: JSON.stringify(updated) })
    .where(eq(savedInsights.id, row.id));

  return updated;
}

export async function restoreWritingVersion(userId: number, docId: string, versionNumber: number): Promise<WritingDocument> {
  const existing = await getWritingDocument(userId, docId);
  if (!existing) throw new Error('Writing document not found or access denied.');
  const snap = existing.versions.find((v) => v.version === versionNumber);
  if (!snap) throw new Error('Requested version snapshot not found.');

  return saveWritingDocument({
    userId,
    docId,
    title: snap.title,
    sections: snap.sections,
    saveKind: 'manual',
    versionNote: `Restored from v${versionNumber}`,
  });
}

export async function assistWritingSection(params: {
  userId: number;
  mode: 'draft' | 'improve' | 'grammar' | 'academic_tone';
  sectionHeading: string;
  currentText: string;
  instruction?: string;
  sourceDocumentIds?: number[];
}) {
  let evidenceBlock = '';
  let citedSources: Array<{ documentId: number; title: string; pageNumber: number; excerpt: string }> = [];

  if (params.sourceDocumentIds && params.sourceDocumentIds.length > 0) {
    const rag = await hybridRetrieve({
      userId: params.userId,
      documentIds: params.sourceDocumentIds,
      query: `${params.sectionHeading} ${params.instruction ?? ''} ${params.currentText.slice(0, 300)}`,
      topK: 6,
      includeParentContext: true,
    }).catch(() => null);

    if (rag && rag.chunks.length > 0) {
      evidenceBlock = rag.chunks
        .map((c, idx) => `[DOC ${c.documentId} | "${c.title}" | p.${c.pageNumber}]\n${c.content.slice(0, 800)}`)
        .join('\n\n');
      citedSources = rag.chunks.map((c) => ({
        documentId: c.documentId,
        title: c.title,
        pageNumber: c.pageNumber,
        excerpt: c.content.slice(0, 200),
      }));
    }
  }

  const res = await callJsonInteraction<{ text: string; note?: string }>({
    task: 'normal_explanation',
    thinkingLevel: 'low',
    systemInstruction: `You are the NAROKA MIND Scientific Writing Assistant.
Mode: ${params.mode}.
STRICT RULES:
- For factual claims, rely ONLY on the provided [DOC ID] evidence passages.
- NEVER fabricate citations, authors, DOIs, journals, statistics, or publication years.
- When citing evidence, reference ONLY real [DOC ID, p.N] markers present in the prompt.
- Preserve scholarly precision and clearly distinguish synthesis from direct quotation.`,
    prompt: `SECTION: ${params.sectionHeading}\nINSTRUCTION: ${params.instruction || 'Enhance clarity and academic rigor.'}\nCURRENT TEXT:\n${params.currentText || '(Empty section)'}\n\nVERIFIED LIBRARY EVIDENCE:\n${evidenceBlock || '(No source documents attached — do not invent external citations.)'}`,
    schema: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        note: { type: 'string' },
      },
      required: ['text'],
    },
  });

  return { text: res.text, note: res.note ?? '', citedSources };
}

export async function buildLiteratureReviewDraft(params: {
  userId: number;
  documentIds: number[];
  title?: string;
  projectId?: string | null;
}) {
  const uniqueIds = [...new Set(params.documentIds)].slice(0, 8);
  if (uniqueIds.length < 2) throw new Error('Select at least 2 papers to build a literature review.');

  const [ownedDocs, analyses] = await Promise.all([
    db
      .select({
        id: documents.id,
        title: documents.title,
        originalFilename: documents.originalFilename,
        authors: documents.authors,
        publicationYear: documents.publicationYear,
        abstract: documents.abstract,
      })
      .from(documents)
      .where(and(eq(documents.userId, params.userId), inArray(documents.id, uniqueIds))),
    db
      .select()
      .from(analysisResults)
      .where(and(eq(analysisResults.userId, params.userId), inArray(analysisResults.documentId, uniqueIds))),
  ]);
  if (ownedDocs.length < 2) throw new Error('At least 2 selected papers must exist in your library.');

  const validDocIds = new Set(ownedDocs.map((d) => d.id));
  const sanitizeDocRefs = (text: string | undefined): string => {
    const raw = (text ?? '').trim();
    if (!raw) return 'Not explicitly reported in the selected source documents.';
    return raw.replace(/\[DOC\s+(\d+)\]/gi, (match, numStr) => {
      const id = Number(numStr);
      return validDocIds.has(id) ? match : '';
    }).replace(/[ \t]{2,}/g, ' ').trim();
  };

  const byDoc = new Map(analyses.map((a) => [a.documentId, a]));
  const papersSummary = ownedDocs
    .map((d) => {
      const a = byDoc.get(d.id);
      return `PAPER [DOC ${d.id}]: "${d.title}" (${d.publicationYear ?? 'Year not reported'})
Authors: ${d.authors.length ? d.authors.join(', ') : 'Not explicitly reported'}
Research Problem: ${a?.researchProblem?.slice(0, 400) ?? 'Not explicitly reported'}
Objectives: ${(a?.objectives ?? []).join('; ').slice(0, 350) || 'Not explicitly reported'}
Methodology: ${a?.methodology?.slice(0, 450) ?? 'Not explicitly reported'}
Models/Algorithms: ${(a?.algorithms ?? []).join(', ') || 'Not explicitly reported'}
Datasets: ${(a?.datasets ?? []).join(', ') || 'Not explicitly reported'}
Experimental Setup: ${a?.experimentalSetup?.slice(0, 350) ?? 'Not explicitly reported'}
Findings/Results: ${a?.results?.slice(0, 500) ?? (d.abstract ? d.abstract.slice(0, 450) : 'Not explicitly reported')}
Limitations: ${(a?.limitations ?? []).join('; ').slice(0, 350) || 'Not explicitly reported'}
Future Directions: ${(a?.futureDirections ?? []).join('; ').slice(0, 350) || 'Not explicitly reported'}`;
    })
    .join('\n\n---\n\n');

  const llm = await callJsonInteraction<{
    introduction?: string;
    researchBackground?: string;
    literatureThemes?: string;
    paperContributions?: string;
    methodologicalComparison?: string;
    commonFindings?: string;
    contradictions?: string;
    researchGaps?: string;
    conclusion?: string;
  }>({
    task: 'complex_reasoning',
    thinkingLevel: 'low',
    systemInstruction: `You are the NAROKA MIND Literature Review Builder.
Synthesize the provided papers into a traceable, peer-review-grade structured literature review draft.
Produce ALL 9 narrative parts strictly grounded in the input papers:
- introduction: Scope, motivation, and overview of the included studies.
- researchBackground: Foundational context, problem framing, and key concepts established in the papers.
- literatureThemes: Thematic clusters emerging across the papers.
- paperContributions: Distinct paper-by-paper summary of core contributions (referencing every [DOC ID]).
- methodologicalComparison: Comparison of methods, datasets, models, and experimental setups.
- commonFindings: Consistent conclusions corroborated across studies.
- contradictions: Divergences, tensions, or differing results (explicitly state if no direct contradictions appear).
- researchGaps: Open limitations and unanswered questions grounded in the papers.
- conclusion: Concise synthesis of the state of knowledge and actionable future directions.
RULES: Cite ONLY real [DOC ID] markers present in the input. Never fabricate authors, titles, publication years, metrics, or findings. If a field says "Not explicitly reported", clearly acknowledge that the information is unavailable.`,
    prompt: papersSummary,
    schema: {
      type: 'object',
      properties: {
        introduction: { type: 'string' },
        researchBackground: { type: 'string' },
        literatureThemes: { type: 'string' },
        paperContributions: { type: 'string' },
        methodologicalComparison: { type: 'string' },
        commonFindings: { type: 'string' },
        contradictions: { type: 'string' },
        researchGaps: { type: 'string' },
        conclusion: { type: 'string' },
      },
      required: [
        'introduction',
        'researchBackground',
        'literatureThemes',
        'paperContributions',
        'methodologicalComparison',
        'commonFindings',
        'contradictions',
        'researchGaps',
        'conclusion',
      ],
    },
  });

  // Auto-extract traceable references directly from real user-owned documents
  const refIds: string[] = [];
  const formattedRefs: string[] = [];
  for (const d of ownedDocs) {
    const r = await extractReferenceFromDocument(params.userId, d.id);
    refIds.push(r.id);
    const authorLabel = d.authors.length ? d.authors.join(', ') : 'Author(s) not listed';
    const yearLabel = d.publicationYear ?? 'n.d.';
    formattedRefs.push(`- [DOC ${d.id}] ${authorLabel} (${yearLabel}). *${d.title}*. (${d.originalFilename})`);
  }

  const allDocIds = ownedDocs.map((d) => d.id);
  const conclusionAndRefs = [
    sanitizeDocRefs(llm.conclusion),
    '',
    '### Traceable References',
    ...formattedRefs,
  ].join('\n');

  const sections: WritingSection[] = [
    { id: crypto.randomUUID(), heading: '1. Introduction', content: sanitizeDocRefs(llm.introduction), order: 0, sourceDocIds: allDocIds },
    { id: crypto.randomUUID(), heading: '2. Research Background', content: sanitizeDocRefs(llm.researchBackground), order: 1, sourceDocIds: allDocIds },
    { id: crypto.randomUUID(), heading: '3. Literature Themes', content: sanitizeDocRefs(llm.literatureThemes), order: 2, sourceDocIds: allDocIds },
    { id: crypto.randomUUID(), heading: '4. Paper-wise Contributions', content: sanitizeDocRefs(llm.paperContributions), order: 3, sourceDocIds: allDocIds },
    { id: crypto.randomUUID(), heading: '5. Methodological Comparison', content: sanitizeDocRefs(llm.methodologicalComparison), order: 4, sourceDocIds: allDocIds },
    { id: crypto.randomUUID(), heading: '6. Common Findings', content: sanitizeDocRefs(llm.commonFindings), order: 5, sourceDocIds: allDocIds },
    { id: crypto.randomUUID(), heading: '7. Contradictions', content: sanitizeDocRefs(llm.contradictions), order: 6, sourceDocIds: allDocIds },
    { id: crypto.randomUUID(), heading: '8. Research Gaps', content: sanitizeDocRefs(llm.researchGaps), order: 7, sourceDocIds: allDocIds },
    { id: crypto.randomUUID(), heading: '9. Conclusion and References', content: conclusionAndRefs, order: 8, sourceDocIds: allDocIds },
  ];

  const created = await createWritingDocument({
    userId: params.userId,
    title: params.title?.trim() || `Literature Review (${ownedDocs.length} Papers)`,
    docType: 'literature_review',
    projectId: params.projectId ?? null,
    sourceDocumentIds: allDocIds,
    initialSections: sections,
  });

  return saveWritingDocument({
    userId: params.userId,
    docId: created.id,
    title: created.title,
    sections,
    referenceIds: refIds,
    sourceDocumentIds: allDocIds,
    saveKind: 'manual',
    versionNote: 'Generated 9-section grounded literature review draft',
  });
}

export async function exportWritingDocForUser(params: {
  userId: number;
  docId: string;
  format: ExportFormat;
  citationStyle?: CitationStyle;
}) {
  const doc = await getWritingDocument(params.userId, params.docId);
  if (!doc) throw new Error('Writing document not found or access denied.');
  const allRefs = await listReferences(params.userId);
  const refs = doc.referenceIds.length > 0 ? allRefs.filter((r) => doc.referenceIds.includes(r.id)) : allRefs;
  const exported = DocumentExportService.exportWritingDocument({
    doc,
    references: refs,
    format: params.format,
    citationStyle: params.citationStyle,
  });
  const validation = DocumentExportService.validateExport(params.format, exported.buffer);
  if (!validation.valid) {
    throw new Error(`Export validation failed: ${validation.reason}`);
  }
  return { ...exported, validation };
}

// =============================================================================
// 6. MILESTONES, TASKS & GLOBAL SEARCH
// =============================================================================

export async function listMilestones(userId: number, projectId?: string): Promise<ProjectMilestone[]> {
  const rows = await db
    .select()
    .from(savedInsights)
    .where(and(eq(savedInsights.userId, userId), eq(savedInsights.category, CAT_MILESTONE)))
    .orderBy(desc(savedInsights.createdAt));

  const out: ProjectMilestone[] = [];
  for (const r of rows) {
    if (typeof r.content !== 'string') continue;
    const m = parseJson<ProjectMilestone>(r.content);
    if (!isPlainObject(m)) continue;
    if (projectId && m.projectId !== projectId) continue;
    out.push(m);
  }
  return out;
}

export async function saveMilestone(params: {
  userId: number;
  id?: string;
  projectId: string;
  title: string;
  description?: string;
  dueDate?: string | null;
  status?: 'pending' | 'in_progress' | 'completed';
  kind?: 'milestone' | 'task';
}): Promise<ProjectMilestone> {
  const now = new Date().toISOString();
  const id = params.id || crypto.randomUUID();
  if (params.id) {
    await db
      .delete(savedInsights)
      .where(and(eq(savedInsights.userId, params.userId), eq(savedInsights.category, CAT_MILESTONE), eq(savedInsights.sourceRef, params.id)));
  }
  const ms: ProjectMilestone = {
    id,
    userId: params.userId,
    projectId: params.projectId,
    title: params.title.trim(),
    description: params.description?.trim() ?? '',
    dueDate: params.dueDate ?? null,
    status: params.status ?? 'pending',
    kind: params.kind ?? 'milestone',
    createdAt: now,
    updatedAt: now,
  };
  await db.insert(savedInsights).values({
    userId: params.userId,
    documentId: null,
    title: `Milestone: ${ms.title.slice(0, 120)}`,
    content: JSON.stringify(ms),
    category: CAT_MILESTONE,
    sourceRef: id,
  });
  return ms;
}

export async function globalResearchSearch(params: {
  userId: number;
  userEmail: string;
  q: string;
  kinds?: Array<GlobalSearchHit['kind']>;
  page?: number;
  pageSize?: number;
}) {
  const q = params.q.trim().toLowerCase();
  if (!q) return { hits: [], total: 0, page: 1, pageSize: 20 };

  const [lib, projects, notes, refs, drafts, claimRows, learnRows, uxSessions] = await Promise.all([
    querySmartLibrary({ userId: params.userId, q, includeArchived: true, pageSize: 30 }),
    listProjectsForUser(params.userId, params.userEmail),
    listNotes(params.userId, { q }),
    listReferences(params.userId),
    listWritingDocuments(params.userId),
    db
      .select({
        id: evidenceVerificationClaims.id,
        documentId: evidenceVerificationClaims.documentId,
        claimStatement: evidenceVerificationClaims.claimStatement,
        status: evidenceVerificationClaims.status,
        claimCategory: evidenceVerificationClaims.claimCategory,
        createdAt: evidenceVerificationClaims.createdAt,
      })
      .from(evidenceVerificationClaims)
      .where(eq(evidenceVerificationClaims.userId, params.userId))
      .orderBy(desc(evidenceVerificationClaims.createdAt))
      .limit(100),
    db
      .select({
        id: savedInsights.id,
        sourceRef: savedInsights.sourceRef,
        category: savedInsights.category,
        title: savedInsights.title,
        content: savedInsights.content,
        documentId: savedInsights.documentId,
        createdAt: savedInsights.createdAt,
      })
      .from(savedInsights)
      .where(
        and(
          eq(savedInsights.userId, params.userId),
          inArray(savedInsights.category, ['learn_simplification', 'learn_session'])
        )
      )
      .orderBy(desc(savedInsights.createdAt))
      .limit(80),
    db
      .select({
        id: understandxSessions.id,
        documentId: understandxSessions.documentId,
        title: understandxSessions.title,
        language: understandxSessions.language,
        level: understandxSessions.level,
        updatedAt: understandxSessions.updatedAt,
      })
      .from(understandxSessions)
      .where(eq(understandxSessions.userId, params.userId))
      .orderBy(desc(understandxSessions.updatedAt))
      .limit(50),
  ]);

  const hits: GlobalSearchHit[] = [];

  for (const p of lib.items) {
    hits.push({
      kind: 'paper',
      id: String(p.id),
      title: p.title,
      snippet: `${p.primaryDiscipline.replace(/_/g, ' ')} · ${p.authors.slice(0, 3).join(', ') || 'Authors not reported'}`,
      score: p.relevanceScore + 1,
      documentId: p.id,
      updatedAt: p.createdAt,
    });
  }
  for (const c of lib.collections) {
    if (`${c.name} ${c.description}`.toLowerCase().includes(q)) {
      hits.push({ kind: 'collection', id: String(c.id), title: c.name, snippet: c.description || `${c.paperCount} papers`, score: 3, updatedAt: new Date().toISOString() });
    }
  }
  for (const pr of projects) {
    if (`${pr.title} ${pr.description} ${pr.domains.join(' ')}`.toLowerCase().includes(q)) {
      hits.push({ kind: 'project', id: pr.id, title: pr.title, snippet: pr.description.slice(0, 140), score: 4, updatedAt: pr.updatedAt });
    }
  }
  for (const n of notes) {
    hits.push({
      kind: n.noteType === 'annotation' || n.noteType === 'highlight' ? 'annotation' : 'note',
      id: n.id,
      title: n.title,
      snippet: (n.highlightText || n.content).slice(0, 150),
      score: 3,
      documentId: n.documentId,
      pageNumber: n.pageNumber,
      updatedAt: n.updatedAt,
    });
  }
  for (const r of refs) {
    if (`${r.title} ${r.authors.join(' ')} ${r.doi} ${r.journal}`.toLowerCase().includes(q)) {
      hits.push({ kind: 'reference', id: r.id, title: r.title, snippet: CitationEngineService.formatReference(r, 'apa').slice(0, 160), score: 3, documentId: r.documentId, updatedAt: r.updatedAt });
    }
  }
  for (const w of drafts) {
    const body = w.sections.map((s) => `${s.heading} ${s.content}`).join(' ');
    if (`${w.title} ${body}`.toLowerCase().includes(q)) {
      hits.push({ kind: 'writing', id: w.id, title: w.title, snippet: `${w.docType.replace(/_/g, ' ')} · ${w.wordCount} words · v${w.version}`, score: 4, updatedAt: w.updatedAt });
    }
  }
  for (const cl of claimRows) {
    if (`${cl.claimStatement} ${cl.claimCategory} ${cl.status}`.toLowerCase().includes(q)) {
      hits.push({
        kind: 'claim',
        id: String(cl.id),
        title: `${cl.claimCategory.replace(/_/g, ' ')} (${cl.status.replace(/_/g, ' ')})`,
        snippet: cl.claimStatement.slice(0, 160),
        score: 3,
        documentId: cl.documentId,
        updatedAt: cl.createdAt.toISOString(),
      });
    }
  }
  for (const lr of learnRows) {
    if (`${lr.title} ${lr.content}`.toLowerCase().includes(q)) {
      const isConcept = lr.category === 'learn_simplification';
      const parsed = parseJson<{ concept?: string; simpleExplanation?: string; title?: string; topic?: string }>(lr.content);
      hits.push({
        kind: isConcept ? 'concept' : 'learning',
        id: lr.sourceRef || String(lr.id),
        title: isConcept ? (parsed?.concept || lr.title) : (parsed?.title || lr.title),
        snippet: isConcept
          ? (parsed?.simpleExplanation ?? '').slice(0, 150)
          : (parsed?.topic || 'Adaptive learning session').slice(0, 150),
        score: 3,
        documentId: lr.documentId,
        updatedAt: lr.createdAt.toISOString(),
      });
    }
  }
  for (const ux of uxSessions) {
    if (`${ux.title} ${ux.language} ${ux.level}`.toLowerCase().includes(q)) {
      hits.push({
        kind: 'learning',
        id: `ux-${ux.id}`,
        title: ux.title,
        snippet: `Multilingual session · ${ux.language.toUpperCase()} · ${ux.level}`,
        score: 2,
        documentId: ux.documentId,
        updatedAt: ux.updatedAt.toISOString(),
      });
    }
  }

  const allowed = params.kinds && params.kinds.length > 0 ? new Set(params.kinds) : null;
  const filtered = hits.filter((h) => !allowed || allowed.has(h.kind)).sort((a, b) => b.score - a.score);
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(50, Math.max(5, params.pageSize ?? 20));
  return { hits: filtered.slice((page - 1) * pageSize, page * pageSize), total: filtered.length, page, pageSize };
}
