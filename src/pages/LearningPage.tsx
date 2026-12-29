import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { CheckCircle2, GraduationCap, Languages, MessageSquare, Play, Save, Search, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '../services/api.ts';
import type {
  DocumentItem,
  LearningProgressItem,
  PaperAnalysis,
  QuizQuestion,
} from '../types/research.ts';
import {
  Button,
  EmptyState,
  PageHeader,
  Panel,
  SkeletonRows,
} from '../components/ui.tsx';
import { PageViewerDrawer } from '../components/PageViewerDrawer.tsx';
import { ExplainInLanguageButton } from '../components/understandx/ExplainInLanguageButton.tsx';
import { AdaptiveAssistantTab } from '../components/learning/AdaptiveAssistantTab.tsx';
import { ConceptSimplifierTab } from '../components/learning/ConceptSimplifierTab.tsx';
import type { LearnerProfile, LearningCitation, LearningMetaResponse } from '../components/learning/shared.ts';

export function LearningPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const { data: docsData, isLoading: docsLoading } = useQuery({
    queryKey: ['documents'],
    queryFn: async () =>
      (await apiClient.get<{ documents: DocumentItem[] }>('/documents')).data.documents,
  });

  const [activeTab, setActiveTab] = useState<'assistant' | 'simplifier' | 'mastery'>('assistant');
  const [viewerCitation, setViewerCitation] = useState<LearningCitation | null>(null);

  const { data: meta } = useQuery({
    queryKey: ['learning-engine', 'meta'],
    queryFn: async () => (await apiClient.get<LearningMetaResponse>('/learning-engine/meta')).data,
    staleTime: 10 * 60_000,
  });

  const { data: profile, refetch: refetchProfile } = useQuery({
    queryKey: ['learning-engine', 'profile'],
    queryFn: async () =>
      (await apiClient.get<{ profile: LearnerProfile }>('/learning-engine/preferences')).data.profile,
  });

  const readyDocs = (docsData ?? []).filter((d) => d.status === 'completed');
  const [selectedId, setSelectedId] = useState<number | null>(null);

  useEffect(() => {
    if (!selectedId && readyDocs.length > 0) {
      setSelectedId(readyDocs[0].id);
    }
  }, [readyDocs.length, selectedId]);

  const { data, isLoading, refetch } = useQuery({
    queryKey: ['learning', selectedId],
    enabled: Boolean(selectedId),
    queryFn: async () =>
      (
        await apiClient.get<{ analysis: PaperAnalysis; progress: LearningProgressItem }>(
          `/learning/${selectedId}`
        )
      ).data,
  });

  const [termQuery, setTermQuery] = useState('');
  const [notes, setNotes] = useState('');
  const [notesDirty, setNotesDirty] = useState(false);
  const [notesSaveState, setNotesSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [savingNotes, setSavingNotes] = useState(false);
  const [updatingPrereq, setUpdatingPrereq] = useState(false);
  const [updatingConcept, setUpdatingConcept] = useState(false);

  // Quiz state
  const [quizLevel, setQuizLevel] = useState<'beginner' | 'intermediate' | 'advanced'>('beginner');
  const [quizQuestions, setQuizQuestions] = useState<QuizQuestion[]>([]);
  const [quizLoading, setQuizLoading] = useState(false);
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [quizSubmitted, setQuizSubmitted] = useState(false);
  const [submittingQuiz, setSubmittingQuiz] = useState(false);

  useEffect(() => {
    setNotesDirty(false);
    setNotesSaveState('idle');
    setQuizQuestions([]);
    setAnswers({});
    setQuizSubmitted(false);
  }, [selectedId]);

  useEffect(() => {
    if (!notesDirty && data?.progress) {
      setNotes(data.progress.notes ?? '');
    }
  }, [data?.progress.notes, selectedId, notesDirty]);

  const analysis = data?.analysis;
  const progress = data?.progress;

  const toggleConcept = async (term: string) => {
    if (!selectedId || !progress || updatingConcept) return;
    setUpdatingConcept(true);
    const exists = progress.conceptsExplored.includes(term);
    const next = exists
      ? progress.conceptsExplored.filter((t) => t !== term)
      : [...progress.conceptsExplored, term];
    try {
      await apiClient.put(`/learning/${selectedId}`, { conceptsExplored: next });
      await refetch();
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to update concept progress.');
    } finally {
      setUpdatingConcept(false);
    }
  };

  const togglePrereq = async (item: string) => {
    if (!selectedId || !progress || updatingPrereq) return;
    setUpdatingPrereq(true);
    const exists = progress.prerequisitesChecked.includes(item);
    const next = exists
      ? progress.prerequisitesChecked.filter((p) => p !== item)
      : [...progress.prerequisitesChecked, item];
    try {
      await apiClient.put(`/learning/${selectedId}`, { prerequisitesChecked: next });
      await refetch();
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to update prerequisites.');
    } finally {
      setUpdatingPrereq(false);
    }
  };

  const handleSaveNotes = async () => {
    if (!selectedId) return;
    setSavingNotes(true);
    setNotesSaveState('saving');
    try {
      await apiClient.put(`/learning/${selectedId}`, { notes });
      setNotesDirty(false);
      await refetch();
      setNotesSaveState('saved');
      toast.success('Study notes saved.');
    } catch (err) {
      setNotesSaveState('error');
      toast.error(err instanceof Error ? err.message : 'Failed to save notes.');
    } finally {
      setSavingNotes(false);
    }
  };

  const handleGenerateQuiz = async () => {
    if (!selectedId) return;
    setQuizLoading(true);
    setAnswers({});
    setQuizSubmitted(false);
    try {
      const res = await apiClient.post<{ questions: QuizQuestion[] }>(
        `/learning/${selectedId}/quiz`,
        { level: quizLevel }
      );
      setQuizQuestions(res.data.questions);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to generate concept quiz.');
    } finally {
      setQuizLoading(false);
    }
  };

  const handleSubmitQuiz = async () => {
    if (!selectedId || quizQuestions.length === 0 || submittingQuiz) return;
    const score = quizQuestions.reduce(
      (sum, q) => sum + (answers[q.id] === q.correctIndex ? 1 : 0),
      0
    );
    setSubmittingQuiz(true);
    try {
      await apiClient.post(`/learning/${selectedId}/quiz-attempt`, {
        score,
        total: quizQuestions.length,
        topicFocus: quizLevel,
      });
      setQuizSubmitted(true);
      await refetch();
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      toast.success(`Quiz recorded: ${score}/${quizQuestions.length}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to record score. Please retry.');
    } finally {
      setSubmittingQuiz(false);
    }
  };

  const filteredTerms = (analysis?.keyTerms ?? []).filter((kt) => {
    const q = termQuery.trim().toLowerCase();
    return !q || kt.term.toLowerCase().includes(q) || kt.definition.toLowerCase().includes(q);
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Adaptive Learning Studio"
        description="Learn complex science across disciplines and languages with isolated AI tutoring sessions, adaptive difficulty levels, concept simplification, and paper mastery quizzes."
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            <Button size="sm" variant="outline" onClick={() => navigate('/understandx')}>
              <Languages className="w-3.5 h-3.5" />
              UnderstandX Translator
            </Button>
            {activeTab === 'mastery' && readyDocs.length > 0 && (
              <>
                <ExplainInLanguageButton
                  documentId={selectedId}
                  prompt="Explain the core concepts, prerequisite terms, and key intuition of this paper step by step."
                  label="Teach in my language"
                />
                <select
                  value={selectedId ?? ''}
                  onChange={(e) => setSelectedId(Number(e.target.value))}
                  className="max-w-xs px-3 py-2 text-sm rounded-lg border border-border-strong bg-surface"
                >
                  {readyDocs.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.title}
                    </option>
                  ))}
                </select>
              </>
            )}
          </div>
        }
      />

      {/* Unified Learning Hub Tabs */}
      <div className="flex items-center gap-2 border-b border-border overflow-x-auto pb-px">
        {[
          { id: 'assistant', label: 'AI Learning Assistant', icon: MessageSquare },
          { id: 'simplifier', label: 'Concept Simplifier', icon: Sparkles },
          { id: 'mastery', label: 'Paper Mastery & Quizzes', icon: GraduationCap },
        ].map(({ id, label, icon: Icon }) => {
          const selected = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id as 'assistant' | 'simplifier' | 'mastery')}
              className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
                selected
                  ? 'border-primary text-primary'
                  : 'border-transparent text-fg-secondary hover:text-fg'
              }`}
            >
              <Icon className="w-4 h-4" />
              {label}
            </button>
          );
        })}
      </div>

      {activeTab === 'assistant' && (
        <AdaptiveAssistantTab
          readyDocs={readyDocs}
          meta={meta}
          profile={profile}
          onOpenCitation={(c) => setViewerCitation(c)}
          onProfileUpdated={() => void refetchProfile()}
        />
      )}

      {activeTab === 'simplifier' && (
        <ConceptSimplifierTab
          readyDocs={readyDocs}
          meta={meta}
          profile={profile}
          onOpenCitation={(c) => setViewerCitation(c)}
        />
      )}

      {activeTab === 'mastery' &&
        (docsLoading ? (
          <SkeletonRows rows={5} />
        ) : readyDocs.length === 0 ? (
          <EmptyState
            icon={<GraduationCap className="w-5 h-5" />}
            title="No papers ready for study yet"
            description="Upload and analyze a research paper to unlock its interactive terminology dictionary, prerequisite roadmap, and concept quizzes."
            action={<Button onClick={() => navigate('/upload')}>Upload Papers</Button>}
          />
        ) : isLoading || !analysis || !progress ? (
          <SkeletonRows rows={5} />
        ) : (
        <>
          {/* Progress header */}
          <Panel className="p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="min-w-0 flex-1">
              <div className="text-xs text-fg-muted">Paper Mastery Progress</div>
              <h2 className="font-display text-lg font-semibold text-fg truncate mt-0.5">
                {analysis.title}
              </h2>
              <div className="w-full max-w-md h-2 bg-surface-muted rounded-full overflow-hidden mt-3">
                <div
                  className="h-full bg-primary transition-all duration-300"
                  style={{ width: `${progress.masteryPercent}%` }}
                />
              </div>
            </div>
            <div className="text-right shrink-0">
              <div className="font-mono tabular-nums text-3xl font-semibold text-fg">
                {progress.masteryPercent}%
              </div>
              <div className="text-xs text-fg-muted mt-0.5">
                {progress.quizAttempts.length} quiz attempt(s)
              </div>
            </div>
          </Panel>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Prerequisites & Notes */}
            <div className="lg:col-span-5 space-y-6">
              <Panel className="p-5 space-y-3">
                <h3 className="font-display text-base font-semibold text-fg">
                  Prerequisite Checklist
                </h3>
                {analysis.prerequisites.length === 0 ? (
                  <p className="text-xs text-fg-muted">No prerequisites extracted for this paper.</p>
                ) : (
                  <div className="space-y-2">
                    {analysis.prerequisites.map((p) => {
                      const checked = progress.prerequisitesChecked.includes(p);
                      return (
                        <label key={p} className="flex items-start gap-2.5 text-sm cursor-pointer">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={updatingPrereq}
                            onChange={() => togglePrereq(p)}
                            className="mt-1"
                          />
                          <span className={checked ? 'line-through text-fg-muted' : 'text-fg-secondary'}>
                            {p}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </Panel>

              <Panel className="p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h3 className="font-display text-base font-semibold text-fg">
                      Study Notes
                    </h3>
                    {notesSaveState === 'saved' && !notesDirty && (
                      <span className="text-[11px] text-success">Saved</span>
                    )}
                    {notesSaveState === 'error' && (
                      <span className="text-[11px] text-error">Save failed</span>
                    )}
                    {notesDirty && notesSaveState !== 'saving' && notesSaveState !== 'error' && (
                      <span className="text-[11px] text-fg-muted">Unsaved</span>
                    )}
                  </div>
                  <Button size="sm" variant="outline" onClick={handleSaveNotes} loading={savingNotes}>
                    <Save className="w-3.5 h-3.5" />
                    Save
                  </Button>
                </div>
                <textarea
                  rows={7}
                  value={notes}
                  onChange={(e) => {
                    setNotes(e.target.value);
                    setNotesDirty(true);
                    setNotesSaveState('idle');
                  }}
                  placeholder="Capture questions, derivations, or summaries while studying this paper…"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-border-strong bg-surface-muted resize-y"
                />
              </Panel>
            </div>

            {/* Technical Dictionary + Concept Quiz */}
            <div className="lg:col-span-7 space-y-6">
              <Panel className="p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="font-display text-base font-semibold text-fg">
                      Technical Terminology Dictionary
                    </h3>
                    <p className="text-xs text-fg-muted mt-0.5">
                      Check off terms as you understand them ({progress.conceptsExplored.length}/{analysis.keyTerms.length}).
                    </p>
                  </div>
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-fg-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={termQuery}
                      onChange={(e) => setTermQuery(e.target.value)}
                      placeholder="Filter terms…"
                      className="pl-8 pr-3 py-1.5 text-xs rounded-lg border border-border-strong bg-surface-muted w-44"
                    />
                  </div>
                </div>

                {filteredTerms.length === 0 ? (
                  <p className="text-xs text-fg-muted py-4">No matching terms.</p>
                ) : (
                  <div className="divide-y divide-border max-h-80 overflow-y-auto pr-1">
                    {filteredTerms.map((kt) => {
                      const mastered = progress.conceptsExplored.includes(kt.term);
                      return (
                        <div key={kt.term} className="py-3 flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="text-sm font-semibold text-fg">
                              {kt.term}
                            </div>
                            <p className="text-xs text-fg-secondary mt-0.5 leading-relaxed">
                              {kt.definition}
                            </p>
                            {kt.prerequisite && (
                              <p className="text-[11px] text-fg-muted mt-1">
                                Prerequisite: {kt.prerequisite}
                              </p>
                            )}
                          </div>
                          <button
                            disabled={updatingConcept}
                            onClick={() => toggleConcept(kt.term)}
                            className={`text-xs font-medium shrink-0 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50 ${
                              mastered
                                ? 'text-success'
                                : 'text-fg-muted hover:text-primary-text'
                            }`}
                          >
                            <CheckCircle2 className="w-4 h-4" />
                            {mastered ? 'Learned' : 'Mark'}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </Panel>

              <Panel className="p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="font-display text-base font-semibold text-fg">
                      Concept Check Quiz
                    </h3>
                    <p className="text-xs text-fg-muted mt-0.5">
                      Test your comprehension with questions grounded directly in this paper.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      value={quizLevel}
                      onChange={(e) =>
                        setQuizLevel(e.target.value as 'beginner' | 'intermediate' | 'advanced')
                      }
                      className="text-xs px-2.5 py-1.5 rounded-lg border border-border-strong bg-surface"
                    >
                      <option value="beginner">Beginner</option>
                      <option value="intermediate">Intermediate</option>
                      <option value="advanced">Advanced</option>
                    </select>
                    <Button size="sm" onClick={handleGenerateQuiz} loading={quizLoading}>
                      <Play className="w-3.5 h-3.5" />
                      {quizQuestions.length > 0 ? 'New Quiz' : 'Start Quiz'}
                    </Button>
                  </div>
                </div>

                {quizQuestions.length > 0 && (
                  <div className="space-y-5 pt-2">
                    {quizQuestions.map((q, qIdx) => {
                      const picked = answers[q.id];
                      const isCorrect = picked === q.correctIndex;
                      return (
                        <div
                          key={q.id}
                          className="pb-4 border-b border-border last:border-b-0 space-y-2"
                        >
                          <div className="text-sm font-medium text-fg">
                            {qIdx + 1}. {q.question}
                          </div>
                          <div className="grid grid-cols-1 gap-1.5">
                            {q.options.map((opt, optIdx) => {
                              const selected = picked === optIdx;
                              const revealRight = quizSubmitted && optIdx === q.correctIndex;
                              const revealWrong = quizSubmitted && selected && !isCorrect;
                              return (
                                <button
                                  key={optIdx}
                                  disabled={quizSubmitted}
                                  onClick={() => setAnswers((prev) => ({ ...prev, [q.id]: optIdx }))}
                                  className={`text-left text-xs px-3 py-2 rounded-lg border transition-colors cursor-pointer ${
                                    revealRight
                                      ? 'border-success bg-success-subtle text-success'
                                      : revealWrong
                                        ? 'border-error bg-error-subtle text-error'
                                        : selected
                                          ? 'border-primary bg-primary-subtle text-fg'
                                          : 'border-border-strong hover:bg-surface-hover text-fg-secondary'
                                  }`}
                                >
                                  {opt}
                                </button>
                              );
                            })}
                          </div>
                          {quizSubmitted && (
                            <p className="text-xs text-fg-secondary pt-1">
                              <strong>Explanation:</strong> {q.explanation}
                            </p>
                          )}
                        </div>
                      );
                    })}

                    {!quizSubmitted && (
                      <Button
                        onClick={handleSubmitQuiz}
                        loading={submittingQuiz}
                        disabled={Object.keys(answers).length < quizQuestions.length || submittingQuiz}
                      >
                        Submit Answers
                      </Button>
                    )}
                  </div>
                )}
              </Panel>
            </div>
          </div>
        </>
      ))}

      <PageViewerDrawer
        documentId={viewerCitation?.documentId ?? null}
        initialPage={viewerCitation?.pageNumber ?? 1}
        highlightExcerpt={viewerCitation?.excerpt}
        onClose={() => setViewerCitation(null)}
      />
    </div>
  );
}
