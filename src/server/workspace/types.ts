import { z } from 'zod';

export const CITATION_STYLES = ['apa', 'mla', 'ieee', 'chicago', 'harvard', 'vancouver'] as const;
export type CitationStyle = (typeof CITATION_STYLES)[number];

export const WRITING_DOC_TYPES = [
  'research_proposal',
  'literature_review',
  'abstract',
  'introduction',
  'methodology',
  'results_discussion',
  'conclusion',
  'research_report',
  'technical_documentation',
] as const;
export type WritingDocType = (typeof WRITING_DOC_TYPES)[number];

export const EXPORT_FORMATS = ['pdf', 'docx', 'markdown', 'txt', 'bibtex', 'ris'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export const ReadingStatusSchema = z.enum(['unread', 'reading', 'completed']);
export type ReadingStatus = z.infer<typeof ReadingStatusSchema>;

// =============================================================================
// PROJECTS & COLLABORATION
// =============================================================================

export interface ProjectCollaborator {
  email: string;
  userId: number | null;
  role: 'viewer' | 'editor';
  status: 'active' | 'revoked';
  invitedAt: string;
}

export interface ProjectComment {
  id: string;
  authorUserId: number;
  authorEmail: string;
  content: string;
  createdAt: string;
}

export interface ResearchProject {
  id: string;
  ownerUserId: number;
  title: string;
  description: string;
  objectives: string[];
  domains: string[];
  documentIds: number[];
  status: 'active' | 'archived' | 'completed';
  deadline: string | null;
  collaborators: ProjectCollaborator[];
  comments: ProjectComment[];
  activity: Array<{ id: string; actorEmail: string; action: string; createdAt: string }>;
  createdAt: string;
  updatedAt: string;
  myRole?: 'owner' | 'editor' | 'viewer';
  progressPercent?: number;
}

// =============================================================================
// LIBRARY METADATA & COLLECTIONS
// =============================================================================

export interface DocumentLibraryMeta {
  documentId: number;
  doi: string;
  tags: string[];
  isFavorite: boolean;
  readingStatus: ReadingStatus;
  isArchived: boolean;
  collectionIds: number[];
  updatedAt: string;
}

// =============================================================================
// NOTES & ANNOTATIONS
// =============================================================================

export interface NoteVersionEntry {
  version: number;
  title: string;
  content: string;
  savedAt: string;
}

export interface ResearchNote {
  id: string;
  userId: number;
  projectId: string | null;
  documentId: number | null;
  documentTitle?: string | null;
  pageNumber: number | null;
  highlightText: string | null;
  title: string;
  content: string;
  noteType: 'note' | 'annotation' | 'highlight';
  version: number;
  versionHistory: NoteVersionEntry[];
  createdAt: string;
  updatedAt: string;
}

// =============================================================================
// REFERENCES / CITATIONS
// =============================================================================

export const AcademicReferenceSchema = z.object({
  id: z.string().optional(),
  documentId: z.number().int().positive().nullable().default(null),
  entryType: z.enum(['article', 'inproceedings', 'book', 'techreport', 'misc']).default('article'),
  title: z.string().min(1).max(400),
  authors: z.array(z.string().max(160)).default([]),
  year: z.number().int().min(1400).max(2100).nullable().default(null),
  journal: z.string().max(260).default(''),
  volume: z.string().max(40).default(''),
  issue: z.string().max(40).default(''),
  pages: z.string().max(40).default(''),
  publisher: z.string().max(200).default(''),
  doi: z.string().max(160).default(''),
  url: z.string().max(400).default(''),
  abstract: z.string().max(3000).default(''),
  metadataVerified: z.boolean().default(false),
});

export interface AcademicReference extends z.infer<typeof AcademicReferenceSchema> {
  id: string;
  userId: number;
  incompleteFields: string[];
  duplicateOfId: string | null;
  createdAt: string;
  updatedAt: string;
}

// =============================================================================
// WRITING STUDIO & VERSION HISTORY
// =============================================================================

export const WritingSectionSchema = z.object({
  id: z.string().min(1),
  heading: z.string().min(1).max(200),
  content: z.string().max(50000).default(''),
  order: z.number().int().min(0).default(0),
  sourceDocIds: z.array(z.number().int().positive()).default([]),
});

export type WritingSection = z.infer<typeof WritingSectionSchema>;

export interface WritingVersionSnapshot {
  version: number;
  title: string;
  sections: WritingSection[];
  note: string;
  wordCount: number;
  savedAt: string;
}

export interface WritingDocument {
  id: string;
  userId: number;
  projectId: string | null;
  title: string;
  docType: WritingDocType;
  sections: WritingSection[];
  referenceIds: string[];
  sourceDocumentIds: number[];
  version: number;
  wordCount: number;
  lastSavedAt: string;
  saveKind: 'manual' | 'autosave';
  versions: WritingVersionSnapshot[];
  createdAt: string;
  updatedAt: string;
}

// =============================================================================
// MILESTONES / TASKS
// =============================================================================

export interface ProjectMilestone {
  id: string;
  userId: number;
  projectId: string;
  title: string;
  description: string;
  dueDate: string | null;
  status: 'pending' | 'in_progress' | 'completed';
  kind: 'milestone' | 'task';
  createdAt: string;
  updatedAt: string;
}

// =============================================================================
// GLOBAL SEARCH
// =============================================================================

export const GLOBAL_SEARCH_KINDS = [
  'paper',
  'project',
  'collection',
  'note',
  'annotation',
  'reference',
  'writing',
  'claim',
  'concept',
  'learning',
] as const;

export type GlobalSearchKind = (typeof GLOBAL_SEARCH_KINDS)[number];

export interface GlobalSearchHit {
  kind: GlobalSearchKind;
  id: string;
  title: string;
  snippet: string;
  score: number;
  documentId?: number | null;
  pageNumber?: number | null;
  updatedAt: string;
}
