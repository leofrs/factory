import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  FileCode2,
  Loader2,
  MinusCircle,
  ShieldAlert,
  Terminal,
  XCircle,
} from 'lucide-react';
import type { CheckStatus, QualityCheckResult } from '../types/review';

interface QualityGatesPanelProps {
  contained?: boolean;
  checks: QualityCheckResult[];
  onJumpToFile: (filePath: string, lineNumber?: number) => void;
}

const STATUS_META: Record<
  CheckStatus,
  {
    label: string;
    cardClass: string;
    badgeClass: string;
    icon: React.ReactNode;
  }
> = {
  running: {
    label: 'Executando',
    cardClass:
      'bg-indigo-50/70 dark:bg-indigo-950/20 border-indigo-300/80 dark:border-indigo-500/35',
    badgeClass:
      'bg-indigo-500/15 text-indigo-800 dark:text-indigo-300 border-indigo-500/30',
    icon: <Loader2 className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 animate-spin shrink-0" />,
  },
  passed: {
    label: 'Passou',
    cardClass:
      'bg-emerald-50/60 dark:bg-emerald-950/15 border-emerald-300/70 dark:border-emerald-500/30',
    badgeClass:
      'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/30',
    icon: <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />,
  },
  failed: {
    label: 'Falhou',
    cardClass:
      'bg-rose-50/70 dark:bg-rose-950/20 border-rose-300/80 dark:border-rose-500/35',
    badgeClass:
      'bg-rose-500/15 text-rose-800 dark:text-rose-300 border-rose-500/35',
    icon: <XCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0" />,
  },
  skipped: {
    label: 'Ignorado',
    cardClass:
      'bg-slate-100/70 dark:bg-slate-900/60 border-slate-200 dark:border-slate-800',
    badgeClass:
      'bg-slate-500/10 text-slate-700 dark:text-slate-400 border-slate-400/30',
    icon: <MinusCircle className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />,
  },
  error: {
    label: 'Erro',
    cardClass:
      'bg-amber-50/75 dark:bg-amber-950/20 border-amber-300/80 dark:border-amber-500/35',
    badgeClass:
      'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/35',
    icon: <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />,
  },
};

function formatDuration(durationMs: number): string {
  if (durationMs <= 0) return '—';
  if (durationMs < 1000) return `${durationMs}ms`;
  return `${(durationMs / 1000).toFixed(1)}s`;
}

export const QualityGatesPanel: React.FC<QualityGatesPanelProps> = ({
  contained = false,
  checks,
  onJumpToFile,
}) => {
  const [isExpanded, setIsExpanded] = useState(true);

  if (!checks || checks.length === 0) {
    return null;
  }

  const passedCount = checks.filter((c) => c.status === 'passed').length;
  const failedCount = checks.filter((c) => c.status === 'failed').length;
  const errorCount = checks.filter((c) => c.status === 'error').length;
  const runningCount = checks.filter((c) => c.status === 'running').length;
  const skippedCount = checks.filter((c) => c.status === 'skipped').length;

  return (
    <section
      aria-label="Quality Gates Locais"
      className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/85 dark:bg-slate-900/70 px-4 py-2 shrink-0"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setIsExpanded((prev) => !prev)}
          aria-expanded={isExpanded}
          className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200 hover:text-indigo-700 dark:hover:text-indigo-300 transition"
        >
          <ShieldAlert className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
          <span>Quality Gates Locais</span>
          <span className="px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-800 text-[10px] font-mono text-slate-700 dark:text-slate-300">
            {checks.length}
          </span>
          <ChevronDown
            className={`w-3.5 h-3.5 text-slate-500 transition-transform ${
              isExpanded ? 'rotate-180' : ''
            }`}
          />
        </button>

        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          {runningCount > 0 && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-indigo-500/30 bg-indigo-500/15 text-indigo-800 dark:text-indigo-300 font-medium">
              <Loader2 className="w-3 h-3 animate-spin" />
              {runningCount} executando
            </span>
          )}
          {passedCount > 0 && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-emerald-500/30 bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 font-medium">
              <CheckCircle2 className="w-3 h-3" />
              {passedCount} passou
            </span>
          )}
          {failedCount > 0 && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-rose-500/35 bg-rose-500/15 text-rose-800 dark:text-rose-300 font-medium">
              <XCircle className="w-3 h-3" />
              {failedCount} falhou
            </span>
          )}
          {errorCount > 0 && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-amber-500/35 bg-amber-500/15 text-amber-800 dark:text-amber-300 font-medium">
              <AlertTriangle className="w-3 h-3" />
              {errorCount} erro
            </span>
          )}
          {skippedCount > 0 && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-slate-400/30 bg-slate-500/10 text-slate-700 dark:text-slate-400 font-medium">
              <MinusCircle className="w-3 h-3" />
              {skippedCount} ignorado
            </span>
          )}
        </div>
      </div>

      {isExpanded && (
        <div className={contained ? 'mt-3 grid grid-cols-1 gap-3 pb-3' : 'mt-2 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2 max-h-56 overflow-y-auto pr-0.5'}>
          {checks.map((check) => {
            const meta = STATUS_META[check.status];
            return (
              <div
                key={check.id}
                className={`rounded-lg border px-2.5 py-2 text-xs flex flex-col gap-1.5 ${meta.cardClass}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {meta.icon}
                    <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {check.name}
                    </span>
                    <span className="px-1.5 py-0.2 rounded border border-slate-300/70 dark:border-slate-700 bg-white/70 dark:bg-slate-950/60 font-mono text-[10px] text-slate-600 dark:text-slate-400 uppercase shrink-0">
                      {check.kind}
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
                      {formatDuration(check.durationMs)}
                    </span>
                    <span
                      className={`px-1.5 py-0.2 rounded border text-[10px] font-semibold ${meta.badgeClass}`}
                    >
                      {meta.label}
                    </span>
                  </div>
                </div>

                <p className="text-[11px] text-slate-700 dark:text-slate-300 leading-snug">
                  {check.summary}
                </p>

                {typeof check.preExistingErrorsCount === 'number' &&
                  check.preExistingErrorsCount > 0 && (
                    <div
                      className="inline-flex items-center self-start px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-800/80 border border-slate-300/70 dark:border-slate-700 text-[10px] text-slate-700 dark:text-slate-300"
                      title="Erros detectados fora dos arquivos do diff e do Blast Radius (não afetam o veredito)"
                    >
                      {check.preExistingErrorsCount} erro(s) pré-existente(s) ignorado(s)
                    </div>
                  )}

                {check.findings.length > 0 && (
                  <ul className="space-y-1 pt-0.5">
                    {check.findings.map((finding) => (
                      <li key={finding.id}>
                        <button
                          type="button"
                          onClick={() => onJumpToFile(finding.filePath, finding.lineNumber)}
                          className="w-full text-left flex items-start gap-1.5 px-1.5 py-1 rounded bg-white/80 dark:bg-slate-950/70 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 border border-slate-200/80 dark:border-slate-800 text-[11px] text-slate-800 dark:text-slate-200 transition"
                          title={`Ir para ${finding.filePath}:${finding.lineNumber}`}
                        >
                          <FileCode2 className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
                          <span className="min-w-0 flex-1">
                            <span className="font-mono text-[10px] text-indigo-700 dark:text-indigo-300 block truncate">
                              {finding.filePath}:{finding.lineNumber}
                              {finding.ruleId ? ` · ${finding.ruleId}` : ''}
                            </span>
                            <span className="block truncate text-slate-700 dark:text-slate-300">
                              {finding.title}
                            </span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}

                {check.outputSnippet && (
                  <details className="group">
                    <summary className="cursor-pointer select-none inline-flex items-center gap-1 text-[10px] font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200">
                      <Terminal className="w-3 h-3" />
                      <span>Ver saída</span>
                      <ChevronDown className="w-3 h-3 transition-transform group-open:rotate-180" />
                    </summary>
                    <pre className="mt-1 p-2 rounded bg-white/90 dark:bg-slate-950/90 border border-slate-200 dark:border-slate-800 text-[10px] font-mono text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-words max-h-36 overflow-y-auto">
                      {check.outputSnippet}
                    </pre>
                  </details>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
