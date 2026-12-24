/**
 * The organization's package registry settings (registry, scoped registries,
 * CA bundle, proxy), applied when the CLI installs a workflow's packages.
 *
 * They hold no credentials: npm still reads the developer's or CI job's own
 * `.npmrc` for registry tokens. The settings are passed as `npm_config_*`
 * environment variables, which npm ranks above `.npmrc` files, so the
 * organization's mirror is used even where a project or user `.npmrc` names
 * another registry.
 *
 * Fail closed: when the CLI is signed in to an organization but cannot learn
 * its settings (and has none saved), installing could reach a registry the
 * organization does not allow, so the install stops with an explanation. Only
 * a server that answers as EigenPal but has no settings route counts as "no
 * settings"; a 404 from anything else (a wrong base URL, a proxy) does not.
 * `EIGENPAL_PACKAGE_REGISTRY=off` is a local developer override, and says so.
 */
import {
  PackageRegistryUnavailableError,
  type OrganizationRegistry,
} from '@eigenpal/project-compiler';
import { parseStoredPackageRegistrySettings, type PackageRegistrySettings } from '@eigenpal/types';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { env } from '../env';
import { warning } from '../kernel/output';
import { resolveRequestUrl } from './api-paths';
import { configDir } from './credentials';

const FETCH_TIMEOUT_MS = 5_000;

let override: OrganizationRegistry | null | undefined;
let memo: Promise<OrganizationRegistry | null> | undefined;

type SignIn = { baseUrl: string; apiKey: string } | null;
/** The command's sign-in, set by the kernel for each command (its resolution, CLI_SPEC 8.2). */
let signIn: () => SignIn = () => null;

/** The kernel: where this command's sign-in comes from. */
export function setRegistrySignIn(resolve: () => SignIn): void {
  signIn = resolve;
  memo = undefined;
}

/** Tests: use these settings instead of asking the server (null for none). */
export function setOrganizationRegistryForTests(value: OrganizationRegistry | null | undefined) {
  override = value;
  memo = undefined;
}

function cachePath(baseUrl: string, apiKey: string): string {
  const id = createHash('sha256').update(`${baseUrl}\0${apiKey}`).digest('hex').slice(0, 16);
  return join(configDir(), 'package-registry', `${id}.json`);
}

function readCache(path: string): { settings: PackageRegistrySettings; savedAt: Date } | null {
  try {
    if (!existsSync(path)) return null;
    return {
      settings: parseStoredPackageRegistrySettings(JSON.parse(readFileSync(path, 'utf8'))),
      savedAt: statSync(path).mtime,
    };
  } catch {
    return null;
  }
}

function writeCache(path: string, settings: PackageRegistrySettings): void {
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, JSON.stringify(settings), { mode: 0o600 });
  } catch {
    // A cache that cannot be written only costs the offline fallback.
  }
}

async function load(): Promise<OrganizationRegistry | null> {
  if (/^(off|0|false|no)$/i.test(env.EIGENPAL_PACKAGE_REGISTRY ?? '')) {
    warning(
      'package_registry_off',
      "EIGENPAL_PACKAGE_REGISTRY=off: installing with your own npm configuration, not the organization's package registry settings."
    );
    return null;
  }
  const config = signIn();
  // Not signed in to an organization: npm uses your own configuration only.
  if (!config) return null;
  const cache = cachePath(config.baseUrl, config.apiKey);
  const get = (path: string) =>
    fetch(resolveRequestUrl(config.baseUrl, path), {
      headers: { authorization: `Bearer ${config.apiKey}`, accept: 'application/json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  let cause: string;
  try {
    const response = await get('/v1/package-registry');
    if (response.ok) {
      const body = (await response.json()) as { settings?: unknown };
      const settings = parseStoredPackageRegistrySettings(body.settings);
      writeCache(cache, settings);
      return { settings, source: 'live' };
    }
    await response.body?.cancel();
    // A server from before package registry settings has nothing to apply,
    // but only a server that otherwise answers as EigenPal is one.
    if (response.status === 404 && (await answersAsEigenPal(get))) {
      warning(
        'package_registry_unsupported',
        `${config.baseUrl} has no package registry settings (an older server): installing with your own npm configuration.`
      );
      return null;
    }
    cause =
      response.status === 401 || response.status === 403
        ? `the server refused the API key (HTTP ${response.status})`
        : `HTTP ${response.status}`;
  } catch (error) {
    cause =
      error instanceof Error && error.name === 'TimeoutError'
        ? `no answer within ${FETCH_TIMEOUT_MS / 1000} seconds`
        : error instanceof Error
          ? error.message
          : String(error);
  }
  // The last settings this profile read still keep installs on the organization's mirror.
  const cached = readCache(cache);
  if (cached) return { ...cached, source: 'cached', unavailable: cause };
  throw new PackageRegistryUnavailableError(config.baseUrl, cause);
}

/** Whether the server accepts the key on `/v1/auth/check` (so it is an EigenPal API). */
async function answersAsEigenPal(get: (path: string) => Promise<Response>): Promise<boolean> {
  try {
    const response = await get('/v1/auth/check');
    const json = (response.headers.get('content-type') ?? '').includes('json');
    await response.body?.cancel();
    return response.ok && json;
  } catch {
    return false;
  }
}

/** The organization's settings for the active profile, read once per command. */
export function organizationRegistry(): Promise<OrganizationRegistry | null> {
  if (override !== undefined) return Promise.resolve(override);
  memo ??= load();
  return memo;
}

export {
  applicableRegistry,
  describeRegistry,
  hasRegistrySettings,
  PackageRegistryUnavailableError,
  registryInstallEnv,
  type AppliedRegistry,
  type OrganizationRegistry,
} from '@eigenpal/project-compiler';
