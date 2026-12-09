/**
 * `git clone` for `eigenpal clone`: never waits on a prompt, shows git's own
 * progress on a terminal, gives up when git stalls, removes the half-made
 * folder when it fails, and turns git's error into a catalog error with a
 * thing to do.
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { CliError, type ErrorCode } from '../../../kernel';
import { outputState, warning, writeStderr } from '../../../kernel/output';
import { carriesGitAuth, NO_HOOKS, nonInteractiveGitEnv } from '../../../lib/git';
import { TOOLS } from '../../org/lib/skill-tools';

/**
 * Top-level names a coding agent tool keeps in a folder (`eigenpal skill
 * install` writes them): a folder holding only these is cloned into as it is.
 */
export const AGENT_TOOL_ENTRIES: ReadonlySet<string> = new Set([
  ...TOOLS.flatMap((tool) =>
    [tool.relativePath, ...tool.detectPaths].map((p) => p.split(/[\\/]/)[0]!)
  ),
  'AGENTS.md',
  '.agents',
  '.mcp.json',
  '.DS_Store',
]);

/** The entries of `dir` when every one is a coding agent file (none for an empty folder), else null. */
export function agentToolEntries(dir: string): string[] | null {
  const names = readdirSync(dir);
  return names.every((name) => AGENT_TOOL_ENTRIES.has(name)) ? names : null;
}

/** How long git may go without printing anything before the clone is given up. */
export const DEFAULT_STALL_SECONDS = 60;

export function stallSeconds(env: NodeJS.ProcessEnv): number {
  const raw = Number.parseInt(env.EIGENPAL_GIT_STALL_SECONDS ?? '', 10);
  return Number.isSafeInteger(raw) && raw > 0 ? raw : DEFAULT_STALL_SECONDS;
}

export type GitFailureReason =
  | 'tls_certificate'
  | 'authentication'
  | 'forbidden'
  | 'not_found'
  | 'unreachable'
  | 'stalled'
  | 'failed';

export interface GitFailure {
  reason: GitFailureReason;
  /** git's own last error line ("fatal: ..."), or null when it printed none. */
  message: string | null;
}

const RULES: Array<[GitFailureReason, RegExp]> = [
  [
    'tls_certificate',
    /SSL certificate problem|certificate verify failed|unable to get local issuer|self[- ]signed certificate|server certificate verification failed/i,
  ],
  [
    'authentication',
    /Authentication failed|could not read (Username|Password)|terminal prompts disabled|HTTP Basic: Access denied|returned error: 401|Permission denied \(publickey/i,
  ],
  ['forbidden', /returned error: 403|HTTP 403|access denied|not allowed to/i],
  [
    'not_found',
    /Repository not found|repository '[^']*' not found|returned error: 404|does not appear to be a git repository/i,
  ],
  ['stalled', /Operation too slow|transfer closed with outstanding read data/i],
  [
    'unreachable',
    /Could not resolve host|Failed to connect|Connection refused|Connection timed out|Operation timed out|Network is unreachable|Could not connect/i,
  ],
];

/** What went wrong, read from git's stderr. */
export function classifyGitError(stderr: string): GitFailure {
  const lines = stderr
    .split(/\r?\n|\r/)
    .map((line) => line.trim())
    .filter(Boolean);
  const fatal = [...lines].reverse().find((line) => /^(fatal|error):/i.test(line));
  const message = (fatal ?? lines.at(-1) ?? '').replace(/^(fatal|error):\s*/i, '') || null;
  for (const [reason, pattern] of RULES) if (pattern.test(stderr)) return { reason, message };
  return { reason: 'failed', message };
}

const host = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

const origin = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
};

/** The catalog error for a failed clone: git's message, a code a script can branch on, and a hint. */
export function cloneError(
  failure: GitFailure,
  input: { url: string; eigenpalGit: boolean; stallSeconds: number }
): CliError {
  const check = `GIT_TERMINAL_PROMPT=0 git ls-remote ${input.url}`;
  const said = failure.message ? `: ${failure.message}` : '';
  const table: Record<GitFailureReason, { code: ErrorCode; message: string; hint: string }> = {
    tls_certificate: {
      code: 'network',
      message: `git clone failed: git does not trust the certificate of ${host(input.url)}${said}`,
      hint: `Give git the certificate authority of that server (\`git config --global http.${origin(input.url)}/.sslCAInfo <ca.pem>\`), check with \`${check}\`, then run the command again.`,
    },
    authentication: {
      code: input.eigenpalGit ? 'key_rejected' : 'not_signed_in',
      message: `git clone failed: ${host(input.url)} did not accept the sign-in${said}`,
      hint: input.eigenpalGit
        ? 'Sign in again with `eigenpal auth login`, then run the command again.'
        : `Git has no credentials for ${host(input.url)} that can read this repository. Sign in to it with your Git host's CLI or a credential helper (a personal access token works), check with \`${check}\`, then run the command again.`,
    },
    forbidden: {
      code: 'forbidden',
      message: `git clone failed: you may not read this repository${said}`,
      hint: `Ask for read access to ${input.url}, then run the command again.`,
    },
    not_found: {
      code: 'not_found',
      message: `git clone failed: ${input.url} was not found${said}`,
      hint: input.eigenpalGit
        ? 'Check the project with `eigenpal projects list`.'
        : `Check that the repository still exists and that your Git credentials can see it (\`${check}\`).`,
    },
    unreachable: {
      code: 'network',
      message: `git clone failed: could not reach ${host(input.url)}${said}`,
      hint: `Check the connection to ${host(input.url)} with \`${check}\`, then run the command again.`,
    },
    stalled: {
      code: 'network',
      message: `git clone gave up: no progress for ${input.stallSeconds}s from ${host(input.url)}${failure.message && !/no progress/.test(failure.message) ? ` (${failure.message})` : ''}`,
      hint: `The server did not answer, or git waited on a credential helper (for example a locked macOS keychain). Check with \`${check}\`; on a slow link raise the limit with EIGENPAL_GIT_STALL_SECONDS.`,
    },
    failed: {
      code: 'network',
      message: `git clone failed${said || ': git printed no error'}`,
      hint: `Run \`${check}\` to see what git says, fix it, then run the command again.`,
    },
  };
  const entry = table[failure.reason];
  return new CliError(entry.code, entry.message, {
    hint: entry.hint,
    data: { git: { reason: failure.reason, message: failure.message, url: input.url } },
  });
}

/**
 * Clone `url` into `target`. On a terminal git's progress goes to stderr as it
 * comes. Throws a {@link cloneError} when git fails or prints nothing for
 * `stallSeconds`; the target folder is removed then (and when the process is
 * interrupted), so a rerun starts clean.
 */
export async function cloneRepository(input: {
  url: string;
  target: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  eigenpalGit: boolean;
  /**
   * Entries already in `target` (coding agent files) that stay: git clones
   * into a folder inside it, the checkout moves up, and they are kept out of
   * `git status` through `.git/info/exclude`. Empty: `target` is new.
   */
  keep?: string[];
  /**
   * The project's folder in a repository that holds several projects: only it and the repository's
   * root files are checked out (sparse checkout, cone mode), so the sibling projects stay out of the way.
   */
  sparse?: string;
}): Promise<void> {
  const seconds = stallSeconds(input.env);
  const env = { ...nonInteractiveGitEnv(input.env), GIT_LFS_SKIP_SMUDGE: '1' };
  const existing = (input.keep ?? []).length > 0;
  // git refuses a folder that is not empty: clone next to the kept files, then move the clone up.
  const into = existing ? mkdtempSync(join(input.target, '.eigenpal-clone-')) : input.target;
  const args = [
    ...(carriesGitAuth(env) ? NO_HOOKS : []),
    // git's own stall guard on HTTP; the timer below also covers a blocked credential helper.
    '-c',
    'http.lowSpeedLimit=1',
    '-c',
    `http.lowSpeedTime=${seconds}`,
    'clone',
    '--progress',
    ...(input.sparse ? ['--sparse'] : []),
    ...(existing ? ['--no-checkout'] : []),
    input.url,
    into,
  ];
  const { quiet, stderrIsTTY } = outputState();
  const show = stderrIsTTY && !quiet;
  // Never remove what was there before: only the clone itself.
  const removeTarget = () => {
    if (!existing) return rmSync(input.target, { recursive: true, force: true });
    rmSync(into, { recursive: true, force: true });
    rmSync(join(input.target, '.git'), { recursive: true, force: true });
  };
  process.once('exit', removeTarget);

  let stderr = '';
  let stalled = false;
  const code = await new Promise<number | null>((resolve) => {
    const child = spawn('git', args, { cwd: input.cwd, env, stdio: ['ignore', 'ignore', 'pipe'] });
    let timer: ReturnType<typeof setTimeout>;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        stalled = true;
        child.kill('SIGKILL');
      }, seconds * 1000);
    };
    arm();
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      arm();
      stderr = (stderr + chunk).slice(-64 * 1024);
      if (show) writeStderr(chunk);
    });
    child.on('error', (err) => {
      stderr += `\nfatal: ${err.message}`;
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve(status);
    });
  });
  if (code === 0 && !stalled && (existing || input.sparse)) {
    try {
      if (existing) checkoutInPlace(input.target, into, env, input.sparse);
      else sparseCheckout(input.target, input.sparse!, env);
    } catch (err) {
      process.removeListener('exit', removeTarget);
      removeTarget();
      throw cloneError(
        { reason: 'failed', message: err instanceof Error ? err.message : String(err) },
        { url: input.url, eigenpalGit: input.eigenpalGit, stallSeconds: seconds }
      );
    }
  }
  process.removeListener('exit', removeTarget);
  if (code === 0 && !stalled) return;
  removeTarget();
  const failure = stalled
    ? { reason: 'stalled' as const, message: null }
    : classifyGitError(stderr);
  throw cloneError(failure, {
    url: input.url,
    eigenpalGit: input.eigenpalGit,
    stallSeconds: seconds,
  });
}

/** Every regular file under the kept entries of `target` (the folder's own files, before the checkout). */
function keptFiles(target: string, from: string): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  const walk = (path: string) => {
    if (path === from || files.size > 2000) return;
    const stat = lstatSync(path);
    if (stat.isDirectory()) for (const name of readdirSync(path)) walk(join(path, name));
    else if (stat.isFile()) files.set(relative(target, path), readFileSync(path));
  };
  for (const name of readdirSync(target)) if (name !== '.git') walk(join(target, name));
  return files;
}

/**
 * Move a `--no-checkout` clone at `from` (inside `target`) up into `target`
 * and check it out there. A kept file stays as it was: where the repository
 * tracks the same path, the user's version is put back (git shows it as a
 * change, and a warning names it); every kept file the repository does not
 * track goes into `.git/info/exclude`, so it stays out of `git status`.
 */
function checkoutInPlace(
  target: string,
  from: string,
  env: NodeJS.ProcessEnv,
  sparse?: string
): void {
  const mine = keptFiles(target, from);
  renameSync(join(from, '.git'), join(target, '.git'));
  rmSync(from, { recursive: true, force: true });
  const run = (args: string[]) => runGit(target, args, env);
  if (sparse) run(['sparse-checkout', 'set', '--cone', sparse]);
  run(['reset', '--hard', '--quiet']);
  const differ: string[] = [];
  for (const [path, content] of mine) {
    const now = join(target, path);
    let current: Buffer | undefined;
    try {
      current = readFileSync(now);
    } catch {
      current = undefined;
    }
    if (current && !current.equals(content)) {
      writeFileSync(now, content);
      differ.push(path);
    }
  }
  if (differ.length)
    warning(
      'kept_agent_files',
      `The repository has its own ${differ.join(', ')}; your version${differ.length === 1 ? ' is' : 's are'} kept (git diff shows the difference).`
    );
  const untracked = run(['ls-files', '--others', '--directory', '-z']).split('\0').filter(Boolean);
  if (untracked.length)
    appendFileSync(
      join(target, '.git', 'info', 'exclude'),
      `# Coding agent files that were here before eigenpal clone\n${untracked.map((p) => `/${p}`).join('\n')}\n`
    );
}

function runGit(cwd: string, args: string[], env: NodeJS.ProcessEnv): string {
  const r = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || `git ${args[0]} failed`).trim());
  return r.stdout;
}

/** Check out only `folder` (and the repository's root files) in the clone at `gitRoot`. */
function sparseCheckout(gitRoot: string, folder: string, env: NodeJS.ProcessEnv): void {
  runGit(gitRoot, ['sparse-checkout', 'set', '--cone', folder], env);
}
