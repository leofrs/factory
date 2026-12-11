import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FileDiff } from '../types/review.js';
import {
  detectHeavyFrontendDependencies,
  extractDependencyDeltas,
  parseNpmAuditJson,
  runDependencyAudit,
} from './dependencyDiffService.js';

describe('dependencyDiffService - extractDependencyDeltas', () => {
  it('extrai pacotes adicionados, removidos e major jumps em package.json via snapshots e fallback diff', () => {
    const files: FileDiff[] = [
      {
        filePath: 'package.json',
        status: 'modified',
        additions: 3,
        deletions: 2,
        lines: [
          { type: 'context', content: '  "dependencies": {', oldLineNumber: 5, newLineNumber: 5 },
          { type: 'remove', content: '    "express": "^4.19.2",', oldLineNumber: 6 },
          { type: 'add', content: '    "express": "^5.0.0",', newLineNumber: 6 },
          { type: 'remove', content: '    "moment": "^2.29.4",', oldLineNumber: 7 },
          { type: 'add', content: '    "zod": "^3.23.8",', newLineNumber: 7 },
          { type: 'add', content: '    "cors": "^2.8.5"', newLineNumber: 8 },
        ],
      },
    ];

    const oldSources = {
      'package.json': JSON.stringify(
        {
          name: 'app',
          dependencies: {
            express: '^4.19.2',
            moment: '^2.29.4',
            cors: '^2.8.5',
          },
        },
        null,
        2
      ),
    };
    const sources = {
      'package.json': JSON.stringify(
        {
          name: 'app',
          dependencies: {
            express: '^5.0.0',
            zod: '^3.23.8',
            cors: '^2.8.5',
          },
        },
        null,
        2
      ),
    };

    const deltasFromSnapshots = extractDependencyDeltas(files, sources, oldSources);
    assert.equal(deltasFromSnapshots.length, 3);

    const express = deltasFromSnapshots.find((d) => d.name === 'express');
    assert.ok(express);
    assert.equal(express.action, 'updated');
    assert.equal(express.oldVersion, '^4.19.2');
    assert.equal(express.newVersion, '^5.0.0');
    assert.equal(express.majorJump, true);
    assert.equal(express.lineNumber, 6);

    const moment = deltasFromSnapshots.find((d) => d.name === 'moment');
    assert.ok(moment);
    assert.equal(moment.action, 'removed');
    assert.equal(moment.majorJump, false);

    const zod = deltasFromSnapshots.find((d) => d.name === 'zod');
    assert.ok(zod);
    assert.equal(zod.action, 'added');
    assert.equal(zod.majorJump, false);

    // Fallback sem sources/oldSources
    const deltasFromDiff = extractDependencyDeltas(files);
    assert.equal(deltasFromDiff.find((d) => d.name === 'express')?.majorJump, true);
    assert.equal(deltasFromDiff.find((d) => d.name === 'zod')?.action, 'added');
    assert.equal(deltasFromDiff.find((d) => d.name === 'moment')?.action, 'removed');
  });

  it('extrai deltas em requirements.txt e pyproject.toml (PEP 621 e Poetry)', () => {
    const files: FileDiff[] = [
      {
        filePath: 'requirements-dev.txt',
        status: 'modified',
        additions: 2,
        deletions: 1,
        lines: [
          { type: 'remove', content: 'pytest==7.4.0', oldLineNumber: 2 },
          { type: 'add', content: 'pytest==8.2.0', newLineNumber: 2 },
          { type: 'add', content: 'ruff>=0.4.0', newLineNumber: 3 },
        ],
      },
      {
        filePath: 'pyproject.toml',
        status: 'modified',
        additions: 2,
        deletions: 1,
        lines: [
          { type: 'add', content: '  "pydantic>=2.7.0",', newLineNumber: 9 },
          { type: 'remove', content: 'sqlalchemy = "^1.4.50"', oldLineNumber: 15 },
          { type: 'add', content: 'sqlalchemy = "^2.0.30"', newLineNumber: 16 },
        ],
      },
    ];

    const oldSources = {
      'requirements-dev.txt': 'black==24.1.0\npytest==7.4.0\n',
      'pyproject.toml': [
        '[project]',
        'name = "api"',
        'dependencies = [',
        '  "fastapi>=0.110.0",',
        ']',
        '',
        '[tool.poetry.dependencies]',
        'python = "^3.11"',
        'sqlalchemy = "^1.4.50"',
      ].join('\n'),
    };
    const sources = {
      'requirements-dev.txt': 'black==24.1.0\npytest==8.2.0\nruff>=0.4.0\n',
      'pyproject.toml': [
        '[project]',
        'name = "api"',
        'dependencies = [',
        '  "fastapi>=0.110.0",',
        '  "pydantic>=2.7.0",',
        ']',
        '',
        '[tool.poetry.dependencies]',
        'python = "^3.11"',
        'sqlalchemy = "^2.0.30"',
      ].join('\n'),
    };

    const deltas = extractDependencyDeltas(files, sources, oldSources);
    const pytestDelta = deltas.find((d) => d.name === 'pytest');
    assert.ok(pytestDelta);
    assert.equal(pytestDelta.ecosystem, 'pip');
    assert.equal(pytestDelta.action, 'updated');
    assert.equal(pytestDelta.majorJump, true);

    const ruffDelta = deltas.find((d) => d.name === 'ruff');
    assert.ok(ruffDelta);
    assert.equal(ruffDelta.action, 'added');

    const pydanticDelta = deltas.find((d) => d.name === 'pydantic');
    assert.ok(pydanticDelta);
    assert.equal(pydanticDelta.section, 'project.dependencies');
    assert.equal(pydanticDelta.action, 'added');

    const sqlalchemyDelta = deltas.find((d) => d.name === 'sqlalchemy');
    assert.ok(sqlalchemyDelta);
    assert.equal(sqlalchemyDelta.section, 'tool.poetry.dependencies');
    assert.equal(sqlalchemyDelta.majorJump, true);
  });
});

describe('dependencyDiffService - parseNpmAuditJson & runDependencyAudit', () => {
  it('parseNpmAuditJson converte apenas CVEs high e critical (v7+ e v6)', () => {
    const v7Json = JSON.stringify({
      auditReportVersion: 2,
      vulnerabilities: {
        lodash: {
          name: 'lodash',
          severity: 'high',
          isDirect: true,
          range: '<4.17.21',
          via: [
            {
              source: 1094542,
              title: 'Prototype Pollution in lodash',
              url: 'https://github.com/advisories/GHSA-jf85-cpcp-j695',
              severity: 'high',
            },
          ],
          fixAvailable: { name: 'lodash', version: '4.17.21' },
        },
        minimist: {
          name: 'minimist',
          severity: 'critical',
          isDirect: false,
          range: '<1.2.6',
          via: [
            {
              source: 1067342,
              title: 'Prototype Pollution in minimist',
              url: 'https://github.com/advisories/GHSA-xvch-5gv4-984h',
              severity: 'critical',
            },
          ],
          fixAvailable: true,
        },
        semver: {
          name: 'semver',
          severity: 'moderate',
          isDirect: false,
          via: ['ReDoS'],
        },
      },
    });

    const v7Findings = parseNpmAuditJson(v7Json, 'backend/package.json');
    assert.equal(v7Findings.length, 2);
    assert.equal(v7Findings[0].filePath, 'backend/package.json');
    assert.equal(v7Findings[0].lineNumber, 1);
    assert.equal(v7Findings[0].lineSide, 'new');
    assert.equal(v7Findings[0].category, 'security');
    assert.equal(v7Findings[0].source, 'tool');
    assert.equal(v7Findings[0].confidence, 'high');
    assert.equal(v7Findings[0].toolName, 'npm-audit');
    assert.equal(v7Findings[0].ruleId, 'GHSA-JF85-CPCP-J695');
    assert.equal(v7Findings[1].severity, 'critical');

    const v6Json = JSON.stringify({
      advisories: {
        '1084': {
          id: 1084,
          title: 'Remote Code Execution',
          module_name: 'serialize-javascript',
          severity: 'critical',
          cves: ['CVE-2020-7660'],
        },
        '999': {
          id: 999,
          title: 'Low severity issue',
          module_name: 'debug',
          severity: 'low',
        },
      },
    });

    const v6Findings = parseNpmAuditJson(v6Json, 'package.json');
    assert.equal(v6Findings.length, 1);
    assert.equal(v6Findings[0].ruleId, 'CVE-2020-7660');
    assert.equal(v6Findings[0].severity, 'critical');
  });

  it('runDependencyAudit degrada graciosamente quando npm audit falha por rede/timeout e falha quando há CVE crítica', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'changestack-dep-audit-'));
    try {
      fs.writeFileSync(path.join(tmpDir, 'package.json'), '{"name":"t","dependencies":{"express":"^5.0.0"}}');
      fs.writeFileSync(path.join(tmpDir, 'package-lock.json'), '{"name":"t","lockfileVersion":3}');

      const files: FileDiff[] = [
        {
          filePath: 'package.json',
          status: 'modified',
          additions: 1,
          deletions: 1,
          lines: [
            { type: 'remove', content: '  "express": "^4.18.0"', oldLineNumber: 4 },
            { type: 'add', content: '  "express": "^5.0.0"', newLineNumber: 4 },
          ],
        },
      ];

      // Offline / timeout fallback gracioso
      const offlineRes = await runDependencyAudit({
        workDir: tmpDir,
        files,
        runNpmAudit: true,
        _spawnProcess: async () => ({
          stdout: '',
          stderr: 'npm error code ENOTFOUND\nnpm error network request failed',
          exitCode: 1,
          signal: null,
          durationMs: 200,
          timedOut: false,
          aborted: false,
        }),
      });

      assert.equal(offlineRes.id, 'check-dep-audit');
      assert.equal(offlineRes.kind, 'dep_audit');
      assert.equal(offlineRes.status, 'passed');
      assert.equal(offlineRes.findings.length, 1);
      assert.equal(offlineRes.findings[0].toolName, 'dependency-diff');
      assert.equal(offlineRes.findings[0].category, 'contract');
      assert.equal(offlineRes.findings[0].severity, 'medium');
      assert.ok(offlineRes.summary.includes('offline'));

      const timeoutRes = await runDependencyAudit({
        workDir: tmpDir,
        files,
        runNpmAudit: true,
        _spawnProcess: async () => ({
          stdout: '',
          stderr: '',
          exitCode: null,
          signal: 'SIGTERM',
          durationMs: 20_000,
          timedOut: true,
          aborted: false,
        }),
      });
      assert.equal(timeoutRes.status, 'passed');
      assert.ok(timeoutRes.summary.includes('20s'));

      // CVE high/critical -> failed
      const cveRes = await runDependencyAudit({
        workDir: tmpDir,
        files,
        runNpmAudit: true,
        _spawnProcess: async () => ({
          stdout: JSON.stringify({
            auditReportVersion: 2,
            vulnerabilities: {
              tar: {
                name: 'tar',
                severity: 'critical',
                isDirect: false,
                via: [{ source: 111, title: 'Arbitrary File Overwrite', severity: 'critical' }],
              },
            },
          }),
          stderr: '',
          exitCode: 1,
          signal: null,
          durationMs: 120,
          timedOut: false,
          aborted: false,
        }),
      });

      assert.equal(cveRes.status, 'failed');
      assert.equal(cveRes.findings.length, 2);
      assert.ok(cveRes.findings.some((f) => f.toolName === 'npm-audit' && f.severity === 'critical'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('detectHeavyFrontendDependencies alerta dependências pesadas em frontend/package.json e ignora devDependencies ou backend puro', async () => {
    const frontFiles: FileDiff[] = [
      {
        filePath: 'frontend/package.json',
        status: 'modified',
        additions: 3,
        deletions: 0,
        lines: [
          { type: 'context', content: '  "dependencies": {', oldLineNumber: 4, newLineNumber: 4 },
          { type: 'add', content: '    "moment": "^2.30.1",', newLineNumber: 5 },
          { type: 'add', content: '    "lodash": "^4.17.21",', newLineNumber: 6 },
          { type: 'context', content: '  "devDependencies": {', oldLineNumber: 10, newLineNumber: 12 },
          { type: 'add', content: '    "monaco-editor": "^0.50.0"', newLineNumber: 13 },
        ],
      },
      {
        filePath: 'backend/package.json',
        status: 'modified',
        additions: 1,
        deletions: 0,
        lines: [
          { type: 'context', content: '  "dependencies": {', oldLineNumber: 4, newLineNumber: 4 },
          { type: 'add', content: '    "lodash": "^4.17.21"', newLineNumber: 5 },
        ],
      },
    ];

    const oldSources = {
      'frontend/package.json': JSON.stringify({
        name: 'web',
        dependencies: { react: '^18.3.0' },
        devDependencies: {},
      }),
      'backend/package.json': JSON.stringify({
        name: 'api',
        dependencies: { express: '^4.19.0' },
      }),
    };
    const sources = {
      'frontend/package.json': JSON.stringify({
        name: 'web',
        dependencies: { react: '^18.3.0', moment: '^2.30.1', lodash: '^4.17.21' },
        devDependencies: { 'monaco-editor': '^0.50.0' },
      }),
      'backend/package.json': JSON.stringify({
        name: 'api',
        dependencies: { express: '^4.19.0', lodash: '^4.17.21' },
      }),
    };

    const deltas = extractDependencyDeltas(frontFiles, sources, oldSources);
    const heavy = detectHeavyFrontendDependencies(deltas, sources);

    assert.equal(heavy.length, 2);
    assert.deepEqual(
      heavy.map((f) => [f.filePath, f.toolName, f.ruleId, f.category, f.severity, f.source, f.confidence, f.lineSide]),
      [
        ['frontend/package.json', 'bundle-weight', 'HEAVY_FRONTEND_DEPENDENCY', 'performance', 'medium', 'tool', 'high', 'new'],
        ['frontend/package.json', 'bundle-weight', 'HEAVY_FRONTEND_DEPENDENCY', 'performance', 'medium', 'tool', 'high', 'new'],
      ]
    );

    const auditRes = await runDependencyAudit({
      workDir: os.tmpdir(),
      files: frontFiles,
      sources,
      oldSources,
      runNpmAudit: false,
    });
    assert.equal(auditRes.status, 'passed');
    assert.equal(auditRes.findings.filter((f) => f.toolName === 'bundle-weight').length, 2);
    assert.ok(auditRes.summary.includes('dependência(s) pesada(s) no frontend'));
  });
});
