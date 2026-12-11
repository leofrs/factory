import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Parser from 'web-tree-sitter';
import {
  computeStructuralComplexity,
  extractAstContextUnits,
  extractAstDependencies,
  extractHttpContracts,
  extractSignatureDiffs,
  extractSymbolUsages,
  extractTouchedSymbols,
  normalizeRoutePath,
} from './astService.js';
import type { FileDiff } from '../types/review.js';
const file = (filePath: string, line: number): FileDiff => ({ filePath, status: 'modified', additions: 1, deletions: 0, lines: [{ type: 'add', content: '', newLineNumber: line }] });
test('WASM TS/TSX/JS/JSX/Python: exact symbol bounds, Unicode, nested methods and arrows', async () => {
  for (const ext of ['ts','tsx','js','jsx']) {
    const source = '// ação 😀\nexport class Store {\n  getUser() {\n    return 1;\n  }\n}\nconst untouched = () => 2;\n';
    const units = await extractAstContextUnits(file(`a.${ext}`, 4), source);
    assert.deepEqual(units.map(u => [u.symbolName, u.startLine, u.endLine, u.lineRange]), [['Store',2,6,'2-6'], ['getUser',3,5,'3-5']]);
    assert.equal((await extractAstContextUnits(file(`a.${ext}`, 7), source))[0].symbolName, 'untouched');
  }
  const py = await extractAstContextUnits(file('a.py', 3), 'def get_user(x):\n    # comment\n    return x\n');
  assert.deepEqual(py.map(u => [u.symbolName,u.startLine,u.endLine]), [['get_user',1,3]]);
  assert.deepEqual(await extractAstContextUnits(file('a.zig', 1), 'fn main() void {}'), []);
});
test('AST dependencies ignore comments/strings and preserve aliases, require, exports and Python imports', async () => {
  const deps = await extractAstDependencies('a.ts', `// import { fake } from './fake';\nconst text = "require('./fake')";\nimport { getUser as load } from './users';\nimport * as api from './api';\nconst { save: persist } = require('./db');\nexport { getUser } from './users';\nload(); api.run(); persist();`);
  assert.deepEqual(deps.imports.map(i => i.source), ['./users','./api','./db','./users']);
  assert.deepEqual(deps.imports[0].bindings, [{ imported:'getUser',local:'load' }]);
  assert.ok(deps.calls.includes('api.run'));
  const py = await extractAstDependencies('a.py', 'from .users import get_user as load\nload()\n');
  assert.equal(py.imports[0].source, '.users');
  assert.deepEqual(py.imports[0].bindings, [{ imported:'get_user',local:'load' }]);
});
test('manifest reports touched route signatures', async () => {
  const result = await extractTouchedSymbols(file('route.ts', 1), "router.get('/users', handler);\n");
  assert.ok(result.symbols.some(s => s.name === 'GET /users'));
});
test('deleted symbols use old coordinates', async () => {
  const changed: FileDiff = { ...file('a.ts', 1), status:'deleted', lines:[{type:'remove', content:'', oldLineNumber:2}] };
  const units = await extractAstContextUnits(changed, 'function gone() {\n return 1;\n}\n');
  assert.equal(units[0].revision, 'old');
  assert.equal(units[0].lineRange, '1-3');
});

test('normalizeRoutePath strips domains/query strings and canonicalizes dynamic params', () => {
  assert.equal(normalizeRoutePath('/api/users/${id}'), '/api/users/:param');
  assert.equal(normalizeRoutePath('/api/users/:userId'), '/api/users/:param');
  assert.equal(normalizeRoutePath('/api/users/{user_id}?active=true#top'), '/api/users/:param');
  assert.equal(normalizeRoutePath('https://api.example.com/api/orders/${order.id}/items/'), '/api/orders/:param/items');
  assert.equal(normalizeRoutePath('${API_URL}/api/projects/${pid}'), '/api/projects/:param');
});

test('extractHttpContracts extracts Express/NestJS/FastAPI routes and fetch/axios/wrapper calls while ignoring comments', async () => {
  const expressSrc = `
    // router.get('/api/commented', handler);
    /* app.post('/api/block-comment', handler); */
    router.get('/api/users/:userId', getUser);
    app.post('/api/orders', createOrder);
  `;
  const expressContracts = await extractHttpContracts('backend/routes.ts', expressSrc);
  assert.deepEqual(
    expressContracts.definitions.map((d) => `${d.method} ${d.normalizedPath}`),
    ['GET /api/users/:param', 'POST /api/orders']
  );

  const nestSrc = `
    @Controller('/api/products')
    export class ProductsController {
      @Get(':id')
      findOne() {}
      @Delete(':id')
      remove() {}
    }
  `;
  const nestContracts = await extractHttpContracts('backend/products.controller.ts', nestSrc);
  assert.deepEqual(
    nestContracts.definitions.map((d) => `${d.method} ${d.normalizedPath}`),
    ['GET /api/products/:param', 'DELETE /api/products/:param']
  );

  const pySrc = `
# @app.get('/api/ignored')
@app.get('/api/users/{user_id}')
def get_user(user_id: int):
    return {}
  `;
  const pyContracts = await extractHttpContracts('backend/main.py', pySrc);
  assert.deepEqual(
    pyContracts.definitions.map((d) => `${d.method} ${d.normalizedPath}`),
    ['GET /api/users/:param']
  );

  const frontSrc = `
    // fetch('/api/commented-call')
    export async function loadUser(id: string) {
      await fetch(\`/api/users/\${id}?full=1\`);
      await axios.post('/api/orders', { item: 1 });
      await apiClient.delete(\`/api/products/\${id}\`);
    }
  `;
  const frontContracts = await extractHttpContracts('frontend/src/api.ts', frontSrc);
  assert.deepEqual(
    frontContracts.calls.map((c) => `${c.method} ${c.normalizedPath}`),
    ['GET /api/users/:param', 'POST /api/orders', 'DELETE /api/products/:param']
  );
});

test('extractSymbolUsages captures calls, new, JSX, member_expression, Python call/attribute and HTTP routes while ignoring comments/strings', async () => {
  const tsxSrc = `// calculatePrice(10)
const note = "new OrderService() <MyComponent /> api.calculatePrice()";
export class Checkout {
  run(items: number[]) {
    const svc = new OrderService();
    return items.map((x) => svc.calculatePrice(x));
  }
}
export const Page = () => {
  for (let i = 0; i < 2; i++) {
    fetchOrders();
  }
  return <MyComponent title="ok" />;
};
while (false) {
  calculatePrice(1);
}
`;

  const usages = await extractSymbolUsages(
    'frontend/Checkout.tsx',
    tsxSrc,
    ['OrderService', 'calculatePrice', 'MyComponent', 'fetchOrders'],
    10
  );

  // Comentário (linha 1) e string (linha 2) não devem aparecer
  assert.ok(usages.every((u) => u.line > 2));

  const svcNew = usages.find((u) => u.symbolName === 'OrderService');
  assert.ok(svcNew);
  assert.equal(svcNew.enclosingSymbol, 'run');
  assert.equal(svcNew.insideLoop, false);

  const calcInMap = usages.find((u) => u.symbolName === 'calculatePrice' && u.enclosingSymbol === 'run');
  assert.ok(calcInMap);
  assert.equal(calcInMap.insideLoop, true);
  assert.ok(calcInMap.snippet.includes('6:     return items.map((x) => svc.calculatePrice(x));'));

  const fetchInFor = usages.find((u) => u.symbolName === 'fetchOrders');
  assert.ok(fetchInFor);
  assert.equal(fetchInFor.enclosingSymbol, 'Page');
  assert.equal(fetchInFor.insideLoop, true);

  const jsxOutsideLoop = usages.find((u) => u.symbolName === 'MyComponent');
  assert.ok(jsxOutsideLoop);
  assert.equal(jsxOutsideLoop.enclosingSymbol, 'Page');
  assert.equal(jsxOutsideLoop.insideLoop, false);

  const whileAtModule = usages.find(
    (u) => u.symbolName === 'calculatePrice' && u.enclosingSymbol === '<module>'
  );
  assert.ok(whileAtModule);
  assert.equal(whileAtModule.insideLoop, true);

  // Respeita maxSnippetsPerFile
  const limited = await extractSymbolUsages(
    'frontend/Checkout.tsx',
    tsxSrc,
    ['OrderService', 'calculatePrice', 'MyComponent', 'fetchOrders'],
    2
  );
  assert.equal(limited.length, 2);

  // Python call e attribute + list_comprehension
  const pySrc = `# compute(1)
msg = "helper.compute(2)"
def handle_batch(items, helper):
    vals = [helper.compute(x) for x in items]
    return summarize(vals)
`;
  const pyUsages = await extractSymbolUsages('worker.py', pySrc, ['compute', 'summarize'], 5);
  assert.equal(pyUsages.length, 2);
  assert.deepEqual(
    pyUsages.map((u) => [u.symbolName, u.enclosingSymbol, u.insideLoop]),
    [
      ['compute', 'handle_batch', true],
      ['summarize', 'handle_batch', false],
    ]
  );

  // Rotas HTTP via extractHttpContracts().calls
  const httpSrc = `// fetch('/api/orders')
const label = "GET /api/orders";
async function loadDashboard() {
  await fetch('/api/orders');
  await axios.post('/api/orders', { a: 1 });
}
`;
  const httpUsages = await extractSymbolUsages('frontend/dash.ts', httpSrc, ['GET /api/orders'], 5);
  assert.equal(httpUsages.length, 1);
  assert.equal(httpUsages[0].symbolName, 'GET /api/orders');
  assert.equal(httpUsages[0].line, 4);
  assert.equal(httpUsages[0].enclosingSymbol, 'loadDashboard');
  assert.equal(httpUsages[0].insideLoop, false);
});

test('extractSignatureDiffs detects params, return type, async changes, removed symbols and ignores unchanged signatures', async () => {
  const oldSrc = `
export function unchanged(a: number): number {
  return a + 1;
}
export function loadUser(id: string): User {
  return db.get(id);
}
export const formatTotal = (amount: number) => amount.toFixed(2);
export function legacyToken() {
  return 'old';
}
`;
  const newSrc = `
export function unchanged(a: number): number {
  return a + 2; // só corpo mudou
}
export async function loadUser(id: string, includeRoles = false): Promise<User | null> {
  return db.get(id, includeRoles);
}
export const formatTotal = (amount: number, currency: string) => \`\${currency} \${amount}\`;
`;

  const diffs = await extractSignatureDiffs(file('src/users.ts', 5), oldSrc, newSrc);
  assert.equal(diffs.length, 3);
  assert.ok(!diffs.some((d) => d.symbolName === 'unchanged'));

  const loadUserDiff = diffs.find((d) => d.symbolName === 'loadUser');
  assert.ok(loadUserDiff);
  assert.deepEqual(loadUserDiff.changeKinds, ['params_changed', 'return_type_changed', 'async_changed']);
  assert.ok(loadUserDiff.summary.includes('parâmetro adicionado/removido'));
  assert.ok(loadUserDiff.summary.includes('tipo de retorno alterado'));
  assert.ok(loadUserDiff.summary.includes('função passou a ser async'));

  const formatDiff = diffs.find((d) => d.symbolName === 'formatTotal');
  assert.ok(formatDiff);
  assert.deepEqual(formatDiff.changeKinds, ['params_changed']);

  const legacyDiff = diffs.find((d) => d.symbolName === 'legacyToken');
  assert.ok(legacyDiff);
  assert.deepEqual(legacyDiff.changeKinds, ['removed']);
  assert.equal(legacyDiff.summary, 'símbolo removido');
  assert.equal(legacyDiff.newSignature, null);

  // Arquivo deletado marca todos os símbolos antigos como removidos
  const deletedDiffs = await extractSignatureDiffs(
    { ...file('src/old.ts', 1), status: 'deleted', lines: [{ type: 'remove', content: '', oldLineNumber: 1 }] },
    'export function gone(x: number) { return x; }\n',
    ''
  );
  assert.equal(deletedDiffs.length, 1);
  assert.equal(deletedDiffs[0].symbolName, 'gone');
  assert.deepEqual(deletedDiffs[0].changeKinds, ['removed']);
});

test('computeStructuralComplexity calculates cyclomatic, maxNestingDepth, lineCount and complexity buckets via real AST', async () => {
  const require = createRequire(import.meta.url);
  await Parser.init();
  const parser = new Parser();
  const tsLang = await Parser.Language.load(
    require.resolve('tree-sitter-wasms/out/tree-sitter-typescript.wasm')
  );
  parser.setLanguage(tsLang);

  try {
    const lowTree = parser.parse('function simple(a: number) {\n  return a + 1;\n}\n');
    const lowMetrics = computeStructuralComplexity(lowTree.rootNode.namedChildren[0]);
    assert.equal(lowMetrics.cyclomatic, 1);
    assert.equal(lowMetrics.maxNestingDepth, 0);
    assert.equal(lowMetrics.lineCount, 3);
    assert.equal(lowMetrics.complexity, 'low');
    lowTree.delete();

    const mediumSrc = `function classify(a: boolean, b: boolean, items: number[]) {
  if (a && b) {
    for (const item of items) {
      if (item > 0) {
        return item;
      }
    }
  } else if (a || b) {
    return 0;
  }
  return -1;
}`;
    const medTree = parser.parse(mediumSrc);
    const medMetrics = computeStructuralComplexity(medTree.rootNode.namedChildren[0]);
    // decision points: if (1), && (2), for_of (3), if (4), else-if (5), || (6) -> cyclomatic = 7; depth: if->for->if = 3
    assert.equal(medMetrics.cyclomatic, 7);
    assert.equal(medMetrics.maxNestingDepth, 3);
    assert.equal(medMetrics.complexity, 'medium');
    medTree.delete();

    const highSrc = `function deeplyNested(a: boolean, b: boolean, c: boolean, d: boolean) {
  if (a) {
    if (b) {
      for (let i = 0; i < 3; i++) {
        while (c) {
          if (d) return 1;
        }
      }
    }
  }
  return 0;
}`;
    const highTree = parser.parse(highSrc);
    const highMetrics = computeStructuralComplexity(highTree.rootNode.namedChildren[0]);
    assert.equal(highMetrics.maxNestingDepth, 5);
    assert.equal(highMetrics.complexity, 'high');
    highTree.delete();
  } finally {
    parser.delete();
  }
});

test('Tree-sitter supports Go, Java, Rust, Ruby and C# symbols, complexity metrics and imports', async () => {
  // Go
  const goSrc = `package main
import (
  "fmt"
  alias "example.com/pkg"
)
type User struct { Name string }
func (u *User) GetName() string {
  if u.Name != "" && len(u.Name) > 0 {
    return u.Name
  }
  return ""
}`;
  const goUnits = await extractAstContextUnits(file('service.go', 8), goSrc);
  assert.ok(goUnits.some((u) => u.symbolName === 'GetName' && (u.cyclomaticComplexity ?? 0) >= 3));
  const goTypeUnits = await extractAstContextUnits(file('service.go', 6), goSrc);
  assert.ok(goTypeUnits.some((u) => u.symbolName === 'User'));
  const goDeps = await extractAstDependencies('service.go', goSrc);
  assert.deepEqual(goDeps.imports.map((i) => i.source), ['fmt', 'example.com/pkg']);

  // Java
  const javaSrc = `package com.app;
import java.util.List;
public class OrderService {
  public OrderService() {}
  public int calc(int a) {
    if (a > 0) {
      return a;
    }
    return 0;
  }
}`;
  const javaUnits = await extractAstContextUnits(file('OrderService.java', 6), javaSrc);
  assert.ok(javaUnits.some((u) => u.symbolName === 'OrderService'));
  assert.ok(javaUnits.some((u) => u.symbolName === 'calc' && u.cyclomaticComplexity === 2));
  const javaDeps = await extractAstDependencies('OrderService.java', javaSrc);
  assert.deepEqual(javaDeps.imports.map((i) => i.source), ['java.util.List']);

  // Rust
  const rustSrc = `use crate::models::{User, Role};
pub struct Engine { x: i32 }
impl Engine {
  pub fn run(&self, n: i32) -> i32 {
    if n > 0 { return n; }
    0
  }
}`;
  const rustUnits = await extractAstContextUnits(file('engine.rs', 5), rustSrc);
  assert.ok(rustUnits.some((u) => u.symbolName === 'Engine'));
  assert.ok(rustUnits.some((u) => u.symbolName === 'run' && u.cyclomaticComplexity === 2));
  const rustDeps = await extractAstDependencies('engine.rs', rustSrc);
  assert.equal(rustDeps.imports[0]?.source, 'crate::models');
  assert.deepEqual(rustDeps.imports[0]?.symbols, ['User', 'Role']);

  // Ruby
  const rubySrc = `require 'json'
require_relative './helper'
module Auth
  class TokenService
    def self.build(x)
      x
    end
    def validate(a, b)
      if a and b
        1
      end
    end
  end
end`;
  const rubyUnits = await extractAstContextUnits(file('token_service.rb', 10), rubySrc);
  assert.ok(rubyUnits.some((u) => u.symbolName === 'Auth'));
  assert.ok(rubyUnits.some((u) => u.symbolName === 'TokenService'));
  assert.ok(rubyUnits.some((u) => u.symbolName === 'validate' && u.cyclomaticComplexity === 3));
  const rubyDeps = await extractAstDependencies('token_service.rb', rubySrc);
  assert.deepEqual(rubyDeps.imports.map((i) => i.source), ['json', './helper']);

  // C#
  const csSrc = `using System;
using System.Collections.Generic;
public class InvoiceService {
  public int Total(int? x) {
    var y = x ?? 0;
    if (y > 0) {
      return y;
    }
    return 0;
  }
}`;
  const csUnits = await extractAstContextUnits(file('InvoiceService.cs', 6), csSrc);
  assert.ok(csUnits.some((u) => u.symbolName === 'InvoiceService'));
  assert.ok(csUnits.some((u) => u.symbolName === 'Total' && u.cyclomaticComplexity === 3));
  const csDeps = await extractAstDependencies('InvoiceService.cs', csSrc);
  assert.deepEqual(csDeps.imports.map((i) => i.source), ['System', 'System.Collections.Generic']);
});
