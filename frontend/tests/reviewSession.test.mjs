import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('../src/utils/reviewSession.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
});
const {
  getFindingTriageStatus,
  filterFindingsByTriage,
  computeReviewProgress,
  computeEffectiveVerdict,
} = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);

function makeFinding(overrides = {}) {
  return {
    id: 'F1',
    filePath: 'src/app.ts',
    lineNumber: 10,
    lineSide: 'new',
    severity: 'medium',
    category: 'bug',
    source: 'ai',
    confidence: 'high',
    title: 'Achado',
    explanation: 'Explicação',
    suggestion: 'Sugestão',
    ...overrides,
  };
}

function makeBaseAnalysis(overrides = {}) {
  return {
    id: '0123456789abcdef',
    generatedAt: '2026-01-01T00:00:00.000Z',
    providerUsed: 'claude',
    fromCache: false,
    repoName: 'demo',
    branchSummary: 'main..HEAD',
    plainLanguageSummary: 'Resumo',
    commits: [],
    checks: [],
    stats: {
      filesChanged: 2,
      additions: 10,
      deletions: 2,
      criticalFindings: 0,
      totalFindings: 0,
      indirectlyImpactedComponents: 0,
    },
    layers: [],
    files: [
      { filePath: 'src/a.ts', status: 'modified', additions: 5, deletions: 1, lines: [] },
      { filePath: 'src/b.ts', status: 'modified', additions: 5, deletions: 1, lines: [] },
    ],
    contextUnits: [],
    findings: [],
    blastRadius: { nodes: [], edges: [] },
    verdict: {
      decision: 'request_changes',
      riskLevel: 'critical',
      reasons: ['1 achado crítico detectado'],
      pillars: {
        regression: { status: 'pass', findingsCount: 0, summary: 'ok' },
        security: { status: 'fail', findingsCount: 1, summary: 'fail' },
        performance: { status: 'pass', findingsCount: 0, summary: 'ok' },
        objective: { status: 'not_evaluated', findingsCount: 0, summary: 'Não avaliado' },
        testing: { status: 'pass', findingsCount: 0, summary: 'ok' },
      },
    },
    ...overrides,
  };
}

test('incomplete native adaptation keeps its warning even after all mapped findings are resolved', () => {
  const analysis = makeBaseAnalysis({ reviewEngine: 'claude-code', reviewIncomplete: true,
    findings: [makeFinding()], verdict: { ...makeBaseAnalysis().verdict,
      pillars: Object.fromEntries(Object.keys(makeBaseAnalysis().verdict.pillars).map(key => [key, { status: 'pass', findingsCount: 0, summary: 'ok' }])) } });
  const verdict = computeEffectiveVerdict(analysis, { F1: { status: 'resolved' } });
  assert.equal(verdict.decision, 'approve_with_comments');
  assert.ok(verdict.reasons.some(reason => reason.includes('incompleta')));
});

test('filterFindingsByTriage filtra corretamente nos 4 modos', () => {
  const findings = [
    makeFinding({ id: 'F1', severity: 'critical', source: 'ai' }),
    makeFinding({ id: 'F2', severity: 'high', source: 'tool', toolName: 'eslint' }),
    makeFinding({ id: 'F3', severity: 'medium', source: 'ai' }),
    makeFinding({ id: 'F4', severity: 'low', source: 'tool', toolName: 'tsc' }),
  ];
  const states = {
    F1: { status: 'dismissed' },
    F2: { status: 'accepted' },
    F3: { status: 'resolved' },
  };

  assert.equal(getFindingTriageStatus('F4', states), 'open');
  assert.deepEqual(
    filterFindingsByTriage(findings, states, 'all').map((f) => f.id),
    ['F1', 'F2', 'F3', 'F4']
  );
  assert.deepEqual(
    filterFindingsByTriage(findings, states, 'critical_high').map((f) => f.id),
    ['F1', 'F2']
  );
  assert.deepEqual(
    filterFindingsByTriage(findings, states, 'tools_only').map((f) => f.id),
    ['F2', 'F4']
  );
  assert.deepEqual(
    filterFindingsByTriage(findings, states, 'hide_dismissed').map((f) => f.id),
    ['F2', 'F3', 'F4']
  );
});

test('computeReviewProgress calcula arquivos revisados, total e percentual', () => {
  const files = [
    { filePath: 'src/a.ts', status: 'modified', additions: 1, deletions: 0, lines: [] },
    { filePath: 'src/b.ts', status: 'modified', additions: 1, deletions: 0, lines: [] },
    { filePath: 'src/c.ts', status: 'modified', additions: 1, deletions: 0, lines: [] },
  ];

  assert.deepEqual(computeReviewProgress([], {}), {
    reviewedCount: 0,
    totalCount: 0,
    percent: 0,
  });
  assert.deepEqual(
    computeReviewProgress(files, { 'src/a.ts': true, 'src/b.ts': false, 'other.ts': true }),
    { reviewedCount: 1, totalCount: 3, percent: 33 }
  );
  assert.deepEqual(
    computeReviewProgress(files, { 'src/a.ts': true, 'src/b.ts': true, 'src/c.ts': true }),
    { reviewedCount: 3, totalCount: 3, percent: 100 }
  );
});

test('computeEffectiveVerdict retorna undefined quando não há verdict e rebaixa request_changes -> approve ao descartar/resolver finding de IA', () => {
  assert.equal(computeEffectiveVerdict(makeBaseAnalysis({ verdict: undefined })), undefined);

  const analysis = makeBaseAnalysis({
    findings: [
      makeFinding({
        id: 'F1',
        severity: 'critical',
        category: 'security',
        source: 'ai',
      }),
    ],
  });

  const before = computeEffectiveVerdict(analysis, {});
  assert.equal(before.decision, 'request_changes');
  assert.equal(before.riskLevel, 'critical');
  assert.equal(before.pillars.security.status, 'fail');
  assert.equal(before.pillars.security.findingsCount, 1);

  const afterDismiss = computeEffectiveVerdict(analysis, { F1: { status: 'dismissed' } });
  assert.equal(afterDismiss.decision, 'approve');
  assert.equal(afterDismiss.riskLevel, 'low');
  assert.equal(afterDismiss.pillars.security.status, 'pass');
  assert.equal(afterDismiss.pillars.security.findingsCount, 0);
  assert.ok(afterDismiss.reasons.some((r) => r.includes('IA descartado/resolvido')));

  const afterResolve = computeEffectiveVerdict(analysis, { F1: { status: 'resolved' } });
  assert.equal(afterResolve.decision, 'approve');
  assert.equal(afterResolve.riskLevel, 'low');
});

test('computeEffectiveVerdict mantém aviso/bloqueio para achados de ferramenta não resolvidos e checks bloqueantes falhando', () => {
  const analysisWithToolFinding = makeBaseAnalysis({
    findings: [
      makeFinding({
        id: 'T1',
        severity: 'high',
        category: 'contract',
        source: 'tool',
        toolName: 'tsc',
      }),
    ],
  });

  // Aberto ou aceito: mantém request_changes
  assert.equal(
    computeEffectiveVerdict(analysisWithToolFinding, { T1: { status: 'open' } }).decision,
    'request_changes'
  );
  assert.equal(
    computeEffectiveVerdict(analysisWithToolFinding, { T1: { status: 'accepted' } }).decision,
    'request_changes'
  );

  // Descartado sem resolver: mantém aviso (approve_with_comments)
  const dismissedTool = computeEffectiveVerdict(analysisWithToolFinding, {
    T1: { status: 'dismissed' },
  });
  assert.equal(dismissedTool.decision, 'approve_with_comments');
  assert.equal(dismissedTool.pillars.regression.status, 'warn');
  assert.ok(dismissedTool.reasons.some((r) => r.includes('ferramenta descartado')));

  // Resolvido: aprova
  const resolvedTool = computeEffectiveVerdict(analysisWithToolFinding, {
    T1: { status: 'resolved' },
  });
  assert.equal(resolvedTool.decision, 'approve');
  assert.equal(resolvedTool.pillars.regression.status, 'pass');

  // Check bloqueante falhando (ex.: migrations/typecheck/secrets/test) mantém request_changes mesmo com todos os achados resolvidos
  const analysisWithFailingCheck = makeBaseAnalysis({
    findings: [
      makeFinding({ id: 'F1', severity: 'critical', category: 'security', source: 'ai' }),
      makeFinding({ id: 'T1', severity: 'high', category: 'regression', source: 'tool' }),
    ],
    checks: [
      {
        id: 'chk-mig',
        kind: 'migrations',
        name: 'migrations',
        command: 'prisma migrate',
        status: 'failed',
        durationMs: 120,
        summary: 'Falha de migração',
        findings: [],
      },
    ],
  });

  const withResolvedFindings = computeEffectiveVerdict(analysisWithFailingCheck, {
    F1: { status: 'resolved' },
    T1: { status: 'resolved' },
  });
  assert.equal(withResolvedFindings.decision, 'request_changes');
  assert.ok(withResolvedFindings.reasons.some((r) => r.includes('migrations')));
});
