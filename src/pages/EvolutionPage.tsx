import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  BarChart,
  Bar,
} from 'recharts';
import { Sparkles, TrendingUp } from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '../services/api.ts';
import type { EvolutionData } from '../types/research.ts';
import {
  Button,
  EmptyState,
  ErrorBanner,
  PageHeader,
  Panel,
  SkeletonRows,
} from '../components/ui.tsx';

const TOPIC_COLORS = ['#FF7518', '#FFAA33', '#22D3EE', '#34D399', '#F472B6', '#A78BFA'];

interface ProjectionsResponse {
  observedSummary: string;
  emergingHypotheses: Array<{ theme: string; rationale: string; basis: string }>;
  methodologicalShifts: string[];
}

export function EvolutionPage() {
  const navigate = useNavigate();
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['evolution'],
    queryFn: async () => (await apiClient.get<EvolutionData>('/evolution')).data,
  });

  const [projections, setProjections] = useState<ProjectionsResponse | null>(null);
  const [loadingProj, setLoadingProj] = useState(false);

  const handleGenerateProjections = async () => {
    setLoadingProj(true);
    try {
      const res = await apiClient.post<{ projections: ProjectionsResponse }>(
        '/evolution/projections'
      );
      setProjections(res.data.projections);
      toast.success('Generated evolutionary analysis and hypotheses.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to generate trend insights.');
    } finally {
      setLoadingProj(false);
    }
  };

  if (isLoading) return <SkeletonRows rows={6} />;
  if (error) return <ErrorBanner message={error instanceof Error ? error.message : 'Failed to load evolution data.'} onRetry={() => refetch()} />;

  if (!data || data.timeline.length === 0) {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Research Evolution"
          description="Track how topics, algorithms, and methodologies develop over time across your uploaded publication corpus."
          icon={<TrendingUp className="w-5 h-5" />}
          accentColor="#FF9F43"
        />
        <EmptyState
          icon={<TrendingUp className="w-5 h-5" />}
          title="No publication metadata available yet"
          description="Upload and analyze academic papers to visualize observed trends, algorithm adoption, and publication timelines."
          action={<Button onClick={() => navigate('/upload')}>Upload Papers</Button>}
        />
      </div>
    );
  }

  // Merge topic series for multi-line Recharts chart
  const topicChartRows = data.years.map((yr) => {
    const row: Record<string, number> = { year: yr };
    for (const t of data.topTopics) {
      const point = t.series.find((p) => p.year === yr);
      row[t.topic] = point?.count ?? 0;
    }
    return row;
  });

  return (
    <div className="space-y-8">
      <PageHeader
        title="Research Evolution"
        description="Observed publication trends derived strictly from your uploaded paper metadata, clearly separated from AI-suggested emerging hypotheses."
        icon={<TrendingUp className="w-5 h-5" />}
        accentColor="#FF9F43"
        actions={
          <Button onClick={handleGenerateProjections} loading={loadingProj}>
            <Sparkles className="w-4 h-4" />
            Analyze Shifts & Hypotheses
          </Button>
        }
      />

      {/* Observed charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Panel className="p-6">
          <div className="mb-4">
            <div className="text-xs font-medium text-success">
              Observed Metadata Trend
            </div>
            <h2 className="font-display text-base font-semibold text-fg mt-0.5">
              Publications Over Time
            </h2>
          </div>
          {data.publicationsByYear.length === 0 ? (
            <p className="text-sm text-fg-muted py-10 text-center">
              No publication years extracted yet ({data.undatedCount} undated paper(s)).
            </p>
          ) : (
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.publicationsByYear}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--rm-chart-grid)" vertical={false} />
                  <XAxis dataKey="year" tick={{ fontSize: 12, fill: 'var(--rm-chart-axis)' }} axisLine={false} tickLine={false} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: 'var(--rm-chart-axis)' }} axisLine={false} tickLine={false} />
                  <Tooltip />
                  <Bar dataKey="count" fill="var(--rm-primary)" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Panel>

        <Panel className="p-6">
          <div className="mb-4">
            <div className="text-xs font-medium text-success">
              Observed Metadata Trend
            </div>
            <h2 className="font-display text-base font-semibold text-fg mt-0.5">
              Topic Frequency by Year
            </h2>
          </div>
          {topicChartRows.length === 0 || data.topTopics.length === 0 ? (
            <p className="text-sm text-fg-muted py-10 text-center">
              Add papers across multiple years to plot longitudinal topic trajectories.
            </p>
          ) : (
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={topicChartRows}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--rm-chart-grid)" />
                  <XAxis dataKey="year" tick={{ fontSize: 12, fill: 'var(--rm-chart-axis)' }} axisLine={false} tickLine={false} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: 'var(--rm-chart-axis)' }} axisLine={false} tickLine={false} />
                  <Tooltip />
                  {data.topTopics.slice(0, 5).map((t, i) => (
                    <Line
                      key={t.topic}
                      type="monotone"
                      dataKey={t.topic}
                      stroke={TOPIC_COLORS[i % TOPIC_COLORS.length]}
                      strokeWidth={2}
                      dot={{ r: 3 }}
                    />
                  ))}
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </Panel>
      </div>

      {/* Algorithm adoption */}
      <Panel className="overflow-hidden">
        <div className="px-6 py-4 border-b border-border">
          <h2 className="font-display text-base font-semibold text-fg">
            Algorithm & Model Adoption (Observed)
          </h2>
        </div>
        {data.algorithmAdoption.length === 0 ? (
          <p className="text-sm text-fg-muted p-6">No algorithms extracted yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-surface-muted text-xs text-fg-muted border-b border-border">
                <tr>
                  <th className="py-2.5 px-6 font-medium">Algorithm / Architecture</th>
                  <th className="py-2.5 px-4 font-medium">Papers</th>
                  <th className="py-2.5 px-6 font-medium">Years Observed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {data.algorithmAdoption.map((row) => (
                  <tr key={row.algorithm}>
                    <td className="py-3 px-6 font-medium text-fg">
                      {row.algorithm}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-xs text-fg-secondary">
                      {row.count}
                    </td>
                    <td className="py-3 px-6 font-mono text-xs text-fg-secondary">
                      {row.years.length > 0 ? row.years.join(', ') : 'Undated'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {/* AI-Generated Projections (explicitly separated) */}
      {projections && (
        <Panel className="p-6 space-y-5 border-warning-border">
          <div>
            <div className="text-xs font-medium text-warning">
              AI-Generated Synthesis & Forward-Looking Hypotheses (Not Verified Predictions)
            </div>
            <h2 className="font-display text-lg font-semibold text-fg mt-0.5">
              Observed Trajectory vs. Emerging Directions
            </h2>
          </div>

          <p className="text-sm text-fg-secondary leading-relaxed">
            {projections.observedSummary}
          </p>

          {projections.methodologicalShifts.length > 0 && (
            <div>
              <h3 className="text-sm font-semibold text-fg mb-2">
                Observed Methodological Shifts
              </h3>
              <ul className="space-y-1.5 text-sm text-fg-secondary list-disc pl-5">
                {projections.methodologicalShifts.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {projections.emergingHypotheses.map((h, i) => (
              <div
                key={i}
                className="p-4 rounded-lg border border-border bg-surface-muted/60"
              >
                <div className="text-xs font-medium text-warning">
                  Speculative Direction
                </div>
                <div className="text-sm font-semibold text-fg mt-0.5">
                  {h.theme}
                </div>
                <p className="text-xs text-fg-secondary mt-1.5 leading-relaxed">
                  {h.rationale}
                </p>
                <p className="text-[11px] text-fg-muted mt-2">Basis: {h.basis}</p>
              </div>
            ))}
          </div>
        </Panel>
      )}

      {/* Chronological Timeline */}
      <Panel className="p-6">
        <h2 className="font-display text-base font-semibold text-fg mb-4">
          Chronological Paper Timeline
        </h2>
        <div className="divide-y divide-border">
          {data.timeline.map((item) => (
            <div key={item.documentId} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-3">
                  <span className="font-mono tabular-nums text-xs font-semibold text-primary-text w-12 shrink-0">
                    {item.publicationYear ?? 'N/A'}
                  </span>
                  <button
                    onClick={() => navigate(`/analysis?doc=${item.documentId}`)}
                    className="text-sm font-medium text-fg hover:underline text-left truncate cursor-pointer"
                  >
                    {item.title}
                  </button>
                </div>
                <div className="text-xs text-fg-muted ml-15 mt-0.5 truncate">
                  {item.topics.slice(0, 4).join(' · ') || 'No topics tagged'}
                </div>
              </div>
            </div>
          ))}
        </div>
      </Panel>
    </div>
  );
}
