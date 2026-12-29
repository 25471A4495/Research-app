import { useRef, useState } from 'react';
import { AudioLines, Image as ImageIcon, Loader2, Search, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '../services/api.ts';

interface SemanticMatchItem {
  id: string;
  sourceType: 'paper_chunk' | 'custom_note';
  title: string;
  content: string;
  pageNumber?: number;
  documentId?: number;
  score: number;
}

interface SemanticMatchResponse {
  queryModality: 'text' | 'image' | 'audio';
  queryLabel: string;
  embeddingDimensions: number;
  totalCandidatesScored: number;
  modelUsed: string;
  matches: SemanticMatchItem[];
}

export function SmartSearchPage() {
  const mediaInputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState('');
  const [mediaFile, setMediaFile] = useState<File | null>(null);
  const [candidates, setCandidates] = useState('');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<SemanticMatchResponse | null>(null);

  const handleMatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim() && !mediaFile) {
      toast.error('Enter a text query or attach an image/audio file to match.');
      return;
    }
    setLoading(true);
    try {
      const formData = new FormData();
      if (query.trim()) formData.append('query', query.trim());
      if (candidates.trim()) formData.append('candidates', candidates.trim());
      if (mediaFile) formData.append('media', mediaFile);
      formData.append('topK', '10');

      const { data } = await apiClient.post<SemanticMatchResponse>(
        '/studio/semantic-match',
        formData,
        { headers: { 'Content-Type': 'multipart/form-data' } }
      );
      setResult(data);
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { error?: string } } })?.response?.data?.error ??
        (err instanceof Error ? err.message : 'Semantic matching failed.');
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-semibold text-fg tracking-tight">
          Smart Search &amp; Multimodal Match
        </h1>
        <p className="text-sm text-fg-secondary mt-1">
          Rank indexed paper passages and custom notes by cosine similarity using Gemini Embedding 2 across text, images, or audio.
        </p>
      </div>

      <form onSubmit={handleMatch} className="rounded-xl border border-border bg-surface p-5 space-y-4">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <label className="space-y-1.5 block">
            <span className="text-xs font-medium text-fg-secondary">Search Query (Text)</span>
            <div className="relative">
              <Search className="w-4 h-4 text-fg-muted absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="e.g., transformer attention scaling bottlenecks"
                className="w-full pl-9 pr-3 py-2.5 rounded-lg border border-border bg-bg text-sm text-fg focus:outline-none focus:ring-2 focus:ring-focus"
              />
            </div>
          </label>

          <div className="space-y-1.5">
            <span className="text-xs font-medium text-fg-secondary">Or Match by Image / Audio</span>
            <div className="flex items-center gap-2">
              <input
                ref={mediaInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,audio/mpeg,audio/wav,audio/webm,audio/ogg"
                onChange={(e) => setMediaFile(e.target.files?.[0] ?? null)}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => mediaInputRef.current?.click()}
                className="flex-1 inline-flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg border border-border bg-bg hover:bg-surface-hover text-xs font-medium text-fg cursor-pointer truncate"
              >
                <ImageIcon className="w-3.5 h-3.5 text-primary shrink-0" />
                <AudioLines className="w-3.5 h-3.5 text-secondary shrink-0" />
                <span className="truncate">
                  {mediaFile ? mediaFile.name : 'Attach Image or Audio Clip'}
                </span>
              </button>
              {mediaFile && (
                <button
                  type="button"
                  onClick={() => setMediaFile(null)}
                  className="px-2.5 py-2.5 rounded-lg border border-border text-xs text-fg-muted hover:text-error cursor-pointer"
                >
                  Clear
                </button>
              )}
            </div>
          </div>
        </div>

        <label className="space-y-1.5 block">
          <span className="text-xs font-medium text-fg-secondary">
            Optional Custom Candidate Passages (one per line — ranked alongside your library papers)
          </span>
          <textarea
            value={candidates}
            onChange={(e) => setCandidates(e.target.value)}
            rows={3}
            placeholder="FlashAttention tiles softmax computations inside SRAM for IO-aware speedups.&#10;Sparse mixture-of-experts routes tokens to a subset of feed-forward layers."
            className="w-full px-3 py-2 rounded-lg border border-border bg-bg text-sm text-fg placeholder:text-fg-muted focus:outline-none focus:ring-2 focus:ring-focus"
          />
        </label>

        <button
          type="submit"
          disabled={loading || (!query.trim() && !mediaFile)}
          className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-primary hover:bg-primary-hover text-sm font-medium text-on-primary disabled:opacity-50 cursor-pointer"
        >
          {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
          <span>{loading ? 'Computing Embeddings…' : 'Find Similar Matches'}</span>
        </button>
      </form>

      {result && (
        <div className="space-y-3">
          <div className="text-xs text-fg-muted">
            Scored {result.totalCandidatesScored} candidates ({result.queryModality} query ·{' '}
            {result.embeddingDimensions}-dim vector · {result.modelUsed})
          </div>

          {result.matches.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border bg-surface/50 p-8 text-center text-sm text-fg-muted">
              No embedded passages found yet. Upload a research paper or paste candidate passages above.
            </div>
          ) : (
            <div className="space-y-2.5">
              {result.matches.map((match) => {
                const pct = Math.max(0, Math.min(100, Math.round(match.score * 100)));
                return (
                  <div key={match.id} className="rounded-xl border border-border bg-surface p-4 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-sm font-semibold text-fg truncate">{match.title}</span>
                        {match.pageNumber ? (
                          <span className="text-[11px] font-mono text-fg-muted">
                            p.{match.pageNumber}
                          </span>
                        ) : (
                          <span className="text-[11px] text-fg-muted">custom</span>
                        )}
                      </div>
                      <span className="font-mono text-xs font-semibold text-primary tabular-nums">
                        {match.score.toFixed(4)} cosine
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-surface-muted overflow-hidden">
                      <div className="h-full bg-primary rounded-full" style={{ width: `${pct}%` }} />
                    </div>
                    <p className="text-xs text-fg-secondary leading-relaxed">{match.content}</p>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
