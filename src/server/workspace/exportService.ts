import zlib from 'node:zlib';
import { CitationEngineService } from './citationService.ts';
import type { AcademicReference, CitationStyle, ExportFormat, WritingDocument } from './types.ts';

function xmlEscape(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function pdfEscape(s: string): string {
  // Convert to safe WinAnsi / ASCII printable range for Type1 Helvetica
  const safe = s
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[^\x20-\x7E]/g, ' ');
  return safe.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function wrapText(text: string, maxChars: number): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ');
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if (!w) continue;
    if ((cur + ' ' + w).trim().length <= maxChars) {
      cur = (cur + ' ' + w).trim();
    } else {
      if (cur) lines.push(cur);
      cur = w.length > maxChars ? w.slice(0, maxChars) : w;
    }
  }
  if (cur) lines.push(cur);
  return lines.length > 0 ? lines : [''];
}

/**
 * Minimal pure-Node ZIP builder using Node 22 built-in zlib.crc32 & deflateRawSync.
 * Produces valid OOXML .docx archives readable by Word, LibreOffice, Google Docs, and unzip.
 */
function buildZip(files: Array<{ name: string; content: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const uncompressed = f.content;
    const compressed = zlib.deflateRawSync(uncompressed);
    const crc = zlib.crc32(uncompressed) >>> 0;

    // Local file header (30 bytes + filename)
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4); // version needed
    lh.writeUInt16LE(0, 6); // flags
    lh.writeUInt16LE(8, 8); // deflate
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(compressed.length, 18);
    lh.writeUInt32LE(uncompressed.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);

    localParts.push(lh, nameBuf, compressed);

    // Central directory header (46 bytes + filename)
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

/**
 * DocumentExportService:
 * Generates validated exports in PDF, DOCX, Markdown, TXT, BibTeX, and RIS
 * preserving headings, sections, citations, bibliography, and basic formatting.
 */
export class DocumentExportService {
  static exportWritingDocument(params: {
    doc: WritingDocument;
    references: AcademicReference[];
    format: ExportFormat;
    citationStyle?: CitationStyle;
  }): { buffer: Buffer; mimeType: string; extension: string; filename: string } {
    const { doc, references, format, citationStyle = 'apa' } = params;
    const safeName = doc.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'naroka-mind-document';
    const bib = references.length > 0 ? CitationEngineService.formatBibliography(references, citationStyle) : '';

    if (format === 'bibtex') {
      const buf = Buffer.from(CitationEngineService.exportBibtex(references), 'utf8');
      return { buffer: buf, mimeType: 'application/x-bibtex; charset=utf-8', extension: 'bib', filename: `${safeName}.bib` };
    }

    if (format === 'ris') {
      const buf = Buffer.from(CitationEngineService.exportRis(references), 'utf8');
      return { buffer: buf, mimeType: 'application/x-research-info-systems; charset=utf-8', extension: 'ris', filename: `${safeName}.ris` };
    }

    if (format === 'markdown') {
      const md = [
        `# ${doc.title}`,
        ``,
        `> Prepared in NAROKA MIND — Beyond Papers. Into Intelligence. (${doc.docType.replace(/_/g, ' ')} · v${doc.version})`,
        ``,
        ...[...doc.sections]
          .sort((a, b) => a.order - b.order)
          .flatMap((s) => [`## ${s.heading}`, ``, s.content.trim() || '*(Section empty)*', ``]),
        ...(bib ? [`## References (${citationStyle.toUpperCase()})`, ``, bib, ``] : []),
      ].join('\n');
      return { buffer: Buffer.from(md, 'utf8'), mimeType: 'text/markdown; charset=utf-8', extension: 'md', filename: `${safeName}.md` };
    }

    if (format === 'txt') {
      const txt = [
        doc.title.toUpperCase(),
        '='.repeat(Math.min(72, doc.title.length)),
        `NAROKA MIND | ${doc.docType.replace(/_/g, ' ')} | Version ${doc.version}`,
        '',
        ...[...doc.sections]
          .sort((a, b) => a.order - b.order)
          .flatMap((s) => [s.heading, '-'.repeat(s.heading.length), s.content.trim(), '']),
        ...(bib ? [`REFERENCES (${citationStyle.toUpperCase()})`, '----------', bib, ''] : []),
      ].join('\n');
      return { buffer: Buffer.from(txt, 'utf8'), mimeType: 'text/plain; charset=utf-8', extension: 'txt', filename: `${safeName}.txt` };
    }

    if (format === 'docx') {
      const buffer = this.buildDocxBuffer(doc, bib, citationStyle);
      return {
        buffer,
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        extension: 'docx',
        filename: `${safeName}.docx`,
      };
    }

    // Default: PDF 1.4
    const buffer = this.buildPdfBuffer(doc, bib, citationStyle);
    return { buffer, mimeType: 'application/pdf', extension: 'pdf', filename: `${safeName}.pdf` };
  }

  private static buildDocxBuffer(doc: WritingDocument, bib: string, style: CitationStyle): Buffer {
    const p = (text: string, opts?: { heading?: 'Title' | 'Heading1' | 'Heading2'; italic?: boolean }) => {
      const pStyle = opts?.heading ? `<w:pPr><w:pStyle w:val="${opts.heading}"/></w:pPr>` : '';
      const rPr = opts?.italic ? '<w:rPr><w:i/></w:rPr>' : '';
      return `<w:p>${pStyle}<w:r>${rPr}<w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r></w:p>`;
    };

    const bodyParts: string[] = [
      p(doc.title, { heading: 'Title' }),
      p(`NAROKA MIND — Beyond Papers. Into Intelligence. | ${doc.docType.replace(/_/g, ' ')} | Version ${doc.version}`, { italic: true }),
    ];

    for (const sec of [...doc.sections].sort((a, b) => a.order - b.order)) {
      bodyParts.push(p(sec.heading, { heading: 'Heading1' }));
      for (const para of sec.content.split(/\n{2,}/)) {
        const cleaned = para.trim();
        if (cleaned) bodyParts.push(p(cleaned));
      }
    }

    if (bib) {
      bodyParts.push(p(`References (${style.toUpperCase()})`, { heading: 'Heading1' }));
      for (const refLine of bib.split(/\n{2,}/)) {
        if (refLine.trim()) bodyParts.push(p(refLine.trim()));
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
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:sz w:val="22"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="Heading 1"/><w:pPr><w:spacing w:before="240" w:after="100"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style>
</w:styles>`;

    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${bodyParts.join('\n    ')}
    <w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
  </w:body>
</w:document>`;

    return buildZip([
      { name: '[Content_Types].xml', content: Buffer.from(contentTypes, 'utf8') },
      { name: '_rels/.rels', content: Buffer.from(rootRels, 'utf8') },
      { name: 'word/document.xml', content: Buffer.from(documentXml, 'utf8') },
      { name: 'word/_rels/document.xml.rels', content: Buffer.from(docRels, 'utf8') },
      { name: 'word/styles.xml', content: Buffer.from(stylesXml, 'utf8') },
    ]);
  }

  private static buildPdfBuffer(doc: WritingDocument, bib: string, style: CitationStyle): Buffer {
    interface PdfLine { text: string; font: 'F1' | 'F2'; size: number; spaceAfter: number }
    const lines: PdfLine[] = [];

    for (const l of wrapText(doc.title, 58)) lines.push({ text: l, font: 'F2', size: 16, spaceAfter: 6 });
    lines.push({ text: `NAROKA MIND - Beyond Papers. Into Intelligence. (v${doc.version})`, font: 'F1', size: 9, spaceAfter: 12 });

    for (const sec of [...doc.sections].sort((a, b) => a.order - b.order)) {
      lines.push({ text: sec.heading, font: 'F2', size: 12, spaceAfter: 5 });
      for (const para of sec.content.split(/\n+/)) {
        const trimmed = para.trim();
        if (!trimmed) {
          lines.push({ text: '', font: 'F1', size: 10, spaceAfter: 6 });
          continue;
        }
        for (const wl of wrapText(trimmed, 88)) {
          lines.push({ text: wl, font: 'F1', size: 10, spaceAfter: 3 });
        }
      }
      lines.push({ text: '', font: 'F1', size: 10, spaceAfter: 6 });
    }

    if (bib) {
      lines.push({ text: `References (${style.toUpperCase()})`, font: 'F2', size: 12, spaceAfter: 5 });
      for (const ref of bib.split(/\n{2,}/)) {
        for (const wl of wrapText(ref.trim(), 86)) {
          lines.push({ text: wl, font: 'F1', size: 9, spaceAfter: 3 });
        }
        lines.push({ text: '', font: 'F1', size: 9, spaceAfter: 4 });
      }
    }

    // Paginate into US Letter (612 x 792 pt)
    const pages: PdfLine[][] = [];
    let curPage: PdfLine[] = [];
    let y = 735;
    for (const line of lines) {
      const step = line.size + line.spaceAfter;
      if (y - step < 58 && curPage.length > 0) {
        pages.push(curPage);
        curPage = [];
        y = 735;
      }
      curPage.push(line);
      y -= step;
    }
    if (curPage.length > 0 || pages.length === 0) pages.push(curPage);

    const objects: string[] = [];
    const addObj = (body: string) => {
      objects.push(body);
      return objects.length;
    };

    const catalogId = addObj(''); // placeholder 1
    const pagesId = addObj(''); // placeholder 2
    const fontRegularId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'); // 3
    const fontBoldId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>'); // 4
    const pageIds: number[] = [];

    pages.forEach((pgLines, pgIdx) => {
      const ops: string[] = ['BT'];
      let cy = 735;
      for (const ln of pgLines) {
        if (ln.text) {
          ops.push(`/${ln.font} ${ln.size} Tf`);
          ops.push(`1 0 0 1 56 ${cy} Tm`);
          ops.push(`(${pdfEscape(ln.text)}) Tj`);
        }
        cy -= ln.size + ln.spaceAfter;
      }
      ops.push(`/F1 8 Tf 1 0 0 1 56 32 Tm (Page ${pgIdx + 1} of ${pages.length} - NAROKA MIND) Tj`);
      ops.push('ET');
      const stream = ops.join('\n');
      const contentId = addObj(`<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream`);
      const pageId = addObj(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontRegularId} 0 R /F2 ${fontBoldId} 0 R >> >> /Contents ${contentId} 0 R >>`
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

    return Buffer.from(pdf, 'utf8');
  }

  static validateExport(format: ExportFormat, buffer: Buffer): { valid: boolean; reason: string; bytes: number } {
    if (!buffer || buffer.length === 0) return { valid: false, reason: 'Export buffer is empty.', bytes: 0 };
    if (format === 'pdf') {
      const head = buffer.subarray(0, 8).toString('utf8');
      const tail = buffer.subarray(Math.max(0, buffer.length - 32)).toString('utf8');
      const ok = head.startsWith('%PDF-1.') && tail.includes('%%EOF');
      return { valid: ok, reason: ok ? 'Valid PDF 1.4 structure with EOF trailer.' : 'Missing PDF header or EOF trailer.', bytes: buffer.length };
    }
    if (format === 'docx') {
      const ok = buffer.length > 100 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer.includes(Buffer.from('word/document.xml'));
      return { valid: ok, reason: ok ? 'Valid OOXML ZIP archive containing word/document.xml.' : 'Invalid DOCX ZIP structure.', bytes: buffer.length };
    }
    const text = buffer.toString('utf8').trim();
    if (format === 'bibtex') {
      const ok = text.length === 0 || text.startsWith('@');
      return { valid: ok, reason: ok ? 'Valid BibTeX output.' : 'BibTeX entry marker missing.', bytes: buffer.length };
    }
    if (format === 'ris') {
      const ok = text.length === 0 || (text.includes('TY  -') && text.includes('ER  -'));
      return { valid: ok, reason: ok ? 'Valid RIS output.' : 'RIS TY/ER markers missing.', bytes: buffer.length };
    }
    return { valid: text.length > 0, reason: text.length > 0 ? 'Valid UTF-8 text document.' : 'Empty text export.', bytes: buffer.length };
  }
}
