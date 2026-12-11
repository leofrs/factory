import type {
  CodeFinding,
  FindingCategory,
  IntentAssessment,
  PillarScore,
  ReviewVerdict,
  VerdictDecision,
} from '../types/review.js';

export interface VerdictCheckInput {
  kind: string; // 'typecheck' | 'lint' | 'test' | 'tests' | 'build' | 'dep_audit' | 'secrets' | 'sast' | 'migrations'
  status: 'passed' | 'failed' | 'skipped' | 'error' | 'running';
  name?: string;
  summary?: string;
}

export interface VerdictTestAuditInput {
  missingTestsCount?: number;
  degradedTestsCount?: number;
  criticalUntestedFiles?: string[];
  summary?: string;
}

export interface ComputeVerdictInput {
  reviewIncomplete?: boolean;
  findings: CodeFinding[];
  checks?: VerdictCheckInput[];
  intentAssessment?: IntentAssessment;
  testAudit?: VerdictTestAuditInput;
}

const BLOCKING_CHECK_KINDS: ReadonlySet<string> = new Set([
  'typecheck',
  'test',
  'tests',
  'secrets',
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

function isHighNonLowConfidence(finding: CodeFinding): boolean {
  return finding.severity === 'high' && finding.confidence !== 'low';
}

function isHighToolFinding(finding: CodeFinding): boolean {
  return finding.severity === 'high' && finding.source === 'tool';
}

function pluralize(count: number, singular: string, plural: string): string {
  return count === 1 ? singular : plural;
}

function formatCheckName(check: VerdictCheckInput): string {
  return check.name?.trim() || check.kind;
}

function buildPillarSummary(
  label: string,
  status: PillarScore['status'],
  findings: CodeFinding[],
  failedChecks: VerdictCheckInput[]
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
  return `${label}: ${parts.join(' e ') || 'requer atenção'}.`;
}

function computeFindingAndCheckPillar(
  label: string,
  findings: CodeFinding[],
  checks: VerdictCheckInput[]
): PillarScore {
  const hasCritical = findings.some((f) => f.severity === 'critical');
  const hasHighTool = findings.some(isHighToolFinding);
  const highNonLowCount = findings.filter(isHighNonLowConfidence).length;
  const failedBlocking = checks.filter(
    (c) => BLOCKING_CHECK_KINDS.has(c.kind) && c.status === 'failed'
  );
  const failedNonBlocking = checks.filter(
    (c) => !BLOCKING_CHECK_KINDS.has(c.kind) && c.status === 'failed'
  );
  const hasHighOrMedium = findings.some((f) => f.severity === 'high' || f.severity === 'medium');

  let status: PillarScore['status'] = 'pass';
  if (hasCritical || hasHighTool || failedBlocking.length > 0 || highNonLowCount >= 2) {
    status = 'fail';
  } else if (hasHighOrMedium || failedNonBlocking.length > 0) {
    status = 'warn';
  }

  return {
    status,
    findingsCount: findings.length,
    summary: buildPillarSummary(label, status, findings, [...failedBlocking, ...failedNonBlocking]),
  };
}

function computeObjectivePillar(intentAssessment?: IntentAssessment): PillarScore {
  if (!intentAssessment || intentAssessment.overallAlignment === 'unknown') {
    return {
      status: 'not_evaluated',
      findingsCount: 0,
      summary: 'Objetivo não informado ou sem evidências suficientes para avaliação.',
    };
  }

  const missingCount = intentAssessment.requirements.filter((r) => r.status === 'missing').length;
  const partialCount = intentAssessment.requirements.filter((r) => r.status === 'partial').length;
  const outOfScopeCount = intentAssessment.outOfScopeChanges.length;
  const findingsCount = missingCount + partialCount + outOfScopeCount;

  let status: PillarScore['status'] = 'pass';
  if (intentAssessment.overallAlignment === 'misaligned' || missingCount > 0) {
    status = 'fail';
  } else if (intentAssessment.overallAlignment === 'partial' || outOfScopeCount > 0) {
    status = 'warn';
  }

  const details: string[] = [];
  if (missingCount > 0) {
    details.push(`${missingCount} ${pluralize(missingCount, 'requisito ausente', 'requisitos ausentes')}`);
  }
  if (partialCount > 0) {
    details.push(`${partialCount} ${pluralize(partialCount, 'requisito parcial', 'requisitos parciais')}`);
  }
  if (outOfScopeCount > 0) {
    details.push(
      `${outOfScopeCount} ${pluralize(outOfScopeCount, 'alteração fora de escopo', 'alterações fora de escopo')}`
    );
  }

  const summary =
    status === 'pass'
      ? 'Entrega alinhada ao objetivo e critérios informados.'
      : `Objetivo (${intentAssessment.overallAlignment}): ${details.join(', ') || 'alinhamento parcial'}.`;

  return {
    status,
    findingsCount,
    summary,
  };
}

function computeTestingPillar(
  testingFindings: CodeFinding[],
  testChecks: VerdictCheckInput[],
  testAudit?: VerdictTestAuditInput
): PillarScore {
  const evaluatedTestChecks = testChecks.filter(
    (c) => c.status === 'passed' || c.status === 'failed'
  );

  if (testingFindings.length === 0 && evaluatedTestChecks.length === 0 && !testAudit) {
    return {
      status: 'not_evaluated',
      findingsCount: 0,
      summary: 'Nenhum teste executado ou auditoria de testes disponível.',
    };
  }

  const failedChecks = testChecks.filter((c) => c.status === 'failed');
  const hasCriticalOrHighTool = testingFindings.some(
    (f) => f.severity === 'critical' || isHighToolFinding(f)
  );
  const degradedCount = testAudit?.degradedTestsCount ?? 0;
  const missingCount = testAudit?.missingTestsCount ?? 0;
  const untestedCriticalCount = testAudit?.criticalUntestedFiles?.length ?? 0;
  const hasHighOrMedium = testingFindings.some(
    (f) => f.severity === 'high' || f.severity === 'medium'
  );

  let status: PillarScore['status'] = 'pass';
  if (failedChecks.length > 0 || hasCriticalOrHighTool || degradedCount > 0) {
    status = 'fail';
  } else if (hasHighOrMedium || missingCount > 0 || untestedCriticalCount > 0) {
    status = 'warn';
  }

  const parts: string[] = [];
  if (failedChecks.length > 0) {
    parts.push(`falha em ${failedChecks.map(formatCheckName).join(', ')}`);
  }
  if (degradedCount > 0) {
    parts.push(`${degradedCount} ${pluralize(degradedCount, 'teste degradado', 'testes degradados')}`);
  }
  if (missingCount > 0) {
    parts.push(`${missingCount} ${pluralize(missingCount, 'teste ausente', 'testes ausentes')}`);
  }
  if (untestedCriticalCount > 0) {
    parts.push(
      `${untestedCriticalCount} ${pluralize(untestedCriticalCount, 'arquivo crítico sem testes', 'arquivos críticos sem testes')}`
    );
  }
  if (testingFindings.length > 0) {
    parts.push(
      `${testingFindings.length} ${pluralize(testingFindings.length, 'achado de testes', 'achados de testes')}`
    );
  }

  const summary =
    status === 'pass'
      ? testAudit?.summary || 'Testes verificados sem falhas ou degradações.'
      : `Testes: ${parts.join(', ') || 'requer atenção'}.`;

  return {
    status,
    findingsCount: testingFindings.length,
    summary,
  };
}

/**
 * Calcula o veredito executivo de revisão de forma 100% determinística a partir de
 * achados tipados, checks de qualidade, alinhamento de intenção e auditoria de testes.
 */
export function computeReviewVerdict(input: ComputeVerdictInput): ReviewVerdict {
  const findings = input.findings ?? [];
  const checks = input.checks ?? [];
  const { intentAssessment, testAudit } = input;

  const criticalFindings = findings.filter((f) => f.severity === 'critical');
  const highToolFindings = findings.filter(isHighToolFinding);
  const highNonLowFindings = findings.filter(isHighNonLowConfidence);
  const highFindings = findings.filter((f) => f.severity === 'high');
  const mediumFindings = findings.filter((f) => f.severity === 'medium');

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

  const shouldRequestChanges =
    criticalFindings.length > 0 ||
    highToolFindings.length > 0 ||
    highNonLowFindings.length >= 2 ||
    failedBlockingChecks.length > 0 ||
    intentAssessment?.overallAlignment === 'misaligned';

  const shouldApproveWithComments =
    !shouldRequestChanges &&
    (highFindings.length > 0 ||
      input.reviewIncomplete ||
      mediumFindings.length > 0 ||
      intentAssessment?.overallAlignment === 'partial' ||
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
  if (input.reviewIncomplete) reasons.push('A exibição da revisão está incompleta. Consulte o relatório original antes de concluir a revisão.');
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
  if (intentAssessment?.overallAlignment === 'misaligned') {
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
    if (intentAssessment?.overallAlignment === 'partial') {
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

  if (reasons.length === 0) {
    reasons.push('Nenhum achado bloqueante ou alerta relevante identificado.');
  }

  const pillars: ReviewVerdict['pillars'] = {
    regression: computeFindingAndCheckPillar(
      'Regressão',
      findings.filter((f) => REGRESSION_CATEGORIES.has(f.category)),
      checks.filter((c) => REGRESSION_CHECK_KINDS.has(c.kind))
    ),
    security: computeFindingAndCheckPillar(
      'Segurança',
      findings.filter((f) => SECURITY_CATEGORIES.has(f.category)),
      checks.filter((c) => SECURITY_CHECK_KINDS.has(c.kind))
    ),
    performance: computeFindingAndCheckPillar(
      'Performance',
      findings.filter((f) => PERFORMANCE_CATEGORIES.has(f.category)),
      []
    ),
    objective: computeObjectivePillar(intentAssessment),
    testing: computeTestingPillar(
      findings.filter((f) => f.category === 'testing'),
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
