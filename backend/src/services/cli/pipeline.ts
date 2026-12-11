import type {
  AnalysisStep,
  CliProvider,
  CodeFinding,
  CommitMetadata,
  ContextUnit,
  DiffLine,
  FileDiff,
  IntentAssessment,
  Phase3SynthesisOutput,
  ReviewObjectiveInput,
  SemanticLayer,
  TestAuditReport,
} from '../../types/review.js';
import {
  extractAstContextUnits,
  extractTouchedSymbols,
  readAstSource,
  type AstContextUnit,
} from '../astService.js';
import { limitBlastRadius, type StaticBlast } from '../blastRadius.js';
import { enrichBatchContext } from '../contextEnricher.js';
import { filterNoiseFiles } from '../noiseFilter.js';
import type { LoadedRepoRules } from '../repoRulesService.js';
import type { CliAnalysisPhase } from './adapters.js';
import {
  extractJsonCandidates,
  parseAndValidateAnalysisOutput,
  parseAndValidatePhase3Output,
} from './jsonParser.js';
import {
  buildJsonRepairPrompt,
  buildPhase1TriagePrompt,
  buildPhase2BatchReviewPrompt,
  buildPhase3SynthesisPrompt,
  formatRepoRulesPromptBlock,
} from './prompts.js';
import { runLocalCli } from './transport.js';
import { CliError, type CliStructuredOutput } from './types.js';

export { filterNoiseFiles, formatRepoRulesPromptBlock };

export const MAX_CONCURRENCY = 2;
export const DEFAULT_MAX_CHARS_PER_BATCH = 18000;

export interface ReviewBatch {
  layerIds: string[];
  files: string[];
  fileLayers: Record<string, string>;
  diff: string;
}

export interface TouchedSymbolsEntry {
  filePath: string;
  status: FileDiff['status'];
  additions: number;
  deletions: number;
  noise?: boolean;
  supported?: boolean;
  symbols?: Array<{ name: string; signature: string; revision: 'old' | 'new' }>;
}

export interface PrecomputedAstData {
  reviewable: FileDiff[];
  noise: FileDiff[];
  units: AstContextUnit[];
  manifest: TouchedSymbolsEntry[];
}

export interface AnalysisPipelineCallbacks {
  onStage?: (event: {
    step: AnalysisStep;
    message: string;
    progress: number;
    currentBatch?: number;
    totalBatches?: number;
  }) => void;
  onPartialLayers?: (partial: {
    plainLanguageSummary: string;
    layers: SemanticLayer[];
    contextUnits: ContextUnit[];
  }) => void;
  onBatchComplete?: (batchResult: {
    findings: CodeFinding[];
    contextUnits: ContextUnit[];
    batchIndex: number;
    totalBatches: number;
  }) => void;
}


export function reconcileLayers(
  rawLayers: SemanticLayer[],
  allDiffFiles: FileDiff[],
  findings: CodeFinding[]
): SemanticLayer[] {
  const valid = new Set(allDiffFiles.map((f) => f.filePath));
  const assigned = new Set<string>();
  const ids = new Set<string>();
  const layers: SemanticLayer[] = [];

  for (const raw of [...rawLayers].sort((a, b) => a.order - b.order)) {
    const files = raw.files.filter((f) => valid.has(f) && !assigned.has(f) && !!assigned.add(f));
    if (!files.length) continue;
    let id = raw.id;
    if (!id || id === 'layer-others' || ids.has(id)) id = `layer-auto-${layers.length + 1}`;
    while (ids.has(id)) id += '-next';
    ids.add(id);
    layers.push({ ...raw, id, files });
  }

  const missing = [...valid].filter((f) => !assigned.has(f));
  if (missing.length) {
    layers.push({
      id: 'layer-others',
      title: 'Outros arquivos modificados',
      description:
        'Arquivos alterados no diff que não foram agrupados nas camadas principais ou são arquivos auxiliares.',
      files: missing,
      order: 0,
      dependsOn: [],
      criticalCount: 0,
      totalFindings: 0,
    });
  }

  const finalIds = new Set(layers.map((l) => l.id));
  return layers.map((layer, i) => {
    const actual = findings.filter((f) => layer.files.includes(f.filePath));
    return {
      ...layer,
      order: i + 1,
      dependsOn: [...new Set(layer.dependsOn)].filter((id) => id !== layer.id && finalIds.has(id)),
      criticalCount: actual.filter((f) => f.severity === 'critical').length,
      totalFindings: actual.length,
    };
  });
}

function renderDiffLine(line: DiffLine): string {
  return line.type === 'header'
    ? `${line.content}\n`
    : `${line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' '}[old:${line.oldLineNumber ?? '-'} new:${line.newLineNumber ?? '-'}] ${line.content}\n`;
}

function formatFileHeader(file: FileDiff, layerId: string): string {
  return `\nFILE ${file.filePath} [layer:${layerId}] (${file.status})\n`;
}

function renderFileDiff(file: FileDiff, layerId: string): string {
  const prefix = formatFileHeader(file, layerId);
  let body = '';
  for (const line of file.lines) {
    body += renderDiffLine(line);
  }
  return prefix + body;
}

function splitLinesIntoHunks(lines: DiffLine[]): DiffLine[][] {
  const hunks: DiffLine[][] = [];
  let current: DiffLine[] = [];

  for (const line of lines) {
    const isHunkStart = line.type === 'header' && line.content.startsWith('@@');
    if (isHunkStart && current.length > 0) {
      hunks.push(current);
      current = [line];
    } else {
      current.push(line);
    }
  }
  if (current.length > 0) {
    hunks.push(current);
  }
  return hunks;
}

function createEmptyBatch(): ReviewBatch {
  return { layerIds: [], files: [], fileLayers: {}, diff: '' };
}

function appendFileChunkToBatch(
  batch: ReviewBatch,
  filePath: string,
  layerId: string,
  chunkText: string
): void {
  if (!batch.layerIds.includes(layerId)) batch.layerIds.push(layerId);
  if (!batch.files.includes(filePath)) batch.files.push(filePath);
  batch.fileLayers[filePath] = layerId;
  batch.diff += chunkText;
}

function splitOversizedSingleFile(
  file: FileDiff,
  layerId: string,
  maxCharsPerBatch: number
): ReviewBatch[] {
  const prefix = formatFileHeader(file, layerId);
  const hunks = splitLinesIntoHunks(file.lines);
  const batches: ReviewBatch[] = [];
  let current = createEmptyBatch();

  const flush = () => {
    if (current.diff.length > 0) {
      batches.push(current);
      current = createEmptyBatch();
    }
  };

  for (const hunk of hunks) {
    const renderedHunk = hunk.map(renderDiffLine).join('');

    // Caso 1: Hunk inteiro cabe em um lote novo ou no lote atual
    if (prefix.length + renderedHunk.length <= maxCharsPerBatch) {
      const addition = current.diff.length === 0 ? prefix + renderedHunk : renderedHunk;
      if (current.diff.length + addition.length > maxCharsPerBatch) {
        flush();
        appendFileChunkToBatch(current, file.filePath, layerId, prefix + renderedHunk);
      } else {
        appendFileChunkToBatch(current, file.filePath, layerId, addition);
      }
      continue;
    }

    // Caso 2: Um único hunk excede o teto -> divide linha a linha (e fatia linhas gigantes sem perder nada)
    flush();
    for (const line of hunk) {
      let remaining = renderDiffLine(line);
      while (remaining.length > 0) {
        if (current.diff.length === 0) {
          if (prefix.length >= maxCharsPerBatch) {
            appendFileChunkToBatch(
              current,
              file.filePath,
              layerId,
              prefix.slice(0, Math.max(1, maxCharsPerBatch - 1))
            );
          } else {
            appendFileChunkToBatch(current, file.filePath, layerId, prefix);
          }
        }
        const available = maxCharsPerBatch - current.diff.length;
        if (available <= 0) {
          flush();
          continue;
        }
        const slice = remaining.slice(0, available);
        appendFileChunkToBatch(current, file.filePath, layerId, slice);
        remaining = remaining.slice(available);
        if (current.diff.length >= maxCharsPerBatch) {
          flush();
        }
      }
    }
    flush();
  }

  flush();
  return batches;
}

function splitOversizedLayer(
  layerId: string,
  layerFiles: FileDiff[],
  maxCharsPerBatch: number
): ReviewBatch[] {
  const batches: ReviewBatch[] = [];
  let current = createEmptyBatch();

  const flush = () => {
    if (current.diff.length > 0) {
      batches.push(current);
      current = createEmptyBatch();
    }
  };

  for (const file of layerFiles) {
    const rendered = renderFileDiff(file, layerId);

    if (rendered.length > maxCharsPerBatch) {
      flush();
      batches.push(...splitOversizedSingleFile(file, layerId, maxCharsPerBatch));
      continue;
    }

    if (current.diff.length > 0 && current.diff.length + rendered.length > maxCharsPerBatch) {
      flush();
    }

    appendFileChunkToBatch(current, file.filePath, layerId, rendered);
  }

  flush();
  return batches;
}

/**
 * Empacota camadas em lotes usando First-Fit Decreasing (FFD) até `maxCharsPerBatch`,
 * excluindo arquivos de ruído/lockfiles e preservando a qual `layerId` cada arquivo pertence.
 * Só divide uma camada se ela sozinha ultrapassar `maxCharsPerBatch` (por arquivo inteiro;
 * ou por hunks `@@` caso um único arquivo exceda o teto).
 */
export function packLayersIntoBatches(
  layers: SemanticLayer[],
  files: FileDiff[],
  maxCharsPerBatch = DEFAULT_MAX_CHARS_PER_BATCH,
  extraIgnorePaths?: string[]
): ReviewBatch[] {
  const { reviewable } = filterNoiseFiles(files, extraIgnorePaths);
  const byPath = new Map(reviewable.map((f) => [f.filePath, f]));

  interface PreparedLayer {
    layerId: string;
    files: FileDiff[];
    renderedDiff: string;
    effectiveChars: number;
  }

  const prepared: PreparedLayer[] = [];
  for (const layer of layers) {
    const layerFiles: FileDiff[] = [];
    let renderedDiff = '';
    for (const fp of layer.files) {
      const file = byPath.get(fp);
      if (!file) continue;
      layerFiles.push(file);
      renderedDiff += renderFileDiff(file, layer.id);
    }
    if (layerFiles.length === 0 || renderedDiff.length === 0) continue;
    prepared.push({
      layerId: layer.id,
      files: layerFiles,
      renderedDiff,
      effectiveChars: renderedDiff.length,
    });
  }

  // First-Fit Decreasing: ordena camadas do maior diff efetivo para o menor
  prepared.sort((a, b) => b.effectiveChars - a.effectiveChars);

  const batches: ReviewBatch[] = [];

  for (const item of prepared) {
    if (item.effectiveChars > maxCharsPerBatch) {
      // Camada sozinha excede o teto -> particiona sem quebrar arquivos (ou por hunks @@)
      batches.push(...splitOversizedLayer(item.layerId, item.files, maxCharsPerBatch));
      continue;
    }

    // Procura o primeiro lote existente com capacidade livre para receber a camada inteira
    const targetBin = batches.find(
      (bin) => bin.diff.length + item.effectiveChars <= maxCharsPerBatch
    );

    if (targetBin) {
      if (!targetBin.layerIds.includes(item.layerId)) {
        targetBin.layerIds.push(item.layerId);
      }
      for (const file of item.files) {
        if (!targetBin.files.includes(file.filePath)) {
          targetBin.files.push(file.filePath);
        }
        targetBin.fileLayers[file.filePath] = item.layerId;
      }
      targetBin.diff += item.renderedDiff;
    } else {
      const bin = createEmptyBatch();
      bin.layerIds.push(item.layerId);
      for (const file of item.files) {
        bin.files.push(file.filePath);
        bin.fileLayers[file.filePath] = item.layerId;
      }
      bin.diff = item.renderedDiff;
      batches.push(bin);
    }
  }

  return batches;
}

/** Alias de retrocompatibilidade para packLayersIntoBatches. */
export const buildReviewBatches = packLayersIntoBatches;

export async function extractAstManifestAndUnits(
  repoPath: string,
  files: FileDiff[],
  sources?: Record<string, string>,
  oldSources?: Record<string, string>,
  extraIgnorePaths?: string[]
): Promise<PrecomputedAstData> {
  const { reviewable, noise } = filterNoiseFiles(files, extraIgnorePaths);
  const noiseSet = new Set(noise);
  const units: AstContextUnit[] = [];
  const manifest: TouchedSymbolsEntry[] = [];

  for (const file of files) {
    if (noiseSet.has(file)) {
      manifest.push({
        filePath: file.filePath,
        status: file.status,
        additions: file.additions,
        deletions: file.deletions,
        noise: true,
      });
      continue;
    }
    const source = sources?.[file.filePath] ?? (await readAstSource(repoPath, file.filePath));
    const old = oldSources?.[file.filePath];
    const selected = file.status === 'deleted' ? (old ?? source) : source;
    units.push(...(await extractAstContextUnits(file, selected)));
    if (old !== undefined && file.status !== 'deleted') {
      units.push(...(await extractAstContextUnits(file, old, 'old')));
    }
    manifest.push(await extractTouchedSymbols(file, selected, old));
  }

  return { reviewable, noise, units, manifest };
}

function resolveAnchoredLineSide(file: FileDiff, finding: CodeFinding): 'old' | 'new' | null {
  if (file.status === 'deleted') {
    return file.lines.some((l) => l.oldLineNumber === finding.lineNumber && l.type !== 'add')
      ? 'old'
      : null;
  }

  if (finding.lineSide === 'old') {
    return file.lines.some((l) => l.oldLineNumber === finding.lineNumber && l.type !== 'add')
      ? 'old'
      : null;
  }

  if (file.lines.some((l) => l.newLineNumber === finding.lineNumber && l.type !== 'remove')) {
    return 'new';
  }

  if (file.lines.some((l) => l.type === 'remove' && l.oldLineNumber === finding.lineNumber)) {
    return 'old';
  }

  return null;
}

function filterConnectedExploitPath(
  pathIds: string[] | undefined,
  validNodeIds: ReadonlySet<string>,
  edges: StaticBlast['edges']
): string[] {
  const exploitPath = filterValidExploitPath(pathIds, validNodeIds);
  const connected = exploitPath.every(
    (id, j) =>
      j === 0 ||
      edges.some(
        (e) =>
          (e.from === exploitPath[j - 1] && e.to === id) ||
          (e.to === exploitPath[j - 1] && e.from === id)
      )
  );
  return connected ? exploitPath : [];
}

function normalizeFindingDedupKey(finding: {
  filePath: string;
  lineNumber: number;
  category: string;
}): string {
  return `${finding.filePath.trim().replaceAll('\\', '/').toLowerCase()}::${Math.trunc(finding.lineNumber)}::${finding.category.trim().toLowerCase()}`;
}

function filterValidExploitPath(
  pathIds: string[] | undefined,
  validNodeIds: ReadonlySet<string>
): string[] {
  if (!pathIds || pathIds.length === 0) return [];
  const filtered: string[] = [];
  for (const id of pathIds) {
    if (!validNodeIds.has(id)) continue;
    if (filtered[filtered.length - 1] !== id) {
      filtered.push(id);
    }
  }
  return filtered;
}

export function normalizeObjective(objective?: ReviewObjectiveInput): ReviewObjectiveInput | undefined {
  if (!objective) return undefined;
  const summary = objective.summary?.trim() || undefined;
  const ticketRef = objective.ticketRef?.trim() || undefined;
  const acceptanceCriteria = objective.acceptanceCriteria
    ?.map((item) => item.trim())
    .filter((item) => item.length > 0);
  const cleanCriteria =
    acceptanceCriteria && acceptanceCriteria.length > 0 ? acceptanceCriteria : undefined;

  if (!summary && !ticketRef && !cleanCriteria) {
    return undefined;
  }

  return {
    ...(summary ? { summary } : {}),
    ...(cleanCriteria ? { acceptanceCriteria: cleanCriteria } : {}),
    ...(ticketRef ? { ticketRef } : {}),
  };
}

export interface Phase3SynthesisParams {
  provider: CliProvider;
  customCliCommand?: string;
  repoPath: string;
  staticBlast: StaticBlast;
  phase2Findings: CodeFinding[];
  touchedSymbols: TouchedSymbolsEntry[];
  batchCount: number;
  objective?: ReviewObjectiveInput;
  commits?: CommitMetadata[];
  isWorkingTreeFallback?: boolean;
  repoRules?: LoadedRepoRules;
  allDiffFiles?: string[];
  signal?: AbortSignal;
  _runCli?: typeof runLocalCli;
}

export interface Phase3SynthesisResult {
  skipped: boolean;
  findings: CodeFinding[];
  output: Phase3SynthesisOutput;
}

/**
 * Fase 3 — Síntese Global Cross-Layer.
 * Recebe apenas payload enxuto (grafo de Blast Radius, achados compactos da Fase 2 e símbolos Tree-sitter)
 * — NUNCA envia diffs brutos.
 */
export async function runPhase3CrossLayerSynthesis(
  params: Phase3SynthesisParams
): Promise<Phase3SynthesisResult> {
  const validNodeIds = new Set(params.staticBlast.nodes.map((n) => n.id));
  const validDiffFiles = new Set(
    params.allDiffFiles ?? params.touchedSymbols.map((t) => t.filePath)
  );
  const normalizedObjective = normalizeObjective(params.objective);
  const hasObjective = Boolean(normalizedObjective);
  const hasBranchCommits = (params.commits?.length ?? 0) > 0 && !params.isWorkingTreeFallback;

  // Curto-circuito: economiza chamada quando há <= 1 lote, 0 achados na Fase 2, sem objetivo e sem commits da branch
  if (
    params.batchCount <= 1 &&
    params.phase2Findings.length === 0 &&
    !hasObjective &&
    !hasBranchCommits
  ) {
    return {
      skipped: true,
      findings: [],
      output: { findingPathUpdates: [], crossLayerFindings: [] },
    };
  }

  params.signal?.throwIfAborted();

  const executor = params._runCli ?? runLocalCli;
  const invoke = (prompt: string, repair = false) =>
    executor(params.provider, prompt, params.repoPath, params.customCliCommand, {
      mode: 'analysis',
      phase: 'synthesis',
      signal: params.signal,
      ...(repair ? { timeoutMs: 45_000 } : {}),
    });

  const prompt = buildPhase3SynthesisPrompt({
    staticBlast: params.staticBlast,
    phase2Findings: params.phase2Findings,
    touchedSymbols: params.touchedSymbols,
    objective: normalizedObjective,
    commits: params.commits,
    isWorkingTreeFallback: params.isWorkingTreeFallback,
    repoRules: params.repoRules,
  });

  let parsed: Phase3SynthesisOutput = { findingPathUpdates: [], crossLayerFindings: [] };
  try {
    const rawOutput = await invoke(prompt);
    try {
      parsed = parseAndValidatePhase3Output(rawOutput);
    } catch {
      params.signal?.throwIfAborted();
      const repaired = await invoke(
        buildJsonRepairPrompt(
          prompt,
          rawOutput,
          'Phase3SynthesisOutput (findingPathUpdates + crossLayerFindings + intentAssessment)'
        ),
        true
      );
      parsed = parseAndValidatePhase3Output(repaired);
    }
  } catch (err) {
    if (params.signal?.aborted || !(err instanceof CliError) || err.code !== 'CLI_INVALID_JSON') {
      throw err;
    }
    console.warn('Fase 3 (síntese cross-layer): JSON inválido mesmo após reparo; mantendo achados da Fase 2.');
  }

  // Validação determinística pós-Fase 3:
  // 1. Filtra todos os nodeIds contra o Set de nós válidos do blastRadius
  const pathUpdateMap = new Map<string, string[]>();
  for (const update of parsed.findingPathUpdates) {
    const sanitizedPath = filterValidExploitPath(update.exploitPathNodeIds, validNodeIds);
    if (sanitizedPath.length > 0) {
      pathUpdateMap.set(update.findingId, sanitizedPath);
    }
  }

  const merged: CodeFinding[] = [];
  const dedupKeys = new Set<string>();

  for (const finding of params.phase2Findings) {
    const updatedPath = pathUpdateMap.get(finding.id);
    const sanitizedExisting = filterValidExploitPath(finding.exploitPathNodeIds, validNodeIds);
    const finalPath = updatedPath ?? sanitizedExisting;
    const key = normalizeFindingDedupKey(finding);
    dedupKeys.add(key);
    merged.push({
      ...finding,
      exploitPathNodeIds: finalPath,
    });
  }

  // 2. Deduplica crossLayerFindings contra Fase 2 por (filePath, lineNumber, category) antes dos IDs sequenciais
  const deletedDiffFiles = new Set(
    params.touchedSymbols.filter((t) => t.status === 'deleted').map((t) => t.filePath)
  );
  const normalizedCrossLayerFindings = parsed.crossLayerFindings.map((cross) => ({
    ...cross,
    source: 'ai' as const,
    confidence: cross.confidence ?? ('medium' as const),
    lineSide: deletedDiffFiles.has(cross.filePath) ? ('old' as const) : (cross.lineSide ?? 'new'),
    exploitPathNodeIds: filterValidExploitPath(cross.exploitPathNodeIds, validNodeIds),
  }));

  for (const cross of normalizedCrossLayerFindings) {
    const key = normalizeFindingDedupKey(cross);
    if (dedupKeys.has(key)) continue;
    dedupKeys.add(key);
    merged.push({
      ...cross,
      id: '',
    });
  }

  // 3. Atribui IDs sequenciais finais (F1, F2, ...)
  const finalFindings = merged.map((f, idx) => ({
    ...f,
    id: `F${idx + 1}`,
  }));

  // 4. Sanitização determinística de intentAssessment contra arquivos reais do diff
  const sanitizedIntentAssessment: IntentAssessment | undefined = parsed.intentAssessment
    ? {
        ...parsed.intentAssessment,
        inferredFromCommits:
          !hasObjective && params.isWorkingTreeFallback
            ? false
            : parsed.intentAssessment.inferredFromCommits,
        requirements: parsed.intentAssessment.requirements.map((req) => ({
          ...req,
          relatedFiles: Array.from(new Set(req.relatedFiles.filter((fp) => validDiffFiles.has(fp)))),
        })),
        outOfScopeChanges: parsed.intentAssessment.outOfScopeChanges.filter((item) =>
          validDiffFiles.has(item.filePath)
        ),
      }
    : undefined;

  return {
    skipped: false,
    findings: finalFindings,
    output: {
      findingPathUpdates: [...pathUpdateMap.entries()].map(([findingId, exploitPathNodeIds]) => ({
        findingId,
        exploitPathNodeIds,
      })),
      crossLayerFindings: normalizedCrossLayerFindings,
      ...(sanitizedIntentAssessment ? { intentAssessment: sanitizedIntentAssessment } : {}),
    },
  };
}

export async function analyzeDiffWithLocalCli(params: {
  provider: CliProvider;
  customCliCommand?: string;
  repoPath: string;
  rawDiff: string;
  files: FileDiff[];
  staticBlast: StaticBlast;
  objective?: ReviewObjectiveInput;
  commits?: CommitMetadata[];
  isWorkingTreeFallback?: boolean;
  repoRules?: LoadedRepoRules;
  testAudit?: TestAuditReport;
  signal?: AbortSignal;
  sources?: Record<string, string>;
  oldSources?: Record<string, string>;
  precomputedAst?: PrecomputedAstData;
  maxCharsPerBatch?: number;
  callbacks?: AnalysisPipelineCallbacks;
  _runCli?: typeof runLocalCli;
}): Promise<CliStructuredOutput> {
  const executor = params._runCli ?? runLocalCli;
  const invoke = (prompt: string, phase: CliAnalysisPhase, repair = false) =>
    executor(params.provider, prompt, params.repoPath, params.customCliCommand, {
      mode: 'analysis',
      phase,
      signal: params.signal,
      ...(repair ? { timeoutMs: 45_000 } : {}),
    });

  const parse = (output: string, phase: 'triage' | 'review', files: string[]) => {
    for (const candidate of extractJsonCandidates(output)) {
      try {
        const raw = JSON.parse(candidate);
        if (
          phase === 'triage'
            ? typeof raw.plainLanguageSummary !== 'string' || !Array.isArray(raw.layers)
            : !Array.isArray(raw.findings) || !Array.isArray(raw.contextUnits)
        ) {
          continue;
        }
        return parseAndValidateAnalysisOutput(JSON.stringify(raw), files);
      } catch {
        /* Try the next balanced object or fenced block. */
      }
    }
    throw new CliError('CLI_INVALID_JSON', 502, 'Resposta de análise inválida.');
  };

  const request = async (prompt: string, phase: 'triage' | 'review', files: string[]) => {
    const output = await invoke(prompt, phase);
    try {
      return parse(output, phase, files);
    } catch {
      params.signal?.throwIfAborted();
      return parse(
        await invoke(
          buildJsonRepairPrompt(prompt, output),
          phase,
          true
        ),
        phase,
        files
      );
    }
  };

  params.signal?.throwIfAborted();

  let astData = params.precomputedAst;
  if (!astData) {
    params.callbacks?.onStage?.({
      step: 'ast',
      message: 'Extraindo símbolos e unidades de contexto via AST (Tree-sitter)...',
      progress: 22,
    });
    astData = await extractAstManifestAndUnits(
      params.repoPath,
      params.files,
      params.sources,
      params.oldSources,
      params.repoRules?.config?.ignorePaths
    );
  }

  const { reviewable, units, manifest } = astData;

  params.signal?.throwIfAborted();
  params.callbacks?.onStage?.({
    step: 'phase1_layers',
    message: 'Fase 1: Organizando alterações em camadas semânticas...',
    progress: 45,
  });

  const normalizedObjective = normalizeObjective(params.objective);
  const triagePrompt = buildPhase1TriagePrompt({
    manifest,
    staticBlast: params.staticBlast,
    objective: normalizedObjective,
    commits: params.commits,
    repoRules: params.repoRules,
  });

  const triage = await request(triagePrompt, 'triage', []);

  const layers = reconcileLayers(triage.layers, params.files, []);

  // Emite camadas parciais imediatamente após Fase 1 + reconciliação inicial
  params.callbacks?.onPartialLayers?.({
    plainLanguageSummary: triage.plainLanguageSummary,
    layers,
    contextUnits: units.map((u) => ({
      ...u,
      summary: u.summary || 'Analisando unidade de contexto...',
    })),
  });

  const batches = packLayersIntoBatches(
    layers,
    reviewable,
    params.maxCharsPerBatch ?? DEFAULT_MAX_CHARS_PER_BATCH,
    params.repoRules?.config?.ignorePaths
  );

  const results: (CliStructuredOutput | undefined)[] = new Array(batches.length);
  const callerContextByFile: Record<string, string> = {};
  const failures: number[] = [];
  const nodeIds = new Set(params.staticBlast.nodes.map((n) => n.id));
  let completedBatches = 0;
  let liveFindingSeq = 0;

  if (batches.length > 0) {
    params.callbacks?.onStage?.({
      step: 'phase2_batches',
      message: `Fase 2: Revisando lote 1/${batches.length}...`,
      progress: 55,
      currentBatch: 1,
      totalBatches: batches.length,
    });
  }

  let next = 0;
  const worker = async () => {
    while (next < batches.length) {
      params.signal?.throwIfAborted();
      const index = next++;
      const batch = batches[index];
      const batchUnits = units.filter((u) => batch.files.includes(u.filePath));
      try {
        const enriched = await enrichBatchContext({
          batchFiles: batch.files,
          files: params.files,
          touchedSymbols: manifest,
          staticBlast: params.staticBlast,
          sources: params.sources,
          oldSources: params.oldSources,
        });
        if (enriched.callerContextBlock.trim()) {
          for (const filePath of batch.files) {
            if (!callerContextByFile[filePath]) {
              callerContextByFile[filePath] = enriched.callerContextBlock;
            }
          }
        }
        const phase2Prompt = buildPhase2BatchReviewPrompt({
          fileLayers: batch.fileLayers,
          staticBlast: params.staticBlast,
          batchUnits,
          diff: batch.diff,
          signatureDiffsBlock: enriched.signatureDiffsBlock,
          callerContextBlock: enriched.callerContextBlock,
          repoRules: params.repoRules,
          testAudit: params.testAudit,
        });
        const batchRes = await request(
          phase2Prompt,
          'review',
          batch.files
        );
        results[index] = batchRes;

        // Valida achados e unidades deste lote para emissão incremental via SSE
        const batchFindings: CodeFinding[] = [];
        const localSeen = new Set<string>();
        for (const finding of batchRes.findings) {
          const file = reviewable.find((f) => f.filePath === finding.filePath);
          if (!file || !batch.files.includes(file.filePath)) continue;
          const anchoredSide = resolveAnchoredLineSide(file, finding);
          if (!anchoredSide) continue;
          const key = JSON.stringify([finding.filePath, finding.lineNumber, finding.category, finding.title]);
          if (localSeen.has(key)) continue;
          localSeen.add(key);
          liveFindingSeq++;
          batchFindings.push({
            ...finding,
            id: `F${liveFindingSeq}`,
            lineSide: anchoredSide,
            source: 'ai',
            confidence: finding.confidence ?? 'medium',
            exploitPathNodeIds: filterConnectedExploitPath(
              finding.exploitPathNodeIds,
              nodeIds,
              params.staticBlast.edges
            ),
          });
        }

        const batchEnrichedUnits: ContextUnit[] = batchUnits.map((unit) => {
          const enriched = batchRes.contextUnits.find((u) => u.id === unit.id);
          return {
            ...unit,
            summary: enriched?.summary ?? 'Resumo semântico indisponível para esta unidade.',
            complexity: enriched?.complexity ?? unit.complexity,
            ...(unit.cyclomaticComplexity !== undefined ? { cyclomaticComplexity: unit.cyclomaticComplexity } : {}),
            ...(unit.maxNestingDepth !== undefined ? { maxNestingDepth: unit.maxNestingDepth } : {}),
            ...(unit.lineCount !== undefined ? { lineCount: unit.lineCount } : {}),
          };
        });

        completedBatches++;
        params.callbacks?.onBatchComplete?.({
          findings: batchFindings,
          contextUnits: batchEnrichedUnits,
          batchIndex: index + 1,
          totalBatches: batches.length,
        });

        const progress = Math.min(85, Math.round(55 + (completedBatches / batches.length) * 30));
        params.callbacks?.onStage?.({
          step: 'phase2_batches',
          message:
            completedBatches < batches.length
              ? `Fase 2: Lote ${completedBatches}/${batches.length} concluído; processando próximos...`
              : `Fase 2: Todos os ${batches.length} lotes concluídos.`,
          progress,
          currentBatch: Math.min(completedBatches + 1, batches.length),
          totalBatches: batches.length,
        });
      } catch (err) {
        if (params.signal?.aborted || !(err instanceof CliError) || err.code !== 'CLI_INVALID_JSON') {
          throw err;
        }
        completedBatches++;
        failures.push(index + 1);
        console.warn(`Lote ${index + 1}: JSON inválido mesmo após reparo.`);
      }
    }
  };

  // Semáforo de concorrência limitada (MAX_CONCURRENCY = 2)
  const workerCount = Math.min(MAX_CONCURRENCY, Math.max(1, batches.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  params.signal?.throwIfAborted();

  // Merge determinístico dos achados da Fase 2
  const seen = new Set<string>();
  const phase2Findings: CodeFinding[] = [];
  for (let i = 0; i < results.length; i++) {
    for (const finding of results[i]?.findings ?? []) {
      const file = reviewable.find((f) => f.filePath === finding.filePath);
      if (!file || !batches[i].files.includes(file.filePath)) continue;
      const anchoredSide = resolveAnchoredLineSide(file, finding);
      if (!anchoredSide) continue;
      const key = JSON.stringify([finding.filePath, finding.lineNumber, finding.category, finding.title]);
      if (seen.has(key)) continue;
      seen.add(key);
      phase2Findings.push({
        ...finding,
        id: `F${phase2Findings.length + 1}`,
        lineSide: anchoredSide,
        source: 'ai',
        confidence: finding.confidence ?? 'medium',
        exploitPathNodeIds: filterConnectedExploitPath(
          finding.exploitPathNodeIds,
          nodeIds,
          params.staticBlast.edges
        ),
      });
    }
  }

  // Fase 3 — Síntese Global Cross-Layer e Verificação de Objetivo (com curto-circuito se batches <= 1 && findings === 0 && !hasObjective && !hasBranchCommits)
  const hasObjective = Boolean(normalizedObjective);
  const hasBranchCommits = (params.commits?.length ?? 0) > 0 && !params.isWorkingTreeFallback;
  const willRunPhase3 = !(
    batches.length <= 1 &&
    phase2Findings.length === 0 &&
    !hasObjective &&
    !hasBranchCommits
  );
  if (willRunPhase3) {
    params.callbacks?.onStage?.({
      step: 'phase3_synthesis',
      message: 'Fase 3: Executando síntese global cross-layer...',
      progress: 90,
    });
  }

  const phase3 = await runPhase3CrossLayerSynthesis({
    provider: params.provider,
    customCliCommand: params.customCliCommand,
    repoPath: params.repoPath,
    staticBlast: params.staticBlast,
    phase2Findings,
    touchedSymbols: manifest,
    batchCount: batches.length,
    objective: normalizedObjective,
    commits: params.commits,
    isWorkingTreeFallback: params.isWorkingTreeFallback,
    repoRules: params.repoRules,
    allDiffFiles: params.files.map((f) => f.filePath),
    signal: params.signal,
    _runCli: executor,
  });

  const findings = phase3.findings;

  const contextUnits = units.map((unit) => {
    const enriched = results
      .flatMap((r, index) => (batches[index].files.includes(unit.filePath) ? (r?.contextUnits ?? []) : []))
      .find((u) => u.id === unit.id);
    return {
      ...unit,
      summary: enriched?.summary ?? 'Resumo semântico indisponível para esta unidade.',
      complexity: enriched?.complexity ?? unit.complexity,
      ...(unit.cyclomaticComplexity !== undefined ? { cyclomaticComplexity: unit.cyclomaticComplexity } : {}),
      ...(unit.maxNestingDepth !== undefined ? { maxNestingDepth: unit.maxNestingDepth } : {}),
      ...(unit.lineCount !== undefined ? { lineCount: unit.lineCount } : {}),
    };
  });

  const blastRadius = limitBlastRadius(params.staticBlast, findings);
  const visible = new Set(blastRadius.nodes.map((n) => n.id));
  for (const f of findings) {
    if (f.exploitPathNodeIds?.length) {
      f.exploitPathNodeIds = f.exploitPathNodeIds.filter((id) => visible.has(id));
    }
  }

  return {
    plainLanguageSummary:
      triage.plainLanguageSummary +
      (failures.length
        ? ` Revisão parcial: lotes ${failures.sort((a, b) => a - b).join(', ')} sem resposta JSON válida após reparo.`
        : ''),
    layers: reconcileLayers(layers, params.files, findings),
    findings,
    contextUnits,
    ...(phase3.output.intentAssessment
      ? { intentAssessment: phase3.output.intentAssessment }
      : {}),
    callerContextByFile,
    blastRadius,
  };
}
