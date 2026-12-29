import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bookmark,
  Clock,
  ExternalLink,
  Globe,
  Loader2,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '../services/api.ts';
import {
  deleteSavedResearchItem,
  listSavedResearchItems,
  saveResearchItemToFirestore,
  type SavedResearchItemRecord,
} from '../lib/firestore.ts';
import { ErrorBanner, SafeMarkdown } from '../components/ui.tsx';
import { cn, formatDate } from '../utils/format.ts';

type WebSearchFocus = 'general' | 'academic' | 'recent_news' | 'benchmarks';
type SearchProviderId = 'arxiv' | 'openalex' | 'pubmed' | 'wikipedia' | 'google_search';

interface LiveWebSource {
  id?: string;
  sourceNumber?: number;
  url: string;
  title: string;
  domain?: string;
  publishedDate?: string | null;
  snippet?: string;
  sourceProvider?: SearchProviderId;
  providerLabel?: string;
  authors?: string[];
  doi?: string | null;
  relevanceScore?: number;
  retrievedAt?: string;
}

interface ProviderExecutionStatus {
  provider: SearchProviderId;
  label: string;
  status: 'ok' | 'empty' | 'timeout' | 'quota_exhausted' | 'error' | 'skipped';
  latencyMs: number;
  resultCount: number;
  error?: string;
}

interface WebSearchResponse {
  query: string;
  focus?: WebSearchFocus;
  queryIntent?: {
    timeSensitive: boolean;
    preferredType: 'academic' | 'general' | 'mixed';
    keywords: string[];
  };
  answer: string;
  sources: LiveWebSource[];
  modelUsed: string;
  grounded: boolean;
  synthesisStatus?: 'ok' | 'fallback' | 'unavailable' | 'no_results' | 'retrieval_only';
  synthesisNotice?: string;
  invalidCitationsRemoved?: number[];
  googleGroundingStatus?: 'available' | 'quota_exhausted' | 'not_used';
  providerStatus?: ProviderExecutionStatus[];
  timing?: {
    retrievalMs: number;
    synthesisMs: number;
    totalMs: number;
    cacheHit: boolean;
  };
  retrievedAt?: string;
}

const FOCUS_OPTIONS: Array<{ id: WebSearchFocus; label: string }> = [
  { id: 'general', label: 'General' },
  { id: 'academic', label: 'Academic' },
  { id: 'recent_news', label: 'Recent News' },
  { id: 'benchmarks', label: 'Benchmarks' },
];

const PROVIDER_STATUS_STYLE: Record<ProviderExecutionStatus['status'], string> = {
  ok: 'text-success border-success/30 bg-success-subtle',
  empty: 'text-fg-muted border-border bg-bg',
  timeout: 'text-warning border-warning/30 bg-warning-subtle',
  quota_exhausted: 'text-warning border-warning/30 bg-warning-subtle',
  error: 'text-error border-error/30 bg-error-subtle',
  skipped: 'text-fg-muted border-border bg-bg',
};

function formatDomainFallback(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

export function WebSearchPage() {
  const [query, setQuery] = useState('');
  const [focus, setFocus] = useState<WebSearchFocus>('academic');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<WebSearchResponse | null>(null);
  const [savedItems, setSavedItems] = useState<SavedResearchItemRecord[]>([]);
  const abortRef = useRef<AbortController | null>(null);

  const refreshSaved = async () => {
    try {
      setSavedItems(await listSavedResearchItems('web_search'));
    } catch {
      // ignore if Firestore session not ready
    }
  };

  useEffect(() => {
    void refreshSaved();
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const executeSearch = async (rawQuery: string, searchFocus: WebSearchFocus) => {
    const trimmed = rawQuery.trim();
    if (trimmed.length < 2) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setErrorMsg(null);
    try {
      const { data } = await apiClient.post<WebSearchResponse>(
        '/studio/web-search',
        { query: trimmed, focus: searchFocus },
        { signal: controller.signal, timeout: 25_000 }
      );
      if (abortRef.current === controller) {
        setResult(data);
      }
    } catch (err: unknown) {
      if (controller.signal.aborted) return;
      const msg =
        (err as { response?: { data?: { error?: string } } })?.response?.data?.error ??
        (err instanceof Error ? err.message : 'Search failed.');
      setErrorMsg(msg);
    } finally {
      if (abortRef.current === controller) {
        setLoading(false);
        abortRef.current = null;
      }
    }
  };

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    void executeSearch(query, focus);
  };

  const handleCancel = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setLoading(false);
  };

  const handleSave = async () => {
    if (!result) return;
    setSaving(true);
    try {
      await saveResearchItemToFirestore({
        kind: 'web_search',
        title: result.query.slice(0, 180),
        summary: result.answer.slice(0, 400),
        content: result.answer,
        sourceUrls: result.sources.map((s) => s.url).slice(0, 10),
        tags: ['live-web-search', result.focus ?? focus],
      });
      toast.success('Saved grounded search report to Firestore.');
      await refreshSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save report.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteSavedResearchItem(id);
      setSavedItems((prev) => prev.filter((item) => item.id !== id));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete saved item.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold text-fg tracking-tight">
            Live Web Search
          </h1>
          <p className="text-sm text-fg-secondary mt-1">
            Fast multi-provider search across arXiv, OpenAlex, PubMed, and Wikipedia with verified source links.
          </p>
        </div>
        <div className="flex items-center gap-1.5 rounded-lg border border-border bg-surface p-1">
          {FOCUS_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setFocus(opt.id)}
              className={cn(
                'px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer',
                focus === opt.id
                  ? 'bg-primary text-on-primary'
                  : 'text-fg-secondary hover:text-fg hover:bg-surface-hover'
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <form
        onSubmit={handleSearch}
        className="rounded-xl border border-border bg-surface p-4 flex flex-col sm:flex-row gap-3"
      >
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-fg-muted absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Ask about recent papers, AI benchmarks, clinical findings, or technical topics…"
            className="w-full pl-9 pr-3 py-2.5 rounded-lg border border-border bg-bg text-sm text-fg placeholder:text-fg-muted focus:outline-none focus:ring-2 focus:ring-focus"
          />
        </div>
        {loading ? (
          <button
            type="button"
            onClick={handleCancel}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg text-sm font-medium border border-border bg-surface-elevated hover:bg-surface-hover text-fg cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
            <span>Cancel</span>
          </button>
        ) : (
          <button
            type="submit"
            disabled={query.trim().length < 2}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg text-sm font-medium bg-primary hover:bg-primary-hover text-on-primary disabled:opacity-50 cursor-pointer shrink-0"
          >
            <Globe className="w-4 h-4" />
            <span>Search Web</span>
          </button>
        )}
      </form>

      {errorMsg && (
        <ErrorBanner
          message={errorMsg}
          onRetry={() => void executeSearch(query, focus)}
        />
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-4">
          {loading && !result && (
            <div className="rounded-xl border border-border bg-surface p-10 flex items-center justify-center gap-3 text-sm text-fg-secondary">
              <Loader2 className="w-4 h-4 animate-spin text-primary" />
              <span>Searching live sources and synthesizing grounded answer…</span>
            </div>
          )}

          {result ? (
            <div className="rounded-xl border border-border bg-surface p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-border">
                <div className="min-w-0 flex-1">
                  <div className="text-xs text-fg-muted">
                    {result.grounded ? 'Grounded synthesis' : 'Retrieved sources'} · {result.modelUsed}
                  </div>
                  <h2 className="text-base font-semibold text-fg mt-0.5 truncate">{result.query}</h2>
                </div>
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleSave}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-surface-elevated hover:bg-surface-hover text-xs font-medium text-fg cursor-pointer disabled:opacity-50"
                >
                  <Bookmark className="w-3.5 h-3.5" />
                  <span>{saving ? 'Saving…' : 'Save to Library'}</span>
                </button>
              </div>

              {(result.timing || (result.providerStatus && result.providerStatus.length > 0)) && (
                <div className="flex flex-wrap items-center gap-2 text-[11px] bg-bg rounded-lg border border-border px-3 py-2">
                  {result.timing && (
                    <span className="inline-flex items-center gap-1 font-mono text-fg-secondary pr-2 border-r border-border">
                      <Clock className="w-3 h-3 text-fg-muted" />
                      {(result.timing.totalMs / 1000).toFixed(2)}s
                      {result.timing.cacheHit ? (
                        <span className="ml-1 text-success">cached</span>
                      ) : (
                        <span className="ml-1 text-fg-muted">
                          (ret {result.timing.retrievalMs}ms · syn {result.timing.synthesisMs}ms)
                        </span>
                      )}
                    </span>
                  )}
                  {result.providerStatus?.map((p) => (
                    <span
                      key={p.provider}
                      title={p.error ?? `${p.resultCount} results in ${p.latencyMs}ms`}
                      className={cn(
                        'inline-flex items-center gap-1 px-2 py-0.5 rounded border font-medium',
                        PROVIDER_STATUS_STYLE[p.status]
                      )}
                    >
                      <span>{p.label}</span>
                      <span className="font-mono opacity-80">
                        {p.status === 'ok' ? `${p.resultCount}` : p.status.replace('_', ' ')}
                      </span>
                    </span>
                  ))}
                </div>
              )}

              {(result.synthesisStatus === 'unavailable' ||
                result.synthesisStatus === 'no_results' ||
                (result.invalidCitationsRemoved && result.invalidCitationsRemoved.length > 0)) && (
                <div className="rounded-lg border border-warning/30 bg-warning-subtle px-3 py-2.5 flex items-start gap-2 text-xs text-fg">
                  <AlertTriangle className="w-4 h-4 text-warning shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    {result.synthesisNotice && <p>{result.synthesisNotice}</p>}
                    {result.invalidCitationsRemoved && result.invalidCitationsRemoved.length > 0 && (
                      <p className="text-fg-secondary">
                        Removed unverified citation marker(s):{' '}
                        {result.invalidCitationsRemoved.map((n) => `[SOURCE ${n}]`).join(', ')}.
                      </p>
                    )}
                  </div>
                </div>
              )}

              {result.answer && (
                <div className="prose prose-sm dark:prose-invert max-w-none text-fg">
                  <SafeMarkdown content={result.answer} />
                </div>
              )}

              {result.sources.length > 0 && (
                <div className="pt-4 border-t border-border space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-fg">
                      Verified Retrieved Sources ({result.sources.length})
                    </div>
                    {result.retrievedAt && (
                      <div className="text-[11px] text-fg-muted">
                        Retrieved {formatDate(result.retrievedAt)}
                      </div>
                    )}
                  </div>
                  <div className="grid grid-cols-1 gap-2.5">
                    {result.sources.map((src, idx) => {
                      const domain = src.domain || formatDomainFallback(src.url);
                      const sourceNum = src.sourceNumber ?? idx + 1;
                      return (
                        <a
                          key={src.id ?? `${src.url}-${idx}`}
                          href={src.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="block rounded-lg border border-border bg-bg p-3 hover:border-border-strong transition-colors space-y-1.5"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-fg-muted mb-0.5">
                                <span className="font-mono font-semibold text-primary-text">
                                  [SOURCE {sourceNum}]
                                </span>
                                {src.providerLabel && (
                                  <span className="px-1.5 py-0.5 rounded border border-border bg-surface text-fg-secondary font-medium">
                                    {src.providerLabel}
                                  </span>
                                )}
                                {domain && <span>{domain}</span>}
                                {src.publishedDate && <span>· {src.publishedDate.slice(0, 10)}</span>}
                              </div>
                              <div className="text-xs font-semibold text-fg leading-snug">
                                {src.title}
                              </div>
                            </div>
                            <ExternalLink className="w-3.5 h-3.5 text-primary shrink-0 mt-0.5" />
                          </div>
                          {src.snippet && (
                            <p className="text-xs text-fg-secondary leading-relaxed line-clamp-3">
                              {src.snippet}
                            </p>
                          )}
                          <div className="text-[11px] text-fg-muted truncate">{src.url}</div>
                        </a>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          ) : !loading ? (
            <div className="rounded-xl border border-dashed border-border bg-surface/50 p-10 text-center text-sm text-fg-muted">
              Enter a research question above to retrieve live sources from arXiv, OpenAlex, PubMed, and Wikipedia with a grounded summary.
            </div>
          ) : null}
        </div>

        <div className="space-y-3">
          <div className="rounded-xl border border-border bg-surface p-4 space-y-3">
            <div className="text-xs font-semibold text-fg">Saved Search Notes</div>
            {savedItems.length === 0 ? (
              <p className="text-xs text-fg-muted">
                Saved grounded reports appear here and sync across your devices via Firestore.
              </p>
            ) : (
              <div className="space-y-2">
                {savedItems.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-lg border border-border bg-bg p-3 flex items-start justify-between gap-2"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setErrorMsg(null);
                        setResult({
                          query: item.title,
                          answer: item.content,
                          sources: (item.sourceUrls ?? []).map((url, idx) => ({
                            sourceNumber: idx + 1,
                            url,
                            title: url,
                            domain: formatDomainFallback(url),
                            snippet: '',
                          })),
                          modelUsed: 'saved',
                          grounded: true,
                          synthesisStatus: 'ok',
                          invalidCitationsRemoved: [],
                          providerStatus: [],
                        });
                      }}
                      className="text-left min-w-0 flex-1 cursor-pointer"
                    >
                      <div className="text-xs font-medium text-fg truncate">{item.title}</div>
                      <div className="text-[11px] text-fg-muted line-clamp-2 mt-0.5">
                        {item.summary}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(item.id)}
                      aria-label="Delete saved search"
                      className="text-fg-muted hover:text-error p-1 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

