import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  BookOpen,
  Copy,
  FileText,
  Loader2,
  Plus,
  Quote,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '../../services/api.ts';
import { cn } from '../../utils/format.ts';
import {
  CITATION_STYLE_LABELS,
  type LibraryPaperResult,
  type LibraryPassageResult,
  type PaperCitationStyle,
  type PaperDetailResponse,
  type PaperReference,
} from './types.ts';

interface ReferencesPanelProps {
  paperId: number;
  sectionKey: string;
  citationStyle: PaperCitationStyle;
  references: PaperReference[];
  formattedBibliography: string;
  initialCiteDocId?: number | null;
  onDetailUpdate: (detail: PaperDetailResponse) => void;
  onInsertCitationMarker: (marker: string) => void;
  onInsertPassageExcerpt: (html: string) => void;
}

export function ReferencesPanel({
  paperId,
  sectionKey,
  citationStyle,
  references,
  formattedBibliography,
  initialCiteDocId,
  onDetailUpdate,
  onInsertCitationMarker,
  onInsertPassageExcerpt,
}: ReferencesPanelProps) {
  const [subTab, setSubTab] = useState<'refs' | 'library'>(initialCiteDocId ? 'library' : 'refs');
  const [libQuery, setLibQuery] = useState('');
  const [passageQuery, setPassageQuery] = useState('');
  const [passageLoading, setPassageLoading] = useState(false);
  const [passages, setPassages] = useState<LibraryPassageResult[] | null>(null);
  const [passageMessage, setPassageMessage] = useState<string>('');
  const [showAddManual, setShowAddManual] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [manualTitle, setManualTitle] = useState('');
  const [manualAuthors, setManualAuthors] = useState('');
  const [manualYear, setManualYear] = useState('');
  const [manualJournal, setManualJournal] = useState('');
  const [manualDoi, setManualDoi] = useState('');
  const [manualPages, setManualPages] = useState('');
  const [manualUrl, setManualUrl] = useState('');

  const { data: libraryPapers = [], isLoading: libLoading } = useQuery({
    queryKey: ['paper-studio-library', libQuery],
    enabled: subTab === 'library',
    queryFn: async () => {
      const res = await apiClient.get<{ papers: LibraryPaperResult[] }>(
        '/paper-studio/library/papers',
        { params: { q: libQuery.trim() || undefined } }
      );
      return res.data.papers;
    },
  });

  const handleAddFromLibrary = async (doc: LibraryPaperResult, pageRef?: string) => {
    setBusyId(`doc-${doc.id}`);
    try {
      const res = await apiClient.post<{ reference: PaperReference | null; detail: PaperDetailResponse }>(
        `/paper-studio/papers/${paperId}/references`,
        {
          documentId: doc.id,
          citedPageRef: pageRef || undefined,
        }
      );
      onDetailUpdate(res.data.detail);
      toast.success(`Added "${doc.title.slice(0, 40)}" to references.`);
      return res.data.reference;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to add reference.');
      return null;
    } finally {
      setBusyId(null);
    }
  };

  const handleAddManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualTitle.trim()) return toast.error('Title is required.');
    setBusyId('manual');
    try {
      const res = await apiClient.post<{ detail: PaperDetailResponse }>(
        `/paper-studio/papers/${paperId}/references`,
        {
          title: manualTitle.trim(),
          authors: manualAuthors
            .split(',')
            .map((a) => a.trim())
            .filter(Boolean),
          year: manualYear.trim() ? Number(manualYear.trim()) : null,
          journal: manualJournal.trim(),
          doi: manualDoi.trim(),
          pages: manualPages.trim(),
          url: manualUrl.trim(),
        }
      );
      onDetailUpdate(res.data.detail);
      setManualTitle('');
      setManualAuthors('');
      setManualYear('');
      setManualJournal('');
      setManualDoi('');
      setManualPages('');
      setManualUrl('');
      setShowAddManual(false);
      toast.success('Manual reference saved.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to add reference.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteRef = async (refId: number) => {
    setBusyId(`del-${refId}`);
    try {
      await apiClient.delete(`/paper-studio/papers/${paperId}/references/${refId}`);
      const refreshed = await apiClient.get<PaperDetailResponse>(`/paper-studio/papers/${paperId}`);
      onDetailUpdate(refreshed.data);
      toast.success('Reference removed.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to remove reference.');
    } finally {
      setBusyId(null);
    }
  };

  const handleInsertCite = async (ref: PaperReference, pageNumber?: number | null, excerpt?: string) => {
    setBusyId(`cite-${ref.id}`);
    try {
      const res = await apiClient.post<{ inlineMarker: string }>(
        `/paper-studio/papers/${paperId}/citations`,
        {
          referenceId: ref.id,
          sectionKey,
          documentId: ref.documentId,
          pageNumber: pageNumber ?? null,
          excerpt: excerpt ?? '',
        }
      );
      onInsertCitationMarker(res.data.inlineMarker);
      const refreshed = await apiClient.get<PaperDetailResponse>(`/paper-studio/papers/${paperId}`);
      onDetailUpdate(refreshed.data);
      toast.success(`Inserted citation ${res.data.inlineMarker}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to insert citation.');
    } finally {
      setBusyId(null);
    }
  };

  const handleSyncReferences = async (styleOverride?: PaperCitationStyle) => {
    setBusyId('sync');
    try {
      const res = await apiClient.post<PaperDetailResponse>(
        `/paper-studio/papers/${paperId}/references/sync`,
        { style: styleOverride ?? citationStyle }
      );
      onDetailUpdate(res.data);
      toast.success(
        `References section synced in ${(styleOverride ?? citationStyle).toUpperCase()} style.`
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to sync references.');
    } finally {
      setBusyId(null);
    }
  };

  const handleSearchPassages = async (e: React.FormEvent) => {
    e.preventDefault();
    if (passageQuery.trim().length < 2) return;
    setPassageLoading(true);
    setPassages(null);
    setPassageMessage('');
    try {
      const res = await apiClient.post<{
        found: boolean;
        message: string;
        passages: LibraryPassageResult[];
      }>('/paper-studio/library/passages', {
        query: passageQuery.trim(),
        topK: 6,
      });
      setPassages(res.data.passages);
      setPassageMessage(res.data.message);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Passage search failed.');
    } finally {
      setPassageLoading(false);
    }
  };

  const handleCitePassage = async (p: LibraryPassageResult) => {
    let targetRef = references.find((r) => r.documentId === p.documentId) ?? null;
    if (!targetRef) {
      const docMatch = libraryPapers.find((d) => d.id === p.documentId) ?? {
        id: p.documentId,
        title: p.title,
        originalFilename: p.title,
        authors: p.authors,
        publicationYear: p.publicationYear,
        primaryDiscipline: 'interdisciplinary',
        subfield: '',
        abstract: '',
        pageCount: 0,
        chunkCount: 0,
        status: 'ready',
        keyFindings: [],
      };
      targetRef = await handleAddFromLibrary(docMatch, `p. ${p.pageNumber}`);
    }
    if (targetRef) {
      await handleInsertCite(targetRef, p.pageNumber, p.excerpt.slice(0, 400));
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col p-3.5 text-xs">
      <div className="mb-3 grid grid-cols-2 gap-1 rounded-lg border border-border bg-bg p-1">
        <button
          type="button"
          onClick={() => setSubTab('refs')}
          className={cn(
            'rounded-md py-1.5 text-[11px] font-medium cursor-pointer',
            subTab === 'refs' ? 'bg-surface text-fg shadow-sm' : 'text-fg-muted hover:text-fg'
          )}
        >
          References ({references.length})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('library')}
          className={cn(
            'rounded-md py-1.5 text-[11px] font-medium cursor-pointer',
            subTab === 'library' ? 'bg-surface text-fg shadow-sm' : 'text-fg-muted hover:text-fg'
          )}
        >
          Research Library
        </button>
      </div>

      {subTab === 'refs' ? (
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-0.5">
          {/* Style switcher & actions */}
          <div className="flex flex-wrap items-center gap-1.5">
            {(['ieee', 'apa', 'mla', 'chicago'] as PaperCitationStyle[]).map((st) => (
              <button
                key={st}
                type="button"
                disabled={busyId === 'sync'}
                onClick={() => void handleSyncReferences(st)}
                className={cn(
                  'rounded-md border px-2 py-1 text-[10.5px] font-semibold cursor-pointer',
                  citationStyle === st
                    ? 'border-[#FF7518]/50 bg-[#FF7518]/15 text-[#FF7518]'
                    : 'border-border bg-surface text-fg-muted hover:text-fg'
                )}
              >
                {CITATION_STYLE_LABELS[st]}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setShowAddManual((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg border border-border-strong bg-surface px-2.5 py-1.5 text-[11px] font-medium text-fg hover:border-[#FF7518]/50 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Reference
            </button>
            <button
              type="button"
              disabled={busyId === 'sync' || references.length === 0}
              onClick={() => void handleSyncReferences()}
              className="inline-flex items-center gap-1 rounded-lg bg-[#FF7518] px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-[#e56410] disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className="h-3 w-3" />
              Sync List
            </button>
            {formattedBibliography && (
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard.writeText(formattedBibliography);
                  toast.success('Copied formatted bibliography.');
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-2 py-1.5 text-[11px] text-fg-muted hover:text-fg cursor-pointer"
              >
                <Copy className="h-3 w-3" />
                Copy
              </button>
            )}
          </div>

          {showAddManual && (
            <form
              onSubmit={(e) => void handleAddManual(e)}
              className="space-y-2 rounded-xl border border-border-strong bg-surface p-3"
            >
              <div className="text-[11px] font-semibold text-fg">Add Verified Reference</div>
              <input
                value={manualTitle}
                onChange={(e) => setManualTitle(e.target.value)}
                placeholder="Title (required)"
                className="w-full rounded border border-border bg-bg px-2.5 py-1.5 text-xs text-fg outline-none focus:border-[#FF7518]"
              />
              <input
                value={manualAuthors}
                onChange={(e) => setManualAuthors(e.target.value)}
                placeholder="Authors (comma-separated)"
                className="w-full rounded border border-border bg-bg px-2.5 py-1.5 text-xs text-fg outline-none focus:border-[#FF7518]"
              />
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  value={manualYear}
                  onChange={(e) => setManualYear(e.target.value)}
                  placeholder="Year (e.g., 2024)"
                  type="number"
                  className="w-full rounded border border-border bg-bg px-2.5 py-1.5 text-xs text-fg outline-none focus:border-[#FF7518]"
                />
                <input
                  value={manualPages}
                  onChange={(e) => setManualPages(e.target.value)}
                  placeholder="Pages (e.g., 12–24)"
                  className="w-full rounded border border-border bg-bg px-2.5 py-1.5 text-xs text-fg outline-none focus:border-[#FF7518]"
                />
              </div>
              <input
                value={manualJournal}
                onChange={(e) => setManualJournal(e.target.value)}
                placeholder="Journal / Venue / Publisher"
                className="w-full rounded border border-border bg-bg px-2.5 py-1.5 text-xs text-fg outline-none focus:border-[#FF7518]"
              />
              <input
                value={manualDoi}
                onChange={(e) => setManualDoi(e.target.value)}
                placeholder="DOI (leave blank if unknown)"
                className="w-full rounded border border-border bg-bg px-2.5 py-1.5 text-xs text-fg outline-none focus:border-[#FF7518]"
              />
              <input
                value={manualUrl}
                onChange={(e) => setManualUrl(e.target.value)}
                placeholder="https:// URL (optional)"
                className="w-full rounded border border-border bg-bg px-2.5 py-1.5 text-xs text-fg outline-none focus:border-[#FF7518]"
              />
              <div className="flex justify-end gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() => setShowAddManual(false)}
                  className="rounded px-2 py-1 text-fg-muted hover:text-fg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyId === 'manual'}
                  className="rounded-md bg-[#FF7518] px-3 py-1 font-semibold text-white hover:bg-[#e56410] disabled:opacity-60 cursor-pointer"
                >
                  Save Reference
                </button>
              </div>
            </form>
          )}

          {references.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border bg-surface/50 p-5 text-center text-[11px] text-fg-muted">
              No references yet. Add a paper from your Research Library or enter verified citation metadata manually.
            </div>
          ) : (
            <div className="space-y-2">
              {references.map((ref, idx) => (
                <div key={ref.id} className="space-y-1.5 rounded-xl border border-border bg-surface p-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <span className="mr-1.5 font-mono text-[10px] text-[#FF7518]">[{idx + 1}]</span>
                      <span className="text-[11px] font-semibold text-fg">{ref.title}</span>
                    </div>
                    <button
                      type="button"
                      disabled={busyId === `del-${ref.id}`}
                      onClick={() => void handleDeleteRef(ref.id)}
                      aria-label="Delete reference"
                      className="shrink-0 text-fg-muted hover:text-error cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <p className="text-[10.5px] leading-relaxed text-fg-muted">{ref.formattedCitation}</p>

                  {(ref.duplicateOfId || ref.incompleteFields.length > 0) && (
                    <div className="flex flex-wrap gap-1">
                      {ref.duplicateOfId && (
                        <span className="inline-flex items-center gap-1 rounded bg-error-subtle px-1.5 py-0.5 text-[10px] font-medium text-error">
                          <AlertTriangle className="h-2.5 w-2.5" /> Duplicate
                        </span>
                      )}
                      {ref.incompleteFields.length > 0 && (
                        <span className="rounded bg-amber-500/12 px-1.5 py-0.5 text-[10px] text-amber-700 dark:text-amber-300">
                          Missing: {ref.incompleteFields.join(', ')}
                        </span>
                      )}
                    </div>
                  )}

                  <div className="flex items-center justify-between pt-0.5">
                    <span className="text-[10px] text-fg-muted">
                      Cited {ref.citationCount}×{ref.documentId ? ' · Library' : ''}
                    </span>
                    <button
                      type="button"
                      disabled={busyId === `cite-${ref.id}`}
                      onClick={() => void handleInsertCite(ref)}
                      className="inline-flex items-center gap-1 rounded-md border border-[#FF7518]/40 bg-[#FF7518]/10 px-2 py-0.5 text-[10.5px] font-medium text-[#FF7518] hover:bg-[#FF7518]/20 cursor-pointer"
                    >
                      <Quote className="h-3 w-3" />
                      Cite in text
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-0.5">
          {/* RAG Passage Search */}
          <form onSubmit={(e) => void handleSearchPassages(e)} className="space-y-1.5">
            <label className="text-[11px] font-semibold text-fg">
              Find Supporting Evidence Passages
            </label>
            <div className="flex gap-1.5">
              <input
                value={passageQuery}
                onChange={(e) => setPassageQuery(e.target.value)}
                placeholder="Ask a claim or topic across uploaded PDFs…"
                className="min-w-0 flex-1 rounded-lg border border-border bg-bg px-2.5 py-1.5 text-xs text-fg outline-none focus:border-[#FF7518]"
              />
              <button
                type="submit"
                disabled={passageLoading}
                className="shrink-0 rounded-lg bg-[#FF7518] px-2.5 py-1.5 text-white hover:bg-[#e56410] disabled:opacity-60 cursor-pointer"
              >
                {passageLoading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Search className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
          </form>

          {passages !== null && (
            <div className="space-y-2 rounded-xl border border-border bg-surface/60 p-2.5">
              <div className="text-[10.5px] font-medium text-fg-muted">{passageMessage}</div>
              {passages.length === 0 ? (
                <div className="text-[11px] text-amber-600 dark:text-amber-400">
                  No matching evidence passage was found in your library. Do not cite unsupported claims.
                </div>
              ) : (
                passages.map((p) => (
                  <div key={p.chunkId} className="space-y-1.5 rounded-lg border border-border bg-bg p-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 text-[10.5px] font-semibold text-fg">
                        {p.title}
                      </div>
                      <span className="shrink-0 rounded bg-[#FF7518]/12 px-1.5 py-0.5 text-[10px] font-mono text-[#FF7518]">
                        p. {p.pageNumber}
                      </span>
                    </div>
                    <p className="line-clamp-4 text-[10.5px] leading-relaxed text-fg-muted">
                      “{p.excerpt}”
                    </p>
                    <div className="flex items-center gap-1.5 pt-0.5">
                      <button
                        type="button"
                        onClick={() => void handleCitePassage(p)}
                        className="inline-flex items-center gap-1 rounded bg-[#FF7518]/15 px-2 py-0.5 text-[10px] font-semibold text-[#FF7518] hover:bg-[#FF7518]/25 cursor-pointer"
                      >
                        <Quote className="h-2.5 w-2.5" /> Cite Source
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const snippet = `<blockquote>${p.excerpt.slice(0, 350).replace(/</g, '&lt;')} (${p.title.replace(/</g, '&lt;')}, p. ${p.pageNumber})</blockquote>`;
                          onInsertPassageExcerpt(snippet);
                          toast.success('Inserted quoted passage with page reference.');
                        }}
                        className="rounded border border-border px-2 py-0.5 text-[10px] text-fg-muted hover:text-fg cursor-pointer"
                      >
                        Insert Quote
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {/* Library papers browser */}
          <div className="space-y-2 border-t border-border pt-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-fg">Your Uploaded Papers</span>
              <span className="text-[10px] text-fg-muted">{libraryPapers.length}</span>
            </div>
            <input
              value={libQuery}
              onChange={(e) => setLibQuery(e.target.value)}
              placeholder="Filter papers by title or topic…"
              className="w-full rounded-lg border border-border bg-bg px-2.5 py-1.5 text-xs text-fg outline-none focus:border-[#FF7518]"
            />
            {libLoading ? (
              <div className="flex justify-center py-4 text-fg-muted">
                <Loader2 className="h-4 w-4 animate-spin" />
              </div>
            ) : libraryPapers.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border p-4 text-center text-[11px] text-fg-muted">
                <BookOpen className="mx-auto mb-1 h-4 w-4 opacity-50" />
                No papers found in your Research Library.
              </div>
            ) : (
              libraryPapers.map((doc) => {
                const alreadyAdded = references.some((r) => r.documentId === doc.id);
                const highlighted = initialCiteDocId === doc.id;
                return (
                  <div
                    key={doc.id}
                    className={cn(
                      'space-y-1 rounded-xl border p-2.5',
                      highlighted
                        ? 'border-[#FF7518] bg-[#FF7518]/8'
                        : 'border-border bg-surface'
                    )}
                  >
                    <div className="flex items-start gap-2">
                      <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#FF7518]" />
                      <div className="min-w-0 flex-1">
                        <div className="text-[11px] font-semibold leading-snug text-fg">
                          {doc.title}
                        </div>
                        <div className="mt-0.5 text-[10px] text-fg-muted">
                          {doc.authors.length > 0
                            ? doc.authors.slice(0, 3).join(', ')
                            : 'Author not reported'}
                          {doc.publicationYear ? ` · ${doc.publicationYear}` : ' · n.d.'}
                          {doc.pageCount ? ` · ${doc.pageCount} pp.` : ''}
                        </div>
                      </div>
                    </div>
                    <div className="flex justify-end pt-1">
                      <button
                        type="button"
                        disabled={alreadyAdded || busyId === `doc-${doc.id}`}
                        onClick={() => void handleAddFromLibrary(doc)}
                        className={cn(
                          'rounded-md px-2 py-1 text-[10.5px] font-medium cursor-pointer',
                          alreadyAdded
                            ? 'border border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                            : 'bg-[#FF7518]/15 text-[#FF7518] hover:bg-[#FF7518]/25'
                        )}
                      >
                        {alreadyAdded ? 'Added to References' : 'Add to References'}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
