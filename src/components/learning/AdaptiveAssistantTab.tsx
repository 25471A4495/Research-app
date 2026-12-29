import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  BookmarkPlus,
  BookOpen,
  Compass,
  FileText,
  Languages,
  Lightbulb,
  MessageSquarePlus,
  Plus,
  Send,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '../../services/api.ts';
import type { DocumentItem } from '../../types/research.ts';
import { Button, EmptyState, Panel, SkeletonRows } from '../ui.tsx';
import type {
  KnowledgeLevel,
  LearnerProfile,
  LearningCitation,
  LearningIntent,
  LearningMetaResponse,
  LearningScriptMode,
  LearningSession,
} from './shared.ts';
import { LEVEL_LABELS } from './shared.ts';

interface Props {
  readyDocs: DocumentItem[];
  meta?: LearningMetaResponse;
  profile?: LearnerProfile;
  onOpenCitation: (citation: LearningCitation) => void;
  onProfileUpdated: () => void;
}

export function AdaptiveAssistantTab({
  readyDocs,
  meta,
  profile,
  onOpenCitation,
  onProfileUpdated,
}: Props) {
  const queryClient = useQueryClient();

  const { data: sessionsData, isLoading: sessionsLoading, refetch: refetchSessions } = useQuery({
    queryKey: ['learning-engine', 'sessions'],
    queryFn: async () =>
      (await apiClient.get<{ sessions: LearningSession[] }>('/learning-engine/sessions')).data.sessions,
  });

  const sessions = sessionsData ?? [];
  const [activeId, setActiveId] = useState<string | null>(null);
  const [question, setQuestion] = useState('');
  const [intent, setIntent] = useState<LearningIntent>('explain');
  const [sending, setSending] = useState(false);
  const [creating, setCreating] = useState(false);

  // Local decoupled controls (level never auto-inferred from discipline)
  const [level, setLevel] = useState<KnowledgeLevel>(profile?.knowledgeLevel ?? 'beginner');
  const [disciplineId, setDisciplineId] = useState<string>(profile?.academicDomain ?? 'interdisciplinary');
  const [language, setLanguage] = useState<string>(profile?.preferredLanguage ?? 'en');
  const [scriptMode, setScriptMode] = useState<LearningScriptMode>(profile?.scriptMode ?? 'native');
  const [selectedDocIds, setSelectedDocIds] = useState<number[]>([]);

  useEffect(() => {
    if (profile && !activeId) {
      setLevel(profile.knowledgeLevel);
      setDisciplineId(profile.academicDomain);
      setLanguage(profile.preferredLanguage);
      setScriptMode(profile.scriptMode);
    }
  }, [profile, activeId]);

  useEffect(() => {
    if (!activeId && sessions.length > 0) {
      setActiveId(sessions[0].id);
    }
  }, [sessions.length, activeId]);

  const activeSession = sessions.find((s) => s.id === activeId) ?? null;

  useEffect(() => {
    if (activeSession) {
      setLevel(activeSession.knowledgeLevel);
      setDisciplineId(activeSession.disciplineId);
      setLanguage(activeSession.language);
      setScriptMode(activeSession.scriptMode);
      setSelectedDocIds(activeSession.documentIds);
    }
  }, [activeSession?.id]);

  const handleNewSession = async () => {
    setCreating(true);
    try {
      const res = await apiClient.post<{ session: LearningSession }>('/learning-engine/sessions', {
        title: 'New Learning Session',
        knowledgeLevel: level,
        disciplineId,
        documentIds: selectedDocIds,
        language,
        scriptMode,
      });
      await refetchSessions();
      setActiveId(res.data.session.id);
      toast.success('Started a new isolated learning session.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to start learning session.');
    } finally {
      setCreating(false);
    }
  };

  const handleDeleteSession = async (id: string) => {
    try {
      await apiClient.delete(`/learning-engine/sessions/${id}`);
      if (activeId === id) setActiveId(null);
      await refetchSessions();
      toast.success('Session removed.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete session.');
    }
  };

  const handleLevelChange = async (nextLevel: KnowledgeLevel) => {
    setLevel(nextLevel);
    // Persist user's explicit choice independently of discipline
    try {
      await apiClient.put('/learning-engine/preferences', { knowledgeLevel: nextLevel });
      onProfileUpdated();
      if (activeSession) {
        await apiClient.patch(`/learning-engine/sessions/${activeSession.id}/level`, {
          knowledgeLevel: nextLevel,
        });
        await refetchSessions();
      }
      toast.success(`Switched explanation level to ${LEVEL_LABELS[nextLevel]}.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update explanation level.');
    }
  };

  const handleSettingUpdate = async (patch: {
    language?: string;
    scriptMode?: LearningScriptMode;
    disciplineId?: string;
    documentIds?: number[];
  }) => {
    if (patch.language) setLanguage(patch.language);
    if (patch.scriptMode) setScriptMode(patch.scriptMode);
    if (patch.disciplineId) setDisciplineId(patch.disciplineId);
    if (patch.documentIds) setSelectedDocIds(patch.documentIds);

    if (activeSession) {
      try {
        await apiClient.patch(`/learning-engine/sessions/${activeSession.id}/level`, patch);
        await refetchSessions();
      } catch {
        // non-fatal local override still sent with next ask
      }
    }
    if (patch.language || patch.scriptMode || patch.disciplineId) {
      await apiClient
        .put('/learning-engine/preferences', {
          preferredLanguage: patch.language,
          scriptMode: patch.scriptMode,
          academicDomain: patch.disciplineId,
        })
        .catch(() => {});
      onProfileUpdated();
    }
  };

  const toggleDoc = (docId: number) => {
    const next = selectedDocIds.includes(docId)
      ? selectedDocIds.filter((d) => d !== docId)
      : [...selectedDocIds, docId].slice(0, 8);
    void handleSettingUpdate({ documentIds: next });
  };

  const sendQuestion = async (overrideQ?: string, overrideIntent?: LearningIntent) => {
    const text = (overrideQ ?? question).trim();
    if (!text || sending) return;
    setSending(true);
    try {
      let targetSessionId = activeSession?.id;
      if (!targetSessionId) {
        const created = await apiClient.post<{ session: LearningSession }>('/learning-engine/sessions', {
          title: text.slice(0, 68),
          topic: text.slice(0, 120),
          knowledgeLevel: level,
          disciplineId,
          documentIds: selectedDocIds,
          language,
          scriptMode,
        });
        targetSessionId = created.data.session.id;
        setActiveId(targetSessionId);
      }

      await apiClient.post(`/learning-engine/sessions/${targetSessionId}/ask`, {
        question: text,
        intent: overrideIntent ?? intent,
        overrideLevel: level,
        overrideLanguage: language,
        overrideScriptMode: scriptMode,
        overrideDisciplineId: disciplineId,
        overrideDocumentIds: selectedDocIds,
      });

      setQuestion('');
      await refetchSessions();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to generate learning response.');
    } finally {
      setSending(false);
    }
  };

  const saveToNotes = async (title: string, content: string, docId?: number | null) => {
    try {
      await apiClient.post('/learning-engine/save-to-notes', {
        title,
        content,
        documentId: docId ?? null,
      });
      await queryClient.invalidateQueries({ queryKey: ['workspace', 'notes'] });
      toast.success('Saved to Research Workspace Notes.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save note.');
    }
  };

  if (sessionsLoading) return <SkeletonRows rows={5} />;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left sidebar: Isolated Learning Sessions */}
      <Panel className="lg:col-span-3 p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-sm font-semibold text-fg">Learning Sessions</h3>
            <p className="text-[11px] text-fg-muted">Each session stays isolated</p>
          </div>
          <Button size="sm" onClick={handleNewSession} loading={creating}>
            <Plus className="w-3.5 h-3.5" />
            New
          </Button>
        </div>

        {sessions.length === 0 ? (
          <p className="text-xs text-fg-muted py-4">
            Start a session or ask your first question to begin learning.
          </p>
        ) : (
          <div className="space-y-1.5 max-h-[540px] overflow-y-auto pr-1">
            {sessions.map((s) => {
              const selected = s.id === activeId;
              return (
                <div
                  key={s.id}
                  onClick={() => setActiveId(s.id)}
                  className={`group rounded-lg border p-2.5 cursor-pointer transition-colors ${
                    selected
                      ? 'border-primary/60 bg-primary/10 text-fg'
                      : 'border-border hover:border-border-strong bg-surface-muted text-fg-secondary'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-fg truncate">{s.title}</div>
                      <div className="text-[11px] text-fg-muted mt-0.5 flex items-center gap-1.5">
                        <span className="capitalize">{s.knowledgeLevel}</span>
                        <span>·</span>
                        <span>{s.messages.length} msgs</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDeleteSession(s.id);
                      }}
                      className="opacity-0 group-hover:opacity-100 text-fg-muted hover:text-error p-1 cursor-pointer"
                      aria-label="Delete session"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Panel>

      {/* Main conversation & adaptive controls */}
      <div className="lg:col-span-9 space-y-4">
        {/* Adaptive Controls Bar */}
        <Panel className="p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* Level Switcher (Decoupled from academic branch) */}
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[11px] uppercase tracking-wider text-fg-muted mr-1">Level:</span>
              {(['beginner', 'intermediate', 'advanced'] as KnowledgeLevel[]).map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => void handleLevelChange(lvl)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                    level === lvl
                      ? 'border-primary bg-primary text-black font-semibold'
                      : 'border-border-strong bg-surface-muted text-fg-secondary hover:text-fg'
                  }`}
                >
                  {LEVEL_LABELS[lvl]}
                </button>
              ))}
            </div>

            {/* Language + Script + Discipline Context */}
            <div className="flex items-center gap-2 flex-wrap">
              <div className="flex items-center gap-1">
                <Languages className="w-3.5 h-3.5 text-fg-muted" />
                <select
                  value={language}
                  onChange={(e) => void handleSettingUpdate({ language: e.target.value })}
                  className="text-xs px-2 py-1.5 rounded-lg border border-border-strong bg-surface"
                  aria-label="Explanation language"
                >
                  {(meta?.languages ?? [{ code: 'en', name: 'English', nativeName: 'English', group: 'system' }]).map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.name} ({l.nativeName})
                    </option>
                  ))}
                </select>
              </div>
              {language !== 'en' && (
                <select
                  value={scriptMode}
                  onChange={(e) =>
                    void handleSettingUpdate({ scriptMode: e.target.value as LearningScriptMode })
                  }
                  className="text-xs px-2 py-1.5 rounded-lg border border-border-strong bg-surface"
                  aria-label="Script mode"
                >
                  <option value="native">Native script</option>
                  <option value="mixed">Code-switched</option>
                  <option value="transliteration">Romanized</option>
                </select>
              )}
              <select
                value={disciplineId}
                onChange={(e) => void handleSettingUpdate({ disciplineId: e.target.value })}
                className="text-xs px-2 py-1.5 rounded-lg border border-border-strong bg-surface max-w-[190px]"
                title="Framing context only — does NOT set or restrict your explanation level."
                aria-label="Academic discipline context"
              >
                {(meta?.disciplines ?? [{ id: 'interdisciplinary', name: 'Interdisciplinary', groupLabel: 'General', isHealthSensitive: false }]).map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <p className="text-[11px] text-fg-muted">
            {meta?.levels.find((l) => l.id === level)?.tagline} Discipline only adjusts examples and framing — switch your difficulty level anytime.
          </p>

          {/* Optional RAG v2 Paper Attachment */}
          {readyDocs.length > 0 && (
            <div className="pt-2 border-t border-border flex items-center gap-2 flex-wrap">
              <span className="text-[11px] text-fg-muted inline-flex items-center gap-1">
                <BookOpen className="w-3 h-3" />
                Ground in papers:
              </span>
              {readyDocs.slice(0, 8).map((doc) => {
                const attached = selectedDocIds.includes(doc.id);
                return (
                  <button
                    key={doc.id}
                    type="button"
                    onClick={() => toggleDoc(doc.id)}
                    className={`text-[11px] px-2 py-1 rounded border transition-colors cursor-pointer max-w-[180px] truncate ${
                      attached
                        ? 'border-primary bg-primary/15 text-primary'
                        : 'border-border bg-surface-muted text-fg-secondary hover:border-border-strong'
                    }`}
                  >
                    {doc.title}
                  </button>
                );
              })}
            </div>
          )}
        </Panel>

        {/* Messages Feed */}
        <Panel className="p-5 min-h-[360px] max-h-[560px] overflow-y-auto space-y-5">
          {!activeSession || activeSession.messages.length === 0 ? (
            <EmptyState
              icon={<MessageSquarePlus className="w-5 h-5" />}
              title="Ask anything about science or your papers"
              description="Explore complex concepts, unpack research jargon, request everyday or domain examples, and follow up naturally — with zero cross-session bleed."
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  {[
                    'How does gradient descent converge?',
                    'Explain CRISPR-Cas9 gene editing',
                    'What is causal inference vs correlation?',
                  ].map((sample) => (
                    <button
                      key={sample}
                      type="button"
                      onClick={() => void sendQuestion(sample, 'explain')}
                      className="text-xs px-3 py-1.5 rounded-lg border border-border-strong bg-surface-muted hover:border-primary text-fg-secondary cursor-pointer"
                    >
                      {sample}
                    </button>
                  ))}
                </div>
              }
            />
          ) : (
            activeSession.messages.map((msg) => (
              <div
                key={msg.id}
                className={msg.role === 'user' ? 'flex justify-end' : 'space-y-3 border-b border-border pb-5 last:border-b-0'}
              >
                {msg.role === 'user' ? (
                  <div className="max-w-[82%] rounded-xl bg-primary/15 border border-primary/30 px-4 py-2.5 text-sm text-fg">
                    <div className="text-[10px] uppercase tracking-wider text-fg-muted mb-1">
                      {LEVEL_LABELS[msg.knowledgeLevel]} · {msg.intent.replace('_', ' ')}
                    </div>
                    {msg.content}
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-[11px] font-medium text-primary">
                        NAROKA MIND Assistant · {LEVEL_LABELS[msg.knowledgeLevel]} · {msg.language.toUpperCase()}
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          void saveToNotes(
                            `Study: ${activeSession.title}`,
                            msg.content + (msg.practicalExample ? `\n\nExample:\n${msg.practicalExample}` : ''),
                            msg.citations[0]?.documentId ?? null
                          )
                        }
                        className="text-[11px] text-fg-muted hover:text-primary inline-flex items-center gap-1 cursor-pointer"
                      >
                        <BookmarkPlus className="w-3.5 h-3.5" />
                        Save to Notes
                      </button>
                    </div>

                    {msg.healthSafetyNotice && (
                      <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200 flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>{msg.healthSafetyNotice}</span>
                      </div>
                    )}

                    <div className="text-sm text-fg whitespace-pre-wrap leading-relaxed">
                      {msg.content}
                    </div>

                    {msg.practicalExample && (
                      <div className="rounded-lg border border-border bg-surface-muted p-3 text-xs text-fg-secondary">
                        <div className="font-semibold text-fg flex items-center gap-1.5 mb-1">
                          <Lightbulb className="w-3.5 h-3.5 text-primary" />
                          Practical Example
                        </div>
                        {msg.practicalExample}
                      </div>
                    )}

                    {msg.terminology.length > 0 && (
                      <div className="rounded-lg border border-border bg-surface-muted p-3 space-y-2">
                        <div className="text-xs font-semibold text-fg">Key Research Terminology</div>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                          {msg.terminology.map((t) => (
                            <div key={t.term} className="rounded border border-border bg-surface p-2 text-xs">
                              <div className="font-semibold text-primary">{t.term}</div>
                              <div className="text-fg-secondary mt-0.5">{t.plainMeaning}</div>
                              <div className="text-[11px] text-fg-muted mt-1">{t.technicalDefinition}</div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {msg.citations.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] text-fg-muted">Sources:</span>
                        {msg.citations.map((c, idx) => (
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

                    {msg.relatedConcepts.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Compass className="w-3.5 h-3.5 text-fg-muted" />
                        <span className="text-[11px] text-fg-muted">Explore related:</span>
                        {msg.relatedConcepts.map((rc) => (
                          <button
                            key={rc}
                            type="button"
                            onClick={() => void sendQuestion(`Explain "${rc}" and how it connects here.`, 'related')}
                            className="text-[11px] px-2 py-0.5 rounded border border-primary/40 text-primary hover:bg-primary/10 cursor-pointer"
                          >
                            {rc}
                          </button>
                        ))}
                      </div>
                    )}

                    {msg.followUpPrompts.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {msg.followUpPrompts.map((fp) => (
                          <button
                            key={fp}
                            type="button"
                            onClick={() => void sendQuestion(fp, 'follow_up')}
                            className="text-[11px] px-2.5 py-1 rounded-lg border border-border-strong bg-surface hover:border-primary text-fg-secondary cursor-pointer"
                          >
                            {fp}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))
          )}
        </Panel>

        {/* Composer */}
        <Panel className="p-4 space-y-2.5">
          <div className="flex items-center gap-1.5 flex-wrap">
            {(
              [
                ['explain', 'Explain'],
                ['terminology', 'Unpack Terms'],
                ['example', 'Practical Example'],
                ['related', 'Related Concepts'],
              ] as Array<[LearningIntent, string]>
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setIntent(id)}
                className={`text-[11px] px-2.5 py-1 rounded border cursor-pointer ${
                  intent === id
                    ? 'border-primary bg-primary/15 text-primary font-medium'
                    : 'border-border bg-surface-muted text-fg-secondary hover:border-border-strong'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void sendQuestion();
                }
              }}
              placeholder="Ask a scientific question, follow up, or request an example…"
              className="flex-1 px-3 py-2 text-sm rounded-lg border border-border-strong bg-surface-muted text-fg"
            />
            <Button onClick={() => void sendQuestion()} loading={sending} disabled={!question.trim()}>
              <Send className="w-4 h-4" />
              Ask
            </Button>
          </div>
        </Panel>
      </div>
    </div>
  );
}
