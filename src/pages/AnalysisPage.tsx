import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  BookmarkPlus,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  FileSearch,
  Languages,
  MessageSquare,
  Quote,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '../services/api.ts';
import type { DocumentItem, PaperAnalysis, SimplificationLevel } from '../types/research.ts';
import {
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorBanner,
  PageHeader,
  Panel,
  SafeMarkdown,
  SkeletonRows,
  StatusText,
} from '../components/ui.tsx';
import { CitationExportModal } from '../components/CitationExportModal.tsx';
import { EvidenceVerificationPanel } from '../components/EvidenceVerificationPanel.tsx';
import { PageViewerDrawer } from '../components/PageViewerDrawer.tsx';

export function AnalysisPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const {
    data: docsData,
    isLoading: docsLoading,
    isFetching: docsFetching,
    error: docsError,
    refetch: refetchDocs,
  } = useQuery({
    queryKey: ['documents'],
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    refetchInterval: (query) => {
      const list = query.state.data ?? [];
      return list.some((d) => !['completed', 'failed'].includes(d.status)) ? 4000 : false;
    },
    queryFn: async () =>
      (await apiClient.get<{ documents: DocumentItem[] }>('/documents')).data.documents,
  });

  const allDocs = docsData ?? [];
  const completedDocs = allDocs.filter((d) => d.status === 'completed');
  const pendingDocs = allDocs.filter((d) => !['completed', 'failed'].includes(d.status));
  const failedDocs = allDocs.filter((d) => d.status === 'failed');
  const paramId = Number(searchParams.get('doc')) || 0;
  const selectedId =
    completedDocs.find((d) => d.id === paramId)?.id ?? completedDocs[0]?.id ?? null;

  const [mode, setMode] = useState<'structured' | 'simplify' | 'verify'>('structured');
  const [level, setLevel] = useState<'beginner' | 'intermediate' | 'advanced'>('intermediate');
  const [simplifying, setSimplifying] = useState(false);
  const [expandedSection, setExpandedSection] = useState<string | null>(null);
  const [deepDives, setDeepDives] = useState<Record<string, string>>({});
  const [explainingSection, setExplainingSection] = useState<string | null>(null);
  const [customQuestion, setCustomQuestion] = useState('');
  const [viewerDocId, setViewerDocId] = useState<number | null>(null);
  const [viewerPage, setViewerPage] = useState<number>(1);
  const [viewerExcerpt, setViewerExcerpt] = useState<string | undefined>(undefined);
  const [approvalTarget, setApprovalTarget] = useState<'reviewed' | 'approved' | null>(null);
  const [updatingReview, setUpdatingReview] = useState(false);
  const [citeOpen, setCiteOpen] = useState(false);
  const [reprocessing, setReprocessing] = useState(false);

  const {
    data: detail,
    isLoading: analysisLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ['document-detail', selectedId],
    enabled: Boolean(selectedId),
    staleTime: 0,
    refetchOnMount: 'always',
    queryFn: async () =>
      (
        await apiClient.get<{ document: DocumentItem; analysis: PaperAnalysis | null }>(
          `/documents/${selectedId}`
        )
      ).data,
  });

  useEffect(() => {
    setDeepDives({});
    setExpandedSection(null);
  }, [selectedId]);

  const analysis = detail?.analysis ?? null;
  const currentSimplification: SimplificationLevel | undefined = analysis?.simplifications?.[level];

  const handleSelectDoc = (id: number) => {
    setSearchParams({ doc: String(id) });
  };

  const handleGenerateSimplification = async (targetLevel: 'beginner' | 'intermediate' | 'advanced') => {
    if (!selectedId) return;
    setLevel(targetLevel);
    if (analysis?.simplifications?.[targetLevel]) return;

    setSimplifying(true);
    try {
      await apiClient.post(`/documents/${selectedId}/simplify`, { level: targetLevel });
      await refetch();
      toast.success(`Generated ${targetLevel}-level explanation.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to generate simplification.');
    } finally {
      setSimplifying(false);
    }
  };

  const handleExplainSection = async (sectionName: string, sectionContent: string, question?: string) => {
    if (!selectedId) return;
    setExplainingSection(sectionName);
    setExpandedSection(sectionName);
    try {
      const { data } = await apiClient.post<{ explanation: string }>(
        `/documents/${selectedId}/explain-section`,
        {
          sectionName,
          sectionContent,
          level,
          question: question?.trim() || undefined,
        }
      );
      setDeepDives((prev) => ({ ...prev, [sectionName]: data.explanation }));
      if (question) setCustomQuestion('');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to explain section.');
    } finally {
      setExplainingSection(null);
    }
  };

  const handleUpdateReview = async (status: 'reviewed' | 'approved') => {
    if (!selectedId) return;
    setUpdatingReview(true);
    try {
      await apiClient.patch(`/documents/${selectedId}/review`, { reviewStatus: status });
      await refetch();
      await queryClient.invalidateQueries({ queryKey: ['documents'] });
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      toast.success(
        status === 'approved'
          ? 'Analysis marked as Human Approved.'
          : 'Analysis marked as Reviewed.'
      );
      setApprovalTarget(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to update review status.');
    } finally {
      setUpdatingReview(false);
    }
  };

  const handleSaveInsight = async (title: string, content: string, category: 'insight' | 'simplification') => {
    if (!selectedId) return;
    try {
      await apiClient.post('/insights', {
        title,
        content,
        category,
        documentId: selectedId,
        sourceRef: analysis?.title || detail?.document.title || '',
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['insights'] }),
      ]);
      toast.success('Saved to your research insights.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save insight.');
    }
  };

  const handleReprocess = async (docId: number) => {
    setReprocessing(true);
    try {
      await apiClient.post(`/documents/${docId}/reprocess`);
      await Promise.all([
        refetchDocs(),
        refetch(),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
      ]);
      toast.success('Re-analysis queued. Results will appear automatically once finished.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to re-run analysis.');
    } finally {
      setReprocessing(false);
    }
  };

  if (docsLoading && !docsData) return <SkeletonRows rows={6} />;

  if (docsError && !docsData) {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Research Analysis & Simplification"
          description="Structured extraction of research problem, objectives, methodology, algorithms, datasets, results, limitations, and multi-level explanations."
          icon={<FileSearch className="w-5 h-5" />}
          accentColor="#A78BFA"
          actions={
            <Button
              variant="outline"
              size="sm"
              onClick={() => void refetchDocs()}
              disabled={docsFetching}
            >
              <RefreshCw className={`w-4 h-4 ${docsFetching ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
          }
        />
        <ErrorBanner
          message={`Unable to load your papers: ${
            docsError instanceof Error ? docsError.message : 'Request failed.'
          }`}
          onRetry={() => void refetchDocs()}
          retrying={docsFetching}
        />
      </div>
    );
  }

  if (completedDocs.length === 0) {
    const hasPending = pendingDocs.length > 0;
    const hasFailed = failedDocs.length > 0;
    return (
      <div className="space-y-6">
        <PageHeader
          title="Research Analysis & Simplification"
          description="Structured extraction of research problem, objectives, methodology, algorithms, datasets, results, limitations, and multi-level explanations."
          icon={<FileSearch className="w-5 h-5" />}
          accentColor="#A78BFA"
          actions={
            <Button
              variant="outline"
              size="sm"
              onClick={() => void refetchDocs()}
              disabled={docsFetching}
            >
              <RefreshCw className={`w-4 h-4 ${docsFetching ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
          }
        />
        {docsError && (
          <ErrorBanner
            message={`Unable to refresh papers: ${
              docsError instanceof Error ? docsError.message : 'Request failed.'
            }`}
            onRetry={() => void refetchDocs()}
            retrying={docsFetching}
          />
        )}
        <EmptyState
          icon={<FileSearch className="w-5 h-5" />}
          title={
            hasPending
              ? `Analyzing ${pendingDocs.length} paper${pendingDocs.length > 1 ? 's' : ''}…`
              : hasFailed
                ? `${failedDocs.length} paper${failedDocs.length > 1 ? 's' : ''} failed analysis`
                : 'No analyzed papers yet'
          }
          description={
            hasPending
              ? 'Your uploaded PDFs are currently being extracted, indexed, and analyzed. This page updates automatically when they complete.'
              : hasFailed
                ? 'One or more uploaded PDFs encountered an error during processing. Check their status in Research Library or retry uploading.'
                : 'Upload a PDF and wait for extraction and analysis to finish to inspect structured findings and multi-level explanations.'
          }
          action={
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              <Button variant="outline" onClick={() => void refetchDocs()} disabled={docsFetching}>
                <RefreshCw className={`w-4 h-4 ${docsFetching ? 'animate-spin' : ''}`} />
                Refresh
              </Button>
              {hasFailed && (
                <Button onClick={() => navigate('/library')}>Open Research Library</Button>
              )}
              <Button variant={hasFailed ? 'outline' : 'primary'} onClick={() => navigate('/upload')}>
                Upload Papers
              </Button>
              {!hasPending && !hasFailed && (
                <Button variant="outline" onClick={() => navigate('/integrations')}>
                  Discover Papers
                </Button>
              )}
            </div>
          }
        />
      </div>
    );
  }

  const extended = analysis?.simplifications?.extendedAnalysis;
  const structuredSections = analysis
    ? [
        { key: 'Research Problem', content: analysis.researchProblem },
        { key: 'Methodology', content: analysis.methodology },
        { key: 'Experimental Setup', content: analysis.experimentalSetup },
        { key: 'Experimental Results', content: analysis.results },
        { key: 'Conclusion', content: extended?.conclusion ?? '' },
      ]
    : [];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Research Analysis & Simplification"
        description="Inspect extracted findings, verify AI outputs before approving, and explore Beginner, Intermediate, or Advanced explanations."
        icon={<FileSearch className="w-5 h-5" />}
        accentColor="#A78BFA"
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            <select
              value={selectedId ?? ''}
              onChange={(e) => handleSelectDoc(Number(e.target.value))}
              className="max-w-xs px-3 py-2 text-sm rounded-lg border border-border-strong bg-surface text-fg"
            >
              {completedDocs.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title}
                </option>
              ))}
            </select>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                void refetchDocs();
                if (selectedId) void refetch();
              }}
              disabled={docsFetching}
            >
              <RefreshCw className={`w-4 h-4 ${docsFetching ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
            {selectedId && (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setViewerPage(1);
                    setViewerExcerpt(undefined);
                    setViewerDocId(selectedId);
                  }}
                >
                  <Eye className="w-4 h-4" />
                  Source Pages
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setCiteOpen(true)}
                  disabled={!detail?.document}
                >
                  <Quote className="w-4 h-4" />
                  Cite
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => navigate(`/chat?doc=${selectedId}`)}
                >
                  <MessageSquare className="w-4 h-4" />
                  Chat with Paper
                </Button>
                <Button
                  size="sm"
                  onClick={() => navigate(`/understandx?doc=${selectedId}`)}
                >
                  <Languages className="w-4 h-4" />
                  Teach with UnderstandX
                </Button>
              </>
            )}
          </div>
        }
      />

      {docsError && (
        <ErrorBanner
          message={`Unable to refresh paper list: ${
            docsError instanceof Error ? docsError.message : 'Request failed.'
          }`}
          onRetry={() => void refetchDocs()}
          retrying={docsFetching}
        />
      )}
      {analysisLoading && <SkeletonRows rows={6} />}
      {error && <ErrorBanner message={error instanceof Error ? error.message : 'Load failed.'} onRetry={() => refetch()} />}
      {!analysisLoading && !error && detail && !analysis && (
        <EmptyState
          icon={<FileSearch className="w-5 h-5" />}
          title="Analysis result is missing for this paper"
          description="The document record exists, but its structured analysis row was not found. Re-run analysis to extract and persist structured findings."
          action={
            <Button
              onClick={() => void handleReprocess(detail.document.id)}
              loading={reprocessing}
              disabled={reprocessing}
            >
              Re-run Analysis
            </Button>
          }
        />
      )}

      {analysis && detail && (
        <>
          {/* Paper header & human approval controls */}
          <Panel className="p-6 space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
              <div className="min-w-0">
                <h2 className="font-display text-xl font-semibold text-fg leading-snug">
                  {analysis.title}
                </h2>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted mt-1.5">
                  <span>
                    {Array.isArray(analysis.authors) && analysis.authors.length > 0
                      ? analysis.authors.join(', ')
                      : 'Authors not detected'}
                  </span>
                  {analysis.publicationYear && (
                    <>
                      <span>·</span>
                      <span className="font-mono tabular-nums">{analysis.publicationYear}</span>
                    </>
                  )}
                  <span>·</span>
                  <span className="font-mono tabular-nums">{detail.document.pageCount} pages</span>
                  <span>·</span>
                  <StatusText status={analysis.reviewStatus} />
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0 flex-wrap">
                {analysis.reviewStatus !== 'reviewed' && analysis.reviewStatus !== 'approved' && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setApprovalTarget('reviewed')}
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    Mark Reviewed
                  </Button>
                )}
                {analysis.reviewStatus !== 'approved' && (
                  <Button size="sm" onClick={() => setApprovalTarget('approved')}>
                    <ShieldCheck className="w-4 h-4" />
                    Approve Analysis
                  </Button>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handleReprocess(detail.document.id)}
                  loading={reprocessing}
                  disabled={reprocessing}
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Re-run Analysis
                </Button>
              </div>
            </div>

            {detail.document.errorMessage && (
              <div className="rounded-lg border border-warning/40 bg-warning/10 px-3.5 py-2 text-xs text-warning">
                {detail.document.errorMessage}
              </div>
            )}

            {Array.isArray(analysis.topics) && analysis.topics.length > 0 && (
              <div className="text-xs text-fg-secondary">
                <span className="font-medium text-fg">Topics: </span>
                {analysis.topics.join(' · ')}
              </div>
            )}

            <p className="text-sm text-fg-secondary leading-relaxed">
              {analysis.abstract || 'No abstract detected in the extracted text.'}
            </p>
          </Panel>

          {/* Segmented mode switcher */}
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div className="inline-flex items-center gap-1 p-1 bg-surface-muted border border-border rounded-lg">
              <button
                onClick={() => setMode('structured')}
                className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  mode === 'structured'
                    ? 'bg-surface text-fg shadow-xs'
                    : 'text-fg-secondary hover:text-fg'
                }`}
              >
                Structured Analysis
              </button>
              <button
                onClick={() => {
                  setMode('simplify');
                  if (!analysis.simplifications?.[level]) {
                    handleGenerateSimplification(level);
                  }
                }}
                className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  mode === 'simplify'
                    ? 'bg-surface text-fg shadow-xs'
                    : 'text-fg-secondary hover:text-fg'
                }`}
              >
                Paper Simplification
              </button>
              <button
                onClick={() => setMode('verify')}
                className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  mode === 'verify'
                    ? 'bg-surface text-fg shadow-xs'
                    : 'text-fg-secondary hover:text-fg'
                }`}
              >
                Evidence Verification
              </button>
            </div>

            {mode === 'simplify' && (
              <div className="inline-flex items-center gap-1 p-1 bg-surface-muted border border-border rounded-lg">
                {(['beginner', 'intermediate', 'advanced'] as const).map((lvl) => (
                  <button
                    key={lvl}
                    onClick={() => handleGenerateSimplification(lvl)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize transition-colors cursor-pointer ${
                      level === lvl
                        ? 'bg-surface text-primary-text shadow-xs'
                        : 'text-fg-secondary hover:text-fg'
                    }`}
                  >
                    {lvl}
                  </button>
                ))}
              </div>
            )}
          </div>

          {mode === 'structured' ? (
            <div className="space-y-6">
              {/* Primary narrative sections with expandable deep-dive */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {structuredSections.map((sec) => {
                  const isOpen = expandedSection === sec.key;
                  const deepDive = deepDives[sec.key];
                  return (
                    <Panel key={sec.key} className="p-6 flex flex-col">
                      <div className="flex items-start justify-between gap-3 mb-2">
                        <h3 className="font-display text-base font-semibold text-fg">
                          {sec.key}
                        </h3>
                        <button
                          onClick={() =>
                            handleSaveInsight(
                              `${sec.key} — ${analysis.title.slice(0, 48)}`,
                              sec.content || 'Not reported',
                              'insight'
                            )
                          }
                          title="Save to insights"
                          className="p-1 text-fg-muted hover:text-primary-text cursor-pointer"
                        >
                          <BookmarkPlus className="w-4 h-4" />
                        </button>
                      </div>
                      <p className="text-sm text-fg-secondary leading-relaxed flex-1">
                        {sec.content || 'Not explicitly reported in the extracted text.'}
                      </p>

                      <div className="mt-4 pt-3 border-t border-border space-y-2">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <button
                            onClick={() => {
                              if (deepDive) {
                                setExpandedSection(isOpen ? null : sec.key);
                              } else {
                                handleExplainSection(sec.key, sec.content || '');
                              }
                            }}
                            disabled={!sec.content}
                            className="text-xs font-medium text-primary-text hover:underline inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer"
                          >
                            <Sparkles className="w-3.5 h-3.5" />
                            {explainingSection === sec.key
                              ? 'Generating explanation…'
                              : deepDive
                                ? isOpen
                                  ? 'Hide Deeper Explanation'
                                  : 'Show Deeper Explanation'
                                : 'Explain this further'}
                            {deepDive &&
                              (isOpen ? (
                                <ChevronUp className="w-3.5 h-3.5" />
                              ) : (
                                <ChevronDown className="w-3.5 h-3.5" />
                              ))}
                          </button>

                          {selectedId && (
                            <button
                              onClick={() =>
                                navigate(
                                  `/understandx?doc=${selectedId}&section=${encodeURIComponent(sec.key)}`
                                )
                              }
                              className="text-xs font-medium text-fg-secondary hover:text-primary-text inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Languages className="w-3.5 h-3.5" />
                              UnderstandX
                            </button>
                          )}
                        </div>

                        {isOpen && deepDive && (
                          <div className="mt-3 p-4 rounded-lg bg-surface-muted border border-border space-y-3">
                            <SafeMarkdown content={deepDive} />
                            <div className="flex items-center gap-2 pt-2">
                              <input
                                type="text"
                                value={customQuestion}
                                onChange={(e) => setCustomQuestion(e.target.value)}
                                placeholder="Ask a follow-up about this section…"
                                className="flex-1 px-3 py-1.5 text-xs rounded-md border border-border-strong bg-surface"
                              />
                              <Button
                                size="sm"
                                variant="outline"
                                loading={explainingSection === sec.key}
                                disabled={!customQuestion.trim()}
                                onClick={() =>
                                  handleExplainSection(sec.key, sec.content, customQuestion)
                                }
                              >
                                Ask
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    </Panel>
                  );
                })}
              </div>

              {/* Structured lists */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                <ListPanel title="Key Findings" items={extended?.keyFindings ?? []} />
                <ListPanel title="Research Contributions" items={extended?.researchContributions ?? []} />
                <ListPanel title="Objectives" items={analysis.objectives} />
                <ListPanel title="Research Questions" items={analysis.researchQuestions} />
                <ListPanel title="Algorithms & Technologies" items={analysis.algorithms} />
                <ListPanel title="Datasets & Benchmarks" items={analysis.datasets} />
                <ListPanel title="Author-Reported Limitations" items={analysis.limitations} />
                <ListPanel title="Future Scope & Directions" items={analysis.futureDirections} />
              </div>

              <p className="text-xs text-fg-muted">
                Note: Structured fields above are AI-extracted from the uploaded document text and should be reviewed against the source pages before being cited as verified facts.
              </p>
            </div>
          ) : mode === 'verify' ? (
            <EvidenceVerificationPanel
              documentId={selectedId!}
              onOpenPage={(pageNumber, excerpt) => {
                setViewerPage(pageNumber);
                setViewerExcerpt(excerpt);
                setViewerDocId(selectedId);
              }}
            />
          ) : (
            <div className="space-y-6">
              {simplifying ? (
                <Panel className="p-8">
                  <SkeletonRows rows={5} />
                  <p className="text-xs text-fg-muted mt-4 text-center">
                    Generating {level}-level explanation grounded in this paper…
                  </p>
                </Panel>
              ) : currentSimplification ? (
                <>
                  <Panel className="p-6 space-y-3">
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <div className="text-xs font-medium text-primary-text capitalize">
                          {level} Explanation
                        </div>
                        <h3 className="font-display text-lg font-semibold text-fg mt-0.5">
                          Plain-Language Overview
                        </h3>
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          handleSaveInsight(
                            `${level[0].toUpperCase() + level.slice(1)} summary — ${analysis.title.slice(0, 42)}`,
                            currentSimplification.summary,
                            'simplification'
                          )
                        }
                      >
                        <BookmarkPlus className="w-4 h-4" />
                        Save
                      </Button>
                    </div>
                    <p className="text-sm text-fg-secondary leading-relaxed">
                      {currentSimplification.summary}
                    </p>
                  </Panel>

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    <Panel className="p-6">
                      <h3 className="font-display text-base font-semibold text-fg mb-2">
                        Methodology Explained
                      </h3>
                      <p className="text-sm text-fg-secondary leading-relaxed">
                        {currentSimplification.methodologyExplained}
                      </p>
                    </Panel>
                    <Panel className="p-6">
                      <h3 className="font-display text-base font-semibold text-fg mb-2">
                        Math & Algorithmic Intuition
                      </h3>
                      <p className="text-sm text-fg-secondary leading-relaxed">
                        {currentSimplification.mathAndAlgorithms}
                      </p>
                    </Panel>
                  </div>

                  <Panel className="p-6">
                    <h3 className="font-display text-base font-semibold text-fg mb-4">
                      Key Terminology Breakdown
                    </h3>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {currentSimplification.keyConcepts.map((kc) => (
                        <div
                          key={kc.term}
                          className="pb-3 border-b border-border"
                        >
                          <div className="text-sm font-semibold text-fg">
                            {kc.term}
                          </div>
                          <p className="text-sm text-fg-secondary mt-1 leading-relaxed">
                            {kc.explanation}
                          </p>
                        </div>
                      ))}
                    </div>
                  </Panel>

                  <ListPanel title="Key Takeaways" items={currentSimplification.takeaways} />
                </>
              ) : (
                <EmptyState
                  icon={<BookOpen className="w-5 h-5" />}
                  title={`Generate a ${level}-level explanation`}
                  description="Tailor technical terminology, methodology intuition, and mathematical explanations to your current background."
                  action={
                    <Button onClick={() => handleGenerateSimplification(level)}>
                      Generate Explanation
                    </Button>
                  }
                />
              )}
            </div>
          )}
        </>
      )}

      <PageViewerDrawer
        documentId={viewerDocId}
        initialPage={viewerPage}
        highlightExcerpt={viewerExcerpt}
        onClose={() => {
          setViewerDocId(null);
          setViewerExcerpt(undefined);
        }}
      />

      <ConfirmDialog
        open={Boolean(approvalTarget)}
        onClose={() => setApprovalTarget(null)}
        onConfirm={() => approvalTarget && handleUpdateReview(approvalTarget)}
        title={
          approvalTarget === 'approved'
            ? 'Approve Research Analysis'
            : 'Mark Analysis as Reviewed'
        }
        message={
          approvalTarget === 'approved'
            ? 'Confirm that you have checked the extracted findings against the source PDF pages and approve this analysis as human-verified.'
            : 'Mark this AI-generated analysis as reviewed while continuing to refine or verify details.'
        }
        confirmLabel={approvalTarget === 'approved' ? 'Approve Analysis' : 'Mark Reviewed'}
        loading={updatingReview}
      />

      <CitationExportModal
        open={citeOpen && Boolean(detail?.document)}
        onClose={() => setCiteOpen(false)}
        documents={detail?.document ? [detail.document] : []}
        analysis={analysis}
      />
    </div>
  );
}

function ListPanel({ title, items }: { title: string; items: string[] }) {
  const safeItems = Array.isArray(items) ? items : [];
  return (
    <Panel className="p-5">
      <h3 className="font-display text-sm font-semibold text-fg mb-3">
        {title}
      </h3>
      {safeItems.length === 0 ? (
        <p className="text-xs text-fg-muted">Not explicitly reported in the paper.</p>
      ) : (
        <ul className="space-y-2 text-sm text-fg-secondary">
          {safeItems.map((item, idx) => (
            <li key={idx} className="leading-relaxed flex items-start gap-2">
              <span className="text-fg-muted font-mono text-xs mt-0.5 tabular-nums">
                {idx + 1}.
              </span>
              <span>{item}</span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
