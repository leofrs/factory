import fs from 'fs';
import os from 'os';
import path from 'path';
import { DirectoryEntry, DirectoryListResponse } from '../types/review.js';

function isGitDirectory(dirPath: string): boolean {
  try {
    return fs.existsSync(path.join(dirPath, '.git'));
  } catch {
    return false;
  }
}

export function listDirectories(targetDir?: string, showHidden = false): DirectoryListResponse {
  const homePath = os.homedir();
  const rawDir = targetDir?.trim() ? targetDir.trim() : homePath;
  const resolvedPath = path.resolve(rawDir);

  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`Diretório não encontrado: ${resolvedPath}`);
  }

  const stat = fs.statSync(resolvedPath);
  if (!stat.isDirectory()) {
    throw new Error(`O caminho informado não é um diretório: ${resolvedPath}`);
  }

  const dirents = fs.readdirSync(resolvedPath, { withFileTypes: true });
  const entries: DirectoryEntry[] = [];

  for (const dirent of dirents) {
    if (!showHidden && dirent.name.startsWith('.')) {
      continue;
    }
    if (dirent.name === 'node_modules' || dirent.name === '.git') {
      continue;
    }

    const fullPath = path.join(resolvedPath, dirent.name);
    let isDir = dirent.isDirectory();

    if (!isDir && dirent.isSymbolicLink()) {
      try {
        isDir = fs.statSync(fullPath).isDirectory();
      } catch {
        isDir = false;
      }
    }

    if (isDir) {
      entries.push({
        name: dirent.name,
        path: fullPath,
        isGitRepo: isGitDirectory(fullPath),
      });
    }
  }

  entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

  const parent = path.dirname(resolvedPath);
  const parentPath = parent !== resolvedPath ? parent : null;

  return {
    currentPath: resolvedPath,
    parentPath,
    homePath,
    isGitRepo: isGitDirectory(resolvedPath),
    entries,
  };
}
