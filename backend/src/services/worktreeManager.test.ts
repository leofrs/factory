import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { withIsolatedWorktree } from './worktreeManager.js';

function createTempGitRepo(): {
  repo: string;
  git: (...args: string[]) => string;
  cleanup: () => void;
} {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'changestack-wt-test-'));
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }).trim();
  git('init', '-b', 'main');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Worktree Tester');
  return {
    repo,
    git,
    cleanup: () => fs.rmSync(repo, { recursive: true, force: true }),
  };
}

describe('worktreeManager - withIsolatedWorktree', () => {
  it('não cria worktree quando targetBranch === "HEAD" ou newRevision === null', async () => {
    const { repo, git, cleanup } = createTempGitRepo();
    try {
      fs.writeFileSync(path.join(repo, 'index.ts'), 'export const a = 1;\n');
      git('add', '.');
      git('commit', '-m', 'init');

      const resHead = await withIsolatedWorktree(
        { repoPath: repo, targetBranch: 'HEAD', newRevision: null },
        async (ctx) => {
          assert.equal(ctx.isolated, false);
          assert.equal(ctx.lockfileChanged, false);
          assert.deepEqual(ctx.linkedNodeModulesDirs, []);
          assert.equal(ctx.workDir, path.resolve(repo));
          return 'ok-head';
        }
      );
      assert.equal(resHead, 'ok-head');

      const headRev = git('rev-parse', 'HEAD');
      const resExplicitHead = await withIsolatedWorktree(
        { repoPath: repo, targetBranch: 'HEAD', newRevision: headRev },
        async (ctx) => {
          assert.equal(ctx.isolated, false);
          assert.equal(ctx.workDir, path.resolve(repo));
          return 'ok-explicit-head';
        }
      );
      assert.equal(resExplicitHead, 'ok-explicit-head');
    } finally {
      cleanup();
    }
  });

  it('cria worktree isolado para branch feature e remove com garantia em finally mesmo quando fn lança erro', async () => {
    const { repo, git, cleanup } = createTempGitRepo();
    try {
      fs.writeFileSync(path.join(repo, 'app.txt'), 'main-version\n');
      git('add', '.');
      git('commit', '-m', 'base');

      git('checkout', '-b', 'feature');
      fs.writeFileSync(path.join(repo, 'app.txt'), 'feature-version\n');
      git('add', '.');
      git('commit', '-m', 'feature change');
      const featureRev = git('rev-parse', 'feature');

      git('checkout', 'main');

      let capturedWorkDir = '';
      await assert.rejects(
        () =>
          withIsolatedWorktree(
            { repoPath: repo, targetBranch: 'feature', newRevision: featureRev },
            async (ctx) => {
              capturedWorkDir = ctx.workDir;
              assert.equal(ctx.isolated, true);
              assert.notEqual(ctx.workDir, path.resolve(repo));
              assert.equal(
                fs.readFileSync(path.join(ctx.workDir, 'app.txt'), 'utf8'),
                'feature-version\n'
              );
              throw new Error('falha simulada dentro do worktree');
            }
          ),
        /falha simulada dentro do worktree/
      );

      assert.ok(capturedWorkDir);
      assert.equal(fs.existsSync(capturedWorkDir), false);
      assert.equal(fs.readFileSync(path.join(repo, 'app.txt'), 'utf8'), 'main-version\n');

      const worktreeList = git('worktree', 'list', '--porcelain');
      const worktreeCount = worktreeList
        .split('\n')
        .filter((line) => line.startsWith('worktree ')).length;
      assert.equal(worktreeCount, 1);
    } finally {
      cleanup();
    }
  });

  it('cria symlink de node_modules quando package-lock.json não mudou e marca lockfileChanged quando mudou', async () => {
    const { repo, git, cleanup } = createTempGitRepo();
    try {
      fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n');
      fs.writeFileSync(path.join(repo, 'package.json'), '{"name":"wt-demo"}\n');
      fs.writeFileSync(path.join(repo, 'package-lock.json'), '{"lockfileVersion":3,"v":1}\n');
      fs.writeFileSync(path.join(repo, 'index.ts'), 'export const x = 1;\n');
      git('add', '.');
      git('commit', '-m', 'init with lockfile');

      // Simula node_modules presente na working tree (não commitado)
      const localNodeModules = path.join(repo, 'node_modules');
      fs.mkdirSync(path.join(localNodeModules, 'pkg-a'), { recursive: true });
      fs.writeFileSync(path.join(localNodeModules, 'pkg-a', 'marker.txt'), 'installed');

      // Branch 1: lockfile NÃO mudou
      git('checkout', '-b', 'feature-same-lock');
      fs.writeFileSync(path.join(repo, 'index.ts'), 'export const x = 2;\n');
      git('add', '.');
      git('commit', '-m', 'code only');
      const sameLockRev = git('rev-parse', 'feature-same-lock');

      // Branch 2: lockfile MUDOU
      git('checkout', 'main');
      git('checkout', '-b', 'feature-new-lock');
      fs.writeFileSync(path.join(repo, 'package-lock.json'), '{"lockfileVersion":3,"v":2}\n');
      git('add', '.');
      git('commit', '-m', 'updated lockfile');
      const newLockRev = git('rev-parse', 'feature-new-lock');

      git('checkout', 'main');

      let symlinkDuringRun = '';
      await withIsolatedWorktree(
        { repoPath: repo, targetBranch: 'feature-same-lock', newRevision: sameLockRev },
        async (ctx) => {
          assert.equal(ctx.isolated, true);
          assert.equal(ctx.lockfileChanged, false);
          assert.equal(ctx.linkedNodeModulesDirs.length, 1);
          symlinkDuringRun = ctx.linkedNodeModulesDirs[0];
          assert.equal(fs.lstatSync(symlinkDuringRun).isSymbolicLink(), true);
          assert.equal(
            fs.readFileSync(path.join(ctx.workDir, 'node_modules', 'pkg-a', 'marker.txt'), 'utf8'),
            'installed'
          );
        }
      );

      assert.equal(fs.existsSync(symlinkDuringRun), false);
      // node_modules original do repo deve permanecer intacto
      assert.equal(
        fs.readFileSync(path.join(localNodeModules, 'pkg-a', 'marker.txt'), 'utf8'),
        'installed'
      );

      await withIsolatedWorktree(
        { repoPath: repo, targetBranch: 'feature-new-lock', newRevision: newLockRev },
        async (ctx) => {
          assert.equal(ctx.isolated, true);
          assert.equal(ctx.lockfileChanged, true);
          assert.deepEqual(ctx.linkedNodeModulesDirs, []);
          assert.equal(fs.existsSync(path.join(ctx.workDir, 'node_modules')), false);
        }
      );
    } finally {
      cleanup();
    }
  });
});
