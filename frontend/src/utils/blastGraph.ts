import type { BlastEdge, BlastNode } from '../types/review';

export interface Point { x: number; y: number }
export interface Viewport extends Point { zoom: number }
export const NODE_WIDTH = 264;
export const NODE_HEIGHT = 112;
export const MIN_ZOOM = 0.12;
export const MAX_ZOOM = 2;

export function validEdges(nodes: BlastNode[], edges: BlastEdge[]) {
  const ids = new Set(nodes.map((node) => node.id));
  return edges.filter((edge) => ids.has(edge.from) && ids.has(edge.to));
}

export interface VisibleBlastGraphSelection {
  visibleNodes: BlastNode[];
  visibleEdges: BlastEdge[];
  hiddenCount: number;
  getHiddenNeighbors: (nodeId: string) => BlastNode[];
}

/**
 * Seleciona os nós e arestas visíveis do Blast Radius sem descartar nós ocultos,
 * permitindo expansão sob demanda por ID ou exibição completa.
 */
export function selectVisibleBlastGraph(
  allNodes: BlastNode[],
  allEdges: BlastEdge[],
  expandedNodeIds: ReadonlySet<string>,
  showAll: boolean
): VisibleBlastGraphSelection {
  const visibleNodes = showAll
    ? [...allNodes]
    : allNodes.filter((node) => node.defaultVisible !== false || expandedNodeIds.has(node.id));
  const visibleEdges = validEdges(visibleNodes, allEdges);
  const visibleIdSet = new Set(visibleNodes.map((node) => node.id));
  const nodeById = new Map(allNodes.map((node) => [node.id, node]));

  const getHiddenNeighbors = (nodeId: string): BlastNode[] => {
    const neighborIds = new Set<string>();
    for (const edge of allEdges) {
      if (edge.from === nodeId && edge.to !== nodeId && !visibleIdSet.has(edge.to)) {
        neighborIds.add(edge.to);
      } else if (edge.to === nodeId && edge.from !== nodeId && !visibleIdSet.has(edge.from)) {
        neighborIds.add(edge.from);
      }
    }
    const hiddenNeighbors: BlastNode[] = [];
    for (const id of neighborIds) {
      const neighbor = nodeById.get(id);
      if (neighbor) hiddenNeighbors.push(neighbor);
    }
    return hiddenNeighbors;
  };

  return {
    visibleNodes,
    visibleEdges,
    hiddenCount: allNodes.length - visibleNodes.length,
    getHiddenNeighbors,
  };
}

/** Condense cycles before ranking, so every acyclic dependency points right. */
export function layoutGraph(nodes: BlastNode[], rawEdges: BlastEdge[]): Record<string, Point> {
  const edges = validEdges(nodes, rawEdges);
  const outgoing = new Map(nodes.map((node) => [node.id, [] as string[]]));
  edges.forEach((edge) => outgoing.get(edge.from)!.push(edge.to));
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const stacked = new Set<string>();
  const components: string[][] = [];
  let nextIndex = 0;
  function visit(id: string) {
    index.set(id, nextIndex);
    low.set(id, nextIndex++);
    stack.push(id);
    stacked.add(id);
    for (const target of outgoing.get(id)!) {
      if (!index.has(target)) {
        visit(target);
        low.set(id, Math.min(low.get(id)!, low.get(target)!));
      } else if (stacked.has(target)) {
        low.set(id, Math.min(low.get(id)!, index.get(target)!));
      }
    }
    if (low.get(id) === index.get(id)) {
      const component: string[] = [];
      let member: string;
      do {
        member = stack.pop()!;
        stacked.delete(member);
        component.push(member);
      } while (member !== id);
      components.push(component);
    }
  }
  [...nodes].sort((a, b) => a.id.localeCompare(b.id)).forEach((node) => {
    if (!index.has(node.id)) visit(node.id);
  });
  const componentOf = new Map(components.flatMap((group, i) => group.map((id) => [id, i] as const)));
  const successors = components.map(() => new Set<number>());
  const indegree = components.map(() => 0);
  edges.forEach((edge) => {
    const from = componentOf.get(edge.from)!;
    const to = componentOf.get(edge.to)!;
    if (from !== to && !successors[from].has(to)) {
      successors[from].add(to);
      indegree[to]++;
    }
  });
  const ranks = components.map(() => 0);
  const queue = indegree.flatMap((degree, i) => degree === 0 ? [i] : []);
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const current = queue[cursor];
    for (const target of successors[current]) {
      ranks[target] = Math.max(ranks[target], ranks[current] + 1);
      if (--indegree[target] === 0) queue.push(target);
    }
  }
  const connected = new Set(edges.flatMap((edge) => [edge.from, edge.to]));
  const columns: string[][] = [];
  nodes.forEach((node) => {
    if (!connected.has(node.id)) return;
    const rank = ranks[componentOf.get(node.id)!];
    (columns[rank] ??= []).push(node.id);
  });
  columns.forEach((column) => column.sort());
  // Alternate barycentric sweeps to bring related files closer vertically.
  const order = new Map<string, number>();
  const updateOrder = () => columns.forEach((column) => column.forEach((id, i) => order.set(id, i)));
  updateOrder();
  for (let pass = 0; pass < 6; pass++) {
    const forward = pass % 2 === 0;
    for (const column of forward ? columns : [...columns].reverse()) {
      const barycenter = (id: string) => {
        const neighbors = edges.flatMap((edge) => forward
          ? edge.to === id ? [edge.from] : []
          : edge.from === id ? [edge.to] : []);
        return neighbors.length
          ? neighbors.reduce((sum, neighbor) => sum + order.get(neighbor)!, 0) / neighbors.length
          : order.get(id)!;
      };
      const centers = new Map(column.map((id) => [id, barycenter(id)]));
      column.sort((a, b) => centers.get(a)! - centers.get(b)! || order.get(a)! - order.get(b)!);
      updateOrder();
    }
  }
  const longEdges = edges.filter((edge) => ranks[componentOf.get(edge.to)!] - ranks[componentOf.get(edge.from)!] > 1);
  const top = 64 + longEdges.length * 20;
  const maxRows = Math.max(0, ...columns.map((column) => column.length));
  const positions: Record<string, Point> = {};
  columns.forEach((column, rank) => column.forEach((id, row) => {
    positions[id] = { x: 64 + rank * 424, y: top + ((maxRows - column.length) / 2 + row) * 164 };
  }));
  const isolated = nodes.filter((node) => !connected.has(node.id)).sort((a, b) => a.id.localeCompare(b.id));
  const isolatedColumns = columns.length || Math.min(4, Math.ceil(Math.sqrt(isolated.length)) || 1);
  const isolatedTop = maxRows ? top + maxRows * 164 + 40 : 64;
  isolated.forEach((node, i) => {
    positions[node.id] = { x: 64 + (i % isolatedColumns) * 424, y: isolatedTop + Math.floor(i / isolatedColumns) * 164 };
  });
  return positions;
}

export function graphBounds(positions: Record<string, Point>, edges: BlastEdge[] = []) {
  const points = Object.values(positions);
  if (!points.length) return { x: 0, y: 0, width: NODE_WIDTH, height: NODE_HEIGHT };
  const x = Math.min(...points.map((point) => point.x)) - 48;
  const labels = edges.flatMap((edge) => {
    const geometry = edgeGeometry(edge, positions, edges);
    return geometry ? [geometry.label] : [];
  });
  const y = Math.min(...points.map((point) => point.y), ...labels.map((point) => point.y - 24)) - 32;
  return {
    x, y,
    width: Math.max(...points.map((point) => point.x + NODE_WIDTH + 144), ...labels.map((point) => point.x + 140)) - x,
    height: Math.max(...points.map((point) => point.y + NODE_HEIGHT + 48), ...labels.map((point) => point.y + 24)) - y,
  };
}

export function fitViewport(positions: Record<string, Point>, width: number, height: number, edges: BlastEdge[] = []): Viewport {
  const bounds = graphBounds(positions, edges);
  const zoom = Math.max(MIN_ZOOM, Math.min(1, (width - 80) / bounds.width, (height - 100) / bounds.height));
  return { x: (width - bounds.width * zoom) / 2 - bounds.x * zoom, y: (height - bounds.height * zoom) / 2 - bounds.y * zoom, zoom };
}

export function zoomViewport(view: Viewport, zoom: number, anchor: Point): Viewport {
  const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
  const ratio = next / view.zoom;
  return { x: anchor.x - (anchor.x - view.x) * ratio, y: anchor.y - (anchor.y - view.y) * ratio, zoom: next };
}

/** Route to the actual card boundary; ports fan out for multiple connections. */
export function edgeGeometry(edge: BlastEdge, positions: Record<string, Point>, edges: BlastEdge[]) {
  const source = positions[edge.from];
  const target = positions[edge.to];
  if (!source || !target) return null;
  const outgoing = edges.filter((candidate) => candidate.from === edge.from);
  const incoming = edges.filter((candidate) => candidate.to === edge.to);
  const offset = (list: BlastEdge[]) => ((list.findIndex((candidate) => candidate.id === edge.id) + 1) / (list.length + 1) - 0.5) * 56;
  const sy = source.y + NODE_HEIGHT / 2 + offset(outgoing);
  const ty = target.y + NODE_HEIGHT / 2 + offset(incoming);
  const forward = target.x - source.x > NODE_WIDTH + 48;
  const backward = source.x - target.x > NODE_WIDTH + 48;
  const sx = source.x + (backward ? 0 : NODE_WIDTH);
  const tx = target.x + (forward ? 0 : NODE_WIDTH);
  const start = { x: sx, y: sy };
  const end = { x: tx, y: ty };
  if (forward && target.x - source.x > 600) {
    const longEdges = edges.filter((candidate) => {
      const a = positions[candidate.from];
      const b = positions[candidate.to];
      return a && b && b.x - a.x > 600;
    });
    const lane = Math.min(...Object.values(positions).map((point) => point.y)) - 32 - longEdges.findIndex((candidate) => candidate.id === edge.id) * 20;
    const exit = sx + 48;
    const entry = tx - 48;
    return { start, end, label: { x: (exit + entry) / 2, y: lane }, path: `M ${sx} ${sy} C ${exit} ${sy}, ${exit} ${lane}, ${exit} ${lane} L ${entry} ${lane} C ${entry} ${lane}, ${entry} ${ty}, ${tx} ${ty}` };
  }
  if (!forward && !backward) {
    const lane = Math.max(sx, tx) + 64 + (edges.indexOf(edge) % 4) * 18;
    // Self references leave and return through distinct ports.
    const endY = edge.from === edge.to ? ty + 30 : ty;
    return { start, end: { x: tx, y: endY }, label: { x: (sx + tx) / 8 + lane * 0.75, y: (sy + endY) / 2 }, path: `M ${sx} ${sy} C ${lane} ${sy}, ${lane} ${endY}, ${tx} ${endY}` };
  }
  const direction = forward ? 1 : -1;
  const curve = Math.max(64, Math.abs(tx - sx) * 0.5);
  return { start, end, label: { x: (sx + tx) / 2, y: (sy + ty) / 2 }, path: `M ${sx} ${sy} C ${sx + direction * curve} ${sy}, ${tx - direction * curve} ${ty}, ${tx} ${ty}` };
}
