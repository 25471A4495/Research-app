import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  CheckCircle2,
  Cpu,
  Database,
  Play,
  RefreshCw,
  ShieldAlert,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { toast } from 'sonner';
import { apiClient } from '../services/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { Button, ErrorBanner, PageHeader, Panel, SkeletonRows } from '../components/ui.tsx';
import { formatRelativeTime } from '../utils/format.ts';

interface AdminDiagnosticsResponse {
  checkedAt: string;
  schema: {
    ok: boolean;
    dashboardSchemaOk: boolean;
    missingColumnCount: number;
    missingColumns: string[];
    hasDocumentsPrimaryDiscipline: boolean;
    tableCount: number;
    latencyMs: number;
    pool: { total: number; idle: number; waiting: number };
  };
  rag: {
    totalChunks: number;
    embeddedChunks: number;
    embeddingCoveragePct: number;
  };
  ai: {
    configured: boolean;
    circuitBreaker: { name: string; state: string; failures: number; cooldownRemainingMs: number };
    modelCooldowns: Record<string, number>;
    router: { activeTier: string; routes: Array<{ task: string; primary: string; fallback: string }> };
  };
  queue: { running: number; queued: number; maxConcurrency: number };
  uptimeSeconds: number;
  memoryMb: number;
}

interface PerfMetricsResponse {
  metrics: {
    windowMinutes: number;
    totalEvents: number;
    api: { count: number; avgMs: number; p50Ms: number; p95Ms: number; errorRatePct: number };
    llm: {
      count: number;
      avgMs: number;
      p50Ms: number;
      p95Ms: number;
      avgTtftMs: number;
      errorRatePct: number;
      fallbackRatePct: number;
      estimatedCostUsd: number;
      totalInputTokensEst: number;
      totalOutputTokensEst: number;
    };
    retrieval: { count: number; avgMs: number; p95Ms: number; cacheHitRatePct: number };
    db: { count: number; avgMs: number; p95Ms: number };
    modelBreakdown: Array<{
      model: string;
      calls: number;
      avgMs: number;
      errorCount: number;
      costUsd: number;
    }>;
    recentEvents: Array<{
      requestId: string;
      category: string;
      operation: string;
      model: string | null;
      latencyMs: number;
      ttftMs: number | null;
      cacheHit: boolean;
      status: string;
      createdAt: string;
    }>;
    latencySeries: Array<{ label: string; apiMs: number; llmMs: number; retrievalMs: number }>;
  };
  cache: {
    overallHitRatePct: number;
    totalHits: number;
    totalMisses: number;
    caches: Array<{
      name: string;
      entries: number;
      maxEntries: number;
      hits: number;
      misses: number;
      hitRatePct: number;
    }>;
  };
  router: {
    activeTier: string;
    routes: Array<{ task: string; primary: string; fallback: string }>;
  };
  circuitBreaker: {
    name: string;
    state: string;
    failures: number;
    cooldownRemainingMs: number;
  };
  queue: { running: number; queued: number; maxConcurrency: number };
  jobs: Array<{
    jobUid: string;
    jobType: string;
    status: string;
    progress: number;
    stage: string;
    attempts: number;
    errorMessage: string | null;
    createdAt: string;
  }>;
  uptimeSeconds: number;
  memoryMb: number;
}

interface EvalRunRow {
  id: number;
  runName: string;
  mode: string;
  modelSummary: string;
  totalCases: number;
  passedCases: number;
  avgCorrectness: number;
  avgCitationPrecision: number;
  avgFaithfulness: number;
  avgRetrievalRelevance: number;
  hallucinationRate: number;
  avgLanguageQuality: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
  createdAt: string;
  results: Array<{
    id: string;
    category: string;
    prompt: string;
    language: string;
    passed: boolean;
    latencyMs: number;
    correctnessScore: number;
    citationPrecision: number;
    faithfulnessScore: number;
    hallucinationFlag: boolean;
    notes: string;
  }>;
}

export function PerformancePage() {
  const { account } = useAuth();
  const isAdmin = account?.role === 'admin';
  const queryClient = useQueryClient();
  const [windowMinutes, setWindowMinutes] = useState(60);
  const [runningEval, setRunningEval] = useState<'retrieval_only' | 'live' | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<number | null>(null);

  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ['perf-metrics', windowMinutes],
    queryFn: async () =>
      (await apiClient.get<PerfMetricsResponse>(`/perf/metrics?windowMinutes=${windowMinutes}`)).data,
  });

  const { data: diagnostics, refetch: refetchDiagnostics, isFetching: diagnosticsFetching } = useQuery({
    queryKey: ['admin-diagnostics'],
    enabled: isAdmin,
    retry: false,
    queryFn: async () =>
      (await apiClient.get<AdminDiagnosticsResponse>('/perf/diagnostics')).data,
  });

  const { data: evalData, refetch: refetchEval } = useQuery({
    queryKey: ['perf-eval-runs'],
    queryFn: async () =>
      (
        await apiClient.get<{
          runs: EvalRunRow[];
          thresholds: Record<string, number>;
          datasetSize: number;
        }>('/perf/eval/runs')
      ).data,
  });

  const handleRunEval = async (mode: 'retrieval_only' | 'live') => {
    setRunningEval(mode);
    try {
      const res = await apiClient.post<{ run: EvalRunRow }>('/perf/eval/run', { mode });
      setSelectedRunId(res.data.run.id);
      await refetchEval();
      await queryClient.invalidateQueries({ queryKey: ['perf-metrics'] });
      toast.success(
        `Evaluation complete: ${res.data.run.passedCases}/${res.data.run.totalCases} passed.`
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Evaluation run failed.');
    } finally {
      setRunningEval(null);
    }
  };

  const handleClearCache = async () => {
    try {
      await apiClient.post('/perf/cache/clear');
      await refetch();
      toast.success('Your cached retrieval and explanation entries were cleared.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to clear cache.');
    }
  };

  const handleCancelJob = async (jobUid: string) => {
    try {
      await apiClient.post(`/perf/jobs/${jobUid}/cancel`);
      await refetch();
      toast.success('Cancellation requested.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not cancel job.');
    }
  };

  const evalRuns = evalData?.runs ?? [];
  const activeRun = evalRuns.find((r) => r.id === selectedRunId) ?? evalRuns[0] ?? null;

  if (isLoading) return <SkeletonRows rows={8} />;
  if (error || !data) {
    return (
      <ErrorBanner
        message={error instanceof Error ? error.message : 'Failed to load performance dashboard.'}
        onRetry={() => refetch()}
      />
    );
  }

  const { metrics, cache, router, circuitBreaker, queue, jobs } = data;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Performance & AI Evaluation"
        description="Real-time latency telemetry, model routing, cache isolation metrics, background job queue health, and regression evaluation benchmarks."
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            <select
              value={windowMinutes}
              onChange={(e) => setWindowMinutes(Number(e.target.value))}
              className="px-3 py-1.5 text-xs rounded-lg border border-border-strong bg-surface text-fg"
            >
              <option value={15}>Last 15 min</option>
              <option value={60}>Last 1 hour</option>
              <option value={360}>Last 6 hours</option>
              <option value={1440}>Last 24 hours</option>
            </select>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                void refetch();
                if (isAdmin) void refetchDiagnostics();
              }}
              loading={isFetching || diagnosticsFetching}
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </Button>
          </div>
        }
      />

      {/* Admin-Only Deep DB & AI Health Diagnostics */}
      {isAdmin && diagnostics && (
        <Panel className="p-5 space-y-4 border-primary/30">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-sm font-semibold text-fg flex items-center gap-2">
                {diagnostics.schema.dashboardSchemaOk && diagnostics.ai.configured ? (
                  <CheckCircle2 className="w-4 h-4 text-success" />
                ) : (
                  <ShieldAlert className="w-4 h-4 text-warning" />
                )}
                Admin System Diagnostics — DB Schema &amp; AI Health
              </h2>
              <p className="text-[11px] text-fg-muted mt-0.5">
                Visible only to administrators · Last checked {formatRelativeTime(diagnostics.checkedAt)}
              </p>
            </div>
            <span
              className={`px-2.5 py-1 rounded-md text-[11px] font-mono font-medium border ${
                diagnostics.schema.dashboardSchemaOk
                  ? 'border-success/30 bg-success-subtle text-success'
                  : 'border-warning-border bg-warning-subtle text-warning'
              }`}
            >
              {diagnostics.schema.dashboardSchemaOk
                ? 'SCHEMA OK'
                : `DEGRADED (${diagnostics.schema.missingColumnCount} MISSING)`}
            </span>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <div className="p-3 rounded-lg bg-surface-muted border border-border space-y-0.5">
              <div className="text-[11px] text-fg-muted">Database Latency &amp; Tables</div>
              <div className="font-mono font-semibold text-fg">
                {diagnostics.schema.latencyMs} ms · {diagnostics.schema.tableCount} tables
              </div>
              <div className="text-[10px] text-fg-muted font-mono">
                pool {diagnostics.schema.pool.idle}/{diagnostics.schema.pool.total} idle
              </div>
            </div>
            <div className="p-3 rounded-lg bg-surface-muted border border-border space-y-0.5">
              <div className="text-[11px] text-fg-muted">RAG Vector Coverage</div>
              <div className="font-mono font-semibold text-fg">
                {diagnostics.rag.embeddingCoveragePct}% ({diagnostics.rag.embeddedChunks}/{diagnostics.rag.totalChunks})
              </div>
              <div className="text-[10px] text-fg-muted">child chunks embedded</div>
            </div>
            <div className="p-3 rounded-lg bg-surface-muted border border-border space-y-0.5">
              <div className="text-[11px] text-fg-muted">Gemini Circuit Breaker</div>
              <div className="font-mono font-semibold uppercase text-fg">
                {diagnostics.ai.circuitBreaker.state} ({diagnostics.ai.circuitBreaker.failures} fails)
              </div>
              <div className="text-[10px] text-fg-muted">
                {diagnostics.ai.configured ? 'API key configured' : 'API key missing'}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-surface-muted border border-border space-y-0.5">
              <div className="text-[11px] text-fg-muted">Active Model Cooldowns</div>
              <div className="font-mono font-semibold text-fg">
                {Object.keys(diagnostics.ai.modelCooldowns).length === 0
                  ? 'None'
                  : Object.entries(diagnostics.ai.modelCooldowns)
                      .map(([m, ms]) => `${m} (${Math.ceil(ms / 1000)}s)`)
                      .join(', ')}
              </div>
              <div className="text-[10px] text-fg-muted">
                primary_discipline: {diagnostics.schema.hasDocumentsPrimaryDiscipline ? 'present' : 'compat fallback'}
              </div>
            </div>
          </div>

          {diagnostics.schema.missingColumns.length > 0 && (
            <div className="p-3 rounded-lg border border-warning-border bg-warning-subtle text-xs text-warning space-y-1">
              <div className="font-medium flex items-center gap-1.5">
                <XCircle className="w-3.5 h-3.5 shrink-0" />
                Missing database column(s) — app is running in safe backward-compatible mode:
              </div>
              <div className="font-mono text-[11px] break-all">
                {diagnostics.schema.missingColumns.join(', ')}
              </div>
              <div className="text-[11px] opacity-90">
                Apply the corresponding migration with a DB admin role (e.g. docs/migrations/009_add_documents_primary_discipline.sql).
              </div>
            </div>
          )}
        </Panel>
      )}

      {/* Primary KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-4">
        <KpiCard
          label="API Avg / P95"
          value={`${metrics.api.avgMs} ms`}
          sub={`P50 ${metrics.api.p50Ms} · P95 ${metrics.api.p95Ms} ms`}
        />
        <KpiCard
          label="LLM Avg / TTFT"
          value={`${metrics.llm.avgMs} ms`}
          sub={`TTFT ${metrics.llm.avgTtftMs} ms · ${metrics.llm.count} calls`}
        />
        <KpiCard
          label="RAG Retrieval"
          value={`${metrics.retrieval.avgMs} ms`}
          sub={`P95 ${metrics.retrieval.p95Ms} ms`}
        />
        <KpiCard
          label="DB Avg / P95"
          value={`${metrics.db.avgMs} ms`}
          sub={`P95 ${metrics.db.p95Ms} ms`}
        />
        <KpiCard
          label="Cache Hit Rate"
          value={`${cache.overallHitRatePct}%`}
          sub={`${cache.totalHits} hits / ${cache.totalMisses} misses`}
        />
        <KpiCard
          label="Est. API Cost"
          value={`$${metrics.llm.estimatedCostUsd.toFixed(4)}`}
          sub={`Err ${metrics.api.errorRatePct}% · Fallback ${metrics.llm.fallbackRatePct}%`}
        />
      </div>

      {/* Latency Chart & Health Snapshot */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <Panel className="lg:col-span-8 p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-fg flex items-center gap-2">
              <Activity className="w-4 h-4 text-primary-text" />
              Latency Trend (ms)
            </h2>
            <span className="text-xs text-fg-muted font-mono">
              {metrics.totalEvents} events tracked
            </span>
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={metrics.latencySeries}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--rm-chart-grid)" />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: 'var(--rm-chart-axis)' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 11, fill: 'var(--rm-chart-axis)' }} axisLine={false} tickLine={false} />
                <Tooltip />
                <Area type="monotone" dataKey="llmMs" name="LLM (ms)" stroke="var(--rm-primary)" fill="var(--rm-primary)" fillOpacity={0.18} />
                <Area type="monotone" dataKey="retrievalMs" name="Retrieval (ms)" stroke="var(--rm-secondary)" fill="var(--rm-secondary)" fillOpacity={0.15} />
                <Area type="monotone" dataKey="apiMs" name="API (ms)" stroke="var(--rm-chart-axis)" fill="var(--rm-chart-axis)" fillOpacity={0.09} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Panel>

        <Panel className="lg:col-span-4 p-5 space-y-4">
          <h2 className="font-display text-sm font-semibold text-fg flex items-center gap-2">
            <Cpu className="w-4 h-4 text-primary-text" />
            System Reliability
          </h2>
          <div className="space-y-2.5 text-xs">
            <div className="flex justify-between py-2 border-b border-border">
              <span className="text-fg-muted">Circuit Breaker</span>
              <span className="font-mono font-medium uppercase text-fg">
                {circuitBreaker.state} ({circuitBreaker.failures} fails)
              </span>
            </div>
            <div className="flex justify-between py-2 border-b border-border">
              <span className="text-fg-muted">Background Queue</span>
              <span className="font-mono text-fg">
                {queue.running} running · {queue.queued} queued (max {queue.maxConcurrency})
              </span>
            </div>
            <div className="flex justify-between py-2 border-b border-border">
              <span className="text-fg-muted">Server Uptime</span>
              <span className="font-mono text-fg">
                {Math.floor(data.uptimeSeconds / 60)}m {data.uptimeSeconds % 60}s
              </span>
            </div>
            <div className="flex justify-between py-2">
              <span className="text-fg-muted">Process RSS Memory</span>
              <span className="font-mono text-fg">{data.memoryMb} MB</span>
            </div>
          </div>

          <Button variant="outline" size="sm" onClick={handleClearCache} className="w-full">
            <Trash2 className="w-3.5 h-3.5" />
            Clear My Scoped Caches
          </Button>
        </Panel>
      </div>

      {/* Cache & Model Router Tables */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Panel className="p-5 space-y-3">
          <h2 className="font-display text-sm font-semibold text-fg flex items-center gap-2">
            <Database className="w-4 h-4 text-primary-text" />
            Tenant-Scoped Cache Breakdown
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-fg-muted border-b border-border">
                  <th className="py-2 font-medium">Cache</th>
                  <th className="py-2 font-medium">Entries</th>
                  <th className="py-2 font-medium">Hits / Miss</th>
                  <th className="py-2 font-medium text-right">Hit Rate</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {cache.caches.map((c) => (
                  <tr key={c.name}>
                    <td className="py-2 font-mono text-fg">{c.name}</td>
                    <td className="py-2 font-mono text-fg-secondary">
                      {c.entries} / {c.maxEntries}
                    </td>
                    <td className="py-2 font-mono text-fg-secondary">
                      {c.hits} / {c.misses}
                    </td>
                    <td className="py-2 font-mono text-right font-semibold text-fg">
                      {c.hitRatePct}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>

        <Panel className="p-5 space-y-3">
          <h2 className="font-display text-sm font-semibold text-fg">
            Intelligent Model Routing Policy
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-fg-muted border-b border-border">
                  <th className="py-2 font-medium">Task Class</th>
                  <th className="py-2 font-medium">Primary</th>
                  <th className="py-2 font-medium">Fallback</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {router.routes.map((r) => (
                  <tr key={r.task}>
                    <td className="py-2 font-mono text-fg">{r.task}</td>
                    <td className="py-2 font-mono text-primary-text">{r.primary}</td>
                    <td className="py-2 font-mono text-fg-secondary">{r.fallback}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      </div>

      {/* AI Quality Evaluation Suite */}
      <Panel className="p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-fg">
              AI Quality Evaluation & Regression Suite ({evalData?.datasetSize ?? 8} Cases)
            </h2>
            <p className="text-xs text-fg-muted mt-0.5">
              Tests factual, complex technical, Telugu-English code-switch, Hindi, Spanish, paper, multi-doc comparison, and insufficient-evidence queries.
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <Button
              variant="outline"
              size="sm"
              loading={runningEval === 'retrieval_only'}
              disabled={Boolean(runningEval)}
              onClick={() => handleRunEval('retrieval_only')}
            >
              <Play className="w-3.5 h-3.5" />
              Run Retrieval Check
            </Button>
            <Button
              size="sm"
              loading={runningEval === 'live'}
              disabled={Boolean(runningEval)}
              onClick={() => handleRunEval('live')}
            >
              <Play className="w-3.5 h-3.5" />
              Run Live LLM Eval
            </Button>
          </div>
        </div>

        {evalRuns.length > 0 && activeRun ? (
          <div className="space-y-4">
            <div className="flex items-center gap-3 flex-wrap">
              <select
                value={activeRun.id}
                onChange={(e) => setSelectedRunId(Number(e.target.value))}
                className="px-3 py-1.5 text-xs rounded-lg border border-border-strong bg-surface-muted"
              >
                {evalRuns.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.runName} ({r.passedCases}/{r.totalCases})
                  </option>
                ))}
              </select>
              <span className="text-xs text-fg-muted font-mono">
                Correctness {(activeRun.avgCorrectness / 100).toFixed(0)}% · Citations{' '}
                {(activeRun.avgCitationPrecision / 100).toFixed(0)}% · Faithfulness{' '}
                {(activeRun.avgFaithfulness / 100).toFixed(0)}% · Hallucination{' '}
                {(activeRun.hallucinationRate / 100).toFixed(1)}% · Avg {activeRun.avgLatencyMs}ms
              </span>
            </div>

            <div className="overflow-x-auto border border-border rounded-lg">
              <table className="w-full text-xs">
                <thead className="bg-surface-muted">
                  <tr className="text-left text-fg-muted border-b border-border">
                    <th className="px-3 py-2 font-medium">Case</th>
                    <th className="px-3 py-2 font-medium">Lang</th>
                    <th className="px-3 py-2 font-medium">Result</th>
                    <th className="px-3 py-2 font-medium">Correct</th>
                    <th className="px-3 py-2 font-medium">Cite Prec.</th>
                    <th className="px-3 py-2 font-medium">Latency</th>
                    <th className="px-3 py-2 font-medium">Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {activeRun.results.map((r) => (
                    <tr key={r.id}>
                      <td className="px-3 py-2 font-mono text-fg">
                        {r.category}
                      </td>
                      <td className="px-3 py-2 font-mono uppercase">{r.language}</td>
                      <td className="px-3 py-2">
                        {r.passed ? (
                          <span className="inline-flex items-center gap-1 text-success font-medium">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Pass
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-error font-medium">
                            <XCircle className="w-3.5 h-3.5" />
                            Fail
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 font-mono">{Math.round(r.correctnessScore * 100)}%</td>
                      <td className="px-3 py-2 font-mono">{Math.round(r.citationPrecision * 100)}%</td>
                      <td className="px-3 py-2 font-mono">{r.latencyMs}ms</td>
                      <td className="px-3 py-2 text-fg-secondary max-w-xs truncate">
                        {r.hallucinationFlag && <ShieldAlert className="w-3 h-3 inline mr-1 text-amber-600" />}
                        {r.notes}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <p className="text-xs text-fg-muted">
            No evaluation runs recorded yet. Click “Run Retrieval Check” for an instant baseline or “Run Live LLM Eval” to benchmark end-to-end grounded quality.
          </p>
        )}
      </Panel>

      {/* Background Jobs & Recent Traces */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Panel className="p-5 space-y-3">
          <h2 className="font-display text-sm font-semibold text-fg">
            Your Background Jobs ({jobs.length})
          </h2>
          {jobs.length === 0 ? (
            <p className="text-xs text-fg-muted">No background processing jobs recorded yet.</p>
          ) : (
            <div className="space-y-2 max-h-72 overflow-y-auto">
              {jobs.map((job) => (
                <div
                  key={job.jobUid}
                  className="p-3 rounded-lg border border-border space-y-1.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-fg">
                      {job.jobType} · {job.jobUid}
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="capitalize text-fg-secondary">
                        {job.status} ({job.progress}%)
                      </span>
                      {(job.status === 'queued' || job.status === 'running') && (
                        <button
                          onClick={() => handleCancelJob(job.jobUid)}
                          className="text-error hover:underline cursor-pointer"
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-surface-muted overflow-hidden">
                    <div
                      className="h-full bg-primary transition-all"
                      style={{ width: `${job.progress}%` }}
                    />
                  </div>
                  <div className="text-[11px] text-fg-muted">
                    Stage: {job.stage} · Attempts: {job.attempts} · {formatRelativeTime(job.createdAt)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Panel>

        <Panel className="p-5 space-y-3">
          <h2 className="font-display text-sm font-semibold text-fg">
            Recent Request & LLM Traces
          </h2>
          <div className="space-y-1.5 max-h-72 overflow-y-auto text-[11px] font-mono">
            {metrics.recentEvents.map((e, i) => (
              <div
                key={`${e.requestId}-${i}`}
                className="flex items-center justify-between gap-2 py-1.5 px-2 rounded bg-surface-muted"
              >
                <div className="min-w-0 truncate">
                  <span className="text-fg-muted mr-1.5">[{e.category}]</span>
                  <span className="text-fg">{e.operation}</span>
                  {e.cacheHit && <span className="ml-1.5 text-success">CACHE</span>}
                </div>
                <span className="shrink-0 text-fg-secondary tabular-nums">
                  {e.latencyMs}ms{e.ttftMs != null ? ` (ttft ${e.ttftMs})` : ''}
                </span>
              </div>
            ))}
          </div>
        </Panel>
      </div>
    </div>
  );
}

function KpiCard({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <Panel className="p-4 space-y-1">
      <div className="text-[11px] font-medium text-fg-muted">{label}</div>
      <div className="font-mono text-xl font-semibold text-fg tabular-nums">
        {value}
      </div>
      <div className="text-[11px] text-fg-muted truncate">{sub}</div>
    </Panel>
  );
}
