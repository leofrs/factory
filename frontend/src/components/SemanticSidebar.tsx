import React, { useState } from 'react';
import {
  FileCode2,
  ShieldAlert,
  AlertTriangle,
  ArrowDownRight,
  CheckCircle2,
  ChevronDown,
  Database,
  Target,
  Check,
} from 'lucide-react';
import { ReviewAnalysis, ReviewSessionState } from '../types/review';
import {
  computeReviewProgress,
  getFindingTriageStatus,
} from '../utils/reviewSession';
import { IntentPanel } from './IntentPanel';
import { RepoRulesNotice } from './RepoRulesNotice';
import { TestAuditNotice } from './TestAuditNotice';

interface SemanticSidebarProps {
  section?: 'all' | 'overview' | 'files';
  analysis: ReviewAnalysis;
  selectedLayerId: string;
  selectedFilePath: string;
  reviewedFiles?: Record<string, boolean>;
  findingStates?: ReviewSessionState['findingStates'];
  onSelectLayer: (layerId: string, firstFile?: string) => void;
  onSelectFile: (filePath: string) => void;
  onToggleFileReviewed?: (filePath: string, reviewed: boolean) => void;
}

export const SemanticSidebar: React.FC<SemanticSidebarProps> = ({
  section = 'all',
  analysis,
  selectedLayerId,
  selectedFilePath,
  reviewedFiles,
  findingStates,
  onSelectLayer,
  onSelectFile,
  onToggleFileReviewed,
}) => {
  const [intentExpanded, setIntentExpanded] = useState(false);
  const commits = analysis.commits ?? [];
  const hasIntentCard = Boolean(analysis.intentAssessment) || commits.length > 0;
  const progress = computeReviewProgress(analysis.files, reviewedFiles);

  return (
    <div className="flex w-full min-w-0 flex-col bg-white dark:bg-slate-950">
      {section !== 'files' && <>
        {/* Resumo em Linguagem Simples */}
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/60">
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-indigo-700 dark:text-indigo-400">
              Resumo em Linguagem Simples
            </span>
            {analysis.fromCache && (
              <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                <Database className="w-3 h-3" /> Cache
              </span>
            )}
          </div>
          <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">{analysis.plainLanguageSummary}</p>

          <div className="grid grid-cols-3 gap-2 mt-3 pt-3 border-t border-slate-200/80 dark:border-slate-800/80 text-center">
            <div className="bg-white/70 dark:bg-slate-950/70 rounded-md p-1.5 border border-slate-200/70 dark:border-slate-800/70">
              <div className="text-sm font-bold text-slate-900 dark:text-slate-100">{analysis.stats.filesChanged}</div>
              <div className="text-[10px] text-slate-600 dark:text-slate-400">Arquivos</div>
            </div>
            <div className="bg-white/70 dark:bg-slate-950/70 rounded-md p-1.5 border border-rose-500/20">
              <div className="text-sm font-bold text-rose-700 dark:text-rose-400">{analysis.stats.criticalFindings}</div>
              <div className="text-[10px] text-slate-600 dark:text-slate-400">Críticos</div>
            </div>
            <div className="bg-white/70 dark:bg-slate-950/70 rounded-md p-1.5 border border-amber-500/20">
              <div className="text-sm font-bold text-amber-700 dark:text-amber-400">
                {analysis.stats.indirectlyImpactedComponents}
              </div>
              <div className="text-[10px] text-slate-600 dark:text-slate-400">Indiretos</div>
            </div>
          </div>
        </div>

        <RepoRulesNotice repoName={analysis.repoName} repoRules={analysis.repoRules} />
        <TestAuditNotice testAudit={analysis.testAudit} onSelectFile={onSelectFile} />

        {/* Cartão expansível de Verificação de Objetivo & Commits no topo */}
        {hasIntentCard && (
          <div className="p-3 border-b border-slate-200 dark:border-slate-800 bg-slate-100/60 dark:bg-slate-950/50">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/80 shadow-sm overflow-hidden">
              <button
                type="button"
                onClick={() => setIntentExpanded((prev) => !prev)}
                aria-expanded={intentExpanded}
                className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wider text-indigo-700 dark:text-indigo-400 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition"
              >
                <span className="inline-flex items-center gap-1.5">
                  <Target className="w-3.5 h-3.5" />
                  Verificação de Intenção
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 text-slate-500 transition-transform ${intentExpanded ? 'rotate-180' : ''
                    }`}
                />
              </button>
              {intentExpanded && (
                <div className="px-3 pb-3 pt-1 border-t border-slate-200/70 dark:border-slate-800/70">
                  <IntentPanel
                    intentAssessment={analysis.intentAssessment}
                    commits={commits}
                    onJumpToFile={onSelectFile}
                  />
                </div>
              )}
            </div>
          </div>
        )}

      </>}

      {/* Lista de Camadas Semanticas */}
      {section !== 'overview' && (
        <div className="p-3 space-y-2.5">
          {/* Progresso da sessão de revisão */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/70 p-2.5">
            <div className="flex items-center justify-between text-[11px] font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              <span>Progresso da revisão</span>
              <span className="font-mono text-[10px] font-semibold text-slate-600 dark:text-slate-400">
                {progress.reviewedCount}/{progress.totalCount} arquivos revisados
              </span>
            </div>
            <div
              className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden"
              role="progressbar"
              aria-valuenow={progress.percent}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={`${progress.reviewedCount} de ${progress.totalCount} arquivos revisados`}
            >
              <div
                className={`h-full rounded-full transition-all duration-300 ${progress.percent === 100 && progress.totalCount > 0
                    ? 'bg-emerald-500'
                    : 'bg-indigo-600 dark:bg-indigo-500'
                  }`}
                style={{ width: `${progress.percent}%` }}
              />
            </div>
          </div>

          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 px-1">
            Camadas Semânticas ({analysis.layers.length})
          </div>

          {analysis.layers.map((layer) => {
            const isSelected = layer.id === selectedLayerId;
            const layerFindings = analysis.findings.filter((f) => layer.files.includes(f.filePath));
            const activeLayerFindings = layerFindings.filter((f) => {
              const status = getFindingTriageStatus(f.id, findingStates);
              return status !== 'dismissed' && status !== 'resolved';
            });
            const activeCriticalCount = activeLayerFindings.filter(
              (f) => f.severity === 'critical'
            ).length;
            const activeTotalCount = activeLayerFindings.length;
            const allLayerTriaged = layerFindings.length > 0 && activeTotalCount === 0;

            return (
              <div
                key={layer.id}
                className={`rounded-xl border transition ${isSelected
                    ? 'bg-slate-50 dark:bg-slate-900 border-indigo-500/60 shadow-sm'
                    : 'bg-white/50 dark:bg-slate-950/50 border-slate-200/80 dark:border-slate-800/80 hover:border-slate-300 dark:hover:border-slate-700'
                  }`}
              >
                <button
                  onClick={() => onSelectLayer(layer.id, layer.files[0])}
                  className="w-full text-left p-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="w-5 h-5 rounded-full bg-indigo-500/20 text-indigo-800 dark:text-indigo-300 text-[11px] font-bold flex items-center justify-center shrink-0">
                        {layer.order}
                      </span>
                      <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 leading-snug">
                        {layer.title}
                      </span>
                    </div>
                  </div>

                  {isSelected && (
                    <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-1.5 leading-relaxed">
                      {layer.description}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-1.5 mt-2.5">
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                      {layer.files.length} {layer.files.length === 1 ? 'arquivo' : 'arquivos'}
                    </span>
                    {activeCriticalCount > 0 ? (
                      <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-800 dark:text-rose-300 border border-rose-500/30 font-medium">
                        <ShieldAlert className="w-3 h-3" />
                        {activeCriticalCount} crítico{activeCriticalCount > 1 ? 's' : ''}
                      </span>
                    ) : activeTotalCount > 0 ? (
                      <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/30">
                        <AlertTriangle className="w-3 h-3" />
                        {activeTotalCount} alerta{activeTotalCount > 1 ? 's' : ''}
                      </span>
                    ) : allLayerTriaged ? (
                      <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-700/90 dark:text-emerald-300/80 border border-emerald-500/20">
                        <CheckCircle2 className="w-3 h-3" />
                        Triado ({layerFindings.length})
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-800 dark:text-emerald-300">
                        <CheckCircle2 className="w-3 h-3" /> Limpo
                      </span>
                    )}
                  </div>

                  {isSelected && layer.dependsOn.length > 0 && (
                    <div className="mt-2 flex items-center gap-1 text-[10px] text-slate-500">
                      <ArrowDownRight className="w-3 h-3" />
                      Depende de:{' '}
                      {layer.dependsOn
                        .map((depId) => analysis.layers.find((l) => l.id === depId)?.title || depId)
                        .join(', ')}
                    </div>
                  )}
                </button>

                {/* Arquivos dentro da camada */}
                {isSelected && (
                  <div className="px-2 pb-2 pt-1 border-t border-slate-200/80 dark:border-slate-800/80 space-y-1">
                    {layer.files.map((fp) => {
                      const fileFindings = analysis.findings.filter((f) => f.filePath === fp);
                      const activeFileFindings = fileFindings.filter((f) => {
                        const status = getFindingTriageStatus(f.id, findingStates);
                        return status !== 'dismissed' && status !== 'resolved';
                      });
                      const allFileTriaged =
                        fileFindings.length > 0 && activeFileFindings.length === 0;
                      const active = fp === selectedFilePath;
                      const isReviewed = Boolean(reviewedFiles?.[fp]);

                      return (
                        <div
                          key={fp}
                          className={`w-full flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-lg text-[11px] transition ${active
                              ? 'bg-indigo-600/20 text-indigo-900 dark:text-indigo-200 border border-indigo-500/30'
                              : isReviewed
                                ? 'text-slate-500 dark:text-slate-400 bg-emerald-500/5 hover:bg-slate-100/60 dark:hover:bg-slate-800/60'
                                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100/60 dark:hover:bg-slate-800/60 hover:text-slate-800 dark:hover:text-slate-200'
                            }`}
                        >
                          <button
                            type="button"
                            onClick={() => onSelectFile(fp)}
                            className="flex-1 min-w-0 flex items-center gap-1.5 text-left font-mono"
                          >
                            <FileCode2
                              className={`w-3.5 h-3.5 shrink-0 ${isReviewed
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-slate-600 dark:text-slate-400'
                                }`}
                            />
                            <span className={`truncate ${isReviewed ? 'line-through decoration-emerald-500/60' : ''}`}>
                              {fp}
                            </span>
                          </button>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {activeFileFindings.length > 0 ? (
                              <span className="px-1.5 py-0.2 rounded-full text-[10px] font-semibold bg-rose-500/20 text-rose-800 dark:text-rose-300">
                                {activeFileFindings.length}
                              </span>
                            ) : allFileTriaged ? (
                              <span
                                title="Todos os achados deste arquivo foram resolvidos ou descartados"
                                className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded-full text-[10px] font-medium bg-emerald-500/10 text-emerald-700/80 dark:text-emerald-300/80 border border-emerald-500/20"
                              >
                                <Check className="w-2.5 h-2.5" />0
                              </span>
                            ) : null}

                            {onToggleFileReviewed && (
                              <label
                                onClick={(e) => e.stopPropagation()}
                                title={isReviewed ? 'Marcar como não revisado' : 'Marcar como revisado'}
                                className="inline-flex items-center gap-1 cursor-pointer select-none text-[10px] text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200"
                              >
                                <input
                                  type="checkbox"
                                  checked={isReviewed}
                                  aria-label={`Revisado: ${fp}`}
                                  onClick={(e) => e.stopPropagation()}
                                  onChange={(e) => onToggleFileReviewed(fp, e.target.checked)}
                                  className="w-3.5 h-3.5 rounded border-slate-300 dark:border-slate-600 text-emerald-600 focus:ring-emerald-500 accent-emerald-600 cursor-pointer"
                                />
                              </label>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
