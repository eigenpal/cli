/**
 * Whether the branch `eigenpal release` would land is the one checked out here. `localGitState`
 * compares HEAD with what this clone last fetched; the server's branch can have moved since.
 */
import { git, gitText } from '../../../lib/git';

export type ServerBranch =
  /** The same commit, or this one with the tracked branch merged in and nothing else. */
  | { state: 'same' }
  /** The server holds commits this clone does not have; `count` is null when Git cannot count them. */
  | { state: 'ahead' | 'diverged'; count: number | null }
  /** The server lacks commits of this clone, although they were pushed. */
  | { state: 'behind'; count: number | null }
  /** Another commit, which this clone could not fetch. */
  | { state: 'unknown' };

/** Compare HEAD (`head`) with the commit the server's branch is at. Fetches only when they differ. */
export function compareServerBranch(
  root: string,
  input: { branch: string; head: string; serverHead: string; tracked: string }
): ServerBranch {
  const { branch, head, tracked } = input;
  const serverHead = input.serverHead.toLowerCase();
  if (serverHead === head) return { state: 'same' };
  const trackedRef = `refs/remotes/origin/${tracked}`;
  // A shallow clone (CI) cannot tell which commit holds which, so it gets its history first.
  const deepen =
    gitText(root, ['rev-parse', '--is-shallow-repository']) === 'true' ? ['--unshallow'] : [];
  // One at a time: a branch the server deleted must not keep the other from being fetched.
  git(root, ['fetch', '-q', 'origin', `+refs/heads/${tracked}:${trackedRef}`, ...deepen]);
  git(root, ['fetch', '-q', 'origin', `refs/heads/${branch}`]);
  if (!gitText(root, ['rev-parse', '--verify', '-q', `${serverHead}^{commit}`]))
    return { state: 'unknown' };
  const holds = (commit: string, ancestor: string) =>
    git(root, ['merge-base', '--is-ancestor', ancestor, commit]).ok;
  const count = (from: string, to: string) => {
    const counted = Number(gitText(root, ['rev-list', '--count', `${from}..${to}`]) || NaN);
    return Number.isFinite(counted) ? counted : null;
  };
  if (holds(head, serverHead)) return { state: 'behind', count: count(serverHead, head) };
  if (!holds(serverHead, head)) return { state: 'diverged', count: count(head, serverHead) };
  if (onlyMergesTracked(root, head, serverHead, trackedRef)) return { state: 'same' };
  return { state: 'ahead', count: count(head, serverHead) };
}

/**
 * Whether `serverHead` is `head` with the tracked branch merged in, one or more times, and nothing
 * else: what a release does itself to a branch that fell behind, and "Update branch" on the Git host.
 * The command that follows such a release must not be refused. Each merge has to hold exactly what
 * Git makes of its two sides, so a change hidden in a merge commit counts as somebody's commit. False
 * when this Git cannot tell (older than 2.38).
 */
function onlyMergesTracked(
  root: string,
  head: string,
  serverHead: string,
  trackedRef: string
): boolean {
  let commit = serverHead;
  while (commit !== head) {
    const [first, second, ...more] = (
      gitText(root, ['rev-list', '--no-walk', '--parents', commit]) ?? ''
    )
      .split(' ')
      .slice(1);
    if (!first || !second || more.length) return false;
    if (!git(root, ['merge-base', '--is-ancestor', second, trackedRef]).ok) return false;
    const merged = git(root, ['merge-tree', '--write-tree', '--no-messages', first, second]);
    const tree = gitText(root, ['rev-parse', '--verify', '-q', `${commit}^{tree}`]);
    if (!merged.ok || !tree || merged.stdout.trim() !== tree) return false;
    commit = first;
  }
  return true;
}
