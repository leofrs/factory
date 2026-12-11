import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import { buildCliInvocationPlan, getAnalysisSchema } from '../adapters.js';

describe('adapters - buildCliInvocationPlan', () => {
  it('monta plano de claude para analysis e chat via stdin', async () => {
    const mockResolver = async (candidates: string[]) => ({
      binary: candidates[0],
      resolvedPath: `/usr/local/bin/${candidates[0]}`,
    });

    const analysisPlan = await buildCliInvocationPlan({
      provider: 'claude',
      mode: 'analysis',
      prompt: 'prompt-analysis',
      cwd: '/tmp/repo',
      resolveBinary: mockResolver,
    });
    assert.equal(analysisPlan.bin, 'claude');
    assert.ok(analysisPlan.args.includes('--input-format'));
    assert.ok(analysisPlan.args.includes('--no-session-persistence'));
    assert.equal(analysisPlan.stdinContent, 'prompt-analysis');

    const chatPlan = await buildCliInvocationPlan({
      provider: 'claude',
      mode: 'chat',
      prompt: 'prompt-chat',
      cwd: '/tmp/repo',
      resolveBinary: mockResolver,
    });
    assert.equal(chatPlan.bin, 'claude');
    assert.ok(!chatPlan.args.includes('--input-format'));
    assert.equal(chatPlan.stdinContent, 'prompt-chat');
  });

  it('monta plano de codex com schema.json e outputFile em analysis e sem schema em chat', async () => {
    const mockResolver = async () => ({ binary: 'codex', resolvedPath: '/usr/bin/codex' });

    const analysisPlan = await buildCliInvocationPlan({
      provider: 'codex',
      mode: 'analysis',
      prompt: 'diff prompt',
      cwd: '/tmp/repo',
      resolveBinary: mockResolver,
    });

    try {
      assert.equal(analysisPlan.bin, 'codex');
      assert.equal(analysisPlan.stdinContent, 'diff prompt');
      assert.ok(analysisPlan.outputFile);
      assert.equal(analysisPlan.cleanupPaths.length, 1);

      const schemaIdx = analysisPlan.args.indexOf('--output-schema');
      assert.ok(schemaIdx !== -1);
      const schemaPath = analysisPlan.args[schemaIdx + 1];
      assert.ok(fs.existsSync(schemaPath));
      const schemaObj = JSON.parse(fs.readFileSync(schemaPath, 'utf-8'));
      assert.equal(schemaObj.additionalProperties, false);
      assert.deepEqual(schemaObj.required, [
        'plainLanguageSummary',
        'layers',
        'contextUnits',
        'findings',
      ]);
      assert.equal(analysisPlan.args[analysisPlan.args.length - 1], '-');
    } finally {
      for (const p of analysisPlan.cleanupPaths) {
        fs.rmSync(p, { recursive: true, force: true });
      }
    }

    const chatPlan = await buildCliInvocationPlan({
      provider: 'codex',
      mode: 'chat',
      prompt: 'pergunta',
      cwd: '/tmp/repo',
      resolveBinary: mockResolver,
    });
    try {
      assert.ok(!chatPlan.args.includes('--output-schema'));
      assert.ok(chatPlan.args.includes('-o'));
      assert.equal(chatPlan.args[chatPlan.args.length - 1], '-');
    } finally {
      for (const p of chatPlan.cleanupPaths) {
        fs.rmSync(p, { recursive: true, force: true });
      }
    }
  });

  it('monta plano de antigravity priorizando agy com fallback para antigravity', async () => {
    const agyPlan = await buildCliInvocationPlan({
      provider: 'antigravity',
      mode: 'analysis',
      prompt: 'diff',
      cwd: '/tmp/repo',
      timeoutMs: 90_000,
      resolveBinary: async () => ({ binary: 'agy', resolvedPath: '/usr/bin/agy' }),
    });
    try {
      assert.equal(agyPlan.bin, 'agy');
      assert.ok(agyPlan.args.includes('--json-schema'));
      assert.ok(agyPlan.args.includes('--print-timeout'));
      assert.ok(agyPlan.args.includes('90s'));
      assert.equal(agyPlan.stdinContent, 'diff');
    } finally {
      for (const p of agyPlan.cleanupPaths) {
        fs.rmSync(p, { recursive: true, force: true });
      }
    }

    const fallbackPlan = await buildCliInvocationPlan({
      provider: 'antigravity',
      mode: 'test',
      prompt: 'ok',
      cwd: '/tmp/repo',
      timeoutMs: 15_000,
      resolveBinary: async () => ({
        binary: 'antigravity',
        resolvedPath: '/usr/bin/antigravity',
      }),
    });
    assert.equal(fallbackPlan.bin, 'antigravity');
    assert.ok(!fallbackPlan.args.includes('--json-schema'));
    assert.ok(fallbackPlan.args.includes('15s'));
  });

  it('gera schema estrito de synthesis com intentAssessment e additionalProperties=false em todos os objetos', () => {
    const schema = getAnalysisSchema('synthesis') as Record<string, any>;
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual(schema.required, [
      'findingPathUpdates',
      'crossLayerFindings',
      'intentAssessment',
    ]);

    const intentSchema = schema.properties.intentAssessment;
    assert.equal(intentSchema.additionalProperties, false);
    assert.deepEqual(intentSchema.required, [
      'inferredFromCommits',
      'overallAlignment',
      'summary',
      'requirements',
      'outOfScopeChanges',
    ]);
    assert.equal(intentSchema.properties.requirements.items.additionalProperties, false);
    assert.deepEqual(intentSchema.properties.requirements.items.required, [
      'requirement',
      'status',
      'evidence',
      'relatedFiles',
    ]);
    assert.equal(intentSchema.properties.outOfScopeChanges.items.additionalProperties, false);
    assert.deepEqual(intentSchema.properties.outOfScopeChanges.items.required, [
      'filePath',
      'reason',
    ]);

    const crossItem = schema.properties.crossLayerFindings.items;
    assert.equal(crossItem.additionalProperties, false);
    assert.ok(crossItem.required.includes('lineSide'));
    assert.ok(crossItem.required.includes('confidence'));
    assert.equal(crossItem.properties.source, undefined);
    assert.deepEqual(crossItem.properties.category.enum, [
      'security',
      'regression',
      'bug',
      'performance',
      'architecture',
      'privacy',
      'testing',
      'contract',
      'maintainability',
    ]);
  });
});
