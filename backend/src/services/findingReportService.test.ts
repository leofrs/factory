import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CodeFinding } from '../types/review.js';
import { CliError } from './cli/types.js';
import { FINDING_REPORT_MAX_CHARS, formatFindingReport, generateFindingReports, validateFindingReports } from './findingReportService.js';

const finding: CodeFinding = {
  id: 'F1', filePath: 'src/billing.js', lineNumber: 174, lineSide: 'old', severity: 'high',
  category: 'security', source: 'tool', confidence: 'medium', toolName: 'semgrep', ruleId: 'authz',
  title: 'Permission bypass', explanation: 'Original technical evidence.', suggestion: 'Original fix.',
  suggestedCode: 'checkPermission();', exploitPathNodeIds: ['entry', 'billing'],
};
const report = {
  id: 'F1', title: 'Permission bypass — Alteração de dados sem permissão',
  explanation: 'O sistema salva os valores de cobrança sem conferir a permissão quando a cobrança está desligada. Esses valores podem entrar em vigor quando alguém ligar a cobrança.',
  suggestion: 'Confira a permissão antes de salvar os valores, mesmo quando a cobrança estiver desligada. Assim, apenas pessoas autorizadas poderão alterar a cobrança.',
};
const json = (reports = [report]) => JSON.stringify({ reports });

test('relatos preservam evidências, identidade, gravidade e código; somente a redação muda', () => {
  const result = validateFindingReports(json(), [finding]);
  assert.deepEqual(result, [{ ...finding, title: report.title, explanation: report.explanation, suggestion: report.suggestion }]);
  assert.equal(finding.explanation, 'Original technical evidence.');
  assert.match(formatFindingReport(result[0], 1), /^1\. Permission bypass — Alteração de dados sem permissão\nArquivo: src\/billing.js:174\n\n/);
  assert.match(formatFindingReport(result[0], 1), /\n\nSolução recomendada: Confira a permissão/);
});

test('limite inclusivo de 1110 conta cabeçalho, localização, solução, espaços e quebras de linha', () => {
  const base = { ...report, explanation: '' };
  const overhead = formatFindingReport({ ...finding, ...base }, 10).length;
  const exact = { ...base, explanation: 'á'.repeat(FINDING_REPORT_MAX_CHARS - overhead) };
  const [valid] = validateFindingReports(json([exact]), [finding], 9);
  assert.equal(formatFindingReport(valid, 10).length, 1110);
  assert.throws(() => validateFindingReports(json([{ ...exact, explanation: exact.explanation + 'a' }]), [finding], 9), /1111 caracteres/);
  // Numbering is global, including when a new batch starts.
  assert.throws(() => validateFindingReports(json([exact]), [finding], 99), /1111 caracteres/);
});

test('todos os IDs são obrigatórios e retornos fora de ordem mantêm a ordem reportada', () => {
  const second = { ...finding, id: 'F2', source: 'ai' as const };
  const secondReport = { ...report, id: 'F2' };
  assert.deepEqual(validateFindingReports(json([secondReport, report]), [finding, second]).map(f => f.id), ['F1', 'F2']);
  for (const reports of [[], [report], [report, report], [report, { ...report, id: 'unknown' }], [report, secondReport, { ...report, id: 'F3' }]]) {
    assert.throws(() => validateFindingReports(json(reports), [finding, second]), /cada ID/);
  }
  for (const suggestion of ['', '   ']) assert.throws(() => validateFindingReports(json([{ ...report, suggestion }]), [finding]));
});

test('preparação corrige relatos longos sem truncar a recomendação e encaminha cancelamento', async () => {
  let calls = 0;
  const controller = new AbortController();
  const result = await generateFindingReports({
    findings: [finding], provider: 'codex', repoPath: '/repo', signal: controller.signal,
    runCli: async (provider, prompt, cwd, customCommand, options) => {
      calls++;
      assert.equal(provider, 'codex'); assert.equal(cwd, '/repo'); assert.equal(options?.signal, controller.signal);
      assert.equal(options?.mode, 'chat'); assert.match(prompt, /Linguagem leiga/); assert.match(prompt, /1110/);
      if (calls === 1) return json([{ ...report, explanation: 'x'.repeat(1500) }]);
      assert.match(prompt, /CORREÇÃO NECESSÁRIA/);
      return json();
    },
  });
  assert.equal(calls, 2);
  assert.equal(result[0].suggestion, report.suggestion);
  assert.ok(formatFindingReport(result[0], 1).length <= 1110);
});

test('lotes cobrem achados de IA e ferramentas sem perda e mantêm numeração global', async () => {
  const findings = Array.from({ length: 25 }, (_, index) => ({ ...finding, id: `F${index + 1}`, source: index % 2 ? 'ai' as const : 'tool' as const }));
  const batchNumbers: number[][] = [];
  const result = await generateFindingReports({
    findings, provider: 'custom', repoPath: '/repo', customCliCommand: 'custom-reader',
    runCli: async (_provider, prompt, _cwd, command) => {
      assert.equal(command, 'custom-reader');
      const batch = JSON.parse(prompt.split('ACHADOS:\n')[1]) as Array<CodeFinding & { numero: number }>;
      batchNumbers.push(batch.map(f => f.numero));
      return json(batch.map(f => ({ ...report, id: f.id })).reverse());
    },
  });
  assert.deepEqual(batchNumbers.map(batch => batch.length), [12, 12, 1]);
  assert.deepEqual(batchNumbers.flat(), Array.from({ length: 25 }, (_, index) => index + 1));
  assert.deepEqual(result.map(f => f.id), findings.map(f => f.id));
  assert.deepEqual(result.map(f => f.source), findings.map(f => f.source));
});

test('falha persistente é explícita; erros de execução não são mascarados nem repetidos', async () => {
  let calls = 0;
  await assert.rejects(generateFindingReports({
    findings: [finding], provider: 'claude', repoPath: '/repo',
    runCli: async () => { calls++; return json([{ ...report, suggestion: '' }]); },
  }), /não conseguiu gerar todos os relatos/);
  assert.equal(calls, 2);
  const error = new CliError('CLI_AUTH_ERROR', 401, 'Sem autenticação');
  await assert.rejects(generateFindingReports({ findings: [finding], provider: 'claude', repoPath: '/repo', runCli: async () => { throw error; } }), err => err === error);
});

test('nenhum achado dispensa CLI e cancelamento impede novos lotes', async () => {
  const runCli = async () => { throw new Error('Não deve executar CLI'); };
  assert.deepEqual(await generateFindingReports({ findings: [], provider: 'codex', repoPath: '/repo', runCli }), []);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(generateFindingReports({ findings: [finding], provider: 'codex', repoPath: '/repo', signal: controller.signal, runCli }), { name: 'AbortError' });
});
