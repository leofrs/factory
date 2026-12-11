import type {
  CodeFinding,
  FileDiff,
  FindingCategory,
  FindingTriageStatus,
  PillarScore,
  QualityCheckResult,
  ReviewAnalysis,
  ReviewSessionState,
  ReviewVerdict,
  VerdictDecision,
} from '../types/review';

export type FindingFilterMode = 'all' | 'critical_high' | 'tools_only' | 'hide_dismissed';

const BLOCKING_CHECK_KINDS: ReadonlySet<string> = new Set([
  'typecheck',
  'test',
  'tests',
  'secrets',
  'migrations',
]);

const REGRESSION_CATEGORIES: ReadonlySet<FindingCategory> = new Set([
  'regression',
  'bug',
  'contract',
]);
const REGRESSION_CHECK_KINDS: ReadonlySet<string> = new Set(['typecheck', 'build', 'migrations']);

const SECURITY_CATEGORIES: ReadonlySet<FindingCategory> = new Set(['security', 'privacy']);
const SECURITY_CHECK_KINDS: ReadonlySet<string> = new Set(['secrets', 'sast', 'dep_audit']);

const PERFORMANCE_CATEGORIES: ReadonlySet<FindingCategory> = new Set(['performance']);
const TEST_CHECK_KINDS: ReadonlySet<string> = new Set(['test', 'tests']);

export function getFindingTriageStatus(
  findingId: string,
  findingStates?: ReviewSessionState['findingStates']
): FindingTriageStatus {
  return findingStates?.[findingId]?.status ?? 'open';
}

export function filterFindingsByTriage(
  findings: CodeFinding[],
  findingStates: ReviewSessionState['findingStates'] | undefined,
  mode: FindingFilterMode
): CodeFinding[] {
  switch (mode) {
    case 'all':
      return findings;
    case 'critical_high':
      return findings.filter((f) => f.severity === 'critical' || f.severity === 'high');
    case 'tools_only':
      return findings.filter((f) => f.source === 'tool');
    case 'hide_dismissed':
      return findings.filter((f) => getFindingTriageStatus(f.id, findingStates) !== 'dismissed');
  }
}

export function computeReviewProgress(
  files: FileDiff[],
  reviewedFiles: Record<string, boolean> | undefined
): { reviewedCount: number; totalCount: number; percent: number } {
  const totalCount = files.length;
  if (totalCount === 0) {
    return { reviewedCount: 0, totalCount: 0, percent: 0 };
  }
  const reviewedCount = files.filter((file) => Boolean(reviewedFiles?.[file.filePath])).length;
  const percent = Math.round((reviewedCount / totalCount) * 100);
  return { reviewedCount, totalCount, percent };
}

function pluralize(count: number, singular: string, plural: string): string {
  return count === 1 ? singular : plural;
}

function isHighNonLowConfidence(finding: CodeFinding): boolean {
  return finding.severity === 'high' && finding.confidence !== 'low';
}

function isHighToolFinding(finding: CodeFinding): boolean {
  return finding.severity === 'high' && finding.source === 'tool';
}

function formatCheckName(check: QualityCheckResult): string {
  return check.name?.trim() || check.kind;
}

function buildPillarSummary(
  label: string,
  status: PillarScore['status'],
  findings: CodeFinding[],
  failedChecks: QualityCheckResult[],
  dismissedToolCount: number
): string {
  if (status === 'pass') {
    return findings.length > 0
      ? `${label}: ${findings.length} ${pluralize(findings.length, 'achado informativo', 'achados informativos')} de baixa severidade.`
      : `${label}: nenhum problema relevante detectado.`;
  }

  const parts: string[] = [];
  if (failedChecks.length > 0) {
    parts.push(`checks com falha (${failedChecks.map(formatCheckName).join(', ')})`);
  }
  if (findings.length > 0) {
    parts.push(`${findings.length} ${pluralize(findings.length, 'achado', 'achados')}`);
  }
  if (dismissedToolCount > 0) {
    parts.push(
      `${dismissedToolCount} ${pluralize(dismissedToolCount, 'alerta de ferramenta descartado', 'alertas de ferramenta descartados')}`
    );
  }
  return `${label}: ${parts.join(' e ') || 'requer atenção'}.`;
}

function computeEffectivePillar(
  label: string,
  activeFindings: CodeFinding[],
  dismissedToolFindings: CodeFinding[],
  checks: QualityCheckResult[]
): PillarScore {
  const hasCritical = activeFindings.some((f) => f.severity === 'critical');
  const hasHighTool = activeFindings.some(isHighToolFinding);
  const highNonLowCount = activeFindings.filter(isHighNonLowConfidence).length;
  const failedBlocking = checks.filter(
    (c) => BLOCKING_CHECK_KINDS.has(c.kind) && c.status === 'failed'
  );
  const failedNonBlocking = checks.filter(
    (c) => !BLOCKING_CHECK_KINDS.has(c.kind) && c.status === 'failed'
  );
  const hasHighOrMedium = activeFindings.some(
    (f) => f.severity === 'high' || f.severity === 'medium'
  );

  let status: PillarScore['status'] = 'pass';
  if (hasCritical || hasHighTool || failedBlocking.length > 0 || highNonLowCount >= 2) {
    status = 'fail';
  } else if (
    hasHighOrMedium ||
    failedNonBlocking.length > 0 ||
    dismissedToolFindings.length > 0
  ) {
    status = 'warn';
  }

  return {
    status,
    findingsCount: activeFindings.length,
    summary: buildPillarSummary(
      label,
      status,
      activeFindings,
      [...failedBlocking, ...failedNonBlocking],
      dismissedToolFindings.length
    ),
  };
}

function computeEffectiveTestingPillar(
  baseTestingPillar: PillarScore,
  activeTestingFindings: CodeFinding[],
  dismissedToolTestingFindings: CodeFinding[],
  testChecks: QualityCheckResult[],
  testAudit: ReviewAnalysis['testAudit']
): PillarScore {
  const evaluatedTestChecks = testChecks.filter(
    (c) => c.status === 'passed' || c.status === 'failed'
  );

  if (
    activeTestingFindings.length === 0 &&
    dismissedToolTestingFindings.length === 0 &&
    evaluatedTestChecks.length === 0 &&
    !testAudit
  ) {
    if (baseTestingPillar.status === 'not_evaluated') {
      return baseTestingPillar;
    }
    return {
      status: 'pass',
      findingsCount: 0,
      summary: 'Testes: nenhum achado ativo restante após triagem.',
    };
  }

  const failedChecks = testChecks.filter((c) => c.status === 'failed');
  const hasCriticalOrHighTool = activeTestingFindings.some(
    (f) => f.severity === 'critical' || isHighToolFinding(f)
  );
  const degradedCount = testAudit?.degradedTestsCount ?? 0;
  const missingCount = testAudit?.missingTestsCount ?? 0;
  const untestedCriticalCount = testAudit?.criticalUntestedFiles?.length ?? 0;
  const hasHighOrMedium = activeTestingFindings.some(
    (f) => f.severity === 'high' || f.severity === 'medium'
  );

  let status: PillarScore['status'] = 'pass';
  if (failedChecks.length > 0 || hasCriticalOrHighTool || degradedCount > 0) {
    status = 'fail';
  } else if (
    hasHighOrMedium ||
    dismissedToolTestingFindings.length > 0 ||
    missingCount > 0 ||
    untestedCriticalCount > 0
  ) {
    status = 'warn';
  }

  const parts: string[] = [];
  if (failedChecks.length > 0) {
    parts.push(`falha em ${failedChecks.map(formatCheckName).join(', ')}`);
  }
  if (degradedCount > 0) {
    parts.push(
      `${degradedCount} ${pluralize(degradedCount, 'teste degradado', 'testes degradados')}`
    );
  }
  if (missingCount > 0) {
    parts.push(`${missingCount} ${pluralize(missingCount, 'teste ausente', 'testes ausentes')}`);
  }
  if (untestedCriticalCount > 0) {
    parts.push(
      `${untestedCriticalCount} ${pluralize(untestedCriticalCount, 'arquivo crítico sem testes', 'arquivos críticos sem testes')}`
    );
  }
  if (activeTestingFindings.length > 0) {
    parts.push(
      `${activeTestingFindings.length} ${pluralize(activeTestingFindings.length, 'achado de testes', 'achados de testes')}`
    );
  }
  if (dismissedToolTestingFindings.length > 0) {
    parts.push(
      `${dismissedToolTestingFindings.length} ${pluralize(dismissedToolTestingFindings.length, 'alerta de ferramenta descartado', 'alertas de ferramenta descartados')}`
    );
  }

  const summary =
    status === 'pass'
      ? testAudit?.summary || 'Testes verificados sem falhas ou degradações.'
      : `Testes: ${parts.join(', ') || 'requer atenção'}.`;

  return {
    status,
    findingsCount: activeTestingFindings.length,
    summary,
  };
}

/**
 * Recalcula o veredito executivo considerando os estados de triagem da sessão:
 * - Achados de IA marcados como `dismissed` ou `resolved` deixam de contar como ativos.
 * - Achados de ferramenta só deixam de contar quando marcados como `resolved`;
 *   se marcados como `dismissed`, mantêm aviso (nunca viram aprovação limpa).
 * - Checks bloqueantes com falha mantêm bloqueio enquanto falharem.
 */
export function computeEffectiveVerdict(
  analysis: ReviewAnalysis,
  findingStates?: ReviewSessionState['findingStates']
): ReviewVerdict | undefined {
  if (!analysis.verdict) return undefined;

  const activeFindings: CodeFinding[] = [];
  const dismissedToolFindings: CodeFinding[] = [];
  let triagedAiCount = 0;
  let resolvedToolCount = 0;

  for (const finding of analysis.findings ?? []) {
    const status = getFindingTriageStatus(finding.id, findingStates);
    if (finding.source === 'tool') {
      if (status === 'resolved') {
        resolvedToolCount += 1;
      } else if (status === 'dismissed') {
        dismissedToolFindings.push(finding);
      } else {
        activeFindings.push(finding);
      }
    } else {
      if (status === 'dismissed' || status === 'resolved') {
        triagedAiCount += 1;
      } else {
        activeFindings.push(finding);
      }
    }
  }

  const checks = analysis.checks ?? [];
  const intentAssessment = analysis.intentAssessment;
  const testAudit = analysis.testAudit;
  const objectivePillar = analysis.verdict.pillars.objective;

  const criticalFindings = activeFindings.filter((f) => f.severity === 'critical');
  const highToolFindings = activeFindings.filter(isHighToolFinding);
  const highNonLowFindings = activeFindings.filter(isHighNonLowConfidence);
  const highFindings = activeFindings.filter((f) => f.severity === 'high');
  const mediumFindings = activeFindings.filter((f) => f.severity === 'medium');

  const failedBlockingChecks = checks.filter(
    (c) => BLOCKING_CHECK_KINDS.has(c.kind) && c.status === 'failed'
  );
  const failedNonBlockingChecks = checks.filter(
    (c) => !BLOCKING_CHECK_KINDS.has(c.kind) && c.status === 'failed'
  );

  const hasTestAuditIssues =
    (testAudit?.missingTestsCount ?? 0) > 0 ||
    (testAudit?.degradedTestsCount ?? 0) > 0 ||
    (testAudit?.criticalUntestedFiles?.length ?? 0) > 0;

  const isObjectiveMisaligned =
    intentAssessment?.overallAlignment === 'misaligned' || objectivePillar.status === 'fail';
  const isObjectivePartial =
    intentAssessment?.overallAlignment === 'partial' ||
    (!isObjectiveMisaligned && objectivePillar.status === 'warn');

  const shouldRequestChanges =
    criticalFindings.length > 0 ||
    highToolFindings.length > 0 ||
    highNonLowFindings.length >= 2 ||
    failedBlockingChecks.length > 0 ||
    isObjectiveMisaligned;

  const shouldApproveWithComments =
    !shouldRequestChanges &&
    (highFindings.length > 0 ||
      analysis.reviewIncomplete ||
      mediumFindings.length > 0 ||
      dismissedToolFindings.length > 0 ||
      isObjectivePartial ||
      hasTestAuditIssues ||
      failedNonBlockingChecks.length > 0);

  const decision: VerdictDecision = shouldRequestChanges
    ? 'request_changes'
    : shouldApproveWithComments
      ? 'approve_with_comments'
      : 'approve';

  const hasSecretsFailure = checks.some((c) => c.kind === 'secrets' && c.status === 'failed');
  let riskLevel: ReviewVerdict['riskLevel'] = 'low';
  if (criticalFindings.length > 0 || hasSecretsFailure) {
    riskLevel = 'critical';
  } else if (decision === 'request_changes' || highFindings.length > 0) {
    riskLevel = 'high';
  } else if (decision === 'approve_with_comments' || mediumFindings.length > 0) {
    riskLevel = 'medium';
  }

  const reasons: string[] = [];
  if (analysis.reviewIncomplete) reasons.push('A exibição da revisão está incompleta. Consulte o relatório original antes de concluir a revisão.');
  if (criticalFindings.length > 0) {
    reasons.push(
      `${criticalFindings.length} ${pluralize(criticalFindings.length, 'achado crítico detectado', 'achados críticos detectados')}`
    );
  }
  if (highToolFindings.length > 0) {
    reasons.push(
      `${highToolFindings.length} ${pluralize(highToolFindings.length, 'achado de severidade alta confirmado por ferramenta', 'achados de severidade alta confirmados por ferramenta')}`
    );
  }
  if (highNonLowFindings.length >= 2) {
    reasons.push(
      `${highNonLowFindings.length} achados de severidade alta (confiança média/alta) detectados`
    );
  }
  for (const check of failedBlockingChecks) {
    reasons.push(`Falha no check bloqueante: ${formatCheckName(check)}`);
  }
  if (isObjectiveMisaligned) {
    reasons.push('Entrega desalinhada com o objetivo informado');
  }

  if (decision === 'approve_with_comments') {
    if (highFindings.length > 0) {
      reasons.push(
        `${highFindings.length} ${pluralize(highFindings.length, 'achado de severidade alta', 'achados de severidade alta')} para avaliar`
      );
    }
    if (mediumFindings.length > 0) {
      reasons.push(
        `${mediumFindings.length} ${pluralize(mediumFindings.length, 'achado de severidade média', 'achados de severidade média')} identificado` +
          (mediumFindings.length > 1 ? 's' : '')
      );
    }
    if (isObjectivePartial) {
      reasons.push('Alinhamento parcial com o objetivo ou critérios informados');
    }
    if (hasTestAuditIssues) {
      const testParts: string[] = [];
      if ((testAudit?.missingTestsCount ?? 0) > 0) {
        testParts.push(
          `${testAudit!.missingTestsCount} ${pluralize(testAudit!.missingTestsCount!, 'teste ausente', 'testes ausentes')}`
        );
      }
      if ((testAudit?.degradedTestsCount ?? 0) > 0) {
        testParts.push(
          `${testAudit!.degradedTestsCount} ${pluralize(testAudit!.degradedTestsCount!, 'teste degradado', 'testes degradados')}`
        );
      }
      if ((testAudit?.criticalUntestedFiles?.length ?? 0) > 0) {
        testParts.push(
          `${testAudit!.criticalUntestedFiles!.length} ${pluralize(testAudit!.criticalUntestedFiles!.length, 'arquivo crítico sem testes', 'arquivos críticos sem testes')}`
        );
      }
      reasons.push(`Cobertura de testes insuficiente (${testParts.join(', ')})`);
    }
    for (const check of failedNonBlockingChecks) {
      reasons.push(`Falha no check não bloqueante: ${formatCheckName(check)}`);
    }
  } else if (decision === 'request_changes') {
    if (mediumFindings.length > 0) {
      reasons.push(
        `${mediumFindings.length} ${pluralize(mediumFindings.length, 'achado de severidade média adicional', 'achados de severidade média adicionais')}`
      );
    }
    for (const check of failedNonBlockingChecks) {
      reasons.push(`Falha no check não bloqueante: ${formatCheckName(check)}`);
    }
  }

  if (dismissedToolFindings.length > 0) {
    reasons.push(
      `${dismissedToolFindings.length} ${pluralize(dismissedToolFindings.length, 'achado de ferramenta descartado', 'achados de ferramenta descartados')} (aviso mantido até ser marcado como resolvido).`
    );
  }

  if (triagedAiCount > 0) {
    reasons.push(
      `${triagedAiCount} ${pluralize(triagedAiCount, 'achado de IA descartado/resolvido', 'achados de IA descartados/resolvidos')} na triagem.`
    );
  }

  if (resolvedToolCount > 0) {
    reasons.push(
      `${resolvedToolCount} ${pluralize(resolvedToolCount, 'achado de ferramenta marcado como resolvido', 'achados de ferramenta marcados como resolvidos')}.`
    );
  }

  if (reasons.length === 0) {
    reasons.push('Nenhum achado bloqueante ou alerta relevante identificado.');
  }

  const pillars: ReviewVerdict['pillars'] = {
    regression: computeEffectivePillar(
      'Regressão',
      activeFindings.filter((f) => REGRESSION_CATEGORIES.has(f.category)),
      dismissedToolFindings.filter((f) => REGRESSION_CATEGORIES.has(f.category)),
      checks.filter((c) => REGRESSION_CHECK_KINDS.has(c.kind))
    ),
    security: computeEffectivePillar(
      'Segurança',
      activeFindings.filter((f) => SECURITY_CATEGORIES.has(f.category)),
      dismissedToolFindings.filter((f) => SECURITY_CATEGORIES.has(f.category)),
      checks.filter((c) => SECURITY_CHECK_KINDS.has(c.kind))
    ),
    performance: computeEffectivePillar(
      'Performance',
      activeFindings.filter((f) => PERFORMANCE_CATEGORIES.has(f.category)),
      dismissedToolFindings.filter((f) => PERFORMANCE_CATEGORIES.has(f.category)),
      []
    ),
    objective: objectivePillar,
    testing: computeEffectiveTestingPillar(
      analysis.verdict.pillars.testing,
      activeFindings.filter((f) => f.category === 'testing'),
      dismissedToolFindings.filter((f) => f.category === 'testing'),
      checks.filter((c) => TEST_CHECK_KINDS.has(c.kind)),
      testAudit
    ),
  };

  return {
    decision,
    riskLevel,
    reasons,
    pillars,
  };
}
