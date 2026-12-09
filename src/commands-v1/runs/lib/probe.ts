/**
 * `eigenpal run list` hints `runs list` only when the project in this folder
 * has no automation called `list` (CLI_SPEC 16 row 8). Synchronous, because
 * the kernel asks before it parses: a shallow walk for `<name>/workflow.ts`
 * or `<name>/agent.ts` under the project root.
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { findRepoRoot } from '../../../lib/project';

const SKIP = new Set(['node_modules', '.git', '.eigenpal', 'dist', 'dataset']);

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
      if (
        entry.name === name &&
        (existsSync(join(path, 'workflow.ts')) || existsSync(join(path, 'agent.ts')))
      )
        return true;
      if (depth < 4 && walk(path, depth + 1)) return true;
    }
    return false;
  };
  return walk(root, 0);
}
