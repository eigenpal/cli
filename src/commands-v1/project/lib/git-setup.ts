/**
 * Git setup shared by `init`, `clone` and `link`: the credential helper
 * (`eigenpal auth git-credential`, CLI_SPEC 2.3) for EigenPal Git remotes, and
 * Git LFS for the clone (CLI_SPEC 11.2).
 */
import { getProcessEnv } from '../../../env';
import { CliError, warning } from '../../../kernel';
import type { CliConfig } from '../../../lib/config';
import { git, gitText, withoutGitAuth } from '../../../lib/git';
import {
  credentialHelperCommand,
  resolveGitAuthorIdentity,
  sourceRepositoryFromRemoteUrl,
} from '../../../lib/source-git';
import { hideInternalBranches } from './internal-branches';

/** Whether a remote is a project repository on EigenPal Git (`.../projects/prj_<id>.git`). */
export function isEigenpalGitRemote(remoteUrl: string | null | undefined): remoteUrl is string {
  return sourceRepositoryFromRemoteUrl(remoteUrl?.replace(/\/+$/, '')) !== null;
}

/**
 * Make plain `git pull` and `git push` sign in through the CLI: only for an
 * EigenPal Git remote; GitHub and GitLab keep the user's own credentials.
 * Returns whether the helper was written.
 */
export async function configureGitSignIn(input: {
  gitRoot: string;
  remoteUrl: string | null;
  profile: string | null;
  config: CliConfig;
}): Promise<boolean> {
  const { gitRoot, remoteUrl } = input;
  if (!isEigenpalGitRemote(remoteUrl)) return false;
  const url = remoteUrl.replace(/\/+$/, '');
  const helperKey = `credential.${url}.helper`;
  const must = (args: string[]) => {
    const result = git(gitRoot, ['config', '--local', ...args]);
    if (!result.ok) throw new Error(`git config ${args.join(' ')} failed: ${result.stderr}`);
  };
  // Inherited helpers (osxkeychain, GCM) must not store the API key: reset them for this URL.
  git(gitRoot, ['config', '--local', '--unset-all', helperKey]);
  must([helperKey, '']);
  must(['--add', helperKey, credentialHelperCommand()]);
  must(['credential.useHttpPath', 'true']);
  must(['eigenpal.gitRemoteUrl', url]);
  // Stored builds and CLI drafts are branches of the server's: not fetched, not listed.
  hideInternalBranches(gitRoot, url);
  if (input.profile) must(['eigenpal.profile', input.profile]);
  else git(gitRoot, ['config', '--local', '--unset', 'eigenpal.profile']);
  try {
    const author = await resolveGitAuthorIdentity(input.config);
    if (!gitText(gitRoot, ['config', '--local', '--get', 'user.name']))
      must(['user.name', author.name]);
    if (!gitText(gitRoot, ['config', '--local', '--get', 'user.email']))
      must(['user.email', author.email]);
  } catch {
    // Commits fall back to the user's global identity.
  }
  return true;
}

/**
 * Whether the project at `root` stores dataset example files with Git LFS: its `.gitattributes` gives them
 * the LFS filter (a commented-out line does not count).
 */
export function projectUsesGitLfs(root: string): boolean {
  const out = gitText(root, ['check-attr', 'filter', '--', 'a/dataset/example/input/file.pdf']);
  return /: filter: lfs$/m.test(out ?? '');
}

/** Whether `git lfs` works on this machine. */
export function gitLfsInstalled(): boolean {
  return git(undefined, ['lfs', 'version']).ok;
}

/** The command that installs Git LFS here. */
export function gitLfsInstallCommand(platform = process.platform): string {
  if (platform === 'darwin') return 'brew install git-lfs';
  if (platform === 'win32') return 'winget install GitHub.GitLFS';
  return 'sudo apt install git-lfs';
}

/** `git_lfs_missing` with the install command for this platform. Nothing was done. */
export function gitLfsMissing(what: string, platform = process.platform): CliError {
  const install = gitLfsInstallCommand(platform);
  const other = platform === 'linux' ? ' (`sudo dnf install git-lfs` on Fedora)' : '';
  return new CliError('git_lfs_missing', `Git LFS is not installed, so ${what}.`, {
    hint: `Install it with \`${install}\`${other}, run \`git lfs install\`, then run the command again. Dataset files are stored with Git LFS.`,
    next: [install, 'git lfs install'],
  });
}

/**
 * Enable LFS for one clone (its hooks and filters in `.git/config`) and fetch
 * the files of the checked-out commit. `env` carries the sign-in for the
 * first fetch.
 */
export function enableGitLfs(
  gitRoot: string,
  env: NodeJS.ProcessEnv = getProcessEnv(),
  /** In a sparse clone: fetch only this folder's files (older git-lfs ignores the sparse checkout). */
  only?: string
): void {
  // Installing writes the clone's LFS hooks and needs no sign-in: run it without the credentials,
  // so git keeps the hooks path (a call carrying credentials runs with hooks disabled).
  const install = git(gitRoot, ['lfs', 'install', '--local'], { env: withoutGitAuth(env) });
  if (!install.ok) {
    if (!gitLfsInstalled()) throw gitLfsMissing('LFS was not turned on for this clone');
    throw new CliError(
      'git_failed',
      `Git LFS is installed, but \`git lfs install --local\` failed in ${gitRoot}: ${install.stderr || 'no output'}`,
      {
        hint: `Run \`git lfs install --local\` and then \`git lfs pull\` in ${gitRoot} to see what is wrong (often a hook of your own in .git/hooks), fix it, then run them again. The clone is there; only its dataset files are still LFS pointers.`,
        next: ['git lfs install --local', 'git lfs pull'],
      }
    );
  }
  // Without an origin there is nothing to fetch yet.
  if (!gitText(gitRoot, ['remote', 'get-url', 'origin'])) return;
  const pull = git(gitRoot, ['lfs', 'pull', ...(only ? ['--include', `${only}/**`] : [])], {
    env,
  });
  if (!pull.ok)
    warning(
      'lfs_pull_failed',
      `Git LFS is on, but fetching the dataset files failed (${pull.stderr || 'no output'}). Run \`git lfs pull${only ? ` --include '${only}/**'` : ''}\` to try again.`
    );
}
