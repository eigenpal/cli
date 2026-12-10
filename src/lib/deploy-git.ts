import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { getProcessEnv } from '../env';
import { git, gitHead, gitMust, NO_HOOKS } from './git';

function run(root: string, args: string[], env?: NodeJS.ProcessEnv) {
  const result = git(root, args, { env });
  return { ...result, stdout: result.stdout.trim() };
}

const must = (root: string, args: string[], env?: NodeJS.ProcessEnv) =>
  gitMust(root, args, { env });

type DirtyFile = { path: string; untracked: boolean };

/** Uncommitted paths (modified, staged, deleted or untracked), build output excluded. */
function uncommittedFiles(root: string, exclude: string[] = ['.eigenpal']): DirtyFile[] {
  const result = git(root, [
    'status',
    '--porcelain=v1',
    '-z',
    '--untracked-files=all',
    '--',
    '.',
    ...exclude.map((p) => `:!${p}`),
  ]);
  if (!result.ok) throw new Error(result.stderr || 'git status failed');
  // "XY path\0", and for renames and copies "XY new\0old\0".
  const fields = (result.stdout ?? '').split('\0');
  const files: DirtyFile[] = [];
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i]!;
    if (entry.length < 4) continue;
    const status = entry.slice(0, 2);
    files.push({ path: entry.slice(3), untracked: status === '??' });
    if (status[0] === 'R' || status[0] === 'C') i++;
  }
  return files;
}

/**
 * Names that are almost always credentials. `--allow-dirty` refuses to upload
 * an uncommitted file that matches, because the snapshot is pushed to the
 * organization repository and kept there.
 */
const SECRET_NAMES = [
  /^\.env(\..+)?$/,
  /\.pem$/,
  /\.key$/,
  /\.p12$/,
  /\.pfx$/,
  /^id_(rsa|dsa|ecdsa|ed25519)/,
  /^credentials/,
  /service[-_]?account.*\.json$/,
  /^\.npmrc$/,
  /\.tfvars(\.json)?$/,
];
/** Committed templates of an env file hold no values. */
const SECRET_TEMPLATES = /^\.env\.(example|sample|template)$/;

function looksLikeSecret(path: string): boolean {
  const name = basename(path).toLowerCase();
  if (SECRET_TEMPLATES.test(name)) return false;
  return SECRET_NAMES.some((pattern) => pattern.test(name));
}

export type SnapshotOptions = {
  /** Snapshot untracked files too (`--include-untracked`); otherwise only tracked changes. */
  includeUntracked: boolean;
  exclude?: string[];
};

/**
 * The tree a snapshot of the working tree on top of HEAD has (ignored files
 * and `exclude`, by default `.eigenpal`, left out; untracked files only with
 * `includeUntracked`). Written through a scratch index: HEAD, the index and
 * every branch stay as they are.
 */
export function workingTreeSnapshotTree(root: string, opts: SnapshotOptions): string {
  const scratch = mkdtempSync(join(tmpdir(), 'eigenpal-snapshot-'));
  try {
    const env = { ...getProcessEnv(), GIT_INDEX_FILE: join(scratch, 'i') };
    const head = gitHead(root);
    must(root, head ? ['read-tree', head] : ['read-tree', '--empty'], env);
    // Git refuses an exclude pathspec that names an ignored path ("The following paths are ignored"), and the
    // eigenpal init template ignores .eigenpal/: a path .gitignore already keeps out needs no exclude.
    const exclude = (opts.exclude ?? ['.eigenpal'])
      .filter((path) => !run(root, ['check-ignore', '-q', '--', path]).ok)
      .map((path) => `:!${path}`);
    must(root, ['add', opts.includeUntracked ? '-A' : '-u', '--', '.', ...exclude], env);
    return must(root, ['write-tree'], env);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Uncommitted files a snapshot with `opts` would upload that look like credentials. */
export function secretsInSnapshot(root: string, opts: SnapshotOptions): string[] {
  return uncommittedFiles(root, opts.exclude)
    .filter((file) => (opts.includeUntracked || !file.untracked) && looksLikeSecret(file.path))
    .map((file) => file.path);
}

/**
 * A commit of `tree` whose parent is HEAD (none before the first commit). It is dated at HEAD's commit
 * time (the epoch before the first commit), not now: the same tree on the same HEAD by the same author
 * is the same commit, so the server reuses the build of an unchanged draft instead of building it again.
 */
export function commitOnHead(
  root: string,
  tree: string,
  author: { name: string; email: string },
  message: string[]
): string {
  const head = gitHead(root);
  const seconds = head ? must(root, ['show', '-s', '--format=%ct', head]).trim() : '0';
  const date = `@${seconds} +0000`;
  return must(
    root,
    ['commit-tree', tree, ...(head ? ['-p', head] : []), ...message.flatMap((m) => ['-m', m])],
    {
      ...getProcessEnv(),
      GIT_AUTHOR_NAME: author.name,
      GIT_AUTHOR_EMAIL: author.email,
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_NAME: author.name,
      GIT_COMMITTER_EMAIL: author.email,
      GIT_COMMITTER_DATE: date,
    }
  );
}

type PushResult = { ok: true } | { ok: false; rejected: boolean; message: string };

/**
 * Push refspecs in one atomic push, hooks disabled (`--no-verify` and no hooks
 * path), each guarded by a lease on the value seen when the plan was made.
 * `rejected` is a remote that moved or refused a non-fast-forward.
 */
export function pushRefs(
  root: string,
  remoteUrl: string,
  env: NodeJS.ProcessEnv,
  /** `expect` undefined: overwrite whatever the ref holds (a ref only this process writes). */
  updates: Array<{ source: string; ref: string; expect?: string }>
): PushResult {
  const result = run(
    root,
    [
      ...NO_HOOKS,
      'push',
      '--quiet',
      '--atomic',
      '--no-verify',
      ...updates.flatMap((update) =>
        update.expect === undefined ? [] : [`--force-with-lease=${update.ref}:${update.expect}`]
      ),
      remoteUrl,
      ...updates.map(
        (update) => `${update.expect === undefined ? '+' : ''}${update.source}:${update.ref}`
      ),
    ],
    env
  );
  if (result.ok) return { ok: true };
  const message = result.stderr || 'git push failed';
  return {
    ok: false,
    // Only a remote that moved is a race; hooks, protected refs or a shallow
    // clone are reported with their own cause.
    rejected: /stale info|non-fast-forward|fetch first/i.test(message),
    message,
  };
}
