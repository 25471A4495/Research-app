import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  BookMarked,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Download,
  FileText,
  History,
  Loader2,
  PenTool,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '../services/api.ts';
import { cn, formatRelativeTime } from '../utils/format.ts';
import {
  RichAcademicEditor,
  type RichAcademicEditorHandle,
} from '../components/paperStudio/RichAcademicEditor.tsx';
import { AssistantPanel } from '../components/paperStudio/AssistantPanel.tsx';
import { ReferencesPanel } from '../components/paperStudio/ReferencesPanel.tsx';
import { ReviewPanel } from '../components/paperStudio/ReviewPanel.tsx';
import {
  CITATION_STYLE_LABELS,
  PAPER_TYPE_LABELS,
  type PaperCitationStyle,
  type PaperDetailResponse,
  type PaperStatus,
  type PaperType,
  type ResearchPaperSummary,
  type SectionStatus,
} from '../components/paperStudio/types.ts';

type RightTab = 'refs' | 'assistant' | 'review';

export function PaperStudioPage() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const citeDocParam = searchParams.get('citeDoc');
  const initialCiteDocId = citeDocParam ? Number(citeDocParam) || null : null;

  const [selectedPaperId, setSelectedPaperId] = useState<number | null>(() => {
    const raw = searchParams.get('paper');
    const n = raw ? Number(raw) : NaN;
    return Number.isInteger(n) && n > 0 ? n : null;
  });
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | PaperStatus>('all');
  const [createOpen, setCreateOpen] = useState(false);

  // Dashboard list
  const { data: papers = [], isLoading: listLoading, refetch: refetchList } = useQuery({
    queryKey: ['paper-studio-list', searchQuery, statusFilter],
    queryFn: async () => {
      const res = await apiClient.get<{ papers: ResearchPaperSummary[] }>('/paper-studio/papers', {
        params: {
          q: searchQuery.trim() || undefined,
          status: statusFilter === 'all' ? undefined : statusFilter,
        },
      });
      return res.data.papers;
    },
  });

  // Active paper detail
  const [detail, setDetail] = useState<PaperDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [activeSectionKey, setActiveSectionKey] = useState<string>('abstract');
  const [rightTab, setRightTab] = useState<RightTab>(initialCiteDocId ? 'refs' : 'refs');
  const [selectedText, setSelectedText] = useState('');
  const [saveState, setSaveState] = useState<'saved' | 'dirty' | 'saving' | 'error'>('saved');
  const [exporting, setExporting] = useState<'docx' | 'pdf' | null>(null);
  const [versionsOpen, setVersionsOpen] = useState(false);

  const editorRef = useRef<RichAcademicEditorHandle>(null);
  const autosaveTimerRef = useRef<number | null>(null);
  const dirtyBufferRef = useRef<{ sectionKey: string; html: string } | null>(null);

  const openPaper = async (paperId: number) => {
    setSelectedPaperId(paperId);
    setDetailLoading(true);
    setSaveState('saved');
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('paper', String(paperId));
      return next;
    });
    try {
      const res = await apiClient.get<PaperDetailResponse>(`/paper-studio/papers/${paperId}`);
      setDetail(res.data);
      const preferred =
        res.data.sections.find((s) => s.sectionKey === 'abstract') ?? res.data.sections[0];
      if (preferred) setActiveSectionKey(preferred.sectionKey);
      if (initialCiteDocId) setRightTab('refs');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to open paper.');
      setSelectedPaperId(null);
      setDetail(null);
    } finally {
      setDetailLoading(false);
    }
  };

  useEffect(() => {
    if (selectedPaperId && !detail && !detailLoading) {
      void openPaper(selectedPaperId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedPaperId]);

  useEffect(() => {
    return () => {
      if (autosaveTimerRef.current) window.clearTimeout(autosaveTimerRef.current);
    };
  }, []);

  const persistSection = async (
    paperId: number,
    sectionKey: string,
    html: string,
    saveKind: 'manual' | 'autosave',
    opts?: { status?: SectionStatus; createSnapshot?: boolean }
  ) => {
    setSaveState('saving');
    try {
      const res = await apiClient.put<{
        section: PaperDetailResponse['sections'][number];
        paper: PaperDetailResponse['paper'];
      }>(`/paper-studio/papers/${paperId}/sections/${sectionKey}`, {
        contentHtml: html,
        saveKind,
        status: opts?.status,
        createSnapshot: opts?.createSnapshot ?? false,
      });
      setDetail((prev) => {
        if (!prev || prev.paper.id !== paperId) return prev;
        return {
          ...prev,
          paper: res.data.paper,
          sections: prev.sections.map((s) => (s.sectionKey === sectionKey ? res.data.section : s)),
        };
      });
      dirtyBufferRef.current = null;
      setSaveState('saved');
      if (saveKind === 'manual') {
        toast.success('Section saved.');
        void queryClient.invalidateQueries({ queryKey: ['paper-studio-list'] });
      }
    } catch (err) {
      setSaveState('error');
      toast.error(err instanceof Error ? err.message : 'Failed to save section.');
    }
  };

  const handleContentChange = (sectionKey: string, html: string) => {
    if (!detail) return;
    setSaveState('dirty');
    dirtyBufferRef.current = { sectionKey, html };
    if (autosaveTimerRef.current) window.clearTimeout(autosaveTimerRef.current);
    const paperId = detail.paper.id;
    autosaveTimerRef.current = window.setTimeout(() => {
      void persistSection(paperId, sectionKey, html, 'autosave');
    }, 1500);
  };

  const handleManualSave = (sectionKey: string, html: string) => {
    if (!detail) return;
    if (autosaveTimerRef.current) window.clearTimeout(autosaveTimerRef.current);
    void persistSection(detail.paper.id, sectionKey, html, 'manual', { createSnapshot: true });
  };

  const handleSectionStatus = (sectionKey: string, status: SectionStatus) => {
    if (!detail) return;
    const html =
      activeSectionKey === sectionKey && editorRef.current
        ? editorRef.current.getCurrentHtml()
        : detail.sections.find((s) => s.sectionKey === sectionKey)?.contentHtml ?? '';
    void persistSection(detail.paper.id, sectionKey, html, 'manual', { status });
  };

  const handlePaperStatusChange = async (status: PaperStatus) => {
    if (!detail) return;
    try {
      const res = await apiClient.patch<PaperDetailResponse>(`/paper-studio/papers/${detail.paper.id}`, {
        status,
      });
      setDetail(res.data);
      void refetchList();
      toast.success(`Paper marked as ${status.replace('_', ' ')}.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update paper status.');
    }
  };

  const handleDeletePaper = async (paperId: number, title: string) => {
    try {
      await apiClient.delete(`/paper-studio/papers/${paperId}`);
      toast.success(`Deleted "${title.slice(0, 40)}".`);
      if (selectedPaperId === paperId) {
        setSelectedPaperId(null);
        setDetail(null);
        setSearchParams({});
      }
      void refetchList();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete paper.');
    }
  };

  const handleDuplicatePaper = async (paperId: number) => {
    try {
      const res = await apiClient.post<PaperDetailResponse>(`/paper-studio/papers/${paperId}/duplicate`);
      void refetchList();
      toast.success('Duplicated paper draft.');
      setDetail(res.data);
      setSelectedPaperId(res.data.paper.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to duplicate paper.');
    }
  };

  const handleExport = async (format: 'docx' | 'pdf') => {
    if (!detail) return;
    // Flush unsaved edits before exporting
    if (dirtyBufferRef.current) {
      await persistSection(
        detail.paper.id,
        dirtyBufferRef.current.sectionKey,
        dirtyBufferRef.current.html,
        'autosave'
      );
    }
    setExporting(format);
    try {
      const res = await apiClient.get<Blob>(`/paper-studio/papers/${detail.paper.id}/export`, {
        params: { format, style: detail.paper.citationStyle },
        responseType: 'blob',
      });
      const blob = new Blob([res.data], {
        type:
          format === 'pdf'
            ? 'application/pdf'
            : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const slug =
        detail.paper.title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 50) || 'research-paper';
      a.href = url;
      a.download = `${slug}.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast.success(`Exported ${format.toUpperCase()} document.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `Failed to export ${format.toUpperCase()}.`);
    } finally {
      setExporting(null);
    }
  };

  const handleRestoreVersion = async (versionId: number, versionNumber: number) => {
    if (!detail) return;
    try {
      const res = await apiClient.post<PaperDetailResponse>(
        `/paper-studio/papers/${detail.paper.id}/versions/${versionId}/restore`
      );
      setDetail(res.data);
      setVersionsOpen(false);
      toast.success(`Restored version v${versionNumber}.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to restore version.');
    }
  };

  const activeSection = useMemo(
    () => detail?.sections.find((s) => s.sectionKey === activeSectionKey) ?? detail?.sections[0] ?? null,
    [detail, activeSectionKey]
  );

  const dashboardStats = useMemo(() => {
    const total = papers.length;
    const completed = papers.filter((p) => p.status === 'completed').length;
    const totalWords = papers.reduce((s, p) => s + p.wordCount, 0);
    const totalRefs = papers.reduce((s, p) => s + p.referenceCount, 0);
    return { total, completed, totalWords, totalRefs };
  }, [papers]);

  // =========================================================================
  // EDITOR WORKSPACE VIEW
  // =========================================================================
  if (selectedPaperId && detail) {
    return (
      <div className="flex h-[calc(100vh-5rem)] min-h-[600px] flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-sm">
        {/* Top bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-3.5 py-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => {
                setSelectedPaperId(null);
                setDetail(null);
                setSearchParams({});
                void refetchList();
              }}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border bg-bg text-fg-muted hover:text-fg cursor-pointer"
              title="Back to My Papers"
              aria-label="Back to My Papers"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <div className="min-w-0">
              <h1 className="truncate text-sm font-bold text-fg">{detail.paper.title}</h1>
              <div className="flex flex-wrap items-center gap-2 text-[10.5px] text-fg-muted">
                <span>{PAPER_TYPE_LABELS[detail.paper.paperType]}</span>
                <span>·</span>
                <span>{detail.paper.domain}</span>
                <span>·</span>
                <span className="tabular-nums">{detail.paper.wordCount.toLocaleString()} words</span>
                <span>·</span>
                <span>{CITATION_STYLE_LABELS[detail.paper.citationStyle]}</span>
                <span>·</span>
                <span>v{detail.paper.activeVersion}</span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <select
              value={detail.paper.status}
              onChange={(e) => void handlePaperStatusChange(e.target.value as PaperStatus)}
              className="rounded-lg border border-border bg-bg px-2.5 py-1.5 text-[11px] font-medium text-fg outline-none cursor-pointer"
              aria-label="Paper status"
            >
              <option value="draft">Draft</option>
              <option value="in_review">In Review</option>
              <option value="completed">Completed</option>
            </select>

            <button
              type="button"
              onClick={() => setVersionsOpen(true)}
              className="inline-flex items-center gap-1 rounded-lg border border-border bg-bg px-2.5 py-1.5 text-[11px] font-medium text-fg hover:border-border-strong cursor-pointer"
            >
              <History className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Versions</span>
            </button>

            <button
              type="button"
              disabled={exporting !== null}
              onClick={() => void handleExport('docx')}
              className="inline-flex items-center gap-1 rounded-lg border border-border-strong bg-surface-elevated px-2.5 py-1.5 text-[11px] font-semibold text-fg hover:border-[#FF7518]/50 disabled:opacity-60 cursor-pointer"
            >
              {exporting === 'docx' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              DOCX
            </button>

            <button
              type="button"
              disabled={exporting !== null}
              onClick={() => void handleExport('pdf')}
              className="inline-flex items-center gap-1 rounded-lg bg-[#FF7518] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#e56410] disabled:opacity-60 cursor-pointer"
            >
              {exporting === 'pdf' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              PDF
            </button>
          </div>
        </div>

        {/* 3-pane workspace */}
        <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[220px_minmax(0,1fr)_320px]">
          {/* Left: 12 Section Navigator */}
          <aside className="flex min-h-0 flex-col border-b border-border bg-surface/60 lg:border-r lg:border-b-0">
            <div className="border-b border-border px-3 py-2 text-[10.5px] font-semibold uppercase tracking-wider text-fg-muted">
              Paper Sections
            </div>
            <div className="flex gap-1 overflow-x-auto p-2 lg:flex-1 lg:flex-col lg:overflow-y-auto">
              {detail.sections.map((sec) => {
                const active = sec.sectionKey === activeSection?.sectionKey;
                return (
                  <button
                    key={sec.sectionKey}
                    type="button"
                    onClick={() => {
                      if (dirtyBufferRef.current) {
                        void persistSection(
                          detail.paper.id,
                          dirtyBufferRef.current.sectionKey,
                          dirtyBufferRef.current.html,
                          'autosave'
                        );
                      }
                      setActiveSectionKey(sec.sectionKey);
                    }}
                    className={cn(
                      'flex shrink-0 items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors cursor-pointer lg:w-full',
                      active
                        ? 'bg-[#FF7518]/14 font-semibold text-[#FF7518]'
                        : 'text-fg hover:bg-surface-elevated'
                    )}
                  >
                    <span className="truncate">{sec.heading}</span>
                    <span className="flex shrink-0 items-center gap-1 text-[10px] text-fg-muted">
                      {sec.status === 'completed' ? (
                        <CheckCircle2 className="h-3 w-3 text-emerald-500" />
                      ) : sec.wordCount > 0 ? (
                        <span className="tabular-nums">{sec.wordCount}</span>
                      ) : (
                        <span className="opacity-40">—</span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Center: Rich Academic Editor */}
          <main className="flex min-h-[380px] min-w-0 flex-col">
            {activeSection && (
              <RichAcademicEditor
                ref={editorRef}
                section={activeSection}
                saveState={saveState}
                lastSavedAt={detail.paper.lastSavedAt}
                saveKind={detail.paper.saveKind}
                onContentChange={handleContentChange}
                onManualSave={handleManualSave}
                onStatusChange={handleSectionStatus}
                onOpenReferences={() => setRightTab('refs')}
                onSelectionChange={setSelectedText}
              />
            )}
          </main>

          {/* Right: References / AI Writing Assistant / Paper Review */}
          <aside className="flex min-h-[340px] min-w-0 flex-col border-t border-border bg-surface lg:border-t-0 lg:border-l">
            <div className="grid grid-cols-3 border-b border-border bg-surface">
              {[
                { id: 'refs' as const, label: 'References', icon: BookMarked },
                { id: 'assistant' as const, label: 'AI Assist', icon: Sparkles },
                { id: 'review' as const, label: 'Review', icon: ClipboardCheck },
              ].map((t) => {
                const Icon = t.icon;
                const active = rightTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setRightTab(t.id)}
                    className={cn(
                      'inline-flex items-center justify-center gap-1 border-b-2 py-2.5 text-[11px] font-semibold cursor-pointer',
                      active
                        ? 'border-[#FF7518] text-[#FF7518]'
                        : 'border-transparent text-fg-muted hover:text-fg'
                    )}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {t.label}
                  </button>
                );
              })}
            </div>

            <div className="min-h-0 flex-1 overflow-hidden">
              {rightTab === 'refs' && activeSection && (
                <ReferencesPanel
                  paperId={detail.paper.id}
                  sectionKey={activeSection.sectionKey}
                  citationStyle={detail.paper.citationStyle}
                  references={detail.references}
                  formattedBibliography={detail.formattedBibliography}
                  initialCiteDocId={initialCiteDocId}
                  onDetailUpdate={(next) => setDetail(next)}
                  onInsertCitationMarker={(marker) => {
                    editorRef.current?.insertHtmlAtCursor(` ${marker} `);
                  }}
                  onInsertPassageExcerpt={(html) => {
                    editorRef.current?.appendHtml(html);
                  }}
                />
              )}

              {rightTab === 'assistant' && activeSection && (
                <AssistantPanel
                  paperId={detail.paper.id}
                  sectionKey={activeSection.sectionKey}
                  sectionHeading={activeSection.heading}
                  selectedText={selectedText}
                  onInsertBelow={(html) => editorRef.current?.appendHtml(html)}
                  onReplaceSelection={(html, hadSel) =>
                    editorRef.current?.replaceSelectionOrAll(html, hadSel)
                  }
                />
              )}

              {rightTab === 'review' && (
                <ReviewPanel
                  paperId={detail.paper.id}
                  onJumpToSection={(key) => setActiveSectionKey(key)}
                />
              )}
            </div>
          </aside>
        </div>

        {/* Version History Modal */}
        {versionsOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div className="flex max-h-[80vh] w-full max-w-md flex-col rounded-2xl border border-border-strong bg-surface p-5 shadow-xl">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-bold text-fg">Version History</h3>
                <button
                  type="button"
                  onClick={() => setVersionsOpen(false)}
                  className="text-fg-muted hover:text-fg cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
                {detail.versions.length === 0 ? (
                  <p className="py-6 text-center text-xs text-fg-muted">No saved versions yet.</p>
                ) : (
                  detail.versions.map((v) => (
                    <div
                      key={v.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-border bg-bg p-3 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-fg">
                          v{v.versionNumber} · {v.wordCount.toLocaleString()} words
                        </div>
                        <div className="truncate text-[11px] text-fg-muted">
                          {v.note || 'Snapshot'} · {formatRelativeTime(v.createdAt)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleRestoreVersion(v.id, v.versionNumber)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border-strong px-2.5 py-1 text-[11px] font-medium text-fg hover:border-[#FF7518]/50 hover:text-[#FF7518] cursor-pointer"
                      >
                        <RotateCcw className="h-3 w-3" /> Restore
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (selectedPaperId && detailLoading) {
    return (
      <div className="flex min-h-[420px] items-center justify-center gap-2 text-sm text-fg-muted">
        <Loader2 className="h-5 w-5 animate-spin text-[#FF7518]" />
        Opening research paper…
      </div>
    );
  }

  // =========================================================================
  // MY PAPERS DASHBOARD VIEW
  // =========================================================================
  return (
    <div className="mx-auto max-w-6xl space-y-6 pb-8">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="mb-1 inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#FF7518]">
            <PenTool className="h-3.5 w-3.5" />
            Research Paper Studio
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-fg">
            From Research Intelligence to Academic Writing.
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-fg-muted">
            Draft structured manuscripts with 12 academic sections, verified Research Library citations, optional AI editing suggestions, quality reviews, and DOCX/PDF export.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="inline-flex items-center gap-2 rounded-xl bg-[#FF7518] px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-[#e56410] cursor-pointer"
        >
          <Plus className="h-4 w-4" />
          Create New Paper
        </button>
      </div>

      {initialCiteDocId && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-[#FF7518]/35 bg-[#FF7518]/10 px-4 py-3 text-xs text-fg">
          <span>
            Ready to cite Research Library document <strong>#{initialCiteDocId}</strong>. Open a draft below or create a new paper to insert it.
          </span>
          <button
            type="button"
            onClick={() => setSearchParams({})}
            className="text-fg-muted hover:text-fg cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Stats Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: 'My Papers', value: dashboardStats.total },
          { label: 'Completed', value: dashboardStats.completed },
          { label: 'Total Words', value: dashboardStats.totalWords.toLocaleString() },
          { label: 'Saved References', value: dashboardStats.totalRefs },
        ].map((st) => (
          <div key={st.label} className="rounded-xl border border-border bg-surface px-4 py-3">
            <div className="text-[11px] font-medium text-fg-muted">{st.label}</div>
            <div className="mt-1 text-xl font-bold tabular-nums text-fg">{st.value}</div>
          </div>
        ))}
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative min-w-[220px] flex-1 max-w-sm">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-fg-muted" />
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search papers by title, domain, or topic…"
            className="w-full rounded-xl border border-border bg-surface py-2 pr-3 pl-9 text-xs text-fg outline-none focus:border-[#FF7518]"
          />
        </div>
        {(['all', 'draft', 'in_review', 'completed'] as const).map((st) => (
          <button
            key={st}
            type="button"
            onClick={() => setStatusFilter(st)}
            className={cn(
              'rounded-lg border px-3 py-1.5 text-xs font-medium capitalize cursor-pointer',
              statusFilter === st
                ? 'border-[#FF7518]/50 bg-[#FF7518]/12 text-[#FF7518]'
                : 'border-border bg-surface text-fg-muted hover:text-fg'
            )}
          >
            {st.replace('_', ' ')}
          </button>
        ))}
      </div>

      {/* Papers list */}
      {listLoading ? (
        <div className="flex justify-center py-14 text-fg-muted">
          <Loader2 className="h-5 w-5 animate-spin text-[#FF7518]" />
        </div>
      ) : papers.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border-strong bg-surface/60 px-6 py-16 text-center">
          <FileText className="mx-auto mb-3 h-9 w-9 text-[#FF7518]/70" />
          <h3 className="text-base font-semibold text-fg">No research papers yet</h3>
          <p className="mx-auto mt-1 max-w-md text-xs text-fg-muted">
            Create your first manuscript to organize sections, pull verified passages from your Research Library, manage IEEE/APA/MLA/Chicago citations, and export DOCX or PDF files.
          </p>
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="mt-5 inline-flex items-center gap-1.5 rounded-xl bg-[#FF7518] px-4 py-2 text-xs font-semibold text-white hover:bg-[#e56410] cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            Create Your First Paper
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {papers.map((p) => {
            const pct = Math.round((p.filledSectionCount / Math.max(1, p.sectionCount)) * 100);
            return (
              <div
                key={p.id}
                className="flex flex-col justify-between gap-3 rounded-2xl border border-border bg-surface p-4 transition-colors hover:border-[#FF7518]/45"
              >
                <div className="space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => void openPaper(p.id)}
                      className="text-left text-sm font-bold text-fg hover:text-[#FF7518] cursor-pointer"
                    >
                      {p.title}
                    </button>
                    <span
                      className={cn(
                        'shrink-0 rounded-md border px-2 py-0.5 text-[10px] font-semibold capitalize',
                        p.status === 'completed'
                          ? 'border-emerald-500/35 bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                          : p.status === 'in_review'
                            ? 'border-amber-500/35 bg-amber-500/12 text-amber-600 dark:text-amber-400'
                            : 'border-[#FF7518]/30 bg-[#FF7518]/10 text-[#FF7518]'
                      )}
                    >
                      {p.status.replace('_', ' ')}
                    </span>
                  </div>
                  <div className="text-[11px] text-fg-muted">
                    {PAPER_TYPE_LABELS[p.paperType]} · {p.domain}
                    {p.topic ? ` · ${p.topic}` : ''}
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="flex justify-between text-[10.5px] text-fg-muted">
                    <span>
                      {p.filledSectionCount}/{p.sectionCount} sections started
                    </span>
                    <span className="tabular-nums">{pct}%</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-bg">
                    <div
                      className="h-full rounded-full bg-[#FF7518]"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between border-t border-border pt-2.5 text-[11px] text-fg-muted">
                  <span>
                    {p.wordCount.toLocaleString()} words · {p.referenceCount} refs ·{' '}
                    {formatRelativeTime(p.updatedAt)}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleDuplicatePaper(p.id)}
                      title="Duplicate draft"
                      className="rounded-md p-1.5 text-fg-muted hover:bg-surface-elevated hover:text-fg cursor-pointer"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeletePaper(p.id, p.title)}
                      title="Delete paper"
                      className="rounded-md p-1.5 text-fg-muted hover:bg-error-subtle hover:text-error cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void openPaper(p.id)}
                      className="rounded-lg bg-[#FF7518]/12 px-2.5 py-1 text-[11px] font-semibold text-[#FF7518] hover:bg-[#FF7518]/22 cursor-pointer"
                    >
                      Open Editor
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {createOpen && (
        <CreatePaperModal
          onClose={() => setCreateOpen(false)}
          onCreated={(created) => {
            setCreateOpen(false);
            void refetchList();
            setDetail(created);
            setSelectedPaperId(created.paper.id);
            setActiveSectionKey('abstract');
            toast.success('Created new research paper draft.');
          }}
        />
      )}
    </div>
  );
}

function CreatePaperModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (detail: PaperDetailResponse) => void;
}) {
  const [title, setTitle] = useState('');
  const [domain, setDomain] = useState('Computer Science');
  const [topic, setTopic] = useState('');
  const [paperType, setPaperType] = useState<PaperType>('research_article');
  const [citationStyle, setCitationStyle] = useState<PaperCitationStyle>('ieee');
  const [keywordsText, setKeywordsText] = useState('');
  const [objectivesText, setObjectivesText] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (title.trim().length < 2) {
      toast.error('Please enter a paper title.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiClient.post<PaperDetailResponse>('/paper-studio/papers', {
        title: title.trim(),
        domain: domain.trim() || 'interdisciplinary',
        topic: topic.trim(),
        paperType,
        citationStyle,
        keywords: keywordsText
          .split(',')
          .map((k) => k.trim())
          .filter(Boolean),
        objectives: objectivesText
          .split('\n')
          .map((o) => o.trim())
          .filter(Boolean),
      });
      onCreated(res.data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to create paper.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4">
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-lg space-y-3.5 rounded-2xl border border-border-strong bg-surface p-5 shadow-2xl"
      >
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-fg">Create New Research Paper</h2>
            <p className="text-[11px] text-fg-muted">
              Initializes 12 editable academic sections ready for drafting.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-fg-muted hover:text-fg cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-1">
          <label className="text-xs font-medium text-fg">Paper Title *</label>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g., Retrieval-Augmented Grounding for Scientific Literature Review"
            className="w-full rounded-lg border border-border bg-bg px-3 py-2 text-xs text-fg outline-none focus:border-[#FF7518]"
            required
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-fg">Domain</label>
            <input
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              placeholder="e.g., Medicine, AI, Physics"
              className="w-full rounded-lg border border-border bg-bg px-3 py-2 text-xs text-fg outline-none focus:border-[#FF7518]"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-fg">Paper Type</label>
            <select
              value={paperType}
              onChange={(e) => setPaperType(e.target.value as PaperType)}
              className="w-full rounded-lg border border-border bg-bg px-3 py-2 text-xs text-fg outline-none focus:border-[#FF7518]"
            >
              {Object.entries(PAPER_TYPE_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-fg">Research Topic</label>
            <input
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              placeholder="Specific focus area"
              className="w-full rounded-lg border border-border bg-bg px-3 py-2 text-xs text-fg outline-none focus:border-[#FF7518]"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-fg">Citation Style</label>
            <select
              value={citationStyle}
              onChange={(e) => setCitationStyle(e.target.value as PaperCitationStyle)}
              className="w-full rounded-lg border border-border bg-bg px-3 py-2 text-xs text-fg outline-none focus:border-[#FF7518]"
            >
              {Object.entries(CITATION_STYLE_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="space-y-1">
          <label className="text-xs font-medium text-fg">Keywords (comma-separated)</label>
          <input
            value={keywordsText}
            onChange={(e) => setKeywordsText(e.target.value)}
            placeholder="e.g., RAG, citations, evidence verification"
            className="w-full rounded-lg border border-border bg-bg px-3 py-2 text-xs text-fg outline-none focus:border-[#FF7518]"
          />
        </div>

        <div className="space-y-1">
          <label className="text-xs font-medium text-fg">Research Objectives (one per line)</label>
          <textarea
            value={objectivesText}
            onChange={(e) => setObjectivesText(e.target.value)}
            rows={3}
            placeholder={'Evaluate retrieval grounding accuracy\nCompare citation completeness across styles'}
            className="w-full rounded-lg border border-border bg-bg px-3 py-2 text-xs text-fg outline-none focus:border-[#FF7518]"
          />
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-border px-3.5 py-2 text-xs font-medium text-fg-muted hover:text-fg cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#FF7518] px-4 py-2 text-xs font-semibold text-white hover:bg-[#e56410] disabled:opacity-60 cursor-pointer"
          >
            {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Create Draft
          </button>
        </div>
      </form>
    </div>
  );
}
