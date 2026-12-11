import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getBranchCommits, getGitDiff, parseUnifiedDiff } from './gitService.js';
test('source snapshots follow target and merge base even with another branch checked out', async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(),'changestack-git-'));
  const git = (...args:string[]) => execFileSync('git',args,{cwd:repo,stdio:['ignore','pipe','pipe']});
  try {
    git('init','-b','main'); git('config','user.email','test@example.invalid'); git('config','user.name','Test');
    fs.writeFileSync(path.join(repo,'a.ts'),'export function old() {\n return 1;\n}\n');
    git('add','.');git('commit','-m','base');git('checkout','-b','feature');
    fs.writeFileSync(path.join(repo,'a.ts'),'export function changed() {\n return 2;\n}\n');
    git('commit','-am','feature');git('checkout','main');
    const result = await getGitDiff(repo,'main','feature');
    assert.ok(result.sources['a.ts'].includes('changed'));
    assert.ok(result.oldSources['a.ts'].includes('old'));
    assert.equal(result.files.length,1);
    assert.ok(fs.readFileSync(path.join(repo,'a.ts'),'utf8').includes('old'));
  } finally { fs.rmSync(repo,{recursive:true,force:true}); }
});
test('binary metadata survives without inventing diff coordinates', () => {
  const files = parseUnifiedDiff('diff --git a/a.bin b/a.bin\nindex a..b 100644\nBinary files a/a.bin and b/a.bin differ\n');
  assert.equal(files.length,1);
  assert.equal(files[0].lines[0].type,'header');
  assert.equal(files[0].additions,0);
});

test('getGitDiff returns oldRevision and newRevision and getBranchCommits parses multiline/unicode commits', async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'changestack-commits-'));
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    git('init', '-b', 'main');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'user.name', 'Test User');
    fs.writeFileSync(path.join(repo, 'a.ts'), 'export const v = 1;\n');
    git('add', '.');
    git('commit', '-m', 'chore: initial commit');

    git('checkout', '-b', 'feat/intent');
    fs.writeFileSync(path.join(repo, 'a.ts'), 'export const v = 2;\n');
    git(
      'commit',
      '-am',
      'feat: validação de intenção 🚀',
      '-m',
      'Linha 1 com acentuação: çãõé\n\nLinha 2 com detalhes técnicos.'
    );

    const diffRes = await getGitDiff(repo, 'main', 'feat/intent');
    assert.ok(diffRes.oldRevision.length > 0);
    assert.equal(diffRes.newRevision, git('rev-parse', 'feat/intent').toString().trim());

    const commits = await getBranchCommits(repo, 'main', 'feat/intent', 30, {
      oldRevision: diffRes.oldRevision,
      newRevision: diffRes.newRevision,
    });
    assert.equal(commits.length, 1);
    assert.equal(commits[0].subject, 'feat: validação de intenção 🚀');
    assert.ok(commits[0].body.includes('Linha 1 com acentuação: çãõé'));
    assert.ok(commits[0].body.includes('Linha 2 com detalhes técnicos.'));
    assert.equal(commits[0].author, 'Test User');
    assert.ok(commits[0].hash.length >= 7);
    assert.ok(commits[0].date.length > 0);

    // Chamada standalone (sem options) também deve resolver merge-base..target
    const standalone = await getBranchCommits(repo, 'main', 'feat/intent');
    assert.equal(standalone.length, 1);
    assert.equal(standalone[0].hash, commits[0].hash);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('getBranchCommits truncates commit body > 400 chars, caps total at 4000 chars, and limits working tree to 5 commits', async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'changestack-commits-cap-'));
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    git('init', '-b', 'main');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'user.name', 'CapTester');
    fs.writeFileSync(path.join(repo, 'f.txt'), '0\n');
    git('add', '.');
    git('commit', '-m', 'base');

    git('checkout', '-b', 'feat/many');
    const longBody = 'B'.repeat(600);
    for (let i = 1; i <= 15; i++) {
      fs.writeFileSync(path.join(repo, 'f.txt'), `${i}\n`);
      git('commit', '-am', `commit ${i}`, '-m', longBody);
    }

    const capped = await getBranchCommits(repo, 'main', 'feat/many', 30);
    assert.ok(capped.length > 0 && capped.length < 15);
    for (const c of capped) {
      assert.ok(c.body.length <= 400);
      assert.ok(c.body.endsWith('…'));
    }
    const totalChars = capped.reduce(
      (sum, c) => sum + c.hash.length + c.subject.length + c.body.length + c.author.length + c.date.length,
      0
    );
    assert.ok(totalChars <= 4000);

    // Working tree (newRevision === null) limita no máximo 5 commits de HEAD
    const workingTreeCommits = await getBranchCommits(repo, 'main', 'feat/many', 30, {
      oldRevision: 'HEAD',
      newRevision: null,
    });
    assert.equal(workingTreeCommits.length, 5);
    assert.equal(workingTreeCommits[0].subject, 'commit 15');
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('getBranchCommits returns [] on repo without commits and propagates AbortError when aborted', async () => {
  const emptyRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'changestack-empty-'));
  try {
    execFileSync('git', ['init'], { cwd: emptyRepo, stdio: ['ignore', 'pipe', 'pipe'] });
    const commits = await getBranchCommits(emptyRepo, 'main', 'HEAD');
    assert.deepEqual(commits, []);

    const ac = new AbortController();
    ac.abort();
    await assert.rejects(() =>
      getBranchCommits(emptyRepo, 'main', 'HEAD', 30, { signal: ac.signal })
    );
  } finally {
    fs.rmSync(emptyRepo, { recursive: true, force: true });
  }
});

test('getGitDiff includes dependency manifests in sources and loads oldSources even when deletions === 0', async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'changestack-manifests-'));
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    git('init', '-b', 'main');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'user.name', 'ManifestTester');

    fs.writeFileSync(
      path.join(repo, 'package.json'),
      JSON.stringify({ name: 'demo', dependencies: { zod: '^3.22.0' } }, null, 2) + '\n'
    );
    fs.writeFileSync(path.join(repo, 'requirements-dev.txt'), 'pytest==7.4.0\n');
    fs.writeFileSync(
      path.join(repo, 'pyproject.toml'),
      '[project]\nname = "demo"\ndependencies = [\n  "fastapi>=0.100.0",\n]\n'
    );
    git('add', '.');
    git('commit', '-m', 'base manifests');

    git('checkout', '-b', 'feat/deps');
    // Apenas adição em package.json (deletions === 0!) e adição em requirements-dev.txt / pyproject.toml
    fs.writeFileSync(
      path.join(repo, 'package.json'),
      JSON.stringify({ name: 'demo', dependencies: { cors: '^2.8.5', zod: '^3.22.0' } }, null, 2) +
        '\n'
    );
    fs.writeFileSync(path.join(repo, 'requirements-dev.txt'), 'pytest==7.4.0\nruff>=0.4.0\n');
    fs.writeFileSync(
      path.join(repo, 'pyproject.toml'),
      '[project]\nname = "demo"\ndependencies = [\n  "fastapi>=0.100.0",\n  "httpx>=0.27.0",\n]\n'
    );
    git('commit', '-am', 'feat: add deps');

    const diffRes = await getGitDiff(repo, 'main', 'feat/deps');
    const pkgFile = diffRes.files.find((f) => f.filePath === 'package.json');
    assert.ok(pkgFile);
    assert.equal(pkgFile.deletions, 0);

    assert.ok(diffRes.sources['package.json']?.includes('cors'));
    assert.ok(diffRes.oldSources['package.json']?.includes('zod'));
    assert.equal(diffRes.oldSources['package.json']?.includes('cors'), false);

    assert.ok(diffRes.sources['requirements-dev.txt']?.includes('ruff'));
    assert.ok(diffRes.oldSources['requirements-dev.txt']?.includes('pytest'));

    assert.ok(diffRes.sources['pyproject.toml']?.includes('httpx'));
    assert.ok(diffRes.oldSources['pyproject.toml']?.includes('fastapi'));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});
