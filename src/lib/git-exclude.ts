import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { git, gitIgnored } from './git';

/**
 * Keep the folder `path` out of `git status` in the clone `root` is in, through its
 * `.git/info/exclude` (not a change of the project). A folder outside that clone is left alone.
 */
export function excludeFromGit(root: string, path: string, why: string): void {
  const read = (cwd: string, flag: string[]) => {
    const result = git(cwd, ['rev-parse', ...flag]);
    return result.ok ? result.stdout.trim() : null;
  };
  const top = read(root, ['--show-toplevel']);
  const prefix = read(path, ['--show-prefix']);
  if (!top || !prefix || read(path, ['--show-toplevel']) !== top) return;
  if (gitIgnored(top, [prefix]).size) return;
  const file = resolve(top, read(top, ['--git-path', 'info/exclude']) ?? '.git/info/exclude');
  mkdirSync(dirname(file), { recursive: true });
  const pattern = prefix.replace(/[\\*?[]/g, '\\$&');
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
  appendFileSync(file, `${text === '' || text.endsWith('\n') ? '' : '\n'}# ${why}\n/${pattern}\n`);
}
