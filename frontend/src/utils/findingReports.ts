import type { CodeFinding } from '../types/review';

/** Same complete text validated by the backend, ready to copy without Markdown. */
export function formatFindingReport(finding: CodeFinding, number: number): string {
  return `${number}. ${finding.title}\nArquivo: ${finding.filePath}:${finding.lineNumber}\n\n${finding.explanation}\n\nSolução recomendada: ${finding.suggestion}`;
}
