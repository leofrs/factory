import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const require = createRequire(import.meta.url);
function compile(relative, replacements = {}) {
  let { outputText } = ts.transpileModule(readFileSync(new URL(relative, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React },
  });
  for (const [specifier, replacement] of Object.entries(replacements)) outputText = outputText.replaceAll(`'${specifier}'`, JSON.stringify(replacement)).replaceAll(`"${specifier}"`, JSON.stringify(replacement));
  return `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`;
}
const markdownModule = compile('../src/utils/markdown.ts');
const { parseMarkdown, safeMarkdownLink } = await import(markdownModule);
const { MarkdownContent } = await import(compile('../src/components/MarkdownContent.tsx', {
  react: pathToFileURL(require.resolve('react')).href,
  '../utils/markdown': markdownModule,
}));
const { remediationScope } = await import(compile('../src/utils/remediationScope.ts'));
const api = await import(compile('../src/services/api.ts'));

test('Markdown renders the captured chat response with headings, inline code, diff and safe escaped HTML', () => {
  const content = '## Abordagem 1: renomear `Decimal` para `Big`\n\n**Resultado:** nome correto.\n\n```diff\n-const Decimal = require("big.js");\n+const Big = require("big.js");\n```\n\n- Conferir os dois usos\n\n<script>alert(1)</script>\n\n[link inseguro](javascript:alert)';
  const html = renderToStaticMarkup(React.createElement(MarkdownContent, { content }));
  assert.match(html, /<h2>Abordagem 1: renomear <code>Decimal<\/code>/);
  assert.match(html, /<pre><code class="language-diff">/);
  assert.match(html, /Copiar código/);
  assert.match(html, /<strong>Resultado:<\/strong>/);
  assert.match(html, /<ul><li>/);
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('href="javascript:'));
  assert.match(html, /&lt;script&gt;/);
});

test('code block content preserves whitespace for copying and handles incomplete fences', () => {
  const code = '  const Big = require("big.js");\n\tnew Big(value).round(2);';
  assert.deepEqual(parseMarkdown(`~~~javascript\n${code}\n~~~`), [{ type: 'code', language: 'javascript', content: code }]);
  assert.equal(parseMarkdown(`\`\`\`diff\n${code}`)[0].content, code);
  assert.equal(safeMarkdownLink('https://example.test/code'), 'https://example.test/code');
  assert.equal(safeMarkdownLink('data:text/html,attack'), undefined);
});

test('prompt scope includes open and accepted findings from all files, regardless of visual filter', () => {
  const analysis = { findings: [{ id: 'F1', filePath: 'a.js' }, { id: 'F2', filePath: 'b.js' }, { id: 'F3', filePath: 'b.js' }, { id: 'F4', filePath: 'c.js' }] };
  const session = { findingStates: { F2: { status: 'accepted' }, F3: { status: 'dismissed' }, F4: { status: 'resolved' } } };
  const first = remediationScope(analysis, session);
  assert.deepEqual(first.findingIds, ['F1', 'F2']);
  session.findingStates.F2.status = 'resolved';
  assert.notEqual(remediationScope(analysis, session).fingerprint, first.fingerprint);
});

test('prompt API sends server triage identity, forwards cancellation and reports stale context', async () => {
  const originalFetch = globalThis.fetch;
  const controller = new AbortController();
  const payload = { repoPath: '/demo', cliProvider: 'claude', triageFingerprint: '[["F1","open"]]' };
  try {
    globalThis.fetch = async (url, options) => {
      assert.equal(url, '/api/reviews/0123456789abcdef/remediation-plan');
      assert.deepEqual(JSON.parse(options.body), payload);
      assert.equal(options.signal, controller.signal);
      return new Response(JSON.stringify({ error: 'A triagem mudou. Gere novamente.' }), { status: 409 });
    };
    await assert.rejects(() => api.generateRemediationPrompt('0123456789abcdef', payload, controller.signal), /triagem mudou/);
  } finally { globalThis.fetch = originalFetch; }
});
