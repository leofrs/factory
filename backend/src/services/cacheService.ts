import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { ReviewAnalysis, ReviewObjectiveInput, ReviewEngine } from '../types/review.js';
import type { ReviewSnapshot } from './reviewContextService.js';
import { normalizeObjective } from './cli/pipeline.js';

const CACHE_DIR = path.resolve(process.cwd(), '..', '.changestack-cache');
const CACHE_SCHEMA_VERSION = 'v13-plain-language-reports';
const CACHE_HASH_PATTERN = /^[a-f0-9]{16}$/;

export interface CachedChatContext {
  repoPath: string;
  isWorkingTree: boolean;
  callerContextByFile: Record<string, string>;
  snapshot?: ReviewSnapshot;
}

export interface ComputeDiffHashOptions {
  reviewEngine?: ReviewEngine;
  objective?: ReviewObjectiveInput;
  commitHashes?: string[];
  baseRulesHash?: string;
  checksFingerprint?: string;
  contextFingerprint?: string;
}

function ensureCacheDir(): void {
  if (!fs.existsSync(CACHE_DIR)) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
  }
}

export function computeDiffHash(
  repoPath: string,
  diffText: string,
  provider: string,
  customCliCommand?: string,
  options?: ComputeDiffHashOptions
): string {
  const normalizedCustom =
    provider === 'custom' ? (customCliCommand ?? '').trim().replace(/\s+/g, ' ') : '';
  const normalizedObjective = normalizeObjective(options?.objective);
  const objectiveHashPart = JSON.stringify(normalizedObjective ?? null);
  const commitsPart = (options?.commitHashes ?? []).join(',');
  const baseRulesPart = options?.baseRulesHash ?? '';
  const checksPart = options?.checksFingerprint ?? '';
  return crypto
    .createHash('sha256')
    .update(
      `${CACHE_SCHEMA_VERSION}::${options?.reviewEngine ?? 'platform'}::${repoPath}::${provider}::${normalizedCustom}::${objectiveHashPart}::${commitsPart}::${baseRulesPart}::${checksPart}::${options?.contextFingerprint ?? ''}::${diffText}`
    )
    .digest('hex')
    .slice(0, 16);
}

function resolveCacheFilePath(hash: string, suffix: string): string | null {
  if (typeof hash !== 'string' || !CACHE_HASH_PATTERN.test(hash)) {
    return null;
  }
  const target = path.resolve(CACHE_DIR, `${hash}${suffix}`);
  const rel = path.relative(CACHE_DIR, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }
  return target;
}

export function getCachedAnalysis(hash: string): ReviewAnalysis | null {
  try {
    const filePath = resolveCacheFilePath(hash, '.json');
    if (!filePath || !fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as ReviewAnalysis;
    return { ...parsed, fromCache: true };
  } catch {
    return null;
  }
}

export function saveCachedAnalysis(hash: string, analysis: ReviewAnalysis): void {
  try {
    const filePath = resolveCacheFilePath(hash, '.json');
    if (!filePath) return;
    ensureCacheDir();
    fs.writeFileSync(filePath, JSON.stringify(analysis, null, 2), 'utf-8');
  } catch (err) {
    console.warn('Falha ao salvar cache local:', err);
  }
}

export function saveChatContextCache(hash: string, ctx: CachedChatContext): void {
  try {
    const filePath = resolveCacheFilePath(hash, '.chat-context.json');
    if (!filePath) return;
    ensureCacheDir();
    fs.writeFileSync(filePath, JSON.stringify(ctx, null, 2), 'utf-8');
  } catch (err) {
    console.warn('Falha ao salvar contexto sidecar de chat:', err);
  }
}

export function getChatContextCache(hash: string): CachedChatContext | null {
  try {
    const filePath = resolveCacheFilePath(hash, '.chat-context.json');
    if (!filePath || !fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<CachedChatContext> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (typeof parsed.repoPath !== 'string' || typeof parsed.isWorkingTree !== 'boolean') {
      return null;
    }
    const callerContextByFile: Record<string, string> = {};
    if (
      parsed.callerContextByFile &&
      typeof parsed.callerContextByFile === 'object' &&
      !Array.isArray(parsed.callerContextByFile)
    ) {
      for (const [key, value] of Object.entries(parsed.callerContextByFile)) {
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
        if (typeof value === 'string') {
          callerContextByFile[key] = value;
        }
      }
    }
    return {
      repoPath: parsed.repoPath,
      isWorkingTree: parsed.isWorkingTree,
      callerContextByFile,
      ...(parsed.snapshot ? { snapshot: parsed.snapshot } : {}),
    };
  } catch {
    return null;
  }
}
