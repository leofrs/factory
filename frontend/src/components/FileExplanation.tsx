import React, { useState } from 'react';
import { CheckCircle2, Copy, Download, Lightbulb, Terminal, Wrench } from 'lucide-react';
import type { ReviewAnalysis, ReviewSessionState } from '../types/review';
import { fileRemediationPrompt } from '../utils/fileRemediationPrompt';

interface Props {
  analysis: ReviewAnalysis;
  filePath: string;
  repoPath: string;
  session: ReviewSessionState | null;
  loading: boolean;
  onJumpToLine: (line: number) => void;
}

const severity = { critical: 'Crítico', high: 'Alto', medium: 'Médio', low: 'Baixo' };
const statusLabel = { open: 'Aberto', accepted: 'Aceito', dismissed: 'Descartado', resolved: 'Resolvido' };

export function FileExplanation({ analysis, filePath, repoPath, session, loading, onJumpToLine }: Props) {
  const [tab, setTab] = useState<'explanation' | 'prompt'>('explanation');
  const [copyStatus, setCopyStatus] = useState('');
  const findings = analysis.findings.filter(finding => finding.filePath === filePath);
  const units = analysis.contextUnits.filter(unit => unit.filePath === filePath);
  const ready = analysis.findingReportsReady === true && !loading;
  const prompt = ready ? fileRemediationPrompt(analysis, filePath, repoPath, session) : '';
  const copy = async () => {
    try { await navigator.clipboard.writeText(prompt); setCopyStatus('Prompt copiado. Envie ao seu agente de IA.'); }
    catch { setCopyStatus('Não foi possível copiar. Selecione o texto ou baixe o arquivo .md.'); }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([prompt], { type: 'text/markdown;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `correcao-${filePath.split('/').pop()}-${analysis.id}.md`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return <div className="flex min-h-0 flex-1 flex-col">
    <div className="shrink-0 border-b border-slate-200 bg-slate-50/60 p-3 dark:border-slate-800 dark:bg-slate-900/50">
      <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Arquivo selecionado</p>
      <p className="mt-1 break-all font-mono text-xs leading-5 text-slate-700 dark:text-slate-300">{filePath || 'Selecione um arquivo à esquerda'}</p>
      <div className="mt-3 flex gap-1 rounded-lg bg-slate-200/60 p-1 dark:bg-slate-800" role="group" aria-label="Detalhes do arquivo">
        <button type="button" aria-pressed={tab === 'explanation'} onClick={() => setTab('explanation')} className={`flex min-h-8 flex-1 items-center justify-center gap-1.5 rounded-md text-[11px] font-medium ${tab === 'explanation' ? 'bg-white text-indigo-700 shadow-sm dark:bg-slate-950 dark:text-indigo-300' : 'text-slate-500'}`}><Lightbulb className="h-3.5 w-3.5" />Explicação e solução</button>
        <button type="button" aria-pressed={tab === 'prompt'} onClick={() => setTab('prompt')} className={`flex min-h-8 flex-1 items-center justify-center gap-1.5 rounded-md text-[11px] font-medium ${tab === 'prompt' ? 'bg-white text-indigo-700 shadow-sm dark:bg-slate-950 dark:text-indigo-300' : 'text-slate-500'}`}><Terminal className="h-3.5 w-3.5" />Prompt de IA</button>
      </div>
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto p-4">
      {!filePath ? <p className="text-xs leading-6 text-slate-500">Selecione um arquivo para ver a explicação e a correção proposta.</p> : !ready ? <p role="status" className="text-xs leading-6 text-slate-500">{loading ? 'Preparando as explicações em linguagem leiga e as soluções propostas...' : 'Execute a análise novamente para preparar as explicações deste arquivo.'}</p> : tab === 'explanation' ? <div className="space-y-4">
        {units.length > 0 && <section className="space-y-2"><h3 className="text-xs font-semibold">O que este arquivo faz</h3>{units.map(unit => <p key={unit.id} className="text-xs leading-6 text-slate-600 dark:text-slate-400">{unit.summary}</p>)}</section>}
        {!findings.length ? <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-xs leading-6 text-emerald-800 dark:border-emerald-500/20 dark:bg-emerald-500/5 dark:text-emerald-300"><CheckCircle2 className="mb-2 h-5 w-5" />Nenhum problema foi reportado neste arquivo. Não há correção proposta para ele.</div> : <>
          <p className="text-[11px] text-slate-500">{findings.length} {findings.length === 1 ? 'achado neste arquivo' : 'achados neste arquivo'}</p>
          {findings.map(finding => <article key={finding.id} className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800">
            <div className="border-b border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-900/60"><div className="flex flex-wrap gap-2 text-[10px] text-slate-500"><span className="font-semibold text-amber-700 dark:text-amber-300">{severity[finding.severity]}</span><span>{finding.id}</span><span>{statusLabel[session?.findingStates[finding.id]?.status ?? 'open']}</span></div><h3 className="mt-2 break-words text-sm font-semibold leading-5">{finding.title}</h3><button type="button" onClick={() => onJumpToLine(finding.lineNumber)} className="mt-1 text-[11px] text-indigo-600 underline underline-offset-2 dark:text-indigo-400">Ver linha {finding.lineNumber}{finding.lineSide === 'old' ? ' (removida)' : ''}</button></div>
            <div className="space-y-4 p-3"><div><h4 className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-800 dark:text-slate-200"><Lightbulb className="h-3.5 w-3.5 text-amber-500" />Explicação em linguagem leiga</h4><p className="mt-2 whitespace-pre-wrap break-words text-xs leading-6 text-slate-600 dark:text-slate-400">{finding.explanation}</p></div><div className="rounded-lg bg-indigo-50 p-3 dark:bg-indigo-500/5"><h4 className="flex items-center gap-1.5 text-[11px] font-semibold text-indigo-800 dark:text-indigo-300"><Wrench className="h-3.5 w-3.5" />Solução de correção proposta</h4><p className="mt-2 whitespace-pre-wrap break-words text-xs leading-6 text-slate-700 dark:text-slate-300">{finding.suggestion}</p></div></div>
          </article>)}
          <button type="button" onClick={() => setTab('prompt')} className="ui-button w-full"><Terminal className="h-4 w-4" />Ver prompt para corrigir este arquivo</button>
        </>}
      </div> : <section aria-labelledby="file-prompt-title" className="space-y-3">
        <h3 id="file-prompt-title" className="text-sm font-semibold">Prompt para o agente de IA</h3>
        <p className="text-xs leading-6 text-slate-500">Copie e envie ao seu agente para aplicar as correções propostas neste arquivo. Inclui apenas achados abertos ou aceitos.</p>
        {prompt ? <><div className="flex flex-wrap gap-2"><button type="button" className="ui-button" onClick={() => void copy()}><Copy className="h-3.5 w-3.5" />Copiar prompt</button><button type="button" className="ui-button" onClick={download}><Download className="h-3.5 w-3.5" />Baixar .md</button></div><textarea readOnly aria-label="Prompt de correção do arquivo" value={prompt} className="min-h-80 w-full resize-y rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-[11px] leading-5 text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300" /><p role="status" className="text-xs leading-5 text-slate-500">{copyStatus}</p></> : <p role="status" className="rounded-lg border border-slate-200 p-3 text-xs leading-6 text-slate-500 dark:border-slate-800">Nenhum achado pendente de correção neste arquivo.</p>}
      </section>}
    </div>
  </div>;
}
