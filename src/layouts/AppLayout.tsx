import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  Bell,
  Bot,
  Box,
  Briefcase,
  Compass,
  Cpu,
  FileCheck2,
  FileSearch,
  FileSpreadsheet,
  FolderOpen,
  GitCompare,
  Globe,
  GraduationCap,
  HelpCircle,
  Languages,
  LayoutDashboard,
  Library,
  LogOut,
  Menu,
  MessageSquare,
  Mic,
  Monitor,
  Moon,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  PenTool,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Sun,
  TrendingUp,
  Upload,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { useTheme, type ThemeMode } from '../context/ThemeContext.tsx';
import { apiClient } from '../services/api.ts';
import type { DashboardData } from '../types/research.ts';
import { BrandLogo, BrandMark, Dropdown, Tooltip } from '../components/ui.tsx';
import { CommandPalette } from '../components/CommandPalette.tsx';
import { PWAInstallButton } from '../components/PWAInstallButton.tsx';
import { cn, formatRelativeTime } from '../utils/format.ts';
import { getModuleAccent } from '../utils/moduleAccents.ts';

interface NavItem {
  to: string;
  label: string;
  icon: typeof LayoutDashboard;
  end?: boolean;
}

interface NavGroup {
  label: string;
  items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    label: 'Workspace',
    items: [
      { to: '/', label: 'Overview', icon: LayoutDashboard, end: true },
      { to: '/workspace', label: 'Research Studio', icon: Briefcase },
      { to: '/paper-studio', label: 'Research Paper Studio', icon: PenTool },
      { to: '/upload', label: 'My Research', icon: FolderOpen },
      { to: '/library', label: 'Research Library', icon: Library },
    ],
  },
  {
    label: 'Research Tools',
    items: [
      { to: '/analysis', label: 'Paper Analysis', icon: FileSearch },
      { to: '/evidence-explorer', label: 'Evidence Explorer', icon: ShieldCheck },
      { to: '/chat', label: 'Research Chat', icon: MessageSquare },
      { to: '/compare', label: 'Paper Comparison', icon: GitCompare },
      { to: '/gaps', label: 'Research Gap Explorer', icon: Compass },
      { to: '/article-generator', label: 'Article Generator', icon: FileCheck2 },
      { to: '/integrations', label: 'Discovery & APIs', icon: Globe },
      { to: '/web-search', label: 'Live Web Search', icon: Search },
      { to: '/doc-analyzer', label: 'File Analyzer', icon: FileSpreadsheet },
      { to: '/audio-lab', label: 'Audio Transcribe', icon: Mic },
      { to: '/smart-search', label: 'Smart Match', icon: Sparkles },
    ],
  },
  {
    label: 'Intelligence',
    items: [
      { to: '/agents', label: 'Agent Intelligence', icon: Bot },
      { to: '/multidisciplinary', label: 'Multidisciplinary Hub', icon: Compass },
      { to: '/ml-intelligence', label: 'DL & ML Intelligence', icon: Cpu },
      { to: '/3d-lab', label: '3D Observatory', icon: Box },
      { to: '/graph', label: 'Knowledge Graph', icon: Network },
      { to: '/evolution', label: 'Research Evolution', icon: TrendingUp },
      { to: '/understandx', label: 'UnderstandX AI', icon: Languages },
    ],
  },
  {
    label: 'Learning',
    items: [{ to: '/learning', label: 'Adaptive Learning', icon: GraduationCap }],
  },
  {
    label: 'Preferences',
    items: [
      { to: '/settings', label: 'Profile & Settings', icon: Settings },
      { to: '/help', label: 'Help & Support', icon: HelpCircle },
    ],
  },
];

const ALL_NAV_ITEMS = [
  ...NAV_GROUPS.flatMap((g) => g.items.map((item) => ({ ...item, group: g.label }))),
  { to: '/performance', label: 'Performance & Evaluation', icon: Activity, group: 'Diagnostics', end: false },
];

const SIDEBAR_STORAGE_KEY = 'rm_sidebar_collapsed';

export function AppLayout({ children }: { children: ReactNode }) {
  const { account, profile, signOutUser } = useAuth();
  const { themeMode, theme, setTheme } = useTheme();
  const location = useLocation();
  const navigate = useNavigate();

  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, String(collapsed));
    } catch {
      // ignore storage errors
    }
  }, [collapsed]);

  // Global keyboard shortcuts: Ctrl+K / Cmd+K for command palette, Ctrl+B / Cmd+B for sidebar
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
      } else if (mod && e.key.toLowerCase() === 'b') {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
          e.preventDefault();
          setCollapsed((prev) => !prev);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Real activity notifications sourced from the existing dashboard endpoint
  const { data: dashboardData } = useQuery({
    queryKey: ['dashboard'],
    queryFn: async () => (await apiClient.get<DashboardData>('/dashboard')).data,
    staleTime: 15_000,
  });

  const currentNav =
    ALL_NAV_ITEMS.find((item) =>
      item.end ? location.pathname === item.to : location.pathname.startsWith(item.to)
    ) ?? ALL_NAV_ITEMS[0];
  const currentAccent = getModuleAccent(currentNav.to);
  const CurrentNavIcon = currentNav.icon;

  const handleLogout = async () => {
    await signOutUser();
    navigate('/');
  };

  const pendingCount = dashboardData?.stats.pendingTasks ?? 0;
  const failedCount = dashboardData?.stats.failedTasks ?? 0;
  const alertCount = pendingCount + failedCount;
  const activities = dashboardData?.recentActivities ?? [];

  const displayName = profile?.displayName || account?.name || 'Researcher';
  const avatarInitial = displayName.slice(0, 1).toUpperCase();

  const themeOptions: Array<{ mode: ThemeMode; label: string; icon: typeof Sun }> = [
    { mode: 'light', label: 'Light', icon: Sun },
    { mode: 'dark', label: 'Dark', icon: Moon },
    { mode: 'system', label: 'System', icon: Monitor },
  ];

  const ThemeIcon = themeMode === 'system' ? Monitor : theme === 'dark' ? Moon : Sun;

  const renderSidebar = (isMobile = false) => {
    const isNarrow = collapsed && !isMobile;

    return (
      <div className="flex flex-col h-full bg-sidebar text-fg">
        {/* Brand Header */}
        <div
          className={cn(
            'h-14 border-b border-border flex items-center shrink-0',
            isNarrow ? 'justify-center px-2' : 'justify-between px-4'
          )}
        >
          <NavLink
            to="/"
            onClick={() => isMobile && setMobileOpen(false)}
            className="flex items-center min-w-0"
            title="NAROKA MIND"
          >
            {isNarrow ? (
              <BrandMark className="w-8 h-8" />
            ) : (
              <BrandLogo size="sm" />
            )}
          </NavLink>
          {isMobile && (
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              aria-label="Close navigation menu"
              className="p-1.5 rounded-md text-fg-secondary hover:bg-surface-hover cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Grouped Navigation */}
        <nav
          className={cn('flex-1 overflow-y-auto py-4 space-y-5', isNarrow ? 'px-2' : 'px-3')}
          aria-label="Primary navigation"
        >
          {NAV_GROUPS.map((group) => (
            <div key={group.label} className="space-y-1">
              {!isNarrow && (
                <div className="px-2.5 pb-1 text-[11px] font-medium tracking-wide text-fg-muted">
                  {group.label}
                </div>
              )}
              {isNarrow && (
                <div className="mx-2 mb-1.5 h-px bg-border first:hidden" aria-hidden="true" />
              )}
              <div className="space-y-0.5">
                {group.items.map(({ to, label, icon: Icon, end }) => {
                  const accent = getModuleAccent(to);
                  return (
                    <Tooltip key={to} label={label} side="right" disabled={!isNarrow}>
                      <NavLink
                        to={to}
                        end={end}
                        onClick={() => isMobile && setMobileOpen(false)}
                        aria-label={label}
                        className={({ isActive }) =>
                          cn(
                            'group/nav relative w-full flex items-center rounded-lg text-[13px] font-medium transition-[background-color,border-color,color] duration-150 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus border',
                            isNarrow ? 'justify-center p-2.5' : 'gap-2.5 px-2.5 py-2',
                            isActive
                              ? 'bg-primary-subtle border-primary/40 text-fg'
                              : 'border-transparent text-fg-secondary hover:bg-surface-hover/80 hover:border-border hover:text-fg'
                          )
                        }
                      >
                        {({ isActive }) => (
                          <>
                            <span
                              className={cn(
                                'flex items-center justify-center shrink-0 transition-transform duration-150',
                                isNarrow ? 'w-5 h-5' : 'w-4 h-4',
                                'group-hover/nav:scale-105'
                              )}
                              style={{ color: accent.color }}
                            >
                              <Icon
                                className={cn(
                                  'w-4 h-4 shrink-0 transition-opacity duration-150',
                                  isActive ? 'opacity-100' : 'opacity-80 group-hover/nav:opacity-100'
                                )}
                              />
                            </span>
                            {!isNarrow && (
                              <span
                                className={cn(
                                  'truncate flex-1',
                                  isActive ? 'text-fg font-semibold' : ''
                                )}
                              >
                                {label}
                              </span>
                            )}
                            {!isNarrow && isActive && (
                              <span
                                className="w-1.5 h-1.5 rounded-full bg-primary shrink-0"
                                aria-hidden="true"
                              />
                            )}
                          </>
                        )}
                      </NavLink>
                    </Tooltip>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        {/* Bottom Collapse Toggle & Account Summary */}
        <div className={cn('border-t border-border p-3 shrink-0 space-y-1', isNarrow && 'px-2')}>
          {account?.role === 'admin' && (
            <Tooltip label="Admin Diagnostics" side="right" disabled={!isNarrow}>
              <NavLink
                to="/performance"
                onClick={() => isMobile && setMobileOpen(false)}
                className={({ isActive }) =>
                  cn(
                    'w-full flex items-center rounded-lg text-xs font-medium transition-colors border',
                    isNarrow ? 'justify-center p-2' : 'gap-2.5 px-2.5 py-2',
                    isActive
                      ? 'bg-primary-subtle border-primary/40 text-fg'
                      : 'border-transparent text-fg-secondary hover:text-fg hover:bg-surface-hover'
                  )
                }
              >
                <Activity className="w-4 h-4 shrink-0 text-primary-text" />
                {!isNarrow && <span className="truncate">Admin Diagnostics</span>}
              </NavLink>
            </Tooltip>
          )}
          {!isMobile && (
            <Tooltip label={collapsed ? 'Expand sidebar (Ctrl+B)' : 'Collapse sidebar'} side="right" disabled={!isNarrow}>
              <button
                type="button"
                onClick={() => setCollapsed((prev) => !prev)}
                aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                className={cn(
                  'w-full flex items-center rounded-lg text-xs font-medium text-fg-secondary hover:text-fg hover:bg-surface-hover transition-colors cursor-pointer',
                  isNarrow ? 'justify-center p-2' : 'gap-2.5 px-2.5 py-2'
                )}
              >
                {collapsed ? (
                  <PanelLeftOpen className="w-4 h-4 shrink-0" />
                ) : (
                  <>
                    <PanelLeftClose className="w-4 h-4 shrink-0" />
                    <span className="flex-1 text-left">Collapse</span>
                    <kbd className="font-mono text-[10px] text-fg-muted bg-surface-muted border border-border rounded px-1.5 py-0.5">
                      Ctrl+B
                    </kbd>
                  </>
                )}
              </button>
            </Tooltip>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="min-h-screen flex bg-bg text-fg">
      {/* Desktop Collapsible Sidebar */}
      <aside
        className={cn(
          'hidden lg:block shrink-0 border-r border-border bg-sidebar sticky top-0 h-screen transition-[width] duration-200 ease-out z-20',
          collapsed ? 'w-[68px]' : 'w-[252px]'
        )}
      >
        {renderSidebar(false)}
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-50 lg:hidden bg-black/60 backdrop-blur-[1px]"
          onClick={() => setMobileOpen(false)}
        >
          <aside
            className="w-[272px] max-w-[85vw] h-full bg-sidebar border-r border-border shadow-lg"
            onClick={(e) => e.stopPropagation()}
          >
            {renderSidebar(true)}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Navigation Bar */}
        <header className="sticky top-0 z-30 h-14 px-4 lg:px-7 border-b border-border bg-bg/85 backdrop-blur-md flex items-center justify-between gap-4">
          {/* Left: Mobile Trigger + Context Breadcrumb */}
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-1.5 rounded-lg text-fg-secondary hover:text-fg hover:bg-surface-hover cursor-pointer"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <CurrentNavIcon
                className="w-4 h-4 shrink-0 hidden sm:inline"
                style={{ color: currentAccent.color }}
                aria-hidden="true"
              />
              <span className="text-fg-muted hidden sm:inline whitespace-nowrap">
                {currentNav.group}
              </span>
              <span className="text-fg-muted/60 hidden sm:inline" aria-hidden="true">
                /
              </span>
              <span className="font-medium text-fg truncate">{currentNav.label}</span>
            </div>
          </div>

          {/* Right: Global Search, Quick Upload, Notifications, Theme, User Menu */}
          <div className="flex items-center gap-2 shrink-0">
            {/* Global Search / Command Palette Trigger */}
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              aria-label="Search papers and commands"
              className="flex items-center gap-2 px-2.5 sm:px-3 py-1.5 rounded-lg border border-border bg-surface hover:border-border-strong hover:bg-surface-elevated text-xs text-fg-secondary transition-colors cursor-pointer whitespace-nowrap"
            >
              <Search className="w-3.5 h-3.5 text-fg-muted shrink-0" />
              <span className="hidden md:inline">Search…</span>
              <kbd className="hidden md:inline-block ml-3 font-mono text-[10px] text-fg-muted bg-surface-muted border border-border rounded px-1.5 py-0.5">
                Ctrl+K
              </kbd>
            </button>

            {/* In-App PWA Install Prompt (auto-hides when installed) */}
            <PWAInstallButton compact />

            {/* Notifications (Real Activity Feed) */}
            <Dropdown
              width="w-80"
              trigger={({ toggle }) => (
                <button
                  type="button"
                  onClick={toggle}
                  aria-label="Workspace notifications"
                  className="relative p-2 rounded-lg text-fg-secondary hover:text-fg hover:bg-surface-hover transition-colors cursor-pointer"
                >
                  <Bell className="w-4 h-4" />
                  {alertCount > 0 && (
                    <span className="sr-only">{alertCount} active or failed tasks</span>
                  )}
                  {alertCount > 0 && (
                    <span className="absolute top-1.5 right-1.5 min-w-[14px] h-[14px] px-1 rounded-full bg-primary text-[9px] font-mono font-semibold text-on-primary flex items-center justify-center leading-none">
                      {alertCount > 9 ? '9+' : alertCount}
                    </span>
                  )}
                </button>
              )}
            >
              {(close) => (
                <div>
                  <div className="px-4 py-3 border-b border-border flex items-center justify-between">
                    <span className="text-xs font-semibold text-fg">Recent Activity</span>
                    {alertCount > 0 && (
                      <span className="text-[11px] text-warning font-medium tabular-nums">
                        {pendingCount > 0 ? `${pendingCount} processing` : ''}
                        {pendingCount > 0 && failedCount > 0 ? ' · ' : ''}
                        {failedCount > 0 ? `${failedCount} failed` : ''}
                      </span>
                    )}
                  </div>
                  <div className="max-h-72 overflow-y-auto divide-y divide-border">
                    {activities.length === 0 ? (
                      <p className="px-4 py-6 text-xs text-fg-muted text-center">
                        No recent workspace events yet.
                      </p>
                    ) : (
                      activities.slice(0, 6).map((act) => (
                        <button
                          key={act.id}
                          type="button"
                          onClick={() => {
                            close();
                            if (act.actionType.startsWith('agent_task_')) navigate('/agents');
                            else if (act.actionType.startsWith('project_')) navigate('/workspace');
                            else if (act.documentId) navigate(`/analysis?doc=${act.documentId}`);
                            else navigate('/upload');
                          }}
                          className="w-full text-left px-4 py-3 hover:bg-surface-hover transition-colors cursor-pointer"
                        >
                          <p className="text-xs text-fg leading-snug line-clamp-2">
                            {act.description}
                          </p>
                          <p className="text-[11px] text-fg-muted mt-1 tabular-nums">
                            {formatRelativeTime(act.createdAt)}
                          </p>
                        </button>
                      ))
                    )}
                  </div>
                  <div className="px-4 py-2.5 border-t border-border bg-surface-muted/50">
                    <button
                      type="button"
                      onClick={() => {
                        close();
                        navigate('/upload');
                      }}
                      className="text-xs font-medium text-primary-text hover:underline cursor-pointer"
                    >
                      View processing queue
                    </button>
                  </div>
                </div>
              )}
            </Dropdown>

            {/* Theme Selector Dropdown */}
            <Dropdown
              width="w-40"
              trigger={({ toggle }) => (
                <button
                  type="button"
                  onClick={toggle}
                  aria-label="Select theme"
                  title="Appearance"
                  className="p-2 rounded-lg text-fg-secondary hover:text-fg hover:bg-surface-hover transition-colors cursor-pointer"
                >
                  <ThemeIcon className="w-4 h-4" />
                </button>
              )}
            >
              {(close) => (
                <div className="p-1.5 space-y-0.5">
                  {themeOptions.map(({ mode, label, icon: Icon }) => {
                    const active = themeMode === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => {
                          setTheme(mode);
                          close();
                        }}
                        className={cn(
                          'w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer',
                          active
                            ? 'bg-primary-subtle text-primary-text'
                            : 'text-fg-secondary hover:bg-surface-hover hover:text-fg'
                        )}
                      >
                        <Icon className="w-3.5 h-3.5" />
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </Dropdown>

            {/* Quick Upload Primary Action */}
            <button
              type="button"
              onClick={() => navigate('/upload')}
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold nm-btn-primary text-white border border-secondary/30 transition-[filter,transform] duration-150 active:scale-[0.99] whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Upload</span>
            </button>

            {/* User Profile Dropdown */}
            <Dropdown
              width="w-60"
              trigger={({ toggle }) => (
                <button
                  type="button"
                  onClick={toggle}
                  aria-label="Account menu"
                  className="flex items-center gap-2 pl-1 pr-2 py-1 rounded-lg hover:bg-surface-hover transition-colors cursor-pointer"
                >
                  {account?.photoUrl ? (
                    <img
                      src={account.photoUrl}
                      alt={displayName}
                      referrerPolicy="no-referrer"
                      className="w-7 h-7 rounded-full object-cover border border-border shrink-0"
                    />
                  ) : (
                    <div className="w-7 h-7 rounded-full bg-primary-subtle text-primary-text border border-border flex items-center justify-center text-xs font-semibold shrink-0">
                      {avatarInitial}
                    </div>
                  )}
                </button>
              )}
            >
              {(close) => (
                <div>
                  <div className="px-4 py-3 border-b border-border">
                    <div className="text-sm font-semibold text-fg truncate">{displayName}</div>
                    <div className="text-xs text-fg-muted truncate">{account?.email}</div>
                  </div>
                  <div className="p-1.5 space-y-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        close();
                        navigate('/settings');
                      }}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs font-medium text-fg-secondary hover:text-fg hover:bg-surface-hover cursor-pointer"
                    >
                      <Settings className="w-3.5 h-3.5" />
                      Profile & Settings
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        close();
                        navigate('/performance');
                      }}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs font-medium text-fg-secondary hover:text-fg hover:bg-surface-hover cursor-pointer"
                    >
                      <Activity className="w-3.5 h-3.5" />
                      Performance & Eval
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        close();
                        navigate('/help');
                      }}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs font-medium text-fg-secondary hover:text-fg hover:bg-surface-hover cursor-pointer"
                    >
                      <HelpCircle className="w-3.5 h-3.5" />
                      Help & Support
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        close();
                        navigate('/privacy');
                      }}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs font-medium text-fg-secondary hover:text-fg hover:bg-surface-hover cursor-pointer"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      Privacy & Legal
                    </button>
                  </div>
                  <div className="p-1.5 border-t border-border">
                    <button
                      type="button"
                      onClick={() => {
                        close();
                        handleLogout();
                      }}
                      className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs font-medium text-error hover:bg-error-subtle cursor-pointer"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      Sign out
                    </button>
                  </div>
                </div>
              )}
            </Dropdown>
          </div>
        </header>

        {/* Scrollable Workspace Content */}
        <main className="flex-1 w-full max-w-[1380px] mx-auto px-4 sm:px-6 lg:px-8 py-6 lg:py-8 rm-enter">
          {children}
        </main>
      </div>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </div>
  );
}
