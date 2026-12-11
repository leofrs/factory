import fs from 'fs';
import express, { Request, Response } from 'express';
import cors from 'cors';
import { z } from 'zod';
import {
  AnalyzeRequest,
  AnalyzeStreamEvent,
  ApiErrorResponse,
  CliProvider,
  CliTestRequest,
  CodeFinding,
  CommitMetadata,
  FileDiff,
  QualityCheckResult,
  RepoRulesMetadata,
  ReviewAnalysis,
  ReviewEngine,
  TestAuditReport,
} from './types/review.js';
import { getBranchCommits, getGitBranches, getGitDiff } from './services/gitService.js';
import { loadRepoRules, type LoadedRepoRules } from './services/repoRulesService.js';
import { listDirectories } from './services/fsService.js';
import { buildStaticBlastRadius, type StaticBlast } from './services/blastRadius.js';
import {
  CliError,
  type CliStructuredOutput,
  detectInstalledClis,
  extractAstManifestAndUnits,
  normalizeObjective,
  reconcileLayers,
  runLocalCli,
  testCliConnection,
} from './services/cliHarness.js';
import {
  computeDiffHash,
  getCachedAnalysis,
  getChatContextCache,
  saveCachedAnalysis,
  saveChatContextCache,
} from './services/cacheService.js';
import { assertReviewContext, canReuseReviewContext, collectReviewEvidence, createReviewSnapshot, ReviewContextError, withReviewSnapshot } from './services/reviewContextService.js';
import { generateRemediationPlan } from './services/remediationPromptService.js';
import { buildContextualChatPrompt } from './services/chatContextService.js';
import { ApplyFixError, applyFixSafely } from './services/applyFixService.js';
import {
  GitHubExportError,
  detectGitHubPrStatus,
  publishGitHubPrReview,
} from './services/githubExportService.js';
import { computeReviewVerdict } from './services/verdictService.js';
import {
  computeChecksFingerprint,
  mergeToolAndAiFindings,
  normalizeChecksConfig,
  runLocalQualityChecks,
} from './services/checksService.js';
import { runTestAudit } from './services/testAuditService.js';
import { generateFindingReports } from './services/findingReportService.js';
import { analyzeWithReviewEngine, validateReviewEngine } from './services/claudeCodeReviewService.js';
import {
  SessionValidationError,
  getReviewSession,
  isValidAnalysisId,
  patchReviewSession,
} from './services/sessionService.js';

const app = express();
const PORT = process.env.PORT ? Number(process.env.PORT) : 3001;

const VALID_PROVIDERS: ReadonlySet<string> = new Set(['claude', 'codex', 'antigravity', 'custom']);

function isValidProvider(value: unknown): value is CliProvider {
  return typeof value === 'string' && VALID_PROVIDERS.has(value);
}

function createResponseAbortController(res: Response, req?: Request): AbortController {
  const controller = new AbortController();
  const abortIfOpen = () => {
    if (!res.writableEnded && !controller.signal.aborted) {
      controller.abort();
    }
  };
  if (req) {
    req.on('close', () => {
      if (!req.complete) {
        abortIfOpen();
      }
    });
  }
  res.on('close', abortIfOpen);
  return controller;
}

function toRepoRulesMetadata(repoRules: LoadedRepoRules): RepoRulesMetadata | undefined {
  if (repoRules.loadedRuleFiles.length === 0) return undefined;
  return {
    loadedRuleFiles: repoRules.loadedRuleFiles,
    rulesHash: repoRules.rulesHash,
    baseRevision: repoRules.baseRevision,
    truncated: repoRules.truncated,
    ...(repoRules.config ? { config: repoRules.config } : {}),
    hasCustomChecks: repoRules.hasCustomChecks,
  };
}

async function buildFinalReviewAnalysis(params: {
  repoPath: string;
  customCliCommand?: string;
  signal?: AbortSignal;
  diffHash: string;
  provider: CliProvider;
  reviewEngine?: ReviewEngine;
  isWorkingTree: boolean;
  repoName: string;
  branchSummary: string;
  files: FileDiff[];
  commits: CommitMetadata[];
  staticBlast: StaticBlast;
  cliResult: CliStructuredOutput;
  checks: QualityCheckResult[];
  repoRules?: RepoRulesMetadata;
  testAudit?: TestAuditReport;
  testAuditFindings?: CodeFinding[];
}): Promise<ReviewAnalysis> {
  const {
    diffHash,
    provider,
    isWorkingTree,
    repoName,
    branchSummary,
    files,
    commits,
    staticBlast,
    cliResult,
    checks,
    repoRules,
    testAudit,
    testAuditFindings,
  } = params;

  const toolFindings = [
    ...checks.flatMap((check) => check.findings),
    ...(testAuditFindings ?? []),
  ];
  let mergedFindings = mergeToolAndAiFindings(toolFindings, cliResult.findings);
  let findingReportsReady = false;
  try {
    mergedFindings = await generateFindingReports({ findings: mergedFindings, provider, repoPath: params.repoPath,
      customCliCommand: params.customCliCommand, signal: params.signal });
    findingReportsReady = true;
  } catch (error) {
    if (params.signal?.aborted || !(error instanceof CliError) || error.code === 'CLI_ABORTED' || !cliResult.reviewArtifacts) throw error;
    cliResult.reviewIncomplete = true;
    cliResult.reviewWarnings = [...(cliResult.reviewWarnings ?? []), `A preparação dos relatos ficou pendente: ${error.message} O relatório original foi preservado.`];
  }
  const reconciledLayers = reconcileLayers(cliResult.layers, files, mergedFindings);

  const nodes = (
    cliResult.blastRadius?.nodes?.length ? cliResult.blastRadius.nodes : staticBlast.nodes
  ).map((node) => {
    const matchedFindings = mergedFindings
      .filter(
        (f) =>
          node.files.includes(f.filePath) ||
          (f.exploitPathNodeIds && f.exploitPathNodeIds.includes(node.id))
      )
      .map((f) => f.id);
    return {
      ...node,
      findingIds: Array.from(new Set(matchedFindings)),
    };
  });

  const edges = cliResult.blastRadius?.edges?.length
    ? cliResult.blastRadius.edges
    : staticBlast.edges;

  const totalAdditions = files.reduce((acc, f) => acc + f.additions, 0);
  const totalDeletions = files.reduce((acc, f) => acc + f.deletions, 0);
  const verdict = computeReviewVerdict({
    reviewIncomplete: cliResult.reviewIncomplete,
    findings: mergedFindings,
    checks,
    intentAssessment: cliResult.intentAssessment,
    ...(testAudit ? { testAudit } : {}),
  });

  return {
    id: diffHash,
    generatedAt: new Date().toISOString(),
    providerUsed: provider,
    reviewEngine: params.reviewEngine ?? 'platform',
    ...(cliResult.reviewArtifacts ? { reviewArtifacts: cliResult.reviewArtifacts } : {}),
    ...(cliResult.reviewIncomplete ? { reviewIncomplete: true, reviewWarnings: cliResult.reviewWarnings } : {}),
    fromCache: false,
    isWorkingTree,
    repoName,
    branchSummary,
    plainLanguageSummary: cliResult.plainLanguageSummary,
    ...(cliResult.intentAssessment ? { intentAssessment: cliResult.intentAssessment } : {}),
    ...(testAudit ? { testAudit } : {}),
    ...(repoRules ? { repoRules } : {}),
    verdict,
    commits,
    checks,
    stats: {
      filesChanged: files.filter(file => !file.isReviewReference).length,
      additions: totalAdditions,
      deletions: totalDeletions,
      criticalFindings: mergedFindings.filter((f) => f.severity === 'critical').length,
      totalFindings: mergedFindings.length,
      indirectlyImpactedComponents: staticBlast.indirectlyImpacted.length,
    },
    layers: reconciledLayers,
    files,
    contextUnits: cliResult.contextUnits,
    findings: mergedFindings,
    findingReportsReady,
    blastRadius: {
      nodes,
      edges,
    },
  };
}

function sendErrorResponse(res: Response, err: unknown, fallbackMessage: string): Response | void {
  if (res.headersSent || res.writableEnded) return;

  if (err instanceof CliError) {
    const payload: ApiErrorResponse = {
      error: err.message,
      code: err.code,
      ...(err.details ? { details: err.details } : {}),
      ...(err.hint ? { hint: err.hint } : {}),
    };
    return res.status(err.httpStatus).json(payload);
  }

  if (err instanceof ReviewContextError) return res.status(err.httpStatus).json({ error: err.message });

  if (err instanceof SessionValidationError) {
    return res.status(err.httpStatus).json({ error: err.message } satisfies ApiErrorResponse);
  }

  if (err instanceof ApplyFixError) {
    return res.status(err.httpStatus).json({ error: err.message } satisfies ApiErrorResponse);
  }

  if (err instanceof GitHubExportError) {
    return res.status(err.httpStatus).json({ error: err.message } satisfies ApiErrorResponse);
  }

  const message = err instanceof Error ? err.message : fallbackMessage;
  return res.status(500).json({ error: message } satisfies ApiErrorResponse);
}

app.use(cors());
app.use(express.json({ limit: '10mb' }));

app.get('/api/health', async (req, res) => {
  const refresh = req.query.refresh === 'true' || req.query.refresh === '1';
  const clis = await detectInstalledClis(refresh);
  res.json({
    status: 'ok',
    clis,
  });
});

app.post('/api/cli/test', async (req, res) => {
  const body = req.body as CliTestRequest;

  if (!isValidProvider(body?.cliProvider)) {
    return res.status(400).json({
      error: 'Provedor de CLI inválido. Use claude, codex, antigravity ou custom.',
    } satisfies ApiErrorResponse);
  }

  const controller = createResponseAbortController(res);

  try {
    const result = await testCliConnection({
      provider: body.cliProvider,
      customCliCommand: body.customCliCommand,
      repoPath: body.repoPath,
      signal: controller.signal,
    });

    if (res.headersSent || res.writableEnded) return;
    return res.json(result);
  } catch (err) {
    return sendErrorResponse(res, err, 'Erro ao testar a conexão com o CLI local.');
  }
});

app.get('/api/fs/list', (req, res) => {
  try {
    const dir = typeof req.query.dir === 'string' ? req.query.dir : undefined;
    const showHidden = req.query.showHidden === 'true';
    const result = listDirectories(dir, showHidden);
    return res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Erro ao listar diretórios.';
    return res.status(400).json({ error: message });
  }
});

app.get('/api/git/branches', async (req, res) => {
  try {
    const repoPath = typeof req.query.repoPath === 'string' ? req.query.repoPath.trim() : '';
    if (!repoPath) {
      return res.status(400).json({ error: 'Informe o caminho do repositório.' });
    }
    const result = await getGitBranches(repoPath);
    return res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Erro ao listar branches do repositório.';
    return res.status(400).json({ error: message });
  }
});

app.post('/api/analyze', async (req, res) => {
  const body = req.body as AnalyzeRequest;
  const controller = createResponseAbortController(res);

  try {
    if (!body?.repoPath?.trim()) {
      return res.status(400).json({ error: 'Informe o caminho local do repositório Git.' });
    }

    if (!isValidProvider(body.cliProvider)) {
      return res.status(400).json({
        error: 'Provedor de CLI inválido. Use claude, codex, antigravity ou custom.',
      } satisfies ApiErrorResponse);
    }

    validateReviewEngine(body.reviewEngine, body.cliProvider);
    const objective = normalizeObjective(body.objective);
    const checksConfig = normalizeChecksConfig(body.checksConfig);
    const checksFingerprint = computeChecksFingerprint(checksConfig);
    const baseBranch = body.baseBranch || 'main';
    const targetBranch = body.targetBranch || 'HEAD';

    const { rawDiff, files, branchSummary, repoName, sources, oldSources, omittedSources, oldRevision, newRevision } =
      await getGitDiff(body.repoPath, baseBranch, targetBranch, controller.signal);
    const isWorkingTree = newRevision === null || targetBranch === 'HEAD';

    const repoRules = await loadRepoRules(body.repoPath, oldRevision, controller.signal);
    const repoRulesMetadata = toRepoRulesMetadata(repoRules);
    const snapshot = createReviewSnapshot({ oldRevision, newRevision, sources, oldSources, omittedPaths: omittedSources, rulesText: repoRules.rulesText });

    const commits = await getBranchCommits(body.repoPath, baseBranch, targetBranch, 30, {
      oldRevision,
      newRevision,
      signal: controller.signal,
    });

    const diffHash = computeDiffHash(
      body.repoPath,
      rawDiff,
      body.cliProvider,
      body.customCliCommand,
      {
        objective,
        commitHashes: commits.map((c) => c.hash),
        baseRulesHash: repoRules.rulesHash,
        checksFingerprint,
        contextFingerprint: snapshot.id,
        reviewEngine: body.reviewEngine,
      }
    );
    if (!body.bypassCache) {
      const cached = getCachedAnalysis(diffHash);
      if (cached && !cached.reviewIncomplete && canReuseReviewContext(getChatContextCache(diffHash), snapshot, body.repoPath)) {
        return res.json(cached);
      }
    }

    const staticBlast = await buildStaticBlastRadius(
      body.repoPath,
      files.map((f) => f.filePath),
      sources
    );

    const testAuditResult = runTestAudit({
      files,
      repoFiles: Object.keys(sources),
      extraIgnorePaths: repoRules.config?.ignorePaths,
    });

    const [cliResult, checks] = await Promise.all([
      analyzeWithReviewEngine({
        reviewEngine: body.reviewEngine,
        snapshot,
        provider: body.cliProvider,
        customCliCommand: body.customCliCommand,
        repoPath: body.repoPath,
        rawDiff,
        files,
        staticBlast,
        objective,
        commits,
        isWorkingTreeFallback: newRevision === null,
        repoRules,
        testAudit: testAuditResult.report,
        sources,
        oldSources,
        signal: controller.signal,
      }),
      runLocalQualityChecks({
        repoPath: body.repoPath,
        targetBranch,
        newRevision,
        files,
        staticBlast,
        checksConfig,
        sources,
        oldSources,
        signal: controller.signal,
      }),
    ]);

    if (res.headersSent || res.writableEnded) return;

    const analysis = await buildFinalReviewAnalysis({
      repoPath: body.repoPath,
      customCliCommand: body.customCliCommand,
      signal: controller.signal,
      diffHash,
      provider: body.cliProvider,
      reviewEngine: body.reviewEngine,
      isWorkingTree,
      repoName,
      branchSummary,
      files,
      commits,
      staticBlast,
      cliResult,
      checks,
      repoRules: repoRulesMetadata,
      testAudit: testAuditResult.report,
      testAuditFindings: testAuditResult.findings,
    });

    saveCachedAnalysis(diffHash, analysis);
    saveChatContextCache(diffHash, {
      repoPath: fs.realpathSync(body.repoPath),
      isWorkingTree,
      snapshot,
      callerContextByFile: cliResult.callerContextByFile ?? {},
    });
    return res.json(analysis);
  } catch (err) {
    return sendErrorResponse(res, err, 'Erro inesperado ao analisar o repositório.');
  }
});

app.post('/api/analyze/stream', async (req, res) => {
  const body = req.body as AnalyzeRequest;

  if (!body?.repoPath?.trim()) {
    return res.status(400).json({ error: 'Informe o caminho local do repositório Git.' });
  }

  if (!isValidProvider(body.cliProvider)) {
    return res.status(400).json({
      error: 'Provedor de CLI inválido. Use claude, codex, antigravity ou custom.',
    } satisfies ApiErrorResponse);
  }

  try { validateReviewEngine(body.reviewEngine, body.cliProvider); }
  catch (err) { return sendErrorResponse(res, err, 'Motor de revisão inválido.'); }

  // Configura headers SSE imediatamente após validação inicial
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const controller = createResponseAbortController(res, req);

  const sendEvent = (event: AnalyzeStreamEvent) => {
    if (res.writableEnded || res.destroyed || controller.signal.aborted) return;
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };

  // Mantém a conexão SSE viva durante execuções longas de CLI
  const heartbeat = setInterval(() => {
    if (res.writableEnded || res.destroyed || controller.signal.aborted) return;
    res.write(': ping\n\n');
  }, 15_000);
  heartbeat.unref();

  try {
    sendEvent({
      type: 'stage',
      step: 'git',
      message: 'Extraindo diff e snapshots do repositório Git...',
      progress: 10,
    });

    const objective = normalizeObjective(body.objective);
    const checksConfig = normalizeChecksConfig(body.checksConfig);
    const checksFingerprint = computeChecksFingerprint(checksConfig);
    const baseBranch = body.baseBranch || 'main';
    const targetBranch = body.targetBranch || 'HEAD';

    const { rawDiff, files, branchSummary, repoName, sources, oldSources, omittedSources, oldRevision, newRevision } =
      await getGitDiff(body.repoPath, baseBranch, targetBranch, controller.signal);
    const isWorkingTree = newRevision === null || targetBranch === 'HEAD';

    controller.signal.throwIfAborted();

    const repoRules = await loadRepoRules(body.repoPath, oldRevision, controller.signal);
    const repoRulesMetadata = toRepoRulesMetadata(repoRules);
    const snapshot = createReviewSnapshot({ oldRevision, newRevision, sources, oldSources, omittedPaths: omittedSources, rulesText: repoRules.rulesText });

    controller.signal.throwIfAborted();

    const commits = await getBranchCommits(body.repoPath, baseBranch, targetBranch, 30, {
      oldRevision,
      newRevision,
      signal: controller.signal,
    });

    controller.signal.throwIfAborted();

    const diffHash = computeDiffHash(
      body.repoPath,
      rawDiff,
      body.cliProvider,
      body.customCliCommand,
      {
        objective,
        commitHashes: commits.map((c) => c.hash),
        baseRulesHash: repoRules.rulesHash,
        checksFingerprint,
        contextFingerprint: snapshot.id,
        reviewEngine: body.reviewEngine,
      }
    );

    if (!body.bypassCache) {
      const cached = getCachedAnalysis(diffHash);
      if (cached && !cached.reviewIncomplete && canReuseReviewContext(getChatContextCache(diffHash), snapshot, body.repoPath)) {
        sendEvent({
          type: 'stage',
          step: 'done',
          message: 'Análise carregada instantaneamente do cache local.',
          progress: 100,
        });
        sendEvent({
          type: 'complete',
          data: cached,
        });
        if (!res.writableEnded) res.end();
        return;
      }
    }

    sendEvent({
      type: 'stage',
      step: 'ast',
      message: 'Extraindo símbolos e unidades de contexto via AST (Tree-sitter)...',
      progress: 22,
    });

    const precomputedAst = await extractAstManifestAndUnits(
      body.repoPath,
      files,
      sources,
      oldSources,
      repoRules.config?.ignorePaths
    );

    controller.signal.throwIfAborted();

    sendEvent({
      type: 'stage',
      step: 'blast_radius',
      message: 'Mapeando Blast Radius (imports, aliases tsconfig e contratos HTTP)...',
      progress: 35,
    });

    const staticBlast = await buildStaticBlastRadius(
      body.repoPath,
      files.map((f) => f.filePath),
      sources
    );

    controller.signal.throwIfAborted();

    const testAuditResult = runTestAudit({
      files,
      repoFiles: Object.keys(sources),
      extraIgnorePaths: repoRules.config?.ignorePaths,
    });

    const totalAdditions = files.reduce((acc, f) => acc + f.additions, 0);
    const totalDeletions = files.reduce((acc, f) => acc + f.deletions, 0);

    const [cliResult, checks] = await Promise.all([
      analyzeWithReviewEngine({
        reviewEngine: body.reviewEngine,
        snapshot,
        provider: body.cliProvider,
        customCliCommand: body.customCliCommand,
        repoPath: body.repoPath,
        rawDiff,
        files,
        staticBlast,
        objective,
        commits,
        isWorkingTreeFallback: newRevision === null,
        repoRules,
        testAudit: testAuditResult.report,
        sources,
        oldSources,
        precomputedAst,
        signal: controller.signal,
        callbacks: {
          onStage: (stage) => {
            sendEvent({
              type: 'stage',
              step: stage.step,
              message: stage.message,
              progress: stage.progress,
              ...(stage.currentBatch !== undefined ? { currentBatch: stage.currentBatch } : {}),
              ...(stage.totalBatches !== undefined ? { totalBatches: stage.totalBatches } : {}),
            });
          },
          onPartialLayers: (partial) => {
            sendEvent({
              type: 'partial_layers',
              data: {
                id: diffHash,
                generatedAt: new Date().toISOString(),
                providerUsed: body.cliProvider,
                reviewEngine: body.reviewEngine ?? 'platform',
                fromCache: false,
                isWorkingTree,
                repoName,
                branchSummary,
                plainLanguageSummary: partial.plainLanguageSummary,
                commits,
                ...(repoRulesMetadata ? { repoRules: repoRulesMetadata } : {}),
                layers: partial.layers,
                files,
                blastRadius: {
                  nodes: staticBlast.nodes,
                  edges: staticBlast.edges,
                },
                stats: {
                  filesChanged: files.length,
                  additions: totalAdditions,
                  deletions: totalDeletions,
                  criticalFindings: 0,
                  totalFindings: 0,
                  indirectlyImpactedComponents: staticBlast.indirectlyImpacted.length,
                },
              },
            });
          },
          onBatchComplete: (batchResult) => {
            sendEvent({
              type: 'batch_findings',
              findings: batchResult.findings,
              contextUnits: batchResult.contextUnits,
              batchIndex: batchResult.batchIndex,
              totalBatches: batchResult.totalBatches,
            });
          },
        },
      }),
      runLocalQualityChecks({
        repoPath: body.repoPath,
        targetBranch,
        newRevision,
        files,
        staticBlast,
        checksConfig,
        sources,
        oldSources,
        signal: controller.signal,
        onUpdate: (updatedChecks) => {
          sendEvent({
            type: 'checks_update',
            checks: updatedChecks,
          });
        },
      }),
    ]);

    if (controller.signal.aborted || res.writableEnded) return;

    sendEvent({ type: 'stage', step: 'finding_reports', message: 'Preparando relatos em linguagem leiga e validando o limite de 1110 caracteres.', progress: 97 });
    const analysis = await buildFinalReviewAnalysis({
      repoPath: body.repoPath,
      customCliCommand: body.customCliCommand,
      signal: controller.signal,
      diffHash,
      provider: body.cliProvider,
      reviewEngine: body.reviewEngine,
      isWorkingTree,
      repoName,
      branchSummary,
      files,
      commits,
      staticBlast,
      cliResult,
      checks,
      repoRules: repoRulesMetadata,
      testAudit: testAuditResult.report,
      testAuditFindings: testAuditResult.findings,
    });

    saveCachedAnalysis(diffHash, analysis);
    saveChatContextCache(diffHash, {
      repoPath: fs.realpathSync(body.repoPath),
      isWorkingTree,
      snapshot,
      callerContextByFile: cliResult.callerContextByFile ?? {},
    });

    sendEvent({
      type: 'stage',
      step: 'done',
      message: body.reviewEngine === 'claude-code' ? 'Revisão do Claude Code concluída e disponível na plataforma.' : 'Análise completa e síntese cross-layer finalizadas.',
      progress: 100,
    });
    sendEvent({
      type: 'complete',
      data: analysis,
    });
  } catch (err) {
    const isAbort =
      controller.signal.aborted ||
      (err instanceof CliError && err.code === 'CLI_ABORTED') ||
      (err instanceof Error && err.name === 'AbortError');
    if (!isAbort && !res.writableEnded) {
      let message = 'Erro inesperado ao analisar o repositório.';
      if (err instanceof CliError) {
        message = [err.message, err.hint ? `Dica: ${err.hint}` : ''].filter(Boolean).join(' ');
      } else if (err instanceof Error) {
        message = err.message;
      }
      sendEvent({ type: 'error', message });
    }
  } finally {
    clearInterval(heartbeat);
    if (!res.writableEnded) {
      res.end();
    }
  }
});

const ChatBodySchema = z.object({
  question: z.string().trim().min(1).max(12000),
  repoPath: z.string().trim().min(1),
  cliProvider: z.enum(['claude', 'codex', 'antigravity', 'custom']),
  customCliCommand: z.string().optional(),
  analysisId: z.string().optional(),
  activeFilePath: z.string().optional(),
  activeFinding: z.object({ id: z.string().min(1) }).passthrough().nullable().optional(),
  history: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string() })).max(30).optional(),
});

app.post('/api/chat', async (req, res) => {
  const controller = createResponseAbortController(res);

  try {
    const parsed = ChatBodySchema.safeParse(req.body);
    if (!parsed.success) throw new ReviewContextError('Dados inválidos para a consulta. Informe uma pergunta, um repositório e um provedor válidos.', 400);
    const body = parsed.data;
    if (!body?.question?.trim()) {
      return res.status(400).json({ error: 'A pergunta não pode estar vazia.' });
    }

    if (!body?.repoPath?.trim()) {
      return res.status(400).json({ error: 'Caminho do repositório necessário para usar o chat com CLI local.' });
    }

    if (!isValidProvider(body.cliProvider)) {
      return res.status(400).json({
        error: 'Provedor de CLI inválido. Use claude, codex, antigravity ou custom.',
      } satisfies ApiErrorResponse);
    }

    const validAnalysisId =
      typeof body.analysisId === 'string' && isValidAnalysisId(body.analysisId)
        ? body.analysisId
        : null;
    const analysis = validAnalysisId ? getCachedAnalysis(validAnalysisId) : null;
    const chatCtx = validAnalysisId ? getChatContextCache(validAnalysisId) : null;

    const validated = assertReviewContext(analysis, chatCtx, body.repoPath, body.activeFilePath, body.activeFinding?.id);
    const focused = validated.finding ? [validated.finding] : validated.analysis.findings.filter(f => f.filePath === body.activeFilePath).slice(0, 4);
    const prompt = buildContextualChatPrompt({
      question: body.question,
      activeFilePath: body.activeFilePath,
      activeFinding: validated.finding,
      history: body.history,
      analysis: validated.analysis,
      callerContext: body.activeFilePath ? validated.context.callerContextByFile[body.activeFilePath] : undefined,
      reviewEvidence: collectReviewEvidence(validated.snapshot, focused, body.question, 30_000, body.activeFilePath),
      snapshotMode: validated.snapshot.mode,
      provider: body.cliProvider,
    });
    const answer = await withReviewSnapshot(validated.snapshot, cwd => runLocalCli(
      body.cliProvider, prompt, cwd, body.customCliCommand,
      { mode: 'chat', signal: controller.signal }
    ), controller.signal);

    if (res.headersSent || res.writableEnded) return;
    return res.json({ answer });
  } catch (err) {
    return sendErrorResponse(res, err, 'Erro ao consultar o CLI local.');
  }
});

const RemediationRequestSchema = z.object({
  repoPath: z.string().trim().min(1),
  cliProvider: z.enum(['claude', 'codex', 'antigravity', 'custom']),
  customCliCommand: z.string().optional(),
  triageFingerprint: z.string().max(100000),
});

app.post('/api/reviews/:id/remediation-plan', async (req, res) => {
  const controller = createResponseAbortController(res, req);
  try {
    const id = String(req.params.id);
    if (!isValidAnalysisId(id)) throw new ReviewContextError('Identificador de revisão inválido.', 400);
    const parsed = RemediationRequestSchema.safeParse(req.body);
    if (!parsed.success) throw new ReviewContextError('Dados inválidos para geração do prompt.', 400);
    const { analysis, snapshot } = assertReviewContext(getCachedAnalysis(id), getChatContextCache(id), parsed.data.repoPath);
    const result = await generateRemediationPlan({ analysis, snapshot, session: getReviewSession(id), request: parsed.data,
      signal: controller.signal, checkSession: () => getReviewSession(id) });
    if (!res.headersSent && !res.writableEnded) return res.json(result);
  } catch (err) { return sendErrorResponse(res, err, 'Erro ao gerar o prompt de correção.'); }
});

app.get('/api/reviews/:id/session', (req, res) => {
  try {
    const session = getReviewSession(req.params.id);
    return res.json(session);
  } catch (err) {
    return sendErrorResponse(res, err, 'Erro ao carregar sessão de revisão.');
  }
});

app.patch('/api/reviews/:id/session', (req, res) => {
  try {
    const session = patchReviewSession(req.params.id, req.body);
    return res.json(session);
  } catch (err) {
    return sendErrorResponse(res, err, 'Erro ao atualizar sessão de revisão.');
  }
});

const ApplyFixBodySchema = z.object({
  repoPath: z.string().trim().min(1),
  filePath: z.string(),
  expectedOriginalSnippet: z.string(),
  replacementSnippet: z.string(),
  findingId: z.string().optional(),
});

app.post('/api/reviews/:id/apply-fix', async (req, res) => {
  const controller = createResponseAbortController(res);
  try {
    const { id } = req.params;
    if (!isValidAnalysisId(id)) {
      return res.status(400).json({
        error: 'analysisId inválido. Deve conter exatamente 16 caracteres hexadecimais minúsculos.',
      } satisfies ApiErrorResponse);
    }

    const parsedBody = ApplyFixBodySchema.safeParse(req.body);
    if (!parsedBody.success) {
      const issueSummary = parsedBody.error.issues
        .map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`)
        .join('; ');
      return res.status(400).json({
        error: `Payload inválido para Apply Fix: ${issueSummary}`,
      } satisfies ApiErrorResponse);
    }

    const cached = getCachedAnalysis(id);
    const chatCtx = getChatContextCache(id);
    if (!cached && !chatCtx) {
      return res.status(404).json({
        error: 'Análise não encontrada no cache local.',
      } satisfies ApiErrorResponse);
    }

    const isWorkingTree = Boolean(cached?.isWorkingTree ?? chatCtx?.isWorkingTree);
    const result = await applyFixSafely({
      analysisId: id,
      repoPath: parsedBody.data.repoPath,
      filePath: parsedBody.data.filePath,
      expectedOriginalSnippet: parsedBody.data.expectedOriginalSnippet,
      replacementSnippet: parsedBody.data.replacementSnippet,
      isWorkingTree,
      signal: controller.signal,
    });

    if (res.headersSent || res.writableEnded) return;
    return res.json(result);
  } catch (err) {
    return sendErrorResponse(res, err, 'Erro ao aplicar correção na working tree.');
  }
});

app.get('/api/reviews/:id/export/github/status', async (req, res) => {
  const controller = createResponseAbortController(res);
  try {
    const { id } = req.params;
    if (!isValidAnalysisId(id)) {
      return res.status(400).json({
        error: 'analysisId inválido. Deve conter exatamente 16 caracteres hexadecimais minúsculos.',
      } satisfies ApiErrorResponse);
    }

    const repoPath = typeof req.query.repoPath === 'string' ? req.query.repoPath.trim() : '';
    if (!repoPath) {
      return res.status(400).json({
        error: 'Informe o caminho do repositório (repoPath).',
      } satisfies ApiErrorResponse);
    }

    const status = await detectGitHubPrStatus(repoPath, controller.signal);
    if (res.headersSent || res.writableEnded) return;
    return res.json(status);
  } catch (err) {
    return sendErrorResponse(res, err, 'Erro ao verificar status do GitHub CLI.');
  }
});

const GitHubExportBodySchema = z.object({
  repoPath: z.string().trim().min(1),
  body: z.string().trim().min(1),
  event: z.enum(['COMMENT', 'APPROVE', 'REQUEST_CHANGES']).optional(),
  confirmed: z.literal(true),
});

app.post('/api/reviews/:id/export/github', async (req, res) => {
  const controller = createResponseAbortController(res);
  try {
    const { id } = req.params;
    if (!isValidAnalysisId(id)) {
      return res.status(400).json({
        error: 'analysisId inválido. Deve conter exatamente 16 caracteres hexadecimais minúsculos.',
      } satisfies ApiErrorResponse);
    }

    const parsedBody = GitHubExportBodySchema.safeParse(req.body);
    if (!parsedBody.success) {
      const issueSummary = parsedBody.error.issues
        .map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`)
        .join('; ');
      return res.status(400).json({
        error: `Payload inválido para exportação no GitHub: ${issueSummary}`,
      } satisfies ApiErrorResponse);
    }

    const result = await publishGitHubPrReview({
      repoPath: parsedBody.data.repoPath,
      body: parsedBody.data.body,
      event: parsedBody.data.event,
      confirmed: parsedBody.data.confirmed,
      signal: controller.signal,
    });

    if (res.headersSent || res.writableEnded) return;
    return res.json(result);
  } catch (err) {
    return sendErrorResponse(res, err, 'Erro ao publicar review no GitHub.');
  }
});

app.listen(PORT, () => {
  console.log(`ChangeStack Local Backend rodando em http://localhost:${PORT}`);
});
