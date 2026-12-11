import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Crosshair, FileCode2, Focus, GitBranch, LayoutGrid, Minus, Move, Plus, Search, X } from 'lucide-react';
import type { BlastEdge, BlastNode } from '../types/review';
import {
  edgeGeometry, fitViewport, graphBounds, layoutGraph, NODE_HEIGHT, NODE_WIDTH,
  validEdges, zoomViewport, type Point, type Viewport,
} from '../utils/blastGraph';

interface BlastGraphProps {
  nodes: BlastNode[];
  edges: BlastEdge[];
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  highlightedNodeIds: string[];
  focusRequest: { ids: string[]; key: string } | null;
  onSelectNode: (id: string | null) => void;
  onSelectEdge: (id: string) => void;
}

const controlClass = 'inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 hover:text-indigo-600 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-indigo-300 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500';
const zoneLabels: Record<BlastNode['zone'], string> = {
  client: 'Interface', entry: 'API / Entrada', core: 'Lógica', data: 'Dados', ai: 'IA',
};

export function BlastGraph({ nodes, edges: rawEdges, selectedNodeId, selectedEdgeId, highlightedNodeIds, focusRequest, onSelectNode, onSelectEdge }: BlastGraphProps) {
  const edges = useMemo(() => validEdges(nodes, rawEdges), [nodes, rawEdges]);
  const graphKey = JSON.stringify([nodes.map((node) => node.id).sort(), edges.map((edge) => [edge.id, edge.from, edge.to]).sort()]);
  // Findings can stream in without changing topology or discarding manual positions.
  const initialPositions = useMemo(() => layoutGraph(nodes, edges), [graphKey]);
  const [positions, setPositions] = useState(initialPositions);
  const [view, setView] = useState<Viewport>({ x: 0, y: 0, zoom: 1 });
  const [query, setQuery] = useState('');
  const [hoveredNode, setHoveredNode] = useState<string | null>(null);
  const [hoveredEdge, setHoveredEdge] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const canvasRef = useRef<HTMLDivElement>(null);
  const sizeRef = useRef({ width: 0, height: 0 });
  const [size, setSize] = useState(sizeRef.current);
  const positionsRef = useRef(positions);
  const edgesRef = useRef(edges);
  const viewRef = useRef(view);
  positionsRef.current = positions;
  edgesRef.current = edges;
  viewRef.current = view;
  const dragRef = useRef<{
    pointerId: number; start: Point; view: Viewport; nodeId: string | null; node: Point | null; moved: boolean;
  } | null>(null);
  const markerId = useId().replace(/:/g, '');
  const bounds = useMemo(() => graphBounds(positions, edges), [positions, edges]);
  const highlighted = useMemo(() => new Set(highlightedNodeIds), [highlightedNodeIds]);
  const activeNode = hoveredNode ?? selectedNodeId;
  const activeEdge = hoveredEdge ?? selectedEdgeId;
  const selectedEdge = edges.find((edge) => edge.id === activeEdge);
  const neighbors = new Set(activeNode ? [activeNode] : []);
  if (activeNode) edges.forEach((edge) => {
    if (edge.from === activeNode || edge.to === activeNode) {
      neighbors.add(edge.from);
      neighbors.add(edge.to);
    }
  });
  const search = query.trim().toLocaleLowerCase();
  const matches = useMemo(() => nodes.filter((node) =>
    `${node.label} ${node.sublabel} ${node.files.join(' ')}`.toLocaleLowerCase().includes(search)
  ), [nodes, search]);
  const matchIds = new Set(matches.map((node) => node.id));
  const focus = useCallback((ids?: string[]) => {
    const current = positionsRef.current;
    const subset = ids?.length ? Object.fromEntries(ids.filter((id) => current[id]).map((id) => [id, current[id]])) : current;
    if (Object.keys(subset).length) {
      const { width, height } = sizeRef.current;
      setView(fitViewport(subset, width, height, ids?.length ? [] : edgesRef.current));
    }
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const observer = new ResizeObserver(([entry]) => {
      const previous = sizeRef.current;
      const next = { width: entry.contentRect.width, height: entry.contentRect.height };
      sizeRef.current = next;
      setSize(next);
      if (!next.width || !next.height) return;
      setView((current) => previous.width
        ? { ...current, x: current.x + (next.width - previous.width) / 2, y: current.y + (next.height - previous.height) / 2 }
        : fitViewport(positionsRef.current, next.width, next.height, edgesRef.current));
    });
    observer.observe(canvas);
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1);
      setView((current) => zoomViewport(current, current.zoom * Math.exp(-delta * (event.ctrlKey ? 0.008 : 0.002)), { x: event.clientX - rect.left, y: event.clientY - rect.top }));
    };
    canvas.addEventListener('wheel', wheel, { passive: false });
    return () => { observer.disconnect(); canvas.removeEventListener('wheel', wheel); };
  }, []);

  useEffect(() => {
    setPositions(initialPositions);
    positionsRef.current = initialPositions;
    const { width, height } = sizeRef.current;
    if (width && height) setView(fitViewport(initialPositions, width, height, edgesRef.current));
  }, [initialPositions]);

  const focusKey = focusRequest ? JSON.stringify([focusRequest.key, focusRequest.ids]) : '';
  useEffect(() => {
    if (focusRequest?.ids.length) focus(focusRequest.ids);
  }, [focusKey, initialPositions, focus]);

  const zoom = (factor: number) => setView((current) => zoomViewport(current, current.zoom * factor, { x: size.width / 2, y: size.height / 2 }));
  const selectNode = (id: string) => onSelectNode(id);
  const startDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (![0, 1].includes(event.button) || dragRef.current || (event.target as Element).closest('button, input, [data-edge], [data-minimap]')) return;
    const nodeId = event.button === 0 ? (event.target as Element).closest<HTMLElement>('[data-node-id]')?.dataset.nodeId ?? null : null;
    dragRef.current = { pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY }, view: viewRef.current, nodeId, node: nodeId ? positionsRef.current[nodeId] : null, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
    setDragging(true);
    if (nodeId) (event.target as Element).closest<HTMLElement>('[data-node-id]')?.focus({ preventScroll: true });
  };
  const moveDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.start.x;
    const dy = event.clientY - drag.start.y;
    if (Math.hypot(dx, dy) > 4) drag.moved = true;
    if (!drag.moved) return;
    if (drag.nodeId && drag.node) {
      const { nodeId, node } = drag;
      setPositions((current) => ({ ...current, [nodeId]: { x: node.x + dx / drag.view.zoom, y: node.y + dy / drag.view.zoom } }));
    } else {
      setView({ ...drag.view, x: drag.view.x + dx, y: drag.view.y + dy });
    }
  };
  const finishDrag = (event: React.PointerEvent<HTMLDivElement>, cancelled = false) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (!cancelled && !drag.moved) onSelectNode(drag.nodeId);
    dragRef.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-slate-50 dark:bg-slate-950">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white/90 px-4 py-2.5 dark:border-slate-800 dark:bg-slate-900/70">
        <form className="flex min-w-0 items-center gap-2" onSubmit={(event) => { event.preventDefault(); if (matches.length) focus(matches.map((node) => node.id)); }}>
          <Search className="h-4 w-4 shrink-0 text-slate-400" />
          <input value={query} onChange={(event) => setQuery(event.target.value)} aria-label="Buscar arquivo no grafo" placeholder="Buscar arquivo ou caminho…" className="w-40 bg-transparent text-xs text-slate-800 outline-none placeholder:text-slate-500 focus-visible:ring-2 focus-visible:ring-indigo-500 sm:w-56 dark:text-slate-200" />
          {search && <><span role="status" className="whitespace-nowrap text-[10px] text-slate-500">{matches.length} encontrados</span><button type="button" aria-label="Limpar busca" onClick={() => setQuery('')} className={controlClass}><X className="h-3.5 w-3.5" /></button><button disabled={!matches.length} title="Enquadrar resultados" aria-label="Enquadrar resultados" className={`${controlClass} disabled:opacity-30`}><Crosshair className="h-4 w-4" /></button></>}
        </form>
        <div className="flex items-center gap-2 text-[10px] text-slate-500">
          <span className="inline-flex items-center gap-1"><FileCode2 className="h-3.5 w-3.5" />{nodes.length} arquivos</span>
          <span className="inline-flex items-center gap-1"><GitBranch className="h-3.5 w-3.5" />{edges.length} relações</span>
        </div>
      </div>

      <div ref={canvasRef} role="region" aria-label="Grafo interativo de dependências entre arquivos" tabIndex={0}
        className={`relative min-h-[360px] flex-1 touch-none overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500 ${dragging ? 'cursor-grabbing' : 'cursor-grab'}`}
        style={{ backgroundImage: 'radial-gradient(circle, var(--graph-grid) 1px, transparent 1px)', backgroundSize: `${Math.max(12, 24 * view.zoom)}px ${Math.max(12, 24 * view.zoom)}px`, backgroundPosition: `${view.x}px ${view.y}px` }}
        onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={(event) => finishDrag(event)} onPointerCancel={(event) => finishDrag(event, true)}
        onLostPointerCapture={() => { dragRef.current = null; setDragging(false); }}
        onDoubleClick={(event) => { const id = (event.target as Element).closest<HTMLElement>('[data-node-id]')?.dataset.nodeId; if (!(event.target as Element).closest('button, input, [data-edge], [data-minimap]')) focus(id ? [id] : undefined); }}
        onKeyDown={(event) => {
          if ((event.target as Element).closest('input, button')) return;
          if (event.key === 'Escape') { onSelectNode(null); setQuery(''); }
          if (event.key === '+' || event.key === '=') { event.preventDefault(); zoom(1.2); }
          if (event.key === '-') { event.preventDefault(); zoom(1 / 1.2); }
          if (event.key === '0' || event.key === 'Home') { event.preventDefault(); focus(); }
          if (event.target === event.currentTarget && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
            event.preventDefault();
            setView((current) => ({ ...current, x: current.x + (event.key === 'ArrowLeft' ? 48 : event.key === 'ArrowRight' ? -48 : 0), y: current.y + (event.key === 'ArrowUp' ? 48 : event.key === 'ArrowDown' ? -48 : 0) }));
          }
        }}>
        {!nodes.length ? <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center"><GitBranch className="h-10 w-10 text-slate-300 dark:text-slate-700" /><p className="text-sm font-medium">Nenhum arquivo no mapa</p><p className="max-w-xs text-xs text-slate-500">Execute uma análise com arquivos alterados para explorar suas dependências.</p></div> : (
          <div className="absolute left-0 top-0 origin-top-left" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}>
            <svg className="absolute overflow-visible" style={{ left: bounds.x, top: bounds.y }} width={bounds.width} height={bounds.height} viewBox={`${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`} aria-label="Relações direcionadas entre os arquivos">
              <defs>{['default', 'active', 'danger'].map((kind) => <marker key={kind} id={`${markerId}-${kind}`} viewBox="0 0 12 12" refX="10" refY="6" markerWidth="12" markerHeight="12" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path d="M 1 1 L 10 6 L 1 11 Z" fill={`var(--graph-${kind === 'default' ? 'edge' : kind === 'active' ? 'accent' : 'danger'})`} /></marker>)}</defs>
              {edges.map((edge) => {
                const geometry = edgeGeometry(edge, positions, edges);
                if (!geometry) return null;
                const active = edge.id === activeEdge || !!activeNode && (edge.from === activeNode || edge.to === activeNode);
                const pathIndex = highlightedNodeIds.indexOf(edge.from);
                const danger = highlighted.has(edge.from) && highlighted.has(edge.to) && (highlightedNodeIds[pathIndex + 1] === edge.to || highlightedNodeIds[pathIndex - 1] === edge.to);
                const dim = search ? !matchIds.has(edge.from) && !matchIds.has(edge.to) : activeNode || activeEdge ? !active : highlighted.size ? !danger : false;
                const stroke = `var(--graph-${danger ? 'danger' : active ? 'accent' : 'edge'})`;
                const showLabel = active || danger;
                const label = edge.label.length > 22 ? `${edge.label.slice(0, 21)}…` : edge.label;
                const labelWidth = Math.min(170, label.length * 6 + 22);
                const from = nodes.find((node) => node.id === edge.from);
                const to = nodes.find((node) => node.id === edge.to);
                return <g key={edge.id} data-edge={edge.id} className="cursor-pointer transition-opacity duration-150" opacity={dim ? 0.12 : 1} onPointerDown={(event) => event.stopPropagation()} onMouseEnter={() => setHoveredEdge(edge.id)} onMouseLeave={() => setHoveredEdge(null)} onClick={() => onSelectEdge(edge.id)}>
                  <title>{`${from?.files.join(', ') || from?.label} → ${to?.files.join(', ') || to?.label}\n${edge.label}`}</title>
                  <path d={geometry.path} fill="none" stroke="transparent" strokeWidth="20" role="button" tabIndex={0} aria-label={`${from?.label} para ${to?.label}: ${edge.label}`} className="outline-none focus:stroke-indigo-500/30" onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelectEdge(edge.id); } }} />
                  <path d={geometry.path} fill="none" stroke={stroke} strokeWidth={active || danger ? 2.5 : 1.6} strokeLinecap="round" markerEnd={`url(#${markerId}-${danger ? 'danger' : active ? 'active' : 'default'})`} strokeDasharray={danger ? '7 5' : undefined} className={danger ? 'animate-dash-flow pointer-events-none' : 'pointer-events-none'} />
                  <circle cx={geometry.start.x} cy={geometry.start.y} r="3" fill={stroke} />
                  {showLabel && <g transform={`translate(${geometry.label.x}, ${geometry.label.y})`}><rect x={-labelWidth / 2} y={-12} width={labelWidth} height="24" rx="7" fill="var(--graph-label-bg)" stroke={stroke} strokeOpacity="0.35" /><text textAnchor="middle" dominantBaseline="central" fill="var(--graph-label-text)" fontSize="10" fontFamily="ui-monospace, monospace">{label}</text></g>}
                </g>;
              })}
            </svg>
            {nodes.map((node) => {
              const point = positions[node.id];
              if (!point) return null;
              const selected = selectedNodeId === node.id;
              const danger = highlighted.has(node.id);
              const related = neighbors.has(node.id) || selectedEdge?.from === node.id || selectedEdge?.to === node.id;
              const dim = search ? !matchIds.has(node.id) : activeNode || activeEdge ? !related : highlighted.size ? !danger : false;
              const path = node.files[0] || node.sublabel;
              const filename = node.files[0]?.split('/').pop() || node.label;
              const directory = node.files[0]?.split('/').slice(0, -1).join('/') || node.sublabel;
              const incoming = edges.filter((edge) => edge.to === node.id).length;
              const outgoing = edges.filter((edge) => edge.from === node.id).length;
              return <div key={node.id} data-node-id={node.id} role="button" tabIndex={0} aria-label={`Inspecionar ${path}`} aria-pressed={selected} title={`${node.files.join('\n') || node.label}\nArraste para mover · Enter para inspecionar`}
                className={`absolute flex flex-col justify-between rounded-xl border bg-white p-3.5 shadow-sm outline-none transition-[box-shadow,border-color,opacity] duration-150 hover:shadow-lg focus-visible:ring-2 focus-visible:ring-indigo-500 dark:bg-slate-900 ${selected ? 'border-indigo-500 ring-2 ring-indigo-500/25 shadow-lg shadow-indigo-500/10' : danger ? 'border-rose-400 ring-2 ring-rose-500/15' : node.status === 'indirect_impact' ? 'border-dashed border-amber-400/70 dark:border-amber-500/50' : 'border-slate-200 hover:border-indigo-400 dark:border-slate-700'} ${dragging ? 'cursor-grabbing' : 'cursor-grab'}`}
                style={{ left: point.x, top: point.y, width: NODE_WIDTH, height: NODE_HEIGHT, opacity: dim ? 0.25 : 1 }}
                onClick={(event) => { if (event.detail === 0) selectNode(node.id); }}
                onMouseEnter={() => setHoveredNode(node.id)} onMouseLeave={() => setHoveredNode(null)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); selectNode(node.id); }
                  const delta: Record<string, Point> = { ArrowLeft: { x: -20, y: 0 }, ArrowRight: { x: 20, y: 0 }, ArrowUp: { x: 0, y: -20 }, ArrowDown: { x: 0, y: 20 } };
                  if (delta[event.key]) { event.preventDefault(); event.stopPropagation(); const step = delta[event.key]; setPositions((current) => ({ ...current, [node.id]: { x: current[node.id].x + step.x, y: current[node.id].y + step.y } })); }
                }}>
                <div className="flex min-w-0 items-center gap-2.5"><span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${danger ? 'bg-rose-50 text-rose-600 dark:bg-rose-500/15 dark:text-rose-400' : 'bg-indigo-50 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-400'}`}><FileCode2 className="h-4 w-4" /></span><div className="min-w-0"><div className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">{filename}</div><div className="mt-0.5 truncate font-mono text-[10px] text-slate-500 dark:text-slate-400">{directory || '/'}</div></div>{node.findingIds.length > 0 && <span className="ml-auto rounded-md bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-600 dark:bg-rose-500/15 dark:text-rose-300">{node.findingIds.length}</span>}</div>
                <div className="flex items-center justify-between border-t border-slate-100 pt-2 text-[9px] dark:border-slate-800"><span className={`inline-flex items-center gap-1.5 font-medium ${node.status === 'indirect_impact' ? 'text-amber-700 dark:text-amber-400' : node.status === 'modified' ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-500'}`}><span className="h-1.5 w-1.5 rounded-full bg-current" />{node.status === 'indirect_impact' ? 'Impacto indireto' : node.status === 'modified' ? 'Alterado' : 'Sem alteração'}</span><span className="text-slate-400">{zoneLabels[node.zone]} · {incoming} ← / {outgoing} →</span></div>
              </div>;
            })}
          </div>
        )}

        <div className="absolute bottom-4 left-4 flex items-center gap-0.5 rounded-xl border border-slate-200 bg-white/95 p-1 shadow-lg shadow-slate-900/5 backdrop-blur dark:border-slate-700 dark:bg-slate-900/95">
          <button type="button" className={controlClass} title="Aproximar (+)" aria-label="Aproximar" onClick={() => zoom(1.2)}><Plus className="h-4 w-4" /></button>
          <button type="button" className={`${controlClass} w-12 text-[11px] font-medium tabular-nums`} title="Restaurar zoom de 100%" aria-label="Restaurar zoom de 100%" onClick={() => setView((current) => zoomViewport(current, 1, { x: size.width / 2, y: size.height / 2 }))}>{Math.round(view.zoom * 100)}%</button>
          <button type="button" className={controlClass} title="Afastar (-)" aria-label="Afastar" onClick={() => zoom(1 / 1.2)}><Minus className="h-4 w-4" /></button>
          <span className="mx-1 h-5 w-px bg-slate-200 dark:bg-slate-700" />
          <button type="button" className={controlClass} title="Enquadrar todos (0)" aria-label="Enquadrar todos os arquivos" onClick={() => focus()}><Focus className="h-4 w-4" /></button>
          <button type="button" className={controlClass} title="Reorganizar arquivos" aria-label="Reorganizar arquivos" onClick={() => { setPositions(initialPositions); positionsRef.current = initialPositions; focus(); }}><LayoutGrid className="h-4 w-4" /></button>
        </div>
        {!!nodes.length && <div data-minimap className="absolute bottom-4 right-4 hidden overflow-hidden rounded-xl border border-slate-200 bg-white/95 p-2 shadow-sm dark:border-slate-700 dark:bg-slate-900/95 lg:block"><div className="mb-1 text-[9px] font-medium uppercase tracking-wider text-slate-400">Visão geral</div><svg width="144" height="84" viewBox={`${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`} preserveAspectRatio="none" role="button" tabIndex={0} aria-label="Minimapa: clique para navegar; Enter para enquadrar tudo" className="cursor-crosshair outline-none focus-visible:ring-2 focus-visible:ring-indigo-500" onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); focus(); } }} onClick={(event) => { const rect = event.currentTarget.getBoundingClientRect(); const x = bounds.x + (event.clientX - rect.left) / rect.width * bounds.width; const y = bounds.y + (event.clientY - rect.top) / rect.height * bounds.height; setView((current) => ({ ...current, x: size.width / 2 - x * current.zoom, y: size.height / 2 - y * current.zoom })); }}>
          {edges.map((edge) => { const a = positions[edge.from], b = positions[edge.to]; return a && b ? <line key={edge.id} x1={a.x + NODE_WIDTH / 2} y1={a.y + NODE_HEIGHT / 2} x2={b.x + NODE_WIDTH / 2} y2={b.y + NODE_HEIGHT / 2} stroke="var(--graph-edge)" strokeWidth="4" /> : null; })}
          {nodes.map((node) => positions[node.id] && <rect key={node.id} x={positions[node.id].x} y={positions[node.id].y} width={NODE_WIDTH} height={NODE_HEIGHT} rx="14" fill={highlighted.has(node.id) ? 'var(--graph-danger)' : 'var(--graph-accent)'} opacity={selectedNodeId === node.id ? 1 : 0.5} />)}
          <rect x={-view.x / view.zoom} y={-view.y / view.zoom} width={size.width / view.zoom} height={size.height / view.zoom} fill="var(--graph-accent)" fillOpacity="0.07" stroke="var(--graph-accent)" strokeWidth="5" />
        </svg></div>}
        <div className="pointer-events-none absolute left-4 top-3 hidden items-center gap-1.5 rounded-full bg-white/80 px-2.5 py-1 text-[10px] text-slate-500 backdrop-blur sm:flex dark:bg-slate-950/80"><Move className="h-3 w-3" />Arraste para explorar · Role para zoom · Clique para inspecionar</div>
      </div>
    </div>
  );
}
