import React from 'react';
import { AlertCircle, BookOpen, CheckCircle2, Files, Lightbulb, MessageSquare, RefreshCw, Share2, ShieldCheck, Terminal, X } from 'lucide-react';
import type { QualityCheckResult, ReviewVerdict, ReviewEngine } from '../types/review';

export type ReviewPanelId = 'details' | 'summary' | 'checks' | 'context' | 'chat';

interface ReviewToolbarProps {
  reviewEngine: ReviewEngine;
  onViewArtifacts?: () => void;
  panel: ReviewPanelId | null;
  filesOpen: boolean;
  onToggleFiles: () => void;
  onTogglePanel: (panel: ReviewPanelId) => void;
  verdict?: ReviewVerdict;
  fileCount: number;
  reviewedCount: number;
  checks: QualityCheckResult[];
  onExport: () => void;
  onGeneratePrompt: () => void;
  correction?: { findingId: string; filePath: string } | null;
  onReanalyze: () => void;
  onDismissCorrection: () => void;
  loading: boolean;
}

export function ReviewToolbar({ panel, filesOpen, onToggleFiles, onTogglePanel, verdict, fileCount, reviewedCount, checks, onExport, onGeneratePrompt, correction, onReanalyze, onDismissCorrection, loading, reviewEngine, onViewArtifacts }: ReviewToolbarProps) {
  const checkProblems = checks.filter((check) => check.status === 'failed' || check.status === 'error').length;
  const decision = verdict?.decision;
  const summaryLabel = decision === 'request_changes' ? 'Solicitar alterações' : decision === 'approve_with_comments' ? 'Aprovar com comentários' : decision === 'approve' ? 'Aprovar' : 'Resumo';
  const tools = [
    { key: 'details' as const, label: 'Explicação e correção', icon: <Lightbulb className="h-4 w-4" />, count: undefined },
    { key: 'summary' as const, label: 'Resumo', icon: decision && decision !== 'approve' ? <AlertCircle className={`h-4 w-4 ${decision === 'request_changes' ? 'text-rose-600 dark:text-rose-400' : 'text-amber-600 dark:text-amber-400'}`} /> : <CheckCircle2 className="h-4 w-4" />, count: decision ? summaryLabel : undefined },
    { key: 'checks' as const, label: 'Verificações', icon: <ShieldCheck className="h-4 w-4" />, count: checkProblems ? `${checkProblems} atenção` : checks.length },
    { key: 'context' as const, label: 'Contexto', icon: <BookOpen className="h-4 w-4" />, count: undefined },
    { key: 'chat' as const, label: 'Chat', icon: <MessageSquare className="h-4 w-4" />, count: undefined },
  ];

  return (
    <div className="flex min-h-14 shrink-0 items-center gap-4 overflow-x-auto border-b border-slate-200 bg-slate-50/70 px-4 py-2 dark:border-slate-800 dark:bg-slate-900/40 lg:px-6">
      <div className="flex items-center gap-1" role="group" aria-label="Painéis da revisão">
        <button type="button" onClick={onToggleFiles} aria-expanded={filesOpen} aria-controls="review-panel-files" className={`inline-flex min-h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-3 text-xs font-medium ${filesOpen ? 'bg-indigo-100 text-indigo-800 dark:bg-indigo-500/15 dark:text-indigo-300' : 'text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800'}`}><Files className="h-4 w-4" />Arquivos<span className="text-[10px] tabular-nums">{fileCount}</span></button>
        {tools.map(({ key, label, icon, count }) => (
          <button key={key} type="button" onClick={() => onTogglePanel(key)} aria-expanded={panel === key} aria-controls="review-panel-details"
            title={key === 'summary' ? 'Abrir resumo e veredito da revisão' : `Abrir ${label.toLowerCase()}`}
            className={`inline-flex min-h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-3 text-xs font-medium transition ${panel === key ? 'bg-indigo-100 text-indigo-800 dark:bg-indigo-500/15 dark:text-indigo-300' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100'}`}>
            {icon}<span>{label}</span>
            {count !== undefined && <span className={`rounded-md px-1.5 py-0.5 text-[10px] tabular-nums ${key === 'checks' && checkProblems ? 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300' : 'bg-slate-200/60 text-slate-500 dark:bg-slate-800 dark:text-slate-400'}`}>{count}</span>}
          </button>
        ))}
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-3 whitespace-nowrap">
        <span className="text-[11px] text-slate-500">{reviewEngine === 'claude-code' ? 'Claude Code · /code-review' : 'Review da plataforma'}</span>
        {onViewArtifacts && <button type="button" onClick={onViewArtifacts} className="ui-button"><Files className="h-3.5 w-3.5" />Arquivos da revisão</button>}
        {correction && <div className="flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-400" role="status">
          <button type="button" onClick={onReanalyze} disabled={loading} className="ui-button" title={`Correção ${correction.findingId} aplicada em ${correction.filePath}. Execute a análise novamente para validar.`}><RefreshCw className="h-3.5 w-3.5" />Revalidar correção</button>
          <button type="button" onClick={onDismissCorrection} className="ui-icon-button" aria-label="Dispensar sugestão de re-análise"><X className="h-3.5 w-3.5" /></button>
        </div>}
        <span className="hidden text-[11px] tabular-nums text-slate-400 2xl:inline">{reviewedCount}/{fileCount} revisados</span>
        <button type="button" onClick={onGeneratePrompt} disabled={loading} className="ui-button" title="Gerar prompt consolidado de todos os arquivos da revisão"><Terminal className="h-3.5 w-3.5" /><span>Prompt da revisão</span></button>
        <button type="button" onClick={onExport} className="ui-button"><Share2 className="h-3.5 w-3.5" /><span>Exportar Review</span></button>
      </div>
    </div>
  );
}
