import { ScopedTtlCache } from '../perf/cache.ts';

const ALLOWED_RESEARCH_HOSTS = new Set([
  'api.crossref.org',
  'api.openalex.org',
  'api.semanticscholar.org',
  'eutils.ncbi.nlm.nih.gov',
  'www.ebi.ac.uk',
  'export.arxiv.org',
  'doaj.org',
  'www.googleapis.com',
]);

// Reuse existing LRU + TTL cache for 5-minute scholarly API response caching
const connectorResponseCache = new ScopedTtlCache<string>('research_connectors', 150, 5 * 60_000);

// Per-connector sliding window request timestamps
const rateWindows = new Map<string, number[]>();

export function sanitizeExternalError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/api_key=[^&\s]+/gi, 'api_key=[REDACTED]')
    .replace(/x-api-key['":\s]+[^,\s]+/gi, 'x-api-key: [REDACTED]')
    .replace(/AIza[A-Za-z0-9_-]{20,}/g, '[REDACTED]')
    .slice(0, 260);
}

export function assertAllowedExternalUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid external service URL.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`Disallowed URL scheme "${parsed.protocol}" — HTTPS is required.`);
  }
  if (!ALLOWED_RESEARCH_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(`Host "${parsed.hostname}" is not in the approved research API allowlist.`);
  }
  return parsed;
}

export function safeHttpLink(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString();
    return null;
  } catch {
    return null;
  }
}

export function normalizeDoi(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw
    .trim()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .trim();
  if (!/^10\.\d{4,9}\/\S+$/i.test(cleaned)) return null;
  return cleaned.toLowerCase();
}

function checkConnectorRateLimit(connectorId: string, maxPerMin: number): boolean {
  const now = Date.now();
  const windowMs = 60_000;
  const recent = (rateWindows.get(connectorId) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= maxPerMin) {
    return false;
  }
  recent.push(now);
  rateWindows.set(connectorId, recent);
  return true;
}

export interface SafeFetchOptions {
  connectorId: string;
  url: string;
  timeoutMs?: number;
  maxRetries?: number;
  maxRequestsPerMinute?: number;
  headers?: Record<string, string>;
  cacheTtlBypass?: boolean;
}

export interface SafeFetchResponse {
  ok: boolean;
  status: number;
  body: string;
  latencyMs: number;
  cached: boolean;
  rateLimited: boolean;
  error?: string;
}

export async function safeConnectorFetch(opts: SafeFetchOptions): Promise<SafeFetchResponse> {
  const parsedUrl = assertAllowedExternalUrl(opts.url);
  const cacheKey = `${opts.connectorId}:${parsedUrl.toString()}`;

  if (!opts.cacheTtlBypass) {
    const cached = connectorResponseCache.get(cacheKey);
    if (cached !== null) {
      return {
        ok: true,
        status: 200,
        body: cached,
        latencyMs: 0,
        cached: true,
        rateLimited: false,
      };
    }
  }

  const maxRpm = opts.maxRequestsPerMinute ?? 30;
  if (!checkConnectorRateLimit(opts.connectorId, maxRpm)) {
    return {
      ok: false,
      status: 429,
      body: '',
      latencyMs: 0,
      cached: false,
      rateLimited: true,
      error: `Local rate limit reached (${maxRpm}/min) for ${opts.connectorId}.`,
    };
  }

  const timeoutMs = opts.timeoutMs ?? 8000;
  const maxRetries = opts.maxRetries ?? 1;
  const start = Date.now();

  const mailto =
    process.env.CROSSREF_MAILTO?.trim() ||
    process.env.OPENALEX_MAILTO?.trim() ||
    process.env.NCBI_EMAIL?.trim() ||
    undefined;
  const userAgent = mailto
    ? `ResearchMindAI/1.0 (Academic Research Platform; mailto:${mailto})`
    : 'ResearchMindAI/1.0 (Academic Research Platform)';

  let lastStatus = 0;
  let lastError = '';

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(parsedUrl.toString(), {
        method: 'GET',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          'User-Agent': userAgent,
          Accept: 'application/json, application/atom+xml, text/xml;q=0.9, */*;q=0.1',
          ...(opts.headers ?? {}),
        },
      });
      const body = await res.text();
      lastStatus = res.status;

      if (res.ok) {
        if (!opts.cacheTtlBypass && body.length > 0 && body.length < 400_000) {
          connectorResponseCache.set(cacheKey, body);
        }
        return {
          ok: true,
          status: res.status,
          body,
          latencyMs: Date.now() - start,
          cached: false,
          rateLimited: false,
        };
      }

      if (res.status === 429) {
        const retryAfter = Number(res.headers.get('retry-after') ?? 0);
        // Only retry once on short explicit backoff
        if (attempt < maxRetries && retryAfter > 0 && retryAfter <= 2) {
          await new Promise((r) => setTimeout(r, retryAfter * 1000));
          continue;
        }
        return {
          ok: false,
          status: 429,
          body: '',
          latencyMs: Date.now() - start,
          cached: false,
          rateLimited: true,
          error: `Upstream API rate limit reached (HTTP 429).`,
        };
      }

      if (res.status >= 500 && attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
        continue;
      }

      lastError = `HTTP ${res.status} returned by upstream service.`;
      break;
    } catch (err) {
      lastError = sanitizeExternalError(err);
      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
        continue;
      }
      break;
    }
  }

  return {
    ok: false,
    status: lastStatus,
    body: '',
    latencyMs: Date.now() - start,
    cached: false,
    rateLimited: lastStatus === 429,
    error: lastError || 'External research request failed.',
  };
}
