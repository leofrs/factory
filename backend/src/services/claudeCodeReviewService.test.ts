import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { promisify } from 'node:util';
import path from 'node:path';
import test from 'node:test';
import type { CodeFinding, FileDiff } from '../types/review.js';
import { analyzeWithReviewEngine, includeNativeFindingContext, NATIVE_REVIEW_COMMAND, parseNativeAdaptation, splitNativeReviewFindings, validateReviewEngine, withNativeReviewRepository } from './claudeCodeReviewService.js';
import { createReviewSnapshot } from './reviewContextService.js';
import { computeDiffHash } from './cacheService.js';
import { buildCliInvocationPlan, parseClaudeChatResponse, parseClaudeStructuredResponse } from './cli/adapters.js';
import { CliError } from './cli/types.js';
import { mergeToolAndAiFindings } from './checksService.js';
import { computeReviewVerdict } from './verdictService.js';

const execFileAsync = promisify(execFile);
function fixture() {
  const source = Array.from({ length: 20 }, (_, index) => `export const value${index + 1} = ${index + 1};`).join('\n');
  const snapshot = createReviewSnapshot({ oldRevision: 'a'.repeat(40), newRevision: 'b'.repeat(40),
    sources: { 'src/a.ts': source, 'src/added.ts': 'export const added = true;', 'src/helper.ts': 'export const helper = 1;' },
    oldSources: { 'src/a.ts': source.replace('value1 = 1', 'value1 = 0'), 'src/deleted.ts': 'export const removed = true;' }, rulesText: '' });
  const files: FileDiff[] = [
    { filePath: 'src/a.ts', status: 'modified', additions: 1, deletions: 1, lines: [{ type: 'remove', content: 'export const value1 = 0;', oldLineNumber: 1 }, { type: 'add', content: 'export const value1 = 1;', newLineNumber: 1 }] },
    { filePath: 'src/added.ts', status: 'added', additions: 1, deletions: 0, lines: [{ type: 'add', content: snapshot.sources['src/added.ts'], newLineNumber: 1 }] },
    { filePath: 'src/deleted.ts', status: 'deleted', additions: 0, deletions: 1, lines: [{ type: 'remove', content: snapshot.oldSources['src/deleted.ts'], oldLineNumber: 1 }] },
  ];
  const finding: CodeFinding = { id: 'original-id', filePath: 'src/a.ts', lineNumber: 15, lineSide: 'new', source: 'ai', category: 'bug', severity: 'high', confidence: 'high', title: 'Valor incorreto', explanation: 'O valor quebra o cálculo.', suggestion: 'Corrigir o valor.' };
  const nativeOutput = 'src/a.ts:15 — O valor quebra o cálculo.';
  const adaptation = { plainLanguageSummary: 'Revisão do Claude Code.', layers: [], contextUnits: [], nativeFindingCount: 1, findings: [{ ...finding, nativeEvidence: nativeOutput }] };
  return { snapshot, files, finding, nativeOutput, adaptation };
}

test('engines are validated and partition cache identity while legacy requests remain platform reviews', () => {
  validateReviewEngine(undefined, 'codex');
  validateReviewEngine('platform', 'custom');
  validateReviewEngine('claude-code', 'claude');
  assert.throws(() => validateReviewEngine('claude-code', 'codex'), /requer/);
  assert.throws(() => validateReviewEngine('invalid', 'claude'), /inválido/);
  const hash = (reviewEngine?: 'platform' | 'claude-code') => computeDiffHash('/repo', 'diff', 'claude', undefined, { reviewEngine });
  assert.equal(hash(), hash('platform'));
  assert.notEqual(hash('platform'), hash('claude-code'));
});

test('native adapter enables local read tools and preserves the actual slash command', async () => {
  const plan = await buildCliInvocationPlan({ provider: 'claude', mode: 'native-review', prompt: NATIVE_REVIEW_COMMAND, cwd: '/tmp', resolveBinary: async () => ({ binary: 'claude', resolvedPath: '/bin/claude' }) });
  assert.equal(plan.stdinContent, '/code-review HEAD~1..HEAD');
  assert.equal(plan.args[plan.args.indexOf('--output-format') + 1], 'json');
  assert.match(plan.args[plan.args.indexOf('--tools') + 1], /Bash/);
  assert.match(plan.args[plan.args.indexOf('--disallowedTools') + 1], /Edit,Write/);
  assert.equal(plan.args.includes('--dangerously-skip-permissions'), false);
  assert.equal(parseClaudeChatResponse(JSON.stringify({ type: 'result', result: 'Relatório original', permission_denials: [] })), 'Relatório original');
  assert.throws(() => parseClaudeChatResponse(JSON.stringify({ type: 'result', result: 'parcial', permission_denials: [{ tool_name: 'Bash' }] })), /recusou/);
});

test('native snapshot compares only preserved base/target and is removed on success and failure', async () => {
  const { files, snapshot } = fixture();
  let temporary = '';
  await withNativeReviewRepository({ repoPath: '/unused', files, snapshot }, async cwd => {
    temporary = cwd;
    const git = async (args: string[]) => (await execFileAsync('git', args, { cwd })).stdout;
    assert.equal((await git(['status', '--porcelain'])).trim(), '');
    assert.equal(await git(['show', 'HEAD~1:src/a.ts']), snapshot.oldSources['src/a.ts']);
    assert.equal(await git(['show', 'HEAD:src/a.ts']), snapshot.sources['src/a.ts']);
    assert.equal(await git(['show', 'HEAD~1:src/deleted.ts']), snapshot.oldSources['src/deleted.ts']);
    assert.equal(await git(['show', 'HEAD:src/added.ts']), snapshot.sources['src/added.ts']);
    assert.equal(await git(['show', 'HEAD~1:src/helper.ts']), snapshot.sources['src/helper.ts']);
    assert.equal((await git(['diff', '--name-only', 'HEAD~1..HEAD'])).trim().split('\n').length, 3);
    assert.equal((await git(['rev-parse', 'origin/HEAD'])).trim(), (await git(['rev-parse', 'HEAD~1'])).trim());
  });
  await assert.rejects(fs.stat(temporary), { code: 'ENOENT' });
  await assert.rejects(() => withNativeReviewRepository({ repoPath: '/unused', files, snapshot }, async cwd => { temporary = cwd; throw new Error('timeout'); }), /timeout/);
  await assert.rejects(fs.stat(temporary), { code: 'ENOENT' });
});

test('adaptation preserves citations and rejects missing coverage, fabricated evidence, files and coordinates', () => {
  const { files, snapshot, nativeOutput, adaptation } = fixture();
  const parse = (value: unknown) => parseNativeAdaptation(JSON.stringify(value), nativeOutput, files, snapshot);
  assert.equal(parse(adaptation).findings[0].lineNumber, 15);
  const invalid = (mutate: (value: typeof adaptation) => void) => {
    const value = structuredClone(adaptation); mutate(value);
    assert.throws(() => parse(value), (error: unknown) => error instanceof CliError && error.code === 'CLI_INVALID_JSON');
  };
  invalid(value => { value.nativeFindingCount = 2; });
  invalid(value => { value.findings[0].nativeEvidence = 'Invented evidence'; });
  invalid(value => { value.findings[0].filePath = '../outside.ts'; });
  invalid(value => { value.findings[0].lineNumber = 999; });
  invalid(value => { value.findings[0].lineNumber = 0; });
  const empty = { ...adaptation, nativeFindingCount: 0, findings: [] };
  assert.deepEqual(parseNativeAdaptation(JSON.stringify(empty), 'No issues found.', files, snapshot).findings, []);
});

test('native snapshot handles replacements between directories and files', async () => {
  const snapshot = createReviewSnapshot({ oldRevision: 'base', newRevision: null, sources: { 'a/child.ts': 'new child', b: 'new file' }, oldSources: { a: 'old file', 'b/child.ts': 'old child' }, rulesText: '' });
  const files: FileDiff[] = [
    { filePath: 'a', status: 'deleted', additions: 0, deletions: 1, lines: [] },
    { filePath: 'a/child.ts', status: 'added', additions: 1, deletions: 0, lines: [] },
    { filePath: 'b/child.ts', status: 'deleted', additions: 0, deletions: 1, lines: [] },
    { filePath: 'b', status: 'added', additions: 1, deletions: 0, lines: [] },
  ];
  await withNativeReviewRepository({ repoPath: '/unused', snapshot, files }, async cwd => {
    assert.equal(await fs.readFile(path.join(cwd, 'a/child.ts'), 'utf8'), 'new child');
    assert.equal(await fs.readFile(path.join(cwd, 'b'), 'utf8'), 'new file');
    assert.equal((await execFileAsync('git', ['show', 'HEAD~1:a'], { cwd })).stdout, 'old file');
  });
});

test('cited context outside the original diff is visible on the correct side and keeps diff statistics', () => {
  const { files, finding, snapshot } = fixture();
  const before = files.map(file => [file.additions, file.deletions]);
  includeNativeFindingContext(files, [finding, { ...finding, id: 'old', lineSide: 'old' }], snapshot);
  assert.ok(files[0].lines.some(line => line.newLineNumber === 15 && line.content === snapshot.sources['src/a.ts'].split('\n')[14]));
  assert.ok(files[0].lines.some(line => line.oldLineNumber === 15 && line.newLineNumber === undefined));
  assert.deepEqual(files.map(file => [file.additions, file.deletions]), before);
  const count = files[0].lines.length;
  includeNativeFindingContext(files, [finding], snapshot);
  assert.equal(files[0].lines.length, count);
});

test('native pipeline calls /code-review once, only adapts afterward, preserves AST and original artifacts', async () => {
  const { files, snapshot, nativeOutput, adaptation } = fixture();
  const calls: string[] = [], stages: string[] = [];
  let nativeDir = '';
  const result = await analyzeWithReviewEngine({ provider: 'claude', reviewEngine: 'claude-code', repoPath: '/unused', snapshot, rawDiff: 'original-diff', files,
    staticBlast: { nodes: [], edges: [], indirectlyImpacted: [] }, sources: snapshot.sources, oldSources: snapshot.oldSources,
    precomputedAst: { reviewable: files, noise: [], manifest: [], units: [{ id: 'ast1', filePath: 'src/a.ts', title: 'AST real', symbolName: 'value1', signature: 'export const value1', summary: 'AST summary', lineRange: '1-20', startLine: 1, endLine: 20, revision: 'new', complexity: 'low' }] },
    callbacks: { onStage: event => { stages.push(event.step); } },
    _runCli: async (provider, prompt, cwd, _custom, options) => {
      calls.push(options?.mode ?? ''); assert.equal(provider, 'claude');
      if (options?.mode === 'native-review') {
        nativeDir = cwd; assert.equal(prompt, NATIVE_REVIEW_COMMAND);
        assert.equal(await fs.readFile(path.join(cwd, 'src/a.ts'), 'utf8'), snapshot.sources['src/a.ts']);
        return nativeOutput;
      }
      assert.match(prompt, /não um segundo revisor/);
      assert.ok(prompt.includes(nativeOutput));
      return JSON.stringify({ ...adaptation, contextUnits: [{ id: 'invented', startLine: 900, filePath: 'other.ts' }] });
    },
  });
  assert.deepEqual(calls, ['native-review', 'analysis']);
  assert.deepEqual(stages, ['native_review', 'native_adaptation']);
  assert.equal(result.findings[0].id, 'F1');
  assert.equal(result.contextUnits[0].id, 'ast1');
  assert.equal(result.contextUnits[0].startLine, 1);
  assert.equal(result.reviewArtifacts?.find(item => item.name === 'review-original.md')?.content, nativeOutput);
  assert.equal(result.reviewArtifacts?.find(item => item.name === 'comparacao.diff')?.content, 'original-diff');
  await assert.rejects(fs.stat(nativeDir), { code: 'ENOENT' });
});

test('native pipeline repairs adaptation once and propagates auth errors without invoking a platform review', async () => {
  const { files, snapshot, nativeOutput, adaptation } = fixture();
  const base = { provider: 'claude' as const, reviewEngine: 'claude-code' as const, repoPath: '/unused', snapshot, rawDiff: '', files,
    staticBlast: { nodes: [], edges: [], indirectlyImpacted: [] }, precomputedAst: { reviewable: files, noise: [], manifest: [], units: [] } };
  let calls = 0;
  const result = await analyzeWithReviewEngine({ ...base, _runCli: async (_p, _prompt, _cwd, _custom, options) => {
    calls++;
    if (options?.mode === 'native-review') return nativeOutput;
    return calls === 2 ? '{}' : JSON.stringify(adaptation);
  } });
  assert.equal(calls, 3); assert.equal(result.findings.length, 1);
  calls = 0;
  await assert.rejects(() => analyzeWithReviewEngine({ ...base, _runCli: async () => { calls++; throw new CliError('CLI_AUTH_ERROR', 401, 'Login necessário'); } }), /Login necessário/);
  assert.equal(calls, 1);
});

test('second block uses Claude structured output and extracts structured_output rather than result prose', async () => {
  const plan = await buildCliInvocationPlan({ provider: 'claude', mode: 'analysis', phase: 'native-adaptation', prompt: 'second block', cwd: '/tmp',
    resolveBinary: async () => ({ binary: 'claude', resolvedPath: '/bin/claude' }) });
  assert.equal(plan.args[plan.args.indexOf('--output-format') + 1], 'json');
  const schema = JSON.parse(plan.args[plan.args.indexOf('--json-schema') + 1]);
  assert.ok(schema.properties.findings.items.required.includes('nativeFindingId'));
  const structured = { findings: [], nativeFindingCount: 0 };
  const envelope = JSON.stringify({ type: 'result', result: 'I prepared the requested JSON.', structured_output: structured, permission_denials: [] });
  assert.deepEqual(JSON.parse(plan.parseStdout!(envelope)), structured);
  assert.equal(parseClaudeStructuredResponse('{"findings":[]}'), '{"findings":[]}');
  assert.throws(() => parseClaudeStructuredResponse('{"type":"result","is_error":true,"result":"schema error"}'), /não concluiu/);
});

async function textReviewFixture() {
  const nativeOutput = await fs.readFile(new URL('./fixtures/claude-code-review.txt', import.meta.url), 'utf8');
  const sources = { 'modules/api/appcenterapi.js': Array(260).fill('// appcenter').join('\n'),
    'modules/api/invoiceapi.js': Array(1840).fill('// invoice').join('\n'), 'modules/ui/application_details.js': Array(60).fill('// UI').join('\n') };
  const files: FileDiff[] = ['modules/api/appcenterapi.js', 'modules/ui/application_details.js'].map(filePath => ({ filePath, status: 'modified', additions: 1, deletions: 1, lines: [] }));
  const snapshot = createReviewSnapshot({ oldRevision: 'base', newRevision: null, sources,
    oldSources: { 'modules/api/appcenterapi.js': sources['modules/api/appcenterapi.js'], 'modules/ui/application_details.js': sources['modules/ui/application_details.js'] }, rulesText: '' });
  const paths = ['appcenterapi.js', '/tmp/native-test/modules/api/invoiceapi.js', '.\\modules\\api\\appcenterapi.js', 'appcenterapi.js', 'appcenterapi.js', 'application_details.js', 'appcenterapi.js'];
  const lines = ['249', '1695-1830', 249, 168, 209, 38, 166];
  const items = splitNativeReviewFindings(nativeOutput);
  const adaptation = { plainLanguageSummary: 'Três pontos importantes e quatro ajustes menores, ainda não confirmados no código.', layers: [], contextUnits: [], nativeFindingCount: 7,
    findings: items.map((item, index) => ({ nativeFindingId: item.id, id: item.id, filePath: paths[index], lineNumber: lines[index], lineSide: 'new',
      severity: index < 3 ? 'high' : 'low', category: 'bug', confidence: 'high', title: item.text.split(' (')[0], explanation: item.text, suggestion: 'Conferir o comportamento descrito antes de implementar a correção.', suggestedCode: null, exploitPathNodeIds: null })) };
  return { nativeOutput, files, snapshot, items, adaptation };
}

test('reported text includes all 3 Important and 4 Nits and resolves shorthand, ranges and unchanged files', async () => {
  const { nativeOutput, files, snapshot, items, adaptation } = await textReviewFixture();
  assert.equal(items.length, 7);
  assert.deepEqual(items.map(item => item.section), ['Important', 'Important', 'Important', 'Nits', 'Nits', 'Nits', 'Nits']);
  assert.ok(items.every(item => !item.text.includes("I'd start")));
  const parsed = parseNativeAdaptation(JSON.stringify(adaptation), nativeOutput, files, snapshot, { roots: ['/tmp/native-test'] });
  assert.equal(parsed.findings.length, 7);
  assert.equal(parsed.reviewIncomplete, undefined);
  assert.equal(parsed.findings[1].filePath, 'modules/api/invoiceapi.js');
  assert.equal(parsed.findings[1].lineNumber, 1695);
  assert.equal(parsed.findings[2].filePath, 'modules/api/appcenterapi.js');
  assert.equal(parsed.findings[5].filePath, 'modules/ui/application_details.js');
  assert.ok(parsed.findings.every(finding => finding.confidence === 'low'));
  assert.equal(mergeToolAndAiFindings([], parsed.findings).length, 7, 'N1 and N3 are separate issues on appcenterapi.js:249');
  assert.equal(mergeToolAndAiFindings([{ ...parsed.findings[0], id: 'T1', source: 'tool', nativeFindingId: undefined }], parsed.findings).length, 8);
  const omitNits = { ...adaptation, nativeFindingCount: 3, findings: adaptation.findings.slice(0, 3) };
  assert.throws(() => parseNativeAdaptation(JSON.stringify(omitNits), nativeOutput, files, snapshot, { roots: ['/tmp/native-test'] }), error => error instanceof CliError && !!error.details?.includes('N4, N5, N6, N7'));
});

test('text pipeline executes the native block before the adaptation block and exposes unchanged cited files', async () => {
  const { nativeOutput, files, snapshot, adaptation } = await textReviewFixture();
  adaptation.findings[1].filePath = 'invoiceapi.js';
  const order: string[] = [];
  const result = await analyzeWithReviewEngine({ provider: 'claude', reviewEngine: 'claude-code', repoPath: '/unused', snapshot, rawDiff: 'diff', files,
    staticBlast: { nodes: [], edges: [], indirectlyImpacted: [] }, precomputedAst: { reviewable: files, noise: [], manifest: [], units: [] },
    _runCli: async (_provider, prompt, _cwd, _custom, options) => {
      order.push(options?.phase ?? options?.mode ?? '');
      if (options?.mode === 'native-review') return nativeOutput;
      assert.ok(prompt.includes(nativeOutput));
      assert.match(prompt, /ITENS ORIGINAIS \(7/);
      assert.ok(prompt.includes('modules/api/invoiceapi.js'));
      return JSON.stringify(adaptation);
    } });
  assert.deepEqual(order, ['native-review', 'native-adaptation']);
  assert.equal(result.findings.length, 7);
  const reference = files.find(file => file.filePath === 'modules/api/invoiceapi.js');
  assert.ok(reference?.isReviewReference);
  assert.equal(reference.additions + reference.deletions, 0);
  assert.ok(reference.lines.some(line => line.newLineNumber === 1695));
});

test('partial adaptation preserves valid findings, original report and actionable diagnostics after repair', async () => {
  const { nativeOutput, files, snapshot, adaptation } = await textReviewFixture();
  adaptation.findings[1].filePath = 'missing-invoice.js';
  let calls = 0;
  const result = await analyzeWithReviewEngine({ provider: 'claude', reviewEngine: 'claude-code', repoPath: '/unused', snapshot, rawDiff: 'diff', files,
    staticBlast: { nodes: [], edges: [], indirectlyImpacted: [] }, precomputedAst: { reviewable: files, noise: [], manifest: [], units: [] },
    _runCli: async (_p, prompt, _cwd, _custom, options) => {
      calls++;
      if (options?.mode === 'native-review') return nativeOutput;
      if (calls === 3) assert.match(prompt, /Achado 2: caminho não encontrado/);
      return JSON.stringify(adaptation);
    } });
  assert.equal(calls, 3);
  assert.equal(result.findings.length, 6);
  assert.equal(result.reviewIncomplete, true);
  assert.ok(result.reviewWarnings?.some(warning => warning.includes('N2')));
  assert.equal(result.reviewArtifacts?.find(item => item.name === 'review-original.md')?.content, nativeOutput);
  const diagnostics = result.reviewArtifacts?.find(item => item.name === 'diagnostico-adaptacao.json');
  assert.equal(JSON.parse(diagnostics!.content).length, 2);
});

test('unusable JSON does not discard native text or manufacture a clean review', async () => {
  const { files, snapshot, nativeOutput } = fixture();
  const result = await analyzeWithReviewEngine({ provider: 'claude', reviewEngine: 'claude-code', repoPath: '/unused', snapshot, rawDiff: '', files,
    staticBlast: { nodes: [], edges: [], indirectlyImpacted: [] }, precomputedAst: { reviewable: files, noise: [], manifest: [], units: [] },
    _runCli: async (_p, _prompt, _cwd, _custom, options) => options?.mode === 'native-review' ? nativeOutput : 'Not JSON',
  });
  assert.equal(result.reviewIncomplete, true);
  assert.deepEqual(result.findings, []);
  assert.equal(result.reviewArtifacts?.find(item => item.name === 'review-original.md')?.content, nativeOutput);
  const verdict = computeReviewVerdict({ findings: result.findings, reviewIncomplete: result.reviewIncomplete });
  assert.equal(verdict.decision, 'approve_with_comments');
  assert.ok(verdict.reasons.some(reason => reason.includes('incompleta')));
});

async function jsonReviewFixture() {
  const nativeOutput = await fs.readFile(new URL('./fixtures/claude-code-review-array.json', import.meta.url), 'utf8');
  const records = JSON.parse(nativeOutput) as Array<{ file: string; line: number; summary: string; failure_scenario: string; severity: string }>;
  const sources = Object.fromEntries(['modules/api/invoiceapi.js', 'modules/api/appcenterapi.js', 'test/unit/modules/api/appcenterapi.test.js'].map(file => [file, Array(1800).fill('// preserved source').join('\n')]));
  const files: FileDiff[] = ['modules/api/appcenterapi.js', 'test/unit/modules/api/appcenterapi.test.js'].map(filePath => ({ filePath, status: 'modified', additions: 1, deletions: 0, lines: [{ type: 'add', content: '// preserved source', newLineNumber: 10 }] }));
  const snapshot = createReviewSnapshot({ oldRevision: 'base', newRevision: null, sources, oldSources: Object.fromEntries(files.map(file => [file.filePath, sources[file.filePath]])), rulesText: '' });
  const adaptation = { plainLanguageSummary: 'Dois pontos importantes e quatro observações.', nativeFindingCount: 6, layers: [], contextUnits: [], findings: records.map((record, index) => ({
    id: `F${index + 1}`, nativeFindingId: `N${index + 1}`, filePath: record.file, lineNumber: record.line, lineSide: 'new',
    severity: record.severity === 'important' ? 'high' : 'low', category: 'bug', confidence: 'medium',
    title: `Ponto original ${index + 1}`, explanation: record.summary, suggestion: 'Conferir o cenário informado e aplicar a solução descrita.',
  })) };
  return { nativeOutput, records, files, snapshot, adaptation };
}

test('extracts all six original JSON records from raw arrays, Markdown fences and object wrappers', async () => {
  const { nativeOutput, records } = await jsonReviewFixture();
  for (const format of [nativeOutput, `\`\`\`json\n${nativeOutput}\n\`\`\``, JSON.stringify({ findings: records }), JSON.stringify({ issues: records }), JSON.stringify(records)]) {
    const items = splitNativeReviewFindings(format);
    assert.equal(items.length, 6);
    assert.deepEqual(items.map(item => item.id), ['N1', 'N2', 'N3', 'N4', 'N5', 'N6']);
    assert.deepEqual(items.map(item => item.location), records.map(record => ({ filePath: record.file, lineNumber: record.line })));
    assert.equal(JSON.parse(items[0].text).failure_scenario, records[0].failure_scenario);
    assert.equal(items[0].section, 'important');
    assert.equal(items[5].section, 'nit');
  }
  assert.deepEqual(splitNativeReviewFindings('[]'), []);
});

test('JSON provenance uses extracted IDs instead of requiring reserialized records to be literal substrings', async () => {
  const { nativeOutput, files, snapshot, adaptation } = await jsonReviewFixture();
  const compact = JSON.stringify(JSON.parse(nativeOutput));
  assert.equal(compact.includes(splitNativeReviewFindings(compact)[0].text), false);
  const result = parseNativeAdaptation(JSON.stringify(adaptation), compact, files, snapshot);
  assert.equal(result.findings.length, 6);
  assert.equal(result.reviewIncomplete, undefined);
  const shifted = structuredClone(adaptation);
  shifted.findings[0].filePath = 'modules/api/appcenterapi.js';
  shifted.findings[0].lineNumber = 50;
  const preserved = parseNativeAdaptation(JSON.stringify(shifted), compact, files, snapshot);
  assert.equal(preserved.findings[0].filePath, 'modules/api/invoiceapi.js');
  assert.equal(preserved.findings[0].lineNumber, 1694);
  shifted.findings[0].nativeFindingId = 'N999';
  assert.throws(() => parseNativeAdaptation(JSON.stringify(shifted), compact, files, snapshot), error => error instanceof CliError && !!error.details?.includes('referência ao item original'));
});

test('fenced JSON review produces six findings with visible code anchors, including an unchanged referenced file', async () => {
  const { nativeOutput, records, files, snapshot, adaptation } = await jsonReviewFixture();
  const fenced = `\`\`\`json\n${nativeOutput}\n\`\`\``;
  const calls: string[] = [];
  const result = await analyzeWithReviewEngine({ provider: 'claude', reviewEngine: 'claude-code', repoPath: '/unused', snapshot, rawDiff: 'diff', files,
    staticBlast: { nodes: [], edges: [], indirectlyImpacted: [] }, precomputedAst: { reviewable: files, noise: [], manifest: [], units: [] },
    _runCli: async (_p, prompt, _cwd, _custom, options) => {
      calls.push(options?.phase ?? options?.mode ?? '');
      if (options?.mode === 'native-review') return fenced;
      assert.match(prompt, /ITENS ORIGINAIS \(6/);
      assert.ok(prompt.includes('failure_scenario'));
      return JSON.stringify(adaptation);
    } });
  assert.deepEqual(calls, ['native-review', 'native-adaptation']);
  assert.equal(result.reviewIncomplete, undefined);
  assert.equal(mergeToolAndAiFindings([], result.findings).length, 6);
  for (const [index, finding] of result.findings.entries()) {
    assert.equal(finding.nativeFindingId, `N${index + 1}`);
    assert.equal(finding.filePath, records[index].file);
    assert.equal(finding.lineNumber, records[index].line);
    const file = files.find(file => file.filePath === finding.filePath)!;
    assert.ok(file.lines.some(line => line.newLineNumber === finding.lineNumber && line.type !== 'remove'));
  }
  assert.ok(files.find(file => file.filePath === 'modules/api/invoiceapi.js')?.isReviewReference);
});
