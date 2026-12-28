/**
 * The local Git state `eigenpal release` needs: the branch, whether the
 * project folder has uncommitted work, and whether the branch is pushed.
 * No network: "pushed" compares HEAD with the branch's remote-tracking ref,
 * which `git push` updates.
 *
 * A git command that fails (a broken git config, a damaged repository, git
 * missing) stops with git's error: guessing "no branch" would release
 * something else than the branch checked out here.
 */
import { CliError } from '../../../kernel';
import { git, gitStatus } from '../../../lib/git';

export interface LocalGitState {
  /** The checked-out branch; null on a detached HEAD. */
  branch: string | null;
  head: string | null;
  /** Changed or untracked paths under the project folder. */
  uncommitted: string[];
  /** The remote-tracking ref the branch is compared with (`origin/x`); null when the branch is not on the remote. */
  upstream: string | null;
  /** Commits of HEAD the upstream lacks; null without an upstream. */
  unpushed: number | null;
  /** Commits of the upstream HEAD lacks (the server's branch moved on, or is another person's); null without one. */
  behind: number | null;
}

function gitFailed(args: string[], stderr: string): CliError {
  return new CliError(
    'git_failed',
    `git ${args.join(' ')} failed in the project folder: ${stderr || 'no error output'}`,
    {
      hint: 'Run that git command yourself to see what is wrong (git config, environment variables such as GIT_CONFIG_*, the repository), fix it, then run the command again. Nothing was released.',
    }
  );
}

/** Trimmed stdout; throws git's error when it fails. */
function read(root: string, args: string[]): string {
  const result = git(root, args);
  if (!result.ok) throw gitFailed(args, result.stderr);
  return result.stdout.trim();
}

/**
 * Trimmed stdout, or null when git quietly answers "no" (a `-q` lookup that
 * found nothing exits non-zero without output); throws on a real failure.
 */
function lookup(root: string, args: string[]): string | null {
  const result = git(root, args);
  if (result.ok) return result.stdout.trim() || null;
  if (result.stderr) throw gitFailed(args, result.stderr);
  return null;
}

/** The state of the clone holding `root`, or null when `root` is not in a Git work tree. */
export function localGitState(root: string): LocalGitState | null {
  const inside = git(root, ['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok) {
    if (/not a git repository/i.test(inside.stderr)) return null;
    throw gitFailed(['rev-parse', '--is-inside-work-tree'], inside.stderr);
  }
  if (inside.stdout.trim() !== 'true') return null;
  const branch = lookup(root, ['symbolic-ref', '-q', '--short', 'HEAD']);
  const head = lookup(root, ['rev-parse', '--verify', '-q', 'HEAD']);
  const status = gitStatus(root);
  if (!status.ok) throw gitFailed(['status'], status.stderr);
  const uncommitted = status.files.map((file) => file.path);
  let upstream: string | null = null;
  if (branch) {
    // The configured upstream, when its remote-tracking ref exists.
    const configured = read(root, [
      'for-each-ref',
      '--format=%(upstream:short)',
      `refs/heads/${branch}`,
    ]);
    if (configured && lookup(root, ['rev-parse', '--verify', '-q', configured]))
      upstream = configured;
    if (!upstream && lookup(root, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${branch}`]))
      upstream = `origin/${branch}`;
  }
  let unpushed: number | null = null;
  let behind: number | null = null;
  if (upstream && head) {
    unpushed = Number(read(root, ['rev-list', '--count', `${upstream}..HEAD`]));
    behind = Number(read(root, ['rev-list', '--count', `HEAD..${upstream}`]));
  }
  return { branch, head, uncommitted, upstream, unpushed, behind };
}
