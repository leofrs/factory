import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enrichBatchContext, MAX_CALLER_CONTEXT_CHARS } from './contextEnricher.js';
import type { StaticBlast } from './blastRadius.js';
import type { TouchedSymbolsEntry } from './cli/pipeline.js';
import type { FileDiff } from '../types/review.js';

const mkFile = (filePath: string): FileDiff => ({
  filePath,
  status: 'modified',
  additions: 2,
  deletions: 1,
  lines: [
    { type: 'remove', content: '', oldLineNumber: 1 },
    { type: 'add', content: '', newLineNumber: 1 },
  ],
});

test('enrichBatchContext extrai assinatura alterada, consumidor TS/JS reverso e consumidor HTTP frontend', async () => {
  const files: FileDiff[] = [
    mkFile('backend/ordersService.ts'),
    mkFile('backend/routes.ts'),
  ];

  const touchedSymbols: TouchedSymbolsEntry[] = [
    {
      filePath: 'backend/ordersService.ts',
      status: 'modified',
      additions: 2,
      deletions: 1,
      symbols: [
        { name: 'createOrder', signature: 'async function createOrder(userId: string, tax: number)', revision: 'new' },
      ],
    },
    {
      filePath: 'backend/routes.ts',
      status: 'modified',
      additions: 1,
      deletions: 0,
      symbols: [
        { name: 'POST /api/orders', signature: "app.post('/api/orders', …)", revision: 'new' },
      ],
    },
  ];

  const staticBlast: StaticBlast = {
    nodes: [
      { id: 'node-backend/ordersService.ts', label: 'ordersService.ts', sublabel: 'backend', zone: 'core', status: 'modified', files: ['backend/ordersService.ts'], findingIds: [] },
      { id: 'node-backend/routes.ts', label: 'routes.ts', sublabel: 'backend', zone: 'entry', status: 'modified', files: ['backend/routes.ts'], findingIds: [] },
      { id: 'node-backend/worker.ts', label: 'worker.ts', sublabel: 'backend', zone: 'core', status: 'indirect_impact', files: ['backend/worker.ts'], findingIds: [] },
      { id: 'node-frontend/Checkout.tsx', label: 'Checkout.tsx', sublabel: 'frontend', zone: 'client', status: 'indirect_impact', files: ['frontend/Checkout.tsx'], findingIds: [] },
    ],
    edges: [
      { id: 'e-backend/worker.ts-backend/ordersService.ts', from: 'node-backend/worker.ts', to: 'node-backend/ordersService.ts', label: 'importa createOrder' },
      { id: 'e-http-frontend/Checkout.tsx-backend/routes.ts-POST-/api/orders', from: 'node-frontend/Checkout.tsx', to: 'node-backend/routes.ts', label: 'HTTP POST /api/orders' },
    ],
    indirectlyImpacted: ['backend/worker.ts', 'frontend/Checkout.tsx'],
  };

  const sources: Record<string, string> = {
    'backend/ordersService.ts': 'export async function createOrder(userId: string, tax: number): Promise<void> {}\n',
    'backend/routes.ts': "app.post('/api/orders', handler);\n",
    'backend/worker.ts': `import { createOrder } from './ordersService';
export async function syncAll(users: string[]) {
  for (const u of users) {
    createOrder(u);
  }
}
`,
    'frontend/Checkout.tsx': `export async function submitOrder(payload: unknown) {
  return fetch('/api/orders', { method: 'POST', body: JSON.stringify(payload) });
}
`,
  };

  const oldSources: Record<string, string> = {
    'backend/ordersService.ts': 'export function createOrder(userId: string): void {}\n',
  };

  const enriched = await enrichBatchContext({
    batchFiles: ['backend/ordersService.ts', 'backend/routes.ts'],
    files,
    touchedSymbols,
    staticBlast,
    sources,
    oldSources,
  });

  assert.equal(enriched.signatureDiffs.length, 1);
  assert.equal(enriched.signatureDiffs[0].symbolName, 'createOrder');
  assert.ok(enriched.signatureDiffsBlock.includes('createOrder'));
  assert.ok(enriched.signatureDiffsBlock.includes('parâmetro adicionado/removido'));
  assert.ok(enriched.signatureDiffsBlock.includes('função passou a ser async'));

  assert.equal(enriched.callerSnippets.length, 2);
  const tsCaller = enriched.callerSnippets.find((s) => s.filePath === 'backend/worker.ts');
  const httpCaller = enriched.callerSnippets.find((s) => s.filePath === 'frontend/Checkout.tsx');
  assert.ok(tsCaller);
  assert.equal(tsCaller.insideLoop, true);
  assert.equal(tsCaller.enclosingSymbol, 'syncAll');

  assert.ok(httpCaller);
  assert.equal(httpCaller.symbolName, 'POST /api/orders');
  assert.equal(httpCaller.enclosingSymbol, 'submitOrder');
  assert.ok(enriched.callerContextBlock.includes('backend/worker.ts'));
  assert.ok(enriched.callerContextBlock.includes('frontend/Checkout.tsx'));
  assert.equal(
    enriched.totalChars,
    enriched.signatureDiffsBlock.length + enriched.callerContextBlock.length
  );
  assert.ok(enriched.totalChars <= MAX_CALLER_CONTEXT_CHARS);
});

test('enrichBatchContext prioriza símbolo removido e assinatura alterada antes de símbolo comum e tolera sources ausentes', async () => {
  const files: FileDiff[] = [mkFile('src/common.ts'), mkFile('src/critical.ts')];
  const touchedSymbols: TouchedSymbolsEntry[] = [
    {
      filePath: 'src/common.ts',
      status: 'modified',
      additions: 1,
      deletions: 0,
      symbols: [{ name: 'helperLog', signature: 'function helperLog(msg: string)', revision: 'new' }],
    },
    {
      filePath: 'src/critical.ts',
      status: 'modified',
      additions: 1,
      deletions: 1,
      symbols: [
        { name: 'legacyAuth', signature: 'function legacyAuth()', revision: 'old' },
        { name: 'verifyToken', signature: 'function verifyToken(t: string, strict: boolean)', revision: 'new' },
      ],
    },
  ];

  const staticBlast: StaticBlast = {
    nodes: [],
    edges: [
      { id: 'e1', from: 'node-src/consumerCommon.ts', to: 'node-src/common.ts', label: 'importa helperLog' },
      { id: 'e2', from: 'node-src/consumerMissing.ts', to: 'node-src/common.ts', label: 'importa helperLog' },
      { id: 'e3', from: 'node-src/consumerCritical.ts', to: 'node-src/critical.ts', label: 'importa legacyAuth, verifyToken' },
    ],
    indirectlyImpacted: ['src/consumerCommon.ts', 'src/consumerMissing.ts', 'src/consumerCritical.ts'],
  };

  const enriched = await enrichBatchContext({
    batchFiles: ['src/common.ts', 'src/critical.ts'],
    files,
    touchedSymbols,
    staticBlast,
    sources: {
      'src/common.ts': 'export function helperLog(msg: string) { console.log(msg); }\n',
      'src/critical.ts': 'export function verifyToken(t: string, strict: boolean) { return Boolean(t && strict); }\n',
      'src/consumerCommon.ts': 'export function a() { return helperLog("hi"); }\n',
      'src/consumerCritical.ts': 'export function b() { legacyAuth(); return verifyToken("abc"); }\n',
      // 'src/consumerMissing.ts' intencionalmente ausente para validar degradação segura sem I/O
    },
    oldSources: {
      'src/critical.ts': 'export function legacyAuth() {}\nexport function verifyToken(t: string) { return Boolean(t); }\n',
    },
  });

  assert.ok(enriched.callerSnippets.length >= 3);
  assert.equal(enriched.callerSnippets[0].symbolName, 'legacyAuth');
  assert.equal(enriched.callerSnippets[1].symbolName, 'verifyToken');
  assert.equal(enriched.callerSnippets[2].symbolName, 'helperLog');
  assert.ok(!enriched.callerContextBlock.includes('consumerMissing.ts'));
});

test('enrichBatchContext impõe orçamento rígido <= 4000 caracteres mesmo com muitos consumidores grandes', async () => {
  const files: FileDiff[] = [mkFile('src/core.ts')];
  const touchedSymbols: TouchedSymbolsEntry[] = [
    {
      filePath: 'src/core.ts',
      status: 'modified',
      additions: 1,
      deletions: 1,
      symbols: [{ name: 'computeHeavy', signature: 'function computeHeavy(x: number, y: number)', revision: 'new' }],
    },
  ];

  const edges: StaticBlast['edges'] = [];
  const sources: Record<string, string> = {
    'src/core.ts': 'export function computeHeavy(x: number, y: number): number { return x + y; }\n',
  };

  const paddingLine = '// ' + 'x'.repeat(160);
  for (let i = 0; i < 15; i++) {
    const consumer = `src/consumers/consumer_${i}.ts`;
    edges.push({
      id: `e-${i}`,
      from: `node-${consumer}`,
      to: 'node-src/core.ts',
      label: 'importa computeHeavy',
    });
    sources[consumer] = [
      paddingLine,
      paddingLine,
      paddingLine,
      paddingLine,
      paddingLine,
      paddingLine,
      `export function run_${i}() { return computeHeavy(1, 2); }`,
      paddingLine,
      paddingLine,
      paddingLine,
      paddingLine,
      paddingLine,
    ].join('\n');
  }

  const enriched = await enrichBatchContext({
    batchFiles: ['src/core.ts'],
    files,
    touchedSymbols,
    staticBlast: { nodes: [], edges, indirectlyImpacted: [] },
    sources,
    oldSources: {
      'src/core.ts': 'export function computeHeavy(x: number): number { return x; }\n',
    },
  });

  assert.equal(
    enriched.totalChars,
    enriched.signatureDiffsBlock.length + enriched.callerContextBlock.length
  );
  assert.ok(enriched.totalChars <= MAX_CALLER_CONTEXT_CHARS);
  assert.ok(enriched.signatureDiffsBlock.length > 0);
  assert.ok(enriched.callerContextBlock.length > 0);
});
