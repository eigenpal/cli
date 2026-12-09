/**
 * Which packages a server build leaves out. It installs with
 * `npm ci --omit=dev`, which skips every package package-lock.json marks
 * `dev`: one listed in devDependencies (also when dependencies or
 * peerDependencies list it too: npm counts it as dev) and anything only
 * devDependencies need. A laptop installs them all, so the compiler refuses
 * what the build reads from such a package (an import, a tsconfig `extends`)
 * on both, and both fail the same way.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { isInside } from './paths';

type Manifest = Partial<
  Record<
    'dependencies' | 'devDependencies' | 'optionalDependencies' | 'peerDependencies',
    Record<string, string>
  >
>;
type LockEntry = { dev?: boolean; link?: boolean; resolved?: string };
type Lock = { packages?: Record<string, LockEntry>; dependencies?: Record<string, LockEntry> };

/** `lodash/fp` -> `lodash`, `@scope/name/sub/x.json` -> `@scope/name`. */
export function packageName(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!;
}

/**
 * Why `--omit=dev` leaves a package out, seen from a folder of the project:
 * `listed` when the nearest package.json naming it lists it in
 * devDependencies, `installed` when only the lockfile marks it dev (another
 * devDependency brings it), null when the build installs it. Reads each
 * package.json and package-lock.json once; `root` is the project (real path).
 */
export function devDependencyCheck(
  root: string
): (fromDir: string, name: string) => 'listed' | 'installed' | null {
  const files = new Map<string, unknown>();
  const json = <T>(path: string): T | null => {
    if (!files.has(path)) {
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(readFileSync(path, 'utf8'));
      } catch {
        // Missing, or invalid (the install reports that).
      }
      files.set(path, parsed);
    }
    return files.get(path) as T | null;
  };
  /** The folders from `dir` up to the project root. */
  const upwards = function* (dir: string) {
    for (let at = dir; isInside(root, at); at = dirname(at)) {
      yield at;
      if (at === root) return;
    }
  };

  const listed = (fromDir: string, name: string): boolean => {
    for (const dir of upwards(fromDir)) {
      const pkg = json<Manifest>(join(dir, 'package.json'));
      if (pkg?.devDependencies?.[name]) return true;
      if (
        pkg?.dependencies?.[name] ||
        pkg?.optionalDependencies?.[name] ||
        pkg?.peerDependencies?.[name]
      )
        return false;
    }
    return false;
  };

  /** The lockfile entry Node's lookup from `fromDir` finds first, and whether it is dev. */
  const lockedDev = (fromDir: string, name: string): boolean => {
    for (const dir of upwards(fromDir)) {
      for (const lockDir of upwards(dir)) {
        const lock = json<Lock>(join(lockDir, 'package-lock.json'));
        if (!lock) continue;
        const prefix = relative(lockDir, dir).split(sep).join('/');
        let entry = lock.packages
          ? lock.packages[`${prefix ? `${prefix}/` : ''}node_modules/${name}`]
          : // lockfileVersion 1 records only the tree below the lockfile's folder.
            prefix === ''
            ? lock.dependencies?.[name]
            : undefined;
        if (!entry) break;
        // A `file:` folder or workspace: npm marks the folder it links to.
        if (entry.link && entry.resolved) entry = lock.packages?.[entry.resolved] ?? entry;
        return entry.dev === true;
      }
    }
    return false;
  };

  return (fromDir, name) =>
    listed(fromDir, name) ? 'listed' : lockedDev(fromDir, name) ? 'installed' : null;
}

/** Why the build leaves `name` out, for a message: `listed in devDependencies` or the like. */
export function devDependencyReason(kind: 'listed' | 'installed'): string {
  return kind === 'listed' ? 'listed in devDependencies' : 'installed only for devDependencies';
}
