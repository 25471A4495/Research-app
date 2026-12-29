import crypto from 'node:crypto';
import type { ExtractedPage } from '../pdf.ts';

export type CanonicalSection =
  | 'abstract'
  | 'introduction'
  | 'literature_review'
  | 'methodology'
  | 'results'
  | 'discussion'
  | 'limitations'
  | 'conclusion'
  | 'references'
  | 'appendix'
  | 'other';

export type ChunkContentType =
  | 'text'
  | 'table'
  | 'equation'
  | 'figure_caption'
  | 'references';

export interface DetectedSectionDraft {
  sectionOrder: number;
  sectionName: string;
  canonicalType: CanonicalSection;
  startPage: number;
  endPage: number;
  charCount: number;
  summary: string;
}

export interface ParentChunkDraft {
  key: string;
  sectionOrder: number;
  sectionName: string;
  canonicalSection: CanonicalSection;
  pageNumber: number;
  pageEnd: number;
  chunkIndex: number;
  chunkType: ChunkContentType;
  content: string;
  contentHash: string;
  tokenEstimate: number;
  metadata: Record<string, unknown>;
}

export interface ChildChunkDraft {
  parentKey: string;
  sectionOrder: number;
  sectionName: string;
  canonicalSection: CanonicalSection;
  pageNumber: number;
  pageEnd: number;
  chunkIndex: number;
  chunkType: ChunkContentType;
  content: string;
  contentHash: string;
  tokenEstimate: number;
  metadata: Record<string, unknown>;
}

export interface StructuredChunkResult {
  sections: DetectedSectionDraft[];
  parentChunks: ParentChunkDraft[];
  childChunks: ChildChunkDraft[];
}

export interface ChunkerOptions {
  childTargetChars?: number;
  childOverlapChars?: number;
  parentTargetChars?: number;
}

const SECTION_HEADER_RULES: Array<{ canonical: CanonicalSection; label: string; regex: RegExp }> = [
  {
    canonical: 'abstract',
    label: 'Abstract',
    regex: /^(?:(?:\d+|[IVX]+)[.)]?\s+)?(?:abstract|executive\s+summary|summary)\s*[:.—-]?$/i,
  },
  {
    canonical: 'introduction',
    label: 'Introduction',
    regex: /^(?:(?:\d+|[IVX]+)(?:\.\d+)*[.)]?\s+)?(?:introduction|overview|background\s+and\s+motivation)\s*[:.—-]?$/i,
  },
  {
    canonical: 'literature_review',
    label: 'Literature Review',
    regex: /^(?:(?:\d+|[IVX]+)(?:\.\d+)*[.)]?\s+)?(?:literature\s+review|related\s+work|prior\s+work|previous\s+studies|state\s+of\s+the\s+art|theoretical\s+background|background)\s*[:.—-]?$/i,
  },
  {
    canonical: 'methodology',
    label: 'Methodology',
    regex: /^(?:(?:\d+|[IVX]+)(?:\.\d+)*[.)]?\s+)?(?:materials?\s+and\s+methods?|methodology|methods?|proposed\s+(?:method|framework|approach|architecture|model)|experimental\s+(?:setup|design|methods?|protocol|procedure)|study\s+design|patients?\s+and\s+methods?|data\s+and\s+methodology|implementation)\s*[:.—-]?$/i,
  },
  {
    canonical: 'results',
    label: 'Results',
    regex: /^(?:(?:\d+|[IVX]+)(?:\.\d+)*[.)]?\s+)?(?:results?(?:\s+and\s+discussion)?|experimental\s+results?|empirical\s+results?|findings?|evaluation|performance\s+evaluation|observations?|outcomes?)\s*[:.—-]?$/i,
  },
  {
    canonical: 'discussion',
    label: 'Discussion',
    regex: /^(?:(?:\d+|[IVX]+)(?:\.\d+)*[.)]?\s+)?(?:discussion|analysis\s+and\s+discussion|interpretation|implications?)\s*[:.—-]?$/i,
  },
  {
    canonical: 'limitations',
    label: 'Limitations',
    regex: /^(?:(?:\d+|[IVX]+)(?:\.\d+)*[.)]?\s+)?(?:limitations?|threats?\s+to\s+validity|study\s+limitations?)\s*[:.—-]?$/i,
  },
  {
    canonical: 'conclusion',
    label: 'Conclusion',
    regex: /^(?:(?:\d+|[IVX]+)(?:\.\d+)*[.)]?\s+)?(?:conclusions?(?:\s+and\s+future\s+(?:work|directions?))?|concluding\s+remarks?|future\s+(?:work|directions?))\s*[:.—-]?$/i,
  },
  {
    canonical: 'references',
    label: 'References',
    regex: /^(?:(?:\d+|[IVX]+)(?:\.\d+)*[.)]?\s+)?(?:references|bibliography|works?\s+cited|literature\s+cited)\s*[:.—-]?$/i,
  },
  {
    canonical: 'appendix',
    label: 'Appendix',
    regex: /^(?:appendix(?:\s+[A-Z0-9]+)?|supplementary\s+(?:materials?|information|data|appendix))\s*[:.—-]?$/i,
  },
];

// Inline heading prefix e.g. "Abstract: We study..." or "1. Introduction This paper..."
const INLINE_SECTION_RULES: Array<{ canonical: CanonicalSection; label: string; regex: RegExp }> = [
  { canonical: 'abstract', label: 'Abstract', regex: /^(?:abstract)\s*[:.—-]\s+\S/i },
  { canonical: 'introduction', label: 'Introduction', regex: /^(?:1\.?\s+)?introduction\s*[:.—-]\s+\S/i },
  { canonical: 'literature_review', label: 'Literature Review', regex: /^(?:\d+\.?\s+)?(?:related\s+work|literature\s+review)\s*[:.—-]\s+\S/i },
  { canonical: 'methodology', label: 'Methodology', regex: /^(?:\d+\.?\s+)?(?:materials?\s+and\s+methods?|methodology|methods?)\s*[:.—-]\s+\S/i },
  { canonical: 'results', label: 'Results', regex: /^(?:\d+\.?\s+)?(?:results?(?:\s+and\s+discussion)?|findings?)\s*[:.—-]\s+\S/i },
  { canonical: 'discussion', label: 'Discussion', regex: /^(?:\d+\.?\s+)?discussion\s*[:.—-]\s+\S/i },
  { canonical: 'conclusion', label: 'Conclusion', regex: /^(?:\d+\.?\s+)?conclusions?\s*[:.—-]\s+\S/i },
  { canonical: 'references', label: 'References', regex: /^(?:\d+\.?\s+)?references\s*[:.—-]\s+\S/i },
  { canonical: 'appendix', label: 'Appendix', regex: /^appendix(?:\s+[A-Z0-9]+)?\s*[:.—-]\s+\S/i },
];

const TABLE_START_RE = /^\s*(?:table\s+\d+[\w.]*\s*[:.—-]|[\|┌┼])/i;
const FIGURE_START_RE = /^\s*(?:fig(?:ure)?\.?\s+\d+[\w.]*\s*[:.—-])/i;
const EQUATION_LINE_RE =
  /(?:[=≈≤≥∑∫∏√∂∇±×÷αβγδεθλμσφψωΔΣΠΩ]\s*\S|\$\$|\\\[|\\begin\{equation\}|\(\d{1,2}\)\s*$)/;
const STAT_CUE_RE =
  /(?:\bp\s*[<=>]\s*0?\.\d+|\b95%\s*ci\b|\bci\s*[:\[]|±|\b\d+(?:\.\d+)?%\b|\bsd\s*=|\bn\s*=\s*\d+|\b(?:odds|hazard)\s+ratio\b|\bcohen'?s?\s*d\b|\bauc\b|\bf1\b|\bic50\b|\bcmax\b)/i;

export function stripNullBytes(text: string): string {
  return text.replace(/\u0000/g, '');
}

export function sha256Content(text: string): string {
  const normalized = stripNullBytes(text).replace(/\s+/g, ' ').trim();
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

export function estimateChunkTokens(text: string): number {
  const trimmed = stripNullBytes(text).trim();
  if (!trimmed) return 0;
  return Math.max(1, Math.ceil(trimmed.length / 4));
}

function matchSectionHeading(line: string): { canonical: CanonicalSection; label: string } | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 96) return null;
  for (const rule of SECTION_HEADER_RULES) {
    if (rule.regex.test(trimmed)) {
      return { canonical: rule.canonical, label: trimmed.length <= 52 ? trimmed.replace(/[:.—-]+$/, '').trim() : rule.label };
    }
  }
  for (const rule of INLINE_SECTION_RULES) {
    if (rule.regex.test(trimmed)) {
      return { canonical: rule.canonical, label: rule.label };
    }
  }
  return null;
}

function classifyBlockType(block: string, canonicalSection: CanonicalSection): ChunkContentType {
  if (canonicalSection === 'references') return 'references';
  const lines = block.split('\n').filter((l) => l.trim().length > 0);
  const pipeLines = lines.filter((l) => (l.match(/\|/g)?.length ?? 0) >= 2).length;
  const tabLines = lines.filter((l) => (l.match(/\t/g)?.length ?? 0) >= 2).length;
  const numericColumnLines = lines.filter((l) => /\s{2,}\d+(?:\.\d+)?/.test(l)).length;
  if (
    TABLE_START_RE.test(block) ||
    pipeLines >= 2 ||
    tabLines >= 2 ||
    numericColumnLines >= 3
  ) {
    return 'table';
  }
  if (FIGURE_START_RE.test(block) && block.length <= 900) {
    return 'figure_caption';
  }
  const eqMatches = lines.filter((l) => EQUATION_LINE_RE.test(l)).length;
  if (eqMatches >= 1 && (block.length <= 650 || eqMatches / Math.max(1, lines.length) >= 0.4)) {
    if (/[=≈≤≥∑∫∏√∂∇]|\\\[|\$\$/.test(block)) {
      return 'equation';
    }
  }
  return 'text';
}

interface AtomicUnit {
  text: string;
  pageNumber: number;
  pageEnd: number;
  blockType: ChunkContentType;
  sectionOrder: number;
  sectionName: string;
  canonicalSection: CanonicalSection;
}

/**
 * Splits a page into paragraph/table/equation/figure-aware blocks while detecting
 * academic section transitions accurately.
 */
function parsePagesIntoUnits(pages: ExtractedPage[]): {
  sections: DetectedSectionDraft[];
  units: AtomicUnit[];
} {
  const sections: DetectedSectionDraft[] = [];
  const units: AtomicUnit[] = [];

  let currentOrder = 0;
  let currentName = 'Document Header';
  let currentCanonical: CanonicalSection = 'other';
  let currentStartPage = pages[0]?.pageNumber ?? 1;
  let currentCharCount = 0;
  let currentSample = '';

  const flushSection = (endPage: number) => {
    if (currentCharCount === 0 && sections.length > 0) return;
    sections.push({
      sectionOrder: currentOrder,
      sectionName: currentName,
      canonicalType: currentCanonical,
      startPage: currentStartPage,
      endPage: Math.max(currentStartPage, endPage),
      charCount: currentCharCount,
      summary: currentSample.replace(/\s+/g, ' ').trim().slice(0, 240),
    });
  };

  for (const page of pages) {
    const safePageNum =
      typeof page.pageNumber === 'number' && Number.isFinite(page.pageNumber) && page.pageNumber >= 1
        ? Math.floor(page.pageNumber)
        : 1;
    const rawPage = stripNullBytes(typeof page.text === 'string' ? page.text : '')
      .replace(/\r\n/g, '\n')
      .trim();
    if (!rawPage) continue;

    // Split by blank lines first to preserve table rows / equation blocks
    const rawBlocks = rawPage
      .split(/\n{2,}/)
      .map((b) => b.trim())
      .filter(Boolean);

    for (const rawBlock of rawBlocks) {
      const lines = rawBlock.split('\n').map((l) => l.trimEnd());
      let buffer: string[] = [];

      const flushBuffer = () => {
        const text = buffer.join('\n').trim();
        buffer = [];
        if (!text) return;
        const blockType = classifyBlockType(text, currentCanonical);
        units.push({
          text,
          pageNumber: safePageNum,
          pageEnd: safePageNum,
          blockType,
          sectionOrder: currentOrder,
          sectionName: currentName,
          canonicalSection: currentCanonical,
        });
        currentCharCount += text.length;
        if (currentSample.length < 240) {
          currentSample += (currentSample ? ' ' : '') + text.slice(0, 240 - currentSample.length);
        }
      };

      for (const line of lines) {
        const heading = matchSectionHeading(line);
        if (heading) {
          flushBuffer();
          if (currentCharCount > 0) {
            flushSection(safePageNum);
            currentOrder += 1;
          }
          currentName = heading.label;
          currentCanonical = heading.canonical;
          currentStartPage = safePageNum;
          currentCharCount = 0;
          currentSample = '';

          // Keep inline content if heading line had trailing text after colon
          const colonIdx = line.indexOf(':');
          if (colonIdx !== -1 && colonIdx < 32 && line.slice(colonIdx + 1).trim().length > 15) {
            buffer.push(line.slice(colonIdx + 1).trim());
          }
        } else {
          buffer.push(line);
        }
      }
      flushBuffer();
    }
  }

  const lastPage = pages[pages.length - 1]?.pageNumber ?? 1;
  if (currentCharCount > 0 || sections.length === 0) {
    flushSection(lastPage);
  }

  return { sections, units };
}

/**
 * Splits an oversized prose paragraph cleanly on sentence boundaries while keeping
 * equations/tables intact whenever they fit inside `maxChars * 1.6`.
 */
function splitOversizedText(text: string, maxChars: number, overlapChars: number): string[] {
  if (text.length <= maxChars) return [text];
  const sentences = text.match(/[^.!?\n]+(?:[.!?]+|\n|$)/g) ?? [text];
  const parts: string[] = [];
  let current = '';

  for (const rawSent of sentences) {
    const sent = rawSent.trim();
    if (!sent) continue;
    if (sent.length > maxChars) {
      if (current) {
        parts.push(current.trim());
        current = '';
      }
      let start = 0;
      const step = Math.max(100, maxChars - overlapChars);
      while (start < sent.length) {
        parts.push(sent.slice(start, start + maxChars).trim());
        if (start + maxChars >= sent.length) break;
        start += step;
      }
      continue;
    }

    if ((current ? current.length + 1 : 0) + sent.length > maxChars) {
      if (current) parts.push(current.trim());
      const tail = overlapChars > 0 ? current.slice(Math.max(0, current.length - overlapChars)).trim() : '';
      current = tail ? `${tail} ${sent}` : sent;
    } else {
      current = current ? `${current} ${sent}` : sent;
    }
  }

  if (current.trim()) parts.push(current.trim());
  return parts;
}

/**
 * Builds structure-aware parent & child chunks respecting academic section boundaries,
 * preserving tables, equations, and figure captions as atomic retrievable chunks.
 */
export function chunkDocumentStructured(
  pages: ExtractedPage[],
  options: ChunkerOptions = {}
): StructuredChunkResult {
  const childTarget = Math.max(400, Math.min(2400, options.childTargetChars ?? Number(process.env.RAG_CHUNK_SIZE || 1100)));
  const childOverlap = Math.max(0, Math.min(400, options.childOverlapChars ?? Number(process.env.RAG_CHUNK_OVERLAP || 180)));
  const parentTarget = Math.max(childTarget * 1.5, Math.min(6000, options.parentTargetChars ?? 2800));

  const { sections, units } = parsePagesIntoUnits(pages);
  if (units.length === 0) {
    return { sections, parentChunks: [], childChunks: [] };
  }

  // Group units by section so chunks never bleed across section boundaries.
  const unitsBySection = new Map<number, AtomicUnit[]>();
  for (const unit of units) {
    const list = unitsBySection.get(unit.sectionOrder) ?? [];
    list.push(unit);
    unitsBySection.set(unit.sectionOrder, list);
  }

  const parentChunks: ParentChunkDraft[] = [];
  const childChunks: ChildChunkDraft[] = [];
  let globalIndex = 0;

  for (const sec of sections) {
    const secUnits = unitsBySection.get(sec.sectionOrder) ?? [];
    if (secUnits.length === 0) continue;

    // 1. Assemble parent chunks within the section
    const sectionParents: Array<{
      parent: ParentChunkDraft;
      units: AtomicUnit[];
    }> = [];

    let pBuf: AtomicUnit[] = [];
    let pLen = 0;

    const finalizeParent = () => {
      if (pBuf.length === 0) return;
      const content = pBuf.map((u) => u.text).join('\n\n').trim();
      const firstPage = pBuf[0].pageNumber;
      const lastPage = pBuf[pBuf.length - 1].pageEnd;
      const hasTable = pBuf.some((u) => u.blockType === 'table');
      const hasEquation = pBuf.some((u) => u.blockType === 'equation');
      const hasFigure = pBuf.some((u) => u.blockType === 'figure_caption');
      const key = `p-${sec.sectionOrder}-${sectionParents.length}`;
      sectionParents.push({
        parent: {
          key,
          sectionOrder: sec.sectionOrder,
          sectionName: sec.sectionName,
          canonicalSection: sec.canonicalType,
          pageNumber: firstPage,
          pageEnd: lastPage,
          chunkIndex: globalIndex++,
          chunkType: sec.canonicalType === 'references' ? 'references' : hasTable ? 'table' : hasEquation ? 'equation' : hasFigure ? 'figure_caption' : 'text',
          content,
          contentHash: sha256Content(content),
          tokenEstimate: estimateChunkTokens(content),
          metadata: {
            hasTableCue: hasTable || /\btable\s+\d+\b/i.test(content),
            hasEquationCue: hasEquation,
            hasFigureCue: hasFigure || /\bfig(?:ure)?\.?\s+\d+\b/i.test(content),
            hasStatisticalCue: STAT_CUE_RE.test(content),
            unitCount: pBuf.length,
          },
        },
        units: [...pBuf],
      });
      pBuf = [];
      pLen = 0;
    };

    for (const u of secUnits) {
      if (pBuf.length > 0 && pLen + u.text.length + 2 > parentTarget) {
        finalizeParent();
      }
      pBuf.push(u);
      pLen += u.text.length + 2;
    }
    finalizeParent();

    // 2. Assemble child chunks inside each parent chunk
    for (const { parent, units: pUnits } of sectionParents) {
      parentChunks.push(parent);

      let cText = '';
      let cPageStart = parent.pageNumber;
      let cPageEnd = parent.pageNumber;
      let cType: ChunkContentType = 'text';

      const emitChild = (rawText: string, pageStart: number, pageEnd: number, type: ChunkContentType) => {
        const trimmed = rawText.trim();
        if (!trimmed) return;
        childChunks.push({
          parentKey: parent.key,
          sectionOrder: sec.sectionOrder,
          sectionName: sec.sectionName,
          canonicalSection: sec.canonicalType,
          pageNumber: pageStart,
          pageEnd: Math.max(pageStart, pageEnd),
          chunkIndex: globalIndex++,
          chunkType: type,
          content: trimmed,
          contentHash: sha256Content(trimmed),
          tokenEstimate: estimateChunkTokens(trimmed),
          metadata: {
            hasTableCue: type === 'table' || /\btable\s+\d+\b/i.test(trimmed),
            hasEquationCue: type === 'equation',
            hasFigureCue: type === 'figure_caption' || /\bfig(?:ure)?\.?\s+\d+\b/i.test(trimmed),
            hasStatisticalCue: STAT_CUE_RE.test(trimmed),
          },
        });
      };

      const flushProseBuffer = (carryOverlap: boolean) => {
        if (!cText.trim()) return '';
        emitChild(cText, cPageStart, cPageEnd, cType);
        const overlap =
          carryOverlap && childOverlap > 0
            ? cText.slice(Math.max(0, cText.length - childOverlap)).trim()
            : '';
        cText = '';
        return overlap;
      };

      for (const u of pUnits) {
        // Keep tables, equations, and figure captions as atomic self-contained chunks.
        if (u.blockType === 'table' || u.blockType === 'equation' || u.blockType === 'figure_caption') {
          flushProseBuffer(false);
          if (u.text.length <= childTarget * 1.8) {
            emitChild(u.text, u.pageNumber, u.pageEnd, u.blockType);
          } else {
            const slices = splitOversizedText(u.text, childTarget, childOverlap);
            for (const s of slices) emitChild(s, u.pageNumber, u.pageEnd, u.blockType);
          }
          cPageStart = u.pageEnd;
          cPageEnd = u.pageEnd;
          cType = 'text';
          continue;
        }

        if (u.text.length > childTarget) {
          flushProseBuffer(false);
          const slices = splitOversizedText(u.text, childTarget, childOverlap);
          for (const s of slices) {
            emitChild(s, u.pageNumber, u.pageEnd, u.blockType);
          }
          cPageStart = u.pageEnd;
          cPageEnd = u.pageEnd;
          continue;
        }

        if (!cText) {
          cText = u.text;
          cPageStart = u.pageNumber;
          cPageEnd = u.pageEnd;
          cType = u.blockType;
        } else if (cText.length + u.text.length + 2 <= childTarget) {
          cText = `${cText}\n\n${u.text}`;
          cPageEnd = u.pageEnd;
        } else {
          const overlap = flushProseBuffer(true);
          cText = overlap ? `${overlap}\n\n${u.text}` : u.text;
          cPageStart = u.pageNumber;
          cPageEnd = u.pageEnd;
          cType = u.blockType;
        }
      }

      flushProseBuffer(false);
    }
  }

  return { sections, parentChunks, childChunks };
}
