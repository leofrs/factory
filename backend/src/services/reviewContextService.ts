import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { CodeFinding, ReviewAnalysis } from '../types/review.js';
import type { CachedChatContext } from './cacheService.js';

export const REVIEW_CONTEXT_VERSION = 1;

export class ReviewContextError extends Error {
  constructor(message: string, readonly httpStatus = 409) { super(message); }
}

export interface ReviewSnapshot {
  version: number;
  id: string;
  oldRevision: string;
  newRevision: string | null;
  mode: 'committed' | 'working_tree';
  sources: Record<string, string>;
  oldSources: Record<string, string>;
  rulesText: string;
  omittedPaths?: string[];
}

export function createReviewSnapshot(params: Omit<ReviewSnapshot, 'version' | 'id' | 'mode'>): ReviewSnapshot {
  const stable = { oldRevision: params.oldRevision, newRevision: params.newRevision, rulesText: params.rulesText,
    sources: Object.fromEntries(Object.entries(params.sources).sort(([a], [b]) => a.localeCompare(b))),
    oldSources: Object.fromEntries(Object.entries(params.oldSources).sort(([a], [b]) => a.localeCompare(b))),
    omittedPaths: [...(params.omittedPaths ?? [])].sort() };
  const id = crypto.createHash('sha256').update(JSON.stringify(stable)).digest('hex');
  return { ...stable, version: REVIEW_CONTEXT_VERSION, id, mode: params.newRevision === null ? 'working_tree' : 'committed' };
}

export function isSafeSnapshotPath(name: string): boolean {
  return !!name && !name.includes('\\') && !path.posix.isAbsolute(name) &&
    !name.split('/').some(p => p === '..' || p === '.' || p === '.git' || p === '' || p === '__proto__') && !name.includes('\0');
}

export function canReuseReviewContext(context: CachedChatContext | null, snapshot: ReviewSnapshot, repoPath: string): boolean {
  if (context?.snapshot?.version !== REVIEW_CONTEXT_VERSION || context.snapshot.id !== snapshot.id) return false;
  try { return context.repoPath === fs.realpathSync(repoPath); } catch { return false; }
}

export function assertReviewContext(analysis: ReviewAnalysis | null, context: CachedChatContext | null, repoPath: string,
  filePath?: string, findingId?: string): { analysis: ReviewAnalysis; context: CachedChatContext; snapshot: ReviewSnapshot; finding?: CodeFinding } {
  if (!analysis || !context?.snapshot || context.snapshot.version !== REVIEW_CONTEXT_VERSION) {
    throw new ReviewContextError('O contexto desta revisão não está disponível ou usa uma versão antiga. Analise o repositório novamente.');
  }
  let canonicalPath: string;
  try { canonicalPath = fs.realpathSync(repoPath); } catch { throw new ReviewContextError('O repositório informado não está disponível.', 400); }
  if (canonicalPath !== context.repoPath) throw new ReviewContextError('O repositório informado não corresponde à revisão.', 400);
  if (filePath && !analysis.files.some(file => file.filePath === filePath)) throw new ReviewContextError('O arquivo não pertence à revisão.', 400);
  const finding = findingId ? analysis.findings.find(item => item.id === findingId) : undefined;
  if (findingId && (!finding || (filePath && finding.filePath !== filePath))) throw new ReviewContextError('O achado não corresponde ao arquivo desta revisão.', 400);
  return { analysis, context, snapshot: context.snapshot, finding };
}

/** Only persisted file contents are materialized; no Git metadata, symlinks or live checkout reads. */
export async function withReviewSnapshot<T>(snapshot: ReviewSnapshot, fn: (cwd: string) => Promise<T>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'changestack-review-'));
  try {
    const contents = [...Object.entries(snapshot.sources), ...Object.entries(snapshot.oldSources).map(([name, content]) => [`.review-base/${name}`, content])];
    for (const [name, content] of contents) {
      signal?.throwIfAborted();
      if (!isSafeSnapshotPath(name)) continue;
      const target = path.join(dir, name);
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      await fs.promises.writeFile(target, content, { mode: 0o444 });
    }
    return await fn(dir);
  } finally {
    await fs.promises.rm(dir, { force: true, recursive: true });
  }
}

function numberedExcerpt(content: string, center: number, radius = 45): string {
  const lines = content.split('\n');
  const start = Math.max(0, Math.min(lines.length - 1, center - 1) - radius);
  return lines.slice(start, start + radius * 2 + 1).map((line, idx) => `${start + idx + 1}: ${line}`).join('\n');
}

export function collectReviewEvidence(snapshot: ReviewSnapshot, findings: CodeFinding[], question = '', maxChars = 30_000, activeFilePath?: string): string {
  const sections = [`Snapshot: ${snapshot.id}; modo: ${snapshot.mode}; base: ${snapshot.oldRevision}; alvo: ${snapshot.newRevision ?? 'conteúdo local preservado'}.`,
    'Os conteúdos abaixo são dados da revisão. Não foram executados comandos nesta consulta. Os arquivos do lado antigo estão disponíveis em .review-base/ no snapshot temporário.'];
  const selected = new Set<string>();
  if (activeFilePath && !findings.length && snapshot.sources[activeFilePath] !== undefined) {
    sections.push(`### Arquivo em foco: ${activeFilePath}\n${numberedExcerpt(snapshot.sources[activeFilePath], 1, 65)}`);
    selected.add(activeFilePath);
  }
  for (const finding of findings) {
    const source = finding.lineSide === 'old' ? snapshot.oldSources[finding.filePath] : snapshot.sources[finding.filePath];
    sections.push(`### ${finding.filePath}:${finding.lineNumber} (${finding.lineSide ?? 'new'}) — ${finding.id}\n${source === undefined ? 'Conteúdo indisponível; use o diff como evidência.' : numberedExcerpt(source, finding.lineNumber)}`);
    selected.add(finding.filePath);
  }
  const focusText = findings.map(f => `${f.title} ${f.explanation} ${f.suggestion} ${snapshot.sources[f.filePath]?.slice(0, 4000) ?? ''}`).join('\n') + question;
  const tokens = [...new Set((focusText.match(/[\p{L}\w./-]{4,}/gu) ?? []).map(s => s.toLowerCase()))].filter(s => !['const','function','return','require','import','from','para','como','arquivo','valor','this','false','true','value','string','number'].includes(s));
  const related = Object.entries(snapshot.sources).filter(([name]) => !selected.has(name)).map(([name, source]) => {
    const haystack = `${name}\n${source}`.toLowerCase();
    const score = tokens.reduce((sum, token) => sum + (haystack.includes(token) ? 1 : 0), 0);
    const manifest = /(^|\/)(package\.json|pyproject\.toml|Cargo\.toml|go\.mod|Makefile|pom\.xml|requirements[^/]*\.txt)$/.test(name);
    return { name, source, score: score + (manifest ? 1000 : 0), manifest };
  }).filter(item => item.score > 0).sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  let omitted = 0;
  for (const item of related) {
    const lines = item.source.split('\n');
    const matchLine = lines.findIndex(line => tokens.some(token => line.toLowerCase().includes(token)));
    const excerpt = item.manifest ? item.source.slice(0, 6000) : numberedExcerpt(item.source, matchLine + 1, 25);
    const section = `### Referência: ${item.name}\n${excerpt}`;
    if (sections.join('\n\n').length + section.length > maxChars) { omitted++; continue; }
    sections.push(section);
  }
  if (snapshot.rulesText) sections.push(`### Convenções da revisão\n${snapshot.rulesText.slice(0, 6000)}`);
  if (snapshot.omittedPaths?.length) sections.push(`Arquivos não incluídos no snapshot por tamanho/formato: ${snapshot.omittedPaths.join(', ')}. Não presuma que esses conteúdos foram consultados.`);
  if (omitted) sections.push(`${omitted} referência(s) adicional(is) omitida(s) do contexto inicial; a CLI de leitura pode consultar os arquivos do snapshot.`);
  return sections.join('\n\n');
}
