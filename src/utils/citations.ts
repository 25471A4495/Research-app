import type { DocumentItem, PaperAnalysis } from '../types/research.ts';

export type CitationEntryType = 'article' | 'inproceedings' | 'book' | 'techreport' | 'misc';

export interface CitationMetadata {
  id: number;
  title: string;
  authors: string[];
  year: number | null;
  abstract: string;
  keywords: string[];
  journal: string;
  volume: string;
  issue: string;
  pages: string;
  publisher: string;
  doi: string;
  url: string;
  entryType: CitationEntryType;
  filename: string;
  pageCount: number;
}

export interface BibtexFormatOptions {
  includeAbstract?: boolean;
  includeKeywords?: boolean;
}

export interface ApaParts {
  authors: string;
  year: string;
  title: string;
  venue: string;
  volume: string;
  issue: string;
  pages: string;
  publisher: string;
  identifier: string;
  /** Plain-text APA 7th edition reference string. */
  plainText: string;
  /** Sort key matching APA 7th alphabetical reference-list order. */
  sortKey: string;
}

interface ParsedAuthor {
  first: string;
  last: string;
  suffix: string;
}

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'of', 'in', 'on', 'at', 'to', 'for', 'with', 'by', 'from', 'and', 'or', 'as', 'is', 'are', 'via', 'using', 'towards', 'toward',
]);

const SUFFIX_RE = /^(jr\.?|sr\.?|ii|iii|iv|v|phd|md)$/i;
const DOI_RE = /\b(10\.\d{4,9}\/[-._;()/:A-Z0-9]+)\b/i;
const ARXIV_RE = /\barXiv[:\s_-]*(\d{4}\.\d{4,5}(?:v\d+)?)\b/i;

function normalizeDoi(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .replace(/[.,;)\]]+$/, '');
}

/**
 * Extracts citation metadata from a saved DocumentItem (and optional PaperAnalysis).
 * Automatically detects DOIs or arXiv IDs embedded in the abstract or filename.
 */
export function documentToCitationMetadata(
  doc: DocumentItem,
  analysis?: PaperAnalysis | null
): CitationMetadata {
  const title = (analysis?.title || doc.title || doc.originalFilename.replace(/\.pdf$/i, '')).trim();
  const authors =
    analysis?.authors && analysis.authors.length > 0
      ? analysis.authors.map((a) => a.trim()).filter(Boolean)
      : (doc.authors ?? []).map((a) => a.trim()).filter(Boolean);
  const year = analysis?.publicationYear ?? doc.publicationYear ?? null;
  const abstract = (analysis?.abstract || doc.abstract || '').trim();
  const keywords =
    analysis?.topics && analysis.topics.length > 0
      ? analysis.topics.map((t) => t.trim()).filter(Boolean)
      : (doc.topics ?? []).map((t) => t.trim()).filter(Boolean);

  const combinedText = `${doc.originalFilename} ${abstract}`;
  const doiMatch = combinedText.match(DOI_RE);
  const doi = doiMatch ? normalizeDoi(doiMatch[1]) : '';

  const arxivMatch = combinedText.match(ARXIV_RE);
  const url = !doi && arxivMatch ? `https://arxiv.org/abs/${arxivMatch[1]}` : '';

  return {
    id: doc.id,
    title,
    authors,
    year,
    abstract,
    keywords,
    journal: arxivMatch ? `arXiv preprint arXiv:${arxivMatch[1]}` : '',
    volume: '',
    issue: '',
    pages: '',
    publisher: '',
    doi,
    url,
    entryType: arxivMatch ? 'misc' : 'article',
    filename: doc.originalFilename,
    pageCount: doc.pageCount ?? 0,
  };
}

/**
 * Parses common academic author name formats:
 * - "Ashish Vaswani"
 * - "Vaswani, Ashish"
 * - "Martin Luther King, Jr."
 * - "J. R. R. Tolkien"
 */
export function parseAuthorName(raw: string): ParsedAuthor {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (!clean) return { first: '', last: '', suffix: '' };

  if (clean.includes(',')) {
    const parts = clean.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      if (parts.length === 2 && SUFFIX_RE.test(parts[1])) {
        const nameTokens = parts[0].split(' ').filter(Boolean);
        const last = nameTokens.pop() ?? parts[0];
        return { first: nameTokens.join(' '), last, suffix: parts[1] };
      }
      return {
        last: parts[0],
        first: parts[1] ?? '',
        suffix: parts.slice(2).join(' '),
      };
    }
  }

  const tokens = clean.split(' ').filter(Boolean);
  if (tokens.length === 1) {
    return { first: '', last: tokens[0], suffix: '' };
  }

  let suffix = '';
  if (tokens.length >= 3 && SUFFIX_RE.test(tokens[tokens.length - 1])) {
    suffix = tokens.pop() ?? '';
  }

  const last = tokens.pop() ?? '';
  return { first: tokens.join(' '), last, suffix };
}

function toAsciiSlug(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Generates a unique, standard academic BibTeX citation key (e.g., vaswani2017attention).
 */
export function generateBibtexKey(meta: CitationMetadata, usedKeys?: Set<string>): string {
  const firstAuthor = meta.authors[0] ? parseAuthorName(meta.authors[0]).last : 'paper';
  const authorSlug = toAsciiSlug(firstAuthor) || 'paper';
  const yearSlug = meta.year ? String(meta.year) : 'nd';

  const titleWords = meta.title
    .split(/[\s\-:]+/)
    .map((w) => toAsciiSlug(w))
    .filter((w) => w.length > 0 && !STOP_WORDS.has(w));
  const titleSlug = titleWords[0] || `doc${meta.id}`;

  const base = `${authorSlug}${yearSlug}${titleSlug}`;
  if (!usedKeys) return base;

  if (!usedKeys.has(base)) {
    usedKeys.add(base);
    return base;
  }

  let suffixCode = 97; // 'a'
  while (usedKeys.has(`${base}${String.fromCharCode(suffixCode)}`)) {
    suffixCode += 1;
    if (suffixCode > 122) {
      let n = 2;
      while (usedKeys.has(`${base}_${n}`)) n += 1;
      const key = `${base}_${n}`;
      usedKeys.add(key);
      return key;
    }
  }
  const key = `${base}${String.fromCharCode(suffixCode)}`;
  usedKeys.add(key);
  return key;
}

/**
 * Escapes LaTeX/BibTeX special characters inside field values.
 */
export function escapeBibtex(value: string): string {
  return value
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([&%$#_{}])/g, '\\$1')
    .replace(/~/g, '\\textasciitilde{}')
    .replace(/\^/g, '\\textasciicircum{}');
}

function formatBibtexAuthors(authors: string[]): string {
  return authors
    .map((raw) => {
      const { first, last, suffix } = parseAuthorName(raw);
      if (!last) return '';
      if (!first) return escapeBibtex(last);
      if (suffix) return `${escapeBibtex(last)}, ${escapeBibtex(suffix)}, ${escapeBibtex(first)}`;
      return `${escapeBibtex(last)}, ${escapeBibtex(first)}`;
    })
    .filter(Boolean)
    .join(' and ');
}

function formatBibtexPages(pages: string): string {
  const clean = pages.trim();
  if (!clean) return '';
  return escapeBibtex(clean.replace(/\s*[–—-]\s*/g, '--'));
}

/**
 * Formats a single research paper as a valid BibTeX entry.
 */
export function formatBibtexEntry(
  meta: CitationMetadata,
  options: BibtexFormatOptions = {},
  usedKeys?: Set<string>
): string {
  const { includeAbstract = false, includeKeywords = true } = options;
  const key = generateBibtexKey(meta, usedKeys);
  const fields: Array<[string, string]> = [];

  fields.push(['title', `{${escapeBibtex(meta.title || 'Untitled Research Paper')}}`]);

  const authors = formatBibtexAuthors(meta.authors);
  if (authors) fields.push(['author', authors]);

  if (meta.year) fields.push(['year', String(meta.year)]);

  const venue = meta.journal.trim();
  if (venue) {
    if (meta.entryType === 'inproceedings') {
      fields.push(['booktitle', escapeBibtex(venue)]);
    } else if (meta.entryType === 'techreport') {
      fields.push(['institution', escapeBibtex(venue)]);
    } else if (meta.entryType === 'misc') {
      fields.push(['howpublished', escapeBibtex(venue)]);
    } else {
      fields.push(['journal', escapeBibtex(venue)]);
    }
  }

  if (meta.volume.trim()) fields.push(['volume', escapeBibtex(meta.volume)]);
  if (meta.issue.trim()) fields.push(['number', escapeBibtex(meta.issue)]);
  if (meta.pages.trim()) fields.push(['pages', formatBibtexPages(meta.pages)]);
  if (meta.publisher.trim()) fields.push(['publisher', escapeBibtex(meta.publisher)]);

  const doi = normalizeDoi(meta.doi);
  if (doi) fields.push(['doi', escapeBibtex(doi)]);

  const url = meta.url.trim();
  if (url) fields.push(['url', escapeBibtex(url)]);

  if (includeKeywords && meta.keywords.length > 0) {
    fields.push(['keywords', escapeBibtex(meta.keywords.join(', '))]);
  }

  if (includeAbstract && meta.abstract.trim()) {
    fields.push(['abstract', escapeBibtex(meta.abstract)]);
  }

  if (!venue && !doi && !url && meta.filename) {
    fields.push(['note', `Saved PDF: ${escapeBibtex(meta.filename)}`]);
  }

  const lines = fields.map(([k, v]) => `  ${k.padEnd(12)} = {${v}}`);
  return `@${meta.entryType}{${key},\n${lines.join(',\n')}\n}`;
}

/**
 * Formats multiple papers into a single `.bib` document with deduplicated keys.
 */
export function formatBibtexCollection(
  items: CitationMetadata[],
  options: BibtexFormatOptions = {}
): string {
  const usedKeys = new Set<string>();
  const entries = items.map((item) => formatBibtexEntry(item, options, usedKeys));
  return entries.join('\n\n');
}

function toInitials(firstNames: string): string {
  const parts = firstNames.split(/\s+/).filter(Boolean);
  return parts
    .map((part) => {
      if (part.includes('-')) {
        return part
          .split('-')
          .filter(Boolean)
          .map((sub) => `${sub[0].toUpperCase()}.`)
          .join('-');
      }
      const cleaned = part.replace(/\.$/, '');
      if (!cleaned) return '';
      return `${cleaned[0].toUpperCase()}.`;
    })
    .filter(Boolean)
    .join(' ');
}

/**
 * Formats author list following APA 7th edition rules (1, 2, 3–20, and 21+ authors).
 */
export function formatApaAuthors(authors: string[]): string {
  const formatted = authors
    .map((raw) => {
      const { first, last, suffix } = parseAuthorName(raw);
      if (!last) return '';
      const initials = first ? toInitials(first) : '';
      let out = initials ? `${last}, ${initials}` : last;
      if (suffix) out += `, ${suffix}`;
      return out;
    })
    .filter(Boolean);

  if (formatted.length === 0) return '';
  if (formatted.length === 1) return formatted[0];
  if (formatted.length === 2) return `${formatted[0]}, & ${formatted[1]}`;
  if (formatted.length <= 20) {
    return `${formatted.slice(0, -1).join(', ')}, & ${formatted[formatted.length - 1]}`;
  }
  return `${formatted.slice(0, 19).join(', ')}, ... ${formatted[formatted.length - 1]}`;
}

/**
 * Converts a title gently to APA sentence case while preserving acronyms
 * (e.g., LLM, RAG, BERT, AI, DNA) and capitalizing after colons or question marks.
 */
export function toApaSentenceCase(rawTitle: string): string {
  const clean = rawTitle.replace(/\s+/g, ' ').trim();
  if (!clean) return 'Untitled research paper';

  const words = clean.split(' ');
  let capitalizeNext = true;

  return words
    .map((word) => {
      const coreMatch = word.match(/^([^A-Za-z0-9]*)([A-Za-z0-9][A-Za-z0-9'-]*)([^A-Za-z0-9]*)$/);
      if (!coreMatch) {
        if (/[:?!]$/.test(word)) capitalizeNext = true;
        return word;
      }

      const [, prefix, core, suffix] = coreMatch;
      const isAcronym = /^[A-Z0-9]{2,}$/.test(core) || /[A-Z].*[A-Z]/.test(core);
      let transformed = core;

      if (!isAcronym) {
        transformed = core.toLowerCase();
        if (capitalizeNext) {
          transformed = transformed.charAt(0).toUpperCase() + transformed.slice(1);
        }
      }

      capitalizeNext = /[:?!]/.test(suffix);
      return `${prefix}${transformed}${suffix}`;
    })
    .join(' ');
}

function ensureTrailingPeriod(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  return /[.?!]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * Formats a single research paper following APA 7th edition guidelines.
 * Returns structured parts so the UI can italicize the venue authentically.
 */
export function formatApaParts(meta: CitationMetadata): ApaParts {
  const authors = formatApaAuthors(meta.authors);
  const year = meta.year ? `(${meta.year}).` : '(n.d.).';
  const title = ensureTrailingPeriod(toApaSentenceCase(meta.title));
  const venue = meta.journal.trim();
  const volume = meta.volume.trim();
  const issue = meta.issue.trim();
  const pages = meta.pages.trim().replace(/\s*--\s*/g, '–');
  const publisher = meta.publisher.trim();
  const doi = normalizeDoi(meta.doi);
  const url = meta.url.trim();
  const identifier = doi ? `https://doi.org/${doi}` : url;

  const segments: string[] = [];
  if (authors) {
    segments.push(authors);
    segments.push(year);
    segments.push(title);
  } else {
    // APA 7th: when author is unknown, move title to the author position.
    segments.push(title);
    segments.push(year);
  }

  let sourcePart = '';
  if (venue) {
    sourcePart = venue;
    if (volume) {
      sourcePart += `, ${volume}${issue ? `(${issue})` : ''}`;
    }
    if (pages) {
      sourcePart += `, ${pages}`;
    }
    sourcePart = ensureTrailingPeriod(sourcePart);
    segments.push(sourcePart);
  } else if (publisher) {
    segments.push(ensureTrailingPeriod(publisher));
  }

  if (venue && publisher && meta.entryType !== 'article') {
    segments.push(ensureTrailingPeriod(publisher));
  }

  if (identifier) {
    segments.push(identifier);
  }

  const sortBase = (authors || meta.title || 'untitled').toLowerCase().replace(/^[^a-z0-9]+/, '');

  return {
    authors,
    year,
    title,
    venue,
    volume,
    issue,
    pages,
    publisher,
    identifier,
    plainText: segments.join(' '),
    sortKey: `${sortBase} ${meta.year ?? 9999}`,
  };
}

/**
 * Formats multiple papers as an alphabetically ordered APA 7th edition reference list.
 */
export function formatApaCollection(items: CitationMetadata[]): string {
  return items
    .map((item) => formatApaParts(item))
    .sort((a, b) => a.sortKey.localeCompare(b.sortKey))
    .map((part) => part.plainText)
    .join('\n\n');
}

/**
 * Produces a safe export filename slug (without extension).
 */
export function sanitizeCitationFilename(raw: string): string {
  const slug = raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || 'research-citations';
}
