import React, { useEffect, useRef } from 'react';
import { Files, Lightbulb, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen } from 'lucide-react';

interface ReviewPanelProps {
  id: string;
  title: string;
  open: boolean;
  side?: 'left' | 'right';
  onToggle: () => void;
  children: React.ReactNode;
}

/** Closing a sidebar keeps its content mounted, preserving drafts and chat history. */
export function ReviewPanel({ id, title, open, side = 'right', onToggle, children }: ReviewPanelProps) {
  const contentRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const isLeft = side === 'left';
  const ToggleIcon = isLeft ? (open ? PanelLeftClose : PanelLeftOpen) : (open ? PanelRightClose : PanelRightOpen);
  const Icon = isLeft ? Files : Lightbulb;

  useEffect(() => {
    if (!open && contentRef.current?.contains(document.activeElement)) {
      toggleRef.current?.focus({ preventScroll: true });
    }
  }, [open]);

  return (
    <aside
      aria-label={isLeft ? 'Barra lateral de arquivos' : 'Barra lateral de explicação e correção'}
      className={`review-sidebar review-sidebar-${side} ${open ? 'is-open' : ''} relative flex min-h-0 shrink-0 flex-col border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-950 ${isLeft ? 'border-r' : 'border-l'}`}
      onKeyDown={(event) => {
        if (open && event.key === 'Escape' && !event.defaultPrevented) {
          event.stopPropagation();
          onToggle();
          toggleRef.current?.focus({ preventScroll: true });
        }
      }}
    >
      <div className={`review-sidebar-header flex h-14 shrink-0 items-center gap-2 border-b border-slate-200 px-1.5 dark:border-slate-800 ${open ? 'justify-between lg:px-3' : 'justify-center'}`}>
        {open && <h2 id={`${id}-title`} className="flex min-w-0 items-center gap-2 text-xs font-semibold"><Icon className="h-4 w-4 shrink-0 text-indigo-500" /><span className="truncate">{title}</span></h2>}
        <button ref={toggleRef} type="button" onClick={onToggle} className="ui-icon-button" aria-expanded={open} aria-controls={id} aria-label={`${open ? 'Recolher' : 'Expandir'} ${isLeft ? 'arquivos' : 'explicação e correção'}`} title={`${open ? 'Recolher' : 'Expandir'} ${isLeft ? 'arquivos' : 'explicação e correção'}`}>
          <ToggleIcon className="h-4 w-4" />
        </button>
      </div>
      {!open && <button type="button" onClick={onToggle} className="flex flex-1 flex-col items-center gap-3 py-4 text-slate-500 hover:bg-slate-50 hover:text-indigo-600 dark:hover:bg-slate-900 dark:hover:text-indigo-400" aria-label={`Expandir ${isLeft ? 'arquivos' : 'explicação e correção'}`} aria-expanded={false} aria-controls={id}>
        <Icon className="h-4 w-4 shrink-0" />
        <span className="text-[11px] font-medium [writing-mode:vertical-rl]">{isLeft ? 'Arquivos' : 'Explicação e correção'}</span>
      </button>}
      <div ref={contentRef} id={id} hidden={!open} aria-label={title} className={open ? 'review-sidebar-content flex min-h-0 flex-1 flex-col overflow-y-auto' : 'hidden'}>{children}</div>
    </aside>
  );
}
