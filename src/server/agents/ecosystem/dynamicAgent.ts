import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../../db/index.ts';
import {
  activityLogs,
  analysisResults,
  documents,
  researchCollections,
  savedInsights,
} from '../../../db/schema.ts';
import { normalizeDoi } from '../../connectors/httpClient.ts';
import { deduplicatePapers, RESEARCH_CONNECTORS } from '../../connectors/registry.ts';
import type { ResearchSourceId } from '../../connectors/types.ts';
import { getGeminiClient } from '../../gemini.ts';
import { dashboardCache } from '../../perf/cache.ts';
import {
  isDailyQuotaError,
  isModelQuotaExhausted,
  markModelQuotaExhausted,
  markModelTransientTimeout,
  withTimeout,
} from '../../perf/resilience.ts';
import { hybridRetrieve } from '../../rag/retriever.ts';
import { buildLiteratureReviewDraft } from '../../workspace/orchestrator.ts';
import { runComparisonAgent, runGapAnalysisAgent } from '../orchestrator.ts';

export interface AgentToolDeclaration {
  type: 'function';
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface AgentToolTrace {
  step: number;
  toolName: string;
  arguments: Record<string, unknown>;
  status: 'ok' | 'error' | 'skipped';
  latencyMs: number;
  resultPreview: Record<string, unknown>;
}

export interface DynamicAgentResult {
  prompt: string;
  answer: string;
  model: string;
  toolsAvailable: string[];
  toolTrace: AgentToolTrace[];
  citations: Array<{
    paper_id: number;
    title: string;
    page: number;
    section?: string | null;
  }>;
  latencyMs: number;
  stepsExecuted: number;
}

const MAX_TOOL_STEPS = 7;
const MAX_TOOL_CALLS_PER_STEP = 5;
const TOOL_TIMEOUT_MS = 25_000;
const LLM_TOOL_TIMEOUT_MS = 65_000;
const HEAVY_LLM_TOOLS = new Set([
  'discover_research_gaps',
  'compare_library_papers',
  'generate_literature_review',
]);
const PRIMARY_MODEL_TIMEOUT_MS = 14_000;
const FALLBACK_MODEL_TIMEOUT_MS = 22_000;
const MODEL_RETRY_DELAY_MS = 400;
const AGENT_MODEL = process.env.RESEARCH_AGENT_MODEL?.trim() || 'gemini-3.5-flash-lite';
const AGENT_FALLBACK_MODEL =
  AGENT_MODEL === 'gemini-3.5-flash-lite' ? 'gemini-helium' : 'gemini-3.5-flash-lite';

const ALLOWED_SOURCES = new Set<ResearchSourceId>([
  'arxiv',
  'crossref',
  'openalex',
  'pubmed',
  'europe_pmc',
  'doaj',
  'semantic_scholar',
]);

/**
 * Tool schemas exposed dynamically to Gemini via the Interactions API.
 * Gemini independently chooses which tool(s) to invoke and in what order solely
 * from these descriptions and JSON schemas — zero hardcoded intent routing.
 */
export const RESEARCH_AGENT_TOOLS: AgentToolDeclaration[] = [
  {
    type: 'function',
    name: 'discover_academic_papers',
    description:
      'Search real scholarly paper databases (arXiv, Crossref, OpenAlex, PubMed, Europe PMC, DOAJ) for academic papers, metadata, DOIs, and abstracts.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search topic, keywords, or paper title.' },
        sources: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of sources: arxiv, crossref, openalex, pubmed, europe_pmc, doaj.',
        },
        yearFrom: { type: 'integer', description: 'Optional earliest publication year.' },
        yearTo: { type: 'integer', description: 'Optional latest publication year.' },
        sortBy: { type: 'string', description: 'Optional sort order: relevance or date.' },
        limit: { type: 'integer', description: 'Max papers per source (1-5, default 3).' },
      },
      required: ['query'],
    },
  },
  {
    type: 'function',
    name: 'list_research_collections',
    description:
      'List all research collections owned by the authenticated user so papers can be saved or filtered by collection ID or name.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    type: 'function',
    name: 'list_library_papers',
    description:
      'List papers stored in the authenticated user Research Library along with their IDs, titles, status, years, and collection names.',
    parameters: {
      type: 'object',
      properties: {
        statusFilter: {
          type: 'string',
          description: 'Optional filter: completed, queued, analyzing, or failed.',
        },
        collectionId: {
          type: 'integer',
          description: 'Optional collection ID to filter papers.',
        },
      },
    },
  },
  {
    type: 'function',
    name: 'save_discovered_paper',
    description:
      'Save a discovered external paper (title, source, URL, DOI/arXiv ID, abstract) into the user Research Library with automatic duplicate prevention and optional collection or tags.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        sourceLabel: { type: 'string' },
        sourceUrl: { type: 'string' },
        authors: { type: 'array', items: { type: 'string' } },
        year: { type: 'integer' },
        doi: { type: 'string' },
        arxivId: { type: 'string' },
        abstract: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        collectionId: { type: 'integer' },
        collectionName: {
          type: 'string',
          description: 'Optional collection name; matched against existing user collections or recorded if provided.',
        },
      },
      required: ['title', 'sourceLabel', 'sourceUrl'],
    },
  },
  {
    type: 'function',
    name: 'analyze_paper_details',
    description:
      'Retrieve structured AI research analysis (summary, problem statement, objectives, methodology, datasets, experimental setup, results, limitations, future directions) for a stored paper.',
    parameters: {
      type: 'object',
      properties: {
        documentId: { type: 'integer', description: 'ID of the stored paper in the user library.' },
      },
      required: ['documentId'],
    },
  },
  {
    type: 'function',
    name: 'retrieve_paper_evidence',
    description:
      'Run hybrid vector + keyword RAG retrieval over stored papers to extract grounded excerpts with exact paper IDs, titles, section names, and page numbers.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Specific research question or evidence query.' },
        documentIds: {
          type: 'array',
          items: { type: 'integer' },
          description: 'Optional list of stored paper IDs to restrict retrieval.',
        },
        topK: { type: 'integer', description: 'Number of passages to retrieve (1-10, default 6).' },
      },
      required: ['query'],
    },
  },
  {
    type: 'function',
    name: 'compare_library_papers',
    description:
      'Compare 2 or more analyzed papers in the user library across objectives, methodologies, datasets, models, metrics, findings, limitations, and research gaps with page references.',
    parameters: {
      type: 'object',
      properties: {
        documentIds: {
          type: 'array',
          items: { type: 'integer' },
          description: 'At least 2 analyzed paper IDs belonging to the user.',
        },
      },
      required: ['documentIds'],
    },
  },
  {
    type: 'function',
    name: 'discover_research_gaps',
    description:
      'Analyze 1 or more stored papers belonging to the user to uncover grounded research gaps (author-reported limitations, evidence-supported patterns, and candidate directions) with source citations.',
    parameters: {
      type: 'object',
      properties: {
        documentIds: {
          type: 'array',
          items: { type: 'integer' },
          description: 'Optional list of analyzed paper IDs belonging to the user.',
        },
      },
    },
  },
  {
    type: 'function',
    name: 'generate_literature_review',
    description:
      'Generate and persist a structured 9-section Literature Review (Introduction, Research Background, Literature Themes, Paper-wise Contributions, Methodological Comparison, Common Findings, Contradictions, Research Gaps, Conclusion and References) from 2 or more selected library papers.',
    parameters: {
      type: 'object',
      properties: {
        documentIds: {
          type: 'array',
          items: { type: 'integer' },
          description: 'At least 2 stored paper IDs belonging to the user.',
        },
        title: { type: 'string', description: 'Optional title for the generated review.' },
      },
      required: ['documentIds'],
    },
  },
];

const DiscoverArgsSchema = z.object({
  query: z.string().trim().min(2).max(200),
  sources: z.array(z.string()).max(6).optional(),
  yearFrom: z.number().int().min(1900).max(2100).optional(),
  yearTo: z.number().int().min(1900).max(2100).optional(),
  sortBy: z.enum(['relevance', 'date']).optional(),
  limit: z.number().int().min(1).max(5).optional().default(3),
});

const ListArgsSchema = z.object({
  statusFilter: z.string().trim().max(40).optional(),
  collectionId: z.number().int().positive().optional(),
});

const SavePaperArgsSchema = z.object({
  title: z.string().trim().min(2).max(240),
  sourceLabel: z.string().trim().min(1).max(80),
  sourceUrl: z.string().url().max(500),
  authors: z.array(z.string().max(120)).max(15).optional().default([]),
  year: z.number().int().min(1800).max(2100).optional(),
  doi: z.string().max(160).optional(),
  arxivId: z.string().max(80).optional(),
  abstract: z.string().max(3000).optional(),
  tags: z.array(z.string().max(40)).max(10).optional().default([]),
  collectionId: z.number().int().positive().optional(),
  collectionName: z.string().trim().min(1).max(100).optional(),
});

const DocIdSchema = z.object({
  documentId: z.number().int().positive(),
});

const RetrieveArgsSchema = z.object({
  query: z.string().trim().min(2).max(400),
  documentIds: z.array(z.number().int().positive()).max(12).optional(),
  topK: z.number().int().min(1).max(10).optional().default(6),
});

const GapsArgsSchema = z.object({
  documentIds: z.array(z.number().int().positive()).max(12).optional(),
});

const MultiDocArgsSchema = z.object({
  documentIds: z.array(z.number().int().positive()).min(2).max(8),
  title: z.string().trim().max(160).optional(),
});

function canonicalizeArgs(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalizeArgs).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalizeArgs(v)}`).join(',')}}`;
}

function isTimeoutError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('etimedout') ||
    msg.includes('deadline_exceeded') ||
    msg.includes('aborterror')
  );
}

function isTransientModelError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes('429') ||
    msg.includes('500') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504') ||
    isTimeoutError(err) ||
    msg.includes('econnreset') ||
    msg.includes('fetch failed') ||
    msg.includes('overloaded') ||
    msg.includes('unavailable')
  );
}

export async function executeAgentTool(params: {
  userId: number;
  toolName: string;
  rawArgs: Record<string, unknown>;
  collectedCitations: Map<string, { paper_id: number; title: string; page: number; section?: string | null }>;
}): Promise<Record<string, unknown>> {
  const { userId, toolName, rawArgs, collectedCitations } = params;

  switch (toolName) {
    case 'discover_academic_papers': {
      const parsed = DiscoverArgsSchema.safeParse(rawArgs);
      if (!parsed.success) return { ok: false, error: 'Invalid search arguments.' };
      if (
        parsed.data.yearFrom !== undefined &&
        parsed.data.yearTo !== undefined &&
        parsed.data.yearFrom > parsed.data.yearTo
      ) {
        return { ok: false, error: 'yearFrom cannot exceed yearTo.' };
      }
      const chosen = (parsed.data.sources ?? ['arxiv', 'openalex', 'crossref'])
        .map((s) => s.trim().toLowerCase() as ResearchSourceId)
        .filter((s) => ALLOWED_SOURCES.has(s));
      const sources = chosen.length > 0 ? chosen : (['arxiv', 'crossref'] as ResearchSourceId[]);

      const settled = await Promise.allSettled(
        sources.map((src) =>
          RESEARCH_CONNECTORS[src].search({
            query: parsed.data.query,
            limit: parsed.data.limit,
            yearFrom: parsed.data.yearFrom,
            yearTo: parsed.data.yearTo,
            sortBy: parsed.data.sortBy,
          })
        )
      );
      const merged = [];
      const sourceStatuses: Record<string, string> = {};
      const sourceErrors: Record<string, string> = {};
      for (let i = 0; i < settled.length; i++) {
        const s = settled[i];
        const src = sources[i];
        if (s.status === 'fulfilled') {
          sourceStatuses[src] = s.value.status;
          if (s.value.error) sourceErrors[src] = s.value.error;
          merged.push(...s.value.items);
        } else {
          sourceStatuses[src] = 'error';
          sourceErrors[src] = s.reason instanceof Error ? s.reason.message : 'Connector failure';
        }
      }
      const deduped = deduplicatePapers(merged).slice(0, 10);
      return {
        ok: deduped.length > 0 || Object.values(sourceStatuses).some((st) => st === 'ok'),
        query: parsed.data.query,
        sourceStatuses,
        ...(Object.keys(sourceErrors).length > 0 ? { sourceErrors } : {}),
        count: deduped.length,
        papers: deduped.map((p) => ({
          title: p.title,
          authors: p.authors.slice(0, 5),
          year: p.year,
          sourceLabel: p.sourceLabel,
          doi: p.doi,
          arxivId: p.arxivId,
          sourceUrl: p.sourceUrl,
          openAccessPdfUrl: p.openAccessPdfUrl,
          abstract: p.abstract ? p.abstract.slice(0, 350) : null,
        })),
      };
    }

    case 'list_research_collections': {
      const cols = await db
        .select({
          id: researchCollections.id,
          name: researchCollections.name,
          description: researchCollections.description,
        })
        .from(researchCollections)
        .where(eq(researchCollections.userId, userId))
        .orderBy(desc(researchCollections.createdAt));
      return {
        ok: true,
        count: cols.length,
        collections: cols,
      };
    }

    case 'list_library_papers': {
      const parsed = ListArgsSchema.safeParse(rawArgs);
      if (!parsed.success) return { ok: false, error: 'Invalid filter arguments.' };
      const whereParts = [eq(documents.userId, userId)];
      if (parsed.data.statusFilter) whereParts.push(eq(documents.status, parsed.data.statusFilter));
      if (parsed.data.collectionId) whereParts.push(eq(documents.collectionId, parsed.data.collectionId));
      const [docs, cols] = await Promise.all([
        db
          .select({
            id: documents.id,
            title: documents.title,
            authors: documents.authors,
            publicationYear: documents.publicationYear,
            status: documents.status,
            pageCount: documents.pageCount,
            collectionId: documents.collectionId,
          })
          .from(documents)
          .where(and(...whereParts))
          .orderBy(desc(documents.updatedAt))
          .limit(40),
        db
          .select({ id: researchCollections.id, name: researchCollections.name })
          .from(researchCollections)
          .where(eq(researchCollections.userId, userId)),
      ]);
      const colMap = new Map(cols.map((c) => [c.id, c.name]));
      return {
        ok: true,
        count: docs.length,
        collections: cols,
        papers: docs.map((d) => ({
          ...d,
          collectionName: d.collectionId ? (colMap.get(d.collectionId) ?? null) : null,
        })),
      };
    }

    case 'save_discovered_paper': {
      const parsed = SavePaperArgsSchema.safeParse(rawArgs);
      if (!parsed.success) return { ok: false, error: 'Invalid paper save arguments.' };
      const p = parsed.data;
      const urlObj = new URL(p.sourceUrl);
      if (urlObj.protocol !== 'https:' && urlObj.protocol !== 'http:') {
        return { ok: false, error: 'Only http/https URLs are permitted.' };
      }

      const normDoi = normalizeDoi(p.doi ?? null);
      const normTitle = p.title.toLowerCase().replace(/[^a-z0-9]/g, '');
      const existing = await db
        .select()
        .from(savedInsights)
        .where(and(eq(savedInsights.userId, userId), eq(savedInsights.category, 'literature_reference')));
      const dup = existing.find((row) => {
        if (normDoi && row.sourceRef.toLowerCase().includes(normDoi)) return true;
        if (p.arxivId && row.content.includes(p.arxivId)) return true;
        return row.title.toLowerCase().replace(/[^a-z0-9]/g, '') === normTitle && normTitle.length > 10;
      });
      if (dup) {
        return { ok: true, duplicate: true, message: 'Paper already exists in Research Library.', insightId: dup.id };
      }

      let colName: string | null = null;
      if (p.collectionId) {
        const [col] = await db
          .select({ id: researchCollections.id, name: researchCollections.name })
          .from(researchCollections)
          .where(and(eq(researchCollections.id, p.collectionId), eq(researchCollections.userId, userId)))
          .limit(1);
        if (!col) return { ok: false, error: `Collection ${p.collectionId} was not found for this user.` };
        colName = col.name;
      } else if (p.collectionName) {
        const userCols = await db
          .select({ id: researchCollections.id, name: researchCollections.name })
          .from(researchCollections)
          .where(eq(researchCollections.userId, userId));
        const match = userCols.find((c) => c.name.toLowerCase() === p.collectionName!.toLowerCase());
        colName = match ? match.name : p.collectionName;
      }

      const cleanTags = [...new Set(p.tags.map((t) => t.trim()).filter(Boolean))];
      const content = [
        p.authors.length ? `Authors: ${p.authors.join(', ')}` : null,
        p.year ? `Year: ${p.year}` : null,
        normDoi ? `DOI: ${normDoi}` : null,
        p.arxivId ? `arXiv: ${p.arxivId}` : null,
        colName ? `Collection: ${colName}` : null,
        cleanTags.length ? `Tags: ${cleanTags.join(', ')}` : null,
        `Source: ${p.sourceLabel} (${p.sourceUrl})`,
        p.abstract ? `\nAbstract:\n${p.abstract}` : null,
      ]
        .filter(Boolean)
        .join('\n');

      const [saved] = await db
        .insert(savedInsights)
        .values({
          userId,
          title: p.title,
          content,
          category: 'literature_reference',
          sourceRef: `${p.sourceLabel}${normDoi ? ` · DOI:${normDoi}` : ''}${p.arxivId ? ` · arXiv:${p.arxivId}` : ''}`,
        })
        .returning({ id: savedInsights.id, title: savedInsights.title });

      await db.insert(activityLogs).values({
        userId,
        actionType: 'literature_saved',
        description: `Agent saved paper "${p.title.slice(0, 80)}" from ${p.sourceLabel}${colName ? ` into ${colName}` : ''}`,
      });
      dashboardCache.invalidateUser(userId);

      return {
        ok: true,
        duplicate: false,
        savedPaper: saved,
        collection: colName,
        tags: cleanTags,
      };
    }

    case 'analyze_paper_details': {
      const parsed = DocIdSchema.safeParse(rawArgs);
      if (!parsed.success) return { ok: false, error: 'Provide a valid positive integer documentId.' };
      const [row] = await db
        .select()
        .from(analysisResults)
        .where(and(eq(analysisResults.userId, userId), eq(analysisResults.documentId, parsed.data.documentId)))
        .limit(1);
      if (!row) {
        return { ok: false, error: `No completed analysis found for documentId ${parsed.data.documentId}.` };
      }
      collectedCitations.set(`${row.documentId}:1`, {
        paper_id: row.documentId,
        title: row.title,
        page: 1,
        section: 'Analysis Summary',
      });
      return {
        ok: true,
        paper_id: row.documentId,
        title: row.title,
        publicationYear: row.publicationYear,
        summary: row.abstract,
        problemStatement: row.researchProblem,
        objectives: row.objectives,
        methodology: row.methodology,
        datasets: row.datasets,
        experimentalSetup: row.experimentalSetup,
        findings: row.results,
        limitations: row.limitations,
        futureDirections: row.futureDirections,
      };
    }

    case 'retrieve_paper_evidence': {
      const parsed = RetrieveArgsSchema.safeParse(rawArgs);
      if (!parsed.success) return { ok: false, error: 'Invalid retrieval arguments.' };
      let allowedDocIds = parsed.data.documentIds;
      if (allowedDocIds && allowedDocIds.length > 0) {
        const owned = await db
          .select({ id: documents.id })
          .from(documents)
          .where(and(eq(documents.userId, userId), inArray(documents.id, allowedDocIds)));
        allowedDocIds = owned.map((d) => d.id);
        if (allowedDocIds.length === 0) {
          return { ok: false, error: 'None of the requested documentIds belong to your library.' };
        }
      }
      const res = await hybridRetrieve({
        userId,
        documentIds: allowedDocIds,
        query: parsed.data.query,
        topK: parsed.data.topK,
      });
      for (const c of res.chunks) {
        collectedCitations.set(`${c.documentId}:${c.pageNumber}`, {
          paper_id: c.documentId,
          title: c.title,
          page: c.pageNumber,
          section: c.sectionName ?? null,
        });
      }
      return {
        ok: true,
        insufficientEvidence: res.insufficientEvidence,
        chunksCount: res.chunks.length,
        evidence: res.chunks.map((c) => ({
          paper_id: c.documentId,
          title: c.title,
          page: c.pageNumber,
          section: c.sectionName,
          score: c.score,
          excerpt: c.content.slice(0, 500),
        })),
      };
    }

    case 'compare_library_papers': {
      const parsed = MultiDocArgsSchema.safeParse(rawArgs);
      if (!parsed.success) return { ok: false, error: 'Provide at least 2 valid documentIds.' };
      const saved = await runComparisonAgent(userId, parsed.data.documentIds);
      for (const row of saved.matrix) {
        for (const v of row.values) {
          const pg = typeof v.pageRef === 'number' && v.pageRef > 0 ? v.pageRef : 1;
          collectedCitations.set(`${v.documentId}:${pg}`, {
            paper_id: v.documentId,
            title: v.title,
            page: pg,
            section: row.dimension,
          });
        }
      }
      return {
        ok: true,
        comparisonId: saved.id,
        title: saved.title,
        documentIds: saved.documentIds,
        summary: saved.summary,
        dimensions: saved.matrix.map((m) => ({
          dimension: m.dimension,
          synthesis: m.synthesis,
          values: m.values,
        })),
      };
    }

    case 'discover_research_gaps': {
      const parsed = GapsArgsSchema.safeParse(rawArgs);
      if (!parsed.success) return { ok: false, error: 'Invalid documentIds for gap discovery.' };
      let targetIds = parsed.data.documentIds;
      if (targetIds && targetIds.length > 0) {
        const owned = await db
          .select({ id: documents.id })
          .from(documents)
          .where(and(eq(documents.userId, userId), inArray(documents.id, targetIds)));
        targetIds = owned.map((d) => d.id);
        if (targetIds.length === 0) {
          return { ok: false, error: 'None of the requested documentIds belong to your library.' };
        }
      }
      const gaps = await runGapAnalysisAgent(userId, targetIds);
      for (const g of gaps) {
        for (const ev of g.evidence ?? []) {
          const pg = typeof ev.pageNumber === 'number' && ev.pageNumber > 0 ? ev.pageNumber : 1;
          collectedCitations.set(`${ev.documentId}:${pg}`, {
            paper_id: ev.documentId,
            title: ev.title,
            page: pg,
            section: 'Research Gap Evidence',
          });
        }
      }
      return {
        ok: true,
        count: gaps.length,
        gaps: gaps.map((g) => ({
          id: g.id,
          title: g.title,
          category: g.category,
          description: g.description,
          potentialDirection: g.potentialDirection,
          evidence: g.evidence,
        })),
      };
    }

    case 'generate_literature_review': {
      const parsed = MultiDocArgsSchema.safeParse(rawArgs);
      if (!parsed.success) return { ok: false, error: 'Provide at least 2 valid documentIds.' };
      const review = await buildLiteratureReviewDraft({
        userId,
        documentIds: parsed.data.documentIds,
        title: parsed.data.title,
      });
      return {
        ok: true,
        writingDocumentId: review.id,
        title: review.title,
        sourceDocumentIds: review.sourceDocumentIds,
        sections: review.sections.map((s) => ({
          heading: s.heading,
          preview: s.content.slice(0, 400),
        })),
      };
    }

    default:
      return { ok: false, error: `Unknown tool "${toolName}".` };
  }
}

function extractInteractionText(interaction: unknown): string {
  const obj = interaction as {
    output_text?: string;
    steps?: Array<{
      type?: string;
      text?: string;
      content?: string | Array<{ type?: string; text?: string }>;
    }>;
  };
  if (typeof obj?.output_text === 'string' && obj.output_text.trim()) {
    return obj.output_text.trim();
  }
  const parts: string[] = [];
  for (const step of obj?.steps ?? []) {
    if (step?.type === 'text' && typeof step.text === 'string' && step.text.trim()) {
      parts.push(step.text.trim());
    } else if (step?.type === 'model_output') {
      if (typeof step.content === 'string' && step.content.trim()) {
        parts.push(step.content.trim());
      } else if (Array.isArray(step.content)) {
        for (const blk of step.content) {
          if (blk?.text && (!blk.type || blk.type === 'text')) {
            parts.push(blk.text.trim());
          }
        }
      }
    }
  }
  return parts.join('\n\n').trim();
}

function extractFunctionCalls(interaction: unknown): Array<{
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}> {
  const obj = interaction as {
    steps?: Array<{
      type?: string;
      id?: string;
      name?: string;
      arguments?: unknown;
    }>;
  };
  const calls: Array<{ id: string; name: string; arguments: Record<string, unknown> }> = [];
  for (const step of obj?.steps ?? []) {
    if (step?.type !== 'function_call' || !step.name) continue;
    let args: Record<string, unknown> = {};
    if (typeof step.arguments === 'string') {
      try {
        args = JSON.parse(step.arguments) as Record<string, unknown>;
      } catch {
        args = {};
      }
    } else if (step.arguments && typeof step.arguments === 'object') {
      args = step.arguments as Record<string, unknown>;
    }
    calls.push({ id: String(step.id ?? `call_${calls.length + 1}`), name: String(step.name), arguments: args });
  }
  return calls;
}

/**
 * Dynamic Tool-Calling Research Agent powered by Gemini Interactions API.
 * Uses stateless step replay (store: false) to prevent session TTL expiry and
 * enforce strict multi-user isolation, with duplicate-call loop prevention,
 * per-tool timeouts, and controlled exponential-backoff retries.
 */
export async function runDynamicResearchAgent(params: {
  userId: number;
  prompt: string;
  documentIds?: number[];
}): Promise<DynamicAgentResult> {
  const started = Date.now();
  const ai = getGeminiClient();
  const trace: AgentToolTrace[] = [];
  const executedSignatures = new Set<string>();
  const toolCallCounts = new Map<string, number>();
  const MAX_SEARCH_CALLS_PER_RUN = 3;
  const collectedCitations = new Map<
    string,
    { paper_id: number; title: string; page: number; section?: string | null }
  >();

  const systemInstruction = [
    'You are NAROKA MIND\'s Autonomous Research Intelligence Agent ("Beyond Papers. Into Intelligence.").',
    'Understand the user\'s intent, discover the available tools, and dynamically choose and chain tool calls based on prior tool results.',
    'Do not repeat identical tool calls with the same arguments. Do not run more than 2 academic search queries before synthesizing results or moving to the next requested step. Do not guess or fabricate paper IDs, titles, authors, years, page numbers, citations, DOIs, or findings.',
    'When referring to evidence from stored papers, cite exact paper IDs, titles, and page numbers returned by the tools.',
    'If a requested paper, collection, or piece of evidence is missing or an external API fails, clearly report what succeeded and what was unavailable.',
  ].join('\n\n');

  const contextHint =
    params.documentIds && params.documentIds.length > 0
      ? `\n\nSelected paper IDs from user context: [${params.documentIds.join(', ')}]`
      : '';
  const initialUserText = `${params.prompt.trim()}${contextHint}`;

  const replayHistory: unknown[] = [
    { type: 'user_input', content: [{ type: 'text', text: initialUserText }] },
  ];

  let activeModel = isModelQuotaExhausted(AGENT_MODEL) ? AGENT_FALLBACK_MODEL : AGENT_MODEL;
  let finalAnswer = '';
  let stepsExecuted = 0;

  for (let step = 1; step <= MAX_TOOL_STEPS; step++) {
    stepsExecuted = step;

    let interaction: unknown;
    let lastModelErr: unknown;
    const candidateModels =
      activeModel === AGENT_FALLBACK_MODEL || isModelQuotaExhausted(AGENT_MODEL)
        ? [AGENT_FALLBACK_MODEL]
        : [AGENT_MODEL, AGENT_FALLBACK_MODEL];

    for (let mi = 0; mi < candidateModels.length; mi++) {
      const modelName = candidateModels[mi];
      const timeoutMs = modelName === AGENT_FALLBACK_MODEL ? FALLBACK_MODEL_TIMEOUT_MS : PRIMARY_MODEL_TIMEOUT_MS;
      const hasFallback = mi < candidateModels.length - 1;
      let succeeded = false;

      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          interaction = await withTimeout(
            ai.interactions.create({
              model: modelName,
              input: (step === 1 ? initialUserText : replayHistory) as never,
              system_instruction: systemInstruction,
              tools: RESEARCH_AGENT_TOOLS as never,
              store: false,
            }),
            timeoutMs,
            `dynamic_agent_${modelName}_step_${step}_try_${attempt}`
          );
          activeModel = modelName;
          lastModelErr = null;
          succeeded = true;
          break;
        } catch (err) {
          lastModelErr = err;
          if (isDailyQuotaError(err)) {
            markModelQuotaExhausted(modelName, err);
            if (hasFallback) {
              console.warn(
                `[dynamic-agent] ${modelName} hit daily quota on step ${step}; switching immediately to ${candidateModels[mi + 1]}.`
              );
              activeModel = candidateModels[mi + 1];
              break;
            }
            break;
          }
          if (isTimeoutError(err)) {
            markModelTransientTimeout(modelName);
            if (hasFallback) {
              console.warn(
                `[dynamic-agent] ${modelName} timed out on step ${step}; failing over immediately to ${candidateModels[mi + 1]}.`
              );
              activeModel = candidateModels[mi + 1];
              break;
            }
            break;
          }
          if (attempt === 1 && isTransientModelError(err) && !isTimeoutError(err)) {
            await new Promise((r) => setTimeout(r, MODEL_RETRY_DELAY_MS * attempt));
            continue;
          }
          if (hasFallback && isTransientModelError(err)) {
            console.warn(
              `[dynamic-agent] ${modelName} transient failure on step ${step}; failing over to ${candidateModels[mi + 1]}.`
            );
            activeModel = candidateModels[mi + 1];
            break;
          }
          break;
        }
      }

      if (succeeded) break;
      if (!isTransientModelError(lastModelErr)) throw lastModelErr;
    }
    if (!interaction && lastModelErr) throw lastModelErr;

    const priorSteps = ((interaction as { steps?: unknown[] }).steps ?? []);
    const calls = extractFunctionCalls(interaction).slice(0, MAX_TOOL_CALLS_PER_STEP);

    if (calls.length === 0) {
      finalAnswer = extractInteractionText(interaction);
      break;
    }

    replayHistory.push(...priorSteps);

    const functionResults: Array<{
      type: 'function_result';
      call_id: string;
      name: string;
      result: string;
    }> = [];

    for (const call of calls) {
      const toolStarted = Date.now();
      const sig = `${call.name}:${canonicalizeArgs(call.arguments)}`;
      let output: Record<string, unknown>;
      let status: 'ok' | 'error' | 'skipped' = 'ok';

      if (executedSignatures.has(sig)) {
        status = 'skipped';
        output = {
          ok: false,
          duplicateCallPrevented: true,
          message: 'This exact tool call was already executed in this session. Use the previous result or proceed to synthesis.',
        };
      } else if (
        call.name === 'discover_academic_papers' &&
        (toolCallCounts.get(call.name) ?? 0) >= MAX_SEARCH_CALLS_PER_RUN
      ) {
        status = 'skipped';
        output = {
          ok: false,
          searchLimitReached: true,
          message: `Academic search limit (${MAX_SEARCH_CALLS_PER_RUN} queries per run) reached. Synthesize the final answer using the papers already retrieved.`,
        };
      } else {
        executedSignatures.add(sig);
        toolCallCounts.set(call.name, (toolCallCounts.get(call.name) ?? 0) + 1);
        try {
          output = await withTimeout(
            executeAgentTool({
              userId: params.userId,
              toolName: call.name,
              rawArgs: call.arguments,
              collectedCitations,
            }),
            HEAVY_LLM_TOOLS.has(call.name) ? LLM_TOOL_TIMEOUT_MS : TOOL_TIMEOUT_MS,
            `agent_tool:${call.name}`
          );
          if (output.ok === false) status = 'error';
        } catch (err) {
          status = 'error';
          output = {
            ok: false,
            error: err instanceof Error ? err.message : 'Tool execution failed.',
          };
        }
      }

      trace.push({
        step,
        toolName: call.name,
        arguments: call.arguments,
        status,
        latencyMs: Date.now() - toolStarted,
        resultPreview: output,
      });

      functionResults.push({
        type: 'function_result',
        call_id: call.id,
        name: call.name,
        result: JSON.stringify(output),
      });
    }

    replayHistory.push(...functionResults);
  }

  return {
    prompt: params.prompt.trim(),
    answer:
      finalAnswer ||
      'Completed tool calls, though the maximum reasoning step limit was reached before composing a final summary. Inspect the tool execution trace for full results.',
    model: activeModel,
    toolsAvailable: RESEARCH_AGENT_TOOLS.map((t) => t.name),
    toolTrace: trace,
    citations: Array.from(collectedCitations.values()),
    latencyMs: Date.now() - started,
    stepsExecuted,
  };
}
