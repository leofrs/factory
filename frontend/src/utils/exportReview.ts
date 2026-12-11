import type {
  CodeFinding,
  FindingTriageStatus,
  PillarScore,
  QualityCheckResult,
  ReviewAnalysis,
  ReviewSessionState,
  ReviewVerdict,
  VerdictDecision,
} from '../types/review';

const DECISION_LABEL: Record<VerdictDecision, string> = {
  approve: 'Aprovar',
  approve_with_comments: 'Aprovar com comentários',
  request_changes: 'Solicitar alterações',
};

const RISK_LABEL: Record<ReviewVerdict['riskLevel'], string> = {
  low: 'Baixo',
  medium: 'Médio',
  high: 'Alto',
  critical: 'Crítico',
};

const PILLAR_LABELS: Array<{ key: keyof ReviewVerdict['pillars']; label: string }> = [
  { key: 'regression', label: 'Regressão' },
  { key: 'security', label: 'Segurança' },
  { key: 'performance', label: 'Performance' },
  { key: 'objective', label: 'Objetivo' },
  { key: 'testing', label: 'Testes' },
];

const PILLAR_STATUS_LABEL: Record<PillarScore['status'], string> = {
  pass: 'Aprovado',
  warn: 'Atenção',
  fail: 'Falha',
  not_evaluated: 'Não avaliado',
};

const SEVERITY_LABEL: Record<CodeFinding['severity'], string> = {
  critical: 'CRÍTICO',
  high: 'ALTO',
  medium: 'MÉDIO',
  low: 'BAIXO',
};

const TRIAGE_LABEL: Record<FindingTriageStatus, string> = {
  open: 'Aberto',
  accepted: 'Aceito',
  dismissed: 'Descartado',
  resolved: 'Resolvido',
};

const CHECK_STATUS_LABEL: Record<QualityCheckResult['status'], string> = {
  passed: 'Aprovado',
  failed: 'Falhou',
  skipped: 'Ignorado',
  error: 'Erro',
  running: 'Em execução',
};

function escapeMarkdownCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

function formatCodeFence(code: string): string {
  const trimmed = code.trimEnd();
  const fence = trimmed.includes('```') ? '````' : '```';
  return `${fence}\n${trimmed}\n${fence}`;
}

/**
 * Gera um documento Markdown estruturado a partir da análise de revisão,
 * da sessão de triagem/notas e do veredito efetivo.
 */
export function generateReviewMarkdown(
  analysis: ReviewAnalysis,
  session?: ReviewSessionState | null,
  effectiveVerdict?: ReviewVerdict
): string {
  const sections: string[] = [];
  const verdict = effectiveVerdict ?? analysis.verdict;
  const findingStates = session?.findingStates ?? {};
  const notes = session?.notes ?? [];

  // 1. Título + Metadados
  sections.push(
    [
      `# Code Review — ${analysis.repoName}`,
      '',
      `- **Comparação:** \`${analysis.branchSummary}\``,
      `- **Provedor CLI:** \`${analysis.providerUsed}\``,
      `- **Motor de revisão:** ${analysis.reviewEngine === 'claude-code' ? 'Claude Code (/code-review)' : 'Review da plataforma'}`,
      `- **Gerado em:** ${analysis.generatedAt}`,
      `- **Arquivos alterados:** ${analysis.stats.filesChanged} (+${analysis.stats.additions} / -${analysis.stats.deletions})`,
      '',
      analysis.plainLanguageSummary,
    ].join('\n')
  );

  // 2. Veredito Executivo
  if (analysis.reviewIncomplete) sections.push(['## Conversão incompleta', '', 'Consulte o relatório original do /code-review antes de concluir a revisão.', ...(analysis.reviewWarnings ?? []).map(warning => `- ${warning}`)].join('\n'));
  if (verdict) {
    const verdictLines: string[] = [
      '## Veredito Executivo',
      '',
      `- **Decisão:** ${DECISION_LABEL[verdict.decision]}`,
      `- **Risco:** ${RISK_LABEL[verdict.riskLevel]}`,
    ];

    if (verdict.reasons.length > 0) {
      verdictLines.push('', '**Motivos:**');
      for (const reason of verdict.reasons) {
        verdictLines.push(`- ${reason}`);
      }
    }

    verdictLines.push(
      '',
      '| Pilar | Status | Achados | Resumo |',
      '| --- | --- | ---: | --- |'
    );
    for (const { key, label } of PILLAR_LABELS) {
      const pillar = verdict.pillars[key];
      verdictLines.push(
        `| ${label} | ${PILLAR_STATUS_LABEL[pillar.status]} | ${pillar.findingsCount} | ${escapeMarkdownCell(pillar.summary)} |`
      );
    }

    sections.push(verdictLines.join('\n'));
  }

  // 3. Objetivo & Requisitos
  if (analysis.intentAssessment) {
    const intent = analysis.intentAssessment;
    const intentLines: string[] = [
      '## Objetivo & Requisitos',
      '',
      `- **Alinhamento:** \`${intent.overallAlignment}\`${intent.inferredFromCommits ? ' (inferido dos commits)' : ''}`,
      `- **Resumo:** ${intent.summary}`,
    ];

    if (intent.requirements.length > 0) {
      intentLines.push('', '### Checklist de Requisitos', '');
      for (const req of intent.requirements) {
        const checked = req.status === 'met' ? 'x' : ' ';
        const filesNote =
          req.relatedFiles.length > 0
            ? ` (${req.relatedFiles.map((f) => `\`${f}\``).join(', ')})`
            : '';
        intentLines.push(
          `- [${checked}] **${req.status}**: ${req.requirement} — ${req.evidence}${filesNote}`
        );
      }
    }

    if (intent.outOfScopeChanges.length > 0) {
      intentLines.push('', '### Mudanças Fora de Escopo (Scope Creep)', '');
      for (const item of intent.outOfScopeChanges) {
        intentLines.push(`- \`${item.filePath}\`: ${item.reason}`);
      }
    }

    sections.push(intentLines.join('\n'));
  }

  // 4. Quality Gates Locais
  if (analysis.checks && analysis.checks.length > 0) {
    const checksLines: string[] = [
      '## Quality Gates Locais',
      '',
      '| Check | Status | Duração | Pré-existentes | Resumo |',
      '| --- | --- | ---: | ---: | --- |',
    ];
    for (const check of analysis.checks) {
      const duration = `${(check.durationMs / 1000).toFixed(2)}s`;
      const preExisting =
        typeof check.preExistingErrorsCount === 'number'
          ? String(check.preExistingErrorsCount)
          : '—';
      checksLines.push(
        `| ${escapeMarkdownCell(check.name || check.kind)} | ${CHECK_STATUS_LABEL[check.status]} | ${duration} | ${preExisting} | ${escapeMarkdownCell(check.summary)} |`
      );
    }
    sections.push(checksLines.join('\n'));
  }

  // 5. Achados (exclui dismissed)
  const exportedFindings = analysis.findings.filter(
    (f) => findingStates[f.id]?.status !== 'dismissed'
  );
  const findingsLines: string[] = ['## Achados', ''];
  if (exportedFindings.length === 0) {
    findingsLines.push('Nenhum achado ativo para reportar.');
  } else {
    for (const finding of exportedFindings) {
      const triageStatus: FindingTriageStatus = findingStates[finding.id]?.status ?? 'open';
      const sourceLabel =
        finding.source === 'tool'
          ? `Ferramenta (${finding.toolName || 'check'}${finding.ruleId ? ` · ${finding.ruleId}` : ''})`
          : 'IA';

      findingsLines.push(
        `### ${finding.id} — [${SEVERITY_LABEL[finding.severity]}] ${finding.title}`
      );
      findingsLines.push(
        `- **Localização:** \`${finding.filePath}:${finding.lineNumber}\` (${finding.lineSide === 'old' ? 'linha removida' : 'linha nova'})`
      );
      findingsLines.push(
        `- **Origem:** ${sourceLabel} · **Categoria:** ${finding.category} · **Triagem:** ${TRIAGE_LABEL[triageStatus]}`
      );
      findingsLines.push(`- **Explicação:** ${finding.explanation}`);
      findingsLines.push(`- **Solução recomendada:** ${finding.suggestion}`);
      if (finding.suggestedCode && finding.suggestedCode.trim()) {
        findingsLines.push('', '**Código sugerido:**', '', formatCodeFence(finding.suggestedCode));
      }
      findingsLines.push('');
    }
  }
  sections.push(findingsLines.join('\n').trimEnd());

  // 6. Notas do Revisor
  if (notes.length > 0) {
    const notesLines: string[] = ['## Notas do Revisor', ''];
    for (const note of notes) {
      notesLines.push(
        `- \`${note.filePath}:${note.lineNumber}\` (${note.lineSide === 'old' ? 'antiga' : 'nova'}): ${note.content}`
      );
    }
    sections.push(notesLines.join('\n'));
  }

  return sections.join('\n\n') + '\n';
}
