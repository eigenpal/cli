/**
 * Git setup shared by `init`, `clone` and `link`: the credential helper
 * (`eigenpal auth git-credential`, CLI_SPEC 2.3) for EigenPal Git remotes, and
 * Git LFS for the clone (CLI_SPEC 11.2).
 */
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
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
import { onlyCheckBlock, withCheckBlock } from './setup';

/** Whether a remote is a project repository on EigenPal Git (`.../projects/prj_<id>.git`). */
export function isEigenpalGitRemote(remoteUrl: string | null | undefined): remoteUrl is string {
  return sourceRepositoryFromRemoteUrl(remoteUrl?.replace(/\/+$/, '')) !== null;
}

/**
 * Take back the sign-in {@link configureGitSignIn} of an earlier CLI wrote for `remoteUrl`, an address that
 * only looks like EigenPal Git: Git would go on sending the API key there.
 */
export function removeGitSignIn(gitRoot: string, remoteUrl: string): void {
  const url = remoteUrl.replace(/\/+$/, '');
  for (const key of [`credential.${url}.helper`, 'eigenpal.gitRemoteUrl', 'eigenpal.profile'])
    git(gitRoot, ['config', '--local', '--unset-all', key]);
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

/** Whether Git itself is on this machine. */
export function gitInstalled(): boolean {
  return git(undefined, ['--version']).ok;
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
  // `git lfs` fails without Git too: name the program that is missing.
  if (!gitInstalled())
    return new CliError('git_lfs_missing', `Git is not installed, so ${what}.`, {
      hint: `Install Git (https://git-scm.com/downloads) and Git LFS (\`${install}\`), run \`git lfs install\`, then run the command again.`,
      next: [],
    });
  const other = platform === 'linux' ? ' (`sudo dnf install git-lfs` on Fedora)' : '';
  return new CliError('git_lfs_missing', `Git LFS is not installed, so ${what}.`, {
    hint: `Install it with \`${install}\`${other}, run \`git lfs install\`, then run the command again. Dataset files are stored with Git LFS.`,
    next: [install, 'git lfs install'],
  });
}

/**
 * Git LFS refuses a pre-push hook that is not word for word its own, so also the one `eigenpal setup`
 * wrote. Returns whether LFS is on after all: the hook runs it already, or our check was the only step
 * and now stands before the LFS step. A hook with another step is left as it is.
 */
export function lfsBesideCheck(gitRoot: string, refusal: string): boolean {
  // Another hook or a filter of the person's own is for them to settle.
  if (!refusal.includes('Hook already exists: pre-push')) return false;
  const hooks = gitText(gitRoot, ['rev-parse', '--git-path', 'hooks']);
  const path = join(resolve(gitRoot, hooks ?? '.git/hooks'), 'pre-push');
  if (!existsSync(path)) return false;
  const before = readFileSync(path, 'utf8');
  if (/^\s*git[ -]lfs pre-push\b/m.test(before)) return true;
  const check = onlyCheckBlock(before);
  if (!check) return false;
  // Set aside, not deleted, so a refusal of LFS puts it back. Never over a file that is there already.
  const aside = `${path}.eigenpal`;
  if (existsSync(aside)) return false;
  renameSync(path, aside);
  try {
    const install = git(gitRoot, ['lfs', 'install', '--local'], {
      env: withoutGitAuth(getProcessEnv()),
    });
    if (install.ok && existsSync(path)) {
      writeFileSync(path, withCheckBlock(readFileSync(path, 'utf8'), check));
      rmSync(aside);
    }
    return install.ok;
  } finally {
    if (existsSync(aside)) renameSync(aside, path);
  }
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
  if (!install.ok && !lfsBesideCheck(gitRoot, install.stderr)) {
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
