/**
 * Which server, sign-in and project a command acts on (CLI_SPEC section 8).
 *
 *   const { client, project } = await resolveContext(ctx, { needProject: true });
 *
 * Server and sign-in (8.2), first match wins:
 *   1. --base-url: EIGENPAL_API_KEY, else the saved profile for that URL
 *   2. --profile
 *   3. --env: the environment's URL from the project's promotion chain, then EIGENPAL_API_KEY when
 *      EIGENPAL_BASE_URL is that URL, else the profile for it
 *   4. EIGENPAL_API_KEY with EIGENPAL_BASE_URL (default: the hosted service), no profile
 *   5. EIGENPAL_PROFILE
 *   6. inside a linked project: the saved profile for the server the link names
 *   7. the active profile (`auth use`)
 *   8. not_signed_in
 * Safety: a key only goes to the server it was saved for (`wrong_server`), and a
 * URL from a repository file (the link) or from the server (--env) only chooses
 * among saved profiles.
 *
 * Project (8.1): --project, EIGENPAL_PROJECT, the link, the EigenPal Git origin,
 * a project of the same repository on GitHub or GitLab, the project of a
 * project key, the only project you can open, else project_required.
 */
import { relative } from 'node:path';
import { getProcessEnv } from '../env';
import { ApiClient } from '../lib/client';
import { HOSTED_BASE_URL, type CliConfig, type KeyProject } from '../lib/config';
import {
  activeProfileName,
  listProfiles,
  resolveProfileKey,
  type ProfileCredentials,
} from '../lib/credentials';
import { gitOrigin, gitTopLevel } from '../lib/git';
import { chooseProject, type LinkableProject } from '../lib/link';
import {
  projectIdFromOrigin,
  projectRoot,
  readProjectConnection,
  type ProjectConnection,
} from '../lib/project';
import { setStudioOrganization } from '../lib/studio-url';
import { CliError, toCliError } from './errors';
import { setHintProject, warning } from './output';
import type { HandlerContext } from './types';

export { HOSTED_BASE_URL };

export type SignInSource =
  'base-url' | 'profile-flag' | 'env' | 'env-key' | 'env-profile' | 'link' | 'active';

export type ProjectSource =
  'flag' | 'env' | 'link' | 'origin' | 'repository' | 'key' | 'only' | null;

export interface ResolvedProject {
  /** What the API accepts: the id when known, else the slug. */
  ref: string;
  id: string | null;
  slug: string | null;
  source: ProjectSource;
}

export interface ResolvedContext {
  client: ApiClient;
  config: CliConfig;
  baseUrl: string;
  /** The saved profile in use, or null for EIGENPAL_API_KEY. */
  profile: { name: string; credentials: ProfileCredentials } | null;
  signInSource: SignInSource;
  project: ResolvedProject | null;
  /** The link of this folder (`.eigenpal/project.json`), if any. */
  link: { root: string; connection: ProjectConnection } | null;
  /** The project root (folder with eigenpal.config.ts), if inside one. */
  root: string | null;
  /** The project an API key is limited to, or null for an organization-wide key. */
  keyProject: KeyProject | null;
}

export interface ResolveOptions {
  /** Fail with project_required when no project is found. */
  needProject?: boolean;
  /**
   * A record command that reads better scoped to a project (its URLs, names
   * looked up in it): run steps 5 and 6 of 8.1 too, but go on without one.
   */
  preferProject?: boolean;
  /** Skip the sign-in (local commands that only want the project folder). */
  signIn?: boolean;
  /**
   * Leave the folder's link out (`link --force`, which writes it again): a link file that does not parse,
   * or one for another server, must not stop the command that repairs it.
   */
  ignoreLink?: boolean;
}

const normalize = (url: string) => url.replace(/\/+$/, '');

function profilesForUrl(url: string): Array<[string, ProfileCredentials]> {
  const wanted = normalize(url);
  return Object.entries(listProfiles().profiles)
    .filter(([, creds]) => creds.baseUrl && normalize(creds.baseUrl) === wanted)
    .sort(([a], [b]) => a.localeCompare(b));
}

/** The saved profile for a server: the active one when it is for that server, else the first by name. */
function profileForUrl(url: string): [string, ProfileCredentials] | undefined {
  const matches = profilesForUrl(url);
  const active = activeProfileName();
  return matches.find(([name]) => name === active) ?? matches[0];
}

/**
 * The saved profile a linked folder signs in with: one for the link's server
 * whose key belongs to the linked project, else one with an organization-wide
 * key (the active profile first in both). The active profile is shared by
 * every terminal, so a folder never takes it when it holds another project's
 * key. With only other projects' keys for that server it says so, naming them.
 */
function profileForLink(connection: ProjectConnection): [string, ProfileCredentials] | undefined {
  const matches = profilesForUrl(connection.baseUrl);
  if (matches.length === 0) return undefined;
  const active = activeProfileName();
  const activeFirst = [...matches].sort(([a], [b]) => Number(b === active) - Number(a === active));
  const linked = connection.project;
  const own = activeFirst.find(
    ([, creds]) => creds.project?.id === linked.id || creds.project?.slug === linked.slug
  );
  if (own) return own;
  const organizationWide = activeFirst.find(([, creds]) => !creds.project);
  if (organizationWide) return organizationWide;
  const others = activeFirst.map(
    ([name, creds]) => `${name} (project ${creds.project?.slug ?? 'unknown'})`
  );
  const url = normalize(connection.baseUrl);
  const command = `eigenpal auth login --base-url ${url} --profile ${linked.slug}`;
  throw new CliError(
    'key_for_other_project',
    `This folder is linked to project ${linked.slug}, but your saved sign-ins for ${url} hold keys for other projects: ${others.join(', ')}.`,
    {
      hint: `Sign in with an API key of project ${linked.slug} (Studio > API keys, project ${linked.slug}): \`${command}\`. This folder then uses it on its own.`,
      next: [command],
    }
  );
}

function namedProfile(name: string): [string, ProfileCredentials] {
  const { profiles } = listProfiles();
  const key = resolveProfileKey(name, profiles);
  if (!key || !profiles[key])
    throw new CliError('not_signed_in', `There is no saved sign-in named "${name}".`, {
      hint: 'See the saved sign-ins with `eigenpal auth list`, or sign in with `eigenpal auth login`.',
      next: ['eigenpal auth list'],
    });
  return [key, profiles[key]!];
}

function loginHint(url: string): { hint: string; next: string[] } {
  const command =
    normalize(url) === HOSTED_BASE_URL
      ? 'eigenpal auth login'
      : `eigenpal auth login --base-url ${normalize(url)}`;
  return { hint: `Run \`${command}\` (or set EIGENPAL_API_KEY).`, next: [command] };
}

interface SignIn {
  baseUrl: string;
  apiKey: string;
  tenantId?: string;
  profile: { name: string; credentials: ProfileCredentials } | null;
  source: SignInSource;
}

function fromProfile(
  [name, credentials]: [string, ProfileCredentials],
  source: SignInSource
): SignIn {
  return {
    baseUrl: normalize(credentials.baseUrl),
    apiKey: credentials.apiKey,
    tenantId: credentials.organizationId,
    profile: { name, credentials },
    source,
  };
}

/** Steps 1, 2 and 4 to 8 of CLI_SPEC 8.2 (step 3, --env, needs a client first). */
function resolveSignIn(
  global: HandlerContext['global'],
  link: { connection: ProjectConnection } | null
): SignIn {
  const env = getProcessEnv();
  const envKey = env.EIGENPAL_API_KEY || undefined;
  if (global.baseUrl) {
    const url = normalize(global.baseUrl);
    if (global.profile) {
      const saved = namedProfile(global.profile);
      if (normalize(saved[1].baseUrl) !== url)
        throw new CliError(
          'wrong_server',
          `The profile ${saved[0]} is for ${normalize(saved[1].baseUrl)}, not ${url}.`,
          { hint: loginHint(url).hint }
        );
      return fromProfile(saved, 'base-url');
    }
    if (envKey)
      return {
        baseUrl: url,
        apiKey: envKey,
        tenantId: env.EIGENPAL_ORGANIZATION_ID,
        profile: null,
        source: 'base-url',
      };
    const saved = profileForUrl(url);
    if (!saved) throw new CliError('not_signed_in', `Not signed in to ${url}.`, loginHint(url));
    return fromProfile(saved, 'base-url');
  }
  if (global.profile) return fromProfile(namedProfile(global.profile), 'profile-flag');
  if (envKey) {
    const url = normalize(env.EIGENPAL_BASE_URL || HOSTED_BASE_URL);
    return {
      baseUrl: url,
      apiKey: envKey,
      tenantId: env.EIGENPAL_ORGANIZATION_ID,
      profile: null,
      source: 'env-key',
    };
  }
  if (env.EIGENPAL_PROFILE) return fromProfile(namedProfile(env.EIGENPAL_PROFILE), 'env-profile');
  if (env.EIGENPAL_BASE_URL) {
    const url = normalize(env.EIGENPAL_BASE_URL);
    const saved = profileForUrl(url);
    if (!saved) throw new CliError('not_signed_in', `Not signed in to ${url}.`, loginHint(url));
    return fromProfile(saved, 'env');
  }
  if (link) {
    const saved = profileForLink(link.connection);
    if (saved) return fromProfile(saved, 'link');
  }
  const { profiles } = listProfiles();
  const active = activeProfileName();
  const creds = profiles[active];
  if (creds?.apiKey) {
    if (link && normalize(creds.baseUrl) !== normalize(link.connection.baseUrl)) {
      const url = normalize(link.connection.baseUrl);
      throw new CliError(
        'wrong_server',
        `This folder is linked to project ${link.connection.project.slug} on ${url}, and you have no saved sign-in for that server.`,
        loginHint(url)
      );
    }
    return fromProfile([active, creds], 'active');
  }
  const url = link ? normalize(link.connection.baseUrl) : HOSTED_BASE_URL;
  throw new CliError(
    'not_signed_in',
    url === HOSTED_BASE_URL ? 'Not signed in.' : `Not signed in to ${url}.`,
    loginHint(url)
  );
}

/** The URL of a named environment of the project, from the server (S2 status, else the environments route). */
export async function environmentUrl(
  client: ApiClient,
  project: string,
  name: string
): Promise<string> {
  type Env = { name?: string; label?: string; url?: string | null };
  const status = (await client.get(`/v1/projects/${encodeURIComponent(project)}/status`)) as {
    environments?: Env[];
  };
  const environments = status.environments ?? [];
  const wanted = name.toLowerCase();
  const match = environments.find(
    (e) => e.name?.toLowerCase() === wanted || e.label?.toLowerCase() === wanted
  );
  if (!match) {
    const names = environments.map((e) => e.name).filter(Boolean);
    throw new CliError('not_found', `The project has no environment named "${name}".`, {
      hint: names.length ? `Its environments are: ${names.join(', ')}.` : 'See `eigenpal status`.',
    });
  }
  if (!match.url)
    throw new CliError(
      'not_found',
      `The server does not say where the environment "${name}" runs.`,
      {
        hint: 'Pick its sign-in with --profile <name> instead (eigenpal auth list).',
      }
    );
  return normalize(match.url);
}

function localProject(
  global: HandlerContext['global'],
  ignoreLink = false
): {
  project: ResolvedProject | null;
  link: { root: string; connection: ProjectConnection } | null;
  root: string | null;
} {
  let link: { root: string; connection: ProjectConnection } | null = null;
  try {
    link = ignoreLink ? null : (readProjectConnection(process.cwd()) ?? null);
  } catch (err) {
    throw new CliError('invalid_value', (err as Error).message, {
      hint: 'Run `eigenpal link --force` to write the link again.',
    });
  }
  const root = link?.root ?? projectRoot(process.cwd()) ?? null;
  const env = getProcessEnv();
  if (global.project)
    return { project: { ref: global.project, id: null, slug: null, source: 'flag' }, link, root };
  if (env.EIGENPAL_PROJECT)
    return {
      project: { ref: env.EIGENPAL_PROJECT, id: null, slug: null, source: 'env' },
      link,
      root,
    };
  if (link) {
    const { id, slug } = link.connection.project;
    return { project: { ref: id, id, slug, source: 'link' }, link, root };
  }
  const fromOrigin = root ? projectIdFromOrigin(gitOrigin(root)) : undefined;
  if (fromOrigin)
    return {
      project: { ref: fromOrigin, id: fromOrigin, slug: null, source: 'origin' },
      link,
      root,
    };
  return { project: null, link, root };
}

function isProject(row: unknown): row is LinkableProject {
  return !!row && typeof row === 'object' && typeof (row as { id?: unknown }).id === 'string';
}

async function projectsYouCanOpen(client: ApiClient): Promise<LinkableProject[]> {
  const body = (await client.get('/v1/projects', { limit: '100' })) as { data?: unknown[] };
  return (body.data ?? []).filter(isProject);
}

/**
 * Steps 4b to 7 of 8.1 for a folder without a named project: the key's
 * project, a project of this repository, the only project you can open
 * (said in `warnings`). `need`: project_required when none, else null.
 */
async function inferProject(
  client: ApiClient,
  root: string | null,
  need: boolean,
  askKey = true
): Promise<ResolvedProject | null> {
  if (askKey) {
    const key = await client.keyProject().catch(() => null);
    if (key) return { ref: key.id, id: key.id, slug: key.slug, source: 'key' };
  }
  let projects: LinkableProject[] = [];
  try {
    projects = await projectsYouCanOpen(client);
  } catch (err) {
    if (!need) return null;
    throw toCliError(err);
  }
  if (root) {
    const origin = gitOrigin(root);
    const decision = chooseProject(projects, {
      origin: origin ?? null,
      relativeRoot: relative(gitTop(root), root),
    });
    if ('project' in decision)
      return {
        ref: decision.project.id,
        id: decision.project.id,
        slug: decision.project.slug,
        source: 'repository',
      };
    // In a project folder no project is built from: other projects of the organization are no
    // answer (neither assumed nor suggested), linking or creating this one is.
    if (!need) return null;
    throw notLinked(origin, decision.sameRepository ? decision.candidates : []);
  }
  if (projects.length === 1) {
    const only = projects[0]!;
    warning(
      'project_assumed',
      `No project named, so this uses ${only.slug}, the only project you can open (pass --project <slug> to name one).`
    );
    return { ref: only.id, id: only.id, slug: only.slug, source: 'only' };
  }
  if (need) throw projectRequired(projects.map((p) => p.slug));
  return null;
}

/** Resolve server, sign-in and project for a handler. Throws a CliError from the catalog. */
/**
 * The server and key this command would use (8.2), without the project or a server call: for
 * library code that needs only the sign-in (the organization's package registry). Null when
 * not signed in.
 */
export function signInOf(
  global: HandlerContext['global']
): { baseUrl: string; apiKey: string } | null {
  try {
    const link = global.env ? null : localProject(global).link;
    const signIn = resolveSignIn({ ...global, env: undefined }, link);
    return signIn.apiKey ? { baseUrl: signIn.baseUrl, apiKey: signIn.apiKey } : null;
  } catch (err) {
    if (err instanceof CliError) return null;
    throw err;
  }
}

export async function resolveContext(
  ctx: Pick<HandlerContext, 'global'>,
  options: ResolveOptions = {}
): Promise<ResolvedContext> {
  const local = localProject(ctx.global, options.ignoreLink);
  let { project } = local;
  if (options.signIn === false) {
    if (options.needProject && !project) throw projectRequired([]);
    return {
      client: undefined as unknown as ApiClient,
      config: { baseUrl: '', apiKey: '' },
      baseUrl: '',
      profile: null,
      signInSource: 'active',
      project,
      link: local.link,
      root: local.root,
      keyProject: null,
    };
  }

  let signIn = resolveSignIn(ctx.global, ctx.global.env ? null : local.link);
  let client = makeClient(signIn, project);

  if (ctx.global.env) {
    // --env needs the project for its promotion chain: the key's or the only one you can open too.
    project ??= await inferProject(client, local.root, true);
    if (!project)
      throw projectRequired([], '--env needs a project: its environments are the promotion chain.');
    const url = await environmentUrl(client, project.ref, ctx.global.env).catch((err) => {
      throw toCliError(err);
    });
    // EIGENPAL_API_KEY is for EIGENPAL_BASE_URL: when that is the environment, it is the sign-in.
    const envKeyThere =
      signIn.profile === null && signIn.source === 'env-key' && signIn.baseUrl === url;
    if (!envKeyThere) {
      const saved = profileForUrl(url);
      if (!saved)
        throw new CliError(
          'not_signed_in',
          `Not signed in to ${ctx.global.env} (${url}).`,
          loginHint(url)
        );
      signIn = fromProfile(saved, 'env');
      client = makeClient(signIn, project);
    }
  } else if (
    local.link &&
    normalize(local.link.connection.baseUrl) !== signIn.baseUrl &&
    project?.source === 'link'
  ) {
    // The link names another server than the sign-in: never send this key there,
    // and never act on the linked project with a key for another server.
    const linkedTo = normalize(local.link.connection.baseUrl);
    throw new CliError(
      'wrong_server',
      `This folder is linked to project ${local.link.connection.project.slug} on ${linkedTo}, but the sign-in in use is for ${signIn.baseUrl}.`,
      // The key in the environment wins over a saved sign-in: signing in would change nothing.
      signIn.source === 'env-key'
        ? {
            hint: `EIGENPAL_API_KEY is set, and it goes to ${getProcessEnv().EIGENPAL_BASE_URL ? 'the server in EIGENPAL_BASE_URL' : `${signIn.baseUrl} because EIGENPAL_BASE_URL is not set`}. When that key is for ${linkedTo}, set EIGENPAL_BASE_URL=${linkedTo}. Otherwise unset EIGENPAL_API_KEY and run \`eigenpal auth login --base-url ${linkedTo}\`.`,
            next: [`export EIGENPAL_BASE_URL=${linkedTo}`],
          }
        : loginHint(linkedTo)
    );
  }

  // A saved profile caches its key's project at login. An EIGENPAL_API_KEY
  // costs one /v1/auth/check, asked only when the project is still open; the
  // client checks a named project against it on project-scoped calls.
  const wanted = options.needProject || options.preferProject;
  const keyProject = signIn.profile
    ? (signIn.profile.credentials.project ?? null)
    : !project && wanted
      ? await client.keyProject().catch(() => null)
      : project?.source === 'key'
        ? { id: project.id!, slug: project.slug! }
        : null;
  if (keyProject) {
    if (!project)
      project = { ref: keyProject.id, id: keyProject.id, slug: keyProject.slug, source: 'key' };
    else if (project.ref !== keyProject.id && project.ref !== keyProject.slug) {
      const wantedName = project.slug ?? project.ref;
      const from = signIn.profile ? ` (sign-in ${signIn.profile.name})` : '';
      const login = `eigenpal auth login --base-url ${signIn.baseUrl} --profile ${wantedName}`;
      throw new CliError(
        'key_for_other_project',
        project.source === 'link'
          ? `This folder is linked to project ${wantedName}, but the API key in use${from} belongs to project ${keyProject.slug}.`
          : `The API key in use${from} belongs to project ${keyProject.slug}, not ${wantedName}.`,
        {
          hint:
            project.source === 'link'
              ? `Use a key of project ${wantedName}: sign in with one (\`${login}\`) and this folder picks it on its own, or drop --profile / EIGENPAL_PROFILE / EIGENPAL_API_KEY that point at ${keyProject.slug}.`
              : `Leave out --project to act on ${keyProject.slug}, or sign in with a key of ${wantedName} (\`${login}\`) or an organization-wide key.`,
          next: [login],
        }
      );
    }
  }

  if (!project && wanted) {
    project = await inferProject(client, local.root, Boolean(options.needProject), false);
    if (project) client = makeClient(signIn, project);
  }
  // Pointed at from outside a clone: the next commands name the project too.
  setHintProject(
    project?.source === 'flag'
      ? project.ref
      : project?.source === 'only'
        ? (project.slug ?? project.ref)
        : null
  );

  return {
    client,
    config: configOf(signIn, project),
    baseUrl: signIn.baseUrl,
    profile: signIn.profile,
    signInSource: signIn.source,
    project,
    link: local.link,
    root: local.root,
    keyProject: keyProject ?? null,
  };
}

function gitTop(root: string): string {
  return gitTopLevel(root) ?? root;
}

/**
 * No project found. With projects to choose from, `data.projects` lists them
 * and the kernel fills `next` with the same command once per project with
 * `--project <slug>`, then `eigenpal clone <first>` (see run.ts).
 */
function projectRequired(slugs: string[], message = 'This command needs a project.'): CliError {
  const shown = slugs.slice(0, 10);
  const more = slugs.length > shown.length ? ', ...' : '';
  return new CliError(
    'project_required',
    shown.length ? `${message} You can open: ${shown.join(', ')}${more}.` : message,
    {
      hint: shown.length
        ? `Pass --project <slug> (you can open: ${shown.join(', ')}${more}), or work in a clone: \`eigenpal clone <slug>\`, then run it inside that folder.`
        : undefined,
      data: shown.length ? { projects: shown } : {},
    }
  );
}

/** project_required in a project folder that is not linked: link it, or create its project. */
function notLinked(origin: string | null, sameRepository: LinkableProject[]): CliError {
  const names = sameRepository.map((p) => p.slug);
  if (names.length)
    return new CliError(
      'project_required',
      `This folder is not linked to a project, and this repository holds several: ${names.join(', ')}.`,
      {
        hint: 'Link this folder to its project with `eigenpal link <project>`, or pass --project <slug>.',
        next: names.slice(0, 3).map((name) => `eigenpal link ${name}`),
      }
    );
  return new CliError(
    'project_required',
    origin
      ? `This folder is not linked to a project, and no project you can open is built from ${origin}.`
      : 'This folder is not linked to a project, and its clone has no origin.',
    {
      hint: 'Create the project from this repository with `eigenpal projects create` (it pushes the project to the production branch first if needed), or link the folder to an existing project with `eigenpal link <project>`.',
      next: ['eigenpal projects create', 'eigenpal link'],
    }
  );
}

function configOf(signIn: SignIn, project: ResolvedProject | null): CliConfig {
  return {
    baseUrl: signIn.baseUrl,
    apiKey: signIn.apiKey,
    tenantId: signIn.tenantId,
    ...(project ? { project: project.ref } : {}),
    ...(project?.source === 'link' && project.slug ? { linkedProject: project.slug } : {}),
    ...(signIn.profile === null ? { keyFromEnv: true } : {}),
    ...(signIn.profile?.credentials.project
      ? { keyProject: signIn.profile.credentials.project }
      : {}),
  };
}

function makeClient(signIn: SignIn, project: ResolvedProject | null): ApiClient {
  setStudioOrganization(signIn.baseUrl, signIn.tenantId);
  return new ApiClient(configOf(signIn, project));
}
