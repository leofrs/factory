import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import {
  INLINE_PROMPT_MAX_LENGTH,
  buildCustomCliPlan,
  parseCommandLine,
} from '../argParser.js';
import { CliError } from '../types.js';

describe('argParser', () => {
  it('tokeniza argumentos estilo POSIX com aspas simples, duplas e escapes', () => {
    const tokens = parseCommandLine(
      `my-cli --flag "valor com espaço" 'literal \\"sem escape\\"' --escaped "a \\"b\\" \\\\ c"`
    );
    assert.deepEqual(tokens, [
      'my-cli',
      '--flag',
      'valor com espaço',
      'literal \\"sem escape\\"',
      '--escaped',
      'a "b" \\ c',
    ]);
  });

  it('rejeita comando vazio com CLI_INVALID_CUSTOM_COMMAND', () => {
    assert.throws(
      () => parseCommandLine('   '),
      (err: unknown) => err instanceof CliError && err.code === 'CLI_INVALID_CUSTOM_COMMAND'
    );
  });

  it('rejeita aspas duplas ou simples não fechadas', () => {
    assert.throws(
      () => parseCommandLine('my-cli --flag "nao fechada'),
      (err: unknown) => err instanceof CliError && err.code === 'CLI_INVALID_CUSTOM_COMMAND'
    );
    assert.throws(
      () => parseCommandLine("my-cli --flag 'nao fechada"),
      (err: unknown) => err instanceof CliError && err.code === 'CLI_INVALID_CUSTOM_COMMAND'
    );
  });

  it('envia prompt via stdin quando não há placeholder', () => {
    const plan = buildCustomCliPlan('my-cli --model fast', 'meu prompt de teste');
    assert.equal(plan.bin, 'my-cli');
    assert.deepEqual(plan.args, ['--model', 'fast']);
    assert.equal(plan.stdinContent, 'meu prompt de teste');
    assert.deepEqual(plan.cleanupPaths, []);
  });

  it('grava arquivo UTF-8 e substitui {{prompt_file}} em todos os argumentos', () => {
    const prompt = 'Conteúdo UTF-8: ação, revisão, 🚀';
    const plan = buildCustomCliPlan('my-cli --file {{prompt_file}} --copy={{prompt_file}}', prompt);
    try {
      assert.equal(plan.bin, 'my-cli');
      assert.equal(plan.stdinContent, undefined);
      assert.equal(plan.cleanupPaths.length, 1);

      const filePath = plan.args[1];
      assert.ok(fs.existsSync(filePath));
      assert.equal(fs.readFileSync(filePath, 'utf-8'), prompt);
      assert.equal(plan.args[2], `--copy=${filePath}`);
    } finally {
      for (const p of plan.cleanupPaths) {
        fs.rmSync(p, { recursive: true, force: true });
      }
    }
  });

  it('substitui {{prompt}} sem re-tokenizar o conteúdo do prompt', () => {
    const prompt = 'analise "com aspas" e espaços\ne quebras de linha';
    const plan = buildCustomCliPlan('my-cli --prompt "{{prompt}}"', prompt);
    assert.equal(plan.bin, 'my-cli');
    assert.deepEqual(plan.args, ['--prompt', prompt]);
    assert.equal(plan.stdinContent, undefined);
  });

  it('lança CLI_PROMPT_TOO_LARGE quando {{prompt}} excede o limite seguro', () => {
    const bigPrompt = 'x'.repeat(INLINE_PROMPT_MAX_LENGTH + 1);
    assert.throws(
      () => buildCustomCliPlan('my-cli --prompt {{prompt}}', bigPrompt),
      (err: unknown) => err instanceof CliError && err.code === 'CLI_PROMPT_TOO_LARGE'
    );
  });
});
