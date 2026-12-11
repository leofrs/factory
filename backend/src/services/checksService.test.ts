import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CodeFinding, FileDiff, QualityCheckResult } from '../types/review.js';
import type { StaticBlast } from './blastRadius.js';
import { computeDiffHash } from './cacheService.js';
import { computeReviewVerdict } from './verdictService.js';
import {
  DEFAULT_STATIC_CHECK_KINDS,
  computeChecksFingerprint,
  mergeToolAndAiFindings,
  normalizeChecksConfig,
  parseEslintJsonOutput,
  parseMypyOutput,
  parseRuffJsonOutput,
  parseTestFailureSummary,
  parseTscOutput,
  runLocalQualityChecks,
} from './checksService.js';

describe('checksService - config e fingerprint', () => {
  it('exclui "test" por padrão e gera fingerprint determinístico', () => {
    const def = normalizeChecksConfig(undefined);
    assert.equal(def.enabled, true);
    assert.deepEqual(def.kinds, [...DEFAULT_STATIC_CHECK_KINDS]);
    assert.equal(def.kinds.includes('test'), false);

    const fpA = computeChecksFingerprint({ enabled: true, kinds: ['lint', 'typecheck'] });
    const fpB = computeChecksFingerprint({ enabled: true, kinds: ['typecheck', 'lint'] });
    const fpWithTest = computeChecksFingerprint({ enabled: true, kinds: ['typecheck', 'lint', 'test'] });
    const fpDisabled = computeChecksFingerprint({ enabled: false });

    assert.equal(fpA, fpB);
    assert.notEqual(fpA, fpWithTest);
    assert.equal(fpDisabled, 'disabled');

    const hashA = computeDiffHash('/repo', 'diff', 'claude', undefined, { checksFingerprint: fpA });
    const hashTest = computeDiffHash('/repo', 'diff', 'claude', undefined, { checksFingerprint: fpWithTest });
    assert.notEqual(hashA, hashTest);
  });
});

describe('checksService - parsers estruturados', () => {
  it('parseTscOutput separa erros no escopo (diff/blast) de erros pré-existentes', () => {
    const output = [
      'src/auth.ts(14,7): error TS2345: Argument of type "number" is not assignable to parameter of type "string".',
      'src/legacy.ts(99,1): error TS2304: Cannot find name "oldHelper".',
    ].join('\n');

    const scope = new Set(['backend/src/auth.ts']);
    const parsed = parseTscOutput(output, 'backend', scope);

    assert.equal(parsed.preExistingErrorsCount, 1);
    assert.equal(parsed.findings.length, 1);
    const f = parsed.findings[0];
    assert.equal(f.filePath, 'backend/src/auth.ts');
    assert.equal(f.lineNumber, 14);
    assert.equal(f.lineSide, 'new');
    assert.equal(f.source, 'tool');
    assert.equal(f.confidence, 'high');
    assert.equal(f.severity, 'high');
    assert.equal(f.category, 'regression');
    assert.equal(f.toolName, 'tsc');
    assert.equal(f.ruleId, 'TS2345');
  });

  it('parseEslintJsonOutput mapeia severidades e separa preExistingErrorsCount', () => {
    const workDir = '/tmp/repo-wt';
    const json = JSON.stringify([
      {
        filePath: '/tmp/repo-wt/src/evalHelper.ts',
        messages: [
          {
            ruleId: 'no-eval',
            severity: 2,
            message: 'eval can be harmful.',
            line: 8,
            column: 3,
          },
          {
            ruleId: 'prefer-const',
            severity: 1,
            message: "'x' is never reassigned.",
            line: 12,
            column: 7,
          },
        ],
      },
      {
        filePath: '/tmp/repo-wt/src/untouched.ts',
        messages: [
          {
            ruleId: 'no-unused-vars',
            severity: 2,
            message: "'y' is defined but never used.",
            line: 2,
            column: 7,
          },
        ],
      },
    ]);

    const parsed = parseEslintJsonOutput(json, workDir, new Set(['src/evalHelper.ts']));
    assert.equal(parsed.preExistingErrorsCount, 1);
    assert.equal(parsed.findings.length, 2);
    assert.equal(parsed.findings[0].severity, 'high');
    assert.equal(parsed.findings[0].category, 'security');
    assert.equal(parsed.findings[0].toolName, 'eslint');
    assert.equal(parsed.findings[0].ruleId, 'no-eval');
    assert.equal(parsed.findings[1].severity, 'low');
    assert.equal(parsed.findings[1].category, 'maintainability');
  });

  it('parseRuffJsonOutput e parseMypyOutput classificam arquivos no escopo e ignoram pré-existentes', () => {
    const workDir = '/workspace/app';
    const ruffJson = JSON.stringify([
      {
        code: 'S602',
        message: 'subprocess call with shell=True identified',
        filename: '/workspace/app/api/runner.py',
        location: { row: 21, column: 5 },
      },
      {
        code: 'F401',
        message: '`os` imported but unused',
        filename: '/workspace/app/other.py',
        location: { row: 1, column: 1 },
      },
    ]);

    const scope = new Set(['api/runner.py']);
    const ruffParsed = parseRuffJsonOutput(ruffJson, workDir, scope);
    assert.equal(ruffParsed.preExistingErrorsCount, 1);
    assert.equal(ruffParsed.findings.length, 1);
    assert.equal(ruffParsed.findings[0].toolName, 'ruff');
    assert.equal(ruffParsed.findings[0].ruleId, 'S602');
    assert.equal(ruffParsed.findings[0].severity, 'high');
    assert.equal(ruffParsed.findings[0].category, 'security');

    const mypyOut = [
      'api/runner.py:42:10: error: Incompatible return value type (got "str", expected "int")  [return-value]',
      'legacy/old.py:10: error: Name "foo" is not defined  [name-defined]',
    ].join('\n');

    const mypyParsed = parseMypyOutput(mypyOut, scope);
    assert.equal(mypyParsed.preExistingErrorsCount, 1);
    assert.equal(mypyParsed.findings.length, 1);
    assert.equal(mypyParsed.findings[0].toolName, 'mypy');
    assert.equal(mypyParsed.findings[0].ruleId, 'return-value');
    assert.equal(mypyParsed.findings[0].lineNumber, 42);
  });

  it('parseTestFailureSummary extrai resumo e achados de falha no escopo', () => {
    const report = JSON.stringify({
      numTotalTests: 5,
      numPassedTests: 4,
      numFailedTests: 1,
      numPendingTests: 0,
      testResults: [
        {
          name: '/tmp/wt/src/calc.test.ts',
          status: 'failed',
          assertionResults: [
            {
              fullName: 'calc > soma positivos',
              status: 'failed',
              failureMessages: ['AssertionError: expected 3 to be 4'],
              location: { line: 18, column: 5 },
            },
          ],
        },
      ],
    });

    const parsed = parseTestFailureSummary(
      'vitest',
      report,
      '',
      1,
      new Set(['src/calc.test.ts'])
    );
    assert.equal(parsed.summary, '4 passed, 1 failed');
    assert.equal(parsed.findings.length, 1);
    assert.equal(parsed.findings[0].filePath, 'src/calc.test.ts');
    assert.equal(parsed.findings[0].lineNumber, 18);
    assert.equal(parsed.findings[0].category, 'testing');
    assert.equal(parsed.findings[0].source, 'tool');
  });
});

describe('checksService - mergeToolAndAiFindings', () => {
  it('sempre prioriza ferramenta na mesma coordenada/categoria, enriquece detalhes da IA e reindexa F1..Fn', () => {
    const toolFindings: CodeFinding[] = [
      {
        id: 'tsc-1',
        filePath: 'src/user.ts',
        lineNumber: 25,
        lineSide: 'new',
        severity: 'high',
        category: 'regression',
        source: 'tool',
        confidence: 'high',
        toolName: 'tsc',
        ruleId: 'TS2345',
        title: 'TS2345: Type mismatch',
        explanation: 'Argument of type number is not assignable to string.',
        suggestion: 'Converta para string.',
      },
      {
        id: 'sec-1',
        filePath: 'src/config.ts',
        lineNumber: 9,
        lineSide: 'new',
        severity: 'critical',
        category: 'security',
        source: 'tool',
        confidence: 'high',
        toolName: 'secret-scanner',
        ruleId: 'AWS_KEY',
        title: 'Chave AWS exposta',
        explanation: 'Detectada chave AKIA****1234.',
        suggestion: 'Mova para variável de ambiente.',
      },
    ];

    const aiFindings: CodeFinding[] = [
      {
        id: 'F1',
        filePath: 'src/user.ts',
        lineNumber: 25,
        lineSide: 'new',
        severity: 'medium',
        category: 'regression',
        source: 'ai',
        confidence: 'low',
        title: 'Possível erro de tipo no userId',
        explanation: 'O chamador espera string UUID.',
        suggestion: 'Use String(id).',
        suggestedCode: 'parseUser(String(id))',
        exploitPathNodeIds: ['node-entry', 'node-core'],
      },
      {
        id: 'F2',
        filePath: 'src/config.ts',
        lineNumber: 9,
        lineSide: 'new',
        severity: 'medium',
        category: 'privacy',
        source: 'ai',
        confidence: 'medium',
        title: 'Credencial sensível no código',
        explanation: 'Credenciais não devem ser commitadas.',
        suggestion: 'Use process.env.AWS_KEY.',
      },
      {
        id: 'F3',
        filePath: 'src/routes.ts',
        lineNumber: 40,
        lineSide: 'new',
        severity: 'medium',
        category: 'performance',
        source: 'ai',
        confidence: 'high',
        title: 'Query dentro de loop',
        explanation: 'Possível N+1.',
        suggestion: 'Faça batching da consulta.',
      },
    ];

    const merged = mergeToolAndAiFindings(toolFindings, aiFindings);

    assert.equal(merged.length, 3);
    assert.deepEqual(
      merged.map((f) => f.id),
      ['F1', 'F2', 'F3']
    );

    // F1 mantém metadados da ferramenta tsc e incorpora sugestão/código da IA
    assert.equal(merged[0].source, 'tool');
    assert.equal(merged[0].toolName, 'tsc');
    assert.equal(merged[0].ruleId, 'TS2345');
    assert.equal(merged[0].severity, 'high');
    assert.equal(merged[0].confidence, 'high');
    assert.equal(merged[0].suggestedCode, 'parseUser(String(id))');
    assert.deepEqual(merged[0].exploitPathNodeIds, ['node-entry', 'node-core']);
    assert.ok(merged[0].explanation.includes('O chamador espera string UUID.'));

    // F2 mantém secret-scanner sobre AI privacy na mesma linha
    assert.equal(merged[1].source, 'tool');
    assert.equal(merged[1].toolName, 'secret-scanner');
    assert.equal(merged[1].severity, 'critical');
    assert.equal(merged[1].category, 'security');

    // F3 preserva achado único da IA
    assert.equal(merged[2].source, 'ai');
    assert.equal(merged[2].filePath, 'src/routes.ts');
  });
});

describe('checksService - runLocalQualityChecks', () => {
  it('executa tsc real em diretório temporário, marca lint sem config como skipped e emite onUpdate', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'changestack-checks-tsc-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'package.json'),
        JSON.stringify({ name: 'checks-temp', private: true })
      );
      fs.writeFileSync(
        path.join(tmpDir, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: {
            target: 'ES2022',
            module: 'NodeNext',
            moduleResolution: 'NodeNext',
            strict: true,
            noEmit: true,
          },
          include: ['src/**/*.ts'],
        })
      );
      fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpDir, 'src', 'broken.ts'),
        'export const count: number = "not-a-number";\n'
      );

      // Linka o tsc já instalado no backend/node_modules/.bin
      const localTscBin = path.resolve(process.cwd(), 'node_modules', '.bin', 'tsc');
      const tmpBinDir = path.join(tmpDir, 'node_modules', '.bin');
      fs.mkdirSync(tmpBinDir, { recursive: true });
      fs.symlinkSync(localTscBin, path.join(tmpBinDir, 'tsc'));

      const files: FileDiff[] = [
        {
          filePath: 'src/broken.ts',
          status: 'modified',
          additions: 1,
          deletions: 0,
          lines: [{ type: 'add', content: 'export const count: number = "not-a-number";', newLineNumber: 1 }],
        },
      ];
      const staticBlast: StaticBlast = {
        nodes: [],
        edges: [],
        indirectlyImpacted: [],
      };

      const snapshots: number[] = [];
      const checks = await runLocalQualityChecks({
        repoPath: tmpDir,
        targetBranch: 'HEAD',
        newRevision: null,
        files,
        staticBlast,
        checksConfig: { enabled: true, kinds: ['typecheck', 'lint'] },
        onUpdate: (snap) => snapshots.push(snap.length),
      });

      assert.ok(snapshots.length >= 2);
      const tscCheck = checks.find((c) => c.kind === 'typecheck');
      const lintCheck = checks.find((c) => c.kind === 'lint');

      assert.ok(tscCheck);
      assert.equal(tscCheck.status, 'failed');
      assert.equal(tscCheck.findings.length, 1);
      assert.equal(tscCheck.findings[0].filePath, 'src/broken.ts');
      assert.equal(tscCheck.findings[0].toolName, 'tsc');
      assert.equal(tscCheck.findings[0].ruleId, 'TS2322');

      assert.ok(lintCheck);
      assert.equal(lintCheck.status, 'skipped');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('propaga AbortError quando signal já está abortado', async () => {
    const controller = new AbortController();
    controller.abort();

    await assert.rejects(
      () =>
        runLocalQualityChecks({
          repoPath: process.cwd(),
          targetBranch: 'HEAD',
          newRevision: null,
          files: [],
          staticBlast: { nodes: [], edges: [], indirectlyImpacted: [] },
          checksConfig: { enabled: true, kinds: ['typecheck'] },
          signal: controller.signal,
        }),
      (err: unknown) => err instanceof Error && err.name === 'AbortError'
    );
  });

  it('orquestra secrets, dep_audit e sast em runLocalQualityChecks e integra com merge + computeReviewVerdict', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'changestack-checks-sec-'));
    try {
      const oldPkg = JSON.stringify({ name: 'sec-app', dependencies: { express: '^4.19.0' } }, null, 2);
      const newPkg = JSON.stringify({ name: 'sec-app', dependencies: { express: '^5.0.0' } }, null, 2);
      fs.writeFileSync(path.join(tmpDir, 'package.json'), newPkg);
      fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
      const awsSynthetic = 'AKIA' + 'IOSFODNN7EXAMPLE';
      fs.writeFileSync(path.join(tmpDir, 'src', 'env.ts'), `export const key = "${awsSynthetic}";\n`);

      const files: FileDiff[] = [
        {
          filePath: 'src/env.ts',
          status: 'added',
          additions: 1,
          deletions: 0,
          lines: [{ type: 'add', content: `export const key = "${awsSynthetic}";`, newLineNumber: 1 }],
        },
        {
          filePath: 'package.json',
          status: 'modified',
          additions: 1,
          deletions: 1,
          lines: [
            { type: 'remove', content: '  "express": "^4.19.0"', oldLineNumber: 3 },
            { type: 'add', content: '  "express": "^5.0.0"', newLineNumber: 3 },
          ],
        },
      ];

      const snapshots: QualityCheckResult[][] = [];
      const checks = await runLocalQualityChecks({
        repoPath: tmpDir,
        targetBranch: 'HEAD',
        newRevision: null,
        files,
        staticBlast: { nodes: [], edges: [], indirectlyImpacted: [] },
        checksConfig: { enabled: true, kinds: ['secrets', 'dep_audit', 'sast'] },
        sources: { 'package.json': newPkg },
        oldSources: { 'package.json': oldPkg },
        onUpdate: (snap) => snapshots.push(snap),
      });

      // Primeiro snapshot já contém check-secrets emitido imediatamente
      assert.ok(snapshots.length >= 2);
      assert.ok(snapshots[0].some((c) => c.kind === 'secrets'));

      const secretsCheck = checks.find((c) => c.kind === 'secrets');
      const depAuditCheck = checks.find((c) => c.kind === 'dep_audit');
      const sastCheck = checks.find((c) => c.kind === 'sast');

      assert.ok(secretsCheck);
      assert.equal(secretsCheck.status, 'failed');
      assert.equal(secretsCheck.findings.length, 1);
      assert.equal(secretsCheck.findings[0].severity, 'critical');
      assert.equal(JSON.stringify(checks).includes(awsSynthetic), false);

      assert.ok(depAuditCheck);
      assert.equal(depAuditCheck.findings.some((f) => f.toolName === 'dependency-diff' && f.severity === 'medium'), true);

      assert.ok(sastCheck);
      assert.ok(['skipped', 'passed', 'failed'].includes(sastCheck.status));

      const merged = mergeToolAndAiFindings(
        checks.flatMap((c) => c.findings),
        []
      );
      const verdict = computeReviewVerdict({ findings: merged, checks });
      assert.equal(verdict.decision, 'request_changes');
      assert.equal(verdict.riskLevel, 'critical');
      assert.equal(verdict.pillars.security.status, 'fail');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
