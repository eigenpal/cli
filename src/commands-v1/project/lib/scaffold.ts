/**
 * The starter projects of `eigenpal init --starter`: they live at
 * `packages/cli/src/templates/<name>/` and are copied into the new project
 * folder, with `__NAME__` placeholders rewritten to the project name.
 */

import { writeProjectEnvTypes } from '@eigenpal/project-compiler';
import {
  DEFAULT_PROJECT_STARTER,
  discoverAutomations,
  PROJECT_STARTER_DESCRIPTIONS,
  PROJECT_STARTER_NAMES,
  type ProjectStarterName,
} from '@eigenpal/types';
import { spawn } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { warning } from '../../../kernel/output';
import { git } from '../../../lib/git';
import { CLI_VERSION } from '../../../lib/telemetry';
import { info } from '../../../lib/ui';

export const STARTER_NAMES = PROJECT_STARTER_NAMES;
export type StarterName = ProjectStarterName;
/** Code-first in every mode: the picker preselects it and `--yes` picks it. */
export const DEFAULT_STARTER: StarterName = DEFAULT_PROJECT_STARTER;
export const STARTER_DESCRIPTIONS = PROJECT_STARTER_DESCRIPTIONS;

/** The starter every starter builds on; the others replace its workflow with their own. */
const BASE_STARTER: StarterName = 'payment-review';
/** The base starter's workflow folder; only its README names its slug. */
const BASE_WORKFLOW_DIR = 'finance/payment-review';
const BASE_WORKFLOW = 'payment-review';

export function isValidProjectName(name: string): boolean {
  // Must be a valid folder name + match the workflow name pattern (kebab/snake).
  return /^[a-z0-9][a-z0-9-_]*$/.test(name) && name.length <= 60;
}

/**
 * Resolve `packages/cli/src/templates/` regardless of whether we're running
 * from source (bun src/cli.ts) or from a published bundle (dist/cli.js).
 *
 * In src layout: `__dirname` is `packages/cli/src/commands-v1/project/lib/` →
 * templates is at `../../../templates/`.
 *
 * In dist layout: bun bundles to `dist/cli.js`. We ship `dist/templates/` as
 * a sibling of the bundle (build script copies the directory).
 */
export function resolveStartersRoot(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  // src layout
  const srcCandidate = resolve(here, '..', '..', '..', 'templates');
  if (existsSync(srcCandidate)) return srcCandidate;
  // dist layout
  const distCandidate = resolve(here, 'templates');
  if (existsSync(distCandidate)) return distCandidate;
  throw new Error(
    `Cannot locate bundled templates. Looked in:\n  ${srcCandidate}\n  ${distCandidate}`
  );
}

/**
 * Each starter uses the SDK version of the CLI and the base template, with its own workflow folder (and its
 * README and input.json) in place of the base workflow. No shared file (package.json, AGENTS.md) names the
 * starter's workflow, so none goes stale when the starter is replaced.
 */
export function scaffold(
  template: StarterName,
  sourceRoot: string,
  target: string,
  name: string,
  options: GitFilesOptions = {}
): void {
  copyStarter(template, sourceRoot, target, name);
  writeGitFiles(target, options);
  // Part of the first commit: `eigenpal dev` writes it too, and a file that only shows up then is an
  // uncommitted change `eigenpal release` refuses.
  writeProjectEnvTypes(target);
}

function copyStarter(
  template: StarterName,
  sourceRoot: string,
  target: string,
  name: string
): void {
  if (template === BASE_STARTER) {
    copyTemplate(sourceRoot, target, name);
    return;
  }
  const workflow = discoverAutomations(templateFiles(sourceRoot)).automations.find(
    (automation) => automation.kind === 'workflow'
  );
  if (!workflow) throw new Error(`Template ${template} has no workflow.ts`);
  const base = join(resolveStartersRoot(), BASE_STARTER);
  const own = new Set(['README.md', 'input.json']);
  copyTemplate(base, target, name, {
    // The base workflow's own files go, its dataset with them: only the template's own count.
    skip: (path) => path.split(sep).join('/').startsWith(`${BASE_WORKFLOW_DIR}/`) || own.has(path),
    // The folder first, so its slug is not renamed inside it.
    rename: { [BASE_WORKFLOW_DIR]: workflow.dir, [BASE_WORKFLOW]: workflow.name },
  });
  copyTemplate(sourceRoot, target, name);
}

/**
 * A new project's `.gitignore`, equal to the base starter's (a test keeps them equal; the Git
 * server seeds repositories from the starter). It is written from here because npm leaves every
 * `.gitignore` out of a published package, so the starter's own never reaches a user.
 */
export const PROJECT_GITIGNORE = `node_modules/
.eigenpal/
.env
.env.*
# eigenpal-env.d.ts is generated (\`eigenpal check --fix\`, \`eigenpal dev\`) and committed:
# type checks in a fresh clone and in CI need it.
`;

/** Dataset example files (PDFs, images, spreadsheets) under `<automation>/dataset/<example>/`. */
const DATASET_LFS_PATTERNS = [
  '**/dataset/*/input/** filter=lfs diff=lfs merge=lfs -text',
  '**/dataset/*/expected/** filter=lfs diff=lfs merge=lfs -text',
];

/**
 * A new project's `.gitattributes`. With `lfs`, dataset example files go to Git LFS (the example
 * JSON stays plain Git); without it they are plain Git files, which every Git host takes, and the
 * LFS lines are there to turn on.
 */
export function projectGitattributes(lfs: boolean): string {
  const lines = [
    '# Text files keep LF line endings in the repository, on every OS.',
    '* text=auto eol=lf',
    '',
  ];
  if (lfs) lines.push('# Dataset example files are stored with Git LFS.', ...DATASET_LFS_PATTERNS);
  else
    lines.push(
      '# Dataset example files are plain Git files. To store them with Git LFS (when your Git host',
      '# supports it and git-lfs is installed), remove the # in front of the next two lines.',
      ...DATASET_LFS_PATTERNS.map((line) => `# ${line}`)
    );
  return `${lines.join('\n')}\n`;
}

export interface GitFilesOptions {
  /** Track dataset example files with Git LFS. */
  lfs?: boolean;
}

/**
 * Whether `git add` here stores LFS-tracked files in LFS: git-lfs is installed and set up
 * (`git lfs install` configures the filter). Without it LFS rules would leave plain bytes.
 */
export function lfsReady(cwd?: string): boolean {
  return git(cwd, ['config', '--get', 'filter.lfs.clean']).ok;
}

/** The lines of `PROJECT_GITIGNORE` a `.gitignore` lacks (comments aside). */
export function missingIgnoreLines(existing: string): string[] {
  // `node_modules`, `/node_modules` and `node_modules/` ignore the same folder at the root.
  const bare = (line: string) => line.trim().replace(/^\/|\/$/g, '');
  const have = new Set(existing.split(/\r?\n/).map(bare));
  return PROJECT_GITIGNORE.split('\n').filter(
    (line) => line && !line.startsWith('#') && !have.has(bare(line))
  );
}

/** Write `.gitignore` and `.gitattributes` into a new project folder, never over existing ones. */
function writeGitFiles(target: string, options: GitFilesOptions): void {
  const ignore = join(target, '.gitignore');
  if (!existsSync(ignore)) writeFileSync(ignore, PROJECT_GITIGNORE);
  const attributes = join(target, '.gitattributes');
  if (!existsSync(attributes))
    writeFileSync(attributes, projectGitattributes(options.lfs === true));
}

/** A template's files, relative with `/`. */
function templateFiles(root: string, rel = ''): string[] {
  return readdirSync(join(root, rel), { withFileTypes: true }).flatMap((entry) => {
    const path = rel ? `${rel}/${entry.name}` : entry.name;
    return entry.isDirectory() ? templateFiles(root, path) : [path];
  });
}

/**
 * Write `package-lock.json` (no install, no scripts) so the scaffold's first
 * push builds: the server build runs `npm ci` and refuses a project without
 * a lockfile. Without npm, or when it fails, the scaffold is pushed as is and
 * the user is told to commit a lockfile.
 */
export async function writeLockfile(
  target: string,
  /** `refresh`: bring an existing lockfile up to date too (a package.json init merged into). */
  options: { refresh?: boolean } = {}
): Promise<void> {
  if (existsSync(join(target, 'package-lock.json')) && !options.refresh) return;
  info('Writing package-lock.json...');
  // Asynchronous on purpose: npm can take a minute on a cold cache, and a
  // blocked event loop keeps dead keep-alive sockets that fail the next request.
  const result = await runNpm(target, [
    'install',
    '--package-lock-only',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
  ]);
  if (result.status === 0 && existsSync(join(target, 'package-lock.json'))) return;
  const detail = result.error ? result.error.message : result.stderr.trim().split('\n').pop();
  warning(
    'lockfile_not_written',
    `Could not write package-lock.json${detail ? ` (${detail})` : ''}. Run \`npm install\` and commit package-lock.json: EigenPal builds a push only from its lockfile.`
  );
}

/** Run npm in `cwd` without blocking the event loop; two minutes at most. */
function runNpm(
  cwd: string,
  args: string[]
): Promise<{ status: number | null; stderr: string; error?: Error }> {
  return new Promise((resolvePromise) => {
    // nosemgrep: javascript.lang.security.audit.spawn-shell-true.spawn-shell-true -- fixed arguments; a shell only on Windows, where npm is npm.cmd (CVE-2024-27980)
    const child = spawn('npm', args, {
      cwd,
      stdio: ['ignore', 'ignore', 'pipe'],
      shell: process.platform === 'win32',
    });
    // Not spawn's own `timeout`: without npm that timer is never cleared and holds the command for two minutes.
    const timer = setTimeout(() => child.kill(), 120_000);
    let stderr = '';
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolvePromise({ status: null, stderr, error });
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      resolvePromise({ status, stderr });
    });
  });
}

/** Whether this checkout's main was pushed to (or cloned from) its origin. */
export function pushedToOrigin(root: string): boolean {
  return git(root, ['rev-parse', '--verify', '-q', 'refs/remotes/origin/main']).ok;
}

export function isStarterName(value: string): value is StarterName {
  return (STARTER_NAMES as readonly string[]).includes(value);
}

const PLACEHOLDER = '__NAME__';

/**
 * Recursively copy `src` → `dst`, rewriting `__NAME__` placeholders in text
 * files. Returns the count of files written. Binary files (per extension)
 * are copied verbatim.
 */
function copyTemplate(
  src: string,
  dst: string,
  projectName: string,
  options: {
    /** Leave out a file (its path relative to `src`). */
    skip?: (path: string) => boolean;
    /** Text to replace in text files, such as the base workflow's name. */
    rename?: Record<string, string>;
  } = {}
): void {
  const stack: string[] = [src];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    for (const entry of readdirSync(dir)) {
      const sourcePath = join(dir, entry);
      const relativePath = relative(src, sourcePath);
      const targetPath = join(dst, relativePath);
      const stats = statSync(sourcePath);
      if (stats.isDirectory()) {
        stack.push(sourcePath);
        continue;
      }
      if (options.skip?.(relativePath)) continue;
      mkdirSync(dirname(targetPath), { recursive: true });
      if (isTextFile(sourcePath)) {
        let text = readFileSync(sourcePath, 'utf-8')
          .replaceAll(PLACEHOLDER, projectName)
          .replaceAll('__EIGENPAL_VERSION__', CLI_VERSION);
        for (const [from, to] of Object.entries(options.rename ?? {}))
          text = text.replaceAll(from, to);
        writeFileSync(targetPath, text);
      } else {
        copyFileSync(sourcePath, targetPath);
      }
    }
  }
}

const TEXT_EXTENSIONS = new Set([
  '.md',
  '.txt',
  '.yaml',
  '.yml',
  '.json',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.html',
  '.css',
]);

function isTextFile(path: string): boolean {
  const dotIndex = path.lastIndexOf('.');
  if (dotIndex < 0) return false;
  return TEXT_EXTENSIONS.has(path.slice(dotIndex).toLowerCase());
}
