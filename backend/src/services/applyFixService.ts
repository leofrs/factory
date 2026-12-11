import { execFile } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import type { ApplyFixResponse } from '../types/review.js';
import { parseUnifiedDiff } from './gitService.js';

const execFileAsync = promisify(execFile);
const ANALYSIS_ID_PATTERN = /^[a-f0-9]{16}$/;

export class ApplyFixError extends Error {
  readonly httpStatus: 400 | 403 | 404 | 409;

  constructor(httpStatus: 400 | 403 | 404 | 409, message: string) {
    super(message);
    this.name = 'ApplyFixError';
    this.httpStatus = httpStatus;
  }
}

function writeFileAtomically(targetPath: string, content: string): void {
  const randomSuffix = crypto.randomBytes(6).toString('hex');
  const tmpPath = `${targetPath}.${process.pid}.${randomSuffix}.tmp`;

  try {
    fs.writeFileSync(tmpPath, content, 'utf-8');
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // Melhor esforço na limpeza do arquivo temporário
    }
    throw err;
  }
}

/**
 * Aplica uma correção sugerida na working tree local com travas rígidas de
 * path-traversal, symlink-escape (via fs.realpathSync) e conflito otimista.
 */
export async function applyFixSafely(params: {
  analysisId: string;
  repoPath: string;
  filePath: string;
  expectedOriginalSnippet: string;
  replacementSnippet: string;
  isWorkingTree: boolean;
  signal?: AbortSignal;
}): Promise<ApplyFixResponse> {
  params.signal?.throwIfAborted();

  if (!ANALYSIS_ID_PATTERN.test(params.analysisId)) {
    throw new ApplyFixError(
      400,
      'analysisId inválido. Deve conter exatamente 16 caracteres hexadecimais minúsculos.'
    );
  }

  if (params.isWorkingTree !== true) {
    throw new ApplyFixError(
      409,
      'Apply Fix só está disponível para análises da working tree atual (HEAD).'
    );
  }

  if (!params.expectedOriginalSnippet || params.expectedOriginalSnippet.length === 0) {
    throw new ApplyFixError(400, 'O trecho original esperado (expectedOriginalSnippet) não pode estar vazio.');
  }

  const trimmedRepo = params.repoPath?.trim();
  if (!trimmedRepo) {
    throw new ApplyFixError(400, 'Informe o caminho do repositório.');
  }

  const resolvedRepoInput = path.resolve(trimmedRepo);
  if (!fs.existsSync(resolvedRepoInput)) {
    throw new ApplyFixError(400, `Diretório do repositório não encontrado: ${resolvedRepoInput}`);
  }

  let realRepoRoot: string;
  try {
    const repoStat = fs.statSync(resolvedRepoInput);
    if (!repoStat.isDirectory()) {
      throw new ApplyFixError(400, `O caminho informado não é um diretório: ${resolvedRepoInput}`);
    }
    realRepoRoot = fs.realpathSync(resolvedRepoInput);
  } catch (err) {
    if (err instanceof ApplyFixError) throw err;
    throw new ApplyFixError(400, `Diretório do repositório inválido: ${resolvedRepoInput}`);
  }

  const rawFilePath = params.filePath;
  if (!rawFilePath || !rawFilePath.trim() || rawFilePath.includes('\0') || path.isAbsolute(rawFilePath)) {
    throw new ApplyFixError(
      403,
      'Acesso negado: filePath inválido ou absoluto não é permitido.'
    );
  }

  const candidate = path.resolve(realRepoRoot, rawFilePath);
  const lexicalRel = path.relative(realRepoRoot, candidate);
  if (!lexicalRel || lexicalRel.startsWith('..') || path.isAbsolute(lexicalRel)) {
    throw new ApplyFixError(
      403,
      'Acesso negado: caminho fora da raiz do repositório.'
    );
  }

  if (!fs.existsSync(candidate)) {
    throw new ApplyFixError(404, `Arquivo não encontrado na working tree: ${rawFilePath}`);
  }

  let realTargetPath: string;
  try {
    realTargetPath = fs.realpathSync(candidate);
  } catch {
    throw new ApplyFixError(404, `Arquivo não encontrado na working tree: ${rawFilePath}`);
  }

  const rel = path.relative(realRepoRoot, realTargetPath);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new ApplyFixError(
      403,
      'Acesso negado: caminho fora da raiz do repositório ou escape via symlink.'
    );
  }

  const targetStat = fs.statSync(realTargetPath);
  if (!targetStat.isFile()) {
    throw new ApplyFixError(400, 'O caminho alvo não é um arquivo regular.');
  }

  params.signal?.throwIfAborted();

  const currentContent = fs.readFileSync(realTargetPath, 'utf-8');
  const usesCrlf = currentContent.includes('\r\n');
  const normalizedCurrent = usesCrlf ? currentContent.replace(/\r\n/g, '\n') : currentContent;
  const normalizedExpected = params.expectedOriginalSnippet.replace(/\r\n/g, '\n');
  const normalizedReplacement = params.replacementSnippet.replace(/\r\n/g, '\n');

  const matchIndex = normalizedCurrent.indexOf(normalizedExpected);
  if (matchIndex === -1) {
    throw new ApplyFixError(
      409,
      'Conflito: o trecho esperado não foi encontrado (o arquivo foi editado desde a análise).'
    );
  }

  const updatedNormalized =
    normalizedCurrent.slice(0, matchIndex) +
    normalizedReplacement +
    normalizedCurrent.slice(matchIndex + normalizedExpected.length);

  const finalContent = usesCrlf
    ? updatedNormalized.replace(/\n/g, '\r\n')
    : updatedNormalized;

  writeFileAtomically(realTargetPath, finalContent);

  const relPosix = rel.split(path.sep).join('/');
  const { stdout } = await execFileAsync(
    'git',
    ['diff', 'HEAD', '--unified=3', '--no-renames', '--', relPosix],
    {
      cwd: realRepoRoot,
      timeout: 10_000,
      maxBuffer: 2 * 1024 * 1024,
      signal: params.signal,
    }
  );

  const parsed = parseUnifiedDiff(stdout);

  return {
    ok: true,
    filePath: relPosix,
    updatedFileDiff: parsed[0] ?? null,
    rawFileDiff: stdout,
    message: 'Correção aplicada com sucesso na working tree.',
    suggestRerunChecks: true,
  };
}
