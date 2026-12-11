import { execFile } from 'child_process';
import { promisify } from 'util';
import { CliAvailability, CliToolStatus } from '../../types/review.js';

const execFileAsync = promisify(execFile);

const CACHE_TTL_MS = 15_000;
const VERSION_TIMEOUT_MS = 3_000;

interface CachedDetection {
  timestamp: number;
  value: CliAvailability;
}

export interface SecurityToolsAvailability {
  semgrep: CliToolStatus;
  gitleaks: CliToolStatus;
}

interface CachedSecurityTools {
  timestamp: number;
  value: SecurityToolsAvailability;
}

let detectionCache: CachedDetection | null = null;
let securityToolsCache: CachedSecurityTools | null = null;

function stripAnsiSimple(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;]*[a-zA-Z]/g, '');
}

export async function resolveBinaryPath(
  candidates: string[]
): Promise<{ binary: string; resolvedPath: string } | null> {
  const checker = process.platform === 'win32' ? 'where' : 'which';

  for (const candidate of candidates) {
    try {
      const { stdout } = await execFileAsync(checker, [candidate], {
        timeout: VERSION_TIMEOUT_MS,
      });
      const firstLine = stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean);
      if (firstLine) {
        return { binary: candidate, resolvedPath: firstLine };
      }
    } catch {
      // Tenta o próximo candidato
    }
  }

  return null;
}

async function readBinaryVersion(binaryOrPath: string): Promise<string | null> {
  try {
    const { stdout, stderr } = await execFileAsync(binaryOrPath, ['--version'], {
      timeout: VERSION_TIMEOUT_MS,
      env: {
        ...process.env,
        CI: '1',
        NO_COLOR: '1',
        FORCE_COLOR: '0',
        TERM: 'dumb',
      },
    });
    const combined = stripAnsiSimple((stdout || stderr || '').trim());
    const firstLine = combined
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    return firstLine || null;
  } catch {
    return null;
  }
}

async function inspectTool(candidates: string[]): Promise<CliToolStatus> {
  const resolved = await resolveBinaryPath(candidates);
  if (!resolved) {
    return {
      installed: false,
      binary: null,
      resolvedPath: null,
      version: null,
    };
  }

  const version = await readBinaryVersion(resolved.resolvedPath);
  return {
    installed: true,
    binary: resolved.binary,
    resolvedPath: resolved.resolvedPath,
    version,
  };
}

export function clearDetectionCache(): void {
  detectionCache = null;
  securityToolsCache = null;
}

export async function detectSecurityTools(
  forceRefresh = false
): Promise<{ semgrep: CliToolStatus; gitleaks: CliToolStatus }> {
  if (
    !forceRefresh &&
    securityToolsCache &&
    Date.now() - securityToolsCache.timestamp < CACHE_TTL_MS
  ) {
    return securityToolsCache.value;
  }

  const [semgrep, gitleaks] = await Promise.all([
    inspectTool(['semgrep']),
    inspectTool(['gitleaks']),
  ]);

  const result = { semgrep, gitleaks };
  securityToolsCache = {
    timestamp: Date.now(),
    value: result,
  };

  return result;
}

export async function detectInstalledClis(forceRefresh = false): Promise<CliAvailability> {
  if (!forceRefresh && detectionCache && Date.now() - detectionCache.timestamp < CACHE_TTL_MS) {
    return detectionCache.value;
  }

  const [git, claude, codex, antigravity] = await Promise.all([
    inspectTool(['git']),
    inspectTool(['claude']),
    inspectTool(['codex']),
    inspectTool(['agy', 'antigravity']),
  ]);

  const result: CliAvailability = {
    git: git.installed,
    claude: claude.installed,
    codex: codex.installed,
    antigravity: antigravity.installed,
    details: {
      git,
      claude,
      codex,
      antigravity,
    },
  };

  detectionCache = {
    timestamp: Date.now(),
    value: result,
  };

  return result;
}
