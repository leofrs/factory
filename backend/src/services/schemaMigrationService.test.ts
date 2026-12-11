import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { FileDiff, QualityCheckResult } from '../types/review.js';
import { runLocalQualityChecks, DEFAULT_STATIC_CHECK_KINDS } from './checksService.js';
import { isSchemaOrMigrationFile, scanSchemaMigrations } from './schemaMigrationService.js';
import { computeReviewVerdict } from './verdictService.js';

describe('schemaMigrationService - isSchemaOrMigrationFile', () => {
  it('casa SQL, Prisma, migrations, OpenAPI/Swagger, GraphQL e Protobuf', () => {
    assert.equal(isSchemaOrMigrationFile('db/init.sql'), true);
    assert.equal(isSchemaOrMigrationFile('prisma/schema.prisma'), true);
    assert.equal(isSchemaOrMigrationFile('backend/prisma/schema.prisma'), true);
    assert.equal(isSchemaOrMigrationFile('db/migrations/20260101_init.sql'), true);
    assert.equal(isSchemaOrMigrationFile('src/db/migrations/002_add_users.ts'), true);
    assert.equal(isSchemaOrMigrationFile('docs/openapi.yaml'), true);
    assert.equal(isSchemaOrMigrationFile('openapi.json'), true);
    assert.equal(isSchemaOrMigrationFile('api/swagger.yml'), true);
    assert.equal(isSchemaOrMigrationFile('graphql/schema.graphql'), true);
    assert.equal(isSchemaOrMigrationFile('schema/users.gql'), true);
    assert.equal(isSchemaOrMigrationFile('proto/orders.proto'), true);

    assert.equal(isSchemaOrMigrationFile('src/services/userService.ts'), false);
    assert.equal(isSchemaOrMigrationFile('README.md'), false);
  });
});

describe('schemaMigrationService - scanSchemaMigrations (SQL)', () => {
  it('detecta DROP TABLE, DROP COLUMN, TRUNCATE, ADD COLUMN NOT NULL (single e multi-linha) e CREATE INDEX sem CONCURRENTLY', () => {
    const files: FileDiff[] = [
      {
        filePath: 'db/migrations/001_alter.sql',
        status: 'modified',
        additions: 14,
        deletions: 0,
        lines: [
          { type: 'header', content: '@@ -1,2 +1,16 @@' },
          { type: 'add', content: '-- DROP TABLE comentario_ignorado;', newLineNumber: 1 },
          { type: 'add', content: '/* TRUNCATE comentario_bloco; */', newLineNumber: 2 },
          { type: 'add', content: 'DROP TABLE legacy_sessions;', newLineNumber: 3 },
          { type: 'add', content: 'ALTER TABLE users DROP COLUMN legacy_flag;', newLineNumber: 4 },
          { type: 'add', content: 'TRUNCATE audit_logs;', newLineNumber: 5 },
          { type: 'add', content: 'ALTER TABLE orders ADD COLUMN org_id UUID NOT NULL;', newLineNumber: 6 },
          { type: 'add', content: 'ALTER TABLE invoices', newLineNumber: 7 },
          { type: 'add', content: '  ADD COLUMN tenant_id INT', newLineNumber: 8 },
          { type: 'add', content: '  NOT NULL;', newLineNumber: 9 },
          { type: 'add', content: 'ALTER TABLE accounts', newLineNumber: 10 },
          { type: 'add', content: '  ADD COLUMN status TEXT NOT NULL', newLineNumber: 11 },
          { type: 'add', content: "  DEFAULT 'active';", newLineNumber: 12 },
          { type: 'add', content: 'CREATE INDEX idx_orders_org ON orders(org_id);', newLineNumber: 13 },
          { type: 'add', content: 'CREATE UNIQUE INDEX CONCURRENTLY idx_users_email ON users(email);', newLineNumber: 14 },
          { type: 'add', content: 'SELECT TRUNCATE(12.345, 2);', newLineNumber: 15 },
        ],
      },
    ];

    const result = scanSchemaMigrations(files);
    assert.equal(result.id, 'check-migrations');
    assert.equal(result.kind, 'migrations');
    assert.equal(result.status, 'failed');

    const rules = result.findings.map((f) => [f.ruleId, f.lineNumber, f.lineSide, f.source, f.confidence, f.category, f.toolName]);
    assert.deepEqual(rules, [
      ['SQL_DROP_TABLE', 3, 'new', 'tool', 'high', 'contract', 'schema-migration'],
      ['SQL_DROP_COLUMN', 4, 'new', 'tool', 'high', 'contract', 'schema-migration'],
      ['SQL_TRUNCATE', 5, 'new', 'tool', 'high', 'contract', 'schema-migration'],
      ['SQL_ADD_NOT_NULL_WITHOUT_DEFAULT', 6, 'new', 'tool', 'high', 'contract', 'schema-migration'],
      ['SQL_ADD_NOT_NULL_WITHOUT_DEFAULT', 7, 'new', 'tool', 'high', 'contract', 'schema-migration'],
      ['SQL_CREATE_INDEX_WITHOUT_CONCURRENTLY', 13, 'new', 'tool', 'high', 'contract', 'schema-migration'],
    ]);
  });

  it('retorna skipped quando não há arquivos de migração/schema e passed quando migração é segura', () => {
    const skipped = scanSchemaMigrations([
      {
        filePath: 'src/index.ts',
        status: 'modified',
        additions: 1,
        deletions: 0,
        lines: [{ type: 'add', content: 'export const x = 1;', newLineNumber: 1 }],
      },
    ]);
    assert.equal(skipped.status, 'skipped');
    assert.equal(skipped.findings.length, 0);

    const passed = scanSchemaMigrations([
      {
        filePath: 'migrations/002_safe.sql',
        status: 'added',
        additions: 3,
        deletions: 0,
        lines: [
          { type: 'add', content: 'ALTER TABLE users ADD COLUMN bio TEXT;', newLineNumber: 1 },
          { type: 'add', content: "ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'user';", newLineNumber: 2 },
          { type: 'add', content: 'CREATE INDEX CONCURRENTLY idx_users_role ON users(role);', newLineNumber: 3 },
        ],
      },
    ]);
    assert.equal(passed.status, 'passed');
    assert.equal(passed.findings.length, 0);
  });
});

describe('schemaMigrationService - scanSchemaMigrations (Contratos/Schemas)', () => {
  it('detecta remoções destrutivas em Prisma, GraphQL, Protobuf e OpenAPI mantendo lineSide=old e ignorando edições compatíveis', () => {
    const files: FileDiff[] = [
      {
        filePath: 'prisma/schema.prisma',
        status: 'modified',
        additions: 1,
        deletions: 2,
        lines: [
          { type: 'remove', content: '  legacyCode String', oldLineNumber: 12 },
          { type: 'remove', content: '  email String', oldLineNumber: 13 },
          { type: 'add', content: '  email String?', newLineNumber: 13 },
        ],
      },
      {
        filePath: 'graphql/schema.graphql',
        status: 'modified',
        additions: 0,
        deletions: 2,
        lines: [
          { type: 'remove', content: 'input LegacyFilter {', oldLineNumber: 5 },
          { type: 'remove', content: '  obsoleteField: String', oldLineNumber: 6 },
        ],
      },
      {
        filePath: 'proto/users.proto',
        status: 'modified',
        additions: 0,
        deletions: 2,
        lines: [
          { type: 'remove', content: '  rpc OldGetUser (UserReq) returns (UserRes);', oldLineNumber: 9 },
          { type: 'remove', content: '  string phone = 3;', oldLineNumber: 15 },
        ],
      },
      {
        filePath: 'docs/openapi.yaml',
        status: 'modified',
        additions: 1,
        deletions: 3,
        lines: [
          { type: 'remove', content: '  /api/v1/legacy:', oldLineNumber: 20 },
          { type: 'remove', content: '    delete:', oldLineNumber: 21 },
          { type: 'remove', content: '  /api/v1/users:', oldLineNumber: 30 },
          { type: 'add', content: '  /api/v1/users:', newLineNumber: 28 },
        ],
      },
    ];

    const result = scanSchemaMigrations(files);
    assert.equal(result.status, 'failed');
    assert.equal(result.findings.length, 7);
    assert.ok(
      result.findings.every(
        (f) =>
          f.ruleId === 'SCHEMA_BREAKING_REMOVAL' &&
          f.lineSide === 'old' &&
          f.source === 'tool' &&
          f.confidence === 'high' &&
          f.category === 'contract' &&
          f.severity === 'high' &&
          f.toolName === 'schema-migration'
      )
    );
    assert.ok(result.findings.some((f) => f.filePath === 'prisma/schema.prisma' && f.title.includes('legacyCode')));
    assert.ok(!result.findings.some((f) => f.filePath === 'prisma/schema.prisma' && f.title.includes('"email"')));
    assert.ok(!result.findings.some((f) => f.filePath === 'docs/openapi.yaml' && f.title.includes('/api/v1/users')));
  });

  it('integra com runLocalQualityChecks e reflete no pilar Regressão do verdictService', async () => {
    assert.ok(DEFAULT_STATIC_CHECK_KINDS.includes('migrations'));

    const snapshots: QualityCheckResult[][] = [];
    const checks = await runLocalQualityChecks({
      repoPath: process.cwd(),
      targetBranch: 'HEAD',
      newRevision: null,
      files: [
        {
          filePath: 'migrations/009_drop.sql',
          status: 'added',
          additions: 1,
          deletions: 0,
          lines: [{ type: 'add', content: 'DROP TABLE temp_cache;', newLineNumber: 1 }],
        },
      ],
      staticBlast: { nodes: [], edges: [], indirectlyImpacted: [] },
      checksConfig: { enabled: true, kinds: ['migrations'] },
      onUpdate: (snap) => snapshots.push(snap),
    });

    assert.equal(snapshots.length, 1);
    assert.equal(checks.length, 1);
    assert.equal(checks[0].kind, 'migrations');
    assert.equal(checks[0].status, 'failed');

    const verdict = computeReviewVerdict({
      findings: checks.flatMap((c) => c.findings),
      checks,
    });
    assert.equal(verdict.decision, 'request_changes');
    assert.equal(verdict.pillars.regression.status, 'fail');
  });
});
