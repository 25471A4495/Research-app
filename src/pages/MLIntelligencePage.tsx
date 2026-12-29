import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  CheckCircle2,
  Cpu,
  Database,
  ExternalLink,
  FlaskConical,
  GitCompare,
  Layers,
  MessageSquare,
  RefreshCw,
  Send,
  ShieldCheck,
  Sliders,
  Sparkles,
  XCircle,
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
  SafeMarkdown,
  Select,
  SkeletonRows,
  Tabs,
} from '../components/ui.tsx';
import type {
  MetricFamily,
  MlIntelligenceProfile,
  ModelComparisonResult,
  NormalizedMetric,
  ReproducibilityClass,
} from '../server/ml/types.ts';

type WorkspaceTab =
  | 'overview'
  | 'algorithms'
  | 'datasets'
  | 'hyperparameters'
  | 'experiments'
  | 'compare'
  | 'reproducibility'
  | 'explainer';

interface MlPaperSummary {
  id: number;
  title: string;
  authors: string[];
  publicationYear: number | null;
  primaryDiscipline: string;
  status: string;
  pageCount: number;
  hasMlProfile: boolean;
}

interface MlCatalogResponse {
  architectures: Array<{ id: string; name: string; shortName: string; category: string; defaultComponents: string[] }>;
  algorithms: Array<{ id: string; name: string; family: string }>;
  metrics: Array<{ key: string; label: string; family: MetricFamily; higherIsBetter: boolean | null }>;
}

interface ExplainerCitation {
  sourceNumber: number;
  documentId: number;
  title: string;
  pageNumber: number;
  sectionName: string;
  excerpt: string;
}

interface ExplainerMessage {
  id: string;
  question: string;
  answer: string;
  citations: ExplainerCitation[];
  followUps: string[];
  unsupportedWarning?: boolean;
}

const REPRO_META: Record<ReproducibilityClass, { label: string; tone: string; bg: string; icon: typeof CheckCircle2 }> = {
  sufficiently_documented: {
    label: 'Sufficiently Documented',
    tone: 'text-success',
    bg: 'bg-success-subtle border-success/35',
    icon: CheckCircle2,
  },
  partially_documented: {
    label: 'Partially Documented',
    tone: 'text-warning',
    bg: 'bg-warning-subtle border-warning/35',
    icon: AlertTriangle,
  },
  insufficiently_documented: {
    label: 'Insufficiently Documented',
    tone: 'text-error',
    bg: 'bg-error-subtle border-error/35',
    icon: XCircle,
  },
  not_reported: {
    label: 'Not Reported',
    tone: 'text-fg-secondary',
    bg: 'bg-surface-muted border-border',
    icon: AlertTriangle,
  },
};

const FAIRNESS_META: Record<'fair' | 'partial' | 'incompatible', { label: string; tone: string; bg: string }> = {
  fair: { label: 'Fair Comparison', tone: 'text-success', bg: 'bg-success-subtle border-success/35' },
  partial: { label: 'Partial Comparability', tone: 'text-warning', bg: 'bg-warning-subtle border-warning/35' },
  incompatible: { label: 'Incompatible Comparison', tone: 'text-error', bg: 'bg-error-subtle border-error/35' },
};

const FAMILY_LABELS: Record<MetricFamily, string> = {
  classification: 'Classification Metrics',
  regression: 'Regression Metrics',
  clustering: 'Clustering Metrics',
  nlp: 'NLP Metrics',
  segmentation_vision: 'Vision & Segmentation Metrics',
  other: 'Other Reported Metrics',
};

const FAMILY_COLORS: Record<MetricFamily, string> = {
  classification: '#FF7518',
  regression: '#60A5FA',
  clustering: '#A78BFA',
  nlp: '#34D399',
  segmentation_vision: '#22D3EE',
  other: '#FBBF24',
};

const EXPLAINER_QUICK_PROMPTS = [
  'Which neural network architecture or ML algorithm is used in this paper?',
  'Explain the model architecture and core components step by step.',
  'What datasets and train/validation/test splits were used?',
  'Which hyperparameters are explicitly reported versus missing?',
  'How was the model trained and validated?',
  'Why did the proposed model outperform or underperform baselines?',
  'What are the main limitations of this experimental setup?',
  'What information is missing to fully reproduce these results?',
];

function parseNumericPercent(raw: string | null): number | null {
  if (!raw) return null;
  const pct = raw.match(/(\d+(?:\.\d+)?)\s*%/);
  if (pct) return Number(pct[1]);
  const num = raw.match(/(\d+(?:\.\d+)?)/);
  if (num) return Number(num[1]);
  return null;
}

export function MLIntelligencePage() {
  const queryClient = useQueryClient();
  const [selectedDocId, setSelectedDocId] = useState<number | null>(null);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('overview');
  const [analyzing, setAnalyzing] = useState(false);

  // Page viewer drawer state
  const [viewerDocId, setViewerDocId] = useState<number | null>(null);
  const [viewerPage, setViewerPage] = useState<number>(1);
  const [viewerHighlight, setViewerHighlight] = useState<string | undefined>(undefined);

  // Model comparison state
  const [compareIds, setCompareIds] = useState<number[]>([]);
  const [compareTitle, setCompareTitle] = useState('');
  const [comparing, setComparing] = useState(false);
  const [activeComparison, setActiveComparison] = useState<ModelComparisonResult | null>(null);

  // AI Explainer state
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [messages, setMessages] = useState<ExplainerMessage[]>([]);

  const { data: catalog } = useQuery({
    queryKey: ['ml-catalog'],
    queryFn: async () => (await apiClient.get<MlCatalogResponse>('/ml/catalog')).data,
    staleTime: 10 * 60_000,
  });

  const {
    data: papersRes,
    isLoading: papersLoading,
    isFetching: papersFetching,
    error: papersError,
    refetch: refetchPapers,
  } = useQuery({
    queryKey: ['ml-papers'],
    queryFn: async () => (await apiClient.get<{ papers: MlPaperSummary[] }>('/ml/papers')).data,
    staleTime: 0,
    refetchOnMount: 'always',
  });

  const papers = papersRes?.papers ?? [];
  const selectedPaper = papers.find((p) => p.id === selectedDocId) ?? null;

  useEffect(() => {
    if (papers.length > 0 && (selectedDocId === null || !papers.some((p) => p.id === selectedDocId))) {
      const preferred = papers.find((p) => p.hasMlProfile) ?? papers.find((p) => p.status === 'completed') ?? papers[0];
      setSelectedDocId(preferred.id);
    }
  }, [papers, selectedDocId]);

  useEffect(() => {
    setMessages([]);
  }, [selectedDocId]);

  const {
    data: profileRes,
    isLoading: profileLoading,
    isFetching: profileFetching,
    error: profileError,
    refetch: refetchProfile,
  } = useQuery({
    queryKey: ['ml-profile', selectedDocId],
    enabled: selectedDocId !== null,
    queryFn: async () =>
      (await apiClient.get<{ profile: MlIntelligenceProfile | null }>(`/ml/papers/${selectedDocId}`)).data,
  });

  const { data: comparisonsRes } = useQuery({
    queryKey: ['ml-comparisons'],
    queryFn: async () =>
      (await apiClient.get<{ comparisons: ModelComparisonResult[] }>('/ml/comparisons')).data,
  });

  const profile = profileRes?.profile ?? null;
  const savedComparisons = comparisonsRes?.comparisons ?? [];

  const openCitation = (docId: number, pageNumber: number, excerpt?: string) => {
    setViewerDocId(docId);
    setViewerPage(pageNumber || 1);
    setViewerHighlight(excerpt);
  };

  const handleAnalyze = async (force = false) => {
    if (!selectedDocId) return;
    setAnalyzing(true);
    try {
      const { data } = await apiClient.post<{ profile: MlIntelligenceProfile; cached: boolean }>(
        `/ml/papers/${selectedDocId}/analyze`,
        { force }
      );
      queryClient.setQueryData(['ml-profile', selectedDocId], { profile: data.profile });
      await queryClient.invalidateQueries({ queryKey: ['ml-papers'] });
      toast.success(data.cached ? 'Loaded saved ML/DL intelligence profile.' : 'ML/DL intelligence profile extracted.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to extract ML/DL profile.');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleCompare = async () => {
    if (compareIds.length < 2) {
      toast.error('Select at least 2 papers to compare.');
      return;
    }
    setComparing(true);
    try {
      const { data } = await apiClient.post<{ comparison: ModelComparisonResult }>('/ml/compare', {
        documentIds: compareIds,
        title: compareTitle.trim() || undefined,
      });
      setActiveComparison(data.comparison);
      await queryClient.invalidateQueries({ queryKey: ['ml-comparisons'] });
      await queryClient.invalidateQueries({ queryKey: ['ml-papers'] });
      toast.success('Model comparison generated and saved.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to compare models.');
    } finally {
      setComparing(false);
    }
  };

  const handleAsk = async (promptText?: string) => {
    const q = (promptText ?? question).trim();
    if (!selectedDocId || q.length < 4) return;
    setAsking(true);
    try {
      const { data } = await apiClient.post<{
        answer: string;
        citations: ExplainerCitation[];
        followUps: string[];
        validation?: { unsupportedClaimsWarning?: boolean };
      }>(`/ml/papers/${selectedDocId}/ask`, { question: q });
      setMessages((prev) => [
        ...prev,
        {
          id: `${Date.now()}`,
          question: q,
          answer: data.answer,
          citations: data.citations ?? [],
          followUps: data.followUps ?? [],
          unsupportedWarning: data.validation?.unsupportedClaimsWarning,
        },
      ]);
      if (!promptText) setQuestion('');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to answer research question.');
    } finally {
      setAsking(false);
    }
  };

  const toggleCompareId = (id: number) => {
    setCompareIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 6) {
        toast.info('Maximum 6 papers per comparison.');
        return prev;
      }
      return [...prev, id];
    });
  };

  // Group numeric metrics strictly by compatible family (never mix families on one chart!)
  const metricsByFamily = useMemo(() => {
    const groups: Record<MetricFamily, NormalizedMetric[]> = {
      classification: [],
      regression: [],
      clustering: [],
      nlp: [],
      segmentation_vision: [],
      other: [],
    };
    for (const m of profile?.metrics ?? []) {
      groups[m.family].push(m);
    }
    return groups;
  }, [profile]);

  const overviewChartData = useMemo(() => {
    if (!profile) return [];
    return [
      { name: 'DL Archs', count: profile.architectures.length, fill: '#FF7518' },
      { name: 'ML Algos', count: profile.algorithms.length, fill: '#FFAA33' },
      { name: 'Datasets', count: profile.datasets.length, fill: '#22D3EE' },
      {
        name: 'Reported HPs',
        count: profile.hyperparameters.filter((h) => h.origin === 'reported').length,
        fill: '#34D399',
      },
      { name: 'Metrics', count: profile.metrics.filter((m) => m.origin !== 'unavailable').length, fill: '#A78BFA' },
      {
        name: 'Repro Criteria',
        count: profile.reproducibility.documentedCount,
        fill: '#60A5FA',
      },
    ];
  }, [profile]);

  const datasetSplitChartData = useMemo(() => {
    if (!profile) return [];
    return profile.datasets
      .map((ds) => {
        const train = parseNumericPercent(ds.splits.train);
        const val = parseNumericPercent(ds.splits.validation);
        const test = parseNumericPercent(ds.splits.test);
        if (train === null && val === null && test === null) return null;
        return {
          name: ds.name.slice(0, 22),
          Train: train,
          Validation: val,
          Test: test,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  }, [profile]);

  const detectedArchIds = useMemo(
    () => new Set((profile?.architectures ?? []).map((a) => a.architectureId)),
    [profile]
  );
  const detectedAlgoIds = useMemo(
    () => new Set((profile?.algorithms ?? []).map((a) => a.algorithmId)),
    [profile]
  );

  const tabItems: Array<{ value: WorkspaceTab; label: string }> = [
    { value: 'overview', label: 'Architectures' },
    { value: 'algorithms', label: 'Algorithms' },
    { value: 'datasets', label: 'Datasets' },
    { value: 'hyperparameters', label: 'Hyperparameters' },
    { value: 'experiments', label: 'Experiments & Metrics' },
    { value: 'compare', label: 'Compare Models' },
    { value: 'reproducibility', label: 'Reproducibility' },
    { value: 'explainer', label: 'AI Explainer' },
  ];

  const renderPageLinks = (docId: number, pages: number[], quote?: string) => {
    if (!pages || pages.length === 0) return null;
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        {pages.slice(0, 6).map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => openCitation(docId, p, quote)}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-border bg-surface-muted hover:border-primary/50 hover:text-primary-text text-[11px] font-mono text-fg-secondary transition-colors cursor-pointer"
          >
            <BookOpen className="w-3 h-3" />
            p.{p}
          </button>
        ))}
      </div>
    );
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Deep Learning & ML Intelligence"
        description="Evidence-grounded extraction of neural architectures, ML algorithms, datasets, hyperparameters, compatible performance metrics, and reproducibility."
      />

      {/* Top Controls Bar */}
      <Panel className="p-4">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div className="flex-1 max-w-xl space-y-1.5">
            <label htmlFor="ml-paper-select" className="text-xs font-medium text-fg-secondary">
              Select Research Paper
            </label>
            <Select
              id="ml-paper-select"
              value={selectedDocId ?? ''}
              onChange={(e) => setSelectedDocId(e.target.value ? Number(e.target.value) : null)}
              disabled={papersLoading || Boolean(papersError) || papers.length === 0}
            >
              {papersLoading && <option value="">Loading library papers…</option>}
              {!papersLoading && papersError && <option value="">Failed to load library papers</option>}
              {!papersLoading && !papersError && papers.length === 0 && (
                <option value="">No uploaded papers in library</option>
              )}
              {papers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.hasMlProfile ? '● ' : ''}
                  {p.title} {p.publicationYear ? `(${p.publicationYear})` : ''}
                  {p.status !== 'completed' ? ` [${p.status}]` : ''}
                </option>
              ))}
            </Select>
            {selectedPaper && selectedPaper.status !== 'completed' && (
              <p className="text-[11px] text-warning">
                Paper status: <span className="font-medium capitalize">{selectedPaper.status}</span>.{' '}
                {selectedPaper.status === 'processing'
                  ? 'Text extraction is still running; wait until completed to extract its ML profile.'
                  : 'Reprocess this PDF from Research Library if page extraction failed.'}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {profile ? (
              <Button
                variant="secondary"
                onClick={() => void handleAnalyze(true)}
                loading={analyzing}
                disabled={!selectedDocId || Boolean(papersError)}
              >
                <RefreshCw className="w-4 h-4" />
                Re-extract ML Profile
              </Button>
            ) : (
              <Button
                variant="primary"
                onClick={() => void handleAnalyze(false)}
                loading={analyzing}
                disabled={!selectedDocId || Boolean(papersError) || selectedPaper?.status === 'processing'}
              >
                <Cpu className="w-4 h-4" />
                Extract ML/DL Profile
              </Button>
            )}
          </div>
        </div>

        {profile && (
          <div className="mt-4 pt-3 border-t border-border flex flex-wrap items-center justify-between gap-3 text-xs text-fg-secondary">
            <div className="flex flex-wrap items-center gap-3">
              <span
                className={
                  profile.isMlFocusedPaper
                    ? 'inline-flex items-center gap-1.5 font-medium text-primary-text'
                    : 'inline-flex items-center gap-1.5 font-medium text-warning'
                }
              >
                <Cpu className="w-3.5 h-3.5" />
                {profile.isMlFocusedPaper ? 'ML/DL Focused Study' : 'Multidisciplinary / Limited ML Scope'}
              </span>
              <span className="text-fg-muted">·</span>
              <span>
                Source: <span className="font-mono text-fg">{profile.ragEngineUsed}</span>
              </span>
              <span className="text-fg-muted">·</span>
              <span>Updated {formatDate(profile.extractedAt)}</span>
            </div>
            <span className="text-[11px] text-fg-muted max-w-xl">{profile.disclaimer}</span>
          </div>
        )}
      </Panel>

      {papersError && (
        <ErrorBanner
          message={
            papersError instanceof Error
              ? papersError.message
              : 'Failed to load library papers for ML Intelligence.'
          }
          onRetry={() => void refetchPapers()}
          retrying={papersFetching}
        />
      )}
      {profileError && (
        <ErrorBanner
          message={
            profileError instanceof Error
              ? profileError.message
              : 'Failed to load the ML profile for the selected paper.'
          }
          onRetry={() => void refetchProfile()}
          retrying={profileFetching}
        />
      )}

      <Tabs items={tabItems} value={activeTab} onChange={setActiveTab} />

      {/* Content Area */}
      {papersLoading || profileLoading ? (
        <SkeletonRows rows={6} />
      ) : papersError && papers.length === 0 ? (
        <Panel className="p-8">
          <EmptyState
            icon={<AlertTriangle className="w-6 h-6 text-error" />}
            title="Unable to load your research library"
            description="Your papers could not be retrieved right now. Please retry once the connection is restored."
            action={
              <Button variant="secondary" onClick={() => void refetchPapers()} loading={papersFetching}>
                <RefreshCw className="w-4 h-4" />
                Retry Loading Papers
              </Button>
            }
          />
        </Panel>
      ) : papers.length === 0 ? (
        <EmptyState
          icon={<Cpu className="w-6 h-6" />}
          title="No research papers yet"
          description="Upload a scientific paper first to extract deep learning architectures, datasets, hyperparameters, and evaluation metrics."
        />
      ) : activeTab === 'compare' ? (
        /* ======================== MODEL COMPARISON WORKSPACE ======================== */
        <div className="space-y-6">
          <Panel className="p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-fg flex items-center gap-2">
                  <GitCompare className="w-4 h-4 text-primary-text" />
                  Cross-Paper Model Comparison
                </h2>
                <p className="text-xs text-fg-secondary mt-0.5">
                  Select 2–6 papers to compare architectures, datasets, hyperparameters, and compatible metrics with fairness checks.
                </p>
              </div>
              <Button onClick={() => void handleCompare()} loading={comparing} disabled={compareIds.length < 2}>
                <GitCompare className="w-4 h-4" />
                Compare Selected ({compareIds.length})
              </Button>
            </div>

            <div className="max-w-md">
              <Input
                placeholder="Optional comparison title (e.g., Vision Backbones)"
                value={compareTitle}
                onChange={(e) => setCompareTitle(e.target.value)}
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {papers.map((p) => {
                const checked = compareIds.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => toggleCompareId(p.id)}
                    className={`text-left p-3 rounded-lg border transition-colors cursor-pointer ${
                      checked
                        ? 'bg-primary-subtle border-primary/50 text-fg'
                        : 'bg-surface-muted border-border hover:border-border-strong text-fg-secondary'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-xs font-medium leading-snug line-clamp-2">{p.title}</span>
                      <span
                        className={`mt-0.5 w-4 h-4 rounded border flex items-center justify-center shrink-0 text-[10px] ${
                          checked ? 'bg-primary border-primary text-on-primary' : 'border-border-strong'
                        }`}
                      >
                        {checked ? '✓' : ''}
                      </span>
                    </div>
                    <div className="mt-1.5 text-[11px] text-fg-muted">
                      {p.publicationYear ?? 'Year N/R'} · {p.hasMlProfile ? 'Profile ready' : 'Will extract on compare'}
                    </div>
                  </button>
                );
              })}
            </div>

            {savedComparisons.length > 0 && (
              <div className="pt-3 border-t border-border">
                <div className="text-xs font-medium text-fg-secondary mb-2">Saved Comparison History</div>
                <div className="flex flex-wrap gap-2">
                  {savedComparisons.map((c) => (
                    <button
                      key={c.id ?? c.createdAt}
                      type="button"
                      onClick={() => setActiveComparison(c)}
                      className={`px-3 py-1.5 rounded-lg border text-xs transition-colors cursor-pointer ${
                        activeComparison?.id === c.id
                          ? 'bg-primary-subtle border-primary/50 text-primary-text'
                          : 'bg-surface-muted border-border text-fg-secondary hover:text-fg'
                      }`}
                    >
                      {c.title} ({c.rows.length})
                    </button>
                  ))}
                </div>
              </div>
            )}
          </Panel>

          {activeComparison && (
            <div className="space-y-4">
              {/* Fairness Banner */}
              <div className={`p-4 rounded-xl border ${FAIRNESS_META[activeComparison.fairnessStatus].bg}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className={`text-sm font-semibold ${FAIRNESS_META[activeComparison.fairnessStatus].tone}`}>
                    {FAIRNESS_META[activeComparison.fairnessStatus].label}
                  </div>
                  <span className="text-xs text-fg-muted">{formatDate(activeComparison.createdAt)}</span>
                </div>
                <p className="text-xs text-fg-secondary mt-1.5">{activeComparison.fairnessSummary}</p>
                {activeComparison.fairnessIssues.length > 0 && (
                  <ul className="mt-3 space-y-1.5">
                    {activeComparison.fairnessIssues.map((issue, idx) => (
                      <li key={idx} className="text-xs text-fg flex items-start gap-2">
                        <AlertTriangle
                          className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
                            issue.severity === 'high'
                              ? 'text-error'
                              : issue.severity === 'medium'
                                ? 'text-warning'
                                : 'text-info'
                          }`}
                        />
                        <span>
                          <strong className="uppercase text-[10px] mr-1.5">{issue.category.replace(/_/g, ' ')}:</strong>
                          {issue.description}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Comparison Matrix */}
              <Panel className="overflow-x-auto">
                <table className="w-full text-left border-collapse min-w-[780px]">
                  <thead>
                    <tr className="border-b border-border bg-surface-muted/60">
                      <th className="p-3 text-xs font-semibold text-fg-secondary w-44">Dimension</th>
                      {activeComparison.rows.map((r) => (
                        <th key={r.documentId} className="p-3 text-xs font-semibold text-fg align-top">
                          <div className="line-clamp-2">{r.documentTitle}</div>
                          <div className="text-[11px] font-normal text-fg-muted mt-0.5">
                            {r.publicationYear ?? 'Year not reported'}
                          </div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border text-xs">
                    <tr>
                      <td className="p-3 font-medium text-fg-secondary">DL Architectures</td>
                      {activeComparison.rows.map((r) => (
                        <td key={r.documentId} className="p-3 text-fg align-top">
                          {r.architectures.length > 0 ? r.architectures.join(', ') : <span className="text-fg-muted">Not reported</span>}
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td className="p-3 font-medium text-fg-secondary">ML Algorithms</td>
                      {activeComparison.rows.map((r) => (
                        <td key={r.documentId} className="p-3 text-fg align-top">
                          {r.algorithms.length > 0 ? r.algorithms.join(', ') : <span className="text-fg-muted">Not reported</span>}
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td className="p-3 font-medium text-fg-secondary">Datasets</td>
                      {activeComparison.rows.map((r) => (
                        <td key={r.documentId} className="p-3 text-fg align-top">
                          {r.datasets.length > 0 ? r.datasets.join(', ') : <span className="text-fg-muted">Not reported</span>}
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td className="p-3 font-medium text-fg-secondary">Preprocessing</td>
                      {activeComparison.rows.map((r) => (
                        <td key={r.documentId} className="p-3 text-fg align-top">
                          {r.preprocessing.length > 0 ? r.preprocessing.join('; ') : <span className="text-fg-muted">Not reported</span>}
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td className="p-3 font-medium text-fg-secondary">Reported Hyperparameters</td>
                      {activeComparison.rows.map((r) => {
                        const entries = Object.entries(r.keyHyperparameters);
                        return (
                          <td key={r.documentId} className="p-3 text-fg align-top">
                            {entries.length === 0 ? (
                              <span className="text-fg-muted">Unavailable</span>
                            ) : (
                              <div className="space-y-1">
                                {entries.slice(0, 6).map(([k, v]) => (
                                  <div key={k}>
                                    <span className="text-fg-muted">{k}:</span> <span className="font-mono">{v}</span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                    <tr>
                      <td className="p-3 font-medium text-fg-secondary">Hardware / Compute</td>
                      {activeComparison.rows.map((r) => (
                        <td key={r.documentId} className="p-3 text-fg align-top">{r.hardware}</td>
                      ))}
                    </tr>
                    <tr>
                      <td className="p-3 font-medium text-fg-secondary">Reproducibility</td>
                      {activeComparison.rows.map((r) => (
                        <td key={r.documentId} className="p-3 align-top">
                          <span className={`font-medium ${REPRO_META[r.reproducibility].tone}`}>
                            {REPRO_META[r.reproducibility].label}
                          </span>
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td className="p-3 font-medium text-fg-secondary">Metrics by Compatible Family</td>
                      {activeComparison.rows.map((r) => {
                        const families = (Object.entries(r.metricsByFamily) as Array<[MetricFamily, NormalizedMetric[]]>).filter(
                          ([, arr]) => arr.length > 0
                        );
                        return (
                          <td key={r.documentId} className="p-3 align-top space-y-2">
                            {families.length === 0 ? (
                              <span className="text-fg-muted">Unavailable</span>
                            ) : (
                              families.map(([fam, arr]) => (
                                <div key={fam} className="space-y-0.5">
                                  <div className="text-[10px] font-semibold uppercase tracking-wide text-fg-muted">
                                    {FAMILY_LABELS[fam]}
                                  </div>
                                  {arr.slice(0, 5).map((m, i) => (
                                    <div key={i} className="font-mono text-[11px] text-fg">
                                      {m.metricLabel}: {m.rawValue ?? 'Unavailable'}
                                    </div>
                                  ))}
                                </div>
                              ))
                            )}
                          </td>
                        );
                      })}
                    </tr>
                    <tr>
                      <td className="p-3 font-medium text-fg-secondary">Reported Limitations</td>
                      {activeComparison.rows.map((r) => (
                        <td key={r.documentId} className="p-3 text-fg-secondary align-top">
                          {r.limitations.length > 0 ? r.limitations.slice(0, 3).join(' · ') : 'Not reported'}
                        </td>
                      ))}
                    </tr>
                  </tbody>
                </table>
              </Panel>
            </div>
          )}
        </div>
      ) : activeTab === 'explainer' ? (
        /* ======================== AI RESEARCH EXPLAINER ======================== */
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <Panel className="p-4 space-y-3 h-fit">
            <div className="flex items-center gap-2 text-sm font-semibold text-fg">
              <Sparkles className="w-4 h-4 text-primary-text" />
              Quick Research Questions
            </div>
            <p className="text-xs text-fg-secondary">
              Grounded answers retrieved via RAG v2 with inline citations to uploaded PDF pages.
            </p>
            <div className="space-y-1.5">
              {EXPLAINER_QUICK_PROMPTS.map((p) => (
                <button
                  key={p}
                  type="button"
                  disabled={asking || !selectedDocId}
                  onClick={() => void handleAsk(p)}
                  className="w-full text-left px-3 py-2 rounded-lg border border-border bg-surface-muted hover:border-primary/45 hover:text-fg text-xs text-fg-secondary transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {p}
                </button>
              ))}
            </div>
          </Panel>

          <Panel className="lg:col-span-2 flex flex-col min-h-[480px]">
            <div className="flex-1 p-5 space-y-5 overflow-y-auto max-h-[600px]">
              {messages.length === 0 ? (
                <EmptyState
                  icon={<MessageSquare className="w-6 h-6" />}
                  title="Ask about architectures, datasets, or metrics"
                  description="Pick a quick prompt or ask a custom question. Every answer is linked back to verified page excerpts."
                />
              ) : (
                messages.map((m) => (
                  <div key={m.id} className="space-y-3 pb-4 border-b border-border last:border-b-0">
                    <div className="text-xs font-semibold text-primary-text">{m.question}</div>
                    {m.unsupportedWarning && (
                      <div className="px-3 py-2 rounded-lg border border-warning/35 bg-warning-subtle text-[11px] text-warning flex items-center gap-2">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        Some statements could not be strictly matched to retrieved excerpts. Verify citations below.
                      </div>
                    )}
                    <SafeMarkdown content={m.answer} className="text-sm text-fg" />
                    {m.citations.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {m.citations.map((c) => (
                          <button
                            key={`${c.documentId}-${c.sourceNumber}`}
                            type="button"
                            onClick={() => openCitation(c.documentId, c.pageNumber, c.excerpt)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-border bg-surface-muted hover:border-primary/50 hover:text-primary-text text-[11px] text-fg-secondary cursor-pointer"
                          >
                            <BookOpen className="w-3 h-3" />
                            SOURCE {c.sourceNumber} · p.{c.pageNumber}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleAsk();
              }}
              className="p-4 border-t border-border flex items-center gap-2"
            >
              <Input
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="Ask an evidence-grounded ML/DL question about this paper…"
                disabled={asking || !selectedDocId}
              />
              <Button type="submit" loading={asking} disabled={!selectedDocId || question.trim().length < 4}>
                <Send className="w-4 h-4" />
                Ask
              </Button>
            </form>
          </Panel>
        </div>
      ) : !profile ? (
        <Panel className="p-8">
          <EmptyState
            icon={<Cpu className="w-6 h-6" />}
            title="No ML/DL profile extracted yet"
            description="Run evidence-grounded extraction on this paper to analyze architectures, ML algorithms, datasets, hyperparameters, metrics, and reproducibility."
            action={
              <Button onClick={() => void handleAnalyze(false)} loading={analyzing}>
                <Cpu className="w-4 h-4" />
                Extract ML/DL Profile
              </Button>
            }
          />
        </Panel>
      ) : activeTab === 'overview' ? (
        /* ======================== ARCHITECTURES & OVERVIEW ======================== */
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <Panel className="lg:col-span-2 p-5 space-y-3">
              <h2 className="text-sm font-semibold text-fg">Executive ML/DL Summary</h2>
              <p className="text-sm text-fg-secondary leading-relaxed">{profile.summary}</p>
              {profile.domainScopeNote && (
                <p className="text-xs text-fg-muted border-t border-border pt-2.5">{profile.domainScopeNote}</p>
              )}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2">
                <div className="p-3 rounded-lg bg-surface-muted border border-border">
                  <div className="text-[11px] text-fg-muted">DL Architectures</div>
                  <div className="text-xl font-semibold text-fg tabular-nums">{profile.architectures.length}</div>
                </div>
                <div className="p-3 rounded-lg bg-surface-muted border border-border">
                  <div className="text-[11px] text-fg-muted">ML Algorithms</div>
                  <div className="text-xl font-semibold text-fg tabular-nums">{profile.algorithms.length}</div>
                </div>
                <div className="p-3 rounded-lg bg-surface-muted border border-border">
                  <div className="text-[11px] text-fg-muted">Datasets</div>
                  <div className="text-xl font-semibold text-fg tabular-nums">{profile.datasets.length}</div>
                </div>
                <div className="p-3 rounded-lg bg-surface-muted border border-border">
                  <div className="text-[11px] text-fg-muted">Repro Documented</div>
                  <div className="text-xl font-semibold text-fg tabular-nums">
                    {profile.reproducibility.documentedCount}/{profile.reproducibility.totalCriteria}
                  </div>
                </div>
              </div>
            </Panel>

            <Panel className="p-5">
              <h3 className="text-sm font-semibold text-fg mb-3 flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-primary-text" />
                Extracted Evidence Profile
              </h3>
              <div className="h-52">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={overviewChartData} margin={{ top: 6, right: 8, left: -18, bottom: 20 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" />
                    <XAxis dataKey="name" tick={{ fill: '#A3A3A3', fontSize: 10 }} angle={-18} textAnchor="end" />
                    <YAxis allowDecimals={false} tick={{ fill: '#A3A3A3', fontSize: 10 }} />
                    <RechartsTooltip
                      contentStyle={{ background: '#171717', border: '1px solid #493022', borderRadius: 8, fontSize: 12 }}
                    />
                    <Bar dataKey="count" radius={[4, 4, 0, 0]}>
                      {overviewChartData.map((entry) => (
                        <Cell key={entry.name} fill={entry.fill} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Panel>
          </div>

          {profile.architectures.length === 0 ? (
            <Panel className="p-6 text-sm text-fg-secondary">
              No deep learning architectures were explicitly reported in this paper. Check the Algorithms tab for classical ML or statistical models.
            </Panel>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {profile.architectures.map((arch, idx) => (
                <Panel key={`${arch.architectureId}-${idx}`} className="p-5 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="text-xs font-mono uppercase text-primary-text">{arch.architectureId.replace(/_/g, ' ')}</div>
                      <h3 className="text-base font-semibold text-fg">{arch.architectureName}</h3>
                      <div className="text-xs text-fg-muted mt-0.5">Domain: {arch.applicationDomain}</div>
                    </div>
                    {renderPageLinks(profile.documentId, arch.sourcePages, arch.evidenceQuote)}
                  </div>

                  <p className="text-xs text-fg-secondary leading-relaxed">{arch.modelConfiguration}</p>

                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div className="p-2.5 rounded bg-surface-muted border border-border">
                      <div className="text-[10px] text-fg-muted uppercase">Input Dimensions</div>
                      <div className="text-fg mt-0.5">{arch.inputDimensions ?? 'Not reported'}</div>
                    </div>
                    <div className="p-2.5 rounded bg-surface-muted border border-border">
                      <div className="text-[10px] text-fg-muted uppercase">Output Dimensions</div>
                      <div className="text-fg mt-0.5">{arch.outputDimensions ?? 'Not reported'}</div>
                    </div>
                  </div>

                  {arch.layerInformation && (
                    <div className="text-xs">
                      <span className="font-medium text-fg-secondary">Layer Structure:</span>{' '}
                      <span className="text-fg">{arch.layerInformation}</span>
                    </div>
                  )}
                  <div className="text-xs">
                    <span className="font-medium text-fg-secondary">Training Methodology:</span>{' '}
                    <span className="text-fg">{arch.trainingMethodology}</span>
                  </div>

                  {arch.coreComponents.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {arch.coreComponents.map((c) => (
                        <span key={c} className="px-2 py-0.5 rounded bg-surface-muted border border-border text-[11px] text-fg-secondary">
                          {c}
                        </span>
                      ))}
                    </div>
                  )}

                  {(arch.advantagesReported.length > 0 || arch.limitationsReported.length > 0) && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-border text-xs">
                      <div>
                        <div className="font-medium text-success mb-1">Reported Advantages</div>
                        <ul className="space-y-1 text-fg-secondary list-disc list-inside">
                          {arch.advantagesReported.length > 0 ? (
                            arch.advantagesReported.map((a, i) => <li key={i}>{a}</li>)
                          ) : (
                            <li className="list-none text-fg-muted">None reported</li>
                          )}
                        </ul>
                      </div>
                      <div>
                        <div className="font-medium text-warning mb-1">Reported Limitations</div>
                        <ul className="space-y-1 text-fg-secondary list-disc list-inside">
                          {arch.limitationsReported.length > 0 ? (
                            arch.limitationsReported.map((l, i) => <li key={i}>{l}</li>)
                          ) : (
                            <li className="list-none text-fg-muted">None reported</li>
                          )}
                        </ul>
                      </div>
                    </div>
                  )}

                  {arch.missingDetails.length > 0 && (
                    <div className="p-2.5 rounded border border-warning/30 bg-warning-subtle text-[11px] text-warning">
                      Missing details: {arch.missingDetails.join(', ')}
                    </div>
                  )}
                </Panel>
              ))}
            </div>
          )}

          {/* 14-Architecture Coverage Strip */}
          {catalog && (
            <Panel className="p-4 space-y-2.5">
              <div className="text-xs font-semibold text-fg flex items-center gap-2">
                <Layers className="w-4 h-4 text-primary-text" />
                DL Architecture Taxonomy Coverage (14 Architectures)
              </div>
              <div className="flex flex-wrap gap-1.5">
                {catalog.architectures.map((a) => {
                  const found = detectedArchIds.has(a.id as typeof profile.architectures[number]['architectureId']);
                  return (
                    <span
                      key={a.id}
                      className={`px-2.5 py-1 rounded border text-[11px] ${
                        found
                          ? 'bg-primary-subtle border-primary/45 text-primary-text font-medium'
                          : 'bg-surface-muted border-border text-fg-muted'
                      }`}
                    >
                      {found ? '✓ ' : ''}
                      {a.shortName}
                    </span>
                  );
                })}
              </div>
            </Panel>
          )}
        </div>
      ) : activeTab === 'algorithms' ? (
        /* ======================== ML ALGORITHMS ======================== */
        <div className="space-y-6">
          {profile.algorithms.length === 0 ? (
            <Panel className="p-6 text-sm text-fg-secondary">
              No classical ML algorithms were explicitly identified in this paper.
            </Panel>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {profile.algorithms.map((alg, idx) => (
                <Panel key={`${alg.algorithmId}-${idx}`} className="p-5 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="text-[11px] font-mono uppercase text-primary-text">{alg.role.replace(/_/g, ' ')}</div>
                      <h3 className="text-base font-semibold text-fg">{alg.algorithmName}</h3>
                    </div>
                    {renderPageLinks(profile.documentId, alg.sourcePages, alg.evidenceQuote)}
                  </div>
                  <div className="text-xs text-fg-secondary">
                    <span className="font-medium text-fg">Configuration:</span> {alg.configuration}
                  </div>
                  <div className="p-2.5 rounded bg-surface-muted border border-border text-xs">
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className="font-medium text-fg">Selection Rationale</span>
                      <span
                        className={`text-[10px] font-semibold uppercase ${
                          alg.rationaleStatus === 'reported' ? 'text-success' : 'text-warning'
                        }`}
                      >
                        {alg.rationaleStatus === 'reported' ? 'Reported' : 'Insufficient Evidence'}
                      </span>
                    </div>
                    <p className="text-fg-secondary">
                      {alg.selectionRationale ?? 'Authors did not explicitly state why this algorithm was selected.'}
                    </p>
                  </div>
                </Panel>
              ))}
            </div>
          )}

          {catalog && (
            <Panel className="p-4 space-y-2.5">
              <div className="text-xs font-semibold text-fg">ML Algorithm Taxonomy Coverage (17 Algorithms)</div>
              <div className="flex flex-wrap gap-1.5">
                {catalog.algorithms.map((a) => {
                  const found = detectedAlgoIds.has(a.id as typeof profile.algorithms[number]['algorithmId']);
                  return (
                    <span
                      key={a.id}
                      className={`px-2.5 py-1 rounded border text-[11px] ${
                        found
                          ? 'bg-primary-subtle border-primary/45 text-primary-text font-medium'
                          : 'bg-surface-muted border-border text-fg-muted'
                      }`}
                    >
                      {found ? '✓ ' : ''}
                      {a.name}
                    </span>
                  );
                })}
              </div>
            </Panel>
          )}
        </div>
      ) : activeTab === 'datasets' ? (
        /* ======================== DATASETS ======================== */
        <div className="space-y-6">
          {datasetSplitChartData.length > 0 && (
            <Panel className="p-5">
              <h3 className="text-sm font-semibold text-fg mb-3">Reported Dataset Split Composition (%)</h3>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={datasetSplitChartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" />
                    <XAxis dataKey="name" tick={{ fill: '#A3A3A3', fontSize: 11 }} />
                    <YAxis domain={[0, 100]} tick={{ fill: '#A3A3A3', fontSize: 11 }} />
                    <RechartsTooltip
                      contentStyle={{ background: '#171717', border: '1px solid #493022', borderRadius: 8, fontSize: 12 }}
                    />
                    <Bar dataKey="Train" stackId="a" fill="#FF7518" />
                    <Bar dataKey="Validation" stackId="a" fill="#FFAA33" />
                    <Bar dataKey="Test" stackId="a" fill="#22D3EE" />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Panel>
          )}

          {profile.datasets.length === 0 ? (
            <Panel className="p-6 text-sm text-fg-secondary">No datasets were explicitly reported in this paper.</Panel>
          ) : (
            <div className="space-y-4">
              {profile.datasets.map((ds, idx) => (
                <Panel key={`${ds.name}-${idx}`} className="p-5 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <Database className="w-4 h-4 text-primary-text" />
                        <h3 className="text-base font-semibold text-fg">{ds.name}</h3>
                      </div>
                      <div className="text-xs text-fg-muted mt-1">
                        Modality: {ds.dataModality} · Availability:{' '}
                        <span className="uppercase font-medium text-fg-secondary">{ds.availabilityStatus.replace(/_/g, ' ')}</span>
                      </div>
                    </div>
                    {renderPageLinks(profile.documentId, ds.sourcePages, ds.evidenceQuote)}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div className="p-2.5 rounded bg-surface-muted border border-border">
                      <div className="text-[10px] text-fg-muted uppercase">Source</div>
                      <div className="text-fg mt-0.5">{ds.source ?? 'Not reported'}</div>
                    </div>
                    <div className="p-2.5 rounded bg-surface-muted border border-border">
                      <div className="text-[10px] text-fg-muted uppercase">Size</div>
                      <div className="text-fg mt-0.5">{ds.size ?? 'Not reported'}</div>
                    </div>
                    <div className="p-2.5 rounded bg-surface-muted border border-border">
                      <div className="text-[10px] text-fg-muted uppercase">Features</div>
                      <div className="text-fg mt-0.5">{ds.numFeatures ?? 'Not reported'}</div>
                    </div>
                    <div className="p-2.5 rounded bg-surface-muted border border-border">
                      <div className="text-[10px] text-fg-muted uppercase">Classes / Labels</div>
                      <div className="text-fg mt-0.5">{ds.numClasses ?? 'Not reported'}</div>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div>
                      <span className="text-fg-muted">Train Split:</span> <span className="text-fg">{ds.splits.train ?? 'N/R'}</span>
                    </div>
                    <div>
                      <span className="text-fg-muted">Val Split:</span> <span className="text-fg">{ds.splits.validation ?? 'N/R'}</span>
                    </div>
                    <div>
                      <span className="text-fg-muted">Test Split:</span> <span className="text-fg">{ds.splits.test ?? 'N/R'}</span>
                    </div>
                    <div>
                      <span className="text-fg-muted">Strategy:</span> <span className="text-fg">{ds.splits.strategy ?? 'N/R'}</span>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs border-t border-border pt-3">
                    <div>
                      <span className="font-medium text-fg">Preprocessing:</span>{' '}
                      <span className="text-fg-secondary">{ds.preprocessing.length > 0 ? ds.preprocessing.join(', ') : 'Not reported'}</span>
                    </div>
                    <div>
                      <span className="font-medium text-fg">Augmentation:</span>{' '}
                      <span className="text-fg-secondary">{ds.augmentation.length > 0 ? ds.augmentation.join(', ') : 'Not reported'}</span>
                    </div>
                    <div>
                      <span className="font-medium text-fg">Missing Value Handling:</span>{' '}
                      <span className="text-fg-secondary">{ds.missingValueHandling ?? 'Not reported'}</span>
                    </div>
                    <div>
                      <span className="font-medium text-fg">Class Imbalance Handling:</span>{' '}
                      <span className="text-fg-secondary">{ds.classImbalanceHandling ?? 'Not reported'}</span>
                    </div>
                  </div>

                  {ds.missingMetadataFields.length > 0 && (
                    <div className="p-2.5 rounded border border-warning/30 bg-warning-subtle text-[11px] text-warning">
                      Missing metadata fields: {ds.missingMetadataFields.join(', ')}
                    </div>
                  )}
                </Panel>
              ))}
            </div>
          )}
        </div>
      ) : activeTab === 'hyperparameters' ? (
        /* ======================== HYPERPARAMETERS ======================== */
        <Panel className="overflow-x-auto">
          <div className="p-4 border-b border-border flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-fg flex items-center gap-2">
              <Sliders className="w-4 h-4 text-primary-text" />
              Hyperparameter Transparency Table
            </h2>
            <span className="text-[11px] text-fg-muted">
              Unreported hyperparameters are strictly labeled &quot;Unavailable&quot; — never defaulted to zero.
            </span>
          </div>
          <table className="w-full text-left border-collapse min-w-[680px]">
            <thead>
              <tr className="border-b border-border bg-surface-muted/60 text-xs text-fg-secondary">
                <th className="p-3 font-medium">Model</th>
                <th className="p-3 font-medium">Hyperparameter</th>
                <th className="p-3 font-medium">Value</th>
                <th className="p-3 font-medium">Status</th>
                <th className="p-3 font-medium">Pages</th>
                <th className="p-3 font-medium">Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border text-xs">
              {profile.hyperparameters.map((hp, idx) => (
                <tr key={`${hp.parameterKey}-${idx}`}>
                  <td className="p-3 text-fg-secondary">{hp.modelName}</td>
                  <td className="p-3 font-medium text-fg">{hp.parameterLabel}</td>
                  <td className="p-3 font-mono text-fg">
                    {hp.origin === 'unavailable' || hp.value === null ? (
                      <span className="text-fg-muted">Unavailable</span>
                    ) : (
                      hp.value
                    )}
                  </td>
                  <td className="p-3">
                    <span
                      className={`text-[11px] font-semibold uppercase ${
                        hp.origin === 'reported'
                          ? 'text-success'
                          : hp.origin === 'inferred'
                            ? 'text-warning'
                            : 'text-fg-muted'
                      }`}
                    >
                      {hp.origin}
                    </span>
                  </td>
                  <td className="p-3">{renderPageLinks(profile.documentId, hp.sourcePages)}</td>
                  <td className="p-3 text-fg-secondary">{hp.notes || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      ) : activeTab === 'experiments' ? (
        /* ======================== EXPERIMENTS & METRICS ======================== */
        <div className="space-y-6">
          <Panel className="p-5 space-y-4">
            <h2 className="text-base font-semibold text-fg flex items-center gap-2">
              <FlaskConical className="w-4 h-4 text-primary-text" />
              Experimental Design & Compute Environment
            </h2>
            <p className="text-xs text-fg-secondary leading-relaxed">{profile.experiments.experimentalDesign}</p>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
              <div className="p-3 rounded bg-surface-muted border border-border">
                <div className="text-[10px] text-fg-muted uppercase">Proposed Models</div>
                <div className="text-fg mt-1">{profile.experiments.proposedModels.join(', ') || 'Not reported'}</div>
              </div>
              <div className="p-3 rounded bg-surface-muted border border-border">
                <div className="text-[10px] text-fg-muted uppercase">Baseline Models</div>
                <div className="text-fg mt-1">{profile.experiments.baselineModels.join(', ') || 'Not reported'}</div>
              </div>
              <div className="p-3 rounded bg-surface-muted border border-border">
                <div className="text-[10px] text-fg-muted uppercase">Validation Strategy</div>
                <div className="text-fg mt-1">{profile.experiments.validationStrategy}</div>
              </div>
              <div className="p-3 rounded bg-surface-muted border border-border">
                <div className="text-[10px] text-fg-muted uppercase">Hardware / GPU</div>
                <div className="text-fg mt-1">{profile.experiments.hardwareInfo ?? 'Not reported'}</div>
              </div>
              <div className="p-3 rounded bg-surface-muted border border-border">
                <div className="text-[10px] text-fg-muted uppercase">Random Seed</div>
                <div className="text-fg mt-1">{profile.experiments.randomSeedInfo ?? 'Not reported'}</div>
              </div>
              <div className="p-3 rounded bg-surface-muted border border-border">
                <div className="text-[10px] text-fg-muted uppercase">Code Repository</div>
                <div className="text-fg mt-1 break-all">
                  {profile.experiments.codeRepository ? (
                    <a
                      href={profile.experiments.codeRepository}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-primary-text hover:underline"
                    >
                      {profile.experiments.codeRepository}
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  ) : (
                    'Not reported'
                  )}
                </div>
              </div>
            </div>

            {profile.experiments.statisticalReporting && (
              <div className="text-xs border-t border-border pt-3">
                <span className="font-medium text-fg">Statistical Reporting:</span>{' '}
                <span className="text-fg-secondary">{profile.experiments.statisticalReporting}</span>
              </div>
            )}

            {profile.experiments.ablationStudies.length > 0 && (
              <div className="border-t border-border pt-3 space-y-2">
                <div className="text-xs font-semibold text-fg">Ablation Studies</div>
                {profile.experiments.ablationStudies.map((ab, i) => (
                  <div key={i} className="p-3 rounded bg-surface-muted border border-border text-xs space-y-1">
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-medium text-fg">{ab.description}</span>
                      {renderPageLinks(profile.documentId, ab.sourcePages)}
                    </div>
                    <p className="text-fg-secondary">{ab.outcome}</p>
                  </div>
                ))}
              </div>
            )}
          </Panel>

          {/* Metrics strictly grouped by compatible family */}
          <div className="p-3 rounded-lg border border-border bg-surface-muted/60 text-xs text-fg-secondary">
            Metrics are strictly grouped by compatible metric family (classification, regression, clustering, NLP, vision/segmentation). Incompatible metric families are never compared or plotted on the same axis.
          </div>

          {profile.metrics.length === 0 ? (
            <Panel className="p-6 text-sm text-fg-secondary">No quantitative performance metrics were reported in the extracted evidence.</Panel>
          ) : (
            (Object.entries(metricsByFamily) as Array<[MetricFamily, NormalizedMetric[]]>)
              .filter(([, arr]) => arr.length > 0)
              .map(([family, items]) => {
                const chartRows = items
                  .filter((m) => m.origin !== 'unavailable' && m.numericValue !== null)
                  .map((m) => ({
                    name: `${m.modelName.slice(0, 14)} · ${m.metricLabel}`,
                    value: m.numericValue as number,
                    raw: m.rawValue ?? String(m.numericValue),
                  }));
                return (
                  <Panel key={family} className="p-5 space-y-4">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-fg">{FAMILY_LABELS[family]}</h3>
                      <span className="text-[11px] text-fg-muted">{items.length} entries</span>
                    </div>

                    {chartRows.length > 0 && (
                      <div className="h-56">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={chartRows} margin={{ top: 8, right: 12, left: -12, bottom: 28 }}>
                            <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.08)" />
                            <XAxis dataKey="name" tick={{ fill: '#A3A3A3', fontSize: 10 }} angle={-18} textAnchor="end" />
                            <YAxis tick={{ fill: '#A3A3A3', fontSize: 10 }} />
                            <RechartsTooltip
                              contentStyle={{ background: '#171717', border: '1px solid #493022', borderRadius: 8, fontSize: 12 }}
                            />
                            <Bar dataKey="value" fill={FAMILY_COLORS[family]} radius={[4, 4, 0, 0]} />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    )}

                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs min-w-[640px]">
                        <thead>
                          <tr className="border-b border-border text-fg-secondary">
                            <th className="py-2 pr-3 font-medium">Model</th>
                            <th className="py-2 pr-3 font-medium">Metric</th>
                            <th className="py-2 pr-3 font-medium">Value</th>
                            <th className="py-2 pr-3 font-medium">Origin</th>
                            <th className="py-2 pr-3 font-medium">Dataset</th>
                            <th className="py-2 font-medium">Pages</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                          {items.map((m, i) => (
                            <tr key={i}>
                              <td className="py-2 pr-3 text-fg">{m.modelName}</td>
                              <td className="py-2 pr-3 text-fg-secondary">{m.metricLabel}</td>
                              <td className="py-2 pr-3 font-mono text-fg">
                                {m.origin === 'unavailable' ? 'Unavailable' : (m.rawValue ?? 'Unavailable')}
                              </td>
                              <td className="py-2 pr-3 uppercase text-[10px] text-fg-muted">{m.origin}</td>
                              <td className="py-2 pr-3 text-fg-secondary">{m.datasetName}</td>
                              <td className="py-2">{renderPageLinks(profile.documentId, m.sourcePages)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </Panel>
                );
              })
          )}
        </div>
      ) : (
        /* ======================== REPRODUCIBILITY DASHBOARD ======================== */
        <div className="space-y-6">
          {(() => {
            const meta = REPRO_META[profile.reproducibility.classification];
            const Icon = meta.icon;
            return (
              <div className={`p-5 rounded-xl border ${meta.bg}`}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className={`flex items-center gap-2 text-base font-semibold ${meta.tone}`}>
                    <Icon className="w-5 h-5" />
                    {meta.label}
                  </div>
                  <div className="text-xs font-mono text-fg">
                    {profile.reproducibility.documentedCount} / {profile.reproducibility.totalCriteria} criteria documented
                  </div>
                </div>
                <p className="text-xs text-fg-secondary mt-2 leading-relaxed">{profile.reproducibility.summary}</p>
              </div>
            );
          })()}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {profile.reproducibility.criteria.map((c) => {
              const meta = REPRO_META[c.status];
              const Icon = meta.icon;
              return (
                <Panel key={c.id} className="p-4 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-primary-text shrink-0" />
                      <span className="text-sm font-semibold text-fg">{c.label}</span>
                    </div>
                    <span className={`inline-flex items-center gap-1 text-[11px] font-medium whitespace-nowrap ${meta.tone}`}>
                      <Icon className="w-3.5 h-3.5" />
                      {meta.label}
                    </span>
                  </div>
                  <p className="text-xs text-fg-secondary">{c.evidence}</p>
                  {renderPageLinks(profile.documentId, c.sourcePages)}
                </Panel>
              );
            })}
          </div>

          {profile.reproducibility.missingItems.length > 0 && (
            <Panel className="p-5 space-y-2">
              <div className="text-sm font-semibold text-fg">Missing Items for Full Reproducibility</div>
              <ul className="list-disc list-inside space-y-1 text-xs text-fg-secondary">
                {profile.reproducibility.missingItems.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </Panel>
          )}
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
