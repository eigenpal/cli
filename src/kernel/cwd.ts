/**
 * The directory a command was started in, and the linked project folders below it. A command never moves
 * into a project folder on its own: from a folder that is not inside a clone it answers project_required,
 * and `next` names `cd <folder>` for each linked project folder found at most two levels below (a clone
 * just made here), so the agent picks one instead of the CLI guessing.
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { projectRoot } from '../lib/project';

let original: string | null = null;

/** The directory the command was started in (before entering a project folder). */
export function invocationCwd(): string {
  return original ?? process.cwd();
}

const LINK = join('.eigenpal', 'project.json');
const SKIP = new Set(['node_modules', '.git', '.eigenpal', 'dist', '.next']);

function linkedBelow(dir: string, depth: number): string[] {
  if (depth === 0) return [];
  let entries: string[];
  try {
    entries = readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !SKIP.has(e.name) && !e.name.startsWith('.'))
      .map((e) => join(dir, e.name));
  } catch {
    return [];
  }
  return entries.flatMap((child) =>
    existsSync(join(child, LINK)) ? [child] : linkedBelow(child, depth - 1)
  );
}

/** Linked project folders at most two levels below `dir` (none when `dir` is inside a project). */
export function linkedFoldersBelow(dir = process.cwd()): string[] {
  if (projectRoot(dir)) return [];
  return linkedBelow(dir, 2).sort();
}

/** Tests: forget a previous enter. */
export function resetInvocationCwd(): void {
  if (original) process.chdir(original);
  original = null;
}
