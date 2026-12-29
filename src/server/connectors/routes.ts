import { Router, type Response } from 'express';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import { activityLogs, researchCollections, savedInsights } from '../../db/schema.ts';
import { requireAuth, type AuthRequest } from '../../middleware/auth.ts';
import { runFullHealthChecks } from '../health.ts';
import { dashboardCache } from '../perf/cache.ts';
import { normalizeDoi } from './httpClient.ts';
import {
  ALL_CONNECTOR_LIST,
  deduplicatePapers,
  RESEARCH_CONNECTORS,
} from './registry.ts';
import type {
  ConnectorSearchResult,
  ResearchPaperRecord,
  ResearchSourceId,
} from './types.ts';

export const integrationsRouter = Router();
integrationsRouter.use(requireAuth);

const VALID_SOURCES = new Set<ResearchSourceId>([
  'crossref',
  'openalex',
  'semantic_scholar',
  'pubmed',
  'europe_pmc',
  'arxiv',
  'doaj',
]);

// Per-user search rate limit (30 searches / 2 min)
const searchBuckets = new Map<string, number[]>();
function checkSearchRateLimit(userId: number, res: Response): boolean {
  const key = `srch_${userId}`;
  const now = Date.now();
  const windowMs = 2 * 60 * 1000;
  const recent = (searchBuckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= 30) {
    res.status(429).json({ error: 'Too many literature search requests. Please pause briefly.' });
    return false;
  }
  recent.push(now);
  searchBuckets.set(key, recent);
  return true;
}

/**
 * GET /api/integrations/connectors
 * Lists all modular scholarly research connectors and their config/rate-limit metadata.
 */
integrationsRouter.get('/connectors', (_req: AuthRequest, res: Response) => {
  res.json({
    connectors: ALL_CONNECTOR_LIST.map((c) => c.meta),
  });
});

/**
 * GET /api/integrations/health?refresh=true
 * Runs genuine connectivity probes across all 12 services (no fabricated statuses).
 */
integrationsRouter.get('/health', async (req: AuthRequest, res: Response) => {
  try {
    const forceRefresh = req.query.refresh === 'true';
    const snapshot = await runFullHealthChecks({
      forceRefresh,
      includeGeminiLivePing: true,
    });
    res.json(snapshot);
  } catch (error) {
    console.error('GET /api/integrations/health failed:', error);
    res.status(500).json({ error: 'Failed to execute live health checks.' });
  }
});

/**
 * GET /api/integrations/search?q=...&sources=arxiv,pubmed,...&limit=5&yearFrom=2020
 * Federated parallel search across selected scholarly APIs with partial-failure isolation.
 */
integrationsRouter.get('/search', async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.dbUser!.id;
    if (!checkSearchRateLimit(userId, res)) return;

    const querySchema = z.object({
      q: z.string().trim().min(2).max(240),
      sources: z.string().optional(),
      limit: z.coerce.number().int().min(1).max(20).optional().default(5),
      page: z.coerce.number().int().min(1).max(25).optional().default(1),
      yearFrom: z.coerce.number().int().min(1900).max(2100).optional(),
      yearTo: z.coerce.number().int().min(1900).max(2100).optional(),
      sortBy: z.enum(['relevance', 'date']).optional().default('relevance'),
    });

    const parsed = querySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide a search query of at least 2 characters and valid filters.' });
      return;
    }

    if (
      parsed.data.yearFrom !== undefined &&
      parsed.data.yearTo !== undefined &&
      parsed.data.yearFrom > parsed.data.yearTo
    ) {
      res.status(400).json({ error: 'yearFrom cannot be greater than yearTo.' });
      return;
    }

    const requestedSources: ResearchSourceId[] = parsed.data.sources
      ? parsed.data.sources
          .split(',')
          .map((s) => s.trim() as ResearchSourceId)
          .filter((s) => VALID_SOURCES.has(s))
      : ['arxiv', 'europe_pmc', 'pubmed', 'doaj', 'crossref'];

    if (requestedSources.length === 0) {
      res.status(400).json({ error: 'Select at least one valid scholarly research source.' });
      return;
    }

    const settled = await Promise.allSettled(
      requestedSources.map((src) =>
        RESEARCH_CONNECTORS[src].search({
          query: parsed.data.q,
          limit: parsed.data.limit,
          page: parsed.data.page,
          yearFrom: parsed.data.yearFrom,
          yearTo: parsed.data.yearTo,
          sortBy: parsed.data.sortBy,
        })
      )
    );

    const sourceResults: ConnectorSearchResult[] = [];
    const combinedItems: ResearchPaperRecord[] = [];

    for (let i = 0; i < settled.length; i++) {
      const s = settled[i];
      const srcId = requestedSources[i];
      if (s.status === 'fulfilled') {
        sourceResults.push(s.value);
        combinedItems.push(...s.value.items);
      } else {
        sourceResults.push({
          source: srcId,
          sourceLabel: RESEARCH_CONNECTORS[srcId].meta.name,
          status: 'error',
          latencyMs: 0,
          cached: false,
          totalEstimate: null,
          items: [],
          error: 'Connector invocation failed unexpectedly.',
        });
      }
    }

    const deduplicated = deduplicatePapers(combinedItems);
    const hasMore = sourceResults.some((sr) => {
      if (sr.status !== 'ok') return false;
      if (sr.totalEstimate !== null) {
        return sr.totalEstimate > parsed.data.page * parsed.data.limit;
      }
      return sr.items.length >= parsed.data.limit;
    });

    res.json({
      query: parsed.data.q,
      page: parsed.data.page,
      limit: parsed.data.limit,
      hasMore,
      sortBy: parsed.data.sortBy,
      totalReturned: deduplicated.length,
      sources: sourceResults,
      items: deduplicated,
    });
  } catch (error) {
    console.error('GET /api/integrations/search failed:', error);
    res.status(500).json({ error: 'Federated scholarly search failed.' });
  }
});

/**
 * GET /api/integrations/doi?doi=10.1038/...
 * Resolves verified DOI metadata via Crossref without bypassing paywalls.
 */
integrationsRouter.get('/doi', async (req: AuthRequest, res: Response) => {
  try {
    const doi = normalizeDoi(typeof req.query.doi === 'string' ? req.query.doi : null);
    if (!doi) {
      res.status(400).json({ error: 'Provide a valid DOI (e.g., 10.1038/nature12373).' });
      return;
    }
    const item = await RESEARCH_CONNECTORS.crossref.lookupByDoi?.(doi);
    if (!item) {
      res.status(404).json({ error: `No metadata record found in Crossref for DOI ${doi}.` });
      return;
    }
    res.json({ item });
  } catch (error) {
    console.error('GET /api/integrations/doi failed:', error);
    res.status(500).json({ error: 'DOI lookup failed.' });
  }
});

const saveInsightSchema = z.object({
  title: z.string().trim().min(2).max(240),
  sourceLabel: z.string().trim().min(1).max(80),
  sourceUrl: z.string().url().max(500),
  authors: z.array(z.string().max(120)).max(20).optional().default([]),
  year: z.number().int().min(1800).max(2100).nullable().optional(),
  journal: z.string().max(240).nullable().optional(),
  doi: z.string().max(160).nullable().optional(),
  arxivId: z.string().max(80).nullable().optional(),
  abstract: z.string().max(4000).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(12).optional().default([]),
  collectionId: z.number().int().positive().nullable().optional(),
});

/**
 * POST /api/integrations/save-insight
 * Saves a discovered paper's attributed metadata & abstract into saved_insights
 * with per-user duplicate detection (DOI, arXiv ID, or normalized title) plus
 * optional collection & tag organization.
 */
integrationsRouter.post('/save-insight', async (req: AuthRequest, res: Response) => {
  try {
    const parsed = saveInsightSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid paper metadata payload.' });
      return;
    }
    const userId = req.dbUser!.id;
    const p = parsed.data;

    // Validate safe URL scheme
    const u = new URL(p.sourceUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') {
      res.status(400).json({ error: 'Invalid source URL scheme.' });
      return;
    }

    let collectionName: string | null = null;
    if (p.collectionId) {
      const [col] = await db
        .select({ id: researchCollections.id, name: researchCollections.name })
        .from(researchCollections)
        .where(and(eq(researchCollections.id, p.collectionId), eq(researchCollections.userId, userId)))
        .limit(1);
      if (!col) {
        res.status(404).json({ error: 'Selected collection was not found.' });
        return;
      }
      collectionName = col.name;
    }

    // Check existing saved literature references for duplicate DOI / arXiv ID / title
    const normalizedDoi = normalizeDoi(p.doi);
    const normalizedTitle = p.title.toLowerCase().replace(/[^a-z0-9]/g, '');
    const existingRefs = await db
      .select()
      .from(savedInsights)
      .where(and(eq(savedInsights.userId, userId), eq(savedInsights.category, 'literature_reference')));

    const duplicate = existingRefs.find((row) => {
      if (normalizedDoi && row.sourceRef.toLowerCase().includes(normalizedDoi)) return true;
      if (p.arxivId && row.content.includes(p.arxivId)) return true;
      const existingTitle = row.title.toLowerCase().replace(/[^a-z0-9]/g, '');
      return existingTitle.length > 10 && existingTitle === normalizedTitle;
    });

    if (duplicate) {
      res.status(200).json({
        duplicate: true,
        message: 'This paper is already saved in your Research Library.',
        insight: duplicate,
      });
      return;
    }

    const cleanTags = [...new Set(p.tags.map((t) => t.trim()).filter(Boolean))];
    const contentParts = [
      p.authors.length ? `Authors: ${p.authors.join(', ')}` : null,
      p.year ? `Year: ${p.year}` : null,
      p.journal ? `Venue: ${p.journal}` : null,
      normalizedDoi ? `DOI: ${normalizedDoi}` : null,
      p.arxivId ? `arXiv: ${p.arxivId}` : null,
      collectionName ? `Collection: ${collectionName}` : null,
      cleanTags.length ? `Tags: ${cleanTags.join(', ')}` : null,
      `Source: ${p.sourceLabel} (${p.sourceUrl})`,
      p.abstract ? `\nAbstract:\n${p.abstract}` : null,
    ].filter(Boolean);

    const [created] = await db
      .insert(savedInsights)
      .values({
        userId,
        title: p.title,
        content: contentParts.join('\n'),
        category: 'literature_reference',
        sourceRef: `${p.sourceLabel}${normalizedDoi ? ` · DOI:${normalizedDoi}` : ''}${p.arxivId ? ` · arXiv:${p.arxivId}` : ''}`,
      })
      .returning();

    await db.insert(activityLogs).values({
      userId,
      actionType: 'literature_saved',
      description: `Saved external paper "${p.title.slice(0, 80)}" from ${p.sourceLabel}`,
    });

    dashboardCache.invalidateUser(userId);
    res.status(201).json({ duplicate: false, insight: created });
  } catch (error) {
    console.error('POST /api/integrations/save-insight failed:', error);
    res.status(500).json({ error: 'Failed to save literature reference.' });
  }
});
