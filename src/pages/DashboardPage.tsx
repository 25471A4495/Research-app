import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Activity,
  ArrowRight,
  Brain,
  Briefcase,
  CheckCircle2,
  Compass,
  FileSearch,
  FileText,
  FolderKanban,
  GitCompare,
  GraduationCap,
  Languages,
  Layers,
  MessageSquare,
  Network,
  PenTool,
  Quote,
  Settings,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Upload,
  Workflow,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiClient } from '../services/api.ts';
import type { DashboardData, ResearchCollection } from '../types/research.ts';
import {
  Button,
  ErrorBanner,
  Panel,
  SkeletonRows,
  StatusText,
} from '../components/ui.tsx';
import { formatRelativeTime } from '../utils/format.ts';
import { getModuleAccent } from '../utils/moduleAccents.ts';

export function DashboardPage() {
  const navigate = useNavigate();
  const { account, profile } = useAuth();
  const [checklistDismissed, setChecklistDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('nm_onboarding_dismissed') === '1';
    } catch {
      return false;
    }
  });

  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ['dashboard'],
    queryFn: async () => (await apiClient.get<DashboardData>('/dashboard')).data,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    refetchInterval: (query) => {
      const pending = query.state.data?.stats?.pendingTasks ?? 0;
      return pending > 0 ? 4000 : false;
    },
  });

  const { data: collectionsData, refetch: refetchCollections } = useQuery({
    queryKey: ['collections'],
    queryFn: async () =>
      (await apiClient.get<{ collections: ResearchCollection[] }>('/collections')).data.collections,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
  });

  const firstName = (profile?.displayName || account?.name || 'Researcher').split(' ')[0];

  const welcomeHeader = (
    <div className="relative overflow-hidden rounded-2xl border border-border bg-surface p-6 sm:p-7 flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
      <div
        className="pointer-events-none absolute inset-0"
        aria-hidden="true"
        style={{
          background:
            'radial-gradient(ellipse 65% 110% at 8% 0%, rgba(255, 117, 24, 0.16), transparent 62%), radial-gradient(ellipse 45% 90% at 96% 100%, rgba(255, 170, 51, 0.09), transparent 65%)',
        }}
      />
      <div className="relative min-w-0">
        <p className="text-xs font-medium text-primary-text tracking-wide mb-1.5">
          NAROKA MIND · Beyond Papers. Into Intelligence.
        </p>
        <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-fg">
          Welcome back, {firstName}
        </h1>
        <p className="text-sm text-fg-secondary mt-1.5 max-w-2xl leading-relaxed">
          Live overview of your research papers, structured analyses, active projects, and verified insights.
        </p>
      </div>
      <div className="relative flex items-center gap-2.5 shrink-0 flex-wrap">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            void refetch();
            void refetchCollections();
          }}
          disabled={isFetching}
        >
          <Activity className="w-4 h-4" />
          {isFetching ? 'Syncing...' : 'Refresh'}
        </Button>
        <Button variant="secondary" size="sm" onClick={() => navigate('/chat')}>
          <MessageSquare className="w-4 h-4 text-[#34D399]" />
          Ask Research Chat
        </Button>
        <Button size="sm" onClick={() => navigate('/upload')}>
          <Upload className="w-4 h-4" />
          Upload PDFs
        </Button>
      </div>
    </div>
  );

  if (isLoading) {
    return (
      <div className="space-y-6">
        {welcomeHeader}
        <SkeletonRows rows={6} />
      </div>
    );
  }

  if (
    error ||
    !data ||
    typeof data !== 'object' ||
    !data.stats ||
    typeof data.stats.totalPapers !== 'number'
  ) {
    const errorMessage =
      error instanceof Error
        ? error.message
        : !error
          ? 'Dashboard response format was invalid (missing analytics summary).'
          : 'Unable to load dashboard analytics.';

    if (!error) {
      console.error('[dashboard] Invalid payload received from /api/dashboard:', {
        payloadType: typeof data,
        keys: data && typeof data === 'object' ? Object.keys(data).slice(0, 10) : [],
      });
    }

    return (
      <div className="space-y-6">
        {welcomeHeader}
        <ErrorBanner
          message={errorMessage}
          onRetry={() => void refetch()}
          retrying={isFetching}
        />
      </div>
    );
  }

  const stats = data.stats;
  const topTopics = Array.isArray(data.topTopics) ? data.topTopics : [];
  const publicationsByYear = Array.isArray(data.publicationsByYear) ? data.publicationsByYear : [];
  const recentPapers = Array.isArray(data.recentPapers) ? data.recentPapers : [];
  const recentInsights = Array.isArray(data.recentInsights) ? data.recentInsights : [];
  const recentActivities = Array.isArray(data.recentActivities) ? data.recentActivities : [];
  const activeCollections = stats.collections ?? collectionsData?.length ?? 0;
  const activeProjectsCount = stats.activeProjects ?? 0;

  const metricRows = [
    {
      label: 'Uploaded Papers',
      value: stats.totalPapers,
      sub: stats.pendingTasks > 0 ? `${stats.pendingTasks} processing` : 'All synced',
      icon: FileText,
      accent: getModuleAccent('/upload').color,
      to: '/library',
    },
    {
      label: 'Analyzed Papers',
      value: stats.analyzedPapers,
      sub:
        stats.totalPapers > 0
          ? `${Math.round((stats.analyzedPapers / stats.totalPapers) * 100)}% of library`
          : 'Upload to begin',
      icon: FileSearch,
      accent: getModuleAccent('/analysis').color,
      to: '/analysis',
    },
    {
      label: 'Active Projects',
      value: activeProjectsCount,
      sub:
        activeCollections > 0
          ? `${activeCollections} collections · ${stats.uniqueTopics} topics`
          : `${stats.uniqueTopics} extracted topics`,
      icon: FolderKanban,
      accent: getModuleAccent('/workspace').color,
      to: '/workspace',
    },
    {
      label: 'Saved Insights',
      value: stats.savedInsights,
      sub: `${stats.comparisons} comparisons`,
      icon: Sparkles,
      accent: getModuleAccent('/').color,
      to: '/library?tab=insights',
    },
    {
      label: 'Research Gaps',
      value: stats.researchGaps,
      sub: `${stats.verifiedGaps} verified`,
      icon: Compass,
      accent: getModuleAccent('/gaps').color,
      to: '/gaps',
    },
    {
      label: 'Learning Mastery',
      value: `${stats.averageMastery}%`,
      sub: 'Average paper progress',
      icon: GraduationCap,
      accent: getModuleAccent('/chat').color,
      to: '/learning',
    },
  ];

  const quickActions = [
    {
      title: 'Analyze a Paper',
      desc: 'Inspect structured findings & approve extractions',
      to: '/analysis',
      icon: FileSearch,
    },
    {
      title: 'Compare Studies',
      desc: 'Synthesize 2–5 papers across 9 dimensions',
      to: '/compare',
      icon: GitCompare,
    },
    {
      title: 'Explore Gaps',
      desc: 'Review limitations & open research questions',
      to: '/gaps',
      icon: Compass,
    },
    {
      title: 'UnderstandX AI',
      desc: 'Learn concepts in your preferred language',
      to: '/understandx',
      icon: Languages,
    },
  ];

  const platformModules = [
    { title: 'Research Workspace', desc: 'Projects & notes', to: '/workspace', accentKey: '/workspace', icon: Briefcase },
    { title: 'Writing Studio', desc: 'Draft & export papers', to: '/workspace?tab=writing', accentKey: '/article-generator', icon: PenTool },
    { title: 'Citation Manager', desc: 'APA, IEEE & BibTeX', to: '/workspace?tab=citations', accentKey: '/library', icon: Quote },
    { title: 'Literature Review', desc: 'Multi-paper synthesis', to: '/workspace?tab=review', accentKey: '/compare', icon: FileText },
    { title: 'Evidence Explorer', desc: 'Verify claims & pages', to: '/evidence-explorer', accentKey: '/evidence-explorer', icon: ShieldCheck },
    { title: 'Agent Intelligence', desc: 'Orchestrate AI agents', to: '/agents', accentKey: '/agents', icon: Workflow },
    { title: 'Knowledge Graph', desc: 'Entities & relations', to: '/graph', accentKey: '/graph', icon: Network },
    { title: 'Research Evolution', desc: 'Trends over time', to: '/evolution', accentKey: '/evolution', icon: TrendingUp },
    { title: 'Research Analytics', desc: 'Latency & evaluations', to: '/performance', accentKey: '/performance', icon: Activity },
    { title: 'Learning Assistant', desc: 'Quizzes & mastery', to: '/learning', accentKey: '/learning', icon: GraduationCap },
    { title: 'ML & DL Intelligence', desc: 'Models & benchmarks', to: '/ml-intelligence', accentKey: '/ml-intelligence', icon: Brain },
    { title: 'Multidisciplinary AI', desc: 'Cross-domain synthesis', to: '/multidisciplinary', accentKey: '/multidisciplinary', icon: Layers },
    { title: 'Research Library', desc: 'Papers & insights', to: '/library', accentKey: '/library', icon: FolderKanban },
    { title: 'Profile & Settings', desc: 'Theme, language & data', to: '/settings', accentKey: '/settings', icon: Settings },
  ];

  const analysisPct =
    stats.totalPapers > 0 ? Math.round((stats.analyzedPapers / stats.totalPapers) * 100) : 0;

  const onboardingSteps = [
    { label: 'Upload a PDF', done: stats.totalPapers > 0, to: '/upload' },
    { label: 'Complete analysis', done: stats.analyzedPapers > 0, to: '/analysis' },
    { label: 'Ask Research Chat & save insight', done: stats.savedInsights > 0, to: '/chat' },
    { label: 'Compare 2+ papers', done: stats.comparisons > 0, to: '/compare' },
  ];
  const onboardingDoneCount = onboardingSteps.filter((s) => s.done).length;
  const showProgressChecklist =
    stats.totalPapers > 0 && onboardingDoneCount < onboardingSteps.length && !checklistDismissed;

  const dismissChecklist = () => {
    setChecklistDismissed(true);
    try {
      localStorage.setItem('nm_onboarding_dismissed', '1');
    } catch {
      // ignore storage errors
    }
  };

  return (
    <div className="space-y-7">
      {welcomeHeader}

      {/* New-user Quick Start promoted above KPIs when library is empty */}
      {stats.totalPapers === 0 && (
        <Panel className="p-6 sm:p-7 space-y-6 border-primary/35">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-border pb-5">
            <div className="space-y-1 max-w-2xl">
              <p className="text-xs font-medium text-primary-text tracking-wide">
                Getting Started · 3 Simple Steps
              </p>
              <h2 className="font-display text-xl font-semibold text-fg">
                Your research workspace is ready
              </h2>
              <p className="text-sm text-fg-secondary leading-relaxed">
                Upload your first academic PDF—or discover papers from arXiv, Crossref, OpenAlex, and PubMed—to unlock page-grounded AI chat, comparisons, and gap detection.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0 flex-wrap">
              <Button onClick={() => navigate('/upload')}>
                <Upload className="w-4 h-4" />
                Upload First Paper
              </Button>
              <Button variant="outline" onClick={() => navigate('/integrations')}>
                Discover Papers
              </Button>
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <button
              type="button"
              onClick={() => navigate('/upload')}
              className="group text-left p-4 rounded-xl border border-primary/40 bg-surface-elevated hover:border-primary transition-colors cursor-pointer space-y-2"
            >
              <div className="flex items-center justify-between text-xs">
                <span className="font-mono font-semibold text-primary-text">STEP 01</span>
                <Upload className="w-4 h-4 text-primary" aria-hidden="true" />
              </div>
              <div className="text-sm font-semibold text-fg">Upload or import papers</div>
              <p className="text-xs text-fg-secondary leading-relaxed">
                Pages are extracted, section-chunked, and embedded for hybrid vector search.
              </p>
            </button>
            <button
              type="button"
              onClick={() => navigate('/analysis')}
              className="group text-left p-4 rounded-xl border border-border bg-surface hover:border-primary/40 hover:bg-surface-elevated transition-colors cursor-pointer space-y-2"
            >
              <div className="flex items-center justify-between text-xs">
                <span className="font-mono font-semibold text-fg-muted">STEP 02</span>
                <FileSearch className="w-4 h-4 text-fg-secondary group-hover:text-primary transition-colors" aria-hidden="true" />
              </div>
              <div className="text-sm font-semibold text-fg">Review analysis &amp; gaps</div>
              <p className="text-xs text-fg-secondary leading-relaxed">
                Inspect structured methodology, results, limitations, and evidence-backed gaps.
              </p>
            </button>
            <button
              type="button"
              onClick={() => navigate('/chat')}
              className="group text-left p-4 rounded-xl border border-border bg-surface hover:border-primary/40 hover:bg-surface-elevated transition-colors cursor-pointer space-y-2"
            >
              <div className="flex items-center justify-between text-xs">
                <span className="font-mono font-semibold text-fg-muted">STEP 03</span>
                <MessageSquare className="w-4 h-4 text-fg-secondary group-hover:text-primary transition-colors" aria-hidden="true" />
              </div>
              <div className="text-sm font-semibold text-fg">Chat, compare &amp; draft</div>
              <p className="text-xs text-fg-secondary leading-relaxed">
                Click inline citations to jump to PDF pages, save insights, or build a 9-section literature review.
              </p>
            </button>
          </div>
        </Panel>
      )}

      {/* Dismissible next-steps checklist for active new researchers */}
      {showProgressChecklist && (
        <Panel className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-primary/25">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
            <span className="font-medium text-fg whitespace-nowrap">
              Next steps ({onboardingDoneCount}/{onboardingSteps.length})
            </span>
            {onboardingSteps.map((step) => (
              <button
                key={step.label}
                type="button"
                onClick={() => navigate(step.to)}
                className={`inline-flex items-center gap-1.5 cursor-pointer ${
                  step.done ? 'text-success line-through opacity-80' : 'text-fg-secondary hover:text-primary-text'
                }`}
              >
                <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 ${step.done ? 'text-success' : 'text-fg-muted'}`} />
                {step.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={dismissChecklist}
            aria-label="Dismiss next steps checklist"
            className="self-end sm:self-center p-1 text-fg-muted hover:text-fg cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </Panel>
      )}

      {/* Flat single-elevation interactive KPI grid (real database metrics) */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-4">
        {metricRows.map((m) => {
          const Icon = m.icon;
          return (
            <button
              key={m.label}
              type="button"
              onClick={() => navigate(m.to)}
              aria-label={`${m.label}: ${m.value}. ${m.sub}. Open view`}
              className="group text-left bg-surface border border-border rounded-xl nm-card p-4 flex flex-col justify-between transition-[border-color,background-color] duration-150 hover:border-primary/45 hover:bg-surface-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary cursor-pointer"
            >
              <div className="flex items-center justify-between gap-2 w-full">
                <div className="text-xs font-medium text-fg-secondary truncate">{m.label}</div>
                <Icon
                  className="w-4 h-4 shrink-0 opacity-85 transition-transform duration-150 group-hover:scale-110"
                  style={{ color: m.accent }}
                  aria-hidden="true"
                />
              </div>
              <div className="font-mono tabular-nums text-2xl font-semibold text-fg mt-2.5">
                {m.value}
              </div>
              <div className="text-xs text-fg-muted mt-1 flex items-center justify-between gap-1 w-full">
                <span className="truncate">{m.sub}</span>
                <ArrowRight className="w-3 h-3 shrink-0 opacity-0 -translate-x-0.5 group-hover:opacity-100 group-hover:translate-x-0 text-primary transition-all" aria-hidden="true" />
              </div>
            </button>
          );
        })}
      </div>

      {/* Quick Actions Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        {quickActions.map((qa) => {
          const Icon = qa.icon;
          const accent = getModuleAccent(qa.to);
          return (
            <button
              key={qa.to}
              type="button"
              onClick={() => navigate(qa.to)}
              className="group text-left p-4 rounded-xl bg-surface border border-border hover:bg-surface-elevated hover:border-primary/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary transition-[background-color,border-color,transform] duration-150 flex items-start gap-3 cursor-pointer nm-card"
            >
              <div
                className="w-9 h-9 rounded-lg border flex items-center justify-center shrink-0 transition-transform duration-150 group-hover:scale-105"
                style={{
                  color: accent.color,
                  backgroundColor: accent.subtleBg,
                  borderColor: accent.borderColor,
                }}
              >
                <Icon className="w-4 h-4" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-fg flex items-center justify-between gap-2">
                  <span className="truncate">{qa.title}</span>
                  <ArrowRight className="w-3.5 h-3.5 text-fg-muted group-hover:text-primary transition-colors shrink-0" />
                </div>
                <p className="text-xs text-fg-muted mt-0.5 line-clamp-1">{qa.desc}</p>
              </div>
            </button>
          );
        })}
      </div>

      {/* Compact Workspace & Intelligence Modules Launcher */}
      <section aria-label="Research modules">
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-display text-sm font-semibold text-fg">
            Workspaces &amp; Intelligence Modules
          </h2>
          <span className="text-xs text-fg-muted">Direct access to live tools</span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-7 gap-2.5">
          {platformModules.map((mod) => {
            const Icon = mod.icon;
            const accent = getModuleAccent(mod.accentKey);
            return (
              <button
                key={mod.to}
                type="button"
                onClick={() => navigate(mod.to)}
                className="group text-left p-3 rounded-xl bg-surface border border-border hover:bg-surface-elevated hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary transition-[background-color,border-color] duration-150 flex flex-col gap-1.5 cursor-pointer nm-card"
              >
                <Icon
                  className="w-4 h-4 shrink-0 transition-transform duration-150 group-hover:scale-110"
                  style={{ color: accent.color }}
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <div className="text-xs font-medium text-fg truncate">{mod.title}</div>
                  <div className="text-[11px] text-fg-muted truncate">{mod.desc}</div>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {stats.totalPapers === 0 ? null : (
        <>
          {/* Charts & Research Progress Row */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <Panel className="lg:col-span-5 p-6">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h2 className="font-display text-base font-semibold text-fg">
                    Top Research Topics
                  </h2>
                  <p className="text-xs text-fg-muted mt-0.5">Frequency across analyzed papers</p>
                </div>
                <button
                  type="button"
                  onClick={() => navigate('/graph')}
                  className="text-xs font-medium text-primary-text hover:underline cursor-pointer"
                >
                  Open Graph
                </button>
              </div>
              {topTopics.length === 0 ? (
                <p className="text-sm text-fg-muted py-12 text-center">
                  Topics appear automatically after papers finish analysis.
                </p>
              ) : (
                <div className="h-60">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={topTopics} layout="vertical" margin={{ left: 6, right: 16 }}>
                      <CartesianGrid
                        strokeDasharray="3 3"
                        stroke="var(--rm-chart-grid)"
                        horizontal={false}
                      />
                      <XAxis
                        type="number"
                        allowDecimals={false}
                        tick={{ fontSize: 11, fill: 'var(--rm-chart-axis)' }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <YAxis
                        type="category"
                        dataKey="topic"
                        width={126}
                        tick={{ fontSize: 11, fill: 'var(--rm-chart-axis)' }}
                        axisLine={false}
                        tickLine={false}
                        tickFormatter={(v: string) => (v.length > 17 ? v.slice(0, 16) + '…' : v)}
                      />
                      <Tooltip cursor={{ fill: 'var(--rm-primary-subtle)' }} />
                      <Bar dataKey="count" name="Papers" fill="var(--rm-primary)" radius={[0, 4, 4, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </Panel>

            <Panel className="lg:col-span-4 p-6">
              <div className="flex items-center justify-between mb-4">
                <div>
                  <h2 className="font-display text-base font-semibold text-fg">
                    Publication Timeline
                  </h2>
                  <p className="text-xs text-fg-muted mt-0.5">Extracted publication years</p>
                </div>
                <button
                  type="button"
                  onClick={() => navigate('/evolution')}
                  className="text-xs font-medium text-primary-text hover:underline cursor-pointer"
                >
                  Evolution
                </button>
              </div>
              {publicationsByYear.length === 0 ? (
                <p className="text-sm text-fg-muted py-12 text-center">
                  No publication years detected yet.
                </p>
              ) : (
                <div className="h-60">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={publicationsByYear} margin={{ left: -16, right: 8 }}>
                      <CartesianGrid
                        strokeDasharray="3 3"
                        stroke="var(--rm-chart-grid)"
                        vertical={false}
                      />
                      <XAxis
                        dataKey="year"
                        tick={{ fontSize: 11, fill: 'var(--rm-chart-axis)' }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <YAxis
                        allowDecimals={false}
                        tick={{ fontSize: 11, fill: 'var(--rm-chart-axis)' }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <Tooltip cursor={{ fill: 'var(--rm-secondary-subtle)' }} />
                      <Bar dataKey="count" name="Papers" fill="var(--rm-secondary)" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </Panel>

            {/* Research Progress Panel */}
            <Panel className="lg:col-span-3 p-6 flex flex-col justify-between space-y-5">
              <div>
                <h2 className="font-display text-base font-semibold text-fg">Research Progress</h2>
                <p className="text-xs text-fg-muted mt-0.5">Live pipeline & study completion</p>
              </div>
              <div className="space-y-4">
                <div>
                  <div className="flex items-center justify-between text-xs mb-1.5">
                    <span className="text-fg-secondary">Analysis Pipeline</span>
                    <span className="font-mono tabular-nums text-fg font-medium">{analysisPct}%</span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-surface-muted overflow-hidden">
                    <div
                      className="h-full rounded-full transition-[width] duration-300"
                      style={{
                        width: `${analysisPct}%`,
                        background: 'var(--rm-btn-gradient)',
                      }}
                    />
                  </div>
                </div>
                <div>
                  <div className="flex items-center justify-between text-xs mb-1.5">
                    <span className="text-fg-secondary">Study Mastery</span>
                    <span className="font-mono tabular-nums text-fg font-medium">
                      {stats.averageMastery}%
                    </span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-surface-muted overflow-hidden">
                    <div
                      className="h-full rounded-full bg-secondary transition-[width] duration-300"
                      style={{ width: `${Math.min(100, stats.averageMastery)}%` }}
                    />
                  </div>
                </div>
                <div className="pt-2 border-t border-border space-y-1 text-xs">
                  <button
                    type="button"
                    onClick={() => navigate('/upload')}
                    className="w-full flex justify-between items-center py-1 px-1.5 -mx-1.5 rounded-md hover:bg-surface-hover transition-colors cursor-pointer"
                  >
                    <span className="text-fg-muted">Pending tasks</span>
                    <span className="font-mono tabular-nums text-fg">{stats.pendingTasks}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate('/upload')}
                    className="w-full flex justify-between items-center py-1 px-1.5 -mx-1.5 rounded-md hover:bg-surface-hover transition-colors cursor-pointer"
                  >
                    <span className="text-fg-muted">Failed tasks</span>
                    <span className="font-mono tabular-nums text-fg">{stats.failedTasks}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate('/gaps')}
                    className="w-full flex justify-between items-center py-1 px-1.5 -mx-1.5 rounded-md hover:bg-surface-hover transition-colors cursor-pointer"
                  >
                    <span className="text-fg-muted">Verified gaps</span>
                    <span className="font-mono tabular-nums text-fg">
                      {stats.verifiedGaps} / {stats.researchGaps}
                    </span>
                  </button>
                </div>
              </div>
              <Button variant="outline" size="sm" onClick={() => navigate('/learning')}>
                Open Learning Mode
              </Button>
            </Panel>
          </div>

          {/* Recently Accessed / Uploaded Papers Table */}
          <Panel className="overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-border">
              <h2 className="font-display text-base font-semibold text-fg">
                Recently Accessed Papers
              </h2>
              <button
                type="button"
                onClick={() => navigate('/library')}
                className="text-xs font-medium text-primary-text hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                Open Library <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-surface-muted/60 text-xs text-fg-muted border-b border-border">
                  <tr>
                    <th className="py-2.5 px-6 font-medium">Paper</th>
                    <th className="py-2.5 px-4 font-medium">Year</th>
                    <th className="py-2.5 px-4 font-medium">Pages</th>
                    <th className="py-2.5 px-4 font-medium">Status</th>
                    <th className="py-2.5 px-4 font-medium">Review</th>
                    <th className="py-2.5 px-6 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {recentPapers.map((paper) => (
                    <tr
                      key={paper.id}
                      className="hover:bg-surface-hover/50 transition-colors"
                    >
                      <td className="py-3 px-6 max-w-md">
                        <div className="font-medium text-fg truncate">{paper.title}</div>
                        <div className="text-xs text-fg-muted truncate mt-0.5">
                          {Array.isArray(paper.authors) && paper.authors.length > 0
                            ? paper.authors.slice(0, 3).join(', ')
                            : paper.originalFilename}
                        </div>
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-xs text-fg-secondary">
                        {paper.publicationYear ?? '—'}
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-xs text-fg-secondary">
                        {paper.pageCount || '—'}
                      </td>
                      <td className="py-3 px-4">
                        <StatusText status={paper.status} />
                      </td>
                      <td className="py-3 px-4">
                        <StatusText status={paper.reviewStatus} />
                      </td>
                      <td className="py-3 px-6 text-right">
                        <button
                          type="button"
                          onClick={() => navigate(`/analysis?doc=${paper.id}`)}
                          disabled={paper.status !== 'completed'}
                          className="text-xs font-medium text-primary-text hover:underline disabled:opacity-40 disabled:pointer-events-none cursor-pointer"
                        >
                          Open
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>

          {/* Bottom split: Saved Insights + Recent Activity */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <Panel className="p-6">
              <div className="flex items-center justify-between mb-4">
                <h2 className="font-display text-base font-semibold text-fg">
                  Saved Research Insights
                </h2>
                <button
                  type="button"
                  onClick={() => navigate('/library?tab=insights')}
                  className="text-xs font-medium text-primary-text hover:underline cursor-pointer"
                >
                  Manage
                </button>
              </div>
              {recentInsights.length === 0 ? (
                <p className="text-sm text-fg-muted py-6">
                  No insights saved yet. Save key findings from Analysis, Comparison, or Research Gaps.
                </p>
              ) : (
                <div className="divide-y divide-border">
                  {recentInsights.map((ins) => (
                    <button
                      key={ins.id}
                      type="button"
                      onClick={() =>
                        navigate(ins.documentId ? `/analysis?doc=${ins.documentId}` : '/library?tab=insights')
                      }
                      className="w-full text-left py-3.5 px-2 -mx-2 rounded-lg first:mt-0 hover:bg-surface-hover/60 transition-colors cursor-pointer block"
                    >
                      <div className="text-sm font-medium text-fg">{ins.title}</div>
                      <p className="text-xs text-fg-secondary mt-1 line-clamp-2 leading-relaxed">
                        {ins.content}
                      </p>
                      <div className="text-xs text-fg-muted mt-1.5 capitalize">
                        {ins.category} · {formatRelativeTime(ins.createdAt)}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </Panel>

            <Panel className="p-6">
              <div className="flex items-center justify-between mb-4">
                <h2 className="font-display text-base font-semibold text-fg">Recent Activity</h2>
                <button
                  type="button"
                  onClick={() => navigate('/upload')}
                  className="text-xs font-medium text-primary-text hover:underline cursor-pointer"
                >
                  Queue
                </button>
              </div>
              {recentActivities.length === 0 ? (
                <p className="text-sm text-fg-muted py-6">No recent activity recorded yet.</p>
              ) : (
                <div className="divide-y divide-border">
                  {recentActivities.slice(0, 6).map((act) => (
                    <button
                      key={act.id}
                      type="button"
                      onClick={() => {
                        if (act.actionType.startsWith('agent_task_')) navigate('/agents');
                        else if (act.actionType.startsWith('project_')) navigate('/workspace');
                        else if (act.documentId) navigate(`/analysis?doc=${act.documentId}`);
                        else navigate('/upload');
                      }}
                      className="w-full text-left py-3 px-2 -mx-2 rounded-lg hover:bg-surface-hover/60 transition-colors flex items-start justify-between gap-4 cursor-pointer"
                    >
                      <span className="text-sm text-fg-secondary leading-snug">
                        {act.description}
                      </span>
                      <span className="text-xs text-fg-muted whitespace-nowrap shrink-0 tabular-nums font-mono">
                        {formatRelativeTime(act.createdAt)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </Panel>
          </div>
        </>
      )}
    </div>
  );
}
