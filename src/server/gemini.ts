import { GoogleGenAI } from '@google/genai';
import { embeddingCache } from './perf/cache.ts';
import {
  estimateCostUsdMicros,
  estimateTokens,
  selectModelRoute,
  type TaskCategory,
  type ThinkingDepth,
} from './perf/modelRouter.ts';
import {
  getModelCircuitBreaker,
  isDailyQuotaError,
  isModelQuotaExhausted,
  isTimeoutError,
  markModelQuotaExhausted,
  markModelTransientTimeout,
  retryWithBackoff,
  withTimeout,
} from './perf/resilience.ts';
import { recordTelemetry } from './perf/telemetry.ts';

const EMBEDDING_MODEL = 'gemini-embedding-2';

let cachedClient: GoogleGenAI | null = null;
let cachedAudioClient: GoogleGenAI | null = null;

export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in server environment variables.');
  }
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return cachedClient;
}

/** Dedicated module-scope v1beta client for gemini-3.5-transcribe and TTS models. */
export function getAudioGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in server environment variables.');
  }
  if (!cachedAudioClient) {
    cachedAudioClient = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return cachedAudioClient;
}

export async function callJsonInteraction<T>(params: {
  prompt: string;
  systemInstruction?: string;
  schema: Record<string, unknown>;
  thinkingLevel?: ThinkingDepth;
  task?: TaskCategory;
  documentCount?: number;
  pdfBase64?: string;
  signal?: AbortSignal;
}): Promise<T> {
  const ai = getGeminiClient();
  const route = selectModelRoute({
    prompt: params.prompt,
    explicitTask: params.task,
    requestedThinking: params.thinkingLevel,
    documentCount: params.documentCount,
    hasPdfBinary: Boolean(params.pdfBase64),
  });

  const input = params.pdfBase64
    ? [
        {
          type: 'document' as const,
          mime_type: 'application/pdf',
          data: params.pdfBase64,
        },
        {
          type: 'text' as const,
          text: params.prompt,
        },
      ]
    : params.prompt;

  const inputTokensEst = estimateTokens(`${params.systemInstruction ?? ''}\n${params.prompt}`);
  const start = Date.now();

  const execute = async (model: string, thinkingLevel: ThinkingDepth, timeoutMs = route.timeoutMs) => {
    const interaction = await withTimeout(
      ai.interactions.create({
        model,
        input,
        system_instruction: params.systemInstruction,
        generation_config: { thinking_level: thinkingLevel },
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: params.schema,
        },
      }),
      timeoutMs,
      `json:${route.task}:${model}`
    );
    const rawText = interaction.output_text?.trim();
    if (!rawText) {
      throw new Error('AI service returned an empty structured response.');
    }
    try {
      return { parsed: JSON.parse(rawText) as T, rawText };
    } catch {
      const cleaned = rawText
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/```$/i, '')
        .trim();
      return { parsed: JSON.parse(cleaned) as T, rawText };
    }
  };

  let usedModel = route.model;
  let usedFallback = false;

  const primaryBreaker = getModelCircuitBreaker(route.model);
  const primaryAvailable =
    primaryBreaker.canExecute() && !isModelQuotaExhausted(route.model);

  if (primaryAvailable) {
    try {
      const res = await retryWithBackoff(
        () => execute(route.model, route.thinkingLevel),
        { maxRetries: route.maxRetries, signal: params.signal }
      );
      primaryBreaker.recordSuccess();
      const outputTokensEst = estimateTokens(res.rawText);
      recordTelemetry({
        category: 'llm',
        operation: `json:${route.task}`,
        model: usedModel,
        latencyMs: Date.now() - start,
        inputTokensEst,
        outputTokensEst,
        costUsdMicros: estimateCostUsdMicros(usedModel, inputTokensEst, outputTokensEst),
        status: 'ok',
      });
      return res.parsed;
    } catch (primaryErr) {
      if (isDailyQuotaError(primaryErr)) {
        markModelQuotaExhausted(route.model, primaryErr);
        console.warn(
          `[gemini] ${route.model} hit daily quota limit; switching immediately to ${route.fallbackModel}.`
        );
      } else if (isTimeoutError(primaryErr)) {
        markModelTransientTimeout(route.model);
        console.warn(
          `[gemini] ${route.model} timed out on json:${route.task}; failing over immediately to ${route.fallbackModel}.`
        );
      } else {
        primaryBreaker.recordFailure();
      }
      if (params.signal?.aborted || (primaryErr instanceof Error && primaryErr.name === 'AbortError')) {
        recordTelemetry({
          category: 'llm',
          operation: `json:${route.task}`,
          model: usedModel,
          latencyMs: Date.now() - start,
          status: 'cancelled',
        });
        throw primaryErr;
      }
      if (route.fallbackModel === route.model && isDailyQuotaError(primaryErr)) {
        recordTelemetry({
          category: 'llm',
          operation: `json:${route.task}`,
          model: usedModel,
          latencyMs: Date.now() - start,
          status: 'error',
          errorMessage: primaryErr instanceof Error ? primaryErr.message : String(primaryErr),
        });
        throw primaryErr;
      }
      // Attempt graceful fallback model / lower thinking depth with bounded timeout
      try {
        usedModel = route.fallbackModel;
        usedFallback = true;
        const fallbackTimeoutMs = Math.min(route.timeoutMs, 55_000);
        const fallbackRes = await execute(route.fallbackModel, route.fallbackThinkingLevel, fallbackTimeoutMs);
        const outputTokensEst = estimateTokens(fallbackRes.rawText);
        recordTelemetry({
          category: 'llm',
          operation: `json:${route.task}`,
          model: usedModel,
          latencyMs: Date.now() - start,
          inputTokensEst,
          outputTokensEst,
          costUsdMicros: estimateCostUsdMicros(usedModel, inputTokensEst, outputTokensEst),
          status: 'fallback',
          errorMessage: primaryErr instanceof Error ? primaryErr.message : String(primaryErr),
        });
        return fallbackRes.parsed;
      } catch (fallbackErr) {
        if (isDailyQuotaError(fallbackErr)) {
          markModelQuotaExhausted(route.fallbackModel, fallbackErr);
        } else if (isTimeoutError(fallbackErr)) {
          markModelTransientTimeout(route.fallbackModel);
        }
        recordTelemetry({
          category: 'llm',
          operation: `json:${route.task}`,
          model: usedModel,
          latencyMs: Date.now() - start,
          status: 'error',
          errorMessage: fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr),
        });
        throw fallbackErr;
      }
    }
  } else {
    // Circuit breaker open or primary model in daily quota/timeout cooldown: go directly to fallback route
    usedModel = route.fallbackModel;
    usedFallback = true;
    try {
      const fallbackTimeoutMs = Math.min(route.timeoutMs, 55_000);
      const res = await execute(route.fallbackModel, route.fallbackThinkingLevel, fallbackTimeoutMs);
      const outputTokensEst = estimateTokens(res.rawText);
      recordTelemetry({
        category: 'llm',
        operation: `json:${route.task}`,
        model: usedModel,
        latencyMs: Date.now() - start,
        inputTokensEst,
        outputTokensEst,
        costUsdMicros: estimateCostUsdMicros(usedModel, inputTokensEst, outputTokensEst),
        status: usedFallback ? 'fallback' : 'ok',
      });
      return res.parsed;
    } catch (err) {
      if (isDailyQuotaError(err)) {
        markModelQuotaExhausted(route.fallbackModel, err);
      } else if (isTimeoutError(err)) {
        markModelTransientTimeout(route.fallbackModel);
      }
      recordTelemetry({
        category: 'llm',
        operation: `json:${route.task}`,
        model: usedModel,
        latencyMs: Date.now() - start,
        status: 'error',
        errorMessage: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }
}

export async function callTextInteraction(params: {
  prompt: string;
  systemInstruction?: string;
  thinkingLevel?: ThinkingDepth;
  task?: TaskCategory;
  signal?: AbortSignal;
}): Promise<string> {
  const ai = getGeminiClient();
  const route = selectModelRoute({
    prompt: params.prompt,
    explicitTask: params.task,
    requestedThinking: params.thinkingLevel,
  });
  const inputTokensEst = estimateTokens(`${params.systemInstruction ?? ''}\n${params.prompt}`);
  const start = Date.now();

  const executeText = async (model: string, thinkingLevel: ThinkingDepth, timeoutMs = route.timeoutMs) => {
    const interaction = await withTimeout(
      ai.interactions.create({
        model,
        input: params.prompt,
        system_instruction: params.systemInstruction,
        generation_config: { thinking_level: thinkingLevel },
        store: false,
      }),
      timeoutMs,
      `text:${route.task}:${model}`
    );
    const output = interaction.output_text?.trim();
    if (!output) {
      throw new Error('AI service returned an empty response.');
    }
    return output;
  };

  let usedModel = route.model;
  let usedFallback = false;

  const primaryTextBreaker = getModelCircuitBreaker(route.model);
  const tryPrimary = primaryTextBreaker.canExecute() && !isModelQuotaExhausted(route.model);
  if (tryPrimary) {
    try {
      const output = await retryWithBackoff(
        () => executeText(route.model, route.thinkingLevel),
        { maxRetries: route.maxRetries, signal: params.signal }
      );
      primaryTextBreaker.recordSuccess();
      const outputTokensEst = estimateTokens(output);
      recordTelemetry({
        category: 'llm',
        operation: `text:${route.task}`,
        model: usedModel,
        latencyMs: Date.now() - start,
        inputTokensEst,
        outputTokensEst,
        costUsdMicros: estimateCostUsdMicros(usedModel, inputTokensEst, outputTokensEst),
        status: 'ok',
      });
      return output;
    } catch (err) {
      if (isDailyQuotaError(err)) {
        markModelQuotaExhausted(route.model, err);
        console.warn(
          `[gemini] ${route.model} hit daily quota limit; switching immediately to ${route.fallbackModel}.`
        );
      } else if (isTimeoutError(err)) {
        markModelTransientTimeout(route.model);
        console.warn(
          `[gemini] ${route.model} timed out on text:${route.task}; failing over immediately to ${route.fallbackModel}.`
        );
      } else {
        primaryTextBreaker.recordFailure();
      }
      if (params.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
        recordTelemetry({
          category: 'llm',
          operation: `text:${route.task}`,
          model: usedModel,
          latencyMs: Date.now() - start,
          status: 'cancelled',
          errorMessage: err instanceof Error ? err.message : String(err),
        });
        throw err;
      }
      usedModel = route.fallbackModel;
      usedFallback = true;
    }
  } else {
    usedModel = route.fallbackModel;
    usedFallback = true;
  }

  try {
    const fallbackTimeoutMs = Math.min(route.timeoutMs, 30_000);
    const output = await executeText(route.fallbackModel, route.fallbackThinkingLevel, fallbackTimeoutMs);
    const outputTokensEst = estimateTokens(output);
    recordTelemetry({
      category: 'llm',
      operation: `text:${route.task}`,
      model: usedModel,
      latencyMs: Date.now() - start,
      inputTokensEst,
      outputTokensEst,
      costUsdMicros: estimateCostUsdMicros(usedModel, inputTokensEst, outputTokensEst),
      status: usedFallback ? 'fallback' : 'ok',
    });
    return output;
  } catch (err) {
    if (isDailyQuotaError(err)) {
      markModelQuotaExhausted(route.fallbackModel, err);
    } else if (isTimeoutError(err)) {
      markModelTransientTimeout(route.fallbackModel);
    }
    recordTelemetry({
      category: 'llm',
      operation: `text:${route.task}`,
      model: usedModel,
      latencyMs: Date.now() - start,
      status: params.signal?.aborted ? 'cancelled' : 'error',
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}

export async function streamTextInteraction(params: {
  prompt: string;
  systemInstruction?: string;
  thinkingLevel?: ThinkingDepth;
  task?: TaskCategory;
  documentCount?: number;
  signal?: AbortSignal;
  onToken: (delta: string) => void;
}): Promise<{ text: string; model: string; ttftMs: number | null; totalMs: number }> {
  const ai = getGeminiClient();
  const route = selectModelRoute({
    prompt: params.prompt,
    explicitTask: params.task,
    requestedThinking: params.thinkingLevel,
    documentCount: params.documentCount,
  });

  const inputTokensEst = estimateTokens(`${params.systemInstruction ?? ''}\n${params.prompt}`);
  const start = Date.now();
  let ttftMs: number | null = null;
  let fullText = '';

  const runStream = async (model: string, thinkingLevel: ThinkingDepth) => {
    const stream = await withTimeout(
      ai.interactions.create({
        model,
        input: params.prompt,
        system_instruction: params.systemInstruction,
        generation_config: { thinking_level: thinkingLevel },
        stream: true,
        store: false,
      }),
      20_000,
      `stream_connect:${route.task}:${model}`
    );

    for await (const event of stream) {
      if (params.signal?.aborted) {
        const abortErr = new Error('Stream cancelled by client.');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      if (event.event_type === 'step.delta' && event.delta.type === 'text' && event.delta.text) {
        if (ttftMs === null) {
          ttftMs = Date.now() - start;
        }
        fullText += event.delta.text;
        params.onToken(event.delta.text);
      }
    }
  };

  let usedModel = route.model;
  let usedFallback = false;

  const primaryStreamBreaker = getModelCircuitBreaker(route.model);
  if (primaryStreamBreaker.canExecute() && !isModelQuotaExhausted(route.model)) {
    try {
      await runStream(route.model, route.thinkingLevel);
      primaryStreamBreaker.recordSuccess();
    } catch (err) {
      if (params.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
        recordTelemetry({
          category: 'llm',
          operation: `stream:${route.task}`,
          model: usedModel,
          latencyMs: Date.now() - start,
          ttftMs,
          status: 'cancelled',
        });
        throw err;
      }
      if (isDailyQuotaError(err)) {
        markModelQuotaExhausted(route.model, err);
        console.warn(
          `[gemini] ${route.model} hit daily quota limit; streaming immediately via ${route.fallbackModel}.`
        );
      } else if (isTimeoutError(err)) {
        markModelTransientTimeout(route.model);
        console.warn(
          `[gemini] ${route.model} timed out connecting stream:${route.task}; failing over to ${route.fallbackModel}.`
        );
      } else {
        primaryStreamBreaker.recordFailure();
      }
      // Only fall back cleanly if no partial tokens were emitted yet
      if (fullText.length === 0) {
        usedModel = route.fallbackModel;
        usedFallback = true;
        await runStream(route.fallbackModel, route.fallbackThinkingLevel);
      } else {
        recordTelemetry({
          category: 'llm',
          operation: `stream:${route.task}`,
          model: usedModel,
          latencyMs: Date.now() - start,
          ttftMs,
          status: 'error',
          errorMessage: err instanceof Error ? err.message : String(err),
        });
        throw err;
      }
    }
  } else {
    usedModel = route.fallbackModel;
    usedFallback = true;
    await runStream(route.fallbackModel, route.fallbackThinkingLevel);
  }

  const totalMs = Date.now() - start;
  const outputTokensEst = estimateTokens(fullText);
  recordTelemetry({
    category: 'llm',
    operation: `stream:${route.task}`,
    model: usedModel,
    latencyMs: totalMs,
    ttftMs,
    inputTokensEst,
    outputTokensEst,
    costUsdMicros: estimateCostUsdMicros(usedModel, inputTokensEst, outputTokensEst),
    status: usedFallback ? 'fallback' : 'ok',
  });

  return { text: fullText.trim(), model: usedModel, ttftMs, totalMs };
}

export async function embedTexts(texts: string[]): Promise<Array<number[] | null>> {
  if (texts.length === 0) return [];
  const results: Array<number[] | null> = new Array(texts.length).fill(null);
  const missingIndices: number[] = [];
  const missingTexts: string[] = [];

  // Check deterministic SHA-256 embedding cache first (eliminates redundant API calls)
  for (let i = 0; i < texts.length; i++) {
    const normalized = texts[i].trim().slice(0, 6000);
    const cached = embeddingCache.get(`emb:${normalized}`);
    if (cached) {
      results[i] = cached;
    } else {
      missingIndices.push(i);
      missingTexts.push(normalized);
    }
  }

  if (missingTexts.length === 0) {
    recordTelemetry({
      category: 'retrieval',
      operation: 'embed_texts',
      model: EMBEDDING_MODEL,
      latencyMs: 0,
      cacheHit: true,
      status: 'ok',
    });
    return results;
  }

  const ai = getGeminiClient();
  const batchSize = 16;
  const start = Date.now();

  for (let i = 0; i < missingTexts.length; i += batchSize) {
    const batch = missingTexts.slice(i, i + batchSize);
    try {
      const response = await withTimeout(
        ai.models.embedContent({
          model: EMBEDDING_MODEL,
          contents: batch,
        }),
        30_000,
        'embed_content'
      );
      const embeddings = response.embeddings ?? [];
      for (let j = 0; j < batch.length; j++) {
        const values = embeddings[j]?.values;
        if (Array.isArray(values) && values.length > 0) {
          results[missingIndices[i + j]] = values;
          embeddingCache.set(`emb:${batch[j]}`, values);
        }
      }
    } catch (error) {
      console.error('Embedding batch failed, falling back to lexical retrieval for batch:', error);
    }
  }

  const estTokens = missingTexts.reduce((s, t) => s + estimateTokens(t), 0);
  recordTelemetry({
    category: 'retrieval',
    operation: 'embed_texts',
    model: EMBEDDING_MODEL,
    latencyMs: Date.now() - start,
    inputTokensEst: estTokens,
    costUsdMicros: estimateCostUsdMicros(EMBEDDING_MODEL, estTokens, 0),
    cacheHit: missingTexts.length < texts.length,
    status: 'ok',
  });

  return results;
}

export type MultimodalEmbedInput =
  | { kind: 'text'; text: string }
  | { kind: 'inline'; mimeType: string; dataBase64: string };

/**
 * Generates a single embedding vector for text, image, or audio using gemini-embedding-2.
 */
export async function embedMultimodalInput(input: MultimodalEmbedInput): Promise<number[]> {
  const ai = getGeminiClient();
  const content =
    input.kind === 'text'
      ? input.text.trim().slice(0, 6000)
      : {
          inlineData: {
            data: input.dataBase64,
            mimeType: input.mimeType,
          },
        };

  const response = await withTimeout(
    ai.models.embedContent({
      model: EMBEDDING_MODEL,
      contents: [content],
    }),
    30_000,
    'embed_multimodal'
  );
  const values = response.embeddings?.[0]?.values;
  if (!Array.isArray(values) || values.length === 0) {
    throw new Error('Embedding service returned an empty vector.');
  }
  return values;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

export function formatGeminiError(error: unknown): string {
  const msg = error instanceof Error ? error.message : String(error);
  if (msg.includes('PERMISSION_DENIED') || msg.includes('API_KEY_INVALID') || msg.includes('403')) {
    return 'Gemini API key issue. Please verify the API key in Settings > Secrets.';
  }
  if (msg.includes('RESOURCE_EXHAUSTED') || msg.includes('429') || msg.toLowerCase().includes('rate limit') || msg.toLowerCase().includes('exceeded your current quota')) {
    const lower = msg.toLowerCase();
    if (
      lower.includes('per day') ||
      lower.includes('daily') ||
      lower.includes('exceeded your current quota') ||
      lower.includes('check your plan and billing')
    ) {
      return 'Gemini API quota reached for this feature. Wait for the quota to reset or select a billing-enabled API key in Settings > Secrets.';
    }
    return 'Gemini API rate limit or quota reached. Please try again in a moment.';
  }
  if (msg.includes('GEMINI_API_KEY is not configured')) {
    return 'GEMINI_API_KEY is not set. Please configure it in Settings > Secrets.';
  }
  if (msg.toLowerCase().includes('timeout')) {
    return 'The AI request timed out. Please retry or try a smaller PDF.';
  }
  if (/unable to process input|corrupted, or malformed|invalid pdf|missing pdf header/i.test(msg)) {
    return 'This PDF could not be read because the file appears empty, corrupted, or not a valid PDF.';
  }
  if (/password-protected|passwordexception/i.test(msg)) {
    return 'This PDF is password-protected. Please remove the password and upload an unlocked PDF.';
  }
  return msg || 'An unexpected AI processing error occurred.';
}
