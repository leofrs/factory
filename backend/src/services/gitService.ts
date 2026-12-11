import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';
import { CommitMetadata, DiffLine, FileDiff, RepoBranchesResponse } from '../types/review.js';

const execFileAsync = promisify(execFile);

export async function getGitBranches(repoPath: string): Promise<RepoBranchesResponse> {
  const resolvedPath = path.resolve(repoPath);
  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`Diretório do repositório não encontrado: ${resolvedPath}`);
  }

  let repoRoot: string | null = null;
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--show-toplevel'], {
      cwd: resolvedPath,
    });
    repoRoot = stdout.trim() || null;
  } catch {
    return {
      isGitRepo: false,
      repoRoot: null,
      currentBranch: null,
      defaultBaseBranch: null,
      localBranches: [],
      remoteBranches: [],
    };
  }

  let currentBranch: string | null = null;
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: resolvedPath,
    });
    const branch = stdout.trim();
    currentBranch = branch && branch !== 'HEAD' ? branch : null;
  } catch {
    currentBranch = null;
  }

  const localBranches: string[] = [];
  const remoteBranches: string[] = [];

  try {
    const { stdout } = await execFileAsync(
      'git',
      ['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/heads'],
      { cwd: resolvedPath }
    );
    for (const line of stdout.split('\n')) {
      const name = line.trim();
      if (name) localBranches.push(name);
    }
  } catch {
    // Repositório recém-inicializado sem commits
  }

  try {
    const { stdout } = await execFileAsync(
      'git',
      ['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/remotes'],
      { cwd: resolvedPath }
    );
    for (const line of stdout.split('\n')) {
      const name = line.trim();
      if (name && !name.endsWith('/HEAD')) {
        remoteBranches.push(name);
      }
    }
  } catch {
    // Sem remotes configurados
  }

  const preferredDefaults = ['main', 'master', 'develop', 'dev', 'origin/main', 'origin/master'];
  const allBranches = [...localBranches, ...remoteBranches];
  const defaultBaseBranch =
    preferredDefaults.find((candidate) => allBranches.includes(candidate)) ??
    localBranches[0] ??
    remoteBranches[0] ??
    currentBranch;

  return {
    isGitRepo: true,
    repoRoot,
    currentBranch,
    defaultBaseBranch,
    localBranches,
    remoteBranches,
  };
}

function isDependencyManifest(filePath: string): boolean {
  return /(^|\/)(package\.json|requirements[^/]*\.txt|pyproject\.toml)$/.test(filePath);
}

export async function getGitDiff(
  repoPath: string,
  baseBranch = 'main',
  targetBranch = 'HEAD',
  signal?: AbortSignal
): Promise<{
  rawDiff: string;
  files: FileDiff[];
  branchSummary: string;
  repoName: string;
  sources: Record<string, string>;
  oldSources: Record<string, string>;
  omittedSources: string[];
  oldRevision: string;
  newRevision: string | null;
}> {
  signal?.throwIfAborted();
  const resolvedPath = path.resolve(repoPath);
  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`Diretório do repositório não encontrado: ${resolvedPath}`);
  }

  const repoName = path.basename(resolvedPath);
  let rawDiff = '';
  let oldRevision = baseBranch;
  let newRevision: string | null = targetBranch;
  let branchSummary = `${baseBranch}...${targetBranch}`;

  try {
    // Resolve mutable branch names once, then read the exact compared commit.
    newRevision = (await execFileAsync('git', ['rev-parse', '--verify', `${targetBranch}^{commit}`], { cwd: resolvedPath, signal })).stdout.trim();
    const resolvedBase = (await execFileAsync('git', ['rev-parse', '--verify', `${baseBranch}^{commit}`], { cwd: resolvedPath, signal })).stdout.trim();
    const { stdout } = await execFileAsync(
      'git',
      ['diff', `${resolvedBase}...${newRevision}`, '--unified=3', '--no-renames'],
      { cwd: resolvedPath, maxBuffer: 20 * 1024 * 1024, timeout: 30_000, signal }
    );
    rawDiff = stdout;
    oldRevision = (
      await execFileAsync('git', ['merge-base', resolvedBase, newRevision], {
        cwd: resolvedPath,
        timeout: 30_000,
        signal,
      })
    ).stdout.trim();
  } catch (err) {
    if (signal?.aborted) throw err;
    // Fallback: diff das alterações locais (working tree + staged)
    branchSummary = 'Alterações locais (working tree)';
    oldRevision = (await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: resolvedPath, signal })).stdout.trim();
    newRevision = null;
    const { stdout } = await execFileAsync(
      'git',
      ['diff', oldRevision, '--unified=3', '--no-renames'],
      { cwd: resolvedPath, maxBuffer: 20 * 1024 * 1024, timeout: 30_000, signal }
    );
    rawDiff = stdout;
  }

  if (!rawDiff.trim()) {
    // Tenta diff do último commit se working tree estiver limpa
    try {
      branchSummary = 'Último commit (HEAD~1..HEAD)';
      newRevision = (await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: resolvedPath, signal })).stdout.trim();
      oldRevision = (await execFileAsync('git', ['rev-parse', `${newRevision}^`], { cwd: resolvedPath, signal })).stdout.trim();
      const { stdout } = await execFileAsync(
        'git',
        ['diff', oldRevision, newRevision, '--unified=3', '--no-renames'],
        { cwd: resolvedPath, maxBuffer: 20 * 1024 * 1024, timeout: 30_000, signal }
      );
      rawDiff = stdout;
    } catch (err) {
      if (signal?.aborted) throw err;
      throw new Error('Nenhuma alteração encontrada no repositório (nem entre branches, nem locais, nem no último commit).');
    }
  }

  const files = parseUnifiedDiff(rawDiff);
  const sources: Record<string, string> = {}, oldSources: Record<string, string> = {};
  const readRevision = async (revision: string | null, name: string) => {
    try {
      return revision === null
        ? await fs.promises.readFile(path.join(resolvedPath, name), 'utf8')
        : (
            await execFileAsync('git', ['show', `${revision}:${name}`], {
              cwd: resolvedPath,
              maxBuffer: 20 * 1024 * 1024,
              timeout: 30_000,
              signal,
            })
          ).stdout;
    } catch (err) {
      if (signal?.aborted) throw err;
      return '';
    }
  };
  // Snapshot the target tree rather than accidentally parsing the checked-out branch.
  const listing = await execFileAsync(
    'git',
    newRevision === null ? ['ls-files', '-z'] : ['ls-tree', '-r', '--name-only', '-z', newRevision],
    { cwd: resolvedPath, maxBuffer: 20 * 1024 * 1024, timeout: 30_000, signal }
  );
  const omittedSources: string[] = [];
  const changedPaths = new Set(files.map(file => file.filePath));
  const names = [...new Set([...listing.stdout.split('\0').filter(Boolean), ...files.map(f => f.filePath)])].filter(
    (name) => changedPaths.has(name) || (!/(^|\/)(node_modules|dist|build|coverage|vendor|\.git)(\/|$)/.test(name) &&
      !/(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|.*\.min\.(js|css)|.*\.map)$/.test(name) && (
      /\.(ts|tsx|js|jsx|mjs|cjs|py|go|java|rs|rb|cs)$/.test(name) ||
      /(^|\/)(tsconfig|jsconfig)\.[^/]*json$/.test(name) ||
      isDependencyManifest(name) ||
      /(^|\/)(Makefile|Cargo\.toml|go\.mod|pom\.xml|AGENTS\.md|CLAUDE\.md|REVIEW_GUIDELINES\.md|\.reviewrules|\.changestack\.json|rules\.md)$/.test(name) ||
      /\.(json|ya?ml|toml|sql|sh|html|css|md)$/.test(name)))
  );
  let cursor = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (cursor < names.length) {
      const name = names[cursor++];
      if (files.some(file => file.filePath === name && file.status === 'deleted')) continue;
      const content = await readRevision(newRevision, name);
      if ((content.length <= 1_000_000 || changedPaths.has(name)) && !content.includes('\0')) sources[name] = content;
      else omittedSources.push(name);
    }
  }));
  for (const file of files) {
    if (
      file.deletions ||
      file.status === 'deleted' ||
      (file.status !== 'added' && isDependencyManifest(file.filePath))
    ) {
      oldSources[file.filePath] = await readRevision(oldRevision, file.filePath);
    }
  }
  return { rawDiff, files, branchSummary, repoName, sources, oldSources, omittedSources, oldRevision, newRevision };
}

const COMMIT_LOG_FORMAT = '%H%x1f%s%x1f%b%x1f%an%x1f%aI%x1e';
const MAX_COMMIT_BODY_CHARS = 400;
const MAX_TOTAL_COMMITS_CHARS = 4000;

function parseCommitLogOutput(stdout: string): CommitMetadata[] {
  const commits: CommitMetadata[] = [];
  let totalChars = 0;

  for (const rawRecord of stdout.split('\x1e')) {
    if (!rawRecord.trim()) continue;
    const fields = rawRecord.split('\x1f');
    if (fields.length < 5) continue;

    const hash = (fields[0] ?? '').trim();
    if (!hash) continue;
    const subject = (fields[1] ?? '').trim();
    let body = (fields[2] ?? '').trim();
    const author = (fields[3] ?? '').trim();
    const date = (fields[4] ?? '').trim();

    if (body.length > MAX_COMMIT_BODY_CHARS) {
      body = `${body.slice(0, MAX_COMMIT_BODY_CHARS - 1)}…`;
    }

    const entryChars = hash.length + subject.length + body.length + author.length + date.length;
    if (totalChars + entryChars > MAX_TOTAL_COMMITS_CHARS) {
      break;
    }

    totalChars += entryChars;
    commits.push({ hash, subject, body, author, date });
  }

  return commits;
}

export async function getBranchCommits(
  repoPath: string,
  baseBranch = 'main',
  targetBranch = 'HEAD',
  maxCommits = 30,
  options?: {
    oldRevision?: string;
    newRevision?: string | null;
    signal?: AbortSignal;
  }
): Promise<CommitMetadata[]> {
  options?.signal?.throwIfAborted();
  const resolvedPath = path.resolve(repoPath);
  if (!fs.existsSync(resolvedPath)) {
    return [];
  }

  const execOpts = {
    cwd: resolvedPath,
    maxBuffer: 2 * 1024 * 1024,
    timeout: 15_000,
    signal: options?.signal,
  };

  try {
    let args: string[];
    if (options?.newRevision === null) {
      args = ['log', '--max-count=5', `--format=${COMMIT_LOG_FORMAT}`, 'HEAD'];
    } else if (options?.oldRevision && options?.newRevision) {
      args = [
        'log',
        `--max-count=${maxCommits}`,
        `--format=${COMMIT_LOG_FORMAT}`,
        `${options.oldRevision}..${options.newRevision}`,
      ];
    } else {
      try {
        const { stdout: mergeBaseRaw } = await execFileAsync(
          'git',
          ['merge-base', baseBranch, targetBranch],
          execOpts
        );
        const mergeBase = mergeBaseRaw.trim();
        if (!mergeBase) {
          throw new Error('Empty merge-base');
        }
        args = [
          'log',
          `--max-count=${maxCommits}`,
          `--format=${COMMIT_LOG_FORMAT}`,
          `${mergeBase}..${targetBranch}`,
        ];
      } catch (err) {
        if (options?.signal?.aborted) throw err;
        args = ['log', '--max-count=5', `--format=${COMMIT_LOG_FORMAT}`, 'HEAD'];
      }
    }

    const { stdout } = await execFileAsync('git', args, execOpts);
    return parseCommitLogOutput(stdout);
  } catch (err) {
    if (options?.signal?.aborted) throw err;
    return [];
  }
}

export function parseUnifiedDiff(rawDiff: string): FileDiff[] {
  const files: FileDiff[] = [];
  const fileBlocks = rawDiff.split(/^diff --git /m).filter(Boolean);

  for (const block of fileBlocks) {
    const lines = block.split('\n');
    const headerMatch = lines[0]?.match(/a\/(.*?) b\/(.*)/);
    const filePath = headerMatch ? headerMatch[2].trim() : 'unknown';

    let status: FileDiff['status'] = 'modified';
    if (block.includes('new file mode')) status = 'added';
    else if (block.includes('deleted file mode')) status = 'deleted';

    const diffLines: DiffLine[] = [];
    let oldLine = 0;
    let newLine = 0;
    let additions = 0;
    let deletions = 0;

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (
        line.startsWith('index ') ||
        line.startsWith('--- ') ||
        line.startsWith('+++ ') ||
        line.startsWith('new file mode') ||
        line.startsWith('deleted file mode')
      ) {
        continue;
      }

      if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
        diffLines.push({ type: 'header', content: line });
      } else if (line.startsWith('@@')) {
        const hunkMatch = line.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
        if (hunkMatch) {
          oldLine = parseInt(hunkMatch[1], 10);
          newLine = parseInt(hunkMatch[2], 10);
        }
        diffLines.push({ type: 'header', content: line });
      } else if (line.startsWith('+')) {
        additions++;
        diffLines.push({
          type: 'add',
          content: line.slice(1),
          newLineNumber: newLine++,
        });
      } else if (line.startsWith('-')) {
        deletions++;
        diffLines.push({
          type: 'remove',
          content: line.slice(1),
          oldLineNumber: oldLine++,
        });
      } else if (line.startsWith(' ')) {
        diffLines.push({
          type: 'context',
          content: line.startsWith(' ') ? line.slice(1) : line,
          oldLineNumber: oldLine++,
          newLineNumber: newLine++,
        });
      }
    }

    files.push({
      filePath,
      status,
      additions,
      deletions,
      lines: diffLines,
    });
  }

  return files;
}
