import React, { useEffect, useRef, useState } from 'react';
import { Copy, Download, Loader2, RefreshCw, X } from 'lucide-react';
import type { CliProvider, RemediationPlanResponse, ReviewAnalysis, ReviewSessionState } from '../types/review';
import { generateRemediationPrompt } from '../services/api';
import { remediationScope } from '../utils/remediationScope';
import { MarkdownContent } from './MarkdownContent';

interface Props {
  isOpen: boolean; onClose: () => void; analysis: ReviewAnalysis; session: ReviewSessionState | null;
  repoPath: string; cliProvider: CliProvider; customCliCommand?: string;
}

export function RemediationPromptModal({ isOpen, onClose, analysis, session, repoPath, cliProvider, customCliCommand }: Props) {
  const scope = remediationScope(analysis, session);
  const identity = JSON.stringify([analysis.id, repoPath, cliProvider, customCliCommand, scope.fingerprint]);
  const activeIdentity = useRef(identity);
  activeIdentity.current = identity;
  const [result, setResult] = useState<{ identity: string; data: RemediationPlanResponse } | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [copyStatus, setCopyStatus] = useState('');
  const [retry, setRetry] = useState(0);
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!isOpen) return;
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.focus();
    return () => previous?.focus();
  }, [isOpen]);
  useEffect(() => {
    setResult(null); setError(''); setCopyStatus('');
    if (!isOpen || !scope.findingIds.length) { setLoading(false); return; }
    const controller = new AbortController();
    setLoading(true);
    generateRemediationPrompt(analysis.id, { repoPath, cliProvider, customCliCommand, triageFingerprint: scope.fingerprint }, controller.signal)
      .then(data => {
        if (!controller.signal.aborted && activeIdentity.current === identity) setResult({ identity, data });
      })
      .catch(err => { if (!controller.signal.aborted && activeIdentity.current === identity) setError(err instanceof Error ? err.message : 'Falha ao gerar prompt.'); })
      .finally(() => { if (!controller.signal.aborted && activeIdentity.current === identity) setLoading(false); });
    return () => controller.abort();
  }, [isOpen, identity, retry]);

  if (!isOpen) return null;
  const markdown = result?.identity === identity && result.data.triageFingerprint === scope.fingerprint && result.data.analysisId === analysis.id ? result.data.markdown : '';
  const copy = async () => {
    try { await navigator.clipboard.writeText(markdown); setCopyStatus('Prompt copiado'); }
    catch { setCopyStatus('Não foi possível copiar. Use Baixar .md.'); }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }));
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = `prompt-correcao-${analysis.id}.md`; anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="remediation-title" className="flex max-h-[90vh] w-full max-w-4xl flex-col rounded-xl border border-slate-200 bg-white shadow-xl outline-none dark:border-slate-700 dark:bg-slate-950" onKeyDown={event => {
      if (event.key === 'Escape') onClose();
      if (event.key === 'Tab') {
        const controls = dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], [tabindex="0"]');
        if (!controls?.length) return;
        const first = controls[0], last = controls[controls.length - 1];
        if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    }}>
      <div className="flex items-start justify-between gap-3 border-b border-slate-200 p-4 dark:border-slate-800">
        <div><h2 id="remediation-title" className="font-semibold">Prompt de correção</h2><p className="mt-1 text-xs text-slate-500">{analysis.reviewIncomplete ? 'Achados convertidos' : 'Toda a revisão'} · {scope.findingIds.length} achados abertos ou aceitos · {scope.findingIds.join(', ') || 'nenhum pendente'}</p><p className="mt-1 text-xs text-slate-500">Copie o prompt e envie ao agente executor da CLI.</p>{analysis.reviewIncomplete && <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">Há pontos sem conversão. Consulte o relatório original antes de concluir as correções.</p>}</div>
        <button type="button" className="ui-icon-button" aria-label="Fechar prompt de correção" onClick={onClose}><X className="h-4 w-4" /></button>
      </div>
      <div className="min-h-0 overflow-y-auto p-5 text-sm" aria-busy={loading}>
        {loading && <p role="status" className="flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" />Gerando prompt com as evidências da revisão...</p>}
        {!scope.findingIds.length && <p>Nenhum achado pendente de correção nesta revisão.</p>}
        {error && <div role="alert"><p className="text-rose-700 dark:text-rose-300">{error}</p><button type="button" className="ui-button mt-3" onClick={() => setRetry(value => value + 1)}><RefreshCw className="h-4 w-4" />Tentar novamente</button></div>}
        {markdown && <MarkdownContent content={markdown} />}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 p-3 dark:border-slate-800">
        <span role="status" className="mr-auto text-xs text-slate-500">{copyStatus || (result?.data.fromCache ? 'Prompt recuperado do cache desta revisão' : '')}</span>
        <button type="button" disabled={!markdown || loading} onClick={copy} className="ui-button"><Copy className="h-4 w-4" />Copiar prompt</button>
        <button type="button" disabled={!markdown || loading} onClick={download} className="ui-button"><Download className="h-4 w-4" />Baixar .md</button>
      </div>
    </div>
  </div>;
}
