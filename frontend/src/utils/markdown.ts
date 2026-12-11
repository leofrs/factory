export type MarkdownBlock =
  | { type: 'code'; language: string; content: string }
  | { type: 'heading'; level: number; content: string }
  | { type: 'paragraph' | 'quote'; content: string }
  | { type: 'list'; ordered: boolean; items: string[] };

/** A deliberately small Markdown parser. HTML is always text and never interpreted. */
export function parseMarkdown(markdown: string): MarkdownBlock[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const fence = line.match(/^\s*(`{3,}|~{3,})([\w+-]*)\s*$/);
    if (fence) {
      const content: string[] = [];
      i++;
      while (i < lines.length && !new RegExp(`^\\s*${fence[1][0]}{${fence[1].length},}\\s*$`).test(lines[i])) content.push(lines[i++]);
      if (i < lines.length) i++;
      blocks.push({ type: 'code', language: fence[2], content: content.join('\n') });
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) { blocks.push({ type: 'heading', level: heading[1].length, content: heading[2] }); i++; continue; }
    const list = line.match(/^\s*(?:([-+*])|(\d+)\.)\s+(.+)$/);
    if (list) {
      const ordered = !!list[2];
      const items: string[] = [];
      while (i < lines.length) {
        const match = lines[i].match(/^\s*(?:([-+*])|(\d+)\.)\s+(.+)$/);
        if (!match || !!match[2] !== ordered) break;
        items.push(match[3]); i++;
      }
      blocks.push({ type: 'list', ordered, items }); continue;
    }
    if (line.startsWith('> ')) { blocks.push({ type: 'quote', content: line.slice(2) }); i++; continue; }
    const content = [line]; i++;
    while (i < lines.length && lines[i].trim() && !/^\s*(#{1,6}\s|`{3,}|~{3,}|[-+*]\s|\d+\.\s|> )/.test(lines[i])) content.push(lines[i++]);
    blocks.push({ type: 'paragraph', content: content.join('\n') });
  }
  return blocks;
}

export function safeMarkdownLink(url: string): string | undefined {
  return /^(https?:\/\/|mailto:|#)/i.test(url.trim()) ? url.trim() : undefined;
}
