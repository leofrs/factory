import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ShieldAlert,
  AlertTriangle,
  Info,
  Copy,
  Check,
  Network,
  FileCode2,
  Lightbulb,
  Wrench,
  Sparkles,
  FileWarning,
  CheckCircle2,
  XCircle,
  ThumbsUp,
  MessageSquarePlus,
  Pencil,
  Trash2,
  Filter,
  ArrowDown,
  ChevronLeft,
  ChevronRight,
  Wand2,
  Loader2,
  AlertCircle,
} from 'lucide-react';
import {
  CodeFinding,
  ConfidenceLevel,
  DiffLine,
  FileDiff,
  FindingCategory,
  FindingTriageStatus,
  ReviewerNote,
  ReviewSessionState,
  Severity,
} from '../types/review';
import { partitionFileFindings } from '../utils/diffFindings';
import {
  type FindingFilterMode,
  filterFindingsByTriage,
  getFindingTriageStatus,
} from '../utils/reviewSession';

interface DiffViewerProps {
  file: FileDiff | undefined;
  files?: FileDiff[];
  onSelectFile?: (filePath: string) => void;
  reviewed?: boolean;
  onToggleReviewed?: (reviewed: boolean) => void;
  findings: CodeFinding[];
  highlightedLine: number | null;
  findingStates?: ReviewSessionState['findingStates'];
  notes?: ReviewerNote[];
  canApplyFix?: boolean;
  onSelectFindingForChat: (finding: CodeFinding) => void;
  onInspectInBlastRadius: (finding: CodeFinding) => void;
  onSetFindingTriage?: (findingId: string, status: FindingTriageStatus, reason?: string) => void;
  onApplyFix?: (
    finding: CodeFinding,
    expectedOriginalSnippet: string,
    replacementSnippet: string
  ) => Promise<void>;
  onAddNote?: (input: {
    filePath: string;
    lineNumber: number;
    lineSide?: 'old' | 'new';
    content: string;
  }) => void;
  onUpdateNote?: (id: string, content: string) => void;
  onDeleteNote?: (id: string) => void;
}

const severityConfig: Record<
  Severity,
  { badge: string; border: string; bg: string; label: string; icon: React.ReactNode }
> = {
  critical: {
    badge: 'bg-rose-500/20 text-rose-800 dark:text-rose-300 border-rose-500/40',
    border: 'border-rose-500/40',
    bg: 'bg-rose-50 dark:bg-rose-950/25',
    label: 'CRÍTICO',
    icon: <ShieldAlert className="w-4 h-4 text-rose-700 dark:text-rose-400" />,
  },
  high: {
    badge: 'bg-orange-500/20 text-orange-800 dark:text-orange-300 border-orange-500/40',
    border: 'border-orange-500/40',
    bg: 'bg-orange-50 dark:bg-orange-950/20',
    label: 'ALTO',
    icon: <AlertTriangle className="w-4 h-4 text-orange-700 dark:text-orange-400" />,
  },
  medium: {
    badge: 'bg-amber-500/20 text-amber-800 dark:text-amber-300 border-amber-500/40',
    border: 'border-amber-500/40',
    bg: 'bg-amber-50 dark:bg-amber-950/20',
    label: 'MÉDIO',
    icon: <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400" />,
  },
  low: {
    badge: 'bg-sky-500/20 text-sky-800 dark:text-sky-300 border-sky-500/40',
    border: 'border-sky-500/40',
    bg: 'bg-sky-50 dark:bg-sky-950/20',
    label: 'BAIXO',
    icon: <Info className="w-4 h-4 text-sky-700 dark:text-sky-400" />,
  },
};

const categoryLabel: Record<FindingCategory, string> = {
  security: 'Segurança',
  regression: 'Regressão',
  bug: 'Bug',
  performance: 'Performance',
  architecture: 'Arquitetura',
  privacy: 'Privacidade',
  testing: 'Testes',
  contract: 'Contrato',
  maintainability: 'Manutenibilidade',
};

const confidenceConfig: Record<ConfidenceLevel, { label: string; className: string }> = {
  high: {
    label: 'Confiança: Alta',
    className:
      'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/30',
  },
  medium: {
    label: 'Confiança: Média',
    className:
      'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30',
  },
  low: {
    label: 'Confiança: Baixa',
    className:
      'bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700',
  },
};

const FILTER_OPTIONS: Array<{ mode: FindingFilterMode; label: string }> = [
  { mode: 'all', label: 'Todos' },
  { mode: 'critical_high', label: 'Críticos & Altos' },
  { mode: 'tools_only', label: 'Só Ferramentas' },
  { mode: 'hide_dismissed', label: 'Ocultar descartados' },
];

function isNoteOnLine(file: FileDiff, line: DiffLine, note: ReviewerNote): boolean {
  if (note.lineSide === 'old' || file.status === 'deleted') {
    return line.type !== 'add' && line.oldLineNumber === note.lineNumber;
  }
  return line.type !== 'remove' && line.newLineNumber === note.lineNumber;
}

function extractExpectedSnippetAroundFinding(file: FileDiff, finding: CodeFinding): string {
  const activeLines = file.lines.filter(
    (line) => line.type !== 'header' && line.type !== 'remove' && line.newLineNumber !== undefined
  );

  if (activeLines.length > 0) {
    let targetIdx = activeLines.findIndex((line) => line.newLineNumber === finding.lineNumber);
    if (targetIdx === -1) {
      let bestDist = Infinity;
      for (let i = 0; i < activeLines.length; i++) {
        const dist = Math.abs((activeLines[i].newLineNumber ?? 0) - finding.lineNumber);
        if (dist < bestDist) {
          bestDist = dist;
          targetIdx = i;
        }
      }
    }
    if (targetIdx !== -1) {
      const start = Math.max(0, targetIdx - 1);
      const end = Math.min(activeLines.length, targetIdx + 2);
      return activeLines
        .slice(start, end)
        .map((line) => line.content)
        .join('\n');
    }
  }

  const fallbackIdx = file.lines.findIndex(
    (line) =>
      line.type !== 'header' &&
      (line.newLineNumber === finding.lineNumber || line.oldLineNumber === finding.lineNumber)
  );
  if (fallbackIdx === -1) return '';
  const start = Math.max(0, fallbackIdx - 1);
  const end = Math.min(file.lines.length, fallbackIdx + 2);
  return file.lines
    .slice(start, end)
    .filter((line) => line.type !== 'header')
    .map((line) => line.content)
    .join('\n');
}

export const DiffViewer: React.FC<DiffViewerProps> = ({
  file,
  files = [],
  onSelectFile,
  reviewed = false,
  onToggleReviewed,
  findings,
  highlightedLine,
  findingStates,
  notes = [],
  canApplyFix = false,
  onSelectFindingForChat,
  onInspectInBlastRadius,
  onSetFindingTriage,
  onApplyFix,
  onAddNote,
  onUpdateNote,
  onDeleteNote,
}) => {
  const contentRef = useRef<HTMLDivElement>(null);
  const nextFindingRef = useRef(0);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [filterMode, setFilterMode] = useState<FindingFilterMode>('all');
  const [applyFixFindingId, setApplyFixFindingId] = useState<string | null>(null);
  const [expectedSnippetDraft, setExpectedSnippetDraft] = useState('');
  const [replacementSnippetDraft, setReplacementSnippetDraft] = useState('');
  const [applyingFix, setApplyingFix] = useState(false);
  const [applyFixError, setApplyFixError] = useState<string | null>(null);
  const [noteComposer, setNoteComposer] = useState<{
    lineIndex: number;
    lineNumber: number;
    lineSide: 'old' | 'new';
  } | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editingNoteDraft, setEditingNoteDraft] = useState('');

  useEffect(() => {
    setNoteComposer(null);
    setNoteDraft('');
    setEditingNoteId(null);
    setEditingNoteDraft('');
    setApplyFixFindingId(null);
    setExpectedSnippetDraft('');
    setReplacementSnippetDraft('');
    setApplyFixError(null);
  }, [file?.filePath]);

  useEffect(() => {
    nextFindingRef.current = 0;
    if (contentRef.current) contentRef.current.scrollTop = 0;
  }, [file?.filePath, filterMode]);

  useEffect(() => {
    if (highlightedLine === null) return;
    const element = contentRef.current?.querySelector('[data-highlighted="true"]');
    element?.scrollIntoView({ block: 'center' });
  }, [highlightedLine, file?.filePath]);

  const filterCounts = useMemo(
    () => ({
      all: filterFindingsByTriage(findings, findingStates, 'all').length,
      critical_high: filterFindingsByTriage(findings, findingStates, 'critical_high').length,
      tools_only: filterFindingsByTriage(findings, findingStates, 'tools_only').length,
      hide_dismissed: filterFindingsByTriage(findings, findingStates, 'hide_dismissed').length,
    }),
    [findings, findingStates]
  );

  const filteredFindings = useMemo(
    () => filterFindingsByTriage(findings, findingStates, filterMode),
    [findings, findingStates, filterMode]
  );

  const { byLineIndex, unanchored } = useMemo(() => {
    if (!file) {
      return { byLineIndex: new Map<number, CodeFinding[]>(), unanchored: [] as CodeFinding[] };
    }
    return partitionFileFindings(file, filteredFindings);
  }, [file, filteredFindings]);

  const { notesByLineIndex, unanchoredNotes } = useMemo(() => {
    const map = new Map<number, ReviewerNote[]>();
    const unanchoredList: ReviewerNote[] = [];
    if (!file) {
      return { notesByLineIndex: map, unanchoredNotes: unanchoredList };
    }
    for (const note of notes) {
      const idx = file.lines.findIndex((line) => isNoteOnLine(file, line, note));
      if (idx === -1) {
        unanchoredList.push(note);
        continue;
      }
      const list = map.get(idx);
      if (list) {
        list.push(note);
      } else {
        map.set(idx, [note]);
      }
    }
    return { notesByLineIndex: map, unanchoredNotes: unanchoredList };
  }, [file, notes]);

  if (!file) {
    return (
      <div className="flex-1 flex items-center justify-center text-slate-500 text-sm">
        Abra Arquivos para selecionar um arquivo e inspecionar o diff.
      </div>
    );
  }

  const handleCopy = (id: string, code: string) => {
    navigator.clipboard.writeText(code);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1800);
  };

  const openNoteComposer = (lineIndex: number, lineNumber: number, lineSide: 'old' | 'new') => {
    if (!onAddNote) return;
    setNoteComposer({ lineIndex, lineNumber, lineSide });
    setNoteDraft('');
  };

  const handleSaveNewNote = () => {
    if (!noteComposer || !onAddNote) return;
    const trimmed = noteDraft.trim();
    if (!trimmed) return;
    onAddNote({
      filePath: file.filePath,
      lineNumber: noteComposer.lineNumber,
      lineSide: noteComposer.lineSide,
      content: trimmed,
    });
    setNoteComposer(null);
    setNoteDraft('');
  };

  const handleStartEditNote = (note: ReviewerNote) => {
    setEditingNoteId(note.id);
    setEditingNoteDraft(note.content);
  };

  const handleSaveEditNote = (noteId: string) => {
    if (!onUpdateNote) return;
    const trimmed = editingNoteDraft.trim();
    if (!trimmed) return;
    onUpdateNote(noteId, trimmed);
    setEditingNoteId(null);
    setEditingNoteDraft('');
  };

  const handleOpenApplyFix = (finding: CodeFinding) => {
    if (!file || !finding.suggestedCode) return;
    if (applyFixFindingId === finding.id) {
      setApplyFixFindingId(null);
      setApplyFixError(null);
      return;
    }
    setApplyFixFindingId(finding.id);
    setExpectedSnippetDraft(extractExpectedSnippetAroundFinding(file, finding));
    setReplacementSnippetDraft(finding.suggestedCode);
    setApplyFixError(null);
  };

  const handleConfirmApplyFix = async (finding: CodeFinding) => {
    if (!onApplyFix || applyingFix) return;
    setApplyingFix(true);
    setApplyFixError(null);
    try {
      await onApplyFix(finding, expectedSnippetDraft, replacementSnippetDraft);
      setApplyFixFindingId(null);
      setExpectedSnippetDraft('');
      setReplacementSnippetDraft('');
    } catch (err) {
      setApplyFixError(
        err instanceof Error ? err.message : 'Falha ao aplicar correção no arquivo.'
      );
    } finally {
      setApplyingFix(false);
    }
  };

  const renderNoteCard = (note: ReviewerNote) => {
    const isEditing = editingNoteId === note.id;
    return (
      <div
        key={note.id}
        className="rounded-xl border border-indigo-300/80 dark:border-indigo-500/35 bg-indigo-50/70 dark:bg-indigo-950/25 p-3 font-sans text-xs"
      >
        <div className="flex items-center justify-between gap-2 mb-1.5">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded bg-indigo-600/15 dark:bg-indigo-500/25 text-indigo-800 dark:text-indigo-200 border border-indigo-500/25">
              Nota do revisor
            </span>
            <span className="text-[10px] font-mono text-slate-600 dark:text-slate-400">
              Linha {note.lineNumber} ({note.lineSide === 'old' ? 'antiga' : 'nova'})
            </span>
          </div>
          <div className="flex items-center gap-1">
            {onUpdateNote && !isEditing && (
              <button
                type="button"
                onClick={() => handleStartEditNote(note)}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] text-slate-600 dark:text-slate-300 hover:bg-white/80 dark:hover:bg-slate-800 transition"
                title="Editar nota"
              >
                <Pencil className="w-3 h-3" />
                Editar
              </button>
            )}
            {onDeleteNote && (
              <button
                type="button"
                onClick={() => onDeleteNote(note.id)}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] text-rose-700 dark:text-rose-300 hover:bg-rose-500/15 transition"
                title="Excluir nota"
              >
                <Trash2 className="w-3 h-3" />
                Excluir
              </button>
            )}
          </div>
        </div>

        {isEditing ? (
          <div className="space-y-2">
            <textarea
              value={editingNoteDraft}
              onChange={(e) => setEditingNoteDraft(e.target.value)}
              rows={2}
              maxLength={4000}
              className="w-full rounded-lg border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setEditingNoteId(null);
                  setEditingNoteDraft('');
                }}
                className="px-2.5 py-1 rounded-md text-[11px] bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-300/80 dark:hover:bg-slate-700 transition"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={!editingNoteDraft.trim()}
                onClick={() => handleSaveEditNote(note.id)}
                className="px-2.5 py-1 rounded-md text-[11px] font-medium bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50 transition"
              >
                Salvar
              </button>
            </div>
          </div>
        ) : (
          <p className="text-xs text-slate-800 dark:text-slate-200 whitespace-pre-wrap leading-relaxed">
            {note.content}
          </p>
        )}
      </div>
    );
  };

  const renderFindingCard = (finding: CodeFinding, options?: { showLineBadge?: boolean }) => {
    const cfg = severityConfig[finding.severity];
    const conf = confidenceConfig[finding.confidence ?? 'medium'];
    const catText = categoryLabel[finding.category] ?? finding.category;
    const isTool = finding.source === 'tool';
    const triageStatus = getFindingTriageStatus(finding.id, findingStates);

    const triageCardStyle =
      triageStatus === 'dismissed'
        ? 'opacity-60 border-slate-300 dark:border-slate-700 bg-slate-100/70 dark:bg-slate-900/50'
        : triageStatus === 'resolved'
          ? 'border-emerald-500/50 bg-emerald-50/70 dark:bg-emerald-950/20'
          : triageStatus === 'accepted'
            ? `${cfg.border} ${cfg.bg} ring-1 ring-indigo-500/35`
            : `${cfg.border} ${cfg.bg}`;

    const handleToggleTriage = (target: Exclude<FindingTriageStatus, 'open'>) => {
      if (!onSetFindingTriage) return;
      onSetFindingTriage(finding.id, triageStatus === target ? 'open' : target);
    };

    return (
      <div
        key={finding.id}
        data-finding-id={finding.id}
        tabIndex={-1}
        className={`scroll-mt-4 p-4 rounded-xl border font-sans transition ${triageCardStyle}`}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {cfg.icon}
            <span className="text-xs font-mono font-bold px-1.5 py-0.5 rounded bg-slate-50 dark:bg-slate-900 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700">
              {finding.id}
            </span>
            <span className="text-sm font-semibold text-slate-900 dark:text-white">
              {finding.title}
            </span>
            <span className={`text-[10px] font-bold px-2 py-0.5 rounded border ${cfg.badge}`}>
              {cfg.label}
            </span>
            <span className="text-[10px] font-medium px-2 py-0.5 rounded border border-slate-300/80 dark:border-slate-700 bg-white/70 dark:bg-slate-900/70 text-slate-700 dark:text-slate-300">
              {catText}
            </span>

            {isTool ? (
              <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded bg-indigo-600 text-white shadow-sm">
                <Wrench className="w-3 h-3" />
                <span>Ferramenta · {finding.toolName || 'check'}</span>
                {finding.ruleId && (
                  <span className="font-mono opacity-90">({finding.ruleId})</span>
                )}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-[10px] font-medium px-2 py-0.5 rounded border border-slate-300/70 dark:border-slate-700 bg-slate-100/80 dark:bg-slate-800/80 text-slate-700 dark:text-slate-300">
                <Sparkles className="w-3 h-3 text-indigo-600 dark:text-indigo-400" />
                IA
              </span>
            )}

            <span className={`text-[10px] font-medium px-2 py-0.5 rounded border ${conf.className}`}>
              {conf.label}
            </span>

            {triageStatus === 'accepted' && (
              <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded border border-indigo-500/40 bg-indigo-500/15 text-indigo-800 dark:text-indigo-200">
                <ThumbsUp className="w-3 h-3" />
                Aceito
              </span>
            )}
            {triageStatus === 'dismissed' && (
              <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded border border-slate-400/50 bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                <XCircle className="w-3 h-3" />
                Descartado
              </span>
            )}
            {triageStatus === 'resolved' && (
              <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded border border-emerald-500/40 bg-emerald-500/15 text-emerald-800 dark:text-emerald-300">
                <CheckCircle2 className="w-3 h-3" />
                Resolvido
              </span>
            )}

            {finding.lineSide === 'old' && (
              <span className="text-[10px] font-medium px-2 py-0.5 rounded border border-rose-500/30 bg-rose-500/10 text-rose-800 dark:text-rose-300">
                Linha removida
              </span>
            )}

            {options?.showLineBadge && (
              <span className="text-[10px] font-mono px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white/80 dark:bg-slate-900 text-slate-700 dark:text-slate-300">
                Linha {finding.lineNumber}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {onSetFindingTriage && (
              <div className="inline-flex items-center rounded-md border border-slate-300/90 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 p-0.5 gap-0.5">
                <button
                  type="button"
                  onClick={() => handleToggleTriage('accepted')}
                  aria-pressed={triageStatus === 'accepted'}
                  className={`inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded transition ${
                    triageStatus === 'accepted'
                      ? 'bg-indigo-600 text-white font-semibold'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <ThumbsUp className="w-3 h-3" />
                  Aceitar
                </button>
                <button
                  type="button"
                  onClick={() => handleToggleTriage('dismissed')}
                  aria-pressed={triageStatus === 'dismissed'}
                  className={`inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded transition ${
                    triageStatus === 'dismissed'
                      ? 'bg-slate-700 text-white dark:bg-slate-600 font-semibold'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <XCircle className="w-3 h-3" />
                  Descartar
                </button>
                <button
                  type="button"
                  onClick={() => handleToggleTriage('resolved')}
                  aria-pressed={triageStatus === 'resolved'}
                  className={`inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded transition ${
                    triageStatus === 'resolved'
                      ? 'bg-emerald-600 text-white font-semibold'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <CheckCircle2 className="w-3 h-3" />
                  Resolvido
                </button>
              </div>
            )}

            {finding.exploitPathNodeIds && finding.exploitPathNodeIds.length > 0 && (
              <button
                onClick={() => onInspectInBlastRadius(finding)}
                className="inline-flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-md bg-rose-500/20 hover:bg-rose-500/30 text-rose-900 dark:text-rose-200 border border-rose-500/40 transition"
              >
                <Network className="w-3.5 h-3.5" />
                Ver no Blast Radius
              </button>
            )}
            <button
              onClick={() => onSelectFindingForChat(finding)}
              className="text-[11px] px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 border border-slate-300 dark:border-slate-700 transition"
            >
              Perguntar ao CLI
            </button>
          </div>
        </div>

        <p className="text-xs text-slate-700 dark:text-slate-300 mt-2.5 leading-relaxed">
          <strong className="text-slate-900 dark:text-slate-100">Por que importa: </strong>
          {finding.explanation}
        </p>

        <div className="mt-2.5 flex items-start gap-2 text-xs text-emerald-900/90 dark:text-emerald-200/90 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-500/20 rounded-lg p-2.5">
          <Lightbulb className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
          <div>
            <strong className="text-emerald-800 dark:text-emerald-300">Solução recomendada: </strong>
            {finding.suggestion}
          </div>
        </div>

        {finding.suggestedCode && (
          <div className="mt-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 overflow-hidden">
            <div className="px-3 py-1.5 bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-400">
              <span>Código sugerido</span>
              <div className="flex items-center gap-2.5">
                {canApplyFix && onApplyFix && file.status !== 'deleted' && (
                  <button
                    type="button"
                    onClick={() => handleOpenApplyFix(finding)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-medium transition"
                  >
                    <Wand2 className="w-3 h-3" />
                    Aplicar correção
                  </button>
                )}
                <button
                  onClick={() => handleCopy(finding.id, finding.suggestedCode!)}
                  className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white transition"
                >
                  {copiedId === finding.id ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" /> Copiado
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" /> Copiar
                    </>
                  )}
                </button>
              </div>
            </div>
            <pre className="p-3 text-xs font-mono text-emerald-900 dark:text-emerald-200 overflow-x-auto">
              {finding.suggestedCode}
            </pre>

            {applyFixFindingId === finding.id && (
              <div className="p-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-900/90 space-y-2.5">
                <div className="text-[11px] font-semibold text-slate-800 dark:text-slate-200">
                  Aplicar correção na working tree ({file.filePath})
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] text-slate-600 dark:text-slate-400">
                    Trecho original esperado no arquivo atual (trava otimista):
                  </label>
                  <textarea
                    value={expectedSnippetDraft}
                    onChange={(e) => setExpectedSnippetDraft(e.target.value)}
                    rows={4}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 p-2 font-mono text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] text-slate-600 dark:text-slate-400">
                    Novo trecho substituto:
                  </label>
                  <textarea
                    value={replacementSnippetDraft}
                    onChange={(e) => setReplacementSnippetDraft(e.target.value)}
                    rows={4}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 p-2 font-mono text-xs text-emerald-900 dark:text-emerald-200 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>

                {applyFixError && (
                  <div className="flex items-start gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-2.5 py-2 text-xs text-rose-900 dark:text-rose-200">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>{applyFixError}</span>
                  </div>
                )}

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={applyingFix}
                    onClick={() => {
                      setApplyFixFindingId(null);
                      setApplyFixError(null);
                    }}
                    className="px-3 py-1 rounded-md text-[11px] bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-300/80 dark:hover:bg-slate-700 transition"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    disabled={!expectedSnippetDraft || applyingFix}
                    onClick={() => void handleConfirmApplyFix(finding)}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-[11px] font-semibold bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white transition"
                  >
                    {applyingFix ? (
                      <>
                        <Loader2 className="w-3 h-3 animate-spin" />
                        Aplicando...
                      </>
                    ) : (
                      'Confirmar e aplicar no arquivo'
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <main aria-label="Diff e sugestões de mudanças" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white dark:bg-slate-950">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-4 dark:border-slate-800 lg:px-6">
        <div className="flex min-w-0 flex-1 basis-full items-center gap-3 sm:basis-0">
          <FileCode2 className="h-5 w-5 shrink-0 text-indigo-500" />
          <div className="min-w-0 flex-1">
            <span className="mb-1 block text-[10px] font-medium uppercase tracking-[0.15em] text-slate-400">Diff & sugestões</span>
            {onSelectFile && files.length > 0 ? (
              <select aria-label="Arquivo em revisão" value={file.filePath} onChange={(event) => onSelectFile(event.target.value)} className="w-full min-w-0 max-w-3xl rounded bg-transparent py-1 pr-6 font-mono text-xs font-medium text-slate-800 dark:bg-slate-950 dark:text-slate-200">
                {files.map((entry, index) => <option key={entry.filePath} value={entry.filePath}>{index + 1}. {entry.filePath}</option>)}
              </select>
            ) : <span className="block break-all font-mono text-xs font-medium text-slate-800 dark:text-slate-200">{file.filePath}</span>}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-4">
          <div className="flex items-center gap-2 font-mono text-xs tabular-nums"><span className="text-emerald-700 dark:text-emerald-400">+{file.additions}</span><span className="text-rose-600 dark:text-rose-400">−{file.deletions}</span></div>
          {onToggleReviewed && <label className="inline-flex cursor-pointer items-center gap-2 whitespace-nowrap text-xs text-slate-500"><input type="checkbox" checked={reviewed} onChange={(event) => onToggleReviewed(event.target.checked)} className="accent-indigo-600" />Revisado</label>}
          {onSelectFile && files.length > 0 && <div className="flex items-center gap-1 border-l border-slate-200 pl-3 dark:border-slate-800">
            <button type="button" className="ui-icon-button" aria-label="Arquivo anterior" disabled={files.findIndex((entry) => entry.filePath === file.filePath) <= 0} onClick={() => {
              const index = files.findIndex((entry) => entry.filePath === file.filePath);
              if (index > 0) onSelectFile(files[index - 1].filePath);
            }}><ChevronLeft className="h-4 w-4" /></button>
            <span className="text-[11px] tabular-nums text-slate-400">{files.findIndex((entry) => entry.filePath === file.filePath) + 1}/{files.length}</span>
            <button type="button" className="ui-icon-button" aria-label="Próximo arquivo" disabled={files.findIndex((entry) => entry.filePath === file.filePath) >= files.length - 1} onClick={() => {
              const index = files.findIndex((entry) => entry.filePath === file.filePath);
              if (index < files.length - 1) onSelectFile(files[index + 1].filePath);
            }}><ChevronRight className="h-4 w-4" /></button>
          </div>}
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-slate-200/70 px-4 py-2.5 dark:border-slate-800/70 lg:px-6">
        <span className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200"><Lightbulb className="h-4 w-4 text-indigo-500" />{filteredFindings.length} {filteredFindings.length === 1 ? 'sugestão' : 'sugestões'} neste arquivo</span>
        <label className="inline-flex min-w-0 items-center gap-1.5 text-xs text-slate-500"><Filter className="h-3 w-3" />
          <select aria-label="Filtrar sugestões" value={filterMode} onChange={(event) => setFilterMode(event.target.value as FindingFilterMode)} className="min-w-0 rounded bg-transparent py-1 text-[11px] dark:bg-slate-950 dark:text-slate-400">
            {FILTER_OPTIONS.map(({ mode, label }) => <option key={mode} value={mode}>{label} ({filterCounts[mode]})</option>)}
          </select>
        </label>
        {filteredFindings.length > 0 && <button type="button" className="inline-flex items-center gap-1.5 rounded px-2 py-1 text-[11px] font-medium text-indigo-600 hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-950" onClick={() => {
          const elements = Array.from(contentRef.current?.querySelectorAll<HTMLElement>('[data-finding-id]') ?? []);
          const element = elements[nextFindingRef.current % elements.length];
          element?.scrollIntoView({ block: 'center' });
          element?.focus({ preventScroll: true });
          nextFindingRef.current += 1;
        }}><ArrowDown className="h-3 w-3" />Próxima sugestão</button>}
        {onAddNote && <span className="ml-auto hidden items-center gap-1.5 text-[11px] text-slate-400 xl:inline-flex"><MessageSquarePlus className="h-3.5 w-3.5" />Clique em uma linha para anotar</span>}
      </div>

      {/* Codigo Diff + Cards Inline */}
      <div ref={contentRef} className="min-h-0 flex-1 overflow-auto bg-slate-50/50 p-3 space-y-4 dark:bg-slate-900/20 lg:p-6">
        {unanchoredNotes.length > 0 && (
          <section aria-label="Notas do revisor" className="space-y-2">
            {unanchoredNotes.map(renderNoteCard)}
          </section>
        )}

        {unanchored.length > 0 && (
          <section
            aria-label="Achados de nível de arquivo"
            className="rounded-xl border border-amber-500/40 bg-amber-50/60 dark:bg-amber-950/15 p-3.5 space-y-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-amber-900 dark:text-amber-200">
                <FileWarning className="w-4 h-4 text-amber-700 dark:text-amber-400" />
                <span>Achados de nível de arquivo ({unanchored.length})</span>
              </div>
              <span className="text-[11px] text-amber-800/80 dark:text-amber-300/80">
                Linhas fora dos hunks visíveis do diff
              </span>
            </div>
            <div className="space-y-2.5">
              {unanchored.map((finding) => renderFindingCard(finding, { showLineBadge: true }))}
            </div>
          </section>
        )}

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden bg-slate-50/30 dark:bg-slate-900/30 font-mono text-xs">
          {file.lines.map((line, index) => {
            const lineFindings = byLineIndex.get(index) ?? [];
            const lineNotes = notesByLineIndex.get(index) ?? [];
            const isComposingHere = noteComposer?.lineIndex === index;
            const isHighlighted =
              highlightedLine !== null &&
              (file.status === 'deleted'
                ? line.oldLineNumber === highlightedLine
                : line.newLineNumber === highlightedLine);

            let rowClass = 'hover:bg-slate-50/60 dark:hover:bg-slate-900/60';
            let prefix = ' ';
            if (line.type === 'header') {
              rowClass = 'bg-indigo-50 dark:bg-indigo-950/30 text-indigo-800 dark:text-indigo-300 border-y border-slate-200/80 dark:border-slate-800/80';
            } else if (line.type === 'add') {
              rowClass = 'bg-emerald-50 dark:bg-emerald-950/25 text-emerald-900 dark:text-emerald-100';
              prefix = '+';
            } else if (line.type === 'remove') {
              rowClass = 'bg-rose-50 dark:bg-rose-950/25 text-rose-900/80 dark:text-rose-200/80';
              prefix = '-';
            }

            if (isHighlighted) {
              rowClass += ' ring-1 ring-inset ring-indigo-400 bg-indigo-500/20';
            }

            const canClickOld =
              Boolean(onAddNote) && line.type !== 'header' && line.oldLineNumber !== undefined;
            const canClickNew =
              Boolean(onAddNote) && line.type !== 'header' && line.newLineNumber !== undefined;

            return (
              <React.Fragment key={index}>
                <div data-highlighted={isHighlighted || undefined} className={`flex items-start leading-6 ${rowClass}`}>
                  <button
                    type="button"
                    disabled={!canClickOld}
                    onClick={() => {
                      if (canClickOld && line.oldLineNumber !== undefined) {
                        openNoteComposer(index, line.oldLineNumber, 'old');
                      }
                    }}
                    title={canClickOld ? `Adicionar nota na linha antiga ${line.oldLineNumber}` : undefined}
                    className={`w-11 shrink-0 text-right pr-2 select-none text-slate-500 dark:text-slate-600 border-r border-slate-200/60 dark:border-slate-800/60 ${
                      canClickOld
                        ? 'hover:bg-indigo-500/15 hover:text-indigo-700 dark:hover:text-indigo-300 cursor-pointer'
                        : 'cursor-default'
                    }`}
                  >
                    {line.oldLineNumber ?? ''}
                  </button>
                  <button
                    type="button"
                    disabled={!canClickNew}
                    onClick={() => {
                      if (canClickNew && line.newLineNumber !== undefined) {
                        openNoteComposer(index, line.newLineNumber, 'new');
                      }
                    }}
                    title={canClickNew ? `Adicionar nota na linha ${line.newLineNumber}` : undefined}
                    className={`w-11 shrink-0 text-right pr-2 select-none text-slate-500 border-r border-slate-200/60 dark:border-slate-800/60 ${
                      canClickNew
                        ? 'hover:bg-indigo-500/15 hover:text-indigo-700 dark:hover:text-indigo-300 cursor-pointer'
                        : 'cursor-default'
                    }`}
                  >
                    {line.newLineNumber ?? ''}
                  </button>
                  <span
                    className={`w-6 shrink-0 text-center select-none ${
                      line.type === 'add'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : line.type === 'remove'
                        ? 'text-rose-700 dark:text-rose-400'
                        : 'text-slate-500 dark:text-slate-600'
                    }`}
                  >
                    {line.type === 'header' ? '' : prefix}
                  </span>
                  <pre className="flex-1 pr-4 whitespace-pre-wrap break-all">{line.content}</pre>
                </div>

                {/* Alertas Inline vinculados a esta linha */}
                {lineFindings.map((finding) => (
                  <div key={finding.id} className="mx-4 my-3">
                    {renderFindingCard(finding)}
                  </div>
                ))}

                {/* Notas do revisor vinculadas a esta linha */}
                {lineNotes.map((note) => (
                  <div key={note.id} className="mx-4 my-2">
                    {renderNoteCard(note)}
                  </div>
                ))}

                {/* Compositor inline de nota do revisor */}
                {isComposingHere && noteComposer && (
                  <div className="mx-4 my-2 rounded-xl border border-indigo-400/70 dark:border-indigo-500/50 bg-white dark:bg-slate-900 p-3 font-sans shadow-sm">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">
                        Nova nota · Linha {noteComposer.lineNumber} (
                        {noteComposer.lineSide === 'old' ? 'antiga' : 'nova'})
                      </span>
                    </div>
                    <textarea
                      autoFocus
                      value={noteDraft}
                      onChange={(e) => setNoteDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                          e.preventDefault();
                          handleSaveNewNote();
                        } else if (e.key === 'Escape') {
                          setNoteComposer(null);
                          setNoteDraft('');
                        }
                      }}
                      placeholder="Escreva sua observação de revisão para esta linha..."
                      rows={3}
                      maxLength={4000}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-2 text-xs text-slate-900 dark:text-slate-100 placeholder-slate-400 dark:placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                    <div className="mt-2 flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setNoteComposer(null);
                          setNoteDraft('');
                        }}
                        className="px-3 py-1 rounded-md text-[11px] bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 transition"
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        disabled={!noteDraft.trim()}
                        onClick={handleSaveNewNote}
                        className="px-3 py-1 rounded-md text-[11px] font-medium bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50 transition"
                      >
                        Salvar nota
                      </button>
                    </div>
                  </div>
                )}
              </React.Fragment>
            );
          })}
        </div>
      </div>
    </main>
  );
};
