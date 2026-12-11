import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import Parser from 'web-tree-sitter';
import type { SyntaxNode } from 'web-tree-sitter';
import type { Complexity, ContextUnit, FileDiff } from '../types/review.js';

const require = createRequire(import.meta.url);
const languages = new Map<string, Promise<Parser.Language>>();
const warned = new Set<string>();
let initialized: Promise<void> | undefined;
const grammar: Record<string, string> = {
  '.ts': 'typescript',
  '.tsx': 'tsx',
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.py': 'python',
  '.go': 'go',
  '.java': 'java',
  '.rs': 'rust',
  '.rb': 'ruby',
  '.cs': 'c_sharp',
};
export interface AstContextUnit extends ContextUnit { symbolName: string; endLine: number; signature: string; revision: 'old' | 'new' }
export interface AstDependency { source: string; symbols: string[]; bindings: { imported: string; local: string }[]; kind: 'import' | 'export' | 'require' }
export interface AstDependencies { imports: AstDependency[]; calls: string[]; exports: string[]; supported: boolean }
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'ANY';
export interface HttpContractEndpoint {
  method: HttpMethod;
  rawPath: string;
  normalizedPath: string;
  line: number;
}
export interface HttpContracts {
  definitions: HttpContractEndpoint[];
  calls: HttpContractEndpoint[];
}
export interface SymbolUsageSnippet {
  filePath: string;
  symbolName: string;
  line: number;
  enclosingSymbol: string;
  insideLoop: boolean;
  snippet: string; // ±6 linhas com números de linha
}
export interface SignatureDiff {
  filePath: string;
  symbolName: string;
  changeKinds: Array<
    'removed' | 'params_changed' | 'return_type_changed' | 'async_changed' | 'signature_changed'
  >;
  summary: string;
  oldSignature: string;
  newSignature: string | null;
}

async function parse<T>(filePath: string, source: string, fallback: T, visit: (root: SyntaxNode) => T): Promise<T> {
  const name = grammar[path.extname(filePath)];
  if (!name) return fallback;
  let parser: Parser | undefined;
  let tree: Parser.Tree | undefined;
  try {
    initialized ??= Parser.init();
    await initialized;
    if (!languages.has(name)) languages.set(name, Parser.Language.load(require.resolve(`tree-sitter-wasms/out/tree-sitter-${name}.wasm`)));
    parser = new Parser();
    parser.setLanguage(await languages.get(name)!);
    tree = parser.parse(source);
    return visit(tree.rootNode);
  } catch (error) {
    if (!warned.has(name)) { warned.add(name); console.warn(`AST indisponível (${name}):`, error instanceof Error ? error.message : error); }
    return fallback;
  } finally { tree?.delete(); parser?.delete(); }
}
function walk(node: SyntaxNode, visit: (node: SyntaxNode) => void): void {
  visit(node);
  for (const child of node.namedChildren) walk(child, visit);
}
const field = (node: SyntaxNode, name: string) => node.childForFieldName(name);
const unquote = (node: SyntaxNode | null) => node?.text.replace(/^['"]|['"]$/g, '') ?? '';

const DECISION_NODE_TYPES = new Set([
  'if_statement',
  'elif_clause',
  'if_expression',
  'if',
  'elsif',
  'unless',
  'for_statement',
  'for_in_statement',
  'for_of_statement',
  'for_range_statement',
  'enhanced_for_statement',
  'foreach_statement',
  'for_each_statement',
  'for_expression',
  'for',
  'while_statement',
  'while_expression',
  'while',
  'until',
  'do_statement',
  'loop_expression',
  'switch_case',
  'case_clause',
  'expression_case',
  'type_case',
  'communication_case',
  'switch_section',
  'switch_block_statement_group',
  'switch_rule',
  'match_arm',
  'when',
  'catch_clause',
  'except_clause',
  'rescue',
  'ternary_expression',
  'conditional_expression',
  'conditional',
]);

const BOOLEAN_OPERATOR_NODE_TYPES = new Set(['binary_expression', 'boolean_operator', 'binary']);
const BOOLEAN_OPERATORS = new Set(['&&', '||', '??', 'and', 'or']);

const NESTING_CONTROL_NODE_TYPES = new Set([
  'if_statement',
  'if_expression',
  'if',
  'unless',
  'for_statement',
  'for_in_statement',
  'for_of_statement',
  'for_range_statement',
  'enhanced_for_statement',
  'foreach_statement',
  'for_each_statement',
  'for_expression',
  'for',
  'while_statement',
  'while_expression',
  'while',
  'until',
  'do_statement',
  'loop_expression',
  'switch_statement',
  'switch_expression',
  'expression_switch_statement',
  'type_switch_statement',
  'select_statement',
  'match_expression',
  'case',
  'try_statement',
  'try_expression',
  'begin',
  'catch_clause',
  'except_clause',
  'rescue',
]);

function incrementsControlNesting(node: SyntaxNode): boolean {
  if (!NESTING_CONTROL_NODE_TYPES.has(node.type)) return false;
  if (node.type === 'if_statement' && node.parent?.type === 'else_clause') {
    return false;
  }
  if (
    (node.type === 'catch_clause' || node.type === 'except_clause' || node.type === 'rescue') &&
    (node.parent?.type === 'try_statement' ||
      node.parent?.type === 'try_expression' ||
      node.parent?.type === 'begin')
  ) {
    return false;
  }
  return true;
}

/**
 * Calcula complexidade ciclomática real, profundidade máxima de aninhamento
 * e contagem de linhas de um nó AST de função/método/classe.
 */
export function computeStructuralComplexity(node: SyntaxNode): {
  cyclomatic: number;
  maxNestingDepth: number;
  lineCount: number;
  complexity: Complexity;
} {
  let decisionPoints = 0;
  let maxNestingDepth = 0;

  const visit = (cur: SyntaxNode, depth: number): void => {
    if (DECISION_NODE_TYPES.has(cur.type)) {
      decisionPoints++;
    } else if (BOOLEAN_OPERATOR_NODE_TYPES.has(cur.type)) {
      const op = field(cur, 'operator')?.text;
      if (op && BOOLEAN_OPERATORS.has(op)) {
        decisionPoints++;
      }
    }

    const nextDepth = incrementsControlNesting(cur) ? depth + 1 : depth;
    if (nextDepth > maxNestingDepth) {
      maxNestingDepth = nextDepth;
    }

    for (const child of cur.namedChildren) {
      visit(child, nextDepth);
    }
  };

  for (const child of node.namedChildren) {
    visit(child, 0);
  }

  const cyclomatic = 1 + decisionPoints;
  const startLine = node.startPosition.row + 1;
  const endLine = node.endPosition.row + (node.endPosition.column === 0 ? 0 : 1);
  const lineCount = Math.max(1, endLine - startLine + 1);
  const complexity: Complexity =
    cyclomatic >= 10 || maxNestingDepth >= 4 || lineCount >= 80
      ? 'high'
      : cyclomatic >= 5 || maxNestingDepth >= 3 || lineCount >= 35
        ? 'medium'
        : 'low';

  return { cyclomatic, maxNestingDepth, lineCount, complexity };
}

const CONTEXT_UNIT_NODE_TYPES = new Set([
  'function_declaration',
  'generator_function_declaration',
  'method_definition',
  'class_declaration',
  'function_definition',
  'class_definition',
  'method_declaration',
  'type_spec',
  'constructor_declaration',
  'interface_declaration',
  'struct_declaration',
  'function_item',
  'impl_item',
  'struct_item',
  'trait_item',
  'method',
  'singleton_method',
  'class',
  'module',
]);

/** Coordinates always refer to the exact full source, never reconstructed hunks. */
export async function extractAstContextUnits(file: FileDiff, source: string, revision: 'old' | 'new' = file.status === 'deleted' ? 'old' : 'new'): Promise<AstContextUnit[]> {
  const changed = file.lines.filter(l => revision === 'old' ? l.type === 'remove' : l.type === 'add').map(l => revision === 'old' ? l.oldLineNumber : l.newLineNumber).filter((n): n is number => n !== undefined);
  return parse(file.filePath, source, [], root => {
    const units: AstContextUnit[] = [];
    walk(root, node => {
      const arrow = node.type === 'arrow_function' && node.parent?.type === 'variable_declarator';
      if (!arrow && !CONTEXT_UNIT_NODE_TYPES.has(node.type)) return;
      if ((node.type === 'module' || node.type === 'class' || node.type === 'method') && !file.filePath.endsWith('.rb')) return;
      let symbolName = 'default';
      if (arrow) {
        symbolName = field(node.parent!, 'name')?.text ?? 'default';
      } else if (node.type === 'impl_item') {
        const traitNode = field(node, 'trait');
        const typeNode = field(node, 'type');
        symbolName = traitNode
          ? `${traitNode.text} for ${typeNode?.text ?? 'impl'}`
          : (typeNode?.text ?? 'impl');
      } else {
        symbolName = field(node, 'name')?.text ?? 'default';
      }
      const startLine = node.startPosition.row + 1;
      const endLine = node.endPosition.row + (node.endPosition.column === 0 ? 0 : 1);
      if (!changed.some(line => line >= startLine && line <= endLine)) return;
      const body = field(node, 'body') ?? (node.type === 'type_spec' ? field(node, 'type') : null);
      const signature = (arrow ? `${symbolName} = ` : '') + source.slice(node.startIndex, body?.startIndex ?? node.endIndex).trim();
      const metrics = computeStructuralComplexity(node);
      units.push({
        id: `ast:${file.filePath}:${revision}:${node.startIndex}:${node.type}`,
        filePath: file.filePath,
        title: symbolName,
        symbolName,
        startLine,
        endLine,
        lineRange: `${startLine}-${endLine}`,
        signature,
        revision,
        summary: '',
        complexity: metrics.complexity,
        cyclomaticComplexity: metrics.cyclomatic,
        maxNestingDepth: metrics.maxNestingDepth,
        lineCount: metrics.lineCount,
      });
    });
    return units;
  });
}
export async function extractTouchedSymbols(file: FileDiff, source: string, oldSource?: string) {
  const units = await extractAstContextUnits(file, source);
  const removed = oldSource === undefined || file.status === 'deleted' ? [] : await extractAstContextUnits(file, oldSource, 'old');
  const changed = new Set(file.lines.filter(l => file.status === 'deleted' ? l.type === 'remove' : l.type === 'add').map(l => file.status === 'deleted' ? l.oldLineNumber : l.newLineNumber));
  const routes = await parse<{ name: string; signature: string; revision: string }[]>(file.filePath, source, [], root => {
    const found: { name: string; signature: string; revision: string }[] = [];
    walk(root, node => {
      if (node.type !== 'call_expression') return;
      const fn = field(node, 'function');
      const method = fn && field(fn, 'property');
      const arg = field(node, 'arguments')?.namedChildren[0];
      if (!method || !['get','post','put','patch','delete','options','head','route','use'].includes(method.text) || arg?.type !== 'string') return;
      if (![...changed].some(line => line !== undefined && line >= node.startPosition.row + 1 && line <= node.endPosition.row + 1)) return;
      found.push({ name: `${method.text.toUpperCase()} ${unquote(arg)}`, signature: `${fn!.text}(${arg.text}, …)`, revision: file.status === 'deleted' ? 'old' : 'new' });
    });
    return found;
  });
  return { filePath: file.filePath, status: file.status, additions: file.additions, deletions: file.deletions, supported: !!grammar[path.extname(file.filePath)], symbols: [...units, ...removed].map(u => ({ name: u.symbolName, signature: u.signature, revision: u.revision })).concat(routes as { name: string; signature: string; revision: 'old' | 'new' }[]) };
}
export async function readAstSource(repoPath: string, filePath: string): Promise<string> {
  try { return await fs.readFile(path.join(repoPath, filePath), 'utf8'); } catch { return ''; }
}
export async function extractAstDependencies(filePath: string, source: string): Promise<AstDependencies> {
  return parse(filePath, source, { imports: [], calls: [], exports: [], supported: false }, root => {
    const result: AstDependencies = { imports: [], calls: [], exports: [], supported: true };
    walk(root, node => {
      if (['call_expression', 'call'].includes(node.type)) {
        const fn = field(node, 'function') ?? field(node, 'method');
        if (fn) result.calls.push(fn.text);
        if (fn?.text === 'require' && !filePath.endsWith('.rb')) {
          const arg = field(node, 'arguments')?.namedChildren[0];
          if (arg?.type === 'string') {
            const binding = node.parent?.type === 'variable_declarator' ? field(node.parent, 'name') : null;
            const bindings = binding?.type === 'object_pattern' ? binding.namedChildren.map(n => ({ imported: field(n, 'key')?.text ?? n.text, local: field(n, 'value')?.text ?? n.text })) : binding ? [{ imported: '*', local: binding.text }] : [];
            result.imports.push({ source: unquote(arg), symbols: bindings.map(b => b.imported), bindings, kind: 'require' });
          }
        }
        if (filePath.endsWith('.rb') && (fn?.text === 'require' || fn?.text === 'require_relative')) {
          const arg = field(node, 'arguments')?.namedChildren[0];
          if (arg?.type === 'string') {
            const sourceStr = unquote(arg);
            if (sourceStr) {
              result.imports.push({
                source: sourceStr,
                symbols: ['*'],
                bindings: [{ imported: '*', local: path.posix.basename(sourceStr) }],
                kind: 'require',
              });
            }
          }
        }
      }
      if (node.type === 'import_spec') {
        const importPath = unquote(field(node, 'path'));
        if (importPath) {
          const aliasNode = field(node, 'name');
          const local = aliasNode?.text ?? path.posix.basename(importPath);
          result.imports.push({
            source: importPath,
            symbols: ['*'],
            bindings: [{ imported: '*', local }],
            kind: 'import',
          });
        }
      }
      if (filePath.endsWith('.java') && node.type === 'import_declaration') {
        const target = node.namedChildren.find(
          (c) => c.type === 'scoped_identifier' || c.type === 'identifier'
        );
        if (target) {
          const hasWildcard = node.children.some((c) => c.type === 'asterisk');
          const sourceStr = hasWildcard ? `${target.text}.*` : target.text;
          const imported = hasWildcard ? '*' : (target.text.split('.').pop() ?? target.text);
          result.imports.push({
            source: sourceStr,
            symbols: [imported],
            bindings: [{ imported, local: imported }],
            kind: 'import',
          });
        }
      }
      if (node.type === 'use_declaration') {
        const arg = field(node, 'argument');
        if (arg) {
          if (arg.type === 'scoped_use_list') {
            const basePath = field(arg, 'path')?.text ?? '';
            const useList = arg.namedChildren.find((c) => c.type === 'use_list');
            const items = useList ? useList.namedChildren.map((c) => c.text) : [];
            const bindings = items.map((item) => ({ imported: item, local: item }));
            result.imports.push({
              source: basePath || arg.text.replace(/\s+/g, ''),
              symbols: items.length > 0 ? items : ['*'],
              bindings: bindings.length > 0 ? bindings : [{ imported: '*', local: '*' }],
              kind: 'import',
            });
          } else if (arg.type === 'use_as_clause') {
            const pathNode = field(arg, 'path');
            const aliasNode = field(arg, 'alias');
            const sourceStr = pathNode?.text ?? arg.text;
            const imported = sourceStr.split('::').pop() ?? sourceStr;
            const local = aliasNode?.text ?? imported;
            result.imports.push({
              source: sourceStr,
              symbols: [imported],
              bindings: [{ imported, local }],
              kind: 'import',
            });
          } else {
            const sourceStr = arg.text.replace(/\s+/g, '');
            const imported = sourceStr.endsWith('::*') ? '*' : (sourceStr.split('::').pop() ?? sourceStr);
            result.imports.push({
              source: sourceStr,
              symbols: [imported],
              bindings: [{ imported, local: imported }],
              kind: 'import',
            });
          }
        }
      }
      if (node.type === 'using_directive') {
        const targets = node.namedChildren.filter(
          (c) => c.type === 'qualified_name' || c.type === 'identifier'
        );
        const aliasNode = field(node, 'name');
        const target = targets.length > 0 ? targets[targets.length - 1] : null;
        if (target) {
          const sourceStr = target.text;
          const local = aliasNode?.text ?? (sourceStr.split('.').pop() ?? sourceStr);
          result.imports.push({
            source: sourceStr,
            symbols: ['*'],
            bindings: [{ imported: '*', local }],
            kind: 'import',
          });
        }
      }
      if (['import_statement', 'export_statement', 'import_from_statement'].includes(node.type)) {
        const module = field(node, 'source') ?? field(node, 'module_name');
        if (filePath.endsWith('.py') && node.type === 'import_statement') {
          for (const name of node.childrenForFieldName('name')) {
            const imported = field(name, 'name')?.text ?? name.text;
            const local = field(name, 'alias')?.text ?? imported;
            result.imports.push({ source: imported, symbols: ['*'], bindings: [{ imported: '*', local }], kind: 'import' });
          }
        }
        const bindings: AstDependency['bindings'] = [];
        walk(node, child => {
          if (child.type === 'import_specifier' || child.type === 'export_specifier') bindings.push({ imported: field(child, 'name')?.text ?? child.text, local: field(child, 'alias')?.text ?? field(child, 'name')?.text ?? child.text });
          if (child.type === 'namespace_import') bindings.push({ imported: '*', local: child.namedChildren[0]?.text ?? '*' });
          if (child.type === 'import_clause') for (const c of child.namedChildren.filter(c => c.type === 'identifier')) bindings.push({ imported: 'default', local: c.text });
        });
        if (node.type === 'import_from_statement') for (const c of node.childrenForFieldName('name')) bindings.push({ imported: field(c, 'name')?.text ?? c.text, local: field(c, 'alias')?.text ?? c.text });
        if (module && node.type === 'export_statement' && bindings.length === 0) bindings.push({ imported: '*', local: '*' });
        if (module) result.imports.push({ source: unquote(module), symbols: bindings.map(b => b.imported), bindings, kind: node.type === 'export_statement' ? 'export' : 'import' });
        if (node.type === 'export_statement') {
          const declaration = field(node, 'declaration');
          if (declaration) { const name = field(declaration, 'name'); if (name) result.exports.push(name.text); for (const child of declaration.namedChildren) if (child.type === 'variable_declarator') { const name = field(child, 'name'); if (name) result.exports.push(name.text); } }
          result.exports.push(...bindings.map(b => b.local));
        }
      }
    });
    result.calls = [...new Set(result.calls)];
    return result;
  });
}

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete']);
const BACKEND_ROUTER_RE =
  /(^|\.)(app|router|server|fastify|hono|express|routes|apiRouter|[a-zA-Z0-9_]*Router|[a-zA-Z0-9_]*App)$/i;
const NON_HTTP_CLIENT_OBJECTS = new Set([
  'map',
  'set',
  'weakmap',
  'weakset',
  'headers',
  'params',
  'searchparams',
  'urlsearchparams',
  'cookies',
  'localstorage',
  'sessionstorage',
  'cache',
  'req',
  'res',
  'request',
  'response',
  'process',
  'fs',
  'path',
  'console',
  'reflect',
  'object',
  'array',
  'formdata',
  'store',
  'config',
  'env',
]);
const HTTP_WRAPPER_FN_RE = /(fetch|request|http|api|client|axios|swr|endpoint)/i;

function toHttpMethod(raw: string | null | undefined, fallback: HttpMethod = 'ANY'): HttpMethod {
  const upper = (raw ?? '').trim().toUpperCase();
  if (upper === 'GET' || upper === 'POST' || upper === 'PUT' || upper === 'PATCH' || upper === 'DELETE') {
    return upper;
  }
  return fallback;
}

/**
 * Normaliza uma rota HTTP removendo domínio/query/hash e convertendo parâmetros dinâmicos
 * (`:id`, `{id}`, `${id}`) para o token canônico `:param`.
 */
export function normalizeRoutePath(rawPath: string): string {
  let cleaned = rawPath.trim();
  if (!cleaned) return '';

  // Remove esquema e domínio (ex: https://api.example.com/api/users -> /api/users)
  cleaned = cleaned.replace(/^https?:\/\/[^/?#]+/i, '');

  // Remove prefixo de base URL em template string (ex: ${API_URL}/api/users -> /api/users)
  cleaned = cleaned.replace(/^\$\{[^}]+\}(?=\/)/, '');

  // Remove query string e fragmento (#...)
  cleaned = cleaned.split(/[?#]/)[0] ?? '';

  if (!cleaned) return '';

  // Converte interpolações de template literal (${...}) em :param
  cleaned = cleaned.replace(/\$\{[^}]+\}/g, ':param');

  // Converte parâmetros estilo OpenAPI/FastAPI ({id}, {user_id:int}) em :param
  cleaned = cleaned.replace(/\{[^}]+\}/g, ':param');

  // Converte parâmetros estilo Express/Hono (:id, :userId, :id(\d+)) em :param
  cleaned = cleaned.replace(/(^|\/):[A-Za-z_][A-Za-z0-9_-]*(?:\([^)]*\))?/g, '$1:param');

  // Normaliza múltiplas barras
  cleaned = cleaned.replace(/\/{2,}/g, '/');

  // Garante barra inicial
  if (!cleaned.startsWith('/')) {
    cleaned = `/${cleaned}`;
  }

  // Remove barra final (exceto raiz '/')
  if (cleaned.length > 1 && cleaned.endsWith('/')) {
    cleaned = cleaned.slice(0, -1);
  }

  return cleaned;
}

function unquotePythonOrJsString(node: SyntaxNode): string {
  const text = node.text.trim();
  return text.replace(/^[fFrRuUbB]*(?:"""|'''|"|')/, '').replace(/(?:"""|'''|"|')$/, '');
}

function extractUrlLiteral(node: SyntaxNode | null): string | null {
  if (!node) return null;
  if (node.type === 'string') {
    return unquotePythonOrJsString(node);
  }
  if (node.type === 'template_string') {
    return node.text.replace(/^`|`$/g, '');
  }
  if (node.type === 'binary_expression' && node.text.includes('+')) {
    const left = field(node, 'left');
    const right = field(node, 'right');
    const leftPart = left
      ? left.type === 'string' || left.type === 'template_string' || left.type === 'binary_expression'
        ? extractUrlLiteral(left)
        : '${expr}'
      : null;
    const rightPart = right
      ? right.type === 'string' || right.type === 'template_string' || right.type === 'binary_expression'
        ? extractUrlLiteral(right)
        : '${expr}'
      : null;
    if (leftPart !== null && rightPart !== null) {
      return `${leftPart}${rightPart}`;
    }
  }
  return null;
}

function isLikelyHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  if (trimmed.includes('/api/')) return true;
  if (/^https?:\/\/[^/]+\//i.test(trimmed)) return true;
  if (/^\$\{[^}]+\}\//.test(trimmed)) return true;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//') && trimmed.length > 1) return true;
  return false;
}

function extractMethodFromOptionsObject(node: SyntaxNode | null | undefined): HttpMethod | null {
  if (!node || node.type !== 'object') return null;
  for (const child of node.namedChildren) {
    if (child.type !== 'pair') continue;
    const key = field(child, 'key');
    const value = field(child, 'value');
    const keyText = key ? unquote(key) : '';
    if (keyText === 'method' && value) {
      const literal = extractUrlLiteral(value);
      if (literal) return toHttpMethod(literal, 'ANY');
    }
  }
  return null;
}

function extractUrlFromConfigObject(node: SyntaxNode | null | undefined): string | null {
  if (!node || node.type !== 'object') return null;
  for (const child of node.namedChildren) {
    if (child.type !== 'pair') continue;
    const key = field(child, 'key');
    const value = field(child, 'value');
    const keyText = key ? unquote(key) : '';
    if (keyText === 'url' && value) {
      return extractUrlLiteral(value);
    }
  }
  return null;
}

function findEnclosingControllerPrefix(decoratorNode: SyntaxNode): string {
  let cursor: SyntaxNode | null = decoratorNode.parent;
  while (cursor) {
    if (cursor.type === 'class_declaration' || cursor.type === 'class') {
      // Em TypeScript Tree-sitter, decorators da classe podem ser filhos diretos da class_declaration
      // ou irmãos anteriores dentro de export_statement
      const candidates: SyntaxNode[] = [...cursor.namedChildren];
      if (cursor.parent?.type === 'export_statement') {
        candidates.push(...cursor.parent.namedChildren);
      }
      for (const child of candidates) {
        if (child.type !== 'decorator') continue;
        const call = child.namedChildren.find((c) => c.type === 'call_expression');
        if (!call) continue;
        const fn = field(call, 'function');
        if (fn?.text === 'Controller') {
          const arg = field(call, 'arguments')?.namedChildren[0] ?? null;
          const prefix = extractUrlLiteral(arg);
          if (prefix) return prefix;
        }
      }
      break;
    }
    cursor = cursor.parent;
  }
  return '';
}

function joinRouteSegments(prefix: string, segment: string): string {
  const cleanPrefix = prefix.trim().replace(/\/+$/, '');
  const cleanSegment = segment.trim().replace(/^\/+/, '');
  if (!cleanPrefix) return segment;
  if (!cleanSegment) return cleanPrefix;
  return `${cleanPrefix}/${cleanSegment}`;
}

function collectHttpContracts(root: SyntaxNode): HttpContracts & {
  callNodes: Array<{ endpoint: HttpContractEndpoint; node: SyntaxNode }>;
} {
  const definitions: HttpContractEndpoint[] = [];
  const calls: HttpContractEndpoint[] = [];
  const callNodes: Array<{ endpoint: HttpContractEndpoint; node: SyntaxNode }> = [];
  const defSeen = new Set<string>();
  const callSeen = new Set<string>();

  const pushDef = (method: HttpMethod, rawPath: string, line: number) => {
    const normalizedPath = normalizeRoutePath(rawPath);
    if (!normalizedPath || normalizedPath === '/') return;
    const key = `${method}::${normalizedPath}::${line}`;
    if (defSeen.has(key)) return;
    defSeen.add(key);
    definitions.push({ method, rawPath, normalizedPath, line });
  };

  const pushCall = (method: HttpMethod, rawPath: string, line: number, node: SyntaxNode) => {
    const normalizedPath = normalizeRoutePath(rawPath);
    if (!normalizedPath || normalizedPath === '/') return;
    const key = `${method}::${normalizedPath}::${line}`;
    if (callSeen.has(key)) return;
    callSeen.add(key);
    const endpoint = { method, rawPath, normalizedPath, line };
    calls.push(endpoint);
    callNodes.push({ endpoint, node });
  };

    const decoratorCalls = new Set<number>();

    walk(root, (node) => {
      const line = node.startPosition.row + 1;

      // 1. Decoradores (NestJS: @Get/@Post/... e FastAPI/Flask: @app.get/@router.post/...)
      if (node.type === 'decorator') {
        const call = node.namedChildren.find((c) => c.type === 'call_expression' || c.type === 'call');
        if (!call) return;
        const fn = field(call, 'function');
        const argsNode = field(call, 'arguments');
        const args = argsNode?.namedChildren ?? [];
        if (!fn) return;

        // NestJS: @Get('/users'), @Post(':id')
        if (fn.type === 'identifier' && HTTP_METHODS.has(fn.text.toLowerCase())) {
          decoratorCalls.add(call.startIndex);
          const method = toHttpMethod(fn.text);
          const firstArg = args[0] ?? null;
          const rawSegment = extractUrlLiteral(firstArg) ?? '';
          const controllerPrefix = findEnclosingControllerPrefix(node);
          const combined = joinRouteSegments(controllerPrefix, rawSegment);
          if (combined) {
            pushDef(method, combined, line);
          }
          return;
        }

        // FastAPI / Flask / Express-like decorator: @app.get('/api/users/{id}'), @router.post(...)
        if (fn.type === 'attribute' || fn.type === 'member_expression') {
          const prop = field(fn, 'attribute') ?? field(fn, 'property');
          const propLower = prop?.text.toLowerCase() ?? '';
          if (HTTP_METHODS.has(propLower)) {
            decoratorCalls.add(call.startIndex);
            const firstArg = args.find((a) => a.type !== 'keyword_argument') ?? args[0] ?? null;
            const rawRoute = extractUrlLiteral(firstArg);
            if (rawRoute) {
              pushDef(toHttpMethod(propLower), rawRoute, line);
            }
            return;
          }
          if (propLower === 'route') {
            decoratorCalls.add(call.startIndex);
            const firstArg = args.find((a) => a.type !== 'keyword_argument') ?? null;
            const rawRoute = extractUrlLiteral(firstArg);
            if (rawRoute) {
              const methodsKw = args.find(
                (a) => a.type === 'keyword_argument' && field(a, 'name')?.text === 'methods'
              );
              const methodsText = methodsKw?.text ?? '';
              const matchedMethods = [...methodsText.matchAll(/\b(GET|POST|PUT|PATCH|DELETE)\b/gi)].map((m) =>
                toHttpMethod(m[1])
              );
              if (matchedMethods.length > 0) {
                for (const m of matchedMethods) pushDef(m, rawRoute, line);
              } else {
                pushDef('GET', rawRoute, line);
              }
            }
            return;
          }
        }
        return;
      }

      // 2. Express/Fastify/Hono route definitions & Client HTTP calls
      if (node.type !== 'call_expression' && node.type !== 'call') return;
      if (decoratorCalls.has(node.startIndex)) return;

      const fn = field(node, 'function');
      const args = field(node, 'arguments')?.namedChildren ?? [];
      if (!fn || args.length === 0) return;

      const fnText = fn.text;

      // 2a. fetch(...) / window.fetch(...) / globalThis.fetch(...)
      if (
        fnText === 'fetch' ||
        fnText === 'window.fetch' ||
        fnText === 'globalThis.fetch'
      ) {
        const rawUrl = extractUrlLiteral(args[0] ?? null);
        if (rawUrl && isLikelyHttpUrl(rawUrl)) {
          const secondArg = args[1];
          const explicitMethod = extractMethodFromOptionsObject(secondArg);
          const method: HttpMethod = explicitMethod ?? (secondArg && secondArg.type !== 'object' ? 'ANY' : 'GET');
          pushCall(method, rawUrl, line, node);
        }
        return;
      }

      // 2b. axios(...) direto
      if (fnText === 'axios') {
        if (args[0]?.type === 'object') {
          const rawUrl = extractUrlFromConfigObject(args[0]);
          const method = extractMethodFromOptionsObject(args[0]) ?? 'GET';
          if (rawUrl && isLikelyHttpUrl(rawUrl)) {
            pushCall(method, rawUrl, line, node);
          }
        } else {
          const rawUrl = extractUrlLiteral(args[0] ?? null);
          if (rawUrl && isLikelyHttpUrl(rawUrl)) {
            const method = extractMethodFromOptionsObject(args[1]) ?? 'GET';
            pushCall(method, rawUrl, line, node);
          }
        }
        return;
      }

      // 2c. Chamadas em membro: obj.get(...), obj.post(...), etc.
      if (fn.type === 'member_expression' || fn.type === 'attribute') {
        const obj = field(fn, 'object');
        const prop = field(fn, 'property') ?? field(fn, 'attribute');
        const objText = obj?.text ?? '';
        const propLower = prop?.text.toLowerCase() ?? '';

        if (HTTP_METHODS.has(propLower)) {
          const rawPath = extractUrlLiteral(args[0] ?? null);
          if (!rawPath) return;

          // Back-end: router|app.(get|post|put|patch|delete)
          if (BACKEND_ROUTER_RE.test(objText) && (rawPath.startsWith('/') || rawPath.includes('/api/'))) {
            pushDef(toHttpMethod(propLower), rawPath, line);
            return;
          }

          // Front-end / Client: axios.(get|...) ou wrappers HTTP (api.post, httpClient.get, ...)
          const lastObjSegment = objText.split('.').pop()?.toLowerCase() ?? '';
          if (!NON_HTTP_CLIENT_OBJECTS.has(lastObjSegment) && isLikelyHttpUrl(rawPath)) {
            pushCall(toHttpMethod(propLower), rawPath, line, node);
          }
          return;
        }

        // Wrapper de método genérico como apiClient.request('/api/...', { method: 'POST' })
        if (prop && HTTP_WRAPPER_FN_RE.test(prop.text)) {
          const rawUrl = extractUrlLiteral(args[0] ?? null);
          if (rawUrl && isLikelyHttpUrl(rawUrl)) {
            const explicitMethod = extractMethodFromOptionsObject(args[1]);
            const method: HttpMethod =
              explicitMethod ?? (propLower.includes('fetch') ? 'GET' : 'ANY');
            pushCall(method, rawUrl, line, node);
          }
        }
        return;
      }

      // 2d. Wrappers de função livre: apiFetch('/api/...'), request('/api/...', { method: 'POST' })
      if (fn.type === 'identifier' && HTTP_WRAPPER_FN_RE.test(fn.text)) {
        const rawUrl = extractUrlLiteral(args[0] ?? null);
        if (rawUrl && isLikelyHttpUrl(rawUrl)) {
          const explicitMethod = extractMethodFromOptionsObject(args[1]);
          const lower = fn.text.toLowerCase();
          const fallback: HttpMethod = lower.includes('post')
            ? 'POST'
            : lower.includes('put')
            ? 'PUT'
            : lower.includes('patch')
            ? 'PATCH'
            : lower.includes('del')
            ? 'DELETE'
            : lower.includes('fetch') || lower.includes('get') || lower.includes('swr')
            ? 'GET'
            : 'ANY';
          pushCall(explicitMethod ?? fallback, rawUrl, line, node);
        }
      }
    });

    return { definitions, calls, callNodes };
}

/**
 * Extrai definições de rotas Back-end e chamadas HTTP Front-end/Client usando a AST do Tree-sitter
 * (comentários são ignorados automaticamente pela gramática).
 */
export async function extractHttpContracts(filePath: string, source: string): Promise<HttpContracts> {
  return parse<HttpContracts>(filePath, source, { definitions: [], calls: [] }, (root) => {
    const { definitions, calls } = collectHttpContracts(root);
    return { definitions, calls };
  });
}

const LOOP_NODE_TYPES = new Set([
  'for_statement',
  'for_in_statement',
  'for_of_statement',
  'while_statement',
  'do_statement',
  'list_comprehension',
  'generator_expression',
]);

const ITERATOR_METHODS = new Set([
  'map',
  'forEach',
  'filter',
  'reduce',
  'flatMap',
  'some',
  'every',
]);

const HTTP_ROUTE_TARGET_RE = /^(GET|POST|PUT|PATCH|DELETE|ANY)\s+(\S+)$/i;

function httpMethodsCompatible(a: HttpMethod, b: HttpMethod): boolean {
  return a === 'ANY' || b === 'ANY' || a === b;
}

function getEnclosingInfo(node: SyntaxNode): { enclosingSymbol: string; insideLoop: boolean } {
  let insideLoop = false;
  let enclosingSymbol: string | null = null;
  let stoppedScope = false;

  let prev: SyntaxNode = node;
  let cur: SyntaxNode | null = node.parent;
  while (cur) {
    if (!stoppedScope) {
      if (LOOP_NODE_TYPES.has(cur.type)) {
        insideLoop = true;
      } else if (cur.type === 'call_expression') {
        const fn = field(cur, 'function');
        const args = field(cur, 'arguments');
        if (fn?.type === 'member_expression' && args && prev.id === args.id) {
          const prop = field(fn, 'property');
          if (prop && ITERATOR_METHODS.has(prop.text)) {
            insideLoop = true;
          }
        }
      }
    }

    if (!enclosingSymbol) {
      if (
        cur.type === 'function_declaration' ||
        cur.type === 'generator_function_declaration' ||
        cur.type === 'method_definition' ||
        cur.type === 'function_definition'
      ) {
        enclosingSymbol = field(cur, 'name')?.text ?? 'default';
        stoppedScope = true;
      } else if (
        (cur.type === 'arrow_function' || cur.type === 'function_expression') &&
        cur.parent?.type === 'variable_declarator'
      ) {
        enclosingSymbol = field(cur.parent, 'name')?.text ?? 'default';
        stoppedScope = true;
      } else if (cur.type === 'class_declaration' || cur.type === 'class_definition') {
        enclosingSymbol = field(cur, 'name')?.text ?? 'default';
        stoppedScope = true;
      }
    }

    prev = cur;
    cur = cur.parent;
  }

  return {
    enclosingSymbol: enclosingSymbol ?? '<module>',
    insideLoop,
  };
}

function formatNumberedSnippet(sourceLines: string[], line: number, radius = 6): string {
  const startLine = Math.max(1, line - radius);
  const endLine = Math.min(sourceLines.length, line + radius);
  const out: string[] = [];
  for (let ln = startLine; ln <= endLine; ln++) {
    out.push(`${ln}: ${sourceLines[ln - 1] ?? ''}`);
  }
  return out.join('\n');
}

/**
 * Extrai snippets (±6 linhas) de usos reais dos símbolos/rotas-alvo em um arquivo fonte
 * usando a AST do `web-tree-sitter` (ignorando comentários e strings automaticamente).
 */
export async function extractSymbolUsages(
  filePath: string,
  source: string,
  targetSymbols: string[],
  maxSnippetsPerFile = 3
): Promise<SymbolUsageSnippet[]> {
  if (!source || targetSymbols.length === 0 || maxSnippetsPerFile <= 0) return [];

  const cleanedTargets = [...new Set(targetSymbols.map((s) => s.trim()).filter(Boolean))];
  if (cleanedTargets.length === 0) return [];

  const httpTargets: Array<{ raw: string; method: HttpMethod; normalizedPath: string }> = [];
  const symbolSet = new Set<string>();
  for (const sym of cleanedTargets) {
    const httpMatch = HTTP_ROUTE_TARGET_RE.exec(sym);
    if (httpMatch) {
      const normalizedPath = normalizeRoutePath(httpMatch[2]);
      if (normalizedPath) {
        httpTargets.push({
          raw: sym,
          method: toHttpMethod(httpMatch[1], 'ANY'),
          normalizedPath,
        });
      }
    } else if (sym.startsWith('/')) {
      const normalizedPath = normalizeRoutePath(sym);
      if (normalizedPath) {
        httpTargets.push({ raw: sym, method: 'ANY', normalizedPath });
      }
    } else {
      symbolSet.add(sym);
    }
  }

  return parse<SymbolUsageSnippet[]>(filePath, source, [], (root) => {
    const candidates: Array<{ symbolName: string; line: number; node: SyntaxNode }> = [];

    if (symbolSet.size > 0) {
      walk(root, (node) => {
        if (node.type === 'call_expression' || node.type === 'call') {
          const fn = field(node, 'function');
          if (fn?.type === 'identifier' && symbolSet.has(fn.text)) {
            candidates.push({ symbolName: fn.text, line: fn.startPosition.row + 1, node });
          }
          return;
        }
        if (node.type === 'new_expression') {
          const ctor = field(node, 'constructor');
          if (ctor?.type === 'identifier' && symbolSet.has(ctor.text)) {
            candidates.push({ symbolName: ctor.text, line: node.startPosition.row + 1, node });
          }
          return;
        }
        if (node.type === 'jsx_opening_element' || node.type === 'jsx_self_closing_element') {
          const nameNode = field(node, 'name');
          if (nameNode?.type === 'identifier' && symbolSet.has(nameNode.text)) {
            candidates.push({ symbolName: nameNode.text, line: node.startPosition.row + 1, node });
          }
          return;
        }
        if (node.type === 'member_expression' || node.type === 'attribute') {
          const obj = field(node, 'object');
          const prop = field(node, 'property') ?? field(node, 'attribute');
          if (obj?.type === 'identifier' && symbolSet.has(obj.text)) {
            candidates.push({ symbolName: obj.text, line: obj.startPosition.row + 1, node });
          }
          if (prop && symbolSet.has(prop.text)) {
            candidates.push({ symbolName: prop.text, line: prop.startPosition.row + 1, node });
          }
          if (symbolSet.has(node.text)) {
            candidates.push({ symbolName: node.text, line: node.startPosition.row + 1, node });
          }
        }
      });
    }

    if (httpTargets.length > 0) {
      const { callNodes } = collectHttpContracts(root);
      for (const { endpoint, node } of callNodes) {
        for (const target of httpTargets) {
          if (
            endpoint.normalizedPath === target.normalizedPath &&
            httpMethodsCompatible(endpoint.method, target.method)
          ) {
            candidates.push({ symbolName: target.raw, line: endpoint.line, node });
          }
        }
      }
    }

    candidates.sort((a, b) => a.line - b.line || a.symbolName.localeCompare(b.symbolName));

    const sourceLines = source.split(/\r?\n/);
    const seen = new Set<string>();
    const snippets: SymbolUsageSnippet[] = [];

    for (const candidate of candidates) {
      const key = `${candidate.symbolName}::${candidate.line}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const { enclosingSymbol, insideLoop } = getEnclosingInfo(candidate.node);
      snippets.push({
        filePath,
        symbolName: candidate.symbolName,
        line: candidate.line,
        enclosingSymbol,
        insideLoop,
        snippet: formatNumberedSnippet(sourceLines, candidate.line, 6),
      });

      if (snippets.length >= maxSnippetsPerFile) break;
    }

    return snippets;
  });
}

interface ExtractedSignature {
  key: string;
  symbolName: string;
  params: string;
  returnType: string;
  isAsync: boolean;
  signature: string;
}

function findEnclosingClassName(node: SyntaxNode): string | null {
  let cur: SyntaxNode | null = node.parent;
  while (cur) {
    if (cur.type === 'class_declaration' || cur.type === 'class_definition') {
      return field(cur, 'name')?.text ?? null;
    }
    if (
      cur.type === 'function_declaration' ||
      cur.type === 'generator_function_declaration' ||
      cur.type === 'method_definition' ||
      cur.type === 'function_definition'
    ) {
      return null;
    }
    cur = cur.parent;
  }
  return null;
}

function normalizeParamText(raw: string): string {
  return raw
    .replace(/\s+/g, ' ')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .replace(/\s*,\s*/g, ', ')
    .replace(/,\s*\)/g, ')')
    .trim();
}

async function extractSignaturesFromSource(
  filePath: string,
  source: string
): Promise<ExtractedSignature[]> {
  if (!source) return [];
  return parse<ExtractedSignature[]>(filePath, source, [], (root) => {
    const list: ExtractedSignature[] = [];
    const keyCounts = new Map<string, number>();

    walk(root, (node) => {
      const isVarBound =
        (node.type === 'arrow_function' || node.type === 'function_expression') &&
        node.parent?.type === 'variable_declarator';
      const isNamedFn = [
        'function_declaration',
        'generator_function_declaration',
        'method_definition',
        'function_definition',
      ].includes(node.type);

      if (!isVarBound && !isNamedFn) return;

      const nameNode = field(isVarBound ? node.parent! : node, 'name');
      const symbolName = nameNode?.text ?? 'default';
      const className = findEnclosingClassName(node);
      const baseKey = className ? `${className}.${symbolName}` : symbolName;
      const count = (keyCounts.get(baseKey) ?? 0) + 1;
      keyCounts.set(baseKey, count);
      const key = count === 1 ? baseKey : `${baseKey}#${count}`;

      const isAsync = node.children.some((c) => c.type === 'async');
      const paramsNode = field(node, 'parameters');
      const singleParamNode = node.type === 'arrow_function' ? field(node, 'parameter') : null;
      const rawParams = paramsNode
        ? paramsNode.text
        : singleParamNode
        ? `(${singleParamNode.text})`
        : '';
      const params = normalizeParamText(rawParams);

      const retNode = field(node, 'return_type');
      const returnType = retNode
        ? retNode.text.replace(/^(?::|->)\s*/, '').replace(/\s+/g, ' ').trim()
        : '';

      const body = field(node, 'body');
      const rawSignature =
        (isVarBound ? `${symbolName} = ` : '') +
        source.slice(node.startIndex, body?.startIndex ?? node.endIndex).trim();
      const signature = rawSignature.replace(/\s+/g, ' ').trim();

      list.push({ key, symbolName, params, returnType, isAsync, signature });
    });

    return list;
  });
}

/**
 * Compara assinaturas de funções/métodos/arrows entre `oldSource` e `newSource`
 * e retorna apenas símbolos removidos ou com assinatura efetivamente alterada.
 */
export async function extractSignatureDiffs(
  file: FileDiff,
  oldSource: string,
  newSource: string
): Promise<SignatureDiff[]> {
  if (!oldSource) return [];

  const oldSigs = await extractSignaturesFromSource(file.filePath, oldSource);
  if (oldSigs.length === 0) return [];

  const newSigs =
    file.status === 'deleted' || !newSource
      ? []
      : await extractSignaturesFromSource(file.filePath, newSource);
  const newByKey = new Map(newSigs.map((s) => [s.key, s]));

  const diffs: SignatureDiff[] = [];

  for (const oldSig of oldSigs) {
    const newSig = newByKey.get(oldSig.key);
    if (!newSig) {
      diffs.push({
        filePath: file.filePath,
        symbolName: oldSig.symbolName,
        changeKinds: ['removed'],
        summary: 'símbolo removido',
        oldSignature: oldSig.signature,
        newSignature: null,
      });
      continue;
    }

    const paramsChanged = oldSig.params !== newSig.params;
    const returnTypeChanged = oldSig.returnType !== newSig.returnType;
    const asyncChanged = oldSig.isAsync !== newSig.isAsync;
    const rawChanged = oldSig.signature !== newSig.signature;

    if (!paramsChanged && !returnTypeChanged && !asyncChanged && !rawChanged) {
      continue;
    }

    const changeKinds: SignatureDiff['changeKinds'] = [];
    const summaryParts: string[] = [];

    if (paramsChanged) {
      changeKinds.push('params_changed');
      summaryParts.push('parâmetro adicionado/removido');
    }
    if (returnTypeChanged) {
      changeKinds.push('return_type_changed');
      summaryParts.push('tipo de retorno alterado');
    }
    if (asyncChanged) {
      changeKinds.push('async_changed');
      summaryParts.push(
        newSig.isAsync ? 'função passou a ser async' : 'função deixou de ser async'
      );
    }
    if (changeKinds.length === 0) {
      changeKinds.push('signature_changed');
      summaryParts.push('assinatura alterada');
    }

    diffs.push({
      filePath: file.filePath,
      symbolName: oldSig.symbolName,
      changeKinds,
      summary: summaryParts.join('; '),
      oldSignature: oldSig.signature,
      newSignature: newSig.signature,
    });
  }

  return diffs;
}
