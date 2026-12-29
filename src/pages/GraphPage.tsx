import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { Network, Search, ZoomIn, ZoomOut, RotateCcw } from 'lucide-react';
import { apiClient } from '../services/api.ts';
import type { GraphData } from '../types/research.ts';
import {
  Button,
  EmptyState,
  ErrorBanner,
  PageHeader,
  Panel,
  SkeletonRows,
} from '../components/ui.tsx';
import { ExplainInLanguageButton } from '../components/understandx/ExplainInLanguageButton.tsx';

const TYPE_META = {
  paper: { label: 'Papers', color: '#FF7518', radius: 13 },
  author: { label: 'Authors', color: '#34D399', radius: 9 },
  topic: { label: 'Topics', color: '#22D3EE', radius: 10 },
  algorithm: { label: 'Algorithms', color: '#FFAA33', radius: 9 },
  dataset: { label: 'Datasets', color: '#F472B6', radius: 8 },
  methodology: { label: 'Methods', color: '#C084FC', radius: 8 },
} as const;

type NodeType = keyof typeof TYPE_META;

export function GraphPage() {
  const navigate = useNavigate();
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['knowledge-graph'],
    queryFn: async () => (await apiClient.get<GraphData>('/knowledge-graph')).data,
  });

  const [activeTypes, setActiveTypes] = useState<Set<NodeType>>(
    () => new Set(['paper', 'author', 'topic', 'algorithm', 'dataset', 'methodology'])
  );
  const [search, setSearch] = useState('');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);

  const toggleType = (t: NodeType) => {
    setActiveTypes((prev) => {
      const next = new Set(prev);
      if (next.has(t)) next.delete(t);
      else next.add(t);
      return next;
    });
  };

  // Deterministic force-relaxed layout around concentric paper rings
  const layout = useMemo(() => {
    if (!data) return { nodes: [], edges: [] };
    const width = 920;
    const height = 580;
    const cx = width / 2;
    const cy = height / 2;

    const visibleNodes = data.nodes.filter((n) => activeTypes.has(n.type));
    const visibleIds = new Set(visibleNodes.map((n) => n.id));
    const visibleEdges = data.edges.filter(
      (e) => visibleIds.has(e.source) && visibleIds.has(e.target)
    );

    const papers = visibleNodes.filter((n) => n.type === 'paper');
    const others = visibleNodes.filter((n) => n.type !== 'paper');

    const pos = new Map<string, { x: number; y: number }>();

    papers.forEach((p, idx) => {
      const angle = (idx / Math.max(1, papers.length)) * Math.PI * 2 - Math.PI / 2;
      const r = papers.length === 1 ? 0 : Math.min(130, 45 + papers.length * 16);
      pos.set(p.id, { x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r });
    });

    others.forEach((n, idx) => {
      const angle = (idx / Math.max(1, others.length)) * Math.PI * 2;
      const typeRing = {
        topic: 195,
        algorithm: 225,
        author: 250,
        dataset: 270,
        methodology: 285,
        paper: 100,
      }[n.type];
      pos.set(n.id, {
        x: cx + Math.cos(angle) * typeRing,
        y: cy + Math.sin(angle) * typeRing * 0.82,
      });
    });

    // Lightweight deterministic spring/repulsion relaxation (25 passes)
    for (let iter = 0; iter < 25; iter++) {
      for (const e of visibleEdges) {
        const a = pos.get(e.source);
        const b = pos.get(e.target);
        if (!a || !b) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy) || 1;
        const target = 110;
        const pull = (dist - target) * 0.03;
        a.x += (dx / dist) * pull * 0.3;
        a.y += (dy / dist) * pull * 0.3;
        b.x -= (dx / dist) * pull * 0.7;
        b.y -= (dy / dist) * pull * 0.7;
      }
      for (let i = 0; i < visibleNodes.length; i++) {
        const a = pos.get(visibleNodes[i].id)!;
        for (let j = i + 1; j < visibleNodes.length; j++) {
          const b = pos.get(visibleNodes[j].id)!;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist = Math.hypot(dx, dy) || 0.1;
          const minDist = 42;
          if (dist < minDist) {
            const push = ((minDist - dist) / minDist) * 5;
            a.x -= (dx / dist) * push;
            a.y -= (dy / dist) * push;
            b.x += (dx / dist) * push;
            b.y += (dy / dist) * push;
          }
        }
        a.x = Math.max(48, Math.min(width - 48, a.x));
        a.y = Math.max(42, Math.min(height - 42, a.y));
      }
    }

    return {
      nodes: visibleNodes.map((n) => ({ ...n, ...pos.get(n.id)! })),
      edges: visibleEdges.map((e) => ({
        ...e,
        from: pos.get(e.source)!,
        to: pos.get(e.target)!,
      })),
    };
  }, [data, activeTypes]);

  const selectedNode = layout.nodes.find((n) => n.id === selectedNodeId) ?? null;
  const connectedEdges = selectedNode
    ? layout.edges.filter((e) => e.source === selectedNode.id || e.target === selectedNode.id)
    : [];
  const connectedNodeIds = new Set(
    connectedEdges.flatMap((e) => [e.source, e.target])
  );

  const queryLower = search.trim().toLowerCase();

  if (isLoading) return <SkeletonRows rows={6} />;
  if (error) return <ErrorBanner message={error instanceof Error ? error.message : 'Failed to load graph.'} onRetry={() => refetch()} />;

  if (!data || data.paperCount === 0) {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Knowledge Graph"
          description="Interactive network linking your analyzed papers, authors, topics, algorithms, datasets, and methodologies."
          icon={<Network className="w-5 h-5" />}
          accentColor="#C084FC"
        />
        <EmptyState
          icon={<Network className="w-5 h-5" />}
          title="No graph relationships yet"
          description="Upload and analyze academic papers to automatically map shared topics, authors, algorithms, datasets, and methodologies."
          action={<Button onClick={() => navigate('/upload')}>Upload Papers</Button>}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Knowledge Graph"
        description={`Mapping ${data.nodes.length} entities and ${data.edges.length} relationships across ${data.paperCount} analyzed paper(s).`}
        icon={<Network className="w-5 h-5" />}
        accentColor="#C084FC"
        actions={
          <ExplainInLanguageButton
            prompt="Explain how the key algorithms, datasets, and research topics across my papers connect to each other."
            label="Explain Connections"
          />
        }
      />

      {/* Toolbar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(Object.keys(TYPE_META) as NodeType[]).map((t) => {
            const meta = TYPE_META[t];
            const active = activeTypes.has(t);
            return (
              <button
                key={t}
                onClick={() => toggleType(t)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                  active
                    ? 'bg-surface border-border-strong text-fg'
                    : 'border-transparent bg-surface-muted/60 text-fg-muted'
                }`}
              >
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: active ? meta.color : '#94a3b8' }}
                />
                {meta.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-fg-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Highlight entity…"
              className="pl-8 pr-3 py-1.5 text-xs rounded-lg border border-border-strong bg-surface w-44"
            />
          </div>
          <Button variant="outline" size="sm" onClick={() => setZoom((z) => Math.min(1.6, z + 0.15))} title="Zoom in">
            <ZoomIn className="w-3.5 h-3.5" />
          </Button>
          <Button variant="outline" size="sm" onClick={() => setZoom((z) => Math.max(0.7, z - 0.15))} title="Zoom out">
            <ZoomOut className="w-3.5 h-3.5" />
          </Button>
          <Button variant="outline" size="sm" onClick={() => { setZoom(1); setSelectedNodeId(null); }} title="Reset view">
            <RotateCcw className="w-3.5 h-3.5" />
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <Panel className="lg:col-span-9 overflow-hidden bg-surface-muted/50">
          <div className="w-full h-[580px] overflow-auto flex items-center justify-center">
            <svg
              viewBox="0 0 920 580"
              className="w-full h-full transition-transform duration-150"
              style={{ transform: `scale(${zoom})`, transformOrigin: 'center center' }}
              role="img"
              aria-label="Research knowledge graph visualization"
            >
              {/* Edges */}
              {layout.edges.map((e, i) => {
                const isActive =
                  selectedNode && (e.source === selectedNode.id || e.target === selectedNode.id);
                const dimmed = selectedNode && !isActive;
                return (
                  <line
                    key={i}
                    x1={e.from.x}
                    y1={e.from.y}
                    x2={e.to.x}
                    y2={e.to.y}
                    stroke={isActive ? 'var(--rm-primary)' : 'rgba(146,153,171,0.28)'}
                    strokeWidth={isActive ? 1.8 : 1}
                    opacity={dimmed ? 0.18 : 1}
                  />
                );
              })}

              {/* Nodes */}
              {layout.nodes.map((node) => {
                const meta = TYPE_META[node.type];
                const matchesSearch =
                  queryLower.length > 0 && node.label.toLowerCase().includes(queryLower);
                const isSelected = selectedNode?.id === node.id;
                const dimmed =
                  (selectedNode && !isSelected && !connectedNodeIds.has(node.id)) ||
                  (queryLower.length > 0 && !matchesSearch);
                const r = meta.radius + Math.min(6, (node.weight - 1) * 2);

                return (
                  <g
                    key={node.id}
                    transform={`translate(${node.x}, ${node.y})`}
                    onClick={() => setSelectedNodeId(isSelected ? null : node.id)}
                    className="cursor-pointer"
                    opacity={dimmed ? 0.22 : 1}
                  >
                    <circle
                      r={r}
                      fill={meta.color}
                      stroke={isSelected || matchesSearch ? 'var(--rm-text)' : 'var(--rm-surface)'}
                      strokeWidth={isSelected || matchesSearch ? 2.5 : 1.5}
                    />
                    <text
                      y={r + 12}
                      textAnchor="middle"
                      fontSize="10"
                      className="fill-fg-secondary select-none pointer-events-none"
                      fontWeight={node.type === 'paper' || isSelected ? 600 : 400}
                    >
                      {node.label.length > 22 ? node.label.slice(0, 20) + '…' : node.label}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
        </Panel>

        <Panel className="lg:col-span-3 p-5 space-y-4">
          <h2 className="font-display text-sm font-semibold text-fg">
            Node Inspector
          </h2>
          {!selectedNode ? (
            <p className="text-xs text-fg-muted leading-relaxed">
              Click any node in the graph to highlight its connected papers, authors, topics, algorithms, datasets, and methodologies.
            </p>
          ) : (
            <div className="space-y-3">
              <div>
                <span className="text-xs font-medium capitalize text-fg-muted">
                  {selectedNode.type}
                </span>
                <h3 className="text-sm font-semibold text-fg mt-0.5 leading-snug">
                  {selectedNode.detail || selectedNode.label}
                </h3>
              </div>

              <div className="text-xs text-fg-secondary">
                Connections: <span className="font-mono tabular-nums font-medium">{connectedEdges.length}</span>
              </div>

              {selectedNode.documentId && (
                <Button
                  size="sm"
                  className="w-full"
                  onClick={() => navigate(`/analysis?doc=${selectedNode.documentId}`)}
                >
                  Open Paper Analysis
                </Button>
              )}

              <div className="pt-3 border-t border-border space-y-2 max-h-64 overflow-y-auto">
                <div className="text-[11px] font-medium text-fg-muted">Linked Entities</div>
                {connectedEdges.map((e, i) => {
                  const otherId = e.source === selectedNode.id ? e.target : e.source;
                  const other = layout.nodes.find((n) => n.id === otherId);
                  if (!other) return null;
                  return (
                    <button
                      key={i}
                      onClick={() => setSelectedNodeId(other.id)}
                      className="w-full text-left text-xs py-1 hover:text-primary-text flex items-center justify-between gap-2 cursor-pointer"
                    >
                      <span className="truncate">{other.label}</span>
                      <span className="text-[10px] text-fg-muted shrink-0">{other.type}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </Panel>
      </div>
    </div>
  );
}
