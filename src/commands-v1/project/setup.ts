import { isAbsolute } from 'node:path';
import pc from 'picocolors';
import { CliError, defineCommand, DRY_RUN, emit, type HandlerContext } from '../../kernel';
import { projectIdFromOrigin } from '../../lib/project';
import { requireRepo } from './lib/local';
import { originOf } from './lib/remote';
import {
  applySetup,
  ciHostOf,
  NotAGitRepository,
  planSetup,
  type CiHost,
  type SetupChange,
  type SetupPlan,
} from './lib/setup';

export const setup = defineCommand({
  path: 'setup',
  sdk: { local: 'Writes hook, CI and lint files into the repository on this machine.' },
  lane: 'P',
  group: 'project',
  summary:
    'Make the repository run `eigenpal check` before every push and on every pull or merge request.',
  description:
    'Adds a pre-push hook, a CI job (GitHub Actions, GitLab CI) and a lint script when the project has none. The hook goes next to what the repository already uses (husky, lefthook, pre-commit, core.hooksPath or .git/hooks) and never replaces a step of theirs; a second run changes nothing. `eigenpal check` type-checks the project and runs its lint script. CI installs from NPM_REGISTRY when that CI variable is set (--registry sets its default).',
  flags: [
    {
      name: 'hooks',
      type: 'boolean',
      default: true,
      summary: 'Leave the Git hooks alone',
    },
    {
      name: 'ci',
      type: 'string',
      value: '<github|gitlab|both|none>',
      choices: ['github', 'gitlab', 'both', 'none'],
      summary: "The CI to write (default: the origin's host, both when it is neither)",
    },
    {
      name: 'lint',
      type: 'boolean',
      default: true,
      summary: 'Add no lint script or lint config',
    },
    {
      name: 'registry',
      type: 'string',
      value: '<url>',
      summary: 'The npm registry CI installs from by default (a private one, for example)',
    },
    DRY_RUN,
  ],
  examples: [
    'eigenpal setup',
    'eigenpal setup --dry-run',
    'eigenpal setup --ci gitlab --registry https://nexus.example.com/repository/npm/',
    'eigenpal setup --ci none --no-lint',
  ],
  result: [
    'root (the repository root)',
    'projectDir (the project folder in it, . at the root)',
    'hookManager (husky, lefthook, pre-commit, hooks-path, git; null with --no-hooks)',
    'ci[]',
    'applied (false with --dry-run)',
    'changes[]{file,action,message} (action: create, update or unchanged)',
    'manual[] (what setup left to you: a hook it may not edit, with the line to add)',
    'changed',
    'next[]',
  ],
  exitCodes: {
    0: 'set up, or already set up (also --dry-run)',
    2: 'bad flag value: eigenpal setup --help',
    5: 'not in a project: cd into one',
    6: 'the project is not in a Git repository: git init, then run it again',
  },
  confirm: 'reversible',
  seeAlso: ['eigenpal check', 'eigenpal init [name]'],
  handler: runSetup,
});

/** The CI to write: what `--ci` says, else the origin's host (none on EigenPal Git, both when unknown). */
export function ciFor(flag: string | undefined, origin: string | null): CiHost[] {
  if (flag === 'none') return [];
  if (flag === 'both') return ['github', 'gitlab'];
  if (flag === 'github' || flag === 'gitlab') return [flag];
  // EigenPal Git builds and checks every push itself and runs no CI.
  if (origin && projectIdFromOrigin(origin)) return [];
  const host = ciHostOf(origin);
  return host ? [host] : ['github', 'gitlab'];
}

async function runSetup(ctx: HandlerContext): Promise<void> {
  const repo = await requireRepo();
  const dryRun = ctx.flags.dryRun === true;
  const registry = ctx.flags.registry as string | undefined;
  // The URL goes into YAML and shell lines of the CI files: only a plain http(s) URL.
  if (registry !== undefined && !isRegistryUrl(registry))
    throw new CliError('invalid_value', `--registry "${registry}" is not an http(s) URL.`, {
      hint: 'Pass the registry URL, for example --registry https://nexus.example.com/repository/npm/',
      next: ['eigenpal setup --help'],
    });
  let plan: SetupPlan;
  try {
    plan = planSetup({
      projectRoot: repo.root,
      hooks: ctx.flags.hooks !== false,
      ci: ciFor(ctx.flags.ci as string | undefined, originOf(repo.root)),
      lint: ctx.flags.lint !== false,
      registry,
    });
  } catch (err) {
    if (err instanceof NotAGitRepository)
      throw new CliError(
        'conflict',
        'The project is not in a Git repository: hooks and CI need one.',
        {
          hint: 'Run `git init` (or clone the repository), then `eigenpal setup` again.',
          next: ['git init', 'eigenpal setup'],
        }
      );
    throw err;
  }
  if (!dryRun) applySetup(plan);
  emit(setupResult(plan, dryRun), (value) => renderSetup(value as SetupDocument));
}

function isRegistryUrl(value: string): boolean {
  if (/[\s'"`$\\]/.test(value)) return false;
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

export interface SetupDocument {
  root: string;
  projectDir: string;
  hookManager: SetupPlan['hookManager'];
  ci: CiHost[];
  applied: boolean;
  changes: SetupChange[];
  manual: string[];
  changed: boolean;
  next: string[];
}

export function setupResult(plan: SetupPlan, dryRun: boolean): SetupDocument {
  const written = plan.writes
    .map((w) => w.file)
    .filter((file) => !file.startsWith('.git/') && !isAbsolute(file));
  const ci = [
    ...(plan.changes.some((c) => c.file.startsWith('.github/')) ? (['github'] as const) : []),
    ...(plan.changes.some((c) => c.file.includes('gitlab')) ? (['gitlab'] as const) : []),
  ];
  const next = [...plan.next];
  if (written.length) next.push(`git add ${written.join(' ')}`);
  return {
    root: plan.gitRoot,
    projectDir: plan.projectDir,
    hookManager: plan.hookManager,
    ci,
    applied: !dryRun,
    changes: plan.changes,
    manual: plan.manual,
    changed: !dryRun && plan.writes.length > 0,
    next: dryRun && plan.writes.length ? ['eigenpal setup', ...next] : next,
  };
}

function renderSetup(doc: SetupDocument): string {
  const lines: string[] = [];
  const verb = { create: 'Create', update: 'Update', unchanged: 'Keep' } as const;
  for (const change of doc.changes) {
    const mark =
      change.action === 'unchanged' ? pc.dim('=') : doc.applied ? pc.green('✓') : pc.cyan('+');
    const what = doc.applied && change.action !== 'unchanged' ? '' : `${verb[change.action]} `;
    lines.push(`${mark} ${what}${change.file}: ${change.message}`);
  }
  for (const item of doc.manual) lines.push(`${pc.yellow('!')} ${item}`);
  const writes = doc.changes.filter((c) => c.action !== 'unchanged').length;
  lines.push(
    !doc.applied
      ? writes
        ? `Nothing changed (--dry-run). Run \`eigenpal setup\` to write ${writes} file${writes === 1 ? '' : 's'}.`
        : 'Nothing changed (--dry-run): everything is already set up.'
      : writes
        ? `${pc.green('✓')} Wrote ${writes} file${writes === 1 ? '' : 's'}: eigenpal check now runs ${[doc.hookManager ? 'before every push' : '', doc.ci.length ? 'in CI' : ''].filter(Boolean).join(' and ') || 'as the lint script'}.`
        : `${pc.dim('=')} Already set up. Nothing to do.`
  );
  if (doc.applied && doc.next.length) lines.push(`${pc.dim('Next:')} ${doc.next.join('   ')}`);
  return `${lines.join('\n')}\n`;
}
