import zlib from 'node:zlib';
import { CitationEngineService } from '../workspace/citationService.ts';
import type { AcademicReference } from '../workspace/types.ts';
import { decodeHtmlEntities, type PaperCitationStyle } from './types.ts';

type DocBlock =
  | { type: 'heading'; level: 1 | 2 | 3; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'blockquote'; text: string }
  | { type: 'table'; rows: string[][]; hasHeader: boolean };

function xmlEscape(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function pdfEscape(s: string): string {
  const safe = s
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2022/g, '*')
    .replace(/[^\x20-\x7E]/g, ' ');
  return safe.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function stripTags(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<\s*br\s*\/?\s*>/gi, ' ')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

function wrapText(text: string, maxChars: number): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [''];
  const words = cleaned.split(' ');
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if (!w) continue;
    if ((cur + ' ' + w).trim().length <= maxChars) {
      cur = (cur + ' ' + w).trim();
    } else {
      if (cur) lines.push(cur);
      if (w.length > maxChars) {
        let rest = w;
        while (rest.length > maxChars) {
          lines.push(rest.slice(0, maxChars));
          rest = rest.slice(maxChars);
        }
        cur = rest;
      } else {
        cur = w;
      }
    }
  }
  if (cur) lines.push(cur);
  return lines.length > 0 ? lines : [''];
}

/**
 * Parses sanitized academic HTML into ordered structural blocks
 * preserving headings, paragraphs, bullet/numbered lists, blockquotes, and tables.
 */
function parseHtmlBlocks(html: string): DocBlock[] {
  if (!html || !html.trim()) return [];
  const blocks: DocBlock[] = [];

  const tokenRe =
    /<(h[1-4]|p|ul|ol|blockquote|table|div)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(html)) !== null) {
    const gap = stripTags(html.slice(lastIndex, match.index));
    if (gap) blocks.push({ type: 'paragraph', text: gap });
    lastIndex = tokenRe.lastIndex;

    const tag = match[1].toLowerCase();
    const inner = match[2];

    if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4') {
      const text = stripTags(inner);
      if (text) {
        const level: 1 | 2 | 3 = tag === 'h1' ? 1 : tag === 'h2' ? 2 : 3;
        blocks.push({ type: 'heading', level, text });
      }
    } else if (tag === 'ul' || tag === 'ol') {
      const items: string[] = [];
      const liRe = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
      let li: RegExpExecArray | null;
      while ((li = liRe.exec(inner)) !== null) {
        const t = stripTags(li[1]);
        if (t) items.push(t);
      }
      if (items.length > 0) {
        blocks.push({ type: 'list', ordered: tag === 'ol', items });
      }
    } else if (tag === 'table') {
      const rows: string[][] = [];
      let hasHeader = /<thead\b|<th\b/i.test(inner);
      const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
      let tr: RegExpExecArray | null;
      while ((tr = trRe.exec(inner)) !== null) {
        const cells: string[] = [];
        const cellRe = /<(th|td)\b[^>]*>([\s\S]*?)<\/\1>/gi;
        let cell: RegExpExecArray | null;
        while ((cell = cellRe.exec(tr[1])) !== null) {
          cells.push(stripTags(cell[2]));
        }
        if (cells.length > 0) rows.push(cells);
      }
      if (rows.length > 0) {
        const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 1);
        const normalized = rows.map((r) =>
          r.length < maxCols ? [...r, ...Array(maxCols - r.length).fill('')] : r
        );
        if (normalized.length === 1) hasHeader = hasHeader;
        blocks.push({ type: 'table', rows: normalized, hasHeader });
      }
    } else if (tag === 'blockquote') {
      const text = stripTags(inner);
      if (text) blocks.push({ type: 'blockquote', text });
    } else {
      const text = stripTags(inner);
      if (text) blocks.push({ type: 'paragraph', text });
    }
  }

  const tail = stripTags(html.slice(lastIndex));
  if (tail) blocks.push({ type: 'paragraph', text: tail });

  return blocks;
}

function buildZip(files: Array<{ name: string; content: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const uncompressed = f.content;
    const compressed = zlib.deflateRawSync(uncompressed);
    const crc = zlib.crc32(uncompressed) >>> 0;

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(compressed.length, 18);
    lh.writeUInt32LE(uncompressed.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    localParts.push(lh, nameBuf, compressed);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(0, 12);
    ch.writeUInt16LE(0, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(compressed.length, 20);
    ch.writeUInt32LE(uncompressed.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    centralParts.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

export interface PaperExportInput {
  paper: {
    title: string;
    domain: string;
    topic: string;
    paperType: string;
    keywords: string[];
    activeVersion: number;
    status: string;
  };
  sections: Array<{
    sectionKey: string;
    heading: string;
    contentHtml: string;
    sectionOrder: number;
  }>;
  references: AcademicReference[];
  citationStyle: PaperCitationStyle;
}

export function exportResearchPaperDocx(input: PaperExportInput): {
  buffer: Buffer;
  filename: string;
  mimeType: string;
} {
  const safeName =
    input.paper.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60) || 'research-paper';

  const p = (
    text: string,
    opts?: {
      style?: 'Title' | 'Heading1' | 'Heading2' | 'Heading3' | 'Normal';
      italic?: boolean;
      bold?: boolean;
      indentTwips?: number;
      spaceAfter?: number;
      borderLeft?: boolean;
    }
  ) => {
    const pPrParts: string[] = [];
    if (opts?.style && opts.style !== 'Normal') pPrParts.push(`<w:pStyle w:val="${opts.style}"/>`);
    if (opts?.indentTwips) pPrParts.push(`<w:ind w:left="${opts.indentTwips}"/>`);
    if (opts?.spaceAfter !== undefined) pPrParts.push(`<w:spacing w:after="${opts.spaceAfter}"/>`);
    if (opts?.borderLeft) {
      pPrParts.push(
        `<w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="FF7518"/></w:pBdr>`
      );
    }
    const pPr = pPrParts.length > 0 ? `<w:pPr>${pPrParts.join('')}</w:pPr>` : '';
    const rPrParts: string[] = [];
    if (opts?.bold) rPrParts.push('<w:b/>');
    if (opts?.italic) rPrParts.push('<w:i/>');
    const rPr = rPrParts.length > 0 ? `<w:rPr>${rPrParts.join('')}</w:rPr>` : '';
    return `<w:p>${pPr}<w:r>${rPr}<w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r></w:p>`;
  };

  const renderTable = (rows: string[][], hasHeader: boolean): string => {
    const colCount = rows[0]?.length || 1;
    const totalWidth = 9360; // 6.5 in printable area on US Letter w/ 1 in margins
    const colWidth = Math.floor(totalWidth / colCount);
    const grid = Array.from({ length: colCount }, () => `<w:gridCol w:w="${colWidth}"/>`).join('');

    const tblRows = rows
      .map((row, rIdx) => {
        const isHdr = hasHeader && rIdx === 0;
        const cells = row
          .map((cell) => {
            const shading = isHdr ? '<w:shd w:val="clear" w:color="auto" w:fill="F3F4F6"/>' : '';
            const tcPr = `<w:tcPr><w:tcW w:w="${colWidth}" w:type="dxa"/>${shading}<w:tcMar><w:top w:w="80" w:type="dxa"/><w:left w:w="120" w:type="dxa"/><w:bottom w:w="80" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tcMar></w:tcPr>`;
            const rPr = isHdr ? '<w:rPr><w:b/><w:sz w:val="20"/></w:rPr>' : '<w:rPr><w:sz w:val="20"/></w:rPr>';
            return `<w:tc>${tcPr}<w:p><w:r>${rPr}<w:t xml:space="preserve">${xmlEscape(cell)}</w:t></w:r></w:p></w:tc>`;
          })
          .join('');
        return `<w:tr>${cells}</w:tr>`;
      })
      .join('\n      ');

    return `<w:tbl>
      <w:tblPr>
        <w:tblW w:w="${totalWidth}" w:type="dxa"/>
        <w:tblBorders>
          <w:top w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>
          <w:left w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>
          <w:bottom w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>
          <w:right w:val="single" w:sz="6" w:space="0" w:color="CBD5E1"/>
          <w:insideH w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/>
          <w:insideV w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/>
        </w:tblBorders>
      </w:tblPr>
      <w:tblGrid>${grid}</w:tblGrid>
      ${tblRows}
    </w:tbl>
    ${p('', { spaceAfter: 80 })}`;
  };

  const bodyParts: string[] = [
    p(input.paper.title, { style: 'Title', spaceAfter: 80 }),
    p(
      `${input.paper.paperType.replace(/_/g, ' ').toUpperCase()} | Domain: ${input.paper.domain} | v${input.paper.activeVersion} | NAROKA MIND`,
      { italic: true, spaceAfter: 160 }
    ),
  ];

  if (input.paper.keywords.length > 0) {
    bodyParts.push(p(`Keywords: ${input.paper.keywords.join(', ')}`, { italic: true, spaceAfter: 140 }));
  }

  const orderedSections = [...input.sections].sort((a, b) => a.sectionOrder - b.sectionOrder);
  const bibText =
    input.references.length > 0
      ? CitationEngineService.formatBibliography(input.references, input.citationStyle)
      : '';

  for (const sec of orderedSections) {
    if (sec.sectionKey === 'title') continue;
    if (sec.sectionKey === 'references') continue;
    const blocks = parseHtmlBlocks(sec.contentHtml);
    if (blocks.length === 0) continue;

    bodyParts.push(p(sec.heading, { style: 'Heading1' }));
    for (const blk of blocks) {
      if (blk.type === 'heading') {
        bodyParts.push(
          p(blk.text, { style: blk.level === 1 ? 'Heading2' : 'Heading3', bold: true })
        );
      } else if (blk.type === 'paragraph') {
        bodyParts.push(p(blk.text, { spaceAfter: 100 }));
      } else if (blk.type === 'blockquote') {
        bodyParts.push(p(blk.text, { italic: true, indentTwips: 480, borderLeft: true, spaceAfter: 100 }));
      } else if (blk.type === 'list') {
        blk.items.forEach((item, idx) => {
          const prefix = blk.ordered ? `${idx + 1}. ` : '• ';
          bodyParts.push(p(`${prefix}${item}`, { indentTwips: 360, spaceAfter: 50 }));
        });
      } else if (blk.type === 'table') {
        bodyParts.push(renderTable(blk.rows, blk.hasHeader));
      }
    }
  }

  if (bibText) {
    bodyParts.push(p(`References (${input.citationStyle.toUpperCase()})`, { style: 'Heading1' }));
    for (const refLine of bibText.split(/\n{2,}/)) {
      const cleaned = refLine.trim();
      if (cleaned) bodyParts.push(p(cleaned, { indentTwips: 240, spaceAfter: 80 }));
    }
  }

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/></w:rPr><w:pPr><w:spacing w:line="276" w:lineRule="auto"/></w:pPr></w:style>
  <w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:rPr><w:b/><w:sz w:val="36"/><w:color w:val="111827"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="Heading 1"/><w:pPr><w:spacing w:before="240" w:after="100"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/><w:color w:val="C2410C"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="Heading 2"/><w:pPr><w:spacing w:before="180" w:after="80"/></w:pPr><w:rPr><w:b/><w:sz w:val="24"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="Heading 3"/><w:pPr><w:spacing w:before="140" w:after="60"/></w:pPr><w:rPr><w:b/><w:sz w:val="22"/></w:rPr></w:style>
</w:styles>`;

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${bodyParts.join('\n    ')}
    <w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
  </w:body>
</w:document>`;

  const buffer = buildZip([
    { name: '[Content_Types].xml', content: Buffer.from(contentTypes, 'utf8') },
    { name: '_rels/.rels', content: Buffer.from(rootRels, 'utf8') },
    { name: 'word/document.xml', content: Buffer.from(documentXml, 'utf8') },
    { name: 'word/_rels/document.xml.rels', content: Buffer.from(docRels, 'utf8') },
    { name: 'word/styles.xml', content: Buffer.from(stylesXml, 'utf8') },
  ]);

  return {
    buffer,
    filename: `${safeName}.docx`,
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  };
}

type PdfDrawCmd =
  | { kind: 'text'; text: string; font: 'F1' | 'F2'; size: number; x: number; y: number }
  | { kind: 'rect'; x: number; y: number; w: number; h: number; fillGray?: number; strokeGray?: number };

export function exportResearchPaperPdf(input: PaperExportInput): {
  buffer: Buffer;
  filename: string;
  mimeType: string;
} {
  const safeName =
    input.paper.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60) || 'research-paper';

  const PAGE_W = 612;
  const PAGE_H = 792;
  const MARGIN_X = 54;
  const CONTENT_W = PAGE_W - MARGIN_X * 2; // 504 pt
  const TOP_Y = 740;
  const BOTTOM_Y = 58;

  const pages: PdfDrawCmd[][] = [[]];
  let curPage = pages[0];
  let y = TOP_Y;

  const ensureSpace = (needed: number) => {
    if (y - needed < BOTTOM_Y) {
      curPage = [];
      pages.push(curPage);
      y = TOP_Y;
    }
  };

  const pushTextLine = (
    text: string,
    opts: { font?: 'F1' | 'F2'; size?: number; indent?: number; spaceAfter?: number } = {}
  ) => {
    const font = opts.font ?? 'F1';
    const size = opts.size ?? 10;
    const indent = opts.indent ?? 0;
    const spaceAfter = opts.spaceAfter ?? 4;
    ensureSpace(size + spaceAfter);
    curPage.push({ kind: 'text', text, font, size, x: MARGIN_X + indent, y });
    y -= size + spaceAfter;
  };

  const drawParagraph = (
    text: string,
    opts: { font?: 'F1' | 'F2'; size?: number; indent?: number; spaceAfter?: number; maxChars?: number } = {}
  ) => {
    const size = opts.size ?? 10;
    const indent = opts.indent ?? 0;
    const approxChars = opts.maxChars ?? Math.max(24, Math.floor((CONTENT_W - indent) / (size * 0.51)));
    const lines = wrapText(text, approxChars);
    lines.forEach((ln, idx) => {
      pushTextLine(ln, {
        font: opts.font,
        size,
        indent,
        spaceAfter: idx === lines.length - 1 ? opts.spaceAfter ?? 7 : 3,
      });
    });
  };

  const drawTable = (rows: string[][], hasHeader: boolean) => {
    const colCount = rows[0]?.length || 1;
    const colW = CONTENT_W / colCount;
    const fontSize = colCount >= 5 ? 8 : 8.5;
    const charsPerCell = Math.max(10, Math.floor((colW - 12) / (fontSize * 0.53)));

    rows.forEach((row, rIdx) => {
      const wrappedCells = row.map((cell) => wrapText(cell, charsPerCell));
      const maxLines = wrappedCells.reduce((m, c) => Math.max(m, c.length), 1);
      const rowH = maxLines * (fontSize + 3) + 10;
      ensureSpace(rowH + 4);

      const topY = y + fontSize;
      const rectY = topY - rowH;
      const isHdr = hasHeader && rIdx === 0;

      for (let cIdx = 0; cIdx < colCount; cIdx++) {
        const cx = MARGIN_X + cIdx * colW;
        curPage.push({
          kind: 'rect',
          x: cx,
          y: rectY,
          w: colW,
          h: rowH,
          fillGray: isHdr ? 0.93 : undefined,
          strokeGray: 0.72,
        });
        const cellLines = wrappedCells[cIdx] ?? [''];
        cellLines.forEach((line, lIdx) => {
          curPage.push({
            kind: 'text',
            text: line,
            font: isHdr ? 'F2' : 'F1',
            size: fontSize,
            x: cx + 5,
            y: topY - 11 - lIdx * (fontSize + 3),
          });
        });
      }

      y -= rowH;
    });

    y -= 10;
  };

  // Header / Title Block
  drawParagraph(input.paper.title, { font: 'F2', size: 17, spaceAfter: 8 });
  drawParagraph(
    `${input.paper.paperType.replace(/_/g, ' ').toUpperCase()} | Domain: ${input.paper.domain} | v${input.paper.activeVersion} | NAROKA MIND`,
    { font: 'F1', size: 8.5, spaceAfter: 6 }
  );
  if (input.paper.keywords.length > 0) {
    drawParagraph(`Keywords: ${input.paper.keywords.join(', ')}`, {
      font: 'F1',
      size: 9,
      spaceAfter: 10,
    });
  }
  curPage.push({ kind: 'rect', x: MARGIN_X, y: y + 4, w: CONTENT_W, h: 1, fillGray: 0.75 });
  y -= 12;

  const orderedSections = [...input.sections].sort((a, b) => a.sectionOrder - b.sectionOrder);
  const bibText =
    input.references.length > 0
      ? CitationEngineService.formatBibliography(input.references, input.citationStyle)
      : '';

  for (const sec of orderedSections) {
    if (sec.sectionKey === 'title' || sec.sectionKey === 'references') continue;
    const blocks = parseHtmlBlocks(sec.contentHtml);
    if (blocks.length === 0) continue;

    ensureSpace(32);
    pushTextLine(sec.heading, { font: 'F2', size: 12.5, spaceAfter: 6 });

    for (const blk of blocks) {
      if (blk.type === 'heading') {
        drawParagraph(blk.text, {
          font: 'F2',
          size: blk.level === 1 ? 11 : 10,
          spaceAfter: 5,
        });
      } else if (blk.type === 'paragraph') {
        drawParagraph(blk.text, { font: 'F1', size: 10, spaceAfter: 7 });
      } else if (blk.type === 'blockquote') {
        drawParagraph(blk.text, { font: 'F1', size: 9.5, indent: 18, spaceAfter: 7 });
      } else if (blk.type === 'list') {
        blk.items.forEach((item, idx) => {
          const marker = blk.ordered ? `${idx + 1}. ` : '* ';
          drawParagraph(`${marker}${item}`, { font: 'F1', size: 10, indent: 16, spaceAfter: 4 });
        });
        y -= 3;
      } else if (blk.type === 'table') {
        drawTable(blk.rows, blk.hasHeader);
      }
    }
    y -= 6;
  }

  if (bibText) {
    ensureSpace(36);
    pushTextLine(`References (${input.citationStyle.toUpperCase()})`, { font: 'F2', size: 12.5, spaceAfter: 6 });
    for (const ref of bibText.split(/\n{2,}/)) {
      const cleaned = ref.trim();
      if (cleaned) drawParagraph(cleaned, { font: 'F1', size: 9, indent: 10, spaceAfter: 6 });
    }
  }

  // Build PDF 1.4 objects
  const objects: string[] = [];
  const addObj = (body: string) => {
    objects.push(body);
    return objects.length;
  };

  const catalogId = addObj('');
  const pagesId = addObj('');
  const fontRegularId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const fontBoldId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');
  const pageIds: number[] = [];

  pages.forEach((cmds, pgIdx) => {
    const ops: string[] = [];
    for (const cmd of cmds) {
      if (cmd.kind === 'rect') {
        ops.push('q');
        if (cmd.fillGray !== undefined) ops.push(`${cmd.fillGray} g`);
        if (cmd.strokeGray !== undefined) ops.push(`0.5 w ${cmd.strokeGray} G`);
        ops.push(`${cmd.x.toFixed(1)} ${cmd.y.toFixed(1)} ${cmd.w.toFixed(1)} ${cmd.h.toFixed(1)} re`);
        if (cmd.fillGray !== undefined && cmd.strokeGray !== undefined) ops.push('B');
        else if (cmd.fillGray !== undefined) ops.push('f');
        else ops.push('S');
        ops.push('Q');
      }
    }
    ops.push('BT');
    ops.push('0 g');
    for (const cmd of cmds) {
      if (cmd.kind === 'text') {
        ops.push(`/${cmd.font} ${cmd.size} Tf`);
        ops.push(`1 0 0 1 ${cmd.x.toFixed(1)} ${cmd.y.toFixed(1)} Tm`);
        ops.push(`(${pdfEscape(cmd.text)}) Tj`);
      }
    }
    ops.push(
      `/F1 8 Tf 1 0 0 1 ${MARGIN_X} 28 Tm (Page ${pgIdx + 1} of ${pages.length} - NAROKA MIND Research Paper Studio) Tj`
    );
    ops.push('ET');

    const stream = ops.join('\n');
    const contentId = addObj(
      `<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream`
    );
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 ${fontRegularId} 0 R /F2 ${fontBoldId} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    pageIds.push(pageId);
  });

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  objects.forEach((body, idx) => {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += `${idx + 1} 0 obj\n${body}\nendobj\n`;
  });

  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return {
    buffer: Buffer.from(pdf, 'utf8'),
    filename: `${safeName}.pdf`,
    mimeType: 'application/pdf',
  };
}
