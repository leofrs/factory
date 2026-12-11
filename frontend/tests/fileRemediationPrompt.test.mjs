import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const { outputText } = ts.transpileModule(
  readFileSync(new URL('../src/utils/fileRemediationPrompt.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } },
);
const { fileRemediationPrompt } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
const finding = (id, filePath = 'src/user.ts') => ({
  id, filePath, title: `Problema ${id}`, lineNumber: 12,
  explanation: `Explicação ${id}`, suggestion: `Correção ${id}`,
});
const analysis = {
  id: '0123456789abcdef', repoName: 'demo', branchSummary: 'main...feature', findingReportsReady: true,
  findings: [finding('F1'), finding('F2'), finding('F3'), finding('F4'), finding('F5', 'src/other.ts')],
  files: [{ filePath: 'src/user.ts', status: 'modified' }, { filePath: 'src/other.ts', status: 'added' }],
  contextUnits: [{ filePath: 'src/user.ts', title: 'Cadastro', summary: 'Salva o usuário.', lineRange: '1–20' }],
  checks: [
    { name: 'Tipos', command: 'npm run typecheck', cwd: 'backend', status: 'passed' },
    { name: 'Ignorado', command: 'ignored-command', status: 'skipped' },
  ],
};
const session = { findingStates: { F2: { status: 'accepted' }, F3: { status: 'dismissed' }, F4: { status: 'resolved' } } };

test('prompt acompanha o arquivo e inclui apenas achados abertos e aceitos com suas soluções', () => {
  const prompt = fileRemediationPrompt(analysis, 'src/user.ts', '/demo', session);
  for (const id of ['F1', 'F2']) {
    assert.ok(prompt.includes(`Problema ${id}`));
    assert.ok(prompt.includes(`Explicação ${id}`));
    assert.ok(prompt.includes(`Correção ${id}`));
  }
  for (const id of ['F3', 'F4', 'F5']) assert.ok(!prompt.includes(id));
  assert.ok(prompt.includes('Repositório: /demo'));
  assert.ok(prompt.includes('src/user.ts:12'));
  assert.ok(prompt.includes('Salva o usuário.'));
  assert.ok(prompt.includes('npm run typecheck (diretório: backend)'));
  assert.ok(!prompt.includes('ignored-command'));
  const otherPrompt = fileRemediationPrompt(analysis, 'src/other.ts', '/demo', session);
  assert.ok(otherPrompt.includes('Problema F5'));
  assert.ok(!otherPrompt.includes('Problema F1'));
});

test('não oferece correção para relatos incompletos, arquivos ausentes ou achados já resolvidos', () => {
  assert.equal(fileRemediationPrompt({ ...analysis, findingReportsReady: false }, 'src/user.ts', '/demo', session), '');
  assert.equal(fileRemediationPrompt(analysis, 'missing.ts', '/demo', session), '');
  const resolved = { findingStates: Object.fromEntries(analysis.findings.map(item => [item.id, { status: 'resolved' }])) };
  assert.equal(fileRemediationPrompt(analysis, 'src/user.ts', '/demo', resolved), '');
});

test('preserva sugestões de código e a referência a linhas removidas e orienta descobrir validações', () => {
  const prompt = fileRemediationPrompt({
    ...analysis, checks: [],
    files: [{ filePath: 'src/user.ts', status: 'deleted' }],
    findings: [{ ...finding('F1'), lineSide: 'old', suggestedCode: 'if (!user) return null;' }],
  }, 'src/user.ts', '', null);
  assert.ok(prompt.includes('Repositório: demo'));
  assert.ok(prompt.includes('arquivo removido'));
  assert.ok(prompt.includes('linha da versão anterior/removida'));
  assert.ok(prompt.includes('if (!user) return null;'));
  assert.ok(prompt.includes('Descubra os comandos'));
  assert.ok(!prompt.includes('npm test'));
});
