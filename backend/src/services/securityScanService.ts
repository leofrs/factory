import fs from 'fs';
import path from 'path';
import type { CodeFinding, FileDiff, QualityCheckResult, Severity } from '../types/review.js';
import { detectSecurityTools } from './cli/detector.js';
import { stripAnsi } from './cli/jsonParser.js';
import { spawnControlledProcess } from './cli/runner.js';

const SAST_TIMEOUT_MS = 60_000;
const SAST_MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const MAX_SNIPPET_CHARS = 4096;

const TEST_FIXTURE_DIR_PATTERN = /(^|\/)(__tests__|tests?|fixtures?|mocks?|stories)\//i;
const TEST_FIXTURE_FILE_PATTERN = /\.(test|spec|stories)\.[^.]+$/i;

const PEM_HEADER_PATTERN = /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/;
const PEM_ANY_PRIVATE_KEY_PATTERN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i;

const SENSITIVE_VAR_NAME_PATTERN =
  /(?:secret|token|apikey|api_key|password|passwd|private_key|privatekey|auth_token|authtoken|access_key|accesskey|client_secret|clientsecret)/i;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PURE_HEX_HASH_PATTERN = /^(?:[0-9a-f]{32}|[0-9a-f]{40}|[0-9a-f]{64})$/i;
const URL_WITHOUT_CREDENTIALS_PATTERN = /^(?:https?|wss?|ftp):\/\/[^\s@]+$/i;
const ENTROPY_PLACEHOLDER_PATTERN =
  /(?:example|dummy|placeholder|your[_-]|changeme|xxxx|test_only|sample[_-]|fake[_-])/i;
const ENV_REF_PATTERN = /(?:process\.env\.|os\.environ|os\.getenv)/i;

const CONNECTION_PASSWORD_PLACEHOLDER_PATTERN =
  /^(?:\$\{.*\}|<.*>|\{\{.*\}\}|pass|password|pwd|changeme|localhost|example|dummy|placeholder|secret|test|none|null|x+|\*+)$/i;

const CODE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.go',
  '.java',
  '.rb',
  '.php',
  '.rs',
  '.cs',
  '.c',
  '.cpp',
  '.cc',
  '.h',
  '.hpp',
  '.kt',
  '.swift',
  '.scala',
  '.sh',
  '.bash',
  '.sql',
  '.tf',
  '.yaml',
  '.yml',
]);

const SEMGREP_NETWORK_ERROR_PATTERN =
  /(?:ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|ENETUNREACH|ConnectionError|Failed to download|urlopen error|certificate verify failed|network is unreachable)/i;

interface DeterministicSecretRule {
  ruleId: string;
  label: string;
  regex: RegExp;
  extractSecret?: (match: RegExpExecArray) => string;
  shouldIgnore?: (match: RegExpExecArray, secretValue: string) => boolean;
}

const DETERMINISTIC_SECRET_RULES: DeterministicSecretRule[] = [
  {
    ruleId: 'AWS_ACCESS_KEY',
    label: 'Chave de acesso AWS',
    regex: /\b(AKIA|ASIA)[0-9A-Z]{16}\b/g,
  },
  {
    ruleId: 'GITHUB_TOKEN',
    label: 'Token GitHub (clássico)',
    regex: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g,
  },
  {
    ruleId: 'GITHUB_TOKEN',
    label: 'Token GitHub (fine-grained PAT)',
    regex: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g,
  },
  {
    ruleId: 'PEM_PRIVATE_KEY',
    label: 'Chave privada PEM',
    regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g,
  },
  {
    ruleId: 'SLACK_TOKEN',
    label: 'Token Slack',
    regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g,
  },
  {
    ruleId: 'STRIPE_SECRET_KEY',
    label: 'Chave secreta Stripe',
    regex: /\bsk_(?:live|test)_[0-9a-zA-Z]{24,}\b/g,
  },
  {
    ruleId: 'GOOGLE_API_KEY',
    label: 'Chave de API Google',
    regex: /\bAIza[0-9A-Za-z\-_]{35}\b/g,
  },
  {
    ruleId: 'HARDCODED_JWT',
    label: 'Token JWT hardcoded',
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  },
  {
    ruleId: 'DB_CONNECTION_PASSWORD',
    label: 'Senha embutida em string de conexão',
    regex:
      /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|amqp):\/\/[^:\s/'"]+:([^@\s/'"]{3,})@/gi,
    extractSecret: (match) => match[1] ?? match[0],
    shouldIgnore: (_match, password) => {
      if (password.includes('${') || password.includes('{{')) return true;
      if (CONNECTION_PASSWORD_PLACEHOLDER_PATTERN.test(password)) return true;
      if (/^(?:example|dummy|placeholder|changeme|your_|test_only)/i.test(password)) return true;
      return false;
    },
  },
];

function toPosix(p: string): string {
  return p.replaceAll('\\', '/');
}

function isTestOrFixtureFile(filePath: string): boolean {
  const normalized = toPosix(filePath);
  return TEST_FIXTURE_DIR_PATTERN.test(normalized) || TEST_FIXTURE_FILE_PATTERN.test(normalized);
}

/**
 * Mascara um segredo mantendo no máximo os primeiros 4 e últimos 4 caracteres
 * (ou `****` quando curto <= 10 chars). Blocos PEM retornam `[CHAVE PRIVADA REDIGIDA]`.
 */
export function maskSecretValue(raw: string): string {
  const trimmed = raw.trim();
  if (PEM_ANY_PRIVATE_KEY_PATTERN.test(trimmed) || PEM_HEADER_PATTERN.test(trimmed)) {
    return '[CHAVE PRIVADA REDIGIDA]';
  }
  if (trimmed.length <= 10) {
    return '****';
  }
  return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`;
}

/**
 * Calcula a entropia de Shannon (em bits por caractere) de uma string.
 */
export function calculateShannonEntropy(str: string): number {
  if (!str || str.length === 0) return 0;

  const counts = new Map<string, number>();
  for (const ch of str) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }

  const len = str.length;
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / len;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function extractStringAssignments(lineContent: string): Array<{ varName: string; value: string }> {
  const results: Array<{ varName: string; value: string }> = [];
  const seenValues = new Set<string>();

  const patterns = [
    // Atribuições com '=' (inclui opcional type annotation TS)
    /(?:^|[\s,{;])(?:(?:export|const|let|var|readonly|private|public|protected|static)\s+)*['"]?([A-Za-z_$][A-Za-z0-9_$-]*)['"]?(?:\s*:\s*[^=:\n]{1,40})?\s*=\s*(['"`])([^\s'"`]{20,256})\2/g,
    // Pares chave: valor (JSON, objetos JS/TS, YAML)
    /(?:^|[\s,{;])['"]?([A-Za-z_$][A-Za-z0-9_$-]*)['"]?\s*:\s*(['"`])([^\s'"`]{20,256})\2/g,
  ];

  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(lineContent)) !== null) {
      const varName = match[1] ?? '';
      const value = match[3] ?? '';
      if (!varName || !value) continue;
      const dedupKey = `${varName}::${value}`;
      if (seenValues.has(dedupKey)) continue;
      seenValues.add(dedupKey);
      results.push({ varName, value });
    }
  }

  return results;
}

function isFalsePositiveHighEntropyValue(value: string): boolean {
  if (value.length < 20 || value.length > 256) return true;
  if (/\s/.test(value)) return true;
  if (value.includes('${') || value.includes('{{')) return true;
  if (ENV_REF_PATTERN.test(value)) return true;
  if (UUID_PATTERN.test(value)) return true;
  if (PURE_HEX_HASH_PATTERN.test(value)) return true;
  if (URL_WITHOUT_CREDENTIALS_PATTERN.test(value)) return true;
  if (ENTROPY_PLACEHOLDER_PATTERN.test(value)) return true;
  if (/^<[^>]+>$/.test(value)) return true;
  return false;
}

/**
 * Scanner determinístico em memória (zero dependências externas) que verifica
 * apenas linhas adicionadas (`line.type === 'add'`) em busca de segredos e
 * credenciais hardcoded, sempre mascarando os valores encontrados.
 */
export function scanDiffForSecrets(files: FileDiff[]): QualityCheckResult {
  const startedAt = Date.now();
  const findings: CodeFinding[] = [];
  const snippetLines: string[] = [];

  for (const file of files) {
    if (file.status === 'deleted') continue;

    const isTestFixture = isTestOrFixtureFile(file.filePath);
    const severity: Severity = isTestFixture ? 'medium' : 'critical';

    for (const line of file.lines) {
      if (line.type !== 'add') continue;
      const lineNumber = Math.max(1, line.newLineNumber ?? 1);
      const content = line.content;
      const matchedSecretsOnLine = new Set<string>();

      for (const rule of DETERMINISTIC_SECRET_RULES) {
        rule.regex.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = rule.regex.exec(content)) !== null) {
          const rawSecret = rule.extractSecret ? rule.extractSecret(match) : match[0];
          if (!rawSecret) continue;
          if (rule.shouldIgnore?.(match, rawSecret)) continue;
          if (matchedSecretsOnLine.has(rawSecret)) continue;

          matchedSecretsOnLine.add(rawSecret);
          const masked = maskSecretValue(rawSecret);
          const testNote = isTestFixture
            ? ' Detectado em arquivo de teste/fixture (severidade rebaixada de critical para medium).'
            : '';

          findings.push({
            id: `secret-${findings.length + 1}`,
            filePath: file.filePath,
            lineNumber,
            lineSide: 'new',
            severity,
            category: 'security',
            source: 'tool',
            confidence: 'high',
            toolName: 'secret-scanner',
            ruleId: rule.ruleId,
            title: `${rule.label} hardcoded (${masked})`,
            explanation: `Detectada possível credencial do tipo "${rule.label}" (${masked}) na linha adicionada ${lineNumber}.${testNote}`,
            suggestion:
              'Remova o segredo do código-fonte, revogue/rotacione a credencial exposta e carregue via variável de ambiente ou cofre de segredos.',
          });

          snippetLines.push(
            `${file.filePath}:${lineNumber} [${severity}] ${rule.ruleId}: ${masked}`
          );
        }
      }

      // Detector de alta entropia apenas em atribuições de variáveis com nome sensível
      const assignments = extractStringAssignments(content);
      for (const { varName, value } of assignments) {
        if (!SENSITIVE_VAR_NAME_PATTERN.test(varName)) continue;
        if (matchedSecretsOnLine.has(value)) continue;
        if (isFalsePositiveHighEntropyValue(value)) continue;
        if (calculateShannonEntropy(value) < 4.5) continue;

        matchedSecretsOnLine.add(value);
        const masked = maskSecretValue(value);
        const testNote = isTestFixture
          ? ' Detectado em arquivo de teste/fixture (severidade rebaixada de critical para medium).'
          : '';

        findings.push({
          id: `secret-${findings.length + 1}`,
          filePath: file.filePath,
          lineNumber,
          lineSide: 'new',
          severity,
          category: 'security',
          source: 'tool',
          confidence: 'high',
          toolName: 'secret-scanner',
          ruleId: 'HIGH_ENTROPY_SECRET',
          title: `Possível segredo de alta entropia em "${varName}" (${masked})`,
          explanation: `A variável/chave sensível "${varName}" recebeu uma string literal de alta entropia (${masked}) na linha adicionada ${lineNumber}.${testNote}`,
          suggestion:
            'Substitua o valor literal por referência a variável de ambiente (ex.: process.env) e rotacione a chave se for real.',
        });

        snippetLines.push(
          `${file.filePath}:${lineNumber} [${severity}] HIGH_ENTROPY_SECRET (${varName}): ${masked}`
        );
      }
    }
  }

  const criticalCount = findings.filter((f) => f.severity === 'critical').length;
  const hasCritical = criticalCount > 0;

  let summary = 'Nenhum segredo ou credencial hardcoded detectado no diff.';
  if (hasCritical) {
    summary = `${criticalCount} segredo(s) crítico(s) detectado(s) no diff.`;
  } else if (findings.length > 0) {
    summary = `${findings.length} possível(is) segredo(s) detectado(s) apenas em arquivo(s) de teste/fixture.`;
  }

  const rawSnippet = snippetLines.join('\n').trim();
  const outputSnippet = rawSnippet
    ? rawSnippet.length <= MAX_SNIPPET_CHARS
      ? rawSnippet
      : `${rawSnippet.slice(0, MAX_SNIPPET_CHARS - 16)}\n... [truncado]`
    : undefined;

  return {
    id: 'check-secrets',
    kind: 'secrets',
    name: 'Secret Scanner',
    command: 'built-in secret-scanner',
    status: hasCritical ? 'failed' : 'passed',
    durationMs: Date.now() - startedAt,
    summary,
    ...(outputSnippet ? { outputSnippet } : {}),
    findings,
  };
}

function normalizeSastRepoPath(rawPath: string, workDir: string): string {
  let clean = toPosix(rawPath.trim());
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
        const realWork = fs.realpathSync(workDir);
        const realTarget = fs.existsSync(rawPath) ? fs.realpathSync(rawPath) : rawPath;
        rel = toPosix(path.relative(realWork, realTarget));
      } catch {
        // Mantém rel original
      }
    }
    clean = rel;
  }

  return clean.replace(/^\.\//, '');
}

function parseJsonObjectSafe<T>(rawText: string): T | null {
  const clean = stripAnsi(rawText).trim();
  if (!clean) return null;

  try {
    return JSON.parse(clean) as T;
  } catch {
    const startIdx = clean.indexOf('{');
    const endIdx = clean.lastIndexOf('}');
    if (startIdx !== -1 && endIdx > startIdx) {
      try {
        return JSON.parse(clean.slice(startIdx, endIdx + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

interface SemgrepOutputPayload {
  results?: Array<{
    check_id?: string;
    path?: string;
    start?: { line?: number; col?: number };
    extra?: {
      message?: string;
      severity?: string;
      fix?: string;
      metadata?: {
        cwe?: string | string[];
        owasp?: string | string[];
        fix?: string;
      };
    };
  }>;
}

function mapSemgrepSeverity(rawSeverity?: string): Severity {
  const upper = (rawSeverity ?? '').trim().toUpperCase();
  if (upper === 'CRITICAL') return 'critical';
  if (upper === 'ERROR') return 'high';
  if (upper === 'INFO') return 'low';
  return 'medium';
}

/**
 * Converte a saída JSON do Semgrep (`semgrep --config auto --json --quiet`) em `CodeFinding[]`.
 */
export function parseSemgrepJsonOutput(
  jsonText: string,
  workDir: string,
  scopeFiles?: ReadonlySet<string>
): CodeFinding[] {
  const parsed = parseJsonObjectSafe<SemgrepOutputPayload>(jsonText);
  if (!parsed || !Array.isArray(parsed.results)) {
    return [];
  }

  const findings: CodeFinding[] = [];
  for (const item of parsed.results) {
    if (!item?.path) continue;
    const filePath = normalizeSastRepoPath(item.path, workDir);
    if (scopeFiles && scopeFiles.size > 0 && !scopeFiles.has(filePath)) {
      continue;
    }

    const ruleId = item.check_id?.trim() || 'semgrep';
    const severity = mapSemgrepSeverity(item.extra?.severity);
    const lineNumber = Math.max(1, Number(item.start?.line ?? 1));
    const message = (item.extra?.message ?? `Regra SAST "${ruleId}" acionada pelo Semgrep.`).trim();

    const metadataParts: string[] = [];
    const cwe = item.extra?.metadata?.cwe;
    if (Array.isArray(cwe) && cwe.length > 0) metadataParts.push(cwe.join(', '));
    else if (typeof cwe === 'string' && cwe.trim()) metadataParts.push(cwe.trim());

    const owasp = item.extra?.metadata?.owasp;
    if (Array.isArray(owasp) && owasp.length > 0) metadataParts.push(owasp.join(', '));
    else if (typeof owasp === 'string' && owasp.trim()) metadataParts.push(owasp.trim());

    const metaSuffix = metadataParts.length > 0 ? ` [${metadataParts.join(' | ')}]` : '';
    const fixText = item.extra?.fix?.trim() || item.extra?.metadata?.fix?.trim();

    findings.push({
      id: `semgrep-${findings.length + 1}`,
      filePath,
      lineNumber,
      lineSide: 'new',
      severity,
      category: 'security',
      source: 'tool',
      confidence: 'high',
      toolName: 'semgrep',
      ruleId,
      title: `${ruleId}: ${message.length > 100 ? `${message.slice(0, 97)}...` : message}`,
      explanation: `${message}${metaSuffix}`,
      suggestion: fixText
        ? `Sugestão Semgrep: ${fixText}`
        : `Revise e corrija a vulnerabilidade apontada pela regra "${ruleId}".`,
    });
  }

  return findings;
}

function isEligibleSastFile(
  filePath: string,
  workDir: string,
  verifyExistsOnDisk: boolean
): boolean {
  const ext = path.posix.extname(toPosix(filePath)).toLowerCase();
  if (!CODE_EXTENSIONS.has(ext)) return false;
  return verifyExistsOnDisk ? fs.existsSync(path.join(workDir, filePath)) : true;
}

function formatSastSnippet(stdout: string, stderr: string): string | undefined {
  const combined = stripAnsi([stdout, stderr].filter((s) => s.trim().length > 0).join('\n')).trim();
  if (!combined) return undefined;
  if (combined.length <= MAX_SNIPPET_CHARS) return combined;
  return `${combined.slice(0, MAX_SNIPPET_CHARS - 16)}\n... [truncado]`;
}

/**
 * Executa SAST opcional via Semgrep quando instalado no PATH local, degradando
 * graciosamente para `skipped` quando ausente ou indisponível offline.
 */
export async function runOptionalSastScan(params: {
  workDir: string;
  files: FileDiff[];
  signal?: AbortSignal;
  _detectTools?: typeof detectSecurityTools;
  _spawnProcess?: typeof spawnControlledProcess;
}): Promise<QualityCheckResult> {
  params.signal?.throwIfAborted();
  const detectTools = params._detectTools ?? detectSecurityTools;
  const spawnProcess = params._spawnProcess ?? spawnControlledProcess;

  const tools = await detectTools();
  params.signal?.throwIfAborted();

  if (!tools.semgrep.installed || !tools.semgrep.resolvedPath) {
    return {
      id: 'check-sast',
      kind: 'sast',
      name: 'SAST (Semgrep)',
      command: 'semgrep --config auto --json --quiet',
      status: 'skipped',
      durationMs: 0,
      summary: 'Semgrep não encontrado no PATH local (opcional).',
      findings: [],
    };
  }

  const verifyExistsOnDisk = !params._spawnProcess;
  const targetFiles = params.files
    .filter((f) => f.status !== 'deleted')
    .map((f) => f.filePath)
    .filter((fp) => isEligibleSastFile(fp, params.workDir, verifyExistsOnDisk));

  if (targetFiles.length === 0) {
    return {
      id: 'check-sast',
      kind: 'sast',
      name: 'SAST (Semgrep)',
      command: 'semgrep --config auto --json --quiet',
      status: 'skipped',
      durationMs: 0,
      summary: 'Nenhum arquivo de código alterado elegível para análise SAST.',
      findings: [],
    };
  }

  const args = ['--config', 'auto', '--json', '--quiet', ...targetFiles];
  const command = `semgrep ${args.join(' ')}`;

  const res = await spawnProcess({
    bin: tools.semgrep.resolvedPath,
    args,
    cwd: params.workDir,
    timeoutMs: SAST_TIMEOUT_MS,
    maxStdoutBytes: SAST_MAX_OUTPUT_BYTES,
    maxStderrBytes: SAST_MAX_OUTPUT_BYTES,
    signal: params.signal,
  });

  if (res.aborted && params.signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  if (res.timedOut) {
    return {
      id: 'check-sast',
      kind: 'sast',
      name: 'SAST (Semgrep)',
      command,
      status: 'skipped',
      durationMs: res.durationMs,
      summary: `Semgrep excedeu o limite de ${Math.round(SAST_TIMEOUT_MS / 1000)}s (ignorado graciosamente).`,
      outputSnippet: formatSastSnippet(res.stdout, res.stderr),
      findings: [],
    };
  }

  if (res.outputExceeded) {
    return {
      id: 'check-sast',
      kind: 'sast',
      name: 'SAST (Semgrep)',
      command,
      status: 'skipped',
      durationMs: res.durationMs,
      summary: `Saída do Semgrep excedeu ${Math.round(res.outputExceeded.limit / 1024)} KB.`,
      findings: [],
    };
  }

  if (res.spawnError) {
    return {
      id: 'check-sast',
      kind: 'sast',
      name: 'SAST (Semgrep)',
      command,
      status: 'skipped',
      durationMs: res.durationMs,
      summary:
        res.spawnError.code === 'ENOENT'
          ? 'Semgrep não encontrado no PATH local (opcional).'
          : `Semgrep indisponível: ${res.spawnError.message}`,
      findings: [],
    };
  }

  const scopeFiles = new Set(targetFiles);
  const parsedPayload = parseJsonObjectSafe<SemgrepOutputPayload>(res.stdout);
  if (!parsedPayload) {
    const combinedErr = `${res.stderr}\n${res.stdout}`;
    if (SEMGREP_NETWORK_ERROR_PATTERN.test(combinedErr)) {
      return {
        id: 'check-sast',
        kind: 'sast',
        name: 'SAST (Semgrep)',
        command,
        status: 'skipped',
        durationMs: res.durationMs,
        summary: 'Semgrep não conseguiu baixar regras (--config auto) em modo offline (ignorado).',
        outputSnippet: formatSastSnippet('', res.stderr),
        findings: [],
      };
    }

    return {
      id: 'check-sast',
      kind: 'sast',
      name: 'SAST (Semgrep)',
      command,
      status: res.exitCode === 0 ? 'passed' : 'skipped',
      durationMs: res.durationMs,
      summary:
        res.exitCode === 0
          ? 'Semgrep concluído sem achados.'
          : `Semgrep encerrou com código ${res.exitCode ?? 'desconhecido'} sem JSON válido.`,
      outputSnippet: formatSastSnippet(res.stdout, res.stderr),
      findings: [],
    };
  }

  const findings = parseSemgrepJsonOutput(res.stdout, params.workDir, scopeFiles);
  const hasHighOrCritical = findings.some(
    (f) => f.severity === 'high' || f.severity === 'critical'
  );

  return {
    id: 'check-sast',
    kind: 'sast',
    name: 'SAST (Semgrep)',
    command,
    status: hasHighOrCritical ? 'failed' : 'passed',
    durationMs: res.durationMs,
    summary:
      findings.length === 0
        ? 'Nenhum achado SAST reportado pelo Semgrep nos arquivos alterados.'
        : `${findings.length} achado(s) SAST reportado(s) pelo Semgrep.`,
    ...(findings.length > 0 ? { outputSnippet: formatSastSnippet('', res.stderr) } : {}),
    findings,
  };
}
