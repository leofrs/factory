import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { FileDiff } from '../types/review.js';
import {
  calculateShannonEntropy,
  maskSecretValue,
  parseSemgrepJsonOutput,
  runOptionalSastScan,
  scanDiffForSecrets,
} from './securityScanService.js';

describe('securityScanService - maskSecretValue & entropy', () => {
  it('mascara segredos longos, curtos e blocos PEM corretamente', () => {
    const aws = 'AKIA' + '1234567890ABCDEF';
    assert.equal(maskSecretValue(aws), 'AKIA****CDEF');
    assert.equal(maskSecretValue('short123'), '****');
    assert.equal(maskSecretValue('1234567890'), '****');
    assert.equal(
      maskSecretValue('-----BEGIN RSA PRIVATE KEY-----'),
      '[CHAVE PRIVADA REDIGIDA]'
    );
    assert.equal(
      maskSecretValue('-----BEGIN OPENSSH PRIVATE KEY-----'),
      '[CHAVE PRIVADA REDIGIDA]'
    );
  });

  it('calcula entropia de Shannon corretamente', () => {
    assert.equal(calculateShannonEntropy(''), 0);
    assert.equal(calculateShannonEntropy('aaaaaaaaaa'), 0);
    assert.ok(calculateShannonEntropy('xK9mP2vQ8wR5tY7uN3zB6cF4jH1dL0sA') >= 4.5);
  });
});

describe('securityScanService - scanDiffForSecrets', () => {
  it('detecta chaves sintéticas (AWS, GitHub, PEM, JWT, Postgres, Slack, Stripe, Google, alta entropia) e nunca vaza valor bruto', () => {
    const awsKey = 'AKIA' + 'IOSFODNN7EXAMPLE';
    const ghToken = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
    const pemHeader = '-----BEGIN RSA PRIVATE KEY-----';
    const jwtSecret =
      'eyJhbGciOiJIUzI1NiJ9.' + 'eyJzdWIiOiJ1c2VyXzEyMyJ9.' + 'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV';
    const pgPass = 'S3cr3tPr0dP4ssw0rd99!';
    const pgUri = `postgres://app_user:${pgPass}@db.internal:5432/prod`;
    const slackToken = 'xoxb-' + '1234567890-abcdef123456';
    const stripeKey = 'sk_live_' + '51Nx9K2eZvKYlo2C9aBcDeFgHiJkLmNo';
    const googleKey = 'AIza' + 'SyDaGmWKa4JsXZ-HjGw7ISLn_3namBGt123';
    const highEntropyVal = 'xK9mP2vQ8wR5tY7uN3zB6cF4jH1dL0sA';

    const files: FileDiff[] = [
      {
        filePath: 'backend/src/config/secrets.ts',
        status: 'modified',
        additions: 9,
        deletions: 0,
        lines: [
          { type: 'add', content: `export const AWS_KEY = "${awsKey}";`, newLineNumber: 10 },
          { type: 'add', content: `export const GH_TOKEN = "${ghToken}";`, newLineNumber: 11 },
          { type: 'add', content: `export const PEM = "${pemHeader}";`, newLineNumber: 12 },
          { type: 'add', content: `export const JWT = "${jwtSecret}";`, newLineNumber: 13 },
          { type: 'add', content: `export const DB_URL = "${pgUri}";`, newLineNumber: 14 },
          { type: 'add', content: `export const SLACK = "${slackToken}";`, newLineNumber: 15 },
          { type: 'add', content: `export const STRIPE = "${stripeKey}";`, newLineNumber: 16 },
          { type: 'add', content: `export const GOOGLE = "${googleKey}";`, newLineNumber: 17 },
          {
            type: 'add',
            content: `export const clientSecret = "${highEntropyVal}";`,
            newLineNumber: 18,
          },
        ],
      },
    ];

    const result = scanDiffForSecrets(files);

    assert.equal(result.id, 'check-secrets');
    assert.equal(result.kind, 'secrets');
    assert.equal(result.status, 'failed');
    assert.equal(result.findings.length, 9);

    for (const f of result.findings) {
      assert.equal(f.severity, 'critical');
      assert.equal(f.category, 'security');
      assert.equal(f.source, 'tool');
      assert.equal(f.confidence, 'high');
      assert.equal(f.toolName, 'secret-scanner');
      assert.equal(f.lineSide, 'new');
    }

    assert.deepEqual(
      result.findings.map((f) => f.ruleId),
      [
        'AWS_ACCESS_KEY',
        'GITHUB_TOKEN',
        'PEM_PRIVATE_KEY',
        'HARDCODED_JWT',
        'DB_CONNECTION_PASSWORD',
        'SLACK_TOKEN',
        'STRIPE_SECRET_KEY',
        'GOOGLE_API_KEY',
        'HIGH_ENTROPY_SECRET',
      ]
    );

    // Prova obrigatória de redação: nenhum valor bruto pode aparecer em lugar nenhum do resultado
    const serialized = JSON.stringify(result);
    for (const rawSecret of [
      awsKey,
      ghToken,
      pemHeader,
      jwtSecret,
      pgPass,
      pgUri,
      slackToken,
      stripeKey,
      googleKey,
      highEntropyVal,
    ]) {
      assert.equal(
        serialized.includes(rawSecret),
        false,
        `Segredo bruto vazou no payload serializado: ${rawSecret.slice(0, 6)}...`
      );
    }

    // Valores mascarados esperados estão presentes
    assert.ok(serialized.includes('AKIA****MPLE'));
    assert.ok(serialized.includes('[CHAVE PRIVADA REDIGIDA]'));
  });

  it('produz zero falsos positivos em UUIDs, hashes SHA, placeholders, URLs, linhas removidas e variáveis não-sensíveis', () => {
    const awsRemoved = 'AKIA' + 'REMOVEDKEY123456';
    const files: FileDiff[] = [
      {
        filePath: 'backend/src/utils/constants.ts',
        status: 'modified',
        additions: 9,
        deletions: 1,
        lines: [
          { type: 'remove', content: `const oldAws = "${awsRemoved}";`, oldLineNumber: 3 },
          { type: 'context', content: `const ctxKey = "AKIA1234567890CONTEXT";`, oldLineNumber: 4, newLineNumber: 4 },
          {
            type: 'add',
            content: 'const requestToken = "550e8400-e29b-41d4-a716-446655440000";',
            newLineNumber: 10,
          },
          {
            type: 'add',
            content: 'const digestSha1 = "2fd4e1c67a2d28fced849ee1bb76e7391b93eb12";',
            newLineNumber: 11,
          },
          {
            type: 'add',
            content:
              'const apiSecretHash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";',
            newLineNumber: 12,
          },
          {
            type: 'add',
            content: 'const apiKey = "your_api_key_placeholder_123456";',
            newLineNumber: 13,
          },
          {
            type: 'add',
            content: 'const dbUrl = "postgres://user:changeme@localhost:5432/app";',
            newLineNumber: 14,
          },
          {
            type: 'add',
            content: 'const dbUrlEnv = "postgres://user:${DB_PASS}@db.local:5432/app";',
            newLineNumber: 15,
          },
          {
            type: 'add',
            content: 'const authEndpoint = "https://auth.example.org/oauth2/v2/token";',
            newLineNumber: 16,
          },
          {
            type: 'add',
            content: 'const displayTitle = "xK9mP2vQ8wR5tY7uN3zB6cF4jH1dL0sA";',
            newLineNumber: 17,
          },
          {
            type: 'add',
            content: 'const runtimeToken = "process.env.SERVICE_AUTH_TOKEN_XYZ";',
            newLineNumber: 18,
          },
        ],
      },
    ];

    const result = scanDiffForSecrets(files);
    assert.equal(result.status, 'passed');
    assert.equal(result.findings.length, 0);
  });

  it('rebaixa severidade para medium em arquivos de teste e fixture e marca status passed', () => {
    const awsTest = 'AKIA' + 'TESTKEY123456789';
    const files: FileDiff[] = [
      {
        filePath: 'backend/src/auth.test.ts',
        status: 'modified',
        additions: 1,
        deletions: 0,
        lines: [{ type: 'add', content: `const mockKey = "${awsTest}";`, newLineNumber: 7 }],
      },
      {
        filePath: 'backend/tests/fixtures/payload.json',
        status: 'added',
        additions: 1,
        deletions: 0,
        lines: [{ type: 'add', content: `{"api_secret": "xK9mP2vQ8wR5tY7uN3zB6cF4jH1dL0sA"}`, newLineNumber: 1 }],
      },
    ];

    const result = scanDiffForSecrets(files);
    assert.equal(result.status, 'passed');
    assert.equal(result.findings.length, 2);
    for (const f of result.findings) {
      assert.equal(f.severity, 'medium');
      assert.ok(f.explanation.toLowerCase().includes('teste/fixture'));
    }
    assert.equal(JSON.stringify(result).includes(awsTest), false);
  });
});

describe('securityScanService - Semgrep SAST', () => {
  it('parseSemgrepJsonOutput mapeia severidades e filtra por scopeFiles', () => {
    const json = JSON.stringify({
      results: [
        {
          check_id: 'javascript.express.security.audit.xss.direct-response-write',
          path: '/tmp/wt/src/routes.ts',
          start: { line: 42, col: 5 },
          extra: {
            message: 'Reflected XSS via res.send.',
            severity: 'ERROR',
            metadata: { cwe: ['CWE-79'], fix: 'Sanitize HTML output.' },
          },
        },
        {
          check_id: 'javascript.lang.security.audit.unsafe-regex',
          path: '/tmp/wt/src/other.ts',
          start: { line: 12, col: 1 },
          extra: {
            message: 'Out of scope finding.',
            severity: 'WARNING',
          },
        },
      ],
    });

    const findings = parseSemgrepJsonOutput(json, '/tmp/wt', new Set(['src/routes.ts']));
    assert.equal(findings.length, 1);
    assert.equal(findings[0].filePath, 'src/routes.ts');
    assert.equal(findings[0].lineNumber, 42);
    assert.equal(findings[0].severity, 'high');
    assert.equal(findings[0].category, 'security');
    assert.equal(findings[0].source, 'tool');
    assert.equal(findings[0].confidence, 'high');
    assert.equal(findings[0].toolName, 'semgrep');
    assert.equal(findings[0].ruleId, 'javascript.express.security.audit.xss.direct-response-write');
    assert.equal(findings[0].lineSide, 'new');
  });

  it('degrada graciosamente para skipped quando Semgrep não está instalado', async () => {
    const result = await runOptionalSastScan({
      workDir: '/tmp/fake',
      files: [{ filePath: 'src/app.ts', status: 'modified', additions: 1, deletions: 0, lines: [] }],
      _detectTools: async () => ({
        semgrep: { installed: false, binary: null, resolvedPath: null, version: null },
        gitleaks: { installed: false, binary: null, resolvedPath: null, version: null },
      }),
    });

    assert.equal(result.id, 'check-sast');
    assert.equal(result.kind, 'sast');
    assert.equal(result.status, 'skipped');
    assert.deepEqual(result.findings, []);
  });

  it('degrada graciosamente quando Semgrep falha offline e reporta failed quando encontra ERROR', async () => {
    const files: FileDiff[] = [
      { filePath: 'src/app.ts', status: 'modified', additions: 1, deletions: 0, lines: [] },
    ];
    const mockTools = async () => ({
      semgrep: {
        installed: true,
        binary: 'semgrep',
        resolvedPath: '/usr/local/bin/semgrep',
        version: '1.80.0',
      },
      gitleaks: { installed: false, binary: null, resolvedPath: null, version: null },
    });

    const offlineRes = await runOptionalSastScan({
      workDir: '/tmp/fake',
      files,
      _detectTools: mockTools,
      _spawnProcess: async () => ({
        stdout: '',
        stderr: 'ConnectionError: Failed to download config (ENOTFOUND semgrep.dev)',
        exitCode: 2,
        signal: null,
        durationMs: 120,
        timedOut: false,
        aborted: false,
      }),
    });
    assert.equal(offlineRes.status, 'skipped');
    assert.deepEqual(offlineRes.findings, []);

    const vulnRes = await runOptionalSastScan({
      workDir: '/tmp/fake',
      files,
      _detectTools: mockTools,
      _spawnProcess: async () => ({
        stdout: JSON.stringify({
          results: [
            {
              check_id: 'ts.security.sql-injection',
              path: '/tmp/fake/src/app.ts',
              start: { line: 19, col: 3 },
              extra: { message: 'Possible SQL injection.', severity: 'ERROR' },
            },
          ],
        }),
        stderr: '',
        exitCode: 0,
        signal: null,
        durationMs: 250,
        timedOut: false,
        aborted: false,
      }),
    });

    assert.equal(vulnRes.status, 'failed');
    assert.equal(vulnRes.findings.length, 1);
    assert.equal(vulnRes.findings[0].toolName, 'semgrep');
    assert.equal(vulnRes.findings[0].severity, 'high');
  });
});
