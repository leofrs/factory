import type { FileDiff } from '../types/review.js';
import {
  extractSignatureDiffs,
  extractSymbolUsages,
  type SignatureDiff,
  type SymbolUsageSnippet,
} from './astService.js';
import type { StaticBlast } from './blastRadius.js';
import type { TouchedSymbolsEntry } from './cli/pipeline.js';

export const MAX_CALLER_CONTEXT_CHARS = 4000;

export interface EnrichedBatchContext {
  signatureDiffs: SignatureDiff[];
  callerSnippets: SymbolUsageSnippet[];
  signatureDiffsBlock: string; // compacto para MUDANCAS_DE_ASSINATURA
  callerContextBlock: string;  // compacto para CALLER_CONTEXT_CONSUMIDORES
  totalChars: number;
}

const HTTP_METHOD_PATH_RE = /^(GET|POST|PUT|PATCH|DELETE|ANY)\s+\S+/i;

function stripNodePrefix(nodeId: string): string {
  return nodeId.startsWith('node-') ? nodeId.slice(5) : nodeId;
}

function extractHttpRouteTarget(edge: StaticBlast['edges'][number]): string | null {
  const isHttpEdge = edge.id.startsWith('e-http-') || /^HTTP\s+/i.test(edge.label);
  if (!isHttpEdge) return null;
  const cleaned = edge.label.replace(/^HTTP\s+/i, '').trim();
  if (!cleaned) return null;
  if (HTTP_METHOD_PATH_RE.test(cleaned)) {
    return cleaned;
  }
  if (cleaned.startsWith('/')) {
    return `ANY ${cleaned}`;
  }
  return null;
}

function formatSignatureDiffLine(diff: SignatureDiff): string {
  const after = diff.newSignature ?? '(removido)';
  return `- [${diff.filePath}] ${diff.symbolName}: ${diff.summary} | antes: ${diff.oldSignature} | depois: ${after}`;
}

function formatCallerSnippetEntry(snippet: SymbolUsageSnippet): string {
  return `### ${snippet.filePath}:${snippet.line} — ${snippet.symbolName} (em ${snippet.enclosingSymbol}, insideLoop=${snippet.insideLoop})\n${snippet.snippet}`;
}

function truncateCleanly(text: string, maxLen: number): string {
  if (maxLen <= 0) return '';
  if (text.length <= maxLen) return text;

  const lines = text.split('\n');
  const kept: string[] = [];
  let len = 0;

  for (const line of lines) {
    const addition = kept.length === 0 ? line.length : line.length + 1;
    if (len + addition > maxLen) break;
    kept.push(line);
    len += addition;
  }

  if (kept.length > 0) {
    return kept.join('\n');
  }

  if (maxLen < 10) return '';
  return `${text.slice(0, maxLen - 1)}…`;
}

function fitEntriesToBudget(
  entries: string[],
  separator: string,
  budget: number
): { block: string; count: number } {
  if (budget <= 0 || entries.length === 0) {
    return { block: '', count: 0 };
  }

  const chosen: string[] = [];
  let currentLen = 0;

  for (const entry of entries) {
    const addedLen = chosen.length === 0 ? entry.length : separator.length + entry.length;
    if (currentLen + addedLen <= budget) {
      chosen.push(entry);
      currentLen += addedLen;
      continue;
    }

    if (chosen.length === 0) {
      const clipped = truncateCleanly(entry, budget);
      if (clipped) {
        return { block: clipped, count: 1 };
      }
    }
    break;
  }

  return { block: chosen.join(separator), count: chosen.length };
}

interface ExtractionTask {
  tier: 1 | 2 | 3;
  isRemoved: boolean;
  couplingScore: number;
  consumerCoupling: number;
  consumerFile: string;
  symbols: string[];
}

/**
 * Extrai mudanças de assinatura e snippets cirúrgicos de chamadores (AST) para um lote da Fase 2,
 * usando exclusivamente snapshots em memória e respeitando o orçamento combinado `maxChars`.
 */
export async function enrichBatchContext(params: {
  batchFiles: string[];
  files: FileDiff[];
  touchedSymbols: TouchedSymbolsEntry[];
  staticBlast: StaticBlast;
  sources?: Record<string, string>;
  oldSources?: Record<string, string>;
  maxChars?: number;
}): Promise<EnrichedBatchContext> {
  const maxChars = Math.max(0, params.maxChars ?? MAX_CALLER_CONTEXT_CHARS);
  const uniqueBatchFiles = [...new Set(params.batchFiles)];
  const batchSet = new Set(uniqueBatchFiles);
  const fileByPath = new Map(params.files.map((f) => [f.filePath, f]));
  const touchedByPath = new Map(params.touchedSymbols.map((t) => [t.filePath, t]));

  // 1. Extrair SignatureDiffs para cada arquivo do lote (em memória)
  const rawSignatureDiffs: SignatureDiff[] = [];
  const sigDiffsByFile = new Map<string, SignatureDiff[]>();

  for (const fp of uniqueBatchFiles) {
    const file = fileByPath.get(fp);
    if (!file) continue;
    const oldSrc = params.oldSources?.[fp] ?? '';
    const newSrc = params.sources?.[fp] ?? '';
    const diffs = await extractSignatureDiffs(file, oldSrc, newSrc);
    if (diffs.length > 0) {
      rawSignatureDiffs.push(...diffs);
      sigDiffsByFile.set(fp, diffs);
    }
  }

  // Ordenar SignatureDiffs: removidos primeiro, depois demais alterações
  const orderedSignatureDiffs = [...rawSignatureDiffs].sort((a, b) => {
    const aRemoved = a.changeKinds.includes('removed') ? 0 : 1;
    const bRemoved = b.changeKinds.includes('removed') ? 0 : 1;
    return (
      aRemoved - bRemoved ||
      a.filePath.localeCompare(b.filePath) ||
      a.symbolName.localeCompare(b.symbolName)
    );
  });

  // 2. Calcular grau de acoplamento por arquivo no staticBlast.edges
  const fileDegree = new Map<string, number>();
  for (const edge of params.staticBlast.edges) {
    const from = stripNodePrefix(edge.from);
    const to = stripNodePrefix(edge.to);
    fileDegree.set(from, (fileDegree.get(from) ?? 0) + 1);
    fileDegree.set(to, (fileDegree.get(to) ?? 0) + 1);
  }

  // 3. Coletar tarefas de extração de consumidores reversos fora do lote
  const tasks: ExtractionTask[] = [];
  if (params.sources) {
    for (const fp of uniqueBatchFiles) {
      const targetNodeId = `node-${fp}`;
      const reverseEdges = params.staticBlast.edges.filter((e) => e.to === targetNodeId);
      if (reverseEdges.length === 0) continue;

      const fileDiffs = sigDiffsByFile.get(fp) ?? [];
      const removedNames = new Set(
        fileDiffs.filter((d) => d.changeKinds.includes('removed')).map((d) => d.symbolName)
      );
      const changedSigNames = new Set(
        fileDiffs.filter((d) => !d.changeKinds.includes('removed')).map((d) => d.symbolName)
      );

      const touchedList = touchedByPath.get(fp)?.symbols ?? [];
      const touchedHttpSymbols = touchedList
        .map((s) => s.name)
        .filter((name) => HTTP_METHOD_PATH_RE.test(name));
      const touchedRegularSymbols = touchedList
        .map((s) => s.name)
        .filter(
          (name) =>
            !HTTP_METHOD_PATH_RE.test(name) &&
            !removedNames.has(name) &&
            !changedSigNames.has(name)
        );

      const fpDegree = fileDegree.get(fp) ?? 0;

      for (const edge of reverseEdges) {
        const consumerFile = stripNodePrefix(edge.from);
        if (!consumerFile || batchSet.has(consumerFile) || consumerFile === fp) continue;
        if (!params.sources[consumerFile]) continue;

        const consumerDegree = fileDegree.get(consumerFile) ?? 0;

        // Prioridade 1a: símbolos removidos
        if (removedNames.size > 0) {
          tasks.push({
            tier: 1,
            isRemoved: true,
            couplingScore: fpDegree,
            consumerCoupling: consumerDegree,
            consumerFile,
            symbols: [...removedNames],
          });
        }

        // Prioridade 1b: símbolos com SignatureDiff
        if (changedSigNames.size > 0) {
          tasks.push({
            tier: 1,
            isRemoved: false,
            couplingScore: fpDegree,
            consumerCoupling: consumerDegree,
            consumerFile,
            symbols: [...changedSigNames],
          });
        }

        // Prioridade 2: arestas HTTP (consumidores frontend/client de rotas alteradas)
        const edgeHttpRoute = extractHttpRouteTarget(edge);
        if (edgeHttpRoute) {
          const httpSymbols = [...new Set([edgeHttpRoute, ...touchedHttpSymbols])];
          tasks.push({
            tier: 2,
            isRemoved: false,
            couplingScore: fpDegree,
            consumerCoupling: consumerDegree,
            consumerFile,
            symbols: httpSymbols,
          });
        }

        // Prioridade 3: demais símbolos tocados ordenados por acoplamento
        if (touchedRegularSymbols.length > 0) {
          tasks.push({
            tier: 3,
            isRemoved: false,
            couplingScore: fpDegree,
            consumerCoupling: consumerDegree,
            consumerFile,
            symbols: [...new Set(touchedRegularSymbols)],
          });
        }
      }
    }
  }

  tasks.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.isRemoved !== b.isRemoved) return a.isRemoved ? -1 : 1;
    if (a.couplingScore !== b.couplingScore) return b.couplingScore - a.couplingScore;
    if (a.consumerCoupling !== b.consumerCoupling) return b.consumerCoupling - a.consumerCoupling;
    return a.consumerFile.localeCompare(b.consumerFile);
  });

  // 4. Extrair snippets via AST em memória respeitando maxSnippetsPerFile = 3 por consumidor
  const snippetsByConsumer = new Map<string, number>();
  const seenSnippetKeys = new Set<string>();
  const allCallerSnippets: SymbolUsageSnippet[] = [];

  for (const task of tasks) {
    const consumerSource = params.sources?.[task.consumerFile];
    if (!consumerSource) continue;

    const used = snippetsByConsumer.get(task.consumerFile) ?? 0;
    const remaining = 3 - used;
    if (remaining <= 0) continue;

    const extracted = await extractSymbolUsages(
      task.consumerFile,
      consumerSource,
      task.symbols,
      remaining
    );

    for (const snippet of extracted) {
      const key = `${snippet.filePath}::${snippet.symbolName}::${snippet.line}`;
      if (seenSnippetKeys.has(key)) continue;
      seenSnippetKeys.add(key);

      allCallerSnippets.push(snippet);
      snippetsByConsumer.set(
        task.consumerFile,
        (snippetsByConsumer.get(task.consumerFile) ?? 0) + 1
      );
    }
  }

  // 5. Montar blocos compactos respeitando orçamento rígido combinado <= maxChars
  const sigEntries = orderedSignatureDiffs.map(formatSignatureDiffLine);
  const callerEntries = allCallerSnippets.map(formatCallerSnippetEntry);

  const sigBudget =
    callerEntries.length === 0 ? maxChars : Math.floor(maxChars * 0.45);
  const sigFitted = fitEntriesToBudget(sigEntries, '\n', sigBudget);

  const callerBudget = Math.max(0, maxChars - sigFitted.block.length);
  const callerFitted = fitEntriesToBudget(callerEntries, '\n\n', callerBudget);

  const signatureDiffsBlock = sigFitted.block;
  const callerContextBlock = callerFitted.block;
  const totalChars = signatureDiffsBlock.length + callerContextBlock.length;

  return {
    signatureDiffs: orderedSignatureDiffs.slice(0, sigFitted.count),
    callerSnippets: allCallerSnippets.slice(0, callerFitted.count),
    signatureDiffsBlock,
    callerContextBlock,
    totalChars,
  };
}
