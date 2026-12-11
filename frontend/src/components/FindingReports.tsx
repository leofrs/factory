import React, { useState } from 'react';
import { formatFindingReport } from '../utils/findingReports';
import type { FindingTriageStatus, ReviewAnalysis, ReviewSessionState } from '../types/review';

interface FindingReportsProps {
  analysis: ReviewAnalysis;
  session: ReviewSessionState | null;
  loading: boolean;
  onJumpToFile: (filePath: string, lineNumber: number) => void;
}

const STATUS: Record<FindingTriageStatus, string> = {
  open: 'Aberto', accepted: 'Aceito', dismissed: 'Descartado', resolved: 'Resolvido',
};
const SEVERITY = { critical: 'Crítico', high: 'Alto', medium: 'Médio', low: 'Baixo' };

export function FindingReports({ analysis, session, loading, onJumpToFile }: FindingReportsProps) {
  const [copyMessage, setCopyMessage] = useState('');
  const ready = analysis.findingReportsReady === true;
  const copyAll = async () => {
    try {
      await navigator.clipboard.writeText(analysis.findings.map((finding, index) => formatFindingReport(finding, index + 1)).join('\n\n\n'));
      setCopyMessage('Relatos copiados.');
    } catch { setCopyMessage('Não foi possível copiar. Selecione o texto dos relatos para copiar manualmente.'); }
  };

  return (
    <section aria-labelledby="finding-reports-title" className="min-h-0 flex-1 overflow-y-auto bg-slate-50 dark:bg-slate-900/40">
      <div className="mx-auto max-w-4xl px-4 py-6 sm:px-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 id="finding-reports-title" className="text-lg font-semibold text-slate-900 dark:text-slate-100">Relatos em linguagem leiga</h1>
            <p className="mt-2 text-sm leading-6 text-slate-500 dark:text-slate-400">Todos os relatos, na ordem em que foram reportados, incluindo os descartados e resolvidos. Cada relato tem até 1110 caracteres, incluindo título, arquivo, linha e solução recomendada.</p>
          </div>
          <button type="button" className="ui-button shrink-0" disabled={!ready || !analysis.findings.length} onClick={() => void copyAll()}>Copiar todos os relatos</button>
        </div>
        {copyMessage && <p role="status" className="mt-3 text-xs text-slate-500">{copyMessage}</p>}
        {!ready ? (
          <p role="status" className="mt-6 text-sm text-slate-500">{loading ? 'A análise está em andamento. Os relatos aparecerão após a preparação em linguagem leiga e a validação do limite de caracteres.' : 'Os relatos desta revisão ainda não foram preparados. Execute a análise novamente para concluir esta seção.'}</p>
        ) : !analysis.findings.length ? (
          <p className="mt-6 text-sm text-slate-500">Nenhum problema foi reportado nesta revisão.</p>
        ) : (
          <ol className="mt-6 space-y-5" aria-label="Todos os relatos reportados">
            {analysis.findings.map((finding, index) => {
              const number = index + 1;
              const status = session?.findingStates[finding.id]?.status ?? 'open';
              return (
                <li key={finding.id}>
                  <article className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-950">
                    <div className="mb-3 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                      <span>{finding.id}</span><span>· {SEVERITY[finding.severity]}</span><span>· {finding.source === 'tool' ? `Ferramenta: ${finding.toolName ?? 'verificação local'}` : 'IA'}</span><span>· {STATUS[status]}</span>
                      <span className="ml-auto tabular-nums" aria-label="Caracteres do relato">{formatFindingReport(finding, number).length}/1110 caracteres</span>
                    </div>
                    <h2 className="break-words text-base font-semibold text-slate-900 dark:text-slate-100">{number}. {finding.title}</h2>
                    <p className="mt-1 break-all font-mono text-xs text-slate-500">Arquivo: {finding.filePath}:{finding.lineNumber}</p>
                    <p className="mt-4 whitespace-pre-wrap break-words text-sm leading-7 text-slate-700 dark:text-slate-300">{finding.explanation}</p>
                    <p className="mt-4 whitespace-pre-wrap break-words text-sm leading-7 text-slate-700 dark:text-slate-300"><strong className="text-slate-900 dark:text-slate-100">Solução recomendada: </strong>{finding.suggestion}</p>
                    <button type="button" onClick={() => onJumpToFile(finding.filePath, finding.lineNumber)} className="ui-button mt-4">Ver no código{finding.lineSide === 'old' ? ' (linha removida)' : ''}</button>
                  </article>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </section>
  );
}
