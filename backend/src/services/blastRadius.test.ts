import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildStaticBlastRadius, limitBlastRadius, loadPathAliases } from './blastRadius.js';
test('exact resolution avoids basename collisions and traverses barrels, aliases and Python', async () => {
  const sources: Record<string,string> = {
    'tsconfig.json': '{"compilerOptions":{"baseUrl":".","paths":{"@/*":["src/*"]}}}',
    'src/users/index.ts':'export function getUser() {}',
    'other/users.ts':'export function fake() {}',
    'src/barrel.ts':"export { getUser } from './users';",
    'src/consumer.ts':"import {getUser as load} from '@/users'; load();",
    'src/transitive.ts':"import {getUser} from './barrel.js'; getUser();",
    'other/consumer.ts':"import {fake} from './users'; fake();",
    'src/fake.ts':"// import {getUser} from './users';\nconst s = \"require('./users')\";",
    'pkg/api.py':'from .users import get_user\nget_user()',
    'pkg/users.py':'def get_user():\n    return 1',
  };
  const result = await buildStaticBlastRadius('/tmp/fixture', ['src/users/index.ts','pkg/users.py'],sources);
  assert.deepEqual(new Set(result.indirectlyImpacted),new Set(['src/barrel.ts','src/consumer.ts','src/transitive.ts','pkg/api.py']));
  assert.ok(result.edges.some(e=>e.from==='node-src/consumer.ts' && e.label.includes('getUser')));
  const limited=limitBlastRadius(result,[],2);
  assert.equal(limited.nodes.length, result.nodes.length);
  assert.equal(limited.nodes.filter((n) => n.defaultVisible).length, 2);
  assert.equal(limited.indirectlyImpacted.length,4);
});

test('loadPathAliases supports JSONC comments, trailing commas, subfolder configs and local extends', async () => {
  const sources: Record<string, string> = {
    'tsconfig.base.json': `{
      // Base config with comments and trailing commas
      "compilerOptions": {
        "baseUrl": ".",
        "paths": {
          "@shared/*": ["shared/*"],
        },
      },
    }`,
    'frontend/tsconfig.json': `{
      /* Inherits from root base config */
      "extends": "../tsconfig.base.json",
      "compilerOptions": {
        "baseUrl": ".",
        "paths": {
          "@/*": ["src/*"],
        },
      },
    }`,
    'shared/types.ts': 'export interface Order { id: string }',
    'frontend/src/utils/format.ts': 'export const formatPrice = (n: number) => n.toFixed(2);',
    'frontend/src/pages/OrderPage.tsx': `
      import { formatPrice } from '@/utils/format';
      import { Order } from '@shared/types';
      export const x = formatPrice(10);
    `,
  };

  const aliases = loadPathAliases('/tmp/monorepo', sources);
  assert.ok(aliases.some((c) => c.configPath === 'frontend/tsconfig.json'));

  const result = await buildStaticBlastRadius(
    '/tmp/monorepo',
    ['frontend/src/utils/format.ts', 'shared/types.ts'],
    sources
  );
  assert.ok(result.indirectlyImpacted.includes('frontend/src/pages/OrderPage.tsx'));
  assert.ok(
    result.edges.some(
      (e) =>
        e.from === 'node-frontend/src/pages/OrderPage.tsx' &&
        e.to === 'node-frontend/src/utils/format.ts'
    )
  );
  assert.ok(
    result.edges.some(
      (e) =>
        e.from === 'node-frontend/src/pages/OrderPage.tsx' &&
        e.to === 'node-shared/types.ts'
    )
  );
});

test('HTTP contracts link unmodified frontend callers to modified backend routes as indirect_impact + client zone', async () => {
  const sources: Record<string, string> = {
    'backend/src/routes/users.ts': `
      app.get('/api/users/:userId', async (req, res) => res.json({}));
      router.post('/api/users/:userId/roles', async (req, res) => res.json({}));
    `,
    'web/services/userService.ts': `
      export async function fetchUser(id: string) {
        return fetch(\`/api/users/\${id}?include=profile\`);
      }
      export async function assignRole(id: string) {
        return axios.post(\`/api/users/\${id}/roles\`, { role: 'admin' });
      }
    `,
    'web/services/unrelated.ts': `
      export async function fetchHealth() {
        return fetch('/api/health');
      }
    `,
  };

  const result = await buildStaticBlastRadius(
    '/tmp/fullstack',
    ['backend/src/routes/users.ts'],
    sources
  );

  assert.deepEqual(result.indirectlyImpacted, ['web/services/userService.ts']);
  const clientNode = result.nodes.find((n) => n.id === 'node-web/services/userService.ts');
  assert.ok(clientNode);
  assert.equal(clientNode.status, 'indirect_impact');
  assert.equal(clientNode.zone, 'client');

  assert.ok(
    result.edges.some(
      (e) =>
        e.from === 'node-web/services/userService.ts' &&
        e.to === 'node-backend/src/routes/users.ts' &&
        e.label === 'HTTP GET /api/users/:param'
    )
  );
  assert.ok(
    result.edges.some(
      (e) =>
        e.from === 'node-web/services/userService.ts' &&
        e.to === 'node-backend/src/routes/users.ts' &&
        e.label === 'HTTP POST /api/users/:param/roles'
    )
  );
});

test('limitBlastRadius preserves up to 80 nodes with defaultVisible=true for top 12 and critical exploit paths', () => {
  const makeBlast = (count: number) => ({
    nodes: Array.from({ length: count }, (_, i) => ({
      id: `node-src/file-${String(i).padStart(3, '0')}.ts`,
      label: `file-${i}.ts`,
      sublabel: 'src',
      zone: 'core' as const,
      status: 'indirect_impact' as const,
      files: [`src/file-${String(i).padStart(3, '0')}.ts`],
      findingIds: [],
    })),
    edges: Array.from({ length: count - 1 }, (_, i) => ({
      id: `e-${i}`,
      from: `node-src/file-${String(i).padStart(3, '0')}.ts`,
      to: `node-src/file-${String(i + 1).padStart(3, '0')}.ts`,
      label: 'importa',
    })),
    indirectlyImpacted: [],
  });

  const blast20 = makeBlast(20);
  const limited20 = limitBlastRadius(blast20, []);
  assert.equal(limited20.nodes.length, 20);
  assert.equal(limited20.nodes.filter((n) => n.defaultVisible).length, 12);
  assert.equal(limited20.nodes.filter((n) => n.defaultVisible === false).length, 8);
  assert.equal(limited20.edges.length, 19);

  // Nó de caminho crítico é forçado para defaultVisible: true
  const criticalFinding = {
    id: 'F1',
    filePath: 'src/file-019.ts',
    lineNumber: 1,
    severity: 'critical' as const,
    category: 'security' as const,
    source: 'ai' as const,
    confidence: 'high' as const,
    title: 'RCE',
    explanation: 'exp',
    suggestion: 'fix',
    exploitPathNodeIds: ['node-src/file-018.ts', 'node-src/file-019.ts'],
  };
  const limitedWithCritical = limitBlastRadius(blast20, [criticalFinding]);
  assert.equal(
    limitedWithCritical.nodes.find((n) => n.id === 'node-src/file-018.ts')?.defaultVisible,
    true
  );
  assert.equal(
    limitedWithCritical.nodes.find((n) => n.id === 'node-src/file-019.ts')?.defaultVisible,
    true
  );

  // Teto máximo de 80 nós quando grafo excede 80 nós
  const blast95 = makeBlast(95);
  const limited95 = limitBlastRadius(blast95, []);
  assert.equal(limited95.nodes.length, 80);
  assert.equal(limited95.nodes.filter((n) => n.defaultVisible).length, 12);
  assert.equal(limited95.nodes.filter((n) => n.defaultVisible === false).length, 68);
});
