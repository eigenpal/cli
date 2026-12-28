/**
 * Compile a local workflow folder (`<path>/workflow.ts`).
 *
 * 1. Install the folder's packages from its lockfile: frozen, with install
 *    scripts off and a time limit (Bun for bun.lock, npm for package-lock.json).
 * 2. Bundle `workflow.ts` with esbuild (packages inlined, native addons
 *    refused). The same bundle runs in the sandbox for code steps.
 * 3. Evaluate the bundle in a separate Node process with an empty
 *    environment, under Node's permission model limited to a scratch folder,
 *    and compile the chain to the engine's workflow definition. A dependency
 *    cannot read the CLI's variables, its credentials file or the parent
 *    process. (Local evals are different: they run the user's scorers.)
 *
 * Every bundle is checked against the project boundary (see boundary.ts), and
 * may import a package listed only in devDependencies from a `*.test.ts` alone.
 *
 * Works on Node 22+ and on Bun, in the CLI and in a server build. The caller
 * supplies what differs between them through `CompileOptions`.
 */
import {
  automationName,
  isProjectFileImport,
  projectFileReferenceOf,
  SANDBOX_BUNDLE_MAX_BYTES,
  WORKFLOW_CODE_MAX_BYTES_PER_VERSION,
} from '@eigenpal/types';
// esbuild is loaded on first build, so commands that never bundle start without it.
import type { Message, Plugin } from 'esbuild';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  assertBundleInsideProject,
  assertNoNestedProjects,
  assertTsconfigsInsideProject,
  devDependencyImportPlugin,
  findProjectRoot,
  metafileInputPath,
  type NestedProjectCache,
  projectBoundaryPlugin,
} from './boundary';
import { WorkflowSourceError } from './errors';
import { displayPath } from './paths';
import {
  applicableRegistry,
  describeRegistry,
  hasRegistrySettings,
  type OrganizationRegistry,
  PackageRegistryUnavailableError,
  registryInstallEnv,
} from './registry';

export interface CompileOptions {
  /** The caller's environment, for installs and the TypeScript compiler (default `process.env`). */
  env?: Record<string, string | undefined>;
  /** The organization's package registry settings; none means npm's own configuration only. */
  registry?: () => Promise<OrganizationRegistry | null>;
  /**
   * The SDK to bundle when the project has none installed: `entry` is
   * `@eigenpal/automations`, `resolveDir` is where zod is resolved from.
   * The CLI sets it when it runs from the EigenPal monorepo.
   */
  sdkFallback?: { entry: string; resolveDir: string };
  /**
   * The project folder. By default the nearest folder above the entry with
   * an `eigenpal.config.ts`; without one there is no project boundary.
   */
  projectRoot?: string;
  /**
   * The highest folder to look in for a project that encloses this one
   * (the server build passes its checkout). By default the Git repository's
   * root; without a repository, no folder above the project is checked.
   */
  repositoryRoot?: string;
  /**
   * Reuse the nested-project walk across builds of the same project (the
   * CLI's dev loop keeps one, from `nestedProjectCache()`). A one-off build
   * passes none.
   */
  nestedProjectCache?: NestedProjectCache;
  /** Progress lines (default: stderr). */
  log?: (line: string) => void;
  /** Warnings the build continues past (default: `log`). */
  warn?: (line: string) => void;
  /**
   * Install a folder's packages from its lockfile. By default they are
   * installed here with npm or Bun (`installPackages`); a server build
   * installs them in the code sandbox instead.
   */
  install?: (dir: string) => Promise<void>;
  /**
   * Evaluate a bundle somewhere else than a local Node process. The server
   * build runs it in the code sandbox, so no code from the repository runs on
   * the worker host. By default the bundle is evaluated here, in a child
   * process under Node's permission model.
   */
  evaluate?: BundleEvaluator;
}

export interface BundleOptions extends CompileOptions {
  /**
   * Embed a source map (no source text) whose sources are relative to the
   * project root, for example `retail/scoring/`. The server maps
   * a code step's stack with it.
   */
  sourceRoot?: string;
  /** Largest bundle the map may grow it to; past that the map is left out, with a warning. */
  maxBytes?: number;
  /**
   * For code the server loads in the agents' sandbox: no `require`, no top-level await, no `import.meta`, and no
   * import() or require() of a path that is computed. The bundler refuses each at its line.
   */
  agentSandbox?: boolean;
  /** The module an imported project file becomes (by project-relative path). By default, its reference. */
  projectFileModule?: (path: string) => string;
}

type EvaluationMode = 'workflow' | 'data' | 'project' | 'agents';

/**
 * One evaluation of a bundle: run `evaluator` (an ES module) with Node as
 * `node evaluate.mjs <args...>`, where `args` are, in order, the mode, the
 * bundle path, the result path, the bundle's sha256 and the workflow name.
 * The evaluator writes its result to the result path; the run returns that
 * file's text (or null when it wrote none), the end of the output and whether
 * the time limit stopped it.
 */
export type BundleEvaluator = (input: {
  evaluator: string;
  bundle: string;
  mode: EvaluationMode;
  sha256: string;
  name: string;
  timeoutMs: number;
}) => Promise<{ result: string | null; output: string; timedOut: boolean }>;

function processEnv(options: CompileOptions): Record<string, string | undefined> {
  // A library has no env module of its own: the caller's environment, or this process's.
  // eslint-disable-next-line no-process-env
  return options.env ?? process.env;
}

function log(options: CompileOptions, line: string): void {
  if (options.log) options.log(line);
  else process.stderr.write(`${line}\n`);
}

function warn(options: CompileOptions, line: string): void {
  if (options.warn) options.warn(line);
  else log(options, line);
}

export interface CompiledFolder {
  id: string;
  definition: Record<string, unknown>;
  customSteps: string[];
  /** Built-in steps a code step replaces; `eigenpal check` warns about each. */
  deprecatedSteps: Array<{ step: string; type: string; message: string }>;
  bundleBytes: number;
  /** sha256 of the bundle; equal bundles compile to equal definitions. */
  sha256: string;
  /** Local source files the workflow was built from (for watching). */
  inputs: string[];
}

/** Matches `AGENT_REF_KEY` in @eigenpal/automations. */
const AGENT_REF_KEY = '__eigenpalAgent';
/** Marks what the SDK plugin resolved from the fallback SDK, which sits outside the project. */
const SDK_FALLBACK = 'eigenpal-sdk-fallback';
/** The inline source map comment esbuild appends to a bundle. */
const INLINE_SOURCE_MAP =
  /\n?\/\/# sourceMappingURL=data:application\/json;base64,[A-Za-z0-9+/=]+\s*$/;
const INSTALL_TIMEOUT_MS = 120_000;
const EVALUATE_TIMEOUT_MS = 30_000;

/**
 * Run a command; resolves with its exit code and the end of its output. On
 * timeout the whole process group is killed, so a grandchild (git under npm,
 * a process a module started) cannot keep the CLI waiting.
 */
export function run(
  command: string,
  args: string[],
  options: { cwd: string; env: Record<string, string>; timeoutMs: number }
): Promise<{ code: number | null; output: string; timedOut: boolean }> {
  const windows = process.platform === 'win32';
  // npm and bun are .cmd shims on Windows, which only start through a shell.
  const shell = windows && !command.endsWith('.exe') && command !== process.execPath;
  // cmd.exe would interpret these in an argument (a registry URL comes from
  // organization settings), so refuse them rather than run a different command.
  const unsafe = shell ? [command, ...args].find((arg) => /[&|<>^%"\r\n]/.test(arg)) : undefined;
  if (unsafe !== undefined)
    return Promise.reject(
      new WorkflowSourceError(`Refusing to run ${command}: an argument contains shell characters.`)
    );
  return new Promise((done, fail) => {
    // nosemgrep: javascript.lang.security.audit.spawn-shell-true.spawn-shell-true
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: !windows,
      shell,
    });
    let output = '';
    let settled = false;
    const finish = (result: { code: number | null; timedOut: boolean }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      done({ ...result, output });
    };
    const collect = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-64 * 1024);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const timer = setTimeout(() => {
      try {
        if (!windows && child.pid) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
      finish({ code: null, timedOut: true });
    }, options.timeoutMs);
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fail(error);
    });
    child.on('close', (code) => finish({ code, timedOut: false }));
  });
}

function hasCommand(command: string): boolean {
  try {
    execFileSync(command, ['--version'], {
      stdio: 'ignore',
      shell: process.platform === 'win32',
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * The shell's environment without EigenPal credentials. Installs run with
 * --ignore-scripts, so no package code runs; registry tokens such as
 * NPM_TOKEN and NODE_AUTH_TOKEN (read by .npmrc) are kept.
 */
function installEnv(options: CompileOptions): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(processEnv(options)))
    if (value !== undefined && !/^EIGENPAL_/i.test(name)) env[name] = value;
  // npm's own update check is a request to the registry the build does not need.
  env.npm_config_update_notifier = 'false';
  return env;
}

/**
 * For running the project's TypeScript compiler: it is a project dependency,
 * so it gets no credentials, only what Node needs to start.
 */
export function compilerEnv(options: CompileOptions = {}): Record<string, string> {
  const environment = processEnv(options);
  const env: Record<string, string> = { NODE_OPTIONS: '--max-old-space-size=4096' };
  for (const name of ['SystemRoot', 'windir', 'TMPDIR', 'TEMP', 'TMP'])
    if (environment[name]) env[name] = environment[name]!;
  return env;
}

const INSTALL_MARKER = join('node_modules', '.eigenpal-install');

/**
 * Install a workflow folder's packages exactly as locked. Any dependency,
 * including the SDK and zod, needs a committed lockfile, so every build of a
 * commit uses the same code.
 */
export async function installPackages(dir: string, options: CompileOptions = {}): Promise<void> {
  const pkgPath = join(dir, 'package.json');
  if (!existsSync(pkgPath)) return;
  const pkg = JSON.parse(await readFile(pkgPath, 'utf8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const deps = [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})];
  if (deps.length === 0) return;
  const shown = displayPath(dir);
  const lockfile = ['bun.lock', 'bun.lockb', 'package-lock.json'].find((name) =>
    existsSync(join(dir, name))
  );
  if (!lockfile)
    throw new WorkflowSourceError(
      `${shown}/package.json lists packages (${deps.join(', ')}) but has no lockfile. Run \`bun install\` or \`npm install\` there and commit bun.lock or package-lock.json, so every build uses the same versions.`
    );
  const bun = lockfile !== 'package-lock.json';
  if (bun && !hasCommand('bun'))
    throw new WorkflowSourceError(
      `${shown} is locked with ${lockfile}, but Bun is not installed. Install Bun (https://bun.sh), or replace ${lockfile} with a package-lock.json from \`npm install\`.`
    );
  const command = bun ? 'bun' : 'npm';
  // The organization's registry, CA and proxy, on top of your own .npmrc.
  const environment = installEnv(options);
  const org = await (options.registry?.() ?? Promise.resolve(null)).catch((error: unknown) => {
    if (error instanceof PackageRegistryUnavailableError)
      throw new WorkflowSourceError(`Cannot install packages in ${shown}. ${error.message}`);
    throw error;
  });
  const applied =
    org && hasRegistrySettings(org.settings)
      ? applicableRegistry(org.settings, command, environment)
      : null;

  // Skip the install when node_modules was installed from exactly this
  // package.json and lockfile, with the same registry settings.
  const fingerprint = createHash('sha256')
    .update(await readFile(pkgPath))
    .update('\0')
    .update(await readFile(join(dir, lockfile)))
    .update('\0')
    .update(JSON.stringify(applied?.settings ?? null))
    .digest('hex');
  const marker = join(dir, INSTALL_MARKER);
  if (existsSync(marker) && (await readFile(marker, 'utf8')) === fingerprint) return;

  const args = bun
    ? ['install', '--frozen-lockfile', '--ignore-scripts']
    : ['ci', '--ignore-scripts', '--no-audit', '--no-fund'];
  const scratch = applied?.settings.caBundle
    ? await mkdtemp(join(tmpdir(), 'eigenpal-npm-'))
    : undefined;
  const where = org && applied ? describeRegistry(org, applied) : undefined;
  const registryHint = where
    ? ` Packages come from ${where}. Check that the registry has them and that your .npmrc holds its credentials, or set EIGENPAL_PACKAGE_REGISTRY=off to use only your own npm configuration.`
    : ' If the registry refused the request, check its credentials (.npmrc).';
  try {
    if (where) log(options, `Installing packages in ${shown} from ${where}`);
    if (applied && applied.skippedScopes.length > 0)
      log(
        options,
        `Bun does not take scoped registries from the organization settings: add ${applied.skippedScopes.join(', ')} to bunfig.toml ([install.scopes]) or .npmrc in ${shown}.`
      );
    const registryEnv = applied
      ? await registryInstallEnv(
          applied.settings,
          scratch ? join(scratch, 'ca.pem') : '',
          environment
        )
      : {};
    // Bun also takes the default registry as a flag (the CA comes from NODE_EXTRA_CA_CERTS).
    if (applied?.settings.registry && bun) args.push('--registry', applied.settings.registry);
    const result = await run(command, args, {
      cwd: dir,
      env: { ...environment, ...registryEnv },
      timeoutMs: INSTALL_TIMEOUT_MS,
    }).catch((error: NodeJS.ErrnoException) => {
      throw new WorkflowSourceError(
        error.code === 'ENOENT'
          ? `Could not start ${command} to install packages in ${shown}: it is not on PATH.`
          : `Could not start ${command} in ${shown}: ${error.message}`
      );
    });
    if (result.timedOut)
      throw new WorkflowSourceError(
        `Installing packages in ${shown} took longer than ${INSTALL_TIMEOUT_MS / 1000} seconds and was stopped. Check your registry and network settings.${where ? registryHint : ''}`
      );
    if (result.code !== 0)
      throw new WorkflowSourceError(
        `\`${command} ${args.join(' ')}\` failed in ${shown}. If ${lockfile} is out of date, run \`${command} install\` and commit it.${registryHint}\n${result.output}`
      );
  } finally {
    if (scratch) await rm(scratch, { recursive: true, force: true });
  }
  await writeFile(marker, fingerprint);
}

/** A plugin may list files it replaced, which are then not reported as inputs. */
export type BundlePlugin = Plugin & { replaced?: Set<string> };

export interface SourceBundle {
  code: string;
  sha256: string;
  /** Absolute paths of the local source files the bundle was built from. */
  inputs: string[];
  /** For each of `inputs` (and the entry), the absolute paths of the `inputs` it imports. */
  imports: Record<string, string[]>;
  /**
   * The `inputs` loaded only by imports `with { type: 'text' | 'bytes' }`: their content is in the bundle,
   * so they are no project files a run reads (a file also imported without the attribute is not here).
   */
  assets: string[];
}

/**
 * The directory whose node_modules holds the SDK, walking up from the entry.
 * With `projectRoot`, the walk stops there: packages installed above a
 * project (a workspace's hoisted node_modules) are not the project's.
 */
export function projectSdkDir(entry: string, projectRoot?: string): string | undefined {
  const stop = projectRoot ? resolve(projectRoot) : undefined;
  let directory = dirname(resolve(entry));
  for (;;) {
    if (existsSync(join(directory, 'node_modules/@eigenpal/automations/package.json')))
      return directory;
    const parent = dirname(directory);
    if (parent === directory || directory === stop) return undefined;
    directory = parent;
  }
}

/**
 * Why `@eigenpal/automations[/<entry>]` or `zod` did not resolve. An installed SDK without the entry point is
 * older than 1.0.0 (`/runtime` and the others came with 1.0.0): say which version is there and how to upgrade,
 * since `npm install @eigenpal/automations/runtime` is not a package.
 */
function missingSdkMessage(specifier: string, projectDir: string | undefined): string {
  const sdk = '@eigenpal/automations';
  const entry = specifier.startsWith(`${sdk}/`) ? specifier.slice(sdk.length + 1) : undefined;
  if (entry && projectDir) {
    let version: string | undefined;
    try {
      version = (
        JSON.parse(readFileSync(join(projectDir, 'node_modules', sdk, 'package.json'), 'utf8')) as {
          version?: string;
        }
      ).version;
    } catch {
      // not installed: the plain message below
    }
    if (version)
      return `The installed ${sdk} ${version} has no "${entry}" entry point. This build needs SDK 1.0.0 or later: npm install ${sdk}@^1.0.0, and commit package-lock.json.`;
  }
  const name = entry ? sdk : specifier;
  return `Cannot find ${name}. Install it in your project: npm install ${name}.`;
}

/**
 * Bundle one entry with a single copy of the SDK and zod (so schema instances
 * are recognized), recording every local source file it reads.
 */
export async function bundleSource(
  entry: string,
  extraPlugins: BundlePlugin[] = [],
  options: BundleOptions = {}
): Promise<SourceBundle> {
  const projectRoot = options.projectRoot ?? findProjectRoot(entry);
  const projectDir = projectSdkDir(entry, projectRoot);
  const fallback =
    options.sdkFallback && existsSync(options.sdkFallback.entry) ? options.sdkFallback : undefined;
  if (!projectDir && !fallback) {
    const hoisted = projectRoot ? projectSdkDir(entry) : undefined;
    throw new WorkflowSourceError(
      hoisted
        ? `The SDK is installed in ${displayPath(join(hoisted, 'node_modules'))}, above the project ${displayPath(projectRoot!)}. ` +
            'A project is self-contained: install its dependencies inside the project folder, not hoisted into a workspace above it (for example `npm install --install-strategy=nested` or `bun install` run in the project, outside any workspace).'
        : 'The SDK is not installed in the project folder: run `npm install` there (package.json must list @eigenpal/automations and zod).'
    );
  }
  // Files resolved from the fallback SDK, which sits outside the project.
  const fromFallback = new Set<string>();
  // One SDK and one zod for the whole bundle, resolved from the project.
  const chosen = new Map<string, string>();
  const sdkPlugin: Plugin = {
    name: 'eigenpal-sdk',
    setup(build) {
      build.onResolve({ filter: /^(@eigenpal\/automations(\/[a-z]+)?|zod)$/ }, async (args) => {
        if (args.pluginData === 'eigenpal-sdk') return undefined;
        if (!projectDir && args.path.startsWith('@eigenpal/automations')) {
          // The fallback SDK is its sources: `@eigenpal/automations/runtime` is `runtime.ts` next to `index.ts`.
          const sub = args.path.slice('@eigenpal/automations/'.length);
          const path = sub ? join(dirname(fallback!.entry), `${sub}.ts`) : fallback!.entry;
          fromFallback.add(resolve(path));
          return { path, pluginData: SDK_FALLBACK };
        }
        // Resolve once, as an ES import, and reuse that file for require() too:
        // otherwise a CommonJS dependency would bundle a second copy of zod.
        let resolved = chosen.get(args.path);
        if (!resolved) {
          const result = await build.resolve(args.path, {
            kind: 'import-statement',
            resolveDir: projectDir ?? fallback!.resolveDir,
            pluginData: 'eigenpal-sdk',
          });
          if (result.errors.length > 0)
            return { errors: [{ text: missingSdkMessage(args.path, projectDir) }] };
          resolved = result.path;
          chosen.set(args.path, resolved);
        }
        if (!projectDir) fromFallback.add(resolve(resolved));
        return { path: resolved, ...(projectDir ? {} : { pluginData: SDK_FALLBACK }) };
      });
      build.onLoad({ filter: /\.node$/ }, (args) => ({
        errors: [
          {
            text: `${displayPath(args.path)} is a native addon. Code steps run in a sandbox without native addons: use a pure-JavaScript package instead.`,
          },
        ],
      }));
    },
  };
  // The bundler follows tsconfig `extends` itself: nothing outside the project may be read.
  if (projectRoot) await assertTsconfigsInsideProject(projectRoot);
  const { build: esbuild } = await import('esbuild');
  let result;
  try {
    result = await esbuild({
      entryPoints: [entry],
      absWorkingDir: dirname(entry),
      bundle: true,
      write: false,
      metafile: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      logLevel: 'silent',
      // esbuild looks for the nearest tsconfig.json with no upper bound. A
      // project with none of its own must not pick one up from the folders
      // above it (on a build server only the project is checked out).
      ...(projectRoot &&
      !['tsconfig.json', 'jsconfig.json'].some((name) => existsSync(join(projectRoot, name)))
        ? { tsconfigRaw: '{}' }
        : {}),
      ...(options.sourceRoot !== undefined
        ? { sourcemap: 'inline' as const, sourcesContent: false, sourceRoot: options.sourceRoot }
        : {}),
      ...(options.agentSandbox
        ? {
            supported: { 'top-level-await': false, 'import-meta': false },
            logOverride: {
              'unsupported-dynamic-import': 'error' as const,
              'unsupported-require-call': 'error' as const,
              'empty-import-meta': 'error' as const,
            },
          }
        : {
            // CommonJS packages inside an ES module bundle still call require().
            banner: {
              js: "import { createRequire as __eigenpalCreateRequire } from 'node:module'; const require = __eigenpalCreateRequire(import.meta.url);",
            },
          }),
      plugins: [
        ...(projectRoot
          ? [
              projectFilePlugin(projectRoot, options.projectFileModule),
              devDependencyImportPlugin(projectRoot),
              projectBoundaryPlugin(projectRoot, SDK_FALLBACK),
            ]
          : []),
        ...extraPlugins.map(({ name, setup }) => ({ name, setup })),
        sdkPlugin,
      ],
    });
  } catch (err) {
    const errors = (err as { errors?: Message[] }).errors?.map((message) =>
      message.location
        ? {
            ...message,
            location: { ...message.location, file: resolve(dirname(entry), message.location.file) },
          }
        : message
    );
    throw new WorkflowSourceError(
      errors?.length ? formatBuildMessages(errors) : `Could not bundle ${entry}: ${String(err)}`,
      (errors ?? []).map((message) => ({
        message: message.text,
        ...(message.location?.file
          ? {
              file: message.location.file,
              line: message.location.line,
              column: message.location.column + 1,
            }
          : {}),
      }))
    );
  }
  if (projectRoot)
    assertBundleInsideProject(result.metafile, dirname(entry), projectRoot, fromFallback);
  const sdkRoot = fallback ? dirname(dirname(fallback.entry)) + sep : undefined;
  let code = stablePaths(
    result.outputFiles[0]!.text,
    Object.keys(result.metafile.inputs),
    dirname(entry),
    projectRoot ?? dirname(entry),
    sdkRoot
  );
  const maxBytes = options.maxBytes ?? SANDBOX_BUNDLE_MAX_BYTES;
  if (options.sourceRoot !== undefined && Buffer.byteLength(code) > maxBytes) {
    const withoutMap = code.replace(INLINE_SOURCE_MAP, '');
    if (withoutMap !== code) {
      warn(
        options,
        `${displayPath(entry)}: the bundle is too large to carry a source map, so failing steps report bundle lines instead of your source.`
      );
      code = withoutMap;
    }
  }
  const sha256 = createHash('sha256').update(code).digest('hex');
  const inputFile = (input: string) => resolve(dirname(entry), metafileInputPath(input));
  const inputs = Object.keys(result.metafile.inputs)
    .map(inputFile)
    .filter(
      (path) => !path.split(sep).includes('node_modules') && !(sdkRoot && path.startsWith(sdkRoot))
    )
    .filter((path) => existsSync(path))
    // Plugins see real paths (the bundler resolves symlinks such as /var -> /private/var).
    .filter((path) => !extraPlugins.some((plugin) => plugin.replaced?.has(realpathSync(path))));
  const local = new Set(inputs);
  const imports: Record<string, string[]> = {};
  for (const [input, meta] of Object.entries(result.metafile.inputs)) {
    const from = inputFile(input);
    if (from !== resolve(entry) && !local.has(from)) continue;
    imports[from] = [
      ...new Set([
        ...(imports[from] ?? []),
        ...meta.imports
          .filter((i) => !i.external)
          .map((i) => inputFile(i.path))
          .filter((path) => local.has(path) && path !== from),
      ]),
    ].sort();
  }
  // A file imported both ways is a project file, not an asset.
  const typed = (meta: unknown) => !!(meta as { with?: Record<string, string> }).with?.type;
  const plain = new Set(
    Object.entries(result.metafile.inputs)
      .filter(([, meta]) => !typed(meta))
      .map(([input]) => inputFile(input))
  );
  const assets = [
    ...new Set(
      Object.entries(result.metafile.inputs)
        .filter(([, meta]) => typed(meta))
        .map(([input]) => inputFile(input))
        .filter((path) => local.has(path) && !plain.has(path))
    ),
  ].sort();
  return { code, sha256, inputs: [...local].sort(), imports, assets };
}

/**
 * esbuild names every module by its path from the working directory: in `// <path>` comments, CommonJS
 * wrapper keys and the source map. For a file outside the project (the fallback SDK and its packages) that
 * path climbs out to the checkout (`../../../Users/<user>/...`), so the bytes, and the sha256, would depend on
 * where the build ran. Such a file is named from a stable point instead: `node_modules/<package>/...` from
 * its last node_modules folder, or `@eigenpal/automations/...` inside the fallback SDK. Names inside the
 * project are already stable and stay as esbuild wrote them. Only names change, never code or line breaks,
 * so behaviour and source-mapped lines stay as they were.
 */
function stablePaths(
  code: string,
  inputs: string[],
  workingDir: string,
  projectRoot: string,
  sdkRoot: string | undefined
): string {
  const root = resolve(projectRoot) + sep;
  const renamed = new Map<string, string>();
  for (const input of inputs) {
    if (!input.startsWith('../')) continue;
    const absolute = resolve(workingDir, input);
    if (absolute.startsWith(root)) continue;
    const parts = absolute.split(sep);
    const modules = parts.lastIndexOf('node_modules');
    const name =
      modules >= 0
        ? parts.slice(modules).join('/')
        : sdkRoot && absolute.startsWith(sdkRoot)
          ? `@eigenpal/automations/${absolute.slice(sdkRoot.length).split(sep).join('/')}`
          : undefined;
    if (name) renamed.set(input, name);
  }
  if (renamed.size === 0) return code;
  const names = [...renamed.keys()]
    .sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  // A module name follows `// ` (its comment line) or a quote (a CommonJS or ESM wrapper key).
  const pattern = new RegExp(`(?<=// |")(?:${names.join('|')})(?=\n|")`, 'g');
  const map = INLINE_SOURCE_MAP.exec(code);
  let body = map ? code.slice(0, map.index) : code;
  body = body.replace(pattern, (name) => renamed.get(name)!);
  if (!map) return body;
  const prefix = map[0].slice(0, map[0].indexOf('base64,') + 'base64,'.length);
  const parsed = JSON.parse(
    Buffer.from(map[0].slice(prefix.length).trim(), 'base64').toString('utf8')
  ) as { sources?: string[] };
  parsed.sources = parsed.sources?.map((source) => renamed.get(source) ?? source);
  return `${body}${prefix}${Buffer.from(JSON.stringify(parsed)).toString('base64')}\n`;
}

type BuildMessageLike = {
  text?: string;
  message?: string;
  location?: { file?: string; line?: number; column?: number; lineText?: string } | null;
  position?: { file?: string; line?: number; column?: number; lineText?: string } | null;
};

export { displayPath };

/**
 * Compiler messages as `file:line:col  message`, the source line and a caret,
 * so an editor can jump to the spot.
 */
export function formatBuildMessages(messages: readonly unknown[]): string {
  return messages
    .map((raw) => {
      const msg = raw as BuildMessageLike;
      const text = msg.text ?? msg.message ?? String(raw);
      const pos = msg.location ?? msg.position;
      if (!pos?.file) return text;
      const lines = [`${displayPath(pos.file)}:${pos.line ?? 0}:${(pos.column ?? 0) + 1}  ${text}`];
      if (pos.lineText !== undefined) {
        lines.push(`  ${pos.lineText}`, `  ${' '.repeat(pos.column ?? 0)}^`);
      }
      return lines.join('\n');
    })
    .join('\n');
}

/**
 * In a workflow bundle, any `<path>/agent.ts` of the same project becomes a
 * reference named as discovery names it (its folder's name): the workflow
 * carries none of the agent's code. Types still come from the real module.
 */
export function agentReferencePlugin(repoRoot: string): BundlePlugin {
  const root = resolve(repoRoot);
  // Compare real paths: the bundler resolves symlinks (e.g. /var -> /private/var).
  const roots = [...new Set([root, existsSync(root) ? realpathSync(root) : root])].map(
    (dir) => `${dir}/`
  );
  const replaced = new Set<string>();
  return {
    name: 'eigenpal-agent-references',
    replaced,
    setup(build) {
      build.onLoad({ filter: /\/agent\.(ts|tsx|mts|js|mjs)$/ }, (args) => {
        const base = roots.find((dir) => args.path.startsWith(dir));
        if (!base) return undefined;
        const dir = args.path.slice(base.length).replace(/\/?agent\.[a-z]+$/, '');
        if (!dir || dir.split('/').some((part) => part === 'node_modules' || part.startsWith('.')))
          return undefined;
        const name = automationName(dir);
        replaced.add(args.path);
        return {
          contents: `export default Object.freeze({ kind: 'agent', ${JSON.stringify(AGENT_REF_KEY)}: ${JSON.stringify(name)} });`,
          loader: 'js',
        };
      });
    },
  };
}

/**
 * In a bundle, an imported non-code file of the project (`import offerLetter from './offer-letter.docx'`,
 * `PROJECT_FILE_EXTENSIONS`) becomes the reference a step takes: `Object.freeze({ kind: 'file', path })`, its
 * project-relative path; a skill's `SKILL.md` becomes `{ kind: 'skill', path }`, its folder. A run reads the
 * file from its own build, so no file content enters the bundle. The file stays an input of the bundle, so the
 * import graph reaches it (the build stores it and a change to it is a change to the workflow). An import with
 * `with { type: 'text' }` or `'bytes'` keeps its own meaning.
 */
export function projectFilePlugin(
  projectRoot: string,
  moduleOf: NonNullable<BundleOptions['projectFileModule']> = (path) =>
    `export default Object.freeze(${JSON.stringify(projectFileReferenceOf(path))});`
): Plugin {
  const root = resolve(projectRoot);
  const roots = [...new Set([root, existsSync(root) ? realpathSync(root) : root])].map(
    (dir) => `${dir}${sep}`
  );
  return {
    name: 'eigenpal-project-files',
    setup(build) {
      build.onLoad({ filter: /\.(docx|xlsx|pdf|md|txt|csv)$/i }, (args) => {
        if (args.with?.type) return undefined;
        const base = roots.find((dir) => args.path.startsWith(dir));
        if (!base) return undefined;
        const path = args.path.slice(base.length).split(sep).join('/');
        if (!isProjectFileImport(path) || path.split('/').includes('node_modules'))
          return undefined;
        return { contents: moduleOf(path), loader: 'js', resolveDir: projectRoot };
      });
    },
  };
}

/** Import a bundle's module (from a scratch file) and return its exports. */
export async function importBundle(code: string): Promise<Record<string, unknown>> {
  const scratch = await mkdtemp(join(tmpdir(), 'eigenpal-src-'));
  try {
    const bundlePath = join(scratch, 'bundle.mjs');
    await writeFile(bundlePath, code);
    return (await import(pathToFileURL(bundlePath).href)) as Record<string, unknown>;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/**
 * Runs in a separate process with an empty environment: imports the bundle,
 * checks it exports a workflow and compiles it. Written to a scratch file so
 * it runs the same way under Node and Bun.
 */
const ACCESS_DENIED =
  "reads files, starts processes or loads native code at module top level, which the CLI does not allow while building. Move that work into a step's execute";

const EVALUATOR = `
const ACCESS_DENIED = ${JSON.stringify(ACCESS_DENIED)};
import { readFile, writeFile } from 'node:fs/promises';
// Imported, not the global: the agents' mode takes Node's globals away.
import process from 'node:process';
import { pathToFileURL } from 'node:url';
const [mode, bundlePath, resultPath, sha256, name] = process.argv.slice(2);
const report = (value) => writeFile(resultPath, JSON.stringify(value));
try {
  // Error stacks then name the author's file and line.
  if (mode === 'agents' || mode === 'project') process.setSourceMapsEnabled?.(true);
  const mod = await import(pathToFileURL(bundlePath).href);
  const wf = mod.default;
  if (mode === 'data') {
    await report({ ok: true, value: wf ?? null });
  } else if (mode === 'project') {
    // An SDK 1.0.0 project bundle: the manifest of every workflow it holds.
    await report({ ok: true, value: mod.describeProject(mod.workflows) });
  } else if (mode === 'agents') {
    await report({ ok: true, value: await mod.compileAgents() });
  } else if (wf && wf.kind === 'workflow' && typeof wf.compile !== 'function') {
    await report({ ok: false, message: 'This workflow is written for SDK 1.0.0, which is not compiled to a definition: check it with eigenpal check; the server builds it when you push.' });
  } else if (!wf || wf.kind !== 'workflow') {
    await report({ ok: true, kind: wf?.kind });
  } else if (wf.id && wf.id !== name) {
    await report({ ok: true, kind: wf.kind, id: wf.id });
  } else {
    const code = await readFile(bundlePath, 'utf8');
    const { definition, customSteps, deprecatedSteps } = wf.compile({ bundle: { code, sha256 }, name });
    await report({ ok: true, kind: wf.kind, id: name, definition, customSteps, deprecatedSteps });
  }
} catch (error) {
  const message =
    error?.code === 'ERR_ACCESS_DENIED'
      ? \`\${ACCESS_DENIED} (\${error.permission ?? 'access'}\${error.resource ? ': ' + error.resource : ''})\`
      : error instanceof Error ? error.message : String(error);
  const sourceToken = typeof error?.sourceToken === 'string' ? error.sourceToken : undefined;
  await report({ ok: false, message, sourceToken, stack: String(error?.stack ?? '') });
}
process.exit(0);
`;

interface EvaluatorRuntime {
  command: string;
  bun: boolean;
  /** Node's permission model flag, when this Node has one. */
  permissionFlag?: '--permission' | '--experimental-permission';
}

/** Node's flag that limits file access, child processes and native addons, by version. */
export function permissionFlag(version: string): EvaluatorRuntime['permissionFlag'] {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  if (major > 23 || (major === 23 && minor >= 5) || (major === 22 && minor >= 13))
    return '--permission';
  // Node 22 is the floor (the SDK requires it); 22.0 to 22.12 and 23.0 to 23.4 call it experimental.
  if (major >= 22) return '--experimental-permission';
  return undefined;
}

let cachedRuntime: EvaluatorRuntime | undefined;
let warnedUnrestricted = false;

/**
 * Workflow modules are evaluated with Node and its permission model, so code
 * that runs at import time can read and write only a scratch folder: not the
 * CLI's credentials file, the parent process or the rest of the disk. Under
 * Bun (the monorepo), Node is used when it is installed; otherwise Bun runs
 * the evaluator with an empty environment only.
 */
function evaluatorRuntime(): EvaluatorRuntime {
  if (cachedRuntime) return cachedRuntime;
  if (!process.versions.bun) {
    cachedRuntime = {
      command: process.execPath,
      bun: false,
      permissionFlag: permissionFlag(process.versions.node),
    };
    return cachedRuntime;
  }
  try {
    // The evaluator starts with no PATH, so use Node's absolute path.
    const [version = '', command = ''] = execFileSync(
      'node',
      ['-p', 'process.versions.node + "\\n" + process.execPath'],
      { encoding: 'utf8', shell: process.platform === 'win32' }
    )
      .trim()
      .split('\n');
    const flag = permissionFlag(version);
    if (flag && command) return (cachedRuntime = { command, bun: false, permissionFlag: flag });
  } catch {
    // No Node on PATH.
  }
  return (cachedRuntime = { command: process.execPath, bun: true });
}

type Evaluation =
  | {
      ok: true;
      kind?: string;
      id?: string | null;
      definition?: Record<string, unknown>;
      customSteps?: string[];
      deprecatedSteps?: CompiledFolder['deprecatedSteps'];
      /** The default export, in `data` mode. */
      value?: unknown;
    }
  | {
      ok: false;
      message: string;
      /** Text in workflow.ts where the problem is declared, when the compiler knows it. */
      sourceToken?: string;
      /** The error's stack; it names the author's files when the bundle carries a source map. */
      stack?: string;
    };

/** A project bundle that threw while it was loaded, before anything says which file did. */
export class ProjectLoadError extends WorkflowSourceError {
  constructor(
    message: string,
    readonly loadStack: string
  ) {
    super(message);
  }
}

/**
 * Evaluate a bundle outside this process, with no environment variables, so
 * code in the project or its dependencies cannot read the CLI's credentials.
 * `workflow` mode compiles the default-exported workflow; `data` mode returns
 * the default export as JSON (for configuration files).
 */
async function evaluateBundle(
  options: CompileOptions,
  mode: EvaluationMode,
  code: string,
  sha256 = '',
  name = ''
): Promise<Evaluation> {
  const evaluate = options.evaluate ?? evaluateLocally(options);
  const run = await evaluate({
    evaluator: EVALUATOR,
    bundle: code,
    mode,
    sha256,
    name,
    timeoutMs: EVALUATE_TIMEOUT_MS,
  });
  const what = {
    data: 'the file',
    project: 'the project bundle',
    agents: 'the agents',
    workflow: 'the workflow',
  }[mode];
  if (run.timedOut)
    throw new WorkflowSourceError(
      `Evaluating ${what} took longer than ${EVALUATE_TIMEOUT_MS / 1000} seconds. Move slow work (network calls, large files) out of module top level${mode === 'agents' ? '' : ' and into a step'}.`
    );
  if (run.result === null && /ERR_ACCESS_DENIED/.test(run.output))
    throw new WorkflowSourceError(
      `${what[0]!.toUpperCase()}${what.slice(1)} ${ACCESS_DENIED}.\n${run.output}`
    );
  if (run.result === null)
    throw new WorkflowSourceError(`Evaluating ${what} failed:\n${run.output}`);
  try {
    return JSON.parse(run.result) as Evaluation;
  } catch {
    throw new WorkflowSourceError(`Evaluating ${what} failed: it returned no readable result.`);
  }
}

/** Evaluate in a local child process with no environment, under Node's permission model when available. */
function evaluateLocally(options: CompileOptions): BundleEvaluator {
  return async ({ evaluator, bundle, mode, sha256, name, timeoutMs }) => {
    // Real path: Node's permission checks do not follow symlinks such as /var -> /private/var.
    const scratch = realpathSync(await mkdtemp(join(tmpdir(), 'eigenpal-wf-')));
    try {
      const bundlePath = join(scratch, 'bundle.mjs');
      const evaluatorPath = join(scratch, 'evaluate.mjs');
      const resultPath = join(scratch, 'result.json');
      await writeFile(bundlePath, bundle);
      await writeFile(evaluatorPath, evaluator);
      const environment = processEnv(options);
      // Windows cannot start a process without these; they hold no secrets.
      const env: Record<string, string> = {};
      for (const key of ['SystemRoot', 'windir'])
        if (environment[key]) env[key] = environment[key]!;
      const runtime = evaluatorRuntime();
      if (!runtime.permissionFlag && !warnedUnrestricted) {
        warnedUnrestricted = true;
        warn(
          options,
          'Node 22 or later is not on PATH, so workflow modules are evaluated without a file-system restriction (only the environment is empty). Install Node 22 or later to build with import-time code limited to a scratch folder.'
        );
      }
      const guard = runtime.permissionFlag
        ? [runtime.permissionFlag, `--allow-fs-read=${scratch}`, `--allow-fs-write=${scratch}`]
        : runtime.bun
          ? ['--no-install']
          : [];
      const result = await run(
        runtime.command,
        [...guard, evaluatorPath, mode, bundlePath, resultPath, sha256, name],
        { cwd: scratch, env, timeoutMs }
      );
      return {
        result: existsSync(resultPath) ? await readFile(resultPath, 'utf8') : null,
        output: result.output,
        timedOut: result.timedOut,
      };
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  };
}

/** Run the `compileAgents` a generated bundle exports (compile-agents.ts), as a workflow module is loaded. */
export async function evaluateAgentsBundle(
  code: string,
  options: CompileOptions = {}
): Promise<unknown> {
  const evaluated = await evaluateBundle(options, 'agents', code);
  if (!evaluated.ok) throw new WorkflowSourceError(evaluated.message);
  return evaluated.value;
}

/**
 * The manifests of an SDK 1.0.0 project bundle, by workflow id: the bundle is loaded the way a workflow module
 * is (a separate process with no environment, under Node's permission model, or `options.evaluate`).
 */
export async function describeProjectBundle(
  code: string,
  options: CompileOptions = {}
): Promise<Record<string, unknown>> {
  const evaluated = await evaluateBundle(options, 'project', code);
  if (!evaluated.ok) throw new ProjectLoadError(evaluated.message, evaluated.stack ?? '');
  return (evaluated.value ?? {}) as Record<string, unknown>;
}

/** The default export of a configuration file, evaluated like a workflow (isolated, no environment). */
export async function evaluateDefaultExport(
  entry: string,
  options: CompileOptions = {},
  plugins: BundlePlugin[] = []
): Promise<unknown> {
  const { code } = await bundleSource(entry, plugins, options);
  const evaluated = await evaluateBundle(options, 'data', code);
  if (!evaluated.ok) throw new WorkflowSourceError(`${displayPath(entry)}: ${evaluated.message}`);
  return evaluated.value;
}

export async function compileWorkflowFolder(
  folder: string,
  options: CompileOptions = {}
): Promise<CompiledFolder> {
  const dir = resolve(folder);
  const entry = join(dir, 'workflow.ts');
  if (!existsSync(entry)) throw new WorkflowSourceError(`No workflow.ts in ${dir}`);
  const projectRoot = options.projectRoot ?? findProjectRoot(entry);
  // The identity is the folder's name (`sales/scoring` is `scoring`); discovery refuses one name twice.
  const id = basename(dir);
  if (projectRoot)
    await assertNoNestedProjects(projectRoot, {
      upperBound: options.repositoryRoot,
      cache: options.nestedProjectCache,
    });

  await (options.install ? options.install(dir) : installPackages(dir, options));

  // The workflow folder may sit at any depth in the project; without a
  // project, fall back to the old layout (`workflows/<name>/`).
  const root = projectRoot ? resolve(projectRoot) : resolve(dir, '..', '..');
  const files = await sourceFiles(dir);
  // The map must leave room for the source within one version's code limit.
  const sourceBytes = Object.values(files).reduce((sum, text) => sum + Buffer.byteLength(text), 0);
  const { code, sha256, inputs } = await bundleSource(entry, [agentReferencePlugin(root)], {
    ...options,
    projectRoot,
    sourceRoot: `${relative(root, dir).split(sep).join('/')}/`,
    maxBytes: Math.min(SANDBOX_BUNDLE_MAX_BYTES, WORKFLOW_CODE_MAX_BYTES_PER_VERSION - sourceBytes),
  });

  const evaluated = await evaluateBundle(options, 'workflow', code, sha256, id);
  if (!evaluated.ok) {
    const line = evaluated.sourceToken
      ? declarationLine(files['workflow.ts'] ?? '', evaluated.sourceToken)
      : undefined;
    if (line === undefined)
      throw new WorkflowSourceError(`${displayPath(entry)}: ${evaluated.message}`);
    throw new WorkflowSourceError(`${displayPath(entry)}:${line}: ${evaluated.message}`, [
      { message: evaluated.message, file: entry, line },
    ]);
  }
  if (evaluated.kind !== 'workflow') {
    throw new WorkflowSourceError(
      `${entry} must \`export default createWorkflow(...)...commit()\``
    );
  }
  // `id` is optional: the folder path names the workflow. When written, it must match.
  if (evaluated.id && evaluated.id !== id) {
    throw new WorkflowSourceError(
      `${entry}: workflow id "${evaluated.id}" must match its folder path "${id}"`
    );
  }
  const definition = evaluated.definition!;
  const customSteps = evaluated.customSteps ?? [];
  // The TypeScript is the workflow: it travels with the derived step graph.
  // Only the folder's own files: nothing about the machine or the clone (such
  // as its origin), so every checkout of a commit compiles to the same bytes.
  // The repository link is provenance, attached when a build goes live.
  definition.source = { language: 'typescript', files };
  // The manifest and lockfile decide which package code is bundled, so a dependency bump is a change.
  const manifests = ['package.json', 'bun.lock', 'bun.lockb', 'package-lock.json']
    .map((name) => join(dir, name))
    .filter((path) => existsSync(path));
  return {
    id,
    definition,
    customSteps,
    // Older SDKs do not report them.
    deprecatedSteps: evaluated.deprecatedSteps ?? [],
    bundleBytes: Buffer.byteLength(code),
    sha256,
    inputs: [...new Set([...inputs, ...manifests])].sort(),
  };
}

/**
 * The 1-based line of workflow.ts that declares `token` (a key such as
 * `cron` or a value such as `'cron'`), outside comments; undefined when it
 * cannot be found, for example when the value is built at run time.
 */
export function declarationLine(source: string, token: string): number | undefined {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const declared = new RegExp(`(^|[\\s{,])['"\`]?${escaped}['"\`]?\\s*:|['"\`]${escaped}['"\`]`);
  const lines = source.split('\n');
  for (let index = 0; index < lines.length; index++) {
    const code = lines[index]!.replace(/\/\/.*$/, '');
    if (declared.test(code)) return index + 1;
  }
  return undefined;
}

/**
 * The workflow folder's own source (TypeScript, package.json, lockfiles),
 * without installed packages. A symbolic link is refused: a server build
 * checks links out as plain files holding the target's path, so the folder
 * would build differently there than here.
 */
async function sourceFiles(dir: string): Promise<Record<string, string>> {
  const { readdir, stat } = await import('node:fs/promises');
  const files: Record<string, string> = {};
  const walk = async (rel: string) => {
    for (const entry of await readdir(join(dir, rel), { withFileTypes: true })) {
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      const source =
        /\.(ts|tsx|mts)$/.test(entry.name) ||
        ['package.json', 'bun.lock', 'package-lock.json'].includes(entry.name);
      const linkedFolder =
        entry.isSymbolicLink() &&
        entry.name !== 'node_modules' &&
        !entry.name.startsWith('.') &&
        (await stat(join(dir, path)).then(
          (s) => s.isDirectory(),
          () => false
        ));
      if (entry.isSymbolicLink() && (source || linkedFolder)) {
        const message = `${path} is a symbolic link. Server builds check out links as plain files, so copy the file or folder into the workflow folder instead.`;
        throw new WorkflowSourceError(`${displayPath(join(dir, path))}: ${message}`, [
          { message, file: join(dir, path) },
        ]);
      }
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && !entry.name.startsWith('.')) await walk(path);
      } else if (source) {
        files[path] = await readFile(join(dir, path), 'utf8');
      }
    }
  };
  await walk('');
  return files;
}
