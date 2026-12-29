import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  BookmarkPlus,
  CheckCircle2,
  Compass,
  FileText,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '../services/api.ts';
import type { DocumentItem, ResearchGap } from '../types/research.ts';
import {
  Button,
  ConfirmDialog,
  EmptyState,
  PageHeader,
  Panel,
  SkeletonRows,
  StatusText,
} from '../components/ui.tsx';
import { PageViewerDrawer } from '../components/PageViewerDrawer.tsx';
import { ExplainInLanguageButton } from '../components/understandx/ExplainInLanguageButton.tsx';
import { formatDate } from '../utils/format.ts';

export function GapsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const { data: docsData, isLoading: docsLoading } = useQuery({
    queryKey: ['documents'],
    queryFn: async () =>
      (await apiClient.get<{ documents: DocumentItem[] }>('/documents')).data.documents,
  });

  const { data: gapsData, refetch: refetchGaps } = useQuery({
    queryKey: ['gaps'],
    queryFn: async () =>
      (await apiClient.get<{ gaps: ResearchGap[] }>('/gaps')).data.gaps,
  });

  const readyDocs = (docsData ?? []).filter((d) => d.status === 'completed');
  const gaps = gapsData ?? [];

  const [categoryFilter, setCategoryFilter] = useState<'all' | 'author_reported' | 'evidence_supported' | 'ai_hypothesis'>('all');
  const [discovering, setDiscovering] = useState(false);
  const [verifyTarget, setVerifyTarget] = useState<ResearchGap | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<number | null>(null);
  const [savingGapId, setSavingGapId] = useState<number | null>(null);
  const [verifyingGap, setVerifyingGap] = useState(false);
  const [deletingGap, setDeletingGap] = useState(false);
  const [viewerRef, setViewerRef] = useState<{
    documentId: number;
    pageNumber: number;
    excerpt: string;
  } | null>(null);

  const filteredGaps = gaps.filter((g) =>
    categoryFilter === 'all' ? true : g.category === categoryFilter
  );

  const handleDiscover = async () => {
    setDiscovering(true);
    try {
      const { data } = await apiClient.post<{ gaps: ResearchGap[] }>('/gaps/discover', {});
      await refetchGaps();
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      toast.success(`Identified ${data.gaps.length} candidate research gaps.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to analyze research gaps.');
    } finally {
      setDiscovering(false);
    }
  };

  const handleVerify = async () => {
    if (!verifyTarget || verifyingGap) return;
    setVerifyingGap(true);
    try {
      await apiClient.patch(`/gaps/${verifyTarget.id}/status`, { verificationStatus: 'verified' });
      await refetchGaps();
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      toast.success('Research gap marked as Human Verified.');
      setVerifyTarget(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to verify gap.');
    } finally {
      setVerifyingGap(false);
    }
  };

  const handleMarkReviewed = async (id: number) => {
    try {
      await apiClient.patch(`/gaps/${id}/status`, { verificationStatus: 'reviewed' });
      await refetchGaps();
      toast.success('Gap marked as Reviewed.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update gap status.');
    }
  };

  const handleSaveInsight = async (gap: ResearchGap) => {
    if (savingGapId === gap.id) return;
    setSavingGapId(gap.id);
    try {
      await apiClient.post('/insights', {
        title: gap.title,
        content: `${gap.description}\n\nSuggested direction: ${gap.potentialDirection}`,
        category: 'gap',
        sourceRef: gap.evidence.map((e) => `${e.title} (p.${e.pageNumber})`).join(', '),
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['insights'] }),
      ]);
      toast.success('Saved gap to research insights.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save insight.');
    } finally {
      setSavingGapId(null);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget || deletingGap) return;
    setDeletingGap(true);
    try {
      await apiClient.delete(`/gaps/${deleteTarget}`);
      await refetchGaps();
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      toast.success('Research gap deleted.');
      setDeleteTarget(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete gap.');
    } finally {
      setDeletingGap(false);
    }
  };

  if (docsLoading) return <SkeletonRows rows={6} />;

  if (readyDocs.length === 0) {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Research Gap Explorer"
          description="Discover repeated limitations, methodological differences, underexplored areas, and evidence-backed research opportunities."
          icon={<Compass className="w-5 h-5" />}
          accentColor="#F472B6"
        />
        <EmptyState
          icon={<Compass className="w-5 h-5" />}
          title="Upload papers to explore research gaps"
          description="Analyze at least one academic paper so the gap engine can synthesize author-reported limitations, cross-paper observations, and hypotheses."
          action={
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              <Button onClick={() => navigate('/upload')}>Upload Papers</Button>
              <Button variant="outline" onClick={() => navigate('/integrations')}>
                Discover Papers
              </Button>
            </div>
          }
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Research Gap Explorer"
        description="Every finding is strictly classified as an author-reported limitation, an evidence-supported observation, or an AI-generated hypothesis requiring human verification."
        icon={<Compass className="w-5 h-5" />}
        accentColor="#F472B6"
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            <ExplainInLanguageButton
              prompt="Explain the most important open research gaps and recurring methodological limitations clearly with examples."
              label="Explain Gaps"
            />
            <Button onClick={handleDiscover} loading={discovering}>
              <Compass className="w-4 h-4" />
              Analyze Research Gaps
            </Button>
          </div>
        }
      />

      {/* Category segmented filter */}
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div className="inline-flex items-center gap-1 p-1 bg-surface-muted border border-border rounded-lg overflow-x-auto max-w-full">
          {[
            { id: 'all', label: `All (${gaps.length})` },
            {
              id: 'author_reported',
              label: `Author-Reported (${gaps.filter((g) => g.category === 'author_reported').length})`,
            },
            {
              id: 'evidence_supported',
              label: `Evidence-Supported (${gaps.filter((g) => g.category === 'evidence_supported').length})`,
            },
            {
              id: 'ai_hypothesis',
              label: `AI Hypotheses (${gaps.filter((g) => g.category === 'ai_hypothesis').length})`,
            },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setCategoryFilter(tab.id as typeof categoryFilter)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer transition-colors ${
                categoryFilter === tab.id
                  ? 'bg-surface text-fg shadow-xs'
                  : 'text-fg-secondary hover:text-fg'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <span className="text-xs text-fg-muted">
          AI-generated hypotheses must never be cited as verified scientific facts.
        </span>
      </div>

      {filteredGaps.length === 0 ? (
        <EmptyState
          icon={<Compass className="w-5 h-5" />}
          title="No research gaps in this view yet"
          description={`Run gap analysis across your ${readyDocs.length} analyzed paper(s) to surface limitations, contradictions, and promising open questions.`}
          action={
            <Button onClick={handleDiscover} loading={discovering}>
              Analyze Research Gaps
            </Button>
          }
        />
      ) : (
        <div className="space-y-4">
          {filteredGaps.map((gap) => (
            <Panel key={gap.id} className="p-6 space-y-4">
              <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                    <StatusText status={gap.category} />
                    <span className="text-fg-muted">·</span>
                    <StatusText status={gap.verificationStatus} />
                    <span className="text-fg-muted">·</span>
                    <span className="text-fg-muted">{formatDate(gap.createdAt)}</span>
                  </div>
                  <h2 className="font-display text-lg font-semibold text-fg">
                    {gap.title}
                  </h2>
                </div>

                <div className="flex items-center gap-2 shrink-0 flex-wrap">
                  {gap.verificationStatus === 'ai_generated' && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleMarkReviewed(gap.id)}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Mark Reviewed
                    </Button>
                  )}
                  {gap.verificationStatus !== 'verified' && (
                    <Button size="sm" onClick={() => setVerifyTarget(gap)}>
                      <ShieldCheck className="w-3.5 h-3.5" />
                      Verify Gap
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    loading={savingGapId === gap.id}
                    disabled={savingGapId === gap.id}
                    onClick={() => handleSaveInsight(gap)}
                  >
                    <BookmarkPlus className="w-3.5 h-3.5" />
                    Save
                  </Button>
                  <button
                    onClick={() => setDeleteTarget(gap.id)}
                    aria-label="Delete gap"
                    className="p-1.5 text-fg-muted hover:text-error cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <p className="text-sm text-fg-secondary leading-relaxed">
                {gap.description}
              </p>

              {gap.potentialDirection && (
                <div className="p-3.5 rounded-lg bg-surface-muted border border-border text-xs text-fg-secondary">
                  <span className="font-semibold text-fg">
                    Potential Research Direction:{' '}
                  </span>
                  {gap.potentialDirection}
                </div>
              )}

              {gap.evidence.length > 0 && (
                <div className="space-y-2 pt-2 border-t border-border">
                  <div className="text-xs font-medium text-fg-muted">
                    Supporting Paper References
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {gap.evidence.map((ev, idx) => (
                      <button
                        key={`${ev.documentId}-${idx}`}
                        onClick={() =>
                          setViewerRef({
                            documentId: ev.documentId,
                            pageNumber: ev.pageNumber || 1,
                            excerpt: ev.quote,
                          })
                        }
                        className="text-left p-3 rounded-lg border border-border hover:border-primary bg-surface transition-colors cursor-pointer"
                      >
                        <div className="flex items-center gap-1.5 text-xs font-medium text-fg">
                          <FileText className="w-3.5 h-3.5 text-fg-muted shrink-0" />
                          <span className="truncate">{ev.title}</span>
                          <span className="font-mono text-[11px] text-fg-muted shrink-0">
                            p.{ev.pageNumber}
                          </span>
                        </div>
                        <p className="text-xs text-fg-secondary mt-1 line-clamp-2">
                          "{ev.quote}"
                        </p>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </Panel>
          ))}
        </div>
      )}

      <PageViewerDrawer
        documentId={viewerRef?.documentId ?? null}
        initialPage={viewerRef?.pageNumber ?? 1}
        highlightExcerpt={viewerRef?.excerpt}
        onClose={() => setViewerRef(null)}
      />

      <ConfirmDialog
        open={Boolean(verifyTarget)}
        onClose={() => setVerifyTarget(null)}
        onConfirm={handleVerify}
        title="Mark Research Gap as Human Verified"
        message="Confirm that you have checked the cited evidence against your source papers and endorse this gap as a verified research opportunity."
        confirmLabel="Mark Verified"
        loading={verifyingGap}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title="Delete Research Gap"
        message="Remove this research gap record permanently from your library?"
        confirmLabel="Delete"
        danger
        loading={deletingGap}
      />
    </div>
  );
}
