import { eigenpalGitProjectId } from '@eigenpal/types';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { delimiter, join, sep } from 'node:path';
import { z } from 'zod';
import { getProcessEnv } from '../env';
import { CliError } from '../kernel/errors';
import { warning } from '../kernel/output';
import { ApiClient } from './client';
import { requireApiKey, resolveApiKey, resolveSource, type CliConfig } from './config';
import { readActiveCredentials } from './credentials';
import { describeUrl, isLoopbackHost } from './format-error';
import { gitInteractive, gitText, gitTopLevel, git as runGit, withGitConfig } from './git';
import { readProjectConnection } from './project';

export type SourceRepository = { gitRepositoryPath: string; remoteUrl: string };
type GitAuthorEnv = Pick<
  NodeJS.ProcessEnv,
  'GIT_AUTHOR_NAME' | 'GIT_AUTHOR_EMAIL' | 'GIT_COMMITTER_NAME' | 'GIT_COMMITTER_EMAIL'
>;
type GitAuthorIdentity = { name: string; email: string };

const SourceRepositorySchema = z.object({
  gitRepositoryPath: z.string(),
  remoteUrl: z.string().url(),
});

const AuthCheckSchema = z.object({
  ok: z.literal(true),
  email: z.string().email().nullable().optional(),
  name: z.string().nullable().optional(),
  keyId: z.string(),
});

const gitOutput = (args: string[], cwd?: string): string | null => gitText(cwd, args);
const gitSucceeds = (args: string[], cwd?: string): boolean => runGit(cwd, args).ok;

function runGitStrict(args: string[], cwd?: string): void {
  const status = gitInteractive(cwd, args);
  if (status !== 0) throw new Error(`git ${args.join(' ')} failed with exit code ${status}`);
}

function normalizeGitRemoteUrl(remoteUrl: string): string {
  return remoteUrl.replace(/\/+$/, '');
}

export function sourceRepositoryFromRemoteUrl(remoteUrl?: string): SourceRepository | null {
  if (!remoteUrl) return null;
  const parsed = SourceRepositorySchema.safeParse({ gitRepositoryPath: '', remoteUrl });
  if (!parsed.success) return null;
  const projectId = eigenpalGitProjectId(parsed.data.remoteUrl);
  if (!projectId || !parsed.data.remoteUrl.endsWith('.git')) return null;
  return {
    gitRepositoryPath: projectId,
    remoteUrl: parsed.data.remoteUrl,
  };
}

/**
 * Refuse a Git address on the server's own machine (`127.0.0.1:4010`) that a server elsewhere handed out:
 * nothing on this computer answers there. Older single-node installs did that; pushing to it only fails
 * with a connection error.
 */
export function assertReachableGitRemote(remoteUrl: string, serverBaseUrl: string): void {
  let remoteHost: string;
  let serverHost: string;
  try {
    remoteHost = new URL(remoteUrl).hostname;
    serverHost = new URL(serverBaseUrl).hostname;
  } catch {
    return;
  }
  if (!isLoopbackHost(remoteHost) || isLoopbackHost(serverHost)) return;
  throw new CliError(
    'server_error',
    `The server at ${serverHost} gave its internal Git address ${describeUrl(remoteUrl)}, which only works on the server itself, so drafts and clones cannot reach it.`,
    {
      hint: "Ask the server's operator to set SERVER_BASE_URL to the public URL people open (or AGENT_GIT_PUBLIC_URL to a public Git address), on an EigenPal version that serves Git through that URL.",
    }
  );
}

function isEigenpalGitRemote(remoteUrl?: string | null): remoteUrl is string {
  return Boolean(sourceRepositoryFromRemoteUrl(remoteUrl ?? undefined));
}

/** Whether `remoteUrl` is a project repository beside `serverRemoteUrl`, the one the server named, on EigenPal Git. */
export function isOnSameEigenpalGit(
  remoteUrl: string | null | undefined,
  serverRemoteUrl: string
): remoteUrl is string {
  if (
    !remoteUrl ||
    ![remoteUrl, serverRemoteUrl].every((url) => isEigenpalGitRemote(normalizeGitRemoteUrl(url)))
  )
    return false;
  const [a, b] = [remoteUrl, serverRemoteUrl].map(
    (url) => new URL('./', normalizeGitRemoteUrl(url))
  );
  return a.origin === b.origin && a.pathname === b.pathname;
}

export function gitBootstrapAuthEnv(
  config: CliConfig,
  extra: NodeJS.ProcessEnv = {},
  remoteUrl?: string | null
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...getProcessEnv(),
    ...extra,
  };
  if (!remoteUrl || !isEigenpalGitRemote(remoteUrl)) return env;

  const basicToken = Buffer.from(`eigenpal:${requireApiKey(config)}`).toString('base64');
  return withGitConfig(
    env,
    `http.${normalizeGitRemoteUrl(remoteUrl)}.extraHeader`,
    `Authorization: Basic ${basicToken}`
  );
}

export async function resolveGitAuthorIdentity(config: CliConfig): Promise<GitAuthorIdentity> {
  const env = getProcessEnv();
  if (env.GIT_AUTHOR_NAME && env.GIT_AUTHOR_EMAIL) {
    return {
      name: env.GIT_AUTHOR_NAME,
      email: env.GIT_AUTHOR_EMAIL,
    };
  }

  const auth = AuthCheckSchema.parse(await new ApiClient(config).get('/v1/auth/check'));
  const email = auth.email ?? `${auth.keyId}@api-keys.eigenpal.local`;
  const name = auth.name?.trim() || auth.email || `EigenPal API Key ${auth.keyId}`;
  return { name, email };
}

export function gitAuthorEnv(identity: GitAuthorIdentity): GitAuthorEnv {
  return {
    GIT_AUTHOR_NAME: identity.name,
    GIT_AUTHOR_EMAIL: identity.email,
    GIT_COMMITTER_NAME: identity.name,
    GIT_COMMITTER_EMAIL: identity.email,
  };
}

export async function resolveGitAuthorEnv(config: CliConfig): Promise<GitAuthorEnv> {
  const env = getProcessEnv();
  if (
    env.GIT_AUTHOR_NAME &&
    env.GIT_AUTHOR_EMAIL &&
    env.GIT_COMMITTER_NAME &&
    env.GIT_COMMITTER_EMAIL
  ) {
    return {
      GIT_AUTHOR_NAME: env.GIT_AUTHOR_NAME,
      GIT_AUTHOR_EMAIL: env.GIT_AUTHOR_EMAIL,
      GIT_COMMITTER_NAME: env.GIT_COMMITTER_NAME,
      GIT_COMMITTER_EMAIL: env.GIT_COMMITTER_EMAIL,
    };
  }
  return gitAuthorEnv(await resolveGitAuthorIdentity(config));
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function stableHelperRuntime(runtime: string): string {
  const cellar = runtime.match(/^(.*)\/Cellar\/[^/]+\/[^/]+\/bin\/([^/]+)$/);
  if (!cellar) return runtime;
  const stable = `${cellar[1]}/bin/${cellar[2]}`;
  try {
    // Persist Homebrew's unversioned entry point only when it is this same runtime.
    if (realpathSync(stable) === realpathSync(runtime)) return stable;
  } catch {
    // Unlinked kegs and missing symlinks keep the working executable path.
  }
  return runtime;
}

/** Whether an `eigenpal` executable is on `PATH` (as a shell running git finds it). */
function eigenpalOnPath(path: string | undefined): boolean {
  const names = process.platform === 'win32' ? ['eigenpal.cmd', 'eigenpal.exe'] : ['eigenpal'];
  return (path ?? '')
    .split(delimiter)
    .filter(Boolean)
    .some((dir) => names.some((name) => existsSync(join(dir, name))));
}

/** The CLI command git runs as its credential helper (`eigenpal auth git-credential`). */
const HELPER = 'auth git-credential';

/**
 * The command git runs to get credentials for an EigenPal Git remote
 * (`EIGENPAL_CLI_HELPER_COMMAND` replaces it whole):
 * - `eigenpal` itself when it is on PATH (a global install);
 * - otherwise the running CLI by absolute path when it is a project's own
 *   install (`node_modules/@eigenpal/cli`), so `git push` works without a
 *   global `eigenpal`;
 * - otherwise (npx's temporary cache) `npx --no-install @eigenpal/cli`, which finds
 *   the project's install when git runs in the repository.
 */
export function credentialHelperCommand(
  input: { argv?: string[]; path?: string; execPath?: string; override?: string } = {}
): string {
  const override = input.override ?? getProcessEnv().EIGENPAL_CLI_HELPER_COMMAND;
  if (override) return `!${override}`;

  const argv = input.argv ?? process.argv;
  const script = argv[1];
  if (script?.endsWith('/packages/cli/src/cli.ts')) {
    return `!${shellQuote(stableHelperRuntime(argv[0] ?? 'bun'))} ${shellQuote(script)} ${HELPER}`;
  }
  if (eigenpalOnPath(input.path ?? getProcessEnv().PATH)) return `!eigenpal ${HELPER}`;
  const installed = script ? script.split(sep).join('/') : '';
  if (
    /\/node_modules\/@eigenpal\/cli\/dist\/cli\.js$/.test(installed) &&
    !installed.includes('/_npx/')
  ) {
    return `!${shellQuote(input.execPath ?? process.execPath)} ${shellQuote(script!)} ${HELPER}`;
  }
  return `!npx --no-install @eigenpal/cli ${HELPER}`;
}

function currentProfileName(): string | undefined {
  const source = resolveSource();
  return source.apiKey === 'profile' ? source.profile : undefined;
}

async function configureAuthorIdentity(gitRoot: string, config: CliConfig): Promise<void> {
  const author = await resolveGitAuthorIdentity(config);
  if (!gitOutput(['config', '--local', '--get', 'user.name'], gitRoot)) {
    runGitStrict(['config', '--local', 'user.name', author.name], gitRoot);
  }
  if (!gitOutput(['config', '--local', '--get', 'user.email'], gitRoot)) {
    runGitStrict(['config', '--local', 'user.email', author.email], gitRoot);
  }
}

/** Whether the repository's package.json lists `@eigenpal/cli` (so `npm install` provides it). */
function dependsOnCli(gitRoot: string): boolean {
  try {
    const pkg = JSON.parse(readFileSync(join(gitRoot, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    return Boolean(pkg.dependencies?.['@eigenpal/cli'] ?? pkg.devDependencies?.['@eigenpal/cli']);
  } catch {
    return false;
  }
}

export async function configureSourceGitRepo(input: {
  gitRoot: string;
  config: CliConfig;
  remoteUrl?: string | null;
}): Promise<boolean> {
  const remoteUrl =
    input.remoteUrl ?? gitOutput(['remote', 'get-url', 'origin'], input.gitRoot) ?? null;
  if (!isEigenpalGitRemote(remoteUrl)) return false;

  const helperKey = `credential.${normalizeGitRemoteUrl(remoteUrl)}.helper`;

  // Reset inherited helpers for this URL so osxkeychain/GCM do not persist API keys.
  gitSucceeds(['config', '--local', '--unset-all', helperKey], input.gitRoot);
  runGitStrict(['config', '--local', helperKey, ''], input.gitRoot);
  const helper = credentialHelperCommand();
  runGitStrict(['config', '--local', '--add', helperKey, helper], input.gitRoot);
  // A project that depends on the CLI gets it with `npm install`, which its
  // next steps already say; warn only when nothing in the repository provides it.
  if (helper.startsWith('!npx ') && !dependsOnCli(input.gitRoot))
    warning(
      'git_sign_in_needs_install',
      'git pull and git push sign in through `npx eigenpal`: run `npm install` in the project first, or install the CLI globally (npm install -g @eigenpal/cli).'
    );
  runGitStrict(['config', '--local', 'credential.useHttpPath', 'true'], input.gitRoot);
  runGitStrict(
    ['config', '--local', 'eigenpal.gitRemoteUrl', normalizeGitRemoteUrl(remoteUrl)],
    input.gitRoot
  );

  const profile = currentProfileName();
  if (profile) runGitStrict(['config', '--local', 'eigenpal.profile', profile], input.gitRoot);
  await configureAuthorIdentity(input.gitRoot, input.config).catch(() => {});
  return true;
}

function parseCredentialHelperInput(input: string): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const line of input.split(/\r?\n/)) {
    if (!line) continue;
    const separator = line.indexOf('=');
    if (separator <= 0) continue;
    fields[line.slice(0, separator)] = line.slice(separator + 1);
  }
  return fields;
}

function normalizeCredentialPath(pathValue?: string): string {
  return (pathValue ?? '').replace(/^\/+/, '').replace(/\/+$/, '');
}

function credentialRequestMatchesRemote(
  fields: Record<string, string>,
  remoteUrl: string
): boolean {
  const parsed = new URL(remoteUrl);
  if (!fields.protocol || fields.protocol !== parsed.protocol.replace(/:$/, '')) return false;
  if (!fields.host || fields.host !== parsed.host) return false;
  return normalizeCredentialPath(fields.path) === normalizeCredentialPath(parsed.pathname);
}

/** The repository the server named for the project linked here; undefined without a readable link. */
function linkedRemoteUrl(): string | undefined {
  try {
    return readProjectConnection(process.cwd())?.connection.remoteUrl;
  } catch {
    return undefined;
  }
}

export function runSourceGitCredentialHelper(operation: string | undefined): void {
  if (operation && operation !== 'get') return;

  const gitRoot = gitTopLevel(process.cwd());
  if (!gitRoot) return;

  const remoteUrl =
    gitOutput(['config', '--get', 'eigenpal.gitRemoteUrl'], gitRoot) ??
    gitOutput(['remote', 'get-url', 'origin'], gitRoot);
  if (!remoteUrl || !isEigenpalGitRemote(remoteUrl)) return;

  // The address alone proves nothing: a linked folder says which EigenPal Git is its server's.
  const linked = linkedRemoteUrl();
  if (linked && !isOnSameEigenpalGit(remoteUrl, linked)) return;

  const fields = parseCredentialHelperInput(readFileSync(0, 'utf8'));
  if (!credentialRequestMatchesRemote(fields, normalizeGitRemoteUrl(remoteUrl))) return;

  // A clone pinned to a profile belongs to that profile's server; never send
  // it EIGENPAL_API_KEY, which may be issued for another one.
  const pinnedProfile = gitOutput(['config', '--get', 'eigenpal.profile'], gitRoot);
  const apiKey = pinnedProfile ? readActiveCredentials(pinnedProfile)?.apiKey : resolveApiKey();
  if (!apiKey) return;

  process.stdout.write(`username=eigenpal\npassword=${apiKey}\n\n`);
}
