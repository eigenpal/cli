/**
 * Type checking a project with its own TypeScript compiler, shared by
 * `eigenpal check` (tsc in a local process) and the server build (tsc in the
 * code sandbox): the same arguments, the same config for a project without a
 * tsconfig.json, and the same reading of tsc's output. The caller supplies
 * `run`, which starts tsc with the arguments it is given.
 */
import { readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';

/** One problem tsc reported. */
export interface TypeDiagnostic {
  /** `TS2322`, or `EP_TYPESCRIPT` for output tsc did not tie to a file. */
  code: string;
  message: string;
  /** Relative to the folder tsc ran in. */
  file?: string;
  line?: number;
  /** 1-based. */
  column?: number;
}

/** What one tsc run printed, and how it ended. */
export interface TscRun {
  /** tsc's exit status; null when it did not exit on its own. */
  status: number | null;
  /** stdout and stderr. */
  output: string;
  /** Why tsc could not start or finish, when it did not. */
  error?: unknown;
}

/** A project's tsc is its own: the build never brings one. */
export const NEEDS_TYPESCRIPT =
  'Type checking needs typescript: run `npm install -D typescript` and commit package-lock.json.';

/**
 * True when the project at `root` locks typescript at its root: in
 * package-lock.json (what the server installs from), or in bun.lock locally.
 */
export async function locksTypescript(root: string): Promise<boolean> {
  const npm = await readFile(join(root, 'package-lock.json'), 'utf8')
    .then((text) => JSON.parse(text) as Record<string, Record<string, unknown> | undefined>)
    .catch(() => null);
  if (npm)
    return Boolean(npm.packages?.['node_modules/typescript'] ?? npm.dependencies?.typescript);
  const bun = await readFile(join(root, 'bun.lock'), 'utf8').catch(() => '');
  return /"typescript":\s*\[\s*"typescript@/.test(bun);
}

/** Files a project is type checked from: TypeScript sources and declarations. */
export const TYPESCRIPT_FILE = /\.(?:[cm]?ts|tsx)$/;

/**
 * tsc's arguments: check the project `tsconfig` describes, without emitting
 * anything. Strictness is the config's: a project's own tsconfig.json decides
 * it, and the fallback config is strict.
 */
export function tscArgs(tsconfig: string): string[] {
  return ['--project', tsconfig, '--noEmit', '--pretty', 'false'];
}

/**
 * The config a project without a tsconfig.json is checked with: every
 * TypeScript file in `files` (paths relative to the config, or absolute),
 * strict, resolved like the bundler resolves them. `paths` maps packages the
 * project does not install (the CLI's own SDK and zod).
 */
export function fallbackTsconfig(
  files: readonly string[],
  paths?: Record<string, string[]>
): string {
  return JSON.stringify({
    compilerOptions: {
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'Bundler',
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      allowImportingTsExtensions: true,
      types: [],
      ...(paths ? { paths } : {}),
    },
    files,
  });
}

/** tsc's `--pretty false` output as diagnostics, with files relative to `root` (the folder tsc ran in). */
export function parseTscOutput(output: string, root: string): TypeDiagnostic[] {
  const diagnostics: TypeDiagnostic[] = [];
  let previous: TypeDiagnostic | undefined;
  // tsc on Windows ends lines with CRLF.
  for (const message of output.split(/\r?\n/).filter(Boolean)) {
    const match = /^(.*?)\((\d+),(\d+)\): error (TS\d+): (.*)$/.exec(message);
    // tsc indents the rest of a chained message ("Type 'A' is not
    // assignable to type 'B'.") below its first line: one diagnostic.
    if (!match && previous && /^\s/.test(message)) {
      previous.message += `\n${message}`;
      continue;
    }
    previous = match
      ? {
          code: match[4]!,
          message: match[5]!,
          file: relative(root, resolve(root, match[1]!)),
          line: Number(match[2]),
          column: Number(match[3]),
        }
      : { code: 'EP_TYPESCRIPT', message };
    diagnostics.push(previous);
  }
  return diagnostics;
}

/**
 * Run tsc once on the project `tsconfig` describes, through `run`, from
 * `root`. Passes when tsc exits with 0; otherwise every line of its output is
 * a diagnostic (never filtered to entry files: imported modules are part of
 * the contract).
 */
export async function typecheck(input: {
  tsconfig: string;
  root: string;
  run: (args: string[]) => TscRun | Promise<TscRun>;
}): Promise<{ ok: boolean; diagnostics: TypeDiagnostic[] }> {
  const result = await input.run(tscArgs(input.tsconfig));
  if (result.status === 0) return { ok: true, diagnostics: [] };
  const output = result.output.trim();
  const diagnostics = parseTscOutput(output, input.root);
  if (!output) {
    const error = result.error ?? 'TypeScript exited without diagnostics';
    diagnostics.push({
      code: 'EP_TYPESCRIPT',
      message: error instanceof Error ? error.message : String(error),
    });
  }
  return { ok: false, diagnostics };
}
