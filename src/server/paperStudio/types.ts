import { z } from 'zod';

export const PAPER_TYPES = [
  'research_article',
  'review_paper',
  'conference_paper',
  'thesis_chapter',
  'case_study',
  'technical_report',
] as const;

export type PaperType = (typeof PAPER_TYPES)[number];

export const PAPER_STATUSES = ['draft', 'in_review', 'completed'] as const;
export type PaperStatus = (typeof PAPER_STATUSES)[number];

export const SECTION_STATUSES = ['empty', 'draft', 'completed'] as const;
export type SectionStatus = (typeof SECTION_STATUSES)[number];

export const CITATION_STYLES = ['ieee', 'apa', 'mla', 'chicago'] as const;
export type PaperCitationStyle = (typeof CITATION_STYLES)[number];

export const AI_WRITING_ACTIONS = [
  'outline',
  'improve_language',
  'rewrite',
  'simplify',
  'expand',
  'summarize_findings',
  'suggest_improvements',
  'identify_missing_arguments',
  'check_consistency',
  'suggest_research_questions',
] as const;

export type AiWritingAction = (typeof AI_WRITING_ACTIONS)[number];

export interface DefaultSectionDef {
  key: string;
  heading: string;
  order: number;
  placeholder: string;
  required: boolean;
}

export const PAPER_SECTIONS: readonly DefaultSectionDef[] = [
  { key: 'title', heading: 'Title', order: 0, placeholder: 'Enter your final manuscript title and optional subtitle.', required: true },
  { key: 'abstract', heading: 'Abstract', order: 1, placeholder: 'Summarize the research problem, methodology, key results, and main conclusion.', required: true },
  { key: 'keywords', heading: 'Keywords', order: 2, placeholder: 'List 4–8 concise domain keywords separated by commas.', required: true },
  { key: 'introduction', heading: 'Introduction', order: 3, placeholder: 'Establish background context, motivation, and the scope of your study.', required: true },
  { key: 'literature_review', heading: 'Literature Review', order: 4, placeholder: 'Synthesize prior peer-reviewed work and link verified library citations.', required: true },
  { key: 'problem_statement', heading: 'Problem Statement', order: 5, placeholder: 'Define the specific gap, limitation, or unresolved challenge your paper addresses.', required: true },
  { key: 'research_objectives', heading: 'Research Objectives', order: 6, placeholder: 'Enumerate concrete, measurable research objectives or questions.', required: true },
  { key: 'methodology', heading: 'Methodology', order: 7, placeholder: 'Describe study design, datasets/materials, procedures, and evaluation criteria.', required: true },
  { key: 'results', heading: 'Results', order: 8, placeholder: 'Present empirical observations, metrics, and comparison tables objectively.', required: true },
  { key: 'discussion', heading: 'Discussion', order: 9, placeholder: 'Interpret findings against prior studies, implications, and limitations.', required: true },
  { key: 'conclusion', heading: 'Conclusion', order: 10, placeholder: 'State primary contributions, practical takeaways, and future research directions.', required: true },
  { key: 'references', heading: 'References', order: 11, placeholder: 'Use the Reference Manager to format and sync your IEEE, APA, MLA, or Chicago bibliography.', required: true },
] as const;

export const SECTION_KEYS = new Set(PAPER_SECTIONS.map((s) => s.key));

// =============================================================================
// ZOD VALIDATION SCHEMAS
// =============================================================================

export const CreatePaperSchema = z.object({
  title: z.string().trim().min(2, 'Title must be at least 2 characters.').max(260),
  domain: z.string().trim().min(1).max(100).default('interdisciplinary'),
  topic: z.string().trim().max(300).default(''),
  objectives: z.array(z.string().trim().min(1).max(400)).max(20).default([]),
  keywords: z.array(z.string().trim().min(1).max(80)).max(25).default([]),
  paperType: z.enum(PAPER_TYPES).default('research_article'),
  citationStyle: z.enum(CITATION_STYLES).default('ieee'),
});

export const UpdatePaperMetaSchema = z.object({
  title: z.string().trim().min(2).max(260).optional(),
  domain: z.string().trim().min(1).max(100).optional(),
  topic: z.string().trim().max(300).optional(),
  objectives: z.array(z.string().trim().min(1).max(400)).max(20).optional(),
  keywords: z.array(z.string().trim().min(1).max(80)).max(25).optional(),
  paperType: z.enum(PAPER_TYPES).optional(),
  status: z.enum(PAPER_STATUSES).optional(),
  citationStyle: z.enum(CITATION_STYLES).optional(),
});

export const SaveSectionSchema = z.object({
  heading: z.string().trim().min(1).max(180).optional(),
  contentHtml: z.string().max(250_000),
  status: z.enum(SECTION_STATUSES).optional(),
  saveKind: z.enum(['manual', 'autosave']).default('manual'),
  createSnapshot: z.boolean().default(false),
  snapshotNote: z.string().trim().max(200).optional(),
});

export const BulkSaveSchema = z.object({
  title: z.string().trim().min(2).max(260).optional(),
  saveKind: z.enum(['manual', 'autosave']).default('manual'),
  createSnapshot: z.boolean().default(false),
  snapshotNote: z.string().trim().max(200).optional(),
  sections: z
    .array(
      z.object({
        sectionKey: z.string().trim().min(1).max(64),
        heading: z.string().trim().min(1).max(180).optional(),
        contentHtml: z.string().max(250_000),
        status: z.enum(SECTION_STATUSES).optional(),
      })
    )
    .min(1)
    .max(24),
});

export const AddReferenceSchema = z.object({
  documentId: z.number().int().positive().nullable().optional(),
  entryType: z.enum(['article', 'inproceedings', 'book', 'techreport', 'misc']).default('article'),
  title: z.string().trim().max(400).optional(),
  authors: z.array(z.string().trim().min(1).max(160)).max(40).optional(),
  year: z.number().int().min(1400).max(2100).nullable().optional(),
  journal: z.string().trim().max(260).optional(),
  volume: z.string().trim().max(40).optional(),
  issue: z.string().trim().max(40).optional(),
  pages: z.string().trim().max(60).optional(),
  publisher: z.string().trim().max(200).optional(),
  doi: z.string().trim().max(180).optional(),
  url: z.string().trim().max(500).optional(),
  abstract: z.string().trim().max(4000).optional(),
  citedPageRef: z.string().trim().max(80).optional(),
});

export const UpdateReferenceSchema = z.object({
  entryType: z.enum(['article', 'inproceedings', 'book', 'techreport', 'misc']).optional(),
  title: z.string().trim().min(1).max(400).optional(),
  authors: z.array(z.string().trim().min(1).max(160)).max(40).optional(),
  year: z.number().int().min(1400).max(2100).nullable().optional(),
  journal: z.string().trim().max(260).optional(),
  volume: z.string().trim().max(40).optional(),
  issue: z.string().trim().max(40).optional(),
  pages: z.string().trim().max(60).optional(),
  publisher: z.string().trim().max(200).optional(),
  doi: z.string().trim().max(180).optional(),
  url: z.string().trim().max(500).optional(),
  abstract: z.string().trim().max(4000).optional(),
  citedPageRef: z.string().trim().max(80).optional(),
});

export const AddCitationSchema = z.object({
  referenceId: z.number().int().positive(),
  sectionKey: z.string().trim().min(1).max(64),
  documentId: z.number().int().positive().nullable().optional(),
  pageNumber: z.number().int().min(1).max(5000).nullable().optional(),
  excerpt: z.string().trim().max(1500).default(''),
});

export const LibraryPassagesSchema = z.object({
  query: z.string().trim().min(2).max(500),
  documentIds: z.array(z.number().int().positive()).max(30).optional(),
  topK: z.number().int().min(1).max(12).default(6),
});

export const AiAssistSchema = z.object({
  action: z.enum(AI_WRITING_ACTIONS),
  sectionKey: z.string().trim().min(1).max(64),
  selectedText: z.string().max(20_000).optional(),
  instructions: z.string().max(800).optional(),
  includeLibraryContext: z.boolean().default(false),
});

export const ReviewPaperSchema = z.object({
  includeAi: z.boolean().default(true),
});

// =============================================================================
// SAFE HTML SANITIZATION & TEXT UTILITIES
// =============================================================================

const ALLOWED_TAGS = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'p',
  'br',
  'hr',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'ul',
  'ol',
  'li',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'blockquote',
  'span',
  'sup',
  'sub',
  'code',
  'pre',
  'div',
]);

/**
 * Strict allowlist sanitizer for academic editor HTML.
 * Strips script/style/iframe/object/svg tags with contents, removes all on* event
 * attributes, style attributes, and non-http(s) URLs. Preserves academic formatting
 * tags (headings, paragraphs, lists, tables, inline emphasis, sup/sub).
 */
export function sanitizeRichHtml(input: string): string {
  if (!input) return '';
  let out = input
    .replace(/\u0000/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\s*(script|style|iframe|object|embed|svg|math|form|input|button|textarea|select|meta|link)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/<\s*(script|style|iframe|object|embed|svg|math|form|input|button|textarea|select|meta|link)\b[^>]*\/?\s*>/gi, '');

  out = out.replace(/<\/?([a-zA-Z0-9-]+)([^>]*)>/g, (match, rawTag: string, rawAttrs: string) => {
    const tag = rawTag.toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) return '';
    if (match.startsWith('</')) return `</${tag}>`;
    if (tag === 'br' || tag === 'hr') return `<${tag} />`;

    const keptAttrs: string[] = [];
    if (tag === 'td' || tag === 'th') {
      const colspan = rawAttrs.match(/\bcolspan\s*=\s*(?:"(\d+)"|'([0-9]+)'|(\d+))/i);
      const rowspan = rawAttrs.match(/\browspan\s*=\s*(?:"(\d+)"|'([0-9]+)'|(\d+))/i);
      if (colspan) {
        const val = Math.min(20, Math.max(1, Number(colspan[1] || colspan[2] || colspan[3] || 1)));
        keptAttrs.push(`colspan="${val}"`);
      }
      if (rowspan) {
        const val = Math.min(20, Math.max(1, Number(rowspan[1] || rowspan[2] || rowspan[3] || 1)));
        keptAttrs.push(`rowspan="${val}"`);
      }
    }
    if (tag === 'span') {
      const citeAttr = rawAttrs.match(/\bdata-cite-ref\s*=\s*(?:"([0-9]+)"|'([0-9]+)')/i);
      if (citeAttr) {
        keptAttrs.push(`data-cite-ref="${citeAttr[1] || citeAttr[2]}"`);
      }
    }

    return keptAttrs.length > 0 ? `<${tag} ${keptAttrs.join(' ')}>` : `<${tag}>`;
  });

  return out.trim();
}

export function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => {
      const code = Number(n);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function htmlToPlainText(html: string): string {
  if (!html) return '';
  const withBreaks = html
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\s*\/\s*(p|div|h[1-6]|li|tr|blockquote|pre)\s*>/gi, '\n')
    .replace(/<\s*\/\s*(td|th)\s*>/gi, ' | ')
    .replace(/<\s*li\b[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '');
  return decodeHtmlEntities(withBreaks)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function countWords(text: string): number {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return 0;
  return cleaned.split(' ').filter((tok) => /[a-zA-Z0-9\u00C0-\u024F\u0900-\u0D7F]/.test(tok)).length;
}

export function plainTextToSafeHtml(text: string): string {
  const cleaned = text.trim();
  if (!cleaned) return '';
  const blocks = cleaned.split(/\n{2,}/);
  const htmlBlocks: string[] = [];
  for (const block of blocks) {
    const lines = block
      .split(/\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;
    if (lines.every((l) => /^[-*•]\s+/.test(l))) {
      htmlBlocks.push(
        `<ul>${lines.map((l) => `<li>${escapeHtml(l.replace(/^[-*•]\s+/, ''))}</li>`).join('')}</ul>`
      );
    } else if (lines.every((l) => /^\d+[.)]\s+/.test(l))) {
      htmlBlocks.push(
        `<ol>${lines.map((l) => `<li>${escapeHtml(l.replace(/^\d+[.)]\s+/, ''))}</li>`).join('')}</ol>`
      );
    } else {
      htmlBlocks.push(`<p>${lines.map((l) => escapeHtml(l)).join('<br />')}</p>`);
    }
  }
  return htmlBlocks.join('\n');
}

export function isValidSafeUrl(url: string): boolean {
  if (!url.trim()) return true;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function isSafePositiveInt(val: string | undefined): number | null {
  if (!val) return null;
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

// =============================================================================
// RESPONSE DTOs
// =============================================================================

export interface PaperReviewFinding {
  id: string;
  category:
    | 'missing_section'
    | 'repeated_content'
    | 'uncited_reference'
    | 'incomplete_metadata'
    | 'duplicate_reference'
    | 'objective_alignment'
    | 'citation_coverage'
    | 'methodology_clarity';
  severity: 'high' | 'medium' | 'low';
  sectionKey: string | null;
  title: string;
  detail: string;
}

export interface PaperReviewSuggestion {
  id: string;
  sectionKey: string | null;
  title: string;
  suggestion: string;
  source: 'deterministic' | 'ai';
}

export interface PaperReviewResult {
  paperId: number;
  reviewedAt: string;
  readinessScore: number; // 0..100 deterministic structural score (NOT acceptance odds)
  stats: {
    totalWords: number;
    completedSections: number;
    draftSections: number;
    emptySections: number;
    referenceCount: number;
    citationCount: number;
    incompleteReferenceCount: number;
    duplicateReferenceCount: number;
  };
  verifiedFindings: PaperReviewFinding[];
  writingSuggestions: PaperReviewSuggestion[];
  aiSummary: string | null;
  disclaimer: string;
}
