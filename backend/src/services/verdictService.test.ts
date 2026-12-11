import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeReviewVerdict } from './verdictService.js';
import type { CodeFinding, IntentAssessment } from '../types/review.js';

function makeFinding(overrides: Partial<CodeFinding> = {}): CodeFinding {
  return {
    id: 'F1',
    filePath: 'src/app.ts',
    lineNumber: 10,
    lineSide: 'new',
    severity: 'low',
    category: 'bug',
    source: 'ai',
    confidence: 'medium',
    title: 'Achado de teste',
    explanation: 'Explicação',
    suggestion: 'Sugestão',
    ...overrides,
  };
}

function makeIntent(overrides: Partial<IntentAssessment> = {}): IntentAssessment {
  return {
    inferredFromCommits: false,
    overallAlignment: 'aligned',
    summary: 'Alinhado',
    requirements: [],
    outOfScopeChanges: [],
    ...overrides,
  };
}

describe('verdictService - computeReviewVerdict', () => {
  it('retorna approve com riskLevel low quando não há achados relevantes nem falhas', () => {
    const verdict = computeReviewVerdict({
      findings: [makeFinding({ severity: 'low', category: 'maintainability' })],
      checks: [
        { kind: 'typecheck', status: 'passed' },
        { kind: 'test', status: 'passed' },
      ],
      intentAssessment: makeIntent({ overallAlignment: 'aligned' }),
    });

    assert.equal(verdict.decision, 'approve');
    assert.equal(verdict.riskLevel, 'low');
    assert.deepEqual(verdict.reasons, ['Nenhum achado bloqueante ou alerta relevante identificado.']);
    assert.equal(verdict.pillars.regression.status, 'pass');
    assert.equal(verdict.pillars.security.status, 'pass');
    assert.equal(verdict.pillars.performance.status, 'pass');
    assert.equal(verdict.pillars.objective.status, 'pass');
    assert.equal(verdict.pillars.testing.status, 'pass');
  });

  it('retorna request_changes e riskLevel critical quando há achado critical', () => {
    const verdict = computeReviewVerdict({
      findings: [makeFinding({ severity: 'critical', category: 'security' })],
    });

    assert.equal(verdict.decision, 'request_changes');
    assert.equal(verdict.riskLevel, 'critical');
    assert.equal(verdict.pillars.security.status, 'fail');
    assert.equal(verdict.pillars.security.findingsCount, 1);
    assert.ok(verdict.reasons.some((r) => r.includes('crítico')));
  });

  it('retorna request_changes quando há 1 achado high com source=tool', () => {
    const verdict = computeReviewVerdict({
      findings: [
        makeFinding({
          severity: 'high',
          category: 'contract',
          source: 'tool',
          confidence: 'high',
          toolName: 'tsc',
          ruleId: 'TS2345',
        }),
      ],
    });

    assert.equal(verdict.decision, 'request_changes');
    assert.equal(verdict.riskLevel, 'high');
    assert.equal(verdict.pillars.regression.status, 'fail');
    assert.ok(verdict.reasons.some((r) => r.includes('ferramenta')));
  });

  it('retorna request_changes com >=2 findings high de confiança !== low, e approve_with_comments quando ambos são low', () => {
    const nonLowVerdict = computeReviewVerdict({
      findings: [
        makeFinding({ id: 'F1', severity: 'high', confidence: 'high', category: 'performance' }),
        makeFinding({ id: 'F2', severity: 'high', confidence: 'medium', category: 'performance' }),
      ],
    });
    assert.equal(nonLowVerdict.decision, 'request_changes');
    assert.equal(nonLowVerdict.riskLevel, 'high');
    assert.equal(nonLowVerdict.pillars.performance.status, 'fail');

    const lowConfidenceVerdict = computeReviewVerdict({
      findings: [
        makeFinding({ id: 'F1', severity: 'high', confidence: 'low', category: 'performance' }),
        makeFinding({ id: 'F2', severity: 'high', confidence: 'low', category: 'performance' }),
      ],
    });
    assert.equal(lowConfidenceVerdict.decision, 'approve_with_comments');
    assert.equal(lowConfidenceVerdict.riskLevel, 'high');
    assert.equal(lowConfidenceVerdict.pillars.performance.status, 'warn');
  });

  it('retorna request_changes quando check bloqueante (typecheck/tests/secrets) falha', () => {
    const typecheckVerdict = computeReviewVerdict({
      findings: [],
      checks: [{ kind: 'typecheck', status: 'failed', name: 'tsc' }],
    });
    assert.equal(typecheckVerdict.decision, 'request_changes');
    assert.equal(typecheckVerdict.riskLevel, 'high');
    assert.equal(typecheckVerdict.pillars.regression.status, 'fail');
    assert.ok(typecheckVerdict.reasons.some((r) => r.includes('typecheck') || r.includes('tsc')));

    const testsVerdict = computeReviewVerdict({
      findings: [],
      checks: [{ kind: 'tests', status: 'failed', name: 'vitest' }],
    });
    assert.equal(testsVerdict.decision, 'request_changes');
    assert.equal(testsVerdict.pillars.testing.status, 'fail');

    const secretsVerdict = computeReviewVerdict({
      findings: [],
      checks: [{ kind: 'secrets', status: 'failed', name: 'secret-scanner' }],
    });
    assert.equal(secretsVerdict.decision, 'request_changes');
    assert.equal(secretsVerdict.riskLevel, 'critical');
    assert.equal(secretsVerdict.pillars.security.status, 'fail');
  });

  it('retorna approve_with_comments quando apenas check não bloqueante falha', () => {
    const verdict = computeReviewVerdict({
      findings: [],
      checks: [{ kind: 'lint', status: 'failed', name: 'eslint' }],
    });

    assert.equal(verdict.decision, 'approve_with_comments');
    assert.equal(verdict.riskLevel, 'medium');
    assert.ok(verdict.reasons.some((r) => r.includes('não bloqueante')));
  });

  it('avalia corretamente intentAssessment misaligned, partial, unknown e aligned com outOfScopeChanges', () => {
    const misaligned = computeReviewVerdict({
      findings: [],
      intentAssessment: makeIntent({
        overallAlignment: 'misaligned',
        requirements: [
          { requirement: 'R1', status: 'missing', evidence: 'Ausente', relatedFiles: [] },
        ],
      }),
    });
    assert.equal(misaligned.decision, 'request_changes');
    assert.equal(misaligned.pillars.objective.status, 'fail');
    assert.equal(misaligned.pillars.objective.findingsCount, 1);

    const partial = computeReviewVerdict({
      findings: [],
      intentAssessment: makeIntent({
        overallAlignment: 'partial',
        requirements: [
          { requirement: 'R1', status: 'partial', evidence: 'Incompleto', relatedFiles: [] },
        ],
        outOfScopeChanges: [{ filePath: 'extra.ts', reason: 'Não solicitado' }],
      }),
    });
    assert.equal(partial.decision, 'approve_with_comments');
    assert.equal(partial.riskLevel, 'medium');
    assert.equal(partial.pillars.objective.status, 'warn');
    assert.equal(partial.pillars.objective.findingsCount, 2);

    const unknown = computeReviewVerdict({
      findings: [],
      intentAssessment: makeIntent({
        overallAlignment: 'unknown',
        requirements: [
          { requirement: 'R1', status: 'missing', evidence: 'Ignorado', relatedFiles: [] },
        ],
      }),
    });
    assert.equal(unknown.decision, 'approve');
    assert.equal(unknown.pillars.objective.status, 'not_evaluated');
    assert.equal(unknown.pillars.objective.findingsCount, 0);
  });

  it('avalia corretamente achado medium e testAudit com testes ausentes ou degradados', () => {
    const mediumVerdict = computeReviewVerdict({
      findings: [makeFinding({ severity: 'medium', category: 'regression' })],
    });
    assert.equal(mediumVerdict.decision, 'approve_with_comments');
    assert.equal(mediumVerdict.riskLevel, 'medium');
    assert.equal(mediumVerdict.pillars.regression.status, 'warn');

    const missingTestsVerdict = computeReviewVerdict({
      findings: [],
      testAudit: { missingTestsCount: 2, criticalUntestedFiles: ['src/auth.ts'] },
    });
    assert.equal(missingTestsVerdict.decision, 'approve_with_comments');
    assert.equal(missingTestsVerdict.pillars.testing.status, 'warn');

    const degradedTestsVerdict = computeReviewVerdict({
      findings: [],
      testAudit: { degradedTestsCount: 1 },
    });
    assert.equal(degradedTestsVerdict.decision, 'approve_with_comments');
    assert.equal(degradedTestsVerdict.pillars.testing.status, 'fail');
  });

  it('marca pilares objective e testing como not_evaluated quando não há dados aplicáveis', () => {
    const verdict = computeReviewVerdict({
      findings: [],
      checks: [{ kind: 'test', status: 'skipped' }],
    });

    assert.equal(verdict.pillars.objective.status, 'not_evaluated');
    assert.equal(verdict.pillars.testing.status, 'not_evaluated');
  });
});
