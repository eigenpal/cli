/**
 * How an organization's package registry settings (registry, scoped
 * registries, CA bundle, proxy) apply to one install. Reading the settings is
 * the caller's job: the CLI asks the server, a server build reads them itself.
 */
import type { PackageRegistrySettings } from '@eigenpal/types';
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';

export interface OrganizationRegistry {
  settings: PackageRegistrySettings;
  /** `live` from the server; `cached` is the last successful read, used when the server could not be reached. */
  source: 'live' | 'cached';
  /** For `cached`: why the server was not used, and when the settings were saved. */
  unavailable?: string;
  savedAt?: Date;
}

/** Signed in to an organization, but its settings could not be read and none are saved. */
export class PackageRegistryUnavailableError extends Error {
  constructor(baseUrl: string, cause: string) {
    super(
      `Could not read your organization's package registry settings from ${baseUrl} (${cause}), and none are saved from an earlier build. ` +
        'Installing now could fetch packages from a registry your organization does not allow, so the install was stopped. ' +
        'Check that you are signed in (`eigenpal status`) and the server is reachable, then retry. ' +
        'To install with only your own npm configuration, set EIGENPAL_PACKAGE_REGISTRY=off.'
    );
    this.name = 'PackageRegistryUnavailableError';
  }
}

/** True when the settings would change how packages are installed. */
export function hasRegistrySettings(settings: PackageRegistrySettings): boolean {
  return Boolean(
    settings.registry ||
    (settings.scopes && Object.keys(settings.scopes).length > 0) ||
    settings.caBundle ||
    settings.httpsProxy
  );
}

const PROXY_VARIABLES = ['https_proxy', 'HTTPS_PROXY', 'npm_config_https_proxy'];

/** What applies to one install, after what the developer configured and the tool can take. */
export interface AppliedRegistry {
  settings: PackageRegistrySettings;
  /** The developer set a proxy in their environment, which is kept (it may carry their proxy credentials). */
  keptOwnProxy: boolean;
  /** Bun does not read scoped registries from the environment; they come from bunfig.toml or .npmrc. */
  skippedScopes: string[];
}

export function applicableRegistry(
  settings: PackageRegistrySettings,
  tool: 'npm' | 'bun',
  environment: Record<string, string | undefined>
): AppliedRegistry {
  const result: PackageRegistrySettings = { ...settings };
  const keptOwnProxy = Boolean(settings.httpsProxy) && PROXY_VARIABLES.some((n) => environment[n]);
  if (keptOwnProxy) {
    delete result.httpsProxy;
    delete result.noProxy;
  }
  const skippedScopes = tool === 'bun' ? Object.keys(settings.scopes ?? {}) : [];
  if (tool === 'bun') delete result.scopes;
  return { settings: result, keptOwnProxy, skippedScopes };
}

/**
 * Environment for `npm ci` / `bun install` that applies the settings.
 *
 * The CA bundle goes to `caFile` together with any `NODE_EXTRA_CA_CERTS` the
 * developer already trusts, and is passed as `NODE_EXTRA_CA_CERTS`: npm and
 * Bun add those certificates to the public ones. (npm's `cafile` would replace
 * them, breaking every registry on a public certificate.)
 *
 * Proxy variables are set in both cases, since Bun prefers the lowercase ones.
 */
export async function registryInstallEnv(
  settings: PackageRegistrySettings,
  caFile: string,
  environment: Record<string, string | undefined>
): Promise<Record<string, string>> {
  const env: Record<string, string> = {};
  if (settings.registry) {
    env.npm_config_registry = settings.registry;
    env.NPM_CONFIG_REGISTRY = settings.registry;
  }
  for (const [scope, url] of Object.entries(settings.scopes ?? {}))
    env[`npm_config_${scope}:registry`] = url;
  if (settings.caBundle) {
    let own = '';
    try {
      if (environment.NODE_EXTRA_CA_CERTS)
        own = readFileSync(environment.NODE_EXTRA_CA_CERTS, 'utf8');
    } catch {
      // An unreadable file was not trusted before either.
    }
    await writeFile(caFile, `${own.trim() ? `${own.trim()}\n` : ''}${settings.caBundle}\n`, {
      mode: 0o600,
    });
    env.NODE_EXTRA_CA_CERTS = caFile;
  }
  if (settings.httpsProxy) {
    env.npm_config_https_proxy = settings.httpsProxy;
    env.npm_config_proxy = settings.httpsProxy;
    for (const name of ['https_proxy', 'http_proxy', 'HTTPS_PROXY', 'HTTP_PROXY'])
      env[name] = settings.httpsProxy;
  }
  if (settings.noProxy) {
    env.npm_config_noproxy = settings.noProxy;
    env.no_proxy = settings.noProxy;
    env.NO_PROXY = settings.noProxy;
  }
  return env;
}

function age(savedAt: Date): string {
  const minutes = Math.max(0, Math.round((Date.now() - savedAt.getTime()) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} days`;
}

/** One line for the install message: where packages come from. */
export function describeRegistry(registry: OrganizationRegistry, applied: AppliedRegistry): string {
  const { settings } = applied;
  const parts: string[] = [settings.registry ?? 'your npm registry'];
  const scopes = Object.keys(settings.scopes ?? {});
  if (scopes.length > 0) parts.push(`scoped registries for ${scopes.join(', ')}`);
  if (settings.httpsProxy) parts.push(`via proxy ${settings.httpsProxy}`);
  if (applied.keptOwnProxy) parts.push('via your own proxy');
  if (settings.caBundle) parts.push('trusting the organization CA');
  const where = parts.join(', ');
  return registry.source === 'cached'
    ? `${where} (organization settings saved ${registry.savedAt ? `${age(registry.savedAt)} ago` : 'earlier'}; the server could not be reached: ${registry.unavailable})`
    : `${where} (organization settings)`;
}
