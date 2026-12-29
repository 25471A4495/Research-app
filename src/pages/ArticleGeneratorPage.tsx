import { Fragment, useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Download,
  FileCheck2,
  FilePlus2,
  History,
  Import,
  Loader2,
  PenLine,
  Search,
  ShieldAlert,
  ShieldCheck,
  StopCircle,
  Trash2,
  UserCheck,
  XCircle,
} from 'lucide-react';
import { apiClient } from '../services/api.ts';
import type {
  ArticleClaimDTO,
  ArticleEvidenceDTO,
  ArticleExecutionLogDTO,
  ArticleWorkflowDetail,
  ArticleWorkflowSummary,
  ImportableSourcesResponse,
} from '../types/articles.ts';
import {
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorBanner,
  Input,
  Modal,
  PageHeader,
  Panel,
  Select,
  SkeletonRows,
  Tabs,
  Textarea,
} from '../components/ui.tsx';
import {
  cn,
  downloadTextFile,
  formatRelativeTime,
  humanStatusLabel,
} from '../utils/format.ts';

type WorkspaceTab = 'article' | 'evidence' | 'critic' | 'logs';

const ACTIVE_STATUSES = new Set([
  'queued',
  'researching',
  'validating_evidence',
  'writing',
  'critiquing',
  'revising',
]);

function countWordsClient(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

function durationLabel(startIso?: string | null, endIso?: string | null): string {
  if (!startIso || !endIso) return '—';
  const ms = new Date(endIso).getTime() - new Date(startIso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function WorkflowStatusBadge({ status }: { status: string }) {
  const isSuccess = status === 'approved';
  const isError = status === 'failed' || status === 'insufficient_evidence' || status === 'rejected';
  const isWarn = status === 'needs_human_review' || status === 'cancelled';
  const isActive = ACTIVE_STATUSES.has(status);

  const tone = isSuccess
    ? 'text-success'
    : isError
      ? 'text-error'
      : isWarn
        ? 'text-warning'
        : isActive
          ? 'text-primary-text'
          : 'text-fg-secondary';

  return (
    <span className={cn('inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap', tone)}>
      {isActive ? (
        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
      ) : isSuccess ? (
        <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
      ) : isError ? (
        <XCircle className="w-3.5 h-3.5 shrink-0" />
      ) : isWarn ? (
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
      ) : (
        <Clock className="w-3.5 h-3.5 shrink-0" />
      )}
      <span>{humanStatusLabel(status)}</span>
    </span>
  );
}

/**
 * Renders generated article text turning inline [E001] or [E001, E002] citations
 * into clickable, unobtrusive superscript buttons linked to the Evidence Explorer.
 */
function CitedArticleText({
  text,
  validEvidenceIds,
  onSelectEvidence,
}: {
  text: string;
  validEvidenceIds: Set<string>;
  onSelectEvidence: (evidenceId: string) => void;
}) {
  const paragraphs = text.split(/\n{2,}/).filter((p) => p.trim().length > 0);
  const citationRegex = /(\[E\d{2,}(?:\s*,\s*E\d{2,})*\])/gi;

  return (
    <div className="space-y-4 text-[15px] leading-[1.78] text-fg">
      {paragraphs.map((para, pIdx) => {
        const parts = para.split(citationRegex);
        return (
          <p key={pIdx}>
            {parts.map((part, idx) => {
              if (/^\[E\d{2,}(?:\s*,\s*E\d{2,})*\]$/i.test(part)) {
                const ids = part
                  .slice(1, -1)
                  .split(',')
                  .map((s) => s.trim().toUpperCase())
                  .filter(Boolean);
                return (
                  <span key={idx} className="inline-flex items-baseline gap-0.5 ml-0.5 align-baseline">
                    {ids.map((eid) => {
                      const exists = validEvidenceIds.has(eid);
                      return (
                        <button
                          key={eid}
                          type="button"
                          onClick={() => onSelectEvidence(eid)}
                          title={exists ? `Inspect source evidence ${eid}` : `Invalid evidence reference ${eid}`}
                          className={cn(
                            'font-mono text-[10px] font-medium px-1 py-0 rounded border transition-colors cursor-pointer align-super leading-tight',
                            exists
                              ? 'border-border-strong bg-surface-muted text-primary-text hover:border-primary'
                              : 'border-error-border bg-error-subtle text-error'
                          )}
                        >
                          {eid}
                        </button>
                      );
                    })}
                  </span>
                );
              }
              return <Fragment key={idx}>{part}</Fragment>;
            })}
          </p>
        );
      })}
    </div>
  );
}

export function ArticleGeneratorPage() {
  const queryClient = useQueryClient();

  const [selectedWorkflowId, setSelectedWorkflowId] = useState<number | null>(null);
  const [composerOpen, setComposerOpen] = useState(true);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('article');
  const [selectedDraftId, setSelectedDraftId] = useState<number | null>(null);
  const [highlightedEvidenceId, setHighlightedEvidenceId] = useState<string | null>(null);
  const [evidenceSearch, setEvidenceSearch] = useState('');

  // Composer form state
  const [title, setTitle] = useState('');
  const [topic, setTopic] = useState('');
  const [sourceNotes, setSourceNotes] = useState('');
  const [sourceDocIds, setSourceDocIds] = useState<number[]>([]);
  const [targetWordCount, setTargetWordCount] = useState(200);

  // Modals
  const [importOpen, setImportOpen] = useState(false);
  const [importTab, setImportTab] = useState<'papers' | 'insights'>('papers');
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [humanReviewOpen, setHumanReviewOpen] = useState(false);
  const [humanDecision, setHumanDecision] = useState<'approved' | 'rejected'>('approved');
  const [humanNote, setHumanNote] = useState('');

  // 1) Fetch workflow list
  const workflowsQuery = useQuery({
    queryKey: ['article-workflows'],
    queryFn: async () =>
      (await apiClient.get<{ workflows: ArticleWorkflowSummary[] }>('/articles/workflows')).data
        .workflows,
    refetchInterval: (query) => {
      const list = query.state.data ?? [];
      return list.some((w) => ACTIVE_STATUSES.has(w.status)) ? 2500 : false;
    },
  });

  const workflows = workflowsQuery.data ?? [];

  // Default to the most recent workflow when available on first load
  useEffect(() => {
    if (selectedWorkflowId === null && workflows.length > 0) {
      setSelectedWorkflowId(workflows[0].id);
      if (!ACTIVE_STATUSES.has(workflows[0].status)) {
        setComposerOpen(false);
      }
    }
  }, [workflows, selectedWorkflowId]);

  // 2) Fetch selected workflow detail (with live polling while active)
  const detailQuery = useQuery({
    queryKey: ['article-workflow', selectedWorkflowId],
    enabled: selectedWorkflowId !== null,
    queryFn: async () =>
      (await apiClient.get<ArticleWorkflowDetail>(`/articles/workflows/${selectedWorkflowId}`)).data,
    refetchInterval: (query) => {
      const status = query.state.data?.workflow?.status;
      return status && ACTIVE_STATUSES.has(status) ? 1800 : false;
    },
  });

  const detail = detailQuery.data ?? null;
  const wf = detail?.workflow ?? null;
  const isRunning = wf ? ACTIVE_STATUSES.has(wf.status) : false;

  // Keep active draft synced when new revisions arrive
  useEffect(() => {
    if (!detail) {
      setSelectedDraftId(null);
      return;
    }
    const latest = detail.drafts.at(-1);
    if (!latest) {
      setSelectedDraftId(null);
      return;
    }
    const stillExists = detail.drafts.some((d) => d.id === selectedDraftId);
    if (!stillExists || isRunning) {
      setSelectedDraftId(latest.id);
    }
  }, [detail, isRunning, selectedDraftId]);

  // 3) Importable library content
  const importQuery = useQuery({
    queryKey: ['article-importable-sources'],
    enabled: importOpen,
    queryFn: async () =>
      (await apiClient.get<ImportableSourcesResponse>('/articles/importable-sources')).data,
  });

  // Mutations
  const createMutation = useMutation({
    mutationFn: async () => {
      const idempotencyKey = `wf_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      const res = await apiClient.post<ArticleWorkflowDetail>('/articles/workflows', {
        title: title.trim() || undefined,
        topic: topic.trim(),
        sourceNotes: sourceNotes.trim(),
        sourceDocumentIds: sourceDocIds,
        targetWordCount,
        idempotencyKey,
      });
      return res.data;
    },
    onSuccess: (data) => {
      toast.success('Multi-agent article workflow started.');
      setSelectedWorkflowId(data.workflow.id);
      setComposerOpen(false);
      setActiveTab('article');
      void queryClient.invalidateQueries({ queryKey: ['article-workflows'] });
      queryClient.setQueryData(['article-workflow', data.workflow.id], data);
    },
    onError: (err: Error) => {
      toast.error(err.message);
    },
  });

  const cancelMutation = useMutation({
    mutationFn: async (workflowId: number) =>
      (await apiClient.post<ArticleWorkflowDetail>(`/articles/workflows/${workflowId}/cancel`)).data,
    onSuccess: (data) => {
      toast.info('Workflow cancelled.');
      queryClient.setQueryData(['article-workflow', data.workflow.id], data);
      void queryClient.invalidateQueries({ queryKey: ['article-workflows'] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const humanReviewMutation = useMutation({
    mutationFn: async () => {
      if (!wf) throw new Error('No workflow selected.');
      return (
        await apiClient.post<ArticleWorkflowDetail>(`/articles/workflows/${wf.id}/human-review`, {
          decision: humanDecision,
          note: humanNote.trim(),
        })
      ).data;
    },
    onSuccess: (data) => {
      toast.success(`Human review recorded as ${humanDecision}.`);
      setHumanReviewOpen(false);
      setHumanNote('');
      queryClient.setQueryData(['article-workflow', data.workflow.id], data);
      void queryClient.invalidateQueries({ queryKey: ['article-workflows'] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const deleteMutation = useMutation({
    mutationFn: async (workflowId: number) =>
      apiClient.delete(`/articles/workflows/${workflowId}`),
    onSuccess: (_res, deletedId) => {
      toast.success('Workflow deleted.');
      setDeleteConfirmOpen(false);
      if (selectedWorkflowId === deletedId) {
        setSelectedWorkflowId(null);
        setComposerOpen(true);
      }
      void queryClient.invalidateQueries({ queryKey: ['article-workflows'] });
    },
    onError: (err: Error) => toast.error(err.message),
  });

  // Derived view data
  const notesWordCount = countWordsClient(sourceNotes);
  const validEvidenceIds = useMemo(
    () => new Set((detail?.evidence ?? []).map((e) => e.evidenceId.toUpperCase())),
    [detail?.evidence]
  );

  const selectedDraft = useMemo(() => {
    if (!detail || detail.drafts.length === 0) return null;
    return detail.drafts.find((d) => d.id === selectedDraftId) ?? detail.drafts.at(-1) ?? null;
  }, [detail, selectedDraftId]);

  const draftClaims = useMemo<ArticleClaimDTO[]>(() => {
    if (!detail || !selectedDraft) return [];
    return detail.claims.filter((c) => c.draftId === selectedDraft.id);
  }, [detail, selectedDraft]);

  const evidenceUsageMap = useMemo(() => {
    const map = new Map<string, ArticleClaimDTO[]>();
    for (const claim of draftClaims) {
      for (const eid of claim.evidenceIds) {
        const key = eid.toUpperCase();
        const existing = map.get(key) ?? [];
        existing.push(claim);
        map.set(key, existing);
      }
    }
    return map;
  }, [draftClaims]);

  const filteredEvidence = useMemo<ArticleEvidenceDTO[]>(() => {
    const list = detail?.evidence ?? [];
    const q = evidenceSearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (ev) =>
        ev.evidenceId.toLowerCase().includes(q) ||
        ev.claim.toLowerCase().includes(q) ||
        ev.sourceText.toLowerCase().includes(q) ||
        ev.sourceLocation.toLowerCase().includes(q)
    );
  }, [detail?.evidence, evidenceSearch]);

  const agentStatuses = useMemo(() => {
    const logs = detail?.executionLogs ?? [];
    const latestFor = (name: string): ArticleExecutionLogDTO | null => {
      for (let i = logs.length - 1; i >= 0; i--) {
        if (logs[i].agentName === name) return logs[i];
      }
      return null;
    };
    return {
      researcher: wf?.status === 'researching' ? 'running' : latestFor('Researcher')?.status ?? 'pending',
      validator: wf?.status === 'validating_evidence' ? 'running' : latestFor('EvidenceValidator')?.status ?? 'pending',
      writer:
        wf?.status === 'writing' || wf?.status === 'revising'
          ? 'running'
          : latestFor('Writer')?.status ?? 'pending',
      critic: wf?.status === 'critiquing' ? 'running' : latestFor('Critic')?.status ?? 'pending',
    };
  }, [detail?.executionLogs, wf?.status]);

  const handleJumpToEvidence = (evidenceId: string) => {
    setHighlightedEvidenceId(evidenceId);
    setActiveTab('evidence');
    setEvidenceSearch('');
    setTimeout(() => {
      const el = document.getElementById(`ev-card-${evidenceId}`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 80);
  };

  const handleStartNew = () => {
    setSelectedWorkflowId(null);
    setComposerOpen(true);
    setTitle('');
    setTopic('');
    setSourceNotes('');
    setSourceDocIds([]);
    setHighlightedEvidenceId(null);
  };

  const handleImportContent = (label: string, content: string, docId?: number) => {
    setSourceNotes((prev) => (prev.trim() ? `${prev.trim()}\n\n---\n\n${content}` : content));
    if (!title.trim()) setTitle(label.slice(0, 120));
    if (docId && !sourceDocIds.includes(docId)) {
      setSourceDocIds((prev) => [...prev, docId]);
    }
    setImportOpen(false);
    setComposerOpen(true);
    toast.success('Imported research content into notes editor.');
  };

  const handleCopyArticle = async () => {
    if (!selectedDraft) return;
    try {
      await navigator.clipboard.writeText(selectedDraft.articleText);
      toast.success('Article copied to clipboard.');
    } catch {
      toast.error('Could not copy article.');
    }
  };

  const handleExportMarkdown = () => {
    if (!wf || !selectedDraft || !detail) return;
    const refs = detail.evidence
      .map((e) => `- **${e.evidenceId}** (${e.sourceLocation}): "${e.sourceText}"`)
      .join('\n');
    const reviewLabel =
      wf.humanReviewStatus === 'approved'
        ? 'Human Approved'
        : wf.humanReviewStatus === 'rejected'
          ? 'Human Rejected'
          : wf.finalApproved
            ? 'Automated Critic Approved (Pending Human Review)'
            : humanStatusLabel(wf.status);
    const md = [
      `# ${wf.title}`,
      '',
      `Status: ${reviewLabel}`,
      `Version: v${selectedDraft.version} (Review Round ${selectedDraft.reviewRound}/${wf.maxReviewRounds})`,
      `Word Count: ${selectedDraft.wordCount}`,
      '',
      selectedDraft.articleText,
      '',
      '## Evidence References',
      refs || '_No evidence recorded._',
    ].join('\n');
    downloadTextFile(`${wf.title.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'article'}.md`, md, 'text/markdown');
  };

  const anyWorkflowRunning = workflows.some((w) => ACTIVE_STATUSES.has(w.status));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Evidence-Backed Article Generator"
        description="Three independent agents—Researcher, Writer, and Critic—turn your supplied notes into a cited ~200-word article with full claim verification and audit logs."
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => setImportOpen(true)}>
              <Import className="w-4 h-4" />
              Import from Library
            </Button>
            <Button variant="primary" size="sm" onClick={handleStartNew}>
              <FilePlus2 className="w-4 h-4" />
              New Article
            </Button>
          </>
        }
      />

      {/* Workflow Selector Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 flex-1 min-w-[240px] max-w-xl">
          <label htmlFor="wf-select" className="text-xs font-medium text-fg-secondary whitespace-nowrap">
            Workflow
          </label>
          <Select
            id="wf-select"
            value={selectedWorkflowId ?? ''}
            onChange={(e) => {
              const next = e.target.value ? Number(e.target.value) : null;
              setSelectedWorkflowId(next);
              setHighlightedEvidenceId(null);
              if (next) setComposerOpen(false);
            }}
            className="text-xs py-1.5"
          >
            <option value="">New draft (not started)</option>
            {workflows.map((item) => (
              <option key={item.id} value={item.id}>
                #{item.id} · {item.title} — {humanStatusLabel(item.status)} ({item.currentReviewRound}/
                {item.maxReviewRounds})
              </option>
            ))}
          </Select>
        </div>

        <div className="flex items-center gap-2">
          {wf && (
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setComposerOpen((o) => !o)}
              >
                {composerOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                {composerOpen ? 'Hide Notes Editor' : 'View / Edit Notes'}
              </Button>
              {isRunning && (
                <Button
                  variant="danger"
                  size="sm"
                  loading={cancelMutation.isPending}
                  onClick={() => cancelMutation.mutate(wf.id)}
                >
                  <StopCircle className="w-3.5 h-3.5" />
                  Cancel
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setDeleteConfirmOpen(true)}
                aria-label="Delete workflow"
                className="text-fg-secondary hover:text-error"
              >
                <Trash2 className="w-4 h-4" />
              </Button>
            </>
          )}
        </div>
      </div>

      {/* A. Research Notes Input */}
      {composerOpen && (
        <Panel className="p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-sm font-semibold text-fg">A. Research Notes Input</h2>
              <p className="text-xs text-fg-secondary mt-0.5">
                Paste factual notes, findings, or excerpts. Agents are restricted strictly to what you supply here.
              </p>
            </div>
            <span className={cn('font-mono text-xs tabular-nums', notesWordCount < 20 ? 'text-warning' : 'text-fg-secondary')}>
              {notesWordCount} words {notesWordCount < 20 ? '(min 20)' : ''}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label htmlFor="art-title" className="block text-xs font-medium text-fg-secondary mb-1.5">
                Article Title <span className="text-fg-muted">(optional)</span>
              </label>
              <Input
                id="art-title"
                placeholder="e.g., Retrieval-Augmented Generation Hallucination Benchmarks"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={160}
              />
            </div>
            <div>
              <label htmlFor="art-topic" className="block text-xs font-medium text-fg-secondary mb-1.5">
                Focus Topic <span className="text-fg-muted">(checked by Critic)</span>
              </label>
              <Input
                id="art-topic"
                placeholder="e.g., Quantitative accuracy gains and remaining limitations"
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                maxLength={300}
              />
            </div>
          </div>

          <div>
            <label htmlFor="art-notes" className="block text-xs font-medium text-fg-secondary mb-1.5">
              Source Research Notes
            </label>
            <Textarea
              id="art-notes"
              rows={9}
              placeholder="Paste bullet points, study notes, methodology summaries, results, or quotes from your papers..."
              value={sourceNotes}
              onChange={(e) => setSourceNotes(e.target.value)}
              className="font-sans leading-relaxed"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex items-center gap-3">
              <label htmlFor="art-len" className="text-xs text-fg-secondary">
                Target length
              </label>
              <Select
                id="art-len"
                value={targetWordCount}
                onChange={(e) => setTargetWordCount(Number(e.target.value))}
                className="w-32 text-xs py-1.5"
              >
                <option value={180}>~180 words</option>
                <option value={200}>~200 words</option>
                <option value={220}>~220 words</option>
              </Select>
              <Button variant="outline" size="sm" onClick={() => setImportOpen(true)}>
                <Import className="w-3.5 h-3.5" />
                Import Notes
              </Button>
            </div>

            <Button
              variant="primary"
              loading={createMutation.isPending}
              disabled={notesWordCount < 20 || anyWorkflowRunning}
              onClick={() => createMutation.mutate()}
            >
              <FileCheck2 className="w-4 h-4" />
              {anyWorkflowRunning ? 'Workflow Running…' : 'Generate Article'}
            </Button>
          </div>
          {anyWorkflowRunning && !createMutation.isPending && (
            <p className="text-xs text-warning">
              Another article workflow is currently running. Wait for it to finish or cancel it before starting a new one.
            </p>
          )}
        </Panel>
      )}

      {/* Loading / Error / Empty States */}
      {workflowsQuery.isLoading && selectedWorkflowId === null && !composerOpen && (
        <SkeletonRows rows={4} />
      )}

      {detailQuery.isError && (
        <ErrorBanner
          message={detailQuery.error instanceof Error ? detailQuery.error.message : 'Failed to load workflow.'}
          onRetry={() => void detailQuery.refetch()}
        />
      )}

      {!wf && !composerOpen && !detailQuery.isLoading && (
        <EmptyState
          icon={<FileCheck2 className="w-5 h-5" />}
          title="No article workflow selected"
          description="Paste research notes or import content from your Research Library to run the Researcher, Writer, and Critic agents."
          action={
            <Button variant="primary" size="sm" onClick={() => setComposerOpen(true)}>
              Start New Article
            </Button>
          }
        />
      )}

      {/* Active / Completed Workflow Workspace */}
      {wf && detail && (
        <div className="space-y-5">
          {/* B. Agent Execution Monitor */}
          <Panel className="p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-3">
                  <h2 className="font-display text-base font-semibold text-fg truncate">
                    {wf.title}
                  </h2>
                  <WorkflowStatusBadge status={wf.status} />
                </div>
                <p className="text-xs text-fg-secondary mt-1">
                  Stage: <span className="text-fg">{wf.currentStage}</span>
                  {wf.topic ? <> · Topic: <span className="text-fg">{wf.topic}</span></> : null}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-4 text-xs tabular-nums">
                <div>
                  <span className="text-fg-muted block">Review Round</span>
                  <span className="font-mono font-semibold text-fg">
                    {wf.currentReviewRound} / {wf.maxReviewRounds}
                  </span>
                </div>
                <div>
                  <span className="text-fg-muted block">Facts</span>
                  <span className="font-mono font-semibold text-fg">{wf.extractedFactCount}</span>
                </div>
                <div>
                  <span className="text-fg-muted block">Claims Verified</span>
                  <span className="font-mono font-semibold text-success">
                    {wf.supportedClaimCount} / {wf.totalClaimCount}
                  </span>
                </div>
                {wf.latestScore !== null && (
                  <div>
                    <span className="text-fg-muted block">Critic Score</span>
                    <span className="font-mono font-semibold text-fg">{wf.latestScore}/100</span>
                  </div>
                )}
              </div>
            </div>

            {/* 4-Stage Pipeline Strip */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              {[
                {
                  key: 'researcher',
                  label: '1. Researcher',
                  status: agentStatuses.researcher,
                  meta: `${wf.extractedFactCount} facts extracted`,
                  icon: Search,
                },
                {
                  key: 'validator',
                  label: '2. Evidence Validator',
                  status: agentStatuses.validator,
                  meta: `${detail.evidence.filter((e) => e.sourceVerified).length}/${detail.evidence.length} quotes matched`,
                  icon: ShieldCheck,
                },
                {
                  key: 'writer',
                  label: '3. Writer',
                  status: agentStatuses.writer,
                  meta: `${detail.drafts.length} draft version${detail.drafts.length === 1 ? '' : 's'}`,
                  icon: PenLine,
                },
                {
                  key: 'critic',
                  label: '4. Critic',
                  status: agentStatuses.critic,
                  meta: `${detail.criticReviews.length} review round${detail.criticReviews.length === 1 ? '' : 's'}`,
                  icon: ShieldAlert,
                },
              ].map((stage) => {
                const Icon = stage.icon;
                const active = stage.status === 'running';
                const ok = stage.status === 'completed' || stage.status === 'approved';
                const bad = stage.status === 'rejected' || stage.status === 'failed' || stage.status === 'cancelled';

                return (
                  <div
                    key={stage.key}
                    className={cn(
                      'rounded-lg border p-3 transition-colors',
                      active
                        ? 'border-primary bg-primary-subtle'
                        : bad
                          ? 'border-error-border bg-error-subtle/40'
                          : 'border-border bg-surface-muted/60'
                    )}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-fg">
                        <Icon className={cn('w-3.5 h-3.5', active ? 'text-primary' : ok ? 'text-success' : bad ? 'text-error' : 'text-fg-muted')} />
                        {stage.label}
                      </span>
                      {active ? (
                        <Loader2 className="w-3.5 h-3.5 text-primary animate-spin" />
                      ) : ok ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-success" />
                      ) : bad ? (
                        <XCircle className="w-3.5 h-3.5 text-error" />
                      ) : (
                        <Clock className="w-3.5 h-3.5 text-fg-muted" />
                      )}
                    </div>
                    <div className="text-[11px] text-fg-secondary tabular-nums">{stage.meta}</div>
                  </div>
                );
              })}
            </div>

            {/* Distinct status banners: insufficient evidence / failed / needs human review / automated vs human approval */}
            {wf.status === 'insufficient_evidence' && (
              <div className="flex items-start gap-2.5 p-3.5 rounded-lg border border-error-border bg-error-subtle text-error text-xs">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <span className="font-semibold">Insufficient evidence to generate a reliable article. </span>
                  {wf.errorMessage || 'Please add more concrete factual statements and re-run.'}
                </div>
              </div>
            )}

            {wf.status === 'failed' && wf.errorMessage && (
              <div className="flex items-start gap-2.5 p-3.5 rounded-lg border border-error-border bg-error-subtle text-error text-xs">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{wf.errorMessage}</span>
              </div>
            )}

            {wf.status === 'needs_human_review' && (
              <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-lg border border-warning-border bg-warning-subtle text-warning text-xs">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    <strong>Needs Human Review:</strong> The article did not pass all automated Critic and
                    evidence checks within {wf.maxReviewRounds} review rounds. It has{' '}
                    <strong>not</strong> been marked as verified.
                  </span>
                </div>
                <Button variant="outline" size="sm" onClick={() => setHumanReviewOpen(true)}>
                  <UserCheck className="w-3.5 h-3.5" />
                  Record Human Review
                </Button>
              </div>
            )}

            {!isRunning && (wf.status === 'approved' || wf.status === 'needs_human_review') && (
              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-border text-xs">
                <div className="flex flex-wrap items-center gap-4">
                  <span className="text-fg-secondary">
                    Automated check:{' '}
                    <strong className={wf.finalApproved ? 'text-success' : 'text-warning'}>
                      {wf.finalApproved ? 'Critic Approved' : 'Not Approved'}
                    </strong>
                    <span className="text-fg-muted"> (automated verification is not a guarantee of perfection)</span>
                  </span>
                  <span className="text-fg-secondary">
                    Human review:{' '}
                    <strong
                      className={
                        wf.humanReviewStatus === 'approved'
                          ? 'text-success'
                          : wf.humanReviewStatus === 'rejected'
                            ? 'text-error'
                            : 'text-fg-muted'
                      }
                    >
                      {wf.humanReviewStatus === 'approved'
                        ? 'Human Approved'
                        : wf.humanReviewStatus === 'rejected'
                          ? 'Human Rejected'
                          : 'Pending Human Review'}
                    </strong>
                  </span>
                </div>
                <Button variant="outline" size="sm" onClick={() => setHumanReviewOpen(true)}>
                  <UserCheck className="w-3.5 h-3.5" />
                  {wf.humanReviewStatus === 'unreviewed' ? 'Human Review' : 'Update Review'}
                </Button>
              </div>
            )}
          </Panel>

          {/* Workspace Tabs */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Tabs<WorkspaceTab>
              value={activeTab}
              onChange={setActiveTab}
              items={[
                { value: 'article', label: 'Article & Claims' },
                { value: 'evidence', label: `Evidence Explorer (${detail.evidence.length})` },
                { value: 'critic', label: `Critic Review (${detail.criticReviews.length})` },
                { value: 'logs', label: `Execution Logs (${detail.executionLogs.length})` },
              ]}
            />
          </div>

          {/* D. Article Editor / Viewer + Claims */}
          {activeTab === 'article' && (
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
              <div className="xl:col-span-7 space-y-4">
                <Panel className="p-6 space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
                    <div>
                      <h3 className="font-display text-sm font-semibold text-fg">
                        {selectedDraft
                          ? `Draft v${selectedDraft.version} ${selectedDraft.reviewRound === 0 ? '(Initial Draft)' : `(Revision ${selectedDraft.reviewRound})`}`
                          : 'Draft Article'}
                      </h3>
                      {selectedDraft && (
                        <p className="text-xs text-fg-secondary mt-0.5 tabular-nums">
                          {selectedDraft.wordCount} words (target ~{wf.targetWordCount}) ·{' '}
                          {selectedDraft.validationSummary?.verifiedClaims ?? 0}/
                          {selectedDraft.validationSummary?.totalClaims ?? 0} claims verified
                        </p>
                      )}
                    </div>

                    {selectedDraft && (
                      <div className="flex items-center gap-2">
                        <Button variant="outline" size="sm" onClick={handleCopyArticle}>
                          <Copy className="w-3.5 h-3.5" />
                          Copy
                        </Button>
                        <Button variant="outline" size="sm" onClick={handleExportMarkdown}>
                          <Download className="w-3.5 h-3.5" />
                          Export .md
                        </Button>
                      </div>
                    )}
                  </div>

                  {!selectedDraft ? (
                    <div className="py-10 text-center text-xs text-fg-muted">
                      {isRunning ? (
                        <span className="inline-flex items-center gap-2">
                          <Loader2 className="w-4 h-4 animate-spin text-primary" />
                          Waiting for Writer Agent after Researcher evidence validation…
                        </span>
                      ) : (
                        'No article draft was generated for this workflow.'
                      )}
                    </div>
                  ) : (
                    <>
                      {!wf.finalApproved && wf.humanReviewStatus !== 'approved' && (
                        <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-warning-subtle border border-warning-border text-warning text-xs">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            Unverified draft — do not cite as approved until automated Critic checks or human review pass.
                          </span>
                        </div>
                      )}
                      <CitedArticleText
                        text={selectedDraft.articleText}
                        validEvidenceIds={validEvidenceIds}
                        onSelectEvidence={handleJumpToEvidence}
                      />
                    </>
                  )}
                </Panel>

                {/* Revision History */}
                {detail.drafts.length > 1 && (
                  <Panel className="p-5 space-y-3">
                    <div className="flex items-center gap-2">
                      <History className="w-4 h-4 text-fg-muted" />
                      <h3 className="font-display text-sm font-semibold text-fg">Revision History</h3>
                    </div>
                    <div className="space-y-2">
                      {detail.drafts.map((d) => {
                        const rev = detail.revisions.find((r) => r.toDraftId === d.id);
                        const active = d.id === selectedDraft?.id;
                        return (
                          <button
                            key={d.id}
                            type="button"
                            onClick={() => setSelectedDraftId(d.id)}
                            className={cn(
                              'w-full text-left p-3 rounded-lg border transition-colors cursor-pointer',
                              active
                                ? 'border-primary bg-primary-subtle'
                                : 'border-border bg-surface-muted/40 hover:bg-surface-hover'
                            )}
                          >
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <span className="font-semibold text-fg">
                                v{d.version} · {d.reviewRound === 0 ? 'Initial Draft' : `Post-Critic Revision ${d.reviewRound}`}
                              </span>
                              <span className="font-mono text-fg-secondary tabular-nums">
                                {d.wordCount} words · {d.validationSummary?.verifiedClaims ?? 0}/
                                {d.validationSummary?.totalClaims ?? 0} verified
                              </span>
                            </div>
                            {rev && (
                              <p className="text-[11px] text-fg-secondary mt-1 line-clamp-2">
                                Feedback applied: {rev.feedbackApplied}
                              </p>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </Panel>
                )}
              </div>

              {/* Claim-by-Claim Verification Breakdown */}
              <div className="xl:col-span-5">
                <Panel className="p-5 space-y-3">
                  <div className="flex items-center justify-between gap-2 border-b border-border pb-3">
                    <h3 className="font-display text-sm font-semibold text-fg">
                      Claim Verification ({draftClaims.length})
                    </h3>
                    <span className="text-[11px] text-fg-muted">Deterministic check</span>
                  </div>

                  {draftClaims.length === 0 ? (
                    <p className="text-xs text-fg-muted py-6 text-center">
                      No claim mappings recorded yet.
                    </p>
                  ) : (
                    <div className="space-y-2.5 max-h-[600px] overflow-y-auto pr-1">
                      {draftClaims.map((claim) => {
                        const isOk = claim.verificationStatus === 'verified';
                        const isBad = claim.verificationStatus === 'unsupported';
                        return (
                          <div
                            key={claim.id}
                            className={cn(
                              'rounded-lg border p-3.5 space-y-2 text-xs',
                              isBad
                                ? 'border-error-border bg-error-subtle/40'
                                : isOk
                                  ? 'border-border bg-surface-muted/40'
                                  : 'border-warning-border bg-warning-subtle/40'
                            )}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono font-semibold text-fg">{claim.claimId}</span>
                              <span
                                className={cn(
                                  'inline-flex items-center gap-1 font-medium',
                                  isOk ? 'text-success' : isBad ? 'text-error' : 'text-warning'
                                )}
                              >
                                {isOk ? (
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                ) : isBad ? (
                                  <XCircle className="w-3.5 h-3.5" />
                                ) : (
                                  <AlertTriangle className="w-3.5 h-3.5" />
                                )}
                                {humanStatusLabel(claim.verificationStatus)}
                              </span>
                            </div>

                            <p className="text-fg leading-relaxed">{claim.text}</p>

                            <div className="flex flex-wrap items-center gap-1.5">
                              {claim.evidenceIds.length > 0 ? (
                                claim.evidenceIds.map((eid) => (
                                  <button
                                    key={eid}
                                    type="button"
                                    onClick={() => handleJumpToEvidence(eid)}
                                    className="font-mono text-[10px] px-1.5 py-0.5 rounded border border-border-strong bg-surface text-primary-text hover:border-primary cursor-pointer"
                                  >
                                    {eid}
                                  </button>
                                ))
                              ) : (
                                <span className="text-[11px] text-error font-medium">No valid evidence linked</span>
                              )}
                              {claim.invalidEvidenceIds.map((badId) => (
                                <span
                                  key={badId}
                                  className="font-mono text-[10px] px-1.5 py-0.5 rounded border border-error-border bg-error-subtle text-error line-through"
                                >
                                  {badId}
                                </span>
                              ))}
                            </div>

                            {claim.verificationNote && (
                              <p className="text-[11px] text-fg-secondary">{claim.verificationNote}</p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </Panel>
              </div>
            </div>
          )}

          {/* C. Evidence Explorer */}
          {activeTab === 'evidence' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="relative flex-1 max-w-sm">
                  <Search className="w-3.5 h-3.5 text-fg-muted absolute left-3 top-1/2 -translate-y-1/2" />
                  <Input
                    value={evidenceSearch}
                    onChange={(e) => setEvidenceSearch(e.target.value)}
                    placeholder="Filter by ID, fact, quote, or location…"
                    className="pl-8 py-1.5 text-xs"
                  />
                </div>
                <span className="text-xs text-fg-muted">
                  Model-reported confidence is informational only — not proof of factual accuracy.
                </span>
              </div>

              {(wf.keyConcepts.length > 0 || wf.contradictions.length > 0 || wf.missingInformation.length > 0) && (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <Panel className="p-4 space-y-2">
                    <h4 className="text-xs font-semibold text-fg">Key Concepts</h4>
                    {wf.keyConcepts.length === 0 ? (
                      <p className="text-xs text-fg-muted">None extracted.</p>
                    ) : (
                      <ul className="space-y-1 text-xs text-fg-secondary list-disc list-inside">
                        {wf.keyConcepts.map((c, i) => <li key={i}>{c}</li>)}
                      </ul>
                    )}
                  </Panel>
                  <Panel className="p-4 space-y-2">
                    <h4 className="text-xs font-semibold text-warning">Contradictions Flagged</h4>
                    {wf.contradictions.length === 0 ? (
                      <p className="text-xs text-fg-muted">None detected in notes.</p>
                    ) : (
                      <ul className="space-y-1 text-xs text-fg-secondary list-disc list-inside">
                        {wf.contradictions.map((c, i) => <li key={i}>{c}</li>)}
                      </ul>
                    )}
                  </Panel>
                  <Panel className="p-4 space-y-2">
                    <h4 className="text-xs font-semibold text-info">Missing Information</h4>
                    {wf.missingInformation.length === 0 ? (
                      <p className="text-xs text-fg-muted">No gaps flagged.</p>
                    ) : (
                      <ul className="space-y-1 text-xs text-fg-secondary list-disc list-inside">
                        {wf.missingInformation.map((c, i) => <li key={i}>{c}</li>)}
                      </ul>
                    )}
                  </Panel>
                </div>
              )}

              {filteredEvidence.length === 0 ? (
                <EmptyState
                  icon={<BookOpen className="w-5 h-5" />}
                  title="No evidence items match"
                  description="Evidence extracted by the Researcher Agent will appear here with verbatim source quotes."
                />
              ) : (
                <div className="space-y-3">
                  {filteredEvidence.map((ev) => {
                    const usedBy = evidenceUsageMap.get(ev.evidenceId.toUpperCase()) ?? [];
                    const isHighlighted = highlightedEvidenceId === ev.evidenceId.toUpperCase();
                    return (
                      <div
                        id={`ev-card-${ev.evidenceId.toUpperCase()}`}
                        key={ev.id}
                        className={cn(
                          'rounded-xl border p-4 space-y-2.5 transition-colors',
                          isHighlighted
                            ? 'border-primary bg-primary-subtle/50'
                            : 'border-border bg-surface'
                        )}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2.5">
                            <span className="font-mono text-xs font-semibold text-primary-text">
                              {ev.evidenceId}
                            </span>
                            <span className="text-xs text-fg-muted">{ev.sourceLocation}</span>
                            {ev.isAmbiguous && (
                              <span className="text-[11px] font-medium text-warning inline-flex items-center gap-1">
                                <AlertTriangle className="w-3 h-3" /> Ambiguous / cautious
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-3 text-[11px]">
                            <span
                              className={cn(
                                'inline-flex items-center gap-1 font-medium',
                                ev.sourceVerified ? 'text-success' : 'text-error'
                              )}
                            >
                              {ev.sourceVerified ? (
                                <CheckCircle2 className="w-3.5 h-3.5" />
                              ) : (
                                <XCircle className="w-3.5 h-3.5" />
                              )}
                              {ev.sourceVerified ? 'Quote matched notes' : 'Weak quote match'}
                            </span>
                            <span className="font-mono text-fg-muted tabular-nums">
                              model est. {Math.round(ev.confidenceBps / 100)}%
                            </span>
                          </div>
                        </div>

                        <p className="text-sm font-medium text-fg leading-snug">{ev.claim}</p>

                        <blockquote className="text-xs text-fg-secondary border-l-2 border-border-strong pl-3 py-0.5 italic">
                          “{ev.sourceText}”
                        </blockquote>

                        <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px]">
                          <span className="text-fg-muted">Used by claims:</span>
                          {usedBy.length === 0 ? (
                            <span className="text-fg-muted">Not cited in current draft</span>
                          ) : (
                            usedBy.map((c) => (
                              <button
                                key={c.id}
                                type="button"
                                onClick={() => setActiveTab('article')}
                                className="font-mono px-1.5 py-0.5 rounded border border-border bg-surface-muted text-fg hover:border-primary cursor-pointer"
                              >
                                {c.claimId}
                              </button>
                            ))
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* E. Critic Review Panel */}
          {activeTab === 'critic' && (
            <div className="space-y-4">
              {detail.criticReviews.length === 0 ? (
                <EmptyState
                  icon={<ShieldAlert className="w-5 h-5" />}
                  title="No Critic reviews yet"
                  description="The independent Critic Agent evaluates every draft against your original notes and extracted evidence."
                />
              ) : (
                detail.criticReviews.map((review) => (
                  <Panel key={review.id} className="p-5 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
                      <div className="flex items-center gap-3">
                        <span className="font-display text-sm font-semibold text-fg">
                          Review Round {review.reviewRound} of {wf.maxReviewRounds}
                        </span>
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 text-xs font-medium',
                            review.effectiveApproved ? 'text-success' : 'text-error'
                          )}
                        >
                          {review.effectiveApproved ? (
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          ) : (
                            <XCircle className="w-3.5 h-3.5" />
                          )}
                          {review.effectiveApproved ? 'Approved' : 'Rejected'}
                        </span>
                        {review.approved && !review.effectiveApproved && (
                          <span className="text-[11px] text-warning font-medium">
                            (Blocked by deterministic validator)
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-4 text-xs font-mono tabular-nums text-fg-secondary">
                        <span>Score: <strong className="text-fg">{review.overallScore}/100</strong></span>
                        <span className={review.wordCountOk ? 'text-success' : 'text-warning'}>
                          {review.wordCount} words
                        </span>
                      </div>
                    </div>

                    {review.feedbackForWriter && (
                      <div className="rounded-lg border border-border bg-surface-muted/60 p-3.5 space-y-1">
                        <div className="text-[11px] font-semibold text-fg-secondary uppercase tracking-wide">
                          Feedback for Writer
                        </div>
                        <p className="text-xs text-fg leading-relaxed">{review.feedbackForWriter}</p>
                      </div>
                    )}

                    {review.issues.length > 0 ? (
                      <div className="space-y-2">
                        <div className="text-xs font-semibold text-fg">
                          Issues Detected ({review.issues.length})
                        </div>
                        <div className="divide-y divide-border border border-border rounded-lg overflow-hidden">
                          {review.issues.map((issue, idx) => (
                            <div key={idx} className="p-3 bg-surface space-y-1 text-xs">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono font-semibold text-fg">{issue.claim_id}</span>
                                <span className="text-error font-medium">{humanStatusLabel(issue.issue_type)}</span>
                                {issue.evidence_ids.length > 0 && (
                                  <span className="font-mono text-[11px] text-fg-muted">
                                    refs: {issue.evidence_ids.join(', ')}
                                  </span>
                                )}
                              </div>
                              <p className="text-fg-secondary">{issue.description}</p>
                              <p className="text-primary-text">Suggested fix: {issue.suggested_correction}</p>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <p className="text-xs text-success">No factual or citation issues flagged in this round.</p>
                    )}

                    {(review.missingInformation.length > 0 || review.contradictions.length > 0) && (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                        {review.missingInformation.length > 0 && (
                          <div className="rounded-lg border border-border p-3 space-y-1">
                            <div className="font-semibold text-info">Missing Evidence / Information</div>
                            <ul className="list-disc list-inside text-fg-secondary space-y-0.5">
                              {review.missingInformation.map((m, i) => <li key={i}>{m}</li>)}
                            </ul>
                          </div>
                        )}
                        {review.contradictions.length > 0 && (
                          <div className="rounded-lg border border-border p-3 space-y-1">
                            <div className="font-semibold text-warning">Contradictions Noted</div>
                            <ul className="list-disc list-inside text-fg-secondary space-y-0.5">
                              {review.contradictions.map((c, i) => <li key={i}>{c}</li>)}
                            </ul>
                          </div>
                        )}
                      </div>
                    )}
                  </Panel>
                ))
              )}
            </div>
          )}

          {/* F. Execution Logs Timeline */}
          {activeTab === 'logs' && (
            <Panel className="overflow-hidden">
              <div className="px-5 py-3.5 border-b border-border flex items-center justify-between gap-2">
                <h3 className="font-display text-sm font-semibold text-fg">
                  Execution Timeline
                </h3>
                <span className="text-xs text-fg-muted tabular-nums">
                  Workflow #{wf.id} · {detail.executionLogs.length} events
                </span>
              </div>

              {detail.executionLogs.length === 0 ? (
                <p className="px-5 py-10 text-xs text-fg-muted text-center">No execution logs recorded yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-border bg-surface-muted/60 text-fg-secondary">
                        <th className="py-2.5 px-4 font-medium">Agent</th>
                        <th className="py-2.5 px-3 font-medium">Status</th>
                        <th className="py-2.5 px-3 font-medium">Round</th>
                        <th className="py-2.5 px-3 font-medium">Facts / Claims</th>
                        <th className="py-2.5 px-3 font-medium">Decision</th>
                        <th className="py-2.5 px-3 font-medium">Duration</th>
                        <th className="py-2.5 px-4 font-medium">Time</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {detail.executionLogs.map((log) => (
                        <tr key={log.id} className="hover:bg-surface-hover/60 transition-colors align-top">
                          <td className="py-3 px-4 font-semibold text-fg whitespace-nowrap">
                            {log.agentName}
                          </td>
                          <td className="py-3 px-3 whitespace-nowrap">
                            <span
                              className={cn(
                                'font-medium',
                                log.status === 'approved' || log.status === 'completed'
                                  ? 'text-success'
                                  : log.status === 'rejected' || log.status === 'failed'
                                    ? 'text-error'
                                    : log.status === 'cancelled'
                                      ? 'text-warning'
                                      : 'text-fg-secondary'
                              )}
                            >
                              {humanStatusLabel(log.status)}
                            </span>
                          </td>
                          <td className="py-3 px-3 font-mono tabular-nums text-fg-secondary">
                            {log.reviewRound}
                          </td>
                          <td className="py-3 px-3 font-mono tabular-nums text-fg-secondary whitespace-nowrap">
                            {log.extractedFactsCount} facts · {log.supportedClaimsCount}/{log.articleClaimsCount} ok
                            {log.rejectedClaimsCount > 0 && (
                              <span className="text-error"> ({log.rejectedClaimsCount} rej)</span>
                            )}
                          </td>
                          <td className="py-3 px-3 text-fg-secondary max-w-xs">
                            <div>{log.approvalDecision ? humanStatusLabel(log.approvalDecision) : '—'}</div>
                            {log.revisionFeedback && (
                              <div className="text-[11px] text-fg-muted mt-0.5 line-clamp-2">
                                {log.revisionFeedback}
                              </div>
                            )}
                            {log.errorMessage && (
                              <div className="text-[11px] text-error mt-0.5">{log.errorMessage}</div>
                            )}
                          </td>
                          <td className="py-3 px-3 font-mono tabular-nums text-fg-muted whitespace-nowrap">
                            {durationLabel(log.startedAt, log.completedAt)}
                          </td>
                          <td className="py-3 px-4 text-fg-muted whitespace-nowrap tabular-nums">
                            {formatRelativeTime(log.createdAt)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
          )}
        </div>
      )}

      {/* Import from Library Modal */}
      <Modal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        title="Import Research Content"
        maxWidth="max-w-2xl"
      >
        <div className="space-y-4">
          <Tabs
            value={importTab}
            onChange={setImportTab}
            items={[
              { value: 'papers', label: `Analyzed Papers (${importQuery.data?.papers.length ?? 0})` },
              { value: 'insights', label: `Saved Insights (${importQuery.data?.insights.length ?? 0})` },
            ]}
          />

          {importQuery.isLoading ? (
            <SkeletonRows rows={3} />
          ) : importQuery.isError ? (
            <ErrorBanner message="Could not load library content." onRetry={() => void importQuery.refetch()} />
          ) : importTab === 'papers' ? (
            (importQuery.data?.papers.length ?? 0) === 0 ? (
              <p className="text-xs text-fg-muted py-6 text-center">
                No completed papers found in your Research Library yet.
              </p>
            ) : (
              <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                {importQuery.data!.papers.map((p) => (
                  <div
                    key={p.id}
                    className="flex items-start justify-between gap-3 p-3 rounded-lg border border-border bg-surface-muted/40"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-fg truncate">{p.title}</div>
                      <p className="text-xs text-fg-secondary line-clamp-2 mt-0.5">{p.content}</p>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleImportContent(p.title, p.content, p.id)}
                    >
                      Import
                    </Button>
                  </div>
                ))}
              </div>
            )
          ) : (importQuery.data?.insights.length ?? 0) === 0 ? (
            <p className="text-xs text-fg-muted py-6 text-center">No saved insights found yet.</p>
          ) : (
            <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
              {importQuery.data!.insights.map((ins) => (
                <div
                  key={ins.id}
                  className="flex items-start justify-between gap-3 p-3 rounded-lg border border-border bg-surface-muted/40"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-fg truncate">{ins.title}</div>
                    <p className="text-xs text-fg-secondary line-clamp-2 mt-0.5">{ins.content}</p>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      handleImportContent(
                        ins.title,
                        `${ins.title}\n${ins.content}${ins.sourceRef ? `\n(Source: ${ins.sourceRef})` : ''}`,
                        ins.documentId ?? undefined
                      )
                    }
                  >
                    Import
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      </Modal>

      {/* Human Review Modal */}
      <Modal
        open={humanReviewOpen}
        onClose={() => setHumanReviewOpen(false)}
        title="Record Human Review"
        maxWidth="max-w-lg"
      >
        <div className="space-y-4">
          <p className="text-xs text-fg-secondary leading-relaxed">
            Automated Critic checks cannot guarantee factual perfection. Record your independent human
            review decision separately from the automated workflow result.
          </p>
          <div className="flex items-center gap-2">
            <Button
              variant={humanDecision === 'approved' ? 'primary' : 'outline'}
              size="sm"
              onClick={() => setHumanDecision('approved')}
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              Approve
            </Button>
            <Button
              variant={humanDecision === 'rejected' ? 'danger' : 'outline'}
              size="sm"
              onClick={() => setHumanDecision('rejected')}
            >
              <XCircle className="w-3.5 h-3.5" />
              Reject
            </Button>
          </div>
          <div>
            <label htmlFor="hr-note" className="block text-xs font-medium text-fg-secondary mb-1.5">
              Review note <span className="text-fg-muted">(optional)</span>
            </label>
            <Textarea
              id="hr-note"
              rows={3}
              placeholder="Document any manual verification checks or required edits…"
              value={humanNote}
              onChange={(e) => setHumanNote(e.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" size="sm" onClick={() => setHumanReviewOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={humanReviewMutation.isPending}
              onClick={() => humanReviewMutation.mutate()}
            >
              Save Decision
            </Button>
          </div>
        </div>
      </Modal>

      {/* Delete Confirmation */}
      <ConfirmDialog
        open={deleteConfirmOpen}
        onClose={() => setDeleteConfirmOpen(false)}
        title="Delete article workflow?"
        message="This permanently deletes the workflow along with all extracted evidence, drafts, claims, Critic reviews, revisions, and execution logs."
        confirmLabel="Delete Workflow"
        danger
        loading={deleteMutation.isPending}
        onConfirm={() => {
          if (wf) deleteMutation.mutate(wf.id);
        }}
      />
    </div>
  );
}
