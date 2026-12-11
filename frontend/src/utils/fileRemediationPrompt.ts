import type { ReviewAnalysis, ReviewSessionState } from '../types/review';

/** A file-scoped handoff built from the reviewed evidence, without another CLI call. */
export function fileRemediationPrompt(analysis: ReviewAnalysis, filePath: string, repoPath: string, session: ReviewSessionState | null): string {
  const findings = analysis.findings.filter(finding => finding.filePath === filePath && !['dismissed', 'resolved'].includes(session?.findingStates[finding.id]?.status ?? 'open'));
  if (!analysis.findingReportsReady || !findings.length) return '';
  const file = analysis.files.find(item => item.filePath === filePath);
  if (!file) return '';
  const evidence = findings.map(finding => [
    `### ${finding.id}: ${finding.title}`,
    `Local: ${finding.filePath}:${finding.lineNumber} (${finding.lineSide === 'old' ? 'linha da versão anterior/removida' : 'linha da versão revisada'}).`,
    `Explicação: ${finding.explanation}`,
    `Solução proposta: ${finding.suggestion}`,
    ...(finding.suggestedCode ? ['Código sugerido (confirme a compatibilidade com o código atual):', finding.suggestedCode] : []),
  ].join('\n')).join('\n\n');
  const checks = analysis.checks.filter(check => check.command && check.status !== 'skipped').map(check => `- ${check.name}: ${check.command} (diretório: ${check.cwd || '.'}).`);
  const context = analysis.contextUnits.filter(unit => unit.filePath === filePath).map(unit => `- ${unit.title}, linhas ${unit.lineRange} (${unit.revision === 'old' ? 'versão anterior' : 'versão revisada'}): ${unit.summary}`);

  return [
    '# Corrigir os achados deste arquivo',
    `Repositório: ${repoPath || analysis.repoName}`,
    `Arquivo selecionado: ${filePath}`,
    `Revisão: ${analysis.id}`,
    `Comparação: ${analysis.branchSummary}`,
    `Estado na revisão: ${file.status === 'deleted' ? 'arquivo removido' : file.status === 'added' ? 'arquivo adicionado' : 'arquivo modificado'}.`,
    '\n## 1. Verificar o comportamento atual',
    'Leia as instruções do repositório e confira o arquivo, seus consumidores e os testes antes de editar. As evidências abaixo pertencem à revisão indicada; compare com o código atual. Se um problema já estiver resolvido ou a solução não se aplicar, explique a divergência e não reaplique a mudança. Para linhas removidas, localize o comportamento equivalente atual.',
    ...(context.length ? ['\nContexto do arquivo:', context.join('\n')] : []),
    '\n## 2. Implementar a solução',
    'Corrija os achados abertos ou aceitos abaixo. Concentre as mudanças neste arquivo e altere dependências ou testes apenas quando necessário para a correção. Preserve alterações existentes e as convenções do projeto.',
    evidence,
    '\n## 3. Validar a implementação',
    'Adicione ou ajuste testes que reproduzam os problemas e verifique que as correções eliminam as falhas sem introduzir regressões.',
    ...(checks.length ? ['Confira a aplicabilidade dos comandos registrados na revisão antes de executá-los:', checks.join('\n')] : ['Descubra os comandos de teste, lint e verificação de tipos nos manifests e na documentação do projeto; execute os aplicáveis.']),
    'Ao terminar, liste as mudanças, os achados corrigidos, as validações executadas e seus resultados. Informe o que não pôde ser validado.',
  ].join('\n');
}
