import React, { useState } from 'react';
import { parseMarkdown, safeMarkdownLink } from '../utils/markdown';

function Inline({ text }: { text: string }) {
  const pieces = text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^\s)]+\))/g);
  return <>{pieces.map((piece, index) => {
    if (piece.startsWith('`') && piece.endsWith('`')) return <code key={index}>{piece.slice(1, -1)}</code>;
    if (piece.startsWith('**') && piece.endsWith('**')) return <strong key={index}>{piece.slice(2, -2)}</strong>;
    const link = piece.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (link && safeMarkdownLink(link[2])) return <a key={index} href={safeMarkdownLink(link[2])} target="_blank" rel="noreferrer">{link[1]}</a>;
    return <React.Fragment key={index}>{piece}</React.Fragment>;
  })}</>;
}

function CodeBlock({ language, content }: { language: string; content: string }) {
  const [status, setStatus] = useState('');
  const copy = async () => {
    try { await navigator.clipboard.writeText(content); setStatus('Copiado'); }
    catch { setStatus('Não foi possível copiar'); }
  };
  return <div className="markdown-code-block">
    <div className="flex items-center justify-between gap-3 px-3 py-1.5 text-[10px] text-slate-500"><span>{language || 'código'}</span><button type="button" onClick={copy} aria-label="Copiar bloco de código" className="hover:text-indigo-600">Copiar código</button></div>
    {status && <span role="status" className="px-3 text-[10px]">{status}</span>}
    <pre><code className={language ? `language-${language}` : undefined}>{content}</code></pre>
  </div>;
}

export function MarkdownContent({ content }: { content: string }) {
  return <div className="review-markdown">{parseMarkdown(content).map((block, index) => {
    if (block.type === 'code') return <CodeBlock key={index} language={block.language} content={block.content} />;
    if (block.type === 'heading') {
      const Heading = `h${block.level}` as keyof JSX.IntrinsicElements;
      return <Heading key={index}><Inline text={block.content} /></Heading>;
    }
    if (block.type === 'list') {
      const List = block.ordered ? 'ol' : 'ul';
      return <List key={index}>{block.items.map((item, idx) => <li key={idx}><Inline text={item} /></li>)}</List>;
    }
    if (block.type === 'quote') return <blockquote key={index}><Inline text={block.content} /></blockquote>;
    return <p key={index}><Inline text={block.content} /></p>;
  })}</div>;
}
