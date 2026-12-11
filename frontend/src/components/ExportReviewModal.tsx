import React, { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  GitPullRequest,
  Loader2,
  Send,
  X,
  AlertTriangle,
} from 'lucide-react';
import type {
  GitHubCliStatus,
  ReviewAnalysis,
  ReviewSessionState,
  ReviewVerdict,
} from '../types/review';
import { fetchGitHubExportStatus, publishGitHubReview } from '../services/api';
import { generateReviewMarkdown } from '../utils/exportReview';

interface ExportReviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  analysis: ReviewAnalysis;
  session: ReviewSessionState | null;
  effectiveVerdict?: ReviewVerdict;
  repoPath: string;
}

type PrReviewEvent = 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES';

function defaultEventForVerdict(verdict?: ReviewVerdict): PrReviewEvent {
  if (!verdict) return 'COMMENT';
  if (verdict.decision === 'approve') return 'APPROVE';
  if (verdict.decision === 'request_changes') return 'REQUEST_CHANGES';
  return 'COMMENT';
}

export const ExportReviewModal: React.FC<ExportReviewModalProps> = ({
  isOpen,
  onClose,
  analysis,
  session,
  effectiveVerdict,
  repoPath,
}) => {
  const [markdown, setMarkdown] = useState('');
  const [copied, setCopied] = useState(false);

  const [ghStatus, setGhStatus] = useState<GitHubCliStatus | null>(null);
  const [ghLoading, setGhLoading] = useState(false);
  const [ghError, setGhError] = useState<string | null>(null);

  const [reviewEvent, setReviewEvent] = useState<PrReviewEvent>('COMMENT');
  const [confirmed, setConfirmed] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [publishResult, setPublishResult] = useState<{ message: string; prUrl?: string } | null>(
    null
  );
  const [publishError, setPublishError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setMarkdown(generateReviewMarkdown(analysis, session, effectiveVerdict));
    setCopied(false);
    setReviewEvent(defaultEventForVerdict(effectiveVerdict ?? analysis.verdict));
    setConfirmed(false);
    setPublishResult(null);
    setPublishError(null);
  }, [isOpen, analysis, session, effectiveVerdict]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen || !repoPath.trim()) {
      setGhStatus(null);
      return;
    }

    const controller = new AbortController();
    setGhLoading(true);
    setGhError(null);

    fetchGitHubExportStatus(analysis.id, repoPath, controller.signal)
      .then((status) => {
        if (!controller.signal.aborted) {
          setGhStatus(status);
        }
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setGhError(err instanceof Error ? err.message : 'Falha ao verificar status do gh CLI.');
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setGhLoading(false);
        }
      });

    return () => controller.abort();
  }, [isOpen, analysis.id, repoPath]);

  if (!isOpen) return null;

  const handleCopyMarkdown = async () => {
    try {
      await navigator.clipboard.writeText(markdown);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignora erro de clipboard
    }
  };

  const handleDownloadMarkdown = () => {
    const safeRepoName = analysis.repoName.replace(/[^a-zA-Z0-9._-]+/g, '-');
    const fileName = `${safeRepoName || 'review'}-${analysis.id}.md`;
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handlePublishToGitHub = async () => {
    if (!confirmed || !markdown.trim() || publishing) return;
    setPublishing(true);
    setPublishError(null);
    setPublishResult(null);
    try {
      const res = await publishGitHubReview(analysis.id, {
        repoPath,
        body: markdown,
        event: reviewEvent,
        confirmed: true,
      });
      setPublishResult({ message: res.message, prUrl: res.prUrl });
      setConfirmed(false);
    } catch (err) {
      setPublishError(
        err instanceof Error ? err.message : 'Falha ao publicar review no GitHub.'
      );
    } finally {
      setPublishing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-review-modal-title"
    >
      <div className="w-full max-w-4xl max-h-[90vh] rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-900/70">
          <div>
            <h2
              id="export-review-modal-title"
              className="text-sm font-bold text-slate-900 dark:text-white"
            >
              Exportar Review — {analysis.repoName}
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Pré-visualize, edite, copie ou baixe o resumo estruturado em Markdown (achados
              descartados já foram omitidos).
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 transition"
            aria-label="Fechar modal de exportação"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="export-markdown-preview"
                className="text-xs font-semibold text-slate-700 dark:text-slate-300"
              >
                Markdown do Review (editável antes de exportar)
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleCopyMarkdown}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-indigo-600 hover:bg-indigo-500 text-white transition shadow-sm"
                >
                  {copied ? (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      Copiado!
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      Copiar Markdown
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleDownloadMarkdown}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 transition"
                >
                  <Download className="w-3.5 h-3.5" />
                  Baixar .md
                </button>
              </div>
            </div>

            <textarea
              id="export-markdown-preview"
              value={markdown}
              onChange={(e) => setMarkdown(e.target.value)}
              rows={15}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/80 p-3 font-mono text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>

          {/* Seção opcional GitHub CLI */}
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/40 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <GitPullRequest className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                <h3 className="text-xs font-bold text-slate-800 dark:text-slate-200">
                  Publicar no PR via GitHub CLI (gh)
                </h3>
              </div>
              {ghLoading && (
                <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-500">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Detectando PR...
                </span>
              )}
            </div>

            {ghError && (
              <p className="text-xs text-rose-700 dark:text-rose-300">{ghError}</p>
            )}

            {!ghLoading && ghStatus && !ghStatus.installed && (
              <p className="text-xs text-slate-600 dark:text-slate-400">
                GitHub CLI (<code className="font-mono">gh</code>) não detectado no PATH local.
                Use os botões acima para copiar ou baixar o Markdown manualmente.
              </p>
            )}

            {!ghLoading && ghStatus && ghStatus.installed && !ghStatus.authenticated && (
              <p className="text-xs text-amber-800 dark:text-amber-300">
                <code className="font-mono">gh</code> instalado, mas não autenticado. Execute{' '}
                <code className="font-mono">gh auth login</code> no terminal para habilitar o
                envio direto.
              </p>
            )}

            {!ghLoading &&
              ghStatus &&
              ghStatus.installed &&
              ghStatus.authenticated &&
              !ghStatus.hasOpenPr && (
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  Nenhum Pull Request aberto detectado para a branch atual deste repositório.
                </p>
              )}

            {!ghLoading && ghStatus?.hasOpenPr && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-500/30 bg-indigo-50/70 dark:bg-indigo-950/30 px-3 py-2 text-xs">
                  <div className="text-slate-800 dark:text-slate-200">
                    <strong>PR #{ghStatus.prNumber}</strong>
                    {ghStatus.prTitle ? ` — ${ghStatus.prTitle}` : ''}
                  </div>
                  {ghStatus.prUrl && (
                    <a
                      href={ghStatus.prUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-indigo-700 dark:text-indigo-300 hover:underline font-medium"
                    >
                      Abrir no GitHub
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Tipo de review:
                  </label>
                  <select
                    value={reviewEvent}
                    onChange={(e) => setReviewEvent(e.target.value as PrReviewEvent)}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
                  >
                    <option value="COMMENT">COMMENT (Comentar)</option>
                    <option value="APPROVE">APPROVE (Aprovar)</option>
                    <option value="REQUEST_CHANGES">
                      REQUEST_CHANGES (Solicitar alterações)
                    </option>
                  </select>
                </div>

                <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={(e) => setConfirmed(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 dark:border-slate-700 text-indigo-600 focus:ring-indigo-500"
                  />
                  <span>
                    Confirmo que revisei o Markdown acima e desejo publicá-lo explicitamente no PR #
                    {ghStatus.prNumber} via <code className="font-mono">gh pr review</code>.
                  </span>
                </label>

                {publishError && (
                  <div className="flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs text-rose-900 dark:text-rose-200">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{publishError}</span>
                  </div>
                )}

                {publishResult && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-2 text-xs text-emerald-900 dark:text-emerald-200">
                    <span className="inline-flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      {publishResult.message}
                    </span>
                    {(publishResult.prUrl || ghStatus.prUrl) && (
                      <a
                        href={publishResult.prUrl || ghStatus.prUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 underline font-medium"
                      >
                        Ver PR
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}
                  </div>
                )}

                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={!confirmed || !markdown.trim() || publishing}
                    onClick={handlePublishToGitHub}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 text-white transition shadow-sm"
                  >
                    {publishing ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Publicando...
                      </>
                    ) : (
                      <>
                        <Send className="w-3.5 h-3.5" />
                        Publicar no PR #{ghStatus.prNumber}
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
