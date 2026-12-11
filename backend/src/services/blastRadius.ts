import fs from 'node:fs';
import path from 'node:path';
import { BlastEdge, BlastNode, CodeFinding } from '../types/review.js';
import {
  extractAstDependencies,
  extractHttpContracts,
  normalizeRoutePath,
  type AstDependencies,
  type HttpContractEndpoint,
  type HttpContracts,
} from './astService.js';

export { extractHttpContracts, normalizeRoutePath };

const CODE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.go',
  '.java',
  '.rs',
  '.rb',
  '.cs',
]);
const TS_JS_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '__pycache__',
  'venv',
  '.venv',
]);
const COMMON_CONFIG_SUBDIRS = ['', 'frontend', 'backend', 'src'];
const CONFIG_FILENAMES = ['tsconfig.json', 'jsconfig.json'];

export interface PathAliasConfig {
  configPath: string;
  configDir: string; // caminho absoluto do diretório do tsconfig/jsconfig
  baseUrl?: string; // caminho absoluto resolvido do baseUrl (ou undefined)
  paths: Record<string, string[]>; // padrões -> alvos (relativos a baseUrl ?? configDir ou absolutos)
}

export interface StaticBlast {
  nodes: BlastNode[];
  edges: BlastEdge[];
  indirectlyImpacted: string[];
}

function normalizePosix(p: string): string {
  return p.replaceAll('\\', '/');
}

function walkRepo(dir: string, root: string, result: string[] = []): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return result;
  }
  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry.name) || entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkRepo(full, root, result);
    } else if (
      CODE_EXTENSIONS.has(path.extname(entry.name)) ||
      CONFIG_FILENAMES.includes(entry.name)
    ) {
      result.push(normalizePosix(path.relative(root, full)));
    }
  }
  return result;
}

/**
 * Remove comentários // e /* ... *\/ e vírgulas finais fora de strings JSON.
 * Seguro para strings contendo "/*" (ex: "@/*": ["src/*"]) e URLs ("http://...").
 */
export function stripJsonc(raw: string): string {
  let noComments = '';
  let inString = false;
  let escaped = false;
  let i = 0;

  while (i < raw.length) {
    const ch = raw[i];
    const next = raw[i + 1];

    if (inString) {
      noComments += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i++;
      continue;
    }

    if (ch === '"') {
      inString = true;
      noComments += ch;
      i++;
      continue;
    }

    // Comentário de linha //
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < raw.length && raw[i] !== '\n' && raw[i] !== '\r') {
        i++;
      }
      continue;
    }

    // Comentário de bloco /* ... */
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) {
        i++;
      }
      i += 2;
      continue;
    }

    noComments += ch;
    i++;
  }

  // Remove vírgulas finais antes de } ou ] fora de strings
  let result = '';
  inString = false;
  escaped = false;
  for (let j = 0; j < noComments.length; j++) {
    const ch = noComments[j];
    if (inString) {
      result += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      result += ch;
      continue;
    }

    if (ch === ',') {
      let k = j + 1;
      while (k < noComments.length && /\s/.test(noComments[k])) {
        k++;
      }
      if (noComments[k] === '}' || noComments[k] === ']') {
        continue;
      }
    }

    result += ch;
  }

  return result;
}

export function parseJsonc(raw: string): Record<string, unknown> | null {
  try {
    const stripped = stripJsonc(raw).trim();
    if (!stripped) return null;
    const parsed = JSON.parse(stripped);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

interface RawTsConfig {
  extends?: string | string[];
  compilerOptions?: {
    baseUrl?: string;
    paths?: Record<string, string[]>;
  };
}

function readConfigText(
  absPath: string,
  root: string,
  sources?: Record<string, string>
): string | null {
  if (sources) {
    const rel = normalizePosix(path.relative(root, absPath));
    if (rel in sources) return sources[rel];
    return null;
  }
  try {
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) return null;
    return fs.readFileSync(absPath, 'utf8');
  } catch {
    return null;
  }
}

function resolveExtendsFile(
  extendsSpec: string,
  fromDir: string,
  root: string,
  sources?: Record<string, string>
): string | null {
  // Suporta extends local (relativo) em pelo menos 1 nível
  if (!extendsSpec.startsWith('.') && !path.isAbsolute(extendsSpec)) {
    return null;
  }
  const base = path.resolve(fromDir, extendsSpec);
  const candidates = [base, `${base}.json`, path.join(base, 'tsconfig.json')];
  for (const candidate of candidates) {
    if (readConfigText(candidate, root, sources) !== null) {
      return candidate;
    }
  }
  return null;
}

function resolveSingleConfig(
  absConfigPath: string,
  root: string,
  sources?: Record<string, string>,
  visited = new Set<string>(),
  depth = 0
): PathAliasConfig | null {
  if (depth > 4 || visited.has(absConfigPath)) return null;
  const raw = readConfigText(absConfigPath, root, sources);
  if (raw === null) return null;

  visited.add(absConfigPath);
  const parsed = parseJsonc(raw) as RawTsConfig | null;
  if (!parsed) return null;

  const configDir = path.dirname(absConfigPath);
  let mergedBaseUrl: string | undefined;
  let mergedPaths: Record<string, string[]> = {};

  const extendsList = Array.isArray(parsed.extends)
    ? parsed.extends
    : typeof parsed.extends === 'string'
    ? [parsed.extends]
    : [];

  for (const ext of extendsList) {
    const parentPath = resolveExtendsFile(ext, configDir, root, sources);
    if (!parentPath) continue;
    const parentResolved = resolveSingleConfig(parentPath, root, sources, new Set(visited), depth + 1);
    if (!parentResolved) continue;
    if (parentResolved.baseUrl) {
      mergedBaseUrl = parentResolved.baseUrl;
    }
    mergedPaths = { ...mergedPaths, ...parentResolved.paths };
  }

  const co = parsed.compilerOptions;
  if (co && typeof co === 'object') {
    if (typeof co.baseUrl === 'string' && co.baseUrl.trim()) {
      mergedBaseUrl = path.resolve(configDir, co.baseUrl.trim());
    }

    if (co.paths && typeof co.paths === 'object') {
      const targetAnchor = mergedBaseUrl ?? configDir;
      for (const [alias, targets] of Object.entries(co.paths)) {
        if (!Array.isArray(targets)) continue;
        const resolvedTargets = targets
          .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
          .map((t) => path.resolve(targetAnchor, t.trim()));
        if (resolvedTargets.length > 0) {
          mergedPaths[alias] = resolvedTargets;
        }
      }
    }
  }

  return {
    configPath: normalizePosix(path.relative(root, absConfigPath)),
    configDir,
    baseUrl: mergedBaseUrl,
    paths: mergedPaths,
  };
}

/**
 * Busca e faz parse tolerante (JSONC + extends local) de tsconfig.json e jsconfig.json
 * na raiz do repositório, em subpastas comuns (frontend/, backend/, src/) e em arquivos conhecidos.
 */
export function loadPathAliases(
  repoPath: string,
  sources?: Record<string, string>,
  discoveredFiles?: string[]
): PathAliasConfig[] {
  const root = path.resolve(repoPath);
  const candidateRelPaths = new Set<string>();

  for (const subdir of COMMON_CONFIG_SUBDIRS) {
    for (const fileName of CONFIG_FILENAMES) {
      const rel = subdir ? `${subdir}/${fileName}` : fileName;
      candidateRelPaths.add(rel);
    }
  }

  const extraList = discoveredFiles ?? (sources ? Object.keys(sources) : []);
  for (const file of extraList) {
    if (CONFIG_FILENAMES.includes(path.basename(file))) {
      candidateRelPaths.add(normalizePosix(file));
    }
  }

  const configs: PathAliasConfig[] = [];
  for (const rel of candidateRelPaths) {
    const absPath = path.join(root, rel);
    const resolved = resolveSingleConfig(absPath, root, sources);
    if (resolved) {
      configs.push(resolved);
    }
  }

  // Mais específico (subpasta mais profunda) primeiro; tsconfig.json tem prioridade sobre jsconfig.json no mesmo dir
  return configs.sort((a, b) => {
    if (b.configDir.length !== a.configDir.length) {
      return b.configDir.length - a.configDir.length;
    }
    const aIsTs = path.basename(a.configPath) === 'tsconfig.json' ? 0 : 1;
    const bIsTs = path.basename(b.configPath) === 'tsconfig.json' ? 0 : 1;
    return aIsTs - bIsTs;
  });
}

function inferZone(filePath: string): BlastNode['zone'] {
  const lower = filePath.toLowerCase();
  if (
    lower.includes('client') ||
    lower.includes('frontend') ||
    lower.includes('component') ||
    lower.includes('page')
  ) {
    return 'client';
  }
  if (
    lower.includes('route') ||
    lower.includes('controller') ||
    lower.includes('endpoint') ||
    lower.includes('api')
  ) {
    return 'entry';
  }
  if (
    lower.includes('db') ||
    lower.includes('sql') ||
    lower.includes('repo') ||
    lower.includes('model') ||
    lower.includes('store')
  ) {
    return 'data';
  }
  if (lower.includes('ai') || lower.includes('llm') || lower.includes('vector') || lower.includes('chat')) {
    return 'ai';
  }
  return 'core';
}

function methodsMatch(clientMethod: HttpContractEndpoint['method'], backendMethod: HttpContractEndpoint['method']): boolean {
  if (clientMethod === 'ANY' || backendMethod === 'ANY') return true;
  return clientMethod === backendMethod;
}

export async function buildStaticBlastRadius(
  repoPath: string,
  modifiedFiles: string[],
  sources?: Record<string, string>
): Promise<StaticBlast> {
  const root = path.resolve(repoPath);
  const allFiles = (sources ? Object.keys(sources) : walkRepo(root, root)).filter(
    (f) => !f.split('/').some((part) => IGNORED_DIRS.has(part))
  );
  const known = new Set([...allFiles, ...modifiedFiles]);
  const modified = new Set(modifiedFiles);
  const aliasConfigs = loadPathAliases(root, sources, allFiles);

  function resolveModule(importer: string, spec: string): string | undefined {
    const dir = path.dirname(path.join(root, importer));
    const applicableConfigs = aliasConfigs.filter(
      (c) => dir === c.configDir || dir.startsWith(c.configDir + path.sep)
    );
    const candidates: string[] = [];

    if (path.extname(importer) === '.py') {
      const dots = spec.match(/^\.+/)?.[0].length ?? 0;
      const modulePath = spec.slice(dots).replaceAll('.', '/');
      candidates.push(
        dots
          ? path.resolve(dir, ...Array(Math.max(0, dots - 1)).fill('..'), modulePath)
          : path.resolve(root, modulePath)
      );
    } else if (spec.startsWith('.')) {
      candidates.push(path.resolve(dir, spec));
    } else {
      for (const config of applicableConfigs) {
        for (const [alias, resolvedTargets] of Object.entries(config.paths)) {
          const hasWildcard = alias.includes('*');
          const [prefix, suffix = ''] = alias.split('*');
          const matched = hasWildcard
            ? spec.startsWith(prefix) && spec.endsWith(suffix) && spec.length >= prefix.length + suffix.length
            : spec === alias;
          if (!matched) continue;

          const middle = hasWildcard ? spec.slice(prefix.length, spec.length - suffix.length) : '';
          for (const targetPattern of resolvedTargets) {
            candidates.push(hasWildcard ? targetPattern.replace('*', middle) : targetPattern);
          }
        }
        if (config.baseUrl) {
          candidates.push(path.resolve(config.baseUrl, spec));
        }
      }
    }

    for (const candidate of candidates) {
      const relative = normalizePosix(path.relative(root, candidate));
      const stem = relative.replace(/\.(js|jsx|mjs|cjs)$/, '');
      const probeList = [
        relative,
        ...TS_JS_EXTENSIONS.map((ext) => stem + ext),
        ...TS_JS_EXTENSIONS.map((ext) => relative + ext),
        `${relative}.py`,
        ...TS_JS_EXTENSIONS.map((ext) => `${relative}/index${ext}`),
        `${relative}/__init__.py`,
      ];
      for (const name of probeList) {
        if (known.has(name)) return name;
      }
    }
    return undefined;
  }

  const modules = new Map<string, AstDependencies>();
  const httpContractsByFile = new Map<string, HttpContracts>();
  const edges: BlastEdge[] = [];

  for (const file of allFiles.filter((f) => CODE_EXTENSIONS.has(path.extname(f)))) {
    let content: string;
    try {
      content = sources ? sources[file] : fs.readFileSync(path.join(root, file), 'utf8');
    } catch {
      continue;
    }
    const [deps, contracts] = await Promise.all([
      extractAstDependencies(file, content),
      extractHttpContracts(file, content),
    ]);
    modules.set(file, deps);
    if (contracts.definitions.length > 0 || contracts.calls.length > 0) {
      httpContractsByFile.set(file, contracts);
    }
  }

  // Propagação de re-exports (barrels)
  const exported = new Map(
    [...modules].map(([file, deps]) => [file, new Set(deps.exports.filter((s) => s !== '*'))])
  );
  let exportGrowth = true;
  while (exportGrowth) {
    exportGrowth = false;
    for (const [file, deps] of modules) {
      for (const imp of deps.imports.filter((i) => i.kind === 'export')) {
        const target = resolveModule(file, imp.source);
        if (!target) continue;
        const names = imp.symbols.includes('*')
          ? [...(exported.get(target) ?? [])]
          : imp.bindings.map((b) => b.local);
        for (const name of names) {
          if (!exported.get(file)!.has(name)) {
            exported.get(file)!.add(name);
            exportGrowth = true;
          }
        }
      }
    }
  }

  // Arestas de imports/exports/require estáticos
  for (const [file, deps] of modules) {
    for (const imp of deps.imports) {
      const targets = new Set([resolveModule(file, imp.source)]);
      if (file.endsWith('.py')) {
        for (const symbol of imp.symbols.filter((s) => s !== '*')) {
          targets.add(
            resolveModule(file, imp.source + (imp.source.endsWith('.') ? '' : '.') + symbol)
          );
        }
      }
      for (const target of targets) {
        if (!target || target === file) continue;
        const consumed = imp.bindings.flatMap((b) =>
          deps.calls
            .filter((c) => c === b.local || c.startsWith(b.local + '.'))
            .map((c) => (b.imported === '*' ? c.slice(b.local.length + 1) || '*' : b.imported))
        );
        const imported = imp.symbols.includes('*') ? [...(exported.get(target) ?? [])] : imp.symbols;
        const symbols = [...new Set([...imported, ...consumed])];
        const id = `e-${file}-${target}`;
        const existing = edges.find((e) => e.id === id);
        const label = `${imp.kind === 'export' ? 'reexporta' : 'importa'} ${symbols.join(', ') || imp.source}`;
        if (existing) existing.label += '; ' + label;
        else edges.push({ id, from: `node-${file}`, to: `node-${target}`, label });
      }
    }
  }

  // Arestas de contratos HTTP Front-end <-> Back-end
  const httpClientFiles = new Set<string>();
  const backendDefs: Array<{ file: string; endpoint: HttpContractEndpoint }> = [];
  for (const [file, contracts] of httpContractsByFile) {
    for (const endpoint of contracts.definitions) {
      backendDefs.push({ file, endpoint });
    }
  }

  for (const [clientFile, contracts] of httpContractsByFile) {
    if (contracts.calls.length === 0) continue;
    for (const call of contracts.calls) {
      for (const { file: backendFile, endpoint: def } of backendDefs) {
        if (clientFile === backendFile) continue;
        if (call.normalizedPath !== def.normalizedPath) continue;
        if (!methodsMatch(call.method, def.method)) continue;

        const effectiveMethod = def.method !== 'ANY' ? def.method : call.method !== 'ANY' ? call.method : 'HTTP';
        const routeLabel =
          effectiveMethod === 'HTTP'
            ? `HTTP ${def.normalizedPath}`
            : `HTTP ${effectiveMethod} ${def.normalizedPath}`;
        const id = `e-http-${clientFile}-${backendFile}-${effectiveMethod}-${def.normalizedPath}`;
        if (!edges.some((e) => e.id === id)) {
          edges.push({
            id,
            from: `node-${clientFile}`,
            to: `node-${backendFile}`,
            label: routeLabel,
          });
        }
        httpClientFiles.add(clientFile);
      }
    }
  }

  // Alcançabilidade reversa inclui consumidores via barrels, aliases, múltiplos níveis e contratos HTTP
  const impacted = new Set(modifiedFiles);
  let grew = true;
  while (grew) {
    grew = false;
    for (const edge of edges) {
      const fromFile = edge.from.slice(5);
      const toFile = edge.to.slice(5);
      if (impacted.has(toFile) && !impacted.has(fromFile)) {
        impacted.add(fromFile);
        grew = true;
      }
    }
  }

  const relevantEdges = edges.filter(
    (e) => impacted.has(e.from.slice(5)) && impacted.has(e.to.slice(5))
  );
  const degree = (f: string) =>
    relevantEdges.filter((e) => e.from === `node-${f}` || e.to === `node-${f}`).length;
  const files = [...impacted].sort((a, b) => degree(b) - degree(a) || a.localeCompare(b));

  return {
    nodes: files.map((f) => ({
      id: `node-${f}`,
      label: path.basename(f),
      sublabel: path.dirname(f),
      zone: httpClientFiles.has(f) ? 'client' : inferZone(f),
      status: modified.has(f) ? 'modified' : 'indirect_impact',
      files: [f],
      findingIds: [],
    })),
    edges: relevantEdges,
    indirectlyImpacted: files.filter((f) => !modified.has(f)),
  };
}

/** Select after findings exist so critical paths take precedence over coupling. */
export function limitBlastRadius(
  blast: StaticBlast,
  findings: CodeFinding[],
  defaultVisibleLimit = 12,
  maxNodes = 80
): StaticBlast {
  const criticalExploitNodeIds = new Set<string>();
  for (const f of findings) {
    if (f.severity === 'critical' && Array.isArray(f.exploitPathNodeIds)) {
      for (const id of f.exploitPathNodeIds) {
        criticalExploitNodeIds.add(id);
      }
    }
  }

  const score = (node: BlastNode) =>
    findings.reduce(
      (n, f) =>
        n +
        (node.files.includes(f.filePath) || f.exploitPathNodeIds?.includes(node.id)
          ? f.severity === 'critical'
            ? 10000
            : 100
          : 0),
      0
    ) + blast.edges.filter((e) => e.from === node.id || e.to === node.id).length;

  const sorted = [...blast.nodes]
    .sort((a, b) => score(b) - score(a) || a.id.localeCompare(b.id))
    .slice(0, maxNodes);

  const nodes: BlastNode[] = sorted.map((node, index) => ({
    ...node,
    defaultVisible: index < defaultVisibleLimit || criticalExploitNodeIds.has(node.id),
  }));

  const ids = new Set(nodes.map((n) => n.id));
  return {
    ...blast,
    nodes,
    edges: blast.edges.filter((e) => ids.has(e.from) && ids.has(e.to)),
  };
}
