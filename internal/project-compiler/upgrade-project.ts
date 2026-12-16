/**
 * `eigenpal upgrade` and the hosted-project upgrade of the release (`0037_upgrade_hosted_projects`) are this one
 * function: the CLI prints its answer, the migration commits what it wrote. There is no second upgrader.
 */
import { discoverAutomations } from '@eigenpal/types';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { listProjectFiles } from './discover';
import { upgradeProjectOneShape } from './upgrade-one-shape';

export interface ProjectUpgrade {
  /** False with `dryRun`: nothing was written. */
  applied: boolean;
  /** Why nothing was done (the SDK is already 1.1 or later, or package.json names none), or null. */
  skipped: string | null;
  /** The kind of `skipped`, or null. */
  skippedBecause: 'current' | 'no-sdk' | null;
  /** What changed, one line each (file, line and what). */
  changes: string[];
  /** What cannot be rewritten safely, one line each with file and line. */
  left: string[];
  /** The project-relative files written, or that would be. */
  files: string[];
  /** True when files were written. */
  changed: boolean;
  /** The commands that follow, for a person at a terminal. */
  next: string[];
  /**
   * The agents whose settings from Studio (model effort, limits, trigger switches, email addresses) 1.1 no longer
   * reads: a project EigenPal hosts has them written into `agent.ts` by the upgrade, any other project must do it
   * by hand. Empty when nothing was upgraded.
   */
  agentsToCheck: string[];
}

/**
 * The files Git tracks in `root`, and those it would (untracked, not ignored): an ignore rule added after a file was
 * committed does not hide it. Undefined outside a clone, where the project's own file walk is used.
 */
export function gitFiles(root: string): string[] | undefined {
  const out = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  if (out.status !== 0) return undefined;
  const files = out.stdout
    .split('\0')
    .filter(Boolean)
    // An index entry whose file is gone (or is a folder: a submodule) has nothing to read.
    .filter((file) => !file.split('/').includes('node_modules'))
    .filter((file) => {
      const absolute = join(root, file);
      return existsSync(absolute) || lstatSyncOrNull(absolute) !== null;
    });
  return files.length ? [...new Set(files)].sort() : undefined;
}

const lstatSyncOrNull = (file: string) => {
  try {
    return lstatSync(file);
  } catch {
    return null;
  }
};

export function upgradeProject(
  root: string,
  options: { dryRun?: boolean; from?: '1.0'; files?: readonly string[] } = {}
): ProjectUpgrade {
  const dryRun = options.dryRun === true;
  const result = upgradeProjectOneShape(root, {
    dryRun,
    ...(options.files ? { files: options.files } : {}),
    ...(options.from === '1.0' ? { from: '1.0' as const } : {}),
  });
  const written = result.files.length > 0;
  const agentsToCheck = result.skipped
    ? []
    : discoverAutomations(options.files ?? listProjectFiles(root))
        .automations.filter((automation) => automation.kind === 'agent')
        .map((automation) => automation.name)
        .sort();
  return {
    applied: !dryRun,
    skipped: result.skipped ?? null,
    skippedBecause: result.skippedBecause ?? null,
    changes: result.changed,
    left: result.left,
    files: result.files,
    changed: !dryRun && written,
    next: written
      ? dryRun
        ? ['eigenpal upgrade']
        : [
            ...(result.files.includes('package.json') ? ['npm install'] : []),
            'eigenpal check',
            `git add ${result.files.join(' ')}`,
          ]
      : [],
    agentsToCheck: [...new Set(agentsToCheck)],
  };
}
