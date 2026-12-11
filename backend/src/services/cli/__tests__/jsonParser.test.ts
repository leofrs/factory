import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractJsonCandidates,
  parseAndValidateAnalysisOutput,
  parseAndValidatePhase3Output,
  stripAnsi,
} from '../jsonParser.js';
import { CliError } from '../types.js';

describe('jsonParser', () => {
  it('remove sequências ANSI corretamente', () => {
    const colored = '\u001b[32m{"plainLanguageSummary":"ok"}\u001b[0m';
    assert.equal(stripAnsi(colored), '{"plainLanguageSummary":"ok"}');
  });

  it('faz parse de JSON direto e normaliza sinônimos de severity, category e complexity', () => {
    const raw = JSON.stringify({
      plainLanguageSummary: 'Mudança de teste',
      layers: [
        {
          id: 'layer-1',
          order: 1,
          title: 'Core',
          description: 'Lógica principal',
          dependsOn: [],
          files: ['src/auth.ts'],
          criticalCount: 99, // deve ser recalculado
          totalFindings: 99, // deve ser recalculado
        },
      ],
      contextUnits: [
        {
          id: 'ctx-1',
          filePath: 'src/auth.ts',
          title: 'Login',
          summary: 'Autentica usuário',
          lineRange: '1-20',
          startLine: 1,
          complexity: 'ALTA',
        },
      ],
      findings: [
        {
          id: 'F1',
          filePath: 'src/auth.ts',
          lineNumber: 12,
          severity: 'CRÍTICO',
          category: 'Segurança',
          title: 'Token exposto',
          explanation: 'Segredo hardcoded',
          suggestion: 'Usar env var',
          suggestedCode: null,
          exploitPathNodeIds: null,
        },
        {
          id: 'F2',
          filePath: 'src/auth.ts',
          lineNumber: 18,
          severity: 'WARNING',
          category: 'desempenho',
          title: 'Loop redundante',
          explanation: 'Iteração extra',
          suggestion: 'Usar Set',
        },
      ],
    });

    const parsed = parseAndValidateAnalysisOutput(raw, ['src/auth.ts']);
    assert.equal(parsed.plainLanguageSummary, 'Mudança de teste');
    assert.equal(parsed.contextUnits[0].complexity, 'high');
    assert.equal(parsed.findings[0].severity, 'critical');
    assert.equal(parsed.findings[0].category, 'security');
    assert.equal(parsed.findings[0].suggestedCode, undefined);
    assert.equal(parsed.findings[1].severity, 'medium');
    assert.equal(parsed.findings[1].category, 'performance');
    assert.equal(parsed.layers[0].criticalCount, 1);
    assert.equal(parsed.layers[0].totalFindings, 2);
  });

  it('extrai o último bloco cercado ```json quando há texto e blocos anteriores', () => {
    const raw = `
Vou analisar as alterações...
\`\`\`json
{"invalido": true}
\`\`\`
Aqui está a resposta final:
\`\`\`json
{
  "plainLanguageSummary": "Resumo final válido",
  "layers": [],
  "contextUnits": [],
  "findings": []
}
\`\`\`
`;
    const parsed = parseAndValidateAnalysisOutput(raw, ['src/a.ts', 'src/b.ts']);
    assert.equal(parsed.plainLanguageSummary, 'Resumo final válido');
    // Deve gerar camada fallback "Mudanças Gerais"
    assert.equal(parsed.layers.length, 1);
    assert.equal(parsed.layers[0].title, 'Mudanças Gerais');
    assert.deepEqual(parsed.layers[0].files, ['src/a.ts', 'src/b.ts']);
  });

  it('extrai JSON balanceado mesmo com chaves dentro de strings e escapes', () => {
    const raw = `Log inicial: {noise}\nResultado: {"plainLanguageSummary":"Contém chaves { } e \\"aspas\\"","layers":[],"contextUnits":[],"findings":[]} fim.`;
    const candidates = extractJsonCandidates(raw);
    assert.ok(candidates.length >= 1);
    const parsed = parseAndValidateAnalysisOutput(raw, ['a.ts']);
    assert.equal(parsed.plainLanguageSummary, 'Contém chaves { } e "aspas"');
  });

  it('lança CLI_INVALID_JSON quando nenhum JSON válido de análise é encontrado', () => {
    const noisy = 'Resposta completamente textual sem JSON válido. '.repeat(20);
    assert.throws(
      () => parseAndValidateAnalysisOutput(noisy, ['a.ts']),
      (err: unknown) => {
        if (!(err instanceof CliError)) return false;
        assert.equal(err.code, 'CLI_INVALID_JSON');
        assert.equal(err.httpStatus, 502);
        assert.ok(err.details && err.details.length <= 303);
        return true;
      }
    );
  });

  it('valida intentAssessment em parseAndValidatePhase3Output com normalização tolerante e fallbacks seguros', () => {
    const raw = JSON.stringify({
      findingPathUpdates: [],
      crossLayerFindings: [],
      intentAssessment: {
        inferredFromCommits: 'false',
        overallAlignment: 'parcialmente',
        summary: 'Atende parcialmente aos critérios.',
        requirements: [
          {
            requirement: 'Adicionar rate limit',
            status: 'atendido',
            evidence: 'Middleware adicionado em server.ts',
            relatedFiles: ['backend/src/server.ts'],
          },
          {
            requirement: 'Retornar HTTP 429',
            status: 'não atendido',
            evidence: 'Nenhum retorno 429 encontrado',
            relatedFiles: [],
          },
          {
            requirement: 'Documentar endpoint',
            status: 'desconhecido_qualquer',
            evidence: 'Não verificado',
          },
        ],
        outOfScopeChanges: [
          {
            filePath: 'frontend/src/Theme.tsx',
            reason: 'Mudança visual não solicitada',
          },
        ],
      },
    });

    const parsed = parseAndValidatePhase3Output(raw);
    assert.ok(parsed.intentAssessment);
    assert.equal(parsed.intentAssessment.inferredFromCommits, false);
    assert.equal(parsed.intentAssessment.overallAlignment, 'partial');
    assert.equal(parsed.intentAssessment.requirements.length, 3);
    assert.equal(parsed.intentAssessment.requirements[0].status, 'met');
    assert.equal(parsed.intentAssessment.requirements[1].status, 'missing');
    assert.equal(parsed.intentAssessment.requirements[2].status, 'unverifiable');
    assert.deepEqual(parsed.intentAssessment.requirements[2].relatedFiles, []);
    assert.equal(parsed.intentAssessment.outOfScopeChanges.length, 1);

    // Aceita payload apenas com intentAssessment ou com intentAssessment ausente/null
    const onlyIntent = parseAndValidatePhase3Output(
      JSON.stringify({
        intentAssessment: {
          inferredFromCommits: true,
          overallAlignment: 'alinhado',
          summary: 'OK',
          requirements: [],
          outOfScopeChanges: [],
        },
      })
    );
    assert.equal(onlyIntent.intentAssessment?.overallAlignment, 'aligned');
    assert.deepEqual(onlyIntent.findingPathUpdates, []);
    assert.deepEqual(onlyIntent.crossLayerFindings, []);

    const withoutIntent = parseAndValidatePhase3Output(
      JSON.stringify({
        findingPathUpdates: [],
        crossLayerFindings: [],
        intentAssessment: null,
      })
    );
    assert.equal(withoutIntent.intentAssessment, undefined);
  });

  it('normaliza as 9 categorias, confidence, lineSide e força source="ai" com defaults seguros', () => {
    const raw = JSON.stringify({
      plainLanguageSummary: 'Taxonomia expandida',
      layers: [],
      contextUnits: [],
      findings: [
        {
          id: 'F1',
          filePath: 'src/a.ts',
          lineNumber: 5,
          lineSide: 'removed',
          severity: 'high',
          category: 'regressão',
          source: 'tool',
          confidence: 'alta',
          title: 'Quebra',
          explanation: 'Exp',
          suggestion: 'Sug',
        },
        {
          id: 'F2',
          filePath: 'src/b.ts',
          lineNumber: 10,
          category: 'contrato',
          confidence: 'baixa',
          title: 'Contrato',
          explanation: 'Exp',
          suggestion: 'Sug',
        },
        {
          id: 'F3',
          filePath: 'src/c.ts',
          lineNumber: 15,
          category: 'manutenibilidade',
          title: 'Refactor',
          explanation: 'Exp',
          suggestion: 'Sug',
        },
        {
          id: 'F4',
          filePath: 'src/d.ts',
          lineNumber: 20,
          category: 'testes',
          confidence: 'média',
          title: 'Falta teste',
          explanation: 'Exp',
          suggestion: 'Sug',
        },
        {
          id: 'F5',
          filePath: 'src/e.ts',
          lineNumber: 25,
          category: 'arquitetura',
          lineSide: 'invalido',
          title: 'Camadas',
          explanation: 'Exp',
          suggestion: 'Sug',
        },
        {
          id: 'F6',
          filePath: 'src/f.ts',
          lineNumber: 30,
          category: 'privacidade',
          title: 'PII',
          explanation: 'Exp',
          suggestion: 'Sug',
        },
      ],
    });

    const parsed = parseAndValidateAnalysisOutput(raw, ['src/a.ts']);
    assert.equal(parsed.findings.length, 6);
    assert.equal(parsed.findings[0].category, 'regression');
    assert.equal(parsed.findings[0].lineSide, 'old');
    assert.equal(parsed.findings[0].confidence, 'high');
    assert.equal(parsed.findings[0].source, 'ai');

    assert.equal(parsed.findings[1].category, 'contract');
    assert.equal(parsed.findings[1].confidence, 'low');
    assert.equal(parsed.findings[1].lineSide, 'new');
    assert.equal(parsed.findings[1].source, 'ai');

    assert.equal(parsed.findings[2].category, 'maintainability');
    assert.equal(parsed.findings[2].confidence, 'medium');

    assert.equal(parsed.findings[3].category, 'testing');
    assert.equal(parsed.findings[3].confidence, 'medium');

    assert.equal(parsed.findings[4].category, 'architecture');
    assert.equal(parsed.findings[4].lineSide, 'new');

    assert.equal(parsed.findings[5].category, 'privacy');

    const phase3 = parseAndValidatePhase3Output(
      JSON.stringify({
        findingPathUpdates: [],
        crossLayerFindings: [
          {
            filePath: 'src/api.ts',
            lineNumber: 8,
            lineSide: 'old',
            severity: 'high',
            category: 'breaking-change',
            source: 'tool',
            confidence: 'high',
            title: 'Contrato quebrado',
            explanation: 'Exp',
            suggestion: 'Sug',
          },
        ],
      })
    );
    assert.equal(phase3.crossLayerFindings[0].category, 'regression');
    assert.equal(phase3.crossLayerFindings[0].lineSide, 'old');
    assert.equal(phase3.crossLayerFindings[0].source, 'ai');
    assert.equal(phase3.crossLayerFindings[0].confidence, 'high');
  });
});
