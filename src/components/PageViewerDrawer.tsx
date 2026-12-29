import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, FileText, X } from 'lucide-react';
import { apiClient } from '../services/api.ts';
import type { DocumentPage } from '../types/research.ts';
import { Button, ErrorBanner, SkeletonRows } from './ui.tsx';

export function PageViewerDrawer({
  documentId,
  initialPage = 1,
  highlightExcerpt,
  onClose,
}: {
  documentId: number | null;
  initialPage?: number;
  highlightExcerpt?: string;
  onClose: () => void;
}) {
  const [pages, setPages] = useState<DocumentPage[]>([]);
  const [docTitle, setDocTitle] = useState('');
  const [activePage, setActivePage] = useState(initialPage);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!documentId) return;
    setLoading(true);
    setError(null);
    setActivePage(initialPage);
    apiClient
      .get<{ document: { id: number; title: string }; pages: DocumentPage[] }>(
        `/documents/${documentId}/pages`
      )
      .then(({ data }) => {
        setDocTitle(data.document.title);
        setPages(data.pages);
        if (data.pages.length > 0 && !data.pages.some((p) => p.pageNumber === initialPage)) {
          setActivePage(data.pages[0].pageNumber);
        }
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Unable to load pages'))
      .finally(() => setLoading(false));
  }, [documentId, initialPage]);

  if (!documentId) return null;

  const current = pages.find((p) => p.pageNumber === activePage) ?? pages[0];
  const currentIdx = pages.findIndex((p) => p.pageNumber === current?.pageNumber);

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-[1px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Extracted document page viewer"
    >
      <div
        className="w-full max-w-2xl h-full bg-surface border-l border-border flex flex-col shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-border">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs text-fg-muted">
              <FileText className="w-3.5 h-3.5" />
              <span>Source Text Inspector</span>
            </div>
            <h2 className="text-base font-semibold text-fg truncate mt-0.5">
              {docTitle || `Document #${documentId}`}
            </h2>
          </div>
          <button
            onClick={onClose}
            aria-label="Close source viewer"
            className="p-1.5 rounded-md text-fg-muted hover:bg-surface-hover cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center justify-between px-6 py-2.5 border-b border-border bg-surface-muted/40">
          <span className="text-xs font-mono tabular-nums text-fg-secondary">
            {current ? `Page ${current.pageNumber} of ${pages.length}` : 'Loading pages…'}
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              disabled={currentIdx <= 0}
              onClick={() => setActivePage(pages[currentIdx - 1].pageNumber)}
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              Prev
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={currentIdx < 0 || currentIdx >= pages.length - 1}
              onClick={() => setActivePage(pages[currentIdx + 1].pageNumber)}
            >
              Next
              <ChevronRight className="w-3.5 h-3.5" />
            </Button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {loading && <SkeletonRows rows={6} />}
          {error && <ErrorBanner message={error} />}
          {!loading && !error && highlightExcerpt && (
            <div className="p-3.5 rounded-lg border border-primary/30 bg-primary-subtle">
              <div className="text-xs font-medium text-primary-text mb-1">
                Cited Excerpt
              </div>
              <p className="text-xs text-fg-secondary leading-relaxed whitespace-pre-wrap">
                {highlightExcerpt}
              </p>
            </div>
          )}
          {!loading && !error && current && (
            <div className="text-sm leading-relaxed text-fg whitespace-pre-wrap font-sans">
              {current.textContent}
            </div>
          )}
          {!loading && !error && pages.length === 0 && (
            <p className="text-sm text-fg-muted">No extracted page text is stored for this document yet.</p>
          )}
        </div>
      </div>
    </div>
  );
}
