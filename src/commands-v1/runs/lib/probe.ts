/**
 * `eigenpal run list` hints `runs list` only when the project in this folder
 * has no automation called `list` (CLI_SPEC 16 row 8). Synchronous, because
 * the kernel asks before it parses: a shallow walk for a folder `<name>` with
 * an entry file (`workflow.ts`, `agent.ts`, `parser.ts`, `extractor.ts`) under the project root.
 */
import { AUTOMATION_KINDS, DOCUMENT_ENTRIES, isDefinitionSource } from '@eigenpal/types';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findRepoRoot } from '../../../lib/project';

const SKIP = new Set(['node_modules', '.git', '.eigenpal', 'dist', 'dataset']);

function holdsAutomation(dir: string): boolean {
  if (Object.values(AUTOMATION_KINDS).some(({ file }) => existsSync(join(dir, file)))) return true;
  // A parser.ts or extractor.ts may be a helper of that name: its text decides.
  return Object.values(DOCUMENT_ENTRIES).some(({ file, create }) => {
    try {
      return isDefinitionSource(readFileSync(join(dir, file), 'utf8'), create);
    } catch {
      return false;
    }
  });
}

export function automationFolderExists(name: string, start = process.cwd()): boolean {
  const root = findRepoRoot(start)?.root;
  if (!root) return false;
  const walk = (dir: string, depth: number): boolean => {
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || SKIP.has(entry.name) || entry.name.startsWith('.')) continue;
      const path = join(dir, entry.name);
      if (entry.name === name && holdsAutomation(path)) return true;
      if (depth < 4 && walk(path, depth + 1)) return true;
    }
    return false;
  };
  return walk(root, 0);
}
