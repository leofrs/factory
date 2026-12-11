import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  ANALYSIS_ID_PATTERN,
  SessionValidationError,
  getReviewSession,
  isValidAnalysisId,
  patchReviewSession,
} from './sessionService.js';

const VALID_ID = '0123456789abcdef';

describe('sessionService', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'changestack-session-test-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('valida analysisId estritamente contra /^[a-f0-9]{16}$/ e rejeita IDs maliciosos com SessionValidationError (400)', () => {
    assert.equal(ANALYSIS_ID_PATTERN.test(VALID_ID), true);
    assert.equal(isValidAnalysisId(VALID_ID), true);

    const maliciousIds = [
      '../evil',
      '../../etc/passwd',
      'abc',
      '0123456789abcde', // 15 chars
      '0123456789abcdef0', // 17 chars
      'ZZZZZZZZZZZZZZZZ',
      '0123456789ABCDEf', // uppercase not allowed
      '0123456789abcde/',
      '',
    ];

    for (const badId of maliciousIds) {
      assert.equal(isValidAnalysisId(badId), false);
      assert.throws(
        () => getReviewSession(badId, { sessionsDir: tempDir }),
        (err: unknown) => err instanceof SessionValidationError && err.httpStatus === 400
      );
      assert.throws(
        () => patchReviewSession(badId, { reviewedFiles: { 'a.ts': true } }, { sessionsDir: tempDir }),
        (err: unknown) => err instanceof SessionValidationError && err.httpStatus === 400
      );
    }
  });

  it('retorna estado inicial vazio para sessão inexistente ou arquivo corrompido', () => {
    const empty = getReviewSession(VALID_ID, { sessionsDir: tempDir });
    assert.equal(empty.analysisId, VALID_ID);
    assert.deepEqual(empty.reviewedFiles, {});
    assert.deepEqual(empty.findingStates, {});
    assert.deepEqual(empty.notes, []);
    assert.ok(typeof empty.updatedAt === 'string' && empty.updatedAt.length > 0);

    fs.writeFileSync(path.join(tempDir, `${VALID_ID}.json`), '{invalid json', 'utf-8');
    const recovered = getReviewSession(VALID_ID, { sessionsDir: tempDir });
    assert.equal(recovered.analysisId, VALID_ID);
    assert.deepEqual(recovered.reviewedFiles, {});
    assert.deepEqual(recovered.findingStates, {});
    assert.deepEqual(recovered.notes, []);
  });

  it('persiste atomicamente arquivos revisados, triagem de findings e CRUD de notas sem deixar arquivos .tmp', () => {
    const step1 = patchReviewSession(
      VALID_ID,
      {
        reviewedFiles: { 'src/app.ts': true, 'src/util.ts': false },
        findingStates: {
          F1: { status: 'accepted' },
          F2: { status: 'dismissed', reason: 'Falso positivo no contexto local' },
        },
        addNote: {
          filePath: 'src/app.ts',
          lineNumber: 42,
          lineSide: 'new',
          content: 'Verificar tratamento de erro aqui.',
        },
      },
      { sessionsDir: tempDir }
    );

    assert.deepEqual(step1.reviewedFiles, { 'src/app.ts': true, 'src/util.ts': false });
    assert.deepEqual(step1.findingStates, {
      F1: { status: 'accepted' },
      F2: { status: 'dismissed', reason: 'Falso positivo no contexto local' },
    });
    assert.equal(step1.notes.length, 1);
    const createdNote = step1.notes[0];
    assert.match(createdNote.id, /^note-[a-f0-9]{12}$/);
    assert.equal(createdNote.filePath, 'src/app.ts');
    assert.equal(createdNote.lineNumber, 42);
    assert.equal(createdNote.lineSide, 'new');
    assert.equal(createdNote.content, 'Verificar tratamento de erro aqui.');

    const step2 = patchReviewSession(
      VALID_ID,
      {
        reviewedFiles: { 'src/util.ts': true },
        findingStates: { F1: { status: 'resolved' } },
        updateNote: {
          id: createdNote.id,
          content: 'Confirmado: tratamento de erro corrigido.',
        },
      },
      { sessionsDir: tempDir }
    );

    assert.deepEqual(step2.reviewedFiles, { 'src/app.ts': true, 'src/util.ts': true });
    assert.deepEqual(step2.findingStates.F1, { status: 'resolved' });
    assert.deepEqual(step2.findingStates.F2, {
      status: 'dismissed',
      reason: 'Falso positivo no contexto local',
    });
    assert.equal(step2.notes.length, 1);
    assert.equal(step2.notes[0].content, 'Confirmado: tratamento de erro corrigido.');

    const step3 = patchReviewSession(
      VALID_ID,
      { deleteNoteId: createdNote.id },
      { sessionsDir: tempDir }
    );
    assert.deepEqual(step3.notes, []);

    // Leitura subsequente preserva tudo
    const reloaded = getReviewSession(VALID_ID, { sessionsDir: tempDir });
    assert.deepEqual(reloaded.reviewedFiles, { 'src/app.ts': true, 'src/util.ts': true });
    assert.deepEqual(reloaded.findingStates.F1, { status: 'resolved' });
    assert.deepEqual(reloaded.notes, []);

    // Garante que nenhum arquivo temporário .tmp sobrou
    const entries = fs.readdirSync(tempDir);
    assert.deepEqual(entries, [`${VALID_ID}.json`]);
  });

  it('rejeita payloads inválidos pelo Zod com SessionValidationError (400)', () => {
    const invalidPayloads: unknown[] = [
      { findingStates: { F1: { status: 'invalid_status' } } },
      { addNote: { filePath: 'src/a.ts', lineNumber: 1, content: '   ' } },
      { addNote: { filePath: '   ', lineNumber: 1, content: 'ok' } },
      { addNote: { filePath: 'src/a.ts', lineNumber: 0, content: 'ok' } },
      { addNote: { filePath: 'src/a.ts', lineNumber: -5, content: 'ok' } },
      { addNote: { filePath: 'src/a.ts', lineNumber: 1.5, content: 'ok' } },
      { updateNote: { id: 'note-123', content: '' } },
      { deleteNoteId: '   ' },
      'not-an-object',
    ];

    for (const payload of invalidPayloads) {
      assert.throws(
        () => patchReviewSession(VALID_ID, payload, { sessionsDir: tempDir }),
        (err: unknown) => err instanceof SessionValidationError && err.httpStatus === 400
      );
    }
  });
});
