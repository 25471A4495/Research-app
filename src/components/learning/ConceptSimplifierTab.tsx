import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  BookmarkPlus,
  BookOpen,
  CheckCircle2,
  FileText,
  Languages,
  Lightbulb,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '../../services/api.ts';
import type { DocumentItem } from '../../types/research.ts';
import { Button, EmptyState, Panel, SkeletonRows } from '../ui.tsx';
import type {
  ConceptSimplificationResult,
  KnowledgeLevel,
  LearnerProfile,
  LearningCitation,
  LearningMetaResponse,
  LearningScriptMode,
} from './shared.ts';
import { LEVEL_LABELS } from './shared.ts';

interface Props {
  readyDocs: DocumentItem[];
  meta?: LearningMetaResponse;
  profile?: LearnerProfile;
  onOpenCitation: (citation: LearningCitation) => void;
}

export function ConceptSimplifierTab({ readyDocs, meta, profile, onOpenCitation }: Props) {
  const queryClient = useQueryClient();

  const { data: history, isLoading: historyLoading, refetch: refetchHistory } = useQuery({
    queryKey: ['learning-engine', 'simplifications'],
    queryFn: async () =>
      (await apiClient.get<{ simplifications: ConceptSimplificationResult[] }>('/learning-engine/simplifications')).data
        .simplifications,
  });

  const [concept, setConcept] = useState('');
  const [level, setLevel] = useState<KnowledgeLevel>(profile?.knowledgeLevel ?? 'beginner');
  const [disciplineId, setDisciplineId] = useState<string>(profile?.academicDomain ?? 'interdisciplinary');
  const [language, setLanguage] = useState<string>(profile?.preferredLanguage ?? 'en');
  const [scriptMode, setScriptMode] = useState<LearningScriptMode>(profile?.scriptMode ?? 'native');
  const [selectedDocIds, setSelectedDocIds] = useState<number[]>([]);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState<ConceptSimplificationResult | null>(null);

  const toggleDoc = (id: number) => {
    setSelectedDocIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id].slice(0, 8)));
  };

  const handleSimplify = async (overrideConcept?: string, overrideLevel?: KnowledgeLevel) => {
    const target = (overrideConcept ?? concept).trim();
    if (!target || loading) return;
    setLoading(true);
    try {
      const targetLevel = overrideLevel ?? level;
      if (overrideLevel) setLevel(overrideLevel);
      if (overrideConcept) setConcept(overrideConcept);
      const res = await apiClient.post<{ simplification: ConceptSimplificationResult }>('/learning-engine/simplify', {
        concept: target,
        knowledgeLevel: targetLevel,
        disciplineId,
        documentIds: selectedDocIds,
        language,
        scriptMode,
        persist: true,
      });
      setActive(res.data.simplification);
      await refetchHistory();
      toast.success(`Simplified "${res.data.simplification.concept}" (${LEVEL_LABELS[targetLevel]}).`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to simplify concept.');
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await apiClient.delete(`/learning-engine/simplifications/${id}`);
      if (active?.id === id) setActive(null);
      await refetchHistory();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete saved simplification.');
    }
  };

  const saveToNotes = async (item: ConceptSimplificationResult) => {
    const formatted = [
      `# ${item.concept} (${LEVEL_LABELS[item.knowledgeLevel]})`,
      '',
      `## Simple Explanation`,
      item.simpleExplanation,
      '',
      `## Step-by-Step Breakdown`,
      ...item.stepByStepBreakdown.map((s) => `${s.stepNumber}. **${s.title}**: ${s.explanation}`),
      '',
      `## Technical Definition`,
      item.technicalDefinition,
      '',
      `## Key Takeaways`,
      ...item.keyTakeaways.map((t) => `- ${t}`),
      '',
      `## Common Misconceptions`,
      ...item.commonMisconceptions.map((m) => `- Misconception: ${m.misconception}\n  Correction: ${m.correction}`),
    ].join('\n');

    try {
      await apiClient.post('/learning-engine/save-to-notes', {
        title: `Concept: ${item.concept}`,
        content: formatted,
        documentId: item.documentIds[0] ?? null,
      });
      await queryClient.invalidateQueries({ queryKey: ['workspace', 'notes'] });
      toast.success('Concept breakdown saved to Workspace Notes.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save to notes.');
    }
  };

  const displayed = active ?? (history && history.length > 0 ? history[0] : null);

  return (
    <div className="space-y-6">
      {/* Simplification Input Panel */}
      <Panel className="p-5 space-y-4">
        <div className="flex flex-col md:flex-row gap-3">
          <input
            type="text"
            value={concept}
            onChange={(e) => setConcept(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void handleSimplify();
              }
            }}
            placeholder="Enter any complex concept, equation, or term (e.g., Attention Mechanism, Gibbs Free Energy, mRNA Translation)…"
            className="flex-1 px-3.5 py-2.5 text-sm rounded-lg border border-border-strong bg-surface-muted text-fg"
          />
          <Button onClick={() => void handleSimplify()} loading={loading} disabled={!concept.trim()}>
            <Sparkles className="w-4 h-4" />
            Simplify Concept
          </Button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] uppercase tracking-wider text-fg-muted mr-1">Level:</span>
            {(['beginner', 'intermediate', 'advanced'] as KnowledgeLevel[]).map((lvl) => (
              <button
                key={lvl}
                type="button"
                onClick={() => setLevel(lvl)}
                className={`px-3 py-1 text-xs font-medium rounded-lg border cursor-pointer ${
                  level === lvl
                    ? 'border-primary bg-primary text-black font-semibold'
                    : 'border-border-strong bg-surface-muted text-fg-secondary hover:text-fg'
                }`}
              >
                {LEVEL_LABELS[lvl]}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <Languages className="w-3.5 h-3.5 text-fg-muted" />
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              className="text-xs px-2 py-1.5 rounded-lg border border-border-strong bg-surface"
            >
              {(meta?.languages ?? [{ code: 'en', name: 'English', nativeName: 'English', group: 'system' }]).map((l) => (
                <option key={l.code} value={l.code}>
                  {l.name} ({l.nativeName})
                </option>
              ))}
            </select>
            {language !== 'en' && (
              <select
                value={scriptMode}
                onChange={(e) => setScriptMode(e.target.value as LearningScriptMode)}
                className="text-xs px-2 py-1.5 rounded-lg border border-border-strong bg-surface"
              >
                <option value="native">Native script</option>
                <option value="mixed">Code-switched</option>
                <option value="transliteration">Romanized</option>
              </select>
            )}
            <select
              value={disciplineId}
              onChange={(e) => setDisciplineId(e.target.value)}
              className="text-xs px-2 py-1.5 rounded-lg border border-border-strong bg-surface max-w-[190px]"
            >
              {(meta?.disciplines ?? [{ id: 'interdisciplinary', name: 'Interdisciplinary', groupLabel: 'General', isHealthSensitive: false }]).map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {readyDocs.length > 0 && (
          <div className="pt-2 border-t border-border flex items-center gap-2 flex-wrap">
            <span className="text-[11px] text-fg-muted inline-flex items-center gap-1">
              <BookOpen className="w-3 h-3" />
              Optional paper context:
            </span>
            {readyDocs.slice(0, 8).map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => toggleDoc(d.id)}
                className={`text-[11px] px-2 py-1 rounded border max-w-[180px] truncate cursor-pointer ${
                  selectedDocIds.includes(d.id)
                    ? 'border-primary bg-primary/15 text-primary'
                    : 'border-border bg-surface-muted text-fg-secondary hover:border-border-strong'
                }`}
              >
                {d.title}
              </button>
            ))}
          </div>
        )}
      </Panel>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Saved history */}
        <Panel className="lg:col-span-3 p-4 space-y-3">
          <h3 className="font-display text-sm font-semibold text-fg">Saved Concept Guides</h3>
          {historyLoading ? (
            <SkeletonRows rows={3} />
          ) : !history || history.length === 0 ? (
            <p className="text-xs text-fg-muted">Simplified concepts are automatically saved here.</p>
          ) : (
            <div className="space-y-1.5 max-h-[540px] overflow-y-auto pr-1">
              {history.map((item) => (
                <div
                  key={item.id}
                  onClick={() => setActive(item)}
                  className={`group rounded-lg border p-2.5 cursor-pointer ${
                    displayed?.id === item.id
                      ? 'border-primary/60 bg-primary/10'
                      : 'border-border bg-surface-muted hover:border-border-strong'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-fg truncate">{item.concept}</div>
                      <div className="text-[11px] text-fg-muted mt-0.5 capitalize">
                        {item.knowledgeLevel} · {item.language.toUpperCase()}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDelete(item.id);
                      }}
                      className="opacity-0 group-hover:opacity-100 text-fg-muted hover:text-error cursor-pointer"
                      aria-label="Delete concept guide"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Panel>

        {/* All 7 structured simplification sections */}
        <div className="lg:col-span-9 space-y-4">
          {!displayed ? (
            <EmptyState
              icon={<Sparkles className="w-5 h-5" />}
              title="Break down any scientific concept"
              description="Get simple explanations, step-by-step walkthroughs, practical examples, analogies (with explicit limits), key takeaways, technical definitions, and common misconceptions."
            />
          ) : (
            <>
              <Panel className="p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <div className="text-[11px] uppercase tracking-wider text-primary font-medium">
                      {LEVEL_LABELS[displayed.knowledgeLevel]} · {displayed.language.toUpperCase()}
                    </div>
                    <h2 className="font-display text-xl font-semibold text-fg mt-0.5">
                      {displayed.concept}
                    </h2>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    {(['beginner', 'intermediate', 'advanced'] as KnowledgeLevel[])
                      .filter((l) => l !== displayed.knowledgeLevel)
                      .map((l) => (
                        <Button
                          key={l}
                          size="sm"
                          variant="outline"
                          disabled={loading}
                          onClick={() => void handleSimplify(displayed.concept, l)}
                        >
                          Switch to {LEVEL_LABELS[l]}
                        </Button>
                      ))}
                    <Button size="sm" variant="outline" onClick={() => void saveToNotes(displayed)}>
                      <BookmarkPlus className="w-3.5 h-3.5" />
                      Save to Notes
                    </Button>
                  </div>
                </div>

                {displayed.healthSafetyNotice && (
                  <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{displayed.healthSafetyNotice}</span>
                  </div>
                )}

                {/* 1. Simple Explanation */}
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-fg-muted mb-1.5">
                    1. Simple Explanation
                  </h3>
                  <p className="text-sm text-fg leading-relaxed whitespace-pre-wrap">
                    {displayed.simpleExplanation}
                  </p>
                </div>

                {/* 6. Technical Definition */}
                <div className="rounded-lg border border-border bg-surface-muted p-4">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-fg-muted mb-1">
                    Technical Definition
                  </h3>
                  <p className="text-sm text-fg-secondary leading-relaxed">
                    {displayed.technicalDefinition}
                  </p>
                </div>

                {displayed.mathematicalFormulation && (
                  <div className="rounded-lg border border-primary/30 bg-primary/5 p-4">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-primary mb-1">
                      Mathematical Formulation
                    </h3>
                    <pre className="text-xs font-mono text-fg whitespace-pre-wrap">
                      {displayed.mathematicalFormulation}
                    </pre>
                  </div>
                )}
              </Panel>

              {/* 2. Step-by-Step Breakdown */}
              <Panel className="p-5 space-y-3">
                <h3 className="font-display text-base font-semibold text-fg">
                  2. Step-by-Step Breakdown
                </h3>
                <div className="space-y-3">
                  {displayed.stepByStepBreakdown.map((step) => (
                    <div key={step.stepNumber} className="flex items-start gap-3">
                      <div className="w-6 h-6 rounded-full bg-primary/15 text-primary text-xs font-mono font-semibold flex items-center justify-center shrink-0 mt-0.5">
                        {step.stepNumber}
                      </div>
                      <div>
                        <div className="text-sm font-semibold text-fg">{step.title}</div>
                        <p className="text-xs text-fg-secondary mt-0.5 leading-relaxed">{step.explanation}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </Panel>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* 3. Practical Examples */}
                <Panel className="p-5 space-y-3">
                  <h3 className="font-display text-base font-semibold text-fg flex items-center gap-1.5">
                    <Lightbulb className="w-4 h-4 text-primary" />
                    3. Practical Examples
                  </h3>
                  <div className="space-y-3">
                    {displayed.practicalExamples.map((ex, i) => (
                      <div key={i} className="rounded-lg border border-border bg-surface-muted p-3">
                        <div className="text-xs font-semibold text-fg">{ex.title}</div>
                        <div className="text-[10px] uppercase tracking-wider text-primary mt-0.5">{ex.domain}</div>
                        <p className="text-xs text-fg-secondary mt-1 leading-relaxed">{ex.scenario}</p>
                      </div>
                    ))}
                  </div>
                </Panel>

                {/* 4. Analogies */}
                <Panel className="p-5 space-y-3">
                  <h3 className="font-display text-base font-semibold text-fg">
                    4. Analogies & Limits
                  </h3>
                  <div className="space-y-3">
                    {displayed.analogies.map((an, i) => (
                      <div key={i} className="rounded-lg border border-border bg-surface-muted p-3 space-y-1.5">
                        <div className="text-xs font-semibold text-fg">{an.analogy}</div>
                        <p className="text-xs text-fg-secondary">{an.mapping}</p>
                        <p className="text-[11px] text-amber-300/90">
                          <strong>Where it breaks down:</strong> {an.whereItBreaksDown}
                        </p>
                      </div>
                    ))}
                  </div>
                </Panel>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* 5. Key Takeaways */}
                <Panel className="p-5 space-y-2.5">
                  <h3 className="font-display text-base font-semibold text-fg flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 text-success" />
                    5. Key Takeaways
                  </h3>
                  <ul className="space-y-2">
                    {displayed.keyTakeaways.map((kt, i) => (
                      <li key={i} className="text-xs text-fg-secondary flex items-start gap-2 leading-relaxed">
                        <span className="text-primary font-bold">•</span>
                        <span>{kt}</span>
                      </li>
                    ))}
                  </ul>
                </Panel>

                {/* 7. Common Misconceptions */}
                <Panel className="p-5 space-y-2.5">
                  <h3 className="font-display text-base font-semibold text-fg flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-amber-400" />
                    7. Common Misconceptions
                  </h3>
                  <div className="space-y-2.5">
                    {displayed.commonMisconceptions.map((mc, i) => (
                      <div key={i} className="rounded-lg border border-border bg-surface-muted p-3 text-xs space-y-1">
                        <div className="text-error/90">
                          <strong>Myth:</strong> {mc.misconception}
                        </div>
                        <div className="text-success/90">
                          <strong>Reality:</strong> {mc.correction}
                        </div>
                      </div>
                    ))}
                  </div>
                </Panel>
              </div>

              {/* Prerequisites, Related Concepts, Research Limitations & Citations */}
              <Panel className="p-5 space-y-3">
                {displayed.prerequisiteTerms.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-fg-muted">Prerequisites:</span>
                    {displayed.prerequisiteTerms.map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => void handleSimplify(t)}
                        className="text-[11px] px-2 py-0.5 rounded border border-border-strong bg-surface-muted hover:border-primary text-fg-secondary cursor-pointer"
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                )}

                {displayed.relatedConcepts.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-fg-muted">Related concepts:</span>
                    {displayed.relatedConcepts.map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => void handleSimplify(t)}
                        className="text-[11px] px-2 py-0.5 rounded border border-primary/40 text-primary hover:bg-primary/10 cursor-pointer"
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                )}

                {displayed.researchLimitations.length > 0 && (
                  <div className="pt-2 border-t border-border">
                    <div className="text-xs font-semibold text-fg mb-1">Technical & Research Limitations</div>
                    <ul className="space-y-1 text-xs text-fg-secondary list-disc list-inside">
                      {displayed.researchLimitations.map((lim, i) => (
                        <li key={i}>{lim}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {displayed.citations.length > 0 && (
                  <div className="pt-2 border-t border-border flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-fg-muted">Verified sources:</span>
                    {displayed.citations.map((c, idx) => (
                      <button
                        key={`${c.documentId}-${c.pageNumber}-${idx}`}
                        type="button"
                        onClick={() => onOpenCitation(c)}
                        className="text-[11px] px-2 py-0.5 rounded border border-border-strong bg-surface-muted hover:border-primary text-fg-secondary inline-flex items-center gap-1 cursor-pointer"
                      >
                        <FileText className="w-3 h-3 text-primary" />
                        {c.title.slice(0, 26)} (p.{c.pageNumber})
                      </button>
                    ))}
                  </div>
                )}
              </Panel>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
