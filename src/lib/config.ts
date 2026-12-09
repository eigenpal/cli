import { env } from '../env';
import { activeProfileName, readActiveCredentials } from './credentials';
import { UsageError } from './format-error';
import { notSignedInMessage } from './project';
import { error } from './ui';

export interface CliConfig {
  baseUrl: string;
  apiKey: string;
  tenantId?: string;
  /**
   * Project named with `--project` (slug or id), else the id of the project
   * the clone in the working directory is linked to (`.eigenpal/project.json`,
   * or a project repository as `origin` in a fresh clone). Project-scoped calls target it.
   */
  project?: string;
  /**
   * Set when `project` came from the folder's link, not `--project`: the
   * linked project's name (its id for a fresh clone), for messages.
   */
  linkedProject?: string;
  /**
   * The key came from `EIGENPAL_API_KEY`, so no login cached its project:
   * project-scoped calls ask `/v1/auth/check` once (see `ApiClient`).
   */
  keyFromEnv?: boolean;
  /** The project a logged-in project key is for, cached in the profile at login. */
  keyProject?: KeyProject;
}

type ApiKeySource = 'env' | 'profile' | 'none';

interface ResolvedSource {
  apiKey: ApiKeySource;
  /** Active profile name when `apiKey === 'profile'`. */
  profile?: string;
}

/**
 * Default base URL when nothing else is set. Mirrors the gh / vercel /
 * kubectl convention of falling back to the public service — a fresh
 * `npm install -g @eigenpal/cli && EIGENPAL_API_KEY=… eigenpal status`
 * should "just work" against the hosted Eigenpal service. Override with
 * `--base-url <url>` or `EIGENPAL_BASE_URL=<url>` to target a different
 * environment.
 */
/** The hosted EigenPal API: the one default server of the CLI (sign-in, resolution, messages). */
export const HOSTED_BASE_URL = 'https://api.eigenpal.com';
const DEFAULT_BASE_URL = HOSTED_BASE_URL;

/**
 * The API key in force: `EIGENPAL_API_KEY`, else the active profile
 * (`EIGENPAL_PROFILE`, else the current one). A clone pinned to a profile does not use it: the git
 * credential helper sends only that profile's key, since an env key is
 * issued for another server.
 */
export function resolveApiKey(): string | undefined {
  return env.EIGENPAL_API_KEY || readActiveCredentials()?.apiKey || undefined;
}

export interface KeyProject {
  id: string;
  slug: string;
}

/**
 * Refuse a project other than the one a project key is for. `linkedProject`
 * is set when the project is this folder's link rather than `--project`, so
 * the message blames the folder and names it, never a flag nobody passed.
 */
export function assertKeyProject(
  keyProject: KeyProject,
  project: string,
  linkedProject?: string
): void {
  if (project === keyProject.id || project === keyProject.slug) return;
  const { headline, hint } = keyProjectMismatch(keyProject, project, linkedProject);
  throw new UsageError(`${headline}\n  ${hint}`);
}

/** What `assertKeyProject` says: the problem, then how to fix it. */
export function keyProjectMismatch(
  keyProject: KeyProject,
  project: string,
  linkedProject?: string
): { headline: string; hint: string } {
  if (linkedProject)
    return {
      headline: `This folder is linked to project ${linkedProject}, but your API key belongs to project ${keyProject.slug}.`,
      hint: `Switch with \`eigenpal auth use <profile>\` (a profile for ${linkedProject}, or an organization-wide one), or run \`eigenpal auth login\` with a key for it.`,
    };
  return {
    headline: `This API key belongs to project ${keyProject.slug}.`,
    hint: `Leave out --project, or log in with a key for ${project}.`,
  };
}

/**
 * Diagnostic for `status`: surfaces WHERE the API key came from
 * so a stale `EIGENPAL_API_KEY` export in a parent shell is immediately
 * obvious instead of silently picking the wrong organization.
 */
export function resolveSource(): ResolvedSource {
  if (env.EIGENPAL_API_KEY) return { apiKey: 'env' };
  const creds = readActiveCredentials();
  if (creds?.apiKey) return { apiKey: 'profile', profile: activeProfileName() };
  return { apiKey: 'none' };
}

/** "Not signed in" for `baseUrl`, the same wording on every command. */
export function signedOutMessage(baseUrl: string): string {
  return notSignedInMessage(baseUrl, DEFAULT_BASE_URL);
}

export function requireApiKey(config: CliConfig): string {
  if (!config.apiKey) {
    error(signedOutMessage(config.baseUrl));
    process.exit(1);
  }
  return config.apiKey;
}
