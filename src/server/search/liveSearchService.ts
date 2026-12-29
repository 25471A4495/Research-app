import { RESEARCH_CONNECTORS } from '../connectors/registry.ts';
import { safeHttpLink } from '../connectors/httpClient.ts';
import { getGeminiClient } from '../gemini.ts';
import { webSearchCache } from '../perf/cache.ts';
import { estimateTokens } from '../perf/modelRouter.ts';
import {
  isDailyQuotaError,
  isModelQuotaExhausted,
  isTimeoutError,
  markModelQuotaExhausted,
  markModelTransientTimeout,
  withTimeout,
} from '../perf/resilience.ts';
import { recordTelemetry } from '../perf/telemetry.ts';

export type WebSearchFocus = 'general' | 'academic' | 'recent_news' | 'benchmarks';
export type SearchProviderId = 'arxiv' | 'openalex' | 'pubmed' | 'wikipedia' | 'google_search';

export interface LiveWebSource {
  id: string;
  sourceNumber: number;
  title: string;
  url: string;
  domain: string;
  publishedDate: string | null;
  snippet: string;
  sourceProvider: SearchProviderId;
  providerLabel: string;
  authors: string[];
  doi?: string | null;
  relevanceScore: number;
  retrievedAt: string;
}

export interface ProviderExecutionStatus {
  provider: SearchProviderId;
  label: string;
  status: 'ok' | 'empty' | 'timeout' | 'quota_exhausted' | 'error' | 'skipped';
  latencyMs: number;
  resultCount: number;
  error?: string;
}

export interface LiveWebSearchResponse {
  query: string;
  focus: WebSearchFocus;
  queryIntent: {
    timeSensitive: boolean;
    preferredType: 'academic' | 'general' | 'mixed';
    keywords: string[];
  };
  answer: string;
  sources: LiveWebSource[];
  modelUsed: string;
  grounded: boolean;
  synthesisStatus: 'ok' | 'fallback' | 'unavailable' | 'no_results' | 'retrieval_only';
  synthesisNotice?: string;
  invalidCitationsRemoved: number[];
  googleGroundingStatus: 'available' | 'quota_exhausted' | 'not_used';
  providerStatus: ProviderExecutionStatus[];
  timing: {
    retrievalMs: number;
    synthesisMs: number;
    totalMs: number;
    cacheHit: boolean;
  };
  retrievedAt: string;
}

const PROVIDER_LABELS: Record<SearchProviderId, string> = {
  arxiv: 'arXiv',
  openalex: 'OpenAlex',
  pubmed: 'PubMed',
  wikipedia: 'Wikipedia',
  google_search: 'Google Search',
};

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'for', 'on', 'with', 'at', 'by', 'from', 'as',
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'about', 'what', 'which', 'who', 'when',
  'where', 'why', 'how', 'latest', 'recent', 'new', 'current', 'best', 'compare', 'vs', 'versus',
  'find', 'show', 'give', 'me', 'tell', 'explain', 'paper', 'papers', 'research', 'study',
  'studies', 'article', 'articles', 'update', 'updates', 'news',
]);

function extractDomain(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return '';
  }
}

function stripHtmlTags(input: string): string {
  return input
    .replace(/<[^>]+>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#0?39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeTitleKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeUrlKey(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    u.hash = '';
    const host = u.hostname.replace(/^www\./i, '').toLowerCase();
    const path = u.pathname.replace(/\/+$/, '');
    return `${host}${path}${u.search}`;
  } catch {
    return rawUrl.trim().toLowerCase();
  }
}

export function extractQueryKeywords(query: string): string[] {
  return Array.from(
    new Set(
      query
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, ' ')
        .split(/\s+/)
        .map((w) => w.trim())
        .filter((w) => w.length >= 2 && !STOP_WORDS.has(w))
    )
  ).slice(0, 10);
}

export function classifyWebSearchIntent(query: string, focus: WebSearchFocus) {
  const lower = query.toLowerCase();
  const timeSensitive =
    focus === 'recent_news' ||
    /\b(latest|recent|today|current|new|2024|2025|2026|release|announcement|update|breaking|sota|state of the art)\b/.test(
      lower
    );
  const academicCue =
    focus === 'academic' ||
    focus === 'benchmarks' ||
    /\b(arxiv|paper|doi|benchmark|dataset|algorithm|neural|model|clinical|trial|pubmed|theorem|pinn|transformer|llm|study|survey|review|citation)\b/.test(
      lower
    );
  const preferredType: 'academic' | 'general' | 'mixed' =
    academicCue && focus !== 'general'
      ? 'academic'
      : focus === 'general' && !academicCue
        ? 'general'
        : 'mixed';

  return {
    timeSensitive,
    preferredType,
    keywords: extractQueryKeywords(query),
  };
}

function scoreSourceRelevance(
  source: Omit<LiveWebSource, 'sourceNumber' | 'relevanceScore'>,
  keywords: string[],
  timeSensitive: boolean
): number {
  const titleLower = source.title.toLowerCase();
  const snippetLower = source.snippet.toLowerCase();

  let titleHits = 0;
  let snippetHits = 0;
  if (keywords.length > 0) {
    for (const kw of keywords) {
      if (titleLower.includes(kw)) titleHits += 1;
      if (snippetLower.includes(kw)) snippetHits += 1;
    }
  }

  const termScore =
    keywords.length > 0
      ? Math.min(0.75, (titleHits / keywords.length) * 0.5 + (snippetHits / keywords.length) * 0.25)
      : 0.35;

  let recencyBoost = 0;
  if (source.publishedDate) {
    const yearMatch = source.publishedDate.match(/\b(19|20)\d{2}\b/);
    if (yearMatch) {
      const year = Number(yearMatch[0]);
      const currentYear = new Date().getFullYear();
      const age = Math.max(0, currentYear - year);
      if (timeSensitive) {
        recencyBoost = age <= 1 ? 0.2 : age <= 2 ? 0.14 : age <= 4 ? 0.08 : 0.02;
      } else {
        recencyBoost = age <= 2 ? 0.08 : age <= 5 ? 0.05 : 0.02;
      }
    }
  }

  const reliabilityBoost =
    source.sourceProvider === 'arxiv' ||
    source.sourceProvider === 'pubmed' ||
    source.sourceProvider === 'openalex'
      ? 0.08
      : source.sourceProvider === 'google_search'
        ? 0.1
        : 0.06;

  return Math.round(Math.min(1, termScore + recencyBoost + reliabilityBoost) * 1000) / 1000;
}

export function validateWebAnswerCitations(
  answer: string,
  maxSource: number
): { cleanedAnswer: string; invalidCitationsRemoved: number[] } {
  const invalidSet = new Set<number>();
  const cleanedAnswer = answer
    .replace(/\[SOURCE\s+(\d+)\]/gi, (match, rawNum) => {
      const num = Number(rawNum);
      if (Number.isInteger(num) && num >= 1 && num <= maxSource) return match;
      if (Number.isInteger(num)) invalidSet.add(num);
      return '';
    })
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

  return {
    cleanedAnswer,
    invalidCitationsRemoved: Array.from(invalidSet).sort((a, b) => a - b),
  };
}

async function fetchWikipediaSources(
  query: string,
  limit: number,
  signal?: AbortSignal
): Promise<Array<Omit<LiveWebSource, 'sourceNumber' | 'relevanceScore'>>> {
  const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
    query
  )}&srlimit=${limit}&utf8=1&format=json&origin=*`;

  const response = await fetch(url, {
    signal,
    headers: {
      'User-Agent': 'NAROKA-MIND/1.0 (Research Intelligence Platform)',
      Accept: 'application/json',
    },
  });
  if (!response.ok) {
    throw new Error(`Wikipedia API returned HTTP ${response.status}.`);
  }
  const data = (await response.json()) as {
    query?: {
      search?: Array<{
        title?: string;
        snippet?: string;
        timestamp?: string;
        pageid?: number;
      }>;
    };
  };
  const retrievedAt = new Date().toISOString();
  const rows = data?.query?.search ?? [];
  const results: Array<Omit<LiveWebSource, 'sourceNumber' | 'relevanceScore'>> = [];

  for (const row of rows) {
    const title = typeof row.title === 'string' ? row.title.trim() : '';
    if (!title) continue;
    const articleUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`;
    const safeUrl = safeHttpLink(articleUrl);
    if (!safeUrl) continue;
    results.push({
      id: `wikipedia:${row.pageid ?? normalizeTitleKey(title)}`,
      title,
      url: safeUrl,
      domain: 'en.wikipedia.org',
      publishedDate: typeof row.timestamp === 'string' ? row.timestamp.slice(0, 10) : null,
      snippet: stripHtmlTags(row.snippet ?? '').slice(0, 420),
      sourceProvider: 'wikipedia',
      providerLabel: PROVIDER_LABELS.wikipedia,
      authors: [],
      retrievedAt,
    });
  }
  return results;
}

async function runConnectorProvider(
  providerId: 'arxiv' | 'openalex' | 'pubmed',
  query: string,
  limit: number,
  sortBy: 'relevance' | 'date',
  timeoutMs: number
): Promise<{
  items: Array<Omit<LiveWebSource, 'sourceNumber' | 'relevanceScore'>>;
  status: ProviderExecutionStatus;
}> {
  const start = Date.now();
  try {
    const res = await withTimeout(
      RESEARCH_CONNECTORS[providerId].search({ query, page: 1, limit, sortBy }),
      timeoutMs,
      `web_search:${providerId}`
    );
    const retrievedAt = new Date().toISOString();
    const mapped: Array<Omit<LiveWebSource, 'sourceNumber' | 'relevanceScore'>> = [];

    for (const rec of res.items ?? []) {
      const candidateUrl =
        safeHttpLink(rec.sourceUrl) ??
        safeHttpLink(rec.openAccessPdfUrl) ??
        (rec.doi ? `https://doi.org/${encodeURIComponent(rec.doi)}` : null);
      if (!candidateUrl || !rec.title?.trim()) continue;
      mapped.push({
        id: `${providerId}:${rec.id || rec.arxivId || rec.pmid || rec.doi || normalizeTitleKey(rec.title)}`,
        title: rec.title.trim(),
        url: candidateUrl,
        domain: extractDomain(candidateUrl),
        publishedDate: rec.year ? String(rec.year) : null,
        snippet: stripHtmlTags(rec.abstract ?? '').slice(0, 460),
        sourceProvider: providerId,
        providerLabel: PROVIDER_LABELS[providerId],
        authors: Array.isArray(rec.authors) ? rec.authors.slice(0, 5) : [],
        doi: rec.doi ?? null,
        retrievedAt,
      });
    }

    return {
      items: mapped,
      status: {
        provider: providerId,
        label: PROVIDER_LABELS[providerId],
        status: mapped.length > 0 ? 'ok' : 'empty',
        latencyMs: Date.now() - start,
        resultCount: mapped.length,
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isTimeout = isTimeoutError(err);
    return {
      items: [],
      status: {
        provider: providerId,
        label: PROVIDER_LABELS[providerId],
        status: isTimeout ? 'timeout' : 'error',
        latencyMs: Date.now() - start,
        resultCount: 0,
        error: msg.slice(0, 180),
      },
    };
  }
}

export interface LiveWebSearchOptions {
  query: string;
  focus?: WebSearchFocus;
  maxResults?: number;
  synthesize?: boolean;
  skipCache?: boolean;
  providerTimeoutMs?: number;
  synthesisTimeoutMs?: number;
  signal?: AbortSignal;
}

export async function runLiveWebSearch(opts: LiveWebSearchOptions): Promise<LiveWebSearchResponse> {
  const totalStart = Date.now();
  const query = opts.query.trim();
  const focus: WebSearchFocus = opts.focus ?? 'general';
  const maxResults = Math.min(12, Math.max(3, opts.maxResults ?? 8));
  const synthesize = opts.synthesize !== false;
  const providerTimeoutMs = opts.providerTimeoutMs ?? 3_200;
  const synthesisTimeoutMs = opts.synthesisTimeoutMs ?? 9_000;
  const cacheKey = `v2:${focus}:${maxResults}:${synthesize ? 'syn' : 'raw'}:${query.toLowerCase()}`;

  if (!opts.skipCache) {
    const cached = webSearchCache.get(cacheKey) as LiveWebSearchResponse | null;
    if (cached) {
      return {
        ...cached,
        timing: {
          ...cached.timing,
          totalMs: Date.now() - totalStart,
          cacheHit: true,
        },
      };
    }
  }

  const queryIntent = classifyWebSearchIntent(query, focus);
  const sortBy: 'relevance' | 'date' = queryIntent.timeSensitive ? 'date' : 'relevance';
  const retrievedAt = new Date().toISOString();

  // Select fast, independent live providers based on query intent
  const providerTasks: Array<
    Promise<{
      items: Array<Omit<LiveWebSource, 'sourceNumber' | 'relevanceScore'>>;
      status: ProviderExecutionStatus;
    }>
  > = [];

  const wantsAcademic = queryIntent.preferredType === 'academic' || queryIntent.preferredType === 'mixed';
  const wantsGeneral = queryIntent.preferredType === 'general' || queryIntent.preferredType === 'mixed';
  const wantsMedical = /\b(clinical|medical|health|disease|drug|patient|cancer|cell|therapy|bio|gene|vaccine|hospital|surgery|dental|pharma|protein)\b/i.test(
    query
  );

  if (wantsAcademic) {
    providerTasks.push(runConnectorProvider('arxiv', query, 4, sortBy, providerTimeoutMs));
    providerTasks.push(runConnectorProvider('openalex', query, 4, sortBy, providerTimeoutMs));
    if (wantsMedical || focus === 'academic') {
      providerTasks.push(runConnectorProvider('pubmed', query, 3, sortBy, providerTimeoutMs));
    }
  } else {
    providerTasks.push(runConnectorProvider('openalex', query, 3, sortBy, providerTimeoutMs));
    providerTasks.push(runConnectorProvider('arxiv', query, 3, sortBy, providerTimeoutMs));
  }

  if (wantsGeneral || focus === 'recent_news') {
    providerTasks.push(
      (async () => {
        const wStart = Date.now();
        try {
          const items = await withTimeout(
            fetchWikipediaSources(query, 4, opts.signal),
            Math.min(providerTimeoutMs, 2_500),
            'web_search:wikipedia'
          );
          return {
            items,
            status: {
              provider: 'wikipedia' as const,
              label: PROVIDER_LABELS.wikipedia,
              status: items.length > 0 ? ('ok' as const) : ('empty' as const),
              latencyMs: Date.now() - wStart,
              resultCount: items.length,
            },
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return {
            items: [],
            status: {
              provider: 'wikipedia' as const,
              label: PROVIDER_LABELS.wikipedia,
              status: isTimeoutError(err) ? ('timeout' as const) : ('error' as const),
              latencyMs: Date.now() - wStart,
              resultCount: 0,
              error: msg.slice(0, 180),
            },
          };
        }
      })()
    );
  }

  const retrievalStart = Date.now();
  const settled = await Promise.all(providerTasks);
  const retrievalMs = Date.now() - retrievalStart;

  const providerStatus: ProviderExecutionStatus[] = settled.map((s) => s.status);
  const googleGroundingStatus: LiveWebSearchResponse['googleGroundingStatus'] =
    isModelQuotaExhausted('tool:google_search') ? 'quota_exhausted' : 'not_used';

  // Deduplicate by normalized URL, DOI, and normalized title
  const rawItems = settled.flatMap((s) => s.items);
  const seenUrls = new Set<string>();
  const seenDois = new Set<string>();
  const seenTitles = new Set<string>();
  const deduped: Array<Omit<LiveWebSource, 'sourceNumber' | 'relevanceScore'> & { relevanceScore: number }> = [];

  for (const item of rawItems) {
    const urlKey = normalizeUrlKey(item.url);
    const titleKey = normalizeTitleKey(item.title);
    const doiKey = item.doi ? item.doi.toLowerCase().trim() : '';

    if (seenUrls.has(urlKey) || (doiKey && seenDois.has(doiKey)) || (titleKey && seenTitles.has(titleKey))) {
      continue;
    }
    seenUrls.add(urlKey);
    if (doiKey) seenDois.add(doiKey);
    if (titleKey) seenTitles.add(titleKey);

    deduped.push({
      ...item,
      relevanceScore: scoreSourceRelevance(item, queryIntent.keywords, queryIntent.timeSensitive),
    });
  }

  deduped.sort((a, b) => b.relevanceScore - a.relevanceScore);
  const sources: LiveWebSource[] = deduped.slice(0, maxResults).map((s, idx) => ({
    ...s,
    sourceNumber: idx + 1,
  }));

  if (sources.length === 0) {
    const allFailed = providerStatus.every((p) => p.status === 'error' || p.status === 'timeout');
    const response: LiveWebSearchResponse = {
      query,
      focus,
      queryIntent,
      answer: allFailed
        ? 'Live search providers timed out or could not be reached right now. Please retry in a moment.'
        : 'No verified sources matched your query across the configured live providers (arXiv, OpenAlex, PubMed, Wikipedia). Try broader or more specific terms.',
      sources: [],
      modelUsed: 'none',
      grounded: false,
      synthesisStatus: 'no_results',
      invalidCitationsRemoved: [],
      googleGroundingStatus,
      providerStatus,
      timing: {
        retrievalMs,
        synthesisMs: 0,
        totalMs: Date.now() - totalStart,
        cacheHit: false,
      },
      retrievedAt,
    };
    return response;
  }

  let answer = '';
  let modelUsed = 'retrieval_only';
  let synthesisStatus: LiveWebSearchResponse['synthesisStatus'] = 'unavailable';
  let synthesisNotice: string | undefined;
  let invalidCitationsRemoved: number[] = [];
  let synthesisMs = 0;

  if (synthesize) {
    const synthStart = Date.now();
    const sourcesBlock = sources
      .map(
        (s) =>
          `[SOURCE ${s.sourceNumber}] (${s.providerLabel}${s.publishedDate ? `, ${s.publishedDate}` : ''})\nTitle: ${s.title}\nURL: ${s.url}\nSnippet: ${s.snippet || '(No abstract/snippet provided by source)'}`
      )
      .join('\n\n');

    const focusInstruction: Record<WebSearchFocus, string> = {
      general: 'Provide a concise, factual summary synthesizing the key points from the sources.',
      academic: 'Highlight key research findings, methods, and publication details from the retrieved papers.',
      recent_news: 'Prioritize the most recently dated items first and always state their publication dates when provided.',
      benchmarks: 'Extract only quantitative comparisons, datasets, and metrics explicitly stated in the source snippets.',
    };

    const prompt = `Question: ${query}\n\nRetrieved live sources:\n\n${sourcesBlock}\n\nWrite a concise Markdown answer (max ~180 words) with bullet points. Cite supporting claims strictly using [SOURCE N] matching the list above. Do NOT invent URLs, paper titles, dates, metrics, or claims not present in the snippets. If snippets are too brief to answer a detail, state that clearly.`;

    const primarySynth = 'gemini-3.5-flash-lite';
    const fallbackSynth = 'gemini-helium';
    const candidates = isModelQuotaExhausted(primarySynth)
      ? [fallbackSynth]
      : [primarySynth, fallbackSynth];

    let synthError: unknown = null;
    for (const model of candidates) {
      if (isModelQuotaExhausted(model) && candidates.length > 1) continue;
      try {
        const ai = getGeminiClient();
        const interaction = await withTimeout(
          ai.interactions.create({
            model,
            input: prompt,
            system_instruction: `You are NAROKA MIND's evidence-grounded research search synthesizer. ${focusInstruction[focus]} Use only the retrieved sources provided. Never fabricate citations.`,
            generation_config: {
              thinking_level: model === primarySynth ? 'minimal' : 'low',
            },
            store: false,
          }),
          synthesisTimeoutMs,
          `web_search_synth:${model}`
        );

        const rawText = (interaction.output_text ?? '').trim();
        if (!rawText) throw new Error('Empty synthesis response.');

        const validated = validateWebAnswerCitations(rawText, sources.length);
        answer = validated.cleanedAnswer;
        invalidCitationsRemoved = validated.invalidCitationsRemoved;
        modelUsed = model;
        synthesisStatus = model === primarySynth ? 'ok' : 'fallback';
        synthError = null;
        break;
      } catch (err) {
        synthError = err;
        if (isDailyQuotaError(err)) {
          markModelQuotaExhausted(model, err);
        } else if (isTimeoutError(err)) {
          markModelTransientTimeout(model);
        }
      }
    }

    synthesisMs = Date.now() - synthStart;
    if (!answer) {
      synthesisStatus = 'unavailable';
      const errMsg = synthError instanceof Error ? synthError.message : '';
      synthesisNotice = errMsg
        ? 'AI summary was temporarily unavailable; showing verified retrieved sources directly.'
        : 'AI summary could not be generated; showing verified retrieved sources directly.';
      answer = `Retrieved **${sources.length} verified live source${sources.length === 1 ? '' : 's'}** directly from ${Array.from(
        new Set(sources.map((s) => s.providerLabel))
      ).join(', ')}. Review the cited cards below for exact titles, dates, snippets, and original URLs.`;
    }
  } else {
    synthesisStatus = 'retrieval_only';
    answer = `Retrieved **${sources.length} verified live source${sources.length === 1 ? '' : 's'}**.`;
  }

  const response: LiveWebSearchResponse = {
    query,
    focus,
    queryIntent,
    answer,
    sources,
    modelUsed,
    grounded: sources.length > 0 && synthesisStatus !== 'unavailable',
    synthesisStatus,
    synthesisNotice,
    invalidCitationsRemoved,
    googleGroundingStatus,
    providerStatus,
    timing: {
      retrievalMs,
      synthesisMs,
      totalMs: Date.now() - totalStart,
      cacheHit: false,
    },
    retrievedAt,
  };

  if (sources.length > 0 && (synthesisStatus === 'ok' || synthesisStatus === 'fallback' || synthesisStatus === 'retrieval_only')) {
    webSearchCache.set(cacheKey, response);
  }

  recordTelemetry({
    category: 'llm',
    operation: 'studio:web_search',
    model: modelUsed,
    latencyMs: response.timing.totalMs,
    inputTokensEst: estimateTokens(query),
    outputTokensEst: estimateTokens(answer),
    status:
      synthesisStatus === 'ok' || synthesisStatus === 'retrieval_only'
        ? 'ok'
        : synthesisStatus === 'fallback'
          ? 'fallback'
          : 'error',
    errorMessage: synthesisNotice,
  });

  return response;
}
