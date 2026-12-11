import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatTestAuditPromptBlock,
  isTestFilePath,
  runTestAudit,
} from './testAuditService.js';
import type { FileDiff } from '../types/review.js';

function makeFile(
  filePath: string,
  overrides: Partial<FileDiff> = {}
): FileDiff {
  return {
    filePath,
    status: 'modified',
    additions: 2,
    deletions: 0,
    lines: [{ type: 'add', content: 'export const x = 1;', newLineNumber: 1 }],
    ...overrides,
  };
}

describe('testAuditService - isTestFilePath', () => {
  it('reconhece convenções comuns em JS/TS, Python, Go, Java, C# e Ruby sem falso positivo em produção', () => {
    assert.equal(isTestFilePath('src/services/auth.test.ts'), true);
    assert.equal(isTestFilePath('src/components/Button.spec.tsx'), true);
    assert.equal(isTestFilePath('src/__tests__/helper.ts'), true);
    assert.equal(isTestFilePath('tests/unit/auth.mjs'), true);
    assert.equal(isTestFilePath('test/integration/api.js'), true);
    assert.equal(isTestFilePath('app/test_auth.py'), true);
    assert.equal(isTestFilePath('app/auth_test.py'), true);
    assert.equal(isTestFilePath('pkg/auth_test.go'), true);
    assert.equal(isTestFilePath('src/test/java/AuthTest.java'), true);
    assert.equal(isTestFilePath('Tests/AuthTests.cs'), true);
    assert.equal(isTestFilePath('spec/auth_spec.rb'), true);

    assert.equal(isTestFilePath('src/services/auth.ts'), false);
    assert.equal(isTestFilePath('src/services/contest.ts'), false);
    assert.equal(isTestFilePath('src/attestation.py'), false);
  });
});

describe('testAuditService - runTestAudit', () => {
  it('mapeia arquivos de produção TS/JS e Python para testes correspondentes e detecta criticalUntestedFiles', () => {
    const files: FileDiff[] = [
      makeFile('src/services/auth.ts', { additions: 5 }),
      makeFile('app/billing.py', { additions: 4 }),
      makeFile('src/services/payment.ts', { additions: 6 }), // crítico, sem teste
      makeFile('src/utils/format.ts', { additions: 20 }), // >=15 linhas -> crítico, sem teste
      makeFile('src/routes/users.ts', { status: 'added', additions: 5 }), // added crítico sem teste tocado
      makeFile('src/types/review.ts', { additions: 30 }), // types/ deve ser ignorado
      makeFile('README.md', { additions: 10 }), // docs deve ser ignorado
      makeFile('package-lock.json', { additions: 200 }), // ruído deve ser ignorado
      makeFile('src/generated/client.ts', { additions: 50 }), // extraIgnorePaths
      makeFile('tests/auth.test.mjs', { additions: 3 }), // tocado no diff
    ];

    const repoFiles = [
      'src/services/auth.ts',
      'tests/auth.test.mjs',
      'app/billing.py',
      'app/test_billing.py',
      'src/routes/users.ts',
      'tests/users.test.ts', // existe no repo, mas NÃO foi tocado no diff para arquivo added crítico
    ];

    const { report, findings } = runTestAudit({
      files,
      repoFiles,
      extraIgnorePaths: ['src/generated/**'],
    });

    assert.equal(report.productionFilesChanged, 5);
    assert.equal(report.testFilesChanged, 1);
    assert.equal(report.missingTestsCount, 3);
    assert.deepEqual(report.criticalUntestedFiles, [
      'src/services/payment.ts',
      'src/utils/format.ts',
      'src/routes/users.ts',
    ]);
    assert.equal(report.degradedTestsCount, 0);
    assert.equal(findings.length, 0);

    const authMapping = report.fileMappings.find((m) => m.sourceFile === 'src/services/auth.ts');
    assert.ok(authMapping);
    assert.deepEqual(authMapping.matchedTestFiles, ['tests/auth.test.mjs']);
    assert.equal(authMapping.testTouchedInDiff, true);
    assert.equal(authMapping.isCritical, true);

    const pyMapping = report.fileMappings.find((m) => m.sourceFile === 'app/billing.py');
    assert.ok(pyMapping);
    assert.deepEqual(pyMapping.matchedTestFiles, ['app/test_billing.py']);
    assert.equal(pyMapping.testTouchedInDiff, false);
  });

  it('detecta adição de .skip, xit e @pytest.mark.skip com source=tool, confidence=high e lineSide=new, ignorando comentários', () => {
    const files: FileDiff[] = [
      makeFile('src/auth.test.ts', {
        lines: [
          { type: 'header', content: '@@ -1,4 +1,8 @@' },
          { type: 'add', content: '// it.skip("comentado", () => {});', newLineNumber: 2 },
          { type: 'add', content: 'it.skip("valida token", () => {', newLineNumber: 3 },
          { type: 'add', content: 'xit("valida expiração", () => {', newLineNumber: 5 },
        ],
      }),
      makeFile('tests/test_api.py', {
        lines: [
          { type: 'header', content: '@@ -1,2 +1,5 @@' },
          { type: 'add', content: '# @pytest.mark.skip(reason="comentado")', newLineNumber: 1 },
          { type: 'add', content: '@pytest.mark.skip(reason="flaky")', newLineNumber: 2 },
        ],
      }),
    ];

    const { report, findings } = runTestAudit({ files });

    assert.equal(report.degradedTestsCount, 3);
    assert.equal(findings.length, 3);
    assert.ok(findings.every((f) => f.source === 'tool'));
    assert.ok(findings.every((f) => f.confidence === 'high'));
    assert.ok(findings.every((f) => f.lineSide === 'new'));
    assert.ok(findings.every((f) => f.category === 'testing'));
    assert.ok(findings.every((f) => f.severity === 'high'));
    assert.ok(findings.every((f) => f.toolName === 'test-audit'));
    assert.ok(findings.every((f) => f.ruleId === 'TEST_SKIPPED'));
    assert.deepEqual(
      findings.map((f) => [f.filePath, f.lineNumber]),
      [
        ['src/auth.test.ts', 3],
        ['src/auth.test.ts', 5],
        ['tests/test_api.py', 2],
      ]
    );
  });

  it('detecta remoção líquida de asserções (expect/assert) ancorada em lineSide=old e não gera falso positivo em substituição equivalente', () => {
    const degradedTest = makeFile('src/order.test.ts', {
      lines: [
        { type: 'header', content: '@@ -10,5 +10,3 @@' },
        { type: 'remove', content: 'expect(order.total).toBe(100);', oldLineNumber: 11 },
        { type: 'remove', content: 'expect(order.status).toBe("paid");', oldLineNumber: 12 },
        { type: 'add', content: 'expect(order).toBeDefined();', newLineNumber: 11 },
      ],
    });

    const equivalentReplacement = makeFile('src/cart.test.ts', {
      lines: [
        { type: 'header', content: '@@ -5,4 +5,4 @@' },
        { type: 'remove', content: 'expect(cart.items.length).toBe(2);', oldLineNumber: 6 },
        { type: 'remove', content: 'assert(cart.valid);', oldLineNumber: 7 },
        { type: 'add', content: 'assert.equal(cart.items.length, 2);', newLineNumber: 6 },
        { type: 'add', content: 'assert.equal(cart.valid, true);', newLineNumber: 7 },
      ],
    });

    const { report, findings } = runTestAudit({
      files: [degradedTest, equivalentReplacement],
    });

    assert.equal(report.degradedTestsCount, 1);
    assert.equal(report.degradations[0].kind, 'removed_assertions');
    assert.equal(report.degradations[0].filePath, 'src/order.test.ts');
    assert.equal(report.degradations[0].lineNumber, 11);

    assert.equal(findings.length, 1);
    assert.equal(findings[0].filePath, 'src/order.test.ts');
    assert.equal(findings[0].lineNumber, 11);
    assert.equal(findings[0].lineSide, 'old');
    assert.equal(findings[0].source, 'tool');
    assert.equal(findings[0].confidence, 'medium');
    assert.equal(findings[0].severity, 'medium');
    assert.equal(findings[0].ruleId, 'ASSERTIONS_REMOVED');
  });

  it('detecta arquivo de teste deletado com lineSide=old e source=tool e não o conta como teste ativo', () => {
    const files: FileDiff[] = [
      makeFile('src/services/auth.ts', { additions: 3 }),
      makeFile('src/services/auth.test.ts', {
        status: 'deleted',
        additions: 0,
        deletions: 4,
        lines: [
          { type: 'header', content: '@@ -1,4 +0,0 @@' },
          { type: 'remove', content: 'import { auth } from "./auth";', oldLineNumber: 1 },
          { type: 'remove', content: 'expect(auth()).toBe(true);', oldLineNumber: 2 },
        ],
      }),
    ];

    const { report, findings } = runTestAudit({
      files,
      repoFiles: ['src/services/auth.ts', 'src/services/auth.test.ts'],
    });

    assert.equal(report.missingTestsCount, 1);
    assert.deepEqual(report.criticalUntestedFiles, ['src/services/auth.ts']);
    assert.equal(report.degradedTestsCount, 1);
    assert.equal(report.degradations[0].kind, 'deleted_test_file');

    assert.equal(findings.length, 1);
    assert.equal(findings[0].filePath, 'src/services/auth.test.ts');
    assert.equal(findings[0].lineNumber, 1);
    assert.equal(findings[0].lineSide, 'old');
    assert.equal(findings[0].source, 'tool');
    assert.equal(findings[0].confidence, 'high');
    assert.equal(findings[0].severity, 'high');
    assert.equal(findings[0].ruleId, 'TEST_FILE_DELETED');
  });

  it('formatTestAuditPromptBlock gera bloco compacto <= 1500 chars e omite relatório vazio', () => {
    assert.equal(formatTestAuditPromptBlock(undefined), '');
    assert.equal(
      formatTestAuditPromptBlock({
        productionFilesChanged: 0,
        testFilesChanged: 0,
        missingTestsCount: 0,
        degradedTestsCount: 0,
        criticalUntestedFiles: [],
        fileMappings: [],
        degradations: [],
        summary: 'Nenhum arquivo de produção ou teste alterado.',
      }),
      ''
    );

    const block = formatTestAuditPromptBlock({
      productionFilesChanged: 3,
      testFilesChanged: 1,
      missingTestsCount: 2,
      degradedTestsCount: 1,
      criticalUntestedFiles: Array.from({ length: 40 }, (_, i) => `src/services/veryLongServiceName${i}.ts`),
      fileMappings: [],
      degradations: [
        {
          filePath: 'src/auth.test.ts',
          lineNumber: 12,
          kind: 'skipped_test',
          message: 'Teste ignorado com .skip().',
        },
      ],
      summary: 'Resumo',
    });

    assert.ok(block.startsWith('TEST_AUDIT:\n'));
    assert.ok(block.length <= 1500);
  });
});
