/**
 * The one place the CLI runs git and reads its output.
 *
 * Every captured call gets a 64 MiB output buffer (Node's default of 1 MiB
 * kills git on a large repository), the C locale (so the messages the CLI
 * matches are English whatever the user's language) and no terminal prompt.
 * A call whose environment carries EigenPal credentials (an `extraHeader`
 * from {@link withGitConfig}) runs with every hook disabled, so no hook sees
 * the API key.
 */
import { spawnSync } from 'node:child_process';
import { getProcessEnv } from '../env';

const GIT_MAX_BUFFER = 64 * 1024 * 1024;
/** Disable every hook (pre-push, reference-transaction, ...). */
export const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null'];

type GitResult = { ok: boolean; stdout: string; stderr: string };
type GitOptions = { env?: NodeJS.ProcessEnv; input?: string; timeout?: number };

/** `env` plus one `GIT_CONFIG_*` entry, appended after the ones it already has. */
export function withGitConfig(
  env: NodeJS.ProcessEnv,
  key: string,
  value: string
): NodeJS.ProcessEnv {
  const count = Number.parseInt(env.GIT_CONFIG_COUNT ?? '', 10);
  const index = Number.isSafeInteger(count) && count > 0 ? count : 0;
  return {
    ...env,
    GIT_CONFIG_COUNT: String(index + 1),
    [`GIT_CONFIG_KEY_${index}`]: key,
    [`GIT_CONFIG_VALUE_${index}`]: value,
  };
}

/** Whether `env` hands git an HTTP header (the CLI's way of passing credentials). */
export function carriesGitAuth(env: NodeJS.ProcessEnv): boolean {
  const count = Number.parseInt(env.GIT_CONFIG_COUNT ?? '', 10);
  for (let i = 0; i < (Number.isSafeInteger(count) ? count : 0); i++)
    if (/\.extraheader$/i.test(env[`GIT_CONFIG_KEY_${i}`] ?? '')) return true;
  return false;
}

/**
 * `env` without the HTTP headers `withGitConfig` added (other `GIT_CONFIG_*` entries kept), for a
 * local git command that needs no sign-in and must run the user's hook setup, such as
 * `git lfs install --local`, which writes hooks into the clone (with hooks disabled it fails on
 * `mkdir /dev/null`).
 */
export function withoutGitAuth(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const count = Number.parseInt(env.GIT_CONFIG_COUNT ?? '', 10);
  const kept: Array<[string, string]> = [];
  const out: NodeJS.ProcessEnv = { ...env };
  for (let i = 0; i < (Number.isSafeInteger(count) ? count : 0); i++) {
    const key = env[`GIT_CONFIG_KEY_${i}`] ?? '';
    if (!/\.extraheader$/i.test(key)) kept.push([key, env[`GIT_CONFIG_VALUE_${i}`] ?? '']);
    delete out[`GIT_CONFIG_KEY_${i}`];
    delete out[`GIT_CONFIG_VALUE_${i}`];
  }
  if (!('GIT_CONFIG_COUNT' in env)) return out;
  kept.forEach(([key, value], i) => {
    out[`GIT_CONFIG_KEY_${i}`] = key;
    out[`GIT_CONFIG_VALUE_${i}`] = value;
  });
  out.GIT_CONFIG_COUNT = String(kept.length);
  return out;
}

function argsFor(args: string[], env: NodeJS.ProcessEnv): string[] {
  return carriesGitAuth(env) ? [...NO_HOOKS, ...args] : args;
}

/**
 * `env` for a git the CLI runs: English messages, and nothing that waits on a
 * person. No terminal prompt, no Git Credential Manager dialog, and ssh in
 * batch mode (unless the user set their own ssh command): git fails with its
 * error instead of hanging.
 */
export function nonInteractiveGitEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...env,
    LC_ALL: 'C',
    LANGUAGE: 'C',
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
    ...(env.GIT_SSH_COMMAND || env.GIT_SSH ? {} : { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' }),
  };
}

/** Run git and capture its output (stdout untrimmed, stderr trimmed). */
export function git(cwd: string | undefined, args: string[], opts: GitOptions = {}): GitResult {
  const env = opts.env ?? getProcessEnv();
  const result = spawnSync('git', argsFor(args, env), {
    cwd,
    env: nonInteractiveGitEnv(env),
    input: opts.input,
    encoding: 'utf8',
    maxBuffer: GIT_MAX_BUFFER,
    timeout: opts.timeout,
  });
  const stderr = (result.stderr ?? '').trim();
  return {
    ok: result.status === 0,
    stdout: result.stdout ?? '',
    // A spawn failure (git missing, output over the buffer, timeout) has no stderr.
    stderr: stderr || (result.error ? result.error.message : ''),
  };
}

/** Trimmed stdout, or null when git fails. */
export function gitText(cwd: string | undefined, args: string[], opts?: GitOptions): string | null {
  const result = git(cwd, args, opts);
  return result.ok ? result.stdout.trim() : null;
}

/** Trimmed stdout; throws git's error when it fails. */
export function gitMust(cwd: string | undefined, args: string[], opts?: GitOptions): string {
  const result = git(cwd, args, opts);
  if (!result.ok) throw new Error(result.stderr || `git ${args[0]} failed`);
  return result.stdout.trim();
}

/**
 * Run git attached to the terminal, for commands whose output the user reads
 * (their own language kept). Returns the exit status; throws when git cannot start.
 */
export function gitInteractive(
  cwd: string | undefined,
  args: string[],
  env: NodeJS.ProcessEnv = getProcessEnv()
): number {
  const result = spawnSync('git', argsFor(args, env), { cwd, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

/** The repository's top-level folder, or null outside a Git repository. */
export function gitTopLevel(dir: string): string | null {
  return gitText(dir, ['rev-parse', '--show-toplevel']) || null;
}

/** The `origin` URL of the checkout holding `root`, or null. */
export function gitOrigin(root: string): string | null {
  return gitText(root, ['remote', 'get-url', 'origin']) || null;
}

/** The commit HEAD points at, or null before the first commit. */
export function gitHead(root: string): string | null {
  return gitText(root, ['rev-parse', '--verify', '-q', 'HEAD']) || null;
}

/** The checked-out branch, or null on a detached HEAD. */
export function gitBranch(root: string): string | null {
  const branch = gitText(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
  return branch && branch !== 'HEAD' ? branch : null;
}

export type ChangedFile = { path: string; untracked: boolean };

/**
 * The uncommitted files under `root` (changed, staged, deleted or untracked), leaving out `exclude`; `ok` is
 * false, with git's own `stderr`, when git cannot say. Read with `-z`: without it Git quotes a name with a
 * space or an accent (`"n\303\241klady.ts"`). A path is from the top of the repository.
 */
export function gitStatus(
  root: string,
  exclude: string[] = []
): { ok: boolean; stderr: string; files: ChangedFile[] } {
  const { ok, stdout, stderr } = git(root, [
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=all',
    '--',
    '.',
    ...exclude.map((path) => `:!${path}`),
  ]);
  const files: ChangedFile[] = [];
  // "XY path\0", and for renames and copies "XY new\0old\0".
  const fields = ok ? stdout.split('\0') : [];
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i]!;
    if (entry.length < 4) continue;
    const status = entry.slice(0, 2);
    files.push({ path: entry.slice(3), untracked: status === '??' });
    if (/[RC]/.test(status)) i++;
  }
  return { ok, stderr, files };
}

/** File names for a message, as they are, except control characters: a name must not steer the terminal. */
export function shownPaths(paths: readonly string[]): string[] {
  return paths.map((path) => path.replace(/\p{Cc}/gu, '?'));
}

/** The paths (relative to `root`) that `.gitignore` and the other exclude files ignore. */
export function gitIgnored(root: string, paths: readonly string[]): Set<string> {
  if (paths.length === 0) return new Set();
  // Exit 1 means none is ignored; outside a work tree nothing is.
  const result = git(root, ['check-ignore', '--stdin', '-z'], { input: paths.join('\0') });
  return new Set(result.stdout.split('\0').filter(Boolean));
}
