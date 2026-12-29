import express, { type Response } from 'express';
import multer from 'multer';
import { extractText, getDocumentProxy } from 'unpdf';
import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import { documentChunks, documents } from '../../db/schema.ts';
import { requireAuth, type AuthRequest } from '../../middleware/auth.ts';
import {
  cosineSimilarity,
  embedMultimodalInput,
  embedTexts,
  formatGeminiError,
  getAudioGeminiClient,
  getGeminiClient,
} from '../gemini.ts';
import { normalizeExtractedText } from '../pdf.ts';
import { isValidPdfBuffer } from '../storage.ts';
import {
  isDailyQuotaError,
  isModelQuotaExhausted,
  isRateLimitError,
  isRetryableError,
  isTimeoutError,
  markModelQuotaExhausted,
  markModelTransientTimeout,
  retryWithBackoff,
  withTimeout,
} from '../perf/resilience.ts';
import { estimateTokens } from '../perf/modelRouter.ts';
import { recordTelemetry, requestTrace } from '../perf/telemetry.ts';
import { runLiveWebSearch } from '../search/liveSearchService.ts';

export const studioRouter = express.Router();
studioRouter.use(requireAuth);

const uploadMemory = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
});

const SUPPORTED_DOC_MIMES: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

const SUPPORTED_AUDIO_MIMES = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/m4a',
  'audio/x-m4a',
  'audio/flac',
]);

const SUPPORTED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']);

function inferExtension(filename: string): string {
  const idx = filename.lastIndexOf('.');
  return idx >= 0 ? filename.slice(idx).toLowerCase() : '';
}

function normalizeAudioMime(rawMime: string, filename: string): string {
  const base = rawMime.split(';')[0].trim().toLowerCase();
  if (SUPPORTED_AUDIO_MIMES.has(base)) {
    return base === 'audio/mpeg' ? 'audio/mp3' : base === 'audio/x-wav' ? 'audio/wav' : base;
  }
  const ext = inferExtension(filename);
  const map: Record<string, string> = {
    '.mp3': 'audio/mp3',
    '.wav': 'audio/wav',
    '.webm': 'audio/webm',
    '.ogg': 'audio/ogg',
    '.m4a': 'audio/mp4',
    '.mp4': 'audio/mp4',
    '.flac': 'audio/flac',
  };
  return map[ext] ?? 'audio/webm';
}

function sendError(res: Response, err: unknown, fallbackStatus = 500, explicitCode?: string) {
  const msg = formatGeminiError(err);
  const lower = msg.toLowerCase();
  const isTimeout = isTimeoutError(err) || lower.includes('timed out');
  const isQuota = isRateLimitError(err) || lower.includes('quota') || lower.includes('rate limit');
  const isApiKey = lower.includes('api key') || lower.includes('gemini_api_key is not set');
  const isUnreadable =
    lower.includes('password-protected') ||
    lower.includes('corrupted') ||
    lower.includes('not a valid pdf') ||
    lower.includes('no readable text');

  const status = isQuota
    ? 429
    : isApiKey
      ? 403
      : isTimeout
        ? 504
        : isUnreadable
          ? 422
          : fallbackStatus;
  const code =
    explicitCode ??
    (isQuota
      ? 'AI_QUOTA_EXCEEDED'
      : isApiKey
        ? 'AI_CONFIG_ERROR'
        : isTimeout
          ? 'AI_TIMEOUT'
          : isUnreadable
            ? 'PDF_UNREADABLE'
            : status === 413
              ? 'FILE_TOO_LARGE'
              : 'ANALYSIS_FAILED');
  res.status(status).json({
    error: msg,
    code,
    retryable: status === 429 || status === 504 || status >= 500,
    requestId: requestTrace.getStore()?.requestId,
  });
}

// ============================================================
// 1. MULTI-PROVIDER LIVE WEB SEARCH (arXiv, OpenAlex, PubMed, Wikipedia + grounded synthesis)
// ============================================================
const webSearchSchema = z.object({
  query: z.string().trim().min(2).max(1200),
  focus: z.enum(['general', 'academic', 'recent_news', 'benchmarks']).optional().default('general'),
  maxResults: z.number().int().min(3).max(12).optional(),
  synthesize: z.boolean().optional(),
  skipCache: z.boolean().optional(),
});

studioRouter.post('/web-search', async (req: AuthRequest, res: Response) => {
  const parsed = webSearchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please provide a search query (2–1200 characters).' });
    return;
  }

  const controller = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) controller.abort();
  };
  req.on('close', onClose);

  try {
    const result = await runLiveWebSearch({
      query: parsed.data.query,
      focus: parsed.data.focus,
      maxResults: parsed.data.maxResults,
      synthesize: parsed.data.synthesize,
      skipCache: parsed.data.skipCache,
      signal: controller.signal,
    });
    res.json(result);
  } catch (err) {
    if (controller.signal.aborted) return;
    sendError(res, err);
  } finally {
    req.off('close', onClose);
  }
});

// ============================================================
// 2. AUDIO TRANSCRIPTION (gemini-3.5-transcribe on v1beta)
// ============================================================
studioRouter.post(
  '/transcribe-audio',
  uploadMemory.single('audio'),
  async (req: AuthRequest, res: Response) => {
    const file = req.file;
    if (!file || !file.buffer || file.buffer.length === 0) {
      res.status(400).json({ error: 'Please upload or record an audio file.' });
      return;
    }

    const mimeType = normalizeAudioMime(file.mimetype || '', file.originalname || 'recording.webm');
    const promptText =
      typeof req.body?.prompt === 'string' && req.body.prompt.trim().length > 0
        ? req.body.prompt.trim().slice(0, 600)
        : 'Transcribe this audio accurately. Include speaker labels if multiple speakers are audible, and preserve technical terms.';

    const start = Date.now();
    try {
      const audioAi = getAudioGeminiClient();
      const base64Audio = file.buffer.toString('base64');

      const interaction = await withTimeout(
        audioAi.interactions.create({
          model: 'gemini-3.5-transcribe',
          input: [
            {
              type: 'audio',
              data: base64Audio,
              mime_type: mimeType,
            },
            {
              type: 'text',
              text: promptText,
            },
          ],
          store: false,
        }),
        90_000,
        'studio:transcribe_audio'
      );

      const transcript = (interaction.output_text ?? '').trim();
      if (!transcript) {
        res.status(422).json({ error: 'No speech was detected in the uploaded audio.' });
        return;
      }

      recordTelemetry({
        category: 'llm',
        operation: 'studio:transcribe_audio',
        model: 'gemini-3.5-transcribe',
        latencyMs: Date.now() - start,
        outputTokensEst: estimateTokens(transcript),
        status: 'ok',
      });

      res.json({
        transcript,
        filename: file.originalname,
        mimeType,
        sizeBytes: file.size,
        modelUsed: 'gemini-3.5-transcribe',
      });
    } catch (err) {
      recordTelemetry({
        category: 'llm',
        operation: 'studio:transcribe_audio',
        model: 'gemini-3.5-transcribe',
        latencyMs: Date.now() - start,
        status: 'error',
        errorMessage: err instanceof Error ? err.message : String(err),
      });
      sendError(res, err);
    }
  }
);

// ============================================================
// 3. MULTI-FORMAT DOCUMENT & FILE ANALYZER (.pdf/.docx/.xlsx/.pptx)
// ============================================================
studioRouter.post('/analyze-file', (req: AuthRequest, res: Response) => {
  req.setTimeout(180_000);
  res.setTimeout(180_000);

  uploadMemory.single('file')(req, res, async (uploadErr: unknown) => {
    const requestId = requestTrace.getStore()?.requestId ?? null;
    if (uploadErr) {
      if (uploadErr instanceof multer.MulterError) {
        if (uploadErr.code === 'LIMIT_FILE_SIZE') {
          res.status(413).json({
            error: 'File exceeds the 20 MB limit for Document Analyzer. Try a smaller file or upload large PDFs in My Research.',
            code: 'FILE_TOO_LARGE',
            retryable: false,
            requestId,
          });
          return;
        }
        res.status(400).json({
          error: `Upload validation error: ${uploadErr.message}`,
          code: 'UPLOAD_ERROR',
          retryable: false,
          requestId,
        });
        return;
      }
      sendError(res, uploadErr, 400, 'UPLOAD_ERROR');
      return;
    }

    const file = req.file;
    if (!file || !file.buffer || file.buffer.length === 0) {
      res.status(400).json({
        error: 'Please upload a non-empty .pdf, .docx, .xlsx, or .pptx file.',
        code: 'MISSING_FILE',
        retryable: false,
        requestId,
      });
      return;
    }

    const ext = inferExtension(file.originalname || '');
    const allowedMimes = new Set(Object.values(SUPPORTED_DOC_MIMES));
    const resolvedMime =
      SUPPORTED_DOC_MIMES[ext] ??
      (allowedMimes.has(file.mimetype) ? file.mimetype : null);

    if (!resolvedMime) {
      res.status(400).json({
        error: 'Unsupported file type. Please upload PDF (.pdf), Word (.docx), Excel (.xlsx), or PowerPoint (.pptx).',
        code: 'UNSUPPORTED_FILE_TYPE',
        retryable: false,
        requestId,
      });
      return;
    }

    const isPdf = resolvedMime === 'application/pdf';
    if (isPdf && !isValidPdfBuffer(file.buffer)) {
      res.status(400).json({
        error: 'This file is not a valid PDF document (missing %PDF header). Please choose a genuine PDF file.',
        code: 'INVALID_PDF',
        retryable: false,
        requestId,
      });
      return;
    }

    const userQuestion =
      typeof req.body?.question === 'string' && req.body.question.trim()
        ? req.body.question.trim().slice(0, 1200)
        : 'Summarize the key points, extract structured data/metrics/entities, and list actionable takeaways grounded strictly in this file.';

    const start = Date.now();
    const primaryModel = process.env.GEMINI_HEAVY_MODEL?.trim() || 'gemini-3.5-flash-lite';
    const fallbackModel =
      primaryModel === 'gemini-3.5-flash-lite' ? 'gemini-helium' : 'gemini-3.5-flash-lite';

    // Fast path for PDFs: extract text locally first (~0.7s) to avoid sending multi-MB raw binaries to Gemini.
    let extractedPdfText = '';
    let extractionMode: 'text' | 'multimodal_pdf' | 'multimodal_office' = isPdf
      ? 'multimodal_pdf'
      : 'multimodal_office';
    let pdfPageCount = 0;

    if (isPdf) {
      try {
        const pdf = await getDocumentProxy(new Uint8Array(file.buffer));
        pdfPageCount = pdf.numPages;
        const result = await extractText(pdf, { mergePages: false });
        const rawList = Array.isArray(result.text) ? result.text : [String(result.text ?? '')];
        const pages = rawList
          .map((t, i) => ({
            pageNumber: i + 1,
            text: normalizeExtractedText(t ?? ''),
          }))
          .filter((p) => p.text.length > 0);
        const totalChars = pages.reduce((sum, p) => sum + p.text.length, 0);

        // Only use text-first fast path when PDF has meaningful embedded text (not a scanned image PDF)
        if (pages.length > 0 && totalChars >= Math.max(120, pages.length * 40)) {
          extractedPdfText = pages
            .map((p) => `[Page ${p.pageNumber}]\n${p.text}`)
            .join('\n\n')
            .slice(0, 52_000);
          extractionMode = 'text';
        }
      } catch (extractErr) {
        const errName = extractErr instanceof Error ? extractErr.name : '';
        const errMsg = extractErr instanceof Error ? extractErr.message : String(extractErr);
        if (errName === 'PasswordException' || /password/i.test(errMsg)) {
          res.status(422).json({
            error: 'This PDF is password-protected. Please remove the password and upload an unlocked PDF.',
            code: 'PDF_PASSWORD_PROTECTED',
            retryable: false,
            requestId,
          });
          return;
        }
        if (errName === 'InvalidPDFException' || /invalid pdf structure/i.test(errMsg)) {
          res.status(422).json({
            error: 'This PDF appears corrupted or malformed and could not be read.',
            code: 'PDF_CORRUPTED',
            retryable: false,
            requestId,
          });
          return;
        }
        console.warn('[studio:analyze_file] Local PDF text extraction failed; falling back to multimodal PDF:', {
          requestId,
          message: errMsg,
        });
      }

      if (extractionMode === 'multimodal_pdf' && file.buffer.length > 14 * 1024 * 1024) {
        res.status(422).json({
          error: 'This scanned PDF exceeds the 14 MB limit for OCR analysis. Please upload a smaller or text-searchable PDF.',
          code: 'SCANNED_PDF_TOO_LARGE',
          retryable: false,
          requestId,
        });
        return;
      }
    }

    const schema = {
      type: 'object',
      properties: {
        summary: {
          type: 'string',
          description: 'Concise executive summary grounded in the uploaded file.',
        },
        keyPoints: {
          type: 'array',
          items: { type: 'string' },
          description: '5 to 8 concrete findings or takeaways from the document.',
        },
        structuredData: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              label: { type: 'string' },
              value: { type: 'string' },
            },
            required: ['label', 'value'],
          },
          description: 'Extracted metrics, dates, tables, entities, or slide/sheet facts.',
        },
        directAnswer: {
          type: 'string',
          description: 'Direct, well-grounded answer to the user question.',
        },
      },
      required: ['summary', 'keyPoints', 'structuredData', 'directAnswer'],
    };

    const ai = getGeminiClient();
    const requestInput =
      extractionMode === 'text'
        ? `Analyze the extracted text of "${file.originalname}" (${pdfPageCount} page(s)) strictly from its contents.\n\nUser request: ${userQuestion}\n\nEXTRACTED TEXT:\n${extractedPdfText}`
        : [
            {
              type: 'document' as const,
              mime_type: resolvedMime,
              data: file.buffer.toString('base64'),
            },
            {
              type: 'text' as const,
              text: `Analyze the attached file "${file.originalname}" strictly from its contents.\n\nUser request: ${userQuestion}`,
            },
          ];

    const runAnalysis = async (model: string, timeoutMs: number) => {
      const interaction = await withTimeout(
        ai.interactions.create({
          model,
          input: requestInput,
          system_instruction:
            'You are NAROKA MIND Document Analyzer. Extract accurate summaries, structured facts, and answers strictly grounded in the uploaded file without inventing data.',
          generation_config: { thinking_level: model === primaryModel ? 'low' : 'minimal' },
          store: false,
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema,
          },
        }),
        timeoutMs,
        `studio:analyze_file:${model}`
      );

      const raw = (interaction.output_text ?? '').trim();
      if (!raw) throw new Error('AI returned an empty analysis.');
      const parsedJson = JSON.parse(
        raw.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/```$/i, '').trim()
      ) as {
        summary?: unknown;
        keyPoints?: unknown;
        structuredData?: unknown;
        directAnswer?: unknown;
      };

      const summary = typeof parsedJson.summary === 'string' ? parsedJson.summary.trim() : '';
      const directAnswer =
        typeof parsedJson.directAnswer === 'string' ? parsedJson.directAnswer.trim() : '';
      const keyPoints = Array.isArray(parsedJson.keyPoints)
        ? parsedJson.keyPoints.filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
        : [];
      const structuredData = Array.isArray(parsedJson.structuredData)
        ? parsedJson.structuredData
            .filter(
              (row): row is { label: string; value: string } =>
                typeof row === 'object' &&
                row !== null &&
                typeof (row as { label?: unknown }).label === 'string' &&
                typeof (row as { value?: unknown }).value === 'string'
            )
            .map((row) => ({ label: row.label.trim(), value: row.value.trim() }))
        : [];

      if (!summary && !directAnswer && keyPoints.length === 0) {
        throw new Error('AI returned an incomplete analysis. Please retry.');
      }

      return { summary, keyPoints, structuredData, directAnswer, modelUsed: model };
    };

    const primaryTimeoutMs = extractionMode === 'text' ? 45_000 : 55_000;
    let failedModel = primaryModel;
    try {
      let result;
      if (!isModelQuotaExhausted(primaryModel)) {
        try {
          result = await retryWithBackoff(() => runAnalysis(primaryModel, primaryTimeoutMs), {
            maxRetries: 0,
          });
        } catch (err) {
          if (isDailyQuotaError(err)) {
            markModelQuotaExhausted(primaryModel, err);
          } else if (isTimeoutError(err)) {
            markModelTransientTimeout(primaryModel);
          }
          if (
            isDailyQuotaError(err) ||
            isRateLimitError(err) ||
            isTimeoutError(err) ||
            isRetryableError(err)
          ) {
            console.warn(
              `[studio:analyze_file] ${primaryModel} failed (${extractionMode}); failing over to ${fallbackModel}.`
            );
            failedModel = fallbackModel;
            result = await runAnalysis(fallbackModel, 55_000);
          } else {
            throw err;
          }
        }
      } else {
        failedModel = fallbackModel;
        result = await runAnalysis(fallbackModel, 55_000);
      }

      recordTelemetry({
        category: 'llm',
        operation: 'studio:analyze_file',
        model: result.modelUsed,
        latencyMs: Date.now() - start,
        outputTokensEst: estimateTokens(result.summary + result.directAnswer),
        status: result.modelUsed === fallbackModel ? 'fallback' : 'ok',
      });

      res.json({
        filename: file.originalname,
        mimeType: resolvedMime,
        sizeBytes: file.size,
        question: userQuestion,
        extractionMode,
        pageCount: pdfPageCount || undefined,
        ...result,
      });
    } catch (err) {
      if (isDailyQuotaError(err)) {
        markModelQuotaExhausted(failedModel, err);
      } else if (isTimeoutError(err)) {
        markModelTransientTimeout(failedModel);
      }
      const errMessage = err instanceof Error ? err.message : String(err);
      console.error('[studio:analyze_file] Analysis failed:', {
        requestId,
        userId: req.dbUser?.id ?? null,
        mimeType: resolvedMime,
        sizeBytes: file.size,
        extractionMode,
        model: failedModel,
        latencyMs: Date.now() - start,
        message: errMessage,
      });
      recordTelemetry({
        category: 'llm',
        operation: 'studio:analyze_file',
        model: failedModel,
        latencyMs: Date.now() - start,
        status: 'error',
        errorMessage: errMessage,
      });
      sendError(res, err);
    }
  });
});

// ============================================================
// 4. SEMANTIC & MULTIMODAL SEARCH / MATCH (gemini-embedding-2)
// ============================================================
studioRouter.post(
  '/semantic-match',
  uploadMemory.single('media'),
  async (req: AuthRequest, res: Response) => {
    const userId = req.dbUser!.id;
    const textQuery = typeof req.body?.query === 'string' ? req.body.query.trim().slice(0, 2000) : '';
    const customCandidatesRaw =
      typeof req.body?.candidates === 'string' ? req.body.candidates.trim() : '';
    const topKRaw = Number(req.body?.topK ?? 8);
    const topK = Number.isFinite(topKRaw) ? Math.min(20, Math.max(1, Math.floor(topKRaw))) : 8;
    const mediaFile = req.file;

    if (!textQuery && !mediaFile) {
      res.status(400).json({ error: 'Provide a text query, an image, or an audio clip to match.' });
      return;
    }

    const start = Date.now();
    try {
      let queryVector: number[];
      let queryModality: 'text' | 'image' | 'audio' = 'text';

      if (mediaFile && mediaFile.buffer.length > 0) {
        const mime = mediaFile.mimetype.split(';')[0].trim().toLowerCase();
        if (SUPPORTED_IMAGE_MIMES.has(mime)) {
          queryModality = 'image';
          queryVector = await embedMultimodalInput({
            kind: 'inline',
            mimeType: mime === 'image/jpg' ? 'image/jpeg' : mime,
            dataBase64: mediaFile.buffer.toString('base64'),
          });
        } else {
          queryModality = 'audio';
          const normalizedAudio = normalizeAudioMime(mime, mediaFile.originalname);
          queryVector = await embedMultimodalInput({
            kind: 'inline',
            mimeType: normalizedAudio,
            dataBase64: mediaFile.buffer.toString('base64'),
          });
        }
      } else {
        queryVector = await embedMultimodalInput({ kind: 'text', text: textQuery });
      }

      const candidates: Array<{
        id: string;
        sourceType: 'paper_chunk' | 'custom_note';
        title: string;
        content: string;
        pageNumber?: number;
        documentId?: number;
        score: number;
      }> = [];

      // 1. Score real indexed PostgreSQL document chunks belonging to this user
      const userDocs = await db
        .select({ id: documents.id, title: documents.title })
        .from(documents)
        .where(eq(documents.userId, userId));
      const docTitleMap = new Map(userDocs.map((d) => [d.id, d.title]));

      const chunkRows = await db
        .select({
          id: documentChunks.id,
          documentId: documentChunks.documentId,
          pageNumber: documentChunks.pageNumber,
          content: documentChunks.content,
          embedding: documentChunks.embedding,
        })
        .from(documentChunks)
        .where(eq(documentChunks.userId, userId))
        .orderBy(desc(documentChunks.id))
        .limit(200);

      for (const row of chunkRows) {
        if (Array.isArray(row.embedding) && row.embedding.length === queryVector.length) {
          const score = cosineSimilarity(queryVector, row.embedding);
          candidates.push({
            id: `chunk-${row.id}`,
            sourceType: 'paper_chunk',
            title: docTitleMap.get(row.documentId) ?? `Document #${row.documentId}`,
            content: row.content.slice(0, 600),
            pageNumber: row.pageNumber,
            documentId: row.documentId,
            score: Number(score.toFixed(4)),
          });
        }
      }

      // 2. Score optional custom candidate passages (one per line)
      if (customCandidatesRaw) {
        const lines = customCandidatesRaw
          .split(/\r?\n/)
          .map((l: string) => l.trim())
          .filter((l: string) => l.length > 0)
          .slice(0, 25);
        if (lines.length > 0) {
          const lineEmbeddings = await embedTexts(lines);
          for (let i = 0; i < lines.length; i++) {
            const vec = lineEmbeddings[i];
            if (vec && vec.length === queryVector.length) {
              candidates.push({
                id: `custom-${i + 1}`,
                sourceType: 'custom_note',
                title: `Candidate #${i + 1}`,
                content: lines[i].slice(0, 600),
                score: Number(cosineSimilarity(queryVector, vec).toFixed(4)),
              });
            }
          }
        }
      }

      candidates.sort((a, b) => b.score - a.score);
      const topMatches = candidates.slice(0, topK);

      recordTelemetry({
        category: 'retrieval',
        operation: 'studio:semantic_match',
        model: 'gemini-embedding-2',
        latencyMs: Date.now() - start,
        status: 'ok',
      });

      res.json({
        queryModality,
        queryLabel: mediaFile ? mediaFile.originalname : textQuery,
        embeddingDimensions: queryVector.length,
        totalCandidatesScored: candidates.length,
        modelUsed: 'gemini-embedding-2',
        matches: topMatches,
      });
    } catch (err) {
      recordTelemetry({
        category: 'retrieval',
        operation: 'studio:semantic_match',
        model: 'gemini-embedding-2',
        latencyMs: Date.now() - start,
        status: 'error',
        errorMessage: err instanceof Error ? err.message : String(err),
      });
      sendError(res, err);
    }
  }
);
