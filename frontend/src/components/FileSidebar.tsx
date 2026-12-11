import React, { useMemo, useState } from 'react';
import { ChevronDown, FileCode2, Search } from 'lucide-react';
import type { ReviewAnalysis, ReviewSessionState } from '../types/review';

interface Props {
  analysis: ReviewAnalysis;
  selectedFilePath: string;
  session: ReviewSessionState | null;
  onSelectFile: (path: string) => void;
  onToggleReviewed: (path: string, reviewed: boolean) => void;
}

export function FileSidebar({ analysis, selectedFilePath, session, onSelectFile, onToggleReviewed }: Props) {
  const [query, setQuery] = useState('');
  const groups = useMemo(() => {
    const assigned = new Set<string>();
    const result = analysis.layers.map(layer => ({
      id: layer.id,
      title: layer.title,
      files: analysis.files.filter(file => {
        if (!layer.files.includes(file.filePath) || assigned.has(file.filePath)) return false;
        assigned.add(file.filePath);
        return true;
      }),
    }));
    result.push({ id: 'ungrouped', title: 'Outros arquivos', files: analysis.files.filter(file => !assigned.has(file.filePath)) });
    return result.map(group => ({ ...group, files: group.files.filter(file => file.filePath.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())) })).filter(group => group.files.length);
  }, [analysis.files, analysis.layers, query]);
  const reviewed = analysis.files.filter(file => session?.reviewedFiles[file.filePath]).length;

  return <nav aria-label="Arquivos da revisão" className="flex min-w-0 flex-col">
    <div className="space-y-3 border-b border-slate-200 p-3 dark:border-slate-800">
      <label className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 dark:border-slate-800 dark:bg-slate-900">
        <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" />
        <input type="search" value={query} onChange={event => setQuery(event.target.value)} aria-label="Buscar arquivo" placeholder="Buscar arquivo..." className="min-h-9 min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-slate-400" />
      </label>
      <div className="flex items-center justify-between text-[11px] text-slate-500"><span>{analysis.files.length} arquivos</span><span>{reviewed} revisados</span></div>
      <progress aria-label="Progresso da revisão de arquivos" value={reviewed} max={Math.max(1, analysis.files.length)} className="block h-1 w-full overflow-hidden rounded-full accent-indigo-500" />
    </div>
    <div className="space-y-2 p-2">
      {!groups.length && <p role="status" className="p-3 text-xs leading-6 text-slate-500">Nenhum arquivo encontrado.</p>}
      {groups.map(group => <details key={group.id} open className="group">
        <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-2 py-2 text-[11px] font-semibold text-slate-500 hover:bg-slate-50 dark:hover:bg-slate-900"><ChevronDown className="h-3 w-3 shrink-0 -rotate-90 transition-transform group-open:rotate-0" /><span className="min-w-0 flex-1 break-words">{group.title}</span><span className="font-normal tabular-nums">{group.files.length}</span></summary>
        <ul className="space-y-1">
          {group.files.map(file => {
            const active = file.filePath === selectedFilePath;
            const filename = file.filePath.split('/').pop();
            const directory = file.filePath.includes('/') ? file.filePath.slice(0, file.filePath.lastIndexOf('/')) : '';
            const pending = analysis.findings.filter(finding => finding.filePath === file.filePath && !['dismissed', 'resolved'].includes(session?.findingStates[finding.id]?.status ?? 'open')).length;
            return <li key={file.filePath} className={`flex items-center gap-1 rounded-lg border pr-2 ${active ? 'border-indigo-200 bg-indigo-50 dark:border-indigo-500/30 dark:bg-indigo-500/10' : 'border-transparent hover:bg-slate-50 dark:hover:bg-slate-900'}`}>
              <button type="button" onClick={() => onSelectFile(file.filePath)} aria-current={active ? 'page' : undefined} title={file.filePath} className="flex min-w-0 flex-1 items-center gap-2 px-2 py-2.5 text-left">
                <FileCode2 className={`h-4 w-4 shrink-0 ${active ? 'text-indigo-500' : 'text-slate-400'}`} />
                <span className="min-w-0 flex-1"><span className={`block truncate text-xs ${active ? 'font-semibold text-indigo-800 dark:text-indigo-200' : 'text-slate-700 dark:text-slate-300'}`}>{filename}</span>{directory && <span className="mt-0.5 block truncate text-[10px] text-slate-500">{directory}</span>}<span className="mt-1 flex gap-2 text-[10px] tabular-nums">{file.isReviewReference ? <span className="text-slate-500">Referência citada · sem alterações</span> : <><span className="text-emerald-700 dark:text-emerald-400">+{file.additions}</span><span className="text-rose-600 dark:text-rose-400">−{file.deletions}</span></>}</span></span>
                {pending > 0 && <span aria-label={`${pending} achados pendentes`} className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-500/15 dark:text-amber-300">{pending}</span>}
              </button>
              <input type="checkbox" checked={Boolean(session?.reviewedFiles[file.filePath])} onChange={event => onToggleReviewed(file.filePath, event.target.checked)} aria-label={`Revisado: ${file.filePath}`} title="Marcar como revisado" className="h-3.5 w-3.5 shrink-0 cursor-pointer accent-indigo-600" />
            </li>;
          })}
        </ul>
      </details>)}
    </div>
  </nav>;
}
