import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { CodeFinding, ReviewAnalysis, ReviewSessionState } from '../types/review.js';
import { assertReviewContext, canReuseReviewContext, collectReviewEvidence, createReviewSnapshot, withReviewSnapshot } from './reviewContextService.js';
import { collectKnownCommands, generateRemediationPlan, getEligibleFindings, getTriageFingerprint, validateRemediationPlan } from './remediationPromptService.js';
import { buildContextualChatPrompt, formatFileDiffForChat } from './chatContextService.js';
import { CliError } from './cli/types.js';
import { buildCliInvocationPlan, parseClaudeChatResponse } from './cli/adapters.js';

function fixture() {
  const finding: CodeFinding = { id: 'F1', filePath: 'src/amount.js', lineNumber: 1, lineSide: 'new', severity: 'low', category: 'maintainability', source: 'ai', confidence: 'low', title: 'Decimal importado de big.js', explanation: 'O nome Decimal confunde com outra biblioteca.', suggestion: 'Renomear para Big ou reutilizar o helper decimal existente.' };
  const snapshot = createReviewSnapshot({ oldRevision: 'a'.repeat(40), newRevision: 'b'.repeat(40), sources: {
    'src/amount.js': 'const Decimal = require("big.js");\nconst isValidRangeAmount = value => new Decimal(value).round(2).eq(value);',
    'src/decimalHelper.js': 'export const decimalHelper = value => new Big(value).round(2);',
    'package.json': JSON.stringify({ scripts: { test: 'node --test', lint: 'eslint .' } }),
  }, oldSources: {}, rulesText: 'Reutilize os helpers existentes.' });
  const analysis = { id: '0123456789abcdef', repoName: 'demo', branchSummary: 'main...feature', findings: [finding], files: [{ filePath: finding.filePath, status: 'modified', additions: 1, deletions: 0, lines: [{ type: 'add', newLineNumber: 1, content: snapshot.sources[finding.filePath] }] }], contextUnits: [], checks: [], plainLanguageSummary: 'Altera validação decimal.' } as unknown as ReviewAnalysis;
  const session: ReviewSessionState = { analysisId: analysis.id, findingStates: {}, notes: [], reviewedFiles: {}, updatedAt: '2026-12-11' };
  return { finding, snapshot, analysis, session };
}

function planFor(findings: CodeFinding[]) {
  return { verification: findings.map(f => ({ findingIds: [f.id], command: 'git ls-files', expected: 'Localizar a implementação atual e confirmar o import e seus usos antes da correção.' })),
    changes: findings.map(f => ({ id: `c-${f.id}`, findingIds: [f.id], filePath: f.filePath, createFile: false, lineNumber: f.lineNumber, lineSide: f.lineSide ?? 'new', what: 'Corrigir o import e os usos.', how: 'Confirmar a API e renomear Decimal para Big no import e nos dois usos, preservando a semântica.', expected: 'Nome e API consistentes com big.js.', dependsOn: [] as string[] })),
    validation: findings.map(f => ({ findingIds: [f.id], command: 'git diff --check', expected: 'Nenhum erro de whitespace e somente a correção prevista no diff.', divergence: 'Rever o diff e localizar alterações fora do escopo antes de prosseguir.' })) };
}

test('snapshot identity is stable across insertion order and changes with helper contents', () => {
  const { snapshot } = fixture();
  const reordered = createReviewSnapshot({ ...snapshot, sources: Object.fromEntries(Object.entries(snapshot.sources).reverse()) });
  // Ignore computed properties when reconstructing a snapshot, as callers normally do.
  const { version: _v, id: _id, mode: _m, ...input } = snapshot;
  assert.equal(createReviewSnapshot({ ...input, sources: Object.fromEntries(Object.entries(input.sources).reverse()) }).id, snapshot.id);
  assert.notEqual(createReviewSnapshot({ ...input, sources: { ...input.sources, 'src/decimalHelper.js': 'changed' } }).id, snapshot.id);
  assert.equal(reordered.sources['src/amount.js'], snapshot.sources['src/amount.js']);
});

test('server context rejects absent/legacy cache, wrong repo, foreign file/finding and ignores forged finding content', () => {
  const { analysis, snapshot } = fixture();
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'review-context-'));
  try {
    const context = { repoPath: fs.realpathSync(repo), isWorkingTree: false, callerContextByFile: {}, snapshot };
    assert.throws(() => assertReviewContext(analysis, null, repo), /novamente/);
    assert.throws(() => assertReviewContext(analysis, { ...context, snapshot: undefined }, repo), /antiga/);
    assert.throws(() => assertReviewContext(analysis, context, os.tmpdir()), /corresponde/);
    assert.throws(() => assertReviewContext(analysis, context, repo, 'other.js'), /arquivo/);
    assert.throws(() => assertReviewContext(analysis, context, repo, 'src/amount.js', 'F99'), /achado/);
    assert.equal(assertReviewContext(analysis, context, repo, 'src/amount.js', 'F1').finding, analysis.findings[0]);
  } finally { fs.rmSync(repo, { recursive: true, force: true }); }
});

test('captured chat question receives helper evidence and reads only preserved snapshot, with cleanup on error', async () => {
  const { snapshot, analysis, finding } = fixture();
  const question = 'Mostre as duas abordagens, uma por vez: renomear para Big e reutilizar o helper existente.';
  const prompt = buildContextualChatPrompt({ question, analysis, activeFilePath: finding.filePath, activeFinding: finding,
    reviewEvidence: collectReviewEvidence(snapshot, [finding], question), provider: 'claude' });
  assert.match(prompt, /src\/decimalHelper\.js/);
  assert.match(prompt, /decimalHelper = value/);
  assert.match(prompt, /duas abordagens/);
  let tempPath = '';
  await assert.rejects(() => withReviewSnapshot(snapshot, async cwd => {
    tempPath = cwd;
    assert.equal(await fs.promises.readFile(path.join(cwd, finding.filePath), 'utf8'), snapshot.sources[finding.filePath]);
    assert.equal(fs.existsSync(path.join(cwd, '.git')), false);
    throw new Error('simulated CLI timeout');
  }), /timeout/);
  assert.equal(fs.existsSync(tempPath), false);
});

test('chat diff includes selected finding after 12000 chars, including old side', () => {
  const { finding, analysis } = fixture();
  const file = { ...analysis.files[0], lines: Array.from({ length: 500 }, (_, i) => ({ type: 'add' as const, newLineNumber: i + 1, content: `const line${i} = '${'x'.repeat(100)}';` })) };
  file.lines[450].content = 'const lateFinding = require("big.js");';
  const formatted = formatFileDiffForChat(file, 12000, { ...finding, lineNumber: 451 });
  assert.ok(formatted.length <= 12000);
  assert.match(formatted, /lateFinding/);
  const old = { ...file, lines: file.lines.map(line => ({ ...line, type: 'remove' as const, oldLineNumber: line.newLineNumber, newLineNumber: undefined })) };
  assert.match(formatFileDiffForChat(old, 12000, { ...finding, lineNumber: 451, lineSide: 'old' }), /lateFinding/);
});

test('chat adapters restrict Claude to read tools and support Codex snapshot outside Git', async () => {
  for (const provider of ['claude', 'codex'] as const) {
    const plan = await buildCliInvocationPlan({ provider, mode: 'chat', cwd: '/tmp/snapshot', prompt: 'question', resolveBinary: async () => ({ binary: provider, resolvedPath: provider }) });
    try {
      if (provider === 'claude') {
        assert.equal(plan.args[plan.args.indexOf('--tools') + 1], 'Read,Grep,Glob');
        assert.ok(plan.args.includes('--allowedTools'));
        assert.ok(!plan.args.includes('bypassPermissions'));
      } else {
        assert.ok(plan.args.includes('--skip-git-repo-check'));
        assert.equal(plan.args[plan.args.indexOf('--sandbox') + 1], 'read-only');
      }
    } finally { plan.cleanupPaths.forEach(name => fs.rmSync(name, { force: true, recursive: true })); }
  }
});

test('authoritative scope excludes dismissed/resolved findings and checks known commands', () => {
  const { analysis, session, snapshot, finding } = fixture();
  analysis.findings.push({ ...finding, id: 'F2', source: 'tool' }, { ...finding, id: 'F3' }, { ...finding, id: 'F4' });
  session.findingStates = { F1: { status: 'accepted' }, F2: { status: 'open' }, F3: { status: 'dismissed' }, F4: { status: 'resolved' } };
  assert.deepEqual(getEligibleFindings(analysis, session).map(f => f.id), ['F1', 'F2']);
  assert.match(getTriageFingerprint(analysis, session), /dismissed/);
  const commands = collectKnownCommands(analysis, snapshot, analysis.findings);
  assert.ok(commands.includes("npm run 'test'"));
  assert.ok(commands.includes("npm run 'lint'"));
  assert.ok(!commands.some(c => c.includes('invented')));
  assert.ok(commands.some(c => c.startsWith('git grep -n -e ')));
});

test('plan validation rejects omitted/foreign findings, invented commands, lines, paths, placeholders and dependency cycles', () => {
  const { snapshot, finding, analysis } = fixture();
  const commands = collectKnownCommands(analysis, snapshot, [finding]);
  const valid = planFor([finding]);
  assert.equal(validateRemediationPlan(valid, [finding], snapshot, commands).changes.length, 1);
  const alter = (fn: (p: typeof valid) => void, pattern: RegExp) => { const p = structuredClone(valid); fn(p); assert.throws(() => validateRemediationPlan(p, [finding], snapshot, commands), pattern); };
  alter(p => { p.validation[0].findingIds = ['F99']; }, /desconhecido/);
  assert.throws(() => validateRemediationPlan(valid, [finding, { ...finding, id: 'F2' }], snapshot, commands), /todos/);
  alter(p => { p.verification[0].command = 'npm run invented'; }, /Comando/);
  alter(p => { p.changes[0].lineNumber = 999; }, /Linha/);
  alter(p => { p.changes[0].filePath = '../outside.js'; }, /Caminho/);
  alter(p => { p.changes[0].filePath = 'unknown.js'; }, /Arquivo/);
  alter(p => { p.changes[0].how = '[instrução objetiva]'; }, /placeholders/);
  alter(p => { p.changes[0].dependsOn = [p.changes[0].id]; }, /Ciclo/);
});

test('controlled CLI integration produces full template, repairs once, caches and invalidates triage/provider', async () => {
  const { analysis, snapshot, session } = fixture();
  let calls = 0, tempPath = '';
  const request = { repoPath: '/demo-repo', cliProvider: 'custom' as const, customCliCommand: 'fixture-cli', triageFingerprint: getTriageFingerprint(analysis, session) };
  const runCli: NonNullable<Parameters<typeof generateRemediationPlan>[0]['runCli']> = async (_provider, prompt, cwd, _custom, options) => {
    calls++; tempPath = cwd;
    assert.match(prompt, /decimalHelper/);
    assert.equal(options?.phase, 'remediation');
    assert.equal(fs.readFileSync(path.join(cwd, 'src/amount.js'), 'utf8'), snapshot.sources['src/amount.js']);
    if (calls === 1) return '{}';
    return JSON.stringify(planFor(analysis.findings));
  };
  const result = await generateRemediationPlan({ analysis, snapshot, session, request, runCli });
  assert.equal(calls, 2);
  assert.equal(fs.existsSync(tempPath), false);
  assert.deepEqual(result.findingIds, ['F1']);
  for (const title of ['## 1. Verificar o comportamento atual', '## 2. Implementar a solução', '## 3. Validar a implementação']) assert.ok(result.markdown.includes(title));
  for (const field of ['**Onde:**', '**O que:**', '**Como:**', '**Resultado esperado:**', '**Comando:**', '**Em caso de divergência:**']) assert.ok(result.markdown.includes(field));
  assert.match(result.markdown, /Prosseguir somente quando todos os critérios de aceitação forem atendidos\./);
  assert.equal((await generateRemediationPlan({ analysis, snapshot, session, request, runCli })).fromCache, true);
  assert.equal(calls, 2);
  await generateRemediationPlan({ analysis, snapshot, session, request: { ...request, customCliCommand: 'fixture-cli-other' }, runCli });
  assert.equal(calls, 3);
  session.findingStates.F1 = { status: 'resolved' };
  await assert.rejects(() => generateRemediationPlan({ analysis, snapshot, session, request, runCli }), /triagem/);
  const empty = await generateRemediationPlan({ analysis, snapshot, session, request: { ...request, triageFingerprint: getTriageFingerprint(analysis, session) }, runCli });
  assert.equal(empty.markdown, ''); assert.equal(calls, 3);
});

test('global reconciliation orders dependencies across batches without omitting findings', async () => {
  const { analysis, snapshot, session, finding } = fixture();
  const sources: Record<string, string> = {};
  analysis.findings = Array.from({ length: 3 }, (_, i) => {
    const filePath = `src/file${i}.js`;
    sources[filePath] = Array.from({ length: 100 }, () => 'x'.repeat(600)).join('\n');
    return { ...finding, id: `F${i + 10}`, filePath, lineNumber: 45 };
  });
  const large = createReviewSnapshot({ ...snapshot, sources });
  let calls = 0;
  const result = await generateRemediationPlan({ analysis, snapshot: large, session,
    request: { repoPath: '/large', cliProvider: 'custom', triageFingerprint: getTriageFingerprint(analysis, session) },
    runCli: async (_provider, prompt) => {
      calls++;
      const data = JSON.parse(prompt.split('DADOS: ')[1]);
      const plan = planFor(data.findings);
      if (data.plans) { plan.changes.reverse(); plan.changes[0].dependsOn = ['c-F10']; }
      return JSON.stringify(plan);
    } });
  assert.equal(calls, 4);
  assert.deepEqual(result.findingIds, ['F10', 'F11', 'F12']);
  assert.ok(result.markdown.indexOf('### c-F10') < result.markdown.indexOf('### c-F12'));
});

test('triage change during generation invalidates the result', async () => {
  const { analysis, snapshot, session } = fixture();
  const request = { repoPath: '/race', cliProvider: 'custom' as const, customCliCommand: 'race-fixture', triageFingerprint: getTriageFingerprint(analysis, session) };
  await assert.rejects(() => generateRemediationPlan({ analysis, snapshot, session, request, checkSession: () => ({ ...session, findingStates: { F1: { status: 'dismissed' } } }), runCli: async () => JSON.stringify(planFor(analysis.findings)) }), /durante/);
});

test('Python checks contribute real commands and preserve their working directory without npm assumptions', () => {
  const { analysis, snapshot, finding } = fixture();
  delete snapshot.sources['package.json'];
  analysis.checks = [
    { id: 'python-test', kind: 'test', name: 'Pytest', command: 'pytest -q --tb=short', cwd: '.', status: 'failed', durationMs: 1, summary: 'Failed', findings: [] },
    { id: 'python-lint', kind: 'lint', name: 'Ruff', command: 'ruff check app.py', cwd: 'services/python', status: 'passed', durationMs: 1, summary: 'OK', findings: [] },
    { id: 'setup', kind: 'test', name: 'Setup', command: 'git worktree / quality checks', status: 'error', durationMs: 1, summary: 'Error', findings: [] },
  ];
  const commands = collectKnownCommands(analysis, snapshot, [finding]);
  assert.ok(commands.includes('pytest -q --tb=short'));
  assert.ok(commands.includes("cd 'services/python' && ruff check app.py"));
  assert.ok(!commands.some(command => command.startsWith('npm')));
  assert.ok(!commands.includes('git worktree / quality checks'));
});

test('Codex remediation phase runs against a snapshot without requiring Git metadata', async () => {
  const plan = await buildCliInvocationPlan({ provider: 'codex', mode: 'analysis', phase: 'remediation', cwd: '/tmp/snapshot', prompt: 'plan', resolveBinary: async () => ({ binary: 'codex', resolvedPath: 'codex' }) });
  try {
    assert.ok(plan.args.includes('--skip-git-repo-check'));
    const schema = JSON.parse(fs.readFileSync(plan.args[plan.args.indexOf('--output-schema') + 1], 'utf8'));
    assert.deepEqual(schema.required, ['verification', 'changes', 'validation']);
  } finally { plan.cleanupPaths.forEach(name => fs.rmSync(name, { force: true, recursive: true })); }
});

test('Claude structured permission denials are distinguished from model prose', () => {
  assert.equal(parseClaudeChatResponse(JSON.stringify({ type: 'result', result: 'Resposta com código', permission_denials: [] })), 'Resposta com código');
  assert.throws(() => parseClaudeChatResponse(JSON.stringify({ type: 'result', result: 'parcial', permission_denials: [{ tool_name: 'Read' }] })), error => error instanceof CliError && error.code === 'CLI_PERMISSION_ERROR');
  assert.equal(parseClaudeChatResponse('Não consegui consultar o repositório'), 'Não consegui consultar o repositório');
});

test('analysis cache is reusable only with its matching versioned sidecar and repository', () => {
  const { snapshot } = fixture();
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'review-cache-'));
  try {
    const context = { repoPath: fs.realpathSync(repo), isWorkingTree: false, callerContextByFile: {}, snapshot };
    assert.equal(canReuseReviewContext(context, snapshot, repo), true);
    assert.equal(canReuseReviewContext(null, snapshot, repo), false);
    assert.equal(canReuseReviewContext({ ...context, snapshot: undefined }, snapshot, repo), false);
    assert.equal(canReuseReviewContext({ ...context, snapshot: { ...snapshot, version: 0 } }, snapshot, repo), false);
    assert.equal(canReuseReviewContext({ ...context, snapshot: { ...snapshot, id: 'old' } }, snapshot, repo), false);
    assert.equal(canReuseReviewContext(context, snapshot, os.tmpdir()), false);
  } finally { fs.rmSync(repo, { recursive: true, force: true }); }
});
