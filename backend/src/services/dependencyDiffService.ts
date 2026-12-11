import fs from 'fs';
import path from 'path';
import type { CodeFinding, FileDiff, QualityCheckResult, Severity } from '../types/review.js';
import { stripAnsi } from './cli/jsonParser.js';
import { spawnControlledProcess } from './cli/runner.js';

const NPM_AUDIT_TIMEOUT_MS = 20_000;
const NPM_AUDIT_MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const MAX_SNIPPET_CHARS = 4096;

const NPM_DEP_SECTIONS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
] as const;

const PACKAGE_JSON_PATTERN = /(^|\/)package\.json$/;
const FRONTEND_MANIFEST_PATH_PATTERN = /(^|\/)(frontend|web|client|ui|app)\/package\.json$/i;
const REQUIREMENTS_TXT_PATTERN = /(^|\/)requirements[^/]*\.txt$/;
const PYPROJECT_TOML_PATTERN = /(^|\/)pyproject\.toml$/;
const NODE_LOCKFILE_PATTERN = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml)$/;

const UI_FRAMEWORK_PACKAGES = new Set([
  'react',
  'react-dom',
  'vue',
  'svelte',
  'next',
  'vite',
  '@angular/core',
]);
const UI_FRAMEWORK_FALLBACK_PATTERN = /"(?:react|react-dom|vue|svelte|next|vite|@angular\/core)"\s*:/;

export interface HeavyPackageMetadata {
  weightDescription: string;
  alternative: string;
}

export const HEAVY_FRONTEND_PACKAGES: Record<string, HeavyPackageMetadata> = {
  moment: {
    weightDescription: '~290 KB (não tree-shakeable, inclui todos os locales por padrão)',
    alternative: 'date-fns ou dayjs (~2–7 KB)',
  },
  lodash: {
    weightDescription: '~72 KB minificado sem tree-shaking no import padrão',
    alternative: 'lodash-es com imports pontuais, es-toolkit ou utilitários nativos ES',
  },
  three: {
    weightDescription: '~600+ KB minificado no bundle principal',
    alternative: 'carregamento dinâmico via import() sob demanda com code-splitting',
  },
  'monaco-editor': {
    weightDescription: '~2+ MB incluindo workers e gramáticas de linguagem',
    alternative: 'CodeMirror 6 modular ou carregamento lazy com code-splitting',
  },
  echarts: {
    weightDescription: '~1 MB completo se importado sem tree-shaking por módulos',
    alternative: 'imports parciais de echarts/core ou uPlot / gráficos SVG leves',
  },
  'chart.js': {
    weightDescription: '~200 KB quando registrado com todos os controladores',
    alternative: 'registro tree-shakeable via Chart.register(...) ou biblioteca leve como uPlot',
  },
  'pdfjs-dist': {
    weightDescription: '~1.5+ MB com parser e worker de PDF',
    alternative: 'import() dinâmico sob demanda apenas ao abrir visualização de PDF',
  },
  '@mui/material': {
    weightDescription: 'biblioteca extensa de UI com runtime Emotion (~300+ KB)',
    alternative: 'Tailwind CSS + Radix UI / shadcn/ui ou imports diretos por componente',
  },
  antd: {
    weightDescription: 'suíte UI pesada (~1+ MB sem tree-shaking rigoroso)',
    alternative: 'componentes modulares leves (Radix UI / Headless UI) ou lazy loading',
  },
  xlsx: {
    weightDescription: '~900+ KB no bundle client-side',
    alternative: 'processamento no backend ou import() dinâmico apenas na ação de exportação',
  },
  'aws-sdk': {
    weightDescription: 'SDK v2 monolítico (~2+ MB no browser)',
    alternative: '@aws-sdk/client-* v3 modular ou execução no backend',
  },
  rxjs: {
    weightDescription: 'overhead de bundle reativo (~50–100+ KB) para fluxos simples',
    alternative: 'Promises, async/await e AbortController nativos',
  },
  d3: {
    weightDescription: 'pacote completo (~250+ KB)',
    alternative: 'subpacotes específicos (d3-scale, d3-shape, d3-array) ou SVG declarativo',
  },
  '@fortawesome/fontawesome-free': {
    weightDescription: 'centenas de KB/MB de fontes e ícones completos',
    alternative: 'lucide-react ou imports SVG individuais tree-shakeable',
  },
};

const AUDIT_OFFLINE_OR_MISSING_PATTERN =
  /(?:ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENETUNREACH|EAI_FAIL|ENOLOCK|network|fetch failed|getaddrinfo|socket hang up)/i;

export interface DependencyDelta {
  manifestPath: string;
  ecosystem: 'npm' | 'pip';
  name: string;
  section: string;
  action: 'added' | 'removed' | 'updated';
  oldVersion?: string;
  newVersion?: string;
  majorJump: boolean;
  lineNumber?: number;
}

interface ParsedDepEntry {
  name: string;
  version: string;
}

function toPosix(p: string): string {
  return p.replaceAll('\\', '/');
}

function hasOwn(obj: Record<string, string> | undefined, key: string): boolean {
  return obj !== undefined && Object.prototype.hasOwnProperty.call(obj, key);
}

/**
 * Extrai a versão major numérica inicial de uma especificação semver/PEP440.
 */
function extractInitialMajor(version?: string): number | null {
  if (!version) return null;
  const trimmed = version.trim();
  if (!trimmed) return null;
  if (/^(?:\*|latest|next|workspace:|file:|link:|git\+|https?:\/\/)/i.test(trimmed)) {
    return null;
  }

  // Para faixas separadas por vírgula (ex.: ">=1.2.0,<2.0.0"), evita "!=" e pega a primeira restrição útil
  const parts = trimmed
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && !p.startsWith('!='));
  const candidate = parts[0] ?? trimmed;

  const cleaned = candidate.replace(/^[~^><=!\s]+/, '').replace(/^v/i, '');
  const match = cleaned.match(/^(\d+)(?:\.\d+)?(?:\.\d+)?/);
  if (!match) return null;
  const major = Number(match[1]);
  return Number.isFinite(major) ? major : null;
}

function isMajorJump(action: DependencyDelta['action'], oldVersion?: string, newVersion?: string): boolean {
  if (action !== 'updated') return false;
  const oldMajor = extractInitialMajor(oldVersion);
  const newMajor = extractInitialMajor(newVersion);
  return oldMajor !== null && newMajor !== null && newMajor > oldMajor;
}

function findLineNumberInFile(
  file: FileDiff,
  packageName: string,
  action: DependencyDelta['action'],
  newSource?: string
): number {
  const escaped = packageName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const isPkgJson = PACKAGE_JSON_PATTERN.test(file.filePath);
  const targetType = action === 'removed' ? 'remove' : 'add';

  const lineMatcher = isPkgJson
    ? new RegExp(`["']${escaped}["']\\s*:`)
    : new RegExp(`(?:^|["'\\s])${escaped}(?:["'\\s=<>~!\\[]|$)`, 'i');

  for (const line of file.lines) {
    if (line.type !== targetType) continue;
    if (lineMatcher.test(line.content)) {
      return Math.max(1, (targetType === 'remove' ? line.oldLineNumber : line.newLineNumber) ?? 1);
    }
  }

  if (newSource && action !== 'removed') {
    const lines = newSource.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (lineMatcher.test(lines[i])) {
        return i + 1;
      }
    }
  }

  return 1;
}

function parsePackageJsonMap(jsonText: string): Map<string, Map<string, ParsedDepEntry>> {
  const result = new Map<string, Map<string, ParsedDepEntry>>();
  if (!jsonText.trim()) return result;

  try {
    const parsed = JSON.parse(jsonText) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return result;

    for (const section of NPM_DEP_SECTIONS) {
      const rawSection = parsed[section];
      if (!rawSection || typeof rawSection !== 'object' || Array.isArray(rawSection)) continue;
      const sectionMap = new Map<string, ParsedDepEntry>();
      for (const [name, ver] of Object.entries(rawSection as Record<string, unknown>)) {
        if (typeof ver === 'string') {
          sectionMap.set(name, { name, version: ver });
        }
      }
      result.set(section, sectionMap);
    }
  } catch {
    // JSON inválido: fallback tratado pelo caller se aplicável
  }
  return result;
}

function extractNpmDeltasFromSources(
  file: FileDiff,
  oldText: string,
  newText: string
): DependencyDelta[] {
  const oldSections = parsePackageJsonMap(oldText);
  const newSections = parsePackageJsonMap(newText);
  const deltas: DependencyDelta[] = [];

  for (const section of NPM_DEP_SECTIONS) {
    const oldMap = oldSections.get(section) ?? new Map<string, ParsedDepEntry>();
    const newMap = newSections.get(section) ?? new Map<string, ParsedDepEntry>();
    const allNames = new Set([...oldMap.keys(), ...newMap.keys()]);

    for (const name of allNames) {
      const oldEntry = oldMap.get(name);
      const newEntry = newMap.get(name);
      if (!oldEntry && newEntry) {
        deltas.push({
          manifestPath: file.filePath,
          ecosystem: 'npm',
          name,
          section,
          action: 'added',
          newVersion: newEntry.version,
          majorJump: false,
          lineNumber: findLineNumberInFile(file, name, 'added', newText),
        });
      } else if (oldEntry && !newEntry) {
        deltas.push({
          manifestPath: file.filePath,
          ecosystem: 'npm',
          name,
          section,
          action: 'removed',
          oldVersion: oldEntry.version,
          majorJump: false,
          lineNumber: findLineNumberInFile(file, name, 'removed'),
        });
      } else if (oldEntry && newEntry && oldEntry.version !== newEntry.version) {
        const majorJump = isMajorJump('updated', oldEntry.version, newEntry.version);
        deltas.push({
          manifestPath: file.filePath,
          ecosystem: 'npm',
          name,
          section,
          action: 'updated',
          oldVersion: oldEntry.version,
          newVersion: newEntry.version,
          majorJump,
          lineNumber: findLineNumberInFile(file, name, 'updated', newText),
        });
      }
    }
  }

  return deltas;
}

function extractNpmDeltasFromDiff(file: FileDiff): DependencyDelta[] {
  let currentSection = 'dependencies';
  const removed = new Map<string, { section: string; name: string; version: string; lineNumber: number }>();
  const added = new Map<string, { section: string; name: string; version: string; lineNumber: number }>();

  const sectionPattern = new RegExp(`"(${NPM_DEP_SECTIONS.join('|')})"\\s*:\\s*\\{`);
  const depLinePattern = /^\s*"([^"]+)"\s*:\s*"([^"]+)"\s*,?\s*$/;

  for (const line of file.lines) {
    const secMatch = line.content.match(sectionPattern);
    if (secMatch) {
      currentSection = secMatch[1];
      continue;
    }

    if (line.type !== 'add' && line.type !== 'remove') continue;
    const depMatch = line.content.match(depLinePattern);
    if (!depMatch) continue;

    const [, name, version] = depMatch;
    if (name === 'version' || name === 'name' || name === 'description' || name === 'main') {
      continue;
    }

    const key = `${currentSection}::${name}`;
    if (line.type === 'remove') {
      removed.set(key, {
        section: currentSection,
        name,
        version,
        lineNumber: Math.max(1, line.oldLineNumber ?? 1),
      });
    } else {
      added.set(key, {
        section: currentSection,
        name,
        version,
        lineNumber: Math.max(1, line.newLineNumber ?? 1),
      });
    }
  }

  const deltas: DependencyDelta[] = [];
  const allKeys = new Set([...removed.keys(), ...added.keys()]);
  for (const key of allKeys) {
    const oldItem = removed.get(key);
    const newItem = added.get(key);
    if (!oldItem && newItem) {
      deltas.push({
        manifestPath: file.filePath,
        ecosystem: 'npm',
        name: newItem.name,
        section: newItem.section,
        action: 'added',
        newVersion: newItem.version,
        majorJump: false,
        lineNumber: newItem.lineNumber,
      });
    } else if (oldItem && !newItem) {
      deltas.push({
        manifestPath: file.filePath,
        ecosystem: 'npm',
        name: oldItem.name,
        section: oldItem.section,
        action: 'removed',
        oldVersion: oldItem.version,
        majorJump: false,
        lineNumber: oldItem.lineNumber,
      });
    } else if (oldItem && newItem && oldItem.version !== newItem.version) {
      deltas.push({
        manifestPath: file.filePath,
        ecosystem: 'npm',
        name: newItem.name,
        section: newItem.section,
        action: 'updated',
        oldVersion: oldItem.version,
        newVersion: newItem.version,
        majorJump: isMajorJump('updated', oldItem.version, newItem.version),
        lineNumber: newItem.lineNumber,
      });
    }
  }

  return deltas;
}

function normalizePipPackageKey(name: string): string {
  return name.trim().toLowerCase().replace(/[-_.]+/g, '-');
}

function parsePep508Line(rawLine: string): ParsedDepEntry | null {
  const withoutComment = rawLine.replace(/\s+#.*$/, '').trim();
  if (!withoutComment || withoutComment.startsWith('#') || withoutComment.startsWith('-')) {
    return null;
  }

  // Remove marcadores de ambiente (ex.: ; python_version >= "3.10")
  const withoutMarker = withoutComment.split(';')[0]?.trim() ?? '';
  if (!withoutMarker) return null;

  const match = withoutMarker.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]+\])?\s*(.*)$/);
  if (!match) return null;

  const name = match[1].trim();
  const spec = match[2].trim();
  if (!name) return null;

  return {
    name,
    version: spec || '*',
  };
}

function parseRequirementsMap(text: string): Map<string, ParsedDepEntry> {
  const map = new Map<string, ParsedDepEntry>();
  for (const line of text.split(/\r?\n/)) {
    const parsed = parsePep508Line(line);
    if (!parsed) continue;
    map.set(normalizePipPackageKey(parsed.name), parsed);
  }
  return map;
}

function comparePipMaps(
  file: FileDiff,
  section: string,
  oldMap: Map<string, ParsedDepEntry>,
  newMap: Map<string, ParsedDepEntry>,
  newText?: string
): DependencyDelta[] {
  const deltas: DependencyDelta[] = [];
  const allKeys = new Set([...oldMap.keys(), ...newMap.keys()]);

  for (const key of allKeys) {
    const oldEntry = oldMap.get(key);
    const newEntry = newMap.get(key);
    if (!oldEntry && newEntry) {
      deltas.push({
        manifestPath: file.filePath,
        ecosystem: 'pip',
        name: newEntry.name,
        section,
        action: 'added',
        newVersion: newEntry.version,
        majorJump: false,
        lineNumber: findLineNumberInFile(file, newEntry.name, 'added', newText),
      });
    } else if (oldEntry && !newEntry) {
      deltas.push({
        manifestPath: file.filePath,
        ecosystem: 'pip',
        name: oldEntry.name,
        section,
        action: 'removed',
        oldVersion: oldEntry.version,
        majorJump: false,
        lineNumber: findLineNumberInFile(file, oldEntry.name, 'removed'),
      });
    } else if (oldEntry && newEntry && oldEntry.version !== newEntry.version) {
      deltas.push({
        manifestPath: file.filePath,
        ecosystem: 'pip',
        name: newEntry.name,
        section,
        action: 'updated',
        oldVersion: oldEntry.version,
        newVersion: newEntry.version,
        majorJump: isMajorJump('updated', oldEntry.version, newEntry.version),
        lineNumber: findLineNumberInFile(file, newEntry.name, 'updated', newText),
      });
    }
  }

  return deltas;
}

function extractRequirementsDeltasFromDiff(file: FileDiff): DependencyDelta[] {
  const oldMap = new Map<string, ParsedDepEntry>();
  const newMap = new Map<string, ParsedDepEntry>();

  for (const line of file.lines) {
    if (line.type !== 'add' && line.type !== 'remove') continue;
    const parsed = parsePep508Line(line.content);
    if (!parsed) continue;
    const key = normalizePipPackageKey(parsed.name);
    if (line.type === 'remove') {
      oldMap.set(key, parsed);
    } else {
      newMap.set(key, parsed);
    }
  }

  return comparePipMaps(file, 'requirements', oldMap, newMap);
}

function stripTomlComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && line[i - 1] !== '\\') inDouble = !inDouble;
    else if (ch === '#' && !inSingle && !inDouble) {
      return line.slice(0, i);
    }
  }
  return line;
}

function parsePyprojectSections(tomlText: string): {
  projectDeps: Map<string, ParsedDepEntry>;
  poetryDeps: Map<string, ParsedDepEntry>;
} {
  const projectDeps = new Map<string, ParsedDepEntry>();
  const poetryDeps = new Map<string, ParsedDepEntry>();

  const lines = tomlText.split(/\r?\n/);
  let currentSection = '';
  let inProjectDepsArray = false;

  for (const rawLine of lines) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;

    if (!inProjectDepsArray) {
      const sectionMatch = line.match(/^\[([^\]]+)\]$/);
      if (sectionMatch) {
        currentSection = sectionMatch[1].trim();
        continue;
      }
    }

    if (currentSection === 'project') {
      if (!inProjectDepsArray) {
        const depsStart = line.match(/^dependencies\s*=\s*\[(.*)$/);
        if (depsStart) {
          inProjectDepsArray = true;
          const rest = depsStart[1];
          const quotedItems = rest.matchAll(/(['"])([^'"]+)\1/g);
          for (const m of quotedItems) {
            const parsed = parsePep508Line(m[2]);
            if (parsed) projectDeps.set(normalizePipPackageKey(parsed.name), parsed);
          }
          if (rest.includes(']')) {
            inProjectDepsArray = false;
          }
          continue;
        }
      } else {
        const quotedItems = line.matchAll(/(['"])([^'"]+)\1/g);
        for (const m of quotedItems) {
          const parsed = parsePep508Line(m[2]);
          if (parsed) projectDeps.set(normalizePipPackageKey(parsed.name), parsed);
        }
        if (line.includes(']')) {
          inProjectDepsArray = false;
        }
        continue;
      }
    }

    if (
      currentSection === 'tool.poetry.dependencies' ||
      currentSection === 'tool.poetry.dev-dependencies' ||
      /^tool\.poetry\.group\.[^.]+\.dependencies$/.test(currentSection)
    ) {
      const kvMatch = line.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)\s*=\s*(.+)$/);
      if (!kvMatch) continue;
      const pkgName = kvMatch[1].trim();
      if (pkgName.toLowerCase() === 'python') continue;
      const rhs = kvMatch[2].trim();

      let version = '*';
      const strMatch = rhs.match(/^(['"])([^'"]+)\1$/);
      if (strMatch) {
        version = strMatch[2].trim();
      } else {
        const inlineVerMatch = rhs.match(/version\s*=\s*(['"])([^'"]+)\1/);
        if (inlineVerMatch) {
          version = inlineVerMatch[2].trim();
        }
      }

      poetryDeps.set(normalizePipPackageKey(pkgName), {
        name: pkgName,
        version,
      });
    }
  }

  return { projectDeps, poetryDeps };
}

function extractPyprojectDeltasFromSources(
  file: FileDiff,
  oldText: string,
  newText: string
): DependencyDelta[] {
  const oldParsed = parsePyprojectSections(oldText);
  const newParsed = parsePyprojectSections(newText);

  return [
    ...comparePipMaps(
      file,
      'project.dependencies',
      oldParsed.projectDeps,
      newParsed.projectDeps,
      newText
    ),
    ...comparePipMaps(
      file,
      'tool.poetry.dependencies',
      oldParsed.poetryDeps,
      newParsed.poetryDeps,
      newText
    ),
  ];
}

function extractPyprojectDeltasFromDiff(file: FileDiff): DependencyDelta[] {
  let currentSection = '';
  const oldProject = new Map<string, ParsedDepEntry>();
  const newProject = new Map<string, ParsedDepEntry>();
  const oldPoetry = new Map<string, ParsedDepEntry>();
  const newPoetry = new Map<string, ParsedDepEntry>();

  for (const line of file.lines) {
    const clean = stripTomlComment(line.content).trim();
    if (!clean) continue;

    const sectionMatch = clean.match(/^\[([^\]]+)\]$/);
    if (sectionMatch) {
      currentSection = sectionMatch[1].trim();
      continue;
    }

    if (line.type !== 'add' && line.type !== 'remove') continue;

    // Formato PEP 621: "pkg>=1.0.0",
    const pepItemMatch = clean.match(/^(['"])([A-Za-z0-9][A-Za-z0-9._-]*(?:\[[^\]]+\])?[^'"]*)\1\s*,?$/);
    if (pepItemMatch && (!currentSection || currentSection === 'project')) {
      const parsed = parsePep508Line(pepItemMatch[2]);
      if (parsed) {
        const key = normalizePipPackageKey(parsed.name);
        if (line.type === 'remove') oldProject.set(key, parsed);
        else newProject.set(key, parsed);
      }
      continue;
    }

    // Formato Poetry: pkg = "^1.0.0" ou pkg = { version = "^1.0.0", ... }
    const poetryMatch = clean.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)\s*=\s*(.+)$/);
    if (
      poetryMatch &&
      (!currentSection || currentSection.startsWith('tool.poetry.'))
    ) {
      const pkgName = poetryMatch[1].trim();
      if (pkgName.toLowerCase() === 'python' || pkgName === 'dependencies') continue;
      const rhs = poetryMatch[2].trim();
      const strMatch = rhs.match(/^(['"])([^'"]+)\1$/);
      const inlineMatch = rhs.match(/version\s*=\s*(['"])([^'"]+)\1/);
      const version = strMatch?.[2] ?? inlineMatch?.[2];
      if (!version) continue;

      const entry: ParsedDepEntry = { name: pkgName, version };
      const key = normalizePipPackageKey(pkgName);
      if (line.type === 'remove') oldPoetry.set(key, entry);
      else newPoetry.set(key, entry);
    }
  }

  return [
    ...comparePipMaps(file, 'project.dependencies', oldProject, newProject),
    ...comparePipMaps(file, 'tool.poetry.dependencies', oldPoetry, newPoetry),
  ];
}

/**
 * Extrai deltas estruturados de dependências em `package.json`, `requirements*.txt`
 * e `pyproject.toml`, usando `sources`/`oldSources` quando disponíveis e fallback para diff.
 */
export function extractDependencyDeltas(
  files: FileDiff[],
  sources?: Record<string, string>,
  oldSources?: Record<string, string>
): DependencyDelta[] {
  const deltas: DependencyDelta[] = [];

  for (const file of files) {
    const fp = toPosix(file.filePath);
    const hasNew = hasOwn(sources, file.filePath);
    const hasOld = hasOwn(oldSources, file.filePath);

    const canUseSnapshots =
      (file.status === 'added' && hasNew) ||
      (file.status === 'deleted' && hasOld) ||
      (hasNew && hasOld);

    const oldText = file.status === 'added' ? '' : (oldSources?.[file.filePath] ?? '');
    const newText = file.status === 'deleted' ? '' : (sources?.[file.filePath] ?? '');

    if (PACKAGE_JSON_PATTERN.test(fp)) {
      if (canUseSnapshots) {
        deltas.push(...extractNpmDeltasFromSources(file, oldText, newText));
      } else {
        deltas.push(...extractNpmDeltasFromDiff(file));
      }
      continue;
    }

    if (REQUIREMENTS_TXT_PATTERN.test(fp)) {
      if (canUseSnapshots) {
        const oldMap = parseRequirementsMap(oldText);
        const newMap = parseRequirementsMap(newText);
        deltas.push(...comparePipMaps(file, 'requirements', oldMap, newMap, newText));
      } else {
        deltas.push(...extractRequirementsDeltasFromDiff(file));
      }
      continue;
    }

    if (PYPROJECT_TOML_PATTERN.test(fp)) {
      if (canUseSnapshots) {
        deltas.push(...extractPyprojectDeltasFromSources(file, oldText, newText));
      } else {
        deltas.push(...extractPyprojectDeltasFromDiff(file));
      }
    }
  }

  return deltas;
}

function parseJsonObjectSafe<T>(rawText: string): T | null {
  const clean = stripAnsi(rawText).trim();
  if (!clean) return null;

  try {
    return JSON.parse(clean) as T;
  } catch {
    const startIdx = clean.indexOf('{');
    const endIdx = clean.lastIndexOf('}');
    if (startIdx !== -1 && endIdx > startIdx) {
      try {
        return JSON.parse(clean.slice(startIdx, endIdx + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

interface NpmAuditViaObject {
  source?: number;
  name?: string;
  title?: string;
  url?: string;
  severity?: string;
  cwe?: string[];
  range?: string;
}

interface NpmAuditV7Vulnerability {
  name?: string;
  severity?: string;
  isDirect?: boolean;
  via?: Array<string | NpmAuditViaObject>;
  range?: string;
  fixAvailable?: boolean | { name?: string; version?: string; isSemVerMajor?: boolean };
}

interface NpmAuditV6Advisory {
  id?: number;
  title?: string;
  module_name?: string;
  severity?: string;
  vulnerable_versions?: string;
  patched_versions?: string;
  recommendation?: string;
  url?: string;
  cves?: string[];
}

interface NpmAuditOutput {
  error?: { code?: string; summary?: string; detail?: string };
  vulnerabilities?: Record<string, NpmAuditV7Vulnerability>;
  advisories?: Record<string, NpmAuditV6Advisory>;
}

function extractGhsaOrCve(url?: string): string | null {
  if (!url) return null;
  const ghsa = url.match(/GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}/i);
  if (ghsa) return ghsa[0].toUpperCase();
  const cve = url.match(/CVE-\d{4}-\d{4,}/i);
  if (cve) return cve[0].toUpperCase();
  return null;
}

function toAuditSeverity(raw?: string): Severity | null {
  const lower = (raw ?? '').trim().toLowerCase();
  if (lower === 'critical') return 'critical';
  if (lower === 'high') return 'high';
  return null;
}

/**
 * Converte a saída JSON do `npm audit --json --omit=dev` (v7+ `vulnerabilities`
 * e fallback v6 `advisories`) em `CodeFinding[]`, filtrando apenas `high` e `critical`.
 */
export function parseNpmAuditJson(jsonText: string, manifestPath: string): CodeFinding[] {
  const parsed = parseJsonObjectSafe<NpmAuditOutput>(jsonText);
  if (!parsed || parsed.error) return [];

  const findings: CodeFinding[] = [];

  if (parsed.vulnerabilities && typeof parsed.vulnerabilities === 'object') {
    for (const [keyName, vuln] of Object.entries(parsed.vulnerabilities)) {
      if (!vuln) continue;
      const severity = toAuditSeverity(vuln.severity);
      if (!severity) continue;

      const pkgName = vuln.name || keyName;
      const viaObjects = (vuln.via ?? []).filter(
        (v): v is NpmAuditViaObject => typeof v === 'object' && v !== null
      );
      const viaStrings = (vuln.via ?? []).filter((v): v is string => typeof v === 'string');

      const primaryAdv = viaObjects[0];
      const advTitle =
        primaryAdv?.title?.trim() ||
        (viaStrings.length > 0
          ? `Vulnerabilidade transitiva via ${viaStrings.join(', ')}`
          : `Vulnerabilidade ${severity} em ${pkgName}`);

      const ruleId =
        extractGhsaOrCve(primaryAdv?.url) ??
        (primaryAdv?.source !== undefined ? `npm-advisory-${primaryAdv.source}` : pkgName);

      const details: string[] = [`Pacote "${pkgName}" com vulnerabilidade ${severity}.`];
      if (vuln.range) details.push(`Faixa afetada: ${vuln.range}.`);
      if (typeof vuln.isDirect === 'boolean') {
        details.push(vuln.isDirect ? 'Dependência direta.' : 'Dependência transitiva.');
      }
      if (primaryAdv?.url) details.push(`Referência: ${primaryAdv.url}.`);

      let suggestion = 'Atualize ou substitua o pacote vulnerável.';
      if (typeof vuln.fixAvailable === 'object' && vuln.fixAvailable?.name) {
        const ver = vuln.fixAvailable.version ? `@${vuln.fixAvailable.version}` : '';
        suggestion = `Atualize para ${vuln.fixAvailable.name}${ver} (via npm audit fix).`;
      } else if (vuln.fixAvailable === true) {
        suggestion = 'Execute "npm audit fix" ou atualize a dependência para versão corrigida.';
      }

      findings.push({
        id: `npm-audit-${findings.length + 1}`,
        filePath: manifestPath,
        lineNumber: 1,
        lineSide: 'new',
        severity,
        category: 'security',
        source: 'tool',
        confidence: 'high',
        toolName: 'npm-audit',
        ruleId,
        title: `${pkgName} (${severity}): ${advTitle.length > 90 ? `${advTitle.slice(0, 87)}...` : advTitle}`,
        explanation: details.join(' '),
        suggestion,
      });
    }
    return findings;
  }

  if (parsed.advisories && typeof parsed.advisories === 'object') {
    for (const [advKey, adv] of Object.entries(parsed.advisories)) {
      if (!adv) continue;
      const severity = toAuditSeverity(adv.severity);
      if (!severity) continue;

      const pkgName = adv.module_name || 'pacote';
      const titleText = adv.title?.trim() || `Vulnerabilidade ${severity} em ${pkgName}`;
      const ruleId =
        adv.cves?.[0] ?? extractGhsaOrCve(adv.url) ?? `npm-advisory-${adv.id ?? advKey}`;

      const details: string[] = [`Pacote "${pkgName}" com vulnerabilidade ${severity}.`];
      if (adv.vulnerable_versions) details.push(`Versões afetadas: ${adv.vulnerable_versions}.`);
      if (adv.patched_versions) details.push(`Corrigido em: ${adv.patched_versions}.`);
      if (adv.url) details.push(`Referência: ${adv.url}.`);

      findings.push({
        id: `npm-audit-${findings.length + 1}`,
        filePath: manifestPath,
        lineNumber: 1,
        lineSide: 'new',
        severity,
        category: 'security',
        source: 'tool',
        confidence: 'high',
        toolName: 'npm-audit',
        ruleId,
        title: `${pkgName} (${severity}): ${titleText.length > 90 ? `${titleText.slice(0, 87)}...` : titleText}`,
        explanation: details.join(' '),
        suggestion:
          adv.recommendation?.trim() ||
          'Atualize a dependência para uma versão corrigida e rode npm audit novamente.',
      });
    }
  }

  return findings;
}

function collectNpmAuditTargets(files: FileDiff[]): Array<{ dirRel: string; manifestPath: string }> {
  const targets = new Map<string, string>();

  for (const file of files) {
    if (file.status === 'deleted') continue;
    const fp = toPosix(file.filePath);
    if (!PACKAGE_JSON_PATTERN.test(fp) && !NODE_LOCKFILE_PATTERN.test(fp)) {
      continue;
    }
    const dirRel = path.posix.dirname(fp) === '.' ? '' : path.posix.dirname(fp);
    const manifestPath = dirRel ? `${dirRel}/package.json` : 'package.json';
    if (!targets.has(dirRel)) {
      targets.set(dirRel, manifestPath);
    }
  }

  return Array.from(targets.entries()).map(([dirRel, manifestPath]) => ({ dirRel, manifestPath }));
}

function isFrontendManifest(manifestPath: string, sources?: Record<string, string>): boolean {
  if (FRONTEND_MANIFEST_PATH_PATTERN.test(toPosix(manifestPath))) {
    return true;
  }

  const rawSource = sources?.[manifestPath];
  if (!rawSource) return false;

  try {
    const parsed = JSON.parse(rawSource) as Record<string, unknown>;
    for (const sec of ['dependencies', 'devDependencies', 'peerDependencies']) {
      const group = parsed?.[sec];
      if (!group || typeof group !== 'object' || Array.isArray(group)) continue;
      for (const pkgName of Object.keys(group as Record<string, unknown>)) {
        if (UI_FRAMEWORK_PACKAGES.has(pkgName)) {
          return true;
        }
      }
    }
    return false;
  } catch {
    return UI_FRAMEWORK_FALLBACK_PATTERN.test(rawSource);
  }
}

/**
 * Detecta adição de dependências npm sabidamente pesadas em `dependencies`
 * de manifestos frontend, emitindo achados determinísticos de performance (`bundle-weight`).
 */
export function detectHeavyFrontendDependencies(
  deltas: DependencyDelta[],
  sources?: Record<string, string>
): CodeFinding[] {
  const findings: CodeFinding[] = [];

  for (const delta of deltas) {
    if (delta.ecosystem !== 'npm' || delta.action !== 'added' || delta.section !== 'dependencies') {
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(HEAVY_FRONTEND_PACKAGES, delta.name)) {
      continue;
    }
    if (!isFrontendManifest(delta.manifestPath, sources)) {
      continue;
    }

    const info = HEAVY_FRONTEND_PACKAGES[delta.name];
    findings.push({
      id: `bundle-weight-${findings.length + 1}`,
      filePath: delta.manifestPath,
      lineNumber: delta.lineNumber ?? 1,
      lineSide: 'new',
      severity: 'medium',
      category: 'performance',
      source: 'tool',
      confidence: 'high',
      toolName: 'bundle-weight',
      ruleId: 'HEAVY_FRONTEND_DEPENDENCY',
      title: `Dependência pesada no bundle frontend: "${delta.name}"`,
      explanation: `A adição de "${delta.name}" (${delta.newVersion ?? 'nova versão'}) em "dependencies" de ${delta.manifestPath} pode aumentar significativamente o tamanho do bundle JavaScript enviado ao navegador (${info.weightDescription}).`,
      suggestion: `Considere substituir por ${info.alternative}, ou isole o carregamento via import() dinâmico caso seja usada apenas sob demanda.`,
    });
  }

  return findings;
}

/**
 * Executa auditoria estruturada de dependências:
 * 1) `extractDependencyDeltas` + detecção de saltos de major version (`dependency-diff`) + peso de bundle frontend (`bundle-weight`)
 * 2) `npm audit --json --omit=dev` quando `runNpmAudit` estiver ativo e houver alteração em `package.json`/lockfile,
 *    com degradação graciosa em modo offline ou ausência de lockfile.
 */
export async function runDependencyAudit(params: {
  workDir: string;
  files: FileDiff[];
  sources?: Record<string, string>;
  oldSources?: Record<string, string>;
  runNpmAudit: boolean;
  signal?: AbortSignal;
  _spawnProcess?: typeof spawnControlledProcess;
}): Promise<QualityCheckResult> {
  params.signal?.throwIfAborted();
  const startedAt = Date.now();
  const spawnProcess = params._spawnProcess ?? spawnControlledProcess;

  const deltas = extractDependencyDeltas(params.files, params.sources, params.oldSources);
  const majorFindings: CodeFinding[] = [];

  for (const delta of deltas) {
    if (!delta.majorJump) continue;
    majorFindings.push({
      id: `dep-diff-${majorFindings.length + 1}`,
      filePath: delta.manifestPath,
      lineNumber: delta.lineNumber ?? 1,
      lineSide: 'new',
      severity: 'medium',
      category: 'contract',
      source: 'tool',
      confidence: 'high',
      toolName: 'dependency-diff',
      ruleId: 'MAJOR_VERSION_BUMP',
      title: `Salto de major version em "${delta.name}" (${delta.oldVersion ?? '?'} → ${delta.newVersion ?? '?'})`,
      explanation: `A dependência "${delta.name}" (${delta.ecosystem}, seção "${delta.section}") sofreu atualização de versão major de "${delta.oldVersion ?? '?'}" para "${delta.newVersion ?? '?'}" em ${delta.manifestPath}.`,
      suggestion: `Revise o changelog e possíveis breaking changes de "${delta.name}" antes de aprovar o merge.`,
    });
  }

  const heavyFindings = detectHeavyFrontendDependencies(deltas, params.sources);

  const npmTargets = collectNpmAuditTargets(params.files);
  const auditFindings: CodeFinding[] = [];
  const auditNotes: string[] = [];
  let ranNpmAudit = false;

  if (params.runNpmAudit && npmTargets.length > 0) {
    const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';

    for (const target of npmTargets) {
      params.signal?.throwIfAborted();
      const targetCwd = target.dirRel ? path.join(params.workDir, target.dirRel) : params.workDir;
      const cwdExists = fs.existsSync(targetCwd);

      if (cwdExists) {
        const hasLockfile =
          fs.existsSync(path.join(targetCwd, 'package-lock.json')) ||
          fs.existsSync(path.join(targetCwd, 'npm-shrinkwrap.json'));
        const hasNodeModules = fs.existsSync(path.join(targetCwd, 'node_modules'));
        if (!hasLockfile && !hasNodeModules) {
          auditNotes.push(`npm audit ignorado em ${target.manifestPath} (sem package-lock.json ou node_modules)`);
          continue;
        }
      } else if (!params._spawnProcess) {
        continue;
      }

      ranNpmAudit = true;
      const res = await spawnProcess({
        bin: npmBin,
        args: ['audit', '--json', '--omit=dev'],
        cwd: targetCwd,
        timeoutMs: NPM_AUDIT_TIMEOUT_MS,
        maxStdoutBytes: NPM_AUDIT_MAX_OUTPUT_BYTES,
        maxStderrBytes: NPM_AUDIT_MAX_OUTPUT_BYTES,
        signal: params.signal,
      });

      if (res.aborted && params.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      if (res.timedOut) {
        auditNotes.push(`npm audit excedeu ${Math.round(NPM_AUDIT_TIMEOUT_MS / 1000)}s (ignorado graciosamente)`);
        continue;
      }

      if (res.outputExceeded) {
        auditNotes.push('saída do npm audit excedeu o limite permitido');
        continue;
      }

      if (res.spawnError) {
        auditNotes.push(
          res.spawnError.code === 'ENOENT'
            ? 'npm não encontrado no PATH'
            : `npm audit indisponível (${res.spawnError.message})`
        );
        continue;
      }

      const parsedJson = parseJsonObjectSafe<NpmAuditOutput>(res.stdout);
      const combinedText = `${res.stderr}\n${res.stdout}`;
      if (!parsedJson || parsedJson.error) {
        const errText = `${parsedJson?.error?.code ?? ''} ${parsedJson?.error?.summary ?? ''} ${combinedText}`;
        if (AUDIT_OFFLINE_OR_MISSING_PATTERN.test(errText)) {
          auditNotes.push('npm audit indisponível offline/sem lockfile (ignorado graciosamente)');
        } else if (res.exitCode !== 0) {
          auditNotes.push(`npm audit retornou código ${res.exitCode ?? 'desconhecido'} sem JSON válido`);
        }
        continue;
      }

      const parsedFindings = parseNpmAuditJson(res.stdout, target.manifestPath);
      auditFindings.push(...parsedFindings);
    }
  }

  const allFindings = [...majorFindings, ...heavyFindings, ...auditFindings];
  const hasHighOrCriticalCve = auditFindings.some(
    (f) => f.severity === 'high' || f.severity === 'critical'
  );

  const addedCount = deltas.filter((d) => d.action === 'added').length;
  const updatedCount = deltas.filter((d) => d.action === 'updated').length;
  const removedCount = deltas.filter((d) => d.action === 'removed').length;

  const summaryParts: string[] = [];
  if (deltas.length === 0) {
    summaryParts.push('Nenhuma alteração de dependência detectada nos manifestos.');
  } else {
    const deltaBits: string[] = [];
    if (addedCount > 0) deltaBits.push(`${addedCount} adicionada(s)`);
    if (updatedCount > 0) deltaBits.push(`${updatedCount} atualizada(s)`);
    if (removedCount > 0) deltaBits.push(`${removedCount} removida(s)`);
    summaryParts.push(`Dependências: ${deltaBits.join(', ')}.`);
    if (majorFindings.length > 0) {
      summaryParts.push(`${majorFindings.length} salto(s) de major version.`);
    }
    if (heavyFindings.length > 0) {
      summaryParts.push(`${heavyFindings.length} dependência(s) pesada(s) no frontend.`);
    }
  }

  if (auditFindings.length > 0) {
    summaryParts.push(`${auditFindings.length} CVE(s) high/critical via npm audit.`);
  } else if (ranNpmAudit && auditNotes.length === 0) {
    summaryParts.push('Nenhuma CVE high/critical encontrada pelo npm audit.');
  }
  if (auditNotes.length > 0) {
    summaryParts.push(auditNotes.join('; ') + '.');
  }

  const snippetLines = deltas.map(
    (d) =>
      `${d.manifestPath} [${d.section}] ${d.action} ${d.name} ${d.oldVersion ?? ''}${d.oldVersion && d.newVersion ? ' -> ' : ''}${d.newVersion ?? ''}${d.majorJump ? ' (MAJOR JUMP)' : ''}`.trim()
  );
  const rawSnippet = snippetLines.join('\n').trim();
  const outputSnippet = rawSnippet
    ? rawSnippet.length <= MAX_SNIPPET_CHARS
      ? rawSnippet
      : `${rawSnippet.slice(0, MAX_SNIPPET_CHARS - 16)}\n... [truncado]`
    : undefined;

  return {
    id: 'check-dep-audit',
    kind: 'dep_audit',
    name: 'Auditoria de Dependências',
    command: ranNpmAudit ? 'dependency-diff + npm audit --json --omit=dev' : 'dependency-diff',
    status: hasHighOrCriticalCve ? 'failed' : deltas.length === 0 ? 'skipped' : 'passed',
    durationMs: Date.now() - startedAt,
    summary: summaryParts.join(' '),
    ...(outputSnippet ? { outputSnippet } : {}),
    findings: allFindings,
  };
}
