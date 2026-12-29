import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Activity,
  AlertTriangle,
  BookmarkPlus,
  CheckCircle2,
  ExternalLink,
  FileText,
  Globe,
  Loader2,
  RefreshCw,
  Search,
  ServerCrash,
  Settings2,
  XCircle,
} from 'lucide-react';
import { apiClient } from '../services/api.ts';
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
} from '../components/ui.tsx';
import type { ResearchCollection } from '../types/research.ts';
import { cn, formatRelativeTime } from '../utils/format.ts';

type PageTab = 'discovery' | 'health';

interface ConnectorMeta {
  id: string;
  name: string;
  category: string;
  authMode: string;
  rateLimitNote: string;
  envVars: string[];
  configuredWithCredentials: boolean;
  docsUrl: string;
}

interface ResearchPaperItem {
  id: string;
  source: string;
  sourceLabel: string;
  title: string;
  authors: string[];
  year: number | null;
  journal: string | null;
  abstract: string | null;
  doi: string | null;
  pmid: string | null;
  arxivId: string | null;
  citationCount: number | null;
  topics: string[];
  isOpenAccess: boolean;
  openAccessPdfUrl: string | null;
  sourceUrl: string;
  license: string | null;
}

interface SourceStatus {
  source: string;
  sourceLabel: string;
  status: 'ok' | 'rate_limited' | 'error';
  latencyMs: number;
  cached: boolean;
  totalEstimate: number | null;
  error?: string;
}

interface SearchResponse {
  query: string;
  page?: number;
  limit?: number;
  hasMore?: boolean;
  sortBy?: 'relevance' | 'date';
  totalReturned: number;
  sources: SourceStatus[];
  items: ResearchPaperItem[];
}

interface ServiceHealthReport {
  id: string;
  name: string;
  category: string;
  configuration: string;
  status: 'Healthy' | 'Degraded' | 'Unavailable' | 'Not Configured';
  latencyMs: number | null;
  checkedAt: string;
  details: string;
  error?: string;
}

interface HealthResponse {
  overallStatus: 'Healthy' | 'Degraded' | 'Unavailable';
  checkedAt: string;
  cached: boolean;
  summary: {
    healthy: number;
    degraded: number;
    unavailable: number;
    notConfigured: number;
    total: number;
  };
  services: ServiceHealthReport[];
}

const DEFAULT_SOURCES = ['arxiv', 'europe_pmc', 'pubmed', 'doaj', 'crossref'];

function HealthBadge({ status }: { status: ServiceHealthReport['status'] }) {
  const tone =
    status === 'Healthy'
      ? 'text-success'
      : status === 'Degraded'
        ? 'text-warning'
        : status === 'Unavailable'
          ? 'text-error'
          : 'text-fg-muted';

  const Icon =
    status === 'Healthy'
      ? CheckCircle2
      : status === 'Degraded'
        ? AlertTriangle
        : status === 'Unavailable'
          ? XCircle
          : Settings2;

  return (
    <span className={cn('inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap', tone)}>
      <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span>{status}</span>
    </span>
  );
}

export function IntegrationsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<PageTab>('discovery');

  // Discovery search state
  const [queryInput, setQueryInput] = useState('');
  const [yearFrom, setYearFrom] = useState('');
  const [yearTo, setYearTo] = useState('');
  const [sortBy, setSortBy] = useState<'relevance' | 'date'>('relevance');
  const [page, setPage] = useState(1);
  const [selectedSources, setSelectedSources] = useState<string[]>(DEFAULT_SOURCES);
  const [searchResult, setSearchResult] = useState<SearchResponse | null>(null);
  const [doiInput, setDoiInput] = useState('');
  const [saveCollectionId, setSaveCollectionId] = useState<string>('');
  const [saveTagsInput, setSaveTagsInput] = useState('');
  const [savingItemId, setSavingItemId] = useState<string | null>(null);

  const connectorsQuery = useQuery({
    queryKey: ['integration-connectors'],
    queryFn: async () =>
      (await apiClient.get<{ connectors: ConnectorMeta[] }>('/integrations/connectors')).data
        .connectors,
  });

  const collectionsQuery = useQuery({
    queryKey: ['collections'],
    queryFn: async () =>
      (await apiClient.get<{ collections: ResearchCollection[] }>('/collections')).data.collections,
  });

  const healthQuery = useQuery({
    queryKey: ['integration-health'],
    enabled: tab === 'health',
    queryFn: async () =>
      (await apiClient.get<HealthResponse>('/integrations/health')).data,
  });

  const searchMutation = useMutation({
    mutationFn: async (targetPage: number) => {
      const q = queryInput.trim();
      if (q.length < 2) throw new Error('Enter at least 2 characters to search.');
      const yFrom = /^\d{4}$/.test(yearFrom.trim()) ? Number(yearFrom.trim()) : undefined;
      const yTo = /^\d{4}$/.test(yearTo.trim()) ? Number(yearTo.trim()) : undefined;
      if (yFrom !== undefined && yTo !== undefined && yFrom > yTo) {
        throw new Error('From year cannot be greater than To year.');
      }
      const params: Record<string, string | number> = {
        q,
        sources: selectedSources.join(','),
        limit: 5,
        page: targetPage,
        sortBy,
      };
      if (yFrom !== undefined) params.yearFrom = yFrom;
      if (yTo !== undefined) params.yearTo = yTo;
      return (await apiClient.get<SearchResponse>('/integrations/search', { params })).data;
    },
    onSuccess: (data, targetPage) => {
      setPage(data.page ?? targetPage);
      setSearchResult(data);
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const doiMutation = useMutation({
    mutationFn: async () => {
      const doi = doiInput.trim();
      if (!doi) throw new Error('Enter a valid DOI.');
      return (await apiClient.get<{ item: ResearchPaperItem }>('/integrations/doi', { params: { doi } }))
        .data.item;
    },
    onSuccess: (item) => {
      setSearchResult({
        query: item.doi || doiInput,
        totalReturned: 1,
        sources: [
          {
            source: 'crossref',
            sourceLabel: 'Crossref DOI',
            status: 'ok',
            latencyMs: 0,
            cached: false,
            totalEstimate: 1,
          },
        ],
        items: [item],
      });
      toast.success('Resolved DOI metadata from Crossref.');
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const saveInsightMutation = useMutation({
    mutationFn: async (item: ResearchPaperItem) => {
      setSavingItemId(item.id);
      const tags = saveTagsInput
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 12);
      const colId = saveCollectionId ? Number(saveCollectionId) : null;
      const res = await apiClient.post<{ duplicate?: boolean; message?: string }>(
        '/integrations/save-insight',
        {
          title: item.title,
          sourceLabel: item.sourceLabel,
          sourceUrl: item.sourceUrl,
          authors: item.authors,
          year: item.year,
          journal: item.journal,
          doi: item.doi,
          arxivId: item.arxivId,
          abstract: item.abstract,
          ...(tags.length > 0 ? { tags } : {}),
          ...(colId ? { collectionId: colId } : {}),
        }
      );
      return res.data;
    },
    onSuccess: (data) => {
      if (data?.duplicate) {
        toast.info(data.message || 'Already saved in your Research Library.');
      } else {
        toast.success('Saved paper reference to Research Library insights.');
        void Promise.all([
          queryClient.invalidateQueries({ queryKey: ['insights'] }),
          queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
          queryClient.invalidateQueries({ queryKey: ['collections'] }),
        ]);
      }
    },
    onError: (err: Error) => toast.error(err.message),
    onSettled: () => setSavingItemId(null),
  });

  const refreshHealthMutation = useMutation({
    mutationFn: async () =>
      (await apiClient.get<HealthResponse>('/integrations/health', { params: { refresh: 'true' } })).data,
    onSuccess: (data) => {
      queryClient.setQueryData(['integration-health'], data);
      toast.success('Completed live connectivity probe across all services.');
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const toggleSource = (id: string) => {
    setSelectedSources((prev) =>
      prev.includes(id) ? (prev.length > 1 ? prev.filter((s) => s !== id) : prev) : [...prev, id]
    );
  };

  const connectors = connectorsQuery.data ?? [];
  const health = healthQuery.data ?? null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Literature Discovery & System Health"
        description="Search verified scholarly metadata APIs with open-access attribution, and inspect real-time connectivity across your backend, database, AI, storage, and external data connectors."
        actions={
          <Tabs<PageTab>
            value={tab}
            onChange={setTab}
            items={[
              { value: 'discovery', label: 'Literature Discovery' },
              { value: 'health', label: 'Service Health' },
            ]}
          />
        }
      />

      {tab === 'discovery' && (
        <div className="space-y-5">
          <Panel className="p-5 space-y-4">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                searchMutation.mutate(1);
              }}
              className="flex flex-col md:flex-row gap-3"
            >
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-fg-muted absolute left-3 top-1/2 -translate-y-1/2" />
                <Input
                  value={queryInput}
                  onChange={(e) => setQueryInput(e.target.value)}
                  placeholder="Search scholarly papers, methods, diseases, or preprints…"
                  className="pl-9"
                />
              </div>
              <Input
                value={yearFrom}
                onChange={(e) => setYearFrom(e.target.value.replace(/\D/g, '').slice(0, 4))}
                placeholder="From year"
                className="w-full md:w-24 font-mono tabular-nums"
              />
              <Input
                value={yearTo}
                onChange={(e) => setYearTo(e.target.value.replace(/\D/g, '').slice(0, 4))}
                placeholder="To year"
                className="w-full md:w-24 font-mono tabular-nums"
              />
              <Select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as 'relevance' | 'date')}
                className="w-full md:w-32"
                aria-label="Sort results by"
              >
                <option value="relevance">Relevance</option>
                <option value="date">Newest First</option>
              </Select>
              <Button
                type="submit"
                variant="primary"
                loading={searchMutation.isPending}
                disabled={queryInput.trim().length < 2}
              >
                <Globe className="w-4 h-4" />
                Search APIs
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={queryInput.trim().length < 2}
                onClick={() =>
                  navigate(`/workspace?tab=review&title=${encodeURIComponent(queryInput.trim())}`)
                }
              >
                Start Review
              </Button>
            </form>

            {/* Source Selector */}
            <div className="space-y-2">
              <div className="text-[11px] font-medium text-fg-muted">
                Active Connectors (failures in one API never block other sources)
              </div>
              <div className="flex flex-wrap gap-2">
                {connectors.map((c) => {
                  const active = selectedSources.includes(c.id);
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => toggleSource(c.id)}
                      className={cn(
                        'px-2.5 py-1 rounded-md border text-xs font-medium transition-colors cursor-pointer',
                        active
                          ? 'border-primary bg-primary-subtle text-primary-text'
                          : 'border-border bg-surface-muted/50 text-fg-secondary hover:text-fg hover:border-border-strong'
                      )}
                    >
                      {c.name.replace(/ API$/, '')}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Direct DOI lookup */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                doiMutation.mutate();
              }}
              className="pt-3 border-t border-border flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5"
            >
              <span className="text-xs font-medium text-fg-secondary whitespace-nowrap">
                DOI Lookup
              </span>
              <Input
                value={doiInput}
                onChange={(e) => setDoiInput(e.target.value)}
                placeholder="e.g., 10.1038/nature12373"
                className="flex-1 max-w-sm text-xs py-1.5 font-mono"
              />
              <Button
                type="submit"
                variant="outline"
                size="sm"
                loading={doiMutation.isPending}
                disabled={!doiInput.trim()}
              >
                Resolve DOI
              </Button>
              <span className="text-[11px] text-fg-muted sm:ml-auto">
                Only legally accessible open-access full text links are surfaced.
              </span>
            </form>

            {/* Optional Library Save Destination */}
            <div className="pt-3 border-t border-border flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 text-xs">
              <span className="font-medium text-fg-secondary whitespace-nowrap">Save Destination</span>
              <Select
                value={saveCollectionId}
                onChange={(e) => setSaveCollectionId(e.target.value)}
                className="sm:w-52 text-xs py-1.5"
                aria-label="Collection for saved papers"
              >
                <option value="">No collection (Library Inbox)</option>
                {(collectionsQuery.data ?? []).map((col) => (
                  <option key={col.id} value={String(col.id)}>
                    {col.name}
                  </option>
                ))}
              </Select>
              <Input
                value={saveTagsInput}
                onChange={(e) => setSaveTagsInput(e.target.value)}
                placeholder="Optional tags (comma-separated, e.g. rag, llm)"
                className="flex-1 text-xs py-1.5"
              />
            </div>
          </Panel>

          {/* Per-source latency & status strip */}
          {searchResult && (
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <span className="font-medium text-fg tabular-nums">
                {searchResult.totalReturned} unique paper{searchResult.totalReturned === 1 ? '' : 's'} returned
              </span>
              <span className="text-border-strong">|</span>
              {searchResult.sources.map((s) => (
                <span
                  key={s.source}
                  title={s.error || `${s.sourceLabel} responded in ${s.latencyMs}ms`}
                  className={cn(
                    'inline-flex items-center gap-1.5 font-mono text-[11px] tabular-nums',
                    s.status === 'ok'
                      ? 'text-success'
                      : s.status === 'rate_limited'
                        ? 'text-warning'
                        : 'text-error'
                  )}
                >
                  {s.sourceLabel}: {s.status === 'ok' ? `${s.latencyMs}ms${s.cached ? ' (cached)' : ''}` : s.status === 'rate_limited' ? '429 rate-limit' : 'error'}
                </span>
              ))}
            </div>
          )}

          {/* Results */}
          {searchMutation.isPending || doiMutation.isPending ? (
            <SkeletonRows rows={5} />
          ) : !searchResult ? (
            <EmptyState
              icon={<Globe className="w-5 h-5" />}
              title="Search official scholarly indexes"
              description="Query Crossref, OpenAlex, Semantic Scholar, PubMed, Europe PMC, arXiv, and DOAJ in parallel, or resolve a specific DOI."
            />
          ) : searchResult.items.length === 0 ? (
            <EmptyState
              icon={<Search className="w-5 h-5" />}
              title="No matching papers returned"
              description="Try broadening your query, clearing the year filter, or enabling additional connectors above."
            />
          ) : (
            <div className="space-y-3">
              {searchResult.items.map((item) => (
                <Panel key={item.id} className="p-5 space-y-2.5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        <span className="font-semibold text-primary-text">{item.sourceLabel}</span>
                        {item.year && <span className="font-mono text-fg-secondary tabular-nums">{item.year}</span>}
                        {item.journal && <span className="text-fg-muted truncate max-w-xs">{item.journal}</span>}
                        {item.isOpenAccess && (
                          <span className="text-success font-medium">Open Access</span>
                        )}
                        {item.citationCount !== null && (
                          <span className="font-mono text-fg-muted tabular-nums">
                            {item.citationCount.toLocaleString()} citations
                          </span>
                        )}
                      </div>
                      <h3 className="font-display text-sm font-semibold text-fg leading-snug">
                        {item.title}
                      </h3>
                      {item.authors.length > 0 && (
                        <p className="text-xs text-fg-secondary">
                          {item.authors.slice(0, 5).join(', ')}
                          {item.authors.length > 5 ? ` +${item.authors.length - 5} more` : ''}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <Button
                        variant="outline"
                        size="sm"
                        loading={savingItemId === item.id}
                        disabled={savingItemId !== null && savingItemId !== item.id}
                        onClick={() => saveInsightMutation.mutate(item)}
                      >
                        <BookmarkPlus className="w-3.5 h-3.5" />
                        Save Reference
                      </Button>
                    </div>
                  </div>

                  {item.abstract && (
                    <p className="text-xs text-fg-secondary leading-relaxed line-clamp-3">
                      {item.abstract}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-4 pt-1 text-xs">
                    <a
                      href={item.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-primary-text hover:underline"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Source Record
                    </a>
                    {item.openAccessPdfUrl && (
                      <a
                        href={item.openAccessPdfUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-success hover:underline"
                      >
                        <FileText className="w-3.5 h-3.5" />
                        Open-Access PDF
                      </a>
                    )}
                    {item.doi && (
                      <span className="font-mono text-[11px] text-fg-muted">DOI: {item.doi}</span>
                    )}
                    {item.pmid && (
                      <span className="font-mono text-[11px] text-fg-muted">PMID: {item.pmid}</span>
                    )}
                  </div>
                </Panel>
              ))}

              {/* Pagination Controls */}
              {queryInput.trim().length >= 2 && (page > 1 || searchResult.hasMore) && (
                <div className="flex items-center justify-between pt-2">
                  <span className="text-xs text-fg-muted font-mono tabular-nums">
                    Page {page} · Sorted by {searchResult.sortBy === 'date' ? 'newest first' : 'relevance'}
                  </span>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={page <= 1 || searchMutation.isPending}
                      onClick={() => searchMutation.mutate(Math.max(1, page - 1))}
                    >
                      Previous Page
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!searchResult.hasMore || searchMutation.isPending}
                      onClick={() => searchMutation.mutate(page + 1)}
                    >
                      Next Page
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {tab === 'health' && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 text-xs">
              {health && (
                <>
                  <HealthBadge
                    status={health.overallStatus}
                  />
                  <span className="text-fg-muted tabular-nums">
                    {health.summary.healthy} healthy · {health.summary.degraded} degraded ·{' '}
                    {health.summary.notConfigured} not configured · {health.summary.unavailable} unavailable
                  </span>
                </>
              )}
            </div>
            <Button
              variant="outline"
              size="sm"
              loading={refreshHealthMutation.isPending || healthQuery.isFetching}
              onClick={() => refreshHealthMutation.mutate()}
            >
              <RefreshCw className={cn('w-3.5 h-3.5', (refreshHealthMutation.isPending || healthQuery.isFetching) && 'animate-spin')} />
              Run Live Probe
            </Button>
          </div>

          {healthQuery.isLoading ? (
            <div className="py-12 flex items-center justify-center gap-2 text-xs text-fg-secondary">
              <Loader2 className="w-4 h-4 animate-spin text-primary" />
              Probing live connectivity across backend, database, AI, storage, and scholarly APIs…
            </div>
          ) : healthQuery.isError ? (
            <ErrorBanner
              message={healthQuery.error instanceof Error ? healthQuery.error.message : 'Health probe failed.'}
              onRetry={() => void healthQuery.refetch()}
            />
          ) : !health ? (
            <EmptyState
              icon={<ServerCrash className="w-5 h-5" />}
              title="No health report available"
              description="Run a live connectivity probe to verify actual service reachability."
            />
          ) : (
            <Panel className="overflow-hidden">
              <div className="px-5 py-3.5 border-b border-border flex items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-2 font-display text-sm font-semibold text-fg">
                  <Activity className="w-4 h-4 text-primary" />
                  Live Service Connectivity Matrix
                </span>
                <span className="text-fg-muted tabular-nums">
                  Checked {formatRelativeTime(health.checkedAt)}
                  {health.cached ? ' (cached)' : ''}
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-border bg-surface-muted/60 text-fg-secondary">
                      <th className="py-2.5 px-4 font-medium">Service</th>
                      <th className="py-2.5 px-3 font-medium">Configuration</th>
                      <th className="py-2.5 px-3 font-medium">Connectivity</th>
                      <th className="py-2.5 px-3 font-medium">Latency</th>
                      <th className="py-2.5 px-4 font-medium">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {health.services.map((svc) => (
                      <tr key={svc.id} className="hover:bg-surface-hover/50 transition-colors">
                        <td className="py-3 px-4 font-medium text-fg whitespace-nowrap">
                          {svc.name}
                        </td>
                        <td className="py-3 px-3 text-fg-secondary whitespace-nowrap">
                          {svc.configuration}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <HealthBadge status={svc.status} />
                        </td>
                        <td className="py-3 px-3 font-mono tabular-nums text-fg-secondary whitespace-nowrap">
                          {svc.latencyMs !== null ? `${svc.latencyMs}ms` : '—'}
                        </td>
                        <td className="py-3 px-4 text-fg-secondary max-w-md">
                          <div>{svc.details}</div>
                          {svc.error && (
                            <div className="text-[11px] text-error mt-0.5">{svc.error}</div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          )}
        </div>
      )}
    </div>
  );
}
