import type { CliProvider } from '../../types/review.js';
import { buildCliInvocationPlan, type CliAnalysisPhase } from './adapters.js';
import { executeCliPlan } from './runner.js';
import type { CliMode } from './types.js';

export async function runLocalCli(
  provider: CliProvider,
  prompt: string,
  cwd: string,
  customCliCommand?: string,
  options?: {
    mode?: CliMode;
    phase?: CliAnalysisPhase;
    timeoutMs?: number;
    signal?: AbortSignal;
  }
): Promise<string> {
  const mode = options?.mode ?? 'chat';
  const plan = await buildCliInvocationPlan({
    provider,
    mode,
    phase: options?.phase,
    prompt,
    cwd,
    customCliCommand,
    timeoutMs: options?.timeoutMs,
  });

  return executeCliPlan(plan, {
    cwd,
    mode,
    timeoutMs: options?.timeoutMs,
    signal: options?.signal,
  });
}

