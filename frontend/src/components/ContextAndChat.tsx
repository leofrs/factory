import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, MessageSquare, Send, Loader2, X, Terminal } from 'lucide-react';
import { MarkdownContent } from './MarkdownContent';
import { ChatHistoryMessage, CodeFinding, ContextUnit } from '../types/review';

interface ChatMessage extends ChatHistoryMessage {
  isWelcome?: boolean;
}

const WELCOME_MESSAGE: ChatMessage = {
  role: 'assistant',
  isWelcome: true,
  content:
    'Olá! Pergunte qualquer coisa sobre este arquivo ou clique em "Perguntar ao CLI" em algum alerta para investigar comigo.',
};

interface ContextAndChatProps {
  mode?: 'context' | 'chat';
  analysisId?: string;
  contextKey?: string;
  activeFilePath?: string;
  contextUnits: ContextUnit[];
  activeFinding: CodeFinding | null;
  onClearActiveFinding: () => void;
  onJumpToLine: (line: number) => void;
  onSendChat: (question: string, history: ChatHistoryMessage[], signal?: AbortSignal) => Promise<string>;
  cliLabel: string;
}

const complexityBadge = {
  low: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/30',
  medium: 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30',
  high: 'bg-rose-500/15 text-rose-800 dark:text-rose-300 border-rose-500/30',
};

const complexityLabel = {
  low: 'Baixa',
  medium: 'Média',
  high: 'Alta',
};

export const ContextAndChat: React.FC<ContextAndChatProps> = ({
  mode = 'chat',
  analysisId,
  contextKey,
  activeFilePath,
  contextUnits,
  activeFinding,
  onClearActiveFinding,
  onJumpToLine,
  onSendChat,
  cliLabel,
}) => {
  const [messages, setMessages] = useState<ChatMessage[]>([WELCOME_MESSAGE]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const request = useRef<AbortController | null>(null);
  const requestSequence = useRef(0);

  useEffect(() => {
    setMessages([WELCOME_MESSAGE]);
    setInput('');
    request.current?.abort();
    requestSequence.current++;
    setSending(false);
    return () => { request.current?.abort(); requestSequence.current++; };
  }, [analysisId, contextKey]);

  useEffect(() => {
    request.current?.abort();
    requestSequence.current++;
    setSending(false);
  }, [activeFilePath, activeFinding?.id]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || sending) return;
    const question = input.trim();
    const historyToSend: ChatHistoryMessage[] = messages
      .filter((m) => !m.isWelcome)
      .slice(-6)
      .map(({ role, content }) => ({ role, content }));

    setInput('');
    setMessages((prev) => [...prev, { role: 'user', content: question }]);
    setSending(true);
    const controller = new AbortController();
    request.current = controller;
    const sequence = ++requestSequence.current;
    try {
      const answer = await onSendChat(question, historyToSend, controller.signal);
      if (controller.signal.aborted || sequence !== requestSequence.current) return;
      setMessages((prev) => [...prev, { role: 'assistant', content: answer }]);
    } catch (err) {
      if (controller.signal.aborted || sequence !== requestSequence.current) return;
      const msg = err instanceof Error ? err.message : 'Erro ao consultar CLI';
      setMessages((prev) => [...prev, { role: 'assistant', content: `Erro: ${msg}` }]);
    } finally {
      if (sequence === requestSequence.current) setSending(false);
    }
  };

  return (
    <div className="flex w-full min-w-0 flex-1 flex-col overflow-hidden bg-white dark:bg-slate-950">
      {/* Metade Superior: Painel de Contexto */}
      <div hidden={mode !== 'context'} className={mode === 'context' ? 'flex min-h-0 flex-1 flex-col overflow-hidden' : 'hidden'}>
        <div className="px-4 py-2.5 border-b border-slate-200/80 dark:border-slate-800/80 flex items-center gap-2 bg-slate-50/60 dark:bg-slate-900/60">
          <BookOpen className="w-4 h-4 text-indigo-700 dark:text-indigo-400" />
          <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">Unidades Lógicas do Arquivo</span>
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-2">
          {contextUnits.length === 0 ? (
            <p className="text-xs text-slate-500 p-2">
              Nenhuma unidade de contexto detalhada para este arquivo.
            </p>
          ) : (
            contextUnits.map((unit) => (
              <button
                key={unit.id}
                onClick={() => onJumpToLine(unit.startLine)}
                className="w-full text-left p-2.5 rounded-lg bg-white/60 dark:bg-slate-950/60 hover:bg-slate-50 dark:hover:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-indigo-500/40 transition"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">{unit.title}</span>
                  <span
                    className={`text-[10px] px-1.5 py-0.5 rounded border shrink-0 ${
                      complexityBadge[unit.complexity]
                    }`}
                  >
                    {complexityLabel[unit.complexity]}
                  </span>
                </div>
                <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">{unit.summary}</p>
                <div className="text-[10px] font-mono text-indigo-700 dark:text-indigo-400 mt-1.5">
                  Linhas {unit.lineRange}
                </div>
              </button>
            ))
          )}
        </div>
      </div>

      {/* Metade Inferior: Chat Contextual com o CLI Local */}
      <div hidden={mode !== 'chat'} className={mode === 'chat' ? 'flex min-h-0 flex-1 flex-col overflow-hidden' : 'hidden'}>
        <div className="px-4 py-2.5 border-b border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between bg-slate-50/60 dark:bg-slate-900/60">
          <div className="flex items-center gap-2">
            <MessageSquare className="w-4 h-4 text-indigo-700 dark:text-indigo-400" />
            <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">Chat Local</span>
          </div>
          <span className="inline-flex items-center gap-1 text-[10px] font-mono text-slate-600 dark:text-slate-400">
            <Terminal className="w-3 h-3" /> {cliLabel}
          </span>
        </div>

        {activeFinding && (
          <div className="mx-3 mt-2 px-2.5 py-1.5 rounded-lg bg-rose-500/15 border border-rose-500/30 flex items-center justify-between gap-2 text-[11px] text-rose-900 dark:text-rose-200">
            <span className="truncate">
              Contexto: <strong>{activeFinding.id}</strong> — {activeFinding.title}
            </span>
            <button type="button" aria-label="Limpar contexto do alerta" onClick={onClearActiveFinding} className="hover:text-slate-900 dark:hover:text-white shrink-0">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
          {messages.map((m, idx) => (
            <div
              key={idx}
              className={`p-2.5 rounded-xl text-xs leading-relaxed ${
                m.role === 'user'
                  ? 'bg-indigo-600/25 border border-indigo-500/30 text-indigo-900 dark:text-indigo-100 ml-4'
                  : 'bg-white/80 dark:bg-slate-950/80 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 mr-2'
              }`}
            >
              {m.role === 'assistant' ? <MarkdownContent content={m.content} /> : <span className="whitespace-pre-wrap break-words">{m.content}</span>}
            </div>
          ))}
          {sending && (
            <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 p-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-700 dark:text-indigo-400" />
              Consultando CLI local...
            </div>
          )}
        </div>

        <form onSubmit={handleSubmit} className="p-2.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/60">
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Pergunte sobre este código..."
              aria-label="Pergunta sobre o código"
              className="min-w-0 flex-1 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-slate-800 dark:text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
            />
            <button
              type="submit"
              aria-label="Enviar pergunta"
              disabled={sending || !input.trim()}
              className="p-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white transition"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
