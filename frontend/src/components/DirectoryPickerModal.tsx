import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowUp,
  Check,
  Eye,
  EyeOff,
  Folder,
  FolderGit2,
  Home,
  Loader2,
  Search,
  X,
} from 'lucide-react';
import { DirectoryListResponse } from '../types/review';
import { listDirectories } from '../services/api';

interface DirectoryPickerModalProps {
  isOpen: boolean;
  initialPath: string;
  onClose: () => void;
  onSelect: (selectedPath: string) => void;
}

export const DirectoryPickerModal: React.FC<DirectoryPickerModalProps> = ({
  isOpen,
  initialPath,
  onClose,
  onSelect,
}) => {
  const [data, setData] = useState<DirectoryListResponse | null>(null);
  const [pathInput, setPathInput] = useState('');
  const [filter, setFilter] = useState('');
  const [showHidden, setShowHidden] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadDir = async (dir?: string, hidden = showHidden, allowFallbackHome = false) => {
    setLoading(true);
    setError(null);
    try {
      const res = await listDirectories(dir, hidden);
      setData(res);
      setPathInput(res.currentPath);
      setFilter('');
    } catch (err) {
      if (allowFallbackHome && dir) {
        try {
          const homeRes = await listDirectories(undefined, hidden);
          setData(homeRes);
          setPathInput(homeRes.currentPath);
          setFilter('');
          return;
        } catch {
          // fall through to original error
        }
      }
      setError(err instanceof Error ? err.message : 'Erro ao carregar diretório.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    loadDir(initialPath || undefined, showHidden, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const filteredEntries = useMemo(() => {
    if (!data) return [];
    const q = filter.trim().toLowerCase();
    if (!q) return data.entries;
    return data.entries.filter((entry) => entry.name.toLowerCase().includes(q));
  }, [data, filter]);

  if (!isOpen) return null;

  const handleToggleHidden = () => {
    const next = !showHidden;
    setShowHidden(next);
    loadDir(data?.currentPath || pathInput || undefined, next, false);
  };

  const handlePathSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    loadDir(pathInput, showHidden, false);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 dark:bg-slate-950/80 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 shadow-2xl flex flex-col max-h-[82vh] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <FolderGit2 className="w-4 h-4 text-indigo-700 dark:text-indigo-400" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Selecionar Diretório do Repositório</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition"
            title="Fechar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Navigation bar */}
        <div className="px-4 py-3 border-b border-slate-200/80 dark:border-slate-800/80 bg-white/60 dark:bg-slate-950/60 space-y-2">
          <form onSubmit={handlePathSubmit} className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => loadDir(data?.homePath, showHidden, false)}
              disabled={loading}
              className="p-1.5 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:border-slate-300 dark:hover:border-slate-700 disabled:opacity-40 transition"
              title="Pasta inicial (Home)"
            >
              <Home className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => data?.parentPath && loadDir(data.parentPath, showHidden, false)}
              disabled={loading || !data?.parentPath}
              className="p-1.5 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:border-slate-300 dark:hover:border-slate-700 disabled:opacity-40 transition"
              title="Pasta anterior"
            >
              <ArrowUp className="w-4 h-4" />
            </button>
            <input
              type="text"
              value={pathInput}
              onChange={(e) => setPathInput(e.target.value)}
              placeholder="/caminho/para/repositorio"
              className="flex-1 bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg px-3 py-1.5 text-xs font-mono text-slate-800 dark:text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
            />
            <button
              type="submit"
              disabled={loading}
              className="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-medium text-slate-800 dark:text-slate-200 transition"
            >
              Ir
            </button>
          </form>

          <div className="flex items-center justify-between gap-2">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filtrar pastas neste diretório..."
                className="w-full bg-slate-50/80 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800 rounded-lg pl-8 pr-3 py-1 text-xs text-slate-800 dark:text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
              />
            </div>
            <button
              type="button"
              onClick={handleToggleHidden}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs border transition ${
                showHidden
                  ? 'bg-indigo-500/15 text-indigo-800 dark:text-indigo-300 border-indigo-500/40'
                  : 'bg-slate-50 dark:bg-slate-900 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-800 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
              title="Mostrar ou ocultar pastas que começam com ponto"
            >
              {showHidden ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
              Ocultas
            </button>
          </div>
        </div>

        {/* Directory list */}
        <div className="flex-1 overflow-y-auto p-3 min-h-[260px]">
          {error && (
            <div className="mb-2 px-3 py-2 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-900 dark:text-rose-200 text-xs">
              {error}
            </div>
          )}

          {loading ? (
            <div className="h-56 flex items-center justify-center gap-2 text-slate-600 dark:text-slate-400 text-xs">
              <Loader2 className="w-4 h-4 animate-spin text-indigo-700 dark:text-indigo-400" />
              Carregando diretórios...
            </div>
          ) : filteredEntries.length === 0 ? (
            <div className="h-56 flex items-center justify-center text-slate-500 text-xs">
              Nenhuma subpasta encontrada neste diretório.
            </div>
          ) : (
            <div className="space-y-1">
              {filteredEntries.map((entry) => (
                <div
                  key={entry.path}
                  className="group flex items-center justify-between gap-2 px-3 py-2 rounded-lg hover:bg-slate-100/70 dark:hover:bg-slate-800/70 border border-transparent hover:border-slate-300/80 dark:hover:border-slate-700/80 transition"
                >
                  <button
                    type="button"
                    onClick={() => loadDir(entry.path, showHidden, false)}
                    className="flex items-center gap-2.5 min-w-0 flex-1 text-left"
                  >
                    {entry.isGitRepo ? (
                      <FolderGit2 className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
                    ) : (
                      <Folder className="w-4 h-4 text-indigo-700/80 dark:text-indigo-400/80 shrink-0" />
                    )}
                    <span className="text-xs text-slate-800 dark:text-slate-200 truncate font-medium">
                      {entry.name}
                    </span>
                    {entry.isGitRepo && (
                      <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border border-emerald-500/30 shrink-0">
                        Git
                      </span>
                    )}
                  </button>

                  {entry.isGitRepo && (
                    <button
                      type="button"
                      onClick={() => {
                        onSelect(entry.path);
                        onClose();
                      }}
                      className="px-2.5 py-1 rounded-md bg-emerald-600/20 hover:bg-emerald-600 text-emerald-800 dark:text-emerald-300 hover:text-white border border-emerald-500/30 text-[11px] font-medium transition shrink-0"
                    >
                      Selecionar
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 bg-white/60 dark:bg-slate-950/60 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            {data?.isGitRepo ? (
              <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border border-emerald-500/30 shrink-0">
                Repositório Git
              </span>
            ) : (
              <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 shrink-0">
                Pasta comum
              </span>
            )}
            <span className="text-xs font-mono text-slate-600 dark:text-slate-400 truncate">
              {data?.currentPath || ''}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 transition"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={!data?.currentPath}
              onClick={() => {
                if (data?.currentPath) {
                  onSelect(data.currentPath);
                  onClose();
                }
              }}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-xs font-semibold text-white transition"
            >
              <Check className="w-3.5 h-3.5" />
              Selecionar esta pasta
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
