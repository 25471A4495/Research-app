export type TaskCategory =
  | 'simple_query'
  | 'normal_explanation'
  | 'complex_reasoning'
  | 'research_analysis'
  | 'multi_doc_comparison'
  | 'long_context';

export type ThinkingDepth = 'minimal' | 'low' | 'medium' | 'high';

export interface RouteDecision {
  task: TaskCategory;
  model: string;
  thinkingLevel: ThinkingDepth;
  fallbackModel: string;
  fallbackThinkingLevel: ThinkingDepth;
  timeoutMs: number;
  maxRetries: number;
  rationale: string;
}

// Configurable pricing rates in USD per 1M tokens (used strictly for engineering cost estimates)
const MODEL_PRICING_PER_1M: Record<string, { inputUsd: number; outputUsd: number }> = {
  'gemini-3.5-flash-lite': { inputUsd: 0.1, outputUsd: 0.4 },
  'gemini-helium': { inputUsd: 0.3, outputUsd: 1.5 },
  'gemini-embedding-2': { inputUsd: 0.05, outputUsd: 0 },
};

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

export function estimateCostUsdMicros(
  model: string,
  inputTokens: number,
  outputTokens: number
): number {
  const rate = MODEL_PRICING_PER_1M[model] ?? MODEL_PRICING_PER_1M['gemini-helium'];
  const usd = (inputTokens / 1_000_000) * rate.inputUsd + (outputTokens / 1_000_000) * rate.outputUsd;
  return Math.max(0, Math.round(usd * 1_000_000));
}

/**
 * Classifies an incoming request purely deterministically (0 LLM overhead)
 * and selects the right model, thinking budget, timeout, and fallback.
 *
 * Uses only free-tier supported models verified in this workspace:
 * - `gemini-3.5-flash-lite` for fast simple tasks & non-critical fallbacks
 * - `gemini-helium` for accurate teaching, research analysis, and synthesis
 */
export function classifyTaskCategory(params: {
  prompt: string;
  explicitTask?: TaskCategory;
  documentCount?: number;
  hasPdfBinary?: boolean;
}): TaskCategory {
  if (params.explicitTask) return params.explicitTask;
  const len = params.prompt.length;
  const lower = params.prompt.toLowerCase();

  if (params.hasPdfBinary || len > 28_000) return 'long_context';
  if ((params.documentCount ?? 0) >= 2 && /compare|contrast|difference|matrix|versus|\bvs\b/.test(lower)) {
    return 'multi_doc_comparison';
  }
  if (/research gap|contradiction|systematic|evaluate|critique|proof|derive|theorem/.test(lower)) {
    return 'complex_reasoning';
  }
  if (len < 160 && /^(what is|define|list|who|when|translate)\b/.test(lower)) {
    return 'simple_query';
  }
  return 'normal_explanation';
}

export function selectModelRoute(params: {
  prompt: string;
  explicitTask?: TaskCategory;
  requestedThinking?: ThinkingDepth;
  documentCount?: number;
  hasPdfBinary?: boolean;
}): RouteDecision {
  const task = classifyTaskCategory(params);
  const envHeavyPrimary = process.env.GEMINI_HEAVY_MODEL?.trim();
  const heavyModel =
    envHeavyPrimary && envHeavyPrimary.length > 0 ? envHeavyPrimary : 'gemini-3.5-flash-lite';
  const heavyFallback =
    heavyModel === 'gemini-3.5-flash-lite' ? 'gemini-helium' : 'gemini-3.5-flash-lite';

  switch (task) {
    case 'simple_query':
      return {
        task,
        model: 'gemini-3.5-flash-lite',
        thinkingLevel: params.requestedThinking ?? 'minimal',
        fallbackModel: 'gemini-helium',
        fallbackThinkingLevel: 'minimal',
        timeoutMs: 12_000,
        maxRetries: 1,
        rationale: 'Short factual query routed to sub-second Flash Lite with bounded timeout.',
      };
    case 'normal_explanation':
      return {
        task,
        model: 'gemini-3.5-flash-lite',
        thinkingLevel: params.requestedThinking ?? 'minimal',
        fallbackModel: 'gemini-helium',
        fallbackThinkingLevel: 'minimal',
        timeoutMs: 20_000,
        maxRetries: 1,
        rationale: 'Interactive chat/explanation routed to fast Flash Lite with Helium fallback.',
      };
    case 'complex_reasoning':
      return {
        task,
        model: heavyModel,
        thinkingLevel: params.requestedThinking === 'medium' || params.requestedThinking === 'high' ? params.requestedThinking : 'low',
        fallbackModel: heavyFallback,
        fallbackThinkingLevel: 'minimal',
        timeoutMs: 30_000,
        maxRetries: 0,
        rationale: 'Routed to Flash Lite (low thinking) with realistic timeout to avoid premature failover; override via GEMINI_HEAVY_MODEL.',
      };
    case 'research_analysis':
      return {
        task,
        model: heavyModel,
        thinkingLevel: params.requestedThinking === 'medium' || params.requestedThinking === 'high' ? params.requestedThinking : 'low',
        fallbackModel: heavyFallback,
        fallbackThinkingLevel: 'minimal',
        timeoutMs: 45_000,
        maxRetries: 0,
        rationale: 'Structured 17-field research extraction routed to Flash Lite (low thinking) with 45s budget and Helium fallback.',
      };
    case 'multi_doc_comparison':
      return {
        task,
        model: heavyModel,
        thinkingLevel: params.requestedThinking === 'medium' || params.requestedThinking === 'high' ? params.requestedThinking : 'low',
        fallbackModel: heavyFallback,
        fallbackThinkingLevel: 'minimal',
        timeoutMs: 40_000,
        maxRetries: 0,
        rationale: 'Multi-paper synthesis routed to Flash Lite (low thinking) with 40s budget and Helium fallback.',
      };
    case 'long_context':
      return {
        task,
        model: heavyModel,
        thinkingLevel: params.requestedThinking ?? 'low',
        fallbackModel: heavyFallback,
        fallbackThinkingLevel: 'minimal',
        timeoutMs: 55_000,
        maxRetries: 0,
        rationale: 'Long-context extraction and scanned-PDF OCR routed to Flash Lite (low thinking) with 55s budget and Helium fallback.',
      };
  }
}

export function getRouterConfigSnapshot() {
  const heavyModel = process.env.GEMINI_HEAVY_MODEL?.trim() || 'gemini-3.5-flash-lite';
  const heavyFallback =
    heavyModel === 'gemini-3.5-flash-lite' ? 'gemini-helium' : 'gemini-3.5-flash-lite';
  return {
    activeTier: 'latency_optimized_workspace',
    routes: [
      { task: 'simple_query', primary: 'gemini-3.5-flash-lite (minimal)', fallback: 'gemini-helium (minimal)' },
      { task: 'normal_explanation', primary: 'gemini-3.5-flash-lite (minimal)', fallback: 'gemini-helium (low)' },
      { task: 'complex_reasoning', primary: `${heavyModel} (low)`, fallback: `${heavyFallback} (low)` },
      { task: 'research_analysis', primary: `${heavyModel} (low)`, fallback: `${heavyFallback} (low)` },
      { task: 'multi_doc_comparison', primary: `${heavyModel} (low)`, fallback: `${heavyFallback} (low)` },
      { task: 'long_context', primary: `${heavyModel} (low)`, fallback: `${heavyFallback} (low)` },
    ],
    pricingRatesPer1M: MODEL_PRICING_PER_1M,
  };
}
