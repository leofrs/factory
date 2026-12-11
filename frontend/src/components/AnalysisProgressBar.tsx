import React from 'react';
import {
  CheckCircle2,
  Cpu,
  GitBranch,
  Layers,
  Loader2,
  Network,
  Sparkles,
  Square,
  FileSearch,
} from 'lucide-react';
import { AnalysisStep } from '../types/review';

export interface AnalysisProgressState {
  step: AnalysisStep;
  message: string;
  progress: number;
  currentBatch?: number;
  totalBatches?: number;
}

interface AnalysisProgressBarProps {
  state: AnalysisProgressState;
  onCancel: () => void;
}

const STEP_META: Record<AnalysisStep, { label: string; icon: React.ReactNode }> = {
  native_review: { label: 'Claude Code · /code-review', icon: <Cpu className="h-3.5 w-3.5" /> },
  native_adaptation: { label: 'Preparando revisão', icon: <FileSearch className="h-3.5 w-3.5" /> },
  git: {
    label: 'Git Diff',
    icon: <GitBranch className="w-3.5 h-3.5 text-sky-700 dark:text-sky-400" />,
  },
  ast: {
    label: 'AST Tree-sitter',
    icon: <FileSearch className="w-3.5 h-3.5 text-cyan-700 dark:text-cyan-400" />,
  },
  blast_radius: {
    label: 'Blast Radius',
    icon: <Network className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />,
  },
  phase1_layers: {
    label: 'Fase 1 • Camadas',
    icon: <Layers className="w-3.5 h-3.5 text-indigo-700 dark:text-indigo-400" />,
  },
  phase2_batches: {
    label: 'Fase 2 • Lotes',
    icon: <Cpu className="w-3.5 h-3.5 text-violet-700 dark:text-violet-400" />,
  },
  phase3_synthesis: {
    label: 'Fase 3 • Síntese Global',
    icon: <Sparkles className="w-3.5 h-3.5 text-fuchsia-700 dark:text-fuchsia-400" />,
  },
  done: {
    label: 'Concluído',
    icon: <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />,
  },
  finding_reports: {
    label: 'Relatos • Linguagem leiga',
    icon: <FileSearch className="w-3.5 h-3.5 text-indigo-700 dark:text-indigo-400" />,
  },
};

export const AnalysisProgressBar: React.FC<AnalysisProgressBarProps> = ({ state, onCancel }) => {
  const clampedProgress = Math.max(0, Math.min(100, Math.round(state.progress)));
  const meta = STEP_META[state.step] ?? STEP_META.git;
  const showBatchCounter =
    typeof state.totalBatches === 'number' &&
    state.totalBatches > 0 &&
    typeof state.currentBatch === 'number';

  return (
    <div
      role="status"
      aria-live="polite"
      className="border-b border-indigo-500/30 bg-slate-50/95 dark:bg-slate-900/95 px-4 py-2.5 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <div className="relative flex items-center justify-center shrink-0">
            <Loader2 className="w-4 h-4 text-indigo-700 dark:text-indigo-400 animate-spin" />
            <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-indigo-400 animate-ping opacity-75" />
          </div>

          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-300/80 dark:border-slate-700/80 text-[11px] font-semibold text-slate-900 dark:text-slate-100 shrink-0">
            {meta.icon}
            {meta.label}
          </span>

          {showBatchCounter && (
            <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-violet-500/20 border border-violet-500/40 text-[11px] font-mono font-semibold text-violet-900 dark:text-violet-200 shrink-0">
              Lote {state.currentBatch}/{state.totalBatches}
            </span>
          )}

          <span className="text-xs text-slate-700 dark:text-slate-300 truncate">{state.message}</span>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <span className="text-xs font-mono font-semibold text-indigo-800 dark:text-indigo-300 tabular-nums">
            {clampedProgress}%
          </span>

          <button
            type="button"
            onClick={onCancel}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-rose-600/20 hover:bg-rose-600/35 border border-rose-500/40 text-rose-900 dark:text-rose-200 hover:text-slate-900 dark:hover:text-white text-xs font-medium transition"
            title="Cancelar análise em andamento e encerrar CLI local"
          >
            <Square className="w-3 h-3 fill-current" />
            Cancelar
          </button>
        </div>
      </div>

      {/* Barra de progresso percentual */}
      <div className="mt-2 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
        <div
          className="h-full rounded-full bg-gradient-to-r from-indigo-500 via-violet-500 to-fuchsia-400 transition-all duration-300 ease-out"
          style={{ width: `${clampedProgress}%` }}
        />
      </div>
    </div>
  );
};
