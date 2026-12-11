import type { FileDiff } from '../types/review.js';
import { matchesIgnorePattern } from './repoRulesService.js';

/**
 * Separa arquivos de ruído (lockfiles, builds, binários e caminhos ignorados por regra)
 * dos arquivos revisáveis no pipeline de análise e auditoria.
 */
export function filterNoiseFiles(
  files: FileDiff[],
  extraIgnorePaths?: string[]
): { reviewable: FileDiff[]; noise: FileDiff[] } {
  const noise: FileDiff[] = [];
  const reviewable: FileDiff[] = [];
  for (const file of files) {
    const ignored =
      /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock)$|\.min\.(js|css)$|\.snap$|(^|\/)(dist|build|vendor|node_modules)\/|\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|wasm|woff2?|ttf|exe|dll|so|mp4)$/i.test(
        file.filePath
      ) ||
      matchesIgnorePattern(file.filePath, extraIgnorePaths) ||
      file.lines.some((l) => l.content.includes('\0')) ||
      file.lines.some((l) => /^(Binary files |GIT binary patch)/.test(l.content));
    (ignored ? noise : reviewable).push(file);
  }
  return { reviewable, noise };
}
