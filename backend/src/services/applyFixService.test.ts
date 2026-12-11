import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { ApplyFixError, applyFixSafely } from './applyFixService.js';

const execFileAsync = promisify(execFile);
const VALID_ANALYSIS_ID = '0123456789abcdef';

async function initTempGitRepo(): Promise<{
  rootDir: string;
  repoDir: string;
  outsideDir: string;
}> {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'changestack-applyfix-'));
  const repoDir = path.join(rootDir, 'repo');
  const outsideDir = path.join(rootDir, 'outside');
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });

  await execFileAsync('git', ['init'], { cwd: repoDir });
  await execFileAsync('git', ['config', 'user.email', 'test@changestack.local'], { cwd: repoDir });
  await execFileAsync('git', ['config', 'user.name', 'Test Runner'], { cwd: repoDir });

  fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(repoDir, 'src', 'app.ts'),
    ['export function greet(name: string) {', '  return "hello " + name;', '}'].join('\n') + '\n',
    'utf-8'
  );

  await execFileAsync('git', ['add', '.'], { cwd: repoDir });
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: repoDir });

  return { rootDir, repoDir, outsideDir };
}

test('applyFixSafely bloqueia com 409 Conflict quando isWorkingTree === false', async () => {
  const { rootDir, repoDir } = await initTempGitRepo();
  try {
    await assert.rejects(
      () =>
        applyFixSafely({
          analysisId: VALID_ANALYSIS_ID,
          repoPath: repoDir,
          filePath: 'src/app.ts',
          expectedOriginalSnippet: 'return "hello " + name;',
          replacementSnippet: 'return `hello ${name}`;',
          isWorkingTree: false,
        }),
      (err: unknown) => {
        assert.ok(err instanceof ApplyFixError);
        assert.equal(err.httpStatus, 409);
        return true;
      }
    );
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('applyFixSafely bloqueia com 403 Forbidden em path traversal e escape via symlink', async () => {
  const { rootDir, repoDir, outsideDir } = await initTempGitRepo();
  try {
    const outsideFile = path.join(outsideDir, 'secret.txt');
    fs.writeFileSync(outsideFile, 'top-secret-value\n', 'utf-8');

    // 1. Path traversal clássico
    await assert.rejects(
      () =>
        applyFixSafely({
          analysisId: VALID_ANALYSIS_ID,
          repoPath: repoDir,
          filePath: '../outside/secret.txt',
          expectedOriginalSnippet: 'top-secret-value',
          replacementSnippet: 'pwned',
          isWorkingTree: true,
        }),
      (err: unknown) => {
        assert.ok(err instanceof ApplyFixError);
        assert.equal(err.httpStatus, 403);
        return true;
      }
    );

    // 2. Escape via symlink dentro do repo apontando para fora
    const symlinkPath = path.join(repoDir, 'src', 'escape-link.txt');
    fs.symlinkSync(outsideFile, symlinkPath);

    await assert.rejects(
      () =>
        applyFixSafely({
          analysisId: VALID_ANALYSIS_ID,
          repoPath: repoDir,
          filePath: 'src/escape-link.txt',
          expectedOriginalSnippet: 'top-secret-value',
          replacementSnippet: 'pwned',
          isWorkingTree: true,
        }),
      (err: unknown) => {
        assert.ok(err instanceof ApplyFixError);
        assert.equal(err.httpStatus, 403);
        return true;
      }
    );

    assert.equal(fs.readFileSync(outsideFile, 'utf-8'), 'top-secret-value\n');
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('applyFixSafely bloqueia com 409 Conflict quando expectedOriginalSnippet diverge do arquivo atual', async () => {
  const { rootDir, repoDir } = await initTempGitRepo();
  try {
    // Simula edição manual após a análise
    fs.writeFileSync(
      path.join(repoDir, 'src', 'app.ts'),
      ['export function greet(name: string) {', '  return "oi " + name;', '}'].join('\n') + '\n',
      'utf-8'
    );

    await assert.rejects(
      () =>
        applyFixSafely({
          analysisId: VALID_ANALYSIS_ID,
          repoPath: repoDir,
          filePath: 'src/app.ts',
          expectedOriginalSnippet: '  return "hello " + name;',
          replacementSnippet: '  return `hello ${name}`;',
          isWorkingTree: true,
        }),
      (err: unknown) => {
        assert.ok(err instanceof ApplyFixError);
        assert.equal(err.httpStatus, 409);
        return true;
      }
    );
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test('applyFixSafely aplica correção em repo Git temporário, retorna updatedFileDiff e suggestRerunChecks', async () => {
  const { rootDir, repoDir } = await initTempGitRepo();
  try {
    const res = await applyFixSafely({
      analysisId: VALID_ANALYSIS_ID,
      repoPath: repoDir,
      filePath: 'src/app.ts',
      expectedOriginalSnippet: '  return "hello " + name;',
      replacementSnippet: '  return `hello ${name}`;',
      isWorkingTree: true,
    });

    assert.equal(res.ok, true);
    assert.equal(res.filePath, 'src/app.ts');
    assert.equal(res.suggestRerunChecks, true);
    assert.ok(res.updatedFileDiff, 'Deve retornar updatedFileDiff parseado');
    assert.equal(res.updatedFileDiff.filePath, 'src/app.ts');
    assert.equal(res.updatedFileDiff.additions, 1);
    assert.equal(res.updatedFileDiff.deletions, 1);
    assert.ok(res.rawFileDiff.includes('-  return "hello " + name;'));
    assert.ok(res.rawFileDiff.includes('+  return `hello ${name}`;'));

    const updatedDisk = fs.readFileSync(path.join(repoDir, 'src', 'app.ts'), 'utf-8');
    assert.ok(updatedDisk.includes('return `hello ${name}`;'));

    // Garante que não sobrou arquivo .tmp
    const srcFiles = fs.readdirSync(path.join(repoDir, 'src'));
    assert.deepEqual(srcFiles, ['app.ts']);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});
