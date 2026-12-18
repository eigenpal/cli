/**
 * The workflows and agents of a project folder on disk, found the way the platform finds them in a Git tree
 * (`discoverAutomations` in @eigenpal/types): any `workflow.ts`, `agent.ts`, `parser.ts`, `extractor.ts` or
 * `queue.ts` anywhere, named by the folder that holds it. `eigenpal check`, `build`, `types` and the server build all go through here.
 */
import {
  discoverAutomations,
  type AutomationKind,
  type DiscoveredAutomation,
  type DiscoveryResult,
} from '@eigenpal/types';
import { execFile, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Folders a project listing never enters: installed packages and dot folders (`.git`, `.eigenpal`). */
const skippedDir = (name: string) =>
  name === 'node_modules' || name === 'eigenpal_modules' || name.startsWith('.');

const GIT_MAX_BUFFER = 64 * 1024 * 1024;
const GIT_ENV = () => ({ ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' }); // eslint-disable-line no-process-env
const LS_FILES = ['ls-files', '--cached', '--others', '--exclude-standard', '-z'];

/** One `.gitignore` rule, matched against a path relative to the folder of its file. */
interface IgnoreRule {
  negate: boolean;
  dirOnly: boolean;
  re: RegExp;
}

function globToRegExp(glob: string): string {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*') {
      if (glob[i + 1] === '*') {
        const slash = glob[i + 2] === '/';
        out += slash ? '(?:.*/)?' : '.*';
        i += slash ? 2 : 1;
      } else out += '[^/]*';
    } else if (c === '?') out += '[^/]';
    else if (c === '[') {
      const close = glob.indexOf(']', i + 1);
      if (close === -1) out += '\\[';
      else {
        const body = glob
          .slice(i + 1, close)
          .replace(/^!/, '^')
          .replace(/\\/g, '\\\\');
        out += `[${body}]`;
        i = close;
      }
    } else if (c === '\\' && i + 1 < glob.length)
      out += glob[++i]!.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    else out += c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  }
  return out;
}

/** The rules of one `.gitignore` text (gitignore(5): `#`, `!`, a trailing `/`, a `/` anchors, `*`, `?`, `**`). */
export function parseGitignore(text: string): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.replace(/(?<!\\)\s+$/, '');
    if (!line || line.startsWith('#')) continue;
    const negate = line.startsWith('!');
    if (negate) line = line.slice(1);
    const dirOnly = line.endsWith('/');
    if (dirOnly) line = line.slice(0, -1);
    if (!line) continue;
    const anchored = line.includes('/');
    if (line.startsWith('/')) line = line.slice(1);
    const body = globToRegExp(line);
    rules.push({
      negate,
      dirOnly,
      re: new RegExp(anchored ? `^${body}$` : `(?:^|/)${body}$`),
    });
  }
  return rules;
}

/** `.gitignore` files met on the way down, each with the folder it applies to (relative, '' for the root). */
type Scope = { base: string; rules: IgnoreRule[] };

/** Whether the scopes ignore `path`: the last matching rule wins, deeper files after shallower ones. */
function ignoredBy(scopes: Scope[], path: string, isDir: boolean): boolean {
  let ignored = false;
  for (const scope of scopes) {
    const rel = scope.base ? path.slice(scope.base.length + 1) : path;
    for (const rule of scope.rules)
      if ((!rule.dirOnly || isDir) && rule.re.test(rel)) ignored = !rule.negate;
  }
  return ignored;
}

function scopeOf(base: string, text: string | undefined, parent: Scope[]): Scope[] {
  if (text === undefined) return parent;
  const rules = parseGitignore(text);
  return rules.length ? [...parent, { base, rules }] : parent;
}

function gitListing(stdout: string, root: string): string[] {
  return stdout
    .split('\0')
    .filter(Boolean)
    .filter((path) => existsSync(join(root, path)))
    .sort();
}

/**
 * Files under `root`, relative, with `/` separators, sorted: the one listing the CLI, `eigenpal check`,
 * `types`, `build` and the server build share, so they agree on what belongs to the project.
 *
 * In a Git work tree (also a subfolder of a larger repository), what Git lists: tracked plus untracked, not
 * ignored. Elsewhere (no Git, a folder the repository ignores, a server-build checkout without `.git`), a
 * walk that skips installed packages and dot folders and honours every `.gitignore` it finds.
 */
export function listProjectFiles(root: string): string[] {
  if (!existsSync(root)) return [];
  const git = (args: string[]) =>
    spawnSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: GIT_MAX_BUFFER,
      env: GIT_ENV(),
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  const listed = git(LS_FILES);
  if (!listed.error && listed.status === 0 && git(['check-ignore', '-q', '.']).status !== 0)
    return gitListing(listed.stdout, root);
  const found: string[] = [];
  const walk = (rel: string, parent: Scope[]) => {
    const dir = join(root, rel);
    const ignoreFile = join(dir, '.gitignore');
    const scopes = scopeOf(
      rel,
      existsSync(ignoreFile) ? readFileSync(ignoreFile, 'utf8') : undefined,
      parent
    );
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!skippedDir(entry.name) && !ignoredBy(scopes, path, true)) walk(path, scopes);
      } else if (!ignoredBy(scopes, path, false)) found.push(path);
    }
  };
  walk('', []);
  return found.sort();
}

/** {@link listProjectFiles} without blocking, for the server build and the CLI. */
export async function listProjectFilesAsync(root: string): Promise<string[]> {
  if (!existsSync(root)) return [];
  const git = (args: string[]) =>
    new Promise<{ ok: boolean; stdout: string }>((resolve) =>
      execFile(
        'git',
        args,
        { cwd: root, encoding: 'utf8', maxBuffer: GIT_MAX_BUFFER, env: GIT_ENV() },
        (error, stdout) => resolve({ ok: !error, stdout: String(stdout ?? '') })
      )
    );
  const listed = await git(LS_FILES);
  if (listed.ok && !(await git(['check-ignore', '-q', '.'])).ok)
    return gitListing(listed.stdout, root);
  const found: string[] = [];
  const walk = async (rel: string, parent: Scope[]) => {
    const dir = join(root, rel);
    const text = await readFile(join(dir, '.gitignore'), 'utf8').catch(() => undefined);
    const scopes = scopeOf(rel, text, parent);
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!skippedDir(entry.name) && !ignoredBy(scopes, path, true)) await walk(path, scopes);
      } else if (!ignoredBy(scopes, path, false)) found.push(path);
    }
  };
  await walk('', []);
  return found.sort();
}

/**
 * The text of a project's files by project-relative path, for `discoverAutomations({ read })`: a `parser.ts`,
 * `extractor.ts` or `queue.ts` is a definition only when its text says so.
 */
export const projectReader =
  (root: string) =>
  (path: string): string | undefined => {
    try {
      return readFileSync(join(root, path), 'utf8');
    } catch {
      return undefined;
    }
  };

/** Every definition of the project at `root`, and what discovery refused (duplicates, root files). */
export function discoverProject(root: string): DiscoveryResult {
  return discoverAutomations(listProjectFiles(root), { read: projectReader(root) });
}

/**
 * The automations of one kind: name to entry file (absolute), sorted by name. Parsers and extractors run as
 * workflows, so they are among the workflows.
 */
export function automationFiles(
  root: string,
  kind: AutomationKind,
  automations: DiscoveredAutomation[] = discoverProject(root).automations
): Record<string, string> {
  return Object.fromEntries(
    automations
      .filter((a) => a.kind === kind)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((a) => [a.name, join(root, a.entry)])
  );
}
