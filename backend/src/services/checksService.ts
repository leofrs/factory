import fs from 'fs';
import path from 'path';
import type {
  CheckKind,
  ChecksConfig,
  CodeFinding,
  FileDiff,
  QualityCheckResult,
} from '../types/review.js';
import type { StaticBlast } from './blastRadius.js';
import { stripAnsi } from './cli/jsonParser.js';
import { spawnControlledProcess } from './cli/runner.js';
import { runDependencyAudit } from './dependencyDiffService.js';
import { scanSchemaMigrations } from './schemaMigrationService.js';
import { runOptionalSastScan, scanDiffForSecrets } from './securityScanService.js';
import { withIsolatedWorktree } from './worktreeManager.js';

export const DEFAULT_STATIC_CHECK_KINDS: readonly CheckKind[] = [
  'typecheck',
  'lint',
  'secrets',
  'dep_audit',
  'sast',
  'migrations',
];

const ALL_CHECK_KINDS: ReadonlySet<CheckKind> = new Set([
  'typecheck',
  'lint',
  'test',
  'build',
  'dep_audit',
  'secrets',
  'sast',
  'migrations',
]);

const MANAGED_CHECK_KINDS: ReadonlySet<CheckKind> = new Set([
  'typecheck',
  'lint',
  'test',
  'secrets',
  'dep_audit',
  'sast',
  'migrations',
]);

const NODE_SUBDIRS = ['', 'backend', 'frontend'] as const;
const TS_JS_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
const ESLINT_CONFIG_FILES = [
  'eslint.config.js',
  'eslint.config.mjs',
  'eslint.config.cjs',
  'eslint.config.ts',
  '.eslintrc',
  '.eslintrc.js',
  '.eslintrc.cjs',
  '.eslintrc.json',
  '.eslintrc.yaml',
  '.eslintrc.yml',
];

const LINT_TIMEOUT_MS = 30_000;
const TYPECHECK_TIMEOUT_MS = 60_000;
const TEST_TIMEOUT_MS = 120_000;
const CHECK_MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const MAX_SNIPPET_CHARS = 4096;

const SECURITY_TOOL_NAMES: ReadonlySet<string> = new Set([
  'secret-scanner',
  'semgrep',
  'npm-audit',
]);
const SECURITY_AI_CATEGORIES: ReadonlySet<string> = new Set(['security', 'privacy']);
const ESLINT_HIGH_RULE_PATTERN =
  /(security|no-eval|no-implied-eval|no-new-func|no-undef\b|xss|injection|prototype-pollution|unsafe)/i;
const ESLINT_SECURITY_RULE_PATTERN = /(security|no-eval|no-implied-eval|no-new-func|xss|injection|prototype-pollution|unsafe)/i;
const ESLINT_BUG_RULE_PATTERN = /(no-undef\b|no-unreachable|no-dupe|valid-typeof|use-isnan|no-constant-condition|no-loss-of-precision)/i;

export interface RunLocalQualityChecksParams {
  repoPath: string;
  targetBranch: string;
  newRevision: string | null;
  files: FileDiff[];
  staticBlast: StaticBlast;
  checksConfig?: ChecksConfig;
  sources?: Record<string, string>;
  oldSources?: Record<string, string>;
  signal?: AbortSignal;
  onUpdate?: (checks: QualityCheckResult[]) => void;
}

export function normalizeChecksConfig(config?: ChecksConfig): {
  enabled: boolean;
  kinds: CheckKind[];
} {
  if (!config) {
    return {
      enabled: true,
      kinds: [...DEFAULT_STATIC_CHECK_KINDS],
    };
  }

  if (!config.enabled) {
    return {
      enabled: false,
      kinds: [],
    };
  }

  if (!Array.isArray(config.kinds)) {
    return {
      enabled: true,
      kinds: [...DEFAULT_STATIC_CHECK_KINDS],
    };
  }

  const seen = new Set<CheckKind>();
  const kinds: CheckKind[] = [];
  for (const kind of config.kinds) {
    if (ALL_CHECK_KINDS.has(kind) && !seen.has(kind)) {
      seen.add(kind);
      kinds.push(kind);
    }
  }

  return {
    enabled: kinds.length > 0,
    kinds,
  };
}

export function computeChecksFingerprint(config?: ChecksConfig): string {
  const normalized = normalizeChecksConfig(config);
  if (!normalized.enabled || normalized.kinds.length === 0) {
    return 'disabled';
  }
  return `enabled:${[...normalized.kinds].sort().join(',')}`;
}

function toPosix(p: string): string {
  return p.replaceAll('\\', '/');
}

function normalizeRepoPath(
  rawPath: string,
  workDir?: string,
  packageSubdir?: string
): string {
  let clean = toPosix(rawPath.trim());

  if (workDir) {
    const normWorkDir = toPosix(path.resolve(workDir)).replace(/\/+$/, '');
    const rawWorkDir = toPosix(workDir).replace(/\/+$/, '');

    if (clean.startsWith(`${normWorkDir}/`)) {
      clean = clean.slice(normWorkDir.length + 1);
    } else if (clean.startsWith(`${rawWorkDir}/`)) {
      clean = clean.slice(rawWorkDir.length + 1);
    } else if (path.isAbsolute(rawPath)) {
      let rel = toPosix(path.relative(workDir, rawPath));
      if (rel.startsWith('..')) {
        try {
          const realWorkDir = fs.realpathSync(workDir);
          const realTarget = fs.existsSync(rawPath) ? fs.realpathSync(rawPath) : rawPath;
          rel = toPosix(path.relative(realWorkDir, realTarget));
        } catch {
          // Mantém rel original
        }
      }
      clean = rel;
    }
  }

  clean = clean.replace(/^\.\//, '');

  if (packageSubdir) {
    const normSub = toPosix(packageSubdir).replace(/^\.\//, '').replace(/\/+$/, '');
    if (normSub && clean !== normSub && !clean.startsWith(`${normSub}/`)) {
      clean = path.posix.normalize(`${normSub}/${clean}`).replace(/^\.\//, '');
    }
  }

  return clean;
}

function parseJsonPayload<T>(rawText: string): T | null {
  const clean = stripAnsi(rawText).trim();
  if (!clean) return null;

  try {
    return JSON.parse(clean) as T;
  } catch {
    // Tenta extrair o primeiro array ou objeto JSON se houver logs ao redor
  }

  const firstArray = clean.indexOf('[');
  const firstObj = clean.indexOf('{');
  const candidates: Array<[number, string]> = [];
  if (firstArray !== -1) candidates.push([firstArray, ']']);
  if (firstObj !== -1) candidates.push([firstObj, '}']);
  candidates.sort((a, b) => a[0] - b[0]);

  for (const [startIdx, closeChar] of candidates) {
    const endIdx = clean.lastIndexOf(closeChar);
    if (endIdx > startIdx) {
      try {
        return JSON.parse(clean.slice(startIdx, endIdx + 1)) as T;
      } catch {
        // Tenta próximo candidato
      }
    }
  }

  return null;
}

function formatSnippet(stdout: string, stderr: string): string | undefined {
  const combined = stripAnsi([stdout, stderr].filter((s) => s.trim().length > 0).join('\n')).trim();
  if (!combined) return undefined;
  if (combined.length <= MAX_SNIPPET_CHARS) return combined;
  const suffix = '\n... [truncado]';
  return `${combined.slice(0, MAX_SNIPPET_CHARS - suffix.length)}${suffix}`;
}

export function parseTscOutput(
  output: string,
  packageSubdir: string,
  scopeFiles: ReadonlySet<string>
): { findings: CodeFinding[]; preExistingErrorsCount: number } {
  const clean = stripAnsi(output);
  const lines = clean.split(/\r?\n/);
  const findings: CodeFinding[] = [];
  let preExistingErrorsCount = 0;
  const regex = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.+)$/;

  for (const line of lines) {
    const match = line.trim().match(regex);
    if (!match) continue;
    const [, rawFile, lineStr, colStr, ruleId, message] = match;
    const filePath = normalizeRepoPath(rawFile, undefined, packageSubdir);
    const lineNumber = Math.max(1, Number(lineStr));
    const cleanMsg = message.trim();

    if (!scopeFiles.has(filePath)) {
      preExistingErrorsCount++;
      continue;
    }

    findings.push({
      id: `tsc-${findings.length + 1}`,
      filePath,
      lineNumber,
      lineSide: 'new',
      severity: 'high',
      category: 'regression',
      source: 'tool',
      confidence: 'high',
      toolName: 'tsc',
      ruleId,
      title: `${ruleId}: ${cleanMsg.length > 100 ? `${cleanMsg.slice(0, 97)}...` : cleanMsg}`,
      explanation: `${cleanMsg} (linha ${lineStr}, coluna ${colStr}).`,
      suggestion: 'Corrija o erro de tipagem apontado pelo compilador TypeScript.',
    });
  }

  return { findings, preExistingErrorsCount };
}

interface EslintJsonFileEntry {
  filePath?: string;
  messages?: Array<{
    ruleId?: string | null;
    severity?: number;
    message?: string;
    line?: number;
    column?: number;
  }>;
}

export function parseEslintJsonOutput(
  jsonText: string,
  workDir: string,
  scopeFiles: ReadonlySet<string>
): { findings: CodeFinding[]; preExistingErrorsCount: number } {
  const parsed = parseJsonPayload<EslintJsonFileEntry[]>(jsonText);
  if (!Array.isArray(parsed)) {
    return { findings: [], preExistingErrorsCount: 0 };
  }

  const findings: CodeFinding[] = [];
  let preExistingErrorsCount = 0;

  for (const entry of parsed) {
    if (!entry?.filePath || !Array.isArray(entry.messages)) continue;
    const filePath = normalizeRepoPath(entry.filePath, workDir);
    const inScope = scopeFiles.has(filePath);

    for (const msg of entry.messages) {
      if (msg.severity !== 1 && msg.severity !== 2) continue;
      if (!inScope) {
        preExistingErrorsCount++;
        continue;
      }

      const ruleId = msg.ruleId ?? 'eslint';
      const isSecurityRule = ESLINT_SECURITY_RULE_PATTERN.test(ruleId);
      const isHighRule = msg.severity === 2 && ESLINT_HIGH_RULE_PATTERN.test(ruleId);
      const severity = msg.severity === 2 ? (isHighRule ? 'high' : 'medium') : 'low';
      const category = isSecurityRule
        ? 'security'
        : ESLINT_BUG_RULE_PATTERN.test(ruleId)
          ? 'bug'
          : 'maintainability';
      const cleanMessage = (msg.message ?? 'Violação de regra ESLint.').trim();
      const lineNumber = Math.max(1, Number(msg.line ?? 1));

      findings.push({
        id: `eslint-${findings.length + 1}`,
        filePath,
        lineNumber,
        lineSide: 'new',
        severity,
        category,
        source: 'tool',
        confidence: 'high',
        toolName: 'eslint',
        ruleId,
        title: `${ruleId}: ${cleanMessage.length > 100 ? `${cleanMessage.slice(0, 97)}...` : cleanMessage}`,
        explanation: `${cleanMessage}${msg.column ? ` (linha ${lineNumber}, coluna ${msg.column})` : ''}.`,
        suggestion: `Corrija a ocorrência da regra "${ruleId}" apontada pelo ESLint.`,
      });
    }
  }

  return { findings, preExistingErrorsCount };
}

interface RuffDiagnostic {
  code?: string | null;
  message?: string;
  filename?: string;
  location?: { row?: number; column?: number };
  fix?: { message?: string } | null;
}

export function parseRuffJsonOutput(
  jsonText: string,
  workDir: string,
  scopeFiles: ReadonlySet<string>
): { findings: CodeFinding[]; preExistingErrorsCount: number } {
  const parsed = parseJsonPayload<RuffDiagnostic[]>(jsonText);
  if (!Array.isArray(parsed)) {
    return { findings: [], preExistingErrorsCount: 0 };
  }

  const findings: CodeFinding[] = [];
  let preExistingErrorsCount = 0;

  for (const item of parsed) {
    if (!item?.filename) continue;
    const filePath = normalizeRepoPath(item.filename, workDir);
    if (!scopeFiles.has(filePath)) {
      preExistingErrorsCount++;
      continue;
    }

    const ruleId = item.code ?? 'ruff';
    const isSecurity = /^S\d+/.test(ruleId);
    const isBug = /^(F|E9|PLE|B)\d*/.test(ruleId);
    const severity = isSecurity ? 'high' : isBug ? 'medium' : 'low';
    const category = isSecurity ? 'security' : isBug ? 'bug' : 'maintainability';
    const lineNumber = Math.max(1, Number(item.location?.row ?? 1));
    const cleanMessage = (item.message ?? 'Violação de regra Ruff.').trim();

    findings.push({
      id: `ruff-${findings.length + 1}`,
      filePath,
      lineNumber,
      lineSide: 'new',
      severity,
      category,
      source: 'tool',
      confidence: 'high',
      toolName: 'ruff',
      ruleId,
      title: `${ruleId}: ${cleanMessage.length > 100 ? `${cleanMessage.slice(0, 97)}...` : cleanMessage}`,
      explanation: `${cleanMessage}${item.location?.column ? ` (linha ${lineNumber}, coluna ${item.location.column})` : ''}.`,
      suggestion: item.fix?.message
        ? `Sugestão do Ruff: ${item.fix.message}`
        : `Corrija a violação "${ruleId}" reportada pelo Ruff.`,
    });
  }

  return { findings, preExistingErrorsCount };
}

export function parseMypyOutput(
  output: string,
  scopeFiles: ReadonlySet<string>
): { findings: CodeFinding[]; preExistingErrorsCount: number } {
  const clean = stripAnsi(output);
  const lines = clean.split(/\r?\n/);
  const findings: CodeFinding[] = [];
  let preExistingErrorsCount = 0;
  const regex = /^(.+?):(\d+)(?::(\d+))?: error: (.+?)(?:\s+\[([a-zA-Z0-9_-]+)\])?$/;

  for (const line of lines) {
    const match = line.trim().match(regex);
    if (!match) continue;
    const [, rawFile, lineStr, colStr, message, errorCode] = match;
    const filePath = normalizeRepoPath(rawFile);
    const lineNumber = Math.max(1, Number(lineStr));

    if (!scopeFiles.has(filePath)) {
      preExistingErrorsCount++;
      continue;
    }

    const ruleId = errorCode ?? 'mypy';
    const cleanMsg = message.trim();

    findings.push({
      id: `mypy-${findings.length + 1}`,
      filePath,
      lineNumber,
      lineSide: 'new',
      severity: 'high',
      category: 'regression',
      source: 'tool',
      confidence: 'high',
      toolName: 'mypy',
      ruleId,
      title: `${ruleId}: ${cleanMsg.length > 100 ? `${cleanMsg.slice(0, 97)}...` : cleanMsg}`,
      explanation: `${cleanMsg}${colStr ? ` (linha ${lineStr}, coluna ${colStr})` : ''}.`,
      suggestion: 'Corrija o erro de tipagem apontado pelo Mypy.',
    });
  }

  return { findings, preExistingErrorsCount };
}

function matchScopeFile(candidatePath: string, scopeFiles: ReadonlySet<string>): string | null {
  const normalized = normalizeRepoPath(candidatePath);
  if (scopeFiles.has(normalized)) return normalized;

  for (const sf of scopeFiles) {
    const normSf = normalizeRepoPath(sf);
    if (normalized === normSf || normalized.endsWith(`/${normSf}`)) {
      return sf;
    }
  }
  return null;
}

function extractLineFromStack(text: string, matchedFile: string): number {
  const escaped = matchedFile.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = text.match(new RegExp(`${escaped}:(\\d+)(?::\\d+)?`));
  return match ? Math.max(1, Number(match[1])) : 1;
}

interface VitestOrJestJsonReport {
  numTotalTests?: number;
  numPassedTests?: number;
  numFailedTests?: number;
  numPendingTests?: number;
  testResults?: Array<{
    name?: string;
    status?: string;
    message?: string;
    assertionResults?: Array<{
      fullName?: string;
      title?: string;
      status?: string;
      failureMessages?: string[];
      location?: { line?: number; column?: number } | null;
    }>;
  }>;
}

export function parseTestFailureSummary(
  tool: 'vitest' | 'jest' | 'node-test' | 'pytest',
  stdout: string,
  stderr: string,
  exitCode: number | null,
  scopeFiles: ReadonlySet<string>
): { summary: string; findings: CodeFinding[] } {
  const cleanStdout = stripAnsi(stdout);
  const cleanStderr = stripAnsi(stderr);
  const combined = `${cleanStdout}\n${cleanStderr}`.trim();
  const findings: CodeFinding[] = [];

  if (tool === 'vitest' || tool === 'jest') {
    const report = parseJsonPayload<VitestOrJestJsonReport>(cleanStdout);
    if (report && typeof report.numTotalTests === 'number') {
      const passed = report.numPassedTests ?? 0;
      const failed = report.numFailedTests ?? 0;
      const pending = report.numPendingTests ?? 0;
      const summaryParts = [`${passed} passed`];
      if (failed > 0) summaryParts.push(`${failed} failed`);
      if (pending > 0) summaryParts.push(`${pending} skipped`);
      const summary = summaryParts.join(', ');

      for (const suite of report.testResults ?? []) {
        if (suite.status !== 'failed' && !suite.assertionResults?.some((a) => a.status === 'failed')) {
          continue;
        }
        const matchedFile = suite.name ? matchScopeFile(suite.name, scopeFiles) : null;
        if (!matchedFile) continue;

        const failedAssertions = (suite.assertionResults ?? []).filter((a) => a.status === 'failed');
        if (failedAssertions.length > 0) {
          for (const assertion of failedAssertions.slice(0, 10)) {
            const failureText = (assertion.failureMessages ?? []).join('\n').trim();
            const lineNumber =
              assertion.location?.line && assertion.location.line > 0
                ? assertion.location.line
                : extractLineFromStack(failureText, matchedFile);
            const testName = assertion.fullName || assertion.title || 'Teste falhou';
            findings.push({
              id: `${tool}-${findings.length + 1}`,
              filePath: matchedFile,
              lineNumber,
              lineSide: 'new',
              severity: 'high',
              category: 'testing',
              source: 'tool',
              confidence: 'high',
              toolName: tool,
              ruleId: 'test-failure',
              title: `Teste falhou: ${testName.slice(0, 90)}`,
              explanation: (failureText || suite.message || 'Asserção de teste falhou.').slice(0, 600),
              suggestion: 'Corrija a regressão ou atualize o teste afetado.',
            });
          }
        } else {
          const failureText = (suite.message ?? '').trim();
          findings.push({
            id: `${tool}-${findings.length + 1}`,
            filePath: matchedFile,
            lineNumber: extractLineFromStack(failureText, matchedFile),
            lineSide: 'new',
            severity: 'high',
            category: 'testing',
            source: 'tool',
            confidence: 'high',
            toolName: tool,
            ruleId: 'test-suite-failure',
            title: `Falha na suíte de testes (${path.posix.basename(matchedFile)})`,
            explanation: (failureText || 'Erro ao executar a suíte de testes.').slice(0, 600),
            suggestion: 'Verifique a falha de execução ou importação na suíte de testes.',
          });
        }
      }

      return { summary, findings };
    }
  }

  if (tool === 'pytest') {
    const passedMatch = combined.match(/(\d+)\s+passed/);
    const failedMatch = combined.match(/(\d+)\s+failed/);
    const errorMatch = combined.match(/(\d+)\s+error/);
    const skippedMatch = combined.match(/(\d+)\s+skipped/);

    const parts: string[] = [];
    if (passedMatch) parts.push(`${passedMatch[1]} passed`);
    if (failedMatch) parts.push(`${failedMatch[1]} failed`);
    if (errorMatch) parts.push(`${errorMatch[1]} errors`);
    if (skippedMatch) parts.push(`${skippedMatch[1]} skipped`);

    if (exitCode !== 0) {
      const seenTests = new Set<string>();
      for (const line of combined.split(/\r?\n/)) {
        const failedLine = line.match(/^FAILED\s+([^\s:]+)(?:::(.+?))?(?:\s+-\s+(.+))?$/);
        if (failedLine) {
          const matchedFile = matchScopeFile(failedLine[1], scopeFiles);
          if (matchedFile && !seenTests.has(`${matchedFile}::${failedLine[2] ?? ''}`)) {
            seenTests.add(`${matchedFile}::${failedLine[2] ?? ''}`);
            findings.push({
              id: `pytest-${findings.length + 1}`,
              filePath: matchedFile,
              lineNumber: extractLineFromStack(combined, matchedFile),
              lineSide: 'new',
              severity: 'high',
              category: 'testing',
              source: 'tool',
              confidence: 'high',
              toolName: 'pytest',
              ruleId: 'test-failure',
              title: `Teste falhou: ${failedLine[2] || path.posix.basename(matchedFile)}`,
              explanation: (failedLine[3] || 'Teste Python falhou no pytest.').trim(),
              suggestion: 'Investigue a falha no pytest e corrija a regressão.',
            });
          }
        }
      }
    }

    const summary =
      parts.length > 0
        ? parts.join(', ')
        : exitCode === 0
          ? 'Testes pytest concluídos sem falhas.'
          : `Pytest falhou (exit code ${exitCode ?? 'desconhecido'}).`;
    return { summary, findings };
  }

  // node-test ou fallback genérico para vitest/jest sem JSON
  const nodePassMatch = combined.match(/ℹ\s+pass\s+(\d+)/);
  const nodeFailMatch = combined.match(/ℹ\s+fail\s+(\d+)/);
  const genericPassMatch = combined.match(/(\d+)\s+passed/);
  const genericFailMatch = combined.match(/(\d+)\s+failed/);

  const passCount = nodePassMatch?.[1] ?? genericPassMatch?.[1];
  const failCount = nodeFailMatch?.[1] ?? genericFailMatch?.[1];

  const summaryParts: string[] = [];
  if (passCount) summaryParts.push(`${passCount} passed`);
  if (failCount && Number(failCount) > 0) summaryParts.push(`${failCount} failed`);

  if (exitCode !== 0) {
    const matchedFiles = new Set<string>();
    for (const sf of scopeFiles) {
      const normSf = normalizeRepoPath(sf);
      const regex = new RegExp(`([^\\s()'"]*${normSf.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}):(\\d+)`);
      const match = combined.match(regex);
      if (match && !matchedFiles.has(sf)) {
        matchedFiles.add(sf);
        findings.push({
          id: `${tool}-${findings.length + 1}`,
          filePath: sf,
          lineNumber: Math.max(1, Number(match[2])),
          lineSide: 'new',
          severity: 'high',
          category: 'testing',
          source: 'tool',
          confidence: 'high',
          toolName: tool,
          ruleId: 'test-failure',
          title: `Falha de teste em ${path.posix.basename(sf)}`,
          explanation: 'O runner de testes reportou falha referenciando este arquivo.',
          suggestion: 'Verifique a saída dos testes e corrija a falha.',
        });
      }
    }
  }

  const summary =
    summaryParts.length > 0
      ? summaryParts.join(', ')
      : exitCode === 0
        ? 'Todos os testes passaram.'
        : `Execução de testes falhou (código ${exitCode ?? 'desconhecido'}).`;

  return { summary, findings };
}

function buildCategoryDedupKey(finding: Pick<CodeFinding, 'filePath' | 'lineNumber' | 'category'>): string {
  return `${toPosix(finding.filePath.trim()).toLowerCase()}::${Math.trunc(finding.lineNumber)}::${finding.category.trim().toLowerCase()}`;
}

function buildLocationDedupKey(finding: Pick<CodeFinding, 'filePath' | 'lineNumber'>): string {
  return `${toPosix(finding.filePath.trim()).toLowerCase()}::${Math.trunc(finding.lineNumber)}`;
}

function enrichToolFindingWithAi(target: CodeFinding, ai: CodeFinding): void {
  const aiExpl = ai.explanation?.trim();
  if (aiExpl && !target.explanation.includes(aiExpl)) {
    target.explanation = `${target.explanation}\n\nContexto complementar (IA): ${aiExpl}`;
  }

  const aiSugg = ai.suggestion?.trim();
  if (aiSugg && !target.suggestion.includes(aiSugg)) {
    target.suggestion = `${target.suggestion}\n\nSugestão complementar (IA): ${aiSugg}`;
  }

  if (!target.suggestedCode && ai.suggestedCode) {
    target.suggestedCode = ai.suggestedCode;
  }

  if (
    (!target.exploitPathNodeIds || target.exploitPathNodeIds.length === 0) &&
    ai.exploitPathNodeIds &&
    ai.exploitPathNodeIds.length > 0
  ) {
    target.exploitPathNodeIds = [...ai.exploitPathNodeIds];
  }
}

/**
 * Deduplica achados de ferramentas determinísticas contra achados da IA.
 * Ferramentas sempre vencem na mesma (filePath, lineNumber, category) ou
 * na mesma coordenada (filePath, lineNumber) entre scanners de segurança e IA security/privacy.
 * Re-indexa todos os achados sequencialmente (F1, F2, ...).
 */
export function mergeToolAndAiFindings(
  toolFindings: CodeFinding[],
  aiFindings: CodeFinding[]
): CodeFinding[] {
  const merged: CodeFinding[] = [];
  const toolByCatKey = new Map<string, CodeFinding>();
  const securityToolByLoc = new Map<string, CodeFinding>();
  const toolExactSeen = new Set<string>();

  for (const rawTool of toolFindings) {
    const exactKey = `${buildCategoryDedupKey(rawTool)}::${rawTool.toolName ?? ''}::${rawTool.ruleId ?? ''}`;
    if (toolExactSeen.has(exactKey)) continue;
    toolExactSeen.add(exactKey);

    const toolCopy: CodeFinding = {
      ...rawTool,
      source: 'tool',
      ...(rawTool.exploitPathNodeIds ? { exploitPathNodeIds: [...rawTool.exploitPathNodeIds] } : {}),
    };
    merged.push(toolCopy);

    const catKey = buildCategoryDedupKey(toolCopy);
    if (!toolByCatKey.has(catKey)) {
      toolByCatKey.set(catKey, toolCopy);
    }

    if (
      SECURITY_TOOL_NAMES.has(toolCopy.toolName ?? '') ||
      SECURITY_AI_CATEGORIES.has(toolCopy.category)
    ) {
      const locKey = buildLocationDedupKey(toolCopy);
      if (!securityToolByLoc.has(locKey)) {
        securityToolByLoc.set(locKey, toolCopy);
      }
    }
  }

  const aiSeenCatKeys = new Set<string>();
  for (const ai of aiFindings) {
    const catKey = buildCategoryDedupKey(ai);
    // Distinct native source items may report different bugs on the same line.
    if (ai.nativeFindingId) {
      const nativeKey = `native::${ai.nativeFindingId}`;
      if (!aiSeenCatKeys.has(nativeKey)) {
        aiSeenCatKeys.add(nativeKey);
        merged.push({ ...ai, ...(ai.exploitPathNodeIds ? { exploitPathNodeIds: [...ai.exploitPathNodeIds] } : {}) });
      }
      continue;
    }
    const matchedByCategory = toolByCatKey.get(catKey);
    if (matchedByCategory) {
      enrichToolFindingWithAi(matchedByCategory, ai);
      continue;
    }

    if (SECURITY_AI_CATEGORIES.has(ai.category)) {
      const locKey = buildLocationDedupKey(ai);
      const matchedSecTool = securityToolByLoc.get(locKey);
      if (
        matchedSecTool &&
        SECURITY_TOOL_NAMES.has(matchedSecTool.toolName ?? '')
      ) {
        enrichToolFindingWithAi(matchedSecTool, ai);
        continue;
      }
    }

    if (aiSeenCatKeys.has(catKey)) continue;
    aiSeenCatKeys.add(catKey);
    merged.push({
      ...ai,
      ...(ai.exploitPathNodeIds ? { exploitPathNodeIds: [...ai.exploitPathNodeIds] } : {}),
    });
  }

  return merged.map((finding, idx) => ({
    ...finding,
    id: `F${idx + 1}`,
  }));
}

interface PackageJsonShape {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  eslintConfig?: unknown;
}

function readPackageJson(dir: string): PackageJsonShape | null {
  const pkgPath = path.join(dir, 'package.json');
  if (!fs.existsSync(pkgPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as PackageJsonShape;
  } catch {
    return null;
  }
}

function resolveLocalOrPathBinary(
  binName: string,
  subDirAbs: string,
  workDir: string
): string | null {
  const binFile = process.platform === 'win32' ? `${binName}.cmd` : binName;
  const localSub = path.join(subDirAbs, 'node_modules', '.bin', binFile);
  if (fs.existsSync(localSub)) return localSub;

  const localRoot = path.join(workDir, 'node_modules', '.bin', binFile);
  if (fs.existsSync(localRoot)) return localRoot;

  if (process.platform === 'win32') {
    const rawSub = path.join(subDirAbs, 'node_modules', '.bin', binName);
    if (fs.existsSync(rawSub)) return rawSub;
    const rawRoot = path.join(workDir, 'node_modules', '.bin', binName);
    if (fs.existsSync(rawRoot)) return rawRoot;
  }

  const pathEnv = process.env.PATH ?? '';
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, binFile);
    if (fs.existsSync(candidate)) return candidate;
    if (process.platform === 'win32') {
      const candidateExe = path.join(dir, `${binName}.exe`);
      if (fs.existsSync(candidateExe)) return candidateExe;
    }
  }

  return null;
}

function resolvePathBinary(binName: string): string | null {
  const pathEnv = process.env.PATH ?? '';
  const suffixes = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : [''];
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    for (const suffix of suffixes) {
      const candidate = path.join(dir, `${binName}${suffix}`);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function hasEslintConfig(subDirAbs: string, workDir: string, pkg: PackageJsonShape | null): boolean {
  if (pkg?.eslintConfig) return true;
  for (const dir of subDirAbs === workDir ? [subDirAbs] : [subDirAbs, workDir]) {
    for (const file of ESLINT_CONFIG_FILES) {
      if (fs.existsSync(path.join(dir, file))) return true;
    }
  }
  return false;
}

function isTsOrJsFile(filePath: string): boolean {
  return TS_JS_EXTENSIONS.has(path.posix.extname(toPosix(filePath)).toLowerCase());
}

function isAbortSignalError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return (
    err instanceof Error &&
    (err.name === 'AbortError' || (err as NodeJS.ErrnoException).code === 'ABORT_ERR')
  );
}

interface PlannedCheck {
  initial: QualityCheckResult;
  execute: (entry: QualityCheckResult) => Promise<void>;
}

/**
 * Executa os quality gates locais (`typecheck`, `lint`, `test`, `secrets`, `migrations`, `dep_audit`, `sast`)
 * em worktree isolado (quando `targetBranch !== 'HEAD'`), emitindo progresso incremental via `onUpdate`.
 */
export async function runLocalQualityChecks(
  params: RunLocalQualityChecksParams
): Promise<QualityCheckResult[]> {
  params.signal?.throwIfAborted();
  const normalized = normalizeChecksConfig(params.checksConfig);
  if (!normalized.enabled) {
    return [];
  }

  const requestedKinds = normalized.kinds.filter((k) => MANAGED_CHECK_KINDS.has(k));
  if (requestedKinds.length === 0) {
    return [];
  }

  const earlyResults: QualityCheckResult[] = [];
  if (requestedKinds.includes('secrets')) {
    earlyResults.push(scanDiffForSecrets(params.files));
  }
  if (requestedKinds.includes('migrations')) {
    earlyResults.push(scanSchemaMigrations(params.files));
  }
  if (earlyResults.length > 0) {
    params.onUpdate?.(earlyResults.map((item) => ({ ...item, findings: [...item.findings] })));
  }

  const worktreeKinds = requestedKinds.filter((k) => k !== 'secrets' && k !== 'migrations');
  if (worktreeKinds.length === 0) {
    return earlyResults;
  }

  const scopeFiles = new Set<string>([
    ...params.files.map((f) => f.filePath),
    ...params.staticBlast.indirectlyImpacted,
  ]);
  const nonDeletedFiles = params.files
    .filter((f) => f.status !== 'deleted')
    .map((f) => f.filePath);

  try {
    return await withIsolatedWorktree(
      {
        repoPath: params.repoPath,
        targetBranch: params.targetBranch,
        newRevision: params.newRevision,
        signal: params.signal,
      },
      async (ctx) => {
      const detectedNodeSubdirs: string[] = [];
      for (const sub of NODE_SUBDIRS) {
        const subAbs = sub ? path.join(ctx.workDir, sub) : ctx.workDir;
        if (
          fs.existsSync(path.join(subAbs, 'package.json')) ||
          fs.existsSync(path.join(subAbs, 'tsconfig.json'))
        ) {
          detectedNodeSubdirs.push(sub);
        }
      }

      const subDirsWithTsConfig = detectedNodeSubdirs.filter((sub) => {
        const subAbs = sub ? path.join(ctx.workDir, sub) : ctx.workDir;
        return fs.existsSync(path.join(subAbs, 'tsconfig.json'));
      });

      const nonRootNodeSubdirs = detectedNodeSubdirs.filter((s) => s !== '');
      const getFilesForSubdir = (list: string[], sub: string): string[] => {
        if (sub === '') {
          return list.filter(
            (fp) => !nonRootNodeSubdirs.some((other) => fp.startsWith(`${other}/`))
          );
        }
        return list.filter((fp) => fp.startsWith(`${sub}/`)).map((fp) => fp.slice(sub.length + 1));
      };

      const planned: PlannedCheck[] = [];
      const lockfileSkipMessage =
        'Lockfile alterado em relação à working tree; instale dependências manualmente para rodar checks Node neste branch.';

      // 1. Auto-detecção Node/TS por subdir
      for (const sub of detectedNodeSubdirs) {
        const subAbs = sub ? path.join(ctx.workDir, sub) : ctx.workDir;
        const pkg = readPackageJson(subAbs);
        const labelSuffix = sub ? ` (${sub})` : '';
        const idPrefix = sub ? `${sub}-` : '';

        const subChangedFiles = getFilesForSubdir(nonDeletedFiles, sub);
        const subScopeFiles = getFilesForSubdir([...scopeFiles], sub);
        const subChangedTsJs = subChangedFiles.filter(isTsOrJsFile);
        const hasAnyTsJsInDiff = nonDeletedFiles.some(isTsOrJsFile);

        // Typecheck (tsc)
        if (
          requestedKinds.includes('typecheck') &&
          fs.existsSync(path.join(subAbs, 'tsconfig.json')) &&
          (subScopeFiles.some(isTsOrJsFile) ||
            (subDirsWithTsConfig.length === 1 && hasAnyTsJsInDiff))
        ) {
          const tscBin = resolveLocalOrPathBinary('tsc', subAbs, ctx.workDir);
          const command = 'tsc --noEmit --pretty false';

          if (ctx.isolated && ctx.lockfileChanged) {
            planned.push({
              initial: {
                id: `${idPrefix}typecheck`,
                cwd: sub || '.',
                kind: 'typecheck',
                name: `TypeScript${labelSuffix}`,
                command,
                status: 'skipped',
                durationMs: 0,
                summary: lockfileSkipMessage,
                findings: [],
              },
              execute: async () => {},
            });
          } else if (!tscBin) {
            planned.push({
              initial: {
                id: `${idPrefix}typecheck`,
                cwd: sub || '.',
                kind: 'typecheck',
                name: `TypeScript${labelSuffix}`,
                command,
                status: 'skipped',
                durationMs: 0,
                summary: 'Compilador TypeScript (tsc) não encontrado em node_modules/.bin ou PATH.',
                findings: [],
              },
              execute: async () => {},
            });
          } else {
            planned.push({
              initial: {
                id: `${idPrefix}typecheck`,
                cwd: sub || '.',
                kind: 'typecheck',
                name: `TypeScript${labelSuffix}`,
                command,
                status: 'running',
                durationMs: 0,
                summary: 'Executando verificação de tipos TypeScript...',
                findings: [],
              },
              execute: async (entry) => {
                const res = await spawnControlledProcess({
                  bin: tscBin,
                  args: ['--noEmit', '--pretty', 'false'],
                  cwd: subAbs,
                  timeoutMs: TYPECHECK_TIMEOUT_MS,
                  signal: params.signal,
                  maxStdoutBytes: CHECK_MAX_OUTPUT_BYTES,
                  maxStderrBytes: CHECK_MAX_OUTPUT_BYTES,
                });
                entry.durationMs = res.durationMs;

                if (res.aborted && params.signal?.aborted) {
                  throw new DOMException('Aborted', 'AbortError');
                }
                if (res.timedOut) {
                  entry.status = 'error';
                  entry.summary = `TypeScript excedeu o limite de ${Math.round(TYPECHECK_TIMEOUT_MS / 1000)}s.`;
                  entry.outputSnippet = formatSnippet(res.stdout, res.stderr);
                  return;
                }
                if (res.outputExceeded) {
                  entry.status = 'error';
                  entry.summary = `Saída do tsc excedeu ${Math.round(res.outputExceeded.limit / 1024)} KB.`;
                  entry.outputSnippet = formatSnippet(res.stdout, res.stderr);
                  return;
                }
                if (res.spawnError) {
                  entry.status = res.spawnError.code === 'ENOENT' ? 'skipped' : 'error';
                  entry.summary =
                    res.spawnError.code === 'ENOENT'
                      ? 'Compilador TypeScript (tsc) não encontrado.'
                      : `Falha ao iniciar tsc: ${res.spawnError.message}`;
                  return;
                }

                const combined = `${res.stdout}\n${res.stderr}`;
                const parsed = parseTscOutput(combined, sub, scopeFiles);
                entry.findings = parsed.findings;
                entry.preExistingErrorsCount = parsed.preExistingErrorsCount;
                entry.outputSnippet = formatSnippet(res.stdout, res.stderr);

                if (res.exitCode === 0) {
                  entry.status = 'passed';
                  entry.summary = 'Nenhum erro de tipagem detectado.';
                } else if (parsed.findings.length > 0) {
                  entry.status = 'failed';
                  entry.summary = `${parsed.findings.length} erro(s) TS em arquivos do diff/blast radius.`;
                } else if (parsed.preExistingErrorsCount > 0) {
                  entry.status = 'passed';
                  entry.summary = `Sem erros no diff/blast radius (${parsed.preExistingErrorsCount} pré-existente(s) fora do escopo).`;
                } else {
                  entry.status = 'error';
                  entry.summary = `tsc encerrou com código ${res.exitCode ?? 'desconhecido'}.`;
                }
              },
            });
          }
        }

        // Lint (ESLint escopado aos arquivos alterados não-deletados)
        if (requestedKinds.includes('lint') && subChangedTsJs.length > 0) {
          const eslintBin = resolveLocalOrPathBinary('eslint', subAbs, ctx.workDir);
          const hasConfig = hasEslintConfig(subAbs, ctx.workDir, pkg);
          const command = `eslint --format json ${subChangedTsJs.join(' ')}`;

          if (ctx.isolated && ctx.lockfileChanged) {
            planned.push({
              initial: {
                id: `${idPrefix}lint`,
                cwd: sub || '.',
                kind: 'lint',
                name: `ESLint${labelSuffix}`,
                command,
                status: 'skipped',
                durationMs: 0,
                summary: lockfileSkipMessage,
                findings: [],
              },
              execute: async () => {},
            });
          } else if (!eslintBin || !hasConfig) {
            planned.push({
              initial: {
                id: `${idPrefix}lint`,
                cwd: sub || '.',
                kind: 'lint',
                name: `ESLint${labelSuffix}`,
                command,
                status: 'skipped',
                durationMs: 0,
                summary: !eslintBin
                  ? 'ESLint não encontrado em node_modules/.bin ou PATH.'
                  : 'Configuração do ESLint não encontrada neste projeto.',
                findings: [],
              },
              execute: async () => {},
            });
          } else {
            planned.push({
              initial: {
                id: `${idPrefix}lint`,
                cwd: sub || '.',
                kind: 'lint',
                name: `ESLint${labelSuffix}`,
                command,
                status: 'running',
                durationMs: 0,
                summary: `Analisando ${subChangedTsJs.length} arquivo(s) com ESLint...`,
                findings: [],
              },
              execute: async (entry) => {
                const res = await spawnControlledProcess({
                  bin: eslintBin,
                  args: ['--format', 'json', ...subChangedTsJs],
                  cwd: subAbs,
                  timeoutMs: LINT_TIMEOUT_MS,
                  signal: params.signal,
                  maxStdoutBytes: CHECK_MAX_OUTPUT_BYTES,
                  maxStderrBytes: CHECK_MAX_OUTPUT_BYTES,
                });
                entry.durationMs = res.durationMs;

                if (res.aborted && params.signal?.aborted) {
                  throw new DOMException('Aborted', 'AbortError');
                }
                if (res.timedOut) {
                  entry.status = 'error';
                  entry.summary = `ESLint excedeu o limite de ${Math.round(LINT_TIMEOUT_MS / 1000)}s.`;
                  entry.outputSnippet = formatSnippet(res.stdout, res.stderr);
                  return;
                }
                if (res.outputExceeded) {
                  entry.status = 'error';
                  entry.summary = `Saída do ESLint excedeu ${Math.round(res.outputExceeded.limit / 1024)} KB.`;
                  return;
                }
                if (res.spawnError) {
                  entry.status = res.spawnError.code === 'ENOENT' ? 'skipped' : 'error';
                  entry.summary =
                    res.spawnError.code === 'ENOENT'
                      ? 'ESLint não encontrado.'
                      : `Falha ao iniciar ESLint: ${res.spawnError.message}`;
                  return;
                }

                const parsed = parseEslintJsonOutput(res.stdout, ctx.workDir, scopeFiles);
                entry.findings = parsed.findings;
                entry.preExistingErrorsCount = parsed.preExistingErrorsCount;
                entry.outputSnippet = formatSnippet(res.stderr, '');

                if (res.exitCode === 0) {
                  entry.status = 'passed';
                  entry.summary =
                    parsed.findings.length > 0
                      ? `${parsed.findings.length} alerta(s) leve(s) em arquivos alterados.`
                      : 'Nenhum erro de lint nos arquivos alterados.';
                } else if (res.exitCode === 1 && parsed.findings.length > 0) {
                  entry.status = 'failed';
                  entry.summary = `${parsed.findings.length} problema(s) de lint nos arquivos alterados.`;
                } else if (res.exitCode === 1 && parsed.preExistingErrorsCount > 0) {
                  entry.status = 'passed';
                  entry.summary = `Sem erros no escopo (${parsed.preExistingErrorsCount} pré-existente(s) fora do escopo).`;
                } else {
                  entry.status = 'error';
                  entry.summary = `ESLint encerrou com código ${res.exitCode ?? 'desconhecido'}.`;
                  entry.outputSnippet = formatSnippet(res.stdout, res.stderr);
                }
              },
            });
          }
        }

        // Tests (opt-in explícito)
        if (requestedKinds.includes('test') && pkg) {
          const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
          const testScript = pkg.scripts?.test ?? '';
          const hasMeaningfulTestScript =
            Boolean(testScript.trim()) &&
            !testScript.includes('no test specified');

          const vitestBin = resolveLocalOrPathBinary('vitest', subAbs, ctx.workDir);
          const jestBin = resolveLocalOrPathBinary('jest', subAbs, ctx.workDir);
          const usesVitest = Boolean(vitestBin) && (Boolean(allDeps.vitest) || /\bvitest\b/.test(testScript));
          const usesJest = !usesVitest && Boolean(jestBin) && (Boolean(allDeps.jest) || /\bjest\b/.test(testScript));

          const relatedFiles = Array.from(new Set([...subChangedFiles, ...subScopeFiles])).filter((rel) =>
            fs.existsSync(path.join(subAbs, rel))
          );

          if (usesVitest || usesJest || hasMeaningfulTestScript) {
            let tool: 'vitest' | 'jest' | 'node-test' = 'node-test';
            let bin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
            let args: string[] = ['test'];
            let commandDesc = 'npm test';

            if (usesVitest && vitestBin) {
              tool = 'vitest';
              bin = vitestBin;
              args =
                relatedFiles.length > 0
                  ? ['run', '--related', ...relatedFiles, '--reporter=json', '--passWithNoTests']
                  : ['run', '--reporter=json', '--passWithNoTests'];
              commandDesc = `vitest ${args.join(' ')}`;
            } else if (usesJest && jestBin) {
              tool = 'jest';
              bin = jestBin;
              args =
                relatedFiles.length > 0
                  ? ['--findRelatedTests', ...relatedFiles, '--json', '--passWithNoTests']
                  : ['--json', '--passWithNoTests'];
              commandDesc = `jest ${args.join(' ')}`;
            }

            if (ctx.isolated && ctx.lockfileChanged) {
              planned.push({
                initial: {
                  id: `${idPrefix}test`,
                cwd: sub || '.',
                  kind: 'test',
                  name: `Testes${labelSuffix}`,
                  command: commandDesc,
                  status: 'skipped',
                  durationMs: 0,
                  summary: lockfileSkipMessage,
                  findings: [],
                },
                execute: async () => {},
              });
            } else {
              planned.push({
                initial: {
                  id: `${idPrefix}test`,
                cwd: sub || '.',
                  kind: 'test',
                  name: `Testes${labelSuffix}`,
                  command: commandDesc,
                  status: 'running',
                  durationMs: 0,
                  summary: 'Executando testes locais...',
                  findings: [],
                },
                execute: async (entry) => {
                  const res = await spawnControlledProcess({
                    bin,
                    args,
                    cwd: subAbs,
                    timeoutMs: TEST_TIMEOUT_MS,
                    signal: params.signal,
                    maxStdoutBytes: CHECK_MAX_OUTPUT_BYTES,
                    maxStderrBytes: CHECK_MAX_OUTPUT_BYTES,
                  });
                  entry.durationMs = res.durationMs;

                  if (res.aborted && params.signal?.aborted) {
                    throw new DOMException('Aborted', 'AbortError');
                  }
                  if (res.timedOut) {
                    entry.status = 'error';
                    entry.summary = `Testes excederam o limite de ${Math.round(TEST_TIMEOUT_MS / 1000)}s.`;
                    entry.outputSnippet = formatSnippet(res.stdout, res.stderr);
                    return;
                  }
                  if (res.outputExceeded) {
                    entry.status = 'error';
                    entry.summary = `Saída dos testes excedeu ${Math.round(res.outputExceeded.limit / 1024)} KB.`;
                    return;
                  }
                  if (res.spawnError) {
                    entry.status = res.spawnError.code === 'ENOENT' ? 'skipped' : 'error';
                    entry.summary =
                      res.spawnError.code === 'ENOENT'
                        ? `Runner de testes não encontrado (${bin}).`
                        : `Falha ao iniciar testes: ${res.spawnError.message}`;
                    return;
                  }

                  const parsed = parseTestFailureSummary(
                    tool,
                    res.stdout,
                    res.stderr,
                    res.exitCode,
                    scopeFiles
                  );
                  entry.findings = parsed.findings;
                  entry.summary = parsed.summary;
                  entry.outputSnippet = formatSnippet(res.stdout, res.stderr);
                  entry.status = res.exitCode === 0 ? 'passed' : 'failed';
                },
              });
            }
          }
        }
      }

      // 2. Auto-detecção Python (quando há arquivos .py no diff)
      const pyFiles = nonDeletedFiles.filter((fp) => fp.endsWith('.py'));
      const hasPyInDiff = params.files.some((fp) => fp.filePath.endsWith('.py'));

      if (hasPyInDiff && pyFiles.length > 0) {
        if (requestedKinds.includes('lint')) {
          const ruffBin = resolvePathBinary('ruff');
          const command = `ruff check --output-format json ${pyFiles.join(' ')}`;
          if (!ruffBin) {
            planned.push({
              initial: {
                id: 'python-lint',
                kind: 'lint',
                name: 'Ruff (Python)',
                command,
                status: 'skipped',
                durationMs: 0,
                summary: 'Ruff não encontrado no PATH.',
                findings: [],
              },
              execute: async () => {},
            });
          } else {
            planned.push({
              initial: {
                id: 'python-lint',
                kind: 'lint',
                name: 'Ruff (Python)',
                command,
                status: 'running',
                durationMs: 0,
                summary: `Analisando ${pyFiles.length} arquivo(s) Python com Ruff...`,
                findings: [],
              },
              execute: async (entry) => {
                const res = await spawnControlledProcess({
                  bin: ruffBin,
                  args: ['check', '--output-format', 'json', ...pyFiles],
                  cwd: ctx.workDir,
                  timeoutMs: LINT_TIMEOUT_MS,
                  signal: params.signal,
                  maxStdoutBytes: CHECK_MAX_OUTPUT_BYTES,
                  maxStderrBytes: CHECK_MAX_OUTPUT_BYTES,
                });
                entry.durationMs = res.durationMs;

                if (res.aborted && params.signal?.aborted) {
                  throw new DOMException('Aborted', 'AbortError');
                }
                if (res.timedOut) {
                  entry.status = 'error';
                  entry.summary = `Ruff excedeu o limite de ${Math.round(LINT_TIMEOUT_MS / 1000)}s.`;
                  entry.outputSnippet = formatSnippet(res.stdout, res.stderr);
                  return;
                }
                if (res.spawnError) {
                  entry.status = res.spawnError.code === 'ENOENT' ? 'skipped' : 'error';
                  entry.summary =
                    res.spawnError.code === 'ENOENT'
                      ? 'Ruff não encontrado no PATH.'
                      : `Falha ao iniciar Ruff: ${res.spawnError.message}`;
                  return;
                }

                const parsed = parseRuffJsonOutput(res.stdout, ctx.workDir, scopeFiles);
                entry.findings = parsed.findings;
                entry.preExistingErrorsCount = parsed.preExistingErrorsCount;
                entry.outputSnippet = formatSnippet(res.stderr, '');

                if (res.exitCode === 0) {
                  entry.status = 'passed';
                  entry.summary = 'Nenhum problema reportado pelo Ruff.';
                } else if (parsed.findings.length > 0) {
                  entry.status = 'failed';
                  entry.summary = `${parsed.findings.length} problema(s) apontado(s) pelo Ruff.`;
                } else if (parsed.preExistingErrorsCount > 0) {
                  entry.status = 'passed';
                  entry.summary = `Sem erros no escopo (${parsed.preExistingErrorsCount} pré-existente(s) fora do escopo).`;
                } else {
                  entry.status = 'error';
                  entry.summary = `Ruff encerrou com código ${res.exitCode ?? 'desconhecido'}.`;
                  entry.outputSnippet = formatSnippet(res.stdout, res.stderr);
                }
              },
            });
          }
        }

        if (requestedKinds.includes('typecheck')) {
          const mypyBin = resolvePathBinary('mypy');
          const command = `mypy --no-error-summary --show-column-numbers ${pyFiles.join(' ')}`;
          if (!mypyBin) {
            planned.push({
              initial: {
                id: 'python-typecheck',
                kind: 'typecheck',
                name: 'Mypy (Python)',
                command,
                status: 'skipped',
                durationMs: 0,
                summary: 'Mypy não encontrado no PATH.',
                findings: [],
              },
              execute: async () => {},
            });
          } else {
            planned.push({
              initial: {
                id: 'python-typecheck',
                kind: 'typecheck',
                name: 'Mypy (Python)',
                command,
                status: 'running',
                durationMs: 0,
                summary: `Executando Mypy em ${pyFiles.length} arquivo(s) Python...`,
                findings: [],
              },
              execute: async (entry) => {
                const res = await spawnControlledProcess({
                  bin: mypyBin,
                  args: ['--no-error-summary', '--show-column-numbers', ...pyFiles],
                  cwd: ctx.workDir,
                  timeoutMs: TYPECHECK_TIMEOUT_MS,
                  signal: params.signal,
                  maxStdoutBytes: CHECK_MAX_OUTPUT_BYTES,
                  maxStderrBytes: CHECK_MAX_OUTPUT_BYTES,
                });
                entry.durationMs = res.durationMs;

                if (res.aborted && params.signal?.aborted) {
                  throw new DOMException('Aborted', 'AbortError');
                }
                if (res.timedOut) {
                  entry.status = 'error';
                  entry.summary = `Mypy excedeu o limite de ${Math.round(TYPECHECK_TIMEOUT_MS / 1000)}s.`;
                  entry.outputSnippet = formatSnippet(res.stdout, res.stderr);
                  return;
                }
                if (res.spawnError) {
                  entry.status = res.spawnError.code === 'ENOENT' ? 'skipped' : 'error';
                  entry.summary =
                    res.spawnError.code === 'ENOENT'
                      ? 'Mypy não encontrado no PATH.'
                      : `Falha ao iniciar Mypy: ${res.spawnError.message}`;
                  return;
                }

                const parsed = parseMypyOutput(`${res.stdout}\n${res.stderr}`, scopeFiles);
                entry.findings = parsed.findings;
                entry.preExistingErrorsCount = parsed.preExistingErrorsCount;
                entry.outputSnippet = formatSnippet(res.stdout, res.stderr);

                if (res.exitCode === 0) {
                  entry.status = 'passed';
                  entry.summary = 'Nenhum erro de tipagem detectado pelo Mypy.';
                } else if (parsed.findings.length > 0) {
                  entry.status = 'failed';
                  entry.summary = `${parsed.findings.length} erro(s) de tipo reportado(s) pelo Mypy.`;
                } else if (parsed.preExistingErrorsCount > 0) {
                  entry.status = 'passed';
                  entry.summary = `Sem erros no escopo (${parsed.preExistingErrorsCount} pré-existente(s) fora do escopo).`;
                } else {
                  entry.status = 'error';
                  entry.summary = `Mypy encerrou com código ${res.exitCode ?? 'desconhecido'}.`;
                }
              },
            });
          }
        }

        if (requestedKinds.includes('test')) {
          const pytestBin = resolvePathBinary('pytest');
          const command = 'pytest -q --tb=short';
          if (!pytestBin) {
            planned.push({
              initial: {
                id: 'python-test',
                kind: 'test',
                name: 'Pytest (Python)',
                command,
                status: 'skipped',
                durationMs: 0,
                summary: 'Pytest não encontrado no PATH.',
                findings: [],
              },
              execute: async () => {},
            });
          } else {
            planned.push({
              initial: {
                id: 'python-test',
                kind: 'test',
                name: 'Pytest (Python)',
                command,
                status: 'running',
                durationMs: 0,
                summary: 'Executando testes Python com pytest...',
                findings: [],
              },
              execute: async (entry) => {
                const res = await spawnControlledProcess({
                  bin: pytestBin,
                  args: ['-q', '--tb=short'],
                  cwd: ctx.workDir,
                  timeoutMs: TEST_TIMEOUT_MS,
                  signal: params.signal,
                  maxStdoutBytes: CHECK_MAX_OUTPUT_BYTES,
                  maxStderrBytes: CHECK_MAX_OUTPUT_BYTES,
                });
                entry.durationMs = res.durationMs;

                if (res.aborted && params.signal?.aborted) {
                  throw new DOMException('Aborted', 'AbortError');
                }
                if (res.timedOut) {
                  entry.status = 'error';
                  entry.summary = `Pytest excedeu o limite de ${Math.round(TEST_TIMEOUT_MS / 1000)}s.`;
                  entry.outputSnippet = formatSnippet(res.stdout, res.stderr);
                  return;
                }
                if (res.spawnError) {
                  entry.status = res.spawnError.code === 'ENOENT' ? 'skipped' : 'error';
                  entry.summary =
                    res.spawnError.code === 'ENOENT'
                      ? 'Pytest não encontrado no PATH.'
                      : `Falha ao iniciar pytest: ${res.spawnError.message}`;
                  return;
                }

                const parsed = parseTestFailureSummary(
                  'pytest',
                  res.stdout,
                  res.stderr,
                  res.exitCode,
                  scopeFiles
                );
                entry.findings = parsed.findings;
                entry.summary = parsed.summary;
                entry.outputSnippet = formatSnippet(res.stdout, res.stderr);
                entry.status = res.exitCode === 0 ? 'passed' : 'failed';
              },
            });
          }
        }
      }

      // 3. Auditoria de Dependências (delta estruturado + npm audit opcional)
      if (requestedKinds.includes('dep_audit')) {
        planned.push({
          initial: {
            id: 'check-dep-audit',
            kind: 'dep_audit',
            name: 'Auditoria de Dependências',
            command: 'dependency-diff',
            status: 'running',
            durationMs: 0,
            summary: 'Auditando manifestos e dependências alteradas...',
            findings: [],
          },
          execute: async (entry) => {
            const auditResult = await runDependencyAudit({
              workDir: ctx.workDir,
              files: params.files,
              sources: params.sources,
              oldSources: params.oldSources,
              runNpmAudit: normalized.enabled,
              signal: params.signal,
            });
            Object.assign(entry, auditResult);
          },
        });
      }

      // 4. SAST Opcional (Semgrep) no worktree isolado
      if (requestedKinds.includes('sast')) {
        planned.push({
          initial: {
            id: 'check-sast',
            kind: 'sast',
            name: 'SAST (Semgrep)',
            command: 'semgrep --config auto --json --quiet',
            status: 'running',
            durationMs: 0,
            summary: 'Verificando análise estática de segurança (Semgrep)...',
            findings: [],
          },
          execute: async (entry) => {
            const sastResult = await runOptionalSastScan({
              workDir: ctx.workDir,
              files: params.files,
              signal: params.signal,
            });
            Object.assign(entry, sastResult);
          },
        });
      }

      if (planned.length === 0) {
        return earlyResults;
      }

      const results = planned.map((item) => ({ ...item.initial, cwd: item.initial.cwd ?? '.' }));
      const emitSnapshot = () => {
        params.onUpdate?.(
          [...earlyResults, ...results].map((item) => ({ ...item, findings: [...item.findings] }))
        );
      };

      emitSnapshot();

      for (let i = 0; i < planned.length; i++) {
        params.signal?.throwIfAborted();
        const entry = results[i];
        if (entry.status !== 'running') {
          continue;
        }

        try {
          await planned[i].execute(entry);
        } catch (err) {
          if (isAbortSignalError(err, params.signal)) {
            throw err;
          }
          entry.status = 'error';
          entry.summary =
            err instanceof Error
              ? `Erro inesperado ao executar check: ${err.message}`
              : 'Erro inesperado ao executar check.';
        }

        emitSnapshot();
      }

      return [...earlyResults, ...results];
    }
  );
  } catch (err) {
    if (isAbortSignalError(err, params.signal)) {
      throw err;
    }
    const fallbackError: QualityCheckResult = {
      id: 'quality-gates-setup',
      kind: worktreeKinds[0] ?? requestedKinds[0] ?? 'typecheck',
      name: 'Quality Gates',
      command: 'git worktree / quality checks',
      status: 'error',
      durationMs: 0,
      summary:
        err instanceof Error
          ? `Não foi possível preparar os quality gates locais: ${err.message}`
          : 'Não foi possível preparar os quality gates locais.',
      findings: [],
    };
    const combined = [...earlyResults, fallbackError];
    params.onUpdate?.(combined);
    return combined;
  }
}
