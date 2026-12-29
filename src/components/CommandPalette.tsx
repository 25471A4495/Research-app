import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  Bookmark,
  Box,
  Brain,
  Briefcase,
  Compass,
  FileCheck2,
  FileSearch,
  FileText,
  GitCompare,
  Globe,
  GraduationCap,
  HelpCircle,
  Languages,
  Layers,
  LayoutDashboard,
  Library,
  MessageSquare,
  Mic,
  Network,
  PenTool,
  Quote,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Upload,
  Workflow,
} from 'lucide-react';
import { apiClient } from '../services/api.ts';
import type { DocumentItem, SavedInsight } from '../types/research.ts';
import { cn } from '../utils/format.ts';
import { getModuleAccent } from '../utils/moduleAccents.ts';

interface PaletteItem {
  id: string;
  group: 'Navigation' | 'Papers' | 'Saved Insights';
  title: string;
  subtitle?: string;
  to: string;
  icon: typeof Search;
}

const NAV_COMMANDS: PaletteItem[] = [
  { id: 'nav-overview', group: 'Navigation', title: 'Overview', subtitle: 'Workspace dashboard', to: '/', icon: LayoutDashboard },
  { id: 'nav-upload', group: 'Navigation', title: 'My Research', subtitle: 'Upload & processing queue', to: '/upload', icon: Upload },
  { id: 'nav-library', group: 'Navigation', title: 'Research Library', subtitle: 'Papers, collections & insights', to: '/library', icon: Library },
  { id: 'nav-analysis', group: 'Navigation', title: 'Paper Analysis', subtitle: 'Structured extraction & simplification', to: '/analysis', icon: FileSearch },
  { id: 'nav-evidence', group: 'Navigation', title: 'Evidence Explorer', subtitle: 'Claim verification & source tracing', to: '/evidence-explorer', icon: ShieldCheck },
  { id: 'nav-chat', group: 'Navigation', title: 'Research Chat', subtitle: 'Page-grounded RAG assistant', to: '/chat', icon: MessageSquare },
  { id: 'nav-compare', group: 'Navigation', title: 'Paper Comparison', subtitle: 'Cross-study synthesis matrix', to: '/compare', icon: GitCompare },
  { id: 'nav-gaps', group: 'Navigation', title: 'Research Gap Explorer', subtitle: 'Limitations & open questions', to: '/gaps', icon: Compass },
  { id: 'nav-workspace', group: 'Navigation', title: 'Research Workspace', subtitle: 'Projects, notes & milestones', to: '/workspace', icon: Briefcase },
  { id: 'nav-paper-studio', group: 'Navigation', title: 'Research Paper Studio', subtitle: 'Author academic papers, cite & export DOCX/PDF', to: '/paper-studio', icon: PenTool },
  { id: 'nav-writing', group: 'Navigation', title: 'Scientific Writing Studio', subtitle: 'Draft, autosave & export papers', to: '/workspace?tab=writing', icon: PenTool },
  { id: 'nav-citations', group: 'Navigation', title: 'Citation Manager', subtitle: 'APA, MLA, IEEE, BibTeX & RIS', to: '/workspace?tab=citations', icon: Quote },
  { id: 'nav-lit-review', group: 'Navigation', title: 'Literature Review Builder', subtitle: 'Multi-paper synthesis drafts', to: '/workspace?tab=review', icon: FileText },
  { id: 'nav-agents', group: 'Navigation', title: 'Agent Intelligence', subtitle: 'Multi-agent workflow orchestration', to: '/agents', icon: Workflow },
  { id: 'nav-ml', group: 'Navigation', title: 'ML & DL Intelligence', subtitle: 'Architectures, benchmarks & metrics', to: '/ml-intelligence', icon: Brain },
  { id: 'nav-domains', group: 'Navigation', title: 'Multidisciplinary Intelligence', subtitle: 'Cross-domain taxonomy & synthesis', to: '/multidisciplinary', icon: Layers },
  { id: 'nav-article-gen', group: 'Navigation', title: 'Evidence-Backed Article Generator', subtitle: 'Multi-agent Researcher, Writer & Critic', to: '/article-generator', icon: FileCheck2 },
  { id: 'nav-integrations', group: 'Navigation', title: 'Literature Discovery & System Health', subtitle: 'Crossref, PubMed, arXiv, DOAJ & live checks', to: '/integrations', icon: Globe },
  { id: 'nav-web-search', group: 'Navigation', title: 'Web Search Research', subtitle: 'Grounded web synthesis', to: '/web-search', icon: Globe },
  { id: 'nav-smart-search', group: 'Navigation', title: 'Smart Search', subtitle: 'Semantic hybrid retrieval', to: '/smart-search', icon: Sparkles },
  { id: 'nav-doc-analyzer', group: 'Navigation', title: 'Document Analyzer', subtitle: 'Quick document inspection', to: '/doc-analyzer', icon: FileSearch },
  { id: 'nav-audio', group: 'Navigation', title: 'Audio Transcription Lab', subtitle: 'Speech-to-research notes', to: '/audio-lab', icon: Mic },
  { id: 'nav-3d-lab', group: 'Navigation', title: '3D Research Lab', subtitle: 'Interactive spatial visualizations', to: '/3d-lab', icon: Box },
  { id: 'nav-graph', group: 'Navigation', title: 'Knowledge Graph', subtitle: 'Entities & relationships', to: '/graph', icon: Network },
  { id: 'nav-evolution', group: 'Navigation', title: 'Research Evolution', subtitle: 'Trends & publication timeline', to: '/evolution', icon: TrendingUp },
  { id: 'nav-understandx', group: 'Navigation', title: 'UnderstandX AI', subtitle: 'Multilingual teaching engine', to: '/understandx', icon: Languages },
  { id: 'nav-learning', group: 'Navigation', title: 'Student Learning Mode', subtitle: 'Quizzes, dictionary & notes', to: '/learning', icon: GraduationCap },
  { id: 'nav-performance', group: 'Navigation', title: 'Research Analytics & Performance', subtitle: 'Latency, cache & eval benchmarks', to: '/performance', icon: Activity },
  { id: 'nav-settings', group: 'Navigation', title: 'Profile & Settings', subtitle: 'Preferences, theme & export', to: '/settings', icon: Settings },
  { id: 'nav-help', group: 'Navigation', title: 'Help & Support', subtitle: 'Shortcuts & workflow guide', to: '/help', icon: HelpCircle },
];

export function CommandPalette({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const { data: docsData } = useQuery({
    queryKey: ['documents'],
    enabled: open,
    queryFn: async () =>
      (await apiClient.get<{ documents: DocumentItem[] }>('/documents')).data.documents,
  });

  const { data: insightsData } = useQuery({
    queryKey: ['insights'],
    enabled: open,
    queryFn: async () =>
      (await apiClient.get<{ insights: SavedInsight[] }>('/insights')).data.insights,
  });

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  const items = useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase();
    const docItems: PaletteItem[] = (docsData ?? []).map((doc) => ({
      id: `doc-${doc.id}`,
      group: 'Papers',
      title: doc.title,
      subtitle: doc.authors.slice(0, 2).join(', ') || doc.originalFilename,
      to: doc.status === 'completed' ? `/analysis?doc=${doc.id}` : '/upload',
      icon: FileText,
    }));

    const insightItems: PaletteItem[] = (insightsData ?? []).slice(0, 8).map((ins) => ({
      id: `ins-${ins.id}`,
      group: 'Saved Insights',
      title: ins.title,
      subtitle: ins.category,
      to: '/library?tab=insights',
      icon: Bookmark,
    }));

    const all = [...NAV_COMMANDS, ...docItems, ...insightItems];
    if (!q) return [...NAV_COMMANDS.slice(0, 8), ...docItems.slice(0, 5)];
    return all.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        (item.subtitle ?? '').toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q)
    );
  }, [query, docsData, insightsData]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  if (!open) return null;

  const selectItem = (item: PaletteItem) => {
    navigate(item.to);
    onClose();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => Math.min(items.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' && items[activeIndex]) {
      e.preventDefault();
      selectItem(items[activeIndex]);
    }
  };

  const groups: Array<PaletteItem['group']> = ['Navigation', 'Papers', 'Saved Insights'];

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] px-4 bg-black/60 backdrop-blur-[2px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Global search and command palette"
    >
      <div
        className="w-full max-w-xl rounded-xl bg-surface-elevated border border-border-strong shadow-lg overflow-hidden rm-enter"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b border-border">
          <Search className="w-4 h-4 text-fg-muted shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search papers, insights, or jump to a workspace tool…"
            className="flex-1 bg-transparent text-sm text-fg placeholder:text-fg-muted focus:outline-none"
          />
          <kbd className="hidden sm:inline-block px-1.5 py-0.5 text-[11px] font-mono text-fg-muted bg-surface-muted border border-border rounded">
            Esc
          </kbd>
        </div>

        <div className="max-h-[52vh] overflow-y-auto py-2">
          {items.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-fg-secondary">
              No matching papers, insights, or commands found.
            </p>
          ) : (
            groups.map((groupName) => {
              const groupItems = items.filter((i) => i.group === groupName);
              if (groupItems.length === 0) return null;
              return (
                <div key={groupName} className="mb-2 last:mb-0">
                  <div className="px-4 py-1.5 text-[11px] font-medium text-fg-muted">
                    {groupName}
                  </div>
                  {groupItems.map((item) => {
                    const globalIdx = items.indexOf(item);
                    const isActive = globalIdx === activeIndex;
                    const Icon = item.icon;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onMouseEnter={() => setActiveIndex(globalIdx)}
                        onClick={() => selectItem(item)}
                        className={cn(
                          'w-full flex items-center gap-3 px-4 py-2 text-left text-sm transition-colors cursor-pointer',
                          isActive
                            ? 'bg-primary-subtle text-fg'
                            : 'text-fg-secondary hover:bg-surface-hover hover:text-fg'
                        )}
                      >
                        <Icon
                          className="w-4 h-4 shrink-0"
                          style={
                            item.group === 'Navigation'
                              ? { color: getModuleAccent(item.to).color }
                              : isActive
                                ? { color: 'var(--rm-primary)' }
                                : undefined
                          }
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium text-fg">{item.title}</div>
                          {item.subtitle && (
                            <div className="truncate text-xs text-fg-muted">{item.subtitle}</div>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>

        <div className="px-4 py-2 border-t border-border bg-surface-muted/60 flex items-center justify-between text-[11px] text-fg-muted">
          <span>Use ↑↓ to navigate · Enter to open</span>
          <span className="font-mono">Ctrl+K</span>
        </div>
      </div>
    </div>
  );
}
