import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileText,
  Play,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
  Workflow,
  Wrench,
} from 'lucide-react';
import { toast } from 'sonner';
import { PageViewerDrawer } from '../components/PageViewerDrawer.tsx';
import {
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorBanner,
  PageHeader,
  Panel,
  SafeMarkdown,
  Select,
  SkeletonRows,
  Tabs,
  Textarea,
} from '../components/ui.tsx';
import { apiClient } from '../services/api.ts';
import type { DocumentItem } from '../types/research.ts';

interface AgentCapabilitySpec {
  id: string;
  name: string;
  shortRole: string;
  description: string;
  requiredOutputSchema: string;
  permissions: string[];
  reusedServices: string[];
  defaultTimeoutMs: number;
  defaultMaxTokens: number;
}

interface AgentEvidenceRef {
  documentId: number | null;
  sourceType: string;
  title: string;
  pageNumber: number | null;
  sectionName: string | null;
  excerpt: string;
  url: string | null;
  doi: string | null;
  verified: boolean;
}

interface ApprovalGate {
  id: string;
  actionType: string;
  description: string;
  status: 'pending' | 'approved' | 'rejected';
  requestedAt: string;
  decidedAt?: string;
  decisionNote?: string;
}

interface OrchestratorStep {
  stepId: string;
  agentId: string;
  title: string;
  objective: string;
  dependsOn: string[];
  status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped' | 'cancelled';
  attempts: number;
  maxAttempts: number;
  durationMs: number;
  estimatedTokens: number;
  errorMessage: string | null;
  response: {
    summary: string;
    confidence: { score: number; basis: string };
    limitations: string[];
    evidenceReferences: AgentEvidenceRef[];
    executionMeta: { mode: string; reusedServices: string[]; durationMs: number; estimatedTokens: number };
    structuredOutput: Record<string, unknown>;
  } | null;
}

interface OrchestratorTask {
  id: string;
  prompt: string;
  detectedIntent: string;
  language: string;
  scriptMode: string;
  domain: string;
  knowledgeLevel: string;
  citationStyle: string;
  authorizedDocumentIds: number[];
  rejectedDocumentIds: number[];
  status: 'queued' | 'planning' | 'running' | 'awaiting_approval' | 'completed' | 'failed' | 'cancelled';
  progressPercent: number;
  currentStage: string;
  budget: { maxTokens: number; maxDurationMs: number; maxRetriesPerStep: number; maxSteps: number };
  tokensUsedEst: number;
  planRationale: string;
  steps: OrchestratorStep[];
  conflicts: Array<{ id: string; betweenAgents: [string, string]; severity: string; description: string; resolution: string }>;
  approvalGate: ApprovalGate | null;
  finalSynthesis: {
    executiveSummary: string;
    keyFindings: string[];
    citations: AgentEvidenceRef[];
    limitations: string[];
    nextSteps: string[];
  } | null;
  errorMessage: string | null;
  auditLog: Array<{ timestamp: string; actor: string; action: string; detail: string }>;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

interface PlanPreview {
  detectedIntent: string;
  language: string;
  scriptMode: string;
  selectedAgents: string[];
  rationale: string;
  approvalGate: ApprovalGate | null;
  steps: Array<{
    stepId: string;
    agentId: string;
    agentName: string;
    objective: string;
    dependsOn: string[];
    requiredOutputSchema: string;
  }>;
}

interface TasksResponse {
  tasks: OrchestratorTask[];
  counts: { total: number; active: number; awaitingApproval: number; completed: number; failed: number; cancelled: number };
  queue: { activeTasks: number; queuedTasks: number; maxConcurrentTasks: number; registeredAgents: number };
}

interface DynamicAgentToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

interface DynamicAgentToolTraceItem {
  step: number;
  toolName: string;
  arguments: Record<string, unknown>;
  status: 'ok' | 'error' | 'skipped';
  latencyMs: number;
  resultPreview: Record<string, unknown>;
}

interface DynamicAgentRunResult {
  prompt: string;
  answer: string;
  model: string;
  toolsAvailable: string[];
  toolTrace: DynamicAgentToolTraceItem[];
  citations: Array<{
    paper_id: number;
    title: string;
    page: number;
    section?: string | null;
  }>;
  latencyMs: number;
  stepsExecuted: number;
}

function safeHttpUrl(raw?: string | null): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function formatStatusLabel(status: string): string {
  return status.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function statusTextClass(status: string): string {
  switch (status) {
    case 'completed':
      return 'text-emerald-600 dark:text-emerald-400';
    case 'running':
    case 'queued':
    case 'planning':
      return 'text-amber-600 dark:text-amber-400';
    case 'awaiting_approval':
      return 'text-orange-600 dark:text-orange-400';
    case 'failed':
      return 'text-red-600 dark:text-red-400';
    default:
      return 'text-fg-muted';
  }
}

const SAMPLE_PROMPTS = [
  'Run a literature review across my selected papers, verify claims against source pages, and format references in APA.',
  'Extract ML/DL architectures, datasets, and metrics from these papers and flag comparability caveats.',
  'Identify evidence-supported research gaps and author-reported limitations, then draft an introduction outline.',
  'Explain the key concepts in my papers at a beginner level in Telugu mixed script with a short knowledge check.',
];

export function AgentDashboardPage() {
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<'orchestrator' | 'dynamic' | 'agents' | 'history'>('orchestrator');
  const [prompt, setPrompt] = useState('');
  const [selectedDocIds, setSelectedDocIds] = useState<number[]>([]);
  const [citationStyle, setCitationStyle] = useState<'apa' | 'mla' | 'ieee' | 'chicago' | 'harvard' | 'vancouver'>('apa');
  const [knowledgeLevel, setKnowledgeLevel] = useState<'beginner' | 'intermediate' | 'advanced'>('intermediate');
  const [language, setLanguage] = useState('en');
  const [scriptMode, setScriptMode] = useState<'native' | 'transliteration' | 'mixed'>('native');
  const [maxSteps, setMaxSteps] = useState(6);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [planPreview, setPlanPreview] = useState<PlanPreview | null>(null);
  const [planning, setPlanning] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [viewerRef, setViewerRef] = useState<{ documentId: number; pageNumber: number; title: string; excerpt?: string } | null>(null);

  // Dynamic function-calling agent state
  const [dynamicPrompt, setDynamicPrompt] = useState('');
  const [dynamicRunning, setDynamicRunning] = useState(false);
  const [dynamicResult, setDynamicResult] = useState<DynamicAgentRunResult | null>(null);
  const [dynamicError, setDynamicError] = useState<string | null>(null);
  const [expandedTraceStep, setExpandedTraceStep] = useState<number | null>(null);

  const { data: docsData } = useQuery({
    queryKey: ['documents'],
    queryFn: async () => (await apiClient.get<{ documents: DocumentItem[] }>('/documents')).data.documents,
  });
  const readyDocs = useMemo(() => (docsData ?? []).filter((d) => d.status === 'completed'), [docsData]);

  const {
    data: agentsData,
    isLoading: agentsLoading,
    error: agentsError,
  } = useQuery({
    queryKey: ['agent-orchestrator', 'agents'],
    queryFn: async () =>
      (await apiClient.get<{ agents: AgentCapabilitySpec[]; queue: TasksResponse['queue'] }>('/agent-orchestrator/agents')).data,
    staleTime: 5 * 60_000,
  });

  const { data: dynamicToolsData } = useQuery({
    queryKey: ['agent-orchestrator', 'tools'],
    enabled: activeTab === 'dynamic',
    queryFn: async () =>
      (await apiClient.get<{ tools: DynamicAgentToolSpec[] }>('/agent-orchestrator/tools')).data.tools,
    staleTime: 5 * 60_000,
  });

  const {
    data: tasksData,
    isLoading: tasksLoading,
    error: tasksError,
    refetch: refetchTasks,
  } = useQuery({
    queryKey: ['agent-orchestrator', 'tasks'],
    queryFn: async () => (await apiClient.get<TasksResponse>('/agent-orchestrator/tasks')).data,
    refetchInterval: (q) => ((q.state.data?.counts.active ?? 0) > 0 ? 2_500 : false),
  });

  const tasks = tasksData?.tasks ?? [];
  const counts = tasksData?.counts ?? { total: 0, active: 0, awaitingApproval: 0, completed: 0, failed: 0, cancelled: 0 };

  const filteredTasks = useMemo(
    () => (statusFilter === 'all' ? tasks : tasks.filter((t) => t.status === statusFilter)),
    [tasks, statusFilter]
  );

  const selectedTask = useMemo(
    () => tasks.find((t) => t.id === selectedTaskId) ?? filteredTasks[0] ?? tasks[0] ?? null,
    [tasks, filteredTasks, selectedTaskId]
  );

  const toggleDoc = (id: number) => {
    setSelectedDocIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handlePreviewPlan = async () => {
    if (prompt.trim().length < 5) {
      toast.error('Enter a research request of at least 5 characters.');
      return;
    }
    setPlanning(true);
    try {
      const res = await apiClient.post<{ plan: PlanPreview }>('/agent-orchestrator/plan', {
        prompt: prompt.trim(),
        documentIds: selectedDocIds,
        citationStyle,
        knowledgeLevel,
        language,
        scriptMode,
        budget: { maxSteps },
      });
      setPlanPreview(res.data.plan);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not build execution plan.');
    } finally {
      setPlanning(false);
    }
  };

  const handleRunWorkflow = async () => {
    if (prompt.trim().length < 5) {
      toast.error('Enter a research request of at least 5 characters.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiClient.post<{ task: OrchestratorTask; deduplicated: boolean }>('/agent-orchestrator/tasks', {
        prompt: prompt.trim(),
        documentIds: selectedDocIds,
        citationStyle,
        knowledgeLevel,
        language,
        scriptMode,
        budget: { maxSteps },
      });
      setSelectedTaskId(res.data.task.id);
      setPlanPreview(null);
      setActiveTab('history');
      toast.success(
        res.data.deduplicated
          ? 'An identical task is already active — opened existing run.'
          : res.data.task.status === 'awaiting_approval'
            ? 'Workflow paused pending your explicit approval.'
            : 'Multi-agent workflow queued and started.'
      );
      await refetchTasks();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to start agent workflow.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleTaskAction = async (taskId: string, action: 'cancel' | 'retry') => {
    try {
      await apiClient.post(`/agent-orchestrator/tasks/${taskId}/${action}`);
      toast.success(action === 'cancel' ? 'Task cancelled.' : 'Task re-queued for retry.');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['agent-orchestrator', 'tasks'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
      ]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : `Failed to ${action} task.`);
    }
  };

  const handleApproval = async (taskId: string, decision: 'approved' | 'rejected') => {
    try {
      await apiClient.post(`/agent-orchestrator/tasks/${taskId}/approve`, {
        decision,
        note: decision === 'approved' ? 'Explicitly approved in Agent Intelligence Dashboard.' : 'Declined by user.',
      });
      toast.success(decision === 'approved' ? 'Approved — task queued for execution.' : 'Task rejected and cancelled.');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['agent-orchestrator', 'tasks'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
      ]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not record approval decision.');
    }
  };

  const handleDeleteTask = async () => {
    if (!deleteTargetId) return;
    try {
      await apiClient.delete(`/agent-orchestrator/tasks/${deleteTargetId}`);
      if (selectedTaskId === deleteTargetId) setSelectedTaskId(null);
      setDeleteTargetId(null);
      toast.success('Task removed from history.');
      await Promise.all([
        refetchTasks(),
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
      ]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete task.');
    }
  };

  const handleRunDynamicAgent = async () => {
    const trimmed = dynamicPrompt.trim();
    if (trimmed.length < 3) {
      toast.error('Enter a research prompt of at least 3 characters.');
      return;
    }
    setDynamicRunning(true);
    setDynamicError(null);
    setExpandedTraceStep(null);
    try {
      const { data } = await apiClient.post<DynamicAgentRunResult>('/agent-orchestrator/run', {
        prompt: trimmed,
        ...(selectedDocIds.length > 0 ? { documentIds: selectedDocIds } : {}),
      });
      setDynamicResult(data);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['dashboard'] }),
        queryClient.invalidateQueries({ queryKey: ['collections'] }),
        queryClient.invalidateQueries({ queryKey: ['insights'] }),
        queryClient.invalidateQueries({ queryKey: ['documents'] }),
      ]);
      toast.success(`Dynamic agent completed in ${data.stepsExecuted} reasoning step(s).`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Dynamic agent execution failed.';
      setDynamicError(msg);
      toast.error(msg);
    } finally {
      setDynamicRunning(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Agent Intelligence"
        description="Coordinate nine specialized scientific research agents through a central orchestrator with verified provenance, budgets, and approval gates."
        actions={
          <Button variant="secondary" size="sm" onClick={() => void refetchTasks()}>
            <RotateCcw className="h-3.5 w-3.5" />
            Refresh
          </Button>
        }
      />

      {/* Quiet single-row metrics strip (tabular figures, single hairline borders) */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        {[
          { label: 'Agents Available', value: agentsData?.agents.length ?? 9 },
          { label: 'Active Tasks', value: counts.active },
          { label: 'Awaiting Approval', value: counts.awaitingApproval },
          { label: 'Completed', value: counts.completed },
          { label: 'Failed', value: counts.failed },
        ].map((stat) => (
          <div
            key={stat.label}
            className="rounded-xl border border-border bg-surface px-4 py-3"
          >
            <div className="text-xs text-fg-muted">{stat.label}</div>
            <div className="mt-1 text-xl font-semibold text-fg tabular-nums">{stat.value}</div>
          </div>
        ))}
      </div>

      <Tabs
        value={activeTab}
        onChange={(v) => setActiveTab(v as 'orchestrator' | 'dynamic' | 'agents' | 'history')}
        items={[
          {
            value: 'orchestrator',
            label: (
              <span className="inline-flex items-center gap-1.5">
                <Workflow className="h-3.5 w-3.5" />
                Run Workflow
              </span>
            ),
          },
          {
            value: 'dynamic',
            label: (
              <span className="inline-flex items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5" />
                Dynamic Agent
              </span>
            ),
          },
          {
            value: 'history',
            label: (
              <span className="inline-flex items-center gap-1.5 tabular-nums">
                <Clock className="h-3.5 w-3.5" />
                Tasks &amp; Traces ({counts.total})
              </span>
            ),
          },
          {
            value: 'agents',
            label: (
              <span className="inline-flex items-center gap-1.5 tabular-nums">
                <Bot className="h-3.5 w-3.5" />
                Agents ({agentsData?.agents.length ?? 9})
              </span>
            ),
          },
        ]}
      />

      {activeTab === 'orchestrator' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <Panel className="lg:col-span-7 space-y-4">
            <div>
              <h2 className="text-base font-semibold text-fg">Research Request</h2>
              <p className="mt-1 text-xs text-fg-muted">
                Describe a complex multi-step task in plain language. The orchestrator selects the right agents, validates dependencies, and checks evidence before returning a unified result.
              </p>
            </div>

            <Textarea
              rows={4}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Example: Compare methodologies across my selected papers, verify quantitative claims, flag gaps, and format citations in IEEE..."
            />

            <div className="space-y-2">
              <div className="text-xs font-medium text-fg-muted">Quick templates</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {SAMPLE_PROMPTS.map((sample) => (
                  <button
                    key={sample}
                    type="button"
                    onClick={() => setPrompt(sample)}
                    className="text-left rounded-lg border border-border px-3 py-2 text-xs text-fg-muted hover:text-fg hover:border-border-strong transition-colors cursor-pointer"
                  >
                    {sample}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
              <label className="space-y-1 text-xs">
                <span className="text-fg-muted">Citation Style</span>
                <Select value={citationStyle} onChange={(e) => setCitationStyle(e.target.value as typeof citationStyle)}>
                  <option value="apa">APA</option>
                  <option value="mla">MLA</option>
                  <option value="ieee">IEEE</option>
                  <option value="chicago">Chicago</option>
                  <option value="harvard">Harvard</option>
                  <option value="vancouver">Vancouver</option>
                </Select>
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-fg-muted">Explanation Level</span>
                <Select value={knowledgeLevel} onChange={(e) => setKnowledgeLevel(e.target.value as typeof knowledgeLevel)}>
                  <option value="beginner">Beginner</option>
                  <option value="intermediate">Intermediate</option>
                  <option value="advanced">Advanced</option>
                </Select>
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-fg-muted">Language</span>
                <Select value={language} onChange={(e) => setLanguage(e.target.value)}>
                  <option value="en">English</option>
                  <option value="te">Telugu</option>
                  <option value="hi">Hindi</option>
                  <option value="ta">Tamil</option>
                  <option value="kn">Kannada</option>
                  <option value="es">Spanish</option>
                  <option value="fr">French</option>
                  <option value="de">German</option>
                </Select>
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-fg-muted">Script / Max Steps</span>
                <Select
                  value={`${scriptMode}|${maxSteps}`}
                  onChange={(e) => {
                    const [sm, ms] = e.target.value.split('|');
                    setScriptMode(sm as typeof scriptMode);
                    setMaxSteps(Number(ms));
                  }}
                >
                  <option value="native|6">Native · 6 steps</option>
                  <option value="mixed|6">Mixed · 6 steps</option>
                  <option value="transliteration|6">Romanized · 6 steps</option>
                  <option value="native|4">Native · 4 steps</option>
                  <option value="native|9">Native · 9 steps</option>
                </Select>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-border">
              <Button variant="secondary" onClick={() => void handlePreviewPlan()} loading={planning}>
                Preview Plan
              </Button>
              <Button onClick={() => void handleRunWorkflow()} loading={submitting}>
                <Play className="h-3.5 w-3.5" />
                Run Workflow
              </Button>
              <span className="text-xs text-fg-muted tabular-nums ml-auto">
                {selectedDocIds.length} paper{selectedDocIds.length === 1 ? '' : 's'} attached
              </span>
            </div>
          </Panel>

          <div className="lg:col-span-5 space-y-4">
            <Panel className="space-y-3">
              <div>
                <h3 className="text-sm font-semibold text-fg">Attach Library Papers</h3>
                <p className="text-xs text-fg-muted mt-0.5">
                  Every agent only receives passages from papers owned by your account.
                </p>
              </div>
              {readyDocs.length === 0 ? (
                <p className="text-xs text-fg-muted">No completed papers in your library yet. You can still run discovery or learning tasks.</p>
              ) : (
                <div className="max-h-56 overflow-y-auto divide-y divide-border">
                  {readyDocs.map((doc) => {
                    const checked = selectedDocIds.includes(doc.id);
                    return (
                      <label
                        key={doc.id}
                        className="flex items-start gap-2.5 py-2.5 cursor-pointer hover:bg-surface-elevated/60 px-2 rounded-lg"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleDoc(doc.id)}
                          className="mt-0.5 accent-[var(--color-accent,#FF8A24)]"
                        />
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-fg truncate">{doc.title}</div>
                          <div className="text-[11px] text-fg-muted">
                            {doc.publicationYear ?? 'n.d.'} · {doc.pageCount} pages
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              )}
            </Panel>

            {planPreview && (
              <Panel className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-fg">Planned Execution Graph</h3>
                  <span className="text-xs text-fg-muted">{formatStatusLabel(planPreview.detectedIntent)}</span>
                </div>
                <p className="text-xs text-fg-muted">{planPreview.rationale}</p>
                {planPreview.approvalGate && (
                  <div className="rounded-lg border border-orange-500/30 bg-orange-500/10 p-3 text-xs text-orange-700 dark:text-orange-300 flex gap-2">
                    <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
                    <div>
                      <div className="font-semibold">Approval Gate Detected</div>
                      <p className="mt-0.5">{planPreview.approvalGate.description}</p>
                    </div>
                  </div>
                )}
                <ol className="divide-y divide-border text-xs">
                  {planPreview.steps.map((s, idx) => (
                    <li key={s.stepId} className="py-2">
                      <div className="font-medium text-fg tabular-nums">
                        {idx + 1}. {s.agentName}
                      </div>
                      <div className="text-fg-muted">
                        {s.objective}
                        {s.dependsOn.length > 0 && ` · depends on ${s.dependsOn.length} prior step(s)`}
                      </div>
                    </li>
                  ))}
                </ol>
              </Panel>
            )}
          </div>
        </div>
      )}

      {activeTab === 'dynamic' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <div className="lg:col-span-7 space-y-4">
            <Panel className="space-y-4">
              <div>
                <h2 className="text-base font-semibold text-fg">Autonomous Tool-Calling Agent</h2>
                <p className="mt-1 text-xs text-fg-muted">
                  The model dynamically selects and chains live research tools based on your prompt — searching scholarly APIs, inspecting your library, retrieving page-level evidence, comparing papers, or generating a 9-section literature review.
                </p>
              </div>

              <Textarea
                rows={4}
                value={dynamicPrompt}
                onChange={(e) => setDynamicPrompt(e.target.value)}
                placeholder="Example: Search arXiv for recent retrieval-augmented generation papers, check which papers are in my library, and retrieve evidence about evaluation metrics with exact page citations."
              />

              <div className="space-y-2">
                <div className="text-xs font-medium text-fg-muted">Example prompts</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {[
                    'Find recent papers about Explainable AI in Healthcare published since 2023.',
                    'List my collections and library papers, then analyze the first completed paper.',
                    'Find grounded research gaps across my attached papers with source citations.',
                    'Answer what limitations and datasets appear in my attached papers with page citations.',
                  ].map((example) => (
                    <button
                      key={example}
                      type="button"
                      onClick={() => setDynamicPrompt(example)}
                      className="text-left rounded-lg border border-border px-3 py-2 text-xs text-fg-muted hover:text-fg hover:border-border-strong transition-colors cursor-pointer"
                    >
                      {example}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-border">
                <Button onClick={() => void handleRunDynamicAgent()} loading={dynamicRunning} disabled={dynamicPrompt.trim().length < 3}>
                  <Sparkles className="h-3.5 w-3.5" />
                  Run Dynamic Agent
                </Button>
                <span className="text-xs text-fg-muted tabular-nums ml-auto">
                  {selectedDocIds.length} paper{selectedDocIds.length === 1 ? '' : 's'} attached as context
                </span>
              </div>
            </Panel>

            {dynamicError && <ErrorBanner message={dynamicError} onRetry={() => void handleRunDynamicAgent()} />}

            {dynamicResult && (
              <Panel className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
                  <div className="flex items-center gap-2 text-xs font-semibold text-fg">
                    <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                    Agent Synthesis
                  </div>
                  <span className="text-[11px] font-mono text-fg-muted tabular-nums">
                    {dynamicResult.model} · {dynamicResult.stepsExecuted} step(s) · {dynamicResult.toolTrace.length} tool call(s) · {dynamicResult.latencyMs}ms
                  </span>
                </div>

                <div className="text-xs leading-relaxed">
                  <SafeMarkdown content={dynamicResult.answer} />
                </div>

                {dynamicResult.citations.length > 0 && (
                  <div className="space-y-2 border-t border-border pt-3">
                    <div className="text-xs font-semibold text-fg">
                      Grounded Citations ({dynamicResult.citations.length})
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {dynamicResult.citations.map((c, idx) => (
                        <button
                          key={`${c.paper_id}-${c.page}-${idx}`}
                          type="button"
                          onClick={() =>
                            setViewerRef({
                              documentId: c.paper_id,
                              pageNumber: c.page,
                              title: c.title,
                            })
                          }
                          className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-elevated/60 px-2.5 py-1.5 text-[11px] text-fg hover:border-border-strong cursor-pointer"
                        >
                          <FileText className="h-3 w-3 shrink-0 text-fg-muted" />
                          <span className="max-w-[200px] truncate">{c.title}</span>
                          <span className="font-mono text-fg-muted tabular-nums">
                            #{c.paper_id} · p.{c.page}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {dynamicResult.toolTrace.length > 0 && (
                  <div className="space-y-2 border-t border-border pt-3">
                    <div className="text-xs font-semibold text-fg">
                      Tool Execution Trace ({dynamicResult.toolTrace.length})
                    </div>
                    <div className="divide-y divide-border rounded-lg border border-border overflow-hidden">
                      {dynamicResult.toolTrace.map((tr, idx) => {
                        const isOpen = expandedTraceStep === idx;
                        return (
                          <div key={`${tr.step}-${tr.toolName}-${idx}`} className="bg-surface">
                            <button
                              type="button"
                              onClick={() => setExpandedTraceStep(isOpen ? null : idx)}
                              className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left text-xs hover:bg-surface-elevated/50 cursor-pointer"
                            >
                              <span className="inline-flex items-center gap-2 min-w-0">
                                <Wrench className="h-3.5 w-3.5 shrink-0 text-fg-muted" />
                                <span className="font-mono font-medium text-fg truncate">{tr.toolName}</span>
                                <span className="text-[11px] text-fg-muted tabular-nums">step {tr.step}</span>
                              </span>
                              <span className="text-[11px] font-mono tabular-nums shrink-0 flex items-center gap-2">
                                <span
                                  className={
                                    tr.status === 'ok'
                                      ? 'text-emerald-600 dark:text-emerald-400'
                                      : tr.status === 'skipped'
                                        ? 'text-amber-600 dark:text-amber-400'
                                        : 'text-red-600 dark:text-red-400'
                                  }
                                >
                                  {tr.status}
                                </span>
                                <span className="text-fg-muted">{tr.latencyMs}ms</span>
                              </span>
                            </button>
                            {isOpen && (
                              <div className="px-3 pb-3 pt-1 space-y-2 border-t border-border bg-surface-elevated/30 text-[11px]">
                                <div>
                                  <div className="font-medium text-fg-muted mb-1">Arguments</div>
                                  <pre className="overflow-x-auto rounded-md border border-border bg-surface p-2 font-mono text-[10px] text-fg">
                                    {JSON.stringify(tr.arguments, null, 2)}
                                  </pre>
                                </div>
                                <div>
                                  <div className="font-medium text-fg-muted mb-1">Result Preview</div>
                                  <pre className="overflow-x-auto max-h-60 rounded-md border border-border bg-surface p-2 font-mono text-[10px] text-fg">
                                    {JSON.stringify(tr.resultPreview, null, 2)}
                                  </pre>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </Panel>
            )}
          </div>

          <div className="lg:col-span-5 space-y-4">
            <Panel className="space-y-3">
              <div>
                <h3 className="text-sm font-semibold text-fg">Attach Library Papers (Optional)</h3>
                <p className="text-xs text-fg-muted mt-0.5">
                  Attached paper IDs are passed as context hints for retrieval, comparison, and review tools.
                </p>
              </div>
              {readyDocs.length === 0 ? (
                <p className="text-xs text-fg-muted">No completed papers yet. The agent can still search external scholarly indexes.</p>
              ) : (
                <div className="max-h-52 overflow-y-auto divide-y divide-border">
                  {readyDocs.map((doc) => {
                    const checked = selectedDocIds.includes(doc.id);
                    return (
                      <label
                        key={doc.id}
                        className="flex items-start gap-2.5 py-2 cursor-pointer hover:bg-surface-elevated/60 px-2 rounded-lg"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleDoc(doc.id)}
                          className="mt-0.5 accent-[var(--color-accent,#FF8A24)]"
                        />
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-fg truncate">{doc.title}</div>
                          <div className="text-[11px] text-fg-muted tabular-nums">
                            #{doc.id} · {doc.publicationYear ?? 'n.d.'} · {doc.pageCount}p
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              )}
            </Panel>

            <Panel className="space-y-3">
              <div>
                <h3 className="text-sm font-semibold text-fg">
                  Registered Tools ({dynamicToolsData?.length ?? 9})
                </h3>
                <p className="text-xs text-fg-muted mt-0.5">
                  Exposed via function-calling schemas with strict user isolation, Zod validation, and timeouts.
                </p>
              </div>
              <ul className="divide-y divide-border text-xs">
                {(dynamicToolsData ?? []).map((tool) => (
                  <li key={tool.name} className="py-2 space-y-0.5">
                    <div className="font-mono font-medium text-fg text-[11px]">{tool.name}</div>
                    <p className="text-[11px] text-fg-muted leading-snug">{tool.description}</p>
                  </li>
                ))}
              </ul>
            </Panel>
          </div>
        </div>
      )}

      {activeTab === 'agents' && (
        <>
          {agentsError && <ErrorBanner message="Failed to load specialized agent catalog." />}
          {agentsLoading ? (
            <SkeletonRows rows={6} />
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {(agentsData?.agents ?? []).map((agent) => (
                <Panel key={agent.id} className="flex flex-col justify-between gap-3">
                  <div className="space-y-1.5">
                    <h3 className="text-sm font-semibold text-fg">{agent.name}</h3>
                    <div className="text-xs text-fg-muted">{agent.shortRole}</div>
                    <p className="text-xs text-fg-muted leading-relaxed pt-1">{agent.description}</p>
                  </div>
                  <div className="space-y-1 pt-2 border-t border-border text-[11px] text-fg-muted">
                    <div>
                      <span className="font-medium text-fg">Reuses:</span> {agent.reusedServices.join(' · ')}
                    </div>
                    <div className="tabular-nums">
                      <span className="font-medium text-fg">Limits:</span> {Math.round(agent.defaultTimeoutMs / 1000)}s timeout · {agent.defaultMaxTokens.toLocaleString()} max tokens
                    </div>
                  </div>
                </Panel>
              ))}
            </div>
          )}
        </>
      )}

      {activeTab === 'history' && (
        <div className="space-y-4">
          {tasksError && <ErrorBanner message="Failed to load agent tasks." />}

          <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg border border-border bg-surface w-fit">
            {[
              { id: 'all', label: `All (${counts.total})` },
              { id: 'running', label: `Active (${counts.active})` },
              { id: 'awaiting_approval', label: `Approval (${counts.awaitingApproval})` },
              { id: 'completed', label: `Completed (${counts.completed})` },
              { id: 'failed', label: `Failed (${counts.failed})` },
            ].map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setStatusFilter(f.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  statusFilter === f.id ? 'bg-surface-elevated text-fg' : 'text-fg-muted hover:text-fg'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          {tasksLoading ? (
            <SkeletonRows rows={6} />
          ) : filteredTasks.length === 0 ? (
            <EmptyState
              icon={<Workflow className="h-6 w-6" />}
              title="No agent workflows yet"
              description="Submit a research goal in Run Workflow to coordinate discovery, review, verification, writing, citation, or tutoring agents."
              action={
                <Button size="sm" onClick={() => setActiveTab('orchestrator')}>
                  Create First Workflow
                </Button>
              }
            />
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              {/* Task List */}
              <div className="lg:col-span-5 space-y-2">
                {filteredTasks.map((t) => {
                  const active = selectedTask?.id === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setSelectedTaskId(t.id)}
                      className={`w-full text-left rounded-xl border px-4 py-3 transition-colors cursor-pointer ${
                        active ? 'border-border-strong bg-surface-elevated' : 'border-border bg-surface hover:border-border-strong'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className={`font-medium ${statusTextClass(t.status)}`}>
                          {formatStatusLabel(t.status)}
                        </span>
                        <span className="text-fg-muted tabular-nums">
                          {t.steps.length} agents · {t.progressPercent}%
                        </span>
                      </div>
                      <div className="mt-1 text-sm font-medium text-fg line-clamp-2">{t.prompt}</div>
                      <div className="mt-1.5 text-[11px] text-fg-muted tabular-nums">
                        {t.language.toUpperCase()} · {t.tokensUsedEst.toLocaleString()} est. tokens · {new Date(t.createdAt).toLocaleString()}
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Selected Task Trace */}
              {selectedTask && (
                <Panel className="lg:col-span-7 space-y-5">
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 text-xs">
                        <span className={`font-semibold ${statusTextClass(selectedTask.status)}`}>
                          {formatStatusLabel(selectedTask.status)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="text-fg-muted tabular-nums">{selectedTask.progressPercent}%</span>
                        <span aria-hidden="true">·</span>
                        <span className="text-fg-muted tabular-nums">
                          {selectedTask.tokensUsedEst.toLocaleString()} / {selectedTask.budget.maxTokens.toLocaleString()} tokens
                        </span>
                      </div>
                      <h3 className="text-sm font-semibold text-fg">{selectedTask.prompt}</h3>
                      <p className="text-xs text-fg-muted">{selectedTask.planRationale}</p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {(selectedTask.status === 'running' || selectedTask.status === 'queued') && (
                        <Button size="sm" variant="secondary" onClick={() => void handleTaskAction(selectedTask.id, 'cancel')}>
                          <Square className="h-3.5 w-3.5" />
                          Cancel
                        </Button>
                      )}
                      {(selectedTask.status === 'failed' || selectedTask.status === 'cancelled') &&
                        selectedTask.approvalGate?.status !== 'pending' && (
                          <Button size="sm" variant="secondary" onClick={() => void handleTaskAction(selectedTask.id, 'retry')}>
                            <RotateCcw className="h-3.5 w-3.5" />
                            Retry
                          </Button>
                        )}
                      <Button size="sm" variant="ghost" onClick={() => setDeleteTargetId(selectedTask.id)}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>

                  {/* Progress Bar */}
                  <div className="h-1.5 w-full rounded-full bg-surface-elevated overflow-hidden">
                    <div
                      className="h-full bg-emerald-500 transition-transform origin-left duration-300"
                      style={{ transform: `scaleX(${Math.max(0.02, selectedTask.progressPercent / 100)})` }}
                    />
                  </div>

                  {/* Approval Gate */}
                  {selectedTask.approvalGate && selectedTask.approvalGate.status === 'pending' && (
                    <div className="rounded-xl border border-orange-500/40 bg-orange-500/10 p-4 space-y-3">
                      <div className="flex items-start gap-2.5 text-xs text-orange-800 dark:text-orange-200">
                        <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
                        <div>
                          <div className="font-semibold">Explicit Approval Required</div>
                          <p className="mt-0.5">{selectedTask.approvalGate.description}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <Button size="sm" onClick={() => void handleApproval(selectedTask.id, 'approved')}>
                          Approve & Run
                        </Button>
                        <Button size="sm" variant="secondary" onClick={() => void handleApproval(selectedTask.id, 'rejected')}>
                          Decline
                        </Button>
                      </div>
                    </div>
                  )}

                  {/* Conflict Alerts */}
                  {selectedTask.conflicts.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-xs font-semibold text-fg">Cross-Agent Checks & Conflicts</div>
                      {selectedTask.conflicts.map((c) => (
                        <div key={c.id} className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-fg flex gap-2">
                          <AlertTriangle className="h-3.5 w-3.5 text-amber-500 shrink-0 mt-0.5" />
                          <div>
                            <div className="font-medium">{c.description}</div>
                            <div className="text-fg-muted mt-0.5">{c.resolution}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Unified Final Synthesis */}
                  {selectedTask.finalSynthesis && (
                    <div className="space-y-2 border-b border-border pb-4">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-fg">
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                        Unified Synthesis
                      </div>
                      <p className="text-xs text-fg leading-relaxed">{selectedTask.finalSynthesis.executiveSummary}</p>
                      <ul className="space-y-1 text-xs text-fg-muted list-disc list-inside">
                        {selectedTask.finalSynthesis.keyFindings.map((f, i) => (
                          <li key={i}>{f}</li>
                        ))}
                      </ul>
                      {selectedTask.finalSynthesis.limitations.length > 0 && (
                        <div className="pt-2 text-xs text-fg-muted space-y-1">
                          <div className="font-medium text-fg">Limitations & Notes</div>
                          {selectedTask.finalSynthesis.limitations.map((l, i) => (
                            <div key={i}>· {l}</div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Step-by-step Agent Execution Details */}
                  <div className="space-y-2.5">
                    <div className="text-xs font-semibold text-fg">Agent Execution Steps</div>
                    <div className="divide-y divide-border">
                      {selectedTask.steps.map((step, i) => (
                        <div key={step.stepId} className="py-3 space-y-1.5">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-medium text-fg tabular-nums">
                              {i + 1}. {step.title}
                            </span>
                            <span className={`${statusTextClass(step.status)} tabular-nums`}>
                              {formatStatusLabel(step.status)} · {step.durationMs}ms · {step.estimatedTokens} tok
                            </span>
                          </div>
                          {step.errorMessage && (
                            <div className="text-xs text-red-600 dark:text-red-400">{step.errorMessage}</div>
                          )}
                          {step.response && (
                            <>
                              <p className="text-xs text-fg-muted">{step.response.summary}</p>
                              <div className="text-[11px] text-fg-muted tabular-nums">
                                Confidence: {Math.round(step.response.confidence.score * 100)}% ({step.response.confidence.basis}) · Mode: {step.response.executionMeta.mode.replace(/_/g, ' ')}
                              </div>
                              {typeof step.response.structuredOutput.draftText === 'string' && (
                                <div className="mt-2 rounded-lg border border-border bg-surface-elevated/40 p-3 text-xs">
                                  <SafeMarkdown content={step.response.structuredOutput.draftText} />
                                </div>
                              )}
                              {typeof step.response.structuredOutput.explanation === 'string' && (
                                <div className="mt-2 rounded-lg border border-border bg-surface-elevated/40 p-3 text-xs">
                                  <SafeMarkdown content={step.response.structuredOutput.explanation} />
                                </div>
                              )}
                              {Array.isArray(step.response.structuredOutput.formattedReferences) &&
                                step.response.structuredOutput.formattedReferences.length > 0 && (
                                  <ol className="mt-2 space-y-1 text-[11px] text-fg-muted list-decimal list-inside">
                                    {(step.response.structuredOutput.formattedReferences as string[]).map((ref, ri) => (
                                      <li key={ri}>{ref}</li>
                                    ))}
                                  </ol>
                                )}
                            </>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Evidence & Citations */}
                  {selectedTask.finalSynthesis && selectedTask.finalSynthesis.citations.length > 0 && (
                    <div className="space-y-2 border-t border-border pt-4">
                      <div className="text-xs font-semibold text-fg">
                        Evidence & Citations ({selectedTask.finalSynthesis.citations.length})
                      </div>
                      <div className="divide-y divide-border text-xs">
                        {selectedTask.finalSynthesis.citations.slice(0, 12).map((ref, idx) => {
                          const extUrl = safeHttpUrl(ref.url);
                          return (
                            <div key={idx} className="py-2 flex items-start justify-between gap-3">
                              <div className="min-w-0">
                                <div className="font-medium text-fg truncate">
                                  {ref.title}
                                  {ref.pageNumber ? ` · p.${ref.pageNumber}` : ''}
                                </div>
                                <div className="text-fg-muted line-clamp-2">{ref.excerpt}</div>
                                <div className="text-[11px] text-fg-muted mt-0.5">
                                  {ref.verified ? 'Verified source' : 'Metadata/source needs review'}
                                  {ref.doi ? ` · DOI: ${ref.doi}` : ''}
                                </div>
                              </div>
                              {ref.documentId ? (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() =>
                                    setViewerRef({
                                      documentId: ref.documentId!,
                                      pageNumber: ref.pageNumber ?? 1,
                                      title: ref.title,
                                      excerpt: ref.excerpt,
                                    })
                                  }
                                >
                                  <FileText className="h-3.5 w-3.5" />
                                  Open
                                </Button>
                              ) : extUrl ? (
                                <a
                                  href={extUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 text-xs text-fg-muted hover:text-fg shrink-0"
                                >
                                  <ExternalLink className="h-3.5 w-3.5" />
                                  Link
                                </a>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Audit Trail */}
                  <div className="space-y-1.5 border-t border-border pt-4">
                    <div className="text-xs font-semibold text-fg">Audit Trail</div>
                    <div className="max-h-40 overflow-y-auto space-y-1 text-[11px] text-fg-muted font-mono tabular-nums">
                      {selectedTask.auditLog.map((ev, idx) => (
                        <div key={idx}>
                          {new Date(ev.timestamp).toLocaleTimeString()} · {ev.actor} · {ev.action}: {ev.detail}
                        </div>
                      ))}
                    </div>
                  </div>
                </Panel>
              )}
            </div>
          )}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTargetId)}
        title="Delete Agent Task"
        message="This removes the task trace and audit log from your history permanently."
        confirmLabel="Delete"
        danger
        onClose={() => setDeleteTargetId(null)}
        onConfirm={() => void handleDeleteTask()}
      />

      {viewerRef && (
        <PageViewerDrawer
          documentId={viewerRef.documentId}
          initialPage={viewerRef.pageNumber}
          highlightExcerpt={viewerRef.excerpt}
          onClose={() => setViewerRef(null)}
        />
      )}
    </div>
  );
}
