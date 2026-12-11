import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { z } from 'zod';
import type {
  FindingTriageStatus,
  ReviewerNote,
  ReviewSessionPatchRequest,
  ReviewSessionState,
} from '../types/review.js';

export const ANALYSIS_ID_PATTERN = /^[a-f0-9]{16}$/;

const DEFAULT_SESSIONS_DIR = path.resolve(process.cwd(), '..', '.changestack-cache', 'sessions');
const FORBIDDEN_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export class SessionValidationError extends Error {
  readonly httpStatus = 400;

  constructor(message: string) {
    super(message);
    this.name = 'SessionValidationError';
  }
}

export function isValidAnalysisId(analysisId: string): boolean {
  return typeof analysisId === 'string' && ANALYSIS_ID_PATTERN.test(analysisId);
}

const FindingTriageStatusSchema = z.enum(['open', 'accepted', 'dismissed', 'resolved']);

export const ReviewSessionPatchSchema = z.object({
  reviewedFiles: z.record(z.string(), z.boolean()).optional(),
  findingStates: z
    .record(
      z.string(),
      z.object({
        status: FindingTriageStatusSchema,
        reason: z.string().max(500).optional(),
      })
    )
    .optional(),
  addNote: z
    .object({
      filePath: z.string().trim().min(1),
      lineNumber: z.number().int().min(1),
      lineSide: z.enum(['old', 'new']).default('new'),
      content: z.string().trim().min(1).max(4000),
    })
    .optional(),
  updateNote: z
    .object({
      id: z.string().trim().min(1),
      content: z.string().trim().min(1).max(4000),
    })
    .optional(),
  deleteNoteId: z.string().trim().min(1).optional(),
});

function assertValidAnalysisId(analysisId: string): void {
  if (!isValidAnalysisId(analysisId)) {
    throw new SessionValidationError(
      'analysisId inválido. Deve conter exatamente 16 caracteres hexadecimais minúsculos.'
    );
  }
}

function resolveSessionPaths(
  analysisId: string,
  options?: { sessionsDir?: string }
): { sessionsDir: string; targetPath: string } {
  assertValidAnalysisId(analysisId);
  const sessionsDir = path.resolve(options?.sessionsDir ?? DEFAULT_SESSIONS_DIR);
  const targetPath = path.resolve(sessionsDir, `${analysisId}.json`);
  const relative = path.relative(sessionsDir, targetPath);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new SessionValidationError('Caminho de sessão inválido.');
  }
  return { sessionsDir, targetPath };
}

function createEmptySession(analysisId: string): ReviewSessionState {
  return {
    analysisId,
    reviewedFiles: {},
    findingStates: {},
    notes: [],
    updatedAt: new Date().toISOString(),
  };
}

function sanitizeReviewedFiles(raw: unknown): Record<string, boolean> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (FORBIDDEN_RECORD_KEYS.has(key)) continue;
    if (typeof value === 'boolean') {
      result[key] = value;
    }
  }
  return result;
}

function sanitizeFindingStates(
  raw: unknown
): Record<string, { status: FindingTriageStatus; reason?: string }> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, { status: FindingTriageStatus; reason?: string }> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (FORBIDDEN_RECORD_KEYS.has(key)) continue;
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const record = value as { status?: unknown; reason?: unknown };
    const statusParsed = FindingTriageStatusSchema.safeParse(record.status);
    if (!statusParsed.success) continue;
    result[key] = {
      status: statusParsed.data,
      ...(typeof record.reason === 'string' ? { reason: record.reason } : {}),
    };
  }
  return result;
}

function sanitizeNotes(raw: unknown): ReviewerNote[] {
  if (!Array.isArray(raw)) return [];
  const notes: ReviewerNote[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const candidate = item as Partial<ReviewerNote>;
    if (
      typeof candidate.id === 'string' &&
      typeof candidate.filePath === 'string' &&
      typeof candidate.lineNumber === 'number' &&
      Number.isInteger(candidate.lineNumber) &&
      candidate.lineNumber >= 1 &&
      (candidate.lineSide === 'old' || candidate.lineSide === 'new') &&
      typeof candidate.content === 'string' &&
      typeof candidate.createdAt === 'string'
    ) {
      notes.push({
        id: candidate.id,
        filePath: candidate.filePath,
        lineNumber: candidate.lineNumber,
        lineSide: candidate.lineSide,
        content: candidate.content,
        createdAt: candidate.createdAt,
      });
    }
  }
  return notes;
}

/**
 * Lê o estado persistido da sessão de revisão para um `analysisId` válido.
 * Retorna estado inicial vazio caso o arquivo ainda não exista ou esteja corrompido.
 */
export function getReviewSession(
  analysisId: string,
  options?: { sessionsDir?: string }
): ReviewSessionState {
  const { targetPath } = resolveSessionPaths(analysisId, options);
  if (!fs.existsSync(targetPath)) {
    return createEmptySession(analysisId);
  }

  try {
    const raw = fs.readFileSync(targetPath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<ReviewSessionState> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return createEmptySession(analysisId);
    }

    return {
      analysisId,
      reviewedFiles: sanitizeReviewedFiles(parsed.reviewedFiles),
      findingStates: sanitizeFindingStates(parsed.findingStates),
      notes: sanitizeNotes(parsed.notes),
      updatedAt:
        typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return createEmptySession(analysisId);
  }
}

function writeSessionAtomically(
  sessionsDir: string,
  targetPath: string,
  analysisId: string,
  state: ReviewSessionState
): void {
  fs.mkdirSync(sessionsDir, { recursive: true });
  const randomSuffix = crypto.randomBytes(6).toString('hex');
  const tmpPath = path.join(sessionsDir, `${analysisId}.${process.pid}.${randomSuffix}.tmp`);

  try {
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf-8');
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // ignora erro ao limpar arquivo temporário
    }
    throw err;
  }
}

/**
 * Valida o patch com Zod, aplica merge determinístico sobre a sessão atual e
 * persiste atomicamente via arquivo temporário + rename.
 */
export function patchReviewSession(
  analysisId: string,
  rawPatch: unknown,
  options?: { sessionsDir?: string }
): ReviewSessionState {
  const { sessionsDir, targetPath } = resolveSessionPaths(analysisId, options);

  const parsedPatch = ReviewSessionPatchSchema.safeParse(rawPatch);
  if (!parsedPatch.success) {
    const issueSummary = parsedPatch.error.issues
      .map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`)
      .join('; ');
    throw new SessionValidationError(`Payload de sessão inválido: ${issueSummary}`);
  }

  const patch: ReviewSessionPatchRequest = parsedPatch.data;
  const current = getReviewSession(analysisId, options);
  const now = new Date().toISOString();

  const nextReviewedFiles: Record<string, boolean> = { ...current.reviewedFiles };
  if (patch.reviewedFiles) {
    for (const [filePath, reviewed] of Object.entries(patch.reviewedFiles)) {
      if (FORBIDDEN_RECORD_KEYS.has(filePath)) continue;
      nextReviewedFiles[filePath] = reviewed;
    }
  }

  const nextFindingStates: Record<string, { status: FindingTriageStatus; reason?: string }> = {
    ...current.findingStates,
  };
  if (patch.findingStates) {
    for (const [findingId, state] of Object.entries(patch.findingStates)) {
      if (FORBIDDEN_RECORD_KEYS.has(findingId)) continue;
      nextFindingStates[findingId] = {
        status: state.status,
        ...(state.reason !== undefined ? { reason: state.reason } : {}),
      };
    }
  }

  let nextNotes = [...current.notes];

  if (patch.addNote) {
    nextNotes.push({
      id: `note-${crypto.randomBytes(6).toString('hex')}`,
      filePath: patch.addNote.filePath,
      lineNumber: patch.addNote.lineNumber,
      lineSide: patch.addNote.lineSide ?? 'new',
      content: patch.addNote.content,
      createdAt: now,
    });
  }

  if (patch.updateNote) {
    const { id, content } = patch.updateNote;
    nextNotes = nextNotes.map((note) => (note.id === id ? { ...note, content } : note));
  }

  if (patch.deleteNoteId) {
    nextNotes = nextNotes.filter((note) => note.id !== patch.deleteNoteId);
  }

  const nextState: ReviewSessionState = {
    analysisId,
    reviewedFiles: nextReviewedFiles,
    findingStates: nextFindingStates,
    notes: nextNotes,
    updatedAt: now,
  };

  writeSessionAtomically(sessionsDir, targetPath, analysisId, nextState);
  return nextState;
}
