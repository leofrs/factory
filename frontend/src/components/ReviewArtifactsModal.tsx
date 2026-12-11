import React, { useEffect, useRef, useState } from 'react';
import { Copy, Download, X } from 'lucide-react';
import type { ReviewArtifact } from '../types/review';
import { MarkdownContent } from './MarkdownContent';

interface Props { isOpen: boolean; onClose: () => void; artifacts: ReviewArtifact[] }

export function ReviewArtifactsModal({ isOpen, onClose, artifacts }: Props) {
  const [selectedName, setSelectedName] = useState('review-original.md');
  const [showSource, setShowSource] = useState(false);
  const [status, setStatus] = useState('');
  const dialog = useRef<HTMLDivElement>(null);
  const selected = artifacts.find(item => item.name === selectedName) ?? artifacts[0];
  useEffect(() => {
    if (!isOpen) return;
    setStatus('');
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.focus();
    return () => previous?.focus();
  }, [isOpen]);
  if (!isOpen) return null;
  const copy = async () => {
    if (!selected) return;
    try { await navigator.clipboard.writeText(selected.content); setStatus('Conteúdo copiado'); }
    catch { setStatus('Não foi possível copiar. Use Baixar arquivo.'); }
  };
  const download = () => {
    if (!selected) return;
    const url = URL.createObjectURL(new Blob([selected.content], { type: 'text/plain;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url; anchor.download = selected.name; anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="review-artifacts-title" className="flex max-h-[90vh] w-full max-w-5xl flex-col rounded-xl border border-slate-200 bg-white shadow-xl outline-none dark:border-slate-700 dark:bg-slate-950" onKeyDown={event => {
      if (event.key === 'Escape') onClose();
      if (event.key !== 'Tab') return;
      const controls = dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), select, a[href], [tabindex="0"]');
      if (!controls?.length) return;
      const first = controls[0], last = controls[controls.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialog.current)) { event.preventDefault(); first.focus(); }
    }}>
      <div className="flex items-start justify-between gap-3 border-b border-slate-200 p-4 dark:border-slate-800">
        <div><h2 id="review-artifacts-title" className="font-semibold">Arquivos da revisão · Claude Code</h2><p className="mt-1 text-xs text-slate-500">Consulte o retorno original do /code-review, a comparação e o prompt usado para preparar a exibição.</p></div>
        <button type="button" className="ui-icon-button" aria-label="Fechar arquivos da revisão" onClick={onClose}><X className="h-4 w-4" /></button>
      </div>
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 p-3 dark:border-slate-800">
        <label htmlFor="review-artifact" className="field-label">Arquivo</label>
        <select id="review-artifact" value={selected?.name ?? ''} onChange={event => { setSelectedName(event.target.value); setStatus(''); }} className="ui-field min-w-0 flex-1">
          {artifacts.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}
        </select>
        {selected?.language === 'markdown' && <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={showSource} onChange={event => setShowSource(event.target.checked)} />Ver texto original</label>}
      </div>
      <div className="min-h-0 overflow-auto p-5 text-sm">
        {!selected ? <p>Nenhum arquivo disponível nesta revisão.</p> : selected.language === 'markdown' && !showSource ? <MarkdownContent content={selected.content} /> : <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-6">{selected.content}</pre>}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 p-3 dark:border-slate-800">
        <span role="status" className="mr-auto text-xs text-slate-500">{status}</span>
        <button type="button" disabled={!selected} onClick={copy} className="ui-button"><Copy className="h-4 w-4" />Copiar conteúdo</button>
        <button type="button" disabled={!selected} onClick={download} className="ui-button"><Download className="h-4 w-4" />Baixar arquivo</button>
      </div>
    </div>
  </div>;
}
