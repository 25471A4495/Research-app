import { useState } from 'react';
import {
  AlertTriangle,
  Bookmark,
  BookmarkCheck,
  CheckCircle2,
  ClipboardCheck,
  FileText,
  Globe,
  HelpCircle,
  Lightbulb,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { Button, Panel } from '../ui.tsx';
import type {
  LanguageOption,
  ReExplainMode,
  ScriptMode,
  TechTermMode,
  UnderstandXAssessment,
  UnderstandXMessage,
} from '../../types/understandx.ts';

interface ExplanationCardProps {
  message: UnderstandXMessage;
  languages: LanguageOption[];
  assessment?: UnderstandXAssessment;
  busyAction: string | null;
  onReExplain: (messageId: number, mode: ReExplainMode) => void;
  onTranslate: (
    messageId: number,
    targetLanguage: string,
    scriptMode: ScriptMode,
    codeSwitching: boolean,
    techTermMode: TechTermMode
  ) => void;
  onGenerateQuiz: (messageId: number) => void;
  onSubmitQuiz: (assessmentId: number, answers: Record<string, number>) => Promise<void>;
  onToggleSave: (messageId: number) => void;
  onFollowUp: (question: string) => void;
  onOpenCitation: (citation: { documentId: number; pageNumber: number; excerpt: string }) => void;
  defaultCodeSwitching: boolean;
  defaultTechTermMode: TechTermMode;
}

const ACTION_LABELS: Record<UnderstandXMessage['actionType'], string> = {
  explain: 'Initial Explanation',
  follow_up: 'Follow-Up Explanation',
  re_explain: 'Adapted Explanation',
  translate: 'Adapted Language',
};

const LEVEL_LABELS: Record<UnderstandXMessage['level'], string> = {
  beginner: 'Beginner',
  intermediate: 'Intermediate',
  advanced: 'Advanced',
  research: 'Research Level',
};

export function ExplanationCard({
  message,
  languages,
  assessment,
  busyAction,
  onReExplain,
  onTranslate,
  onGenerateQuiz,
  onSubmitQuiz,
  onToggleSave,
  onFollowUp,
  onOpenCitation,
  defaultCodeSwitching,
  defaultTechTermMode,
}: ExplanationCardProps) {
  const payload = message.payload;
  const [translateOpen, setTranslateOpen] = useState(false);
  const [targetLang, setTargetLang] = useState(
    message.language === 'en' ? 'te' : 'en'
  );
  const [targetScript, setTargetScript] = useState<ScriptMode>(message.scriptMode);
  const [targetCodeSwitch, setTargetCodeSwitch] = useState(defaultCodeSwitching);
  const [targetTechMode, setTargetTechMode] = useState<TechTermMode>(defaultTechTermMode);

  const [selectedAnswers, setSelectedAnswers] = useState<Record<string, number>>(
    assessment?.userAnswers ?? {}
  );
  const [submittingQuiz, setSubmittingQuiz] = useState(false);

  if (!payload) return null;

  const langMeta = languages.find((l) => l.code === message.language);
  const detectedMeta = message.detectedLanguage
    ? languages.find((l) => l.code === message.detectedLanguage)
    : null;
  const translateLangMeta = languages.find((l) => l.code === targetLang);
  const isThisBusy = (key: string) => busyAction === `${message.id}:${key}`;
  const isAnyBusy = Boolean(busyAction?.startsWith(`${message.id}:`));

  const handleQuizSubmit = async () => {
    if (!assessment) return;
    setSubmittingQuiz(true);
    try {
      await onSubmitQuiz(assessment.id, selectedAnswers);
    } finally {
      setSubmittingQuiz(false);
    }
  };

  return (
    <article className="space-y-4">
      {/* User Prompt Summary */}
      <div className="flex items-start justify-end">
        <div className="max-w-2xl rounded-xl bg-primary text-white px-4 py-3 text-sm leading-relaxed">
          <div className="whitespace-pre-wrap">{message.question}</div>
          {message.excerptContext && (
            <div className="mt-2 pt-2 border-t border-white/20 text-xs text-blue-100 line-clamp-3">
              Excerpt: {message.excerptContext}
            </div>
          )}
        </div>
      </div>

      {/* Main Structured Explanation Card */}
      <Panel className="p-6 lg:p-7 space-y-6">
        {/* Header & Quiet Metadata */}
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 pb-4 border-b border-border">
          <div className="min-w-0 space-y-1.5">
            <h2 className="font-display text-xl font-semibold text-fg leading-snug">
              {payload.conceptTitle}
            </h2>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted">
              <span>{langMeta ? `${langMeta.name} (${langMeta.nativeName})` : message.language}</span>
              <span>·</span>
              <span className="capitalize">{message.scriptMode}</span>
              <span>·</span>
              <span>{LEVEL_LABELS[message.level]}</span>
              <span>·</span>
              <span>{ACTION_LABELS[message.actionType]}</span>
              {detectedMeta && detectedMeta.code !== message.language && (
                <>
                  <span>·</span>
                  <span>Detected input: {detectedMeta.name}</span>
                </>
              )}
            </div>
          </div>

          <button
            onClick={() => onToggleSave(message.id)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors shrink-0 cursor-pointer ${
              message.saved
                ? 'border-primary/60 bg-primary-subtle text-primary-text'
                : 'border-border-strong text-fg-secondary hover:bg-surface-hover'
            }`}
          >
            {message.saved ? (
              <>
                <BookmarkCheck className="w-3.5 h-3.5" />
                Saved
              </>
            ) : (
              <>
                <Bookmark className="w-3.5 h-3.5" />
                Save
              </>
            )}
          </button>
        </div>

        {/* Source Distinction & Uncertainty Notices */}
        <div className="space-y-2.5">
          {payload.sourceDistinction && (
            <div className="text-xs text-fg-secondary bg-surface-muted border border-border rounded-lg px-3.5 py-2.5">
              <span className="font-medium text-fg">Source basis: </span>
              {payload.sourceDistinction}
            </div>
          )}
          {payload.uncertaintyNote && (
            <div className="flex items-start gap-2.5 p-3 rounded-lg bg-warning-subtle border border-warning-border text-xs text-warning">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <span className="font-semibold">Evidence & uncertainty note: </span>
                {payload.uncertaintyNote}
              </div>
            </div>
          )}
          {payload.qualityReport && (
            <div
              className={`flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 rounded-lg border text-[11px] ${
                payload.qualityReport.scriptConsistent && !payload.qualityReport.scriptFallbackUsed
                  ? 'border-success-border bg-success-subtle text-success'
                  : 'border-warning-border bg-warning-subtle text-warning'
              }`}
            >
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span className="font-medium">
                  {payload.qualityReport.resolvedScript === 'transliteration'
                    ? payload.qualityReport.scriptConsistent
                      ? 'Verified Romanized Script (no native script leaked)'
                      : `Script check: ${payload.qualityReport.leakedNativeCharCount} native char(s) detected`
                    : payload.qualityReport.scriptFallbackUsed
                      ? `Used Native Script (${payload.qualityReport.scriptFallbackReason})`
                      : `Script: ${payload.qualityReport.resolvedScript}`}
                </span>
                {payload.qualityReport.preservedTechTerms.length > 0 && (
                  <span className="opacity-85">
                    · Terms kept: {payload.qualityReport.preservedTechTerms.slice(0, 4).join(', ')}
                  </span>
                )}
              </div>
              <span className="font-mono uppercase tracking-wide opacity-80">
                CS:{payload.qualityReport.codeSwitchingMode} · {payload.qualityReport.explanationDepth} · {payload.qualityReport.teachingStyle}
              </span>
            </div>
          )}
        </div>

        {/* Core Definition & Simple Understanding */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="p-4 rounded-xl bg-surface-muted/70 border border-border space-y-1.5">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
              Simple Definition
            </h3>
            <p className="text-sm text-fg leading-relaxed">
              {payload.simpleDefinition}
            </p>
          </div>
          <div className="p-4 rounded-xl bg-surface-muted/70 border border-border space-y-1.5">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
              Plain Understanding
            </h3>
            <p className="text-sm text-fg-secondary leading-relaxed">
              {payload.simpleUnderstanding}
            </p>
          </div>
        </div>

        {/* Why It Matters & How It Works */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <section className="space-y-1.5">
            <h3 className="font-display text-sm font-semibold text-fg">
              Why It Matters
            </h3>
            <p className="text-sm text-fg-secondary leading-relaxed">
              {payload.whyItMatters}
            </p>
          </section>
          <section className="space-y-1.5">
            <h3 className="font-display text-sm font-semibold text-fg">
              How It Works
            </h3>
            <p className="text-sm text-fg-secondary leading-relaxed">
              {payload.howItWorks}
            </p>
          </section>
        </div>

        {/* Step-by-Step Breakdown */}
        {payload.stepByStep.length > 0 && (
          <section className="space-y-3">
            <h3 className="font-display text-sm font-semibold text-fg">
              Step-by-Step Breakdown
            </h3>
            <ol className="space-y-2.5">
              {payload.stepByStep.map((step, idx) => (
                <li
                  key={`${step.stepNumber}-${idx}`}
                  className="flex items-start gap-3 p-3.5 rounded-lg border border-border bg-surface"
                >
                  <span className="font-mono text-xs font-semibold text-primary-text mt-0.5 w-6 shrink-0 tabular-nums">
                    {String(step.stepNumber || idx + 1).padStart(2, '0')}
                  </span>
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-sm font-semibold text-fg">
                      {step.title}
                    </div>
                    <p className="text-sm text-fg-secondary leading-relaxed">
                      {step.explanation}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </section>
        )}

        {/* Analogy Card with Explicit Limitation Note */}
        {payload.analogy && (
          <section className="p-4 rounded-xl border border-border bg-primary-subtle space-y-2.5">
            <div className="flex items-center gap-2 text-sm font-semibold text-fg">
              <Lightbulb className="w-4 h-4 text-primary-text" />
              Intuitive Analogy
            </div>
            <p className="text-sm text-fg leading-relaxed">
              {payload.analogy.comparison}
            </p>
            <p className="text-xs text-fg-secondary leading-relaxed">
              <span className="font-medium text-fg">How it maps: </span>
              {payload.analogy.mapping}
            </p>
            <div className="pt-2 border-t border-border text-xs text-warning">
              <span className="font-semibold">Where this analogy breaks down: </span>
              {payload.analogy.limitationNote}
            </div>
          </section>
        )}

        {/* Real-World Examples */}
        {payload.realWorldExamples.length > 0 && (
          <section className="space-y-3">
            <h3 className="font-display text-sm font-semibold text-fg">
              Real-World Examples
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
              {payload.realWorldExamples.map((ex, idx) => (
                <div
                  key={`${ex.title}-${idx}`}
                  className="p-4 rounded-lg border border-border bg-surface-muted/60 space-y-1.5"
                >
                  <div className="text-[11px] font-medium uppercase tracking-wide text-fg-muted">
                    {ex.level}
                  </div>
                  <div className="text-sm font-semibold text-fg">
                    {ex.title}
                  </div>
                  <p className="text-xs text-fg-secondary leading-relaxed">
                    {ex.scenario}
                  </p>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Technical Explanation */}
        {payload.technicalExplanation && (
          <section className="p-4 rounded-xl border border-border bg-surface-muted/50 space-y-1.5">
            <h3 className="font-display text-sm font-semibold text-fg">
              Technical Explanation
            </h3>
            <p className="text-sm text-fg-secondary leading-relaxed whitespace-pre-wrap">
              {payload.technicalExplanation}
            </p>
          </section>
        )}

        {/* Terminology & Misconceptions */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {payload.terminology.length > 0 && (
            <section className="space-y-2.5">
              <h3 className="font-display text-sm font-semibold text-fg">
                Technical Terminology
              </h3>
              <div className="divide-y divide-border border border-border rounded-lg">
                {payload.terminology.map((t, idx) => (
                  <div key={`${t.term}-${idx}`} className="px-3.5 py-2.5 space-y-0.5">
                    <div className="text-xs font-semibold text-fg">
                      {t.term}
                      {t.englishTerm && t.englishTerm !== t.term && (
                        <span className="font-normal text-fg-muted">
                          {' '}
                          ({t.englishTerm})
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-fg-secondary leading-relaxed">
                      {t.meaning}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          )}

          {payload.misconceptions.length > 0 && (
            <section className="space-y-2.5">
              <h3 className="font-display text-sm font-semibold text-fg">
                Common Misconceptions
              </h3>
              <div className="space-y-2.5">
                {payload.misconceptions.map((m, idx) => (
                  <div
                    key={idx}
                    className="p-3.5 rounded-lg border border-border bg-surface-muted/60 space-y-1.5 text-xs"
                  >
                    <div className="text-error font-medium">
                      Misconception: {m.misconception}
                    </div>
                    <div className="text-fg-secondary leading-relaxed">
                      <span className="font-semibold text-success">
                        Correction:{' '}
                      </span>
                      {m.correction}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>

        {/* Applications, Advantages & Limitations */}
        {(payload.applications.length > 0 ||
          payload.advantages.length > 0 ||
          payload.limitations.length > 0) && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5 pt-2 border-t border-border">
            <BulletSection title="Applications" items={payload.applications} />
            <BulletSection title="Advantages" items={payload.advantages} />
            <BulletSection title="Limitations" items={payload.limitations} />
          </div>
        )}

        {/* Related Concepts (Interactive) */}
        {payload.relatedConcepts.length > 0 && (
          <section className="space-y-2.5 pt-2 border-t border-border">
            <h3 className="font-display text-sm font-semibold text-fg">
              Related Concepts to Explore
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {payload.relatedConcepts.map((rc, idx) => (
                <button
                  key={`${rc.concept}-${idx}`}
                  onClick={() => onFollowUp(`Explain "${rc.concept}" and how it relates to "${payload.conceptTitle}".`)}
                  className="text-left p-3 rounded-lg border border-border hover:border-primary hover:bg-primary-subtle transition-colors cursor-pointer"
                >
                  <div className="text-xs font-semibold text-primary-text">
                    {rc.concept} →
                  </div>
                  <p className="text-xs text-fg-secondary mt-0.5 leading-relaxed">
                    {rc.connection}
                  </p>
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Summary */}
        <section className="p-4 rounded-xl bg-surface-muted border border-border-strong space-y-1">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-primary-text">
            Key Takeaway Summary
          </h3>
          <p className="text-sm text-fg leading-relaxed">{payload.summary}</p>
        </section>

        {/* Source Citations */}
        {payload.citations && payload.citations.length > 0 && (
          <div className="space-y-2">
            <div className="text-xs font-medium text-fg-muted">
              Grounded Paper Citations (click to inspect source page)
            </div>
            <div className="flex flex-wrap gap-2">
              {payload.citations.map((cit, idx) => (
                <button
                  key={`${cit.documentId}-${cit.pageNumber}-${idx}`}
                  onClick={() =>
                    onOpenCitation({
                      documentId: cit.documentId,
                      pageNumber: cit.pageNumber,
                      excerpt: cit.excerpt,
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs border border-border-strong bg-surface text-fg-secondary hover:border-primary hover:text-primary-text cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span className="max-w-[200px] truncate">{cit.title}</span>
                  <span className="font-mono tabular-nums text-fg-muted">
                    p.{cit.pageNumber}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Interactive Action Bar */}
        <div className="pt-4 border-t border-border space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              loading={isThisBusy('more_detail')}
              disabled={isAnyBusy}
              onClick={() => onReExplain(message.id, 'more_detail')}
            >
              <Sparkles className="w-3.5 h-3.5" />
              Explain more
            </Button>
            <Button
              variant="outline"
              size="sm"
              loading={isThisBusy('simpler')}
              disabled={isAnyBusy}
              onClick={() => onReExplain(message.id, 'simpler')}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Make it simpler
            </Button>
            <Button
              variant="outline"
              size="sm"
              loading={isThisBusy('another_example')}
              disabled={isAnyBusy}
              onClick={() => onReExplain(message.id, 'another_example')}
            >
              <Lightbulb className="w-3.5 h-3.5" />
              Another example
            </Button>
            <Button
              variant="outline"
              size="sm"
              loading={isThisBusy('technical')}
              disabled={isAnyBusy}
              onClick={() => onReExplain(message.id, 'technical')}
            >
              Explain technically
            </Button>
            <Button
              variant="outline"
              size="sm"
              loading={isThisBusy('alternative')}
              disabled={isAnyBusy}
              onClick={() => onReExplain(message.id, 'alternative')}
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Alternative angle
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={isAnyBusy}
              onClick={() => setTranslateOpen((v) => !v)}
            >
              <Globe className="w-3.5 h-3.5" />
              Translate
            </Button>
            <Button
              variant="secondary"
              size="sm"
              loading={isThisBusy('quiz')}
              disabled={isAnyBusy}
              onClick={() => onGenerateQuiz(message.id)}
            >
              <ClipboardCheck className="w-3.5 h-3.5" />
              {assessment ? 'New Quiz' : 'Generate Quiz'}
            </Button>
          </div>

          {/* Inline Translate Controls */}
          {translateOpen && (
            <div className="p-3.5 rounded-lg border border-border-strong bg-surface-muted flex flex-wrap items-end gap-3">
              <label className="text-xs space-y-1">
                <span className="text-fg-secondary font-medium block">
                  Target Language
                </span>
                <select
                  value={targetLang}
                  onChange={(e) => setTargetLang(e.target.value)}
                  className="px-2.5 py-1.5 text-xs rounded-md border border-border-strong bg-surface text-fg"
                >
                  {languages
                    .filter((l) => l.code !== 'auto')
                    .map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.name} ({l.nativeName})
                      </option>
                    ))}
                </select>
              </label>

              <label className="text-xs space-y-1">
                <span className="text-fg-secondary font-medium block">
                  Script / Style
                </span>
                <select
                  value={targetScript}
                  onChange={(e) => setTargetScript(e.target.value as ScriptMode)}
                  className="px-2.5 py-1.5 text-xs rounded-md border border-border-strong bg-surface text-fg"
                >
                  <option value="native">Native Script</option>
                  {translateLangMeta?.supportsTransliteration && (
                    <option value="transliteration">Transliteration (Roman)</option>
                  )}
                  <option value="mixed">Mixed Code-Switch</option>
                </select>
              </label>

              <label className="text-xs space-y-1">
                <span className="text-fg-secondary font-medium block">
                  Technical Terms
                </span>
                <select
                  value={targetTechMode}
                  onChange={(e) => setTargetTechMode(e.target.value as TechTermMode)}
                  className="px-2.5 py-1.5 text-xs rounded-md border border-border-strong bg-surface text-fg"
                >
                  <option value="keep_english">Keep English</option>
                  <option value="bilingual">Bilingual</option>
                  <option value="translated">Translated</option>
                </select>
              </label>

              <label className="inline-flex items-center gap-1.5 text-xs text-fg-secondary py-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={targetCodeSwitch}
                  onChange={(e) => setTargetCodeSwitch(e.target.checked)}
                  className="rounded border-border-strong"
                />
                Code-switching
              </label>

              <Button
                size="sm"
                loading={isThisBusy('translate')}
                onClick={() => {
                  onTranslate(
                    message.id,
                    targetLang,
                    targetScript,
                    targetCodeSwitch,
                    targetTechMode
                  );
                  setTranslateOpen(false);
                }}
              >
                Adapt Explanation
              </Button>
            </div>
          )}

          {/* Suggested Follow-Ups */}
          {payload.suggestedFollowUps && payload.suggestedFollowUps.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-fg-muted flex items-center gap-1.5">
                <HelpCircle className="w-3.5 h-3.5" />
                Suggested follow-up questions
              </div>
              <div className="flex flex-wrap gap-2">
                {payload.suggestedFollowUps.map((q) => (
                  <button
                    key={q}
                    onClick={() => onFollowUp(q)}
                    className="text-xs text-left px-3 py-1.5 rounded-lg border border-border bg-surface-muted/60 text-primary-text hover:border-primary cursor-pointer"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Inline Interactive Comprehension Quiz */}
        {assessment && assessment.questions.length > 0 && (
          <section className="pt-5 border-t border-border space-y-4">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div>
                <h3 className="font-display text-base font-semibold text-fg">
                  Understanding Check — {assessment.conceptTitle}
                </h3>
                <p className="text-xs text-fg-muted mt-0.5">
                  Test comprehension in your selected language and receive corrective feedback.
                </p>
              </div>
              {assessment.completedAt && assessment.score !== null && (
                <div className="font-mono text-sm font-semibold text-primary-text tabular-nums">
                  Score: {assessment.score} / {assessment.total}
                </div>
              )}
            </div>

            <div className="space-y-4">
              {assessment.questions.map((q, qIdx) => {
                const fb = assessment.feedback?.find((f) => f.questionId === q.id);
                const chosen = assessment.completedAt
                  ? assessment.userAnswers[q.id]
                  : selectedAnswers[q.id];

                return (
                  <div
                    key={q.id}
                    className="p-4 rounded-xl border border-border bg-surface-muted/60 space-y-3"
                  >
                    <div className="text-sm font-medium text-fg leading-snug">
                      <span className="font-mono text-xs text-fg-muted mr-2">
                        Q{qIdx + 1}.
                      </span>
                      {q.question}
                    </div>
                    <div className="space-y-2">
                      {q.options.map((opt, optIdx) => {
                        const isSelected = chosen === optIdx;
                        const isCorrectOpt = assessment.completedAt && q.correctIndex === optIdx;
                        const isWrongSelection =
                          assessment.completedAt && isSelected && !isCorrectOpt;

                        return (
                          <label
                            key={optIdx}
                            className={`flex items-start gap-2.5 px-3 py-2 rounded-lg border text-xs cursor-pointer transition-colors ${
                              isCorrectOpt
                                ? 'border-success-border bg-success-subtle text-success'
                                : isWrongSelection
                                  ? 'border-error-border bg-error-subtle text-error'
                                  : isSelected
                                    ? 'border-primary bg-primary-subtle text-fg'
                                    : 'border-border bg-surface text-fg-secondary hover:bg-surface-hover'
                            }`}
                          >
                            <input
                              type="radio"
                              name={`quiz-${assessment.id}-${q.id}`}
                              checked={isSelected}
                              disabled={Boolean(assessment.completedAt)}
                              onChange={() =>
                                setSelectedAnswers((prev) => ({ ...prev, [q.id]: optIdx }))
                              }
                              className="mt-0.5"
                            />
                            <span className="leading-relaxed">{opt}</span>
                          </label>
                        );
                      })}
                    </div>

                    {fb && (
                      <div
                        className={`p-3 rounded-lg border text-xs space-y-1 ${
                          fb.isCorrect
                            ? 'border-success-border bg-success-subtle text-success'
                            : 'border-warning-border bg-amber-50/60 dark:bg-amber-950/20 text-warning'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 font-semibold">
                          {fb.isCorrect ? (
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          ) : (
                            <XCircle className="w-3.5 h-3.5" />
                          )}
                          {fb.isCorrect ? 'Correct understanding' : 'Needs refinement'}
                        </div>
                        <p className="leading-relaxed">{fb.teacherFeedback}</p>
                        {fb.remediationHint && (
                          <p className="text-[11px] opacity-85">{fb.remediationHint}</p>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {!assessment.completedAt && (
              <div className="flex items-center justify-end gap-2">
                <Button
                  onClick={handleQuizSubmit}
                  loading={submittingQuiz}
                  disabled={Object.keys(selectedAnswers).length < assessment.questions.length}
                >
                  Submit Answers & Get Feedback
                </Button>
              </div>
            )}
          </section>
        )}
      </Panel>
    </article>
  );
}

function BulletSection({ title, items }: { title: string; items: string[] }) {
  return (
    <div className="space-y-2">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
        {title}
      </h4>
      {items.length === 0 ? (
        <p className="text-xs text-fg-muted">—</p>
      ) : (
        <ul className="space-y-1.5 text-xs text-fg-secondary">
          {items.map((item, idx) => (
            <li key={idx} className="leading-relaxed flex items-start gap-2">
              <span className="font-mono text-fg-muted mt-0.5 tabular-nums">{idx + 1}.</span>
              <span>{item}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
