import { Router, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, type AuthRequest } from '../../middleware/auth.ts';
import { formatGeminiError } from '../gemini.ts';
import { dashboardCache } from '../perf/cache.ts';
import { CitationEngineService } from './citationService.ts';
import {
  addProjectComment,
  assistWritingSection,
  buildLiteratureReviewDraft,
  createCollection,
  createProject,
  createWritingDocument,
  deleteNote,
  deleteReference,
  exportWritingDocForUser,
  extractReferenceFromDocument,
  getWritingDocument,
  globalResearchSearch,
  listMilestones,
  listNotes,
  listProjectsForUser,
  listReferences,
  listWritingDocuments,
  manageProjectCollaborator,
  querySmartLibrary,
  restoreWritingVersion,
  saveMilestone,
  saveNote,
  saveWritingDocument,
  updateDocumentLibraryMeta,
  updateProject,
  upsertReference,
} from './orchestrator.ts';
import {
  AcademicReferenceSchema,
  CITATION_STYLES,
  EXPORT_FORMATS,
  GLOBAL_SEARCH_KINDS,
  ReadingStatusSchema,
  WRITING_DOC_TYPES,
  WritingSectionSchema,
  type CitationStyle,
  type ExportFormat,
  type GlobalSearchKind,
} from './types.ts';

export const workspaceRouter = Router();
workspaceRouter.use(requireAuth);

function requireUser(req: AuthRequest, res: Response): { id: number; email: string } | null {
  if (!req.dbUser) {
    res.status(401).json({ error: 'Authentication required.' });
    return null;
  }
  return { id: req.dbUser.id, email: req.dbUser.email };
}

// =============================================================================
// PROJECTS & COLLABORATION
// =============================================================================

workspaceRouter.get('/projects', async (req: AuthRequest, res: Response) => {
  const user = requireUser(req, res);
  if (!user) return;
  try {
    res.json({ projects: await listProjectsForUser(user.id, user.email) });
  } catch (err) {
    console.error('[ws] GET /projects failed:', err);
    res.status(500).json({ error: 'Failed to load research projects.' });
  }
});

workspaceRouter.post('/projects', async (req: AuthRequest, res: Response) => {
  const user = requireUser(req, res);
  if (!user) return;
  const schema = z.object({
    title: z.string().min(2).max(160),
    description: z.string().max(1500).optional(),
    objectives: z.array(z.string().max(240)).optional(),
    domains: z.array(z.string().max(80)).optional(),
    documentIds: z.array(z.number().int().positive()).optional(),
    deadline: z.string().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid project payload.' });
    return;
  }
  try {
    const project = await createProject({ userId: user.id, userEmail: user.email, ...parsed.data });
    dashboardCache.invalidateUser(user.id);
    res.status(201).json({ project });
  } catch (err) {
    console.error('[ws] POST /projects failed:', err);
    res.status(500).json({ error: 'Failed to create project.' });
  }
});

workspaceRouter.put('/projects/:projectId', async (req: AuthRequest, res: Response) => {
  const user = requireUser(req, res);
  if (!user) return;
  const projectId = String(req.params.projectId);
  const schema = z.object({
    title: z.string().trim().min(2).max(160).optional(),
    description: z.string().max(1500).optional(),
    objectives: z.array(z.string().max(240)).max(20).optional(),
    domains: z.array(z.string().max(80)).max(10).optional(),
    documentIds: z.array(z.number().int().positive()).max(100).optional(),
    status: z.enum(['active', 'archived']).optional(),
    deadline: z.string().max(64).nullable().optional(),
    actionNote: z.string().max(200).optional(),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid project update payload.' });
    return;
  }
  const { actionNote, ...patch } = parsed.data;
  try {
    const project = await updateProject({
      projectId,
      userId: user.id,
      userEmail: user.email,
      patch,
      actionNote,
    });
    dashboardCache.invalidateUser(user.id);
    res.json({ project });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to update project.';
    res.status(msg.includes('Access denied') ? 403 : msg.includes('not found') ? 404 : 500).json({ error: msg });
  }
});

workspaceRouter.post('/projects/:projectId/collaborators', async (req: AuthRequest, res: Response) => {
  const user = requireUser(req, res);
  if (!user) return;
  const schema = z.object({
    email: z.string().email(),
    role: z.enum(['viewer', 'editor']).default('viewer'),
    revoke: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Valid collaborator email and role are required.' });
    return;
  }
  try {
    const project = await manageProjectCollaborator({
      projectId: String(req.params.projectId),
      ownerUserId: user.id,
      ownerEmail: user.email,
      collaboratorEmail: parsed.data.email,
      role: parsed.data.role,
      revoke: parsed.data.revoke,
    });
    res.json({ project });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to update collaborator.';
    res.status(msg.includes('Access denied') ? 403 : msg.includes('not found') ? 404 : 500).json({ error: msg });
  }
});

workspaceRouter.post('/projects/:projectId/comments', async (req: AuthRequest, res: Response) => {
  const user = requireUser(req, res);
  if (!user) return;
  const schema = z.object({ content: z.string().min(1).max(2000) });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Comment content is required.' });
    return;
  }
  try {
    const project = await addProjectComment({
      projectId: String(req.params.projectId),
      userId: user.id,
      userEmail: user.email,
      content: parsed.data.content,
    });
    res.json({ project });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to add comment.';
    res.status(msg.includes('Access denied') ? 403 : 404).json({ error: msg });
  }
});

// =============================================================================
// SMART RESEARCH LIBRARY & COLLECTIONS
// =============================================================================

workspaceRouter.get('/library', async (req: AuthRequest, res: Response) => {
  const user = requireUser(req, res);
  if (!user) return;
  try {
    const data = await querySmartLibrary({
      userId: user.id,
      q: typeof req.query.q === 'string' ? req.query.q : undefined,
      discipline: typeof req.query.discipline === 'string' ? req.query.discipline : undefined,
      year: req.query.year ? Number(req.query.year) : null,
      documentType: typeof req.query.documentType === 'string' ? req.query.documentType : undefined,
      collectionId: req.query.collectionId ? Number(req.query.collectionId) : null,
      readingStatus: typeof req.query.readingStatus === 'string' ? (req.query.readingStatus as 'all' | 'unread' | 'reading' | 'completed') : undefined,
      favoritesOnly: req.query.favoritesOnly === 'true',
      includeArchived: req.query.includeArchived === 'true',
      sort: req.query.sort === 'title' || req.query.sort === 'relevance' ? req.query.sort : 'date',
      page: req.query.page ? Number(req.query.page) : 1,
      pageSize: req.query.pageSize ? Number(req.query.pageSize) : 20,
    });
    res.json(data);
  } catch (err) {
    console.error('[ws] GET /library failed:', err);
    res.status(500).json({ error: 'Failed to query smart library.' });
  }
});

workspaceRouter.put('/library/:documentId/meta', async (req: AuthRequest, res: Response) => {
  const user = requireUser(req, res);
  if (!user) return;
  const docId = Number(req.params.documentId);
  if (!Number.isInteger(docId) || docId <= 0) {
    res.status(400).json({ error: 'Invalid document ID.' });
    return;
  }
  const schema = z.object({
    doi: z.string().max(160).optional(),
    tags: z.array(z.string().max(60)).optional(),
    isFavorite: z.boolean().optional(),
    readingStatus: ReadingStatusSchema.optional(),
    isArchived: z.boolean().optional(),
    collectionIds: z.array(z.number().int().positive()).optional(),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid library metadata update.' });
    return;
  }
  try {
    const meta = await updateDocumentLibraryMeta({ userId: user.id, documentId: docId, patch: parsed.data });
    dashboardCache.invalidateUser(user.id);
    res.json({ meta });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to update metadata.';
    res.status(msg.includes('not found') ? 404 : 500).json({ error: msg });
  }
});

workspaceRouter.post('/collections', async (req: AuthRequest, res: Response) => {
  const user = requireUser(req, res);
  if (!user) return;
  const schema = z.object({ name: z.string().min(2).max(100), description: z.string().max(400).optional() });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Collection name is required.' });
    return;
  }
  try {
    const collection = await createCollection(user.id, parsed.data.name, parsed.data.description);
    dashboardCache.invalidateUser(user.id);
    res.status(201).json({ collection });
  } catch (err) {
    console.error('[ws] POST /collections failed:', err);
    res.status(500).json({ error: 'Failed to create collection.' });
  }
});

// =============================================================================
// NOTES & ANNOTATIONS
// =============================================================================

workspaceRouter.get('/notes', async (req: AuthRequest, res: Response) => {
  const user = requireUser(req, res);
  if (!user) return;
  try {
    const notes = await listNotes(user.id, {
      documentId: req.query.documentId ? Number(req.query.documentId) : undefined,
      projectId: typeof req.query.projectId === 'string' ? req.query.projectId : undefined,
      q: typeof req.query.q === 'string' ? req.query.q : undefined,
    });
    res.json({ notes });
  } catch (err) {
    console.error('[ws] GET /notes failed:', err);
    res.status(500).json({ error: 'Failed to load notes.' });
  }
});

workspaceRouter.post('/notes', async (req: AuthRequest, res: Response) => {
  const user = requireUser(req, res);
  if (!user) return;
  const schema = z.object({
    noteId: z.string().optional(),
    projectId: z.string().nullable().optional(),
    documentId: z.number().int().positive().nullable().optional(),
    pageNumber: z.number().int().positive().nullable().optional(),
    highlightText: z.string().max(2000).nullable().optional(),
    title: z.string().min(1).max(160),
    content: z.string().max(20000),
    noteType: z.enum(['note', 'annotation', 'highlight']).optional(),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Note title and content are required.' });
    return;
  }
  try {
    res.json({ note: await saveNote({ userId: user.id, ...parsed.data }) });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to save note.';
    res.status(msg.includes('not found') ? 404 : 500).json({ error: msg });
  }
});

workspaceRouter.delete('/notes/:noteId', async (req: AuthRequest, res: Response) => {
  const user = requireUser(req, res);
  if (!user) return;
  await deleteNote(user.id, String(req.params.noteId));
  res.json({ ok: true });
});

// =============================================================================
// CITATIONS & REFERENCES
// =============================================================================

workspaceRouter.get('/references', async (req: AuthRequest, res: Response) => {
  const user = requireUser(req, res);
  if (!user) return;
  const styleParam = typeof req.query.style === 'string' && (CITATION_STYLES as readonly string[]).includes(req.query.style)
    ? (req.query.style as CitationStyle)
    : 'apa';
  try {
    const references = await listReferences(user.id);
    res.json({
      references,
      formattedBibliography: CitationEngineService.formatBibliography(references, styleParam),
      bibtex: CitationEngineService.exportBibtex(references),
      ris: CitationEngineService.exportRis(references),
    });
  } catch (err) {
    console.error('[ws] GET /references failed:', err);
    res.status(500).json({ error: 'Failed to load references.' });
  }
});

workspaceRouter.post('/references', async (req: AuthRequest, res: Response) => {
  const user = requireUser(req, res);
  if (!user) return;
  const parsed = AcademicReferenceSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Valid reference title is required.' });
    return;
  }
  try {
    res.json({ reference: await upsertReference(user.id, parsed.data) });
  } catch (err) {
    console.error('[ws] POST /references failed:', err);
    res.status(500).json({ error: 'Failed to save reference.' });
  }
});

workspaceRouter.delete('/references/:refId', async (req: AuthRequest, res: Response) => {
  const user = requireUser(req, res);
  if (!user) return;
  await deleteReference(user.id, String(req.params.refId));
  res.json({ ok: true });
});

workspaceRouter.post('/references/extract/:documentId', async (req: AuthRequest, res: Response) => {
  const user = requireUser(req, res);
  if (!user) return;
  const docId = Number(req.params.documentId);
  if (!Number.isInteger(docId) || docId <= 0) {
    res.status(400).json({ error: 'Invalid document ID.' });
    return;
  }
  try {
    res.json({ reference: await extractReferenceFromDocument(user.id, docId) });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Extraction failed.';
    res.status(msg.includes('not found') ? 404 : 500).json({ error: msg });
  }
});

workspaceRouter.post('/references/import', async (req: AuthRequest, res: Response) => {
  const user = requireUser(req, res);
  if (!user) return;
  const schema = z.object({ format: z.enum(['bibtex', 'ris']), content: z.string().min(5).max(200000) });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide BibTeX or RIS content to import.' });
    return;
  }
  try {
    const items = parsed.data.format === 'bibtex'
      ? CitationEngineService.parseBibtex(parsed.data.content)
      : CitationEngineService.parseRis(parsed.data.content);
    const saved = [];
    for (const item of items.slice(0, 100)) {
      saved.push(await upsertReference(user.id, item));
    }
    res.json({ importedCount: saved.length, references: saved });
  } catch (err) {
    console.error('[ws] POST /references/import failed:', err);
    res.status(500).json({ error: 'Failed to import references.' });
  }
});

// =============================================================================
// SCIENTIFIC WRITING STUDIO & EXPORTS
// =============================================================================

workspaceRouter.get('/writing', async (req: AuthRequest, res: Response) => {
  const user = requireUser(req, res);
  if (!user) return;
  res.json({ documents: await listWritingDocuments(user.id, typeof req.query.projectId === 'string' ? req.query.projectId : undefined) });
});

workspaceRouter.get('/writing/:docId', async (req: AuthRequest, res: Response) => {
  const user = requireUser(req, res);
  if (!user) return;
  const doc = await getWritingDocument(user.id, String(req.params.docId));
  if (!doc) {
    res.status(404).json({ error: 'Writing document not found.' });
    return;
  }
  res.json({ document: doc });
});

workspaceRouter.post('/writing', async (req: AuthRequest, res: Response) => {
  const user = requireUser(req, res);
  if (!user) return;
  const schema = z.object({
    title: z.string().min(2).max(200),
    docType: z.enum(WRITING_DOC_TYPES).default('research_proposal'),
    projectId: z.string().nullable().optional(),
    sourceDocumentIds: z.array(z.number().int().positive()).optional(),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Title and valid document type are required.' });
    return;
  }
  res.status(201).json({ document: await createWritingDocument({ userId: user.id, ...parsed.data }) });
});

workspaceRouter.put('/writing/:docId', async (req: AuthRequest, res: Response) => {
  const user = requireUser(req, res);
  if (!user) return;
  const schema = z.object({
    title: z.string().min(1).max(200),
    sections: z.array(WritingSectionSchema).min(1).max(40),
    referenceIds: z.array(z.string()).optional(),
    sourceDocumentIds: z.array(z.number().int().positive()).optional(),
    saveKind: z.enum(['manual', 'autosave']).default('manual'),
    versionNote: z.string().max(200).optional(),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid writing document payload.' });
    return;
  }
  try {
    const saved = await saveWritingDocument({ userId: user.id, docId: String(req.params.docId), ...parsed.data });
    res.json({ document: saved, persisted: true, savedAt: saved.lastSavedAt, version: saved.version });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Save failed.';
    res.status(msg.includes('not found') ? 404 : 500).json({ error: msg });
  }
});

workspaceRouter.post('/writing/:docId/restore/:version', async (req: AuthRequest, res: Response) => {
  const user = requireUser(req, res);
  if (!user) return;
  try {
    const doc = await restoreWritingVersion(user.id, String(req.params.docId), Number(req.params.version));
    res.json({ document: doc });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Restore failed.';
    res.status(404).json({ error: msg });
  }
});

workspaceRouter.post('/writing/assist', async (req: AuthRequest, res: Response) => {
  const user = requireUser(req, res);
  if (!user) return;
  const schema = z.object({
    mode: z.enum(['draft', 'improve', 'grammar', 'academic_tone']),
    sectionHeading: z.string().min(1).max(200),
    currentText: z.string().max(20000).default(''),
    instruction: z.string().max(500).optional(),
    sourceDocumentIds: z.array(z.number().int().positive()).optional(),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid writing assist request.' });
    return;
  }
  try {
    res.json(await assistWritingSection({ userId: user.id, ...parsed.data }));
  } catch (err) {
    res.status(500).json({ error: formatGeminiError(err) });
  }
});

workspaceRouter.post('/literature-review/generate', async (req: AuthRequest, res: Response) => {
  const user = requireUser(req, res);
  if (!user) return;
  const schema = z.object({
    documentIds: z.array(z.number().int().positive()).min(2).max(8),
    title: z.string().max(180).optional(),
    projectId: z.string().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Select 2 to 8 papers to build a literature review.' });
    return;
  }
  try {
    res.json({ document: await buildLiteratureReviewDraft({ userId: user.id, ...parsed.data }) });
  } catch (err) {
    res.status(500).json({ error: formatGeminiError(err) });
  }
});

workspaceRouter.get('/writing/:docId/export', async (req: AuthRequest, res: Response) => {
  const user = requireUser(req, res);
  if (!user) return;
  const fmt = typeof req.query.format === 'string' && (EXPORT_FORMATS as readonly string[]).includes(req.query.format)
    ? (req.query.format as ExportFormat)
    : 'pdf';
  const style = typeof req.query.style === 'string' && (CITATION_STYLES as readonly string[]).includes(req.query.style)
    ? (req.query.style as CitationStyle)
    : 'apa';
  try {
    const out = await exportWritingDocForUser({ userId: user.id, docId: String(req.params.docId), format: fmt, citationStyle: style });
    res.setHeader('Content-Type', out.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${out.filename}"`);
    res.setHeader('X-Export-Validated', 'true');
    res.send(out.buffer);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Export failed.';
    res.status(msg.includes('not found') ? 404 : 500).json({ error: msg });
  }
});

// =============================================================================
// MILESTONES & GLOBAL SEARCH
// =============================================================================

workspaceRouter.get('/milestones', async (req: AuthRequest, res: Response) => {
  const user = requireUser(req, res);
  if (!user) return;
  res.json({ milestones: await listMilestones(user.id, typeof req.query.projectId === 'string' ? req.query.projectId : undefined) });
});

workspaceRouter.post('/milestones', async (req: AuthRequest, res: Response) => {
  const user = requireUser(req, res);
  if (!user) return;
  const schema = z.object({
    id: z.string().optional(),
    projectId: z.string().min(1),
    title: z.string().min(2).max(160),
    description: z.string().max(600).optional(),
    dueDate: z.string().nullable().optional(),
    status: z.enum(['pending', 'in_progress', 'completed']).optional(),
    kind: z.enum(['milestone', 'task']).optional(),
  });
  const parsed = schema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Project ID and milestone title are required.' });
    return;
  }
  res.json({ milestone: await saveMilestone({ userId: user.id, ...parsed.data }) });
});

workspaceRouter.get('/search', async (req: AuthRequest, res: Response) => {
  const user = requireUser(req, res);
  if (!user) return;
  const q = typeof req.query.q === 'string' ? req.query.q : '';
  const allowedSet = new Set<string>(GLOBAL_SEARCH_KINDS);
  const kinds =
    typeof req.query.kinds === 'string' && req.query.kinds.trim()
      ? (req.query.kinds
          .split(',')
          .map((k) => k.trim().toLowerCase())
          .filter((k) => allowedSet.has(k)) as GlobalSearchKind[])
      : undefined;
  const result = await globalResearchSearch({
    userId: user.id,
    userEmail: user.email,
    q,
    kinds,
    page: req.query.page ? Number(req.query.page) : 1,
    pageSize: req.query.pageSize ? Number(req.query.pageSize) : 20,
  });
  res.json(result);
});
