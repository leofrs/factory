import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeDiffWithLocalCli } from '../index.js';
import { CliError } from '../types.js';

const baseParams = {
  provider: 'claude' as const,
  repoPath: '/tmp/repo',
  rawDiff: 'diff --git a/src/a.ts b/src/a.ts\n+export const x = 1;',
  files: [
    {
      filePath: 'src/a.ts',
      status: 'modified' as const,
      additions: 1,
      deletions: 0,
      lines: [{ type: 'add' as const, content: 'export const x = 1;', newLineNumber: 1 }],
    },
  ],
  staticBlast: {
    nodes: [],
    edges: [],
    indirectlyImpacted: [],
  },
};

describe('cli/index - analyzeDiffWithLocalCli retry de reparo JSON', () => {
  it('executa 1 retry de reparo quando a primeira resposta não é JSON válido e conclui com sucesso', async () => {
    let calls = 0;
    let secondCallTimeout: number | undefined;

    const result = await analyzeDiffWithLocalCli({
      ...baseParams,
      _runCli: async (_provider, _prompt, _cwd, _custom, options) => {
        calls++;
        if (calls === 1) {
          return 'Aqui está minha análise em texto livre sem JSON.';
        }
        if (calls === 2) secondCallTimeout = options?.timeoutMs;
        return JSON.stringify({
          plainLanguageSummary: 'JSON reparado com sucesso.',
          layers: [
            {
              id: 'layer-1',
              order: 1,
              title: 'Core',
              description: 'Exporta constante',
              dependsOn: [],
              files: ['src/a.ts'],
              criticalCount: 0,
              totalFindings: 0,
            },
          ],
          contextUnits: [],
          findings: [],
        });
      },
    });

    assert.equal(calls, 3);
    assert.equal(secondCallTimeout, 45_000);
    assert.equal(result.plainLanguageSummary, 'JSON reparado com sucesso.');
    assert.equal(result.layers.length, 1);
  });

  it('lança CLI_INVALID_JSON após falhar também no retry (máximo 1 retry)', async () => {
    let calls = 0;

    await assert.rejects(
      () =>
        analyzeDiffWithLocalCli({
          ...baseParams,
          _runCli: async () => {
            calls++;
            return 'Ainda não é JSON válido.';
          },
        }),
      (err: unknown) => err instanceof CliError && err.code === 'CLI_INVALID_JSON'
    );

    assert.equal(calls, 2);
  });

  it('não faz retry quando o erro não é CLI_INVALID_JSON', async () => {
    let calls = 0;

    await assert.rejects(
      () =>
        analyzeDiffWithLocalCli({
          ...baseParams,
          _runCli: async () => {
            calls++;
            throw new CliError('CLI_AUTH_ERROR', 401, 'Não autenticado');
          },
        }),
      (err: unknown) => err instanceof CliError && err.code === 'CLI_AUTH_ERROR'
    );

    assert.equal(calls, 1);
  });
});
