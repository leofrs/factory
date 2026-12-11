import fs from 'fs';
import os from 'os';
import path from 'path';
import { CliError, CliInvocationPlan } from './types.js';

export const INLINE_PROMPT_MAX_LENGTH = 6000;

/**
 * Parser estilo POSIX/shlex para dividir um comando customizado em [bin, ...args]
 * sem usar `shell: true`. Suporta aspas simples, aspas duplas e escapes `\"` / `\\`.
 */
export function parseCommandLine(command: string): string[] {
  const input = command.trim();
  if (!input) {
    throw new CliError(
      'CLI_INVALID_CUSTOM_COMMAND',
      400,
      'Informe o comando do CLI customizado (ex: my-cli --flag ou my-cli --prompt-file {{prompt_file}}).',
      {
        hint: 'Sem placeholder o prompt é enviado via stdin; use {{prompt_file}} para prompts grandes ou {{prompt}} para prompts curtos.',
      }
    );
  }

  const tokens: string[] = [];
  let current = '';
  let inToken = false;
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];

    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === '\\') {
        const next = input[i + 1];
        if (next === '"' || next === '\\' || next === '$' || next === '`') {
          current += next;
          i++;
        } else if (next === undefined) {
          throw new CliError(
            'CLI_INVALID_CUSTOM_COMMAND',
            400,
            'Comando customizado inválido: aspas duplas não fechadas.',
            {
              details: `Comando: ${input}`,
              hint: 'Verifique se todas as aspas duplas (") no comando customizado estão fechadas corretamente.',
            }
          );
        } else {
          current += ch;
        }
      } else {
        current += ch;
      }
      continue;
    }

    // Fora de aspas
    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current);
        current = '';
        inToken = false;
      }
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }

    if (ch === '\\') {
      const next = input[i + 1];
      if (next === undefined) {
        throw new CliError(
          'CLI_INVALID_CUSTOM_COMMAND',
          400,
          'Comando customizado inválido: barra invertida final sem caractere escapado.',
          {
            details: `Comando: ${input}`,
            hint: 'Remova a barra invertida solta no final do comando ou escape-a com \\\\.',
          }
        );
      }
      current += next;
      inToken = true;
      i++;
      continue;
    }

    current += ch;
    inToken = true;
  }

  if (quote !== null) {
    throw new CliError(
      'CLI_INVALID_CUSTOM_COMMAND',
      400,
      `Comando customizado inválido: ${quote === '"' ? 'aspas duplas' : 'aspas simples'} não fechadas.`,
      {
        details: `Comando: ${input}`,
        hint: 'Feche todas as aspas abertas no campo de comando customizado.',
      }
    );
  }

  if (inToken) {
    tokens.push(current);
  }

  if (tokens.length === 0 || !tokens[0].trim()) {
    throw new CliError(
      'CLI_INVALID_CUSTOM_COMMAND',
      400,
      'Comando customizado inválido: executável não informado.',
      {
        hint: 'Informe o nome ou caminho do binário seguido dos argumentos desejados.',
      }
    );
  }

  return tokens;
}

export function buildCustomCliPlan(customCliCommand: string | undefined, prompt: string): CliInvocationPlan {
  const tokens = parseCommandLine(customCliCommand ?? '');
  const bin = tokens[0];
  const rawArgs = tokens.slice(1);

  const hasPromptFile = rawArgs.some((arg) => arg.includes('{{prompt_file}}'));
  const hasInlinePrompt = rawArgs.some((arg) => arg.includes('{{prompt}}'));

  if (hasInlinePrompt && prompt.length > INLINE_PROMPT_MAX_LENGTH) {
    throw new CliError(
      'CLI_PROMPT_TOO_LARGE',
      400,
      `O prompt (${prompt.length} caracteres) excede o limite seguro de ${INLINE_PROMPT_MAX_LENGTH} caracteres para o placeholder {{prompt}}.`,
      {
        details: `Tamanho do prompt: ${prompt.length} chars; limite inline: ${INLINE_PROMPT_MAX_LENGTH} chars.`,
        hint: 'Use entrega via stdin (remova {{prompt}} do comando) ou utilize {{prompt_file}} para passar o prompt via arquivo temporário.',
      }
    );
  }

  const cleanupPaths: string[] = [];
  let promptFilePath: string | undefined;

  if (hasPromptFile) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'changestack-prompt-'));
    promptFilePath = path.join(tmpDir, 'prompt.txt');
    fs.writeFileSync(promptFilePath, prompt, 'utf-8');
    cleanupPaths.push(tmpDir);
  }

  const resolvedArgs = rawArgs.map((arg) => {
    let next = arg;
    if (promptFilePath && next.includes('{{prompt_file}}')) {
      next = next.replaceAll('{{prompt_file}}', promptFilePath);
    }
    if (hasInlinePrompt && next.includes('{{prompt}}')) {
      next = next.replaceAll('{{prompt}}', prompt);
    }
    return next;
  });

  const usesPlaceholder = hasPromptFile || hasInlinePrompt;

  return {
    provider: 'custom',
    bin,
    args: resolvedArgs,
    stdinContent: usesPlaceholder ? undefined : prompt,
    cleanupPaths,
  };
}
