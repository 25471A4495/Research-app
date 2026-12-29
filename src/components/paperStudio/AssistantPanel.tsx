import { useState } from 'react';
import { Sparkles, Loader2, AlertTriangle, Check, Plus, Replace, X, BookOpen } from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '../../services/api.ts';
import { cn } from '../../utils/format.ts';
import {
  AI_ACTION_META,
  type AiAssistResponse,
  type AiWritingAction,
} from './types.ts';

interface AssistantPanelProps {
  paperId: number;
  sectionKey: string;
  sectionHeading: string;
  selectedText: string;
  onInsertBelow: (html: string) => void;
  onReplaceSelection: (html: string, hadSelection: boolean) => void;
}

export function AssistantPanel({
  paperId,
  sectionKey,
  sectionHeading,
  selectedText,
  onInsertBelow,
  onReplaceSelection,
}: AssistantPanelProps) {
  const [selectedAction, setSelectedAction] = useState<AiWritingAction>('improve_language');
  const [instructions, setInstructions] = useState('');
  const [includeLibrary, setIncludeLibrary] = useState(true);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<AiAssistResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runAction = async (action: AiWritingAction) => {
    setSelectedAction(action);
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.post<AiAssistResponse>(`/paper-studio/papers/${paperId}/ai-assist`, {
        action,
        sectionKey,
        selectedText: selectedText || undefined,
        instructions: instructions.trim() || undefined,
        includeLibraryContext: includeLibrary,
      });
      setResult(res.data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Writing assistant request failed.';
      setError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto p-3.5 text-xs">
      <div className="mb-3 rounded-lg border border-[#FF7518]/25 bg-[#FF7518]/8 p-2.5 text-[11px] leading-relaxed text-fg-muted">
        <div className="mb-1 flex items-center gap-1.5 font-semibold text-[#FF7518]">
          <Sparkles className="h-3.5 w-3.5" />
          Optional AI Writing Assistant
        </div>
        Suggestions never overwrite your draft automatically. You can author freely without AI or apply a previewed revision.
      </div>

      <div className="mb-2 flex items-center justify-between text-[11px]">
        <span className="font-medium text-fg">Active section: {sectionHeading}</span>
        {selectedText ? (
          <span className="rounded bg-[#FF7518]/15 px-1.5 py-0.5 font-medium text-[#FF7518]">
            Selection ({selectedText.split(/\s+/).length}w)
          </span>
        ) : (
          <span className="text-fg-muted">Full section</span>
        )}
      </div>

      <label className="mb-2.5 flex items-center gap-2 text-[11px] text-fg-muted cursor-pointer">
        <input
          type="checkbox"
          checked={includeLibrary}
          onChange={(e) => setIncludeLibrary(e.target.checked)}
        />
        Include verified Research Library passages when relevant
      </label>

      <textarea
        value={instructions}
        onChange={(e) => setInstructions(e.target.value)}
        placeholder="Optional guidance (e.g., focus on clarity, keep formal IEEE tone)…"
        rows={2}
        className="mb-3 w-full resize-none rounded-lg border border-border bg-bg px-2.5 py-2 text-xs text-fg placeholder:text-fg-muted/60 outline-none focus:border-[#FF7518]"
      />

      <div className="mb-3 grid grid-cols-2 gap-1.5">
        {AI_ACTION_META.map((item) => (
          <button
            key={item.id}
            type="button"
            disabled={loading}
            onClick={() => void runAction(item.id)}
            className={cn(
              'rounded-lg border px-2 py-2 text-left transition-colors cursor-pointer disabled:opacity-60',
              selectedAction === item.id
                ? 'border-[#FF7518]/50 bg-[#FF7518]/12 text-fg'
                : 'border-border bg-surface hover:border-border-strong text-fg'
            )}
          >
            <div className="text-[11px] font-semibold leading-tight">{item.label}</div>
            <div className="mt-0.5 text-[10px] leading-tight text-fg-muted">{item.description}</div>
          </button>
        ))}
      </div>

      {loading && (
        <div className="flex items-center justify-center gap-2 rounded-lg border border-border bg-surface py-6 text-xs text-fg-muted">
          <Loader2 className="h-4 w-4 animate-spin text-[#FF7518]" />
          Drafting preview suggestion…
        </div>
      )}

      {error && !loading && (
        <div className="rounded-lg border border-error/30 bg-error-subtle p-3 text-[11px] text-error">
          {error}
        </div>
      )}

      {result && !loading && (
        <div className="space-y-2.5 rounded-xl border border-border-strong bg-surface p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-fg">
              Preview · {AI_ACTION_META.find((a) => a.id === result.action)?.label ?? result.action}
            </span>
            <button
              type="button"
              onClick={() => setResult(null)}
              aria-label="Discard suggestion"
              className="text-fg-muted hover:text-fg cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="max-h-56 overflow-y-auto whitespace-pre-wrap rounded-lg border border-border bg-bg p-2.5 text-[11.5px] leading-relaxed text-fg">
            {result.suggestion}
          </div>

          {result.rationale && (
            <p className="text-[11px] leading-relaxed text-fg-muted">
              <strong className="text-fg">Why:</strong> {result.rationale}
            </p>
          )}

          {result.warnings.length > 0 && (
            <div className="space-y-1 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-[10.5px] text-amber-700 dark:text-amber-300">
              <div className="flex items-center gap-1 font-semibold">
                <AlertTriangle className="h-3 w-3 shrink-0" />
                Verification notes
              </div>
              {result.warnings.map((w, i) => (
                <div key={i}>• {w}</div>
              ))}
            </div>
          )}

          {result.groundedSources.length > 0 && (
            <div className="space-y-1 rounded-lg border border-border bg-bg/70 p-2 text-[10.5px] text-fg-muted">
              <div className="flex items-center gap-1 font-semibold text-fg">
                <BookOpen className="h-3 w-3 text-[#FF7518]" />
                Library sources consulted
              </div>
              {result.groundedSources.map((s, i) => (
                <div key={`${s.documentId}-${s.pageNumber}-${i}`} className="truncate">
                  • {s.title} (p. {s.pageNumber})
                </div>
              ))}
            </div>
          )}

          <div className="flex flex-wrap gap-1.5 pt-1">
            <button
              type="button"
              onClick={() => {
                onInsertBelow(result.suggestionHtml);
                toast.success('Inserted AI suggestion below current text.');
                setResult(null);
              }}
              className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-[#FF7518] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#e56410] cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              Insert Below
            </button>
            <button
              type="button"
              onClick={() => {
                onReplaceSelection(result.suggestionHtml, result.appliedToSelection);
                toast.success(
                  result.appliedToSelection
                    ? 'Replaced selected passage.'
                    : 'Replaced active section content.'
                );
                setResult(null);
              }}
              className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-border-strong bg-surface-elevated px-2.5 py-1.5 text-[11px] font-semibold text-fg hover:border-[#FF7518]/50 cursor-pointer"
            >
              <Replace className="h-3.5 w-3.5" />
              {result.appliedToSelection ? 'Replace Selection' : 'Replace Section'}
            </button>
            <button
              type="button"
              onClick={() => setResult(null)}
              className="inline-flex items-center justify-center gap-1 rounded-lg border border-border px-2.5 py-1.5 text-[11px] text-fg-muted hover:text-fg cursor-pointer"
            >
              <Check className="h-3 w-3" />
              Dismiss
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
