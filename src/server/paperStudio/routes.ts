import { Router, type Response } from 'express';
import { requireAuth, type AuthRequest } from '../../middleware/auth.ts';
import { DocumentExportService } from '../workspace/exportService.ts';
import type { AcademicReference } from '../workspace/types.ts';
import { exportResearchPaperDocx, exportResearchPaperPdf } from './export.ts';
import {
  addCitation,
  addReference,
  bulkSavePaper,
  createPaper,
  createVersionSnapshot,
  deleteCitation,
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
  updateReference,
} from './service.ts';
import {
  AddCitationSchema,
  AddReferenceSchema,
  AiAssistSchema,
  BulkSaveSchema,
  CITATION_STYLES,
  CreatePaperSchema,
  LibraryPassagesSchema,
  ReviewPaperSchema,
  SaveSectionSchema,
  UpdatePaperMetaSchema,
  UpdateReferenceSchema,
  isSafePositiveInt,
  isValidSafeUrl,
  type PaperCitationStyle,
} from './types.ts';

export const paperStudioRouter = Router();
paperStudioRouter.use(requireAuth);

function sendValidationError(res: Response, message: string) {
  return res.status(400).json({ error: message });
}

function formatZodError(err: { issues?: Array<{ message: string; path?: ReadonlyArray<PropertyKey> }> }): string {
  const first = err.issues?.[0];
  if (!first) return 'Invalid request payload.';
  const field = first.path?.length ? `${first.path.map(String).join('.')}: ` : '';
  return `${field}${first.message}`;
}

// =============================================================================
// PAPERS CRUD
// =============================================================================

paperStudioRouter.get('/papers', async (req: AuthRequest, res: Response, next) => {
  try {
    const userId = req.dbUser!.id;
    const search = typeof req.query.q === 'string' ? req.query.q : undefined;
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const papers = await listPapers(userId, { search, status });
    res.json({ papers });
  } catch (err) {
    next(err);
  }
});

paperStudioRouter.post('/papers', async (req: AuthRequest, res: Response, next) => {
  try {
    const parsed = CreatePaperSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, formatZodError(parsed.error));
    const detail = await createPaper(req.dbUser!.id, parsed.data);
    res.status(201).json(detail);
  } catch (err) {
    next(err);
  }
});

paperStudioRouter.get('/papers/:id', async (req: AuthRequest, res: Response, next) => {
  try {
    const paperId = isSafePositiveInt(req.params.id);
    if (!paperId) return sendValidationError(res, 'Invalid paper ID.');
    const detail = await getPaperDetail(req.dbUser!.id, paperId);
    if (!detail) return res.status(404).json({ error: 'Paper not found.' });
    res.json(detail);
  } catch (err) {
    next(err);
  }
});

paperStudioRouter.patch('/papers/:id', async (req: AuthRequest, res: Response, next) => {
  try {
    const paperId = isSafePositiveInt(req.params.id);
    if (!paperId) return sendValidationError(res, 'Invalid paper ID.');
    const parsed = UpdatePaperMetaSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, formatZodError(parsed.error));
    const detail = await updatePaperMeta(req.dbUser!.id, paperId, parsed.data);
    if (!detail) return res.status(404).json({ error: 'Paper not found.' });
    res.json(detail);
  } catch (err) {
    next(err);
  }
});

paperStudioRouter.delete('/papers/:id', async (req: AuthRequest, res: Response, next) => {
  try {
    const paperId = isSafePositiveInt(req.params.id);
    if (!paperId) return sendValidationError(res, 'Invalid paper ID.');
    const ok = await deletePaper(req.dbUser!.id, paperId);
    if (!ok) return res.status(404).json({ error: 'Paper not found.' });
    res.json({ deleted: true, id: paperId });
  } catch (err) {
    next(err);
  }
});

paperStudioRouter.post('/papers/:id/duplicate', async (req: AuthRequest, res: Response, next) => {
  try {
    const paperId = isSafePositiveInt(req.params.id);
    if (!paperId) return sendValidationError(res, 'Invalid paper ID.');
    const detail = await duplicatePaper(req.dbUser!.id, paperId);
    if (!detail) return res.status(404).json({ error: 'Paper not found.' });
    res.status(201).json(detail);
  } catch (err) {
    next(err);
  }
});

// =============================================================================
// SECTIONS, AUTOSAVE & VERSIONING
// =============================================================================

paperStudioRouter.put('/papers/:id/sections/:sectionKey', async (req: AuthRequest, res: Response, next) => {
  try {
    const paperId = isSafePositiveInt(req.params.id);
    if (!paperId) return sendValidationError(res, 'Invalid paper ID.');
    const sectionKey = String(req.params.sectionKey || '').trim();
    if (!sectionKey) return sendValidationError(res, 'Invalid section key.');
    const parsed = SaveSectionSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, formatZodError(parsed.error));

    const result = await saveSection(req.dbUser!.id, paperId, sectionKey, parsed.data);
    if (!result) return res.status(404).json({ error: 'Paper not found.' });
    res.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('does not exist')) return sendValidationError(res, msg);
    next(err);
  }
});

paperStudioRouter.post('/papers/:id/save', async (req: AuthRequest, res: Response, next) => {
  try {
    const paperId = isSafePositiveInt(req.params.id);
    if (!paperId) return sendValidationError(res, 'Invalid paper ID.');
    const parsed = BulkSaveSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, formatZodError(parsed.error));

    const detail = await bulkSavePaper(req.dbUser!.id, paperId, parsed.data);
    if (!detail) return res.status(404).json({ error: 'Paper not found.' });
    res.json(detail);
  } catch (err) {
    next(err);
  }
});

paperStudioRouter.post('/papers/:id/versions', async (req: AuthRequest, res: Response, next) => {
  try {
    const paperId = isSafePositiveInt(req.params.id);
    if (!paperId) return sendValidationError(res, 'Invalid paper ID.');
    const note = typeof req.body?.note === 'string' ? req.body.note.slice(0, 200) : undefined;
    const version = await createVersionSnapshot(req.dbUser!.id, paperId, note);
    if (!version) return res.status(404).json({ error: 'Paper not found.' });
    res.status(201).json({ version });
  } catch (err) {
    next(err);
  }
});

paperStudioRouter.post('/papers/:id/versions/:versionId/restore', async (req: AuthRequest, res: Response, next) => {
  try {
    const paperId = isSafePositiveInt(req.params.id);
    const versionId = isSafePositiveInt(req.params.versionId);
    if (!paperId || !versionId) return sendValidationError(res, 'Invalid paper or version ID.');
    const detail = await restoreVersion(req.dbUser!.id, paperId, versionId);
    if (!detail) return res.status(404).json({ error: 'Paper or version not found.' });
    res.json(detail);
  } catch (err) {
    next(err);
  }
});

// =============================================================================
// REFERENCES & CITATIONS
// =============================================================================

paperStudioRouter.get('/papers/:id/references', async (req: AuthRequest, res: Response, next) => {
  try {
    const paperId = isSafePositiveInt(req.params.id);
    if (!paperId) return sendValidationError(res, 'Invalid paper ID.');
    const detail = await getPaperDetail(req.dbUser!.id, paperId);
    if (!detail) return res.status(404).json({ error: 'Paper not found.' });
    res.json({
      references: detail.references,
      citations: detail.citations,
      citationStyle: detail.paper.citationStyle,
      formattedBibliography: detail.formattedBibliography,
    });
  } catch (err) {
    next(err);
  }
});

paperStudioRouter.post('/papers/:id/references', async (req: AuthRequest, res: Response, next) => {
  try {
    const paperId = isSafePositiveInt(req.params.id);
    if (!paperId) return sendValidationError(res, 'Invalid paper ID.');
    const parsed = AddReferenceSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, formatZodError(parsed.error));
    if (parsed.data.url && !isValidSafeUrl(parsed.data.url)) {
      return sendValidationError(res, 'Reference URL must start with http:// or https://.');
    }

    const result = await addReference(req.dbUser!.id, paperId, parsed.data);
    if (!result) return res.status(404).json({ error: 'Paper not found.' });
    res.status(201).json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('not found') || msg.includes('required')) return sendValidationError(res, msg);
    next(err);
  }
});

paperStudioRouter.patch('/papers/:id/references/:refId', async (req: AuthRequest, res: Response, next) => {
  try {
    const paperId = isSafePositiveInt(req.params.id);
    const refId = isSafePositiveInt(req.params.refId);
    if (!paperId || !refId) return sendValidationError(res, 'Invalid ID.');
    const parsed = UpdateReferenceSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, formatZodError(parsed.error));
    if (parsed.data.url && !isValidSafeUrl(parsed.data.url)) {
      return sendValidationError(res, 'Reference URL must start with http:// or https://.');
    }

    const detail = await updateReference(req.dbUser!.id, paperId, refId, parsed.data);
    if (!detail) return res.status(404).json({ error: 'Reference not found.' });
    res.json(detail);
  } catch (err) {
    next(err);
  }
});

paperStudioRouter.delete('/papers/:id/references/:refId', async (req: AuthRequest, res: Response, next) => {
  try {
    const paperId = isSafePositiveInt(req.params.id);
    const refId = isSafePositiveInt(req.params.refId);
    if (!paperId || !refId) return sendValidationError(res, 'Invalid ID.');
    const ok = await deleteReference(req.dbUser!.id, paperId, refId);
    if (!ok) return res.status(404).json({ error: 'Reference not found.' });
    res.json({ deleted: true, id: refId });
  } catch (err) {
    next(err);
  }
});

paperStudioRouter.post('/papers/:id/references/sync', async (req: AuthRequest, res: Response, next) => {
  try {
    const paperId = isSafePositiveInt(req.params.id);
    if (!paperId) return sendValidationError(res, 'Invalid paper ID.');
    const rawStyle = typeof req.body?.style === 'string' ? req.body.style.toLowerCase() : undefined;
    const style =
      rawStyle && (CITATION_STYLES as readonly string[]).includes(rawStyle)
        ? (rawStyle as PaperCitationStyle)
        : undefined;
    const detail = await syncReferencesSection(req.dbUser!.id, paperId, style);
    if (!detail) return res.status(404).json({ error: 'Paper not found.' });
    res.json(detail);
  } catch (err) {
    next(err);
  }
});

paperStudioRouter.post('/papers/:id/citations', async (req: AuthRequest, res: Response, next) => {
  try {
    const paperId = isSafePositiveInt(req.params.id);
    if (!paperId) return sendValidationError(res, 'Invalid paper ID.');
    const parsed = AddCitationSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, formatZodError(parsed.error));
    const result = await addCitation(req.dbUser!.id, paperId, parsed.data);
    res.status(201).json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('not found')) return sendValidationError(res, msg);
    next(err);
  }
});

paperStudioRouter.delete('/papers/:id/citations/:citeId', async (req: AuthRequest, res: Response, next) => {
  try {
    const paperId = isSafePositiveInt(req.params.id);
    const citeId = isSafePositiveInt(req.params.citeId);
    if (!paperId || !citeId) return sendValidationError(res, 'Invalid ID.');
    const ok = await deleteCitation(req.dbUser!.id, paperId, citeId);
    if (!ok) return res.status(404).json({ error: 'Citation not found.' });
    res.json({ deleted: true, id: citeId });
  } catch (err) {
    next(err);
  }
});

// =============================================================================
// RESEARCH LIBRARY & VERIFIED PASSAGE RETRIEVAL
// =============================================================================

paperStudioRouter.get('/library/papers', async (req: AuthRequest, res: Response, next) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const papers = await searchLibraryPapers(req.dbUser!.id, q);
    res.json({ papers });
  } catch (err) {
    next(err);
  }
});

paperStudioRouter.post('/library/passages', async (req: AuthRequest, res: Response, next) => {
  try {
    const parsed = LibraryPassagesSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, formatZodError(parsed.error));
    const result = await retrieveLibraryPassages(req.dbUser!.id, parsed.data);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// =============================================================================
// GEMINI AI WRITING ASSISTANT & PAPER REVIEW
// =============================================================================

paperStudioRouter.post('/papers/:id/ai-assist', async (req: AuthRequest, res: Response, next) => {
  try {
    const paperId = isSafePositiveInt(req.params.id);
    if (!paperId) return sendValidationError(res, 'Invalid paper ID.');
    const parsed = AiAssistSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, formatZodError(parsed.error));

    const result = await runWritingAssistant(req.dbUser!.id, paperId, parsed.data);
    if (!result) return res.status(404).json({ error: 'Paper not found.' });
    res.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('was not found')) return sendValidationError(res, msg);
    next(err);
  }
});

paperStudioRouter.post('/papers/:id/review', async (req: AuthRequest, res: Response, next) => {
  try {
    const paperId = isSafePositiveInt(req.params.id);
    if (!paperId) return sendValidationError(res, 'Invalid paper ID.');
    const parsed = ReviewPaperSchema.safeParse(req.body ?? {});
    if (!parsed.success) return sendValidationError(res, formatZodError(parsed.error));

    const result = await runPaperReview(req.dbUser!.id, paperId, parsed.data);
    if (!result) return res.status(404).json({ error: 'Paper not found.' });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// =============================================================================
// EXPORT (DOCX & PDF)
// =============================================================================

paperStudioRouter.get('/papers/:id/export', async (req: AuthRequest, res: Response, next) => {
  try {
    const paperId = isSafePositiveInt(req.params.id);
    if (!paperId) return sendValidationError(res, 'Invalid paper ID.');
    const format = String(req.query.format || 'docx').toLowerCase();
    if (format !== 'docx' && format !== 'pdf') {
      return sendValidationError(res, 'Export format must be "docx" or "pdf".');
    }

    const detail = await getPaperDetail(req.dbUser!.id, paperId);
    if (!detail) return res.status(404).json({ error: 'Paper not found.' });

    const requestedStyle = String(req.query.style || detail.paper.citationStyle || 'ieee').toLowerCase();
    const citationStyle: PaperCitationStyle = (CITATION_STYLES as readonly string[]).includes(requestedStyle)
      ? (requestedStyle as PaperCitationStyle)
      : 'ieee';

    const academicRefs: AcademicReference[] = detail.references.map((r) => ({
      id: String(r.id),
      userId: r.userId,
      documentId: r.documentId ?? null,
      entryType:
        r.entryType === 'article' ||
        r.entryType === 'inproceedings' ||
        r.entryType === 'book' ||
        r.entryType === 'techreport' ||
        r.entryType === 'misc'
          ? r.entryType
          : 'article',
      title: r.title,
      authors: Array.isArray(r.authors) ? r.authors : [],
      year: r.year ?? null,
      journal: r.journal ?? '',
      volume: r.volume ?? '',
      issue: r.issue ?? '',
      pages: r.pages ?? '',
      publisher: r.publisher ?? '',
      doi: r.doi ?? '',
      url: r.url ?? '',
      abstract: r.abstract ?? '',
      metadataVerified: r.metadataVerified,
      incompleteFields: r.incompleteFields,
      duplicateOfId: r.duplicateOfId ? String(r.duplicateOfId) : null,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));

    const payload = {
      paper: detail.paper,
      sections: detail.sections,
      references: academicRefs,
      citationStyle,
    };

    const exported =
      format === 'pdf' ? exportResearchPaperPdf(payload) : exportResearchPaperDocx(payload);

    const validation = DocumentExportService.validateExport(format, exported.buffer);
    if (!validation.valid) {
      return res.status(500).json({ error: `Export validation failed: ${validation.reason}` });
    }

    res.setHeader('Content-Type', exported.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
    res.setHeader('Content-Length', String(exported.buffer.length));
    res.setHeader('X-Export-Validated', 'true');
    res.send(exported.buffer);
  } catch (err) {
    next(err);
  }
});
