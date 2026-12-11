/**
 * The project's own dependencies (package.json): whether they are installed
 * in its folder, the command that installs them, and the install `clone` runs.
 * A project is self-contained: its SDK, zod and typescript come from
 * `<project>/node_modules`, never from a workspace above it.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { getProcessEnv } from '../../../env';
import { CliError } from '../../../kernel';
import { outputState, writeStderr } from '../../../kernel/output';

/** The packages a build needs from the project folder, when package.json lists them. */
const NEEDED = ['@eigenpal/automations', 'zod', 'typescript'];

function listed(root: string): string[] | null {
  let pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  try {
    pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
  return Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
}

/** Packages package.json lists that are not installed in `<root>/node_modules`. */
export function missingDependencies(root: string): string[] {
  const names = listed(root);
  if (!names) return [];
  return NEEDED.filter(
    (name) => names.includes(name) && !existsSync(join(root, 'node_modules', name, 'package.json'))
  );
}

/** The package manager of the project, from its lockfile (npm without one). */
export function packageManager(root: string): 'npm' | 'bun' | 'pnpm' | 'yarn' {
  if (existsSync(join(root, 'package-lock.json'))) return 'npm';
  if (existsSync(join(root, 'bun.lock')) || existsSync(join(root, 'bun.lockb'))) return 'bun';
  if (existsSync(join(root, 'pnpm-lock.yaml'))) return 'pnpm';
  if (existsSync(join(root, 'yarn.lock'))) return 'yarn';
  return 'npm';
}

/** `npm install`, prefixed with `cd <folder> &&` when the project folder is not the current one. */
export function installCommand(root: string, cwd: string = process.cwd()): string {
  const install = `${packageManager(root)} install`;
  const where = relative(cwd, root);
  return where ? `cd ${shellPath(where)} && ${install}` : install;
}

/** A path as one shell word. */
export function shellPath(path: string): string {
  return /^[\w./@+-]+$/.test(path) ? path : `'${path.replace(/'/g, `'\\''`)}'`;
}

/** `dependencies_missing` (exit 6) when package.json lists packages its folder does not have. */
export function assertDependenciesInstalled(root: string): void {
  const missing = missingDependencies(root);
  if (missing.length === 0) return;
  const command = installCommand(root);
  throw new CliError(
    'dependencies_missing',
    `The project's dependencies are not installed: node_modules has no ${missing.join(', ')}.`,
    {
      hint: `Run \`${command}\` (package.json already lists them), then run the command again.`,
      next: [command],
    }
  );
}

/**
 * The install `clone` runs: the lockfile's package manager, `npm ci` with
 * package-lock.json so the lockfile stays as committed. Install scripts are
 * skipped unless `scripts` is set: the project's toolchain (tsc, vitest,
 * esbuild through its platform package, `eigenpal`) works without them, and
 * EigenPal's own build installs the same way. Locked-down machines block the
 * binaries those scripts start (esbuild.exe under Windows application control).
 * yarn is left as it is (yarn 2+ has no --ignore-scripts).
 */
export function installArgs(root: string, scripts: boolean): string[] {
  const manager = packageManager(root);
  const skip = scripts || manager === 'yarn' ? [] : ['--ignore-scripts'];
  if (manager !== 'npm') return ['install', '--frozen-lockfile', ...skip];
  return existsSync(join(root, 'package-lock.json'))
    ? ['ci', ...skip, '--no-audit', '--no-fund']
    : ['install', ...skip, '--no-audit', '--no-fund'];
}

/** The install as a user types it: `npm ci --ignore-scripts`. */
export function installCommandLine(root: string, scripts: boolean): string {
  const args = installArgs(root, scripts).filter(
    (arg) => arg !== '--no-audit' && arg !== '--no-fund'
  );
  return [packageManager(root), ...args].join(' ');
}

/** Packages whose install scripts package-lock.json records (`hasInstallScript`), by name. */
export function packagesWithInstallScripts(root: string): string[] {
  let lock: { packages?: Record<string, { hasInstallScript?: boolean }> };
  try {
    lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
  } catch {
    return [];
  }
  const names = Object.entries(lock.packages ?? {})
    .filter(([path, entry]) => path && entry?.hasInstallScript)
    .map(([path]) => path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length));
  return [...new Set(names)].sort();
}

export interface InstallResult {
  /** The command that installed them (`npm ci --ignore-scripts`); the one to retry with when it failed. */
  command: string;
  /** The error line of the install, null when it worked. */
  error: string | null;
  /** Packages whose install scripts did not run (npm lockfiles only). */
  skippedScripts: string[];
  /** `scripts` was asked for, the install failed with them and worked without them. */
  retriedWithoutScripts: boolean;
}

/**
 * Install the dependencies of a fresh clone (see `installArgs`). With
 * `scripts`, a failed install is tried once more without install scripts.
 * Its output goes to stderr on a terminal.
 */
export async function installDependencies(
  root: string,
  env: NodeJS.ProcessEnv = getProcessEnv(),
  options: { scripts?: boolean } = {}
): Promise<InstallResult> {
  const scripts = options.scripts === true;
  const skipped = (ran: boolean) =>
    ran || packageManager(root) !== 'npm' ? [] : packagesWithInstallScripts(root);
  const first = await runInstall(root, env, installArgs(root, scripts));
  if (first === null || !scripts || packageManager(root) === 'yarn')
    return {
      command: installCommandLine(root, scripts),
      error: first,
      skippedScripts: first === null ? skipped(scripts) : [],
      retriedWithoutScripts: false,
    };
  const second = await runInstall(root, env, installArgs(root, false));
  return {
    command: installCommandLine(root, false),
    error: second === null ? null : first,
    skippedScripts: second === null ? skipped(false) : [],
    retriedWithoutScripts: second === null,
  };
}

/** Resolves to the command's error line when it fails, null when it worked. */
function runInstall(root: string, env: NodeJS.ProcessEnv, args: string[]): Promise<string | null> {
  const manager = packageManager(root);
  const { quiet, stderrIsTTY } = outputState();
  const show = stderrIsTTY && !quiet;
  return new Promise((resolvePromise) => {
    let stderr = '';
    // nosemgrep: javascript.lang.security.audit.spawn-shell-true.spawn-shell-true -- fixed arguments; a shell only on Windows, where npm is npm.cmd (CVE-2024-27980)
    const child = spawn(manager, args, {
      cwd: root,
      env,
      stdio: ['ignore', show ? 'pipe' : 'ignore', 'pipe'],
      shell: process.platform === 'win32',
    });
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => writeStderr(chunk));
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-16 * 1024);
      if (show) writeStderr(chunk);
    });
    child.on('error', (err) => resolvePromise(`${manager} could not start: ${err.message}`));
    child.on('close', (status) => {
      if (status === 0) return resolvePromise(null);
      const last = stderr.trim().split('\n').filter(Boolean).pop();
      resolvePromise(`${manager} ${args[0]} failed${last ? `: ${last}` : ` (exit ${status})`}`);
    });
  });
}
