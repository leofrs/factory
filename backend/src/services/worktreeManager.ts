import { execFile } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

const WORKTREE_NODE_SUBDIRS = ['', 'backend', 'frontend'] as const;
const NODE_LOCKFILES = ['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml'] as const;
const MAX_GIT_BUFFER = 2 * 1024 * 1024;
const WORKTREE_ADD_TIMEOUT_MS = 30_000;
const WORKTREE_REMOVE_TIMEOUT_MS = 15_000;
const LOCKFILE_CHECK_TIMEOUT_MS = 10_000;

export interface WorktreeContext {
  workDir: string;
  isolated: boolean;
  lockfileChanged: boolean;
  linkedNodeModulesDirs: string[];
}

function isAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === 'AbortError' || (err as NodeJS.ErrnoException).code === 'ABORT_ERR')
  );
}

async function getGitObjectHash(
  repoPath: string,
  revision: string,
  posixRelPath: string,
  signal?: AbortSignal
): Promise<string | null> {
  signal?.throwIfAborted();
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['rev-parse', '--verify', `${revision}:${posixRelPath}`],
      {
        cwd: repoPath,
        timeout: LOCKFILE_CHECK_TIMEOUT_MS,
        maxBuffer: MAX_GIT_BUFFER,
        signal,
      }
    );
    const trimmed = stdout.trim();
    return trimmed || null;
  } catch (err) {
    if (signal?.aborted || isAbortError(err)) {
      throw err;
    }
    return null;
  }
}

async function hasLockfileChangedInSubdir(
  repoPath: string,
  subDir: string,
  newRevision: string,
  signal?: AbortSignal
): Promise<boolean> {
  for (const lockfile of NODE_LOCKFILES) {
    const posixRelPath = subDir ? `${subDir}/${lockfile}` : lockfile;
    const [headHash, newHash] = await Promise.all([
      getGitObjectHash(repoPath, 'HEAD', posixRelPath, signal),
      getGitObjectHash(repoPath, newRevision, posixRelPath, signal),
    ]);

    if (headHash === null && newHash === null) {
      continue;
    }
    if (headHash !== newHash) {
      return true;
    }
  }
  return false;
}

/**
 * Executa `fn` com isolamento seguro em `git worktree` temporário quando `targetBranch !== 'HEAD'`
 * e `newRevision !== null`, com remoção garantida do worktree e symlinks em `finally`.
 */
export async function withIsolatedWorktree<T>(
  params: {
    repoPath: string;
    targetBranch: string;
    newRevision: string | null;
    signal?: AbortSignal;
  },
  fn: (ctx: WorktreeContext) => Promise<T>
): Promise<T> {
  params.signal?.throwIfAborted();
  const resolvedRepoPath = path.resolve(params.repoPath);

  if (params.newRevision === null || params.targetBranch === 'HEAD') {
    return fn({
      workDir: resolvedRepoPath,
      isolated: false,
      lockfileChanged: false,
      linkedNodeModulesDirs: [],
    });
  }

  const tmpDir = path.join(os.tmpdir(), `changestack-wt-${crypto.randomBytes(6).toString('hex')}`);
  const linkedNodeModulesDirs: string[] = [];
  let lockfileChanged = false;
  let worktreeCreated = false;

  try {
    await execFileAsync(
      'git',
      ['worktree', 'add', '--detach', tmpDir, params.newRevision],
      {
        cwd: resolvedRepoPath,
        timeout: WORKTREE_ADD_TIMEOUT_MS,
        maxBuffer: MAX_GIT_BUFFER,
        signal: params.signal,
      }
    );
    worktreeCreated = true;

    for (const subDir of WORKTREE_NODE_SUBDIRS) {
      params.signal?.throwIfAborted();
      const srcNodeModules = subDir
        ? path.join(resolvedRepoPath, subDir, 'node_modules')
        : path.join(resolvedRepoPath, 'node_modules');

      if (!fs.existsSync(srcNodeModules)) {
        continue;
      }

      const changed = await hasLockfileChangedInSubdir(
        resolvedRepoPath,
        subDir,
        params.newRevision,
        params.signal
      );

      if (changed) {
        lockfileChanged = true;
        continue;
      }

      const dstParent = subDir ? path.join(tmpDir, subDir) : tmpDir;
      const dstNodeModules = path.join(dstParent, 'node_modules');
      if (fs.existsSync(dstParent) && !fs.existsSync(dstNodeModules)) {
        fs.symlinkSync(srcNodeModules, dstNodeModules, 'dir');
        linkedNodeModulesDirs.push(dstNodeModules);
      }
    }

    return await fn({
      workDir: tmpDir,
      isolated: true,
      lockfileChanged,
      linkedNodeModulesDirs,
    });
  } finally {
    for (const linkPath of linkedNodeModulesDirs) {
      try {
        const stat = fs.lstatSync(linkPath);
        if (stat.isSymbolicLink()) {
          fs.unlinkSync(linkPath);
        } else {
          fs.rmSync(linkPath, { force: true });
        }
      } catch {
        // Ignora se já foi removido
      }
    }

    if (worktreeCreated) {
      try {
        await execFileAsync('git', ['worktree', 'remove', '--force', tmpDir], {
          cwd: resolvedRepoPath,
          timeout: WORKTREE_REMOVE_TIMEOUT_MS,
          maxBuffer: MAX_GIT_BUFFER,
        });
      } catch {
        try {
          await execFileAsync('git', ['worktree', 'prune'], {
            cwd: resolvedRepoPath,
            timeout: WORKTREE_REMOVE_TIMEOUT_MS,
            maxBuffer: MAX_GIT_BUFFER,
          });
        } catch {
          // Melhor esforço na limpeza de worktree
        }
      }
    }

    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Melhor esforço na limpeza do diretório temporário
    }
  }
}
