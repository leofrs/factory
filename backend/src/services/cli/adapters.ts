import fs from 'fs';
import os from 'os';
import path from 'path';
import { CliProvider } from '../../types/review.js';
import { REMEDIATION_JSON_SCHEMA } from '../remediationSchema.js';
import { buildCustomCliPlan } from './argParser.js';
import { resolveBinaryPath } from './detector.js';
import { CliError, CliInvocationPlan, CliMode } from './types.js';

export const DEFAULT_ANALYSIS_TIMEOUT_MS = Number(process.env.CLI_ANALYSIS_TIMEOUT_MS) || 180_000;
export const DEFAULT_CHAT_TIMEOUT_MS = Number(process.env.CLI_CHAT_TIMEOUT_MS) || 60_000;
export const DEFAULT_TEST_TIMEOUT_MS = Number(process.env.CLI_TEST_TIMEOUT_MS) || 20_000;

export function getDefaultTimeoutMs(mode: CliMode): number {
  switch (mode) {
    case 'analysis':
    case 'native-review':
      return DEFAULT_ANALYSIS_TIMEOUT_MS;
    case 'chat':
      return DEFAULT_CHAT_TIMEOUT_MS;
    case 'test':
      return DEFAULT_TEST_TIMEOUT_MS;
  }
}

export const CLI_ANALYSIS_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['plainLanguageSummary', 'layers', 'contextUnits', 'findings'],
  properties: {
    plainLanguageSummary: { type: 'string' },
    layers: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'id',
          'order',
          'title',
          'description',
          'dependsOn',
          'files',
          'criticalCount',
          'totalFindings',
        ],
        properties: {
          id: { type: 'string' },
          order: { type: 'integer' },
          title: { type: 'string' },
          description: { type: 'string' },
          dependsOn: { type: 'array', items: { type: 'string' } },
          files: { type: 'array', items: { type: 'string' } },
          criticalCount: { type: 'integer' },
          totalFindings: { type: 'integer' },
        },
      },
    },
    contextUnits: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'filePath', 'title', 'summary', 'lineRange', 'startLine', 'complexity'],
        properties: {
          id: { type: 'string' },
          filePath: { type: 'string' },
          title: { type: 'string' },
          summary: { type: 'string' },
          lineRange: { type: 'string' },
          startLine: { type: 'integer' },
          complexity: { type: 'string', enum: ['low', 'medium', 'high'] },
        },
      },
    },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'id',
          'filePath',
          'lineNumber',
          'lineSide',
          'severity',
          'category',
          'confidence',
          'title',
          'explanation',
          'suggestion',
          'suggestedCode',
          'exploitPathNodeIds',
        ],
        properties: {
          id: { type: 'string' },
          filePath: { type: 'string' },
          lineNumber: { type: 'integer' },
          lineSide: { type: 'string', enum: ['old', 'new'] },
          severity: { type: 'string', enum: ['critical', 'high', 'medium', 'low'] },
          category: {
            type: 'string',
            enum: [
              'security',
              'regression',
              'bug',
              'performance',
              'architecture',
              'privacy',
              'testing',
              'contract',
              'maintainability',
            ],
          },
          confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
          title: { type: 'string' },
          explanation: { type: 'string' },
          suggestion: { type: 'string' },
          suggestedCode: { type: ['string', 'null'] },
          exploitPathNodeIds: {
            type: ['array', 'null'],
            items: { type: 'string' },
          },
        },
      },
    },
  },
} as const;

export type CliAnalysisPhase = 'triage' | 'review' | 'synthesis' | 'remediation' | 'native-adaptation';

function getBaseAnalysisSchema(phase?: Exclude<CliAnalysisPhase, 'native-adaptation'>) {
  if (phase === 'remediation') return REMEDIATION_JSON_SCHEMA;
  if (!phase) return CLI_ANALYSIS_JSON_SCHEMA;
  if (phase === 'triage') {
    return {
      type: 'object',
      additionalProperties: false,
      required: ['plainLanguageSummary', 'layers'],
      properties: {
        plainLanguageSummary: CLI_ANALYSIS_JSON_SCHEMA.properties.plainLanguageSummary,
        layers: CLI_ANALYSIS_JSON_SCHEMA.properties.layers,
      },
    };
  }
  if (phase === 'synthesis') {
    const { id: _ignoredId, ...findingPropsWithoutId } =
      CLI_ANALYSIS_JSON_SCHEMA.properties.findings.items.properties;
    return {
      type: 'object',
      additionalProperties: false,
      required: ['findingPathUpdates', 'crossLayerFindings', 'intentAssessment'],
      properties: {
        findingPathUpdates: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['findingId', 'exploitPathNodeIds'],
            properties: {
              findingId: { type: 'string' },
              exploitPathNodeIds: { type: 'array', items: { type: 'string' } },
            },
          },
        },
        crossLayerFindings: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: [
              'filePath',
              'lineNumber',
              'lineSide',
              'severity',
              'category',
              'confidence',
              'title',
              'explanation',
              'suggestion',
              'suggestedCode',
              'exploitPathNodeIds',
            ],
            properties: findingPropsWithoutId,
          },
        },
        intentAssessment: {
          type: 'object',
          additionalProperties: false,
          required: [
            'inferredFromCommits',
            'overallAlignment',
            'summary',
            'requirements',
            'outOfScopeChanges',
          ],
          properties: {
            inferredFromCommits: { type: 'boolean' },
            overallAlignment: {
              type: 'string',
              enum: ['aligned', 'partial', 'misaligned', 'unknown'],
            },
            summary: { type: 'string' },
            requirements: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['requirement', 'status', 'evidence', 'relatedFiles'],
                properties: {
                  requirement: { type: 'string' },
                  status: {
                    type: 'string',
                    enum: ['met', 'partial', 'missing', 'unverifiable'],
                  },
                  evidence: { type: 'string' },
                  relatedFiles: {
                    type: 'array',
                    items: { type: 'string' },
                  },
                },
              },
            },
            outOfScopeChanges: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['filePath', 'reason'],
                properties: {
                  filePath: { type: 'string' },
                  reason: { type: 'string' },
                },
              },
            },
          },
        },
      },
    };
  }
  return {
    type: 'object',
    additionalProperties: false,
    required: ['findings', 'contextUnits'],
    properties: {
      findings: CLI_ANALYSIS_JSON_SCHEMA.properties.findings,
      contextUnits: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'summary', 'complexity'],
          properties: {
            id: { type: 'string' },
            summary: { type: 'string' },
            complexity: { type: 'string', enum: ['low', 'medium', 'high'] },
          },
        },
      },
    },
  };
}

export const NATIVE_ADAPTATION_SCHEMA = {
  ...CLI_ANALYSIS_JSON_SCHEMA,
  required: [...CLI_ANALYSIS_JSON_SCHEMA.required, 'nativeFindingCount'],
  properties: {
    ...CLI_ANALYSIS_JSON_SCHEMA.properties,
    nativeFindingCount: { type: 'integer', minimum: 0 },
    findings: {
      type: 'array', items: {
        ...CLI_ANALYSIS_JSON_SCHEMA.properties.findings.items,
        required: [...CLI_ANALYSIS_JSON_SCHEMA.properties.findings.items.required, 'nativeFindingId'],
        properties: { ...CLI_ANALYSIS_JSON_SCHEMA.properties.findings.items.properties, nativeFindingId: { type: 'string', minLength: 1 } },
      },
    },
    intentAssessment: (getBaseAnalysisSchema('synthesis') as { properties: Record<string, unknown> }).properties.intentAssessment,
  },
};

export function getAnalysisSchema(phase?: CliAnalysisPhase) {
  return phase === 'native-adaptation' ? NATIVE_ADAPTATION_SCHEMA : getBaseAnalysisSchema(phase);
}

export interface BuildInvocationPlanParams {
  provider: CliProvider;
  mode: CliMode;
  phase?: CliAnalysisPhase;
  prompt: string;
  cwd: string;
  customCliCommand?: string;
  timeoutMs?: number;
  resolveBinary?: typeof resolveBinaryPath;
}

export async function buildCliInvocationPlan(
  params: BuildInvocationPlanParams
): Promise<CliInvocationPlan> {
  const { provider, mode, prompt, cwd, customCliCommand } = params;
  const effectiveTimeoutMs = params.timeoutMs ?? getDefaultTimeoutMs(mode);
  const resolver = params.resolveBinary ?? resolveBinaryPath;

  switch (provider) {
    case 'claude': {
      const resolved = await resolver(['claude']);
      const bin = resolved?.binary ?? 'claude';
      if (mode === 'native-review') {
        return {
          provider, bin,
          args: ['-p', '--output-format', 'json', '--no-session-persistence',
            '--permission-mode', 'dontAsk', '--permission-prompts', 'none',
            '--tools', 'Read,Grep,Glob,Bash,Agent,Skill',
            '--allowedTools', 'Read,Grep,Glob,Agent,Skill,Bash(git diff *),Bash(git show *),Bash(git log *),Bash(git status *),Bash(git rev-parse *),Bash(git ls-files *)',
            '--disallowedTools', 'Edit,Write,NotebookEdit'],
          stdinContent: prompt,
          cleanupPaths: [],
          parseStdout: parseClaudeChatResponse,
        };
      }
      const args =
        mode === 'analysis'
          ? [
              '-p',
              '--output-format',
              'text',
              '--input-format',
              'text',
              '--no-session-persistence',
              '--tools',
              '',
              '--permission-prompts',
              'none',
            ]
          : [
              '-p',
              '--output-format',
              mode === 'chat' ? 'json' : 'text',
              '--no-session-persistence',
              '--tools',
              mode === 'chat' ? 'Read,Grep,Glob' : '',
              ...(mode === 'chat' ? ['--allowedTools', 'Read,Grep,Glob', '--permission-mode', 'dontAsk'] : []),
              '--permission-prompts',
              'none',
            ];

      if (mode === 'analysis' && params.phase === 'native-adaptation') {
        args[args.indexOf('--output-format') + 1] = 'json';
        args.push('--json-schema', JSON.stringify(NATIVE_ADAPTATION_SCHEMA));
      }

      return {
        provider: 'claude',
        bin,
        args,
        stdinContent: prompt,
        cleanupPaths: [],
        ...(mode === 'chat' ? { parseStdout: parseClaudeChatResponse } : {}),
        ...(params.phase === 'native-adaptation' ? { parseStdout: parseClaudeStructuredResponse } : {}),
      };
    }

    case 'codex': {
      const resolved = await resolver(['codex']);
      const bin = resolved?.binary ?? 'codex';
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'changestack-codex-'));
      const outputFile = path.join(tmpDir, 'last-message.txt');
      const cleanupPaths = [tmpDir];

      const args = [
        'exec',
        '--ephemeral',
        '--sandbox',
        'read-only',
        '--color',
        'never',
        '-C',
        cwd,
      ];
      if (mode === 'chat' || params.phase === 'remediation') args.push('--skip-git-repo-check');

      if (mode === 'analysis') {
        const schemaFile = path.join(tmpDir, 'schema.json');
        fs.writeFileSync(schemaFile, JSON.stringify(getAnalysisSchema(params.phase), null, 2), 'utf-8');
        args.push('--output-schema', schemaFile);
      }

      args.push('-o', outputFile, '-');

      return {
        provider: 'codex',
        bin,
        args,
        stdinContent: prompt,
        outputFile,
        cleanupPaths,
      };
    }

    case 'antigravity': {
      const resolved = await resolver(['agy', 'antigravity']);
      const bin = resolved?.binary ?? 'agy';
      const timeoutSec = Math.max(1, Math.ceil(effectiveTimeoutMs / 1000));
      const cleanupPaths: string[] = [];

      const args = [
        '-p',
        '--output-format',
        'text',
        '--disable-slash-commands',
        '--sandbox',
      ];

      if (mode === 'analysis') {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'changestack-agy-'));
        const schemaFile = path.join(tmpDir, 'schema.json');
        fs.writeFileSync(schemaFile, JSON.stringify(getAnalysisSchema(params.phase), null, 2), 'utf-8');
        cleanupPaths.push(tmpDir);
        args.push('--json-schema', schemaFile);
      }

      args.push('--print-timeout', `${timeoutSec}s`);

      return {
        provider: 'antigravity',
        bin,
        args,
        stdinContent: prompt,
        cleanupPaths,
      };
    }

    case 'custom': {
      return buildCustomCliPlan(customCliCommand, prompt);
    }
  }
}

/** Claude's result envelope reports real permission denials separately from model prose. */
export function parseClaudeChatResponse(raw: string): string {
  let result: Record<string, unknown>;
  try { result = JSON.parse(raw); } catch { return raw; }
  if (!result || result.type !== 'result') return raw;
  if (Array.isArray(result.permission_denials) && result.permission_denials.length) {
    const tools = result.permission_denials.map((item: { tool_name?: string }) => item.tool_name ?? 'leitura').join(', ');
    throw new CliError('CLI_PERMISSION_ERROR', 403, 'A CLI recusou ferramentas de leitura necessárias para esta consulta.', {
      details: `Ferramentas recusadas: ${tools}`,
      hint: 'Confira as permissões de leitura do Claude e consulte novamente. A consulta usa um snapshot temporário da revisão.',
    });
  }
  if (result.is_error === true) throw new CliError('CLI_EXECUTION_ERROR', 502, 'O Claude não concluiu a consulta.', { details: typeof result.result === 'string' ? result.result.slice(0, 2000) : undefined });
  return typeof result.result === 'string' ? result.result : raw;
}

export function parseClaudeStructuredResponse(raw: string): string {
  // Reuse execution/permission checks, but structured results live outside `result`.
  const text = parseClaudeChatResponse(raw);
  let envelope: Record<string, unknown>;
  try { envelope = JSON.parse(raw); } catch { return text; }
  if (envelope?.type === 'result' && envelope.structured_output && typeof envelope.structured_output === 'object') {
    return JSON.stringify(envelope.structured_output);
  }
  return text;
}
