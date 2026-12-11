import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('../src/utils/exportReview.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
});
const { generateReviewMarkdown } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`
);

test('export identifies the actual review engine and defaults legacy reviews to platform', () => {
  const analysis = { repoName: 'demo', branchSummary: 'main...feature', providerUsed: 'claude', generatedAt: '2026-12-11',
    stats: { filesChanged: 1, additions: 1, deletions: 0 }, plainLanguageSummary: 'Resumo', findings: [], checks: [] };
  assert.match(generateReviewMarkdown(analysis), /Motor de revisão:\*\* Review da plataforma/);
  assert.match(generateReviewMarkdown({ ...analysis, reviewEngine: 'claude-code' }), /Motor de revisão:\*\* Claude Code \(\/code-review\)/);
});

test('generateReviewMarkdown inclui veredito, objetivo, quality gates, achados ativos (sem dismissed) e notas', () => {
  const analysis = {
    id: '0123456789abcdef',
    generatedAt: '2026-12-11T12:00:00.000Z',
    providerUsed: 'claude',
    fromCache: false,
    isWorkingTree: true,
    repoName: 'changestack-demo',
    branchSummary: 'main...feature/auth',
    plainLanguageSummary: 'Implementa fluxo PKCE com ajustes na camada de sessão.',
    intentAssessment: {
      inferredFromCommits: false,
      overallAlignment: 'partial',
      summary: 'Atende PKCE, mas faltam testes de expiração.',
      requirements: [
        {
          requirement: 'Validar code_verifier no callback',
          status: 'met',
          evidence: 'Validado em src/auth.ts',
          relatedFiles: ['src/auth.ts'],
        },
        {
          requirement: 'Adicionar testes unitários de timeout',
          status: 'missing',
          evidence: 'Nenhum teste encontrado',
          relatedFiles: [],
        },
      ],
      outOfScopeChanges: [
        {
          filePath: 'README.md',
          reason: 'Alteração cosmética fora do escopo do ticket.',
        },
      ],
    },
    verdict: {
      decision: 'request_changes',
      riskLevel: 'high',
      reasons: ['1 achado crítico ativo'],
      pillars: {
        regression: { status: 'pass', findingsCount: 0, summary: 'Sem regressões.' },
        security: { status: 'fail', findingsCount: 1, summary: '1 achado crítico.' },
        performance: { status: 'pass', findingsCount: 0, summary: 'Ok.' },
        objective: { status: 'warn', findingsCount: 0, summary: 'Requisito ausente.' },
        testing: { status: 'warn', findingsCount: 0, summary: 'Testes ausentes.' },
      },
    },
    checks: [
      {
        id: 'chk-typecheck',
        kind: 'typecheck',
        name: 'TypeScript',
        command: 'npx tsc --noEmit',
        status: 'passed',
        durationMs: 1250,
        summary: '0 erros no escopo.',
        findings: [],
        preExistingErrorsCount: 2,
      },
    ],
    commits: [],
    stats: {
      filesChanged: 2,
      additions: 24,
      deletions: 4,
      criticalFindings: 1,
      totalFindings: 2,
      indirectlyImpactedComponents: 1,
    },
    layers: [],
    files: [],
    contextUnits: [],
    findings: [
      {
        id: 'F1',
        filePath: 'src/auth.ts',
        lineNumber: 42,
        lineSide: 'new',
        severity: 'critical',
        category: 'security',
        source: 'tool',
        toolName: 'semgrep',
        ruleId: 'js.jwt.none-alg',
        title: 'Algoritmo JWT não restrito',
        explanation: 'Permite assinatura alg=none.',
        suggestion: 'Fixar algorithms: ["HS256"].',
        suggestedCode: 'jwt.verify(token, secret, { algorithms: ["HS256"] });',
      },
      {
        id: 'F2',
        filePath: 'src/util.ts',
        lineNumber: 10,
        lineSide: 'new',
        severity: 'low',
        category: 'maintainability',
        source: 'ai',
        confidence: 'low',
        title: 'Achado descartado pelo revisor',
        explanation: 'Falso positivo.',
        suggestion: 'Ignorar.',
      },
    ],
    blastRadius: { nodes: [], edges: [] },
  };

  const session = {
    analysisId: '0123456789abcdef',
    reviewedFiles: { 'src/auth.ts': true },
    findingStates: {
      F1: { status: 'accepted' },
      F2: { status: 'dismissed', reason: 'Falso positivo' },
    },
    notes: [
      {
        id: 'n1',
        filePath: 'src/auth.ts',
        lineNumber: 45,
        lineSide: 'new',
        content: 'Confirmar rotação da chave em produção.',
        createdAt: '2026-12-11T12:05:00.000Z',
      },
    ],
    updatedAt: '2026-12-11T12:05:00.000Z',
  };

  const effectiveVerdict = {
    ...analysis.verdict,
    decision: 'approve_with_comments',
    riskLevel: 'medium',
    reasons: ['Veredito efetivo após triagem'],
  };

  const md = generateReviewMarkdown(analysis, session, effectiveVerdict);

  // Metadados & Veredito efetivo
  assert.ok(md.includes('# Code Review — changestack-demo'));
  assert.ok(md.includes('Aprovar com comentários'));
  assert.ok(md.includes('Médio'));

  // Objetivo & Scope creep
  assert.ok(md.includes('## Objetivo & Requisitos'));
  assert.ok(md.includes('- [x] **met**: Validar code_verifier no callback'));
  assert.ok(md.includes('- [ ] **missing**: Adicionar testes unitários de timeout'));
  assert.ok(md.includes('README.md'));

  // Quality Gates
  assert.ok(md.includes('## Quality Gates Locais'));
  assert.ok(md.includes('| TypeScript | Aprovado | 1.25s | 2 | 0 erros no escopo. |'));

  // Achados: F1 incluído, F2 (dismissed) excluído
  assert.ok(md.includes('F1 — [CRÍTICO] Algoritmo JWT não restrito'));
  assert.ok(md.includes('`src/auth.ts:42`'));
  assert.ok(md.includes('Ferramenta (semgrep · js.jwt.none-alg)'));
  assert.ok(md.includes('jwt.verify(token, secret, { algorithms: ["HS256"] });'));
  assert.ok(!md.includes('F2 —'));
  assert.ok(!md.includes('Achado descartado pelo revisor'));

  // Notas do Revisor
  assert.ok(md.includes('## Notas do Revisor'));
  assert.ok(md.includes('`src/auth.ts:45` (nova): Confirmar rotação da chave em produção.'));
});
