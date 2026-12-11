import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import type { GitHubCliStatus, GitHubExportResponse } from '../types/review.js';
import { spawnControlledProcess } from './cli/runner.js';

const execFileAsync = promisify(execFile);

export type ExecFileLike = (
  file: string,
  args: readonly string[],
  options: {
    cwd: string;
    timeout?: number;
    maxBuffer?: number;
    signal?: AbortSignal;
  }
) => Promise<{ stdout: string; stderr: string }>;

export class GitHubExportError extends Error {
  readonly httpStatus: number;

  constructor(httpStatus: number, message: string) {
    super(message);
    this.name = 'GitHubExportError';
    this.httpStatus = httpStatus;
  }
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (err instanceof Error && err.name === 'AbortError') return true;
  return false;
}

/**
 * Detecta se o GitHub CLI (`gh`) está instalado, autenticado e se há um PR aberto
 * associado à branch atual do repositório. Propaga apenas AbortError.
 */
export async function detectGitHubPrStatus(
  repoPath: string,
  signal?: AbortSignal,
  _exec?: ExecFileLike
): Promise<GitHubCliStatus> {
  signal?.throwIfAborted();

  const trimmedRepo = repoPath?.trim();
  if (!trimmedRepo) {
    return { installed: false, authenticated: false, hasOpenPr: false };
  }

  const resolvedRepo = path.resolve(trimmedRepo);
  if (!fs.existsSync(resolvedRepo)) {
    return { installed: false, authenticated: false, hasOpenPr: false };
  }

  const execFn: ExecFileLike = _exec ?? execFileAsync;
  const execOptions = {
    cwd: resolvedRepo,
    timeout: 10_000,
    maxBuffer: 1024 * 1024,
    signal,
  };

  try {
    await execFn('gh', ['--version'], execOptions);
  } catch (err) {
    if (isAbortError(err, signal)) throw err;
    return { installed: false, authenticated: false, hasOpenPr: false };
  }

  try {
    await execFn('gh', ['auth', 'status'], execOptions);
  } catch (err) {
    if (isAbortError(err, signal)) throw err;
    return { installed: true, authenticated: false, hasOpenPr: false };
  }

  try {
    const { stdout } = await execFn(
      'gh',
      ['pr', 'view', '--json', 'number,title,url'],
      execOptions
    );
    const parsed = JSON.parse(stdout) as {
      number?: unknown;
      title?: unknown;
      url?: unknown;
    } | null;

    if (!parsed || typeof parsed.number !== 'number') {
      return { installed: true, authenticated: true, hasOpenPr: false };
    }

    return {
      installed: true,
      authenticated: true,
      hasOpenPr: true,
      prNumber: parsed.number,
      ...(typeof parsed.title === 'string' ? { prTitle: parsed.title } : {}),
      ...(typeof parsed.url === 'string' ? { prUrl: parsed.url } : {}),
    };
  } catch (err) {
    if (isAbortError(err, signal)) throw err;
    return { installed: true, authenticated: true, hasOpenPr: false };
  }
}

function mapEventToGhFlag(event?: 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES'): string {
  switch (event) {
    case 'APPROVE':
      return '--approve';
    case 'REQUEST_CHANGES':
      return '--request-changes';
    case 'COMMENT':
    default:
      return '--comment';
  }
}

/**
 * Publica um review no PR aberto via `gh pr review <flag> --body-file -`,
 * exigindo confirmação explícita (`confirmed: true`) e entregando o corpo via stdin.
 */
export async function publishGitHubPrReview(params: {
  repoPath: string;
  body: string;
  event?: 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES';
  confirmed: boolean;
  signal?: AbortSignal;
  _spawnProcess?: typeof spawnControlledProcess;
}): Promise<GitHubExportResponse> {
  params.signal?.throwIfAborted();

  if (params.confirmed !== true) {
    throw new GitHubExportError(
      400,
      'Confirmação explícita (confirmed: true) é obrigatória antes de publicar no PR.'
    );
  }

  if (!params.body || !params.body.trim()) {
    throw new GitHubExportError(400, 'O conteúdo do review não pode estar vazio.');
  }

  const trimmedRepo = params.repoPath?.trim();
  if (!trimmedRepo) {
    throw new GitHubExportError(400, 'Informe o caminho do repositório.');
  }

  const resolvedRepo = path.resolve(trimmedRepo);
  if (!fs.existsSync(resolvedRepo)) {
    throw new GitHubExportError(400, `Diretório do repositório não encontrado: ${resolvedRepo}`);
  }

  const flag = mapEventToGhFlag(params.event);
  const spawnFn = params._spawnProcess ?? spawnControlledProcess;

  const result = await spawnFn({
    bin: 'gh',
    args: ['pr', 'review', flag, '--body-file', '-'],
    cwd: resolvedRepo,
    stdinContent: params.body,
    timeoutMs: 20_000,
    maxStdoutBytes: 1024 * 1024,
    maxStderrBytes: 1024 * 1024,
    signal: params.signal,
  });

  if (result.aborted) {
    const abortErr = new Error('Publicação no GitHub cancelada.');
    abortErr.name = 'AbortError';
    throw abortErr;
  }

  if (result.spawnError) {
    if (result.spawnError.code === 'ENOENT') {
      throw new GitHubExportError(
        400,
        'GitHub CLI ("gh") não foi encontrado no PATH local.'
      );
    }
    throw new GitHubExportError(
      502,
      `Falha ao executar gh CLI: ${result.spawnError.message}`
    );
  }

  if (result.timedOut) {
    throw new GitHubExportError(
      504,
      'A publicação no GitHub via gh CLI excedeu o tempo limite de 20s.'
    );
  }

  if (result.outputExceeded) {
    throw new GitHubExportError(
      502,
      'A saída do gh CLI excedeu o limite máximo permitido.'
    );
  }

  if (result.exitCode !== 0) {
    const detail = (result.stderr || result.stdout).trim();
    throw new GitHubExportError(
      502,
      detail
        ? `Falha ao publicar review no GitHub: ${detail}`
        : `gh pr review encerrou com código ${result.exitCode}.`
    );
  }

  const combined = `${result.stdout}\n${result.stderr}`;
  const urlMatch = combined.match(/https:\/\/github\.com\/\S+/);

  return {
    ok: true,
    ...(urlMatch ? { prUrl: urlMatch[0] } : {}),
    message: 'Review publicado no Pull Request via gh CLI com sucesso.',
  };
}
