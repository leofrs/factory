import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

// Exercise the real TypeScript utility without a browser or an extra test runtime.
const source = readFileSync(new URL('../src/utils/blastGraph.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
});
const { layoutGraph, validEdges, selectVisibleBlastGraph, edgeGeometry, graphBounds, fitViewport, zoomViewport, NODE_WIDTH, NODE_HEIGHT, MIN_ZOOM, MAX_ZOOM } =
  await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);

const node = (id) => ({ id, label: id.split('/').pop(), sublabel: '', files: [id], zone: 'core', status: 'modified', findingIds: [] });
const edge = (from, to, id = `${from}->${to}`) => ({ id, from, to, label: 'importa função' });
const noOverlap = (positions) => {
  const points = Object.values(positions);
  for (let i = 0; i < points.length; i++) for (let j = i + 1; j < points.length; j++) {
    assert.ok(Math.abs(points[i].x - points[j].x) >= NODE_WIDTH || Math.abs(points[i].y - points[j].y) >= NODE_HEIGHT, 'Cards must not overlap');
  }
};

test('layout follows dependency direction, including separate files with the same basename', () => {
  const nodes = ['web/users.ts', 'server/users.ts', 'shared/types.ts'].map(node);
  const edges = [edge(nodes[0].id, nodes[1].id), edge(nodes[1].id, nodes[2].id)];
  const positions = layoutGraph(nodes, edges);
  assert.ok(positions[nodes[0].id].x < positions[nodes[1].id].x);
  assert.ok(positions[nodes[1].id].x < positions[nodes[2].id].x);
  assert.deepEqual(layoutGraph([...nodes].reverse(), edges), positions);
  noOverlap(positions);
});

test('cycles retain every node and route their outgoing dependencies to the next layer', () => {
  const nodes = ['a', 'b', 'c', 'd', 'isolated'].map(node);
  const edges = [edge('a', 'b'), edge('b', 'a'), edge('b', 'c'), edge('c', 'd')];
  const positions = layoutGraph(nodes, edges);
  assert.equal(Object.keys(positions).length, nodes.length);
  assert.equal(positions.a.x, positions.b.x);
  assert.ok(positions.c.x > positions.b.x);
  assert.ok(positions.d.x > positions.c.x);
  assert.notEqual(edgeGeometry(edges[0], positions, edges).path, edgeGeometry(edges[1], positions, edges).path);
  noOverlap(positions);
});

test('empty graphs and large disconnected graphs are valid and do not overlap', () => {
  assert.deepEqual(layoutGraph([], []), {});
  const nodes = Array.from({ length: 100 }, (_, i) => node(`file-${i}`));
  const positions = layoutGraph(nodes, []);
  assert.equal(Object.keys(positions).length, 100);
  assert.equal(new Set(Object.values(positions).map((point) => point.x)).size, 4);
  noOverlap(positions);
});

test('dangling relations are removed without inventing replacement file connections', () => {
  const nodes = ['a', 'b'].map(node);
  const edges = [edge('a', 'b'), edge('a', 'missing'), edge('missing', 'b')];
  assert.deepEqual(validEdges(nodes, edges), [edges[0]]);
  assert.equal(edgeGeometry(edges[1], layoutGraph(nodes, edges), edges), null);
});

test('edges attach to exact file card boundaries and follow dragged cards in both directions', () => {
  const edges = [edge('a', 'b')];
  const positions = { a: { x: 0, y: 100 }, b: { x: 500, y: 300 } };
  const geometry = edgeGeometry(edges[0], positions, edges);
  assert.deepEqual(geometry.start, { x: NODE_WIDTH, y: 100 + NODE_HEIGHT / 2 });
  assert.deepEqual(geometry.end, { x: 500, y: 300 + NODE_HEIGHT / 2 });
  positions.b = { x: -600, y: -100 };
  const dragged = edgeGeometry(edges[0], positions, edges);
  assert.deepEqual(dragged.start, { x: 0, y: 100 + NODE_HEIGHT / 2 });
  assert.deepEqual(dragged.end, { x: -600 + NODE_WIDTH, y: -100 + NODE_HEIGHT / 2 });
  assert.notEqual(dragged.path, geometry.path);
});

test('multiple incoming edges use separate ports on their actual target', () => {
  const edges = [edge('a', 'c'), edge('b', 'c')];
  const positions = layoutGraph(['a', 'b', 'c'].map(node), edges);
  const routes = edges.map((item) => edgeGeometry(item, positions, edges));
  assert.equal(routes[0].end.x, positions.c.x);
  assert.equal(routes[1].end.x, positions.c.x);
  assert.notEqual(routes[0].end.y, routes[1].end.y);
});

test('long dependency routes run above intermediate cards and fit inside graph bounds', () => {
  const edges = [edge('a', 'b'), edge('b', 'c'), edge('a', 'c')];
  const positions = layoutGraph(['a', 'b', 'c'].map(node), edges);
  const route = edgeGeometry(edges[2], positions, edges);
  assert.ok(route.label.y < Math.min(...Object.values(positions).map((point) => point.y)));
  const bounds = graphBounds(positions, edges);
  assert.ok(route.label.y > bounds.y);
  const view = fitViewport(positions, 1000, 700, edges);
  for (const point of [route.label, ...Object.values(positions)]) {
    assert.ok(point.x * view.zoom + view.x >= 0);
    assert.ok(point.y * view.zoom + view.y >= 0);
    assert.ok(point.y * view.zoom + view.y < 700);
  }
});

test('focusing a distant file does not include the world origin', () => {
  const position = { x: -4000, y: 8000 };
  const view = fitViewport({ file: position }, 1000, 700);
  const center = { x: (position.x + NODE_WIDTH / 2) * view.zoom + view.x, y: (position.y + NODE_HEIGHT / 2) * view.zoom + view.y };
  assert.equal(view.zoom, 1);
  assert.ok(Math.abs(center.x - 500) < 100);
  assert.ok(Math.abs(center.y - 350) < 100);
});

test('zoom preserves the point under the cursor and clamps safely', () => {
  const view = { x: 80, y: -120, zoom: 0.6 };
  const anchor = { x: 340, y: 200 };
  for (const requested of [1.5, 0.001, 100]) {
    const next = zoomViewport(view, requested, anchor);
    assert.ok(next.zoom >= MIN_ZOOM && next.zoom <= MAX_ZOOM);
    assert.ok(Math.abs((anchor.x - view.x) / view.zoom - (anchor.x - next.x) / next.zoom) < 1e-8);
    assert.ok(Math.abs((anchor.y - view.y) / view.zoom - (anchor.y - next.y) / next.zoom) < 1e-8);
  }
});

test('self references have distinct boundary ports instead of a zero-length edge', () => {
  const edges = [edge('a', 'a')];
  const positions = layoutGraph([node('a')], edges);
  const route = edgeGeometry(edges[0], positions, edges);
  assert.notDeepEqual(route.start, route.end);
  assert.equal(route.end.x, positions.a.x + NODE_WIDTH);
  assert.ok(route.end.y < positions.a.y + NODE_HEIGHT);
});

test('selectVisibleBlastGraph handles defaultVisible, hidden neighbors, on-demand expansion and showAll mode', () => {
  const nodes = [
    { ...node('a'), defaultVisible: true },
    { ...node('b'), defaultVisible: true },
    { ...node('c'), defaultVisible: false },
    { ...node('d'), defaultVisible: false },
  ];
  const edges = [edge('a', 'b'), edge('a', 'c'), edge('c', 'd')];

  // Visibilidade inicial: apenas defaultVisible !== false
  const initial = selectVisibleBlastGraph(nodes, edges, new Set(), false);
  assert.deepEqual(initial.visibleNodes.map((n) => n.id), ['a', 'b']);
  assert.deepEqual(initial.visibleEdges.map((e) => e.id), ['a->b']);
  assert.equal(initial.hiddenCount, 2);
  assert.deepEqual(initial.getHiddenNeighbors('a').map((n) => n.id), ['c']);
  assert.deepEqual(initial.getHiddenNeighbors('b').map((n) => n.id), []);

  // Expansão sob demanda via expandedNodeIds revela nó 'c' e sua aresta 'a->c'
  const expanded = selectVisibleBlastGraph(nodes, edges, new Set(['c']), false);
  assert.deepEqual(expanded.visibleNodes.map((n) => n.id), ['a', 'b', 'c']);
  assert.deepEqual(expanded.visibleEdges.map((e) => e.id), ['a->b', 'a->c']);
  assert.equal(expanded.hiddenCount, 1);
  assert.deepEqual(expanded.getHiddenNeighbors('c').map((n) => n.id), ['d']);

  // Modo showAll mostra todos os nós e arestas
  const all = selectVisibleBlastGraph(nodes, edges, new Set(), true);
  assert.deepEqual(all.visibleNodes.map((n) => n.id), ['a', 'b', 'c', 'd']);
  assert.deepEqual(all.visibleEdges.map((e) => e.id), ['a->b', 'a->c', 'c->d']);
  assert.equal(all.hiddenCount, 0);
  assert.deepEqual(all.getHiddenNeighbors('a'), []);
});
