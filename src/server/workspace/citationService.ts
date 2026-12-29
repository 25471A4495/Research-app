import crypto from 'node:crypto';
import type { AcademicReference, CitationStyle } from './types.ts';

function splitAuthor(name: string): { first: string; last: string; initials: string } {
  const cleaned = name.trim();
  if (!cleaned) return { first: '', last: '', initials: '' };
  if (cleaned.includes(',')) {
    const [last, rest = ''] = cleaned.split(',', 2);
    const first = rest.trim();
    const initials = first
      .split(/\s+/)
      .filter(Boolean)
      .map((p) => `${p[0].toUpperCase()}.`)
      .join(' ');
    return { first, last: last.trim(), initials };
  }
  const parts = cleaned.split(/\s+/);
  if (parts.length === 1) return { first: '', last: parts[0], initials: '' };
  const last = parts[parts.length - 1];
  const firstParts = parts.slice(0, -1);
  return {
    first: firstParts.join(' '),
    last,
    initials: firstParts.map((p) => `${p[0].toUpperCase()}.`).join(' '),
  };
}

function normTitle(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/**
 * CitationEngineService:
 * Reliable academic reference formatter, BibTeX/RIS importer & exporter,
 * incomplete metadata checker, and duplicate detector.
 * NEVER fabricates missing authors, years, journals, DOIs, or titles.
 */
export class CitationEngineService {
  static findIncompleteFields(ref: Pick<AcademicReference, 'title' | 'authors' | 'year' | 'journal' | 'doi' | 'publisher'>): string[] {
    const missing: string[] = [];
    if (!ref.title?.trim()) missing.push('title');
    if (!ref.authors || ref.authors.length === 0) missing.push('authors');
    if (!ref.year) missing.push('year');
    if (!ref.journal?.trim() && !ref.publisher?.trim()) missing.push('journal/publisher');
    if (!ref.doi?.trim()) missing.push('doi');
    return missing;
  }

  static annotateDuplicatesAndCompleteness(refs: AcademicReference[]): AcademicReference[] {
    const byDoi = new Map<string, string>();
    const byTitleYear = new Map<string, string>();

    return refs.map((ref) => {
      const incompleteFields = this.findIncompleteFields(ref);
      const normDoi = ref.doi?.trim().toLowerCase().replace(/^https?:\/\/(dx\.)?doi\.org\//, '') || '';
      const tyKey = `${normTitle(ref.title)}::${ref.year ?? 'nd'}`;

      let duplicateOfId: string | null = null;
      if (normDoi && byDoi.has(normDoi)) {
        duplicateOfId = byDoi.get(normDoi)!;
      } else if (normTitle(ref.title).length > 5 && byTitleYear.has(tyKey)) {
        duplicateOfId = byTitleYear.get(tyKey)!;
      }

      if (normDoi && !byDoi.has(normDoi)) byDoi.set(normDoi, ref.id);
      if (normTitle(ref.title).length > 5 && !byTitleYear.has(tyKey)) byTitleYear.set(tyKey, ref.id);

      return { ...ref, incompleteFields, duplicateOfId };
    });
  }

  static formatReference(ref: AcademicReference, style: CitationStyle, index = 1): string {
    const parsedAuthors = (ref.authors ?? []).map(splitAuthor).filter((a) => a.last);
    const yearStr = ref.year ? String(ref.year) : 'n.d.';
    const title = ref.title?.trim() || '[Untitled — metadata missing]';
    const venue = ref.journal?.trim() || ref.publisher?.trim() || '';
    const doiPart = ref.doi?.trim() ? `https://doi.org/${ref.doi.trim().replace(/^https?:\/\/(dx\.)?doi\.org\//, '')}` : ref.url?.trim() || '';

    switch (style) {
      case 'apa': {
        const auth =
          parsedAuthors.length === 0
            ? '[Author not reported]'
            : parsedAuthors.length === 1
              ? `${parsedAuthors[0].last}, ${parsedAuthors[0].initials}`.trim()
              : parsedAuthors
                  .slice(0, 20)
                  .map((a, i, arr) =>
                    i === arr.length - 1
                      ? `& ${a.last}, ${a.initials}`.trim()
                      : `${a.last}, ${a.initials}`.trim()
                  )
                  .join(', ');
        const volIss = ref.volume ? `${ref.volume}${ref.issue ? `(${ref.issue})` : ''}` : '';
        const segs = [
          `${auth} (${yearStr}).`,
          `${title}.`,
          venue ? `${venue}${volIss ? `, ${volIss}` : ''}${ref.pages ? `, ${ref.pages}` : ''}.` : '',
          doiPart,
        ].filter(Boolean);
        return segs.join(' ');
      }
      case 'mla': {
        const auth =
          parsedAuthors.length === 0
            ? '[Author not reported].'
            : parsedAuthors.length === 1
              ? `${parsedAuthors[0].last}${parsedAuthors[0].first ? `, ${parsedAuthors[0].first}` : ''}.`
              : `${parsedAuthors[0].last}${parsedAuthors[0].first ? `, ${parsedAuthors[0].first}` : ''}, et al.`;
        const details = [
          venue,
          ref.volume ? `vol. ${ref.volume}` : '',
          ref.issue ? `no. ${ref.issue}` : '',
          ref.year ? String(ref.year) : '',
          ref.pages ? `pp. ${ref.pages}` : '',
        ]
          .filter(Boolean)
          .join(', ');
        return `${auth} "${title}."${details ? ` ${details}.` : ''}${doiPart ? ` ${doiPart}.` : ''}`.trim();
      }
      case 'ieee': {
        const auth =
          parsedAuthors.length === 0
            ? '[Author not reported]'
            : parsedAuthors.length > 6
              ? `${parsedAuthors[0].initials} ${parsedAuthors[0].last} et al.`
              : parsedAuthors.map((a) => `${a.initials} ${a.last}`.trim()).join(', ');
        const parts = [
          `[${index}] ${auth}, "${title},"`,
          venue ? `${venue},` : '',
          ref.volume ? `vol. ${ref.volume},` : '',
          ref.issue ? `no. ${ref.issue},` : '',
          ref.pages ? `pp. ${ref.pages},` : '',
          `${yearStr}.`,
          ref.doi ? `doi: ${ref.doi.replace(/^https?:\/\/(dx\.)?doi\.org\//, '')}.` : '',
        ].filter(Boolean);
        return parts.join(' ').replace(/,\s*\./g, '.');
      }
      case 'chicago': {
        const auth =
          parsedAuthors.length === 0
            ? '[Author not reported].'
            : parsedAuthors.length === 1
              ? `${parsedAuthors[0].last}${parsedAuthors[0].first ? `, ${parsedAuthors[0].first}` : ''}.`
              : `${parsedAuthors[0].last}${parsedAuthors[0].first ? `, ${parsedAuthors[0].first}` : ''}, and ${parsedAuthors.slice(1).map((a) => `${a.first} ${a.last}`.trim()).join(', ')}.`;
        const vol = ref.volume ? ` ${ref.volume}${ref.issue ? `, no. ${ref.issue}` : ''}` : '';
        return `${auth} ${yearStr}. "${title}."${venue ? ` ${venue}${vol}` : ''}${ref.pages ? `: ${ref.pages}` : ''}.${doiPart ? ` ${doiPart}.` : ''}`.trim();
      }
      case 'harvard': {
        const auth =
          parsedAuthors.length === 0
            ? '[Author not reported]'
            : parsedAuthors.length === 1
              ? `${parsedAuthors[0].last}, ${parsedAuthors[0].initials}`
              : `${parsedAuthors[0].last}, ${parsedAuthors[0].initials} et al.`;
        return `${auth} (${yearStr}) '${title}'${venue ? `, ${venue}` : ''}${ref.volume ? `, ${ref.volume}${ref.issue ? `(${ref.issue})` : ''}` : ''}${ref.pages ? `, pp. ${ref.pages}` : ''}.${doiPart ? ` Available at: ${doiPart}` : ''}`.trim();
      }
      case 'vancouver': {
        const auth =
          parsedAuthors.length === 0
            ? '[Author not reported]'
            : parsedAuthors
                .slice(0, 6)
                .map((a) => `${a.last} ${a.initials.replace(/\.\s*/g, '')}`.trim())
                .join(', ') + (parsedAuthors.length > 6 ? ', et al.' : '');
        return `${index}. ${auth}. ${title}.${venue ? ` ${venue}.` : ''} ${yearStr}${ref.volume ? `;${ref.volume}` : ''}${ref.issue ? `(${ref.issue})` : ''}${ref.pages ? `:${ref.pages}` : ''}.${ref.doi ? ` doi:${ref.doi.replace(/^https?:\/\/(dx\.)?doi\.org\//, '')}` : ''}`.trim();
      }
    }
  }

  static formatBibliography(refs: AcademicReference[], style: CitationStyle): string {
    const ordered =
      style === 'ieee' || style === 'vancouver'
        ? refs
        : [...refs].sort((a, b) => (a.authors[0] || a.title).localeCompare(b.authors[0] || b.title));
    return ordered.map((r, i) => this.formatReference(r, style, i + 1)).join('\n\n');
  }

  static exportBibtex(refs: AcademicReference[]): string {
    return refs
      .map((r, idx) => {
        const firstAuthor = splitAuthor(r.authors[0] ?? '').last.replace(/[^a-zA-Z0-9]/g, '') || 'ref';
        const key = `${firstAuthor.toLowerCase()}${r.year ?? 'nd'}_${idx + 1}`;
        const lines = [
          `@${r.entryType}{${key},`,
          `  title = {${r.title}},`,
          r.authors.length > 0 ? `  author = {${r.authors.join(' and ')}},` : '',
          r.year ? `  year = {${r.year}},` : '',
          r.journal ? `  journal = {${r.journal}},` : '',
          r.volume ? `  volume = {${r.volume}},` : '',
          r.issue ? `  number = {${r.issue}},` : '',
          r.pages ? `  pages = {${r.pages}},` : '',
          r.publisher ? `  publisher = {${r.publisher}},` : '',
          r.doi ? `  doi = {${r.doi}},` : '',
          r.url ? `  url = {${r.url}},` : '',
          `}`,
        ].filter(Boolean);
        return lines.join('\n');
      })
      .join('\n\n');
  }

  static exportRis(refs: AcademicReference[]): string {
    const typeMap: Record<AcademicReference['entryType'], string> = {
      article: 'JOUR',
      inproceedings: 'CONF',
      book: 'BOOK',
      techreport: 'RPRT',
      misc: 'GEN',
    };
    return refs
      .map((r) => {
        const lines = [
          `TY  - ${typeMap[r.entryType] ?? 'GEN'}`,
          `TI  - ${r.title}`,
          ...r.authors.map((a) => `AU  - ${a}`),
          r.year ? `PY  - ${r.year}` : '',
          r.journal ? `JO  - ${r.journal}` : '',
          r.volume ? `VL  - ${r.volume}` : '',
          r.issue ? `IS  - ${r.issue}` : '',
          r.pages ? `SP  - ${r.pages}` : '',
          r.publisher ? `PB  - ${r.publisher}` : '',
          r.doi ? `DO  - ${r.doi}` : '',
          r.url ? `UR  - ${r.url}` : '',
          r.abstract ? `AB  - ${r.abstract.replace(/\n+/g, ' ')}` : '',
          `ER  - `,
        ].filter(Boolean);
        return lines.join('\n');
      })
      .join('\n\n');
  }

  static parseBibtex(raw: string): Array<Omit<AcademicReference, 'id' | 'userId' | 'incompleteFields' | 'duplicateOfId' | 'createdAt' | 'updatedAt'>> {
    const entries: Array<Omit<AcademicReference, 'id' | 'userId' | 'incompleteFields' | 'duplicateOfId' | 'createdAt' | 'updatedAt'>> = [];
    const blocks = raw.split(/@(?=[a-zA-Z]+\s*\{)/).map((b) => b.trim()).filter(Boolean);

    for (const block of blocks) {
      const head = block.match(/^([a-zA-Z]+)\s*\{\s*[^,]+,([\s\S]*)\}\s*$/);
      if (!head) continue;
      const rawType = head[1].toLowerCase();
      const body = head[2];
      const entryType: AcademicReference['entryType'] =
        rawType === 'article'
          ? 'article'
          : rawType === 'inproceedings' || rawType === 'conference'
            ? 'inproceedings'
            : rawType === 'book'
              ? 'book'
              : rawType === 'techreport'
                ? 'techreport'
                : 'misc';

      const field = (name: string): string => {
        const re = new RegExp(`\\b${name}\\s*=\\s*(?:\\{([^{}]*(?:\\{[^{}]*\\}[^{}]*)*)\\}|"([^"]*)"|(\\d+))`, 'i');
        const m = body.match(re);
        return (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').replace(/\s+/g, ' ').trim();
      };

      const title = field('title');
      if (!title) continue;
      const authorRaw = field('author');
      const authors = authorRaw ? authorRaw.split(/\s+and\s+/i).map((a) => a.trim()).filter(Boolean) : [];
      const yearNum = Number(field('year'));

      entries.push({
        documentId: null,
        entryType,
        title,
        authors,
        year: Number.isInteger(yearNum) && yearNum >= 1400 && yearNum <= 2100 ? yearNum : null,
        journal: field('journal') || field('booktitle'),
        volume: field('volume'),
        issue: field('number'),
        pages: field('pages'),
        publisher: field('publisher'),
        doi: field('doi'),
        url: field('url'),
        abstract: field('abstract'),
        metadataVerified: false,
      });
    }
    return entries;
  }

  static parseRis(raw: string): Array<Omit<AcademicReference, 'id' | 'userId' | 'incompleteFields' | 'duplicateOfId' | 'createdAt' | 'updatedAt'>> {
    const entries: Array<Omit<AcademicReference, 'id' | 'userId' | 'incompleteFields' | 'duplicateOfId' | 'createdAt' | 'updatedAt'>> = [];
    const records = raw.split(/\bER\s*-\s*/).map((r) => r.trim()).filter(Boolean);

    for (const rec of records) {
      let entryType: AcademicReference['entryType'] = 'article';
      let title = '';
      const authors: string[] = [];
      let year: number | null = null;
      let journal = '';
      let volume = '';
      let issue = '';
      let pages = '';
      let publisher = '';
      let doi = '';
      let url = '';
      let abstract = '';

      for (const line of rec.split(/\r?\n/)) {
        const m = line.match(/^([A-Z0-9]{2})\s*-\s*(.+)$/);
        if (!m) continue;
        const tag = m[1];
        const val = m[2].trim();
        if (tag === 'TY') {
          if (val === 'CONF') entryType = 'inproceedings';
          else if (val === 'BOOK') entryType = 'book';
          else if (val === 'RPRT') entryType = 'techreport';
          else if (val !== 'JOUR') entryType = 'misc';
        } else if ((tag === 'TI' || tag === 'T1') && !title) title = val;
        else if (tag === 'AU' || tag === 'A1') authors.push(val);
        else if (tag === 'PY' || tag === 'Y1') {
          const ym = val.match(/(\d{4})/);
          if (ym) year = Number(ym[1]);
        } else if ((tag === 'JO' || tag === 'JF' || tag === 'T2') && !journal) journal = val;
        else if (tag === 'VL') volume = val;
        else if (tag === 'IS') issue = val;
        else if (tag === 'SP') pages = pages ? `${val}-${pages}` : val;
        else if (tag === 'EP') pages = pages ? `${pages}-${val}` : val;
        else if (tag === 'PB') publisher = val;
        else if (tag === 'DO') doi = val;
        else if (tag === 'UR') url = val;
        else if (tag === 'AB') abstract = val;
      }

      if (!title) continue;
      entries.push({
        documentId: null,
        entryType,
        title,
        authors,
        year,
        journal,
        volume,
        issue,
        pages,
        publisher,
        doi,
        url,
        abstract,
        metadataVerified: false,
      });
    }
    return entries;
  }

  static newId(): string {
    return crypto.randomUUID();
  }
}
