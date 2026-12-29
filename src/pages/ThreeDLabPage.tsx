import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Bookmark,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Layers,
  MessageSquare,
  PenTool,
  RefreshCw,
  RotateCcw,
  Search,
  Tag,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  ResearchLabCanvas,
  type ObservatoryGraphEdge,
  type ObservatoryGraphNode,
  type ObservatoryHoverInfo,
  type ObservatoryLayoutMode,
  type ObservatoryNodeType,
  type ResearchLabHandle,
} from '../components/ResearchLabCanvas.tsx';
import { apiClient } from '../services/api.ts';
import {
  deleteSceneSnapshot,
  listSceneSnapshots,
  saveSceneSnapshotToFirestore,
  type SceneSnapshotRecord,
} from '../lib/firestore.ts';
import { cn } from '../utils/format.ts';

interface ObservatoryApiNode {
  id: string;
  label: string;
  fullLabel: string;
  type: ObservatoryNodeType;
  domain: string;
  domainLabel: string;
  weight: number;
  degree: number;
  documentId?: number;
  publicationYear?: number | null;
  authors?: string[];
  abstract?: string;
  status?: string;
  pageCount?: number;
  indexedChunkCount?: number;
  detail?: string;
}

interface ObservatoryApiResponse {
  nodes: ObservatoryApiNode[];
  edges: ObservatoryGraphEdge[];
  domains: Array<{ id: string; label: string; paperCount: number; color: string }>;
  stats: {
    totalPapers: number;
    renderedPapers: number;
    analyzedPapers: number;
    domainCount: number;
    topicCount: number;
    conceptCount: number;
    edgeCount: number;
    paperRelationshipCount: number;
    hasExtractedRelationships: boolean;
    truncated: boolean;
  };
  generatedAt: string;
}

const NODE_TYPE_COLORS: Record<ObservatoryNodeType, string> = {
  paper: '#FF7518',
  domain: '#FFAA33',
  topic: '#38BDF8',
  concept: '#C084FC',
};

const LAYOUT_OPTIONS: Array<{ id: ObservatoryLayoutMode; label: string }> = [
  { id: 'constellation', label: 'Constellation' },
  { id: 'sphere', label: 'Sphere' },
  { id: 'timeline', label: 'Timeline' },
];

export function ThreeDLabPage() {
  const navigate = useNavigate();
  const labRef = useRef<ResearchLabHandle | null>(null);

  const [layout, setLayout] = useState<ObservatoryLayoutMode>('constellation');
  const [selectedDomain, setSelectedDomain] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [enabledTypes, setEnabledTypes] = useState<Record<ObservatoryNodeType, boolean>>({
    paper: true,
    domain: true,
    topic: true,
    concept: true,
  });
  const [showLabels, setShowLabels] = useState(true);
  const [dockOpen, setDockOpen] = useState(true);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [hoverInfo, setHoverInfo] = useState<ObservatoryHoverInfo | null>(null);
  const [snapshotName, setSnapshotName] = useState('');
  const [snapshots, setSnapshots] = useState<SceneSnapshotRecord[]>([]);
  const [saving, setSaving] = useState(false);

  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ['observatory-graph'],
    queryFn: async () => (await apiClient.get<ObservatoryApiResponse>('/observatory')).data,
    staleTime: 30_000,
  });

  const domainColorMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const d of data?.domains ?? []) map.set(d.id, d.color);
    return map;
  }, [data?.domains]);

  // Filter nodes strictly from real API data
  const filteredGraph = useMemo(() => {
    const rawNodes = data?.nodes ?? [];
    const rawEdges = data?.edges ?? [];

    const visibleNodes: ObservatoryGraphNode[] = rawNodes
      .filter((n) => enabledTypes[n.type])
      .filter((n) => selectedDomain === 'all' || n.domain === selectedDomain)
      .map((n) => ({
        ...n,
        color:
          n.type === 'domain' || n.type === 'paper'
            ? domainColorMap.get(n.domain) ?? NODE_TYPE_COLORS[n.type]
            : NODE_TYPE_COLORS[n.type],
      }));

    const visibleIds = new Set(visibleNodes.map((n) => n.id));
    const visibleEdges = rawEdges.filter((e) => visibleIds.has(e.source) && visibleIds.has(e.target));

    return { nodes: visibleNodes, edges: visibleEdges };
  }, [data?.nodes, data?.edges, domainColorMap, enabledTypes, selectedDomain]);

  // Search highlight set
  const highlightedNodeIds = useMemo<Set<string> | null>(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return null;
    const matches = new Set<string>();
    for (const n of filteredGraph.nodes) {
      if (
        n.fullLabel.toLowerCase().includes(q) ||
        n.domainLabel.toLowerCase().includes(q) ||
        (n.detail ?? '').toLowerCase().includes(q) ||
        (n.authors ?? []).some((a) => a.toLowerCase().includes(q))
      ) {
        matches.add(n.id);
      }
    }
    return matches;
  }, [searchQuery, filteredGraph.nodes]);

  const selectedNode = useMemo(
    () => filteredGraph.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [filteredGraph.nodes, selectedNodeId]
  );

  // Connected neighbors & related papers for the selected node inspector
  const relatedInfo = useMemo(() => {
    if (!selectedNode) return { relatedPapers: [], linkedNodes: [] };
    const nodeById = new Map(filteredGraph.nodes.map((n) => [n.id, n]));
    const relatedPapers: Array<{ node: ObservatoryGraphNode; reason: string }> = [];
    const linkedNodes: Array<{ node: ObservatoryGraphNode; reason: string }> = [];
    const seen = new Set<string>();

    for (const e of filteredGraph.edges) {
      let otherId: string | null = null;
      if (e.source === selectedNode.id) otherId = e.target;
      else if (e.target === selectedNode.id) otherId = e.source;
      if (!otherId || seen.has(otherId)) continue;
      const other = nodeById.get(otherId);
      if (!other) continue;
      seen.add(otherId);

      if (other.type === 'paper') {
        relatedPapers.push({ node: other, reason: e.label });
      } else {
        linkedNodes.push({ node: other, reason: e.label });
      }
    }

    return {
      relatedPapers: relatedPapers.slice(0, 12),
      linkedNodes: linkedNodes.slice(0, 16),
    };
  }, [selectedNode, filteredGraph.nodes, filteredGraph.edges]);

  const loadSnapshots = async () => {
    try {
      const items = await listSceneSnapshots();
      setSnapshots(items);
    } catch {
      // Firestore optional for camera snapshots
    }
  };

  useEffect(() => {
    void loadSnapshots();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key.toLowerCase() === 'h') setDockOpen((prev) => !prev);
      if (e.key === 'Escape') setSelectedNodeId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const toggleNodeType = (t: ObservatoryNodeType) => {
    setEnabledTypes((prev) => ({ ...prev, [t]: !prev[t] }));
  };

  const handleSaveSnapshot = async () => {
    const cam = labRef.current?.getCameraPosition() ?? { x: 0, y: 8.5, z: 19.5 };
    setSaving(true);
    try {
      const label = snapshotName.trim() || `${layout} view`;
      await saveSceneSnapshotToFirestore({
        name: label,
        preset: layout === 'sphere' ? 'orbital' : layout === 'timeline' ? 'crystal' : 'lattice',
        accentColor: '#FF7518',
        explodeFactor: 0,
        cameraX: cam.x,
        cameraY: cam.y,
        cameraZ: cam.z,
      });
      setSnapshotName('');
      toast.success('Observatory view saved.');
      await loadSnapshots();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to save camera view.');
    } finally {
      setSaving(false);
    }
  };

  const applySnapshot = (snap: SceneSnapshotRecord) => {
    setLayout(snap.preset === 'orbital' ? 'sphere' : snap.preset === 'crystal' ? 'timeline' : 'constellation');
    labRef.current?.setCameraTarget(snap.cameraX, snap.cameraY, snap.cameraZ);
    toast.success(`Loaded "${snap.name}"`);
  };

  const handleDeleteSnapshot = async (id: string) => {
    try {
      await deleteSceneSnapshot(id);
      setSnapshots((prev) => prev.filter((s) => s.id !== id));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to delete view.');
    }
  };

  const stats = data?.stats;
  const isEmptyLibrary = !isLoading && !error && (stats?.totalPapers ?? 0) === 0;

  return (
    <div className="relative w-full h-[calc(100vh-116px)] min-h-[580px] rounded-2xl overflow-hidden border border-border bg-[#0b0f1a]">
      {/* Real 3D Research Knowledge Observatory Canvas */}
      {!isEmptyLibrary && !isLoading && !error && (
        <ResearchLabCanvas
          ref={labRef}
          nodes={filteredGraph.nodes}
          edges={filteredGraph.edges}
          layout={layout}
          selectedNodeId={selectedNodeId}
          highlightedNodeIds={highlightedNodeIds}
          showLabels={showLabels}
          accentColor="#FF7518"
          onSelectNode={(n) => setSelectedNodeId(n?.id ?? null)}
          onHoverNode={setHoverInfo}
        />
      )}

      {/* Loading State */}
      {isLoading && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#0b0f1a] text-slate-200 px-6 text-center">
          <RefreshCw className="w-6 h-6 text-[#FF7518] animate-spin mb-3" />
          <div className="text-sm font-semibold text-white">Mapping Your Research Observatory…</div>
          <p className="text-xs text-slate-400 mt-1">
            Loading your real papers, domains, topics, and extracted concepts.
          </p>
        </div>
      )}

      {/* Error State */}
      {error && !isLoading && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#0b0f1a] text-slate-200 px-6 text-center">
          <div className="text-sm font-semibold text-rose-400">Could not load Observatory data</div>
          <p className="text-xs text-slate-400 mt-1 max-w-md">
            {error instanceof Error ? error.message : 'Unable to reach the research graph API.'}
          </p>
          <button
            type="button"
            onClick={() => void refetch()}
            className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#FF7518] text-white text-xs font-medium hover:bg-[#e56812] cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Retry
          </button>
        </div>
      )}

      {/* Genuine Empty Research Library State (zero fake nodes) */}
      {isEmptyLibrary && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#0b0f1a] text-slate-200 px-6 text-center">
          <div className="w-12 h-12 rounded-2xl bg-[#FF7518]/15 border border-[#FF7518]/30 flex items-center justify-center mb-4">
            <Layers className="w-6 h-6 text-[#FF7518]" />
          </div>
          <h2 className="font-display text-lg font-semibold text-white">Your Research Observatory is empty</h2>
          <p className="text-xs text-slate-400 mt-1.5 max-w-md leading-relaxed">
            Upload one or more PDF papers to visualize your actual research papers, domains, topics,
            extracted concepts, and verified cross-paper relationships in 3D. No placeholder nodes are shown.
          </p>
          <button
            type="button"
            onClick={() => navigate('/upload')}
            className="mt-5 inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#FF7518] text-white text-xs font-semibold hover:bg-[#e56812] cursor-pointer"
          >
            <Upload className="w-4 h-4" />
            Upload Research Papers
          </button>
        </div>
      )}

      {/* Minimal Top-Left Header Badge (zero backdrop-filter over WebGL) */}
      <div className="absolute top-4 left-4 z-10 pointer-events-none select-none rounded-xl border border-white/10 bg-[rgba(11,15,26,0.88)] px-4 py-2.5">
        <div className="font-display text-sm font-semibold text-white tracking-tight">
          3D Research Knowledge Observatory
        </div>
        <div className="text-[11px] text-slate-300 mt-0.5">
          {isLoading
            ? 'Loading real library…'
            : `${stats?.renderedPapers ?? 0} papers · ${stats?.domainCount ?? 0} domains · ${stats?.topicCount ?? 0} topics · ${stats?.conceptCount ?? 0} concepts · ${filteredGraph.edges.length} links`}
        </div>
        {stats && stats.totalPapers > 0 && !stats.hasExtractedRelationships && (
          <div className="text-[10px] text-amber-300 mt-1">
            Papers loaded without extracted topic/concept links yet — run analysis to expand relationships.
          </div>
        )}
        {stats?.truncated && (
          <div className="text-[10px] text-amber-300 mt-1">
            Showing {stats.renderedPapers} of {stats.totalPapers} most recent papers for smooth rendering.
          </div>
        )}
      </div>

      {/* Hover Tooltip (lightweight, pointer-events-none) */}
      {hoverInfo && hoverInfo.node.id !== selectedNodeId && (
        <div
          className="absolute z-20 pointer-events-none rounded-lg border border-white/15 bg-[rgba(11,15,26,0.94)] px-3 py-1.5 text-white max-w-[240px]"
          style={{
            left: Math.min(hoverInfo.x + 14, 720),
            top: Math.max(12, hoverInfo.y - 46),
          }}
        >
          <div className="text-[11px] font-semibold truncate">{hoverInfo.node.fullLabel}</div>
          <div className="text-[10px] text-slate-300 capitalize">
            {hoverInfo.node.type} · {hoverInfo.node.domainLabel} · {hoverInfo.node.degree} links
          </div>
        </div>
      )}

      {/* Selected Node & Related Papers Inspector */}
      {selectedNode && (
        <div className="absolute top-4 right-4 z-20 w-[min(340px,calc(100%-32px))] max-h-[calc(100%-150px)] overflow-y-auto rounded-xl border border-white/15 bg-[rgba(11,15,26,0.94)] p-4 text-white">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-1.5">
                <span
                  className="inline-block w-2.5 h-2.5 rounded-full"
                  style={{ backgroundColor: selectedNode.color }}
                />
                <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-300">
                  {selectedNode.type} · {selectedNode.domainLabel}
                </span>
              </div>
              <h3 className="text-sm font-semibold text-white mt-1 leading-snug">
                {selectedNode.fullLabel}
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setSelectedNodeId(null)}
              aria-label="Close inspector"
              className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {selectedNode.detail && (
            <p className="text-[11px] text-slate-300 mt-1.5">{selectedNode.detail}</p>
          )}

          {selectedNode.type === 'paper' && (
            <div className="mt-2.5 space-y-2 border-t border-white/10 pt-2.5">
              {selectedNode.authors && selectedNode.authors.length > 0 && (
                <div className="text-[11px] text-slate-300">
                  <span className="text-slate-400 font-medium">Authors: </span>
                  {selectedNode.authors.slice(0, 4).join(', ')}
                  {selectedNode.authors.length > 4 ? ` +${selectedNode.authors.length - 4}` : ''}
                </div>
              )}
              {selectedNode.abstract && (
                <p className="text-[11px] text-slate-400 line-clamp-4 leading-relaxed">
                  {selectedNode.abstract}
                </p>
              )}
              <div className="flex flex-wrap gap-1.5 text-[10px] text-slate-300">
                <span className="px-2 py-0.5 rounded bg-white/5 border border-white/10">
                  Status: {selectedNode.status ?? 'unknown'}
                </span>
                <span className="px-2 py-0.5 rounded bg-white/5 border border-white/10">
                  {selectedNode.pageCount ?? 0} pages
                </span>
                <span className="px-2 py-0.5 rounded bg-white/5 border border-white/10">
                  {selectedNode.indexedChunkCount ?? 0} indexed chunks
                </span>
              </div>

              {selectedNode.documentId && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={() => navigate(`/analysis?doc=${selectedNode.documentId}`)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#FF7518] text-white text-[11px] font-medium hover:bg-[#e56812] cursor-pointer"
                  >
                    <ExternalLink className="w-3 h-3" />
                    Analysis
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate(`/chat?doc=${selectedNode.documentId}`)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-white text-[11px] cursor-pointer"
                  >
                    <MessageSquare className="w-3 h-3" />
                    Ask
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate(`/paper-studio?citeDoc=${selectedNode.documentId}`)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-white text-[11px] cursor-pointer"
                  >
                    <PenTool className="w-3 h-3" />
                    Cite in Studio
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Related Papers */}
          {relatedInfo.relatedPapers.length > 0 && (
            <div className="mt-3 border-t border-white/10 pt-2.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                Related Papers ({relatedInfo.relatedPapers.length})
              </div>
              <div className="space-y-1">
                {relatedInfo.relatedPapers.map(({ node, reason }) => (
                  <button
                    key={node.id}
                    type="button"
                    onClick={() => {
                      setSelectedNodeId(node.id);
                      labRef.current?.focusNode(node.id);
                    }}
                    className="w-full text-left rounded-lg bg-white/5 hover:bg-white/10 px-2.5 py-1.5 transition-colors cursor-pointer"
                  >
                    <div className="text-[11px] font-medium text-white truncate">{node.fullLabel}</div>
                    <div className="text-[10px] text-slate-400 truncate">{reason}</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Connected Domains / Topics / Concepts */}
          {relatedInfo.linkedNodes.length > 0 && (
            <div className="mt-3 border-t border-white/10 pt-2.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                Connected Nodes ({relatedInfo.linkedNodes.length})
              </div>
              <div className="flex flex-wrap gap-1.5">
                {relatedInfo.linkedNodes.map(({ node }) => (
                  <button
                    key={node.id}
                    type="button"
                    onClick={() => {
                      setSelectedNodeId(node.id);
                      labRef.current?.focusNode(node.id);
                    }}
                    className="inline-flex items-center gap-1 rounded-md bg-white/5 hover:bg-white/15 border border-white/10 px-2 py-0.5 text-[10px] text-slate-200 cursor-pointer"
                  >
                    <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: node.color }} />
                    <span className="max-w-[140px] truncate">{node.label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {relatedInfo.relatedPapers.length === 0 && relatedInfo.linkedNodes.length === 0 && (
            <p className="mt-3 border-t border-white/10 pt-2.5 text-[11px] text-slate-400">
              No extracted relationships linked to this node in the active filters.
            </p>
          )}
        </div>
      )}

      {/* Collapsible Bottom Control Dock */}
      {!isEmptyLibrary && (
        <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-10 flex flex-col items-center max-w-[min(980px,95%)] w-full">
          <button
            type="button"
            onClick={() => setDockOpen((prev) => !prev)}
            className="mb-1.5 inline-flex items-center gap-1.5 px-3 py-1 rounded-t-lg border border-white/15 bg-[rgba(11,15,26,0.92)] text-[11px] font-medium text-slate-200 hover:text-white cursor-pointer"
          >
            {dockOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
            <span>{dockOpen ? 'Hide Controls (H)' : 'Show Controls (H)'}</span>
          </button>

          {dockOpen && (
            <div className="w-full rounded-xl border border-white/15 bg-[rgba(11,15,26,0.94)] px-4 py-3 text-white space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                {/* Search */}
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search papers, concepts…"
                    className="pl-8 pr-6 py-1 rounded-lg bg-white/5 border border-white/10 text-[11px] text-white placeholder:text-slate-400 focus:outline-none focus:border-[#FF7518] w-48"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      aria-label="Clear search"
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>

                {/* Domain Filter */}
                <select
                  aria-label="Filter by research domain"
                  value={selectedDomain}
                  onChange={(e) => setSelectedDomain(e.target.value)}
                  className="px-2.5 py-1 rounded-lg bg-[#161c2c] border border-white/15 text-[11px] text-white focus:outline-none focus:border-[#FF7518]"
                >
                  <option value="all">All Domains ({data?.domains.length ?? 0})</option>
                  {(data?.domains ?? []).map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.label} ({d.paperCount})
                    </option>
                  ))}
                </select>

                {/* Layout Selector */}
                <div className="flex items-center gap-1">
                  {LAYOUT_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setLayout(opt.id)}
                      className={cn(
                        'px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors cursor-pointer',
                        layout === opt.id
                          ? 'bg-[#FF7518] text-white'
                          : 'bg-white/5 text-slate-300 hover:bg-white/10'
                      )}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                {/* Node Type Filters */}
                <div className="flex items-center gap-1">
                  {(['paper', 'domain', 'topic', 'concept'] as ObservatoryNodeType[]).map((t) => (
                    <button
                      key={t}
                      type="button"
                      onClick={() => toggleNodeType(t)}
                      className={cn(
                        'inline-flex items-center gap-1 px-2 py-1 rounded-md text-[10px] font-medium border cursor-pointer capitalize',
                        enabledTypes[t]
                          ? 'bg-white/10 border-white/25 text-white'
                          : 'bg-transparent border-white/10 text-slate-500'
                      )}
                    >
                      <span
                        className="w-2 h-2 rounded-full"
                        style={{ backgroundColor: enabledTypes[t] ? NODE_TYPE_COLORS[t] : '#475569' }}
                      />
                      {t}s
                    </button>
                  ))}
                </div>

                {/* Labels, Refresh, Reset Camera */}
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setShowLabels((s) => !s)}
                    title="Toggle node labels"
                    className={cn(
                      'inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] border cursor-pointer',
                      showLabels
                        ? 'bg-white/15 border-white/25 text-white'
                        : 'bg-white/5 border-white/10 text-slate-400'
                    )}
                  >
                    <Tag className="w-3 h-3" />
                    Labels
                  </button>
                  <button
                    type="button"
                    onClick={() => void refetch()}
                    disabled={isFetching}
                    title="Refresh from Research Library"
                    className="p-1.5 rounded-md bg-white/5 hover:bg-white/10 text-slate-200 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={cn('w-3.5 h-3.5', isFetching && 'animate-spin')} />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedNodeId(null);
                      labRef.current?.resetCamera();
                    }}
                    title="Reset camera"
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white/5 hover:bg-white/10 text-[11px] text-slate-200 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Reset
                  </button>
                </div>
              </div>

              {/* Camera Snapshots */}
              <div className="pt-2 border-t border-white/10 flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={snapshotName}
                  onChange={(e) => setSnapshotName(e.target.value)}
                  placeholder="Save camera view…"
                  maxLength={100}
                  className="px-2.5 py-1 rounded-lg text-[11px] bg-white/5 border border-white/10 text-white placeholder:text-slate-400 focus:outline-none focus:border-[#FF7518] w-40"
                />
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleSaveSnapshot}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-white/10 hover:bg-white/15 text-white cursor-pointer disabled:opacity-50"
                >
                  <Bookmark className="w-3 h-3" />
                  {saving ? 'Saving…' : 'Save View'}
                </button>
                {snapshots.slice(0, 4).map((s) => (
                  <div
                    key={s.id}
                    className="inline-flex items-center gap-1 rounded-lg bg-white/5 border border-white/10 px-2 py-0.5 text-[11px]"
                  >
                    <button
                      type="button"
                      onClick={() => applySnapshot(s)}
                      className="text-slate-200 hover:text-white cursor-pointer"
                    >
                      {s.name}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteSnapshot(s.id)}
                      aria-label={`Delete ${s.name}`}
                      className="text-slate-400 hover:text-rose-400 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                ))}
                {highlightedNodeIds && (
                  <span className="ml-auto text-[10px] text-[#FFAA33]">
                    {highlightedNodeIds.size} match{highlightedNodeIds.size === 1 ? '' : 'es'}
                  </span>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
