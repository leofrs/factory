import React, { useEffect, useRef, useState } from 'react';
import {
  Layers, Network, Play, Loader2, FolderOpen, GitBranch,
  RefreshCw, CheckCircle2, FlaskConical, Square, Sun, Moon,
  ChevronDown, X, Settings2, ArrowRight, FileText,
} from 'lucide-react';
import type { Theme } from '../hooks/useTheme';
import type {
  CliAvailability, CliProvider, CliTestResponse, RepoBranchesResponse,
  ReviewObjectiveInput,
  ReviewEngine,
} from '../types/review';

interface TopBarProps {
  reviewEngine: ReviewEngine;
  onChangeReviewEngine: (engine: ReviewEngine) => void;
  hasAnalysis: boolean;
  theme: Theme;
  onToggleTheme: () => void;
  activeView: 'review' | 'reports' | 'blast';
  onChangeView: (view: 'review' | 'reports' | 'blast') => void;
  cliProvider: CliProvider;
  onChangeCliProvider: (p: CliProvider) => void;
  customCliCommand: string;
  onChangeCustomCliCommand: (cmd: string) => void;
  repoPath: string;
  onChangeRepoPath: (path: string) => void;
  onOpenDirectoryPicker: () => void;
  baseBranch: string;
  onChangeBaseBranch: (b: string) => void;
  targetBranch: string;
  onChangeTargetBranch: (b: string) => void;
  branchInfo: RepoBranchesResponse | null;
  branchesLoading: boolean;
  branchesError: string | null;
  onRefreshBranches: () => void;
  loading: boolean;
  onAnalyze: () => void;
  onCancelAnalysis: () => void;
  cliAvailability: CliAvailability | null;
  healthRefreshing: boolean;
  onRefreshHealth: () => void;
  cliTestLoading: boolean;
  cliTestResult: CliTestResponse | null;
  onTestCli: () => void;
  objective: ReviewObjectiveInput;
  onChangeObjective: (obj: ReviewObjectiveInput) => void;
  staticChecksEnabled: boolean;
  onChangeStaticChecksEnabled: (enabled: boolean) => void;
  runLocalTests: boolean;
  onChangeRunLocalTests: (enabled: boolean) => void;
}

export const TopBar: React.FC<TopBarProps> = (props) => {
  const {
    hasAnalysis, theme, onToggleTheme, activeView, onChangeView,
    cliProvider, onChangeCliProvider, customCliCommand, onChangeCustomCliCommand,
    repoPath, onChangeRepoPath, onOpenDirectoryPicker,
    baseBranch, onChangeBaseBranch, targetBranch, onChangeTargetBranch,
    branchInfo, branchesLoading, branchesError, onRefreshBranches,
    loading, onAnalyze, onCancelAnalysis, cliAvailability,
    healthRefreshing, onRefreshHealth, cliTestLoading, cliTestResult, onTestCli,
    objective, onChangeObjective, staticChecksEnabled, onChangeStaticChecksEnabled,
    runLocalTests, onChangeRunLocalTests,
    reviewEngine, onChangeReviewEngine,
  } = props;
  const [configOpen, setConfigOpen] = useState(!hasAnalysis);
  const [objectiveOpen, setObjectiveOpen] = useState(false);
  const configButtonRef = useRef<HTMLButtonElement>(null);

  const closeConfiguration = () => {
    setConfigOpen(false);
    configButtonRef.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (hasAnalysis) setConfigOpen(false);
  }, [hasAnalysis]);

  const localBranches = branchInfo?.localBranches ?? [];
  const remoteBranches = branchInfo?.remoteBranches ?? [];
  const hasBranches = localBranches.length + remoteBranches.length > 0;
  const repoName = repoPath.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
  const criteriaCount = objective.acceptanceCriteria?.filter((c) => c.trim()).length ?? 0;
  const hasObjective = Boolean(objective.summary?.trim() || objective.ticketRef?.trim() || criteriaCount);
  const branchOptions = (
    <>
      {localBranches.length > 0 && <optgroup label="Branches Locais">
        {localBranches.map((branch) => <option key={branch} value={branch}>{branch}</option>)}
      </optgroup>}
      {remoteBranches.length > 0 && <optgroup label="Branches Remotas">
        {remoteBranches.map((branch) => <option key={branch} value={branch}>{branch}</option>)}
      </optgroup>}
    </>
  );

  return (
    <header className="relative z-30 shrink-0 border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-950">
      <div className="flex min-h-16 flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3 lg:px-6">
        <div className="flex items-center gap-2.5 shrink-0">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-600 text-white">
            <Layers className="h-4 w-4" />
          </div>
          <span className="text-sm font-semibold tracking-tight text-slate-900 dark:text-slate-100">ChangeStack <span className="font-normal text-slate-500">Local</span></span>
        </div>

        <nav aria-label="Visualização da revisão" className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-900">
          {([
            ['review', 'Diff & sugestões', <Layers className="h-3.5 w-3.5" />],
            ['reports', 'Relatos', <FileText className="h-3.5 w-3.5" />],
            ['blast', 'Blast Radius', <Network className="h-3.5 w-3.5" />],
          ] as const).map(([view, label, icon]) => (
            <button key={view} type="button" aria-pressed={activeView === view} onClick={() => onChangeView(view)}
              className={`inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-xs font-medium transition ${activeView === view ? 'bg-white text-indigo-700 shadow-sm dark:bg-slate-800 dark:text-indigo-300' : 'text-slate-500 hover:text-slate-900 dark:hover:text-slate-200'}`}>
              {icon}<span>{label}</span>
            </button>
          ))}
        </nav>

        <div title={repoPath ? `${repoPath} · ${baseBranch} → ${targetBranch}` : undefined} className="hidden min-w-0 flex-1 items-center gap-2 text-xs text-slate-500 xl:flex">
          {repoName && <><GitBranch className="h-3.5 w-3.5 shrink-0" /><span className="truncate">{repoName}</span><span className="text-slate-300 dark:text-slate-700">/</span><span className="truncate">{baseBranch}</span><ArrowRight className="h-3 w-3 shrink-0" /><span className="truncate text-slate-700 dark:text-slate-300">{targetBranch}</span></>}
        </div>

        <div className="ml-auto flex items-center gap-2">
          <button type="button" onClick={onToggleTheme} className="ui-icon-button" aria-label={theme === 'dark' ? 'Ativar tema claro' : 'Ativar tema escuro'} title={theme === 'dark' ? 'Ativar tema claro' : 'Ativar tema escuro'}>
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
          <button ref={configButtonRef} type="button" className="ui-button" aria-expanded={configOpen} aria-controls="review-configuration" onClick={() => setConfigOpen((open) => !open)}>
            <Settings2 className="h-3.5 w-3.5" /><span>Configurar</span><ChevronDown className={`h-3 w-3 transition-transform ${configOpen ? 'rotate-180' : ''}`} />
          </button>
          <button type="button" onClick={() => {
            if (loading) {
              onCancelAnalysis();
            } else {
              setConfigOpen(false);
              onAnalyze();
            }
          }} className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold text-white transition ${loading ? 'bg-rose-600 hover:bg-rose-500' : 'bg-indigo-600 hover:bg-indigo-500'}`}>
            {loading ? <Square className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}<span>{loading ? 'Cancelar' : 'Analisar Mudanças'}</span>
          </button>
        </div>
      </div>

      {configOpen && (
        <section id="review-configuration" aria-label="Configuração da análise" onKeyDown={(event) => {
          if (event.key === 'Escape') { event.stopPropagation(); closeConfiguration(); }
        }} className={`border-t border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-950 ${hasAnalysis ? 'absolute inset-x-0 top-full max-h-[calc(100dvh-5rem)] overflow-y-auto shadow-xl' : ''}`}>
          <div className="mx-auto max-w-screen-2xl space-y-5 px-4 py-5 lg:px-6">
            <div className="flex items-center justify-between gap-3">
              <div><h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Configuração da análise</h2><p className="mt-1 text-xs text-slate-500">Escolha o projeto, as versões e o assistente de revisão.</p></div>
              <button type="button" className="ui-icon-button" aria-label="Fechar configurações" onClick={closeConfiguration}><X className="h-4 w-4" /></button>
            </div>
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor="repo-path" className="field-label">Repositório local</label>
                <div className="flex items-center gap-2">
                  <input id="repo-path" value={repoPath} onChange={(event) => onChangeRepoPath(event.target.value)} placeholder="Caminho da pasta do projeto" className="ui-field min-w-0 flex-1 font-mono" />
                  <button type="button" className="ui-button shrink-0" onClick={onOpenDirectoryPicker}><FolderOpen className="h-3.5 w-3.5" />Selecionar Pasta</button>
                </div>
              </div>
              <div className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
                <div className="min-w-0 space-y-1.5"><label htmlFor="base-branch" className="field-label">Base</label>
                  <select id="base-branch" value={baseBranch} onChange={(event) => onChangeBaseBranch(event.target.value)} disabled={branchesLoading || !hasBranches} className="ui-field w-full">
                    {!hasBranches && <option value="">{branchesLoading ? 'Carregando...' : 'Selecione um repositório'}</option>}{branchOptions}
                  </select>
                </div>
                <div className="min-w-0 space-y-1.5"><label htmlFor="target-branch" className="field-label">Alvo</label>
                  <select id="target-branch" value={targetBranch} onChange={(event) => onChangeTargetBranch(event.target.value)} disabled={branchesLoading || !branchInfo?.isGitRepo} className="ui-field w-full">
                    <option value="HEAD">HEAD {branchInfo?.currentBranch ? `(${branchInfo.currentBranch})` : '(atual)'}</option>{branchOptions}
                  </select>
                </div>
                <button type="button" className="ui-icon-button mb-0.5" title="Atualizar lista de branches" aria-label="Atualizar lista de branches" onClick={onRefreshBranches} disabled={branchesLoading || !repoPath.trim()}><RefreshCw className={`h-4 w-4 ${branchesLoading ? 'animate-spin' : ''}`} /></button>
              </div>
            </div>
            {branchesError && <p role="alert" className="text-xs text-amber-700 dark:text-amber-400">{branchesError}</p>}
            <div className="flex flex-wrap items-end gap-4">
              <div className="min-w-0 flex-1 space-y-1.5 sm:min-w-64">
                <label htmlFor="review-engine" className="field-label">Code review</label>
                <select id="review-engine" value={reviewEngine} onChange={event => onChangeReviewEngine(event.target.value as ReviewEngine)} disabled={loading} className="ui-field w-full">
                  <option value="platform">Review da plataforma</option>
                  <option value="claude-code">Claude Code (/code-review)</option>
                </select>
                <p className="text-xs text-slate-500">{reviewEngine === 'claude-code' ? 'Executa o /code-review do Claude Code e disponibiliza os achados, arquivos e prompts na plataforma.' : 'Usa as etapas e os prompts de revisão da plataforma com o assistente selecionado.'}</p>
              </div>
              <div className="min-w-0 flex-1 space-y-1.5 sm:min-w-64">
                <label htmlFor="cli-provider" className="field-label">Assistente de IA</label>
                <select id="cli-provider" value={cliProvider} onChange={(event) => onChangeCliProvider(event.target.value as CliProvider)} disabled={loading || reviewEngine === 'claude-code'} className="ui-field w-full">
                  {([['claude', 'Claude Code CLI'], ['codex', 'Codex CLI'], ['antigravity', 'Antigravity CLI']] as const).map(([provider, label]) => (
                    <option key={provider} value={provider}>{label}{cliAvailability?.[provider] ? cliAvailability.details?.[provider]?.version ? ` (${cliAvailability.details[provider]?.version})` : ' (detectado)' : ' (não detectado)'}</option>
                  ))}
                  <option value="custom">Custom CLI</option>
                </select>
              </div>
              <button type="button" className="ui-icon-button mb-0.5" title="Re-detectar CLIs instalados no PATH" aria-label="Re-detectar CLIs instalados no PATH" onClick={onRefreshHealth} disabled={healthRefreshing}><RefreshCw className={`h-4 w-4 ${healthRefreshing ? 'animate-spin' : ''}`} /></button>
              <button type="button" className="ui-button mb-0.5" onClick={onTestCli} disabled={cliTestLoading || loading}>{cliTestLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FlaskConical className="h-3.5 w-3.5" />}{cliTestLoading ? 'Testando...' : 'Testar CLI'}</button>
              <div className="flex min-h-9 flex-wrap items-center gap-4 text-xs text-slate-700 dark:text-slate-300">
                <label className="flex cursor-pointer items-center gap-2"><input type="checkbox" checked={staticChecksEnabled} onChange={(event) => onChangeStaticChecksEnabled(event.target.checked)} className="accent-indigo-600" />Checks estáticos</label>
                <label className="flex cursor-pointer items-center gap-2" title="Executa código de testes do repositório"><input type="checkbox" checked={runLocalTests} onChange={(event) => onChangeRunLocalTests(event.target.checked)} className="accent-indigo-600" />Executar testes locais</label>
              </div>
            </div>
            {cliTestResult && <div role="status" className={`rounded-lg border px-3 py-2 text-xs ${cliTestResult.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300' : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-300'}`}>
              {cliTestResult.ok ? <span className="inline-flex items-center gap-2"><CheckCircle2 className="h-3.5 w-3.5" />OK · CLI conectado ({cliTestResult.latencyMs} ms)</span> : <><strong>{cliTestResult.errorCode === 'CLI_AUTH_ERROR' ? 'Sem autenticação' : cliTestResult.errorCode === 'CLI_NOT_FOUND' ? 'Não encontrado' : cliTestResult.errorCode === 'CLI_TIMEOUT' ? 'Timeout' : 'Falha no teste'}</strong>{cliTestResult.error && <span> · {cliTestResult.error}</span>}{cliTestResult.hint && <p className="mt-1">{cliTestResult.hint}</p>}</>}
            </div>}
            {cliProvider === 'custom' && <div className="space-y-1.5"><label htmlFor="custom-cli" className="field-label">Comando do Custom CLI</label><input id="custom-cli" value={customCliCommand} onChange={(event) => onChangeCustomCliCommand(event.target.value)} placeholder="meu-cli (stdin) ou meu-cli --file {{prompt_file}}" className="ui-field w-full font-mono" /><p className="text-xs text-slate-500">O comando recebe o prompt por stdin. Para arquivo, use {'{{prompt_file}}'}; {'{{prompt}}'} é limitado a prompts curtos.</p></div>}
            <div className="border-t border-slate-200 pt-4 dark:border-slate-800">
              <button type="button" className="flex w-full items-center justify-between text-left text-xs font-medium text-slate-700 dark:text-slate-300" onClick={() => setObjectiveOpen((open) => !open)} aria-expanded={objectiveOpen} aria-controls="review-objective"><span>Objetivo / Requisitos <span className="ml-2 font-normal text-slate-500">{criteriaCount ? `${criteriaCount} critérios` : hasObjective ? 'Configurado' : 'Opcional'}</span></span><ChevronDown className={`h-4 w-4 transition-transform ${objectiveOpen ? 'rotate-180' : ''}`} /></button>
              {objectiveOpen && <div id="review-objective" className="mt-4 grid gap-4 md:grid-cols-2">
                <div className="space-y-3">
                  <div className="space-y-1.5"><label htmlFor="objective-summary" className="field-label">Objetivo principal</label><input id="objective-summary" value={objective.summary ?? ''} onChange={(event) => onChangeObjective({ ...objective, summary: event.target.value })} placeholder="O que esta mudança deve entregar?" className="ui-field w-full" /></div>
                  <div className="space-y-1.5"><label htmlFor="objective-ticket" className="field-label">Referência / Ticket</label><input id="objective-ticket" value={objective.ticketRef ?? ''} onChange={(event) => onChangeObjective({ ...objective, ticketRef: event.target.value })} placeholder="Ex.: PROJ-123" className="ui-field w-full" /></div>
                </div>
                <div className="space-y-1.5"><label htmlFor="objective-criteria" className="field-label">Critérios de aceite (um por linha)</label><textarea id="objective-criteria" rows={5} value={(objective.acceptanceCriteria ?? []).join('\n')} onChange={(event) => onChangeObjective({ ...objective, acceptanceCriteria: event.target.value.split('\n') })} className="ui-field w-full resize-y" placeholder="Descreva os comportamentos esperados" /></div>
                <button type="button" disabled={!hasObjective} onClick={() => onChangeObjective({})} className="ui-button justify-self-start">Limpar objetivo</button>
              </div>}
            </div>
          </div>
        </section>
      )}
    </header>
  );
};
