import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import {
  Bookmark,
  ChevronDown,
  ChevronUp,
  History,
  Languages,
  Plus,
  RotateCcw,
  Save,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '../services/api.ts';
import type { DocumentItem } from '../types/research.ts';
import type {
  CodeSwitchingMode,
  ExplanationDepth,
  ExplanationLevel,
  LanguageOption,
  ReExplainMode,
  ScriptMode,
  TeachingStyle,
  TechTermMode,
  UnderstandXAssessment,
  UnderstandXMessage,
  UnderstandXPreferences,
  UnderstandXSession,
} from '../types/understandx.ts';
import { Button, ConfirmDialog, PageHeader, Panel, SkeletonRows } from '../components/ui.tsx';
import { PageViewerDrawer } from '../components/PageViewerDrawer.tsx';
import { ExplanationCard } from '../components/understandx/ExplanationCard.tsx';
import { SearchableLanguagePicker } from '../components/understandx/SearchableLanguagePicker.tsx';
import { LanguagePreviewCard } from '../components/understandx/LanguagePreviewCard.tsx';
import { formatRelativeTime } from '../utils/format.ts';

const SECTIONS = [
  'Abstract',
  'Introduction',
  'Research Problem',
  'Objectives',
  'Methodology',
  'Algorithms',
  'Equations',
  'Results',
  'Limitations',
  'Conclusions',
];

const LEVELS: Array<{ value: ExplanationLevel; label: string; hint: string }> = [
  { value: 'beginner', label: 'Beginner', hint: 'Everyday intuition, zero jargon' },
  { value: 'intermediate', label: 'Intermediate', hint: 'Student & practitioner depth' },
  { value: 'advanced', label: 'Advanced', hint: 'Math, algorithms & trade-offs' },
  { value: 'research', label: 'Research', hint: 'Scholar & methodology rigor' },
];

export function UnderstandXPage() {
  const [searchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const threadEndRef = useRef<HTMLDivElement | null>(null);

  const urlDocId = Number(searchParams.get('doc')) || null;
  const urlSection = searchParams.get('section') || '';
  const urlQuestion = searchParams.get('q') || '';

  const { data: langData } = useQuery({
    queryKey: ['understandx-languages'],
    queryFn: async () =>
      (await apiClient.get<{ languages: LanguageOption[] }>('/understandx/languages')).data
        .languages,
  });

  const { data: prefsData } = useQuery({
    queryKey: ['understandx-preferences'],
    queryFn: async () =>
      (await apiClient.get<{ preferences: UnderstandXPreferences }>('/understandx/preferences'))
        .data.preferences,
  });

  const { data: docsData } = useQuery({
    queryKey: ['documents'],
    queryFn: async () =>
      (await apiClient.get<{ documents: DocumentItem[] }>('/documents')).data.documents,
  });

  const { data: historyData, refetch: refetchHistory } = useQuery({
    queryKey: ['understandx-history'],
    queryFn: async () =>
      (
        await apiClient.get<{
          sessions: UnderstandXSession[];
          savedMessages: UnderstandXMessage[];
          assessments: UnderstandXAssessment[];
        }>('/understandx/history')
      ).data,
  });

  const languages = langData ?? [];
  const completedDocs = (docsData ?? []).filter((d) => d.status === 'completed');

  const [language, setLanguage] = useState<string>('auto');
  const [scriptMode, setScriptMode] = useState<ScriptMode>('native');
  const [codeSwitchingMode, setCodeSwitchingMode] = useState<CodeSwitchingMode>('auto');
  const [techTermMode, setTechTermMode] = useState<TechTermMode>('keep_english');
  const [level, setLevel] = useState<ExplanationLevel>('intermediate');
  const [explanationDepth, setExplanationDepth] = useState<ExplanationDepth>('standard');
  const [teachingStyle, setTeachingStyle] = useState<TeachingStyle>('teacher');
  const [prefsApplied, setPrefsApplied] = useState(false);
  const codeSwitching = codeSwitchingMode !== 'off';

  const [question, setQuestion] = useState(urlQuestion);
  const [excerptContext, setExcerptContext] = useState('');
  const [showExcerpt, setShowExcerpt] = useState(false);
  const [selectedDocId, setSelectedDocId] = useState<number | null>(urlDocId);
  const [selectedSection, setSelectedSection] = useState<string>(urlSection);

  const [activeSession, setActiveSession] = useState<UnderstandXSession | null>(null);
  const [messages, setMessages] = useState<UnderstandXMessage[]>([]);
  const [assessments, setAssessments] = useState<UnderstandXAssessment[]>([]);
  const [followUpInput, setFollowUpInput] = useState('');

  const [generating, setGenerating] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [savingPrefs, setSavingPrefs] = useState(false);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyTab, setHistoryTab] = useState<'sessions' | 'saved'>('sessions');
  const [deleteSessionTarget, setDeleteSessionTarget] = useState<number | null>(null);
  const [clearAllOpen, setClearAllOpen] = useState(false);
  const [citationView, setCitationView] = useState<{
    documentId: number;
    pageNumber: number;
    excerpt: string;
  } | null>(null);

  useEffect(() => {
    if (prefsData && !prefsApplied) {
      setLanguage(prefsData.preferredLanguage || 'auto');
      setScriptMode(prefsData.scriptMode || 'native');
      setCodeSwitchingMode(
        prefsData.codeSwitchingMode || (prefsData.codeSwitching ? 'auto' : 'off')
      );
      setTechTermMode(prefsData.techTermMode || 'keep_english');
      setLevel(prefsData.defaultLevel || 'intermediate');
      setExplanationDepth(prefsData.explanationDepth || 'standard');
      setTeachingStyle(prefsData.teachingStyle || 'teacher');
      setPrefsApplied(true);
    }
  }, [prefsData, prefsApplied]);

  useEffect(() => {
    if (urlDocId) setSelectedDocId(urlDocId);
    if (urlSection) {
      setSelectedSection(urlSection);
      if (!question) {
        setQuestion(`Explain the "${urlSection}" section clearly with step-by-step reasoning and practical examples.`);
      }
    }
  }, [urlDocId, urlSection]);

  const activeLangMeta = useMemo(
    () => languages.find((l) => l.code === language),
    [languages, language]
  );

  const assessmentByMessageId = useMemo(() => {
    const map = new Map<number, UnderstandXAssessment>();
    for (const a of assessments) {
      if (a.messageId) map.set(a.messageId, a);
    }
    return map;
  }, [assessments]);

  const assistantMessages = messages.filter((m) => m.role === 'assistant' && m.payload);

  const isTemporaryOverride = Boolean(
    prefsData &&
      (language !== (prefsData.preferredLanguage || 'auto') ||
        scriptMode !== (prefsData.scriptMode || 'native') ||
        codeSwitchingMode !==
          (prefsData.codeSwitchingMode || (prefsData.codeSwitching ? 'auto' : 'off')) ||
        techTermMode !== (prefsData.techTermMode || 'keep_english') ||
        level !== (prefsData.defaultLevel || 'intermediate') ||
        explanationDepth !== (prefsData.explanationDepth || 'standard') ||
        teachingStyle !== (prefsData.teachingStyle || 'teacher'))
  );

  const handleRestoreDefaults = () => {
    if (!prefsData) return;
    setLanguage(prefsData.preferredLanguage || 'auto');
    setScriptMode(prefsData.scriptMode || 'native');
    setCodeSwitchingMode(
      prefsData.codeSwitchingMode || (prefsData.codeSwitching ? 'auto' : 'off')
    );
    setTechTermMode(prefsData.techTermMode || 'keep_english');
    setLevel(prefsData.defaultLevel || 'intermediate');
    setExplanationDepth(prefsData.explanationDepth || 'standard');
    setTeachingStyle(prefsData.teachingStyle || 'teacher');
    toast.success('Restored your saved default preferences.');
  };

  const handleResetPreferences = async () => {
    setSavingPrefs(true);
    try {
      const { data } = await apiClient.post<{ preferences: UnderstandXPreferences }>(
        '/understandx/preferences/reset'
      );
      const p = data.preferences;
      setLanguage(p.preferredLanguage || 'en');
      setScriptMode(p.scriptMode || 'native');
      setCodeSwitchingMode(p.codeSwitchingMode || 'auto');
      setTechTermMode(p.techTermMode || 'keep_english');
      setLevel(p.defaultLevel || 'intermediate');
      setExplanationDepth(p.explanationDepth || 'standard');
      setTeachingStyle(p.teachingStyle || 'teacher');
      await queryClient.invalidateQueries({ queryKey: ['understandx-preferences'] });
      toast.success('Preferences reset to factory defaults.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to reset preferences.');
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleSavePreferences = async () => {
    setSavingPrefs(true);
    try {
      await apiClient.put('/understandx/preferences', {
        preferredLanguage: language,
        scriptMode,
        codeSwitching: codeSwitchingMode !== 'off',
        codeSwitchingMode,
        techTermMode,
        defaultLevel: level,
        explanationDepth,
        teachingStyle,
      });
      await queryClient.invalidateQueries({ queryKey: ['understandx-preferences'] });
      toast.success('Universal language and teaching defaults saved.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to save preferences.');
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleLoadSession = async (sessionId: number) => {
    try {
      const { data } = await apiClient.get<{
        session: UnderstandXSession;
        messages: UnderstandXMessage[];
        assessments: UnderstandXAssessment[];
      }>(`/understandx/sessions/${sessionId}`);
      setActiveSession(data.session);
      setMessages(data.messages);
      setAssessments(data.assessments);
      setSelectedDocId(data.session.documentId);
      setSelectedSection(data.session.sectionLabel ?? '');
      setHistoryOpen(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load learning session.');
    }
  };

  const handleNewSession = () => {
    setActiveSession(null);
    setMessages([]);
    setAssessments([]);
    setQuestion('');
    setExcerptContext('');
    setFollowUpInput('');
  };

  const handleExplain = async (customQuestion?: string) => {
    const q = (customQuestion ?? question).trim();
    if (q.length < 2) {
      toast.error('Enter a concept, term, equation, or research question.');
      return;
    }

    setGenerating(true);
    try {
      const { data } = await apiClient.post<{
        session: UnderstandXSession;
        userMessage: UnderstandXMessage;
        assistantMessage: UnderstandXMessage;
      }>('/understandx/explain', {
        question: q,
        excerptContext: excerptContext.trim() || null,
        documentId: selectedDocId,
        sectionLabel: selectedSection || null,
        language,
        scriptMode,
        codeSwitching,
        codeSwitchingMode,
        techTermMode,
        level,
        explanationDepth,
        teachingStyle,
        sessionId: activeSession?.id ?? null,
      });

      setActiveSession(data.session);
      setMessages((prev) => [...prev, data.userMessage, data.assistantMessage]);
      if (!customQuestion) {
        setQuestion('');
        setExcerptContext('');
        setShowExcerpt(false);
      }
      await refetchHistory();
      setTimeout(() => threadEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 100);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to generate explanation.');
    } finally {
      setGenerating(false);
    }
  };

  const handleFollowUp = async (customText?: string) => {
    const q = (customText ?? followUpInput).trim();
    if (!q || !activeSession) {
      if (q) await handleExplain(q);
      return;
    }

    setGenerating(true);
    if (!customText) setFollowUpInput('');
    try {
      const { data } = await apiClient.post<{
        session: UnderstandXSession;
        userMessage: UnderstandXMessage;
        assistantMessage: UnderstandXMessage;
      }>('/understandx/follow-up', {
        sessionId: activeSession.id,
        question: q,
        language,
        scriptMode,
        codeSwitching,
        codeSwitchingMode,
        techTermMode,
        level,
        explanationDepth,
        teachingStyle,
      });

      setActiveSession(data.session);
      setMessages((prev) => [...prev, data.userMessage, data.assistantMessage]);
      await refetchHistory();
      setTimeout(() => threadEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 100);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to generate follow-up.');
      if (!customText) setFollowUpInput(q);
    } finally {
      setGenerating(false);
    }
  };

  const handleReExplain = async (messageId: number, mode: ReExplainMode) => {
    setBusyAction(`${messageId}:${mode}`);
    try {
      const { data } = await apiClient.post<{ assistantMessage: UnderstandXMessage }>(
        '/understandx/re-explain',
        {
          messageId,
          mode,
          language,
          scriptMode,
          codeSwitching,
          codeSwitchingMode,
          techTermMode,
          explanationDepth,
          teachingStyle,
        }
      );
      setMessages((prev) => [...prev, data.assistantMessage]);
      await refetchHistory();
      setTimeout(() => threadEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 100);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to adapt explanation.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleTranslate = async (
    messageId: number,
    targetLanguage: string,
    targetScript: ScriptMode,
    targetCodeSwitch: boolean,
    targetTechMode: TechTermMode
  ) => {
    setBusyAction(`${messageId}:translate`);
    try {
      const { data } = await apiClient.post<{ assistantMessage: UnderstandXMessage }>(
        '/understandx/translate',
        {
          messageId,
          targetLanguage,
          scriptMode: targetScript,
          codeSwitching: targetCodeSwitch,
          techTermMode: targetTechMode,
        }
      );
      setMessages((prev) => [...prev, data.assistantMessage]);
      await refetchHistory();
      toast.success('Explanation adapted into the selected language.');
      setTimeout(() => threadEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 100);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Translation failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleGenerateQuiz = async (messageId: number) => {
    setBusyAction(`${messageId}:quiz`);
    try {
      const { data } = await apiClient.post<{ assessment: UnderstandXAssessment }>(
        '/understandx/generate-quiz',
        { messageId, codeSwitching, techTermMode }
      );
      setAssessments((prev) => [
        ...prev.filter((a) => a.messageId !== messageId),
        data.assessment,
      ]);
      toast.success('Understanding check ready.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to generate quiz.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSubmitQuiz = async (assessmentId: number, answers: Record<string, number>) => {
    try {
      const { data } = await apiClient.post<{ assessment: UnderstandXAssessment }>(
        '/understandx/evaluate-answer',
        { assessmentId, userAnswers: answers }
      );
      setAssessments((prev) =>
        prev.map((a) => (a.id === assessmentId ? data.assessment : a))
      );
      await refetchHistory();
      toast.success(`Quiz graded: ${data.assessment.score}/${data.assessment.total}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to grade quiz.');
    }
  };

  const handleToggleSave = async (messageId: number) => {
    try {
      const { data } = await apiClient.patch<{ message: UnderstandXMessage }>(
        `/understandx/messages/${messageId}/save`
      );
      setMessages((prev) => prev.map((m) => (m.id === messageId ? data.message : m)));
      await refetchHistory();
      await queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      toast.success(data.message.saved ? 'Saved to learning bookmarks & insights.' : 'Removed bookmark.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update bookmark.');
    }
  };

  const handleDeleteSession = async () => {
    if (!deleteSessionTarget) return;
    try {
      await apiClient.delete(`/understandx/sessions/${deleteSessionTarget}`);
      if (activeSession?.id === deleteSessionTarget) handleNewSession();
      await refetchHistory();
      toast.success('Session deleted.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete session.');
    } finally {
      setDeleteSessionTarget(null);
    }
  };

  const handleClearAllHistory = async () => {
    try {
      await apiClient.delete('/understandx/history');
      handleNewSession();
      await refetchHistory();
      setClearAllOpen(false);
      toast.success('All UnderstandX learning history cleared.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to clear history.');
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="UnderstandX AI"
        description="Understand Anything. In Your Language. At Your Level. Multilingual conceptual teaching with natural code-switching, paper grounding, and comprehension checks."
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            <Button variant="outline" size="sm" onClick={() => setHistoryOpen(true)}>
              <History className="w-4 h-4" />
              History ({historyData?.sessions.length ?? 0})
            </Button>
            <Button variant="outline" size="sm" onClick={handleNewSession}>
              <Plus className="w-4 h-4" />
              New Concept
            </Button>
          </div>
        }
      />

      {/* Universal Language, Script, Code-Switching & Adaptive Teaching Bar */}
      <Panel className="p-4 lg:p-5 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 items-end">
          <SearchableLanguagePicker
            label="Explanation Language"
            languages={languages}
            value={language}
            onChange={(next) => {
              setLanguage(next);
              const meta = languages.find((l) => l.code === next);
              if (meta && !meta.supportsRomanization && scriptMode === 'transliteration') {
                toast.info(
                  `Romanized mode is unavailable for ${meta.name}; switched to Native Script.`
                );
                setScriptMode('native');
              }
            }}
          />

          <div className="text-xs space-y-1">
            <span className="font-medium text-fg-secondary block">
              Output Script
            </span>
            <div className="grid grid-cols-3 gap-1 p-0.5 rounded-lg border border-border-strong bg-surface-muted">
              {(
                [
                  { value: 'native', label: 'Native' },
                  {
                    value: 'transliteration',
                    label: activeLangMeta?.romanizationLabel
                      ? activeLangMeta.romanizationLabel.split(' ')[0]
                      : 'Roman',
                  },
                  { value: 'mixed', label: 'Mixed' },
                ] as const
              ).map((opt) => {
                const disabled =
                  opt.value === 'transliteration' &&
                  Boolean(
                    activeLangMeta &&
                      activeLangMeta.code !== 'auto' &&
                      activeLangMeta.code !== 'en' &&
                      !activeLangMeta.supportsRomanization
                  );
                return (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={disabled}
                    onClick={() => setScriptMode(opt.value)}
                    title={
                      disabled
                        ? `Romanized script is not reliably available for ${activeLangMeta?.name}`
                        : opt.label
                    }
                    className={`px-2 py-1.5 text-[11px] font-medium rounded-md transition-colors truncate cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                      scriptMode === opt.value
                        ? 'bg-surface-elevated text-primary-text shadow-xs'
                        : 'text-fg-secondary hover:text-fg'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="text-xs space-y-1">
            <span className="font-medium text-fg-secondary block">
              Code-Switching
            </span>
            <div className="grid grid-cols-3 gap-1 p-0.5 rounded-lg border border-border-strong bg-surface-muted">
              {(['off', 'on', 'auto'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setCodeSwitchingMode(m)}
                  className={`px-2 py-1.5 text-[11px] font-medium uppercase rounded-md transition-colors cursor-pointer ${
                    codeSwitchingMode === m
                      ? 'bg-surface-elevated text-primary-text shadow-xs'
                      : 'text-fg-secondary hover:text-fg'
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>

          <label className="text-xs space-y-1">
            <span className="font-medium text-fg-secondary block">
              Technical Terminology
            </span>
            <select
              value={techTermMode}
              onChange={(e) => setTechTermMode(e.target.value as TechTermMode)}
              className="w-full px-3 py-2 text-xs rounded-lg border border-border-strong bg-surface-muted text-fg"
            >
              <option value="keep_english">Keep technical terms in English</option>
              <option value="bilingual">Bilingual (English + meaning)</option>
              <option value="translated">Translate where established</option>
            </select>
          </label>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5 items-center pt-3 border-t border-border">
          <div className="lg:col-span-5 inline-flex items-center gap-1 p-1 bg-surface-muted border border-border rounded-lg overflow-x-auto">
            {LEVELS.map((lvl) => (
              <button
                key={lvl.value}
                type="button"
                onClick={() => setLevel(lvl.value)}
                title={lvl.hint}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  level === lvl.value
                    ? 'bg-surface text-primary-text shadow-xs'
                    : 'text-fg-secondary hover:text-fg'
                }`}
              >
                {lvl.label}
              </button>
            ))}
          </div>

          <div className="lg:col-span-4 grid grid-cols-2 gap-2">
            <select
              value={explanationDepth}
              onChange={(e) => setExplanationDepth(e.target.value as ExplanationDepth)}
              aria-label="Explanation depth"
              className="px-2.5 py-1.5 text-xs rounded-lg border border-border-strong bg-surface-muted text-fg"
            >
              <option value="concise">Depth: Concise</option>
              <option value="standard">Depth: Standard</option>
              <option value="deep">Depth: Deep Dive</option>
            </select>
            <select
              value={teachingStyle}
              onChange={(e) => setTeachingStyle(e.target.value as TeachingStyle)}
              aria-label="Teaching style"
              className="px-2.5 py-1.5 text-xs rounded-lg border border-border-strong bg-surface-muted text-fg"
            >
              <option value="teacher">Style: Teacher</option>
              <option value="socratic">Style: Socratic</option>
              <option value="practical">Style: Practical</option>
              <option value="academic">Style: Academic</option>
            </select>
          </div>

          <div className="lg:col-span-3 flex flex-wrap items-center justify-end gap-2">
            {isTemporaryOverride && (
              <Button variant="ghost" size="sm" onClick={handleRestoreDefaults}>
                <RotateCcw className="w-3.5 h-3.5" />
                Restore
              </Button>
            )}
            <Button variant="ghost" size="sm" loading={savingPrefs} onClick={handleResetPreferences}>
              Reset
            </Button>
            <Button variant="outline" size="sm" loading={savingPrefs} onClick={handleSavePreferences}>
              <Save className="w-3.5 h-3.5" />
              Save Defaults
            </Button>
          </div>
        </div>

        <LanguagePreviewCard
          languageMeta={activeLangMeta}
          scriptMode={scriptMode}
          codeSwitchingMode={codeSwitchingMode}
          techTermMode={techTermMode}
          explanationDepth={explanationDepth}
          teachingStyle={teachingStyle}
          isTemporaryOverride={isTemporaryOverride}
        />
      </Panel>

      {/* Main Composer (shown at top when starting a new session) */}
      {assistantMessages.length === 0 && (
        <Panel className="p-5 lg:p-6 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            <label className="text-xs space-y-1">
              <span className="font-medium text-fg-secondary block">
                Ground in Uploaded Paper (Optional)
              </span>
              <select
                value={selectedDocId ?? ''}
                onChange={(e) => setSelectedDocId(e.target.value ? Number(e.target.value) : null)}
                className="w-full px-3 py-2 text-xs rounded-lg border border-border-strong bg-surface-muted text-fg"
              >
                <option value="">General Concept (no specific paper)</option>
                {completedDocs.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                  </option>
                ))}
              </select>
            </label>

            <label className="text-xs space-y-1">
              <span className="font-medium text-fg-secondary block">
                Paper Section Focus (Optional)
              </span>
              <select
                value={selectedSection}
                onChange={(e) => setSelectedSection(e.target.value)}
                disabled={!selectedDocId}
                className="w-full px-3 py-2 text-xs rounded-lg border border-border-strong bg-surface-muted text-fg disabled:opacity-50"
              >
                <option value="">Whole paper context</option>
                {SECTIONS.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <textarea
            rows={3}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                handleExplain();
              }
            }}
            placeholder="Ask in any language — e.g. 'Explain Attention Mechanism in Telugu with English terms', 'Backpropagation ante enti?', or 'Why does dropout reduce overfitting?'"
            className="w-full resize-y px-4 py-3 text-sm rounded-lg border border-border-strong bg-surface-muted text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          />

          <div className="space-y-2.5">
            <button
              type="button"
              onClick={() => setShowExcerpt((v) => !v)}
              className="text-xs font-medium text-fg-secondary hover:text-fg inline-flex items-center gap-1 cursor-pointer"
            >
              {showExcerpt ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              Paste a paragraph, equation, or term to unpack (optional)
            </button>
            {showExcerpt && (
              <textarea
                rows={3}
                value={excerptContext}
                onChange={(e) => setExcerptContext(e.target.value)}
                placeholder="Paste a dense paragraph, mathematical equation, algorithm description, or excerpt from any paper…"
                className="w-full resize-y px-3.5 py-2.5 text-xs font-mono rounded-lg border border-border-strong bg-surface-muted text-fg"
              />
            )}
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="flex flex-wrap gap-2">
              {[
                'Explain Neural Networks simply',
                'Backpropagation ante enti? (Telugu)',
                'Self-Attention vs RNN trade-offs',
                'Gradient Descent intuition',
              ].map((sample) => (
                <button
                  key={sample}
                  type="button"
                  onClick={() => {
                    setQuestion(sample);
                    handleExplain(sample);
                  }}
                  className="text-xs px-2.5 py-1 rounded-md border border-border text-fg-secondary hover:text-primary-text hover:border-primary cursor-pointer"
                >
                  {sample}
                </button>
              ))}
            </div>

            <Button onClick={() => handleExplain()} loading={generating} disabled={!question.trim()}>
              <Languages className="w-4 h-4" />
              Explain Concept
            </Button>
          </div>
        </Panel>
      )}

      {/* Active Learning Session Thread */}
      {generating && assistantMessages.length === 0 && (
        <Panel className="p-8 space-y-3">
          <SkeletonRows rows={6} />
          <p className="text-xs text-fg-muted text-center">
            Structuring concept explanation, analogies, misconceptions, and examples in your selected language…
          </p>
        </Panel>
      )}

      {assistantMessages.length > 0 && (
        <div className="space-y-8">
          {assistantMessages.map((msg) => (
            <ExplanationCard
              key={msg.id}
              message={msg}
              languages={languages}
              assessment={assessmentByMessageId.get(msg.id)}
              busyAction={busyAction}
              onReExplain={handleReExplain}
              onTranslate={handleTranslate}
              onGenerateQuiz={handleGenerateQuiz}
              onSubmitQuiz={handleSubmitQuiz}
              onToggleSave={handleToggleSave}
              onFollowUp={(q) => handleFollowUp(q)}
              onOpenCitation={setCitationView}
              defaultCodeSwitching={codeSwitching}
              defaultTechTermMode={techTermMode}
            />
          ))}

          {generating && (
            <Panel className="p-6">
              <SkeletonRows rows={4} />
              <p className="text-xs text-fg-muted mt-3 text-center">
                Preparing your next explanation…
              </p>
            </Panel>
          )}

          {/* Continue Learning Bar */}
          <Panel className="p-4 sticky bottom-4 shadow-lg">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleFollowUp();
              }}
              className="flex flex-col sm:flex-row sm:items-end gap-2.5"
            >
              <textarea
                rows={2}
                value={followUpInput}
                onChange={(e) => setFollowUpInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleFollowUp();
                  }
                }}
                placeholder="Ask a follow-up question in any language (switch language or level above anytime)…"
                className="flex-1 resize-none px-3.5 py-2 text-sm rounded-lg border border-border-strong bg-surface-muted text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
              />
              <Button type="submit" loading={generating} disabled={!followUpInput.trim()}>
                <Send className="w-4 h-4" />
                Ask Follow-Up
              </Button>
            </form>
          </Panel>

          <div ref={threadEndRef} />
        </div>
      )}

      {/* History Drawer */}
      {historyOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-[1px]"
          onClick={() => setHistoryOpen(false)}
        >
          <aside
            className="w-full max-w-md h-full bg-surface border-l border-border flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-border flex items-center justify-between">
              <h2 className="font-display text-base font-semibold text-fg">
                Learning History
              </h2>
              <button
                onClick={() => setHistoryOpen(false)}
                aria-label="Close history panel"
                className="p-1.5 rounded-md text-fg-muted hover:bg-surface-hover cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-5 pt-3 pb-2 border-b border-border flex items-center justify-between gap-2">
              <div className="inline-flex gap-1 p-0.5 bg-surface-muted rounded-lg">
                <button
                  onClick={() => setHistoryTab('sessions')}
                  className={`px-3 py-1 text-xs font-medium rounded-md cursor-pointer ${
                    historyTab === 'sessions'
                      ? 'bg-surface text-fg shadow-xs'
                      : 'text-fg-secondary'
                  }`}
                >
                  Sessions ({historyData?.sessions.length ?? 0})
                </button>
                <button
                  onClick={() => setHistoryTab('saved')}
                  className={`px-3 py-1 text-xs font-medium rounded-md cursor-pointer ${
                    historyTab === 'saved'
                      ? 'bg-surface text-fg shadow-xs'
                      : 'text-fg-secondary'
                  }`}
                >
                  Saved ({historyData?.savedMessages.length ?? 0})
                </button>
              </div>
              {(historyData?.sessions.length ?? 0) > 0 && (
                <button
                  onClick={() => setClearAllOpen(true)}
                  className="text-xs text-error hover:underline cursor-pointer"
                >
                  Clear All
                </button>
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-2">
              {historyTab === 'sessions' ? (
                (historyData?.sessions.length ?? 0) === 0 ? (
                  <p className="text-xs text-fg-muted text-center py-8">
                    No learning sessions saved yet.
                  </p>
                ) : (
                  historyData!.sessions.map((s) => (
                    <div
                      key={s.id}
                      onClick={() => handleLoadSession(s.id)}
                      className={`group flex items-start justify-between gap-2 p-3 rounded-lg border cursor-pointer transition-colors ${
                        activeSession?.id === s.id
                          ? 'border-primary/60 bg-primary-subtle'
                          : 'border-border hover:bg-surface-hover'
                      }`}
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="text-xs font-semibold text-fg line-clamp-1">
                          {s.title}
                        </div>
                        <div className="text-[11px] text-fg-muted">
                          {s.language.toUpperCase()} · {s.level} · {formatRelativeTime(s.updatedAt)}
                        </div>
                      </div>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setDeleteSessionTarget(s.id);
                        }}
                        aria-label="Delete session"
                        className="p-1 text-fg-muted hover:text-error opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))
                )
              ) : (historyData?.savedMessages.length ?? 0) === 0 ? (
                <p className="text-xs text-fg-muted text-center py-8">
                  Bookmark any explanation to revisit it here.
                </p>
              ) : (
                historyData!.savedMessages.map((m) => (
                  <button
                    key={m.id}
                    onClick={() => handleLoadSession(m.sessionId)}
                    className="w-full text-left p-3 rounded-lg border border-border hover:bg-surface-hover space-y-1 cursor-pointer"
                  >
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-fg">
                      <Bookmark className="w-3 h-3 text-primary-text shrink-0" />
                      <span className="truncate">{m.payload?.conceptTitle ?? m.question}</span>
                    </div>
                    <p className="text-[11px] text-fg-muted line-clamp-2">
                      {m.payload?.simpleDefinition}
                    </p>
                  </button>
                ))
              )}
            </div>
          </aside>
        </div>
      )}

      <PageViewerDrawer
        documentId={citationView?.documentId ?? null}
        initialPage={citationView?.pageNumber ?? 1}
        highlightExcerpt={citationView?.excerpt}
        onClose={() => setCitationView(null)}
      />

      <ConfirmDialog
        open={Boolean(deleteSessionTarget)}
        onClose={() => setDeleteSessionTarget(null)}
        onConfirm={handleDeleteSession}
        title="Delete Learning Session"
        message="This permanently removes this explanation thread from your learning history."
        confirmLabel="Delete"
        danger
      />

      <ConfirmDialog
        open={clearAllOpen}
        onClose={() => setClearAllOpen(false)}
        onConfirm={handleClearAllHistory}
        title="Clear All Learning History"
        message="This permanently removes all UnderstandX sessions, messages, and comprehension quizzes from your account."
        confirmLabel="Clear All"
        danger
      />
    </div>
  );
}
