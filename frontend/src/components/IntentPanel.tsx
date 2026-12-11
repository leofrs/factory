import React, { useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  FileCode2,
  GitCommit,
  HelpCircle,
  Info,
  Target,
  XCircle,
} from 'lucide-react';
import { CommitMetadata, IntentAssessment, RequirementCheck } from '../types/review';

interface IntentPanelProps {
  intentAssessment?: IntentAssessment;
  commits: CommitMetadata[];
  onJumpToFile: (filePath: string) => void;
}

const ALIGNMENT_CONFIG: Record<
  IntentAssessment['overallAlignment'],
  { label: string; className: string }
> = {
  aligned: {
    label: 'Alinhado',
    className:
      'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/35',
  },
  partial: {
    label: 'Parcial',
    className: 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/35',
  },
  misaligned: {
    label: 'Desalinhado',
    className: 'bg-rose-500/15 text-rose-800 dark:text-rose-300 border-rose-500/35',
  },
  unknown: {
    label: 'Indeterminado',
    className: 'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30',
  },
};

function renderRequirementStatusIcon(status: RequirementCheck['status']) {
  switch (status) {
    case 'met':
      return <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />;
    case 'partial':
      return <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />;
    case 'missing':
      return <XCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />;
    case 'unverifiable':
      return <HelpCircle className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0 mt-0.5" />;
  }
}

function getRequirementStatusBadge(status: RequirementCheck['status']): {
  label: string;
  className: string;
} {
  switch (status) {
    case 'met':
      return {
        label: 'Atendido',
        className: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300',
      };
    case 'partial':
      return {
        label: 'Parcial',
        className: 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
      };
    case 'missing':
      return {
        label: 'Ausente',
        className: 'bg-rose-500/15 text-rose-800 dark:text-rose-300',
      };
    case 'unverifiable':
      return {
        label: 'Não verificável',
        className: 'bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300',
      };
  }
}

export const IntentPanel: React.FC<IntentPanelProps> = ({
  intentAssessment,
  commits,
  onJumpToFile,
}) => {
  const [commitsOpen, setCommitsOpen] = useState(false);

  if (!intentAssessment && commits.length === 0) {
    return null;
  }

  const alignment = intentAssessment
    ? ALIGNMENT_CONFIG[intentAssessment.overallAlignment]
    : ALIGNMENT_CONFIG.unknown;

  return (
    <div className="space-y-2.5 text-xs">
      {intentAssessment && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-800 dark:text-slate-200">
              <Target className="w-3.5 h-3.5 text-indigo-700 dark:text-indigo-400" />
              Objetivo & Escopo
            </span>
            <span
              className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[10px] font-semibold ${alignment.className}`}
            >
              {alignment.label}
            </span>
          </div>

          {intentAssessment.inferredFromCommits && (
            <div className="flex items-start gap-1.5 px-2 py-1.5 rounded-md bg-indigo-500/10 border border-indigo-500/25 text-[11px] text-indigo-900 dark:text-indigo-200">
              <Info className="w-3.5 h-3.5 text-indigo-700 dark:text-indigo-400 shrink-0 mt-0.5" />
              <span>Intenção inferida a partir dos commits da branch.</span>
            </div>
          )}

          {intentAssessment.summary && (
            <p className="text-[11px] text-slate-700 dark:text-slate-300 leading-relaxed">
              {intentAssessment.summary}
            </p>
          )}

          {intentAssessment.requirements.length > 0 && (
            <div className="space-y-1.5 pt-1">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Checklist de Requisitos ({intentAssessment.requirements.length})
              </div>
              <div className="space-y-1.5">
                {intentAssessment.requirements.map((req, idx) => {
                  const badge = getRequirementStatusBadge(req.status);
                  return (
                    <div
                      key={`${req.requirement}-${idx}`}
                      className="p-2 rounded-lg bg-white/80 dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-800/80 space-y-1"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-1.5 min-w-0">
                          {renderRequirementStatusIcon(req.status)}
                          <span className="text-[11px] font-medium text-slate-900 dark:text-slate-100 leading-snug">
                            {req.requirement}
                          </span>
                        </div>
                        <span
                          className={`px-1.5 py-0.2 rounded text-[10px] font-medium shrink-0 ${badge.className}`}
                        >
                          {badge.label}
                        </span>
                      </div>

                      {req.evidence && (
                        <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed pl-5">
                          {req.evidence}
                        </p>
                      )}

                      {req.relatedFiles.length > 0 && (
                        <div className="flex flex-wrap gap-1 pl-5 pt-0.5">
                          {req.relatedFiles.map((fp) => (
                            <button
                              key={fp}
                              type="button"
                              onClick={() => onJumpToFile(fp)}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 hover:bg-indigo-500/15 dark:hover:bg-indigo-500/20 border border-slate-200 dark:border-slate-700 text-[10px] font-mono text-indigo-800 dark:text-indigo-300 transition max-w-full truncate"
                              title={`Abrir ${fp}`}
                            >
                              <FileCode2 className="w-2.5 h-2.5 shrink-0" />
                              <span className="truncate">{fp}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {intentAssessment.outOfScopeChanges.length > 0 && (
            <div className="space-y-1.5 pt-1">
              <div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
                <AlertCircle className="w-3 h-3" />
                Alterações Fora de Escopo ({intentAssessment.outOfScopeChanges.length})
              </div>
              <div className="space-y-1">
                {intentAssessment.outOfScopeChanges.map((item, idx) => (
                  <button
                    key={`${item.filePath}-${idx}`}
                    type="button"
                    onClick={() => onJumpToFile(item.filePath)}
                    className="w-full text-left p-2 rounded-lg bg-amber-500/10 hover:bg-amber-500/15 border border-amber-500/30 transition space-y-0.5"
                    title={`Abrir ${item.filePath}`}
                  >
                    <div className="flex items-center gap-1 text-[11px] font-mono font-semibold text-amber-900 dark:text-amber-200 truncate">
                      <FileCode2 className="w-3 h-3 shrink-0" />
                      <span className="truncate">{item.filePath}</span>
                    </div>
                    {item.reason && (
                      <p className="text-[11px] text-amber-900/90 dark:text-amber-200/90 leading-snug">
                        {item.reason}
                      </p>
                    )}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {commits.length > 0 && (
        <div className="pt-1 border-t border-slate-200/80 dark:border-slate-800/80">
          <button
            type="button"
            onClick={() => setCommitsOpen((prev) => !prev)}
            className="w-full flex items-center justify-between gap-2 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white transition"
            aria-expanded={commitsOpen}
          >
            <span className="inline-flex items-center gap-1.5">
              <GitCommit className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
              Commits ({commits.length})
            </span>
            <ChevronDown
              className={`w-3.5 h-3.5 text-slate-500 transition-transform ${
                commitsOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          {commitsOpen && (
            <div className="mt-1.5 space-y-1.5 max-h-48 overflow-y-auto pr-1">
              {commits.map((commit) => (
                <div
                  key={commit.hash}
                  className="p-1.5 rounded-md bg-white/80 dark:bg-slate-950/70 border border-slate-200/70 dark:border-slate-800/70 space-y-0.5"
                >
                  <div className="flex items-center justify-between gap-2 text-[10px] text-slate-500 dark:text-slate-400">
                    <span className="font-mono text-indigo-700 dark:text-indigo-400">
                      {commit.hash.slice(0, 7)}
                    </span>
                    <span className="truncate">{commit.author}</span>
                  </div>
                  <div className="text-[11px] font-medium text-slate-800 dark:text-slate-200 leading-snug">
                    {commit.subject}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
