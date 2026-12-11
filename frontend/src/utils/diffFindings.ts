import type { CodeFinding, DiffLine, FileDiff } from '../types/review';

/**
 * Determina se um achado pertence visualmente a uma linha específica do diff,
 * respeitando `lineSide` e arquivos deletados (`oldLineNumber`).
 */
export function isFindingOnLine(file: FileDiff, line: DiffLine, finding: CodeFinding): boolean {
  if (finding.lineSide === 'old' || file.status === 'deleted') {
    return line.type !== 'add' && line.oldLineNumber === finding.lineNumber;
  }
  return line.type !== 'remove' && line.newLineNumber === finding.lineNumber;
}

/**
 * Particiona os achados de um arquivo entre as linhas visíveis do diff (ancorando na primeira
 * linha correspondente para evitar duplicação) e os achados não ancorados (`unanchored`),
 * garantindo que nenhum achado desapareça silenciosamente.
 */
export function partitionFileFindings(
  file: FileDiff,
  findings: CodeFinding[]
): { byLineIndex: Map<number, CodeFinding[]>; unanchored: CodeFinding[] } {
  const byLineIndex = new Map<number, CodeFinding[]>();
  const unanchored: CodeFinding[] = [];

  for (const finding of findings) {
    const lineIndex = file.lines.findIndex((line) => isFindingOnLine(file, line, finding));
    if (lineIndex === -1) {
      unanchored.push(finding);
      continue;
    }

    const existing = byLineIndex.get(lineIndex);
    if (existing) {
      existing.push(finding);
    } else {
      byLineIndex.set(lineIndex, [finding]);
    }
  }

  return { byLineIndex, unanchored };
}
