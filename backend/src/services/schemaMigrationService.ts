import type { CodeFinding, FileDiff, QualityCheckResult } from '../types/review.js';

const MAX_SNIPPET_CHARS = 4096;

const SQL_FILE_PATTERN = /\.sql$/i;
const MIGRATIONS_DIR_PATTERN = /(^|\/)migrations\//i;
const PRISMA_SCHEMA_PATTERN = /(^|\/)(?:prisma\/)?schema\.prisma$/i;
const OPENAPI_SWAGGER_PATTERN = /(^|\/)(openapi|swagger)\.(ya?ml|json)$/i;
const GRAPHQL_PATTERN = /\.(graphql|gql)$/i;
const PROTO_PATTERN = /\.proto$/i;

function toPosix(filePath: string): string {
  return filePath.replaceAll('\\', '/').trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Identifica se o caminho corresponde a arquivos de migração SQL, Prisma,
 * OpenAPI/Swagger, GraphQL ou Protobuf.
 */
export function isSchemaOrMigrationFile(filePath: string): boolean {
  const norm = toPosix(filePath);
  return (
    SQL_FILE_PATTERN.test(norm) ||
    PRISMA_SCHEMA_PATTERN.test(norm) ||
    MIGRATIONS_DIR_PATTERN.test(norm) ||
    OPENAPI_SWAGGER_PATTERN.test(norm) ||
    GRAPHQL_PATTERN.test(norm) ||
    PROTO_PATTERN.test(norm)
  );
}

/**
 * Remove comentários SQL (`-- ...` e `/* ... *\/`) preservando literais entre aspas simples
 * e propagando o estado de comentário de bloco entre linhas.
 */
function stripSqlComments(
  line: string,
  inBlockComment: boolean
): { text: string; inBlockComment: boolean } {
  let out = '';
  let inSingleQuote = false;
  let block = inBlockComment;
  let i = 0;

  while (i < line.length) {
    const ch = line[i];
    const next = line[i + 1];

    if (block) {
      if (ch === '*' && next === '/') {
        block = false;
        out += ' ';
        i += 2;
      } else {
        i++;
      }
      continue;
    }

    if (inSingleQuote) {
      out += ch;
      if (ch === "'" && next === "'") {
        out += next;
        i += 2;
        continue;
      }
      if (ch === "'") {
        inSingleQuote = false;
      }
      i++;
      continue;
    }

    if (ch === "'") {
      inSingleQuote = true;
      out += ch;
      i++;
      continue;
    }

    if (ch === '-' && next === '-') {
      break;
    }

    if (ch === '/' && next === '*') {
      block = true;
      out += ' ';
      i += 2;
      continue;
    }

    out += ch;
    i++;
  }

  return { text: out, inBlockComment: block };
}

/**
 * Divide SQL acumulado em comandos individuais terminados por `;` (fora de aspas simples),
 * mantendo eventual fragmento final ainda sem `;`.
 */
function splitSqlStatements(sql: string): { complete: string[]; remainder: string } {
  const complete: string[] = [];
  let current = '';
  let inSingleQuote = false;

  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (inSingleQuote) {
      current += ch;
      if (ch === "'" && next === "'") {
        current += next;
        i++;
      } else if (ch === "'") {
        inSingleQuote = false;
      }
      continue;
    }

    if (ch === "'") {
      inSingleQuote = true;
      current += ch;
      continue;
    }

    if (ch === ';') {
      if (current.trim()) {
        complete.push(current.trim());
      }
      current = '';
      continue;
    }

    current += ch;
  }

  return { complete, remainder: current };
}

function evaluateSqlStatement(
  statement: string,
  filePath: string,
  lineNumber: number,
  findings: CodeFinding[],
  snippetLines: string[]
): void {
  const normalized = statement.replace(/\s+/g, ' ').trim();
  if (!normalized) return;

  const pushSqlFinding = (
    ruleId: string,
    title: string,
    explanation: string,
    suggestion: string
  ) => {
    findings.push({
      id: `migration-${findings.length + 1}`,
      filePath,
      lineNumber,
      lineSide: 'new',
      severity: 'high',
      category: 'contract',
      source: 'tool',
      confidence: 'high',
      toolName: 'schema-migration',
      ruleId,
      title,
      explanation,
      suggestion,
    });
    snippetLines.push(`${filePath}:${lineNumber} [high] ${ruleId}: ${title}`);
  };

  if (/\bDROP\s+TABLE\b/i.test(normalized)) {
    pushSqlFinding(
      'SQL_DROP_TABLE',
      'Migração destrutiva: DROP TABLE detectado',
      'A instrução DROP TABLE remove permanentemente a tabela e seus dados, gerando risco operacional de downtime, quebra de código em produção durante deploy gradual e rollback irreversível.',
      'Realize a remoção em duas etapas (expand-and-contract): primeiro remova leituras/escritas no código em produção, faça backup/snapshot e só então remova a tabela.'
    );
  }

  if (/\bDROP\s+COLUMN\b/i.test(normalized)) {
    pushSqlFinding(
      'SQL_DROP_COLUMN',
      'Migração destrutiva: DROP COLUMN detectado',
      'A instrução DROP COLUMN elimina dados existentes e quebra instâncias da aplicação ainda em execução que leiam ou escrevam essa coluna, dificultando rollback seguro.',
      'Pare de referenciar a coluna na aplicação primeiro (deploy compatível com versões antigas) antes de removê-la em uma migração posterior.'
    );
  }

  if (/\bTRUNCATE\b/i.test(normalized) && !/\bTRUNCATE\s*\(/i.test(normalized)) {
    pushSqlFinding(
      'SQL_TRUNCATE',
      'Migração destrutiva: TRUNCATE detectado',
      'A instrução TRUNCATE apaga todos os registros da tabela com lock exclusivo agressivo, causando risco de indisponibilidade e perda irreversível de dados sem rollback trivial.',
      'Evite TRUNCATE em migrações de produção; utilize DELETE controlado em lotes ou tabela temporária com validação prévia.'
    );
  }

  if (/\bALTER\s+TABLE\b/i.test(normalized)) {
    const clauses = normalized.split(/,\s*(?=ADD\b)/i);
    for (const clause of clauses) {
      if (/\bADD\b[\s\S]*?\bNOT\s+NULL\b/i.test(clause) && !/\bDEFAULT\b/i.test(clause)) {
        pushSqlFinding(
          'SQL_ADD_NOT_NULL_WITHOUT_DEFAULT',
          'ALTER TABLE ... ADD COLUMN NOT NULL sem DEFAULT',
          'Adicionar uma coluna NOT NULL sem valor DEFAULT falha imediatamente se a tabela possuir linhas existentes ou impõe lock prolongado, gerando risco de downtime no deploy e rollback complexo.',
          'Adicione a coluna como nullable (ou com DEFAULT seguro), execute o backfill dos dados existentes e só então aplique a constraint NOT NULL.'
        );
        break;
      }
    }
  }

  if (
    /\bCREATE\s+(?:UNIQUE\s+)?INDEX\b/i.test(normalized) &&
    !/\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY\b/i.test(normalized)
  ) {
    pushSqlFinding(
      'SQL_CREATE_INDEX_WITHOUT_CONCURRENTLY',
      'CREATE INDEX sem CONCURRENTLY pode bloquear escritas',
      'Criar índice sem CONCURRENTLY adquire lock bloqueante de escrita na tabela durante toda a construção do índice, elevando o risco de downtime em tabelas grandes.',
      'Utilize CREATE INDEX CONCURRENTLY (ou CREATE UNIQUE INDEX CONCURRENTLY) fora de bloco transacional único para evitar bloqueio de leituras e escritas.'
    );
  }
}

function scanSqlFile(
  file: FileDiff,
  findings: CodeFinding[],
  snippetLines: string[]
): void {
  if (file.status === 'deleted') return;

  let inBlockComment = false;
  let bufferText = '';
  let hasAddedLine = false;
  let firstAddedLine: number | null = null;

  const flushBuffer = () => {
    if (hasAddedLine && bufferText.trim()) {
      evaluateSqlStatement(
        bufferText,
        file.filePath,
        Math.max(1, firstAddedLine ?? 1),
        findings,
        snippetLines
      );
    }
    bufferText = '';
    hasAddedLine = false;
    firstAddedLine = null;
  };

  for (const line of file.lines) {
    if (line.type === 'header' || line.type === 'remove') {
      flushBuffer();
      inBlockComment = false;
      continue;
    }

    const trimmedRaw = line.content.trim();
    if (trimmedRaw.startsWith('//') || trimmedRaw.startsWith('#')) {
      continue;
    }

    const stripped = stripSqlComments(line.content, inBlockComment);
    inBlockComment = stripped.inBlockComment;
    const clean = stripped.text.trim();
    if (!clean) continue;

    if (line.type === 'add') {
      hasAddedLine = true;
      if (firstAddedLine === null) {
        firstAddedLine = Math.max(1, line.newLineNumber ?? 1);
      }
    }

    bufferText = bufferText ? `${bufferText} ${clean}` : clean;

    if (bufferText.includes(';')) {
      const { complete, remainder } = splitSqlStatements(bufferText);
      for (const stmt of complete) {
        if (hasAddedLine) {
          evaluateSqlStatement(
            stmt,
            file.filePath,
            Math.max(1, firstAddedLine ?? line.newLineNumber ?? 1),
            findings,
            snippetLines
          );
        }
      }
      bufferText = remainder.trim();
      if (!bufferText) {
        hasAddedLine = false;
        firstAddedLine = null;
      } else if (line.type === 'add') {
        hasAddedLine = true;
        firstAddedLine = Math.max(1, line.newLineNumber ?? 1);
      } else {
        hasAddedLine = false;
        firstAddedLine = null;
      }
    }
  }

  flushBuffer();
}

type SchemaKind = 'prisma' | 'graphql' | 'proto' | 'openapi';

function detectContractSchemaKind(filePath: string): SchemaKind | null {
  const norm = toPosix(filePath);
  if (PRISMA_SCHEMA_PATTERN.test(norm)) return 'prisma';
  if (GRAPHQL_PATTERN.test(norm)) return 'graphql';
  if (PROTO_PATTERN.test(norm)) return 'proto';
  if (OPENAPI_SWAGGER_PATTERN.test(norm)) return 'openapi';
  return null;
}

const PRISMA_TOP_KEYWORDS = new Set(['model', 'enum', 'type', 'datasource', 'generator', 'view']);
const PROTO_NON_FIELD_KEYWORDS = new Set([
  'syntax',
  'package',
  'import',
  'option',
  'reserved',
  'message',
  'enum',
  'service',
  'rpc',
  'oneof',
  'returns',
]);

function extractRemovedContractSymbol(
  kind: SchemaKind,
  rawLine: string,
  addLines: string[]
): { label: string; symbolType: string } | null {
  const trimmed = rawLine.trim();
  if (!trimmed) return null;

  if (kind === 'prisma') {
    if (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*') || trimmed.startsWith('@@')) {
      return null;
    }
    const declMatch = trimmed.match(/^(model|enum|type)\s+([A-Za-z_][A-Za-z0-9_]*)\b/);
    if (declMatch) {
      const [, declKind, name] = declMatch;
      const kept = new RegExp(`^\\s*${declKind}\\s+${escapeRegExp(name)}\\b`).test(addLines.join('\n'))
        ? true
        : addLines.some((l) => new RegExp(`^\\s*${declKind}\\s+${escapeRegExp(name)}\\b`).test(l));
      if (!kept) return { label: `${declKind} ${name}`, symbolType: declKind };
      return null;
    }
    const fieldMatch = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s+[A-Za-z_\[][^\s]*/);
    if (fieldMatch && !PRISMA_TOP_KEYWORDS.has(fieldMatch[1])) {
      const fieldName = fieldMatch[1];
      const kept = addLines.some((l) =>
        new RegExp(`^\\s*${escapeRegExp(fieldName)}\\s+[A-Za-z_\\[]`).test(l)
      );
      if (!kept) return { label: `campo "${fieldName}"`, symbolType: 'campo' };
    }
    return null;
  }

  if (kind === 'graphql') {
    if (trimmed.startsWith('#') || trimmed.startsWith('"""') || trimmed.startsWith('"')) {
      return null;
    }
    const declMatch = trimmed.match(/^(?:extend\s+)?(type|input|interface|enum)\s+([A-Za-z_][A-Za-z0-9_]*)\b/);
    if (declMatch) {
      const [, declKind, name] = declMatch;
      const kept = addLines.some((l) =>
        new RegExp(`^\\s*(?:extend\\s+)?${declKind}\\s+${escapeRegExp(name)}\\b`).test(l)
      );
      if (!kept) return { label: `${declKind} ${name}`, symbolType: declKind };
      return null;
    }
    const fieldMatch = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*(?:\([^)]*\))?\s*:/);
    if (fieldMatch) {
      const fieldName = fieldMatch[1];
      const kept = addLines.some((l) =>
        new RegExp(`^\\s*${escapeRegExp(fieldName)}\\s*(?:\\([^)]*\\))?\\s*:`).test(l)
      );
      if (!kept) return { label: `campo "${fieldName}"`, symbolType: 'campo' };
    }
    return null;
  }

  if (kind === 'proto') {
    if (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) {
      return null;
    }
    const declMatch = trimmed.match(/^(message|enum|service|rpc)\s+([A-Za-z_][A-Za-z0-9_]*)\b/);
    if (declMatch) {
      const [, declKind, name] = declMatch;
      const kept = addLines.some((l) =>
        new RegExp(`^\\s*${declKind}\\s+${escapeRegExp(name)}\\b`).test(l)
      );
      if (!kept) return { label: `${declKind} ${name}`, symbolType: declKind };
      return null;
    }
    const fieldMatch = trimmed.match(
      /^(?:(?:optional|required|repeated)\s+)?(?:map\s*<[^>]+>|[A-Za-z_][A-Za-z0-9_.]*)\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*\d+/
    );
    const enumValMatch = !fieldMatch ? trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*\d+\s*;/) : null;
    const fieldName = fieldMatch?.[1] ?? enumValMatch?.[1];
    if (fieldName && !PROTO_NON_FIELD_KEYWORDS.has(fieldName)) {
      const kept = addLines.some((l) =>
        new RegExp(`\\b${escapeRegExp(fieldName)}\\s*=\\s*\\d+`).test(l)
      );
      if (!kept) return { label: `campo "${fieldName}"`, symbolType: 'campo' };
    }
    return null;
  }

  // OpenAPI / Swagger (YAML ou JSON)
  if (trimmed.startsWith('#')) return null;

  const yamlEndpointMatch = trimmed.match(/^['"]?(\/[^'":\s]+)['"]?\s*:/);
  const jsonEndpointMatch = !yamlEndpointMatch ? trimmed.match(/^"(\/[^"]+)"\s*:\s*\{?/) : null;
  const endpointPath = yamlEndpointMatch?.[1] ?? jsonEndpointMatch?.[1];
  if (endpointPath) {
    const kept = addLines.some((l) =>
      new RegExp(`^\\s*['"]?${escapeRegExp(endpointPath)}['"]?\\s*:`).test(l)
    );
    if (!kept) return { label: `endpoint "${endpointPath}"`, symbolType: 'endpoint' };
    return null;
  }

  const yamlMethodMatch = trimmed.match(/^(get|post|put|patch|delete|options|head)\s*:/i);
  const jsonMethodMatch = !yamlMethodMatch
    ? trimmed.match(/^"(get|post|put|patch|delete|options|head)"\s*:\s*\{?/i)
    : null;
  const httpMethod = (yamlMethodMatch?.[1] ?? jsonMethodMatch?.[1])?.toLowerCase();
  if (httpMethod) {
    const kept = addLines.some((l) =>
      new RegExp(`^\\s*['"]?${escapeRegExp(httpMethod)}['"]?\\s*:`, 'i').test(l)
    );
    if (!kept) return { label: `método HTTP "${httpMethod.toUpperCase()}"`, symbolType: 'endpoint' };
  }

  return null;
}

function scanContractBreakingRemovals(
  file: FileDiff,
  schemaKind: SchemaKind,
  findings: CodeFinding[],
  snippetLines: string[]
): void {
  const addLines = file.lines.filter((l) => l.type === 'add').map((l) => l.content);

  for (const line of file.lines) {
    if (line.type !== 'remove') continue;
    const removed = extractRemovedContractSymbol(schemaKind, line.content, addLines);
    if (!removed) continue;

    const lineNumber = Math.max(1, line.oldLineNumber ?? 1);
    const title = `Remoção destrutiva de contrato: ${removed.label}`;
    findings.push({
      id: `migration-${findings.length + 1}`,
      filePath: file.filePath,
      lineNumber,
      lineSide: 'old',
      severity: 'high',
      category: 'contract',
      source: 'tool',
      confidence: 'high',
      toolName: 'schema-migration',
      ruleId: 'SCHEMA_BREAKING_REMOVAL',
      title,
      explanation: `A remoção de ${removed.label} em ${file.filePath} (linha antiga ${lineNumber}) quebra compatibilidade com consumidores existentes, podendo causar erros em produção durante rollout gradual ou impedir rollback seguro.`,
      suggestion:
        'Deprecie o símbolo/campo/endpoint antes de removê-lo e garanta que todos os clientes ou serviços dependentes já tenham migrado antes da remoção definitiva.',
    });
    snippetLines.push(`${file.filePath}:${lineNumber} [high] SCHEMA_BREAKING_REMOVAL: ${removed.label}`);
  }
}

/**
 * Scanner determinístico em memória (zero subprocessos) que detecta operações SQL
 * destrutivas/bloqueantes e remoções destrutivas em schemas e contratos de API.
 */
export function scanSchemaMigrations(files: FileDiff[]): QualityCheckResult {
  const startedAt = Date.now();
  const schemaFiles = files.filter((f) => isSchemaOrMigrationFile(f.filePath));
  const findings: CodeFinding[] = [];
  const snippetLines: string[] = [];

  for (const file of schemaFiles) {
    const norm = toPosix(file.filePath);
    if (SQL_FILE_PATTERN.test(norm) || MIGRATIONS_DIR_PATTERN.test(norm)) {
      scanSqlFile(file, findings, snippetLines);
    }

    const contractKind = detectContractSchemaKind(file.filePath);
    if (contractKind) {
      scanContractBreakingRemovals(file, contractKind, findings, snippetLines);
    }
  }

  const rawSnippet = snippetLines.join('\n').trim();
  const outputSnippet = rawSnippet
    ? rawSnippet.length <= MAX_SNIPPET_CHARS
      ? rawSnippet
      : `${rawSnippet.slice(0, MAX_SNIPPET_CHARS - 16)}\n... [truncado]`
    : undefined;

  const status =
    findings.length > 0 ? 'failed' : schemaFiles.length === 0 ? 'skipped' : 'passed';

  const summary =
    schemaFiles.length === 0
      ? 'Nenhum arquivo de migração ou schema/contrato alterado no diff.'
      : findings.length > 0
        ? `${findings.length} risco(s) de migração/contrato detectado(s) em ${schemaFiles.length} arquivo(s).`
        : `Nenhuma operação destrutiva ou quebra de contrato detectada em ${schemaFiles.length} arquivo(s).`;

  return {
    id: 'check-migrations',
    kind: 'migrations',
    name: 'Migrações & Schemas',
    command: 'built-in schema-migration-scanner',
    status,
    durationMs: Date.now() - startedAt,
    summary,
    ...(outputSnippet ? { outputSnippet } : {}),
    findings,
  };
}
