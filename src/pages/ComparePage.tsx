import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { Download, GitCompare, ShieldCheck, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '../services/api.ts';
import type { DocumentItem, PaperComparison } from '../types/research.ts';
import {
  Button,
  ConfirmDialog,
  EmptyState,
  PageHeader,
  Panel,
  SkeletonRows,
  StatusText,
} from '../components/ui.tsx';
import { downloadTextFile, formatDate, humanStatusLabel } from '../utils/format.ts';
import { ExplainInLanguageButton } from '../components/understandx/ExplainInLanguageButton.tsx';

export function ComparePage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const { data: docsData, isLoading: docsLoading } = useQuery({
    queryKey: ['documents'],
    queryFn: async () =>
      (await apiClient.get<{ documents: DocumentItem[] }>('/documents')).data.documents,
  });

  const { data: compsData, refetch: refetchComps } = useQuery({
    queryKey: ['comparisons'],
    queryFn: async () =>
      (await apiClient.get<{ comparisons: PaperComparison[] }>('/comparisons')).data.comparisons,
  });

  const readyDocs = (docsData ?? []).filter((d) => d.status === 'completed');
  const comparisons = compsData ?? [];

  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [activeCompId, setActiveCompId] = useState<number | null>(null);
  const [generating, setGenerating] = useState(false);
  const [approveTarget, setApproveTarget] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<number | null>(null);

  const activeComp =
    comparisons.find((c) => c.id === activeCompId) ?? comparisons[0] ?? null;

  const toggleDoc = (id: number) => {
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 5) {
        toast.info('Select up to 5 papers per comparison.');
        return prev;
      }
      return [...prev, id];
    });
  };

  const handleCompare = async () => {
    if (selectedIds.length < 2) {
      toast.error('Select at least 2 analyzed papers to compare.');
      return;
    }
    setGenerating(true);
    try {
      const { data } = await apiClient.post<{ comparison: PaperComparison }>('/comparisons', {
        documentIds: selectedIds,
      });
      await refetchComps();
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      setActiveCompId(data.comparison.id);
      toast.success('Comparison matrix generated and saved.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Comparison failed.');
    } finally {
      setGenerating(false);
    }
  };

  const handleApprove = async () => {
    if (!approveTarget) return;
    try {
      await apiClient.patch(`/comparisons/${approveTarget}/review`, { reviewStatus: 'approved' });
      await refetchComps();
      toast.success('Comparison approved as Human-Verified.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to approve comparison.');
    } finally {
      setApproveTarget(null);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await apiClient.delete(`/comparisons/${deleteTarget}`);
      if (activeCompId === deleteTarget) setActiveCompId(null);
      await refetchComps();
      toast.success('Comparison deleted.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete comparison.');
    } finally {
      setDeleteTarget(null);
    }
  };

  const exportMarkdown = (comp: PaperComparison) => {
    const header =
      `# ${comp.title}\n\n` +
      `- Verification Status: **${humanStatusLabel(comp.reviewStatus)}**\n` +
      `- Generated: ${formatDate(comp.createdAt)}\n\n` +
      `## Executive Synthesis\n\n${comp.summary}\n\n` +
      `## Structured Comparison Matrix\n\n`;

    const sections = comp.matrix
      .map(
        (dim) =>
          `### ${dim.dimension}\n\n` +
          dim.values
            .map((v) => `- **${v.title}**${v.pageRef ? ` (p. ${v.pageRef})` : ''}: ${v.finding}`)
            .join('\n') +
          `\n\n*Cross-study synthesis:* ${dim.synthesis}\n`
      )
      .join('\n');

    downloadTextFile(
      `${comp.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.md`,
      header + sections,
      'text/markdown;charset=utf-8'
    );
  };

  if (docsLoading) return <SkeletonRows rows={6} />;

  if (readyDocs.length < 2) {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Paper Comparison"
          description="Select 2 to 5 analyzed papers to compare problems, objectives, algorithms, methodologies, datasets, metrics, results, limitations, and future directions."
          icon={<GitCompare className="w-5 h-5" />}
          accentColor="#60A5FA"
        />
        <EmptyState
          icon={<GitCompare className="w-5 h-5" />}
          title="Upload at least 2 analyzed papers"
          description="Cross-study comparison requires at least two completed paper analyses in your library."
          action={<Button onClick={() => navigate('/upload')}>Upload Papers</Button>}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Paper Comparison"
        description="Compare methodologies, datasets, results, and limitations side by side, verify findings, and export Markdown reports."
        icon={<GitCompare className="w-5 h-5" />}
        accentColor="#60A5FA"
        actions={
          <ExplainInLanguageButton
            prompt="Compare the core methodologies, trade-offs, and key limitations across my selected research papers."
            label="Explain Comparison"
          />
        }
      />

      {/* Selection panel */}
      <Panel className="p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-semibold text-fg">
              Select Papers to Compare ({selectedIds.length}/5)
            </h2>
            <p className="text-xs text-fg-muted mt-0.5">
              Choose 2–5 completed studies to generate a structured 8-dimension synthesis table.
            </p>
          </div>
          <Button
            onClick={handleCompare}
            loading={generating}
            disabled={selectedIds.length < 2}
          >
            <GitCompare className="w-4 h-4" />
            Generate Comparison
          </Button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
          {readyDocs.map((doc) => {
            const checked = selectedIds.includes(doc.id);
            return (
              <label
                key={doc.id}
                className={`flex items-start gap-2.5 p-3 rounded-lg border text-xs cursor-pointer transition-colors ${
                  checked
                    ? 'border-primary bg-primary-subtle'
                    : 'border-border hover:bg-surface-hover'
                }`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleDoc(doc.id)}
                  className="mt-0.5"
                />
                <div className="min-w-0">
                  <div className="font-medium text-fg line-clamp-2">
                    {doc.title}
                  </div>
                  <div className="text-[11px] text-fg-muted mt-0.5">
                    {doc.publicationYear ?? 'Year N/A'} · {doc.authors[0] || doc.originalFilename}
                  </div>
                </div>
              </label>
            );
          })}
        </div>
      </Panel>

      {/* Saved comparisons selector + active table */}
      {comparisons.length > 0 && activeComp && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <Panel className="lg:col-span-3 p-4 space-y-2">
            <h3 className="font-display text-sm font-semibold text-fg mb-2">
              Saved Comparisons
            </h3>
            {comparisons.map((c) => (
              <button
                key={c.id}
                onClick={() => setActiveCompId(c.id)}
                className={`w-full text-left p-2.5 rounded-lg text-xs transition-colors cursor-pointer ${
                  activeComp.id === c.id
                    ? 'bg-primary-subtle text-primary-text'
                    : 'hover:bg-surface-hover text-fg-secondary'
                }`}
              >
                <div className="font-medium line-clamp-2">{c.title}</div>
                <div className="text-[11px] text-fg-muted mt-1">
                  {c.documentIds.length} papers · {humanStatusLabel(c.reviewStatus)}
                </div>
              </button>
            ))}
          </Panel>

          <Panel className="lg:col-span-9 overflow-hidden">
            <div className="p-6 border-b border-border space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                <div>
                  <h2 className="font-display text-lg font-semibold text-fg">
                    {activeComp.title}
                  </h2>
                  <div className="flex items-center gap-2 text-xs text-fg-muted mt-1">
                    <span>{formatDate(activeComp.createdAt)}</span>
                    <span>·</span>
                    <StatusText status={activeComp.reviewStatus} />
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0 flex-wrap">
                  {activeComp.reviewStatus !== 'approved' && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setApproveTarget(activeComp.id)}
                    >
                      <ShieldCheck className="w-4 h-4" />
                      Verify Report
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => exportMarkdown(activeComp)}
                  >
                    <Download className="w-4 h-4" />
                    Export Markdown
                  </Button>
                  <button
                    onClick={() => setDeleteTarget(activeComp.id)}
                    aria-label="Delete comparison"
                    className="p-2 rounded-lg text-fg-muted hover:text-error hover:bg-error-subtle cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
              <p className="text-sm text-fg-secondary leading-relaxed">
                {activeComp.summary}
              </p>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left border-collapse">
                <thead className="bg-surface-muted text-xs text-fg-muted border-b border-border">
                  <tr>
                    <th className="py-3 px-5 font-medium w-44">Dimension</th>
                    {(activeComp.matrix[0]?.values ?? []).map((v) => (
                      <th key={v.documentId} className="py-3 px-4 font-medium min-w-[200px]">
                        <div className="line-clamp-2 text-fg">
                          {v.title}
                        </div>
                      </th>
                    ))}
                    <th className="py-3 px-5 font-medium min-w-[220px]">Synthesis</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border align-top">
                  {activeComp.matrix.map((row) => (
                    <tr key={row.dimension}>
                      <td className="py-4 px-5 font-medium text-fg">
                        {row.dimension}
                      </td>
                      {row.values.map((v) => (
                        <td
                          key={v.documentId}
                          className="py-4 px-4 text-xs text-fg-secondary leading-relaxed"
                        >
                          <div>{v.finding}</div>
                          {typeof v.pageRef === 'number' && v.pageRef > 0 && (
                            <div className="mt-1.5 font-mono text-[10px] text-fg-muted tabular-nums">
                              Source: p.{v.pageRef}
                            </div>
                          )}
                        </td>
                      ))}
                      <td className="py-4 px-5 text-xs text-fg-secondary leading-relaxed bg-surface-muted/40">
                        {row.synthesis}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(approveTarget)}
        onClose={() => setApproveTarget(null)}
        onConfirm={handleApprove}
        title="Verify Comparison Report"
        message="Confirm that you have reviewed each compared dimension against the underlying papers before marking exported reports as Human Verified."
        confirmLabel="Approve Report"
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title="Delete Comparison"
        message="This permanently removes the saved comparison matrix from PostgreSQL."
        confirmLabel="Delete"
        danger
      />
    </div>
  );
}
