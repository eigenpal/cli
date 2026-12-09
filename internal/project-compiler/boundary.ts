/**
 * A project is the folder that holds an `eigenpal.config.ts`, and it is
 * self-contained: its code imports only its own files and npm packages
 * installed inside it, and no project sits inside another. That is what lets
 * a promotion copy one folder, and "a branch changes files under the folder"
 * mean "the project changed".
 */
import type { Plugin } from 'esbuild';
// The ESM build: the package's UMD main loads its modules with a require()
// that bundlers cannot follow, so the bundled CLI could not find them.
import { parse, type ParseError } from 'jsonc-parser/lib/esm/main.js';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { devDependencyCheck, devDependencyReason, packageName } from './dev-dependencies';
import { WorkflowSourceError } from './errors';
import { displayPath, isInside } from './paths';

export const PROJECT_CONFIG = 'eigenpal.config.ts';

const RESOLVING = 'eigenpal-project-boundary';

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** The nearest folder at or above `file`'s folder with an `eigenpal.config.ts`. */
export function findProjectRoot(file: string): string | undefined {
  let directory = dirname(resolve(file));
  for (;;) {
    if (existsSync(join(directory, PROJECT_CONFIG))) return directory;
    const parent = dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}

/**
 * Refuses a project inside another one. Paths are relative to `base` (the
 * repository root, or the folder above the project without one), so the
 * message reads the same on a laptop and on a build server.
 */
function nestedProjectError(outer: string, inner: string, base: string): WorkflowSourceError {
  const at = (path: string) => {
    const rel = relative(base, path).split(sep).join('/');
    return rel ? `${rel}/` : './';
  };
  return new WorkflowSourceError(
    `${at(inner)} holds ${PROJECT_CONFIG}, so it is a project inside the project in ${at(outer)}. ` +
      `A project is self-contained: move ${at(inner)} out of ${at(outer)}, or remove one of the two ${PROJECT_CONFIG} files.`
  );
}

/** Folders that hold installed packages, build output or tools, never project code. */
const SKIPPED_FOLDERS = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  'target',
  'venv',
  'coverage',
]);

/** The nearest folder at or above `directory` that holds `.git`. */
function gitRoot(directory: string): string | undefined {
  for (let dir = directory; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return dir;
    if (dirname(dir) === dir) return undefined;
  }
}

/**
 * Per project root, every folder the last clean walk read, with its
 * modification time. Adding or removing an entry (an `eigenpal.config.ts`,
 * a new folder) changes its folder's time, so a later check reads only what
 * changed. A long-lived caller (`eigenpal dev`) keeps one to avoid re-reading
 * the whole tree on every rebuild; a one-off build passes none.
 */
export type NestedProjectCache = Map<string, Map<string, number>>;
export const nestedProjectCache = (): NestedProjectCache => new Map();
const RECENT_CHANGE_MS = 2000;

function mtime(dir: string): number | undefined {
  try {
    return statSync(dir).mtimeMs;
  } catch {
    return undefined;
  }
}

export interface NestedProjectOptions {
  /**
   * The highest folder to look in for an enclosing project. By default the
   * Git repository's root; without a repository, only the project itself
   * and its subfolders are checked.
   */
  upperBound?: string;
  /** Folders read by earlier checks, reused when unchanged; without one, the whole tree is read. */
  cache?: NestedProjectCache;
}

/**
 * Refuse a project that contains another project, or sits inside one. Looks
 * up to the Git repository's root (or `upperBound`) and down through the
 * project, skipping hidden folders, installed packages and build output.
 */
export async function assertNoNestedProjects(
  projectRoot: string,
  options: NestedProjectOptions = {}
): Promise<void> {
  const root = resolve(projectRoot);
  const top = options.upperBound ? resolve(options.upperBound) : gitRoot(root);
  const base = top && isInside(top, root) ? top : dirname(root);
  if (top && isInside(top, root)) {
    for (let directory = root; directory !== top; ) {
      directory = dirname(directory);
      if (existsSync(join(directory, PROJECT_CONFIG)))
        throw nestedProjectError(directory, root, base);
    }
  }
  const cleanWalks = options.cache;
  const previous = cleanWalks?.get(root);
  const previousChildren = new Map<string, string[]>();
  for (const dir of previous?.keys() ?? []) {
    if (dir === root) continue;
    const siblings = previousChildren.get(dirname(dir)) ?? [];
    siblings.push(dir);
    previousChildren.set(dirname(dir), siblings);
  }
  const seen = new Map<string, number>();
  const walk = async (dir: string): Promise<void> => {
    const time = mtime(dir);
    if (time === undefined) return;
    // A folder changed within the last couple of seconds is never trusted from the
    // cache: on filesystems with coarse timestamps a later change can keep the same
    // time (the same race Git's index guards against).
    seen.set(dir, Date.now() - time < RECENT_CHANGE_MS ? Number.NaN : time);
    if (previous?.get(dir) === time) {
      // Unchanged since the last clean walk: no entry was added or removed here.
      for (const child of previousChildren.get(dir) ?? []) await walk(child);
      return;
    }
    const entries = await readdir(dir, { withFileTypes: true });
    if (dir !== root && entries.some((entry) => entry.name === PROJECT_CONFIG))
      throw nestedProjectError(root, dir, base);
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || SKIPPED_FOLDERS.has(entry.name))
        continue;
      await walk(join(dir, entry.name));
    }
  };
  cleanWalks?.delete(root);
  await walk(root);
  cleanWalks?.set(root, seen);
}

/**
 * Fails the build at every import, in a file inside the project, that
 * resolves outside it. Paths are compared after symlinks and `tsconfig`
 * `paths` are followed (the bundler applies both). esbuild reports each
 * failure at the importing file, line and column. Resolutions marked with
 * `allowed` (the SDK the CLI brings when the project has none) are exempt.
 */
export function projectBoundaryPlugin(projectRoot: string, allowed?: string): Plugin {
  const root = real(projectRoot);
  return {
    name: 'eigenpal-project-boundary',
    setup(build) {
      build.onResolve({ filter: /.*/ }, async (args) => {
        // This plugin's own lookups, the entry point, and lookups other plugins start without an importer.
        if (args.pluginData === RESOLVING || args.kind === 'entry-point' || !args.importer)
          return undefined;
        if (!isInside(root, real(args.importer))) return undefined;
        const result = await build.resolve(args.path, {
          kind: args.kind,
          importer: args.importer,
          namespace: args.namespace,
          resolveDir: args.resolveDir,
          with: args.with,
          pluginData: RESOLVING,
        });
        if (result.errors.length > 0) {
          // A path that leaves the project (on a build server, only the project is checked out).
          const target = resolve(args.resolveDir, args.path);
          if (/^\.\.?(\/|\\|$)/.test(args.path) && args.resolveDir && !isInside(root, real(target)))
            return {
              errors: [
                {
                  text:
                    `"${args.path}" points outside the project ${displayPath(root)}. ` +
                    'A project imports only its own files and npm packages installed in it; publish shared code as an npm package.',
                },
              ],
            };
          // Unresolvable: let the bundler report it as usual.
          return undefined;
        }
        if (
          !result.external &&
          result.namespace === 'file' &&
          result.pluginData !== allowed &&
          !isInside(root, real(result.path))
        ) {
          return {
            errors: [
              {
                text:
                  `"${args.path}" resolves to ${displayPath(real(result.path))}, outside the project ${displayPath(root)}. ` +
                  'A project imports only its own files and npm packages installed in it; publish shared code as an npm package.',
              },
            ],
          };
        }
        return {
          path: result.path,
          external: result.external,
          namespace: result.namespace,
          suffix: result.suffix,
          sideEffects: result.sideEffects,
          pluginData: result.pluginData,
        };
      });
    },
  };
}

/** Project files that may import devDependencies: tests never run as steps. */
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;

/** What to write when only a package's types are imported. */
const TYPE_ONLY_HINT = 'If only its types are used, import them with `import type`.';

/**
 * Fails the build at every bare import, in a project file (not a `*.test.ts`),
 * of a package the server build leaves out: one listed in devDependencies
 * (also next to dependencies or peerDependencies) or one only devDependencies
 * need (see dev-dependencies.ts). Steps, evals and the definition are built
 * from what `npm ci --omit=dev` installs, so such an import would compile on
 * a laptop, where devDependencies are installed, and nowhere else.
 * Type-only imports never reach the bundler, except under
 * `verbatimModuleSyntax`, where `import { type X }` stays a side-effect import.
 */
export function devDependencyImportPlugin(projectRoot: string): Plugin {
  const root = real(projectRoot);
  const devOnly = devDependencyCheck(root);
  return {
    name: 'eigenpal-dev-dependencies',
    setup(build) {
      // Bare specifiers only (esbuild filters have no lookahead: the rest is checked below).
      build.onResolve({ filter: /^[^./]/ }, (args) => {
        if (args.pluginData === RESOLVING || args.kind === 'entry-point' || !args.importer)
          return undefined;
        if (args.path.startsWith('node:') || isBuiltin(args.path) || /^[a-zA-Z]:/.test(args.path))
          return undefined;
        const importer = real(args.importer);
        if (!isInside(root, importer) || TEST_FILE.test(importer)) return undefined;
        if (relative(root, importer).split(sep).includes('node_modules')) return undefined;
        const name = packageName(args.path);
        const dev = devOnly(dirname(importer), name);
        if (!dev) return undefined;
        return {
          errors: [
            {
              text: `${name} is imported here but ${devDependencyReason(dev)}. Steps run with dependencies only: run \`npm install ${name}\`. ${TYPE_ONLY_HINT}`,
            },
          ],
        };
      });
    },
  };
}

/**
 * A metafile input's path. When one file is imported both plainly and `with { type: 'text' }`, the bundler keeps
 * two inputs and names the second `<path> with { type: 'text' }`: the same file.
 */
export function metafileInputPath(input: string): string {
  return input.replace(/ with \{[^{}]*\}$/, '');
}

/** A metafile input path in the file namespace, as an absolute path (others are `namespace:path`). */
function metafileFile(input: string, workingDir: string): string | undefined {
  if (/^[a-z][\w-]+:/i.test(input)) return undefined;
  return resolve(workingDir, metafileInputPath(input));
}

/**
 * Whether a template-literal import, which the metafile records as a glob
 * relative to the importing file (`../shared/**` then `/*.ts`), matches `path`.
 */
function globMatches(pattern: string, path: string, importerDir: string): boolean {
  const absolute = resolve(importerDir, pattern);
  const source = absolute
    .split(/(\*\*\/|\*)/)
    .map((part) =>
      part === '**/'
        ? '(?:.*/)?'
        : part === '*'
          ? '[^/]*'
          : part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    )
    .join('');
  return new RegExp(`^${source}$`).test(path);
}

/**
 * Every file in the bundle must sit inside the project, after symlinks. The
 * boundary plugin reports most imports at their line, but esbuild expands a
 * template-literal `import()` or `require()` into the files it can match
 * without asking plugins, so the finished bundle is checked too. Files the
 * fallback SDK brought (and everything they import) are exempt.
 */
export function assertBundleInsideProject(
  metafile: { inputs: Record<string, { imports: Array<{ path: string; external?: boolean }> }> },
  workingDir: string,
  projectRoot: string,
  exempt: Set<string>
): void {
  const root = real(projectRoot);
  const absolute = new Map<string, string>();
  for (const input of Object.keys(metafile.inputs)) {
    const file = metafileFile(input, workingDir);
    if (file) absolute.set(input, file);
  }
  // The fallback SDK's files and what they import.
  const allowed = new Set<string>();
  const exemptReal = new Set([...exempt].map(real));
  const queue = [...absolute]
    .filter(([, file]) => exemptReal.has(real(file)))
    .map(([input]) => input);
  while (queue.length > 0) {
    const input = queue.pop()!;
    if (allowed.has(input)) continue;
    allowed.add(input);
    for (const edge of metafile.inputs[input]?.imports ?? [])
      if (!edge.external && metafile.inputs[edge.path]) queue.push(edge.path);
  }
  const problems: string[] = [];
  for (const [input, file] of absolute) {
    if (allowed.has(input)) continue;
    const path = real(file);
    if (isInside(root, path)) continue;
    const importers = Object.entries(metafile.inputs)
      .filter(([importer, meta]) =>
        meta.imports.some((edge) =>
          edge.path.includes('*')
            ? globMatches(edge.path, file, dirname(absolute.get(importer) ?? workingDir))
            : edge.path === input
        )
      )
      .map(([importer]) => displayPath(absolute.get(importer) ?? importer));
    problems.push(
      `${importers.length > 0 ? importers.join(', ') : 'The bundle'} loads ${displayPath(path)}, outside the project ${displayPath(root)}.`
    );
  }
  if (problems.length > 0)
    throw new WorkflowSourceError(
      `${problems.join('\n')}\nA project imports only its own files and npm packages installed in it; publish shared code as an npm package. ` +
        'An import() or require() with a template literal loads every file its pattern matches, so keep such patterns inside the project.'
    );
}

/** Config files the bundler reads on its own, or that one of them extends. */
const TSCONFIG_NAME = /^(?:tsconfig(?:\..*)?\.json|jsconfig\.json)$/;
/** The two the bundler finds by itself; inside installed packages only these matter. */
const DISCOVERED_TSCONFIG = /^(?:tsconfig|jsconfig)\.json$/;

/** JSON with comments and trailing commas (what tsconfig allows), or undefined. */
function parseJsonc(text: string): unknown {
  const errors: ParseError[] = [];
  const value: unknown = parse(text, errors, { allowTrailingComma: true });
  return errors.length > 0 ? undefined : value;
}

/**
 * Where an `extends` entry of the config in `dir` points, as TypeScript and
 * esbuild resolve it: a path relative to the config (or absolute), or a
 * package found in the nearest `node_modules`. A package that is not
 * installed inside the project resolves outside it, since the lookup would
 * go on to the folders above the project.
 */
function resolveExtends(root: string, dir: string, spec: string): string | null {
  const candidates = (base: string) => {
    const found = [base, `${base}.json`, join(base, 'tsconfig.json')];
    const pkg = join(base, 'package.json');
    if (existsSync(pkg)) {
      const field = (parseJsonc(readFileSync(pkg, 'utf8')) as { tsconfig?: unknown })?.tsconfig;
      if (typeof field === 'string') found.unshift(join(base, field));
    }
    return found.find((path) => existsSync(path) && statSync(path).isFile());
  };
  if (isAbsolute(spec) || /^[a-zA-Z]:[\\/]/.test(spec) || spec.startsWith('.'))
    return candidates(resolve(dir, spec)) ?? resolve(dir, spec);
  for (let directory = dir; isInside(root, directory); directory = dirname(directory)) {
    const found = candidates(join(directory, 'node_modules', spec));
    if (found) return found;
    if (directory === root) break;
  }
  return null;
}

/** Every tsconfig/jsconfig in the project: any name in its own folders, the discovered ones in installed packages. */
async function findTsconfigs(dir: string, inPackages: boolean, found: string[]): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (entry.name === '.git') continue;
      await findTsconfigs(
        join(dir, entry.name),
        inPackages || entry.name === 'node_modules',
        found
      );
    } else if ((inPackages ? DISCOVERED_TSCONFIG : TSCONFIG_NAME).test(entry.name))
      found.push(join(dir, entry.name));
  }
}

/**
 * Refuse a project whose tsconfig.json or jsconfig.json (or one they extend)
 * `extends` a file outside the project. The bundler reads extended configs
 * itself, without asking plugins, so on a build server an `extends` could
 * otherwise make it read a host file. Package-style `extends` must be
 * installed inside the project, as a dependency: the bundler reads the
 * config, and the server build installs dependencies only
 * (`npm ci --omit=dev`), so a devDependency there fails on a laptop too.
 */
export async function assertTsconfigsInsideProject(projectRoot: string): Promise<void> {
  const root = real(projectRoot);
  const devOnly = devDependencyCheck(root);
  // Files are found under the real path; errors name them under the caller's
  // (on macOS the temporary folder /var is /private/var).
  const named = (file: string) =>
    isInside(root, file) ? join(resolve(projectRoot), relative(root, file)) : file;
  const queue: string[] = [];
  await findTsconfigs(root, false, queue);
  const checked = new Set<string>();
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (checked.has(file)) continue;
    checked.add(file);
    let parsed: unknown;
    try {
      parsed = parseJsonc(readFileSync(file, 'utf8'));
    } catch {
      continue; // Gone or unreadable: the bundler cannot read it either.
    }
    if (parsed === undefined)
      throw new WorkflowSourceError(`${displayPath(named(file))} is not valid JSON.`, [
        { message: 'This file is not valid JSON.', file: named(file) },
      ]);
    const raw = (parsed as { extends?: unknown } | null)?.extends;
    const specs = typeof raw === 'string' ? [raw] : Array.isArray(raw) ? raw : [];
    for (const spec of specs) {
      if (typeof spec !== 'string') continue;
      const own = !relative(root, file).split(sep).includes('node_modules');
      const relativeSpec = isAbsolute(spec) || /^[a-zA-Z]:[\\/]/.test(spec) || spec.startsWith('.');
      // Before resolving: on the server the package is not installed at all.
      const dev = own && !relativeSpec ? devOnly(dirname(file), packageName(spec)) : null;
      if (dev) {
        const name = packageName(spec);
        const message =
          `"extends": "${spec}" in ${displayPath(named(file))} reads ${name}, which is ${devDependencyReason(dev)}. ` +
          `The build reads tsconfig.json with dependencies only: run \`npm install ${name}\`.`;
        throw new WorkflowSourceError(message, [{ message, file: named(file) }]);
      }
      const target = resolveExtends(root, dirname(file), spec);
      if (target === null || !isInside(root, real(target))) {
        const where =
          target === null ? 'a package not installed in the project' : displayPath(real(target));
        const message =
          `"extends": "${spec}" in ${displayPath(named(file))} resolves to ${where}, outside the project ${displayPath(resolve(projectRoot))}. ` +
          'A project is self-contained: extend a config inside the project folder or one installed in its node_modules.';
        throw new WorkflowSourceError(message, [{ message, file: named(file) }]);
      }
      queue.push(real(target));
    }
  }
}
