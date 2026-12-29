import { extractText, getDocumentProxy } from 'unpdf';
import { callJsonInteraction } from './gemini.ts';
import { isValidPdfBuffer } from './storage.ts';

export interface ExtractedPage {
  pageNumber: number;
  text: string;
}

export interface ChunkRecord {
  pageNumber: number;
  chunkIndex: number;
  content: string;
}

export async function extractPdfPagesWithOcrFallback(
  buffer: Buffer
): Promise<{
  pages: ExtractedPage[];
  extractionMethod: 'text' | 'ocr_gemini' | 'hybrid';
  pageCount: number;
}> {
  if (!buffer || buffer.length === 0 || !isValidPdfBuffer(buffer)) {
    throw new Error('This file is not a valid PDF document (missing PDF header).');
  }

  let textPages: ExtractedPage[] = [];
  let pageCount = 0;

  try {
    const pdf = await getDocumentProxy(new Uint8Array(buffer));
    pageCount = pdf.numPages;
    const result = await extractText(pdf, { mergePages: false });
    const rawList = Array.isArray(result.text) ? result.text : [String(result.text ?? '')];

    textPages = rawList.map((pageText, idx) => ({
      pageNumber: idx + 1,
      text: normalizeExtractedText(pageText ?? ''),
    }));
  } catch (err) {
    const errName = err instanceof Error ? err.name : '';
    const errMsg = err instanceof Error ? err.message : String(err);
    if (errName === 'PasswordException' || /password/i.test(errMsg)) {
      throw new Error(
        'This PDF is password-protected. Please remove the password and upload an unlocked PDF.'
      );
    }
    if (errName === 'InvalidPDFException' || /invalid pdf structure/i.test(errMsg)) {
      throw new Error(
        'This PDF appears corrupted or malformed and could not be read.'
      );
    }
    console.error('Primary PDF text extraction failed, attempting multimodal OCR fallback:', err);
  }

  const totalChars = textPages.reduce((sum, p) => sum + p.text.length, 0);
  const needsOcr = textPages.length === 0 || totalChars < Math.max(120, textPages.length * 40);

  if (needsOcr) {
    // Only send PDFs up to 14MB inline for OCR fallback
    if (buffer.length > 14 * 1024 * 1024) {
      throw new Error(
        'This scanned PDF exceeds the 14 MB limit for automated OCR. Please upload a smaller or text-searchable PDF.'
      );
    }

    const ocrResult = await callJsonInteraction<{
      pages: Array<{ pageNumber: number; text: string }>;
    }>({
      task: 'long_context',
      pdfBase64: buffer.toString('base64'),
      thinkingLevel: 'low',
      systemInstruction:
        'You are a precise academic document OCR extractor. Extract all readable text from each page of the attached PDF accurately while preserving headings, equations in readable plain notation, tables, and page numbers. Never invent content.',
      prompt:
        'Extract the full text of this academic PDF page by page. Return every page with its 1-based pageNumber and extracted text.',
      schema: {
        type: 'object',
        properties: {
          pages: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                pageNumber: { type: 'integer' },
                text: { type: 'string' },
              },
              required: ['pageNumber', 'text'],
            },
          },
        },
        required: ['pages'],
      },
    });

    const cleanedOcrPages = (ocrResult.pages ?? [])
      .map((p) => ({
        pageNumber: p.pageNumber,
        text: normalizeExtractedText(p.text ?? ''),
      }))
      .filter((p) => p.text.length > 0);

    if (cleanedOcrPages.length === 0) {
      throw new Error('Could not extract readable text from this PDF, even after OCR fallback.');
    }

    const method = totalChars > 60 ? 'hybrid' : 'ocr_gemini';
    return {
      pages: cleanedOcrPages,
      extractionMethod: method,
      pageCount: Math.max(pageCount, cleanedOcrPages.length),
    };
  }

  return {
    pages: textPages,
    extractionMethod: 'text',
    pageCount: Math.max(pageCount, textPages.length),
  };
}

export function normalizeExtractedText(input: string): string {
  return input
    .replace(/\u0000/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function chunkPages(
  pages: ExtractedPage[],
  targetSize = 1100,
  overlap = 180
): ChunkRecord[] {
  const chunks: ChunkRecord[] = [];
  const seenSignatures = new Set<string>();
  let globalIndex = 0;

  const pushUnique = (pageNumber: number, raw: string) => {
    const content = raw.trim();
    if (!content) return;
    // Normalize whitespace/case for duplicate boilerplate detection
    const sig = content.toLowerCase().replace(/\s+/g, ' ');
    if (sig.length > 80 && seenSignatures.has(sig)) {
      return;
    }
    seenSignatures.add(sig);
    chunks.push({
      pageNumber,
      chunkIndex: globalIndex++,
      content,
    });
  };

  for (const page of pages) {
    const content = page.text.trim();
    if (!content) continue;

    if (content.length <= targetSize) {
      pushUnique(page.pageNumber, content);
      continue;
    }

    let start = 0;
    while (start < content.length) {
      let end = Math.min(start + targetSize, content.length);
      if (end < content.length) {
        const lastBoundary = content.lastIndexOf(' ', end);
        if (lastBoundary > start + Math.floor(targetSize * 0.6)) {
          end = lastBoundary;
        }
      }
      const slice = content.slice(start, end).trim();
      if (slice.length > 40) {
        pushUnique(page.pageNumber, slice);
      }
      if (end >= content.length) break;
      start = Math.max(0, end - overlap);
    }
  }

  return chunks;
}
