import { execFile, spawn, ChildProcess } from 'child_process';
import fs from 'fs';
import { CliProvider } from '../../types/review.js';
import { getDefaultTimeoutMs } from './adapters.js';
import { stripAnsi } from './jsonParser.js';
import { CliError, CliExecutionOptions, CliInvocationPlan } from './types.js';

export const DEFAULT_MAX_STDOUT_BYTES = 5 * 1024 * 1024; // 5 MB
export const DEFAULT_MAX_STDERR_BYTES = 512 * 1024; // 512 KB
export const DEFAULT_PROCESS_MAX_BYTES = 2 * 1024 * 1024; // 2 MB
const FORCE_KILL_GRACE_MS = 2_000;

export interface ControlledProcessOptions {
  bin: string;
  args: string[];
  cwd: string;
  stdinContent?: string;
  timeoutMs: number;
  signal?: AbortSignal;
  maxStdoutBytes?: number; // default 2 * 1024 * 1024
  maxStderrBytes?: number; // default 2 * 1024 * 1024
  envOverrides?: Record<string, string>;
}

export interface ControlledProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  durationMs: number;
  timedOut: boolean;
  aborted: boolean;
  outputExceeded?: { stream: 'stdout' | 'stderr'; bytes: number; limit: number };
  spawnError?: NodeJS.ErrnoException;
}

const AUTH_ERROR_PATTERNS = [
  /not logged in/i,
  /please log in/i,
  /login required/i,
  /unauthenticated/i,
  /unauthorized/i,
  /authentication (failed|required|error)/i,
  /invalid api key/i,
  /api key.*(missing|invalid|not set)/i,
  /credentials.*(expired|missing|invalid)/i,
  /sign in/i,
  /\b401\b/,
];

const PROMPT_TOO_LARGE_PATTERNS = [
  /argument list too long/i,
  /\bE2BIG\b/i,
  /prompt.*too (long|large)/i,
  /context length exceeded/i,
  /maximum context length/i,
  /too many tokens/i,
];

function getAuthHint(provider: CliProvider): string {
  switch (provider) {
    case 'claude':
      return 'Execute "claude login" no terminal local para autenticar o Claude Code CLI.';
    case 'codex':
      return 'Execute "codex login" no terminal local (ou configure OPENAI_API_KEY) para autenticar o Codex CLI.';
    case 'antigravity':
      return 'Execute "agy login" (ou "antigravity login") no terminal local para autenticar o Antigravity CLI.';
    case 'custom':
      return 'Verifique as credenciais ou variáveis de ambiente exigidas pelo seu CLI customizado.';
  }
}

function getNotFoundHint(provider: CliProvider, bin: string): string {
  switch (provider) {
    case 'claude':
      return 'Instale o Claude Code CLI ("npm i -g @anthropic-ai/claude-code") e garanta que "claude" esteja no PATH.';
    case 'codex':
      return 'Instale o Codex CLI ("npm i -g @openai/codex") e garanta que "codex" esteja no PATH.';
    case 'antigravity':
      return 'Instale o Antigravity CLI e garanta que "agy" ou "antigravity" esteja disponível no PATH.';
    case 'custom':
      return `Verifique se o executável "${bin}" existe no PATH ou informe o caminho absoluto no comando customizado.`;
  }
}

function cleanupPlanPaths(paths: string[]): void {
  for (const target of paths) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
    } catch {
      // Melhor esforço na limpeza de arquivos temporários
    }
  }
}

export function terminateProcessTree(child: ChildProcess): void {
  if (!child.pid) {
    try {
      child.kill('SIGTERM');
    } catch {
      // ignora
    }
    return;
  }

  if (process.platform === 'win32') {
    execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], () => {
      // ignora erro se já encerrou
    });
    return;
  }

  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    try {
      child.kill('SIGTERM');
    } catch {
      // ignora
    }
  }

  const forceTimer = setTimeout(() => {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignora
      }
    }
  }, FORCE_KILL_GRACE_MS);

  forceTimer.unref();
}

function sanitizeOutputSnippet(text: string, maxLength = 1500): string {
  const clean = stripAnsi(text).trim();
  if (clean.length <= maxLength) return clean;
  return `${clean.slice(0, maxLength)}... [truncado]`;
}

function classifyExecutionFailure(
  provider: CliProvider,
  bin: string,
  code: number | null,
  signal: NodeJS.Signals | null,
  stderr: string,
  stdout: string
): CliError {
  const cleanStderr = sanitizeOutputSnippet(stderr);
  const cleanStdout = sanitizeOutputSnippet(stdout, 500);
  const combined = `${cleanStderr}\n${cleanStdout}`;

  if (AUTH_ERROR_PATTERNS.some((pattern) => pattern.test(combined))) {
    return new CliError(
      'CLI_AUTH_ERROR',
      401,
      `O CLI "${bin}" falhou por falta de autenticação ou credenciais inválidas.`,
      {
        details: cleanStderr || cleanStdout || `Exit code: ${code}`,
        hint: getAuthHint(provider),
      }
    );
  }

  if (PROMPT_TOO_LARGE_PATTERNS.some((pattern) => pattern.test(combined))) {
    return new CliError(
      'CLI_PROMPT_TOO_LARGE',
      400,
      `O prompt enviado ao CLI "${bin}" excedeu o limite suportado.`,
      {
        details: cleanStderr || cleanStdout || `Exit code: ${code}`,
        hint: 'Reduza o tamanho do diff (escolha branches mais próximas) ou use entrega via stdin / {{prompt_file}}.',
      }
    );
  }

  const exitDesc = code !== null ? `código ${code}` : `sinal ${signal ?? 'desconhecido'}`;
  return new CliError(
    'CLI_EXECUTION_ERROR',
    502,
    `CLI "${bin}" encerrou com erro (${exitDesc}).`,
    {
      details: cleanStderr || cleanStdout || 'Nenhuma saída de erro foi emitida pelo CLI.',
      hint: 'Use o botão "Testar CLI" para validar a instalação/autenticação ou verifique os detalhes do erro.',
    }
  );
}

/**
 * Executa um subprocesso controlado sem shell, com timeout, AbortSignal,
 * cap de memória para stdout/stderr e limpeza completa da árvore de processos.
 */
export async function spawnControlledProcess(
  options: ControlledProcessOptions
): Promise<ControlledProcessResult> {
  if (options.signal?.aborted) {
    return {
      stdout: '',
      stderr: '',
      exitCode: null,
      signal: null,
      durationMs: 0,
      timedOut: false,
      aborted: true,
    };
  }

  const maxStdoutBytes = options.maxStdoutBytes ?? DEFAULT_PROCESS_MAX_BYTES;
  const maxStderrBytes = options.maxStderrBytes ?? DEFAULT_PROCESS_MAX_BYTES;
  const startedAt = Date.now();

  return new Promise<ControlledProcessResult>((resolve) => {
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let outputExceeded: ControlledProcessResult['outputExceeded'];

    let stdoutBytes = 0;
    let stderrBytes = 0;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    const child = spawn(options.bin, options.args, {
      cwd: options.cwd,
      stdio: [options.stdinContent !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      env: {
        ...process.env,
        CI: '1',
        NO_COLOR: '1',
        FORCE_COLOR: '0',
        TERM: 'dumb',
        ...options.envOverrides,
      },
    });

    const finish = (result: ControlledProcessResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutHandle);
      if (options.signal) {
        options.signal.removeEventListener('abort', onAbort);
      }
      resolve(result);
    };

    const onAbort = () => {
      aborted = true;
      terminateProcessTree(child);
    };

    if (options.signal) {
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    const timeoutHandle = setTimeout(() => {
      timedOut = true;
      terminateProcessTree(child);
    }, options.timeoutMs);
    timeoutHandle.unref();

    child.stdout?.on('data', (chunk: Buffer) => {
      if (settled) return;
      stdoutBytes += chunk.length;
      if (stdoutBytes > maxStdoutBytes) {
        if (!outputExceeded) {
          outputExceeded = { stream: 'stdout', bytes: stdoutBytes, limit: maxStdoutBytes };
        }
        terminateProcessTree(child);
        return;
      }
      stdoutChunks.push(chunk);
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (settled) return;
      stderrBytes += chunk.length;
      if (stderrBytes > maxStderrBytes) {
        if (!outputExceeded) {
          outputExceeded = { stream: 'stderr', bytes: stderrBytes, limit: maxStderrBytes };
        }
        terminateProcessTree(child);
        return;
      }
      stderrChunks.push(chunk);
    });

    child.on('error', (err: NodeJS.ErrnoException) => {
      finish({
        stdout: Buffer.concat(stdoutChunks).toString('utf-8'),
        stderr: Buffer.concat(stderrChunks).toString('utf-8'),
        exitCode: null,
        signal: null,
        durationMs: Date.now() - startedAt,
        timedOut,
        aborted,
        ...(outputExceeded ? { outputExceeded } : {}),
        spawnError: err,
      });
    });

    child.on('close', (code, signal) => {
      finish({
        stdout: Buffer.concat(stdoutChunks).toString('utf-8'),
        stderr: Buffer.concat(stderrChunks).toString('utf-8'),
        exitCode: code,
        signal,
        durationMs: Date.now() - startedAt,
        timedOut,
        aborted,
        ...(outputExceeded ? { outputExceeded } : {}),
      });
    });

    if (options.stdinContent !== undefined && child.stdin) {
      child.stdin.on('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'EPIPE') return;
      });
      child.stdin.write(options.stdinContent, 'utf-8');
      child.stdin.end();
    }
  });
}

export async function executeCliPlan(
  plan: CliInvocationPlan,
  options: CliExecutionOptions
): Promise<string> {
  const mode = options.mode ?? 'analysis';
  const timeoutMs = options.timeoutMs ?? getDefaultTimeoutMs(mode);
  const maxStdoutBytes = options.maxStdoutBytes ?? DEFAULT_MAX_STDOUT_BYTES;
  const maxStderrBytes = options.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES;

  try {
    if (options.signal?.aborted) {
      throw new CliError('CLI_ABORTED', 499, 'Execução do CLI cancelada pelo usuário.', {
        hint: 'Você pode iniciar uma nova análise quando desejar.',
      });
    }

    const result = await spawnControlledProcess({
      bin: plan.bin,
      args: plan.args,
      cwd: options.cwd,
      stdinContent: plan.stdinContent,
      timeoutMs,
      signal: options.signal,
      maxStdoutBytes,
      maxStderrBytes,
      envOverrides: plan.envOverrides,
    });

    if (result.spawnError) {
      const err = result.spawnError;
      if (err.code === 'ENOENT') {
        throw new CliError(
          'CLI_NOT_FOUND',
          400,
          `O executável "${plan.bin}" não foi encontrado no PATH local.`,
          {
            details: err.message,
            hint: getNotFoundHint(plan.provider, plan.bin),
            cause: err,
          }
        );
      }

      if (err.code === 'E2BIG') {
        throw new CliError(
          'CLI_PROMPT_TOO_LARGE',
          400,
          `Os argumentos enviados ao CLI "${plan.bin}" excederam o limite do sistema operacional.`,
          {
            details: err.message,
            hint: 'Use envio via stdin ou {{prompt_file}} em vez de {{prompt}}.',
            cause: err,
          }
        );
      }

      throw new CliError(
        'CLI_EXECUTION_ERROR',
        502,
        `Falha ao iniciar o CLI "${plan.bin}": ${err.message}`,
        {
          details: err.message,
          hint: getNotFoundHint(plan.provider, plan.bin),
          cause: err,
        }
      );
    }

    if (result.outputExceeded) {
      const { stream, bytes, limit } = result.outputExceeded;
      if (stream === 'stdout') {
        throw new CliError(
          'CLI_OUTPUT_TOO_LARGE',
          502,
          `A saída (stdout) do CLI "${plan.bin}" excedeu o limite de ${Math.round(limit / 1024)} KB.`,
          {
            details: `Recebidos ${bytes} bytes (limite: ${limit} bytes).`,
            hint: 'Verifique se o CLI não está em modo verbose/streaming infinito ou tente analisar um diff menor.',
          }
        );
      }

      throw new CliError(
        'CLI_OUTPUT_TOO_LARGE',
        502,
        `A saída de erro (stderr) do CLI "${plan.bin}" excedeu o limite de ${Math.round(limit / 1024)} KB.`,
        {
          details: `Recebidos ${bytes} bytes em stderr (limite: ${limit} bytes).`,
          hint: 'Verifique se o CLI não está emitindo logs excessivos em modo debug.',
        }
      );
    }

    if (result.aborted) {
      throw new CliError('CLI_ABORTED', 499, 'Execução do CLI cancelada pelo usuário.', {
        hint: 'A requisição foi interrompida e o processo local foi encerrado.',
      });
    }

    if (result.timedOut) {
      throw new CliError(
        'CLI_TIMEOUT',
        504,
        `O CLI "${plan.bin}" excedeu o tempo limite de ${Math.round(timeoutMs / 1000)}s.`,
        {
          details: sanitizeOutputSnippet(result.stderr),
          hint: 'Tente novamente com um diff menor ou aumente CLI_ANALYSIS_TIMEOUT_MS / CLI_CHAT_TIMEOUT_MS.',
        }
      );
    }

    if (result.exitCode !== 0) {
      throw classifyExecutionFailure(
        plan.provider,
        plan.bin,
        result.exitCode,
        result.signal,
        result.stderr,
        result.stdout
      );
    }

    let finalOutput = result.stdout;
    if (plan.outputFile && fs.existsSync(plan.outputFile)) {
      try {
        const fileContent = fs.readFileSync(plan.outputFile, 'utf-8');
        if (fileContent.trim()) {
          finalOutput = fileContent;
        }
      } catch {
        // Fallback para stdout
      }
    }

    const parsed = plan.parseStdout ? plan.parseStdout(finalOutput) : finalOutput;
    return parsed.trim();
  } finally {
    cleanupPlanPaths(plan.cleanupPaths);
  }
}
