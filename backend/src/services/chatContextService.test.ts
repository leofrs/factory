import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatHistoryMessage, FileDiff, ReviewAnalysis } from '../types/review.js';
import {
  MAX_CHAT_DIFF_CHARS,
  MAX_CHAT_HISTORY_MESSAGES,
  buildContextualChatPrompt,
  formatFileDiffForChat,
} from './chatContextService.js';

function makeLargeFileDiff(filePath: string, lineCount: number): FileDiff {
  const lines = [
    { type: 'header' as const, content: '@@ -1,5 +1,5 @@' },
    { type: 'context' as const, content: 'const base = true;', oldLineNumber: 1, newLineNumber: 1 },
    { type: 'remove' as const, content: 'const oldVal = 1;', oldLineNumber: 2 },
    { type: 'add' as const, content: 'const newVal = 2;', newLineNumber: 2 },
  ];
  for (let i = 0; i < lineCount; i++) {
    lines.push({
      type: 'add',
      content: `const line_${i} = "${'x'.repeat(80)}";`,
      newLineNumber: i + 3,
    });
  }
  return {
    filePath,
    status: 'modified',
    additions: lineCount + 1,
    deletions: 1,
    lines,
  };
}

function makeSampleAnalysis(file: FileDiff): ReviewAnalysis {
  return {
    id: '0123456789abcdef',
    generatedAt: '2026-01-01T00:00:00.000Z',
    providerUsed: 'claude',
    fromCache: false,
    isWorkingTree: true,
    repoName: 'demo-repo',
    branchSummary: 'main...HEAD',
    plainLanguageSummary: 'Atualiza validação de sessão.',
    verdict: {
      decision: 'request_changes',
      riskLevel: 'high',
      reasons: ['Falha potencial de autenticação', 'Cobertura de testes insuficiente'],
      pillars: {
        regression: { status: 'pass', findingsCount: 0, summary: 'ok' },
        security: { status: 'fail', findingsCount: 1, summary: '1 achado crítico' },
        performance: { status: 'pass', findingsCount: 0, summary: 'ok' },
        objective: { status: 'not_evaluated', findingsCount: 0, summary: 'n/a' },
        testing: { status: 'warn', findingsCount: 0, summary: 'testes ausentes' },
      },
    },
    commits: [],
    checks: [],
    stats: {
      filesChanged: 1,
      additions: file.additions,
      deletions: file.deletions,
      criticalFindings: 0,
      totalFindings: 1,
      indirectlyImpactedComponents: 1,
    },
    layers: [],
    files: [file],
    contextUnits: [
      {
        id: 'u-1',
        filePath: file.filePath,
        title: 'validateSessionToken',
        summary: 'Valida assinatura e expiração do token.',
        lineRange: '1-45',
        startLine: 1,
        complexity: 'medium',
      },
      {
        id: 'u-other',
        filePath: 'src/other.ts',
        title: 'unrelatedFn',
        summary: 'Não deve aparecer para outro arquivo.',
        lineRange: '1-10',
        startLine: 1,
        complexity: 'low',
      },
    ],
    findings: [],
    blastRadius: { nodes: [], edges: [] },
  };
}

test('formatFileDiffForChat formata linhas +, -, espaço e @@ e trunca em 12.000 chars', () => {
  const file = makeLargeFileDiff('src/auth.ts', 250);
  const formatted = formatFileDiffForChat(file);

  assert.ok(formatted.length <= MAX_CHAT_DIFF_CHARS);
  assert.ok(formatted.includes('@@ -1,5 +1,5 @@'));
  assert.ok(formatted.includes(' [old:1 new:1] const base = true;'));
  assert.ok(formatted.includes('-[old:2 new:-] const oldVal = 1;'));
  assert.ok(formatted.includes('+[old:- new:2] const newVal = 2;'));
  assert.ok(formatted.endsWith('... [diff truncado]'));
});

test('buildContextualChatPrompt inclui diff truncado, últimas 6 mensagens, contextUnits, verdict e callerContext', () => {
  const file = makeLargeFileDiff('src/auth.ts', 250);
  const analysis = makeSampleAnalysis(file);

  const history: ChatHistoryMessage[] = Array.from({ length: 10 }, (_, idx) => ({
    role: idx % 2 === 0 ? 'user' : 'assistant',
    content: `Mensagem histórica ${idx + 1}`,
  }));

  const prompt = buildContextualChatPrompt({
    question: 'Esse fallback pode aceitar token expirado?',
    activeFilePath: 'src/auth.ts',
    activeFinding: {
      id: 'F1',
      filePath: 'src/auth.ts',
      lineNumber: 2,
      lineSide: 'new',
      severity: 'high',
      category: 'security',
      source: 'ai',
      confidence: 'high',
      title: 'Bypass de expiração',
      explanation: 'Não valida exp quando secret é opcional.',
      suggestion: 'Exigir exp válido.',
    },
    history,
    analysis,
    callerContext: '### src/routes.ts:14 — validateSessionToken (em handleLogin, insideLoop=false)',
  });

  // Diff presente e delimitado como dados, respeitando limite de 12.000 chars
  const diffMatch = prompt.match(/<ACTIVE_FILE_DIFF>\n([\s\S]*?)\n<\/ACTIVE_FILE_DIFF>/);
  assert.ok(diffMatch, 'Deve conter bloco <ACTIVE_FILE_DIFF>');
  assert.ok(diffMatch[1].length <= MAX_CHAT_DIFF_CHARS);

  // Últimas 6 mensagens do histórico apenas (mensagens 5..10)
  assert.equal(MAX_CHAT_HISTORY_MESSAGES, 6);
  assert.ok(!prompt.includes('Mensagem histórica 4\n'));
  assert.ok(!prompt.includes('Mensagem histórica 1\n'));
  for (let i = 5; i <= 10; i++) {
    assert.ok(prompt.includes(`Mensagem histórica ${i}`));
  }

  // ContextUnits apenas do arquivo ativo
  assert.ok(prompt.includes('<CONTEXT_UNITS>'));
  assert.ok(prompt.includes('validateSessionToken'));
  assert.ok(!prompt.includes('unrelatedFn'));

  // Verdict e callerContext
  assert.ok(prompt.includes('<VERDICT_SUMMARY>'));
  assert.ok(prompt.includes('request_changes'));
  assert.ok(prompt.includes('Falha potencial de autenticação'));
  assert.ok(prompt.includes('<CALLER_CONTEXT>'));
  assert.ok(prompt.includes('src/routes.ts:14'));
  assert.ok(prompt.includes('<USER_QUESTION>\nEsse fallback pode aceitar token expirado?\n</USER_QUESTION>'));
});
