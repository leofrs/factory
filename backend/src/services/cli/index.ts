import type { CliProvider, CliTestResponse } from '../../types/review.js';
import { detectInstalledClis } from './detector.js';
import { stripAnsi } from './jsonParser.js';
import { CliError } from './types.js';
import { runLocalCli } from './transport.js';
export { runLocalCli } from './transport.js';

export { CliError } from './types.js';
export type { CliInvocationPlan, CliMode, CliStructuredOutput } from './types.js';
export { detectInstalledClis, clearDetectionCache, resolveBinaryPath } from './detector.js';

export async function testCliConnection(params: {
  provider: CliProvider;
  customCliCommand?: string;
  repoPath?: string;
  signal?: AbortSignal;
}): Promise<CliTestResponse> {
  const start = Date.now();
  const cwd = params.repoPath?.trim() || process.cwd();

  let binary: string | null = null;
  let version: string | null = null;

  if (params.provider !== 'custom') {
    const availability = await detectInstalledClis();
    const status = availability.details[params.provider];
    binary = status.binary;
    version = status.version;

    if (!status.installed) {
      return {
        ok: false,
        provider: params.provider,
        binary: null,
        version: null,
        latencyMs: Date.now() - start,
        error: `O CLI "${params.provider}" não foi encontrado no PATH local.`,
        errorCode: 'CLI_NOT_FOUND',
        hint: `Instale o CLI "${params.provider}" no PATH ou selecione outro provedor.`,
      };
    }
  }

  try {
    const output = await runLocalCli(
      params.provider,
      'Responda apenas com OK.',
      cwd,
      params.customCliCommand,
      {
        mode: 'test',
        signal: params.signal,
      }
    );

    const sampleOutput = stripAnsi(output).trim().slice(0, 120);
    return {
      ok: true,
      provider: params.provider,
      binary: binary ?? (params.provider === 'custom' ? params.customCliCommand?.trim().split(/\s+/)[0] || 'custom' : null),
      version,
      latencyMs: Date.now() - start,
      sampleOutput,
    };
  } catch (err) {
    const latencyMs = Date.now() - start;
    if (err instanceof CliError) {
      return {
        ok: false,
        provider: params.provider,
        binary,
        version,
        latencyMs,
        error: err.message,
        errorCode: err.code,
        hint: err.hint,
      };
    }

    return {
      ok: false,
      provider: params.provider,
      binary,
      version,
      latencyMs,
      error: err instanceof Error ? err.message : 'Erro desconhecido ao testar o CLI.',
      errorCode: 'CLI_EXECUTION_ERROR',
    };
  }
}

export {
  MAX_CONCURRENCY,
  DEFAULT_MAX_CHARS_PER_BATCH,
  analyzeDiffWithLocalCli,
  reconcileLayers,
  filterNoiseFiles,
  packLayersIntoBatches,
  buildReviewBatches,
  runPhase3CrossLayerSynthesis,
  extractAstManifestAndUnits,
  normalizeObjective,
  formatRepoRulesPromptBlock,
} from './pipeline.js';
export type {
  ReviewBatch,
  TouchedSymbolsEntry,
  PrecomputedAstData,
  AnalysisPipelineCallbacks,
  Phase3SynthesisParams,
  Phase3SynthesisResult,
} from './pipeline.js';
