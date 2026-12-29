import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  BookOpen,
  Compass,
  FileSearch,
  FlaskConical,
  GitBranch,
  History,
  Layers,
  Network,
  RefreshCw,
  Search,
  Settings2,
  ShieldAlert,
  Sparkles,
  TrendingUp,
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
import { PageViewerDrawer } from '../components/PageViewerDrawer.tsx';
import {
  Button,
  EmptyState,
  ErrorBanner,
  Input,
  PageHeader,
  Panel,
  Select,
  SkeletonRows,
  Tabs,
  Textarea,
} from '../components/ui.tsx';
import type { ApiClientError } from '../services/api.ts';
import type {
  ClassificationHistoryEntry,
  CrossDomainSynthesisResult,
  DisciplineAssistResult,
  DisciplineId,
  DomainAnalysisResult,
  DomainClassification,
  DomainGraphNodeType,
  DomainKnowledgeGraphResponse,
  DomainTemplate,
  OntologyStandardStatus,
  OntologyTermEntry,
  ParsedDomainArtifacts,
} from '../server/domains/types.ts';

type UniversalTab = 'explorer' | 'analysis' | 'cross_domain' | 'search' | 'graph' | 'ontology';

interface TaxonomyDiscipline {
  id: DisciplineId;
  name: string;
  familyId: string;
  groupLabel: string;
  description: string;
  subdisciplines: string[];
  isHealthSensitive: boolean;
  defaultOntologies: string[];
  terminology: string[];
  analysisInstructions: string;
  methodologies: string[];
  evaluationCriteria: string[];
  relatedConcepts: string[];
  safetyNotice?: string;
}

interface DisciplineWorkspaceResponse {
  discipline: TaxonomyDiscipline;
  template: DomainTemplate;
  ontologyTerms: OntologyTermEntry[];
  matchingPapers: Array<DomainPaperRow & { matchType?: 'primary' | 'secondary'; indexedChunkCount?: number; embeddedChunkCount?: number }>;
  totalLibraryPapers: number;
  supportedOperations: Array<{ id: string; label: string; requiresPaper: boolean }>;
  storageNote: string;
}

interface ActionErrorState {
  message: string;
  retryable: boolean;
  requestId?: string;
  onRetry?: () => void;
}

interface DomainPaperRow {
  id: number;
  title: string;
  authors: string[];
  publicationYear: number | null;
  primaryDiscipline: string;
  secondaryDisciplines: string[];
  subfield: string;
  status: string;
  pageCount: number;
  hasDomainAnalysis: boolean;
  classificationMeta: { confidence?: number; source?: string; uncertaintyNote?: string } | null;
}

interface TrendsResponse {
  totalPapers: number;
  totalSupportedDisciplines: number;
  activeDisciplinesCount: number;
  multiDisciplinaryCount: number;
  distributionByDomain: Array<{ domain: string; count: number }>;
  publicationsByYear: Array<{ year: number; count: number }>;
}

interface DomainRetrievalResponse {
  chunks: Array<{
    chunkId: number;
    documentId: number;
    title: string;
    discipline: string;
    pageNumber: number;
    sectionName: string;
    content: string;
    score: number;
  }>;
  expandedQuery: string;
  ontologyTermsAdded: string[];
  primaryDisciplineFilter: string;
  crossDomainIncluded: boolean;
  crossDomainChunkCount: number;
  retrievalMs: number;
  retrievalStatus?: 'ok' | 'no_matching_documents' | 'insufficient_evidence' | 'db_unavailable';
  accessibleDocumentCount?: number;
  storageNote?: string;
}

const NODE_COLORS: Record<DomainGraphNodeType, { label: string; color: string; r: number }> = {
  paper: { label: 'Papers', color: '#FF7518', r: 12 },
  domain: { label: 'Domains', color: '#FFAA33', r: 14 },
  author: { label: 'Authors', color: '#34D399', r: 8 },
  concept: { label: 'Concepts', color: '#22D3EE', r: 9 },
  methodology: { label: 'Methods', color: '#C084FC', r: 8 },
  dataset: { label: 'Datasets', color: '#F472B6', r: 8 },
  algorithm: { label: 'Algorithms', color: '#60A5FA', r: 8 },
  finding: { label: 'Findings', color: '#FBBF24', r: 7 },
};

const BAR_COLORS = ['#FF7518', '#FFAA33', '#22D3EE', '#34D399', '#A78BFA', '#60A5FA', '#F472B6', '#FBBF24'];

export function MultidisciplinaryPage() {
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<UniversalTab>('explorer');
  const [selectedDocId, setSelectedDocId] = useState<number | null>(null);
  const [filterDiscipline, setFilterDiscipline] = useState<string>('all');

  // Drawer
  const [viewerDocId, setViewerDocId] = useState<number | null>(null);
  const [viewerPage, setViewerPage] = useState<number>(1);
  const [viewerHighlight, setViewerHighlight] = useState<string | undefined>(undefined);

  // Classification editing state
  const [classifying, setClassifying] = useState(false);
  const [editPrimary, setEditPrimary] = useState<DisciplineId>('interdisciplinary');
  const [editSecondary, setEditSecondary] = useState<DisciplineId[]>([]);
  const [editSubfield, setEditSubfield] = useState('');
  const [editReason, setEditReason] = useState('');
  const [savingCorrection, setSavingCorrection] = useState(false);

  // Domain analysis & parsing state
  const [analyzing, setAnalyzing] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [parsedArtifacts, setParsedArtifacts] = useState<ParsedDomainArtifacts | null>(null);

  // Actionable error banner
  const [actionError, setActionError] = useState<ActionErrorState | null>(null);

  // Selected discipline workspace & assist state (selection NEVER triggers Gemini automatically)
  const [assistTopic, setAssistTopic] = useState('');
  const [assistingMode, setAssistingMode] = useState<'research_questions' | 'explain_concept' | null>(null);
  const [assistResult, setAssistResult] = useState<DisciplineAssistResult | null>(null);

  // Cross-domain state (supports both 2+ disciplines AND 2+ papers)
  const [crossMode, setCrossMode] = useState<'disciplines' | 'papers'>('disciplines');
  const [crossDisciplineIds, setCrossDisciplineIds] = useState<DisciplineId[]>(['data_science', 'medicine_healthcare']);
  const [crossIds, setCrossIds] = useState<number[]>([]);
  const [crossTitle, setCrossTitle] = useState('');
  const [crossQuestion, setCrossQuestion] = useState('');
  const [synthesizing, setSynthesizing] = useState(false);
  const [activeSynthesis, setActiveSynthesis] = useState<CrossDomainSynthesisResult | null>(null);

  // Domain-aware RAG search state
  const [ragQuery, setRagQuery] = useState('');
  const [ragDiscipline, setRagDiscipline] = useState<string>('all');
  const [ragSubfield, setRagSubfield] = useState('');
  const [ragIncludeCross, setRagIncludeCross] = useState(true);
  const [searching, setSearching] = useState(false);
  const [ragResult, setRagResult] = useState<DomainRetrievalResponse | null>(null);

  // Graph filter
  const [graphTypes, setGraphTypes] = useState<Set<DomainGraphNodeType>>(
    () => new Set(Object.keys(NODE_COLORS) as DomainGraphNodeType[])
  );

  // Ontology & Templates state
  const [ontQuery, setOntQuery] = useState('');
  const [editingTemplate, setEditingTemplate] = useState<DomainTemplate | null>(null);
  const [tplFieldsText, setTplFieldsText] = useState('');
  const [savingTpl, setSavingTpl] = useState(false);

  const { data: taxonomy } = useQuery({
    queryKey: ['domains-taxonomy'],
    queryFn: async () =>
      (await apiClient.get<{ disciplines: TaxonomyDiscipline[]; ontologyStandards: OntologyStandardStatus[] }>('/domains/taxonomy')).data,
    staleTime: 15 * 60_000,
  });

  const { data: papersRes, isLoading: papersLoading, error: papersError } = useQuery({
    queryKey: ['domains-papers'],
    queryFn: async () => (await apiClient.get<{ papers: DomainPaperRow[] }>('/domains/papers')).data,
  });

  const papers = papersRes?.papers ?? [];
  const disciplines = taxonomy?.disciplines ?? [];
  const standards = taxonomy?.ontologyStandards ?? [];

  useEffect(() => {
    if (papers.length > 0 && selectedDocId === null) {
      setSelectedDocId(papers[0].id);
    }
  }, [papers, selectedDocId]);

  const { data: historyRes } = useQuery({
    queryKey: ['domains-history', selectedDocId],
    enabled: selectedDocId !== null,
    queryFn: async () =>
      (await apiClient.get<{ classification: DomainClassification | null; history: ClassificationHistoryEntry[] }>(
        `/domains/papers/${selectedDocId}/classification-history`
      )).data,
  });

  const { data: analysisRes, isLoading: analysisLoading } = useQuery({
    queryKey: ['domains-analysis', selectedDocId],
    enabled: selectedDocId !== null,
    queryFn: async () =>
      (await apiClient.get<{ analysis: DomainAnalysisResult | null }>(`/domains/papers/${selectedDocId}/analysis`)).data,
  });

  const { data: crossRes } = useQuery({
    queryKey: ['domains-cross'],
    queryFn: async () => (await apiClient.get<{ syntheses: CrossDomainSynthesisResult[] }>('/domains/cross-domain')).data,
  });

  const { data: graphRes } = useQuery({
    queryKey: ['domains-graph'],
    enabled: activeTab === 'graph',
    queryFn: async () => (await apiClient.get<DomainKnowledgeGraphResponse>('/domains/graph')).data,
  });

  const { data: trendsRes } = useQuery({
    queryKey: ['domains-trends'],
    enabled: activeTab === 'graph' || activeTab === 'explorer',
    queryFn: async () => (await apiClient.get<TrendsResponse>('/domains/trends')).data,
  });

  const { data: ontRes } = useQuery({
    queryKey: ['domains-ontology', ontQuery],
    enabled: activeTab === 'ontology',
    queryFn: async () =>
      (await apiClient.get<{ terms: OntologyTermEntry[]; standards: OntologyStandardStatus[] }>(
        `/domains/ontology/search?q=${encodeURIComponent(ontQuery)}`
      )).data,
  });

  const { data: templatesRes } = useQuery({
    queryKey: ['domains-templates'],
    enabled: activeTab === 'ontology',
    queryFn: async () => (await apiClient.get<{ templates: DomainTemplate[] }>('/domains/templates')).data,
  });

  const selectedDisciplineId = filterDiscipline !== 'all' ? (filterDiscipline as DisciplineId) : null;

  const {
    data: workspaceRes,
    isLoading: workspaceLoading,
    error: workspaceError,
    refetch: refetchWorkspace,
  } = useQuery({
    queryKey: ['domains-workspace', selectedDisciplineId],
    enabled: selectedDisciplineId !== null,
    queryFn: async () =>
      (await apiClient.get<DisciplineWorkspaceResponse>(`/domains/disciplines/${selectedDisciplineId}`)).data,
  });

  const selectedPaper = papers.find((p) => p.id === selectedDocId) ?? null;
  const activeClassification = historyRes?.classification ?? null;
  const history = historyRes?.history ?? [];
  const analysis = analysisRes?.analysis ?? null;
  const selectedDisciplineMeta =
    workspaceRes?.discipline ??
    (selectedDisciplineId ? disciplines.find((d) => d.id === selectedDisciplineId) ?? null : null);

  useEffect(() => {
    setAssistResult(null);
    setAssistTopic('');
    setActionError(null);
  }, [selectedDisciplineId]);

  useEffect(() => {
    if (selectedPaper) {
      setEditPrimary((selectedPaper.primaryDiscipline as DisciplineId) || 'interdisciplinary');
      setEditSecondary((selectedPaper.secondaryDisciplines ?? []) as DisciplineId[]);
      setEditSubfield(selectedPaper.subfield ?? '');
      setParsedArtifacts(null);
    }
  }, [selectedPaper?.id, selectedPaper?.primaryDiscipline]);

  const disciplineGroups = useMemo(() => {
    const groups = new Map<string, TaxonomyDiscipline[]>();
    for (const d of disciplines) {
      const list = groups.get(d.groupLabel) ?? [];
      list.push(d);
      groups.set(d.groupLabel, list);
    }
    return [...groups.entries()];
  }, [disciplines]);

  const filteredPapers = useMemo(() => {
    if (filterDiscipline === 'all') return papers;
    return papers.filter(
      (p) => p.primaryDiscipline === filterDiscipline || (p.secondaryDisciplines ?? []).includes(filterDiscipline)
    );
  }, [papers, filterDiscipline]);

  const handleClassify = async () => {
    if (!selectedDocId) return;
    setClassifying(true);
    try {
      await apiClient.post(`/domains/papers/${selectedDocId}/classify`, { useAiRefinement: true });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['domains-papers'] }),
        queryClient.invalidateQueries({ queryKey: ['domains-history', selectedDocId] }),
        queryClient.invalidateQueries({ queryKey: ['domains-trends'] }),
      ]);
      toast.success('Paper classified with multi-label domain scores.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Classification failed.');
    } finally {
      setClassifying(false);
    }
  };

  const handleSaveCorrection = async () => {
    if (!selectedDocId) return;
    setSavingCorrection(true);
    try {
      await apiClient.put(`/domains/papers/${selectedDocId}/classification`, {
        primaryDomain: editPrimary,
        secondaryDomains: editSecondary,
        subdisciplines: editSubfield.split(',').map((s) => s.trim()).filter(Boolean),
        reason: editReason.trim() || 'Manual domain correction',
      });
      setEditReason('');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['domains-papers'] }),
        queryClient.invalidateQueries({ queryKey: ['domains-history', selectedDocId] }),
        queryClient.invalidateQueries({ queryKey: ['domains-trends'] }),
        queryClient.invalidateQueries({ queryKey: ['domains-graph'] }),
      ]);
      toast.success('Domain classification updated and recorded in history.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save classification correction.');
    } finally {
      setSavingCorrection(false);
    }
  };

  const recordActionError = (err: unknown, fallback: string, onRetry?: () => void) => {
    const apiErr = err as ApiClientError;
    const message = err instanceof Error ? err.message : fallback;
    const retryable = Boolean(apiErr?.retryable) && !message.toLowerCase().includes('quota reached');
    setActionError({
      message,
      retryable,
      requestId: apiErr?.requestId,
      onRetry: retryable ? onRetry : undefined,
    });
    toast.error(message);
  };

  const handleRunAnalysis = async (force = false, disciplineOverride?: DisciplineId) => {
    if (!selectedDocId) {
      toast.error('Upload or select a research paper first.');
      return;
    }
    setActionError(null);
    setAnalyzing(true);
    try {
      const { data } = await apiClient.post<{ analysis: DomainAnalysisResult; cached: boolean }>(
        `/domains/papers/${selectedDocId}/analyze`,
        { force, ...(disciplineOverride ? { disciplineId: disciplineOverride } : {}) }
      );
      queryClient.setQueryData(['domains-analysis', selectedDocId], { analysis: data.analysis });
      await queryClient.invalidateQueries({ queryKey: ['domains-papers'] });
      if (disciplineOverride) setActiveTab('analysis');
      toast.success(data.cached ? 'Loaded cached domain analysis.' : `Completed ${data.analysis.domainName} analysis.`);
    } catch (err) {
      recordActionError(err, 'Domain analysis failed.', () => void handleRunAnalysis(force, disciplineOverride));
    } finally {
      setAnalyzing(false);
    }
  };

  const handleDisciplineAssist = async (mode: 'research_questions' | 'explain_concept') => {
    if (!selectedDisciplineId) return;
    setActionError(null);
    setAssistingMode(mode);
    try {
      const { data } = await apiClient.post<{ result: DisciplineAssistResult }>(
        `/domains/disciplines/${selectedDisciplineId}/assist`,
        {
          mode,
          topic: assistTopic.trim() || undefined,
          documentIds: selectedDocId ? [selectedDocId] : undefined,
        }
      );
      setAssistResult(data.result);
      toast.success(mode === 'research_questions' ? 'Generated domain research questions.' : 'Generated technical explanation.');
    } catch (err) {
      recordActionError(err, 'Discipline assistant request failed.', () => void handleDisciplineAssist(mode));
    } finally {
      setAssistingMode(null);
    }
  };

  const handleParse = async () => {
    if (!selectedDocId) return;
    setActionError(null);
    setParsing(true);
    try {
      const { data } = await apiClient.post<{ artifacts: ParsedDomainArtifacts }>(`/domains/papers/${selectedDocId}/parse`, {});
      setParsedArtifacts(data.artifacts);
      toast.success('Domain-aware document parsing completed.');
    } catch (err) {
      recordActionError(err, 'Parsing failed.', () => void handleParse());
    } finally {
      setParsing(false);
    }
  };

  const handleCrossSynthesize = async () => {
    setActionError(null);
    if (crossMode === 'papers' && crossIds.length < 2) {
      toast.error('Select at least 2 papers.');
      return;
    }
    if (crossMode === 'disciplines' && crossDisciplineIds.length < 2) {
      toast.error('Select at least 2 disciplines.');
      return;
    }
    setSynthesizing(true);
    try {
      const payload =
        crossMode === 'disciplines'
          ? {
              disciplineIds: crossDisciplineIds,
              title: crossTitle.trim() || undefined,
              focusQuestion: crossQuestion.trim() || undefined,
            }
          : {
              documentIds: crossIds,
              title: crossTitle.trim() || undefined,
              focusQuestion: crossQuestion.trim() || undefined,
            };
      const { data } = await apiClient.post<{ synthesis: CrossDomainSynthesisResult }>('/domains/cross-domain/analyze', payload);
      setActiveSynthesis(data.synthesis);
      await queryClient.invalidateQueries({ queryKey: ['domains-cross'] });
      toast.success('Cross-disciplinary synthesis completed.');
    } catch (err) {
      recordActionError(err, 'Cross-domain synthesis failed.', () => void handleCrossSynthesize());
    } finally {
      setSynthesizing(false);
    }
  };

  const handleRetrieve = async (overrideDiscipline?: string, overrideQuery?: string) => {
    const q = (overrideQuery ?? ragQuery).trim();
    if (q.length < 2) {
      toast.error('Enter at least 2 characters to search.');
      return;
    }
    setActionError(null);
    setSearching(true);
    try {
      const { data } = await apiClient.post<DomainRetrievalResponse>('/domains/retrieve', {
        query: q,
        discipline: overrideDiscipline ?? ragDiscipline,
        subfield: ragSubfield.trim() || undefined,
        includeCrossDomain: ragIncludeCross,
        topK: 8,
      });
      setRagResult(data);
    } catch (err) {
      recordActionError(err, 'Domain-aware retrieval failed.', () => void handleRetrieve(overrideDiscipline, overrideQuery));
    } finally {
      setSearching(false);
    }
  };

  const handleSaveTemplate = async () => {
    if (!editingTemplate) return;
    const fields = tplFieldsText.split('\n').map((s) => s.trim()).filter((s) => s.length >= 2);
    if (fields.length < 2) {
      toast.error('Provide at least 2 extraction fields (one per line).');
      return;
    }
    setSavingTpl(true);
    try {
      await apiClient.put(`/domains/templates/${editingTemplate.familyId}`, {
        ...editingTemplate,
        extractionFields: fields,
      });
      setEditingTemplate(null);
      await queryClient.invalidateQueries({ queryKey: ['domains-templates'] });
      toast.success('Domain analysis template updated.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update template.');
    } finally {
      setSavingTpl(false);
    }
  };

  // Concentric SVG layout for the extended Domain Knowledge Graph
  const graphLayout = useMemo(() => {
    if (!graphRes) return { nodes: [], edges: [] };
    const W = 920;
    const H = 560;
    const cx = W / 2;
    const cy = H / 2;
    const visible = graphRes.nodes.filter((n) => graphTypes.has(n.type));
    const visIds = new Set(visible.map((n) => n.id));
    const edges = graphRes.edges.filter((e) => visIds.has(e.source) && visIds.has(e.target));
    const pos = new Map<string, { x: number; y: number }>();

    const rings: Record<DomainGraphNodeType, number> = {
      domain: 85,
      paper: 155,
      concept: 215,
      methodology: 245,
      algorithm: 255,
      dataset: 265,
      finding: 270,
      author: 235,
    };

    const grouped = new Map<DomainGraphNodeType, typeof visible>();
    for (const n of visible) {
      const arr = grouped.get(n.type) ?? [];
      arr.push(n);
      grouped.set(n.type, arr);
    }
    for (const [type, list] of grouped.entries()) {
      const r = list.length === 1 && type === 'domain' ? 0 : rings[type];
      list.forEach((node, idx) => {
        const angle = (idx / Math.max(1, list.length)) * Math.PI * 2 - Math.PI / 2;
        pos.set(node.id, { x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r });
      });
    }

    return {
      nodes: visible.map((n) => ({ ...n, ...(pos.get(n.id) ?? { x: cx, y: cy }) })),
      edges: edges.map((e) => ({ ...e, p1: pos.get(e.source), p2: pos.get(e.target) })).filter((e) => e.p1 && e.p2),
    };
  }, [graphRes, graphTypes]);

  const tabItems: Array<{ value: UniversalTab; label: string }> = [
    { value: 'explorer', label: 'Domain Explorer' },
    { value: 'analysis', label: 'Domain Analysis & Parse' },
    { value: 'cross_domain', label: 'Cross-Disciplinary' },
    { value: 'search', label: 'Domain-Aware RAG' },
    { value: 'graph', label: 'Knowledge Graph & Trends' },
    { value: 'ontology', label: 'Ontology & Templates' },
  ];

  const openPage = (docId: number, page: number | null, quote?: string) => {
    setViewerDocId(docId);
    setViewerPage(page || 1);
    setViewerHighlight(quote);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Universal Multidisciplinary Intelligence"
        description="Hierarchical 31-discipline classification, domain-specific analysis, verified ontology bridging, domain-aware RAG v2, and cross-disciplinary synthesis."
      />

      {/* Quick Paper Bar */}
      <Panel className="p-4 flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="flex-1 max-w-xl space-y-1.5">
          <label htmlFor="uni-paper-select" className="text-xs font-medium text-fg-secondary">
            Active Research Paper
          </label>
          <Select
            id="uni-paper-select"
            value={selectedDocId ?? ''}
            onChange={(e) => setSelectedDocId(e.target.value ? Number(e.target.value) : null)}
            disabled={papersLoading || papers.length === 0}
          >
            {papers.length === 0 && <option value="">No uploaded papers</option>}
            {papers.map((p) => (
              <option key={p.id} value={p.id}>
                [{disciplines.find((d) => d.id === p.primaryDiscipline)?.name ?? p.primaryDiscipline}] {p.title}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={() => void handleClassify()} loading={classifying} disabled={!selectedDocId}>
            <Compass className="w-4 h-4" />
            Auto-Classify Domain
          </Button>
          <Button variant="primary" onClick={() => void handleRunAnalysis(false)} loading={analyzing} disabled={!selectedDocId}>
            <Sparkles className="w-4 h-4" />
            Run Domain Analysis
          </Button>
        </div>
      </Panel>

      {papersError && (
        <ErrorBanner
          message={papersError instanceof Error ? papersError.message : 'Failed to load multidisciplinary papers.'}
        />
      )}

      {actionError && (
        <div className="p-3.5 rounded-xl border border-danger/40 bg-danger/10 text-xs text-fg flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-0.5 flex-1 min-w-[200px]">
            <div className="font-semibold text-danger">Action could not be completed</div>
            <p className="text-fg-secondary">{actionError.message}</p>
            {actionError.requestId && (
              <div className="text-[10px] font-mono text-fg-muted">Request ID: {actionError.requestId}</div>
            )}
          </div>
          <div className="flex items-center gap-2">
            {actionError.retryable && actionError.onRetry && (
              <Button size="sm" variant="secondary" onClick={actionError.onRetry}>
                Retry
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => setActionError(null)}>
              Dismiss
            </Button>
          </div>
        </div>
      )}

      <Tabs items={tabItems} value={activeTab} onChange={setActiveTab} />

      {papersLoading ? (
        <SkeletonRows rows={6} />
      ) : activeTab === 'explorer' ? (
        /* ======================== 1. DOMAIN EXPLORER ======================== */
        <div className="space-y-6">
          {/* Summary strip */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Panel className="p-4">
              <div className="text-[11px] text-fg-muted">Supported Disciplines</div>
              <div className="text-2xl font-semibold text-fg tabular-nums">{disciplines.length || 31}</div>
            </Panel>
            <Panel className="p-4">
              <div className="text-[11px] text-fg-muted">Library Papers</div>
              <div className="text-2xl font-semibold text-fg tabular-nums">{papers.length}</div>
            </Panel>
            <Panel className="p-4">
              <div className="text-[11px] text-fg-muted">Active Disciplines</div>
              <div className="text-2xl font-semibold text-fg tabular-nums">{trendsRes?.activeDisciplinesCount ?? 0}</div>
            </Panel>
            <Panel className="p-4">
              <div className="text-[11px] text-fg-muted">Multidisciplinary Papers</div>
              <div className="text-2xl font-semibold text-primary-text tabular-nums">{trendsRes?.multiDisciplinaryCount ?? 0}</div>
            </Panel>
          </div>

          {/* Classification Editor & History */}
          {selectedPaper && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <Panel className="p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-fg">Classification & User Correction</h2>
                  {activeClassification && (
                    <span className="text-xs font-mono text-primary-text">
                      {Math.round(activeClassification.confidence * 100)}% conf · {activeClassification.source.replace(/_/g, ' ')}
                    </span>
                  )}
                </div>

                {activeClassification?.uncertaintyNote && (
                  <div className="p-2.5 rounded border border-warning/30 bg-warning-subtle text-xs text-warning flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{activeClassification.uncertaintyNote}</span>
                  </div>
                )}

                <div className="space-y-3 text-xs">
                  <div>
                    <label className="text-fg-secondary block mb-1">Primary Discipline</label>
                    <Select value={editPrimary} onChange={(e) => setEditPrimary(e.target.value as DisciplineId)}>
                      {disciplines.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.groupLabel} — {d.name}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div>
                    <label className="text-fg-secondary block mb-1">Secondary Disciplines (multi-label, optional)</label>
                    <div className="max-h-32 overflow-y-auto border border-border rounded-lg p-2 bg-surface-muted grid grid-cols-1 sm:grid-cols-2 gap-1">
                      {disciplines.filter((d) => d.id !== editPrimary).map((d) => {
                        const checked = editSecondary.includes(d.id);
                        return (
                          <label key={d.id} className="flex items-center gap-1.5 text-[11px] text-fg-secondary cursor-pointer">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setEditSecondary((prev) =>
                                  checked ? prev.filter((x) => x !== d.id) : prev.length < 4 ? [...prev, d.id] : prev
                                )
                              }
                            />
                            <span className="truncate">{d.name}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                  <div>
                    <label className="text-fg-secondary block mb-1">Subdisciplines (comma-separated)</label>
                    <Input value={editSubfield} onChange={(e) => setEditSubfield(e.target.value)} placeholder="e.g., Oncology, Clinical Trials" />
                  </div>
                  <div>
                    <label className="text-fg-secondary block mb-1">Correction Reason</label>
                    <Input value={editReason} onChange={(e) => setEditReason(e.target.value)} placeholder="Optional audit note" />
                  </div>
                  <Button onClick={() => void handleSaveCorrection()} loading={savingCorrection} size="sm">
                    Save Classification Correction
                  </Button>
                </div>
              </Panel>

              <Panel className="p-5 space-y-3">
                <h2 className="text-sm font-semibold text-fg flex items-center gap-2">
                  <History className="w-4 h-4 text-primary-text" />
                  Classification Audit History
                </h2>
                {history.length === 0 ? (
                  <p className="text-xs text-fg-muted">No classification events recorded for this paper yet. Click Auto-Classify or save a correction.</p>
                ) : (
                  <div className="space-y-2 max-h-72 overflow-y-auto">
                    {history.map((h) => (
                      <div key={h.id} className="p-3 rounded-lg border border-border bg-surface-muted text-xs space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-fg">
                            {h.previousPrimaryDomain ? `${h.previousPrimaryDomain} → ` : ''}
                            {h.newPrimaryDomain}
                          </span>
                          <span className="text-[10px] uppercase text-primary-text font-semibold">{h.changedBy}</span>
                        </div>
                        <div className="text-fg-secondary">{h.reason}</div>
                        <div className="text-[11px] text-fg-muted">{formatDate(h.createdAt)}</div>
                      </div>
                    ))}
                  </div>
                )}
              </Panel>
            </div>
          )}

          {/* 31-Discipline Hierarchical Explorer */}
          <Panel className="p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-fg flex items-center gap-2">
                  <Layers className="w-4 h-4 text-primary-text" />
                  31 Supported Scientific Disciplines
                </h2>
                <p className="text-[11px] text-fg-muted mt-0.5">
                  Click any discipline to inspect its methodology, terminology, ontology mappings, matching papers, and intelligence operations.
                </p>
              </div>
              {filterDiscipline !== 'all' && (
                <Button size="sm" variant="ghost" onClick={() => setFilterDiscipline('all')}>
                  Clear Selection
                </Button>
              )}
            </div>
            <div className="space-y-4">
              {disciplineGroups.map(([group, list]) => (
                <div key={group} className="space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-fg-muted">{group}</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                    {list.map((d) => {
                      const active = filterDiscipline === d.id;
                      const paperCount = papers.filter(
                        (p) => p.primaryDiscipline === d.id || (p.secondaryDisciplines ?? []).includes(d.id)
                      ).length;
                      return (
                        <button
                          key={d.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setFilterDiscipline(active ? 'all' : d.id)}
                          className={`text-left p-2.5 rounded-lg border transition-colors cursor-pointer ${
                            active
                              ? 'bg-primary-subtle border-primary text-fg ring-1 ring-primary/40'
                              : 'bg-surface-muted border-border hover:border-border-strong text-fg-secondary'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-medium truncate text-fg">{d.name}</span>
                            {paperCount > 0 && <span className="text-[11px] font-mono text-primary-text">{paperCount}</span>}
                          </div>
                          <div className="text-[10px] text-fg-muted truncate mt-0.5">{d.subdisciplines.slice(0, 2).join(' · ')}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </Panel>

          {/* Selected Discipline Intelligence Workspace */}
          {selectedDisciplineId && selectedDisciplineMeta && (
            <Panel className="p-5 space-y-5 border-primary/40">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
                <div className="space-y-1 max-w-3xl">
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="font-mono uppercase text-primary-text font-semibold">{selectedDisciplineMeta.groupLabel}</span>
                    <span className="text-fg-muted">· ID: {selectedDisciplineMeta.id}</span>
                    {selectedDisciplineMeta.isHealthSensitive && (
                      <span className="text-warning font-semibold uppercase">Health-Sensitive</span>
                    )}
                  </div>
                  <h3 className="text-lg font-semibold text-fg">{selectedDisciplineMeta.name}</h3>
                  <p className="text-xs text-fg-secondary leading-relaxed">{selectedDisciplineMeta.description}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="primary"
                    loading={analyzing}
                    disabled={!selectedDocId}
                    onClick={() => void handleRunAnalysis(true, selectedDisciplineId)}
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    Analyze Paper as {selectedDisciplineMeta.name.split(' ')[0]}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setRagDiscipline(selectedDisciplineId);
                      const initialQ = selectedDisciplineMeta.terminology?.[0] ?? selectedDisciplineMeta.name;
                      setRagQuery(initialQ);
                      setActiveTab('search');
                    }}
                  >
                    <Search className="w-3.5 h-3.5" />
                    Search RAG v2
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setCrossMode('disciplines');
                      setCrossDisciplineIds((prev) =>
                        prev.includes(selectedDisciplineId) ? prev : prev.length < 6 ? [...prev, selectedDisciplineId] : [...prev.slice(0, 5), selectedDisciplineId]
                      );
                      setActiveTab('cross_domain');
                    }}
                  >
                    <GitBranch className="w-3.5 h-3.5" />
                    Add to Cross-Domain
                  </Button>
                </div>
              </div>

              {selectedDisciplineMeta.safetyNotice && (
                <div className="p-3 rounded-lg border border-warning/40 bg-warning-subtle text-xs text-warning flex items-start gap-2">
                  <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{selectedDisciplineMeta.safetyNotice}</span>
                </div>
              )}

              {workspaceError && (
                <div className="p-3 rounded-lg border border-danger/40 bg-danger/10 text-xs text-fg flex items-center justify-between gap-2">
                  <span>{workspaceError instanceof Error ? workspaceError.message : 'Could not load discipline workspace details.'}</span>
                  <Button size="sm" variant="secondary" onClick={() => void refetchWorkspace()}>
                    Retry
                  </Button>
                </div>
              )}

              {/* Discipline Metadata Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                <div className="p-3.5 rounded-lg bg-surface-muted border border-border space-y-1.5">
                  <div className="font-semibold text-fg">Domain-Specific Analysis Instructions</div>
                  <p className="text-fg-secondary leading-relaxed">{selectedDisciplineMeta.analysisInstructions}</p>
                </div>
                <div className="p-3.5 rounded-lg bg-surface-muted border border-border space-y-1.5">
                  <div className="font-semibold text-fg">Key Research Terminology</div>
                  <div className="flex flex-wrap gap-1.5">
                    {(selectedDisciplineMeta.terminology ?? []).map((t) => (
                      <span key={t} className="px-2 py-0.5 rounded bg-surface border border-border font-mono text-[11px] text-fg-secondary">
                        {t}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="p-3.5 rounded-lg bg-surface-muted border border-border space-y-1.5">
                  <div className="font-semibold text-fg">Relevant Methodologies</div>
                  <ul className="list-disc pl-4 space-y-0.5 text-fg-secondary">
                    {(selectedDisciplineMeta.methodologies ?? []).map((m) => (
                      <li key={m}>{m}</li>
                    ))}
                  </ul>
                </div>
                <div className="p-3.5 rounded-lg bg-surface-muted border border-border space-y-1.5">
                  <div className="font-semibold text-fg">Evaluation Criteria</div>
                  <ul className="list-disc pl-4 space-y-0.5 text-fg-secondary">
                    {(selectedDisciplineMeta.evaluationCriteria ?? []).map((c) => (
                      <li key={c}>{c}</li>
                    ))}
                  </ul>
                </div>
              </div>

              {/* Related Interdisciplinary Concepts & Verified Ontology Terms */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                <div className="p-3.5 rounded-lg bg-surface-muted border border-border space-y-2">
                  <div className="font-semibold text-fg">Related Interdisciplinary Concepts</div>
                  <div className="flex flex-wrap gap-1.5">
                    {(selectedDisciplineMeta.relatedConcepts ?? []).map((c) => (
                      <span key={c} className="px-2 py-0.5 rounded bg-primary-subtle border border-primary/30 text-[11px] text-primary-text">
                        {c}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="p-3.5 rounded-lg bg-surface-muted border border-border space-y-2">
                  <div className="font-semibold text-fg">
                    Verified Ontology Mappings ({workspaceRes?.ontologyTerms.length ?? 0})
                  </div>
                  {workspaceLoading ? (
                    <div className="text-fg-muted">Loading ontology mappings…</div>
                  ) : (workspaceRes?.ontologyTerms ?? []).length === 0 ? (
                    <div className="text-fg-muted">Uses NAROKA MIND general controlled vocabulary; no specialized ontology bridge registered yet for this discipline.</div>
                  ) : (
                    <div className="space-y-1.5 max-h-36 overflow-y-auto">
                      {workspaceRes!.ontologyTerms.map((t) => (
                        <div key={t.term} className="text-[11px] text-fg-secondary">
                          <span className="font-semibold text-fg capitalize">{t.term}</span> ({t.standardName.split(' ')[0]})
                          {t.crossDomainLinks.length > 0 && (
                            <span className="text-primary-text">
                              {' '}⇄ {t.crossDomainLinks.map((l) => `${l.domain.replace(/_/g, ' ')}: ${l.equivalentTerm}`).join('; ')}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Matching Papers from User's PostgreSQL Library */}
              <div className="space-y-2 pt-2 border-t border-border">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-fg">
                    Matching Papers in Your Research Library ({workspaceRes?.matchingPapers.length ?? filteredPapers.length})
                  </span>
                  <span className="text-[11px] text-fg-muted">
                    {workspaceRes?.storageNote ?? 'Indexed PostgreSQL/pgvector papers only.'}
                  </span>
                </div>
                {workspaceLoading ? (
                  <SkeletonRows rows={2} />
                ) : (workspaceRes?.matchingPapers ?? filteredPapers).length === 0 ? (
                  <div className="p-3 rounded-lg bg-surface-muted border border-border text-xs text-fg-secondary">
                    No indexed papers in your PostgreSQL library currently match <strong>{selectedDisciplineMeta.name}</strong>. You can still generate domain research questions, explain concepts, or run a cross-disciplinary methodology synthesis below.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    {(workspaceRes?.matchingPapers ?? filteredPapers).map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setSelectedDocId(p.id)}
                        className={`text-left p-3 rounded-lg border text-xs cursor-pointer ${
                          selectedDocId === p.id ? 'bg-primary-subtle border-primary/50 text-fg' : 'bg-surface-muted border-border text-fg-secondary hover:border-border-strong'
                        }`}
                      >
                        <div className="font-medium text-fg line-clamp-1">{p.title}</div>
                        <div className="text-[10px] text-fg-muted mt-0.5 flex flex-wrap gap-2">
                          <span className="text-primary-text uppercase">{p.primaryDiscipline.replace(/_/g, ' ')}</span>
                          <span>{p.pageCount} pages</span>
                          {p.hasDomainAnalysis && <span className="text-success">Analyzed</span>}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Working Domain Intelligence Operations (Gemini invoked ONLY on click!) */}
              <div className="p-4 rounded-lg bg-surface-muted border border-border space-y-3">
                <div className="text-xs font-semibold text-fg">
                  On-Demand {selectedDisciplineMeta.name} Intelligence
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <Input
                    value={assistTopic}
                    onChange={(e) => setAssistTopic(e.target.value)}
                    placeholder={`Enter a technical concept or topic (e.g., ${selectedDisciplineMeta.terminology?.[0] ?? selectedDisciplineMeta.name})`}
                  />
                  <Button
                    size="sm"
                    variant="primary"
                    loading={assistingMode === 'research_questions'}
                    disabled={assistingMode !== null}
                    onClick={() => void handleDisciplineAssist('research_questions')}
                  >
                    Generate Research Questions
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={assistingMode === 'explain_concept'}
                    disabled={assistingMode !== null}
                    onClick={() => void handleDisciplineAssist('explain_concept')}
                  >
                    Explain Concept
                  </Button>
                </div>

                {assistResult && (
                  <div className="pt-3 border-t border-border space-y-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-fg">
                        {assistResult.mode === 'research_questions' ? 'Research Questions' : 'Technical Explanation'}: {assistResult.topic}
                      </span>
                      <span className="text-[10px] font-mono uppercase text-fg-muted">
                        RAG Status: {assistResult.retrievalStatus.replace(/_/g, ' ')}
                      </span>
                    </div>
                    <p className="text-fg-secondary leading-relaxed">{assistResult.summary}</p>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                      {assistResult.items.map((item, idx) => (
                        <div key={idx} className="p-3 rounded-lg bg-surface border border-border space-y-1.5">
                          <div className="flex items-start justify-between gap-2">
                            <span className="font-semibold text-fg">{item.title}</span>
                            <span
                              className={`text-[10px] uppercase font-semibold whitespace-nowrap ${
                                item.evidenceBasis === 'paper_evidence' ? 'text-success' : 'text-fg-muted'
                              }`}
                            >
                              {item.evidenceBasis.replace(/_/g, ' ')}
                            </span>
                          </div>
                          <p className="text-fg-secondary leading-relaxed">{item.detail}</p>
                          {item.documentId && item.pageNumber && (
                            <button
                              type="button"
                              onClick={() => openPage(item.documentId!, item.pageNumber!)}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-border bg-surface-muted text-[11px] font-mono text-primary-text cursor-pointer hover:border-primary/50"
                            >
                              <BookOpen className="w-3 h-3" />
                              Doc {item.documentId} · p.{item.pageNumber}
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                    {assistResult.evidenceCitations.length > 0 && (
                      <div className="pt-2 border-t border-border space-y-1.5">
                        <div className="text-[11px] font-semibold text-fg">Supporting Library Excerpts</div>
                        {assistResult.evidenceCitations.map((ev, i) => (
                          <div key={i} className="p-2 rounded bg-surface border border-border text-[11px] text-fg-secondary flex items-start justify-between gap-2">
                            <div>
                              <span className="font-medium text-fg">{ev.documentTitle}</span>: {ev.excerpt}
                            </div>
                            <button
                              type="button"
                              onClick={() => openPage(ev.documentId, ev.pageNumber, ev.excerpt)}
                              className="shrink-0 font-mono text-primary-text underline cursor-pointer"
                            >
                              p.{ev.pageNumber}
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </Panel>
          )}
        </div>
      ) : activeTab === 'analysis' ? (
        /* ======================== 2. DOMAIN ANALYSIS & PARSING ======================== */
        <div className="space-y-6">
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => void handleRunAnalysis(true)} loading={analyzing} disabled={!selectedDocId}>
              <RefreshCw className="w-4 h-4" />
              {analysis ? 'Re-run Domain Analysis' : 'Run Domain Analysis'}
            </Button>
            <Button variant="secondary" onClick={() => void handleParse()} loading={parsing} disabled={!selectedDocId}>
              <FileSearch className="w-4 h-4" />
              Run Domain-Aware Parser
            </Button>
          </div>

          {analysisLoading ? (
            <SkeletonRows rows={5} />
          ) : !analysis ? (
            <Panel className="p-8">
              <EmptyState
                icon={<FlaskConical className="w-6 h-6" />}
                title="No domain-specific analysis yet"
                description="Run template-guided extraction tailored to this paper's discipline (medical, pharmacy, biotech, engineering, physics, agriculture, psychology, economics, or social sciences)."
              />
            </Panel>
          ) : (
            <div className="space-y-4">
              {analysis.safetyNotice && (
                <div className="p-4 rounded-xl border border-warning/40 bg-warning-subtle text-xs text-warning flex items-start gap-2.5">
                  <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold">Scientific Safety & Educational Notice</div>
                    <p className="mt-0.5">{analysis.safetyNotice}</p>
                  </div>
                </div>
              )}

              <Panel className="p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-mono uppercase text-primary-text">{analysis.domainName}</div>
                    <h2 className="text-base font-semibold text-fg">{analysis.documentTitle}</h2>
                  </div>
                  <div className="text-xs text-fg-secondary">
                    Evidence Type:{' '}
                    <span className="font-mono font-medium text-fg uppercase">{analysis.evidenceStudyType.replace(/_/g, ' ')}</span>
                  </div>
                </div>
                <p className="text-sm text-fg-secondary leading-relaxed">{analysis.executiveSummary}</p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-border text-xs">
                  <div className="p-3 rounded bg-surface-muted border border-border">
                    <div className="font-semibold text-fg mb-1">Author-Reported Claims</div>
                    <p className="text-fg-secondary">{analysis.authorClaimsSummary || 'See individual extracted fields below.'}</p>
                  </div>
                  <div className="p-3 rounded bg-surface-muted border border-border">
                    <div className="font-semibold text-primary-text mb-1">AI Interpretation & Scope</div>
                    <p className="text-fg-secondary">{analysis.aiInterpretationNote}</p>
                  </div>
                </div>
              </Panel>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {analysis.fields.map((f) => (
                  <Panel key={f.fieldKey} className="p-4 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-xs font-semibold text-fg">{f.label}</span>
                      <span
                        className={`text-[10px] font-semibold uppercase ${
                          f.status === 'reported' ? 'text-success' : 'text-warning'
                        }`}
                      >
                        {f.status.replace(/_/g, ' ')}
                      </span>
                    </div>
                    <p className="text-xs text-fg-secondary">
                      {f.value ?? 'Insufficient evidence in retrieved paper sections.'}
                    </p>
                    {f.sourcePages.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {f.sourcePages.map((p) => (
                          <button
                            key={p}
                            type="button"
                            onClick={() => openPage(analysis.documentId, p, f.evidenceQuote)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-border bg-surface-muted hover:border-primary/50 text-[11px] font-mono text-fg-secondary cursor-pointer"
                          >
                            <BookOpen className="w-3 h-3" />
                            p.{p}
                          </button>
                        ))}
                      </div>
                    )}
                  </Panel>
                ))}
              </div>
            </div>
          )}

          {parsedArtifacts && (
            <Panel className="p-5 space-y-4">
              <h3 className="text-sm font-semibold text-fg">Domain-Aware Parsed Artifacts</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
                <div>
                  <div className="font-semibold text-fg mb-1.5">Ontology Terminology ({parsedArtifacts.terminology.length})</div>
                  <div className="space-y-1 max-h-40 overflow-y-auto">
                    {parsedArtifacts.terminology.length === 0 ? (
                      <span className="text-fg-muted">No curated ontology matches found.</span>
                    ) : (
                      parsedArtifacts.terminology.map((t) => (
                        <div key={t.term} className="text-fg-secondary">
                          <span className="text-fg font-medium">{t.term}</span> ({t.occurrences}× · p.{t.pageNumbers.slice(0, 4).join(',')})
                        </div>
                      ))
                    )}
                  </div>
                </div>
                <div>
                  <div className="font-semibold text-fg mb-1.5">Abbreviations ({parsedArtifacts.abbreviations.length})</div>
                  <div className="space-y-1 max-h-40 overflow-y-auto">
                    {parsedArtifacts.abbreviations.slice(0, 12).map((a) => (
                      <div key={a.abbr} className="text-fg-secondary">
                        <span className="font-mono text-primary-text">{a.abbr}</span> = {a.expansion} (p.{a.pageNumber})
                      </div>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="font-semibold text-fg mb-1.5">Scientific Notation & Units</div>
                  <div className="flex flex-wrap gap-1.5">
                    {parsedArtifacts.scientificNotation.slice(0, 16).map((n) => (
                      <span key={n} className="px-2 py-0.5 rounded bg-surface-muted border border-border font-mono text-[11px]">
                        {n}
                      </span>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="font-semibold text-fg mb-1.5">Tables ({parsedArtifacts.tablesDetected.length})</div>
                  <div className="space-y-1 max-h-32 overflow-y-auto text-fg-secondary">
                    {parsedArtifacts.tablesDetected.slice(0, 8).map((t, i) => (
                      <div key={i}>{t.label} (p.{t.pageNumber})</div>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="font-semibold text-fg mb-1.5">Figures ({parsedArtifacts.figuresDetected.length})</div>
                  <div className="space-y-1 max-h-32 overflow-y-auto text-fg-secondary">
                    {parsedArtifacts.figuresDetected.slice(0, 8).map((f, i) => (
                      <div key={i}>{f.label} (p.{f.pageNumber})</div>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="font-semibold text-fg mb-1.5">Equations ({parsedArtifacts.equations.length})</div>
                  <div className="space-y-1 max-h-32 overflow-y-auto font-mono text-[11px] text-fg-secondary">
                    {parsedArtifacts.equations.slice(0, 6).map((eqItem, i) => (
                      <div key={i} className="truncate">{eqItem.snippet} (p.{eqItem.pageNumber})</div>
                    ))}
                  </div>
                </div>
              </div>
            </Panel>
          )}
        </div>
      ) : activeTab === 'cross_domain' ? (
        /* ======================== 3. CROSS-DISCIPLINARY EXPLORER ======================== */
        <div className="space-y-6">
          <Panel className="p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-fg flex items-center gap-2">
                  <GitBranch className="w-4 h-4 text-primary-text" />
                  Cross-Disciplinary Synthesis
                </h2>
                <p className="text-xs text-fg-secondary">
                  Select 2–6 disciplines directly (e.g., Data Science + Medicine) or 2–6 uploaded papers to synthesize shared problems, methods, bridges, and research gaps.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant={crossMode === 'disciplines' ? 'primary' : 'secondary'}
                  onClick={() => setCrossMode('disciplines')}
                >
                  By Disciplines
                </Button>
                <Button
                  size="sm"
                  variant={crossMode === 'papers' ? 'primary' : 'secondary'}
                  onClick={() => setCrossMode('papers')}
                >
                  By Papers
                </Button>
                <Button
                  onClick={() => void handleCrossSynthesize()}
                  loading={synthesizing}
                  disabled={crossMode === 'disciplines' ? crossDisciplineIds.length < 2 : crossIds.length < 2}
                >
                  Synthesize ({crossMode === 'disciplines' ? crossDisciplineIds.length : crossIds.length})
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <Input
                value={crossTitle}
                onChange={(e) => setCrossTitle(e.target.value)}
                placeholder="Optional synthesis title (e.g., Data Science × Medicine)"
              />
              <Input
                value={crossQuestion}
                onChange={(e) => setCrossQuestion(e.target.value)}
                placeholder="Focus question (e.g., How are ML methods validated in medical research?)"
              />
            </div>

            {crossMode === 'disciplines' ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 max-h-64 overflow-y-auto pr-1">
                {disciplines.map((d) => {
                  const checked = crossDisciplineIds.includes(d.id);
                  return (
                    <button
                      key={d.id}
                      type="button"
                      aria-pressed={checked}
                      onClick={() =>
                        setCrossDisciplineIds((prev) =>
                          checked ? prev.filter((x) => x !== d.id) : prev.length < 6 ? [...prev, d.id] : prev
                        )
                      }
                      className={`text-left p-2.5 rounded-lg border text-xs cursor-pointer ${
                        checked ? 'bg-primary-subtle border-primary text-fg' : 'bg-surface-muted border-border text-fg-secondary hover:border-border-strong'
                      }`}
                    >
                      <div className="font-medium truncate text-fg">{d.name}</div>
                      <div className="text-[10px] text-fg-muted mt-0.5 truncate">{d.groupLabel}</div>
                    </button>
                  );
                })}
              </div>
            ) : papers.length < 2 ? (
              <div className="p-3 rounded-lg bg-surface-muted border border-border text-xs text-fg-secondary">
                Upload at least 2 indexed papers to synthesize by specific paper, or switch to <strong>By Disciplines</strong>.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
                {papers.map((p) => {
                  const checked = crossIds.includes(p.id);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() =>
                        setCrossIds((prev) =>
                          checked ? prev.filter((x) => x !== p.id) : prev.length < 6 ? [...prev, p.id] : prev
                        )
                      }
                      className={`text-left p-3 rounded-lg border text-xs cursor-pointer ${
                        checked ? 'bg-primary-subtle border-primary/50 text-fg' : 'bg-surface-muted border-border text-fg-secondary'
                      }`}
                    >
                      <div className="font-medium line-clamp-2">{p.title}</div>
                      <div className="text-[10px] text-primary-text mt-1 uppercase">{p.primaryDiscipline.replace(/_/g, ' ')}</div>
                    </button>
                  );
                })}
              </div>
            )}

            {(crossRes?.syntheses ?? []).length > 0 && (
              <div className="pt-3 border-t border-border flex flex-wrap gap-2">
                {crossRes!.syntheses.map((s) => (
                  <button
                    key={s.id ?? s.createdAt}
                    type="button"
                    onClick={() => setActiveSynthesis(s)}
                    className="px-3 py-1.5 rounded-lg border border-border bg-surface-muted text-xs text-fg-secondary hover:text-fg cursor-pointer"
                  >
                    {s.title}
                  </button>
                ))}
              </div>
            )}
          </Panel>

          {activeSynthesis && (
            <div className="space-y-4">
              <Panel className="p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-base font-semibold text-fg">{activeSynthesis.title}</h3>
                  {activeSynthesis.retrievalStatus && (
                    <span className="text-[10px] font-mono uppercase text-fg-muted">
                      Evidence: {activeSynthesis.retrievalStatus.replace(/_/g, ' ')}
                    </span>
                  )}
                </div>
                <p className="text-sm text-fg-secondary leading-relaxed">{activeSynthesis.executiveSynthesis}</p>
                {activeSynthesis.sharedResearchProblem && (
                  <div className="p-3 rounded-lg bg-surface-muted border border-border text-xs space-y-1">
                    <div className="font-semibold text-fg">Shared Research Problem</div>
                    <p className="text-fg-secondary">{activeSynthesis.sharedResearchProblem}</p>
                  </div>
                )}
                <div className="flex flex-wrap gap-2">
                  {activeSynthesis.domainsInvolved.map((d) => (
                    <span key={d.domainId} className="px-2.5 py-1 rounded bg-primary-subtle border border-primary/35 text-xs text-primary-text">
                      {d.domainName} ({d.paperCount})
                    </span>
                  ))}
                </div>
                <p className="text-[11px] text-fg-muted border-t border-border pt-2">{activeSynthesis.limitationsNote}</p>
              </Panel>

              {(activeSynthesis.disciplineContributions ?? []).length > 0 && (
                <Panel className="p-5 space-y-3">
                  <h4 className="text-sm font-semibold text-fg">Contribution From Each Discipline</h4>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                    {activeSynthesis.disciplineContributions!.map((c) => (
                      <div key={c.domainId} className="p-3 rounded bg-surface-muted border border-border space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-fg">{c.domainName}</span>
                          <span className={`text-[10px] uppercase font-semibold ${c.evidenceBasis === 'paper_evidence' ? 'text-success' : 'text-fg-muted'}`}>
                            {c.evidenceBasis.replace(/_/g, ' ')}
                          </span>
                        </div>
                        <p className="text-fg-secondary">{c.contribution}</p>
                      </div>
                    ))}
                  </div>
                </Panel>
              )}

              {(activeSynthesis.supportingEvidence ?? []).length > 0 && (
                <Panel className="p-5 space-y-2.5">
                  <h4 className="text-sm font-semibold text-fg">Supporting Evidence from Your Library</h4>
                  {activeSynthesis.supportingEvidence!.map((ev, i) => (
                    <div key={i} className="p-3 rounded bg-surface-muted border border-border text-xs flex items-start justify-between gap-3">
                      <div className="space-y-0.5">
                        <div className="font-medium text-fg">
                          {ev.documentTitle}{' '}
                          <span className="text-[10px] uppercase text-primary-text">({ev.discipline.replace(/_/g, ' ')})</span>
                        </div>
                        <p className="text-fg-secondary">{ev.excerpt}</p>
                      </div>
                      {ev.pageNumber && (
                        <button
                          type="button"
                          onClick={() => openPage(ev.documentId, ev.pageNumber, ev.excerpt)}
                          className="shrink-0 px-2 py-0.5 rounded border border-border bg-surface font-mono text-[11px] text-primary-text cursor-pointer"
                        >
                          p.{ev.pageNumber}
                        </button>
                      )}
                    </div>
                  ))}
                </Panel>
              )}

              {activeSynthesis.terminologyBridges.length > 0 && (
                <Panel className="p-5 space-y-3">
                  <h4 className="text-sm font-semibold text-fg">Ontology-Verified Terminology Bridges</h4>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                    {activeSynthesis.terminologyBridges.map((b, i) => (
                      <div key={i} className="p-3 rounded bg-surface-muted border border-border space-y-1">
                        <div className="font-semibold text-fg capitalize">{b.concept}</div>
                        <div className="text-fg-secondary">
                          {b.equivalents.map((eqItem) => `${eqItem.domain.replace(/_/g, ' ')}: "${eqItem.term}"`).join(' ⇄ ')}
                        </div>
                        <div className="text-[11px] text-fg-muted">{b.note}</div>
                      </div>
                    ))}
                  </div>
                </Panel>
              )}

              {activeSynthesis.researchOpportunities.length > 0 && (
                <Panel className="p-5 space-y-2.5">
                  <h4 className="text-sm font-semibold text-fg">Cross-Disciplinary Research Opportunities</h4>
                  {activeSynthesis.researchOpportunities.map((o, i) => (
                    <div key={i} className="p-3 rounded bg-surface-muted border border-border text-xs space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-fg">{o.opportunity}</span>
                        <span className="text-[10px] uppercase text-primary-text">{o.status.replace(/_/g, ' ')}</span>
                      </div>
                      <p className="text-fg-secondary">{o.rationale}</p>
                    </div>
                  ))}
                </Panel>
              )}

              {(activeSynthesis.unansweredQuestions ?? []).length > 0 && (
                <Panel className="p-5 space-y-2">
                  <h4 className="text-sm font-semibold text-fg">Unanswered Questions & Limitations</h4>
                  <ul className="list-disc pl-5 text-xs text-fg-secondary space-y-1">
                    {activeSynthesis.unansweredQuestions!.map((q, i) => (
                      <li key={i}>{q}</li>
                    ))}
                  </ul>
                </Panel>
              )}
            </div>
          )}
        </div>
      ) : activeTab === 'search' ? (
        /* ======================== 4. DOMAIN-AWARE RAG SEARCH ======================== */
        <div className="space-y-6">
          <Panel className="p-5 space-y-4">
            <h2 className="text-sm font-semibold text-fg flex items-center gap-2">
              <Search className="w-4 h-4 text-primary-text" />
              Domain-Aware RAG v2 Retrieval
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <div className="md:col-span-2">
                <Input
                  value={ragQuery}
                  onChange={(e) => setRagQuery(e.target.value)}
                  placeholder="Search across disciplines (e.g., sensitivity, RCT, crop yield, FEA)…"
                />
              </div>
              <Select value={ragDiscipline} onChange={(e) => setRagDiscipline(e.target.value)}>
                <option value="all">All 31 Disciplines</option>
                {disciplines.map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </Select>
              <Input
                value={ragSubfield}
                onChange={(e) => setRagSubfield(e.target.value)}
                placeholder="Subdiscipline (optional)"
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="flex items-center gap-2 text-xs text-fg-secondary cursor-pointer">
                <input
                  type="checkbox"
                  checked={ragIncludeCross}
                  onChange={(e) => setRagIncludeCross(e.target.checked)}
                />
                Include cross-disciplinary evidence fallback (recommended)
              </label>
              <Button onClick={() => void handleRetrieve()} loading={searching} disabled={ragQuery.trim().length < 2}>
                <Search className="w-4 h-4" />
                Retrieve Evidence
              </Button>
            </div>
          </Panel>

          {ragResult && (
            <div className="space-y-3">
              <div className="text-xs text-fg-secondary flex flex-wrap items-center gap-3">
                <span>Retrieved <strong className="text-fg">{ragResult.chunks.length}</strong> passages in {ragResult.retrievalMs}ms</span>
                {ragResult.retrievalStatus && (
                  <span className="font-mono uppercase text-[10px] text-primary-text">
                    Status: {ragResult.retrievalStatus.replace(/_/g, ' ')}
                  </span>
                )}
                {ragResult.crossDomainIncluded && (
                  <span>Cross-domain passages kept: <strong className="text-primary-text">{ragResult.crossDomainChunkCount}</strong></span>
                )}
                {ragResult.ontologyTermsAdded.length > 0 && (
                  <span>Expanded terms: <span className="font-mono text-fg">{ragResult.ontologyTermsAdded.join(', ')}</span></span>
                )}
              </div>
              {ragResult.chunks.length === 0 && (
                <Panel className="p-4 text-xs text-fg-secondary space-y-1">
                  <div className="font-semibold text-fg">
                    {ragResult.retrievalStatus === 'no_matching_documents'
                      ? 'No matching indexed documents found'
                      : 'Insufficient supporting evidence found'}
                  </div>
                  <p>{ragResult.storageNote ?? 'Try enabling cross-disciplinary fallback or uploading papers to Research Library.'}</p>
                </Panel>
              )}
              {ragResult.chunks.map((c) => (
                <Panel key={c.chunkId} className="p-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="font-medium text-fg">{c.title}</div>
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] uppercase text-primary-text">{c.discipline.replace(/_/g, ' ')}</span>
                      <button
                        type="button"
                        onClick={() => openPage(c.documentId, c.pageNumber, c.content)}
                        className="px-2 py-0.5 rounded border border-border bg-surface-muted font-mono text-[11px] cursor-pointer hover:border-primary/50"
                      >
                        p.{c.pageNumber}
                      </button>
                    </div>
                  </div>
                  <p className="text-xs text-fg-secondary leading-relaxed line-clamp-4">{c.content}</p>
                </Panel>
              ))}
            </div>
          )}
        </div>
      ) : activeTab === 'graph' ? (
        /* ======================== 5. DOMAIN KNOWLEDGE GRAPH & TRENDS ======================== */
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <Panel className="p-5">
              <h3 className="text-sm font-semibold text-fg mb-3 flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-primary-text" />
                Distribution by Discipline
              </h3>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={trendsRes?.distributionByDomain ?? []} margin={{ top: 6, right: 12, left: -16, bottom: 24 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" />
                    <XAxis dataKey="domain" tick={{ fill: '#A3A3A3', fontSize: 10 }} angle={-15} textAnchor="end" />
                    <YAxis allowDecimals={false} tick={{ fill: '#A3A3A3', fontSize: 10 }} />
                    <RechartsTooltip contentStyle={{ background: '#171717', border: '1px solid #493022', borderRadius: 8, fontSize: 12 }} />
                    <Bar dataKey="count" radius={[4, 4, 0, 0]}>
                      {(trendsRes?.distributionByDomain ?? []).map((entry, idx) => (
                        <Cell key={entry.domain} fill={BAR_COLORS[idx % BAR_COLORS.length]} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Panel>

            <Panel className="p-5">
              <h3 className="text-sm font-semibold text-fg mb-3">Publications Over Time</h3>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={trendsRes?.publicationsByYear ?? []} margin={{ top: 6, right: 12, left: -16, bottom: 8 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" />
                    <XAxis dataKey="year" tick={{ fill: '#A3A3A3', fontSize: 10 }} />
                    <YAxis allowDecimals={false} tick={{ fill: '#A3A3A3', fontSize: 10 }} />
                    <RechartsTooltip contentStyle={{ background: '#171717', border: '1px solid #493022', borderRadius: 8, fontSize: 12 }} />
                    <Bar dataKey="count" fill="#FFAA33" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Panel>
          </div>

          <Panel className="p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-sm font-semibold text-fg flex items-center gap-2">
                <Network className="w-4 h-4 text-primary-text" />
                Extended Domain Knowledge Graph
              </h3>
              <div className="text-xs text-fg-secondary">
                {graphRes?.paperCount ?? 0} papers · {graphRes?.domainCount ?? 0} domains ·{' '}
                <span className="text-primary-text">{graphRes?.crossDomainEdgeCount ?? 0} cross-domain links</span>
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(Object.entries(NODE_COLORS) as Array<[DomainGraphNodeType, (typeof NODE_COLORS)[DomainGraphNodeType]]>).map(
                ([type, meta]) => {
                  const active = graphTypes.has(type);
                  return (
                    <button
                      key={type}
                      type="button"
                      onClick={() =>
                        setGraphTypes((prev) => {
                          const next = new Set(prev);
                          if (next.has(type)) next.delete(type);
                          else next.add(type);
                          return next;
                        })
                      }
                      className={`px-2.5 py-1 rounded border text-[11px] flex items-center gap-1.5 cursor-pointer ${
                        active ? 'bg-surface-muted border-border-strong text-fg' : 'border-border text-fg-muted opacity-50'
                      }`}
                    >
                      <span className="w-2 h-2 rounded-full" style={{ background: meta.color }} />
                      {meta.label}
                    </button>
                  );
                }
              )}
            </div>
            <div className="rounded-lg border border-border bg-bg overflow-x-auto">
              <svg viewBox="0 0 920 560" className="w-full min-w-[680px] h-[440px]">
                {graphLayout.edges.map((e, i) => (
                  <line
                    key={i}
                    x1={e.p1!.x}
                    y1={e.p1!.y}
                    x2={e.p2!.x}
                    y2={e.p2!.y}
                    stroke={e.crossDomain ? '#FF7518' : 'rgba(255,255,255,0.14)'}
                    strokeWidth={e.crossDomain ? 1.8 : 1}
                    strokeDasharray={e.crossDomain ? '4 2' : undefined}
                  />
                ))}
                {graphLayout.nodes.map((n) => {
                  const meta = NODE_COLORS[n.type];
                  return (
                    <g key={n.id}>
                      <circle cx={n.x} cy={n.y} r={meta.r} fill={meta.color} fillOpacity={0.9} />
                      <text x={n.x} y={n.y + meta.r + 11} textAnchor="middle" fill="#D4D4D4" fontSize="9">
                        {n.label.slice(0, 20)}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>
          </Panel>
        </div>
      ) : (
        /* ======================== 6. ONTOLOGY & ADMIN TEMPLATES ======================== */
        <div className="space-y-6">
          <Panel className="p-5 space-y-4">
            <h2 className="text-sm font-semibold text-fg">Ontology Standards & Licensing Registry</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {standards.map((s) => (
                <div key={s.id} className="p-3.5 rounded-lg border border-border bg-surface-muted space-y-1.5 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-semibold text-fg">{s.name}</span>
                    <span
                      className={`text-[10px] font-semibold uppercase whitespace-nowrap ${
                        s.licenseStatus === 'license_required' ? 'text-warning' : 'text-success'
                      }`}
                    >
                      {s.licenseStatus === 'license_required' ? 'License Required' : 'Open / Public'}
                    </span>
                  </div>
                  <div className="text-fg-secondary">{s.scope}</div>
                  <div className="text-[11px] text-fg-muted">{s.licenseNote}</div>
                </div>
              ))}
            </div>
          </Panel>

          <Panel className="p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-sm font-semibold text-fg">Verified Terminology Lookup</h2>
              <Input
                className="max-w-xs"
                value={ontQuery}
                onChange={(e) => setOntQuery(e.target.value)}
                placeholder="Search term (e.g., sensitivity, RCT, FEA)…"
              />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              {(ontRes?.terms ?? []).map((t) => (
                <div key={t.term} className="p-3 rounded-lg border border-border bg-surface-muted space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-fg capitalize">{t.term}</span>
                    <span className="text-[10px] text-primary-text">{t.standardName.split(' ')[0]}</span>
                  </div>
                  <div className="text-fg-secondary">{t.referenceNote}</div>
                  {t.synonyms.length > 0 && <div className="text-[11px] text-fg-muted">Synonyms: {t.synonyms.join(', ')}</div>}
                  {t.crossDomainLinks.length > 0 && (
                    <div className="text-[11px] text-primary-text">
                      Bridges: {t.crossDomainLinks.map((l) => `${l.domain.replace(/_/g, ' ')} → ${l.equivalentTerm}`).join('; ')}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </Panel>

          <Panel className="p-5 space-y-4">
            <h2 className="text-sm font-semibold text-fg flex items-center gap-2">
              <Settings2 className="w-4 h-4 text-primary-text" />
              Configurable Domain Analysis Templates
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {(templatesRes?.templates ?? []).map((tpl) => (
                <div key={tpl.familyId} className="p-4 rounded-lg border border-border bg-surface-muted space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-fg">{tpl.displayName}</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setEditingTemplate(tpl);
                        setTplFieldsText(tpl.extractionFields.join('\n'));
                      }}
                    >
                      Edit Fields
                    </Button>
                  </div>
                  <div className="text-fg-secondary">{tpl.extractionFields.join(' · ')}</div>
                  {tpl.isCustomized && <div className="text-[10px] text-primary-text uppercase font-semibold">Customized Template</div>}
                </div>
              ))}
            </div>

            {editingTemplate && (
              <div className="p-4 rounded-lg border border-primary/40 bg-primary-subtle space-y-3">
                <div className="text-sm font-semibold text-fg">Editing Template: {editingTemplate.displayName}</div>
                <Textarea
                  rows={6}
                  value={tplFieldsText}
                  onChange={(e) => setTplFieldsText(e.target.value)}
                  placeholder="One extraction field per line"
                />
                <div className="flex items-center gap-2">
                  <Button size="sm" onClick={() => void handleSaveTemplate()} loading={savingTpl}>
                    Save Template
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setEditingTemplate(null)}>
                    Cancel
                  </Button>
                </div>
              </div>
            )}
          </Panel>
        </div>
      )}

      <PageViewerDrawer
        documentId={viewerDocId}
        initialPage={viewerPage}
        highlightExcerpt={viewerHighlight}
        onClose={() => setViewerDocId(null)}
      />
    </div>
  );
}
