import { desc, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { analysisResults, documents } from '../db/schema.ts';
import { getSafeDocumentSelectAsync, normalizeDocumentRows } from './dbCompat.ts';
import { normalizeDisciplineId } from './domains/taxonomy.ts';
import { observatoryCache } from './perf/cache.ts';

export type ObservatoryNodeType = 'paper' | 'domain' | 'topic' | 'concept';

export type ObservatoryEdgeRelation =
  | 'belongs_to_domain'
  | 'covers_topic'
  | 'extracts_concept'
  | 'shared_topic'
  | 'shared_concept'
  | 'same_domain';

export interface ObservatoryNode {
  id: string;
  label: string;
  fullLabel: string;
  type: ObservatoryNodeType;
  domain: string;
  domainLabel: string;
  weight: number;
  degree: number;
  // Paper metadata (present only when type === 'paper')
  documentId?: number;
  publicationYear?: number | null;
  authors?: string[];
  abstract?: string;
  status?: string;
  pageCount?: number;
  indexedChunkCount?: number;
  detail?: string;
}

export interface ObservatoryEdge {
  source: string;
  target: string;
  relation: ObservatoryEdgeRelation;
  label: string;
  strength: number;
}

export interface ObservatoryDomainSummary {
  id: string;
  label: string;
  paperCount: number;
  color: string;
}

export interface ObservatoryPayload {
  nodes: ObservatoryNode[];
  edges: ObservatoryEdge[];
  domains: ObservatoryDomainSummary[];
  stats: {
    totalPapers: number;
    renderedPapers: number;
    analyzedPapers: number;
    domainCount: number;
    topicCount: number;
    conceptCount: number;
    edgeCount: number;
    paperRelationshipCount: number;
    hasExtractedRelationships: boolean;
    truncated: boolean;
  };
  generatedAt: string;
}

const DOMAIN_LABELS: Record<string, string> = {
  computer_science: 'Computer Science',
  artificial_intelligence: 'Artificial Intelligence',
  machine_learning: 'Machine Learning',
  deep_learning: 'Deep Learning',
  data_science: 'Data Science',
  medicine: 'Medicine',
  medicine_healthcare: 'Medicine & Healthcare',
  healthcare: 'Healthcare',
  pharmacy: 'Pharmacy',
  biotechnology: 'Biotechnology',
  biology: 'Biology',
  chemistry: 'Chemistry',
  physics: 'Physics',
  engineering: 'Engineering',
  agriculture: 'Agriculture',
  psychology: 'Psychology',
  economics: 'Economics',
  environmental_science: 'Environmental Science',
  mathematics: 'Mathematics',
  social_sciences: 'Social Sciences',
  interdisciplinary: 'Interdisciplinary',
};

const DOMAIN_PALETTE: Record<string, string> = {
  computer_science: '#38BDF8',
  artificial_intelligence: '#FF7518',
  machine_learning: '#FF9F43',
  deep_learning: '#FB923C',
  data_science: '#22D3EE',
  medicine: '#34D399',
  medicine_healthcare: '#34D399',
  healthcare: '#2DD4BF',
  pharmacy: '#4ADE80',
  biotechnology: '#A3E635',
  biology: '#86EFAC',
  chemistry: '#C084FC',
  physics: '#818CF8',
  engineering: '#60A5FA',
  agriculture: '#FACC15',
  psychology: '#F472B6',
  economics: '#FBBF24',
  environmental_science: '#2DD4BF',
  mathematics: '#A78BFA',
  social_sciences: '#E879F9',
  interdisciplinary: '#FFAA33',
};

const FALLBACK_DOMAIN_COLORS = [
  '#FF7518',
  '#38BDF8',
  '#34D399',
  '#C084FC',
  '#FBBF24',
  '#F472B6',
  '#22D3EE',
  '#A78BFA',
];

const MAX_PAPERS = 120;
const MAX_TOPICS = 90;
const MAX_CONCEPTS = 120;
const CACHE_TTL_MS = 30_000;

export function invalidateObservatoryCache(userId?: number): void {
  if (typeof userId === 'number') {
    observatoryCache.invalidateUser(userId);
  } else {
    observatoryCache.clear();
  }
}

export function formatDomainLabel(domainId: string): string {
  const key = (domainId || 'interdisciplinary').trim().toLowerCase();
  if (DOMAIN_LABELS[key]) return DOMAIN_LABELS[key];
  return key
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase()) || 'Interdisciplinary';
}

export function getDomainColor(domainId: string): string {
  const key = (domainId || 'interdisciplinary').trim().toLowerCase();
  if (DOMAIN_PALETTE[key]) return DOMAIN_PALETTE[key];
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return FALLBACK_DOMAIN_COLORS[hash % FALLBACK_DOMAIN_COLORS.length];
}

function normKey(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, ' ');
}

function truncateLabel(s: string, maxLen = 40): string {
  const clean = s.trim();
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

/**
 * Builds the 3D Research Knowledge Observatory graph exclusively from the
 * authenticated user's real PostgreSQL documents and extracted analysis rows.
 * Never fabricates placeholder papers, concepts, or edges.
 */
export async function buildObservatoryGraph(
  userId: number,
  options?: { bypassCache?: boolean }
): Promise<ObservatoryPayload> {
  const cacheKey = `u:${userId}:observatory`;
  if (!options?.bypassCache) {
    const cached = observatoryCache.get(cacheKey, userId) as ObservatoryPayload | null;
    if (cached) return cached;
  }

  const { select: safeDocSelect } = await getSafeDocumentSelectAsync();
  const [rawDocs, analyses] = await Promise.all([
    db
      .select(safeDocSelect)
      .from(documents)
      .where(eq(documents.userId, userId))
      .orderBy(desc(documents.updatedAt)),
    db
      .select({
        documentId: analysisResults.documentId,
        title: analysisResults.title,
        authors: analysisResults.authors,
        abstract: analysisResults.abstract,
        publicationYear: analysisResults.publicationYear,
        topics: analysisResults.topics,
        algorithms: analysisResults.algorithms,
        datasets: analysisResults.datasets,
        keyTerms: analysisResults.keyTerms,
      })
      .from(analysisResults)
      .where(eq(analysisResults.userId, userId)),
  ]);

  const allDocs = normalizeDocumentRows(rawDocs);
  const totalPapers = allDocs.length;
  const truncated = totalPapers > MAX_PAPERS;
  const visibleDocs = allDocs.slice(0, MAX_PAPERS);

  if (visibleDocs.length === 0) {
    const emptyPayload: ObservatoryPayload = {
      nodes: [],
      edges: [],
      domains: [],
      stats: {
        totalPapers: 0,
        renderedPapers: 0,
        analyzedPapers: 0,
        domainCount: 0,
        topicCount: 0,
        conceptCount: 0,
        edgeCount: 0,
        paperRelationshipCount: 0,
        hasExtractedRelationships: false,
        truncated: false,
      },
      generatedAt: new Date().toISOString(),
    };
    observatoryCache.set(cacheKey, emptyPayload, { userId, ttlMs: CACHE_TTL_MS });
    return emptyPayload;
  }

  const analysisByDoc = new Map(analyses.map((a) => [a.documentId, a]));

  const nodesMap = new Map<string, ObservatoryNode>();
  const edgeKeys = new Set<string>();
  const edges: ObservatoryEdge[] = [];
  const domainCounts = new Map<string, number>();

  const topicMembers = new Map<string, { label: string; docIds: Set<number> }>();
  const conceptMembers = new Map<string, { label: string; docIds: Set<number>; detail: string }>();
  const domainMembers = new Map<string, Set<number>>();

  const pushEdge = (
    source: string,
    target: string,
    relation: ObservatoryEdgeRelation,
    label: string,
    strength = 1
  ) => {
    if (source === target) return;
    const canonical =
      source < target
        ? `${source}::${target}::${relation}`
        : `${target}::${source}::${relation}`;
    if (edgeKeys.has(canonical)) return;
    edgeKeys.add(canonical);
    edges.push({ source, target, relation, label, strength });
  };

  let analyzedPapers = 0;

  for (const doc of visibleDocs) {
    const analysis = analysisByDoc.get(doc.id);
    if (analysis) analyzedPapers += 1;

    const domainId = normalizeDisciplineId(doc.primaryDiscipline || 'interdisciplinary');
    const domainLabel = formatDomainLabel(domainId);
    domainCounts.set(domainId, (domainCounts.get(domainId) ?? 0) + 1);

    if (!domainMembers.has(domainId)) domainMembers.set(domainId, new Set());
    domainMembers.get(domainId)!.add(doc.id);

    const paperTitle = (analysis?.title || doc.title || doc.originalFilename || `Paper #${doc.id}`).trim();
    const paperNodeId = `paper:${doc.id}`;
    const authors = Array.isArray(analysis?.authors) && analysis.authors.length > 0
      ? analysis.authors.filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
      : Array.isArray(doc.authors)
        ? doc.authors.filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
        : [];
    const abstract = (analysis?.abstract || doc.abstract || '').trim();
    const year = analysis?.publicationYear ?? doc.publicationYear ?? null;

    nodesMap.set(paperNodeId, {
      id: paperNodeId,
      label: truncateLabel(paperTitle, 42),
      fullLabel: paperTitle,
      type: 'paper',
      domain: domainId,
      domainLabel,
      weight: 1,
      degree: 0,
      documentId: doc.id,
      publicationYear: year,
      authors,
      abstract: abstract.slice(0, 480),
      status: doc.status,
      pageCount: Number(doc.pageCount ?? 0),
      indexedChunkCount: Number(doc.indexedChunkCount ?? 0),
      detail: `${domainLabel}${year ? ` · ${year}` : ''} · ${doc.pageCount ?? 0} pages`,
    });

    // Domain node
    const domainNodeId = `domain:${domainId}`;
    if (!nodesMap.has(domainNodeId)) {
      nodesMap.set(domainNodeId, {
        id: domainNodeId,
        label: domainLabel,
        fullLabel: domainLabel,
        type: 'domain',
        domain: domainId,
        domainLabel,
        weight: 1,
        degree: 0,
        detail: 'Research Domain',
      });
    } else {
      nodesMap.get(domainNodeId)!.weight += 1;
    }
    pushEdge(paperNodeId, domainNodeId, 'belongs_to_domain', `in ${domainLabel}`, 0.9);

    // Topics (from analysis first, falling back to document.topics)
    const rawTopics = [
      ...(Array.isArray(analysis?.topics) ? analysis.topics : []),
      ...(Array.isArray(doc.topics) ? doc.topics : []),
    ];
    const seenDocTopics = new Set<string>();
    for (const raw of rawTopics) {
      if (typeof raw !== 'string') continue;
      const cleaned = raw.trim();
      const key = normKey(cleaned);
      if (!key || key.length < 2 || seenDocTopics.has(key)) continue;
      seenDocTopics.add(key);
      if (!topicMembers.has(key)) {
        topicMembers.set(key, { label: cleaned, docIds: new Set() });
      }
      topicMembers.get(key)!.docIds.add(doc.id);
      if (seenDocTopics.size >= 6) break;
    }

    // Extracted concepts (keyTerms + algorithms + datasets from real analysis)
    const conceptCandidates: Array<{ label: string; detail: string }> = [];
    if (Array.isArray(analysis?.keyTerms)) {
      for (const kt of analysis.keyTerms.slice(0, 6)) {
        if (kt && typeof kt.term === 'string' && kt.term.trim().length > 1) {
          conceptCandidates.push({
            label: kt.term.trim(),
            detail: typeof kt.definition === 'string' && kt.definition.trim()
              ? kt.definition.trim().slice(0, 240)
              : 'Extracted Key Concept',
          });
        }
      }
    }
    if (Array.isArray(analysis?.algorithms)) {
      for (const alg of analysis.algorithms.slice(0, 4)) {
        if (typeof alg === 'string' && alg.trim().length > 1) {
          conceptCandidates.push({ label: alg.trim(), detail: 'Algorithm / Model' });
        }
      }
    }
    if (Array.isArray(analysis?.datasets)) {
      for (const ds of analysis.datasets.slice(0, 3)) {
        if (typeof ds === 'string' && ds.trim().length > 1) {
          conceptCandidates.push({ label: ds.trim(), detail: 'Dataset / Benchmark' });
        }
      }
    }
    const seenDocConcepts = new Set<string>();
    for (const cand of conceptCandidates) {
      const key = normKey(cand.label);
      if (!key || key.length < 2 || seenDocConcepts.has(key) || seenDocTopics.has(key)) continue;
      seenDocConcepts.add(key);
      if (!conceptMembers.has(key)) {
        conceptMembers.set(key, { label: cand.label, docIds: new Set(), detail: cand.detail });
      }
      conceptMembers.get(key)!.docIds.add(doc.id);
      if (seenDocConcepts.size >= 8) break;
    }
  }

  // Prioritize shared topics/concepts first, then cap to keep laptop WebGL silky-smooth
  const selectedTopics = Array.from(topicMembers.entries())
    .sort((a, b) => b[1].docIds.size - a[1].docIds.size || a[1].label.localeCompare(b[1].label))
    .slice(0, MAX_TOPICS);

  const selectedConcepts = Array.from(conceptMembers.entries())
    .sort((a, b) => b[1].docIds.size - a[1].docIds.size || a[1].label.localeCompare(b[1].label))
    .slice(0, MAX_CONCEPTS);

  const getPrimaryDomainForDocs = (docIds: Set<number>): string => {
    const counts = new Map<string, number>();
    for (const id of docIds) {
      const n = nodesMap.get(`paper:${id}`);
      if (!n) continue;
      counts.set(n.domain, (counts.get(n.domain) ?? 0) + 1);
    }
    let best = 'interdisciplinary';
    let bestCount = -1;
    for (const [dom, c] of counts.entries()) {
      if (c > bestCount) {
        best = dom;
        bestCount = c;
      }
    }
    return best;
  };

  let topicCount = 0;
  for (const [key, info] of selectedTopics) {
    const nodeId = `topic:${key}`;
    const dom = getPrimaryDomainForDocs(info.docIds);
    nodesMap.set(nodeId, {
      id: nodeId,
      label: truncateLabel(info.label, 32),
      fullLabel: info.label,
      type: 'topic',
      domain: dom,
      domainLabel: formatDomainLabel(dom),
      weight: info.docIds.size,
      degree: 0,
      detail: `Research Topic · ${info.docIds.size} ${info.docIds.size === 1 ? 'paper' : 'papers'}`,
    });
    topicCount += 1;
    for (const docId of info.docIds) {
      pushEdge(`paper:${docId}`, nodeId, 'covers_topic', info.label, 0.75);
    }
  }

  let conceptCount = 0;
  for (const [key, info] of selectedConcepts) {
    const nodeId = `concept:${key}`;
    const dom = getPrimaryDomainForDocs(info.docIds);
    nodesMap.set(nodeId, {
      id: nodeId,
      label: truncateLabel(info.label, 30),
      fullLabel: info.label,
      type: 'concept',
      domain: dom,
      domainLabel: formatDomainLabel(dom),
      weight: info.docIds.size,
      degree: 0,
      detail: `${info.detail} · ${info.docIds.size} ${info.docIds.size === 1 ? 'paper' : 'papers'}`,
    });
    conceptCount += 1;
    for (const docId of info.docIds) {
      pushEdge(`paper:${docId}`, nodeId, 'extracts_concept', info.label, 0.65);
    }
  }

  // Real derived paper-to-paper relationships (only when actually shared!)
  let paperRelationshipCount = 0;
  const sharedTopicPair = new Map<string, string[]>();
  for (const [, info] of selectedTopics) {
    const ids = Array.from(info.docIds).sort((a, b) => a - b);
    if (ids.length < 2) continue;
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const pairKey = `${ids[i]}:${ids[j]}`;
        if (!sharedTopicPair.has(pairKey)) sharedTopicPair.set(pairKey, []);
        sharedTopicPair.get(pairKey)!.push(info.label);
      }
    }
  }
  for (const [pairKey, terms] of sharedTopicPair.entries()) {
    const [a, b] = pairKey.split(':');
    pushEdge(
      `paper:${a}`,
      `paper:${b}`,
      'shared_topic',
      `Shared topic: ${terms.slice(0, 2).join(', ')}`,
      Math.min(1, 0.4 + terms.length * 0.2)
    );
    paperRelationshipCount += 1;
  }

  const sharedConceptPair = new Map<string, string[]>();
  for (const [, info] of selectedConcepts) {
    const ids = Array.from(info.docIds).sort((a, b) => a - b);
    if (ids.length < 2) continue;
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const pairKey = `${ids[i]}:${ids[j]}`;
        if (!sharedConceptPair.has(pairKey)) sharedConceptPair.set(pairKey, []);
        sharedConceptPair.get(pairKey)!.push(info.label);
      }
    }
  }
  for (const [pairKey, terms] of sharedConceptPair.entries()) {
    if (sharedTopicPair.has(pairKey)) continue; // already linked via stronger shared topic
    const [a, b] = pairKey.split(':');
    pushEdge(
      `paper:${a}`,
      `paper:${b}`,
      'shared_concept',
      `Shared concept: ${terms.slice(0, 2).join(', ')}`,
      Math.min(1, 0.35 + terms.length * 0.15)
    );
    paperRelationshipCount += 1;
  }

  // Compute real node degrees
  for (const e of edges) {
    const s = nodesMap.get(e.source);
    const t = nodesMap.get(e.target);
    if (s) s.degree += 1;
    if (t) t.degree += 1;
  }

  const domains: ObservatoryDomainSummary[] = Array.from(domainCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([id, paperCount]) => ({
      id,
      label: formatDomainLabel(id),
      paperCount,
      color: getDomainColor(id),
    }));

  const payload: ObservatoryPayload = {
    nodes: Array.from(nodesMap.values()),
    edges,
    domains,
    stats: {
      totalPapers,
      renderedPapers: visibleDocs.length,
      analyzedPapers,
      domainCount: domains.length,
      topicCount,
      conceptCount,
      edgeCount: edges.length,
      paperRelationshipCount,
      hasExtractedRelationships: topicCount > 0 || conceptCount > 0 || paperRelationshipCount > 0,
      truncated,
    },
    generatedAt: new Date().toISOString(),
  };

  observatoryCache.set(cacheKey, payload, { userId, ttlMs: CACHE_TTL_MS });
  return payload;
}
