import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('../src/utils/diffFindings.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
});
const { isFindingOnLine, partitionFileFindings } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`
);

const makeFinding = (overrides = {}) => ({
  id: 'F1',
  filePath: 'src/file.ts',
  lineNumber: 1,
  lineSide: 'new',
  severity: 'high',
  category: 'bug',
  source: 'ai',
  confidence: 'high',
  title: 'Título',
  explanation: 'Explicação',
  suggestion: 'Sugestão',
  ...overrides,
});

test('achados em arquivo deletado ancoram em oldLineNumber mesmo quando lineSide é omitido ou new', () => {
  const deletedFile = {
    filePath: 'legacy/removed.ts',
    status: 'deleted',
    additions: 0,
    deletions: 3,
    lines: [
      { type: 'header', content: '@@ -1,3 +0,0 @@' },
      { type: 'remove', content: 'const a = 1;', oldLineNumber: 1 },
      { type: 'remove', content: 'const b = 2;', oldLineNumber: 2 },
      { type: 'remove', content: 'const c = 3;', oldLineNumber: 3 },
    ],
  };

  const finding = makeFinding({ filePath: 'legacy/removed.ts', lineNumber: 2, lineSide: undefined });
  const { byLineIndex, unanchored } = partitionFileFindings(deletedFile, [finding]);

  assert.equal(unanchored.length, 0);
  assert.equal(byLineIndex.get(2)?.length, 1);
  assert.equal(byLineIndex.get(2)[0].id, 'F1');
  assert.equal(isFindingOnLine(deletedFile, deletedFile.lines[2], finding), true);
});

test('achados em linha removida (lineSide="old") de arquivo modificado ancoram na linha remove e ignoram linhas add', () => {
  const modifiedFile = {
    filePath: 'src/guard.ts',
    status: 'modified',
    additions: 1,
    deletions: 1,
    lines: [
      { type: 'header', content: '@@ -10,3 +10,3 @@' },
      { type: 'context', content: 'function guard(user) {', oldLineNumber: 10, newLineNumber: 10 },
      { type: 'remove', content: '  if (!user.isAdmin) return false;', oldLineNumber: 11 },
      { type: 'add', content: '  if (!user) return false;', newLineNumber: 11 },
    ],
  };

  const oldFinding = makeFinding({
    id: 'F-old',
    filePath: 'src/guard.ts',
    lineNumber: 11,
    lineSide: 'old',
  });

  const { byLineIndex, unanchored } = partitionFileFindings(modifiedFile, [oldFinding]);

  assert.equal(unanchored.length, 0);
  assert.equal(byLineIndex.get(2)?.length, 1);
  assert.equal(byLineIndex.get(2)[0].id, 'F-old');
  assert.equal(byLineIndex.has(3), false);
});

test('achados normais (lineSide="new" ou omitido) ancoram em newLineNumber e ignoram linhas remove', () => {
  const modifiedFile = {
    filePath: 'src/guard.ts',
    status: 'modified',
    additions: 1,
    deletions: 1,
    lines: [
      { type: 'header', content: '@@ -10,3 +10,3 @@' },
      { type: 'context', content: 'function guard(user) {', oldLineNumber: 10, newLineNumber: 10 },
      { type: 'remove', content: '  if (!user.isAdmin) return false;', oldLineNumber: 11 },
      { type: 'add', content: '  if (!user) return false;', newLineNumber: 11 },
    ],
  };

  const newFinding = makeFinding({
    id: 'F-new',
    filePath: 'src/guard.ts',
    lineNumber: 11,
    lineSide: 'new',
  });

  const { byLineIndex, unanchored } = partitionFileFindings(modifiedFile, [newFinding]);

  assert.equal(unanchored.length, 0);
  assert.equal(byLineIndex.get(3)?.length, 1);
  assert.equal(byLineIndex.get(3)[0].id, 'F-new');
  assert.equal(byLineIndex.has(2), false);
});

test('achados fora das linhas visíveis do diff vão para unanchored sem sumir silenciosamente', () => {
  const file = {
    filePath: 'src/service.ts',
    status: 'modified',
    additions: 1,
    deletions: 0,
    lines: [
      { type: 'header', content: '@@ -20,2 +20,3 @@' },
      { type: 'context', content: 'const x = 1;', oldLineNumber: 20, newLineNumber: 20 },
      { type: 'add', content: 'const y = 2;', newLineNumber: 21 },
    ],
  };

  const outOfRange = makeFinding({
    id: 'F-file-level',
    filePath: 'src/service.ts',
    lineNumber: 99,
    lineSide: 'new',
  });
  const anchored = makeFinding({
    id: 'F-visible',
    filePath: 'src/service.ts',
    lineNumber: 21,
  });

  const { byLineIndex, unanchored } = partitionFileFindings(file, [outOfRange, anchored]);

  assert.equal(byLineIndex.get(2)?.length, 1);
  assert.equal(byLineIndex.get(2)[0].id, 'F-visible');
  assert.equal(unanchored.length, 1);
  assert.equal(unanchored[0].id, 'F-file-level');
});
