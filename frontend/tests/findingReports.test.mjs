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
  for (const [specifier, replacement] of Object.entries(replacements)) outputText = outputText.replaceAll(`'${specifier}'`, JSON.stringify(replacement));
  return `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`;
}
const formatter = compile('../src/utils/findingReports.ts');
const { formatFindingReport } = await import(formatter);
const { FindingReports } = await import(compile('../src/components/FindingReports.tsx', {
  react: pathToFileURL(require.resolve('react')).href, '../utils/findingReports': formatter,
}));
const findings = ['F1', 'F2', 'F3', 'F4'].map((id, index) => ({
  id, filePath: `src/file-${index}.js`, lineNumber: 174, title: `Relato ${index + 1}`,
  explanation: 'O sistema permite alterar valores sem conferir a permissão.',
  suggestion: 'Confira a permissão antes de salvar.', severity: 'high', source: index % 2 ? 'tool' : 'ai',
}));
const analysis = { id: 'example', findingReportsReady: true, findings };
const session = { findingStates: { F2: { status: 'accepted' }, F3: { status: 'dismissed' }, F4: { status: 'resolved' } } };
const render = (props = {}) => renderToStaticMarkup(React.createElement(FindingReports, { analysis, session, loading: false, onJumpToFile() {}, ...props }));

test('seção mostra todos os relatos em ordem, com explicação, localização e solução, incluindo descartados e resolvidos', () => {
  const html = render();
  assert.equal((html.match(/<article /g) ?? []).length, 4);
  assert.equal((html.match(/Solução recomendada: /g) ?? []).length, 4);
  assert.ok(html.indexOf('1. Relato 1') < html.indexOf('2. Relato 2'));
  assert.ok(html.indexOf('2. Relato 2') < html.indexOf('3. Relato 3'));
  assert.match(html, /Arquivo: src\/file-0.js:174/);
  assert.match(html, /Descartado/); assert.match(html, /Resolvido/); assert.match(html, /Aceito/);
  assert.ok(html.includes(`${formatFindingReport(findings[0], 1).length}/1110 caracteres`));
});

test('formato copiado segue o modelo solicitado com espaços e quebras de linha', () => {
  assert.equal(formatFindingReport(findings[0], 1), '1. Relato 1\nArquivo: src/file-0.js:174\n\nO sistema permite alterar valores sem conferir a permissão.\n\nSolução recomendada: Confira a permissão antes de salvar.');
});

test('relatos parciais ou antigos não aparecem como textos validados e revisão vazia tem estado próprio', () => {
  for (const loading of [true, false]) {
    const html = render({ analysis: { ...analysis, findingReportsReady: false }, loading });
    assert.ok(!html.includes('<article'));
    assert.match(html, /disabled=""/);
    assert.match(html, loading ? /análise está em andamento/ : /Execute a análise novamente/);
  }
  assert.match(render({ analysis: { ...analysis, findings: [] } }), /Nenhum problema foi reportado/);
});
