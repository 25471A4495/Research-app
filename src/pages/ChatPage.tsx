import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  BookmarkPlus,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  Download,
  FileText,
  Filter,
  Languages,
  MessageSquare,
  Plus,
  Printer,
  RefreshCw,
  Send,
  Square,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '../services/api.ts';
import { getFreshIdToken } from '../lib/firebase.ts';
import type {
  ChatMessage,
  CitationRef,
  ConversationItem,
  DocumentItem,
  RagEvidenceRefPreview,
} from '../types/research.ts';
import type {
  CodeSwitchingMode,
  LanguageOption,
  ScriptMode,
  TechTermMode,
  UnderstandXPreferences,
} from '../types/understandx.ts';
import {
  Button,
  ConfirmDialog,
  EmptyState,
  PageHeader,
  Panel,
  SafeMarkdown,
  SkeletonRows,
} from '../components/ui.tsx';
import { PageViewerDrawer } from '../components/PageViewerDrawer.tsx';
import { SearchableLanguagePicker } from '../components/understandx/SearchableLanguagePicker.tsx';
import { formatRelativeTime } from '../utils/format.ts';

export function ChatPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const endRef = useRef<HTMLDivElement | null>(null);

  const initialDocParam = Number(searchParams.get('doc')) || null;

  const { data: docsData, isLoading: docsLoading } = useQuery({
    queryKey: ['documents'],
    queryFn: async () =>
      (await apiClient.get<{ documents: DocumentItem[] }>('/documents')).data.documents,
  });

  const { data: convsData, refetch: refetchConvs } = useQuery({
    queryKey: ['conversations'],
    queryFn: async () =>
      (await apiClient.get<{ conversations: ConversationItem[] }>('/conversations')).data
        .conversations,
  });

  const readyDocs = (docsData ?? []).filter((d) => d.status === 'completed');
  const conversations = convsData ?? [];

  const [activeConvId, setActiveConvId] = useState<number | null>(null);
  const [selectedDocIds, setSelectedDocIds] = useState<number[]>(
    initialDocParam ? [initialDocParam] : []
  );
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [streamText, setStreamText] = useState('');
  const [streamStage, setStreamStage] = useState<string>('');
  const [streamTelemetry, setStreamTelemetry] = useState<{
    model: string;
    ttftMs: number | null;
    retrievalMs: number;
  } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const streamBufRef = useRef('');
  const rafRef = useRef<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<number | null>(null);
  const [creatingConv, setCreatingConv] = useState(false);
  const [deletingConv, setDeletingConv] = useState(false);
  const { data: uxLanguages } = useQuery({
    queryKey: ['understandx-languages'],
    queryFn: async () =>
      (await apiClient.get<{ languages: LanguageOption[] }>('/understandx/languages')).data
        .languages,
  });

  const { data: uxPrefs } = useQuery({
    queryKey: ['understandx-preferences'],
    queryFn: async () =>
      (await apiClient.get<{ preferences: UnderstandXPreferences }>('/understandx/preferences'))
        .data.preferences,
  });

  const [chatLanguage, setChatLanguage] = useState('auto');
  const [chatScriptMode, setChatScriptMode] = useState<ScriptMode>('native');
  const [chatCsMode, setChatCsMode] = useState<CodeSwitchingMode>('auto');
  const [chatTechMode, setChatTechMode] = useState<TechTermMode>('keep_english');
  const [uxApplied, setUxApplied] = useState(false);

  // RAG v2 Mode, Explanation Level & Filters
  const [ragMode, setRagMode] = useState<'single' | 'multi'>(initialDocParam ? 'single' : 'multi');
  const [explanationLevel, setExplanationLevel] = useState<'beginner' | 'intermediate' | 'expert'>('intermediate');
  const [disciplineFilter, setDisciplineFilter] = useState('all');
  const [sectionFilter, setSectionFilter] = useState('all');
  const [expandedPreviews, setExpandedPreviews] = useState<Record<number, boolean>>({});
  const [liveSources, setLiveSources] = useState<RagEvidenceRefPreview[]>([]);
  const [reindexingId, setReindexingId] = useState<number | null>(null);
  const [upgradingAll, setUpgradingAll] = useState(false);
  const [savingMsgId, setSavingMsgId] = useState<number | null>(null);
  const [savedMsgIds, setSavedMsgIds] = useState<Record<number, boolean>>({});

  const { data: ragStatus, refetch: refetchRagStatus } = useQuery({
    queryKey: ['rag-status'],
    queryFn: async () =>
      (
        await apiClient.get<{
          backend: {
            pgvectorInstalled: boolean;
            pgvectorVersion: string | null;
            pgTrgmInstalled: boolean;
            embeddingModel: string;
            embeddingDims: number;
            vectorColumnReady: boolean;
          };
          corpus: {
            documents: number;
            v2IndexedDocuments: number;
            sections: number;
            parentChunks: number;
            childChunks: number;
            pgvectorEmbeddedChunks: number;
          };
        }>('/rag/status')
      ).data,
  });

  useEffect(() => {
    if (uxPrefs && !uxApplied) {
      setChatLanguage(uxPrefs.preferredLanguage || 'auto');
      setChatScriptMode(uxPrefs.scriptMode || 'native');
      setChatCsMode(uxPrefs.codeSwitchingMode || (uxPrefs.codeSwitching ? 'auto' : 'off'));
      setChatTechMode(uxPrefs.techTermMode || 'keep_english');
      setUxApplied(true);
    }
  }, [uxPrefs, uxApplied]);

  const [citationView, setCitationView] = useState<{
    documentId: number;
    pageNumber: number;
    excerpt: string;
  } | null>(null);

  useEffect(() => {
    if (initialDocParam && readyDocs.some((d) => d.id === initialDocParam)) {
      setSelectedDocIds([initialDocParam]);
    } else if (selectedDocIds.length === 0 && readyDocs.length > 0 && !activeConvId) {
      setSelectedDocIds(readyDocs.slice(0, 3).map((d) => d.id));
    }
  }, [initialDocParam, readyDocs.length]);

  const { data: activeConvData, isLoading: msgsLoading, refetch: refetchMessages } = useQuery({
    queryKey: ['conversation-detail', activeConvId],
    enabled: Boolean(activeConvId),
    queryFn: async () =>
      (
        await apiClient.get<{ conversation: ConversationItem; messages: ChatMessage[] }>(
          `/conversations/${activeConvId}`
        )
      ).data,
  });

  useEffect(() => {
    if (activeConvData?.conversation?.documentIds) {
      setSelectedDocIds(activeConvData.conversation.documentIds);
    }
  }, [activeConvData?.conversation?.id]);

  const messages = activeConvData?.messages ?? [];

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, sending]);

  const toggleDoc = (id: number) => {
    if (ragMode === 'single') {
      setSelectedDocIds([id]);
      return;
    }
    setSelectedDocIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleModeSwitch = (next: 'single' | 'multi') => {
    setRagMode(next);
    if (next === 'single' && selectedDocIds.length > 1) {
      setSelectedDocIds([selectedDocIds[0]]);
    } else if (next === 'multi' && selectedDocIds.length === 0 && readyDocs.length > 0) {
      setSelectedDocIds(readyDocs.slice(0, 3).map((d) => d.id));
    }
  };

  const handleReindexDoc = async (docId: number) => {
    if (reindexingId !== null) return;
    setReindexingId(docId);
    try {
      const { data } = await apiClient.post<{ ok: boolean; result: { sectionsCreated: number; childChunksCreated: number; pgvectorStored: number } }>(`/rag/documents/${docId}/reindex`);
      toast.success(`Indexed ${data.result.childChunksCreated} chunks across ${data.result.sectionsCreated} sections (${data.result.pgvectorStored} vectors).`);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['documents'] }),
        refetchRagStatus(),
      ]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to re-index document.');
    } finally {
      setReindexingId(null);
    }
  };

  const handleUpgradeAllDocs = async () => {
    if (upgradingAll) return;
    setUpgradingAll(true);
    try {
      const { data } = await apiClient.post<{
        ok: boolean;
        processed: number;
        succeeded: number;
        failed: number;
      }>('/rag/reindex-all');
      if (data.processed === 0) {
        toast.info('All completed papers are already indexed on RAG v2.');
      } else {
        toast.success(`Upgraded ${data.succeeded}/${data.processed} paper(s) to section-aware RAG v2.${data.failed > 0 ? ` (${data.failed} failed)` : ''}`);
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['documents'] }),
        refetchRagStatus(),
      ]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to upgrade papers.');
    } finally {
      setUpgradingAll(false);
    }
  };

  const handleNewConversation = async () => {
    if (creatingConv) return;
    setCreatingConv(true);
    try {
      const { data } = await apiClient.post<{ conversation: ConversationItem }>('/conversations', {
        title: 'New Research Discussion',
        documentIds: selectedDocIds.length > 0 ? selectedDocIds : readyDocs.map((d) => d.id),
      });
      await refetchConvs();
      setActiveConvId(data.conversation.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to start discussion.');
    } finally {
      setCreatingConv(false);
    }
  };

  const handleStopStream = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setSending(false);
    setStreamStage('Cancelled');
  };

  const handleSend = async (customText?: string) => {
    const text = (customText ?? input).trim();
    if (!text) return;
    if (selectedDocIds.length === 0) {
      toast.error('Select at least one analyzed paper to ground the answer.');
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setSending(true);
    setInput('');
    setStreamText('');
    setLiveSources([]);
    setStreamStage('Retrieving section-aware hybrid evidence…');
    setStreamTelemetry(null);
    streamBufRef.current = '';

    const scheduleFlush = () => {
      if (rafRef.current !== null) return;
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        setStreamText(streamBufRef.current);
      });
    };

    let convId = activeConvId;
    try {
      if (!convId) {
        const created = await apiClient.post<{ conversation: ConversationItem }>('/conversations', {
          title: text.slice(0, 56) + (text.length > 56 ? '…' : ''),
          documentIds: selectedDocIds,
        });
        convId = created.data.conversation.id;
        setActiveConvId(convId);
      }

      const token = await getFreshIdToken();
      const response = await fetch(`/api/conversations/${convId}/messages/stream`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          content: text,
          documentIds: selectedDocIds,
          explanationLevel,
          discipline: disciplineFilter !== 'all' ? disciplineFilter : undefined,
          section: sectionFilter !== 'all' ? sectionFilter : undefined,
          language: chatLanguage,
          scriptMode: chatScriptMode,
          codeSwitching: chatCsMode !== 'off',
          codeSwitchingMode: chatCsMode,
          techTermMode: chatTechMode,
        }),
        signal: controller.signal,
      });

      if (!response.ok || !response.body) {
        let serverMessage = `Stream request failed (${response.status})`;
        try {
          const errJson = (await response.json()) as { error?: string };
          if (errJson?.error) serverMessage = errJson.error;
        } catch {
          // keep fallback message
        }
        throw new Error(serverMessage);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let currentEvent = 'message';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const parts = buffer.split('\n\n');
        buffer = parts.pop() ?? '';

        for (const block of parts) {
          const lines = block.split('\n');
          let dataLine = '';
          currentEvent = 'message';
          for (const line of lines) {
            if (line.startsWith('event: ')) currentEvent = line.slice(7).trim();
            else if (line.startsWith('data: ')) dataLine += line.slice(6);
          }
          if (!dataLine) continue;
          try {
            const payload = JSON.parse(dataLine);
            if (currentEvent === 'meta') {
              setStreamStage('Retrieving matching passages…');
            } else if (currentEvent === 'retrieved' && payload.retrievalMeta?.retrievedSources) {
              setLiveSources(payload.retrievalMeta.retrievedSources as RagEvidenceRefPreview[]);
              setStreamStage('Synthesizing evidence-grounded answer…');
            } else if (currentEvent === 'token' && typeof payload.delta === 'string') {
              streamBufRef.current += payload.delta;
              scheduleFlush();
            } else if (currentEvent === 'done') {
              if (payload.telemetry) setStreamTelemetry(payload.telemetry);
            } else if (currentEvent === 'error') {
              throw new Error(payload.error || 'Streaming generation failed.');
            }
          } catch (parseErr) {
            if (currentEvent === 'error') throw parseErr;
          }
        }
      }

      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      setStreamText('');
      await queryClient.invalidateQueries({ queryKey: ['conversation-detail', convId] });
      await refetchConvs();
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        toast.info('Response generation stopped.');
        if (convId) {
          await queryClient.invalidateQueries({ queryKey: ['conversation-detail', convId] });
        }
      } else {
        toast.error(err instanceof Error ? err.message : 'Failed to generate answer.');
        setInput(text);
      }
    } finally {
      abortRef.current = null;
      setSending(false);
      setStreamStage('');
      setStreamText('');
      setLiveSources([]);
    }
  };

  const handleDeleteConv = async () => {
    if (!deleteTarget || deletingConv) return;
    setDeletingConv(true);
    try {
      await apiClient.delete(`/conversations/${deleteTarget}`);
      if (activeConvId === deleteTarget) setActiveConvId(null);
      await refetchConvs();
      toast.success('Conversation deleted.');
      setDeleteTarget(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete conversation.');
    } finally {
      setDeletingConv(false);
    }
  };

  const handleJumpToSourceNumber = (msg: ChatMessage, sourceNumber: number) => {
    const matchedRef = msg.evidenceRefs?.find((r) => r.sourceNumber === sourceNumber);
    if (matchedRef) {
      setCitationView({
        documentId: matchedRef.documentId,
        pageNumber: matchedRef.pageNumber,
        excerpt: matchedRef.excerpt,
      });
      return;
    }
    const fallbackCit = msg.citations?.[sourceNumber - 1];
    if (fallbackCit) {
      setCitationView({
        documentId: fallbackCit.documentId,
        pageNumber: fallbackCit.pageNumber,
        excerpt: fallbackCit.excerpt,
      });
      return;
    }
    toast.info(`Source [${sourceNumber}] excerpt is not attached to this message.`);
  };

  const handleSaveInsight = async (msg: ChatMessage) => {
    if (savingMsgId !== null || savedMsgIds[msg.id]) return;
    setSavingMsgId(msg.id);
    try {
      const firstDocId = msg.citations?.[0]?.documentId ?? selectedDocIds[0] ?? null;
      const firstLine = msg.content.replace(/[#*_`>\[\]]+/g, '').trim().split('\n')[0] || 'Research Chat Finding';
      const title = firstLine.length > 100 ? `${firstLine.slice(0, 97)}…` : firstLine;
      await apiClient.post('/insights', {
        title,
        content: msg.content.slice(0, 4000),
        category: 'insight',
        documentId: firstDocId,
        sourceRef: `chat_msg_${msg.id}`,
      });
      setSavedMsgIds((prev) => ({ ...prev, [msg.id]: true }));
      void queryClient.invalidateQueries({ queryKey: ['insights'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      toast.success('Saved insight to your Research Library.', {
        action: { label: 'Open Library', onClick: () => navigate('/library?tab=insights') },
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to save insight.');
    } finally {
      setSavingMsgId(null);
    }
  };

  const buildConversationMarkdown = () => {
    const title = activeConvData?.conversation?.title || 'Research Chat Transcript';
    const docTitles = readyDocs
      .filter((d) => selectedDocIds.includes(d.id))
      .map((d) => `- ${d.title}`);
    const lines: string[] = [
      `# ${title}`,
      '',
      `**Exported:** ${new Date().toLocaleString()}`,
      `**Platform:** NAROKA MIND — Beyond Papers. Into Intelligence.`,
      '',
      '## Grounded Papers',
      ...(docTitles.length > 0 ? docTitles : ['- None selected']),
      '',
      '---',
      '',
    ];
    for (const msg of messages) {
      lines.push(`### ${msg.role === 'user' ? 'Researcher' : 'NAROKA MIND Assistant'}`);
      lines.push('');
      lines.push(msg.content);
      if (msg.uncertaintyNote) {
        lines.push('');
        lines.push(`> **Verification note:** ${msg.uncertaintyNote}`);
      }
      if (msg.citations && msg.citations.length > 0) {
        lines.push('');
        lines.push('**Cited Sources:**');
        msg.citations.forEach((c, idx) => {
          lines.push(`- [${idx + 1}] ${c.title} (p.${c.pageNumber}${c.pageEnd && c.pageEnd > c.pageNumber ? `–${c.pageEnd}` : ''})`);
        });
      }
      lines.push('');
      lines.push('---');
      lines.push('');
    }
    return lines.join('\n');
  };

  const handleExportMarkdown = () => {
    if (messages.length === 0) return;
    const md = buildConversationMarkdown();
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeSlug = (activeConvData?.conversation?.title || 'research-chat')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48);
    a.href = url;
    a.download = `${safeSlug || 'research-chat'}.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast.success('Conversation exported as Markdown.');
  };

  const handleExportPdf = () => {
    if (messages.length === 0) return;
    window.print();
  };

  if (docsLoading) return <SkeletonRows rows={6} />;

  if (readyDocs.length === 0) {
    return (
      <div className="space-y-6">
        <PageHeader
          title="AI Research Chat"
          description="Ask questions grounded directly in one or multiple uploaded papers with clickable page-level source citations."
          icon={<MessageSquare className="w-5 h-5" />}
          accentColor="#34D399"
        />
        <EmptyState
          icon={<MessageSquare className="w-5 h-5" />}
          title="No indexed papers available for chat"
          description="Upload a PDF or import a paper from arXiv, Crossref, OpenAlex, or PubMed so the assistant can cite exact page passages."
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
      <div className="print:hidden space-y-6">
      <PageHeader
        title="AI Research Chat"
        description="Document-grounded conversational assistant using hybrid semantic retrieval. Every claim links to an inspectable source page."
        icon={<MessageSquare className="w-5 h-5" />}
        accentColor="#34D399"
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            {messages.length > 0 && (
              <>
                <Button size="sm" variant="outline" onClick={handleExportMarkdown}>
                  <Download className="w-3.5 h-3.5" />
                  Export .md
                </Button>
                <Button size="sm" variant="outline" onClick={handleExportPdf}>
                  <Printer className="w-3.5 h-3.5" />
                  Save PDF
                </Button>
              </>
            )}
            <Button size="sm" onClick={handleNewConversation} loading={creatingConv} disabled={creatingConv}>
              <Plus className="w-4 h-4" />
              New Discussion
            </Button>
          </div>
        }
      />

      {ragStatus && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-muted/60 px-4 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-fg-secondary">
            <span className="font-medium text-fg">
              Index: {ragStatus.corpus.v2IndexedDocuments}/{ragStatus.corpus.documents} papers on v2
            </span>
            <span className="font-mono tabular-nums text-[11px] text-fg-muted">
              {ragStatus.backend.vectorColumnReady ? `pgvector ${ragStatus.backend.pgvectorVersion ?? ''}`.trim() : 'FTS fallback'}
              {' · '}
              {ragStatus.corpus.pgvectorEmbeddedChunks} vectors
              {' · '}
              {ragStatus.corpus.sections} sections
            </span>
          </div>
          {readyDocs.some((d) => d.ragVersion !== 'v2') && (
            <button
              type="button"
              onClick={handleUpgradeAllDocs}
              disabled={upgradingAll}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium rounded-md border border-border-strong bg-surface text-primary-text hover:border-primary cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-3 h-3 ${upgradingAll ? 'animate-spin' : ''}`} />
              {upgradingAll ? 'Upgrading…' : 'Upgrade Library to v2'}
            </button>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left panel: History + Document Scope */}
        <div className="lg:col-span-4 space-y-5">
          <Panel className="p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-sm font-semibold text-fg">
                Grounded Papers ({selectedDocIds.length})
              </h2>
              {ragMode === 'multi' && (
                <button
                  onClick={() =>
                    setSelectedDocIds(
                      selectedDocIds.length === readyDocs.length ? [] : readyDocs.map((d) => d.id)
                    )
                  }
                  className="text-xs font-medium text-primary-text hover:underline cursor-pointer"
                >
                  {selectedDocIds.length === readyDocs.length ? 'Clear' : 'Select All'}
                </button>
              )}
            </div>

            {/* Single vs Multi-Paper Mode */}
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg bg-surface-muted border border-border">
              <button
                type="button"
                onClick={() => handleModeSwitch('single')}
                className={`py-1 text-[11px] font-medium rounded-md transition-colors cursor-pointer ${
                  ragMode === 'single' ? 'bg-surface text-fg border border-border-strong' : 'text-fg-muted hover:text-fg'
                }`}
              >
                Single Paper
              </button>
              <button
                type="button"
                onClick={() => handleModeSwitch('multi')}
                className={`py-1 text-[11px] font-medium rounded-md transition-colors cursor-pointer ${
                  ragMode === 'multi' ? 'bg-surface text-fg border border-border-strong' : 'text-fg-muted hover:text-fg'
                }`}
              >
                Multi-Paper
              </button>
            </div>

            <div className="max-h-52 overflow-y-auto space-y-1.5 pr-1">
              {readyDocs.map((doc) => {
                const checked = selectedDocIds.includes(doc.id);
                const needsReindex = doc.ragVersion !== 'v2';
                return (
                  <div
                    key={doc.id}
                    className={`flex items-start justify-between gap-2 p-2 rounded-lg text-xs transition-colors ${
                      checked
                        ? 'bg-primary-subtle text-fg'
                        : 'hover:bg-surface-hover text-fg-secondary'
                    }`}
                  >
                    <label className="flex items-start gap-2 cursor-pointer flex-1 min-w-0">
                      <input
                        type={ragMode === 'single' ? 'radio' : 'checkbox'}
                        name="grounded-doc-scope"
                        checked={checked}
                        onChange={() => toggleDoc(doc.id)}
                        className="mt-0.5 rounded border-border-strong accent-primary"
                      />
                      <span className="min-w-0">
                        <span className="line-clamp-2 leading-snug block">{doc.title}</span>
                        {doc.primaryDiscipline && doc.primaryDiscipline !== 'interdisciplinary' && (
                          <span className="text-[10px] text-fg-muted capitalize">
                            {doc.primaryDiscipline.replace('_', ' ')}
                          </span>
                        )}
                      </span>
                    </label>
                    {needsReindex && (
                      <button
                        type="button"
                        onClick={() => handleReindexDoc(doc.id)}
                        disabled={reindexingId === doc.id}
                        title="Upgrade to section-aware RAG v2 index"
                        className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] rounded border border-border-strong text-fg-muted hover:text-primary-text hover:border-primary cursor-pointer"
                      >
                        <RefreshCw className={`w-2.5 h-2.5 ${reindexingId === doc.id ? 'animate-spin' : ''}`} />
                        Index
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </Panel>

          <Panel className="p-4 space-y-3">
            <div className="flex items-center gap-1.5">
              <Filter className="w-3.5 h-3.5 text-primary-text" />
              <h2 className="font-display text-sm font-semibold text-fg">
                Retrieval &amp; Depth
              </h2>
            </div>
            <div className="space-y-2">
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-fg-muted">Explanation Level</span>
                <div className="grid grid-cols-3 gap-1 p-0.5 rounded-lg bg-surface-muted border border-border">
                  {(['beginner', 'intermediate', 'expert'] as const).map((lvl) => (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() => setExplanationLevel(lvl)}
                      className={`py-1 text-[11px] font-medium rounded-md capitalize transition-colors cursor-pointer ${
                        explanationLevel === lvl
                          ? 'bg-surface text-fg border border-border-strong'
                          : 'text-fg-muted hover:text-fg'
                      }`}
                    >
                      {lvl}
                    </button>
                  ))}
                </div>
              </label>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={disciplineFilter}
                  onChange={(e) => setDisciplineFilter(e.target.value)}
                  aria-label="Filter by discipline"
                  className="px-2 py-1.5 text-[11px] rounded-md border border-border-strong bg-surface-muted text-fg"
                >
                  <option value="all">All Disciplines</option>
                  <option value="computer_science">Computer Science</option>
                  <option value="engineering">Engineering</option>
                  <option value="medicine">Medicine</option>
                  <option value="pharmacy">Pharmacy</option>
                  <option value="biotechnology">Biotechnology</option>
                  <option value="biology">Biology</option>
                  <option value="chemistry">Chemistry</option>
                  <option value="physics">Physics</option>
                  <option value="agriculture">Agriculture</option>
                  <option value="psychology">Psychology</option>
                  <option value="economics">Economics</option>
                </select>
                <select
                  value={sectionFilter}
                  onChange={(e) => setSectionFilter(e.target.value)}
                  aria-label="Filter by paper section"
                  className="px-2 py-1.5 text-[11px] rounded-md border border-border-strong bg-surface-muted text-fg"
                >
                  <option value="all">All Sections</option>
                  <option value="abstract">Abstract</option>
                  <option value="introduction">Introduction</option>
                  <option value="literature_review">Literature Review</option>
                  <option value="methodology">Methodology</option>
                  <option value="results">Results</option>
                  <option value="discussion">Discussion</option>
                  <option value="limitations">Limitations</option>
                  <option value="conclusion">Conclusion</option>
                </select>
              </div>
            </div>
          </Panel>

          <Panel className="p-4 space-y-3">
            <div className="flex items-center gap-1.5">
              <Languages className="w-3.5 h-3.5 text-primary-text" />
              <h2 className="font-display text-sm font-semibold text-fg">
                Response Language
              </h2>
            </div>
            <SearchableLanguagePicker
              languages={
                uxLanguages ?? [
                  {
                    code: 'auto',
                    name: 'Auto-Detect',
                    nativeName: 'Detect input language',
                    group: 'system',
                    supportedScripts: ['native', 'transliteration', 'mixed'],
                    supportsTransliteration: false,
                    supportsRomanization: false,
                    supportsCodeSwitching: true,
                    capabilities: {
                      explanation: true,
                      translation: true,
                      romanization: false,
                      codeSwitching: true,
                      autoDetect: true,
                    },
                    qualityStatus: 'verified',
                  },
                ]
              }
              value={chatLanguage}
              onChange={(next) => {
                setChatLanguage(next);
                const meta = uxLanguages?.find((l) => l.code === next);
                if (meta && !meta.supportsRomanization && chatScriptMode === 'transliteration') {
                  setChatScriptMode('native');
                }
              }}
              compact
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                value={chatScriptMode}
                onChange={(e) => setChatScriptMode(e.target.value as ScriptMode)}
                aria-label="Script mode"
                className="px-2 py-1.5 text-[11px] rounded-md border border-border-strong bg-surface-muted text-fg"
              >
                <option value="native">Native Script</option>
                <option value="transliteration">Romanized Script</option>
                <option value="mixed">Mixed Switch</option>
              </select>
              <select
                value={chatCsMode}
                onChange={(e) => setChatCsMode(e.target.value as CodeSwitchingMode)}
                aria-label="Code-switching mode"
                className="px-2 py-1.5 text-[11px] rounded-md border border-border-strong bg-surface-muted text-fg"
              >
                <option value="auto">CS: Auto</option>
                <option value="on">CS: ON</option>
                <option value="off">CS: OFF</option>
              </select>
            </div>
            <select
              value={chatTechMode}
              onChange={(e) => setChatTechMode(e.target.value as TechTermMode)}
              aria-label="Scientific terminology mode"
              className="w-full px-2 py-1.5 text-[11px] rounded-md border border-border-strong bg-surface-muted text-fg"
            >
              <option value="keep_english">Scientific Terms: Keep English</option>
              <option value="bilingual">Scientific Terms: Bilingual</option>
              <option value="translated">Scientific Terms: Translated</option>
            </select>
          </Panel>

          <Panel className="p-4 space-y-3">
            <h2 className="font-display text-sm font-semibold text-fg">
              Conversation History
            </h2>
            {conversations.length === 0 ? (
              <p className="text-xs text-fg-muted">No saved conversations yet.</p>
            ) : (
              <div className="space-y-1 max-h-72 overflow-y-auto">
                {conversations.map((conv) => (
                  <div
                    key={conv.id}
                    className={`group flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg cursor-pointer ${
                      activeConvId === conv.id
                        ? 'bg-surface-muted text-fg'
                        : 'hover:bg-surface-hover text-fg-secondary'
                    }`}
                    onClick={() => setActiveConvId(conv.id)}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium truncate">{conv.title}</div>
                      <div className="text-[11px] text-fg-muted mt-0.5">
                        {formatRelativeTime(conv.updatedAt)} · {conv.documentIds.length} paper(s)
                      </div>
                    </div>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setDeleteTarget(conv.id);
                      }}
                      aria-label="Delete conversation"
                      className="p-1 text-fg-muted hover:text-error opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </Panel>
        </div>

        {/* Right panel: Conversation thread */}
        <Panel className="lg:col-span-8 flex flex-col min-h-[580px] max-h-[76vh]">
          <div className="flex-1 overflow-y-auto p-6 space-y-5">
            {msgsLoading ? (
              <SkeletonRows rows={4} />
            ) : messages.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center py-12">
                <MessageSquare className="w-8 h-8 text-fg-muted mb-3" />
                <h3 className="font-display text-base font-semibold text-fg">
                  Ask across your selected papers
                </h3>
                <p className="text-sm text-fg-muted max-w-md mt-1 mb-6">
                  Responses are grounded strictly in retrieved passages from the selected PDFs with clickable page citations.
                </p>
                <div className="flex flex-wrap justify-center gap-2 max-w-xl">
                  {[
                    'What is the core research problem and primary contribution?',
                    'Compare the datasets and evaluation metrics used.',
                    'What limitations do the authors explicitly acknowledge?',
                  ].map((prompt) => (
                    <button
                      key={prompt}
                      onClick={() => handleSend(prompt)}
                      className="px-3 py-1.5 text-xs rounded-lg border border-border-strong hover:bg-surface-hover text-fg-secondary cursor-pointer"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`max-w-[88%] rounded-xl px-4 py-3 ${
                      msg.role === 'user'
                        ? 'bg-primary text-white text-sm'
                        : 'bg-surface-muted border border-border'
                    }`}
                  >
                    {msg.role === 'user' ? (
                      <p className="leading-relaxed whitespace-pre-wrap">{msg.content}</p>
                    ) : (
                      <div className="space-y-3">
                        {/* Groundedness indicator */}
                        <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-border/70">
                          {msg.citations && msg.citations.length > 0 ? (
                            msg.uncertaintyNote ? (
                              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-warning">
                                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                Verify details · {msg.citations.length} cited source{msg.citations.length === 1 ? '' : 's'}
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-success">
                                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                Grounded · {msg.citations.length} verified citation{msg.citations.length === 1 ? '' : 's'}
                              </span>
                            )
                          ) : (
                            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-warning">
                              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                              Insufficient evidence in selected papers
                            </span>
                          )}
                          <span className="text-[10px] text-fg-muted">Click [N] to inspect exact page</span>
                        </div>

                        <SafeMarkdown
                          content={msg.content}
                          onCitationClick={(num) => handleJumpToSourceNumber(msg, num)}
                        />

                        {msg.uncertaintyNote && (
                          <div className="flex items-start gap-2 p-2.5 rounded-lg bg-warning-subtle border border-warning-border text-xs text-warning">
                            <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                            <span>{msg.uncertaintyNote}</span>
                          </div>
                        )}

                        {(!msg.citations || msg.citations.length === 0) && (
                          <div className="flex flex-wrap items-center gap-2 text-[11px] text-fg-muted">
                            <span>Try:</span>
                            {selectedDocIds.length < readyDocs.length && (
                              <button
                                type="button"
                                onClick={() => setSelectedDocIds(readyDocs.map((d) => d.id))}
                                className="px-2 py-0.5 rounded border border-border-strong bg-surface text-fg-secondary hover:border-primary hover:text-primary-text cursor-pointer"
                              >
                                Select all papers
                              </button>
                            )}
                            {sectionFilter !== 'all' && (
                              <button
                                type="button"
                                onClick={() => setSectionFilter('all')}
                                className="px-2 py-0.5 rounded border border-border-strong bg-surface text-fg-secondary hover:border-primary hover:text-primary-text cursor-pointer"
                              >
                                Clear section filter
                              </button>
                            )}
                            {disciplineFilter !== 'all' && (
                              <button
                                type="button"
                                onClick={() => setDisciplineFilter('all')}
                                className="px-2 py-0.5 rounded border border-border-strong bg-surface text-fg-secondary hover:border-primary hover:text-primary-text cursor-pointer"
                              >
                                Clear discipline filter
                              </button>
                            )}
                            <span className="italic">or rephrase with terms from the paper&apos;s abstract.</span>
                          </div>
                        )}

                        {msg.citations && msg.citations.length > 0 && (
                          <div className="pt-2 border-t border-border">
                            <div className="text-[11px] font-medium text-fg-muted mb-1.5">
                              Verified Source Citations (click to open exact page)
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {msg.citations.map((cit: CitationRef, idx: number) => (
                                <button
                                  key={`${cit.documentId}-${cit.pageNumber}-${idx}`}
                                  onClick={() =>
                                    setCitationView({
                                      documentId: cit.documentId,
                                      pageNumber: cit.pageNumber,
                                      excerpt: cit.excerpt,
                                    })
                                  }
                                  title={
                                    [
                                      cit.title,
                                      cit.authors && cit.authors.length > 0 ? cit.authors.slice(0, 3).join(', ') : null,
                                      cit.publicationYear ? String(cit.publicationYear) : null,
                                      `p.${cit.pageNumber}`,
                                    ]
                                      .filter(Boolean)
                                      .join(' · ')
                                  }
                                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] rounded-md border border-border-strong bg-surface text-fg-secondary hover:border-primary hover:text-primary-text cursor-pointer"
                                >
                                  <FileText className="w-3 h-3 shrink-0" />
                                  <span className="max-w-[160px] truncate">{cit.title}</span>
                                  {cit.authors && cit.authors.length > 0 && (
                                    <span className="text-fg-muted max-w-[110px] truncate hidden sm:inline">
                                      · {cit.authors[0]}{cit.authors.length > 1 ? ' et al.' : ''}
                                      {cit.publicationYear ? ` (${cit.publicationYear})` : ''}
                                    </span>
                                  )}
                                  {cit.sectionName && cit.sectionName !== 'Document Body' && (
                                    <span className="text-fg-muted max-w-[90px] truncate">· {cit.sectionName}</span>
                                  )}
                                  <span className="font-mono tabular-nums">
                                    p.{cit.pageNumber}{cit.pageEnd && cit.pageEnd > cit.pageNumber ? `–${cit.pageEnd}` : ''}
                                  </span>
                                  {typeof cit.retrievalScore === 'number' && cit.retrievalScore > 0 && (
                                    <span className="font-mono tabular-nums text-[10px] text-primary-text">
                                      {Math.round(cit.retrievalScore * 100)}%
                                    </span>
                                  )}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}

                        {msg.evidenceRefs && msg.evidenceRefs.length > 0 && (
                          <div className="pt-2 border-t border-border">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedPreviews((prev) => ({ ...prev, [msg.id]: !prev[msg.id] }))
                              }
                              className="inline-flex items-center gap-1 text-[11px] font-medium text-fg-muted hover:text-fg cursor-pointer"
                            >
                              {expandedPreviews[msg.id] ? (
                                <ChevronUp className="w-3.5 h-3.5" />
                              ) : (
                                <ChevronDown className="w-3.5 h-3.5" />
                              )}
                              Retrieved Source Preview ({msg.evidenceRefs.length} passages)
                            </button>
                            {expandedPreviews[msg.id] && (
                              <div className="mt-2 space-y-2 max-h-64 overflow-y-auto pr-1">
                                {msg.evidenceRefs.map((ref, idx) => (
                                  <div
                                    key={`${ref.documentId}-${ref.chunkId ?? idx}`}
                                    className="p-2.5 rounded-lg bg-surface border border-border text-[11px] space-y-1"
                                  >
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setCitationView({
                                            documentId: ref.documentId,
                                            pageNumber: ref.pageNumber,
                                            excerpt: ref.excerpt,
                                          })
                                        }
                                        className="font-medium text-primary-text hover:underline text-left truncate max-w-[260px] cursor-pointer"
                                      >
                                        [{ref.sourceNumber}] {ref.title}
                                      </button>
                                      <span className="font-mono text-[10px] text-fg-muted tabular-nums">
                                        {ref.sectionName} · p.{ref.pageNumber} · {Math.round(ref.score * 100)}% match
                                      </span>
                                    </div>
                                    <p className="text-fg-secondary leading-relaxed line-clamp-3">
                                      {ref.excerpt}
                                    </p>
                                    <div className="text-[10px] font-mono text-fg-muted flex flex-wrap gap-2">
                                      <span>sem {Math.round(ref.semanticScore * 100)}%</span>
                                      <span>fts {Math.round(ref.ftsScore * 100)}%</span>
                                      <span>lex {Math.round(ref.lexicalScore * 100)}%</span>
                                      {ref.chunkType && ref.chunkType !== 'text' && (
                                        <span className="text-primary-text">{ref.chunkType}</span>
                                      )}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}

                        {msg.followUpQuestions && msg.followUpQuestions.length > 0 && (
                          <div className="pt-2 flex flex-wrap gap-1.5">
                            {msg.followUpQuestions.map((q) => (
                              <button
                                key={q}
                                onClick={() => handleSend(q)}
                                disabled={sending}
                                className="text-[11px] text-primary-text hover:underline text-left cursor-pointer"
                              >
                                → {q}
                              </button>
                            ))}
                          </div>
                        )}

                        {/* One-click follow-up actions to Library or Gaps */}
                        <div className="pt-2 border-t border-border/60 flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleSaveInsight(msg)}
                            disabled={savingMsgId === msg.id || savedMsgIds[msg.id]}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-md border border-border-strong bg-surface text-fg-secondary hover:border-primary hover:text-primary-text disabled:opacity-65 cursor-pointer"
                          >
                            <BookmarkPlus className="w-3 h-3" />
                            {savedMsgIds[msg.id] ? 'Saved to Library' : savingMsgId === msg.id ? 'Saving…' : 'Save Insight'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const docId = msg.citations?.[0]?.documentId ?? selectedDocIds[0];
                              navigate(docId ? `/gaps?doc=${docId}` : '/gaps');
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-md border border-border-strong bg-surface text-fg-secondary hover:border-primary hover:text-primary-text cursor-pointer"
                          >
                            <Compass className="w-3 h-3" />
                            Explore Gaps
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              ))
            )}
            {sending && (
              <div className="flex flex-col items-start">
                <div className="max-w-[88%] rounded-xl px-4 py-3 bg-surface-muted border border-border space-y-2">
                  {streamText ? (
                    <SafeMarkdown content={streamText} />
                  ) : (
                    <div className="text-xs text-fg-muted italic">{streamStage || 'Synthesizing…'}</div>
                  )}
                  {liveSources.length > 0 && (
                    <div className="pt-2 border-t border-border text-[11px] text-fg-muted">
                      Grounded in {liveSources.length} retrieved passage(s):{' '}
                      {liveSources.slice(0, 3).map((s, i) => (
                        <span key={`${s.documentId}-${s.chunkId ?? i}`} className="font-mono mr-2">
                          [{s.sourceNumber}] {s.sectionName} p.{s.pageNumber}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
            {!sending && streamTelemetry && (
              <div className="text-[11px] font-mono text-fg-muted">
                Last response: {streamTelemetry.model} · retrieval {streamTelemetry.retrievalMs}ms
                {streamTelemetry.ttftMs != null ? ` · first token ${streamTelemetry.ttftMs}ms` : ''}
              </div>
            )}
            <div ref={endRef} />
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSend();
            }}
            className="p-4 border-t border-border flex items-end gap-2"
          >
            <textarea
              rows={2}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
              placeholder="Ask a question grounded in the selected paper(s)…"
              className="flex-1 resize-none px-3.5 py-2.5 text-sm rounded-lg border border-border-strong bg-surface-muted text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
            />
            {sending ? (
              <Button type="button" variant="outline" onClick={handleStopStream}>
                <Square className="w-3.5 h-3.5" />
                Stop
              </Button>
            ) : (
              <Button type="submit" disabled={!input.trim() || selectedDocIds.length === 0}>
                <Send className="w-4 h-4" />
                Send
              </Button>
            )}
          </form>
        </Panel>
      </div>

      <PageViewerDrawer
        documentId={citationView?.documentId ?? null}
        initialPage={citationView?.pageNumber ?? 1}
        highlightExcerpt={citationView?.excerpt}
        onClose={() => setCitationView(null)}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDeleteConv}
        title="Delete Conversation"
        message="This permanently removes the conversation and all of its messages from your workspace."
        confirmLabel="Delete"
        danger
        loading={deletingConv}
      />
      </div>

      {/* Pure-React Print / PDF Export View (zero window.open, zero raw HTML injection) */}
      <div className="hidden print:block space-y-5 text-black bg-white p-6">
        <div className="border-b pb-3">
          <h1 className="text-xl font-semibold">
            {activeConvData?.conversation?.title || 'NAROKA MIND Research Chat'}
          </h1>
          <p className="text-xs text-gray-600 mt-1">
            NAROKA MIND — Beyond Papers. Into Intelligence. · Exported {new Date().toLocaleString()}
          </p>
        </div>
        {messages.map((msg) => (
          <div key={`print-${msg.id}`} className="border-b pb-3 space-y-2 break-inside-avoid">
            <div className="text-xs font-semibold uppercase tracking-wide text-gray-700">
              {msg.role === 'user' ? 'Researcher' : 'Assistant'}
            </div>
            <div className="text-sm whitespace-pre-wrap">{msg.content}</div>
            {msg.citations && msg.citations.length > 0 && (
              <div className="text-[11px] text-gray-700">
                Sources:{' '}
                {msg.citations
                  .map((c, idx) => `[${idx + 1}] ${c.title} (p.${c.pageNumber})`)
                  .join(' · ')}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
