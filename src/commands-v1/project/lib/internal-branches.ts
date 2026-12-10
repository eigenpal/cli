/**
 * EigenPal Git keeps stored builds (`eigenpal-builds/...`) and CLI drafts (`eigenpal-dev/...`) as
 * branches of the project repository. They are the server's, not the person's: a clone made by
 * the CLI does not fetch them, so `git branch -r` lists only real branches.
 */
import { INTERNAL_BRANCH_PREFIXES } from '@eigenpal/types';
import { git, gitText } from '../../../lib/git';

/** Negative refspecs (`^refs/...`) need git 2.29; an older git would refuse every fetch. */
function supportsNegativeRefspecs(cwd: string): boolean {
  const match = /git version (\d+)\.(\d+)/.exec(gitText(cwd, ['version']) ?? '');
  if (!match) return false;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  return major > 2 || (major === 2 && minor >= 29);
}

/**
 * Leave the internal branches out of the fetches of `remote` (when it points at `url`) and drop
 * the remote-tracking copies a first clone already made. Returns whether it changed anything.
 */
export function hideInternalBranches(gitRoot: string, url: string, remote = 'origin'): boolean {
  const remoteUrl = gitText(gitRoot, ['remote', 'get-url', remote])?.replace(/\/+$/, '');
  if (remoteUrl !== url || !supportsNegativeRefspecs(gitRoot)) return false;
  const key = `remote.${remote}.fetch`;
  const present = new Set(
    (git(gitRoot, ['config', '--local', '--get-all', key]).stdout ?? '')
      .split('\n')
      .map((line) => line.trim())
  );
  let changed = false;
  for (const prefix of INTERNAL_BRANCH_PREFIXES) {
    const refspec = `^refs/heads/${prefix}*`;
    if (!present.has(refspec)) {
      changed = git(gitRoot, ['config', '--local', '--add', key, refspec]).ok || changed;
    }
    const tracking = gitText(gitRoot, [
      'for-each-ref',
      '--format=%(refname)',
      `refs/remotes/${remote}/${prefix}`,
    ]);
    for (const ref of (tracking ?? '').split('\n').filter(Boolean))
      changed = git(gitRoot, ['update-ref', '-d', ref]).ok || changed;
  }
  return changed;
}
