import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { buildCustomCliPlan } from '../argParser.js';
import { executeCliPlan } from '../runner.js';
import { CliError } from '../types.js';

describe('runner - executeCliPlan', () => {
  it('envia prompt de 100 KB via stdin sem truncar', async () => {
    const bigPrompt = 'A'.repeat(100 * 1024);
    const output = await executeCliPlan(
      {
        provider: 'custom',
        bin: process.execPath,
        args: [
          '-e',
          'let d=""; process.stdin.on("data", c => d += c); process.stdin.on("end", () => process.stdout.write(String(d.length)));',
        ],
        stdinContent: bigPrompt,
        cleanupPaths: [],
      },
      { cwd: process.cwd(), mode: 'test', timeoutMs: 10_000 }
    );

    assert.equal(output, String(100 * 1024));
  });

  it('executa com {{prompt_file}} e remove o diretório temporário ao final', async () => {
    const prompt = 'Prompt gravado em arquivo temporário UTF-8 ✓';
    const cmd = `"${process.execPath}" -e "const fs=require('fs'); process.stdout.write(fs.readFileSync(process.argv[1],'utf8'));" {{prompt_file}}`;
    const plan = buildCustomCliPlan(cmd, prompt);
    const tmpDir = plan.cleanupPaths[0];
    assert.ok(fs.existsSync(tmpDir));

    const output = await executeCliPlan(plan, {
      cwd: process.cwd(),
      mode: 'test',
      timeoutMs: 10_000,
    });

    assert.equal(output, prompt);
    assert.equal(fs.existsSync(tmpDir), false);
  });

  it('encerra processo por timeout e lança CLI_TIMEOUT', async () => {
    await assert.rejects(
      () =>
        executeCliPlan(
          {
            provider: 'custom',
            bin: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 30000);'],
            cleanupPaths: [],
          },
          { cwd: process.cwd(), mode: 'test', timeoutMs: 250 }
        ),
      (err: unknown) => err instanceof CliError && err.code === 'CLI_TIMEOUT' && err.httpStatus === 504
    );
  });

  it('encerra processo via AbortSignal e lança CLI_ABORTED', async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 150);

    await assert.rejects(
      () =>
        executeCliPlan(
          {
            provider: 'custom',
            bin: process.execPath,
            args: ['-e', 'setTimeout(() => {}, 30000);'],
            cleanupPaths: [],
          },
          { cwd: process.cwd(), mode: 'test', timeoutMs: 10_000, signal: controller.signal }
        ),
      (err: unknown) => err instanceof CliError && err.code === 'CLI_ABORTED' && err.httpStatus === 499
    );
  });

  it('rejeita estritamente quando exitCode = 1 mesmo havendo stdout', async () => {
    await assert.rejects(
      () =>
        executeCliPlan(
          {
            provider: 'custom',
            bin: process.execPath,
            args: ['-e', 'process.stdout.write("parcial"); process.stderr.write("boom"); process.exit(1);'],
            cleanupPaths: [],
          },
          { cwd: process.cwd(), mode: 'test', timeoutMs: 5_000 }
        ),
      (err: unknown) =>
        err instanceof CliError &&
        err.code === 'CLI_EXECUTION_ERROR' &&
        Boolean(err.details?.includes('boom'))
    );
  });

  it('classifica erro de autenticação como CLI_AUTH_ERROR (401)', async () => {
    await assert.rejects(
      () =>
        executeCliPlan(
          {
            provider: 'claude',
            bin: process.execPath,
            args: ['-e', 'process.stderr.write("Error: Not logged in. Please log in first."); process.exit(1);'],
            cleanupPaths: [],
          },
          { cwd: process.cwd(), mode: 'test', timeoutMs: 5_000 }
        ),
      (err: unknown) =>
        err instanceof CliError &&
        err.code === 'CLI_AUTH_ERROR' &&
        err.httpStatus === 401 &&
        Boolean(err.hint?.includes('claude login'))
    );
  });

  it('aborta com CLI_OUTPUT_TOO_LARGE quando stdout excede maxStdoutBytes', async () => {
    await assert.rejects(
      () =>
        executeCliPlan(
          {
            provider: 'custom',
            bin: process.execPath,
            args: ['-e', 'process.stdout.write("X".repeat(20000));'],
            cleanupPaths: [],
          },
          { cwd: process.cwd(), mode: 'test', timeoutMs: 5_000, maxStdoutBytes: 1024 }
        ),
      (err: unknown) => err instanceof CliError && err.code === 'CLI_OUTPUT_TOO_LARGE'
    );
  });

  it('lê saída de outputFile quando disponível e limpa o diretório temporário', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'changestack-out-test-'));
    const outFile = path.join(tmpDir, 'result.txt');

    const result = await executeCliPlan(
      {
        provider: 'codex',
        bin: process.execPath,
        args: [
          '-e',
          `require('fs').writeFileSync(${JSON.stringify(outFile)}, '{"ok":true}', 'utf8'); process.stdout.write('noise');`,
        ],
        outputFile: outFile,
        cleanupPaths: [tmpDir],
      },
      { cwd: process.cwd(), mode: 'test', timeoutMs: 5_000 }
    );

    assert.equal(result, '{"ok":true}');
    assert.equal(fs.existsSync(tmpDir), false);
  });
});
