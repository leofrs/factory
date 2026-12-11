import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  PROMPT_VERSION,
  buildJsonRepairPrompt,
  buildPhase1TriagePrompt,
  buildPhase2BatchReviewPrompt,
  buildPhase3SynthesisPrompt,
} from '../prompts.js';
import type { LoadedRepoRules } from '../../repoRulesService.js';

const sampleRepoRules: LoadedRepoRules = {
  loadedRuleFiles: ['CLAUDE.md'],
  rulesHash: 'abc123',
  baseRevision: 'main',
  truncated: false,
  hasCustomChecks: false,
  rulesText: 'Sempre validar permissões antes de consultar o banco.',
};

describe('cli/prompts', () => {
  it('buildPhase2BatchReviewPrompt inclui as 5 rubricas, regra anti-falso-positivo e blocos de contexto', () => {
    const prompt = buildPhase2BatchReviewPrompt({
      fileLayers: { 'src/auth.ts': 'layer-1' },
      staticBlast: { nodes: [], edges: [], indirectlyImpacted: [] },
      batchUnits: [],
      diff: 'FILE src/auth.ts [layer:layer-1] (modified)\n+[old:- new:1] export function login() {}',
      signatureDiffsBlock: '- login(userId) -> login(userId, role)',
      callerContextBlock: 'src/routes.ts:10 insideLoop=false -> login(id)',
      repoRules: sampleRepoRules,
      testAudit: {
        productionFilesChanged: 1,
        testFilesChanged: 0,
        missingTestsCount: 1,
        degradedTestsCount: 0,
        criticalUntestedFiles: ['src/auth.ts'],
        fileMappings: [
          {
            sourceFile: 'src/auth.ts',
            matchedTestFiles: [],
            testTouchedInDiff: false,
            isCritical: true,
          },
        ],
        degradations: [],
        summary: '1 arquivo sem teste.',
      },
    });

    assert.ok(PROMPT_VERSION.length > 0);
    assert.ok(prompt.includes('1. Regressão & Contratos:'));
    assert.ok(prompt.includes('2. Segurança & Privacidade:'));
    assert.ok(prompt.includes('3. Performance & Recursos:'));
    assert.ok(prompt.includes('4. Resiliência & Erros:'));
    assert.ok(prompt.includes('5. Testes & Edge Cases:'));
    assert.ok(
      prompt.includes('Reportar apenas problemas com evidência direta no DIFF ou no CALLER_CONTEXT.')
    );
    assert.ok(prompt.includes('Não gerar nitpicks de formatação ou preferências estilísticas.'));
    assert.ok(prompt.includes('confidence="low"'));
    assert.ok(prompt.includes('TEST_AUDIT:'));
    assert.ok(prompt.includes('src/auth.ts'));
    assert.ok(prompt.includes('<REPO_CONVENTIONS source="baseBranch">'));
    assert.ok(prompt.includes('MUDANCAS_DE_ASSINATURA:'));
    assert.ok(prompt.includes('CALLER_CONTEXT_CONSUMIDORES:'));
    assert.ok(prompt.includes('DIFF REAL:'));
  });

  it('buildPhase1TriagePrompt e buildPhase3SynthesisPrompt preservam isolamento sem DIFF REAL', () => {
    const p1 = buildPhase1TriagePrompt({
      manifest: [{ filePath: 'src/auth.ts', status: 'modified', additions: 3, deletions: 1 }],
      staticBlast: { nodes: [], edges: [], indirectlyImpacted: [] },
      objective: { summary: 'Corrigir auth' },
      repoRules: sampleRepoRules,
    });
    assert.ok(!p1.includes('DIFF REAL:'));
    assert.ok(p1.includes('OBJETIVO_INFORMADO:'));
    assert.ok(p1.includes('<REPO_CONVENTIONS source="baseBranch">'));

    const p3 = buildPhase3SynthesisPrompt({
      staticBlast: { nodes: [], edges: [], indirectlyImpacted: [] },
      phase2Findings: [],
      touchedSymbols: [{ filePath: 'src/auth.ts', status: 'modified', additions: 3, deletions: 1 }],
      objective: { summary: 'Corrigir auth' },
      repoRules: sampleRepoRules,
    });
    assert.ok(!p3.includes('DIFF REAL'));
    assert.ok(p3.includes('OBJETIVO_INFORMADO:'));
    assert.ok(p3.includes('<REPO_CONVENTIONS source="baseBranch">'));
    assert.ok(p3.includes('BLAST_RADIUS:'));
  });

  it('buildJsonRepairPrompt inclui solicitação original, resposta bruta e rótulo opcional de fase', () => {
    const repair = buildJsonRepairPrompt('PROMPT_ORIG', 'RAW_OUT', 'Phase3SynthesisOutput');
    assert.ok(repair.includes('Phase3SynthesisOutput'));
    assert.ok(repair.includes('PROMPT_ORIG'));
    assert.ok(repair.includes('RAW_OUT'));
  });
});
