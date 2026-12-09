import { defineCommand, LIST_FLAGS } from '../../kernel';
import { list, login, logout, use } from './lib/auth';

export const authLogin = defineCommand({
  path: 'auth login',
  sdk: { local: 'Saves a sign-in on this machine.' },
  lane: 'O',
  group: 'organization',
  summary:
    'Sign in with an API key and save it as a profile. Opens Studio to create a key, or reads one from stdin.',
  flags: [
    { name: 'with-token', type: 'boolean', summary: 'Read an API key from stdin (no browser)' },
  ],
  description:
    'The global --profile names the profile to save (default: named after the organization).',
  examples: [
    'eigenpal auth login',
    'eigenpal auth login --base-url https://dev.example.com',
    'eigenpal auth login --with-token --base-url https://dev.example.com < key.txt',
    'eigenpal auth login --with-token --profile finance-dev < key.txt',
  ],
  result: ['profile', 'server', 'user', 'organization', 'keyProject', 'active', 'changed', 'next'],
  exitCodes: {
    0: 'signed in',
    2: 'no terminal and no --with-token',
    4: 'the key was refused: create a new one in Studio',
  },
  confirm: 'reversible',
  seeAlso: ['eigenpal status', 'eigenpal auth list'],
  handler: login,
});

export const authLogout = defineCommand({
  path: 'auth logout',
  sdk: { local: 'Removes a saved sign-in on this machine.' },
  lane: 'O',
  group: 'organization',
  summary: 'Remove a saved sign-in (default: the active one).',
  args: [{ name: 'profile', summary: 'Profile name' }],
  examples: [
    'eigenpal auth logout',
    'eigenpal auth logout finance-dev',
    'eigenpal auth logout finance-dev --json',
  ],
  result: ['profile', 'removed', 'active', 'changed'],
  exitCodes: { 0: 'removed', 5: 'no such profile: eigenpal auth list' },
  confirm: 'reversible',
  seeAlso: ['eigenpal auth list'],
  handler: logout,
});

export const authList = defineCommand({
  path: 'auth list',
  sdk: { local: 'Lists the sign-ins saved on this machine.' },
  lane: 'O',
  group: 'organization',
  summary:
    'The sign-ins: EIGENPAL_API_KEY when it is set, and the saved ones, with the one in use marked.',
  flags: [...LIST_FLAGS],
  examples: ['eigenpal auth list', 'eigenpal auth list --json', 'eigenpal auth list --no-json'],
  result: ['items[]{profile,source,server,organization,keyProject,active}', 'nextCursor'],
  exitCodes: { 0: 'listed' },
  confirm: 'read',
  seeAlso: ['eigenpal auth use <profile>'],
  handler: list,
});

export const authUse = defineCommand({
  path: 'auth use',
  sdk: { local: 'Chooses the saved sign-in to use on this machine.' },
  lane: 'O',
  group: 'organization',
  summary: 'Make a saved sign-in the active one.',
  args: [{ name: 'profile', summary: 'Profile name', required: true }],
  examples: [
    'eigenpal auth use finance-dev',
    'eigenpal auth use finance-prod',
    'eigenpal auth use finance-dev --json',
  ],
  result: ['profile', 'server', 'organization', 'changed'],
  exitCodes: { 0: 'switched', 5: 'no such profile: eigenpal auth list' },
  confirm: 'reversible',
  seeAlso: ['eigenpal auth list', 'eigenpal status'],
  handler: use,
});

/**
 * The Git credential helper `clone`, `link` and `init` configure for EigenPal
 * Git remotes, like `gh auth git-credential`: git runs it with `get` and the
 * request on stdin, and it prints the credential.
 */
export const authGitCredential = defineCommand({
  path: 'auth git-credential',
  sdk: { local: 'Answers Git credential requests from the saved sign-in.' },
  lane: 'K',
  group: 'organization',
  summary: 'Git credential helper for EigenPal Git remotes (git runs it for you).',
  description:
    '`eigenpal clone`, `eigenpal link` and `eigenpal init` set it as the credential helper of the EigenPal Git remote in the repository, so plain `git pull` and `git push` sign in with your EigenPal API key. Git calls it with `get` and the request (protocol, host, path) on stdin; it answers `username` and `password` only for that remote, from the profile the clone is pinned to, or `EIGENPAL_API_KEY`. `store` and `erase` do nothing: the key stays in your EigenPal profile. Set `EIGENPAL_CLI_HELPER_COMMAND` to make clone and link write another command.',
  args: [{ name: 'operation', summary: 'get, store or erase (only get answers)' }],
  examples: [
    'git config --get-all credential.https://git.eigenpal.com/projects/prj_1.git.helper',
    'git config credential.https://git.eigenpal.com/projects/prj_1.git.helper "!eigenpal auth git-credential"',
    'printf "protocol=https\\nhost=git.eigenpal.com\\npath=projects/prj_1.git\\n\\n" | eigenpal auth git-credential get',
  ],
  result: ['the credential in the git credential format (username, password), or nothing'],
  exitCodes: {
    0: 'answered; empty when it has no credential for that remote (git then asks the next helper)',
  },
  confirm: 'read',
  content: true,
  seeAlso: ['eigenpal clone', 'eigenpal link', 'eigenpal auth login'],
  handler: async (ctx) => {
    const { runSourceGitCredentialHelper } = await import('../../lib/source-git');
    runSourceGitCredentialHelper(ctx.args.operation as string | undefined);
  },
});

export const authCommands = [authLogin, authLogout, authList, authUse, authGitCredential];
