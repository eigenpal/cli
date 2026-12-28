/**
 * The second half of `eigenpal init <name>`: create the project's repository
 * on EigenPal Git, make it the folder's `origin` and push the scaffold.
 *
 * The scaffold is kept whatever happens here. Without a sign-in nothing is
 * tried; when a step fails the caller says how to finish and exits non-zero.
 * Running `eigenpal init` again in the folder picks up where it stopped: it
 * reuses the project an earlier run created while its repository is empty.
 */

import { suggestProjectSlug } from '@eigenpal/types/util';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { getProcessEnv } from '../../../env';
import { ApiClient, ApiError } from '../../../lib/client';
import type { CliConfig } from '../../../lib/config';
import { isConnectionFailure } from '../../../lib/format-error';
import { git as runGit } from '../../../lib/git';
import { isKeyProject, listProjectsForKey, otherProjectError } from '../../../lib/key-projects';
import { projectIdFromOrigin, writeProjectConnection } from '../../../lib/project';
import {
  assertReachableGitRemote,
  configureSourceGitRepo,
  gitBootstrapAuthEnv,
  resolveGitAuthorEnv,
} from '../../../lib/source-git';

const ProjectSchema = z.object({ id: z.string().min(1), slug: z.string().min(1) });
const ProjectListSchema = z.object({
  data: z.array(ProjectSchema.extend({ provider: z.string() })),
});
const RepositorySchema = z.object({
  gitRepositoryPath: z.string().min(1),
  remoteUrl: z.string().url(),
});

type Project = { id: string; slug: string };

export type ProjectRemoteResult =
  | {
      ok: true;
      project: Project;
      remoteUrl: string;
      /** True when this run created `project`; false when it filled one already there. */
      createdProject: boolean;
    }
  | {
      ok: false;
      /** Why the repository was not created or pushed, one sentence. */
      reason: string;
      /**
       * False when nothing was tried (signed out, an origin of its own): the
       * scaffold is all the user asked for. True when a step failed, which
       * makes `init` exit non-zero.
       */
      attempted: boolean;
      /** Set when the project exists but setting up its repository or the push did not go through. */
      project?: Project;
      /** True when this run created `project`; false when it found one already there. */
      createdProject?: boolean;
      /**
       * Where it stopped: `api` while finding or creating the project and reading its repository,
       * `git` in the Git steps after that (commit, origin, push).
       */
      stage?: 'api' | 'git';
      /** The release rules refused the push: the same push is refused again. */
      mayNotDeploy?: boolean;
      /** Signing in (again) is the fix: signed out, or the key was refused. */
      signIn?: boolean;
      /** The server refused the create (409) for a reason of its own, in `reason`. */
      conflict?: boolean;
      /** The server limited the request rate (429): the same command works in a moment. */
      rateLimited?: boolean;
      /** Seconds the server asked to wait (its `Retry-After`), with `rateLimited`. */
      retryAfterSeconds?: number;
      /** Why plain `git push` in the folder cannot sign in, when setting that up failed too. */
      gitSignInError?: string;
    };

/** A project slug from an init name: lowercase letters, digits and single hyphens. */
export function projectSlug(name: string): string {
  return suggestProjectSlug(name);
}

function git(root: string, args: string[], env?: NodeJS.ProcessEnv) {
  const result = runGit(root, args, { env });
  return { ok: result.ok, out: result.stdout.trim(), err: result.stderr };
}

/** The `origin` of the Git repository `root` is the top of, or null. */
export function originOf(root: string): string | null {
  if (!existsSync(join(root, '.git'))) return null;
  const result = git(root, ['remote', 'get-url', 'origin']);
  return result.ok && result.out ? result.out : null;
}

function apiMessage(error: unknown, baseUrl: string): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return 'The API key was refused.';
    if (error.status === 403)
      return 'Your role cannot create projects. Owners, admins and members can; ask one of them.';
    return error.message;
  }
  if (isConnectionFailure(error)) {
    const cause = connectionCause(error);
    return `Could not reach the server at ${baseUrl}${cause ? ` (${cause})` : ''}.`;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * The innermost cause of a failed `fetch`, e.g. `connect ECONNREFUSED 127.0.0.1:3000`,
 * or its code (`ECONNREFUSED`) when that error has no message.
 */
export function connectionCause(error: unknown): string {
  let cursor: unknown = error;
  while (cursor instanceof Error && cursor.cause instanceof Error) cursor = cursor.cause;
  if (!(cursor instanceof Error)) return String(cursor ?? '');
  const code = (cursor as { code?: unknown }).code;
  return cursor.message || (typeof code === 'string' ? code : '');
}

/**
 * The project to push to: a new EigenPal Git project, or one that is already
 * there (its slug answers 409, it is the folder's origin, or the key belongs to
 * it). Another kind of project of that name is refused.
 */
async function findOrCreateProject(
  client: ApiClient,
  slug: string,
  originProject: string | undefined
): Promise<{ project: Project; existing: boolean }> {
  // A project key cannot create projects: it fills its own, made in Studio or by an earlier run.
  const keyProject = await client.keyProject();
  if (keyProject && !isKeyProject(keyProject, originProject ?? slug))
    throw otherProjectError(keyProject, `create project ${slug}`);
  let refused: ApiError | null = null;
  if (!originProject && !keyProject) {
    try {
      const created = ProjectSchema.parse(
        // A replay of a create that went through answers 409, handled below: never two projects.
        await client.post('/v1/projects', { slug, provider: 'eigenpal' }, { replaySafe: true })
      );
      return { project: created, existing: false };
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 409)) throw error;
      refused = error;
    }
  }
  const { data } = ProjectListSchema.parse(await listProjectsForKey(client));
  const found = data.find((row) => (originProject ? row.id === originProject : row.slug === slug));
  if (!found) {
    // No such project: the 409 was not a replay of this create, so its reason is the answer.
    if (refused) throw refused;
    throw new Error(`The project of this folder's origin (${originProject}) was not found.`);
  }
  if (found.provider !== 'eigenpal')
    throw new Error(
      `A project named ${slug} already exists and is imported from ${found.provider}. Pick another name.`
    );
  return { project: { id: found.id, slug: found.slug }, existing: true };
}

/**
 * Why `init` cannot make a project for this key, from `/v1/auth/check`; null when it can, or when
 * the server does not say (an older one refuses the create or the push itself):
 * - `no_git`: this server hosts no projects on EigenPal Git (a single-tenant install connects GitHub
 *   or GitLab instead).
 * - `may_not_deploy`: the release rules refuse the key's first push, which would go live, so the
 *   project would stay empty.
 */
export async function initRefusal(
  config: CliConfig
): Promise<{ why: 'no_git'; reason: string } | { why: 'may_not_deploy' } | null> {
  if (!config.apiKey) return null;
  try {
    const check = (await new ApiClient(config).get('/v1/auth/check')) as {
      eigenpalGit?: { available?: boolean; message?: string | null };
      deployRights?: { trackedBranch?: boolean; restricted?: boolean };
    };
    if (check.eigenpalGit?.available === false)
      return {
        why: 'no_git',
        reason: check.eigenpalGit.message || 'EigenPal Git is not available on this server.',
      };
    // `restricted`: a rule takes it away. A role that may not create projects is told that instead.
    const rights = check.deployRights;
    return rights?.restricted && rights.trackedBranch === false ? { why: 'may_not_deploy' } : null;
  } catch {
    return null;
  }
}

const PROVIDER_LABEL: Record<string, string> = { github: 'GitHub', gitlab: 'GitLab' };

/**
 * Checked before `init` writes a file: a name init cannot make this folder's
 * project (another project for a project key, an imported project, or one
 * that already has commits) is refused up front. Null when init may go on;
 * a lookup that fails is left to the remote step after the scaffold.
 */
export async function projectNameProblem(config: CliConfig, name: string): Promise<string | null> {
  const slug = projectSlug(name);
  if (!config.apiKey || !slug) return null;
  try {
    const client = new ApiClient(config);
    const keyProject = await client.keyProject();
    if (keyProject && !isKeyProject(keyProject, slug))
      return otherProjectError(keyProject, `create project ${slug}`).message;
    const { data } = ProjectListSchema.parse(await listProjectsForKey(client));
    const found = data.find((row) => row.slug === slug);
    if (!found) return null;
    if (found.provider !== 'eigenpal')
      return `A project named ${slug} already exists and is imported from ${PROVIDER_LABEL[found.provider] ?? found.provider}. Pick another name.`;
    const { remoteUrl } = RepositorySchema.parse(
      await client.get('/v1/source/repository', { project: found.id })
    );
    const heads = git(process.cwd(), ['ls-remote', '--heads', remoteUrl], {
      ...gitBootstrapAuthEnv(config, {}, remoteUrl),
    });
    if (heads.ok && heads.out)
      return `A project named ${slug} already exists. Clone it with \`eigenpal clone ${slug}\`, or pick another name.`;
    return null;
  } catch {
    return null;
  }
}

export async function createProjectRemote(input: {
  root: string;
  name: string;
  config: CliConfig;
}): Promise<ProjectRemoteResult> {
  const { root, name, config } = input;
  const skipped = (reason: string, signIn = false): ProjectRemoteResult => ({
    ok: false,
    reason,
    attempted: false,
    signIn,
  });
  if (!config.apiKey) return skipped('You are not signed in.', true);
  const origin = originOf(root);
  // An origin that is a project repository is an earlier `init` of this
  // folder whose push did not go through; any other origin is the user's.
  const originProject = projectIdFromOrigin(origin);
  if (origin && !originProject)
    return skipped('This folder already has a Git origin. Run eigenpal link in it.');
  const slug = projectSlug(name);
  if (!slug)
    return { ok: false, attempted: true, reason: `"${name}" gives no usable project name.` };

  const client = new ApiClient(config);
  let project: Project | undefined;
  let existing = false;
  let remoteUrl: string;
  let gitRepositoryPath: string;
  try {
    ({ project, existing } = await findOrCreateProject(client, slug, originProject));
    const repository = RepositorySchema.parse(
      await client.get('/v1/source/repository', { project: project.id })
    );
    remoteUrl = repository.remoteUrl;
    gitRepositoryPath = repository.gitRepositoryPath;
    assertReachableGitRemote(remoteUrl, config.baseUrl);
  } catch (error) {
    return {
      ok: false,
      attempted: true,
      reason: apiMessage(error, config.baseUrl),
      signIn: error instanceof ApiError && error.status === 401,
      conflict: error instanceof ApiError && error.status === 409,
      rateLimited: error instanceof ApiError && error.status === 429,
      retryAfterSeconds: error instanceof ApiError ? error.retryAfterSeconds : undefined,
      project,
      createdProject: project ? !existing : undefined,
      stage: 'api',
    };
  }
  const found = { project, createdProject: !existing };
  let gitSignInError: string | undefined;
  const failed = (reason: string, mayNotDeploy = false): ProjectRemoteResult => ({
    ok: false,
    attempted: true,
    reason,
    mayNotDeploy,
    ...found,
    stage: 'git',
    gitSignInError,
  });
  const gitAuth = gitBootstrapAuthEnv(config, {}, remoteUrl);
  // Continuing an existing project is safe only while its repository is
  // empty: anything there was pushed from somewhere else.
  if (existing) {
    const heads = git(root, ['ls-remote', '--heads', remoteUrl], gitAuth);
    if (!heads.ok) return failed(`Reading ${remoteUrl} failed: ${heads.err.trim() || 'no output'}`);
    if (heads.out)
      return failed(
        `Project ${project.slug} already has commits. Clone it with \`eigenpal clone ${project.slug}\`, or pick another name.`
      );
  }

  // The scaffold is the project's first commit, on main. Origin is set right
  // away, so a failure below leaves a folder a rerun of `init` finishes.
  if (!existsSync(join(root, '.git')) && !git(root, ['init', '-q', '--initial-branch=main']).ok)
    return failed('git init failed.');
  if (!origin && !git(root, ['remote', 'add', 'origin', remoteUrl]).ok)
    return failed('Setting the Git origin failed.');
  // Plain `git push` and `git pull` authenticate with the CLI from now on.
  await configureSourceGitRepo({ gitRoot: root, config, remoteUrl }).catch((error: unknown) => {
    gitSignInError = error instanceof Error ? error.message : String(error);
  });
  await writeProjectConnection(root, {
    version: 1,
    name,
    baseUrl: config.baseUrl,
    gitRepositoryPath,
    remoteUrl,
    project,
  });
  const author = await resolveGitAuthorEnv(config).catch(() => ({}));
  const commitEnv = { ...getProcessEnv(), ...author };
  if (!git(root, ['add', '-A']).ok) return failed('git add failed.');
  const staged = git(root, ['diff', '--cached', '--quiet']);
  if (!staged.ok) {
    const commit = git(
      root,
      ['commit', '-q', '--no-verify', '-m', `Scaffold ${name} with eigenpal init`],
      commitEnv
    );
    if (!commit.ok) return failed(`git commit failed: ${commit.err.trim()}`);
  }
  const push = git(
    root,
    ['push', '-q', '--no-verify', '-u', 'origin', 'HEAD:refs/heads/main'],
    gitAuth
  );
  if (!push.ok)
    return failed(
      `git push failed: ${push.err.trim() || 'no output'}`,
      // EigenPal Git's reason for the ref (`git-server/src/refused-push.ts`).
      push.err.includes('(release rules: not allowed)')
    );
  return { ok: true, project, remoteUrl, createdProject: !existing };
}
