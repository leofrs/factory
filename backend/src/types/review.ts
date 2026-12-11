export type CliProvider = 'claude' | 'codex' | 'antigravity' | 'custom';

export type ReviewEngine = 'platform' | 'claude-code';

export interface ReviewArtifact {
  name: string;
  content: string;
  language: 'markdown' | 'json' | 'diff' | 'text';
}

export type CliErrorCode =
  | 'CLI_NOT_FOUND'
  | 'CLI_AUTH_ERROR'
  | 'CLI_PERMISSION_ERROR'
  | 'CLI_TIMEOUT'
  | 'CLI_ABORTED'
  | 'CLI_INVALID_CUSTOM_COMMAND'
  | 'CLI_PROMPT_TOO_LARGE'
  | 'CLI_OUTPUT_TOO_LARGE'
  | 'CLI_INVALID_JSON'
  | 'CLI_EXECUTION_ERROR';

export interface CliToolStatus {
  installed: boolean;
  binary: string | null;
  resolvedPath: string | null;
  version: string | null;
}

export interface CliTestRequest {
  cliProvider: CliProvider;
  customCliCommand?: string;
  repoPath?: string;
}

export interface CliTestResponse {
  ok: boolean;
  provider: CliProvider;
  binary: string | null;
  version: string | null;
  latencyMs: number;
  sampleOutput?: string;
  error?: string;
  errorCode?: CliErrorCode;
  hint?: string;
}

export interface ApiErrorResponse {
  error: string;
  code?: CliErrorCode;
  details?: string;
  hint?: string;
}

export type Severity = 'critical' | 'high' | 'medium' | 'low';

export type Complexity = 'low' | 'medium' | 'high';

export type FindingCategory =
  | 'security'
  | 'regression'
  | 'bug'
  | 'performance'
  | 'architecture'
  | 'privacy'
  | 'testing'
  | 'contract'
  | 'maintainability';

export type FindingSource = 'ai' | 'tool';
export type ConfidenceLevel = 'high' | 'medium' | 'low';

export interface CodeFinding {
  nativeFindingId?: string;
  id: string; // Ex: "F1", "F2"
  filePath: string;
  lineNumber: number;
  lineSide?: 'old' | 'new';
  severity: Severity;
  category: FindingCategory;
  source: FindingSource;
  confidence: ConfidenceLevel;
  toolName?: string;
  ruleId?: string;
  title: string;
  explanation: string;
  suggestion: string;
  suggestedCode?: string;
  exploitPathNodeIds?: string[]; // Nodes no Blast Radius iluminados por este achado
}

export type VerdictDecision = 'approve' | 'approve_with_comments' | 'request_changes';

export interface PillarScore {
  status: 'pass' | 'warn' | 'fail' | 'not_evaluated';
  findingsCount: number;
  summary: string;
}

export interface ReviewVerdict {
  decision: VerdictDecision;
  riskLevel: 'low' | 'medium' | 'high' | 'critical';
  reasons: string[];
  pillars: {
    regression: PillarScore;
    security: PillarScore;
    performance: PillarScore;
    objective: PillarScore;
    testing: PillarScore;
  };
}

export interface ContextUnit {
  symbolName?: string;
  endLine?: number;
  revision?: 'old' | 'new';
  id: string;
  filePath: string;
  title: string;
  summary: string;
  lineRange: string;
  startLine: number;
  complexity: Complexity;
  cyclomaticComplexity?: number;
  maxNestingDepth?: number;
  lineCount?: number;
}

export interface DiffLine {
  type: 'context' | 'add' | 'remove' | 'header';
  content: string;
  oldLineNumber?: number;
  newLineNumber?: number;
}

export interface FileDiff {
  isReviewReference?: boolean;
  filePath: string;
  status: 'added' | 'modified' | 'deleted';
  additions: number;
  deletions: number;
  lines: DiffLine[];
}

export interface SemanticLayer {
  id: string;
  order: number;
  title: string;
  description: string;
  dependsOn: string[]; // IDs de outras camadas
  files: string[];
  criticalCount: number;
  totalFindings: number;
}

export interface BlastNode {
  id: string;
  label: string;
  sublabel: string;
  zone: 'entry' | 'core' | 'data' | 'ai' | 'client';
  status: 'modified' | 'indirect_impact' | 'unchanged';
  files: string[];
  findingIds: string[];
  defaultVisible?: boolean;
}

export interface BlastEdge {
  id: string;
  from: string;
  to: string;
  label: string;
}

export interface ReviewObjectiveInput {
  summary?: string;
  acceptanceCriteria?: string[];
  ticketRef?: string;
}

export interface CommitMetadata {
  hash: string;
  subject: string;
  body: string;
  author: string;
  date: string;
}

export interface RequirementCheck {
  requirement: string;
  status: 'met' | 'partial' | 'missing' | 'unverifiable';
  evidence: string;
  relatedFiles: string[];
}

export interface IntentAssessment {
  inferredFromCommits: boolean;
  overallAlignment: 'aligned' | 'partial' | 'misaligned' | 'unknown';
  summary: string;
  requirements: RequirementCheck[];
  outOfScopeChanges: Array<{
    filePath: string;
    reason: string;
  }>;
}

export interface RepoChecksConfig {
  typecheck?: string;
  test?: string;
  lint?: string;
  build?: string;
}

export interface RepoReviewConfig {
  ignorePaths?: string[];
  checks?: RepoChecksConfig;
  reviewFocus?: FindingCategory[];
  maxRiskThreshold?: Severity;
}

export interface RepoRulesMetadata {
  loadedRuleFiles: string[];
  rulesHash: string;
  baseRevision: string;
  truncated: boolean;
  config?: RepoReviewConfig;
  hasCustomChecks: boolean;
}

export type CheckKind = 'typecheck' | 'lint' | 'test' | 'build' | 'dep_audit' | 'secrets' | 'sast' | 'migrations';
export type CheckStatus = 'passed' | 'failed' | 'skipped' | 'error' | 'running';

export interface QualityCheckResult {
  id: string;
  kind: CheckKind;
  name: string;
  command: string;
  /** Working directory relative to the repository root. */
  cwd?: string;
  status: CheckStatus;
  durationMs: number;
  summary: string;
  outputSnippet?: string;
  findings: CodeFinding[];
  preExistingErrorsCount?: number;
}

export interface ChecksConfig {
  enabled: boolean;
  kinds?: CheckKind[];
}

export interface TestAuditFileMapping {
  sourceFile: string;
  matchedTestFiles: string[];
  testTouchedInDiff: boolean;
  isCritical: boolean;
}

export interface TestDegradationFlag {
  filePath: string;
  lineNumber: number;
  kind: 'deleted_test_file' | 'skipped_test' | 'removed_assertions';
  message: string;
}

export interface TestAuditReport {
  productionFilesChanged: number;
  testFilesChanged: number;
  missingTestsCount: number;
  degradedTestsCount: number;
  criticalUntestedFiles: string[];
  fileMappings: TestAuditFileMapping[];
  degradations: TestDegradationFlag[];
  summary: string;
}

export interface ReviewAnalysis {
  reviewIncomplete?: boolean;
  reviewWarnings?: string[];
  reviewEngine?: ReviewEngine;
  reviewArtifacts?: ReviewArtifact[];
  id: string;
  generatedAt: string;
  providerUsed: CliProvider;
  fromCache: boolean;
  isWorkingTree?: boolean;
  repoName: string;
  branchSummary: string;
  plainLanguageSummary: string;
  intentAssessment?: IntentAssessment;
  verdict?: ReviewVerdict;
  testAudit?: TestAuditReport;
  repoRules?: RepoRulesMetadata;
  commits: CommitMetadata[];
  checks: QualityCheckResult[];
  stats: {
    filesChanged: number;
    additions: number;
    deletions: number;
    criticalFindings: number;
    totalFindings: number;
    indirectlyImpactedComponents: number;
  };
  layers: SemanticLayer[];
  files: FileDiff[];
  contextUnits: ContextUnit[];
  findings: CodeFinding[];
  blastRadius: {
    nodes: BlastNode[];
    edges: BlastEdge[];
  };
  /** All finding reports have been written in plain language and length-validated. */
  findingReportsReady?: boolean;
}

export interface AnalyzeRequest {
  reviewEngine?: ReviewEngine;
  repoPath: string;
  baseBranch?: string;
  targetBranch?: string;
  cliProvider: CliProvider;
  customCliCommand?: string;
  bypassCache?: boolean;
  objective?: ReviewObjectiveInput;
  checksConfig?: ChecksConfig;
}

export interface ChatHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatRequest {
  repoPath: string;
  cliProvider: CliProvider;
  customCliCommand?: string;
  question: string;
  activeFilePath?: string;
  activeFinding?: CodeFinding | null;
  analysisId?: string;
  history?: ChatHistoryMessage[];
}

export interface CliAvailability {
  git: boolean;
  claude: boolean;
  codex: boolean;
  antigravity: boolean;
  details: {
    git: CliToolStatus;
    claude: CliToolStatus;
    codex: CliToolStatus;
    antigravity: CliToolStatus;
  };
}

export interface DirectoryEntry {
  name: string;
  path: string;
  isGitRepo: boolean;
}

export interface DirectoryListResponse {
  currentPath: string;
  parentPath: string | null;
  homePath: string;
  isGitRepo: boolean;
  entries: DirectoryEntry[];
}

export interface RepoBranchesResponse {
  isGitRepo: boolean;
  repoRoot: string | null;
  currentBranch: string | null;
  defaultBaseBranch: string | null;
  localBranches: string[];
  remoteBranches: string[];
}

export type AnalysisStep =
  | 'native_review'
  | 'native_adaptation'
  | 'git'
  | 'ast'
  | 'blast_radius'
  | 'phase1_layers'
  | 'phase2_batches'
  | 'phase3_synthesis'
  | 'finding_reports'
  | 'done';

export type AnalyzeStreamEvent =
  | {
      type: 'stage';
      step: AnalysisStep;
      message: string;
      progress: number;
      currentBatch?: number;
      totalBatches?: number;
    }
  | {
      type: 'partial_layers';
      data: Pick<
        ReviewAnalysis,
        | 'id'
        | 'repoName'
        | 'branchSummary'
        | 'plainLanguageSummary'
        | 'commits'
        | 'layers'
        | 'files'
        | 'blastRadius'
        | 'stats'
        | 'providerUsed'
        | 'fromCache'
        | 'isWorkingTree'
        | 'generatedAt'
        | 'repoRules'
        | 'reviewEngine'
      >;
    }
  | {
      type: 'batch_findings';
      findings: CodeFinding[];
      contextUnits: ContextUnit[];
      batchIndex: number;
      totalBatches: number;
    }
  | { type: 'checks_update'; checks: QualityCheckResult[] }
  | { type: 'complete'; data: ReviewAnalysis }
  | { type: 'error'; message: string };

export interface Phase3SynthesisOutput {
  findingPathUpdates: Array<{
    findingId: string;
    exploitPathNodeIds: string[]; // Caminho ordenado Source -> Sink
  }>;
  crossLayerFindings: Array<Omit<CodeFinding, 'id'>>; // Apenas achados novos que exigem visao cross-layer
  intentAssessment?: IntentAssessment;
}

export type FindingTriageStatus = 'open' | 'accepted' | 'dismissed' | 'resolved';

export interface ReviewerNote {
  id: string;
  filePath: string;
  lineNumber: number;
  lineSide: 'old' | 'new';
  content: string;
  createdAt: string;
}

export interface ReviewSessionState {
  analysisId: string;
  reviewedFiles: Record<string, boolean>;
  findingStates: Record<string, { status: FindingTriageStatus; reason?: string }>;
  notes: ReviewerNote[];
  updatedAt: string;
}

export interface ReviewSessionPatchRequest {
  reviewedFiles?: Record<string, boolean>;
  findingStates?: Record<string, { status: FindingTriageStatus; reason?: string }>;
  addNote?: {
    filePath: string;
    lineNumber: number;
    lineSide?: 'old' | 'new';
    content: string;
  };
  updateNote?: {
    id: string;
    content: string;
  };
  deleteNoteId?: string;
}

export interface ApplyFixRequest {
  repoPath: string;
  filePath: string;
  expectedOriginalSnippet: string;
  replacementSnippet: string;
  findingId?: string;
}

export interface ApplyFixResponse {
  ok: true;
  filePath: string;
  updatedFileDiff: FileDiff | null;
  rawFileDiff: string;
  message: string;
  suggestRerunChecks: boolean;
}

export interface GitHubCliStatus {
  installed: boolean;
  authenticated: boolean;
  hasOpenPr: boolean;
  prNumber?: number;
  prTitle?: string;
  prUrl?: string;
}

export interface GitHubExportRequest {
  repoPath: string;
  body: string;
  event?: 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES';
  confirmed: boolean;
}

export interface GitHubExportResponse {
  ok: true;
  prUrl?: string;
  message: string;
}

export interface RemediationPlanRequest {
  repoPath: string;
  cliProvider: CliProvider;
  customCliCommand?: string;
  triageFingerprint: string;
}

export interface RemediationPlanResponse {
  analysisId: string;
  snapshotId: string;
  templateVersion: string;
  triageFingerprint: string;
  findingIds: string[];
  markdown: string;
  fromCache: boolean;
}
