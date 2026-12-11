import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { ControlledProcessOptions, ControlledProcessResult } from './cli/runner.js';
import {
  GitHubExportError,
  detectGitHubPrStatus,
  publishGitHubPrReview,
} from './githubExportService.js';

test('publishGitHubPrReview rejeita quando confirmed !== true', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'changestack-gh-'));
  try {
    await assert.rejects(
      () =>
        publishGitHubPrReview({
          repoPath: tmpDir,
          body: 'LGTM',
          event: 'COMMENT',
          confirmed: false,
        }),
      (err: unknown) => {
        assert.ok(err instanceof GitHubExportError);
        assert.equal(err.httpStatus, 400);
        return true;
      }
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('publishGitHubPrReview invoca spawnControlledProcess com args seguros e stdinContent', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'changestack-gh-'));
  try {
    const capturedCalls: ControlledProcessOptions[] = [];
    const mockSpawn = async (
      options: ControlledProcessOptions
    ): Promise<ControlledProcessResult> => {
      capturedCalls.push(options);
      return {
        stdout: 'https://github.com/acme/repo/pull/42\n',
        stderr: '',
        exitCode: 0,
        signal: null,
        durationMs: 12,
        timedOut: false,
        aborted: false,
      };
    };

    const events: Array<{ event: 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES'; flag: string }> = [
      { event: 'COMMENT', flag: '--comment' },
      { event: 'APPROVE', flag: '--approve' },
      { event: 'REQUEST_CHANGES', flag: '--request-changes' },
    ];

    for (const item of events) {
      const res = await publishGitHubPrReview({
        repoPath: tmpDir,
        body: '## Review\nTudo validado.',
        event: item.event,
        confirmed: true,
        _spawnProcess: mockSpawn,
      });

      assert.equal(res.ok, true);
      assert.equal(res.prUrl, 'https://github.com/acme/repo/pull/42');
      const lastCall = capturedCalls[capturedCalls.length - 1];
      assert.equal(lastCall.bin, 'gh');
      assert.deepEqual(lastCall.args, ['pr', 'review', item.flag, '--body-file', '-']);
      assert.equal(lastCall.stdinContent, '## Review\nTudo validado.');
      assert.equal(lastCall.cwd, path.resolve(tmpDir));
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('detectGitHubPrStatus detecta PR aberto com mock de execFile sem erro fatal quando ausente', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'changestack-gh-'));
  try {
    const statusOk = await detectGitHubPrStatus(tmpDir, undefined, async (_file, args) => {
      if (args[0] === '--version') return { stdout: 'gh version 2.50.0', stderr: '' };
      if (args[0] === 'auth') return { stdout: 'Logged in', stderr: '' };
      if (args[0] === 'pr') {
        return {
          stdout: JSON.stringify({
            number: 17,
            title: 'feat: oauth pkce',
            url: 'https://github.com/acme/repo/pull/17',
          }),
          stderr: '',
        };
      }
      return { stdout: '', stderr: '' };
    });

    assert.deepEqual(statusOk, {
      installed: true,
      authenticated: true,
      hasOpenPr: true,
      prNumber: 17,
      prTitle: 'feat: oauth pkce',
      prUrl: 'https://github.com/acme/repo/pull/17',
    });

    const statusNoGh = await detectGitHubPrStatus(tmpDir, undefined, async () => {
      throw new Error('ENOENT');
    });
    assert.deepEqual(statusNoGh, {
      installed: false,
      authenticated: false,
      hasOpenPr: false,
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
