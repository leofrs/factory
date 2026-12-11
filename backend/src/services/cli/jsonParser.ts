import { z } from 'zod';
import {
  BlastEdge,
  BlastNode,
  CodeFinding,
  Complexity,
  ConfidenceLevel,
  ContextUnit,
  FindingCategory,
  IntentAssessment,
  Phase3SynthesisOutput,
  RequirementCheck,
  SemanticLayer,
  Severity,
} from '../../types/review.js';
import { CliError, CliStructuredOutput } from './types.js';

export function stripAnsi(text: string): string {
  // Remove sequências CSI e OSC ANSI
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '');
}

function normalizeSeverity(val: unknown): Severity {
  const raw = String(val ?? '')
    .trim()
    .toLowerCase();
  if (['critical', 'critico', 'crítico', 'blocker', 'severe', 'p0'].includes(raw)) {
    return 'critical';
  }
  if (['high', 'alta', 'alto', 'major', 'error', 'p1'].includes(raw)) {
    return 'high';
  }
  if (['medium', 'media', 'média', 'médio', 'moderate', 'warning', 'warn', 'p2'].includes(raw)) {
    return 'medium';
  }
  if (['low', 'baixa', 'baixo', 'minor', 'info', 'nit', 'p3'].includes(raw)) {
    return 'low';
  }
  return 'medium';
}

function normalizeCategory(val: unknown): FindingCategory {
  const raw = String(val ?? '')
    .trim()
    .toLowerCase();
  if (['security', 'seguranca', 'segurança', 'sec', 'vuln', 'vulnerability', 'auth'].includes(raw)) {
    return 'security';
  }
  if (
    [
      'regression',
      'regressao',
      'regressão',
      'breaking',
      'breaking-change',
      'backwards-compatibility',
    ].includes(raw)
  ) {
    return 'regression';
  }
  if (['bug', 'erro', 'error', 'defect', 'correctness', 'logic', 'reliability'].includes(raw)) {
    return 'bug';
  }
  if (['performance', 'perf', 'desempenho', 'latency', 'memory', 'speed'].includes(raw)) {
    return 'performance';
  }
  if (['architecture', 'arquitetura', 'arch', 'design'].includes(raw)) {
    return 'architecture';
  }
  if (['privacy', 'privacidade', 'pii', 'lgpd', 'gdpr', 'data-privacy'].includes(raw)) {
    return 'privacy';
  }
  if (['testing', 'test', 'tests', 'teste', 'testes', 'coverage', 'qa'].includes(raw)) {
    return 'testing';
  }
  if (['contract', 'contrato', 'api-contract', 'schema', 'migration', 'interface'].includes(raw)) {
    return 'contract';
  }
  if (
    [
      'maintainability',
      'manutenibilidade',
      'readability',
      'refactor',
      'style',
      'clean-code',
      'tech-debt',
    ].includes(raw)
  ) {
    return 'maintainability';
  }
  return 'bug';
}

function normalizeConfidence(val: unknown): ConfidenceLevel {
  const raw = String(val ?? '')
    .trim()
    .toLowerCase();
  if (['high', 'alta', 'alto', 'forte', 'strong'].includes(raw)) {
    return 'high';
  }
  if (['low', 'baixa', 'baixo', 'fraca', 'weak'].includes(raw)) {
    return 'low';
  }
  if (['medium', 'media', 'média', 'medio', 'médio', 'moderate'].includes(raw)) {
    return 'medium';
  }
  return 'medium';
}

function normalizeLineSide(val: unknown): 'old' | 'new' {
  const raw = String(val ?? '')
    .trim()
    .toLowerCase();
  if (['old', 'removed', 'deleted', 'removida', 'removido'].includes(raw)) {
    return 'old';
  }
  if (['new', 'added', 'adicionada', 'adicionado'].includes(raw)) {
    return 'new';
  }
  return 'new';
}

function normalizeComplexity(val: unknown): Complexity {
  const raw = String(val ?? '')
    .trim()
    .toLowerCase();
  if (['high', 'alta', 'alto', 'complex'].includes(raw)) return 'high';
  if (['low', 'baixa', 'baixo', 'simple'].includes(raw)) return 'low';
  return 'medium';
}

function normalizeAlignment(val: unknown): IntentAssessment['overallAlignment'] {
  const raw = String(val ?? '')
    .trim()
    .toLowerCase();
  if (
    ['aligned', 'alinhado', 'alinhada', 'ok', 'yes', 'sim', 'completo', 'complete', 'full', 'met'].includes(
      raw
    )
  ) {
    return 'aligned';
  }
  if (['partial', 'parcial', 'parcialmente', 'partially'].includes(raw)) {
    return 'partial';
  }
  if (
    [
      'misaligned',
      'desalinhado',
      'desalinhada',
      'divergente',
      'off-track',
      'no',
      'nao',
      'não',
      'failed',
      'incompatible',
    ].includes(raw)
  ) {
    return 'misaligned';
  }
  return 'unknown';
}

function normalizeRequirementStatus(val: unknown): RequirementCheck['status'] {
  const raw = String(val ?? '')
    .trim()
    .toLowerCase();
  if (
    ['met', 'atendido', 'atendida', 'cumprido', 'cumprida', 'complete', 'done', 'yes', 'sim', 'pass', 'passed', 'ok'].includes(
      raw
    )
  ) {
    return 'met';
  }
  if (['partial', 'parcial', 'parcialmente', 'partially', 'incomplete', 'in_progress'].includes(raw)) {
    return 'partial';
  }
  if (
    [
      'missing',
      'ausente',
      'faltando',
      'nao_atendido',
      'não atendido',
      'nao atendido',
      'unmet',
      'not_met',
      'fail',
      'failed',
      'no',
      'nao',
      'não',
    ].includes(raw)
  ) {
    return 'missing';
  }
  return 'unverifiable';
}

function normalizeBoolean(val: unknown): boolean {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const norm = val.trim().toLowerCase();
    if (['false', '0', 'no', 'nao', 'não', ''].includes(norm)) return false;
    if (['true', '1', 'yes', 'sim'].includes(norm)) return true;
  }
  return Boolean(val);
}

const SeveritySchema = z.preprocess((v) => normalizeSeverity(v), z.enum(['critical', 'high', 'medium', 'low']));

const CategorySchema = z.preprocess(
  (v) => normalizeCategory(v),
  z.enum([
    'security',
    'regression',
    'bug',
    'performance',
    'architecture',
    'privacy',
    'testing',
    'contract',
    'maintainability',
  ])
);

const ConfidenceSchema = z.preprocess(
  (v) => normalizeConfidence(v),
  z.enum(['high', 'medium', 'low'])
);

const LineSideSchema = z.preprocess((v) => normalizeLineSide(v), z.enum(['old', 'new']));

const AiSourceSchema = z.preprocess(() => 'ai', z.literal('ai'));

const ComplexitySchema = z.preprocess((v) => normalizeComplexity(v), z.enum(['low', 'medium', 'high']));

const StringArraySchema = z.preprocess(
  (v) => (Array.isArray(v) ? v.map((item) => String(item)) : []),
  z.array(z.string())
);

const OptionalStringSchema = z.preprocess(
  (v) => (v === null || v === undefined || v === '' ? undefined : String(v)),
  z.string().optional()
);

const OptionalStringArraySchema = z.preprocess(
  (v) => (Array.isArray(v) ? v.map((item) => String(item)) : undefined),
  z.array(z.string()).optional()
);

const PositiveIntSchema = z.preprocess((v) => {
  const n = Number(v);
  if (Number.isFinite(n) && n >= 1) return Math.trunc(n);
  return 1;
}, z.number().int().min(1));

const SemanticLayerSchema = z.object({
  id: z.preprocess((v) => (v ? String(v) : ''), z.string()),
  order: z.preprocess((v) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.trunc(n) : 0;
  }, z.number().int()),
  title: z.preprocess((v) => (v ? String(v) : 'Camada sem título'), z.string()),
  description: z.preprocess((v) => (v ? String(v) : ''), z.string()),
  dependsOn: StringArraySchema.default([]),
  files: StringArraySchema.default([]),
  criticalCount: z.preprocess((v) => (Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : 0), z.number().int()).default(0),
  totalFindings: z.preprocess((v) => (Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : 0), z.number().int()).default(0),
});

const ContextUnitSchema = z.object({
  id: z.preprocess((v) => (v ? String(v) : ''), z.string()),
  filePath: z.preprocess((v) => (v ? String(v) : ''), z.string()),
  title: z.preprocess((v) => (v ? String(v) : 'Bloco de contexto'), z.string()),
  summary: z.preprocess((v) => (v ? String(v) : ''), z.string()),
  lineRange: z.preprocess((v) => (v ? String(v) : '1-1'), z.string()),
  startLine: PositiveIntSchema.default(1),
  complexity: ComplexitySchema.default('medium'),
});

const CodeFindingSchema = z.object({
  nativeFindingId: OptionalStringSchema,
  id: z.preprocess((v) => (v ? String(v) : ''), z.string()),
  filePath: z.preprocess((v) => (v ? String(v) : ''), z.string()),
  lineNumber: PositiveIntSchema.default(1),
  lineSide: LineSideSchema.default('new'),
  severity: SeveritySchema.default('medium'),
  category: CategorySchema.default('bug'),
  source: AiSourceSchema,
  confidence: ConfidenceSchema.default('medium'),
  toolName: OptionalStringSchema,
  ruleId: OptionalStringSchema,
  title: z.preprocess((v) => (v ? String(v) : 'Achado de revisão'), z.string()),
  explanation: z.preprocess((v) => (v ? String(v) : ''), z.string()),
  suggestion: z.preprocess((v) => (v ? String(v) : ''), z.string()),
  suggestedCode: OptionalStringSchema,
  exploitPathNodeIds: OptionalStringArraySchema,
});

const BlastNodeSchema: z.ZodType<BlastNode> = z.object({
  id: z.string(),
  label: z.string(),
  sublabel: z.string().default(''),
  zone: z.enum(['entry', 'core', 'data', 'ai', 'client']).catch('core'),
  status: z.enum(['modified', 'indirect_impact', 'unchanged']).catch('modified'),
  files: StringArraySchema.default([]),
  findingIds: StringArraySchema.default([]),
  defaultVisible: z.boolean().optional(),
});

const BlastEdgeSchema: z.ZodType<BlastEdge> = z.object({
  id: z.string(),
  from: z.string(),
  to: z.string(),
  label: z.string().default(''),
});

export const CliStructuredOutputSchema = z.object({
  plainLanguageSummary: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() ? v.trim() : 'Análise concluída pelo CLI local.'),
    z.string()
  ),
  layers: z.preprocess((v) => (Array.isArray(v) ? v : []), z.array(SemanticLayerSchema)),
  contextUnits: z.preprocess((v) => (Array.isArray(v) ? v : []), z.array(ContextUnitSchema)),
  findings: z.preprocess((v) => (Array.isArray(v) ? v : []), z.array(CodeFindingSchema)),
  blastRadius: z
    .object({
      nodes: z.array(BlastNodeSchema).default([]),
      edges: z.array(BlastEdgeSchema).default([]),
    })
    .optional(),
});

/**
 * Escaneia blocos `{ ... }` balanceados respeitando strings JSON e caracteres escapados.
 */
function scanBalancedJsonObjects(text: string): string[] {
  const results: string[] = [];
  let inString = false;
  let escapeNext = false;
  let depth = 0;
  let startIdx = -1;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inString) {
      if (escapeNext) {
        escapeNext = false;
      } else if (ch === '\\') {
        escapeNext = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === '{') {
      if (depth === 0) {
        startIdx = i;
      }
      depth++;
    } else if (ch === '}') {
      if (depth > 0) {
        depth--;
        if (depth === 0 && startIdx !== -1) {
          results.push(text.slice(startIdx, i + 1));
          startIdx = -1;
        }
      }
    }
  }

  // Preferimos os últimos objetos encontrados (modelos tendem a colocar a resposta final por último)
  return results.reverse();
}

export function extractJsonCandidates(rawText: string): string[] {
  const clean = stripAnsi(rawText).trim();
  if (!clean) return [];

  const candidates: string[] = [];
  const seen = new Set<string>();

  const pushUnique = (candidate: string) => {
    const trimmed = candidate.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    candidates.push(trimmed);
  };

  // 1. JSON direto
  if (clean.startsWith('{') && clean.endsWith('}')) {
    pushUnique(clean);
  }

  // 2. Blocos cercados ```json ... ``` ou ``` ... ``` (do último ao primeiro)
  const fencedRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  const fencedBlocks: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = fencedRegex.exec(clean)) !== null) {
    if (match[1]?.trim()) {
      fencedBlocks.push(match[1].trim());
    }
  }
  for (let i = fencedBlocks.length - 1; i >= 0; i--) {
    pushUnique(fencedBlocks[i]);
  }

  // 3. Scanner balanceado de { ... }
  for (const obj of scanBalancedJsonObjects(clean)) {
    pushUnique(obj);
  }

  return candidates;
}

function hasExpectedAnalysisShape(obj: unknown): obj is Record<string, unknown> {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  const record = obj as Record<string, unknown>;
  return (
    'plainLanguageSummary' in record ||
    'layers' in record ||
    'contextUnits' in record ||
    'findings' in record
  );
}

export function parseAndValidateAnalysisOutput(
  rawOutput: string,
  modifiedFiles: string[]
): CliStructuredOutput {
  const clean = stripAnsi(rawOutput).trim();
  const candidates = extractJsonCandidates(clean);

  for (const candidate of candidates) {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(candidate);
    } catch {
      continue;
    }

    if (!hasExpectedAnalysisShape(parsedJson)) {
      continue;
    }

    const validated = CliStructuredOutputSchema.safeParse(parsedJson);
    if (!validated.success) {
      continue;
    }

    const data = validated.data;

    const findings: CodeFinding[] = data.findings.map((f, idx) => ({
      ...f,
      source: 'ai',
      id: f.id || `F${idx + 1}`,
    }));

    const contextUnits: ContextUnit[] = data.contextUnits.map((u, idx) => ({
      ...u,
      id: u.id || `ctx-${idx + 1}`,
    }));

    let layers: SemanticLayer[] = data.layers.map((layer, idx) => {
      const layerFindings = findings.filter((f) => layer.files.includes(f.filePath));
      return {
        ...layer,
        id: layer.id || `layer-${idx + 1}`,
        order: layer.order > 0 ? layer.order : idx + 1,
        criticalCount: layerFindings.filter((f) => f.severity === 'critical').length,
        totalFindings: layerFindings.length,
      };
    });

    if (layers.length === 0 && modifiedFiles.length > 0) {
      const uniqueFiles = Array.from(new Set(modifiedFiles));
      const matchedFindings = findings.filter((f) => uniqueFiles.includes(f.filePath));
      layers = [
        {
          id: 'layer-general',
          order: 1,
          title: 'Mudanças Gerais',
          description: 'Arquivos alterados agrupados automaticamente.',
          dependsOn: [],
          files: uniqueFiles,
          criticalCount: matchedFindings.filter((f) => f.severity === 'critical').length,
          totalFindings: matchedFindings.length,
        },
      ];
    }

    return {
      plainLanguageSummary: data.plainLanguageSummary,
      layers,
      contextUnits,
      findings,
      blastRadius: data.blastRadius,
    };
  }

  const snippet = clean.length > 300 ? `${clean.slice(0, 300)}...` : clean || '(saída vazia)';
  throw new CliError(
    'CLI_INVALID_JSON',
    502,
    'O CLI local retornou uma resposta que não contém um JSON válido no formato de análise esperado.',
    {
      details: snippet,
      hint: 'Verifique se o CLI selecionado está configurado para responder em texto puro ou tente novamente.',
    }
  );
}

const Phase3FindingUpdateSchema = z.object({
  findingId: z.preprocess((v) => (v ? String(v).trim() : ''), z.string().min(1)),
  exploitPathNodeIds: StringArraySchema.default([]),
});

const Phase3CrossLayerFindingSchema = z.object({
  filePath: z.preprocess((v) => (v ? String(v).trim() : ''), z.string().min(1)),
  lineNumber: PositiveIntSchema.default(1),
  lineSide: LineSideSchema.default('new'),
  severity: SeveritySchema.default('medium'),
  category: CategorySchema.default('bug'),
  source: AiSourceSchema,
  confidence: ConfidenceSchema.default('medium'),
  toolName: OptionalStringSchema,
  ruleId: OptionalStringSchema,
  title: z.preprocess((v) => (v ? String(v).trim() : 'Achado cross-layer'), z.string()),
  explanation: z.preprocess((v) => (v ? String(v).trim() : ''), z.string()),
  suggestion: z.preprocess((v) => (v ? String(v).trim() : ''), z.string()),
  suggestedCode: OptionalStringSchema,
  exploitPathNodeIds: OptionalStringArraySchema,
});

const RequirementStatusSchema = z.preprocess(
  (v) => normalizeRequirementStatus(v),
  z.enum(['met', 'partial', 'missing', 'unverifiable'])
);

const OverallAlignmentSchema = z.preprocess(
  (v) => normalizeAlignment(v),
  z.enum(['aligned', 'partial', 'misaligned', 'unknown'])
);

export const RequirementCheckSchema = z.object({
  requirement: z.preprocess((v) => (v ? String(v).trim() : ''), z.string()),
  status: RequirementStatusSchema.default('unverifiable'),
  evidence: z.preprocess((v) => (v ? String(v).trim() : ''), z.string()),
  relatedFiles: StringArraySchema.default([]),
});

const OutOfScopeChangeSchema = z.object({
  filePath: z.preprocess((v) => (v ? String(v).trim() : ''), z.string()),
  reason: z.preprocess((v) => (v ? String(v).trim() : ''), z.string()),
});

export const IntentAssessmentSchema = z.object({
  inferredFromCommits: z.preprocess((v) => normalizeBoolean(v), z.boolean()).default(false),
  overallAlignment: OverallAlignmentSchema.default('unknown'),
  summary: z.preprocess((v) => (typeof v === 'string' ? v.trim() : ''), z.string()),
  requirements: z.preprocess(
    (v) => (Array.isArray(v) ? v : []),
    z.array(RequirementCheckSchema)
  ),
  outOfScopeChanges: z.preprocess(
    (v) => (Array.isArray(v) ? v : []),
    z.array(OutOfScopeChangeSchema)
  ),
});

const Phase3SynthesisOutputSchema = z.object({
  findingPathUpdates: z.preprocess(
    (v) => (Array.isArray(v) ? v : []),
    z.array(Phase3FindingUpdateSchema)
  ),
  crossLayerFindings: z.preprocess(
    (v) => (Array.isArray(v) ? v : []),
    z.array(Phase3CrossLayerFindingSchema)
  ),
  intentAssessment: z.preprocess(
    (v) => (v === null || v === undefined ? undefined : v),
    IntentAssessmentSchema.optional()
  ),
});

export function parseAndValidatePhase3Output(rawOutput: string): Phase3SynthesisOutput {
  const clean = stripAnsi(rawOutput).trim();
  const candidates = extractJsonCandidates(clean);

  for (const candidate of candidates) {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(candidate);
    } catch {
      continue;
    }

    if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
      continue;
    }
    const record = parsedJson as Record<string, unknown>;
    if (
      !('findingPathUpdates' in record) &&
      !('crossLayerFindings' in record) &&
      !('intentAssessment' in record)
    ) {
      continue;
    }

    const validated = Phase3SynthesisOutputSchema.safeParse(parsedJson);
    if (!validated.success) {
      continue;
    }

    return validated.data;
  }

  const snippet = clean.length > 300 ? `${clean.slice(0, 300)}...` : clean || '(saída vazia)';
  throw new CliError(
    'CLI_INVALID_JSON',
    502,
    'O CLI local retornou uma resposta inválida na Fase 3 (Síntese Cross-Layer).',
    {
      details: snippet,
      hint: 'Verifique se o CLI selecionado respondeu com JSON contendo findingPathUpdates e crossLayerFindings.',
    }
  );
}
