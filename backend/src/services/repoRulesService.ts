import { execFile } from 'child_process';
import crypto from 'crypto';
import path from 'path';
import { promisify } from 'util';
import { z } from 'zod';
import type {
  FindingCategory,
  RepoReviewConfig,
  RepoRulesMetadata,
  Severity,
} from '../types/review.js';

const execFileAsync = promisify(execFile);

export const MAX_REPO_RULES_CHARS = 6000;

export const REPO_RULE_CANDIDATE_FILES = [
  '.changestack/rules.md',
  '.changestack.json',
  '.reviewrules',
  'REVIEW_GUIDELINES.md',
  'AGENTS.md',
  'CLAUDE.md',
] as const;

const TRUNCATION_SUFFIX = '\n...[truncado por limite de 6000 caracteres]';

const FINDING_CATEGORIES = [
  'security',
  'regression',
  'bug',
  'performance',
  'architecture',
  'privacy',
  'testing',
  'contract',
  'maintainability',
] as const satisfies readonly FindingCategory[];

const SEVERITIES = ['critical', 'high', 'medium', 'low'] as const satisfies readonly Severity[];

const RepoChecksSchema = z.object({
  typecheck: z.string().optional(),
  test: z.string().optional(),
  lint: z.string().optional(),
  build: z.string().optional(),
});

const NormalizedCategorySchema = z.preprocess(
  (val) => (typeof val === 'string' ? val.trim().toLowerCase() : val),
  z.enum(FINDING_CATEGORIES)
);

const NormalizedSeveritySchema = z.preprocess(
  (val) => (typeof val === 'string' ? val.trim().toLowerCase() : val),
  z.enum(SEVERITIES)
);

const RepoReviewConfigSchema = z.object({
  ignorePaths: z.array(z.string()).optional(),
  checks: RepoChecksSchema.optional(),
  reviewFocus: z.array(NormalizedCategorySchema).optional(),
  maxRiskThreshold: NormalizedSeveritySchema.optional(),
});

export interface LoadedRepoRules extends RepoRulesMetadata {
  rulesText: string;
}

function normalizeRelativePath(value: string): string {
  let normalized = value.trim().replaceAll('\\', '/');
  while (normalized.startsWith('./')) {
    normalized = normalized.slice(2);
  }
  return normalized.replace(/^\/+/, '').replace(/\/{2,}/g, '/');
}

function compileGlobToRegExp(rawPattern: string): RegExp | null {
  let pattern = normalizeRelativePath(rawPattern);
  if (!pattern || pattern.length > 512) return null;

  if (pattern.endsWith('/')) {
    pattern += '**';
  }

  pattern = pattern.replace(/\*{3,}/g, '**');
  while (pattern.includes('**/**')) {
    pattern = pattern.replaceAll('**/**', '**');
  }

  const hasSlash = pattern.includes('/');
  let regexBody = '';
  let i = 0;

  while (i < pattern.length) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        const prevIsBoundary = i === 0 || pattern[i - 1] === '/';
        const nextChar = pattern[i + 2];
        if (prevIsBoundary && nextChar === '/') {
          // Segmento **/ casa zero ou mais diretórios sem quantificadores aninhados
          regexBody += '(?:[^/]+/)*';
          i += 3;
          continue;
        }
        if (i + 2 === pattern.length) {
          regexBody += '.*';
          i += 2;
          continue;
        }
        regexBody += '[^/]*';
        i += 2;
        continue;
      }
      regexBody += '[^/]*';
      i += 1;
      continue;
    }

    if (ch === '?') {
      regexBody += '[^/]';
      i += 1;
      continue;
    }

    if (/[.+^${}()|[\]\\]/.test(ch)) {
      regexBody += `\\${ch}`;
    } else {
      regexBody += ch;
    }
    i += 1;
  }

  const anchored = hasSlash ? `^${regexBody}$` : `(?:^|/)${regexBody}$`;
  return new RegExp(anchored);
}

/**
 * Verifica se `filePath` casa com algum dos padrões glob de `ignorePaths`.
 * Normaliza separadores Windows (`\`) e remove `./` inicial antes de comparar.
 */
export function matchesIgnorePattern(filePath: string, patterns?: string[]): boolean {
  if (!patterns || patterns.length === 0) return false;
  const normalizedPath = normalizeRelativePath(filePath);
  if (!normalizedPath) return false;

  for (const pattern of patterns) {
    if (typeof pattern !== 'string') continue;
    const regex = compileGlobToRegExp(pattern);
    if (regex && regex.test(normalizedPath)) {
      return true;
    }
  }
  return false;
}

async function readRuleFileFromBaseRevision(
  resolvedPath: string,
  baseRevision: string,
  candidatePath: string,
  signal?: AbortSignal
): Promise<string | null> {
  signal?.throwIfAborted();
  try {
    const { stdout } = await execFileAsync('git', ['show', `${baseRevision}:${candidatePath}`], {
      cwd: resolvedPath,
      maxBuffer: 1 * 1024 * 1024,
      timeout: 10_000,
      signal,
    });
    return stdout;
  } catch (err) {
    if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw err;
    }
    return null;
  }
}

function sanitizeRepoReviewConfig(
  rawParsed: z.infer<typeof RepoReviewConfigSchema>
): RepoReviewConfig {
  const ignorePaths = rawParsed.ignorePaths
    ?.map((p) => p.trim())
    .filter((p) => p.length > 0);

  const checksEntries = rawParsed.checks
    ? (['typecheck', 'test', 'lint', 'build'] as const).reduce<
        NonNullable<RepoReviewConfig['checks']>
      >((acc, key) => {
        const val = rawParsed.checks?.[key];
        if (typeof val === 'string') {
          const trimmed = val.trim();
          if (trimmed.length > 0) {
            acc[key] = trimmed;
          }
        }
        return acc;
      }, {})
    : undefined;

  const hasChecksKeys = Boolean(checksEntries && Object.keys(checksEntries).length > 0);
  const reviewFocus =
    rawParsed.reviewFocus && rawParsed.reviewFocus.length > 0
      ? Array.from(new Set(rawParsed.reviewFocus))
      : undefined;

  return {
    ...(ignorePaths && ignorePaths.length > 0 ? { ignorePaths } : {}),
    ...(hasChecksKeys ? { checks: checksEntries } : {}),
    ...(reviewFocus ? { reviewFocus } : {}),
    ...(rawParsed.maxRiskThreshold ? { maxRiskThreshold: rawParsed.maxRiskThreshold } : {}),
  };
}

function buildConfigSummarySection(config: RepoReviewConfig): string | null {
  const lines: string[] = [];
  if (config.reviewFocus && config.reviewFocus.length > 0) {
    lines.push(`- Foco prioritário (reviewFocus): ${config.reviewFocus.join(', ')}`);
  }
  if (config.maxRiskThreshold) {
    lines.push(`- Limite máximo de risco (maxRiskThreshold): ${config.maxRiskThreshold}`);
  }
  if (config.ignorePaths && config.ignorePaths.length > 0) {
    lines.push(`- Caminhos ignorados (ignorePaths): ${config.ignorePaths.join(', ')}`);
  }

  if (lines.length === 0) return null;
  return `### .changestack.json\n${lines.join('\n')}`;
}

function truncateSectionAtLineBoundary(text: string, maxLength: number): string {
  if (maxLength <= 0) return '';
  if (text.length <= maxLength) return text;

  const slice = text.slice(0, maxLength);
  const headerNewline = text.indexOf('\n');
  const lastNewline = slice.lastIndexOf('\n');

  if (lastNewline > 0 && (headerNewline === -1 || lastNewline > headerNewline)) {
    return slice.slice(0, lastNewline);
  }
  return slice;
}

function concatenateSectionsWithCap(sections: string[]): {
  rulesText: string;
  truncated: boolean;
} {
  let rulesText = '';
  let truncated = false;

  for (const section of sections) {
    const separator = rulesText.length > 0 ? '\n\n' : '';
    const remaining = MAX_REPO_RULES_CHARS - rulesText.length - separator.length;

    if (section.length <= remaining) {
      rulesText += separator + section;
      continue;
    }

    truncated = true;
    const availableForSection =
      MAX_REPO_RULES_CHARS - rulesText.length - separator.length - TRUNCATION_SUFFIX.length;
    const headerNewline = section.indexOf('\n');
    const canFitAtLeastHeaderAndContent =
      availableForSection > (headerNewline === -1 ? 0 : headerNewline + 1);

    if (canFitAtLeastHeaderAndContent) {
      const head = truncateSectionAtLineBoundary(section, availableForSection);
      if (head.length > 0) {
        rulesText += separator + head + TRUNCATION_SUFFIX;
        break;
      }
    }

    if (rulesText.length === 0) {
      const maxHead = Math.max(0, MAX_REPO_RULES_CHARS - TRUNCATION_SUFFIX.length);
      rulesText = truncateSectionAtLineBoundary(section, maxHead) + TRUNCATION_SUFFIX;
    } else {
      const maxExisting = Math.max(0, MAX_REPO_RULES_CHARS - TRUNCATION_SUFFIX.length);
      const trimmedExisting = truncateSectionAtLineBoundary(rulesText, maxExisting);
      rulesText = trimmedExisting + TRUNCATION_SUFFIX;
    }
    break;
  }

  if (rulesText.length > MAX_REPO_RULES_CHARS) {
    const maxHead = Math.max(0, MAX_REPO_RULES_CHARS - TRUNCATION_SUFFIX.length);
    rulesText = truncateSectionAtLineBoundary(rulesText, maxHead) + TRUNCATION_SUFFIX;
  }

  return { rulesText, truncated };
}

/**
 * Carrega regras de revisão do repositório exclusivamente da revisão base (`baseRevision`)
 * via `git show <baseRevision>:<path>`, protegendo contra prompt injection em PRs.
 */
export async function loadRepoRules(
  repoPath: string,
  baseRevision: string,
  signal?: AbortSignal
): Promise<LoadedRepoRules> {
  signal?.throwIfAborted();
  const cleanRevision = baseRevision.trim();
  if (!cleanRevision || cleanRevision.startsWith('-')) {
    return {
      loadedRuleFiles: [],
      rulesHash: '',
      baseRevision: cleanRevision,
      truncated: false,
      hasCustomChecks: false,
      rulesText: '',
    };
  }

  const resolvedPath = path.resolve(repoPath);

  const rawContents = await Promise.all(
    REPO_RULE_CANDIDATE_FILES.map(async (candidatePath) => ({
      candidatePath,
      content: await readRuleFileFromBaseRevision(resolvedPath, cleanRevision, candidatePath, signal),
    }))
  );

  const loadedRuleFiles: string[] = [];
  const sections: string[] = [];
  let config: RepoReviewConfig | undefined;
  let hasCustomChecks = false;

  for (const { candidatePath, content } of rawContents) {
    if (content === null) continue;
    const trimmed = content.trim();
    if (!trimmed) continue;

    if (candidatePath === '.changestack.json') {
      let jsonParsed: unknown;
      try {
        jsonParsed = JSON.parse(trimmed);
      } catch (err) {
        console.warn('Ignorando .changestack.json inválido (erro de JSON):', err);
        continue;
      }

      const validated = RepoReviewConfigSchema.safeParse(jsonParsed);
      if (!validated.success) {
        console.warn('Ignorando .changestack.json inválido (erro de schema):', validated.error.message);
        continue;
      }

      const cleanConfig = sanitizeRepoReviewConfig(validated.data);
      config = cleanConfig;
      hasCustomChecks = Boolean(
        cleanConfig.checks &&
          Object.values(cleanConfig.checks).some(
            (v) => typeof v === 'string' && v.trim().length > 0
          )
      );
      loadedRuleFiles.push(candidatePath);

      const summarySection = buildConfigSummarySection(cleanConfig);
      if (summarySection) {
        sections.push(summarySection);
      }
      continue;
    }

    loadedRuleFiles.push(candidatePath);
    sections.push(`### ${candidatePath}\n${trimmed}`);
  }

  const { rulesText, truncated } = concatenateSectionsWithCap(sections);

  const rulesHash =
    loadedRuleFiles.length === 0
      ? ''
      : crypto
          .createHash('sha256')
          .update(JSON.stringify({ loadedRuleFiles, rulesText, config: config ?? null }))
          .digest('hex')
          .slice(0, 16);

  return {
    loadedRuleFiles,
    rulesHash,
    baseRevision: cleanRevision,
    truncated,
    ...(config ? { config } : {}),
    hasCustomChecks,
    rulesText,
  };
}
