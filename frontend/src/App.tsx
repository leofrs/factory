import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ChevronDown, Lightbulb, X } from 'lucide-react';
import {
  AnalyzeStreamEvent,
  ChatHistoryMessage,
  CheckKind,
  ChecksConfig,
  CliAvailability,
  CliProvider,
  CliTestResponse,
  CodeFinding,
  ContextUnit,
  FindingTriageStatus,
  QualityCheckResult,
  RepoBranchesResponse,
  ReviewAnalysis,
  ReviewEngine,
  ReviewObjectiveInput,
  ReviewSessionPatchRequest,
  ReviewSessionState,
} from './types/review';
import {
  ApiError,
  analyzeRepositoryStream,
  applyFindingFix,
  fetchGitBranches,
  fetchHealth,
  fetchReviewSession,
  patchReviewSession,
  sendChatMessage,
  testCliConnection,
} from './services/api';
import { computeEffectiveVerdict } from './utils/reviewSession';
import { TopBar } from './components/TopBar';
import { ReviewPanel } from './components/ReviewPanel';
import { ReviewToolbar, type ReviewPanelId } from './components/ReviewToolbar';
import {
  AnalysisProgressBar,
  type AnalysisProgressState,
} from './components/AnalysisProgressBar';
import { SemanticSidebar } from './components/SemanticSidebar';
import { DiffViewer } from './components/DiffViewer';
import { FileSidebar } from './components/FileSidebar';
import { FileExplanation } from './components/FileExplanation';
import { ContextAndChat } from './components/ContextAndChat';
import { BlastRadiusView } from './components/BlastRadiusView';
import { DirectoryPickerModal } from './components/DirectoryPickerModal';
import { VerdictBanner } from './components/VerdictBanner';
import { QualityGatesPanel } from './components/QualityGatesPanel';
import { RemediationPromptModal } from './components/RemediationPromptModal';
import { ExportReviewModal } from './components/ExportReviewModal';
import { FindingReports } from './components/FindingReports';
import { ReviewArtifactsModal } from './components/ReviewArtifactsModal';
import { useTheme } from './hooks/useTheme';

const STORAGE_PROVIDER_KEY = 'changestack.cliProvider';
const STORAGE_CUSTOM_CMD_KEY = 'changestack.customCliCommand';
const STORAGE_REVIEW_ENGINE_KEY = 'changestack.reviewEngine';
const ANALYSIS_ID_PATTERN = /^[a-f0-9]{16}$/;
const BUILTIN_PROVIDERS: Array<'claude' | 'codex' | 'antigravity'> = [
  'claude',
  'codex',
  'antigravity',
];

interface UiErrorState {
  message: string;
  code?: string;
  hint?: string;
  details?: string;
}

function readStoredProvider(): CliProvider | null {
  try {
    const val = window.localStorage.getItem(STORAGE_PROVIDER_KEY);
    if (val === 'claude' || val === 'codex' || val === 'antigravity' || val === 'custom') {
      return val;
    }
  } catch {
    // ignora storage indisponível
  }
  return null;
}

function readStoredCustomCommand(): string {
  try {
    return window.localStorage.getItem(STORAGE_CUSTOM_CMD_KEY) || '';
  } catch {
    return '';
  }
}

export function App() {
  const { theme, toggleTheme } = useTheme();
  const [activeView, setActiveView] = useState<'review' | 'reports' | 'blast'>('review');
  const [reviewPanel, setReviewPanel] = useState<ReviewPanelId>('details');
  const [filesOpen, setFilesOpen] = useState(() => window.matchMedia('(min-width: 1024px)').matches);
  const [detailsOpen, setDetailsOpen] = useState(() => window.matchMedia('(min-width: 1024px)').matches);
  const [cliProvider, setCliProvider] = useState<CliProvider>(() => readStoredProvider() ?? 'claude');
  const [reviewEngine, setReviewEngine] = useState<ReviewEngine>(() => {
    try { return window.localStorage.getItem(STORAGE_REVIEW_ENGINE_KEY) === 'claude-code' ? 'claude-code' : 'platform'; }
    catch { return 'platform'; }
  });
  const effectiveProvider = reviewEngine === 'claude-code' ? 'claude' : cliProvider;
  const [customCliCommand, setCustomCliCommand] = useState<string>(() => readStoredCustomCommand());
  const [repoPath, setRepoPath] = useState('');
  const [baseBranch, setBaseBranch] = useState('');
  const [targetBranch, setTargetBranch] = useState('HEAD');
  const [objective, setObjective] = useState<ReviewObjectiveInput>({});
  const [staticChecksEnabled, setStaticChecksEnabled] = useState(true);
  const [runLocalTests, setRunLocalTests] = useState(false);
  const [liveChecks, setLiveChecks] = useState<QualityCheckResult[]>([]);
  const [isDirPickerOpen, setIsDirPickerOpen] = useState(false);
  const [isRemediationModalOpen, setIsRemediationModalOpen] = useState(false);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [isArtifactsModalOpen, setIsArtifactsModalOpen] = useState(false);
  const [rerunChecksBanner, setRerunChecksBanner] = useState<{
    filePath: string;
    findingId: string;
  } | null>(null);

  const [branchInfo, setBranchInfo] = useState<RepoBranchesResponse | null>(null);
  const [branchesLoading, setBranchesLoading] = useState(false);
  const [branchesError, setBranchesError] = useState<string | null>(null);

  const [cliAvailability, setCliAvailability] = useState<CliAvailability | null>(null);
  const [healthRefreshing, setHealthRefreshing] = useState(false);
  const [cliTestLoading, setCliTestLoading] = useState(false);
  const [cliTestResult, setCliTestResult] = useState<CliTestResponse | null>(null);

  const [analysis, setAnalysis] = useState<ReviewAnalysis | null>(null);
  const [session, setSession] = useState<ReviewSessionState | null>(null);
  const [loading, setLoading] = useState(false);
  const [streamProgress, setStreamProgress] = useState<AnalysisProgressState | null>(null);
  const [error, setError] = useState<UiErrorState | null>(null);

  const [selectedLayerId, setSelectedLayerId] = useState<string>('');
  const [selectedFilePath, setSelectedFilePath] = useState<string>('');
  const [highlightedLine, setHighlightedLine] = useState<number | null>(null);
  const [activeFindingForChat, setActiveFindingForChat] = useState<CodeFinding | null>(null);
  const [selectedBlastFindingId, setSelectedBlastFindingId] = useState<string | null>(null);

  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 1024px)');
    const handleResize = () => {
      if (!desktop.matches) {
        setFilesOpen(false);
        setDetailsOpen(false);
      }
    };
    desktop.addEventListener('change', handleResize);
    return () => desktop.removeEventListener('change', handleResize);
  }, []);

  useEffect(() => {
    setReviewPanel('details');
    setIsRemediationModalOpen(false);
  }, [analysis?.id]);

  const analysisAbortRef = useRef<AbortController | null>(null);
  const hasAutoSelectedProviderRef = useRef(false);
  const sessionPatchSeqRef = useRef(0);
  const activeAnalysisIdRef = useRef<string | null>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_PROVIDER_KEY, cliProvider);
    } catch {
      // ignora
    }
  }, [cliProvider]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_CUSTOM_CMD_KEY, customCliCommand);
    } catch {
      // ignora
    }
  }, [customCliCommand]);

  // Limpa resultado de teste quando o provedor ou comando customizado muda
  useEffect(() => {
    try { window.localStorage.setItem(STORAGE_REVIEW_ENGINE_KEY, reviewEngine); } catch { /* Storage unavailable. */ }
  }, [reviewEngine]);

  useEffect(() => {
    setCliTestResult(null);
  }, [cliProvider, customCliCommand, reviewEngine]);

  const loadHealth = useCallback(async (refresh = false) => {
    if (refresh) setHealthRefreshing(true);
    try {
      const res = await fetchHealth(refresh);
      setCliAvailability(res.clis);

      if (!hasAutoSelectedProviderRef.current) {
        hasAutoSelectedProviderRef.current = true;
        const stored = readStoredProvider();
        const isStoredValid =
          stored === 'custom' || (stored !== null && res.clis[stored] === true);

        if (!isStoredValid) {
          const firstInstalled = BUILTIN_PROVIDERS.find((p) => res.clis[p]);
          if (firstInstalled) {
            setCliProvider(firstInstalled);
          }
        }
      }
    } catch {
      setCliAvailability(null);
    } finally {
      if (refresh) setHealthRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadHealth(false);
  }, [loadHealth]);

  useEffect(() => {
    const analysisId = analysis?.id ?? null;
    activeAnalysisIdRef.current = analysisId;

    if (!analysisId || !ANALYSIS_ID_PATTERN.test(analysisId)) {
      setSession(null);
      return;
    }

    const controller = new AbortController();
    setSession(null);

    fetchReviewSession(analysisId, controller.signal)
      .then((loaded) => {
        if (!controller.signal.aborted && activeAnalysisIdRef.current === analysisId) {
          setSession(loaded);
        }
      })
      .catch(() => {
        // Ignora abort e erros transitórios sem travar a UI
      });

    return () => {
      controller.abort();
    };
  }, [analysis?.id]);

  const loadBranches = useCallback(async (targetRepoPath: string) => {
    const trimmed = targetRepoPath.trim();
    if (!trimmed) {
      setBranchInfo(null);
      setBranchesError(null);
      setBaseBranch('');
      setTargetBranch('HEAD');
      return;
    }

    setBranchesLoading(true);
    setBranchesError(null);
    try {
      const res = await fetchGitBranches(trimmed);
      setBranchInfo(res);
      if (!res.isGitRepo) {
        setBranchesError('Este diretório não é um repositório Git.');
        setBaseBranch('');
        setTargetBranch('HEAD');
        return;
      }

      const allBranches = [...res.localBranches, ...res.remoteBranches];
      setBaseBranch((prev) =>
        prev && allBranches.includes(prev) ? prev : res.defaultBaseBranch || allBranches[0] || ''
      );
      setTargetBranch((prev) =>
        prev === 'HEAD' || allBranches.includes(prev) ? prev : 'HEAD'
      );
    } catch (err) {
      setBranchInfo(null);
      setBaseBranch('');
      setTargetBranch('HEAD');
      setBranchesError(err instanceof Error ? err.message : 'Erro ao detectar branches.');
    } finally {
      setBranchesLoading(false);
    }
  }, []);

  useEffect(() => {
    const trimmed = repoPath.trim();
    if (!trimmed) {
      setBranchInfo(null);
      setBranchesError(null);
      setBaseBranch('');
      setTargetBranch('HEAD');
      return;
    }

    const timer = window.setTimeout(() => {
      loadBranches(trimmed);
    }, 350);

    return () => window.clearTimeout(timer);
  }, [repoPath, loadBranches]);

  const handleTestCli = async () => {
    setCliTestLoading(true);
    setCliTestResult(null);
    try {
      const result = await testCliConnection({
        cliProvider: effectiveProvider,
        customCliCommand: effectiveProvider === 'custom' ? customCliCommand : undefined,
        repoPath: repoPath.trim() || undefined,
      });
      setCliTestResult(result);
    } catch (err) {
      setCliTestResult({
        ok: false,
        provider: effectiveProvider,
        binary: null,
        version: null,
        latencyMs: 0,
        error: err instanceof Error ? err.message : 'Falha ao testar CLI.',
        errorCode: err instanceof ApiError ? err.code : undefined,
        hint: err instanceof ApiError ? err.hint : undefined,
      });
    } finally {
      setCliTestLoading(false);
    }
  };

  const cancelAnalysis = () => {
    analysisAbortRef.current?.abort();
    analysisAbortRef.current = null;
    setLoading(false);
    setStreamProgress(null);
  };

  const mergeBatchIntoAnalysis = useCallback(
    (
      prev: ReviewAnalysis | null,
      incomingFindings: CodeFinding[],
      incomingUnits: ContextUnit[]
    ): ReviewAnalysis | null => {
      if (!prev) return prev;

      const findingKey = (f: CodeFinding) =>
        `${f.filePath.toLowerCase()}::${f.lineNumber}::${f.category}::${f.title}`;
      const seenFindings = new Set(prev.findings.map(findingKey));
      const mergedFindings = [...prev.findings];
      for (const f of incomingFindings) {
        const key = findingKey(f);
        if (seenFindings.has(key)) continue;
        seenFindings.add(key);
        mergedFindings.push(f);
      }

      const unitsById = new Map<string, ContextUnit>();
      for (const u of prev.contextUnits) unitsById.set(u.id, u);
      for (const u of incomingUnits) unitsById.set(u.id, u);
      const mergedUnits = Array.from(unitsById.values());

      const updatedLayers = prev.layers.map((layer) => {
        const layerFindings = mergedFindings.filter((f) => layer.files.includes(f.filePath));
        return {
          ...layer,
          criticalCount: layerFindings.filter((f) => f.severity === 'critical').length,
          totalFindings: layerFindings.length,
        };
      });

      const updatedNodes = prev.blastRadius.nodes.map((node) => {
        const matched = mergedFindings
          .filter(
            (f) =>
              node.files.includes(f.filePath) ||
              (f.exploitPathNodeIds && f.exploitPathNodeIds.includes(node.id))
          )
          .map((f) => f.id);
        return {
          ...node,
          findingIds: Array.from(new Set([...node.findingIds, ...matched])),
        };
      });

      return {
        ...prev,
        findings: mergedFindings,
        contextUnits: mergedUnits,
        layers: updatedLayers,
        stats: {
          ...prev.stats,
          criticalFindings: mergedFindings.filter((f) => f.severity === 'critical').length,
          totalFindings: mergedFindings.length,
        },
        blastRadius: {
          ...prev.blastRadius,
          nodes: updatedNodes,
        },
      };
    },
    []
  );

  const runAnalysis = async () => {
    analysisAbortRef.current?.abort();
    const controller = new AbortController();
    analysisAbortRef.current = controller;

    setLoading(true);
    setError(null);
    setRerunChecksBanner(null);
    setLiveChecks([]);
    setAnalysis((prev) => (prev ? { ...prev, checks: [] } : prev));
    setStreamProgress({
      step: 'git',
      message: 'Conectando ao pipeline de análise local...',
      progress: 5,
    });

    let hasInitializedSelection = false;
    let latestStreamChecks: QualityCheckResult[] = [];
    let hasReceivedChecksUpdate = false;

    const handleStreamEvent = (event: AnalyzeStreamEvent) => {
      if (controller.signal.aborted) return;

      switch (event.type) {
        case 'stage': {
          setStreamProgress({
            step: event.step,
            message: event.message,
            progress: event.progress,
            currentBatch: event.currentBatch,
            totalBatches: event.totalBatches,
          });
          break;
        }
        case 'checks_update': {
          hasReceivedChecksUpdate = true;
          latestStreamChecks = event.checks;
          setLiveChecks(event.checks);
          setAnalysis((prev) => (prev ? { ...prev, checks: event.checks } : prev));
          break;
        }
        case 'partial_layers': {
          const partialData = event.data;
          setAnalysis((prev) => ({
            ...partialData,
            commits: partialData.commits ?? [],
            ...(partialData.repoRules ? { repoRules: partialData.repoRules } : {}),
            checks: hasReceivedChecksUpdate ? latestStreamChecks : (prev?.checks ?? []),
            contextUnits: [],
            findings: [],
          }));
          const firstLayer = partialData.layers[0];
          if (firstLayer) {
            setSelectedLayerId(firstLayer.id);
            setSelectedFilePath(firstLayer.files[0] || partialData.files[0]?.filePath || '');
          } else {
            setSelectedFilePath(partialData.files[0]?.filePath || '');
          }
          setSelectedBlastFindingId(null);
          setHighlightedLine(null);
          hasInitializedSelection = true;
          break;
        }
        case 'batch_findings': {
          setAnalysis((prev) =>
            mergeBatchIntoAnalysis(prev, event.findings, event.contextUnits)
          );
          if (event.findings.length > 0) {
            setSelectedBlastFindingId((prev) => prev ?? event.findings[0].id);
          }
          break;
        }
        case 'complete': {
          const finalData = {
            ...event.data,
            checks: event.data.checks ?? [],
          };
          setLiveChecks(finalData.checks);
          setAnalysis(finalData);
          if (!hasInitializedSelection) {
            const firstLayer = finalData.layers[0];
            if (firstLayer) {
              setSelectedLayerId(firstLayer.id);
              setSelectedFilePath(firstLayer.files[0] || finalData.files[0]?.filePath || '');
            } else {
              setSelectedFilePath(finalData.files[0]?.filePath || '');
            }
            setHighlightedLine(null);
            hasInitializedSelection = true;
          }
          setSelectedBlastFindingId((prev) =>
            prev && finalData.findings.some((f) => f.id === prev)
              ? prev
              : finalData.findings[0]?.id || null
          );
          break;
        }
        case 'error': {
          setError({ message: event.message });
          break;
        }
      }
    };

    const normalizedSummary = objective.summary?.trim() || undefined;
    const normalizedTicket = objective.ticketRef?.trim() || undefined;
    const normalizedCriteria = objective.acceptanceCriteria
      ?.map((c) => c.trim())
      .filter((c) => c.length > 0);
    const cleanedCriteria =
      normalizedCriteria && normalizedCriteria.length > 0 ? normalizedCriteria : undefined;
    const normalizedObjective =
      normalizedSummary || normalizedTicket || cleanedCriteria
        ? {
            ...(normalizedSummary ? { summary: normalizedSummary } : {}),
            ...(cleanedCriteria ? { acceptanceCriteria: cleanedCriteria } : {}),
            ...(normalizedTicket ? { ticketRef: normalizedTicket } : {}),
          }
        : undefined;

    const selectedCheckKinds: CheckKind[] = [
      ...(staticChecksEnabled
        ? (['typecheck', 'lint', 'secrets', 'dep_audit', 'sast', 'migrations'] as CheckKind[])
        : []),
      ...(runLocalTests ? (['test'] as CheckKind[]) : []),
    ];
    const checksConfig: ChecksConfig =
      selectedCheckKinds.length > 0
        ? { enabled: true, kinds: selectedCheckKinds }
        : { enabled: false };

    try {
      await analyzeRepositoryStream(
        {
          repoPath,
          baseBranch: baseBranch || undefined,
          targetBranch: targetBranch || 'HEAD',
          cliProvider: effectiveProvider,
          reviewEngine,
          customCliCommand,
          checksConfig,
          ...(normalizedObjective ? { objective: normalizedObjective } : {}),
        },
        handleStreamEvent,
        controller.signal
      );
    } catch (err) {
      if (
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === 'AbortError')
      ) {
        return;
      }
      if (err instanceof ApiError) {
        setError({
          message: err.message,
          code: err.code,
          hint: err.hint,
          details: err.details,
        });
      } else {
        setError({
          message: err instanceof Error ? err.message : 'Erro ao executar análise.',
        });
      }
    } finally {
      if (analysisAbortRef.current === controller) {
        analysisAbortRef.current = null;
        setLoading(false);
        setStreamProgress(null);
      }
    }
  };

  const activeFile = useMemo(
    () => analysis?.files.find((f) => f.filePath === selectedFilePath),
    [analysis, selectedFilePath]
  );

  const activeFileFindings = useMemo(
    () => analysis?.findings.filter((f) => f.filePath === selectedFilePath) || [],
    [analysis, selectedFilePath]
  );

  const activeContextUnits = useMemo(
    () => analysis?.contextUnits.filter((u) => u.filePath === selectedFilePath) || [],
    [analysis, selectedFilePath]
  );

  const activeFileNotes = useMemo(
    () => (session?.notes ?? []).filter((n) => n.filePath === selectedFilePath),
    [session?.notes, selectedFilePath]
  );

  const effectiveVerdict = useMemo(
    () => (analysis ? computeEffectiveVerdict(analysis, session?.findingStates) : undefined),
    [analysis, session?.findingStates]
  );

  const persistSessionPatch = useCallback(
    async (
      patch: ReviewSessionPatchRequest,
      optimisticUpdate: (base: ReviewSessionState) => ReviewSessionState
    ) => {
      const analysisId = analysis?.id;
      if (!analysisId || !ANALYSIS_ID_PATTERN.test(analysisId)) return;

      const seq = ++sessionPatchSeqRef.current;

      setSession((prev) => {
        const base: ReviewSessionState =
          prev && prev.analysisId === analysisId
            ? prev
            : {
                analysisId,
                reviewedFiles: {},
                findingStates: {},
                notes: [],
                updatedAt: new Date().toISOString(),
              };
        return optimisticUpdate(base);
      });

      try {
        const updated = await patchReviewSession(analysisId, patch);
        if (activeAnalysisIdRef.current !== analysisId) return;
        setSession((prev) => {
          if (!prev || seq === sessionPatchSeqRef.current) {
            return updated;
          }
          if (patch.addNote || patch.updateNote || patch.deleteNoteId) {
            return { ...prev, notes: updated.notes, updatedAt: updated.updatedAt };
          }
          return prev;
        });
      } catch {
        // Ignora erro transitório sem travar a UI
      }
    },
    [analysis?.id]
  );

  const handleToggleFileReviewed = useCallback(
    (filePath: string, reviewed: boolean) => {
      void persistSessionPatch(
        { reviewedFiles: { [filePath]: reviewed } },
        (base) => ({
          ...base,
          reviewedFiles: { ...base.reviewedFiles, [filePath]: reviewed },
          updatedAt: new Date().toISOString(),
        })
      );
    },
    [persistSessionPatch]
  );

  const handleSetFindingTriage = useCallback(
    (findingId: string, status: FindingTriageStatus, reason?: string) => {
      const entry = { status, ...(reason !== undefined ? { reason } : {}) };
      void persistSessionPatch(
        { findingStates: { [findingId]: entry } },
        (base) => ({
          ...base,
          findingStates: { ...base.findingStates, [findingId]: entry },
          updatedAt: new Date().toISOString(),
        })
      );
    },
    [persistSessionPatch]
  );

  const handleAddReviewerNote = useCallback(
    (input: { filePath: string; lineNumber: number; lineSide?: 'old' | 'new'; content: string }) => {
      const now = new Date().toISOString();
      const tempId = `temp-${Date.now()}`;
      void persistSessionPatch({ addNote: input }, (base) => ({
        ...base,
        notes: [
          ...base.notes,
          {
            id: tempId,
            filePath: input.filePath,
            lineNumber: input.lineNumber,
            lineSide: input.lineSide ?? 'new',
            content: input.content,
            createdAt: now,
          },
        ],
        updatedAt: now,
      }));
    },
    [persistSessionPatch]
  );

  const handleUpdateReviewerNote = useCallback(
    (id: string, content: string) => {
      void persistSessionPatch({ updateNote: { id, content } }, (base) => ({
        ...base,
        notes: base.notes.map((n) => (n.id === id ? { ...n, content } : n)),
        updatedAt: new Date().toISOString(),
      }));
    },
    [persistSessionPatch]
  );

  const handleDeleteReviewerNote = useCallback(
    (id: string) => {
      void persistSessionPatch({ deleteNoteId: id }, (base) => ({
        ...base,
        notes: base.notes.filter((n) => n.id !== id),
        updatedAt: new Date().toISOString(),
      }));
    },
    [persistSessionPatch]
  );

  const handleJumpToFile = (filePath: string, lineNumber?: number) => {
    if (!analysis) return;
    const ownerLayer = analysis.layers.find((l) => l.files.includes(filePath));
    if (ownerLayer) setSelectedLayerId(ownerLayer.id);
    setSelectedFilePath(filePath);
    if (filePath !== selectedFilePath) setActiveFindingForChat(null);
    setHighlightedLine(lineNumber ?? null);
    setActiveView('review');
    setReviewPanel('details');
    if (window.matchMedia('(max-width: 1023px)').matches) setFilesOpen(false);
  };

  const handleInspectInBlastRadius = (finding: CodeFinding) => {
    setSelectedBlastFindingId(finding.id);
    setActiveView('blast');
  };

  const handleSendChat = async (
    question: string,
    history: ChatHistoryMessage[],
    signal?: AbortSignal
  ): Promise<string> => {
    if (loading) throw new Error('Aguarde a conclusão da análise para consultar esta revisão.');
    const res = await sendChatMessage({
      repoPath,
      cliProvider: effectiveProvider,
      customCliCommand,
      question,
      activeFilePath: selectedFilePath,
      activeFinding: activeFindingForChat,
      analysisId: analysis?.id,
      history,
    }, signal);
    return res.answer;
  };

  const handleApplyFix = useCallback(
    async (
      finding: CodeFinding,
      expectedOriginalSnippet: string,
      replacementSnippet: string
    ) => {
      if (!analysis) return;
      const res = await applyFindingFix(analysis.id, {
        repoPath,
        filePath: finding.filePath,
        expectedOriginalSnippet,
        replacementSnippet,
        findingId: finding.id,
      });

      if (res.updatedFileDiff) {
        const updatedDiff = res.updatedFileDiff;
        setAnalysis((prev) => {
          if (!prev || prev.id !== analysis.id) return prev;
          const nextFiles = prev.files.map((f) =>
            f.filePath === updatedDiff.filePath ? updatedDiff : f
          );
          return {
            ...prev,
            files: nextFiles,
            stats: {
              ...prev.stats,
              additions: nextFiles.reduce((acc, f) => acc + f.additions, 0),
              deletions: nextFiles.reduce((acc, f) => acc + f.deletions, 0),
            },
          };
        });
      }

      handleSetFindingTriage(finding.id, 'resolved');
      if (res.suggestRerunChecks) {
        setRerunChecksBanner({ filePath: res.filePath, findingId: finding.id });
      }
    },
    [analysis, repoPath, handleSetFindingTriage]
  );

  const toggleFiles = () => {
    setFilesOpen(!filesOpen);
    if (!filesOpen && window.matchMedia('(max-width: 1023px)').matches) setDetailsOpen(false);
  };

  const toggleDetails = () => {
    setDetailsOpen(!detailsOpen);
    if (!detailsOpen && window.matchMedia('(max-width: 1023px)').matches) setFilesOpen(false);
  };

  const openReviewPanel = (panel: ReviewPanelId) => {
    if (reviewPanel === panel && detailsOpen) {
      setDetailsOpen(false);
      return;
    }
    setReviewPanel(panel);
    setDetailsOpen(true);
    if (window.matchMedia('(max-width: 1023px)').matches) setFilesOpen(false);
  };

  const isReviewLayout = Boolean(analysis && activeView === 'review');

  return (
    <div
      className={`${
        isReviewLayout ? 'h-dvh overflow-hidden' : 'min-h-dvh'
      } bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col`}
    >
      <TopBar
        hasAnalysis={Boolean(analysis)}
        theme={theme}
        onToggleTheme={toggleTheme}
        activeView={activeView}
        onChangeView={setActiveView}
        cliProvider={effectiveProvider}
        reviewEngine={reviewEngine}
        onChangeReviewEngine={setReviewEngine}
        onChangeCliProvider={setCliProvider}
        customCliCommand={customCliCommand}
        onChangeCustomCliCommand={setCustomCliCommand}
        repoPath={repoPath}
        onChangeRepoPath={setRepoPath}
        onOpenDirectoryPicker={() => setIsDirPickerOpen(true)}
        baseBranch={baseBranch}
        onChangeBaseBranch={setBaseBranch}
        targetBranch={targetBranch}
        onChangeTargetBranch={setTargetBranch}
        branchInfo={branchInfo}
        branchesLoading={branchesLoading}
        branchesError={branchesError}
        onRefreshBranches={() => loadBranches(repoPath)}
        loading={loading}
        onAnalyze={runAnalysis}
        onCancelAnalysis={cancelAnalysis}
        cliAvailability={cliAvailability}
        healthRefreshing={healthRefreshing}
        onRefreshHealth={() => loadHealth(true)}
        cliTestLoading={cliTestLoading}
        cliTestResult={cliTestResult}
        onTestCli={handleTestCli}
        objective={objective}
        onChangeObjective={setObjective}
        staticChecksEnabled={staticChecksEnabled}
        onChangeStaticChecksEnabled={setStaticChecksEnabled}
        runLocalTests={runLocalTests}
        onChangeRunLocalTests={setRunLocalTests}
      />

      {loading && streamProgress && (
        <AnalysisProgressBar state={streamProgress} onCancel={cancelAnalysis} />
      )}

      {!analysis && liveChecks.length > 0 && (
        <details className="shrink-0 border-b border-slate-200 px-4 py-2 text-xs dark:border-slate-800">
          <summary className="cursor-pointer text-slate-500">Verificações locais · {liveChecks.length}</summary>
          <QualityGatesPanel checks={liveChecks} onJumpToFile={handleJumpToFile} />
        </details>
      )}

      <DirectoryPickerModal
        isOpen={isDirPickerOpen}
        initialPath={repoPath}
        onClose={() => setIsDirPickerOpen(false)}
        onSelect={(selectedPath) => {
          setRepoPath(selectedPath);
          setError(null);
        }}
      />

      {error && (
        <div className="mx-4 mt-3 px-4 py-3 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-900 dark:text-rose-200 text-xs flex flex-col gap-2">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-rose-700 dark:text-rose-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-rose-900 dark:text-rose-100">{error.message}</span>
                  {error.code && (
                    <span className="px-1.5 py-0.5 rounded bg-rose-500/20 border border-rose-500/30 font-mono text-[10px] text-rose-800 dark:text-rose-300">
                      {error.code}
                    </span>
                  )}
                </div>
                {error.hint && (
                  <div className="flex items-start gap-1.5 text-amber-900/95 dark:text-amber-200/95">
                    <Lightbulb className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                    <span>{error.hint}</span>
                  </div>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setError(null)}
              className="text-rose-800/70 dark:text-rose-300/70 hover:text-rose-900 dark:hover:text-rose-100 p-0.5 rounded transition"
              title="Fechar alerta"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {error.details && (
            <details className="group">
              <summary className="cursor-pointer select-none inline-flex items-center gap-1 text-[11px] text-rose-800/90 dark:text-rose-300/90 hover:text-rose-900 dark:hover:text-rose-100">
                <ChevronDown className="w-3.5 h-3.5 transition-transform group-open:rotate-180" />
                Ver detalhes técnicos
              </summary>
              <pre className="mt-1.5 p-2.5 rounded-lg bg-white/80 dark:bg-slate-950/80 border border-rose-500/25 text-[11px] font-mono text-rose-900/90 dark:text-rose-200/90 whitespace-pre-wrap break-words max-h-48 overflow-y-auto">
                {error.details}
              </pre>
            </details>
          )}
        </div>
      )}

      {analysis?.reviewIncomplete && !loading && (
        <div role="alert" className="mx-4 mt-3 shrink-0 rounded-xl border border-amber-400/50 bg-amber-50 p-4 text-xs text-amber-950 dark:bg-amber-950/30 dark:text-amber-100">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p>A revisão do Claude Code foi recebida, mas parte dos apontamentos não pôde ser exibida no código. O relatório original contém todos os pontos.</p>
            <button type="button" className="ui-button" onClick={() => setIsArtifactsModalOpen(true)}>Ver relatório original</button>
          </div>
          {!!analysis.reviewWarnings?.length && <details className="mt-2"><summary className="cursor-pointer">Ver pendências da conversão</summary><ul className="mt-2 list-disc space-y-1 pl-4">{analysis.reviewWarnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></details>}
        </div>
      )}

      {!analysis ? (
        <div className="flex flex-1 items-center justify-center px-6 py-12 text-center">
          <div className="max-w-md">
            <span className="text-[11px] font-semibold uppercase tracking-[0.2em] text-indigo-500">Seu código em primeiro plano</span>
            <h1 className="mt-3 text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">Uma revisão. Um foco.</h1>
            <p className="mt-3 text-sm leading-6 text-slate-500">{loading ? 'Preparando o diff e as sugestões de mudança...' : 'Escolha o repositório em Configurar e clique em Analisar Mudanças. Os arquivos ficam à esquerda, o código no centro e as explicações, soluções e prompts de IA à direita.'}</p>
          </div>
        </div>
      ) : activeView === 'review' ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <ReviewToolbar
            panel={detailsOpen ? reviewPanel : null}
            filesOpen={filesOpen}
            onToggleFiles={toggleFiles}
            onTogglePanel={openReviewPanel}
            verdict={effectiveVerdict}
            fileCount={analysis.files.length}
            reviewedCount={analysis.files.filter((file) => session?.reviewedFiles[file.filePath]).length}
            checks={analysis.checks ?? []}
            onExport={() => setIsExportModalOpen(true)}
            onGeneratePrompt={() => setIsRemediationModalOpen(true)}
            reviewEngine={analysis.reviewEngine ?? 'platform'}
            onViewArtifacts={analysis.reviewArtifacts?.length ? () => setIsArtifactsModalOpen(true) : undefined}
            correction={rerunChecksBanner}
            onReanalyze={() => void runAnalysis()}
            onDismissCorrection={() => setRerunChecksBanner(null)}
            loading={loading}
          />

          <div className="relative flex min-h-0 flex-1 overflow-hidden">
            <ReviewPanel id="review-panel-files" title="Arquivos da revisão" side="left" open={filesOpen} onToggle={toggleFiles}>
              <FileSidebar
                analysis={analysis}
                selectedFilePath={selectedFilePath}
                session={session}
                onSelectFile={handleJumpToFile}
                onToggleReviewed={handleToggleFileReviewed}
              />
            </ReviewPanel>

            <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
              <DiffViewer
                file={activeFile}
                files={analysis.files}
                onSelectFile={(filePath) => {
                  handleJumpToFile(filePath);
                  setActiveFindingForChat(null);
                }}
                reviewed={Boolean(activeFile && session?.reviewedFiles[activeFile.filePath])}
                onToggleReviewed={(reviewed) => {
                  if (activeFile) handleToggleFileReviewed(activeFile.filePath, reviewed);
                }}
                findings={activeFileFindings}
                highlightedLine={highlightedLine}
                findingStates={session?.findingStates}
                notes={activeFileNotes}
                canApplyFix={Boolean(analysis.isWorkingTree)}
                onSelectFindingForChat={(finding) => {
                  setActiveFindingForChat(finding);
                  setReviewPanel('chat');
                  setDetailsOpen(true);
                  if (window.matchMedia('(max-width: 1023px)').matches) setFilesOpen(false);
                }}
                onInspectInBlastRadius={handleInspectInBlastRadius}
                onSetFindingTriage={handleSetFindingTriage}
                onApplyFix={handleApplyFix}
                onAddNote={handleAddReviewerNote}
                onUpdateNote={handleUpdateReviewerNote}
                onDeleteNote={handleDeleteReviewerNote}
              />
            </div>

            <ReviewPanel
              id="review-panel-details"
              title={reviewPanel === 'summary' ? 'Resumo da revisão' : reviewPanel === 'checks' ? 'Verificações locais' : reviewPanel === 'context' ? 'Contexto do arquivo' : reviewPanel === 'chat' ? 'Chat da revisão' : 'Explicação e correção'}
              open={detailsOpen}
              onToggle={toggleDetails}
            >
              <div hidden={reviewPanel !== 'details'} className={reviewPanel === 'details' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
                <FileExplanation
                  key={`${analysis.id}:${selectedFilePath}`}
                  analysis={analysis}
                  filePath={selectedFilePath}
                  repoPath={repoPath}
                  session={session}
                  loading={loading}
                  onJumpToLine={setHighlightedLine}
                />
              </div>
              <div hidden={reviewPanel !== 'summary'} className={reviewPanel === 'summary' ? 'flex min-h-0 flex-1 flex-col overflow-y-auto' : 'hidden'}>
                {effectiveVerdict && <VerdictBanner verdict={effectiveVerdict} />}
                <div className="border-b border-slate-200 px-4 py-3 dark:border-slate-800"><p className="text-[11px] uppercase tracking-wider text-slate-400">Comparação</p><p className="mt-1 break-all font-mono text-xs text-slate-600 dark:text-slate-300">{analysis.branchSummary}</p></div>
                <SemanticSidebar
                  section="overview"
                  analysis={analysis}
                  selectedLayerId={selectedLayerId}
                  selectedFilePath={selectedFilePath}
                  onSelectLayer={setSelectedLayerId}
                  onSelectFile={handleJumpToFile}
                />
              </div>
              <div hidden={reviewPanel !== 'checks'} className={reviewPanel === 'checks' ? 'flex min-h-0 flex-1 flex-col overflow-y-auto' : 'hidden'}>
                {(analysis.checks?.length ?? 0) > 0
                  ? <QualityGatesPanel contained checks={analysis.checks!} onJumpToFile={handleJumpToFile} />
                  : <p className="p-4 text-xs leading-6 text-slate-500">Nenhuma verificação local disponível nesta análise. Confira as opções em Configurar.</p>}
              </div>
              <div hidden={reviewPanel !== 'context' && reviewPanel !== 'chat'} className={reviewPanel === 'context' || reviewPanel === 'chat' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}>
                <ContextAndChat
                  mode={reviewPanel === 'context' ? 'context' : 'chat'}
                  analysisId={analysis.id}
                  contextKey={JSON.stringify([repoPath, effectiveProvider, customCliCommand])}
                  activeFilePath={selectedFilePath}
                  contextUnits={activeContextUnits}
                  activeFinding={activeFindingForChat}
                  onClearActiveFinding={() => setActiveFindingForChat(null)}
                  onJumpToLine={setHighlightedLine}
                  onSendChat={handleSendChat}
                  cliLabel={effectiveProvider}
                />
              </div>
            </ReviewPanel>
          </div>
        </div>
      ) : activeView === 'reports' ? (
        <FindingReports key={analysis.id} analysis={analysis} session={session} loading={loading} onJumpToFile={handleJumpToFile} />
      ) : (
        <BlastRadiusView
          analysis={analysis}
          selectedFindingId={selectedBlastFindingId}
          onSelectFindingId={setSelectedBlastFindingId}
          onJumpToFile={handleJumpToFile}
        />
      )}

      {analysis && <ReviewArtifactsModal isOpen={isArtifactsModalOpen} onClose={() => setIsArtifactsModalOpen(false)} artifacts={analysis.reviewArtifacts ?? []} />}
      {analysis && <RemediationPromptModal isOpen={isRemediationModalOpen} onClose={() => setIsRemediationModalOpen(false)} analysis={analysis} session={session} repoPath={repoPath} cliProvider={effectiveProvider} customCliCommand={customCliCommand} />}
      {analysis && (
        <ExportReviewModal
          isOpen={isExportModalOpen}
          onClose={() => setIsExportModalOpen(false)}
          analysis={analysis}
          session={session}
          effectiveVerdict={effectiveVerdict}
          repoPath={repoPath}
        />
      )}
    </div>
  );
}

export default App;
