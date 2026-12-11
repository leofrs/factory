import path from 'path';
import type {
  CodeFinding,
  FileDiff,
  TestAuditFileMapping,
  TestAuditReport,
  TestDegradationFlag,
} from '../types/review.js';
import { filterNoiseFiles } from './noiseFilter.js';

const CRITICAL_PATH_RE =
  /(?:service|route|controller|auth|security|store|db|api|pipeline|server|verdict|parser)/i;

const JS_TS_EXTS: ReadonlySet<string> = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);

const NON_PRODUCTION_EXT_RE =
  /\.(?:md|mdx|txt|json|jsonc|css|scss|sass|less|html|htm|svg|yml|yaml|toml|ini|env|sql|graphql|gql|proto|prisma|lock)$/i;

const CONFIG_FILENAME_RE =
  /(?:\.config\.[^/]+$|^(?:tsconfig(?:\.[^/]+)?\.json|jsconfig(?:\.[^/]+)?\.json|\.eslintrc(?:\.[^/]+)?|\.prettierrc(?:\.[^/]+)?|dockerfile(?:\.[^/]+)?|makefile)$|^\.env(?:\..+)?$)/i;

const NON_PRODUCTION_DIR_RE =
  /(?:^|\/)(?:types|migrations|docs?|\.(?:github|vscode|husky|changestack))\//i;

const SKIP_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\b(?:it|test|describe)\.skip\s*\(/, label: '.skip()' },
  { re: /\b(?:xit|xdescribe|xtest)\s*\(/, label: 'xit/xdescribe/xtest' },
  { re: /\b(?:it|test)\.todo\s*\(/, label: '.todo()' },
  { re: /@pytest\.mark\.skip\b/, label: '@pytest.mark.skip' },
  { re: /@unittest\.skip\b/, label: '@unittest.skip' },
  { re: /\bpytest\.skip\s*\(/, label: 'pytest.skip()' },
];

const ASSERTION_RE =
  /(?:\bexpect\s*\(|\bassert(?:\.[A-Za-z_]+|\s*\(|\s+[^#\s])|\bassertEquals?\s*\(|\bpytest\.raises\s*\()/;

const MAX_TEST_AUDIT_PROMPT_CHARS = 1500;

function normalizePath(filePath: string): string {
  return filePath.trim().replaceAll('\\', '/').replace(/^\.\//, '');
}

function isCommentOnlyLine(content: string): boolean {
  const trimmed = content.trim();
  if (!trimmed) return true;
  return (
    trimmed.startsWith('//') ||
    trimmed.startsWith('#') ||
    trimmed.startsWith('/*') ||
    trimmed.startsWith('*')
  );
}

function isNonProductionConfigOrAsset(filePath: string): boolean {
  const normalized = normalizePath(filePath);
  const base = path.posix.basename(normalized);
  if (NON_PRODUCTION_EXT_RE.test(base)) return true;
  if (/\.d\.(?:ts|mts|cts)$/i.test(base)) return true;
  if (CONFIG_FILENAME_RE.test(base)) return true;
  if (NON_PRODUCTION_DIR_RE.test(normalized)) return true;
  return false;
}

/**
 * Reconhece convenções comuns de caminhos de arquivos de teste em JS/TS, Python, Go, Java, C# e Ruby.
 */
export function isTestFilePath(filePath: string): boolean {
  const normalized = normalizePath(filePath);
  if (!normalized) return false;
  const base = path.posix.basename(normalized);

  if (/(?:^|\/)__tests__\//.test(normalized)) return true;
  if (/(?:^|\/)tests?\//.test(normalized)) return true;
  if (/\.test\.[^./]+$/i.test(base)) return true;
  if (/\.spec\.[^./]+$/i.test(base)) return true;
  if (/^test_.+\.py$/i.test(base)) return true;
  if (/_test\.py$/i.test(base)) return true;
  if (/_test\.go$/i.test(base)) return true;
  if (/Tests?\.java$/.test(base)) return true;
  if (/Tests?\.cs$/.test(base)) return true;
  if (/_spec\.rb$/i.test(base)) return true;
  if (/^test_.+\.rb$/i.test(base)) return true;

  return false;
}

function doesTestFileMatchSource(normalizedTest: string, normalizedSource: string): boolean {
  if (!isTestFilePath(normalizedTest)) return false;

  const srcExt = path.posix.extname(normalizedSource).toLowerCase();
  const srcBase = path.posix.basename(normalizedSource);
  const srcStem = (srcExt ? srcBase.slice(0, -srcExt.length) : srcBase).toLowerCase();
  if (!srcStem) return false;

  const testBase = path.posix.basename(normalizedTest).toLowerCase();
  const testExt = path.posix.extname(testBase);

  if (JS_TS_EXTS.has(srcExt)) {
    if (!JS_TS_EXTS.has(testExt)) return false;
    if (testBase === `${srcStem}.test${testExt}` || testBase === `${srcStem}.spec${testExt}`) {
      return true;
    }
    if (/(?:^|\/)__tests__\//.test(normalizedTest) && testBase === `${srcStem}${testExt}`) {
      return true;
    }
    return false;
  }

  if (srcExt === '.py') {
    return testBase === `test_${srcStem}.py` || testBase === `${srcStem}_test.py`;
  }

  if (srcExt === '.go') {
    return testBase === `${srcStem}_test.go`;
  }

  if (srcExt === '.java') {
    return testBase === `${srcStem}test.java` || testBase === `${srcStem}tests.java`;
  }

  if (srcExt === '.cs') {
    return testBase === `${srcStem}test.cs` || testBase === `${srcStem}tests.cs`;
  }

  if (srcExt === '.rb') {
    return testBase === `${srcStem}_spec.rb` || testBase === `test_${srcStem}.rb`;
  }

  return (
    testBase.startsWith(`${srcStem}.test.`) ||
    testBase.startsWith(`${srcStem}.spec.`) ||
    testBase.startsWith(`test_${srcStem}.`) ||
    testBase.startsWith(`${srcStem}_test.`)
  );
}

function findMatchingTestFiles(
  normalizedSource: string,
  candidateTestFiles: string[]
): string[] {
  const matched = new Set<string>();
  for (const candidate of candidateTestFiles) {
    if (doesTestFileMatchSource(candidate, normalizedSource)) {
      matched.add(candidate);
    }
  }
  return Array.from(matched).sort();
}

function buildAuditSummary(params: {
  productionFilesChanged: number;
  testFilesChanged: number;
  missingTestsCount: number;
  degradedTestsCount: number;
  criticalUntestedFiles: string[];
}): string {
  const {
    productionFilesChanged,
    testFilesChanged,
    missingTestsCount,
    degradedTestsCount,
    criticalUntestedFiles,
  } = params;

  if (productionFilesChanged === 0 && testFilesChanged === 0 && degradedTestsCount === 0) {
    return 'Nenhum arquivo de produção ou teste alterado.';
  }

  const base = `${productionFilesChanged} arquivo(s) de produção e ${testFilesChanged} arquivo(s) de teste alterado(s)`;
  const alerts: string[] = [];
  if (missingTestsCount > 0) {
    alerts.push(
      `${missingTestsCount} sem teste correspondente` +
        (criticalUntestedFiles.length > 0
          ? ` (${criticalUntestedFiles.length} crítico(s))`
          : '')
    );
  }
  if (degradedTestsCount > 0) {
    alerts.push(`${degradedTestsCount} degradação(ões) em testes`);
  }

  return alerts.length > 0 ? `${base}; ${alerts.join(', ')}.` : `${base}; sem ausências ou degradações detectadas.`;
}

/**
 * Executa auditoria determinística de cobertura por convenção e degradação de testes no diff.
 */
export function runTestAudit(params: {
  files: FileDiff[];
  repoFiles?: string[];
  extraIgnorePaths?: string[];
}): { report: TestAuditReport; findings: CodeFinding[] } {
  const { reviewable } = filterNoiseFiles(params.files, params.extraIgnorePaths);

  const deletedDiffPaths = new Set(
    params.files.filter((f) => f.status === 'deleted').map((f) => normalizePath(f.filePath))
  );

  const reviewableTestFiles = reviewable.filter((f) => isTestFilePath(f.filePath));
  const touchedTestPaths = new Set(
    reviewableTestFiles
      .filter((f) => f.status !== 'deleted')
      .map((f) => normalizePath(f.filePath))
  );

  const productionFiles = reviewable.filter(
    (f) =>
      f.status !== 'deleted' &&
      !isTestFilePath(f.filePath) &&
      !isNonProductionConfigOrAsset(f.filePath)
  );

  const repoPoolSet = new Set<string>();
  for (const fp of params.repoFiles ?? []) {
    const normalized = normalizePath(fp);
    if (normalized && !deletedDiffPaths.has(normalized)) {
      repoPoolSet.add(normalized);
    }
  }
  for (const file of params.files) {
    if (file.status === 'deleted') continue;
    const normalized = normalizePath(file.filePath);
    if (normalized) {
      repoPoolSet.add(normalized);
    }
  }

  const candidateTestFiles = Array.from(repoPoolSet).filter((fp) => isTestFilePath(fp));

  const fileMappings: TestAuditFileMapping[] = [];
  const criticalUntestedFiles: string[] = [];
  let missingTestsCount = 0;

  for (const file of productionFiles) {
    const normalizedSource = normalizePath(file.filePath);
    const matchedTestFiles = findMatchingTestFiles(normalizedSource, candidateTestFiles);
    const testTouchedInDiff = matchedTestFiles.some((tf) => touchedTestPaths.has(tf));
    const isCritical = file.additions >= 15 || CRITICAL_PATH_RE.test(normalizedSource);

    const isUntested =
      matchedTestFiles.length === 0 ||
      (file.status === 'added' && isCritical && !testTouchedInDiff);

    if (isUntested) {
      missingTestsCount++;
      if (isCritical) {
        criticalUntestedFiles.push(file.filePath);
      }
    }

    fileMappings.push({
      sourceFile: file.filePath,
      matchedTestFiles,
      testTouchedInDiff,
      isCritical,
    });
  }

  const degradations: TestDegradationFlag[] = [];
  const findings: CodeFinding[] = [];

  for (const testFile of reviewableTestFiles) {
    if (testFile.status === 'deleted') {
      const firstOldLine =
        testFile.lines.find((l) => l.type === 'remove' && l.oldLineNumber !== undefined)
          ?.oldLineNumber ??
        testFile.lines.find((l) => l.oldLineNumber !== undefined)?.oldLineNumber ??
        1;
      const message = `Arquivo de teste removido (${testFile.filePath}).`;
      degradations.push({
        filePath: testFile.filePath,
        lineNumber: firstOldLine,
        kind: 'deleted_test_file',
        message,
      });
      findings.push({
        id: `TA${findings.length + 1}`,
        filePath: testFile.filePath,
        lineNumber: firstOldLine,
        lineSide: 'old',
        severity: 'high',
        category: 'testing',
        source: 'tool',
        confidence: 'high',
        toolName: 'test-audit',
        ruleId: 'TEST_FILE_DELETED',
        title: `Arquivo de teste removido: ${testFile.filePath}`,
        explanation: `O arquivo de testes ${testFile.filePath} foi removido neste diff sem confirmação de cobertura substituta.`,
        suggestion:
          'Confirme se os cenários deste arquivo foram migrados para outro teste antes de concluir a remoção.',
        exploitPathNodeIds: [],
      });
      continue;
    }

    let removedAssertions = 0;
    let addedAssertions = 0;
    let firstRemovedAssertionLine: number | undefined;

    for (const line of testFile.lines) {
      if (line.type === 'add') {
        if (isCommentOnlyLine(line.content)) continue;

        const skipMatch = SKIP_PATTERNS.find((pattern) => pattern.re.test(line.content));
        if (skipMatch) {
          const lineNumber = line.newLineNumber ?? 1;
          const message = `Teste ignorado/adiado com ${skipMatch.label}.`;
          degradations.push({
            filePath: testFile.filePath,
            lineNumber,
            kind: 'skipped_test',
            message,
          });
          findings.push({
            id: `TA${findings.length + 1}`,
            filePath: testFile.filePath,
            lineNumber,
            lineSide: 'new',
            severity: 'high',
            category: 'testing',
            source: 'tool',
            confidence: 'high',
            toolName: 'test-audit',
            ruleId: 'TEST_SKIPPED',
            title: `Teste desabilitado (${skipMatch.label})`,
            explanation: `A linha adicionada em ${testFile.filePath}:${lineNumber} marca um teste com ${skipMatch.label}, reduzindo a detecção de regressões.`,
            suggestion:
              'Corrija a causa da falha em vez de pular o teste ou vincule a um issue rastreado se for temporário.',
            exploitPathNodeIds: [],
          });
        }

        if (ASSERTION_RE.test(line.content)) {
          addedAssertions++;
        }
      } else if (line.type === 'remove') {
        if (isCommentOnlyLine(line.content)) continue;
        if (ASSERTION_RE.test(line.content)) {
          removedAssertions++;
          if (firstRemovedAssertionLine === undefined) {
            firstRemovedAssertionLine = line.oldLineNumber ?? 1;
          }
        }
      }
    }

    if (removedAssertions > 0 && removedAssertions > addedAssertions) {
      const lineNumber = firstRemovedAssertionLine ?? 1;
      const message = `Remoção líquida de asserções (${removedAssertions} removida(s) vs ${addedAssertions} adicionada(s)).`;
      degradations.push({
        filePath: testFile.filePath,
        lineNumber,
        kind: 'removed_assertions',
        message,
      });
      findings.push({
        id: `TA${findings.length + 1}`,
        filePath: testFile.filePath,
        lineNumber,
        lineSide: 'old',
        severity: 'medium',
        category: 'testing',
        source: 'tool',
        confidence: 'medium',
        toolName: 'test-audit',
        ruleId: 'ASSERTIONS_REMOVED',
        title: 'Remoção líquida de asserções de teste',
        explanation: `${testFile.filePath} removeu ${removedAssertions} asserção(ões) e adicionou apenas ${addedAssertions}, potencialmente enfraquecendo a validação do teste.`,
        suggestion:
          'Verifique se o comportamento continua validado por asserções equivalentes após a alteração.',
        exploitPathNodeIds: [],
      });
    }
  }

  const degradedTestsCount = degradations.length;
  const productionFilesChanged = productionFiles.length;
  const testFilesChanged = reviewableTestFiles.length;

  const report: TestAuditReport = {
    productionFilesChanged,
    testFilesChanged,
    missingTestsCount,
    degradedTestsCount,
    criticalUntestedFiles,
    fileMappings,
    degradations,
    summary: buildAuditSummary({
      productionFilesChanged,
      testFilesChanged,
      missingTestsCount,
      degradedTestsCount,
      criticalUntestedFiles,
    }),
  };

  return { report, findings };
}

/**
 * Formata um bloco compacto `TEST_AUDIT:` para consumo da Fase 2 do pipeline de revisão.
 */
export function formatTestAuditPromptBlock(report?: TestAuditReport): string {
  if (!report) return '';
  if (
    report.productionFilesChanged === 0 &&
    report.testFilesChanged === 0 &&
    report.degradedTestsCount === 0
  ) {
    return '';
  }

  const lines = [
    'TEST_AUDIT:',
    `productionFilesChanged=${report.productionFilesChanged}, testFilesChanged=${report.testFilesChanged}, missingTestsCount=${report.missingTestsCount}, degradedTestsCount=${report.degradedTestsCount}`,
  ];

  if (report.criticalUntestedFiles.length > 0) {
    lines.push(`criticalUntestedFiles=${JSON.stringify(report.criticalUntestedFiles)}`);
  }

  if (report.degradations.length > 0) {
    const compactDegradations = report.degradations.map((d) => ({
      filePath: d.filePath,
      lineNumber: d.lineNumber,
      kind: d.kind,
      message: d.message,
    }));
    lines.push(`degradations=${JSON.stringify(compactDegradations)}`);
  }

  const joined = lines.join('\n');
  if (joined.length <= MAX_TEST_AUDIT_PROMPT_CHARS) {
    return joined;
  }

  return `${joined.slice(0, MAX_TEST_AUDIT_PROMPT_CHARS - 1)}…`;
}
