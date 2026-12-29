import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  BookmarkPlus,
  Check,
  Clock,
  Compass,
  ExternalLink,
  GitCompare,
  Layers,
  Loader2,
  Network,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { toast } from 'sonner';
import { apiClient } from '../services/api.ts';
import { formatDate } from '../utils/format.ts';
import {
  EPISTEMIC_LABELS,
  STATUS_META,
  type EpistemicType,
  type EvidenceQualityAssessment,
  type VerificationContradiction,
  type VerificationStatus,
} from '../components/EvidenceVerificationPanel.tsx';
import { PageViewerDrawer } from '../components/PageViewerDrawer.tsx';
import {
  Button,
  EmptyState,
  ErrorBanner,
  PageHeader,
  Panel,
  SafeMarkdown,
  Select,
  SkeletonRows,
} from '../components/ui.tsx';

interface ExplorerClaim {
  id: number;
  claimId: string;
  documentId: number;
  documentTitle: string;
  authors: string[];
  publicationYear: number | null;
  researchDomain: string;
  claimCategory: string;
  epistemicType: EpistemicType;
  sourceSection: string;
  claimStatement: string;
  status: VerificationStatus;
  reasoning: string;
  evidenceLimitations: string;
  primaryPageNumber: number | null;
  primarySection: string | null;
  quoteVerifiedCount: number;
  hasConflict: boolean;
  qualityAssessment: EvidenceQualityAssessment;
  evidenceRefs: Array<{
    pageNumber: number;
    paperSection: string;
    quote: string;
    quoteVerified: boolean;
    stance?: string;
  }>;
}

interface ExplorerResponse {
  summary: Record<VerificationStatus, number> & {
    totalClaims: number;
    verifiedPapers: number;
    totalPapers: number;
    contradictionsCount: number;
    contextDifferencesCount: number;
  };
  documents: Array<{
    id: number;
    title: string;
    authors: string[];
    publicationYear: number | null;
    primaryDiscipline: string;
    status: string;
    hasVerification: boolean;
  }>;
  claims: ExplorerClaim[];
  contradictions: VerificationContradiction[];
}

interface SynthesisGapItem {
  id: string;
  title: string;
  description: string;
  classification: 'explicitly_reported' | 'evidence_derived' | 'hypothesis_for_investigation';
  dbCategory: 'author_reported' | 'evidence_supported' | 'ai_hypothesis';
  sourceDocumentIds: number[];
  sourceReferences: Array<{
    documentId: number;
    documentTitle: string;
    pageNumber: number | null;
    section: string;
    quote: string;
  }>;
  potentialDirection: string;
  rationale: string;
}

interface EvidenceGraphNode {
  id: string;
  type: 'paper' | 'claim' | 'evidence' | 'contradiction';
  label: string;
  documentId?: number;
  pageNumber?: number | null;
  status?: string;
  epistemicType?: string;
  excerpt?: string;
}

interface EvidenceGraphEdge {
  id: string;
  source: string;
  target: string;
  relation: string;
  label: string;
}

interface CrossPaperSynthesis {
  id?: number;
  title: string;
  documentIds: number[];
  documents: Array<{
    id: number;
    title: string;
    authors: string[];
    publicationYear: number | null;
    discipline: string;
  }>;
  overview: string;
  commonFindings: Array<{
    statement: string;
    explanation: string;
    sources: Array<{
      documentId: number;
      documentTitle: string;
      pageNumber: number | null;
      section: string;
    }>;
  }>;
  uniqueFindings: Array<{
    statement: string;
    explanation: string;
    sources: Array<{
      documentId: number;
      documentTitle: string;
      pageNumber: number | null;
      section: string;
    }>;
  }>;
  conflictingFindings: VerificationContradiction[];
  methodologicalComparison: {
    similarities: string[];
    differences: string[];
    byDocument: Array<{
      documentId: number;
      documentTitle: string;
      methodology: string;
      datasets: string[];
      algorithms: string[];
      limitations: string[];
    }>;
  };
  evidenceDistribution: Record<VerificationStatus, number>;
  unresolvedQuestions: string[];
  researchGaps: SynthesisGapItem[];
  evidenceGraph: {
    nodes: EvidenceGraphNode[];
    edges: EvidenceGraphEdge[];
  };
  createdAt: string;
}

interface EvidenceSearchItem {
  sourceNumber: number;
  documentId: number;
  documentTitle: string;
  authors: string[];
  publicationYear: number | null;
  discipline: string;
  chunkId: number;
  pageNumber: number;
  pageEnd: number | null;
  sectionName: string;
  canonicalSection: string;
  chunkType: string;
  passage: string;
  relevanceScore: number;
  semanticScore: number;
  lexicalScore: number;
  ftsScore: number;
  rankMethod: string;
  citedInline: boolean;
}

interface EvidenceExplorerSearchResponse {
  query: string;
  sufficientEvidence: boolean;
  answer: string;
  synthesisStatus: 'ok' | 'fallback' | 'insufficient_evidence' | 'unavailable' | 'retrieval_only';
  synthesisNotice?: string;
  modelUsed: string;
  grounded: boolean;
  unverifiedNumbers: string[];
  invalidCitationsRemoved: number[];
  vectorBackend: string;
  embeddingsUsed: boolean;
  totalCandidateChunks: number;
  duplicatesRemoved: number;
  evidence: EvidenceSearchItem[];
  timing: {
    retrievalMs: number;
    synthesisMs: number;
    totalMs: number;
    cacheHit: boolean;
  };
}

type ExplorerTab = 'search' | 'claims' | 'synthesis' | 'gaps' | 'graph';

const GAP_BADGE_META: Record<
  SynthesisGapItem['classification'],
  { label: string; tone: string; border: string; bg: string }
> = {
  explicitly_reported: {
    label: 'Explicitly Reported Gap',
    tone: 'text-success',
    border: 'border-success/30',
    bg: 'bg-success-subtle',
  },
  evidence_derived: {
    label: 'Evidence-Derived Gap',
    tone: 'text-warning',
    border: 'border-warning/30',
    bg: 'bg-warning-subtle',
  },
  hypothesis_for_investigation: {
    label: 'Hypothesis for Investigation',
    tone: 'text-info',
    border: 'border-info/30',
    bg: 'bg-info-subtle',
  },
};

const CHART_COLORS: Record<VerificationStatus, string> = {
  directly_supported: '#34D399',
  partially_supported: '#FBBF24',
  not_supported: '#F87171',
  conflicting_evidence: '#FF7518',
  insufficient_evidence: '#60A5FA',
};

function EvidenceRelationshipSvg({
  nodes,
  edges,
  onSelectNode,
  selectedId,
}: {
  nodes: EvidenceGraphNode[];
  edges: EvidenceGraphEdge[];
  onSelectNode: (node: EvidenceGraphNode) => void;
  selectedId: string | null;
}) {
  const layout = useMemo(() => {
    const papers = nodes.filter((n) => n.type === 'paper');
    const claims = nodes.filter((n) => n.type === 'claim');
    const evidences = nodes.filter((n) => n.type === 'evidence');
    const conflicts = nodes.filter((n) => n.type === 'contradiction');

    const height = Math.max(360, Math.max(papers.length, claims.length, evidences.length, 3) * 66 + 60);
    const width = 920;
    const positions = new Map<string, { x: number; y: number }>();

    const placeCol = (list: EvidenceGraphNode[], x: number) => {
      const gap = list.length > 1 ? (height - 80) / (list.length - 1) : 0;
      list.forEach((item, idx) => {
        const y = list.length === 1 ? height / 2 : 40 + idx * gap;
        positions.set(item.id, { x, y });
      });
    };

    placeCol(papers, 115);
    placeCol(claims, 415);
    placeCol([...evidences, ...conflicts], 760);
    return { width, height, positions };
  }, [nodes]);

  const nodeColor = (n: EvidenceGraphNode) => {
    if (n.type === 'paper') return '#FF7518';
    if (n.type === 'contradiction') return '#F87171';
    if (n.type === 'evidence') return '#22D3EE';
    if (n.status === 'directly_supported') return '#34D399';
    if (n.status === 'partially_supported') return '#FBBF24';
    if (n.status === 'not_supported') return '#F87171';
    if (n.status === 'conflicting_evidence') return '#FF8A24';
    return '#60A5FA';
  };

  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-surface-muted/30">
      <svg
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        className="w-full min-w-[760px] h-auto"
        role="img"
        aria-label="Evidence relationship graph connecting papers, claims, supporting evidence, and contradictions"
      >
        <defs>
          <marker id="ev-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" fill="#737373" />
          </marker>
        </defs>

        <text x="115" y="20" textAnchor="middle" fill="#A3A3A3" fontSize="11" fontWeight="600">
          PAPERS
        </text>
        <text x="415" y="20" textAnchor="middle" fill="#A3A3A3" fontSize="11" fontWeight="600">
          CLAIMS
        </text>
        <text x="760" y="20" textAnchor="middle" fill="#A3A3A3" fontSize="11" fontWeight="600">
          EVIDENCE / CONFLICTS
        </text>

        {edges.map((e) => {
          const p1 = layout.positions.get(e.source);
          const p2 = layout.positions.get(e.target);
          if (!p1 || !p2) return null;
          const stroke =
            e.relation === 'contradicts' || e.relation === 'conflicts_with'
              ? '#F87171'
              : e.relation === 'qualifies'
                ? '#FFAA33'
                : e.relation === 'supports'
                  ? '#34D399'
                  : '#525252';
          return (
            <path
              key={e.id}
              d={`M ${p1.x + 88} ${p1.y} C ${(p1.x + p2.x) / 2} ${p1.y}, ${(p1.x + p2.x) / 2} ${p2.y}, ${p2.x - 108} ${p2.y}`}
              fill="none"
              stroke={stroke}
              strokeOpacity="0.55"
              strokeWidth={e.relation === 'conflicts_with' ? 2 : 1.5}
              markerEnd="url(#ev-arrow)"
            />
          );
        })}

        {nodes.map((n) => {
          const pos = layout.positions.get(n.id);
          if (!pos) return null;
          const color = nodeColor(n);
          const selected = n.id === selectedId;
          const boxW = n.type === 'paper' ? 180 : 216;
          return (
            <g
              key={n.id}
              transform={`translate(${pos.x - boxW / 2}, ${pos.y - 20})`}
              onClick={() => onSelectNode(n)}
              className="cursor-pointer"
            >
              <rect
                width={boxW}
                height={40}
                rx={8}
                fill="#1f1f1f"
                stroke={selected ? '#FFAA33' : color}
                strokeWidth={selected ? 2.5 : 1.4}
              />
              <circle cx={14} cy={20} r={4.5} fill={color} />
              <text
                x={26}
                y={24}
                fill="#F5F5F5"
                fontSize="11"
                fontFamily="Inter, system-ui, sans-serif"
              >
                {n.label.length > (n.type === 'paper' ? 22 : 27)
                  ? `${n.label.slice(0, n.type === 'paper' ? 20 : 25)}…`
                  : n.label}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export function EvidenceExplorerPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [tab, setTab] = useState<ExplorerTab>('search');
  const [statusFilter, setStatusFilter] = useState<'all' | VerificationStatus>('all');
  const [epistemicFilter, setEpistemicFilter] = useState<'all' | EpistemicType>('all');
  const [docFilter, setDocFilter] = useState<string>('all');
  const [search, setSearch] = useState('');

  const [evQuery, setEvQuery] = useState('');
  const [evDocScope, setEvDocScope] = useState<string>('all');
  const [evLoading, setEvLoading] = useState(false);
  const [evError, setEvError] = useState<string | null>(null);
  const [evResult, setEvResult] = useState<EvidenceExplorerSearchResponse | null>(null);
  const evAbortRef = useRef<AbortController | null>(null);

  const [selectedDocIds, setSelectedDocIds] = useState<number[]>([]);
  const [synthesizing, setSynthesizing] = useState(false);
  const [activeSynthesis, setActiveSynthesis] = useState<CrossPaperSynthesis | null>(null);
  const [savedGapIds, setSavedGapIds] = useState<Set<string>>(new Set());
  const [selectedNode, setSelectedNode] = useState<EvidenceGraphNode | null>(null);

  useEffect(() => {
    return () => {
      evAbortRef.current?.abort();
    };
  }, []);

  const executeEvidenceSearch = async (rawQuery: string, scopeDocId: string) => {
    const trimmed = rawQuery.trim();
    if (trimmed.length < 2) return;

    evAbortRef.current?.abort();
    const controller = new AbortController();
    evAbortRef.current = controller;

    setEvLoading(true);
    setEvError(null);
    try {
      const payload: { query: string; documentIds?: number[]; topK?: number } = {
        query: trimmed,
        topK: 8,
      };
      if (scopeDocId !== 'all') {
        const parsed = Number(scopeDocId);
        if (Number.isInteger(parsed) && parsed > 0) payload.documentIds = [parsed];
      }
      const { data } = await apiClient.post<EvidenceExplorerSearchResponse>(
        '/verification/explorer/search',
        payload,
        { signal: controller.signal, timeout: 25_000 }
      );
      if (evAbortRef.current === controller) {
        setEvResult(data);
      }
    } catch (err: unknown) {
      if (controller.signal.aborted) return;
      const msg =
        (err as { response?: { data?: { error?: string } } })?.response?.data?.error ??
        (err instanceof Error ? err.message : 'Evidence search failed.');
      setEvError(msg);
    } finally {
      if (evAbortRef.current === controller) {
        setEvLoading(false);
        evAbortRef.current = null;
      }
    }
  };

  const handleEvidenceSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void executeEvidenceSearch(evQuery, evDocScope);
  };

  const handleCancelEvidenceSearch = () => {
    evAbortRef.current?.abort();
    evAbortRef.current = null;
    setEvLoading(false);
  };

  const [drawer, setDrawer] = useState<{
    open: boolean;
    documentId: number | null;
    pageNumber: number;
    excerpt?: string;
    title?: string;
  }>({ open: false, documentId: null, pageNumber: 1 });

  const {
    data: explorer,
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ['evidence-explorer', statusFilter, epistemicFilter, docFilter, search],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (statusFilter !== 'all') params.set('status', statusFilter);
      if (epistemicFilter !== 'all') params.set('epistemicType', epistemicFilter);
      if (docFilter !== 'all') params.set('documentId', docFilter);
      if (search.trim()) params.set('search', search.trim());
      return (await apiClient.get<ExplorerResponse>(`/verification/explorer?${params.toString()}`)).data;
    },
  });

  const { data: synthHistoryData } = useQuery({
    queryKey: ['evidence-synthesis-history'],
    queryFn: async () =>
      (await apiClient.get<{ syntheses: CrossPaperSynthesis[] }>('/verification/synthesis/history')).data,
  });

  const synthesisHistory = synthHistoryData?.syntheses ?? [];
  const currentSynthesis = activeSynthesis ?? synthesisHistory[0] ?? null;

  const toggleDocSelect = (id: number) => {
    setSelectedDocIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : prev.length < 8 ? [...prev, id] : prev
    );
  };

  const handleRunSynthesis = async () => {
    if (selectedDocIds.length < 2) {
      toast.error('Select at least 2 papers to run cross-paper evidence synthesis.');
      return;
    }
    setSynthesizing(true);
    try {
      const { data } = await apiClient.post<{ synthesis: CrossPaperSynthesis }>(
        '/verification/synthesis',
        { documentIds: selectedDocIds }
      );
      setActiveSynthesis(data.synthesis);
      await queryClient.invalidateQueries({ queryKey: ['evidence-synthesis-history'] });
      toast.success(`Synthesized evidence across ${data.synthesis.documents.length} papers.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Cross-paper synthesis failed.');
    } finally {
      setSynthesizing(false);
    }
  };

  const handleSaveGap = async (gap: SynthesisGapItem) => {
    try {
      await apiClient.post('/verification/synthesis/save-gap', { gap });
      setSavedGapIds((prev) => new Set(prev).add(gap.id));
      await queryClient.invalidateQueries({ queryKey: ['gaps'] });
      toast.success('Saved research gap to your Research Gap Explorer.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not save research gap.');
    }
  };

  const chartData = useMemo(() => {
    const dist = currentSynthesis?.evidenceDistribution ?? explorer?.summary;
    if (!dist) return [];
    return (Object.keys(STATUS_META) as VerificationStatus[]).map((status) => ({
      name: STATUS_META[status].label,
      status,
      count: dist[status] ?? 0,
    }));
  }, [currentSynthesis, explorer]);

  if (isLoading) return <SkeletonRows rows={6} />;
  if (error || !explorer) {
    return (
      <ErrorBanner
        message={error instanceof Error ? error.message : 'Could not load Evidence Explorer.'}
        onRetry={() => refetch()}
      />
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Evidence Explorer"
        description="Inspect verified claims across your entire library, detect cross-paper contradictions, synthesize convergent findings, classify research gaps, and trace every insight back to source pages."
        actions={
          <Button variant="outline" size="sm" onClick={() => refetch()}>
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </Button>
        }
      />

      {/* 5-Category Verification KPI Strip */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        {(Object.keys(STATUS_META) as VerificationStatus[]).map((status) => {
          const meta = STATUS_META[status];
          const count = explorer.summary[status] ?? 0;
          const active = statusFilter === status && tab === 'claims';
          return (
            <button
              key={status}
              type="button"
              onClick={() => {
                setTab('claims');
                setStatusFilter((prev) => (prev === status ? 'all' : status));
              }}
              className={`text-left p-3.5 rounded-xl border transition-colors cursor-pointer ${
                active
                  ? 'border-primary bg-primary-subtle'
                  : 'border-border bg-surface hover:border-border-strong'
              }`}
            >
              <div className={`font-mono text-2xl font-semibold tabular-nums ${meta.tone}`}>
                {count}
              </div>
              <div className="text-[11px] text-fg-secondary mt-0.5">{meta.label}</div>
            </button>
          );
        })}
        <div className="p-3.5 rounded-xl border border-border bg-surface">
          <div className="font-mono text-2xl font-semibold tabular-nums text-fg">
            {explorer.summary.contradictionsCount}
          </div>
          <div className="text-[11px] text-fg-secondary mt-0.5">
            Contradictions ({explorer.summary.contextDifferencesCount} context)
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-1 border-b border-border pb-px">
        {(
          [
            { id: 'search', label: 'Evidence Search', icon: Search },
            { id: 'claims', label: `Claims (${explorer.summary.totalClaims})`, icon: ShieldCheck },
            { id: 'synthesis', label: 'Cross-Paper Synthesis', icon: GitCompare },
            {
              id: 'gaps',
              label: `Research Gaps (${currentSynthesis?.researchGaps.length ?? 0})`,
              icon: Compass,
            },
            { id: 'graph', label: 'Evidence Graph', icon: Network },
          ] as const
        ).map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
              tab === id
                ? 'border-primary text-primary-text'
                : 'border-transparent text-fg-secondary hover:text-fg'
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            {label}
          </button>
        ))}
      </div>

      {/* TAB 0: SEMANTIC EVIDENCE SEARCH */}
      {tab === 'search' && (
        <div className="space-y-4">
          <Panel className="p-4">
            <form
              onSubmit={handleEvidenceSearchSubmit}
              className="flex flex-col md:flex-row gap-3"
            >
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-fg-muted absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={evQuery}
                  onChange={(e) => setEvQuery(e.target.value)}
                  placeholder="Search across your indexed papers for methods, findings, datasets, metrics, or citations…"
                  className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-border-strong bg-bg text-fg placeholder:text-fg-muted focus:outline-none focus:ring-2 focus:ring-focus"
                />
              </div>
              <Select
                value={evDocScope}
                onChange={(e) => setEvDocScope(e.target.value)}
                className="w-full md:w-56 py-2 text-xs"
              >
                <option value="all">All papers ({explorer.documents.length})</option>
                {explorer.documents.map((d) => (
                  <option key={d.id} value={String(d.id)}>
                    {d.title.slice(0, 46)}
                  </option>
                ))}
              </Select>
              {evLoading ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleCancelEvidenceSearch}
                  className="shrink-0"
                >
                  <X className="w-4 h-4" />
                  Cancel
                </Button>
              ) : (
                <Button
                  type="submit"
                  disabled={evQuery.trim().length < 2}
                  className="shrink-0"
                >
                  <Search className="w-4 h-4" />
                  Search Evidence
                </Button>
              )}
            </form>
          </Panel>

          {evError && (
            <ErrorBanner
              message={evError}
              onRetry={() => void executeEvidenceSearch(evQuery, evDocScope)}
            />
          )}

          {evLoading && !evResult && (
            <Panel className="p-8 flex items-center justify-center gap-3 text-sm text-fg-secondary">
              <Loader2 className="w-4 h-4 animate-spin text-primary" />
              <span>Retrieving ranked passages and synthesizing grounded answer…</span>
            </Panel>
          )}

          {!evLoading && !evResult && !evError && (
            <Panel className="p-8">
              <EmptyState
                icon={<Search className="w-5 h-5" />}
                title="Search verified passages across your library"
                description={
                  explorer.documents.length === 0
                    ? 'Upload and analyze papers first to search their indexed pages and citations here.'
                    : `Ask a question or enter technical terms to retrieve ranked passages with page numbers across ${explorer.documents.length} paper${explorer.documents.length === 1 ? '' : 's'}.`
                }
                action={
                  explorer.documents.length === 0 ? (
                    <Button onClick={() => navigate('/library')}>Open Library</Button>
                  ) : undefined
                }
              />
            </Panel>
          )}

          {evResult && (
            <div className="space-y-4">
              {/* Retrieval timing & backend strip */}
              <div className="flex flex-wrap items-center gap-2 text-[11px] bg-surface rounded-lg border border-border px-3 py-2 text-fg-secondary">
                <span className="inline-flex items-center gap-1 font-mono pr-2 border-r border-border">
                  <Clock className="w-3 h-3 text-fg-muted" />
                  {(evResult.timing.totalMs / 1000).toFixed(2)}s
                  {evResult.timing.cacheHit ? (
                    <span className="ml-1 text-success">cached</span>
                  ) : (
                    <span className="ml-1 text-fg-muted">
                      (ret {evResult.timing.retrievalMs}ms · syn {evResult.timing.synthesisMs}ms)
                    </span>
                  )}
                </span>
                <span className="px-2 py-0.5 rounded border border-border bg-bg font-mono">
                  {evResult.vectorBackend}
                </span>
                <span className="px-2 py-0.5 rounded border border-border bg-bg">
                  {evResult.evidence.length} passages
                  {evResult.duplicatesRemoved > 0
                    ? ` (${evResult.duplicatesRemoved} duplicates removed)`
                    : ''}
                </span>
                <span className="text-fg-muted">Model: {evResult.modelUsed}</span>
              </div>

              {/* AI-Synthesized Answer (clearly separated from retrieved evidence) */}
              <Panel className="p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-border">
                  <div className="text-xs font-semibold text-fg">
                    AI-Synthesized Answer
                  </div>
                  <span
                    className={`text-[11px] font-medium px-2 py-0.5 rounded border ${
                      evResult.sufficientEvidence
                        ? 'text-success border-success/30 bg-success-subtle'
                        : 'text-warning border-warning/30 bg-warning-subtle'
                    }`}
                  >
                    {evResult.sufficientEvidence ? 'Evidence-Backed' : 'Insufficient Evidence'}
                  </span>
                </div>

                {(!evResult.sufficientEvidence ||
                  evResult.synthesisNotice ||
                  evResult.unverifiedNumbers.length > 0 ||
                  evResult.invalidCitationsRemoved.length > 0) && (
                  <div className="rounded-lg border border-warning/30 bg-warning-subtle px-3 py-2.5 flex items-start gap-2 text-xs text-fg">
                    <AlertTriangle className="w-4 h-4 text-warning shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      {!evResult.sufficientEvidence && (
                        <p>
                          Indexed papers did not contain sufficiently strong direct evidence to answer this query conclusively.
                        </p>
                      )}
                      {evResult.synthesisNotice && <p>{evResult.synthesisNotice}</p>}
                      {evResult.unverifiedNumbers.length > 0 && (
                        <p className="text-fg-secondary">
                          Unverified numeric figure(s) detected: {evResult.unverifiedNumbers.join(', ')}.
                        </p>
                      )}
                      {evResult.invalidCitationsRemoved.length > 0 && (
                        <p className="text-fg-secondary">
                          Removed invalid citation marker(s):{' '}
                          {evResult.invalidCitationsRemoved.map((n) => `[SOURCE ${n}]`).join(', ')}.
                        </p>
                      )}
                    </div>
                  </div>
                )}

                <div className="prose prose-sm dark:prose-invert max-w-none text-fg">
                  <SafeMarkdown content={evResult.answer} />
                </div>
              </Panel>

              {/* Verified Retrieved Evidence Cards */}
              {evResult.evidence.length > 0 && (
                <div className="space-y-3">
                  <div className="text-xs font-semibold text-fg">
                    Verified Retrieved Evidence ({evResult.evidence.length})
                  </div>
                  <div className="space-y-2.5">
                    {evResult.evidence.map((item) => (
                      <Panel
                        key={`${item.documentId}-${item.chunkId}-${item.sourceNumber}`}
                        className="p-4 space-y-2"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-mono font-semibold text-primary-text">
                              [SOURCE {item.sourceNumber}]
                            </span>
                            <button
                              type="button"
                              onClick={() => navigate(`/analysis?doc=${item.documentId}`)}
                              className="font-medium text-fg hover:text-primary-text hover:underline cursor-pointer"
                            >
                              {item.documentTitle}
                            </button>
                            <span className="text-fg-muted">
                              Page {item.pageNumber}
                              {item.pageEnd && item.pageEnd !== item.pageNumber
                                ? `–${item.pageEnd}`
                                : ''}
                            </span>
                            {item.sectionName && (
                              <span className="px-2 py-0.5 rounded border border-border bg-surface-muted text-fg-secondary text-[11px]">
                                {item.sectionName}
                              </span>
                            )}
                            <span className="font-mono text-[11px] text-fg-muted">
                              {Math.round(item.relevanceScore * 100)}% match
                            </span>
                            {item.citedInline && (
                              <span className="px-1.5 py-0.5 rounded border border-success/30 bg-success-subtle text-success text-[10px] font-medium">
                                Cited
                              </span>
                            )}
                          </div>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              setDrawer({
                                open: true,
                                documentId: item.documentId,
                                pageNumber: item.pageNumber,
                                excerpt: item.passage.slice(0, 260),
                                title: item.documentTitle,
                              })
                            }
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            Open Page
                          </Button>
                        </div>
                        <p className="text-xs text-fg-secondary leading-relaxed whitespace-pre-line">
                          {item.passage}
                        </p>
                      </Panel>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 1: CLAIM EXPLORER */}
      {tab === 'claims' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[220px] max-w-sm">
              <Search className="w-4 h-4 text-fg-muted absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search claims, papers, reasoning…"
                className="w-full pl-9 pr-3 py-1.5 text-xs rounded-lg border border-border-strong bg-surface"
              />
            </div>
            <Select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | VerificationStatus)}
              className="w-48 py-1.5 text-xs"
            >
              <option value="all">All 5 statuses</option>
              {(Object.keys(STATUS_META) as VerificationStatus[]).map((s) => (
                <option key={s} value={s}>
                  {STATUS_META[s].label}
                </option>
              ))}
            </Select>
            <Select
              value={epistemicFilter}
              onChange={(e) => setEpistemicFilter(e.target.value as 'all' | EpistemicType)}
              className="w-52 py-1.5 text-xs"
            >
              <option value="all">All epistemic types</option>
              {(Object.keys(EPISTEMIC_LABELS) as EpistemicType[]).map((k) => (
                <option key={k} value={k}>
                  {EPISTEMIC_LABELS[k]}
                </option>
              ))}
            </Select>
            <Select
              value={docFilter}
              onChange={(e) => setDocFilter(e.target.value)}
              className="w-56 py-1.5 text-xs"
            >
              <option value="all">All papers ({explorer.documents.length})</option>
              {explorer.documents.map((d) => (
                <option key={d.id} value={String(d.id)}>
                  {d.title.slice(0, 46)}
                </option>
              ))}
            </Select>
          </div>

          {explorer.claims.length === 0 ? (
            <Panel className="p-8">
              <EmptyState
                icon={<ShieldCheck className="w-5 h-5" />}
                title="No verified claims match these filters"
                description="Run Evidence Verification inside any analyzed paper to populate the cross-paper Evidence Explorer."
                action={
                  <Button onClick={() => navigate('/analysis')}>
                    <ExternalLink className="w-4 h-4" />
                    Open Paper Analysis
                  </Button>
                }
              />
            </Panel>
          ) : (
            <div className="space-y-3">
              {explorer.claims.map((claim) => {
                const meta = STATUS_META[claim.status] ?? STATUS_META.insufficient_evidence;
                const StatusIcon = meta.Icon;
                return (
                  <Panel key={`${claim.documentId}-${claim.claimId}`} className="p-4 space-y-2.5">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-mono font-semibold text-fg-muted">
                          {claim.claimId}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border font-medium ${meta.tone} ${meta.border} ${meta.bg}`}
                        >
                          <StatusIcon className="w-3 h-3" />
                          {meta.label}
                        </span>
                        <span className="px-2 py-0.5 rounded-md bg-surface-muted border border-border text-fg-secondary">
                          {EPISTEMIC_LABELS[claim.epistemicType]}
                        </span>
                        <button
                          type="button"
                          onClick={() => navigate(`/analysis?doc=${claim.documentId}`)}
                          className="text-primary-text hover:underline font-medium cursor-pointer"
                        >
                          {claim.documentTitle.slice(0, 42)}
                        </button>
                      </div>

                      {claim.primaryPageNumber != null && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            setDrawer({
                              open: true,
                              documentId: claim.documentId,
                              pageNumber: claim.primaryPageNumber!,
                              excerpt: claim.evidenceRefs[0]?.quote,
                              title: claim.documentTitle,
                            })
                          }
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          Page {claim.primaryPageNumber}
                        </Button>
                      )}
                    </div>

                    <p className="text-sm text-fg font-medium leading-relaxed">
                      {claim.claimStatement}
                    </p>
                    <p className="text-xs text-fg-secondary leading-relaxed">{claim.reasoning}</p>
                    <div className="text-[11px] text-fg-muted flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span>Quality: {claim.qualityAssessment.summary}</span>
                      {claim.qualityAssessment.statisticalSignificanceDetected && (
                        <span className="text-info">Statistical significance cue detected</span>
                      )}
                    </div>
                  </Panel>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: CROSS-PAPER SYNTHESIS & CONTRADICTIONS */}
      {tab === 'synthesis' && (
        <div className="space-y-5">
          <Panel className="p-5 space-y-4">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div>
                <h3 className="font-display text-base font-semibold text-fg">
                  Select 2–8 Papers to Synthesize
                </h3>
                <p className="text-xs text-fg-secondary mt-0.5">
                  Reuses verified claims, analyses, and RAG v2 retrieval to surface common findings, unique contributions, methodological trade-offs, cross-paper contradictions, and research gaps.
                </p>
              </div>
              <Button loading={synthesizing} onClick={handleRunSynthesis} disabled={selectedDocIds.length < 2}>
                <Layers className="w-4 h-4" />
                Run Synthesis ({selectedDocIds.length})
              </Button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {explorer.documents.map((doc) => {
                const checked = selectedDocIds.includes(doc.id);
                return (
                  <button
                    key={doc.id}
                    type="button"
                    onClick={() => toggleDocSelect(doc.id)}
                    className={`text-left p-3 rounded-lg border transition-colors cursor-pointer flex items-start gap-2.5 ${
                      checked
                        ? 'border-primary bg-primary-subtle'
                        : 'border-border bg-surface-muted/40 hover:border-border-strong'
                    }`}
                  >
                    <span
                      className={`mt-0.5 w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                        checked ? 'bg-primary border-primary text-on-primary' : 'border-border-strong'
                      }`}
                    >
                      {checked && <Check className="w-3 h-3" />}
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-fg line-clamp-2">{doc.title}</div>
                      <div className="text-[11px] text-fg-muted mt-0.5">
                        {doc.publicationYear ?? 'n.d.'} · {doc.primaryDiscipline}
                        {doc.hasVerification ? ' · Verified' : ''}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            {synthesisHistory.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-border">
                <span className="text-[11px] text-fg-muted">Saved syntheses:</span>
                {synthesisHistory.slice(0, 4).map((syn, idx) => (
                  <button
                    key={syn.id ?? idx}
                    type="button"
                    onClick={() => setActiveSynthesis(syn)}
                    className={`text-xs px-2.5 py-1 rounded-md border cursor-pointer ${
                      currentSynthesis?.id === syn.id
                        ? 'border-primary bg-primary-subtle text-primary-text'
                        : 'border-border text-fg-secondary hover:text-fg'
                    }`}
                  >
                    {syn.documents.length} papers · {formatDate(syn.createdAt)}
                  </button>
                ))}
              </div>
            )}
          </Panel>

          {currentSynthesis && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
                <Panel className="lg:col-span-2 p-5 space-y-3">
                  <h3 className="font-display text-base font-semibold text-fg">
                    {currentSynthesis.title}
                  </h3>
                  <p className="text-xs text-fg-secondary leading-relaxed">
                    {currentSynthesis.overview}
                  </p>
                  {currentSynthesis.unresolvedQuestions.length > 0 && (
                    <div className="pt-2 border-t border-border space-y-1.5">
                      <div className="text-xs font-semibold text-fg">Unresolved Questions</div>
                      <ul className="list-disc pl-5 space-y-1 text-xs text-fg-secondary">
                        {currentSynthesis.unresolvedQuestions.map((q, i) => (
                          <li key={i}>{q}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </Panel>

                <Panel className="p-5 space-y-2">
                  <div className="text-xs font-semibold text-fg">Evidence Distribution</div>
                  <div className="h-44">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={chartData} layout="vertical" margin={{ left: 6, right: 12 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#333" horizontal={false} />
                        <XAxis type="number" allowDecimals={false} tick={{ fill: '#A3A3A3', fontSize: 10 }} />
                        <YAxis
                          type="category"
                          dataKey="name"
                          width={118}
                          tick={{ fill: '#D4D4D4', fontSize: 10 }}
                        />
                        <RechartsTooltip
                          contentStyle={{
                            backgroundColor: '#1f1f1f',
                            border: '1px solid #493022',
                            fontSize: 11,
                          }}
                        />
                        <Bar dataKey="count" radius={[0, 4, 4, 0]}>
                          {chartData.map((entry) => (
                            <Cell key={entry.status} fill={CHART_COLORS[entry.status]} />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </Panel>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <Panel className="p-5 space-y-3">
                  <h4 className="text-sm font-semibold text-fg">
                    Common Findings ({currentSynthesis.commonFindings.length})
                  </h4>
                  {currentSynthesis.commonFindings.length === 0 ? (
                    <p className="text-xs text-fg-muted">
                      No direct cross-paper convergent findings were established across these papers.
                    </p>
                  ) : (
                    currentSynthesis.commonFindings.map((f, i) => (
                      <div key={i} className="p-3 rounded-lg bg-surface-muted/40 border border-border space-y-1.5 text-xs">
                        <p className="font-medium text-fg">{f.statement}</p>
                        <p className="text-fg-secondary">{f.explanation}</p>
                        <div className="flex flex-wrap gap-2 text-[11px]">
                          {f.sources.map((s, si) => (
                            <button
                              key={si}
                              type="button"
                              onClick={() =>
                                setDrawer({
                                  open: true,
                                  documentId: s.documentId,
                                  pageNumber: s.pageNumber ?? 1,
                                  title: s.documentTitle,
                                })
                              }
                              className="text-primary-text hover:underline cursor-pointer"
                            >
                              {s.documentTitle.slice(0, 24)} ({s.pageNumber ? `p.${s.pageNumber}` : s.section})
                            </button>
                          ))}
                        </div>
                      </div>
                    ))
                  )}
                </Panel>

                <Panel className="p-5 space-y-3">
                  <h4 className="text-sm font-semibold text-fg">
                    Unique Findings ({currentSynthesis.uniqueFindings.length})
                  </h4>
                  {currentSynthesis.uniqueFindings.map((f, i) => (
                    <div key={i} className="p-3 rounded-lg bg-surface-muted/40 border border-border space-y-1.5 text-xs">
                      <p className="font-medium text-fg">{f.statement}</p>
                      <p className="text-fg-secondary">{f.explanation}</p>
                      <div className="flex flex-wrap gap-2 text-[11px]">
                        {f.sources.map((s, si) => (
                          <button
                            key={si}
                            type="button"
                            onClick={() =>
                              setDrawer({
                                open: true,
                                documentId: s.documentId,
                                pageNumber: s.pageNumber ?? 1,
                                title: s.documentTitle,
                              })
                            }
                            className="text-primary-text hover:underline cursor-pointer"
                          >
                            {s.documentTitle.slice(0, 26)} ({s.pageNumber ? `p.${s.pageNumber}` : s.section})
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </Panel>
              </div>

              {/* Cross-paper contradictions */}
              <Panel className="p-5 space-y-3">
                <h4 className="text-sm font-semibold text-fg flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4 text-primary-text" />
                  Cross-Paper Disagreements & Context Differences ({currentSynthesis.conflictingFindings.length})
                </h4>
                {currentSynthesis.conflictingFindings.length === 0 ? (
                  <p className="text-xs text-fg-secondary">
                    No direct contradictions or material context conflicts detected across these papers.
                  </p>
                ) : (
                  currentSynthesis.conflictingFindings.map((con) => {
                    const isTrue = con.classification === 'true_contradiction';
                    return (
                      <div
                        key={con.id}
                        className={`p-4 rounded-lg border space-y-2 text-xs ${
                          isTrue ? 'border-error/30 bg-error-subtle/50' : 'border-border bg-surface-muted/40'
                        }`}
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className={`font-semibold ${isTrue ? 'text-error' : 'text-info'}`}>
                            {isTrue ? 'True Contradiction' : 'Context Difference'}
                          </span>
                          {con.disagreementAxis && (
                            <span className="text-fg-muted capitalize">Axis: {con.disagreementAxis}</span>
                          )}
                          <span className="uppercase font-mono text-[10px] text-fg-muted">
                            {con.severity}
                          </span>
                        </div>
                        <p className="text-sm font-medium text-fg">{con.description}</p>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          <div className="p-2.5 rounded bg-surface border border-border">
                            <div className="text-[11px] text-fg-muted mb-1">
                              {con.documentTitleA} · {con.sectionA} {con.pageA ? `(p.${con.pageA})` : ''}
                            </div>
                            <p className="text-fg-secondary">{con.statementA}</p>
                          </div>
                          <div className="p-2.5 rounded bg-surface border border-border">
                            <div className="text-[11px] text-fg-muted mb-1">
                              {con.documentTitleB} · {con.sectionB} {con.pageB ? `(p.${con.pageB})` : ''}
                            </div>
                            <p className="text-fg-secondary">{con.statementB}</p>
                          </div>
                        </div>
                        <p className="text-fg-secondary">
                          <strong className="text-fg">Explanation:</strong> {con.contextExplanation}
                        </p>
                      </div>
                    );
                  })
                )}
              </Panel>

              {/* Methodological Comparison */}
              <Panel className="p-5 space-y-3">
                <h4 className="text-sm font-semibold text-fg">Methodological Similarities & Differences</h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                  <div>
                    <div className="font-semibold text-fg mb-1.5">Similarities</div>
                    <ul className="list-disc pl-5 space-y-1 text-fg-secondary">
                      {currentSynthesis.methodologicalComparison.similarities.map((s, i) => (
                        <li key={i}>{s}</li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <div className="font-semibold text-fg mb-1.5">Differences</div>
                    <ul className="list-disc pl-5 space-y-1 text-fg-secondary">
                      {currentSynthesis.methodologicalComparison.differences.map((d, i) => (
                        <li key={i}>{d}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              </Panel>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: RESEARCH GAP EXPLORER */}
      {tab === 'gaps' && (
        <div className="space-y-4">
          {!currentSynthesis || currentSynthesis.researchGaps.length === 0 ? (
            <Panel className="p-8">
              <EmptyState
                icon={<Compass className="w-5 h-5" />}
                title="No synthesis research gaps yet"
                description="Run a Cross-Paper Synthesis to derive explicitly reported author limitations, evidence-derived gaps, and exploratory hypotheses with full source attribution."
                action={<Button onClick={() => setTab('synthesis')}>Go to Cross-Paper Synthesis</Button>}
              />
            </Panel>
          ) : (
            currentSynthesis.researchGaps.map((gap) => {
              const badge = GAP_BADGE_META[gap.classification];
              const isSaved = savedGapIds.has(gap.id);
              return (
                <Panel key={gap.id} className="p-5 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <span
                        className={`inline-flex items-center px-2.5 py-0.5 rounded-md border text-[11px] font-medium ${badge.tone} ${badge.border} ${badge.bg}`}
                      >
                        {badge.label}
                      </span>
                      <h4 className="text-sm font-semibold text-fg pt-1">{gap.title}</h4>
                    </div>
                    <Button
                      variant={isSaved ? 'outline' : 'secondary'}
                      size="sm"
                      disabled={isSaved}
                      onClick={() => handleSaveGap(gap)}
                    >
                      {isSaved ? <Check className="w-3.5 h-3.5" /> : <BookmarkPlus className="w-3.5 h-3.5" />}
                      {isSaved ? 'Saved' : 'Save to Gaps Library'}
                    </Button>
                  </div>
                  <p className="text-xs text-fg-secondary leading-relaxed">{gap.description}</p>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                    <div className="p-3 rounded-lg bg-surface-muted/40 border border-border">
                      <div className="font-medium text-fg mb-1">Evidence Rationale</div>
                      <p className="text-fg-secondary">{gap.rationale}</p>
                    </div>
                    <div className="p-3 rounded-lg bg-surface-muted/40 border border-border">
                      <div className="font-medium text-fg mb-1">Potential Research Direction</div>
                      <p className="text-fg-secondary">{gap.potentialDirection}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-fg-muted">
                    <span>Sources:</span>
                    {gap.sourceReferences.map((r, i) => (
                      <button
                        key={i}
                        type="button"
                        onClick={() =>
                          setDrawer({
                            open: true,
                            documentId: r.documentId,
                            pageNumber: r.pageNumber ?? 1,
                            title: r.documentTitle,
                          })
                        }
                        className="text-primary-text hover:underline cursor-pointer"
                      >
                        {r.documentTitle.slice(0, 34)}
                      </button>
                    ))}
                  </div>
                </Panel>
              );
            })
          )}
        </div>
      )}

      {/* TAB 4: EVIDENCE RELATIONSHIP GRAPH */}
      {tab === 'graph' && (
        <div className="space-y-4">
          {!currentSynthesis || currentSynthesis.evidenceGraph.nodes.length === 0 ? (
            <Panel className="p-8">
              <EmptyState
                icon={<Network className="w-5 h-5" />}
                title="Run a synthesis to render the Evidence Graph"
                description="Visualize how papers connect to extracted claims, verified supporting passages, and detected contradictions."
                action={<Button onClick={() => setTab('synthesis')}>Select Papers</Button>}
              />
            </Panel>
          ) : (
            <Panel className="p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-fg-secondary">
                <span>
                  Click any node to inspect its details and jump directly to the source PDF page.
                </span>
                <div className="flex items-center gap-3 text-[11px]">
                  <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-[#FF7518]" /> Paper</span>
                  <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-[#34D399]" /> Supported Claim</span>
                  <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-[#22D3EE]" /> Evidence Passage</span>
                  <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-[#F87171]" /> Contradiction</span>
                </div>
              </div>

              <EvidenceRelationshipSvg
                nodes={currentSynthesis.evidenceGraph.nodes}
                edges={currentSynthesis.evidenceGraph.edges}
                selectedId={selectedNode?.id ?? null}
                onSelectNode={setSelectedNode}
              />

              {selectedNode && (
                <div className="p-4 rounded-lg border border-primary/30 bg-surface-muted/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                  <div className="space-y-1">
                    <div className="font-semibold text-fg uppercase text-[10px] tracking-wide text-primary-text">
                      {selectedNode.type}
                      {selectedNode.pageNumber ? ` · Page ${selectedNode.pageNumber}` : ''}
                    </div>
                    <p className="text-sm font-medium text-fg">{selectedNode.label}</p>
                    {selectedNode.excerpt && (
                      <p className="text-fg-secondary leading-relaxed max-w-3xl">
                        {selectedNode.excerpt}
                      </p>
                    )}
                  </div>
                  {selectedNode.documentId && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        setDrawer({
                          open: true,
                          documentId: selectedNode.documentId!,
                          pageNumber: selectedNode.pageNumber ?? 1,
                          excerpt: selectedNode.excerpt,
                        })
                      }
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Open Source
                    </Button>
                  )}
                </div>
              )}

              {currentSynthesis.documents.some((d) => !d.authors) && (
                <div className="flex items-center gap-2 text-xs text-warning">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Some document metadata is incomplete.
                </div>
              )}
            </Panel>
          )}
        </div>
      )}

      <PageViewerDrawer
        documentId={drawer.open ? drawer.documentId : null}
        initialPage={drawer.pageNumber}
        highlightExcerpt={drawer.excerpt}
        onClose={() => setDrawer((prev) => ({ ...prev, open: false }))}
      />
    </div>
  );
}
