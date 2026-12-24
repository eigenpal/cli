/**
 * The CLI's entry to the shared project compiler (`@eigenpal/project-compiler`):
 * the same compiler as the server build, with what only the CLI knows filled
 * in: the shell's environment, the organization's package registry from the
 * signed-in profile, and the SDK from the monorepo when the CLI runs there.
 */
import {
  bundleSource as bundleWithOptions,
  compilerEnv as compilerEnvWithOptions,
  evaluateDefaultExport as evaluateWithOptions,
  installPackages as installWithOptions,
  nestedProjectCache,
  type BundleOptions,
  type BundlePlugin,
  type CompileOptions,
  type SourceBundle,
} from '@eigenpal/project-compiler';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getProcessEnv } from '../env';
import { warning } from '../kernel/output';
import { monorepoFile, monorepoSdk } from './monorepo';
import { organizationRegistry } from './package-registry';

export {
  agentReferencePlugin,
  formatBuildMessages,
  importBundle,
  permissionFlag,
  projectSdkDir,
  WorkflowSourceError,
  type BundlePlugin,
  type SourceBundle,
} from '@eigenpal/project-compiler';

/**
 * One nested-project walk per process: `eigenpal dev` rebuilds on every save
 * and then reads only the folders that changed since the last clean walk.
 */
const NESTED_PROJECTS = nestedProjectCache();

function cliOptions(): CompileOptions {
  // The SDK sources stand in only when the CLI runs from the EigenPal monorepo;
  // its zod resolves from the CLI package.
  const sdk = monorepoSdk();
  return {
    env: getProcessEnv(),
    registry: organizationRegistry,
    warn: (line) => warning('build_warning', line),
    nestedProjectCache: NESTED_PROJECTS,
    ...(sdk ? { sdkFallback: { entry: sdk, resolveDir: monorepoFile('packages/cli')! } } : {}),
  };
}

/** For running the project's TypeScript compiler: no credentials, only what Node needs to start. */
export function compilerEnv(): Record<string, string> {
  return compilerEnvWithOptions(cliOptions());
}

export function installPackages(dir: string): Promise<void> {
  return installWithOptions(dir, cliOptions());
}

export function bundleSource(
  entry: string,
  extraPlugins: BundlePlugin[] = [],
  options: Pick<BundleOptions, 'sourceRoot' | 'maxBytes'> = {}
): Promise<SourceBundle> {
  return bundleWithOptions(entry, extraPlugins, { ...cliOptions(), ...options });
}

export function evaluateDefaultExport(entry: string): Promise<unknown> {
  return evaluateWithOptions(entry, cliOptions());
}

type NpmLock = {
  packages?: Record<
    string,
    {
      version?: string;
      optional?: boolean;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    }
  >;
};

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T;
  } catch {
    return null;
  }
}

const sameDeps = (a: Record<string, string> | undefined, b: Record<string, string> | undefined) => {
  const left = Object.entries(a ?? {}).sort(([x], [y]) => x.localeCompare(y));
  const right = Object.entries(b ?? {}).sort(([x], [y]) => x.localeCompare(y));
  return JSON.stringify(left) === JSON.stringify(right);
};

/**
 * True when node_modules is what npm installed from exactly this package.json and package-lock.json:
 * npm's own record of the install (node_modules/.package-lock.json) lists the same packages at the same
 * versions (optional ones may be absent: they are platform-specific), and the lockfile still matches the
 * package.json. False for anything else, a Bun lockfile included (`bun install --frozen-lockfile` does not
 * delete node_modules, so the compiler's own install is safe there).
 */
async function npmInstallIsCurrent(dir: string): Promise<boolean> {
  const [pkg, lock, installed] = await Promise.all([
    readJson<{
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    }>(join(dir, 'package.json')),
    readJson<NpmLock>(join(dir, 'package-lock.json')),
    readJson<NpmLock>(join(dir, 'node_modules', '.package-lock.json')),
  ]);
  if (!pkg || !lock?.packages || !installed?.packages) return false;
  const root = lock.packages[''] ?? {};
  if (
    !sameDeps(root.dependencies, pkg.dependencies) ||
    !sameDeps(root.devDependencies, pkg.devDependencies) ||
    !sameDeps(root.optionalDependencies, pkg.optionalDependencies)
  )
    return false;
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (path === '') continue;
    const have = installed.packages[path];
    if (!have) {
      if (entry.optional) continue;
      return false;
    }
    if (have.version !== entry.version) return false;
  }
  for (const path of Object.keys(installed.packages))
    if (path !== '' && !lock.packages[path]) return false;
  return true;
}

/**
 * Install a project's packages unless node_modules already holds what package.json and the lockfile say.
 * The compiler's install skips only when its own marker matches; otherwise it runs `npm ci`, which deletes
 * node_modules first. On a laptop where the author ran `npm install` there is no marker, so the first
 * `eigenpal check` reinstalled every package (dogfood R8: node_modules/@eigenpal/automations/AUTHORING.md
 * changed under the author). An npm install that matches the lockfile is kept as it is; a fresh clone, a
 * changed package.json or lockfile (a pulled SDK bump, a new dependency) still installs, so a check never
 * passes on packages the server build would not install.
 */
export async function installIfOutdated(dir: string): Promise<void> {
  if (existsSync(join(dir, 'node_modules')) && (await npmInstallIsCurrent(dir))) return;
  await installPackages(dir);
}

/** Options for `bundleProject` (the SDK 1.0.0 project build), with what only the CLI knows. */
export function bundleOptions(): CompileOptions {
  return { ...cliOptions(), install: installIfOutdated };
}
