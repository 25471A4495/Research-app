import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  Compass,
  Copy,
  Cpu,
  FileCheck2,
  FileSearch,
  GitCompare,
  Globe,
  HelpCircle,
  Keyboard,
  LayoutDashboard,
  Library,
  Lightbulb,
  MessageSquare,
  RotateCcw,
  Search,
  Server,
  Settings,
  ShieldCheck,
  Terminal,
  Upload,
  UserCheck,
  Wrench,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  FAQ_ITEMS,
  MODULE_GUIDES,
  PDF_TUTORIAL_STEPS,
  PRACTICAL_EXAMPLES,
  PROCESSING_PIPELINE_DIAGRAM,
  SHORTCUTS,
  TROUBLESHOOTING_ITEMS,
  WORKFLOW_STAGES,
  type HelpSectionId,
  type ModuleGuide,
} from '../data/helpGuideData.ts';
import { Button, EmptyState, PageHeader, Panel } from '../components/ui.tsx';
import { cn } from '../utils/format.ts';

const MODULE_ICONS: Record<ModuleGuide['iconKey'], typeof LayoutDashboard> = {
  dashboard: LayoutDashboard,
  discovery: Globe,
  library: Library,
  upload: Upload,
  analysis: FileSearch,
  chat: MessageSquare,
  evidence: ShieldCheck,
  web: Search,
  ml: Cpu,
  compare: GitCompare,
  gaps: Compass,
  review: FileCheck2,
  agent: Bot,
  mcp: Terminal,
  settings: Settings,
};

const SECTION_TABS: Array<{ id: HelpSectionId; label: string; icon: typeof BookOpen }> = [
  { id: 'overview', label: 'Overview & Workflow', icon: LayoutDashboard },
  { id: 'tutorial', label: 'PDF-to-Review Tutorial', icon: BookOpen },
  { id: 'modules', label: 'Module Guides (15)', icon: Compass },
  { id: 'examples', label: 'Copyable Examples', icon: Copy },
  { id: 'faq', label: 'FAQ', icon: HelpCircle },
  { id: 'troubleshooting', label: 'Troubleshooting', icon: Wrench },
];

const OWNER_META = {
  user: { label: 'User Action', cls: 'text-info border-info/30 bg-info-subtle' },
  backend: { label: 'Admin / Backend', cls: 'text-warning border-warning/30 bg-warning-subtle' },
  both: { label: 'User or Admin', cls: 'text-fg-secondary border-border bg-surface-muted' },
} as const;

export function HelpPage() {
  const navigate = useNavigate();

  const [activeSection, setActiveSection] = useState<HelpSectionId>('overview');
  const [selectedModuleId, setSelectedModuleId] = useState<string>(MODULE_GUIDES[0].id);
  const [searchQuery, setSearchQuery] = useState('');
  const [openFaqIds, setOpenFaqIds] = useState<Set<string>>(() => new Set([FAQ_ITEMS[0].id]));
  const [copiedText, setCopiedText] = useState<string | null>(null);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedText(text);
      toast.success('Copied example prompt.');
      setTimeout(() => {
        setCopiedText((prev) => (prev === text ? null : prev));
      }, 1800);
    } catch {
      toast.error('Could not copy automatically — please select and copy the text.');
    }
  };

  const handleRestartOnboarding = () => {
    try {
      localStorage.removeItem('nm_onboarding_dismissed');
    } catch {
      // ignore storage restrictions
    }
    toast.success('Onboarding checklist restored on Overview.');
    navigate('/');
  };

  const toggleFaq = (id: string) => {
    setOpenFaqIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const openModuleGuide = (moduleId: string) => {
    setSelectedModuleId(moduleId);
    setActiveSection('modules');
    setSearchQuery('');
  };

  // Filtered search results across all documentation sections
  const filtered = useMemo(() => {
    if (!normalizedQuery) {
      return {
        modules: MODULE_GUIDES,
        tutorial: PDF_TUTORIAL_STEPS,
        examples: PRACTICAL_EXAMPLES,
        faqs: FAQ_ITEMS,
        troubleshooting: TROUBLESHOOTING_ITEMS,
        totalMatches: 0,
      };
    }

    const matches = (...fields: Array<string | string[] | undefined>) =>
      fields.some((f) => {
        if (!f) return false;
        if (Array.isArray(f)) return f.some((item) => item.toLowerCase().includes(normalizedQuery));
        return f.toLowerCase().includes(normalizedQuery);
      });

    const modules = MODULE_GUIDES.filter((m) =>
      matches(
        m.title,
        m.sidebarLocation,
        m.whatIsIt,
        m.whyUseIt,
        m.whereToFind,
        m.steps,
        m.inputNeeded,
        m.whatHappensOnClick,
        m.expectedOutput,
        m.whatNext,
        m.commonMistakes,
        m.examples,
        m.tip,
        m.warning
      )
    );
    const tutorial = PDF_TUTORIAL_STEPS.filter((t) =>
      matches(t.title, t.purpose, t.instructions, t.expectedResult, t.tip)
    );
    const examples = PRACTICAL_EXAMPLES.map((g) => ({
      ...g,
      prompts: matches(g.moduleTitle, g.description)
        ? g.prompts
        : g.prompts.filter((p) => p.toLowerCase().includes(normalizedQuery)),
    })).filter((g) => g.prompts.length > 0);
    const faqs = FAQ_ITEMS.filter((f) => matches(f.category, f.question, f.answer));
    const troubleshooting = TROUBLESHOOTING_ITEMS.filter((t) =>
      matches(t.title, t.symptom, t.userActions, t.backendActions)
    );

    return {
      modules,
      tutorial,
      examples,
      faqs,
      troubleshooting,
      totalMatches:
        modules.length +
        tutorial.length +
        examples.reduce((sum, g) => sum + g.prompts.length, 0) +
        faqs.length +
        troubleshooting.length,
    };
  }, [normalizedQuery]);

  const currentModuleIndex = Math.max(
    0,
    MODULE_GUIDES.findIndex((m) => m.id === selectedModuleId)
  );
  const currentModule = MODULE_GUIDES[currentModuleIndex];
  const prevModule = currentModuleIndex > 0 ? MODULE_GUIDES[currentModuleIndex - 1] : null;
  const nextModule =
    currentModuleIndex < MODULE_GUIDES.length - 1 ? MODULE_GUIDES[currentModuleIndex + 1] : null;
  const CurrentModuleIcon = MODULE_ICONS[currentModule.iconKey];

  return (
    <div className="space-y-6 max-w-6xl">
      <PageHeader
        title="Help & Support"
        description="Welcome to NAROKA MIND — a complete beginner-friendly user guide, step-by-step PDF workflow tutorial, module documentation, copyable prompts, FAQs, and troubleshooting."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setActiveSection('tutorial');
                setSearchQuery('');
              }}
            >
              <BookOpen className="w-3.5 h-3.5" />
              Getting Started Tutorial
            </Button>
            <Button variant="secondary" size="sm" onClick={handleRestartOnboarding}>
              <RotateCcw className="w-3.5 h-3.5" />
              Restart Onboarding
            </Button>
          </div>
        }
      />

      {/* Global Search Bar */}
      <Panel className="p-4 space-y-3">
        <div className="relative">
          <Search className="w-4 h-4 text-fg-muted absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search guides, steps, examples, FAQs, or errors (e.g., PDF upload, citations, OCR, quota, MCP)…"
            aria-label="Search Help & Support documentation"
            className="w-full pl-10 pr-10 py-2.5 rounded-lg border border-border-strong bg-bg text-sm text-fg placeholder:text-fg-muted focus:outline-none focus:ring-2 focus:ring-focus"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Clear search"
              className="absolute right-3 top-1/2 -translate-y-1/2 text-fg-muted hover:text-fg p-0.5 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Section Tabs */}
        <div className="flex flex-wrap gap-1 border-b border-border pb-px -mb-1">
          {SECTION_TABS.map(({ id, label, icon: Icon }) => {
            const count =
              normalizedQuery && id !== 'overview'
                ? id === 'tutorial'
                  ? filtered.tutorial.length
                  : id === 'modules'
                    ? filtered.modules.length
                    : id === 'examples'
                      ? filtered.examples.reduce((s, g) => s + g.prompts.length, 0)
                      : id === 'faq'
                        ? filtered.faqs.length
                        : filtered.troubleshooting.length
                : null;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveSection(id)}
                className={cn(
                  'inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border-b-2 transition-colors cursor-pointer whitespace-nowrap',
                  activeSection === id && !normalizedQuery
                    ? 'border-primary text-primary-text'
                    : 'border-transparent text-fg-secondary hover:text-fg'
                )}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{label}</span>
                {count !== null && (
                  <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-surface-muted text-fg">
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </Panel>

      {/* UNIFIED SEARCH RESULTS */}
      {normalizedQuery ? (
        <div className="space-y-5">
          <div className="flex items-center justify-between text-xs text-fg-secondary">
            <span>
              Found <strong className="text-fg font-semibold">{filtered.totalMatches}</strong>{' '}
              result{filtered.totalMatches === 1 ? '' : 's'} for &ldquo;{searchQuery.trim()}&rdquo;
            </span>
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="text-primary-text hover:underline cursor-pointer"
            >
              Clear search
            </button>
          </div>

          {filtered.totalMatches === 0 ? (
            <Panel className="p-8">
              <EmptyState
                icon={<Search className="w-5 h-5" />}
                title="No matching guide entries"
                description="Try broader keywords such as upload, chat, citations, OCR, comparison, quota, or settings."
                action={
                  <Button variant="outline" size="sm" onClick={() => setSearchQuery('')}>
                    Reset Search
                  </Button>
                }
              />
            </Panel>
          ) : (
            <div className="space-y-5">
              {filtered.modules.length > 0 && (
                <Panel className="p-5 space-y-3">
                  <h2 className="font-display text-sm font-semibold text-fg">
                    Module Guides ({filtered.modules.length})
                  </h2>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {filtered.modules.map((m) => {
                      const Icon = MODULE_ICONS[m.iconKey];
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => openModuleGuide(m.id)}
                          className="text-left p-3.5 rounded-lg border border-border bg-bg hover:border-border-strong transition-colors cursor-pointer space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-2 text-xs font-semibold text-fg">
                              <Icon className="w-4 h-4 text-primary shrink-0" />
                              {m.title}
                            </span>
                            <ChevronRight className="w-3.5 h-3.5 text-fg-muted shrink-0" />
                          </div>
                          <p className="text-[11px] text-fg-muted">{m.sidebarLocation}</p>
                          <p className="text-xs text-fg-secondary line-clamp-2">{m.whatIsIt}</p>
                        </button>
                      );
                    })}
                  </div>
                </Panel>
              )}

              {filtered.tutorial.length > 0 && (
                <Panel className="p-5 space-y-3">
                  <h2 className="font-display text-sm font-semibold text-fg">
                    PDF-to-Review Tutorial ({filtered.tutorial.length})
                  </h2>
                  <div className="space-y-2.5">
                    {filtered.tutorial.map((t) => (
                      <div
                        key={t.step}
                        className="p-3.5 rounded-lg border border-border bg-bg flex items-start justify-between gap-3"
                      >
                        <div className="space-y-1">
                          <div className="text-xs font-semibold text-fg">
                            Step {t.step}: {t.title}
                          </div>
                          <p className="text-xs text-fg-secondary">{t.instructions}</p>
                        </div>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setActiveSection('tutorial');
                            setSearchQuery('');
                          }}
                        >
                          View
                        </Button>
                      </div>
                    ))}
                  </div>
                </Panel>
              )}

              {filtered.examples.length > 0 && (
                <Panel className="p-5 space-y-3">
                  <h2 className="font-display text-sm font-semibold text-fg">Copyable Examples</h2>
                  <div className="space-y-2">
                    {filtered.examples.flatMap((g) =>
                      g.prompts.map((prompt) => (
                        <div
                          key={`${g.id}-${prompt}`}
                          className="p-3 rounded-lg border border-border bg-bg flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <div className="text-[11px] text-fg-muted">{g.moduleTitle}</div>
                            <div className="text-xs text-fg">{prompt}</div>
                          </div>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => void handleCopy(prompt)}
                          >
                            {copiedText === prompt ? (
                              <Check className="w-3.5 h-3.5 text-success" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                            Copy
                          </Button>
                        </div>
                      ))
                    )}
                  </div>
                </Panel>
              )}

              {filtered.faqs.length > 0 && (
                <Panel className="p-5 space-y-3">
                  <h2 className="font-display text-sm font-semibold text-fg">
                    FAQs ({filtered.faqs.length})
                  </h2>
                  <div className="space-y-2.5">
                    {filtered.faqs.map((faq) => (
                      <div key={faq.id} className="p-3.5 rounded-lg border border-border bg-bg space-y-1">
                        <div className="text-xs font-semibold text-fg">{faq.question}</div>
                        <p className="text-xs text-fg-secondary leading-relaxed">{faq.answer}</p>
                      </div>
                    ))}
                  </div>
                </Panel>
              )}

              {filtered.troubleshooting.length > 0 && (
                <Panel className="p-5 space-y-3">
                  <h2 className="font-display text-sm font-semibold text-fg">
                    Troubleshooting ({filtered.troubleshooting.length})
                  </h2>
                  <div className="space-y-2.5">
                    {filtered.troubleshooting.map((item) => (
                      <div
                        key={item.id}
                        className="p-3.5 rounded-lg border border-border bg-bg flex items-start justify-between gap-3"
                      >
                        <div className="space-y-1">
                          <div className="text-xs font-semibold text-fg">{item.title}</div>
                          <p className="text-xs text-fg-secondary">{item.symptom}</p>
                        </div>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setActiveSection('troubleshooting');
                            setSearchQuery('');
                          }}
                        >
                          Fix
                        </Button>
                      </div>
                    ))}
                  </div>
                </Panel>
              )}
            </div>
          )}
        </div>
      ) : null}

      {/* SECTION 1: OVERVIEW & WORKFLOW */}
      {!normalizedQuery && activeSection === 'overview' && (
        <div className="space-y-6">
          <Panel className="p-6 space-y-4">
            <div className="space-y-1.5">
              <h2 className="font-display text-lg font-semibold text-fg">
                Welcome to NAROKA MIND
              </h2>
              <p className="text-sm text-fg-secondary leading-relaxed max-w-3xl">
                NAROKA MIND helps you discover, upload, read, verify, compare, and synthesize
                academic research papers in one private workspace. Every AI summary, chat answer,
                and evidence lookup is designed to trace back to real retrieved passages and page
                numbers — and to clearly warn you when evidence is missing instead of guessing.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
              <button
                type="button"
                onClick={() => setActiveSection('tutorial')}
                className="text-left p-4 rounded-xl border border-border bg-bg hover:border-border-strong transition-colors cursor-pointer space-y-1.5"
              >
                <BookOpen className="w-5 h-5 text-primary" />
                <div className="text-sm font-semibold text-fg">12-Step PDF Tutorial</div>
                <p className="text-xs text-fg-secondary leading-relaxed">
                  New here? Follow the beginner walkthrough from uploading your first PDF to drafting a literature review.
                </p>
                <div className="text-xs font-medium text-primary-text inline-flex items-center gap-1 pt-1">
                  Start tutorial <ArrowRight className="w-3.5 h-3.5" />
                </div>
              </button>

              <button
                type="button"
                onClick={() => setActiveSection('modules')}
                className="text-left p-4 rounded-xl border border-border bg-bg hover:border-border-strong transition-colors cursor-pointer space-y-1.5"
              >
                <Compass className="w-5 h-5 text-primary" />
                <div className="text-sm font-semibold text-fg">15 Module Guides</div>
                <p className="text-xs text-fg-secondary leading-relaxed">
                  Detailed step-by-step instructions, inputs, expected outputs, mistakes to avoid, and examples for every tool.
                </p>
                <div className="text-xs font-medium text-primary-text inline-flex items-center gap-1 pt-1">
                  Browse modules <ArrowRight className="w-3.5 h-3.5" />
                </div>
              </button>

              <button
                type="button"
                onClick={() => setActiveSection('troubleshooting')}
                className="text-left p-4 rounded-xl border border-border bg-bg hover:border-border-strong transition-colors cursor-pointer space-y-1.5"
              >
                <Wrench className="w-5 h-5 text-primary" />
                <div className="text-sm font-semibold text-fg">Troubleshooting & FAQ</div>
                <p className="text-xs text-fg-secondary leading-relaxed">
                  Fix upload errors, missing evidence, quota limits, timeouts, and sign-in issues quickly.
                </p>
                <div className="text-xs font-medium text-primary-text inline-flex items-center gap-1 pt-1">
                  Open fixes <ArrowRight className="w-3.5 h-3.5" />
                </div>
              </button>
            </div>
          </Panel>

          {/* Complete 11-stage Research Workflow Diagram */}
          <Panel className="p-6 space-y-4">
            <div>
              <h2 className="font-display text-base font-semibold text-fg">
                Complete Research Workflow
              </h2>
              <p className="text-xs text-fg-secondary mt-0.5">
                Click any stage to jump directly to that module in NAROKA MIND.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {WORKFLOW_STAGES.map((stage, idx) => (
                <div key={stage.step} className="flex items-stretch gap-2">
                  <button
                    type="button"
                    onClick={() => navigate(stage.route)}
                    className="flex-1 text-left p-3.5 rounded-lg border border-border bg-bg hover:border-primary/50 hover:bg-surface-hover transition-colors cursor-pointer space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[11px] font-semibold text-primary-text">
                        {String(stage.step).padStart(2, '0')}
                      </span>
                      <ArrowRight className="w-3.5 h-3.5 text-fg-muted" />
                    </div>
                    <div className="text-xs font-semibold text-fg leading-snug">{stage.label}</div>
                    <div className="text-[11px] text-fg-muted">{stage.summary}</div>
                  </button>
                  {idx < WORKFLOW_STAGES.length - 1 && (
                    <span className="hidden lg:flex items-center text-fg-muted text-xs select-none" aria-hidden="true">
                      →
                    </span>
                  )}
                </div>
              ))}
            </div>
          </Panel>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Keyboard Shortcuts */}
            <Panel className="lg:col-span-7 p-6 space-y-4">
              <div className="flex items-center gap-2">
                <Keyboard className="w-4 h-4 text-primary" />
                <h2 className="font-display text-base font-semibold text-fg">Keyboard Shortcuts</h2>
              </div>
              <div className="divide-y divide-border">
                {SHORTCUTS.map((s) => (
                  <div key={s.keys} className="py-3 flex items-center justify-between gap-4">
                    <span className="text-xs text-fg-secondary">{s.description}</span>
                    <kbd className="px-2 py-1 rounded-md bg-surface-muted border border-border font-mono text-[11px] text-fg whitespace-nowrap shrink-0">
                      {s.keys}
                    </kbd>
                  </div>
                ))}
              </div>
            </Panel>

            {/* Privacy, Storage & Support */}
            <Panel className="lg:col-span-5 p-6 space-y-4">
              <div className="space-y-1">
                <h2 className="font-display text-base font-semibold text-fg">
                  Privacy, Diagnostics & Support
                </h2>
                <p className="text-xs text-fg-secondary leading-relaxed">
                  No public support email inbox is registered on this deployment yet. Use the built-in health and settings pages below to inspect live status.
                </p>
              </div>

              <div className="space-y-2.5">
                <div className="flex items-start gap-2.5 text-fg-secondary">
                  <ShieldCheck className="w-4 h-4 text-success mt-0.5 shrink-0" />
                  <span className="text-xs leading-relaxed">
                    Your papers, embeddings, analyses, and saved insights are strictly scoped to your authenticated Google account.
                  </span>
                </div>
                <div className="flex items-start gap-2.5 text-fg-secondary">
                  <Cloud className="w-4 h-4 text-info mt-0.5 shrink-0" />
                  <span className="text-xs leading-relaxed">
                    Private Google Cloud Storage is enabled when <code className="font-mono">GCS_BUCKET_NAME</code> is configured on the server.
                  </span>
                </div>
              </div>

              <div className="pt-1 flex flex-col gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="justify-between"
                  onClick={() => navigate('/integrations')}
                >
                  <span className="inline-flex items-center gap-2">
                    <Globe className="w-4 h-4 text-primary" />
                    Discovery & Service Health
                  </span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="justify-between"
                  onClick={() => navigate('/performance')}
                >
                  <span className="inline-flex items-center gap-2">
                    <Activity className="w-4 h-4 text-primary" />
                    Performance & Evaluation Suite
                  </span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="justify-between"
                  onClick={() => navigate('/contact')}
                >
                  <span className="inline-flex items-center gap-2">
                    <HelpCircle className="w-4 h-4 text-primary" />
                    Operator Contact Notice
                  </span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Button>
              </div>
            </Panel>
          </div>
        </div>
      )}

      {/* SECTION 2: PDF UPLOAD TO COMPLETE RESEARCH WORKFLOW TUTORIAL */}
      {!normalizedQuery && activeSection === 'tutorial' && (
        <div className="space-y-5">
          <Panel className="p-6 space-y-4">
            <div>
              <h2 className="font-display text-lg font-semibold text-fg">
                Beginner Tutorial: From PDF Upload to Literature Review
              </h2>
              <p className="text-xs text-fg-secondary mt-1 max-w-3xl leading-relaxed">
                Follow these 12 steps in order the first time you use NAROKA MIND. Each step explains why it matters, what to do, and what result you should expect.
              </p>
            </div>

            {/* Simple diagram explaining PDF processing behind the scenes */}
            <div className="rounded-xl border border-border bg-bg p-4 space-y-3">
              <div className="text-xs font-semibold text-fg">
                How PDF Processing Works (Plain-English Diagram)
              </div>
              <div className="grid grid-cols-1 md:grid-cols-5 gap-2.5">
                {PROCESSING_PIPELINE_DIAGRAM.map((node, i) => (
                  <div key={node.stage} className="relative p-3 rounded-lg border border-border bg-surface space-y-1">
                    <div className="text-[11px] font-semibold text-primary-text">{node.stage}</div>
                    <p className="text-[11px] text-fg-secondary leading-relaxed">{node.detail}</p>
                    {i < PROCESSING_PIPELINE_DIAGRAM.length - 1 && (
                      <span
                        className="hidden md:block absolute -right-2 top-1/2 -translate-y-1/2 text-fg-muted font-bold z-10"
                        aria-hidden="true"
                      >
                        ›
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </Panel>

          <div className="space-y-3">
            {PDF_TUTORIAL_STEPS.map((item) => (
              <Panel key={item.step} className="p-5 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <span className="w-8 h-8 rounded-lg bg-primary-subtle border border-primary/30 text-primary-text font-mono text-xs font-semibold flex items-center justify-center shrink-0">
                      {String(item.step).padStart(2, '0')}
                    </span>
                    <div>
                      <h3 className="font-display text-sm font-semibold text-fg">{item.title}</h3>
                      <p className="text-xs text-fg-muted mt-0.5">{item.purpose}</p>
                    </div>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => navigate(item.route)}
                    className="shrink-0"
                  >
                    {item.routeLabel}
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <div className="p-3 rounded-lg border border-border bg-bg space-y-1">
                    <div className="font-semibold text-fg">What to do</div>
                    <p className="text-fg-secondary leading-relaxed">{item.instructions}</p>
                  </div>
                  <div className="p-3 rounded-lg border border-success/25 bg-success-subtle/40 space-y-1">
                    <div className="font-semibold text-fg">Expected result</div>
                    <p className="text-fg-secondary leading-relaxed">{item.expectedResult}</p>
                  </div>
                </div>

                {item.tip && (
                  <div className="flex items-start gap-2 text-xs text-fg-secondary rounded-lg border border-info/25 bg-info-subtle/40 px-3 py-2">
                    <Lightbulb className="w-4 h-4 text-info shrink-0 mt-0.5" />
                    <span>{item.tip}</span>
                  </div>
                )}
              </Panel>
            ))}
          </div>

          <div className="flex justify-end">
            <Button variant="secondary" size="sm" onClick={() => setActiveSection('modules')}>
              Explore All 15 Module Guides
              <ArrowRight className="w-3.5 h-3.5" />
            </Button>
          </div>
        </div>
      )}

      {/* SECTION 3: ALL 15 MODULE GUIDES WITH PREV / NEXT NAVIGATION */}
      {!normalizedQuery && activeSection === 'modules' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Left module navigation */}
          <Panel className="lg:col-span-4 p-3 space-y-1 lg:sticky lg:top-20">
            <div className="px-2.5 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-fg-muted">
              All Modules ({MODULE_GUIDES.length})
            </div>
            <div className="max-h-[70vh] overflow-y-auto space-y-0.5 pr-1">
              {MODULE_GUIDES.map((m, idx) => {
                const Icon = MODULE_ICONS[m.iconKey];
                const active = m.id === currentModule.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setSelectedModuleId(m.id)}
                    className={cn(
                      'w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left text-xs transition-colors cursor-pointer',
                      active
                        ? 'bg-primary-subtle border border-primary/30 text-primary-text font-semibold'
                        : 'text-fg-secondary hover:text-fg hover:bg-surface-hover border border-transparent'
                    )}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate flex-1">
                      {idx + 1}. {m.title}
                    </span>
                    {m.isStandalone && (
                      <span className="text-[9px] uppercase font-mono px-1 py-0.5 rounded bg-surface-muted border border-border text-fg-muted shrink-0">
                        CLI
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </Panel>

          {/* Right module detail */}
          <Panel className="lg:col-span-8 p-6 space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-border">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-xs text-fg-muted">
                  <span className="font-mono">
                    Module {currentModuleIndex + 1} of {MODULE_GUIDES.length}
                  </span>
                  <span>·</span>
                  <span>{currentModule.sidebarLocation}</span>
                </div>
                <h2 className="font-display text-xl font-semibold text-fg flex items-center gap-2.5">
                  <CurrentModuleIcon className="w-5 h-5 text-primary shrink-0" />
                  <span>{currentModule.title}</span>
                </h2>
              </div>
              {!currentModule.isStandalone && (
                <Button size="sm" onClick={() => navigate(currentModule.route)}>
                  {currentModule.actionLabel}
                  <ArrowRight className="w-3.5 h-3.5" />
                </Button>
              )}
            </div>

            {currentModule.warning && (
              <div className="rounded-lg border border-warning/30 bg-warning-subtle px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-fg">
                <AlertTriangle className="w-4 h-4 text-warning shrink-0 mt-0.5" />
                <span className="leading-relaxed">{currentModule.warning}</span>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="p-3.5 rounded-lg border border-border bg-bg space-y-1">
                <div className="font-semibold text-fg">1. What is this module?</div>
                <p className="text-fg-secondary leading-relaxed">{currentModule.whatIsIt}</p>
              </div>
              <div className="p-3.5 rounded-lg border border-border bg-bg space-y-1">
                <div className="font-semibold text-fg">2. Why should you use it?</div>
                <p className="text-fg-secondary leading-relaxed">{currentModule.whyUseIt}</p>
              </div>
            </div>

            <div className="p-3.5 rounded-lg border border-border bg-bg space-y-1 text-xs">
              <div className="font-semibold text-fg">3. Where can you find it?</div>
              <p className="text-fg-secondary leading-relaxed">{currentModule.whereToFind}</p>
            </div>

            <div className="space-y-2 text-xs">
              <div className="font-semibold text-fg">4. Step-by-step usage instructions</div>
              <ol className="space-y-2">
                {currentModule.steps.map((step, i) => (
                  <li key={i} className="flex items-start gap-2.5 text-fg-secondary">
                    <span className="w-5 h-5 rounded-full bg-surface-muted border border-border font-mono text-[10px] font-semibold text-fg flex items-center justify-center shrink-0 mt-0.5">
                      {i + 1}
                    </span>
                    <span className="leading-relaxed">{step}</span>
                  </li>
                ))}
              </ol>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="p-3.5 rounded-lg border border-border bg-bg space-y-1">
                <div className="font-semibold text-fg">5. What input should you provide?</div>
                <p className="text-fg-secondary leading-relaxed">{currentModule.inputNeeded}</p>
              </div>
              <div className="p-3.5 rounded-lg border border-border bg-bg space-y-1">
                <div className="font-semibold text-fg">6. What happens after clicking the action button?</div>
                <p className="text-fg-secondary leading-relaxed">
                  {currentModule.whatHappensOnClick}
                </p>
              </div>
              <div className="p-3.5 rounded-lg border border-success/25 bg-success-subtle/40 space-y-1">
                <div className="font-semibold text-fg">7. What output should you expect?</div>
                <p className="text-fg-secondary leading-relaxed">{currentModule.expectedOutput}</p>
              </div>
              <div className="p-3.5 rounded-lg border border-info/25 bg-info-subtle/40 space-y-1">
                <div className="font-semibold text-fg">8. What should you do next?</div>
                <p className="text-fg-secondary leading-relaxed">{currentModule.whatNext}</p>
              </div>
            </div>

            <div className="space-y-2 text-xs">
              <div className="font-semibold text-fg">9. Common mistakes & troubleshooting</div>
              <ul className="list-disc pl-5 space-y-1.5 text-fg-secondary leading-relaxed">
                {currentModule.commonMistakes.map((mistake, i) => (
                  <li key={i}>{mistake}</li>
                ))}
              </ul>
            </div>

            <div className="space-y-2 text-xs">
              <div className="font-semibold text-fg">10. Practical examples (click to copy)</div>
              <div className="space-y-2">
                {currentModule.examples.map((ex) => (
                  <div
                    key={ex}
                    className="p-3 rounded-lg border border-border bg-bg flex items-center justify-between gap-3"
                  >
                    <span className="text-fg-secondary">{ex}</span>
                    <button
                      type="button"
                      onClick={() => void handleCopy(ex)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border bg-surface hover:bg-surface-hover text-[11px] font-medium text-fg cursor-pointer shrink-0"
                    >
                      {copiedText === ex ? (
                        <>
                          <Check className="w-3 h-3 text-success" /> Copied
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" /> Copy
                        </>
                      )}
                    </button>
                  </div>
                ))}
              </div>
            </div>

            {/* Previous / Next guide navigation */}
            <div className="pt-4 border-t border-border flex flex-wrap items-center justify-between gap-3">
              {prevModule ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setSelectedModuleId(prevModule.id)}
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Previous: {prevModule.title}
                </Button>
              ) : (
                <span />
              )}
              {nextModule ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setSelectedModuleId(nextModule.id)}
                >
                  Next: {nextModule.title}
                  <ArrowRight className="w-3.5 h-3.5" />
                </Button>
              ) : (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setActiveSection('examples')}
                >
                  Browse Copyable Examples
                  <ArrowRight className="w-3.5 h-3.5" />
                </Button>
              )}
            </div>
          </Panel>
        </div>
      )}

      {/* SECTION 4: COPYABLE PRACTICAL EXAMPLES */}
      {!normalizedQuery && activeSection === 'examples' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {PRACTICAL_EXAMPLES.map((group) => (
              <Panel key={group.id} className="p-5 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="font-display text-sm font-semibold text-fg">
                      {group.moduleTitle}
                    </h2>
                    <p className="text-xs text-fg-muted mt-0.5">{group.description}</p>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => navigate(group.route)}
                    className="shrink-0"
                  >
                    Open
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Button>
                </div>
                <div className="space-y-2">
                  {group.prompts.map((prompt) => (
                    <div
                      key={prompt}
                      className="p-3 rounded-lg border border-border bg-bg flex items-center justify-between gap-3 text-xs"
                    >
                      <span className="text-fg">{prompt}</span>
                      <button
                        type="button"
                        onClick={() => void handleCopy(prompt)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-border bg-surface hover:bg-surface-hover text-[11px] font-medium text-fg cursor-pointer shrink-0"
                      >
                        {copiedText === prompt ? (
                          <>
                            <Check className="w-3 h-3 text-success" /> Copied
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" /> Copy
                          </>
                        )}
                      </button>
                    </div>
                  ))}
                </div>
              </Panel>
            ))}
          </div>
        </div>
      )}

      {/* SECTION 5: EXPANDABLE FAQ */}
      {!normalizedQuery && activeSection === 'faq' && (
        <Panel className="p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-semibold text-fg">
                Frequently Asked Questions
              </h2>
              <p className="text-xs text-fg-secondary mt-0.5">
                Quick answers to common questions about uploading, citations, privacy, and integrations.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setOpenFaqIds(new Set(FAQ_ITEMS.map((f) => f.id)))}
              >
                Expand All
              </Button>
              <Button variant="outline" size="sm" onClick={() => setOpenFaqIds(new Set())}>
                Collapse All
              </Button>
            </div>
          </div>

          <div className="divide-y divide-border rounded-xl border border-border overflow-hidden">
            {FAQ_ITEMS.map((faq) => {
              const isOpen = openFaqIds.has(faq.id);
              return (
                <div key={faq.id} className="bg-bg">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => toggleFaq(faq.id)}
                    className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-surface-hover transition-colors cursor-pointer"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <span className="text-[10px] font-semibold uppercase tracking-wide text-primary-text">
                        {faq.category}
                      </span>
                      <div className="text-sm font-medium text-fg">{faq.question}</div>
                    </div>
                    <ChevronDown
                      className={cn(
                        'w-4 h-4 text-fg-muted shrink-0 transition-transform',
                        isOpen && 'rotate-180'
                      )}
                    />
                  </button>
                  {isOpen && (
                    <div className="px-4 pb-4 text-xs text-fg-secondary leading-relaxed border-t border-border/60 pt-3 bg-surface/50">
                      {faq.answer}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </Panel>
      )}

      {/* SECTION 6: TROUBLESHOOTING */}
      {!normalizedQuery && activeSection === 'troubleshooting' && (
        <div className="space-y-4">
          <Panel className="p-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-semibold text-fg">
                Troubleshooting Guide
              </h2>
              <p className="text-xs text-fg-secondary mt-0.5">
                Every issue separates actions you can take right now from server/admin fixes.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-info/30 bg-info-subtle text-info font-medium">
                <UserCheck className="w-3 h-3" /> What you can do
              </span>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-warning/30 bg-warning-subtle text-warning font-medium">
                <Server className="w-3 h-3" /> Admin / backend
              </span>
            </div>
          </Panel>

          <div className="grid grid-cols-1 gap-3">
            {TROUBLESHOOTING_ITEMS.map((item) => {
              const badge = OWNER_META[item.owner];
              return (
                <Panel key={item.id} className="p-5 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-display text-sm font-semibold text-fg">{item.title}</h3>
                        <span
                          className={cn(
                            'text-[10px] font-medium px-2 py-0.5 rounded border',
                            badge.cls
                          )}
                        >
                          {badge.label}
                        </span>
                      </div>
                      <p className="text-xs text-fg-muted">{item.symptom}</p>
                    </div>
                    {item.relatedRoute && item.relatedLabel && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => navigate(item.relatedRoute!)}
                      >
                        {item.relatedLabel}
                        <ArrowRight className="w-3.5 h-3.5" />
                      </Button>
                    )}
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                    <div className="p-3.5 rounded-lg border border-info/25 bg-info-subtle/30 space-y-1.5">
                      <div className="font-semibold text-fg flex items-center gap-1.5">
                        <UserCheck className="w-3.5 h-3.5 text-info" />
                        What you can do
                      </div>
                      <ul className="list-disc pl-4 space-y-1 text-fg-secondary leading-relaxed">
                        {item.userActions.map((act, i) => (
                          <li key={i}>{act}</li>
                        ))}
                      </ul>
                    </div>

                    <div className="p-3.5 rounded-lg border border-warning/25 bg-warning-subtle/30 space-y-1.5">
                      <div className="font-semibold text-fg flex items-center gap-1.5">
                        <Server className="w-3.5 h-3.5 text-warning" />
                        Backend / Admin intervention
                      </div>
                      <ul className="list-disc pl-4 space-y-1 text-fg-secondary leading-relaxed">
                        {item.backendActions.map((act, i) => (
                          <li key={i}>{act}</li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </Panel>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
