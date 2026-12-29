import { z } from 'zod';
import {
  normalizeDoi,
  safeConnectorFetch,
  safeHttpLink,
} from './httpClient.ts';
import type {
  ConnectorSearchParams,
  ConnectorSearchResult,
  ResearchConnector,
  ResearchPaperRecord,
  ResearchSourceId,
  ServiceHealthReport,
} from './types.ts';

function stripTags(input?: string | null): string | null {
  if (!input) return null;
  const cleaned = input
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || null;
}

function rebuildOpenAlexAbstract(inverted?: Record<string, number[]> | null): string | null {
  if (!inverted || typeof inverted !== 'object') return null;
  const pairs: Array<[number, string]> = [];
  for (const [word, positions] of Object.entries(inverted)) {
    if (!Array.isArray(positions)) continue;
    for (const pos of positions) {
      if (typeof pos === 'number') pairs.push([pos, word]);
    }
  }
  if (pairs.length === 0) return null;
  pairs.sort((a, b) => a[0] - b[0]);
  return pairs.map((p) => p[1]).join(' ').slice(0, 2000);
}

/**
 * Lightweight, zero-dependency XML Atom parser for arXiv API responses.
 */
export function parseArxivAtomXml(xml: string): ResearchPaperRecord[] {
  const entries = xml.match(/<entry>[\s\S]*?<\/entry>/g) ?? [];
  const items: ResearchPaperRecord[] = [];

  for (const entry of entries) {
    const idRaw = entry.match(/<id>([\s\S]*?)<\/id>/)?.[1]?.trim() ?? '';
    const titleRaw = entry.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '';
    const summaryRaw = entry.match(/<summary>([\s\S]*?)<\/summary>/)?.[1] ?? '';
    const published = entry.match(/<published>(\d{4})/)?.[1];
    const doiRaw = entry.match(/<arxiv:doi[^>]*>([\s\S]*?)<\/arxiv:doi>/)?.[1]?.trim();

    const authorMatches = [...entry.matchAll(/<author>\s*<name>([\s\S]*?)<\/name>/g)];
    const authors = authorMatches
      .map((m) => stripTags(m[1]))
      .filter((a): a is string => Boolean(a))
      .slice(0, 12);

    const catMatches = [...entry.matchAll(/<category[^>]*term="([^"]+)"/g)];
    const topics = [...new Set(catMatches.map((m) => m[1]))].slice(0, 6);

    const linkTags = entry.match(/<link\b[^>]*>/g) ?? [];
    const pdfLinkTag = linkTags.find((tag) => /type=["']application\/pdf["']/i.test(tag));
    const pdfHref = pdfLinkTag?.match(/href=["']([^"']+)["']/i)?.[1];
    const arxivId = idRaw.split('/abs/')[1]?.replace(/v\d+$/, '') ?? idRaw;
    const title = stripTags(titleRaw);
    if (!title) continue;

    items.push({
      id: `arxiv:${arxivId || items.length}`,
      source: 'arxiv',
      sourceLabel: 'arXiv',
      title,
      authors,
      year: published ? Number(published) : null,
      journal: 'arXiv Preprint',
      abstract: stripTags(summaryRaw),
      doi: normalizeDoi(doiRaw),
      pmid: null,
      arxivId: arxivId || null,
      citationCount: null,
      topics,
      isOpenAccess: true,
      openAccessPdfUrl: safeHttpLink(pdfHref),
      sourceUrl: safeHttpLink(idRaw) ?? `https://arxiv.org/abs/${encodeURIComponent(arxivId)}`,
      license: 'arXiv license (check individual preprint)',
    });
  }

  return items;
}

function buildHealthResult(
  connector: ResearchConnector,
  res: { ok: boolean; status: number; latencyMs: number; rateLimited: boolean; error?: string },
  extraDetails: string
): ServiceHealthReport {
  const configuration: ServiceHealthReport['configuration'] =
    connector.meta.authMode === 'public'
      ? 'Configured'
      : connector.meta.configuredWithCredentials
        ? 'Configured'
        : 'Optional Key Missing';

  const status: ServiceHealthReport['status'] = res.ok
    ? 'Healthy'
    : res.rateLimited
      ? 'Degraded'
      : 'Unavailable';

  return {
    id: connector.meta.id,
    name: connector.meta.name,
    category: 'research_api',
    configuration,
    status,
    latencyMs: res.latencyMs,
    checkedAt: new Date().toISOString(),
    details: res.ok
      ? extraDetails
      : res.rateLimited
        ? `${extraDetails} (currently rate-limited with HTTP 429)`
        : extraDetails,
    ...(res.ok ? {} : { error: res.error }),
  };
}

// -----------------------------------------------------------------------------
// 1. CROSSREF CONNECTOR
// -----------------------------------------------------------------------------
const CrossrefItemSchema = z.object({
  DOI: z.string().optional(),
  title: z.array(z.string()).optional(),
  author: z
    .array(z.object({ given: z.string().optional(), family: z.string().optional() }))
    .optional(),
  abstract: z.string().optional(),
  'container-title': z.array(z.string()).optional(),
  'is-referenced-by-count': z.number().optional(),
  published: z.object({ 'date-parts': z.array(z.array(z.number())).optional() }).optional(),
  subject: z.array(z.string()).optional(),
  URL: z.string().optional(),
  license: z.array(z.object({ URL: z.string().optional() })).optional(),
});

const CrossrefResponseSchema = z.object({
  message: z.object({
    'total-results': z.number().optional(),
    items: z.array(CrossrefItemSchema).default([]),
  }),
});

function mapCrossrefItem(it: z.infer<typeof CrossrefItemSchema>): ResearchPaperRecord | null {
  const title = stripTags(it.title?.[0]);
  if (!title) return null;
  const doi = normalizeDoi(it.DOI);
  const year = it.published?.['date-parts']?.[0]?.[0] ?? null;
  return {
    id: `crossref:${doi ?? title.slice(0, 40)}`,
    source: 'crossref',
    sourceLabel: 'Crossref',
    title,
    authors: (it.author ?? [])
      .map((a) => [a.given, a.family].filter(Boolean).join(' ').trim())
      .filter(Boolean)
      .slice(0, 12),
    year: typeof year === 'number' ? year : null,
    journal: it['container-title']?.[0] ?? null,
    abstract: stripTags(it.abstract),
    doi,
    pmid: null,
    arxivId: null,
    citationCount: typeof it['is-referenced-by-count'] === 'number' ? it['is-referenced-by-count'] : null,
    topics: (it.subject ?? []).slice(0, 6),
    isOpenAccess: false,
    openAccessPdfUrl: null, // Crossref metadata does not guarantee legal OA PDF
    sourceUrl: safeHttpLink(it.URL) ?? (doi ? `https://doi.org/${doi}` : 'https://api.crossref.org'),
    license: it.license?.[0]?.URL ?? null,
  };
}

const crossrefConnector: ResearchConnector = {
  meta: {
    id: 'crossref',
    name: 'Crossref API',
    category: 'DOI & Publication Metadata',
    authMode: 'polite_pool_email',
    rateLimitNote: 'Public pool; faster priority with CROSSREF_MAILTO',
    envVars: ['CROSSREF_MAILTO'],
    configuredWithCredentials: Boolean(process.env.CROSSREF_MAILTO?.trim()),
    docsUrl: 'https://api.crossref.org/swagger-ui/index.html',
  },
  async search(params: ConnectorSearchParams): Promise<ConnectorSearchResult> {
    const mailto = process.env.CROSSREF_MAILTO?.trim();
    const limit = Math.min(10, Math.max(1, params.limit));
    const page = Math.max(1, params.page ?? 1);
    const offset = (page - 1) * limit;
    const qs = new URLSearchParams({
      query: params.query,
      rows: String(limit),
      offset: String(offset),
    });
    const filters: string[] = [];
    if (params.yearFrom) filters.push(`from-pub-date:${params.yearFrom}`);
    if (params.yearTo) filters.push(`until-pub-date:${params.yearTo}`);
    if (filters.length > 0) qs.set('filter', filters.join(','));
    if (params.sortBy === 'date') {
      qs.set('sort', 'published');
      qs.set('order', 'desc');
    }
    if (mailto) qs.set('mailto', mailto);

    const res = await safeConnectorFetch({
      connectorId: 'crossref',
      url: `https://api.crossref.org/works?${qs.toString()}`,
      timeoutMs: 9500,
      maxRequestsPerMinute: 30,
    });
    if (!res.ok) {
      return {
        source: 'crossref',
        sourceLabel: 'Crossref',
        status: res.rateLimited ? 'rate_limited' : 'error',
        latencyMs: res.latencyMs,
        cached: res.cached,
        totalEstimate: null,
        items: [],
        error: res.error,
      };
    }
    try {
      const parsed = CrossrefResponseSchema.parse(JSON.parse(res.body));
      const items = parsed.message.items
        .map(mapCrossrefItem)
        .filter((x): x is ResearchPaperRecord => x !== null);
      return {
        source: 'crossref',
        sourceLabel: 'Crossref',
        status: 'ok',
        latencyMs: res.latencyMs,
        cached: res.cached,
        totalEstimate: parsed.message['total-results'] ?? items.length,
        items,
      };
    } catch {
      return {
        source: 'crossref',
        sourceLabel: 'Crossref',
        status: 'error',
        latencyMs: res.latencyMs,
        cached: false,
        totalEstimate: null,
        items: [],
        error: 'Unexpected Crossref response schema.',
      };
    }
  },
  async lookupByDoi(doiRaw: string): Promise<ResearchPaperRecord | null> {
    const doi = normalizeDoi(doiRaw);
    if (!doi) return null;
    const mailto = process.env.CROSSREF_MAILTO?.trim();
    const url = `https://api.crossref.org/works/${encodeURIComponent(doi)}${mailto ? `?mailto=${encodeURIComponent(mailto)}` : ''}`;
    const res = await safeConnectorFetch({ connectorId: 'crossref', url, timeoutMs: 9000 });
    if (!res.ok) return null;
    try {
      const parsed = z.object({ message: CrossrefItemSchema }).parse(JSON.parse(res.body));
      return mapCrossrefItem(parsed.message);
    } catch {
      return null;
    }
  },
  async checkHealth(): Promise<ServiceHealthReport> {
    const mailto = process.env.CROSSREF_MAILTO?.trim();
    const res = await safeConnectorFetch({
      connectorId: 'crossref',
      url: `https://api.crossref.org/works?query=research&rows=1${mailto ? `&mailto=${encodeURIComponent(mailto)}` : ''}`,
      timeoutMs: 9000,
      maxRetries: 0,
      cacheTtlBypass: true,
    });
    return buildHealthResult(
      crossrefConnector,
      res,
      mailto ? 'Polite pool enabled via CROSSREF_MAILTO.' : 'Public pool reachable (set CROSSREF_MAILTO for priority).'
    );
  },
};

// -----------------------------------------------------------------------------
// 2. OPENALEX CONNECTOR
// -----------------------------------------------------------------------------
const OpenAlexResponseSchema = z.object({
  meta: z.object({ count: z.number().optional() }).optional(),
  results: z
    .array(
      z.object({
        id: z.string().optional(),
        doi: z.string().nullable().optional(),
        title: z.string().nullable().optional(),
        publication_year: z.number().nullable().optional(),
        cited_by_count: z.number().nullable().optional(),
        authorships: z
          .array(z.object({ author: z.object({ display_name: z.string().optional() }).optional() }))
          .optional(),
        primary_location: z
          .object({
            source: z.object({ display_name: z.string().nullable().optional() }).nullable().optional(),
            pdf_url: z.string().nullable().optional(),
            landing_page_url: z.string().nullable().optional(),
            is_oa: z.boolean().optional(),
            license: z.string().nullable().optional(),
          })
          .nullable()
          .optional(),
        open_access: z
          .object({
            is_oa: z.boolean().optional(),
            oa_url: z.string().nullable().optional(),
          })
          .optional(),
        concepts: z.array(z.object({ display_name: z.string().optional() })).optional(),
        abstract_inverted_index: z.record(z.string(), z.array(z.number())).nullable().optional(),
      })
    )
    .default([]),
});

const openAlexConnector: ResearchConnector = {
  meta: {
    id: 'openalex',
    name: 'OpenAlex API',
    category: 'Scholarly Works, Authors & Concepts',
    authMode: 'optional_key',
    rateLimitNote: 'Shared egress may hit HTTP 429 without OPENALEX_MAILTO or OPENALEX_API_KEY',
    envVars: ['OPENALEX_MAILTO', 'OPENALEX_API_KEY'],
    configuredWithCredentials: Boolean(
      process.env.OPENALEX_MAILTO?.trim() || process.env.OPENALEX_API_KEY?.trim()
    ),
    docsUrl: 'https://docs.openalex.org/',
  },
  async search(params: ConnectorSearchParams): Promise<ConnectorSearchResult> {
    const limit = Math.min(10, Math.max(1, params.limit));
    const page = Math.max(1, params.page ?? 1);
    const qs = new URLSearchParams({
      search: params.query,
      'per-page': String(limit),
      page: String(page),
    });
    const oaFilters: string[] = [];
    if (params.yearFrom) oaFilters.push(`from_publication_date:${params.yearFrom}-01-01`);
    if (params.yearTo) oaFilters.push(`to_publication_date:${params.yearTo}-12-31`);
    if (oaFilters.length > 0) qs.set('filter', oaFilters.join(','));
    if (params.sortBy === 'date') qs.set('sort', 'publication_date:desc');
    if (process.env.OPENALEX_MAILTO?.trim()) qs.set('mailto', process.env.OPENALEX_MAILTO.trim());
    if (process.env.OPENALEX_API_KEY?.trim()) qs.set('api_key', process.env.OPENALEX_API_KEY.trim());

    const res = await safeConnectorFetch({
      connectorId: 'openalex',
      url: `https://api.openalex.org/works?${qs.toString()}`,
      timeoutMs: 8000,
      maxRetries: 0,
      maxRequestsPerMinute: 30,
    });
    if (!res.ok) {
      return {
        source: 'openalex',
        sourceLabel: 'OpenAlex',
        status: res.rateLimited ? 'rate_limited' : 'error',
        latencyMs: res.latencyMs,
        cached: res.cached,
        totalEstimate: null,
        items: [],
        error: res.error,
      };
    }
    try {
      const parsed = OpenAlexResponseSchema.parse(JSON.parse(res.body));
      const items: ResearchPaperRecord[] = [];
      for (const w of parsed.results) {
        const title = stripTags(w.title);
        if (!title) continue;
        const doi = normalizeDoi(w.doi);
        const isOa = Boolean(w.open_access?.is_oa || w.primary_location?.is_oa);
        items.push({
          id: `openalex:${w.id ?? doi ?? title.slice(0, 32)}`,
          source: 'openalex',
          sourceLabel: 'OpenAlex',
          title,
          authors: (w.authorships ?? [])
            .map((a) => a.author?.display_name ?? '')
            .filter(Boolean)
            .slice(0, 12),
          year: w.publication_year ?? null,
          journal: w.primary_location?.source?.display_name ?? null,
          abstract: rebuildOpenAlexAbstract(w.abstract_inverted_index),
          doi,
          pmid: null,
          arxivId: null,
          citationCount: typeof w.cited_by_count === 'number' ? w.cited_by_count : null,
          topics: (w.concepts ?? [])
            .map((c) => c.display_name ?? '')
            .filter(Boolean)
            .slice(0, 6),
          isOpenAccess: isOa,
          openAccessPdfUrl: isOa ? safeHttpLink(w.primary_location?.pdf_url) : null,
          sourceUrl:
            safeHttpLink(w.primary_location?.landing_page_url) ??
            safeHttpLink(w.id) ??
            (doi ? `https://doi.org/${doi}` : 'https://openalex.org'),
          license: w.primary_location?.license ?? null,
        });
      }
      return {
        source: 'openalex',
        sourceLabel: 'OpenAlex',
        status: 'ok',
        latencyMs: res.latencyMs,
        cached: res.cached,
        totalEstimate: parsed.meta?.count ?? items.length,
        items,
      };
    } catch {
      return {
        source: 'openalex',
        sourceLabel: 'OpenAlex',
        status: 'error',
        latencyMs: res.latencyMs,
        cached: false,
        totalEstimate: null,
        items: [],
        error: 'Unexpected OpenAlex response schema.',
      };
    }
  },
  async checkHealth(): Promise<ServiceHealthReport> {
    const qs = new URLSearchParams({ search: 'machine learning', 'per-page': '1' });
    if (process.env.OPENALEX_MAILTO?.trim()) qs.set('mailto', process.env.OPENALEX_MAILTO.trim());
    if (process.env.OPENALEX_API_KEY?.trim()) qs.set('api_key', process.env.OPENALEX_API_KEY.trim());
    const res = await safeConnectorFetch({
      connectorId: 'openalex',
      url: `https://api.openalex.org/works?${qs.toString()}`,
      timeoutMs: 7000,
      maxRetries: 0,
      cacheTtlBypass: true,
    });
    return buildHealthResult(
      openAlexConnector,
      res,
      res.ok
        ? 'OpenAlex works API reachable.'
        : 'Set OPENALEX_MAILTO or OPENALEX_API_KEY to avoid shared-IP HTTP 429 limits.'
    );
  },
};

// -----------------------------------------------------------------------------
// 3. SEMANTIC SCHOLAR CONNECTOR
// -----------------------------------------------------------------------------
const SemanticScholarResponseSchema = z.object({
  total: z.number().optional(),
  data: z
    .array(
      z.object({
        paperId: z.string(),
        title: z.string().nullable().optional(),
        abstract: z.string().nullable().optional(),
        year: z.number().nullable().optional(),
        venue: z.string().nullable().optional(),
        citationCount: z.number().nullable().optional(),
        isOpenAccess: z.boolean().optional(),
        openAccessPdf: z.object({ url: z.string().nullable().optional() }).nullable().optional(),
        externalIds: z
          .object({
            DOI: z.string().optional(),
            PubMed: z.string().optional(),
            ArXiv: z.string().optional(),
          })
          .optional(),
        authors: z.array(z.object({ name: z.string().optional() })).optional(),
        fieldsOfStudy: z.array(z.string()).nullable().optional(),
        url: z.string().optional(),
      })
    )
    .default([]),
});

const semanticScholarConnector: ResearchConnector = {
  meta: {
    id: 'semantic_scholar',
    name: 'Semantic Scholar API',
    category: 'Citations & Academic Paper Graph',
    authMode: 'optional_key',
    rateLimitNote: 'Strict unauthenticated shared limits; set SEMANTIC_SCHOLAR_API_KEY for reliable access',
    envVars: ['SEMANTIC_SCHOLAR_API_KEY'],
    configuredWithCredentials: Boolean(process.env.SEMANTIC_SCHOLAR_API_KEY?.trim()),
    docsUrl: 'https://api.semanticscholar.org/api-docs/',
  },
  async search(params: ConnectorSearchParams): Promise<ConnectorSearchResult> {
    const limit = Math.min(10, Math.max(1, params.limit));
    const page = Math.max(1, params.page ?? 1);
    const qs = new URLSearchParams({
      query: params.query,
      limit: String(limit),
      offset: String((page - 1) * limit),
      fields: 'paperId,title,abstract,year,venue,citationCount,isOpenAccess,openAccessPdf,externalIds,authors,fieldsOfStudy,url',
    });
    if (params.yearFrom && params.yearTo) qs.set('year', `${params.yearFrom}-${params.yearTo}`);
    else if (params.yearFrom) qs.set('year', `${params.yearFrom}-`);
    else if (params.yearTo) qs.set('year', `-${params.yearTo}`);
    const apiKey = process.env.SEMANTIC_SCHOLAR_API_KEY?.trim();

    const res = await safeConnectorFetch({
      connectorId: 'semantic_scholar',
      url: `https://api.semanticscholar.org/graph/v1/paper/search?${qs.toString()}`,
      headers: apiKey ? { 'x-api-key': apiKey } : undefined,
      timeoutMs: 8000,
      maxRetries: 0,
      maxRequestsPerMinute: apiKey ? 55 : 20,
    });
    if (!res.ok) {
      return {
        source: 'semantic_scholar',
        sourceLabel: 'Semantic Scholar',
        status: res.rateLimited ? 'rate_limited' : 'error',
        latencyMs: res.latencyMs,
        cached: res.cached,
        totalEstimate: null,
        items: [],
        error: res.error,
      };
    }
    try {
      const parsed = SemanticScholarResponseSchema.parse(JSON.parse(res.body));
      const items: ResearchPaperRecord[] = [];
      for (const p of parsed.data) {
        const title = stripTags(p.title);
        if (!title) continue;
        const doi = normalizeDoi(p.externalIds?.DOI);
        const isOa = Boolean(p.isOpenAccess);
        items.push({
          id: `s2:${p.paperId}`,
          source: 'semantic_scholar',
          sourceLabel: 'Semantic Scholar',
          title,
          authors: (p.authors ?? []).map((a) => a.name ?? '').filter(Boolean).slice(0, 12),
          year: p.year ?? null,
          journal: p.venue || null,
          abstract: stripTags(p.abstract),
          doi,
          pmid: p.externalIds?.PubMed ?? null,
          arxivId: p.externalIds?.ArXiv ?? null,
          citationCount: typeof p.citationCount === 'number' ? p.citationCount : null,
          topics: (p.fieldsOfStudy ?? []).slice(0, 6),
          isOpenAccess: isOa,
          openAccessPdfUrl: isOa ? safeHttpLink(p.openAccessPdf?.url) : null,
          sourceUrl: safeHttpLink(p.url) ?? `https://www.semanticscholar.org/paper/${encodeURIComponent(p.paperId)}`,
          license: null,
        });
      }
      return {
        source: 'semantic_scholar',
        sourceLabel: 'Semantic Scholar',
        status: 'ok',
        latencyMs: res.latencyMs,
        cached: res.cached,
        totalEstimate: parsed.total ?? items.length,
        items,
      };
    } catch {
      return {
        source: 'semantic_scholar',
        sourceLabel: 'Semantic Scholar',
        status: 'error',
        latencyMs: res.latencyMs,
        cached: false,
        totalEstimate: null,
        items: [],
        error: 'Unexpected Semantic Scholar response schema.',
      };
    }
  },
  async checkHealth(): Promise<ServiceHealthReport> {
    const apiKey = process.env.SEMANTIC_SCHOLAR_API_KEY?.trim();
    const res = await safeConnectorFetch({
      connectorId: 'semantic_scholar',
      url: 'https://api.semanticscholar.org/graph/v1/paper/search?query=science&limit=1&fields=title,year',
      headers: apiKey ? { 'x-api-key': apiKey } : undefined,
      timeoutMs: 7000,
      maxRetries: 0,
      cacheTtlBypass: true,
    });
    return buildHealthResult(
      semanticScholarConnector,
      res,
      res.ok
        ? 'Semantic Scholar Graph API reachable.'
        : 'Add SEMANTIC_SCHOLAR_API_KEY in Settings > Secrets for dedicated rate limits.'
    );
  },
};

// -----------------------------------------------------------------------------
// 4. PUBMED / NCBI E-UTILITIES CONNECTOR
// -----------------------------------------------------------------------------
const PubMedSearchSchema = z.object({
  esearchresult: z.object({
    count: z.string().optional(),
    idlist: z.array(z.string()).default([]),
  }),
});

const pubmedConnector: ResearchConnector = {
  meta: {
    id: 'pubmed',
    name: 'PubMed / NCBI E-utilities',
    category: 'Biomedical Literature',
    authMode: 'optional_key',
    rateLimitNote: '3 req/s without key; 10 req/s with NCBI_API_KEY',
    envVars: ['NCBI_API_KEY', 'NCBI_EMAIL'],
    configuredWithCredentials: Boolean(process.env.NCBI_API_KEY?.trim()),
    docsUrl: 'https://www.ncbi.nlm.nih.gov/books/NBK25501/',
  },
  async search(params: ConnectorSearchParams): Promise<ConnectorSearchResult> {
    const apiKey = process.env.NCBI_API_KEY?.trim();
    const email = process.env.NCBI_EMAIL?.trim();
    const limit = Math.min(10, Math.max(1, params.limit));
    const page = Math.max(1, params.page ?? 1);
    const retstart = (page - 1) * limit;
    const minYear = params.yearFrom ?? 1800;
    const maxYear = params.yearTo ?? 3000;
    const term =
      params.yearFrom || params.yearTo
        ? `(${params.query}) AND (${minYear}[PDAT] : ${maxYear}[PDAT])`
        : params.query;
    const searchQs = new URLSearchParams({
      db: 'pubmed',
      term,
      retmax: String(limit),
      retstart: String(retstart),
      retmode: 'json',
    });
    if (params.sortBy === 'date') searchQs.set('sort', 'pub_date');
    if (apiKey) searchQs.set('api_key', apiKey);
    if (email) searchQs.set('email', email);

    const searchRes = await safeConnectorFetch({
      connectorId: 'pubmed',
      url: `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?${searchQs.toString()}`,
      timeoutMs: 8000,
      maxRequestsPerMinute: apiKey ? 180 : 60,
    });
    if (!searchRes.ok) {
      return {
        source: 'pubmed',
        sourceLabel: 'PubMed',
        status: searchRes.rateLimited ? 'rate_limited' : 'error',
        latencyMs: searchRes.latencyMs,
        cached: searchRes.cached,
        totalEstimate: null,
        items: [],
        error: searchRes.error,
      };
    }

    try {
      const sParsed = PubMedSearchSchema.parse(JSON.parse(searchRes.body));
      const ids = sParsed.esearchresult.idlist;
      if (ids.length === 0) {
        return {
          source: 'pubmed',
          sourceLabel: 'PubMed',
          status: 'ok',
          latencyMs: searchRes.latencyMs,
          cached: searchRes.cached,
          totalEstimate: 0,
          items: [],
        };
      }

      const sumQs = new URLSearchParams({
        db: 'pubmed',
        id: ids.join(','),
        retmode: 'json',
      });
      if (apiKey) sumQs.set('api_key', apiKey);
      if (email) sumQs.set('email', email);

      const sumRes = await safeConnectorFetch({
        connectorId: 'pubmed',
        url: `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?${sumQs.toString()}`,
        timeoutMs: 8000,
        maxRequestsPerMinute: apiKey ? 180 : 60,
      });
      if (!sumRes.ok) {
        return {
          source: 'pubmed',
          sourceLabel: 'PubMed',
          status: sumRes.rateLimited ? 'rate_limited' : 'error',
          latencyMs: searchRes.latencyMs + sumRes.latencyMs,
          cached: false,
          totalEstimate: Number(sParsed.esearchresult.count ?? 0) || null,
          items: [],
          error: sumRes.error,
        };
      }

      const sumJson = JSON.parse(sumRes.body) as {
        result?: Record<string, Record<string, unknown>>;
      };
      const items: ResearchPaperRecord[] = [];
      for (const pmid of ids) {
        const rec = sumJson.result?.[pmid];
        if (!rec) continue;
        const title = stripTags(typeof rec.title === 'string' ? rec.title : '');
        if (!title) continue;
        const authorsArr = Array.isArray(rec.authors)
          ? (rec.authors as Array<{ name?: string }>).map((a) => a.name ?? '').filter(Boolean)
          : [];
        const pubDate = typeof rec.pubdate === 'string' ? rec.pubdate : '';
        const yearMatch = pubDate.match(/\b(19|20)\d{2}\b/);
        const articleIds = Array.isArray(rec.articleids)
          ? (rec.articleids as Array<{ idtype?: string; value?: string }>)
          : [];
        const doiVal = articleIds.find((a) => a.idtype === 'doi')?.value;
        const pmcVal = articleIds.find((a) => a.idtype === 'pmc')?.value;

        items.push({
          id: `pubmed:${pmid}`,
          source: 'pubmed',
          sourceLabel: 'PubMed',
          title,
          authors: authorsArr.slice(0, 12),
          year: yearMatch ? Number(yearMatch[0]) : null,
          journal: typeof rec.fulljournalname === 'string' ? rec.fulljournalname : null,
          abstract: null,
          doi: normalizeDoi(doiVal),
          pmid,
          arxivId: null,
          citationCount: null,
          topics: ['Biomedical'],
          isOpenAccess: Boolean(pmcVal),
          openAccessPdfUrl: pmcVal
            ? safeHttpLink(`https://pmc.ncbi.nlm.nih.gov/articles/${encodeURIComponent(pmcVal)}/pdf/`)
            : null,
          sourceUrl: `https://pubmed.ncbi.nlm.nih.gov/${encodeURIComponent(pmid)}/`,
          license: null,
        });
      }

      return {
        source: 'pubmed',
        sourceLabel: 'PubMed',
        status: 'ok',
        latencyMs: searchRes.latencyMs + sumRes.latencyMs,
        cached: searchRes.cached && sumRes.cached,
        totalEstimate: Number(sParsed.esearchresult.count ?? items.length) || items.length,
        items,
      };
    } catch {
      return {
        source: 'pubmed',
        sourceLabel: 'PubMed',
        status: 'error',
        latencyMs: searchRes.latencyMs,
        cached: false,
        totalEstimate: null,
        items: [],
        error: 'Unexpected PubMed response schema.',
      };
    }
  },
  async checkHealth(): Promise<ServiceHealthReport> {
    const apiKey = process.env.NCBI_API_KEY?.trim();
    const res = await safeConnectorFetch({
      connectorId: 'pubmed',
      url: `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term=health&retmax=1&retmode=json${apiKey ? `&api_key=${encodeURIComponent(apiKey)}` : ''}`,
      timeoutMs: 8000,
      maxRetries: 0,
      cacheTtlBypass: true,
    });
    return buildHealthResult(
      pubmedConnector,
      res,
      apiKey ? 'NCBI E-utilities reachable (API key enabled).' : 'NCBI E-utilities reachable (3 req/s public limit).'
    );
  },
};

// -----------------------------------------------------------------------------
// 5. EUROPE PMC CONNECTOR
// -----------------------------------------------------------------------------
const EuropePmcSchema = z.object({
  hitCount: z.number().optional(),
  resultList: z.object({
    result: z
      .array(
        z.object({
          id: z.string().optional(),
          pmid: z.string().optional(),
          pmcid: z.string().optional(),
          doi: z.string().optional(),
          title: z.string().optional(),
          authorString: z.string().optional(),
          journalTitle: z.string().optional(),
          pubYear: z.string().optional(),
          citedByCount: z.number().optional(),
          abstractText: z.string().optional(),
          isOpenAccess: z.string().optional(),
        })
      )
      .default([]),
  }),
});

const europePmcConnector: ResearchConnector = {
  meta: {
    id: 'europe_pmc',
    name: 'Europe PMC API',
    category: 'Biomedical & Life Sciences',
    authMode: 'public',
    rateLimitNote: 'Open public REST API; no key required',
    envVars: [],
    configuredWithCredentials: true,
    docsUrl: 'https://europepmc.org/RestfulWebService',
  },
  async search(params: ConnectorSearchParams): Promise<ConnectorSearchResult> {
    const minYear = params.yearFrom ?? 1800;
    const maxYear = params.yearTo ?? 3000;
    const q =
      params.yearFrom || params.yearTo
        ? `${params.query} AND PUB_YEAR:[${minYear} TO ${maxYear}]`
        : params.query;
    const page = Math.max(1, params.page ?? 1);
    const qs = new URLSearchParams({
      query: q,
      format: 'json',
      resultType: 'core',
      pageSize: String(Math.min(10, Math.max(1, params.limit))),
      page: String(page),
    });
    if (params.sortBy === 'date') qs.set('sort', 'P_PDATE_D desc');
    const res = await safeConnectorFetch({
      connectorId: 'europe_pmc',
      url: `https://www.ebi.ac.uk/europepmc/webservices/rest/search?${qs.toString()}`,
      timeoutMs: 8500,
      maxRequestsPerMinute: 45,
    });
    if (!res.ok) {
      return {
        source: 'europe_pmc',
        sourceLabel: 'Europe PMC',
        status: res.rateLimited ? 'rate_limited' : 'error',
        latencyMs: res.latencyMs,
        cached: res.cached,
        totalEstimate: null,
        items: [],
        error: res.error,
      };
    }
    try {
      const parsed = EuropePmcSchema.parse(JSON.parse(res.body));
      const items: ResearchPaperRecord[] = [];
      for (const r of parsed.resultList.result) {
        const title = stripTags(r.title);
        if (!title) continue;
        const doi = normalizeDoi(r.doi);
        const isOa = r.isOpenAccess === 'Y';
        const pmcid = r.pmcid?.trim() || null;
        items.push({
          id: `epmc:${pmcid ?? r.pmid ?? r.id ?? doi ?? title.slice(0, 32)}`,
          source: 'europe_pmc',
          sourceLabel: 'Europe PMC',
          title,
          authors: (r.authorString ?? '')
            .split(',')
            .map((a) => a.trim().replace(/\.$/, ''))
            .filter(Boolean)
            .slice(0, 12),
          year: r.pubYear && /^\d{4}$/.test(r.pubYear) ? Number(r.pubYear) : null,
          journal: r.journalTitle ?? null,
          abstract: stripTags(r.abstractText),
          doi,
          pmid: r.pmid ?? null,
          arxivId: null,
          citationCount: typeof r.citedByCount === 'number' ? r.citedByCount : null,
          topics: ['Life Sciences'],
          isOpenAccess: isOa,
          openAccessPdfUrl:
            isOa && pmcid
              ? safeHttpLink(`https://europepmc.org/backend/ptpmcrender.fcgi?accid=${encodeURIComponent(pmcid)}&blobtype=pdf`)
              : null,
          sourceUrl: pmcid
            ? `https://europepmc.org/article/PMC/${encodeURIComponent(pmcid)}`
            : r.pmid
              ? `https://europepmc.org/article/MED/${encodeURIComponent(r.pmid)}`
              : 'https://europepmc.org',
          license: isOa ? 'Open Access (see Europe PMC record)' : null,
        });
      }
      return {
        source: 'europe_pmc',
        sourceLabel: 'Europe PMC',
        status: 'ok',
        latencyMs: res.latencyMs,
        cached: res.cached,
        totalEstimate: parsed.hitCount ?? items.length,
        items,
      };
    } catch {
      return {
        source: 'europe_pmc',
        sourceLabel: 'Europe PMC',
        status: 'error',
        latencyMs: res.latencyMs,
        cached: false,
        totalEstimate: null,
        items: [],
        error: 'Unexpected Europe PMC response schema.',
      };
    }
  },
  async checkHealth(): Promise<ServiceHealthReport> {
    const res = await safeConnectorFetch({
      connectorId: 'europe_pmc',
      url: 'https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=medicine&format=json&pageSize=1',
      timeoutMs: 8000,
      maxRetries: 0,
      cacheTtlBypass: true,
    });
    return buildHealthResult(europePmcConnector, res, 'Europe PMC REST search API reachable.');
  },
};

// -----------------------------------------------------------------------------
// 6. arXiv CONNECTOR
// -----------------------------------------------------------------------------
const ARXIV_STOPWORDS = new Set([
  'in', 'of', 'the', 'and', 'or', 'for', 'to', 'a', 'an', 'on', 'with', 'by', 'using', 'via', 'from', 'at', 'as',
]);

function buildArxivSearchQuery(rawQuery: string): string {
  const cleaned = rawQuery.replace(/[()[\]{}:"]/g, ' ').trim();
  const tokens = cleaned
    .split(/\s+/)
    .map((t) => t.replace(/^[^a-zA-Z0-9-]+|[^a-zA-Z0-9-]+$/g, ''))
    .filter((t) => t.length >= 2);
  const meaningful = tokens.filter((t) => !ARXIV_STOPWORDS.has(t.toLowerCase()));
  const selected = (meaningful.length > 0 ? meaningful : tokens).slice(0, 6);
  if (selected.length === 0) return `all:${rawQuery.trim()}`;
  return selected.map((term) => `all:${term}`).join(' AND ');
}

const arxivConnector: ResearchConnector = {
  meta: {
    id: 'arxiv',
    name: 'arXiv API',
    category: 'Scientific Preprints (CS, Physics, Math)',
    authMode: 'public',
    rateLimitNote: 'Open Atom feed; recommended <= 1 request per 3 seconds',
    envVars: [],
    configuredWithCredentials: true,
    docsUrl: 'https://info.arxiv.org/help/api/index.html',
  },
  async search(params: ConnectorSearchParams): Promise<ConnectorSearchResult> {
    const limit = Math.min(20, Math.max(1, params.limit));
    const page = Math.max(1, params.page ?? 1);
    const start = (page - 1) * limit;
    const fetchLimit = params.yearFrom || params.yearTo ? Math.min(40, limit * 2) : limit;
    const qs = new URLSearchParams({
      search_query: buildArxivSearchQuery(params.query),
      start: String(start),
      max_results: String(fetchLimit),
      sortBy: params.sortBy === 'date' ? 'submittedDate' : 'relevance',
      sortOrder: 'descending',
    });
    const res = await safeConnectorFetch({
      connectorId: 'arxiv',
      url: `https://export.arxiv.org/api/query?${qs.toString()}`,
      timeoutMs: 9000,
      maxRequestsPerMinute: 20,
    });
    if (!res.ok) {
      return {
        source: 'arxiv',
        sourceLabel: 'arXiv',
        status: res.rateLimited ? 'rate_limited' : 'error',
        latencyMs: res.latencyMs,
        cached: res.cached,
        totalEstimate: null,
        items: [],
        error: res.error,
      };
    }
    let items = parseArxivAtomXml(res.body);
    if (params.yearFrom) {
      items = items.filter((item) => !item.year || item.year >= params.yearFrom!);
    }
    if (params.yearTo) {
      items = items.filter((item) => !item.year || item.year <= params.yearTo!);
    }
    items = items.slice(0, limit);
    const totalMatch = res.body.match(/<opensearch:totalResults[^>]*>(\d+)<\/opensearch:totalResults>/);
    return {
      source: 'arxiv',
      sourceLabel: 'arXiv',
      status: 'ok',
      latencyMs: res.latencyMs,
      cached: res.cached,
      totalEstimate: totalMatch ? Number(totalMatch[1]) : items.length,
      items,
    };
  },
  async checkHealth(): Promise<ServiceHealthReport> {
    const res = await safeConnectorFetch({
      connectorId: 'arxiv',
      url: 'https://export.arxiv.org/api/query?search_query=all:science&max_results=1',
      timeoutMs: 7000,
      maxRetries: 0,
      cacheTtlBypass: true,
    });
    return buildHealthResult(arxivConnector, res, 'arXiv Atom export API reachable.');
  },
};

// -----------------------------------------------------------------------------
// 7. DOAJ CONNECTOR
// -----------------------------------------------------------------------------
const DoajSchema = z.object({
  total: z.number().optional(),
  results: z
    .array(
      z.object({
        id: z.string().optional(),
        bibjson: z.object({
          title: z.string().optional(),
          abstract: z.string().optional(),
          year: z.string().optional(),
          author: z.array(z.object({ name: z.string().optional() })).optional(),
          journal: z.object({ title: z.string().optional() }).optional(),
          identifier: z.array(z.object({ type: z.string().optional(), id: z.string().optional() })).optional(),
          link: z
            .array(z.object({ type: z.string().optional(), url: z.string().optional(), content_type: z.string().optional() }))
            .optional(),
          subject: z.array(z.object({ term: z.string().optional() })).optional(),
        }),
      })
    )
    .default([]),
});

const doajConnector: ResearchConnector = {
  meta: {
    id: 'doaj',
    name: 'DOAJ API',
    category: 'Open-Access Journal Discovery',
    authMode: 'optional_key',
    rateLimitNote: 'Public search API; optional DOAJ_API_KEY for extended limits',
    envVars: ['DOAJ_API_KEY'],
    configuredWithCredentials: Boolean(process.env.DOAJ_API_KEY?.trim()),
    docsUrl: 'https://doaj.org/api/docs',
  },
  async search(params: ConnectorSearchParams): Promise<ConnectorSearchResult> {
    const pageSize = String(Math.min(10, Math.max(1, params.limit)));
    const page = Math.max(1, params.page ?? 1);
    const apiKey = process.env.DOAJ_API_KEY?.trim();
    const res = await safeConnectorFetch({
      connectorId: 'doaj',
      url: `https://doaj.org/api/search/articles/${encodeURIComponent(params.query)}?pageSize=${pageSize}&page=${page}`,
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
      timeoutMs: 8000,
      maxRequestsPerMinute: 45,
    });
    if (!res.ok) {
      return {
        source: 'doaj',
        sourceLabel: 'DOAJ',
        status: res.rateLimited ? 'rate_limited' : 'error',
        latencyMs: res.latencyMs,
        cached: res.cached,
        totalEstimate: null,
        items: [],
        error: res.error,
      };
    }
    try {
      const parsed = DoajSchema.parse(JSON.parse(res.body));
      const items: ResearchPaperRecord[] = [];
      for (const r of parsed.results) {
        const b = r.bibjson;
        const title = stripTags(b.title);
        if (!title) continue;
        const yearNum = b.year && /^\d{4}$/.test(b.year) ? Number(b.year) : null;
        if (params.yearFrom && yearNum && yearNum < params.yearFrom) continue;
        if (params.yearTo && yearNum && yearNum > params.yearTo) continue;
        const doiVal = b.identifier?.find((i) => i.type?.toLowerCase() === 'doi')?.id;
        const doi = normalizeDoi(doiVal);
        const fulltextLink = b.link?.find((l) => l.type === 'fulltext')?.url;
        const isPdf = b.link?.find((l) => l.type === 'fulltext' && l.content_type?.toLowerCase().includes('pdf'))?.url;

        items.push({
          id: `doaj:${r.id ?? doi ?? title.slice(0, 32)}`,
          source: 'doaj',
          sourceLabel: 'DOAJ',
          title,
          authors: (b.author ?? []).map((a) => a.name ?? '').filter(Boolean).slice(0, 12),
          year: yearNum,
          journal: b.journal?.title ?? null,
          abstract: stripTags(b.abstract),
          doi,
          pmid: null,
          arxivId: null,
          citationCount: null,
          topics: (b.subject ?? []).map((s) => s.term ?? '').filter(Boolean).slice(0, 6),
          isOpenAccess: true,
          openAccessPdfUrl: safeHttpLink(isPdf),
          sourceUrl: safeHttpLink(fulltextLink) ?? (doi ? `https://doi.org/${doi}` : 'https://doaj.org'),
          license: 'Open Access (DOAJ indexed)',
        });
      }
      return {
        source: 'doaj',
        sourceLabel: 'DOAJ',
        status: 'ok',
        latencyMs: res.latencyMs,
        cached: res.cached,
        totalEstimate: parsed.total ?? items.length,
        items,
      };
    } catch {
      return {
        source: 'doaj',
        sourceLabel: 'DOAJ',
        status: 'error',
        latencyMs: res.latencyMs,
        cached: false,
        totalEstimate: null,
        items: [],
        error: 'Unexpected DOAJ response schema.',
      };
    }
  },
  async checkHealth(): Promise<ServiceHealthReport> {
    const res = await safeConnectorFetch({
      connectorId: 'doaj',
      url: 'https://doaj.org/api/search/articles/science?pageSize=1',
      timeoutMs: 7000,
      maxRetries: 0,
      cacheTtlBypass: true,
    });
    return buildHealthResult(doajConnector, res, 'DOAJ open-access search API reachable.');
  },
};

export const RESEARCH_CONNECTORS: Record<ResearchSourceId, ResearchConnector> = {
  crossref: crossrefConnector,
  openalex: openAlexConnector,
  semantic_scholar: semanticScholarConnector,
  pubmed: pubmedConnector,
  europe_pmc: europePmcConnector,
  arxiv: arxivConnector,
  doaj: doajConnector,
};

export const ALL_CONNECTOR_LIST: ResearchConnector[] = Object.values(RESEARCH_CONNECTORS);

export function deduplicatePapers(records: ResearchPaperRecord[]): ResearchPaperRecord[] {
  const seenIds = new Set<string>();
  const seenDois = new Set<string>();
  const seenTitles = new Set<string>();
  const out: ResearchPaperRecord[] = [];
  for (const r of records) {
    if (seenIds.has(r.id)) continue;
    const doiKey = r.doi?.toLowerCase() ?? null;
    const titleKey = r.title.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 80);
    if (doiKey && seenDois.has(doiKey)) continue;
    if (titleKey.length > 12 && seenTitles.has(titleKey)) continue;
    seenIds.add(r.id);
    if (doiKey) seenDois.add(doiKey);
    if (titleKey.length > 12) seenTitles.add(titleKey);
    out.push(r);
  }
  return out;
}
