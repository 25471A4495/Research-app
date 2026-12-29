import { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardCheck,
  Loader2,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '../../services/api.ts';
import { cn } from '../../utils/format.ts';
import type { PaperReviewResult } from './types.ts';

interface ReviewPanelProps {
  paperId: number;
  onJumpToSection: (sectionKey: string) => void;
}

export function ReviewPanel({ paperId, onJumpToSection }: ReviewPanelProps) {
  const [includeAi, setIncludeAi] = useState(true);
  const [loading, setLoading] = useState(false);
  const [review, setReview] = useState<PaperReviewResult | null>(null);

  const runReview = async () => {
    setLoading(true);
    try {
      const res = await apiClient.post<PaperReviewResult>(
        `/paper-studio/papers/${paperId}/review`,
        { includeAi }
      );
      setReview(res.data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Paper review failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto p-3.5 text-xs">
      <div className="mb-3 space-y-2 rounded-xl border border-border bg-surface p-3">
        <div className="flex items-center gap-1.5 font-semibold text-fg">
          <ClipboardCheck className="h-4 w-4 text-[#FF7518]" />
          Quality & Completeness Review
        </div>
        <p className="text-[11px] leading-relaxed text-fg-muted">
          Checks missing sections, repeated sentences, citation coverage, objective alignment, and reference metadata completeness.
        </p>
        <label className="flex items-center gap-2 text-[11px] text-fg-muted cursor-pointer">
          <input
            type="checkbox"
            checked={includeAi}
            onChange={(e) => setIncludeAi(e.target.checked)}
          />
          Include optional AI advisory editorial critique
        </label>
        <button
          type="button"
          disabled={loading}
          onClick={() => void runReview()}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#FF7518] px-3 py-2 text-[11.5px] font-semibold text-white hover:bg-[#e56410] disabled:opacity-60 cursor-pointer"
        >
          {loading ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Reviewing draft…
            </>
          ) : (
            <>
              <ClipboardCheck className="h-3.5 w-3.5" /> Run Paper Review
            </>
          )}
        </button>
      </div>

      {review && (
        <div className="space-y-3">
          {/* Score & Stats */}
          <div className="rounded-xl border border-border bg-surface p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[11px] font-semibold text-fg">Structural Readiness</span>
              <span className="text-lg font-bold tabular-nums text-[#FF7518]">
                {review.readinessScore}/100
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1.5 text-[10.5px] text-fg-muted">
              <div>Words: <strong className="text-fg">{review.stats.totalWords}</strong></div>
              <div>Refs: <strong className="text-fg">{review.stats.referenceCount}</strong></div>
              <div>Empty sections: <strong className="text-fg">{review.stats.emptySections}</strong></div>
              <div>Citations linked: <strong className="text-fg">{review.stats.citationCount}</strong></div>
            </div>
          </div>

          {/* Verified Deterministic Findings */}
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-fg">
              <ShieldAlert className="h-3.5 w-3.5 text-amber-500" />
              Verified Findings ({review.verifiedFindings.length})
            </div>
            {review.verifiedFindings.length === 0 ? (
              <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-[11px] text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                No deterministic structural issues detected.
              </div>
            ) : (
              review.verifiedFindings.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => f.sectionKey && onJumpToSection(f.sectionKey)}
                  className={cn(
                    'w-full rounded-lg border p-2.5 text-left transition-colors cursor-pointer',
                    f.severity === 'high'
                      ? 'border-error/30 bg-error-subtle/60 hover:border-error/60'
                      : f.severity === 'medium'
                        ? 'border-amber-500/30 bg-amber-500/10 hover:border-amber-500/50'
                        : 'border-border bg-surface hover:border-border-strong'
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-fg">{f.title}</span>
                    <span className="shrink-0 text-[9.5px] font-semibold uppercase tracking-wide text-fg-muted">
                      {f.severity}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[10.5px] leading-relaxed text-fg-muted">{f.detail}</p>
                </button>
              ))
            )}
          </div>

          {/* Advisory Writing Suggestions */}
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-fg">
              <Sparkles className="h-3.5 w-3.5 text-[#FF7518]" />
              Writing Suggestions ({review.writingSuggestions.length})
            </div>
            {review.aiSummary && (
              <div className="rounded-lg border border-border bg-surface/70 p-2.5 text-[11px] leading-relaxed text-fg">
                {review.aiSummary}
              </div>
            )}
            {review.writingSuggestions.length === 0 ? (
              <div className="rounded-lg border border-border bg-surface/50 p-2.5 text-[11px] text-fg-muted">
                No additional editorial suggestions returned.
              </div>
            ) : (
              review.writingSuggestions.map((s) => (
                <div
                  key={s.id}
                  className="rounded-lg border border-border bg-surface p-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-fg">{s.title}</span>
                    <span className="rounded bg-surface-elevated px-1.5 py-0.5 text-[9.5px] uppercase text-fg-muted">
                      {s.source}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[10.5px] leading-relaxed text-fg-muted">{s.suggestion}</p>
                </div>
              ))
            )}
          </div>

          {/* Honest disclaimer */}
          <div className="flex items-start gap-1.5 rounded-lg border border-border bg-bg p-2.5 text-[10px] leading-relaxed text-fg-muted">
            <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
            {review.disclaimer}
          </div>
        </div>
      )}
    </div>
  );
}
