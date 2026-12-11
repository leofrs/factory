import {
  BlastEdge,
  BlastNode,
  CliErrorCode,
  CliProvider,
  CodeFinding,
  ContextUnit,
  IntentAssessment,
  SemanticLayer,
  ReviewArtifact,
} from '../../types/review.js';

export type CliMode = 'analysis' | 'chat' | 'test' | 'native-review';

export class CliError extends Error {
  readonly code: CliErrorCode;
  readonly httpStatus: number;
  readonly details?: string;
  readonly hint?: string;

  constructor(
    code: CliErrorCode,
    httpStatus: number,
    message: string,
    options?: { details?: string; hint?: string; cause?: unknown }
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'CliError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = options?.details;
    this.hint = options?.hint;
  }
}

export interface CliInvocationPlan {
  provider: CliProvider;
  bin: string;
  args: string[];
  stdinContent?: string;
  outputFile?: string;
  cleanupPaths: string[];
  envOverrides?: Record<string, string>;
  parseStdout?: (raw: string) => string;
}

export interface CliExecutionOptions {
  cwd: string;
  mode?: CliMode;
  timeoutMs?: number;
  signal?: AbortSignal;
  maxStdoutBytes?: number;
  maxStderrBytes?: number;
}

export interface CliRunParams {
  provider: CliProvider;
  prompt: string;
  cwd: string;
  mode?: CliMode;
  customCliCommand?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface CliStructuredOutput {
  reviewIncomplete?: boolean;
  reviewWarnings?: string[];
  reviewArtifacts?: ReviewArtifact[];
  plainLanguageSummary: string;
  layers: SemanticLayer[];
  contextUnits: ContextUnit[];
  findings: CodeFinding[];
  intentAssessment?: IntentAssessment;
  callerContextByFile?: Record<string, string>;
  blastRadius?: {
    nodes: BlastNode[];
    edges: BlastEdge[];
  };
}
