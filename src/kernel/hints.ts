/**
 * Wrong guesses and the message that names the right command (CLI_SPEC 3,
 * 10 and 16 "Hints for the kernel"). Every hint exits 2 without doing
 * anything; `next` holds the corrected command with the caller's own
 * arguments and flags carried over. Exact entries win over the generic rules.
 *
 * All of it is data: add a row when the usability loop finds a new guess.
 */
import { CLONE_RULE } from '../lib/clone-rule';
import { CliError, type ErrorCode } from './errors';
import { allFlags, buildTree, childFor, leaves, type TreeNode } from './tree';
import type { CommandDef, GlobalFlags } from './types';

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

/** One shell word, quoted when it needs to be. A placeholder such as `<path>` is not. */
export function shellWord(word: string): string {
  return /^(?:[A-Za-z0-9_@%+=:,./[\]-]+|@?<[a-z][a-z-]*>)$/.test(word)
    ? word
    : `'${word.replace(/'/g, `'\\''`)}'`;
}

export function commandLine(tokens: string[]): string {
  return ['eigenpal', ...tokens].map(shellWord).join(' ');
}

/** The global flags that pick the server and project, to carry into a suggested command. */
export function carriedGlobals(
  global: Pick<GlobalFlags, 'baseUrl' | 'profile' | 'env' | 'project'>
): string[] {
  const out: string[] = [];
  if (global.baseUrl) out.push('--base-url', global.baseUrl);
  if (global.profile) out.push('--profile', global.profile);
  if (global.env) out.push('--env', global.env);
  if (global.project) out.push('--project', global.project);
  return out;
}

/**
 * The tokens of a refused `variables set` again, with `value` in place of the one it was given:
 * same variable (server, project, scope) and same settings.
 */
export function variablesSetCommand(
  {
    args,
    flags,
    global,
  }: { args: Record<string, unknown>; flags: Record<string, unknown> } & {
    global: Parameters<typeof carriedGlobals>[0];
  },
  value: string
): string[] {
  const text = (name: string) =>
    typeof flags[name] === 'string' ? [`--${name}`, String(flags[name])] : [];
  const choice = (name: string) =>
    typeof flags[name] === 'boolean' ? [flags[name] ? `--${name}` : `--no-${name}`] : [];
  return [
    'variables',
    'set',
    String(args.name),
    value,
    ...choice('secret'),
    ...choice('drafts'),
    // A secret is text: another type would be refused next.
    ...(flags.secret === true ? [] : text('type')),
    ...text('description'),
    // `project` is the default.
    ...(flags.scope === 'organization' ? text('scope') : []),
    ...carriedGlobals(global),
  ];
}

export function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0]![j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i]![j] = Math.min(
        dp[i - 1]![j]! + 1,
        dp[i]![j - 1]! + 1,
        dp[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
  return dp[a.length]![b.length]!;
}

/** At most this many edits make a name a near spelling of `name` (a suggestion, never an unrelated name). */
export function nearLimit(name: string): number {
  return Math.max(1, Math.min(3, Math.floor(name.length / 4)));
}

/** A flag as people write it: `--name`, or `-name` such as curl's `-d` and kubectl's `-o`. */
const spellings = (name: string): string[] => [`--${name}`, `-${name}`];

/** The value after `--name` (or in `--name=value`), if the tokens hold one. */
function flagValue(tokens: string[], names: string[]): string | undefined {
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    for (const flag of names.flatMap(spellings)) {
      if (t === flag) return tokens[i + 1];
      if (t.startsWith(`${flag}=`)) return t.slice(flag.length + 1);
    }
  }
  return undefined;
}

/** The tokens without `--name` (and its value when `takesValue`). */
function withoutFlag(tokens: string[], names: string[], takesValue: boolean): string[] {
  const flags = names.flatMap(spellings);
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    const bare = flags.includes(t);
    const eq = flags.some((f) => t.startsWith(`${f}=`));
    if (bare) {
      if (takesValue && i + 1 < tokens.length && !tokens[i + 1]!.startsWith('-')) i++;
      continue;
    }
    if (eq) continue;
    out.push(t);
  }
  return out;
}

/** The tokens with `--from` renamed to `--to` (keeping the value). */
function renameFlag(tokens: string[], from: string[], to: string): string[] {
  return tokens.map((t) => {
    for (const flag of from.flatMap(spellings)) {
      if (t === flag) return `--${to}`;
      if (t.startsWith(`${flag}=`)) return `--${to}${t.slice(flag.length)}`;
    }
    return t;
  });
}

const positionals = (tokens: string[]) => tokens.filter((t) => !t.startsWith('-'));

function hintError(
  code: ErrorCode,
  message: string,
  hint: string,
  next: string[][] | null
): CliError {
  return new CliError(code, message, {
    hint,
    next: (next ?? []).map((tokens) => commandLine(tokens)),
  });
}

// ---------------------------------------------------------------------------
// exact command entries (CLI_SPEC 16)
// ---------------------------------------------------------------------------

interface CommandHint {
  /** Words; `a|b` alternatives, `*` any one word. */
  match: string[];
  hint: (rest: string[], words: string[]) => string;
  /** The corrected command (tokens after `eigenpal`), from the tokens after the matched words. */
  next?: (rest: string[], words: string[]) => string[] | null;
}

const ENV_NAMES = new Set(['dev', 'development', 'staging', 'stage', 'prod', 'production']);

export function looksLikeEnvironment(value: string | undefined): boolean {
  return !!value && ENV_NAMES.has(value.toLowerCase());
}

const COMMAND_HINTS: CommandHint[] = [
  {
    match: ['credentials|credential|tokens|token'],
    hint: () =>
      'Promotion tokens are entered in Studio (Settings > Promotion), or with `eigenpal api PUT /v1/promotion/credentials/<name> --data @file.json`, so no secret sits in a flag or the shell history.',
    next: () => ['routes', 'list'],
  },
  {
    match: ['promotion'],
    hint: () => 'Promotion routes (where projects live in each environment) are `eigenpal routes`.',
    next: () => ['routes', 'list'],
  },
  {
    match: ['ls|list'],
    hint: () => 'Automations are listed with `eigenpal automations list`.',
    next: (rest) => ['automations', 'list', ...rest],
  },
  {
    match: ['describe'],
    hint: (rest) =>
      `\`eigenpal describe\` is \`eigenpal automations get ${positionals(rest)[0] ?? '<automation>'}\`.`,
    next: (rest) => ['automations', 'get', ...rest],
  },
  {
    match: ['automations|automation', 'describe|show|view|info|inspect|inputs|schema'],
    hint: (rest) =>
      `Use \`eigenpal automations get ${positionals(rest)[0] ?? '<automation>'}\`: it prints the inputs, the output schema and an example run.`,
    next: (rest) => ['automations', 'get', ...rest],
  },
  {
    match: ['automations|automation', 'run'],
    hint: (rest) => `Use \`eigenpal run ${positionals(rest)[0] ?? '<automation>'}\`.`,
    next: (rest) => ['run', ...rest],
  },
  {
    match: ['automations|automation', 'create|delete|remove|rm|add|new'],
    hint: () =>
      'An automation is a folder in the project. Add or remove the folder and commit; `eigenpal check` validates it.',
    next: () => ['check'],
  },
  {
    match: ['run|runs', 'to-dataset|to-example|promote'],
    hint: (rest) =>
      `Use \`eigenpal datasets add --from-run ${positionals(rest)[0] ?? '<run>'}\`. It writes the example folder here; you commit it.`,
    next: (rest) => ['datasets', 'add', '--from-run', positionals(rest)[0] ?? '<run>'],
  },
  {
    match: ['datasets|dataset', 'add-example|create|new'],
    hint: (rest) =>
      `Use \`eigenpal datasets add --from-run ${flagValue(rest, ['from-run', 'from', 'run']) ?? '<run>'}\`. Any other example is a folder you create under \`<automation>/dataset/\`.`,
    next: (rest) => [
      'datasets',
      'add',
      '--from-run',
      flagValue(rest, ['from-run', 'from', 'run']) ?? '<run>',
    ],
  },
  {
    match: ['release|releases', 'create|new|cut|make'],
    hint: () => 'Use `eigenpal release <patch|minor|major|X.Y.Z>`.',
    next: (rest) => ['release', ...rest],
  },
  {
    match: ['release|releases', 'promote'],
    hint: (rest) =>
      `Use \`eigenpal promote ${positionals(rest)[0] ?? '<version>'} --to <environment>\`.`,
    next: (rest) => ['promote', ...rest],
  },
  {
    match: ['release|releases', 'rollback'],
    hint: () => 'Use `eigenpal rollback [version] --env <environment>`.',
    next: (rest) => rollbackTokens(rest),
  },
  {
    match: ['env|environments|environment', 'rollback'],
    hint: (rest) => `Use \`eigenpal rollback --env ${positionals(rest)[0] ?? '<environment>'}\`.`,
    next: (rest) => rollbackTokens(rest),
  },
  {
    match: ['env|environments|environment', 'promote'],
    hint: (rest) => `Use \`eigenpal promote --to ${positionals(rest)[0] ?? '<environment>'}\`.`,
    next: (rest) => {
      const [first, ...others] = rest;
      return first && !first.startsWith('-')
        ? ['promote', '--to', first, ...others]
        : ['promote', ...rest];
    },
  },
  {
    match: ['secrets|secret', 'set|add|create|put'],
    hint: (rest) =>
      `A secret is a variable. Use \`eigenpal variables set ${positionals(rest)[0] ?? '<NAME>'} @<path> --secret\` (or \`-\` in place of \`@<path>\` to read stdin).`,
    next: (rest) => {
      const name = positionals(rest)[0] ?? '<NAME>';
      const flags = rest.filter((t) => t.startsWith('-'));
      return ['variables', 'set', name, '--secret', ...flags.filter((f) => f !== '--secret')];
    },
  },
  {
    match: ['secrets|secret|vars|var', '*'],
    hint: (_rest, words) => `Use \`eigenpal variables ${verbFor(words[1]!)} ...\`.`,
    next: (rest, words) => ['variables', verbFor(words[1]!), ...rest],
  },
  {
    match: ['env', 'set|delete|unset|rm|remove|get'],
    hint: (_rest, words) => `Use \`eigenpal variables ${verbFor(words[1]!)} ...\`.`,
    next: (rest, words) => ['variables', verbFor(words[1]!), ...rest],
  },
  {
    match: ['tasks|task|approvals|approval', '*'],
    hint: (_rest, words) =>
      `Runs that wait for a person are \`eigenpal reviews ${verbFor(words[1]!)} ...\`.`,
    next: (rest, words) => ['reviews', verbFor(words[1]!), ...rest],
  },
  {
    match: ['reviews|review', 'request|create|new'],
    hint: () =>
      '`eigenpal reviews` is the queue of runs waiting for a person. To ask a person to check dataset examples, use `eigenpal datasets reviews create <automation>`.',
    next: (rest) => ['datasets', 'reviews', 'create', ...rest],
  },
  {
    match: ['datasets|dataset', 'review|review-request|review-requests'],
    hint: (rest) =>
      `Use \`eigenpal datasets reviews create ${firstNonVerb(rest) ?? '<automation>'}\`.`,
    next: (rest) => ['datasets', 'reviews', 'create', ...dropLeadingVerb(rest)],
  },
  {
    match: ['datasets|dataset', 'reviews', 'request'],
    hint: (rest) =>
      `Use \`eigenpal datasets reviews create ${positionals(rest)[0] ?? '<automation>'}\`.`,
    next: (rest) => ['datasets', 'reviews', 'create', ...rest],
  },
  {
    match: ['datasets|dataset', 'run|eval|test'],
    hint: (rest) => evalHint(rest),
    next: (rest) => ['eval', ...rest],
  },
  {
    match: ['experiments|experiment', 'run|create|start|new'],
    hint: (rest) => evalHint(rest),
    next: (rest) => ['eval', ...rest],
  },
  {
    match: ['test|evaluate'],
    hint: (rest) => evalHint(rest),
    next: (rest) => ['eval', ...rest],
  },
  {
    match: ['runs|run', 'diff'],
    hint: () => 'Use `compare`: `eigenpal runs compare <run> <other-run>`.',
    next: (rest) => ['runs', 'compare', ...rest],
  },
  {
    match: ['experiments|experiment', 'diff'],
    hint: () => 'Use `compare`: `eigenpal experiments compare <experiment> <other-experiment>`.',
    next: (rest) => ['experiments', 'compare', ...rest],
  },
  {
    match: ['validate|lint|typecheck|verify'],
    hint: () => 'Use `eigenpal check`.',
    next: (rest) => ['check', ...rest],
  },
  {
    match: ['project|projects', 'clone'],
    hint: (rest) => `Use \`eigenpal clone ${positionals(rest)[0] ?? '<project>'}\`. ${CLONE_RULE}`,
    next: (rest) => ['clone', ...positionals(rest).slice(0, 1)],
  },
  {
    match: ['project|projects', 'link'],
    hint: () => 'Use `eigenpal link [project]`.',
    next: (rest) => ['link', ...rest],
  },
  {
    match: ['project|projects', 'init|create|new'],
    hint: () => 'Use `eigenpal init [name]`.',
    next: (rest) => ['init', ...rest],
  },
  {
    match: ['whoami'],
    hint: () => 'Use `eigenpal status`.',
    next: (rest) => ['status', ...rest],
  },
  {
    match: ['env|environments|environment|envs'],
    hint: () => 'Use `eigenpal status`: it shows where the project stands in each environment.',
    next: (rest) => ['status', ...rest.filter((t) => t.startsWith('-'))],
  },
  {
    match: ['env', 'list|ls|status'],
    hint: () => 'Use `eigenpal status`: it shows where the project stands in each environment.',
    next: (rest) => ['status', ...rest],
  },
  {
    match: ['auth', 'status|whoami'],
    hint: () => 'Use `eigenpal status`.',
    next: (rest) => ['status', ...rest],
  },
];

function rollbackTokens(rest: string[]): string[] {
  const [first, ...others] = rest;
  if (first && !first.startsWith('-') && looksLikeEnvironment(first))
    return ['rollback', '--env', first, ...others];
  return ['rollback', ...rest];
}

function evalHint(rest: string[]): string {
  return `Use \`eigenpal eval ${positionals(rest)[0] ?? '<automation>'}\`: it runs the dataset examples and reports what failed.`;
}

const VERB_SYNONYMS: Record<string, string> = {
  show: 'get',
  view: 'get',
  info: 'get',
  inspect: 'get',
  describe: 'get',
  rm: 'delete',
  remove: 'delete',
  unset: 'delete',
  fetch: 'download',
  diff: 'compare',
  add: 'set',
  create: 'set',
  put: 'set',
  update: 'set',
  ls: 'list',
};

function verbFor(word: string): string {
  return VERB_SYNONYMS[word] && VERB_SYNONYMS[word] !== 'set' ? VERB_SYNONYMS[word]! : word;
}

function firstNonVerb(rest: string[]): string | undefined {
  return dropLeadingVerb(positionals(rest))[0];
}

function dropLeadingVerb(rest: string[]): string[] {
  return rest[0] && ['create', 'request', 'new'].includes(rest[0]) ? rest.slice(1) : rest;
}

function matches(pattern: string[], words: string[]): boolean {
  if (words.length < pattern.length) return false;
  return pattern.every((p, i) => {
    const word = words[i]!;
    if (word.startsWith('-')) return false;
    return p === '*' || p.split('|').includes(word);
  });
}

// ---------------------------------------------------------------------------
// the old tree (CLI_SPEC 10) as data
// ---------------------------------------------------------------------------

interface OldCommand {
  /** Words of the old command; `a|b` alternatives. */
  old: string[];
  /** What it is in 1.0. */
  now: string;
  next?: (rest: string[]) => string[] | null;
}

const GIT = 'edit the files, `git commit`, `git push`';

const OLD_COMMANDS: OldCommand[] = [
  {
    old: ['workflow|workflows|agents|agent', 'list|ls'],
    now: '`eigenpal automations list --live` (in a project: `eigenpal automations list`)',
    next: () => ['automations', 'list'],
  },
  {
    old: ['workflow|workflows|agents|agent', 'get|show|schema'],
    now: '`eigenpal automations get <automation>`',
    next: (r) => ['automations', 'get', ...r],
  },
  {
    old: ['workflow|workflows|agents|agent', 'validate|check'],
    now: '`eigenpal check`',
    next: (r) => ['check', ...r],
  },
  { old: ['workflow|workflows|agents|agent', 'dev'], now: '`eigenpal dev`', next: () => ['dev'] },
  {
    old: ['workflow|workflows|agents|agent', 'pull|push|commit|save|clean|convert'],
    now: `removed: source is in Git, so ${GIT}`,
  },
  {
    old: ['workflow|workflows', 'move', 'folders'],
    now: 'removed: a folder is a path in the repository (`git mv`)',
  },
  {
    old: ['workflow|workflows', 'folders'],
    now: 'removed: a folder is a path in the repository (`git mv`)',
  },
  {
    old: ['workflow|workflows|agents|agent', 'delete'],
    now: 'removed: delete the folder, commit and release. Past runs stay.',
  },
  {
    old: ['workflow|workflows', 'migrate-parser'],
    now: 'removed: a one-time migration tool, done by the 1.0 cutover',
  },
  {
    old: ['workflow|workflows', 'evaluators'],
    now: 'removed: evaluators are code in the project; `eigenpal check` validates them',
    next: () => ['check'],
  },
  {
    old: ['workflow|workflows|agents|agent', 'dataset', 'list'],
    now: 'removed: `ls <automation>/dataset/` in the shell; counts in `eigenpal automations list`',
    next: () => ['automations', 'list'],
  },
  {
    old: ['workflow|workflows|agents|agent', 'dataset', 'pull'],
    now: 'removed: `git pull` (files: `git lfs pull`)',
  },
  { old: ['workflow|workflows|agents|agent', 'dataset', 'push'], now: `removed: ${GIT}` },
  {
    old: ['workflow|workflows|agents|agent', 'dataset', 'validate'],
    now: '`eigenpal check`',
    next: () => ['check'],
  },
  {
    old: ['workflow|workflows|agents|agent', 'dataset', 'example'],
    now: 'removed: edit the example folder; from a run: `eigenpal datasets add --from-run <run>`',
  },
  {
    old: ['workflow|workflows|agents|agent', 'dataset', 'review-request', 'create'],
    now: '`eigenpal datasets reviews create <automation>`',
    next: (r) => ['datasets', 'reviews', 'create', ...r],
  },
  {
    old: ['workflow|workflows|agents|agent', 'dataset', 'review-request', 'list'],
    now: '`eigenpal datasets reviews list`',
    next: (r) => ['datasets', 'reviews', 'list', ...r],
  },
  {
    old: ['workflow|workflows|agents|agent', 'dataset', 'review-request', 'get|items|events'],
    now: '`eigenpal datasets reviews get <review>`',
    next: (r) => ['datasets', 'reviews', 'get', ...r],
  },
  {
    old: ['workflow|workflows|agents|agent', 'dataset', 'review-request', 'update'],
    now: '`eigenpal datasets reviews close <review>` (other edits: `eigenpal api`)',
  },
  {
    old: ['workflow|workflows|agents|agent', 'dataset', 'review-request', 'item'],
    now: '`eigenpal datasets reviews comment <review> <example>`',
  },
  {
    old: ['workflow|workflows|agents|agent', 'dataset', 'review-request', 'pull'],
    now: 'removed: corrections arrive as a commit, so `git pull`',
  },
  {
    old: ['workflow|workflows|agents|agent', 'dataset'],
    now: 'removed: a dataset is a folder in the project; see `eigenpal docs read cli/datasets`',
  },
  {
    old: ['workflow|workflows', 'templates', 'smoke'],
    now: 'removed: run the automation on an example with `eigenpal run <automation> --example <name>`',
  },
  {
    old: ['workflow|workflows', 'templates', '*'],
    now: 'removed: a File template is a .docx or .xlsx file in the project, imported by the workflow that fills it; see `eigenpal docs read guides/file-templates`',
  },
  {
    old: ['workflow|workflows|agents|agent', 'experiment|experiments', 'run'],
    now: '`eigenpal eval <automation>`',
    next: (r) => ['eval', ...r],
  },
  {
    old: ['workflow|workflows|agents|agent', 'experiment|experiments', 'list'],
    now: '`eigenpal experiments list`',
    next: (r) => ['experiments', 'list', ...r],
  },
  {
    old: ['workflow|workflows|agents|agent', 'experiment|experiments', 'status|watch'],
    now: '`eigenpal experiments get <experiment> --wait`',
    next: (r) => ['experiments', 'get', ...r, '--wait'],
  },
  {
    old: ['workflow|workflows|agents|agent', 'experiment|experiments', 'results'],
    now: '`eigenpal experiments get <experiment> --failed --format csv --out <path>`',
    next: (r) => ['experiments', 'get', ...r],
  },
  {
    old: ['workflow|workflows|agents|agent', 'experiment|experiments', 'compare'],
    now: '`eigenpal experiments compare`',
    next: (r) => ['experiments', 'compare', ...r],
  },
  {
    old: ['workflow|workflows|agents|agent', 'experiment|experiments', 'cancel'],
    now: '`eigenpal experiments cancel`',
    next: (r) => ['experiments', 'cancel', ...r],
  },
  {
    old: ['workflow|workflows', 'versions'],
    now: '`eigenpal releases list`: a version is a release of the project',
    next: () => ['releases', 'list'],
  },
  {
    old: ['workflow|workflows', 'step-type|step-types|evaluator-type|evaluator-types'],
    now: '`eigenpal docs search` and `eigenpal docs read`: the types ship with the SDK',
    next: () => ['docs', 'list'],
  },
  { old: ['workflow|workflows', 'clear-local'], now: 'removed: YAML-era local files' },
  { old: ['agents|agent', 'file'], now: 'removed: use Git (`git show`, `git diff`)' },
  {
    old: ['agents|agent', 'clone'],
    now: '`eigenpal clone <project>`',
    next: (r) => ['clone', ...r],
  },
  { old: ['agents|agent', 'install|deps|upgrade'], now: 'removed: dependencies are npm' },
  {
    old: ['agents|agent', 'init'],
    now: '`eigenpal init` (a new automation is a new folder)',
    next: (r) => ['init', ...r],
  },
  { old: ['agents|agent', 'doctor|status'], now: '`eigenpal status`', next: () => ['status'] },
  {
    old: ['agents|agent', 'deploy'],
    now: 'removed: `git push`, then `eigenpal release`',
    next: () => ['release', '--dry-run'],
  },
  {
    old: ['agents|agent', 'secrets'],
    now: '`eigenpal variables list|set|delete`: secrets live on the server',
    next: () => ['variables', 'list'],
  },
  {
    old: ['agents|agent', 'env'],
    now: 'removed: draft runs use the server variables (`eigenpal variables list`)',
    next: () => ['variables', 'list'],
  },
  {
    old: ['workflow|workflows|agents|agent'],
    now: 'gone: workflows and agents are automations (`eigenpal automations list`)',
    next: () => ['automations', 'list'],
  },
  {
    old: ['env', 'pull'],
    now: 'removed: draft runs use the server variables (`eigenpal variables list`)',
    next: () => ['variables', 'list'],
  },
  { old: ['models', 'parser-readiness'], now: 'removed: a migration-era check' },
  {
    old: ['email-servers', 'create|update'],
    now: '`eigenpal email-servers set <name> --config @file.json`',
  },
  {
    old: ['build'],
    now: '`eigenpal check`: the server builds what you push',
    next: (r) => ['check', ...r],
  },
  {
    old: ['deploy'],
    now: '`git push`, then `eigenpal release`',
    next: () => ['release', '--dry-run'],
  },
  { old: ['rerun'], now: '`eigenpal runs rerun <run>`', next: (r) => ['runs', 'rerun', ...r] },
  { old: ['runs', 'to-example|promote'], now: '`eigenpal datasets add --from-run <run>`' },
  {
    old: ['runs', 'artifacts', 'list'],
    now: '`eigenpal runs get <run>` (`files[]`)',
    next: (r) => ['runs', 'get', ...r],
  },
  {
    old: ['runs', 'artifacts', 'fetch|download'],
    now: '`eigenpal runs download <run>`',
    next: (r) => ['runs', 'download', ...r],
  },
  {
    old: ['runs', 'artifacts', 'inspect'],
    now: 'removed: download the file with `eigenpal runs download <run>` and read it',
  },
  {
    old: ['runs', 'trace'],
    now: '`eigenpal runs logs <run> --out <file>`',
    next: (r) => ['runs', 'logs', ...r],
  },
  {
    old: ['runs', 'reviews|expected'],
    now: 'removed: Studio, or `eigenpal api`; to keep a correction, `eigenpal datasets add --from-run <run>`',
  },
  {
    old: ['runs', 'watch'],
    now: '`eigenpal runs get <run> --wait`',
    next: (r) => ['runs', 'get', ...r, '--wait'],
  },
  {
    old: ['builds|build', 'ls|list'],
    now: 'removed: `eigenpal releases get`, `eigenpal runs get` and `eigenpal status` show the build; history: `eigenpal api`',
  },
  {
    old: ['reviews', 'confirm'],
    now: '`eigenpal reviews set <task> <path> <value>` (`--withdraw` is `--draft`)',
  },
  { old: ['git'], now: 'removed: use plain git (`eigenpal clone` sets up sign-in)' },
  {
    old: ['templates|template'],
    now: 'removed: a File template is a .docx or .xlsx file in the project, imported by the workflow that fills it; see `eigenpal docs read guides/file-templates`',
  },
  {
    old: ['project|projects', 'list|ls'],
    now: '`eigenpal projects list`',
    next: (r) => ['projects', 'list', ...r],
  },
  { old: ['project', 'status'], now: '`eigenpal status`', next: () => ['status'] },
  {
    old: ['project', 'connect|publish|deploy'],
    now: 'removed: `eigenpal link`, then `git push` and `eigenpal release`',
  },
  { old: ['init', 'workflow'], now: 'removed: a new automation is a new folder in the project' },
];

function oldCommandHint(words: string[]): CliError | null {
  let best: { entry: OldCommand; length: number } | null = null;
  for (const entry of OLD_COMMANDS)
    if (matches(entry.old, words) && (!best || entry.old.length > best.length))
      best = { entry, length: entry.old.length };
  if (!best) return null;
  const used = words.slice(0, best.length);
  const rest = words.slice(best.length);
  const next = best.entry.next?.(rest) ?? null;
  return hintError(
    'unknown_command',
    `\`eigenpal ${used.join(' ')}\` is not a command in EigenPal CLI 1.0.`,
    `In 1.0 it is ${best.entry.now}.`,
    next ? [next] : null
  );
}

// ---------------------------------------------------------------------------
// the generic rules
// ---------------------------------------------------------------------------

const SINGULARS: Record<string, string> = {
  automation: 'automations',
  dataset: 'datasets',
  experiment: 'experiments',
  review: 'reviews',
  variable: 'variables',
  project: 'projects',
  model: 'models',
  starter: 'starters',
  'email-server': 'email-servers',
  emailserver: 'email-servers',
  'email-servers': 'email-servers',
};

const NEVER_USED_VERBS: Record<string, string[]> = {
  show: ['get'],
  view: ['get'],
  info: ['get'],
  inspect: ['get'],
  describe: ['get'],
  read: ['get'],
  rm: ['delete'],
  remove: ['delete'],
  unset: ['delete'],
  del: ['delete'],
  fetch: ['download'],
  pull: ['download'],
  diff: ['compare'],
  status: ['get', '--wait'],
  watch: ['get', '--wait'],
  tail: ['logs', '--follow'],
  log: ['logs'],
};

/**
 * The hint for a command line that names no command: an exact entry, then
 * the singular, never-used-verb and old-tree rules, then the nearest
 * commands. `depth` guards the recursion through corrected command lines.
 */
export function unknownCommandError(
  commands: readonly CommandDef[],
  tokens: string[],
  depth = 0
): CliError {
  const tree = buildTree(commands);
  const wordCount = tokens.findIndex((t) => t.startsWith('-'));
  const words = wordCount === -1 ? tokens : tokens.slice(0, wordCount);
  const tail = wordCount === -1 ? [] : tokens.slice(wordCount);

  // An exact entry: the longest pattern that matches wins.
  let exact: { entry: CommandHint; length: number } | null = null;
  for (const entry of COMMAND_HINTS)
    if (matches(entry.match, words) && (!exact || entry.match.length > exact.length))
      exact = { entry, length: entry.match.length };
  if (exact) {
    const used = words.slice(0, exact.length);
    const rest = [...words.slice(exact.length), ...tail];
    const next = exact.entry.next?.(rest, used) ?? null;
    return hintError(
      'unknown_command',
      `\`eigenpal ${used.join(' ')}\` is not a command.`,
      exact.entry.hint(rest, used),
      next ? [next] : null
    );
  }

  // Singular noun: retry with the plural, carrying everything over.
  const plural = words[0] ? SINGULARS[words[0]] : undefined;
  if (plural && plural !== words[0] && depth < 2) {
    const corrected = [plural, ...tokens.slice(1)];
    const resolved = resolves(tree, corrected);
    const inner = resolved ? null : unknownCommandError(commands, corrected, depth + 1);
    const next = resolved ? corrected : inner?.next.length ? null : corrected;
    return new CliError('unknown_command', `\`eigenpal ${words[0]}\` is not a command.`, {
      hint: `Nouns are plural: did you mean \`eigenpal ${plural} ${words.slice(1).join(' ')}\`?`.replace(
        ' `?',
        '`?'
      ),
      next: next ? [commandLine(next)] : (inner?.next ?? []),
    });
  }

  // Walk as far as the words go.
  let node = tree;
  let depthWords = 0;
  for (const word of words) {
    const child = childFor(node, word);
    if (!child || node.command) break;
    node = child;
    depthWords++;
  }
  const bad = words[depthWords];

  // A never-used verb on a noun.
  if (depthWords > 0 && !node.command && bad && NEVER_USED_VERBS[bad]) {
    const [verb, ...extra] = NEVER_USED_VERBS[bad]!;
    if (node.children.has(verb!)) {
      const corrected = [...node.path, verb!, ...words.slice(depthWords + 1), ...tail, ...extra];
      return hintError(
        'unknown_command',
        `\`eigenpal ${[...node.path, bad].join(' ')}\` is not a command.`,
        `It is \`${verb}\`: did you mean \`eigenpal ${[...node.path, verb, ...extra].join(' ')}\`?`,
        [corrected]
      );
    }
  }

  const old = oldCommandHint(words);
  if (old) return old;

  // The nearest commands by edit distance.
  const typed = words.join(' ');
  if (depthWords > 0 && !node.command) {
    const verbs = [...node.children.keys()];
    const near = bad ? nearest(bad, verbs) : [];
    return hintError(
      'unknown_command',
      bad
        ? `\`eigenpal ${[...node.path, bad].join(' ')}\` is not a command.`
        : `\`eigenpal ${node.path.join(' ')}\` needs a command.`,
      near.length
        ? `Did you mean ${near.map((v) => `\`eigenpal ${[...node.path, v].join(' ')}\``).join(', ')}? See \`eigenpal ${node.path.join(' ')} --help\`.`
        : `Its commands are: ${verbs.join(', ')}. See \`eigenpal ${node.path.join(' ')} --help\`.`,
      near.length === 1 ||
        (near.length > 1 && editDistance(bad!, near[0]!) < editDistance(bad!, near[1]!))
        ? [[...node.path, near[0]!, ...words.slice(depthWords + 1), ...tail]]
        : null
    );
  }
  const paths = leaves(tree)
    .filter((c) => !c.hidden)
    .map((c) => c.path);
  let near = nearest(typed, paths).slice(0, 3);
  let next: string[][] | null = null;
  // The words after a mistyped command are its arguments (`inti payments`): compare the first word alone.
  if (!near.length && words.length > 1) {
    near = nearest(
      words[0]!,
      [...tree.children.keys()].filter((k) => paths.some((p) => p === k || p.startsWith(`${k} `)))
    ).slice(0, 3);
    const corrected = [near[0] ?? '', ...words.slice(1), ...tail];
    if (near.length === 1 && resolves(tree, corrected)) next = [corrected];
  }
  return hintError(
    'unknown_command',
    `\`eigenpal ${typed || tokens.join(' ')}\` is not a command.`,
    near.length
      ? `Did you mean ${near.map((p) => `\`eigenpal ${p}\``).join(', ')}? See \`eigenpal --help\`.`
      : 'See `eigenpal --help`.',
    next
  );
}

function resolves(tree: TreeNode, tokens: string[]): boolean {
  let node = tree;
  for (const token of tokens) {
    if (token.startsWith('-') || node.command) break;
    const child = childFor(node, token);
    if (!child) return false;
    node = child;
  }
  return Boolean(node.command);
}

function nearest(word: string, candidates: string[]): string[] {
  return candidates
    .map((c) => ({ c, d: editDistance(word, c) }))
    .filter(({ c, d }) => d <= Math.max(2, Math.floor(c.length / 3)))
    .sort((a, b) => a.d - b.d)
    .map(({ c }) => c);
}

// ---------------------------------------------------------------------------
// flags
// ---------------------------------------------------------------------------

interface FlagHint {
  /** Command paths, or `*` for every command. */
  on: string[];
  flags: string[];
  takesValue: boolean;
  hint: (value: string | undefined, command: CommandDef) => string;
  /** The corrected command from the tokens after the command path. */
  next?: (rest: string[], value: string | undefined, command: CommandDef) => string[] | null;
}

const AUTOMATION_AS_ARGUMENT = new Set([
  'run',
  'eval',
  'datasets reviews create',
  'automations get',
]);

const FLAG_HINTS: FlagHint[] = [
  {
    on: ['*'],
    flags: ['workflow', 'agent', 'workflow-id', 'agent-id'],
    takesValue: true,
    hint: (_v, c) =>
      AUTOMATION_AS_ARGUMENT.has(c.path)
        ? `Workflows and agents are automations. On \`eigenpal ${c.path}\` the automation is the argument.`
        : 'Workflows and agents are automations. Use `--automation <name>`.',
    next: (rest, v, c) =>
      AUTOMATION_AS_ARGUMENT.has(c.path)
        ? [
            ...c.path.split(' '),
            ...(v ? [v] : []),
            ...withoutFlag(rest, ['workflow', 'agent', 'workflow-id', 'agent-id'], true),
          ]
        : [
            ...c.path.split(' '),
            ...renameFlag(rest, ['workflow', 'agent', 'workflow-id', 'agent-id'], 'automation'),
          ],
  },
  {
    on: ['release'],
    flags: ['bump', 'type', 'level', 'increment'],
    takesValue: true,
    hint: (v) => `Write \`eigenpal release ${v ?? '<size>'}\`.`,
    next: (rest, v) => [
      'release',
      ...(v ? [v] : []),
      ...withoutFlag(rest, ['bump', 'type', 'level', 'increment'], true),
    ],
  },
  {
    on: ['release'],
    flags: ['patch', 'minor', 'major'],
    takesValue: false,
    hint: () => 'Write `eigenpal release patch` (or `minor`, `major`).',
    next: (rest) => {
      const size = ['patch', 'minor', 'major'].find((s) => rest.includes(`--${s}`)) ?? 'patch';
      return ['release', size, ...withoutFlag(rest, ['patch', 'minor', 'major'], false)];
    },
  },
  {
    on: ['release'],
    flags: ['version', 'tag', 'number'],
    takesValue: true,
    hint: (v) => `Write \`eigenpal release ${v ?? '<X.Y.Z>'}\`.`,
    next: (rest, v) => [
      'release',
      ...(v ? [v] : []),
      ...withoutFlag(rest, ['version', 'tag', 'number'], true),
    ],
  },
  {
    on: ['rollback'],
    flags: ['to', 'version', 'release'],
    takesValue: true,
    hint: () =>
      'A release is the argument, an environment is `--env`: `eigenpal rollback <version>` or `eigenpal rollback --env <environment>`.',
    next: (rest, v) => {
      const others = withoutFlag(rest, ['to', 'version', 'release'], true);
      if (!v) return null;
      return looksLikeEnvironment(v)
        ? ['rollback', '--env', v, ...others]
        : ['rollback', v, ...others];
    },
  },
  {
    on: ['run', 'eval', 'automations get'],
    flags: ['live'],
    takesValue: false,
    hint: () => 'Name the version after the automation: `<automation>@live`.',
    next: (rest, _v, command) => {
      const others = withoutFlag(rest, ['live'], false);
      const at = others.findIndex((t) => !t.startsWith('-'));
      if (at < 0) return null;
      const name = others[at]!.split('@')[0]!;
      return [
        ...command.path.split(' '),
        ...others.slice(0, at),
        `${name}@live`,
        ...others.slice(at + 1),
      ];
    },
  },
  {
    on: ['skill install'],
    flags: ['tools', 'tool'],
    takesValue: true,
    hint: () => 'Name the tools as arguments: `eigenpal skill install claude cursor`.',
    next: (rest, v) => [
      'skill',
      'install',
      ...withoutFlag(rest, ['tools', 'tool'], true),
      ...(v ?? '')
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
    ],
  },
  {
    on: ['init'],
    flags: ['template'],
    takesValue: true,
    hint: (v) =>
      v === 'list'
        ? 'The starters are listed by `eigenpal starters list`.'
        : 'The starter project is `--starter <name>` (`eigenpal starters list` shows them).',
    next: (rest, v) =>
      v === 'list' ? ['starters', 'list'] : ['init', ...renameFlag(rest, ['template'], 'starter')],
  },
  {
    on: ['promote'],
    flags: ['environment', 'target', 'into'],
    takesValue: true,
    hint: () => 'The target is `--to <environment>`.',
    next: (rest) => ['promote', ...renameFlag(rest, ['environment', 'target', 'into'], 'to')],
  },
  {
    on: ['run'],
    flags: [
      'input-json',
      'input-file',
      'inputs',
      'data',
      'param',
      'params',
      'arg',
      'args',
      'json-input',
      'payload',
    ],
    takesValue: true,
    hint: () => 'Use `--input`: `--input <name>=<value>` once per input, or `--input @file.json`.',
    next: (rest) => [
      'run',
      ...renameFlag(
        rest,
        [
          'input-json',
          'input-file',
          'inputs',
          'data',
          'param',
          'params',
          'arg',
          'args',
          'json-input',
          'payload',
        ],
        'input'
      ).map((t, i, all) =>
        all[i - 1] === '--input' &&
        !t.startsWith('@') &&
        !t.startsWith('{') &&
        !t.includes('=') &&
        t !== '-'
          ? `@${t}`
          : t
      ),
    ],
  },
  {
    on: ['run'],
    flags: ['file', 'document', 'doc', 'pdf'],
    takesValue: true,
    hint: () => 'The document is the second argument: `eigenpal run <automation> <file>`.',
    next: (rest, v) => {
      const others = withoutFlag(rest, ['file', 'document', 'doc', 'pdf'], true);
      const [automation, ...more] = others;
      return automation && v ? ['run', automation, v, ...more] : null;
    },
  },
  {
    on: ['eval'],
    flags: ['failed', 'show-failures', 'fail-on-mismatch', 'failures'],
    takesValue: false,
    hint: () =>
      '`eigenpal eval` reports the failed examples and exits 1 when any fails. Remove the flag.',
    next: (rest) => [
      'eval',
      ...withoutFlag(rest, ['failed', 'show-failures', 'fail-on-mismatch', 'failures'], false),
    ],
  },
  {
    on: ['eval'],
    flags: ['dataset'],
    takesValue: true,
    hint: () => '`eigenpal eval` runs the whole dataset by default; `--example <name>` narrows it.',
    next: (rest) => ['eval', ...withoutFlag(rest, ['dataset'], true)],
  },
  {
    on: ['runs logs', 'runs get'],
    flags: ['failed', 'errors', 'error'],
    takesValue: false,
    hint: () =>
      '`eigenpal runs get <run>` shows the failed step and its error; `--step <name>` shows one step.',
    next: (rest) => ['runs', 'get', ...withoutFlag(rest, ['failed', 'errors', 'error'], false)],
  },
  {
    on: ['runs download'],
    flags: ['outputs', 'output', 'all', 'artifacts'],
    takesValue: false,
    hint: () => '`eigenpal runs download <run>` downloads every output file. Remove the flag.',
    next: (rest) => [
      'runs',
      'download',
      ...withoutFlag(rest, ['outputs', 'output', 'all', 'artifacts'], false),
    ],
  },
  {
    on: ['reviews list'],
    flags: ['waiting', 'pending', 'open'],
    takesValue: false,
    hint: () =>
      '`eigenpal reviews list` shows the reviews that wait for a person by default. Remove the flag; `--status` lists decided ones.',
    next: (rest) => [
      'reviews',
      'list',
      ...withoutFlag(rest, ['waiting', 'pending', 'open'], false),
    ],
  },
  {
    on: ['reviews list'],
    flags: ['state'],
    takesValue: true,
    hint: () =>
      'Use `--status <pending|approved|rejected|cancelled|all>`; without it the list shows the reviews that wait for a person.',
    next: (rest) => ['reviews', 'list', ...renameFlag(rest, ['state'], 'status')],
  },
  {
    on: ['datasets add'],
    flags: ['from', 'run', 'run-id', 'from-run-id'],
    takesValue: true,
    hint: () => 'Use `--from-run <run>`.',
    next: (rest) => [
      'datasets',
      'add',
      ...renameFlag(rest, ['from', 'run', 'run-id', 'from-run-id'], 'from-run'),
    ],
  },
  {
    on: [
      'runs list',
      'experiments list',
      'releases list',
      'reviews list',
      'variables list',
      'projects list',
      'email-servers list',
      'datasets reviews list',
    ],
    flags: ['offset', 'page', 'skip'],
    takesValue: true,
    hint: () =>
      'Lists page with `--cursor <token>` (the last line of a page prints it) or `--all`.',
    next: (rest, _v, c) => [
      ...c.path.split(' '),
      ...withoutFlag(rest, ['offset', 'page', 'skip'], true),
    ],
  },
  {
    on: ['*'],
    flags: ['sort', 'order', 'sort-by', 'order-by'],
    takesValue: true,
    hint: () => 'Lists are newest first; there is no sorting flag.',
    next: (rest, _v, c) => [
      ...c.path.split(' '),
      ...withoutFlag(rest, ['sort', 'order', 'sort-by', 'order-by'], true),
    ],
  },
  {
    on: ['*'],
    flags: ['force', 'confirm', 'non-interactive', 'no-input', 'no-prompt', 'assume-yes'],
    takesValue: false,
    hint: () => 'The answer to a confirmation is `--yes`.',
    next: (rest, _v, c) => [
      ...c.path.split(' '),
      ...withoutFlag(
        rest,
        ['force', 'confirm', 'non-interactive', 'no-input', 'no-prompt', 'assume-yes'],
        false
      ),
      '--yes',
    ],
  },
  {
    on: ['*'],
    flags: ['output', 'format', 'o'],
    takesValue: true,
    hint: () => 'Output is JSON with `--json` (automatic when piped) and human with `--no-json`.',
    next: (rest, v, c) => [
      ...c.path.split(' '),
      ...withoutFlag(rest, ['output', 'format', 'o'], true),
      v === 'json' ? '--json' : '--no-json',
    ],
  },
  {
    on: ['*'],
    flags: ['org', 'organization', 'tenant', 'workspace'],
    takesValue: true,
    hint: () =>
      'The organization comes from the sign-in. Pick another sign-in with `--profile <name>` (see `eigenpal auth list`).',
    next: () => ['auth', 'list'],
  },
];

/**
 * The hint for an unknown flag on a known command: an exact entry, then a
 * flag of this command one or two edits away, then the commands that have it.
 */
export function unknownFlagError(
  commands: readonly CommandDef[],
  command: CommandDef,
  flag: string,
  rest: string[]
): CliError {
  const name = flag.replace(/^-+/, '').replace(/=.*$/, '');
  const entry = FLAG_HINTS.find(
    (h) =>
      h.flags.includes(name) &&
      (h.on.includes('*') || h.on.includes(command.path)) &&
      !(command.flags ?? []).some((f) => f.name === name)
  );
  const message = `\`eigenpal ${command.path}\` has no flag ${flag.replace(/=.*$/, '')}.`;
  if (entry) {
    const value = entry.takesValue ? flagValue(rest, [name]) : undefined;
    const next = entry.next?.(rest, value, command) ?? null;
    return hintError('unknown_flag', message, entry.hint(value, command), next ? [next] : null);
  }
  const own = allFlags(command).filter((f) => !f.hidden);
  const ownNames = own.flatMap((f) => (f.type === 'boolean' ? [f.name, `no-${f.name}`] : [f.name]));
  // One letter is within two edits of any short name, so it only counts as a beginning (`-d`: `--data`).
  const close = nearest(name, ownNames).filter(
    (n) => n.startsWith(name) || (name.length > 1 && editDistance(name, n) <= 2)
  );
  const prefixed = ownNames.filter((n) => n.startsWith(name) || name.startsWith(n));
  const best = close[0] ?? (prefixed.length === 1 ? prefixed[0] : undefined);
  if (best)
    return hintError('unknown_flag', message, `Use \`--${best}\`.`, [
      [...command.path.split(' '), ...renameFlag(rest, [name], best)],
    ]);
  // `run` takes inputs only through `--input`: `--amount 7200` is `--input amount=7200`.
  if (command.path === 'run' && flag.startsWith('--')) {
    const inline = flag.includes('=') ? flag.slice(flag.indexOf('=') + 1) : undefined;
    const at = rest.indexOf(flag);
    const following = at >= 0 ? rest[at + 1] : undefined;
    const value = inline ?? (following && !following.startsWith('-') ? following : undefined);
    const next =
      value !== undefined && at >= 0
        ? [
            'run',
            ...rest.slice(0, at),
            '--input',
            `${name}=${value}`,
            ...rest.slice(at + (inline === undefined ? 2 : 1)),
          ]
        : null;
    return hintError(
      'unknown_flag',
      message,
      `Inputs are set with \`--input ${name}=<value>\` (repeatable), or all at once with \`--input @file.json\`. The inputs are in \`eigenpal automations get <automation>\`.`,
      next ? [next] : null
    );
  }
  const elsewhere = commands
    .filter((c) => !c.hidden && c !== command && (c.flags ?? []).some((f) => f.name === name))
    .map((c) => `eigenpal ${c.path}`);
  if (elsewhere.length)
    return hintError(
      'unknown_flag',
      message,
      `\`--${name}\` is a flag of ${elsewhere
        .slice(0, 3)
        .map((p) => `\`${p}\``)
        .join(', ')}. See \`eigenpal ${command.path} --help\`.`,
      null
    );
  return hintError(
    'unknown_flag',
    message,
    `See \`eigenpal ${command.path} --help\` for its flags.`,
    null
  );
}

// ---------------------------------------------------------------------------
// words in the wrong place, on a parsed command (CLI_SPEC 3, 16)
// ---------------------------------------------------------------------------

/**
 * Set by lane R: whether the project has an automation of this name, so
 * `eigenpal run list` hints only when `list` is not an automation.
 */
export const hintProbes = {
  automationExists: (_name: string): boolean => false,
};

const RUNS_VERBS = new Set([
  'list',
  'ls',
  'get',
  'logs',
  'download',
  'cancel',
  'rerun',
  'compare',
  'diff',
  'show',
  'status',
  'watch',
  'view',
]);
const RELEASES_VERBS = new Set(['list', 'ls', 'get', 'withdraw', 'restore', 'show', 'view']);

/**
 * Before parsing: a verb given as the automation of `run`, or a noun's verb
 * given to `release` (CLI_SPEC 3, 16 row 8). `rest` is every token after the path.
 */
export function misplacedVerbError(command: CommandDef, rest: string[]): CliError | null {
  const first = rest[0];
  const after = rest.slice(1);
  if (command.path === 'run' && first && !first.startsWith('-')) {
    if (RUNS_VERBS.has(first) && !hintProbes.automationExists(first)) {
      const verb =
        VERB_SYNONYMS[first] && first !== 'ls'
          ? (NEVER_USED_VERBS[first]?.[0] ?? first)
          : first === 'ls'
            ? 'list'
            : first;
      return hintError(
        'unknown_command',
        `\`eigenpal run ${first}\` is not a command.`,
        `Did you mean \`eigenpal runs ${verb}\`? \`eigenpal run <automation>\` starts a run.`,
        [['runs', verb, ...after]]
      );
    }
    if (['to-dataset', 'to-example'].includes(first))
      return hintError(
        'unknown_command',
        `\`eigenpal run ${first}\` is not a command.`,
        `Use \`eigenpal datasets add --from-run ${positionals(after)[0] ?? '<run>'}\`. It writes the example folder here; you commit it.`,
        [['datasets', 'add', '--from-run', positionals(after)[0] ?? '<run>']]
      );
  }
  if (command.path === 'release' && first && !first.startsWith('-')) {
    if (RELEASES_VERBS.has(first)) {
      const verb = first === 'ls' ? 'list' : ['show', 'view'].includes(first) ? 'get' : first;
      return hintError(
        'unknown_command',
        `\`eigenpal release ${first}\` is not a command.`,
        `Did you mean \`eigenpal releases ${verb}\`?`,
        [['releases', verb, ...after]]
      );
    }
    if (['create', 'new', 'cut', 'make'].includes(first))
      return hintError(
        'unknown_command',
        `\`eigenpal release ${first}\` is not a command.`,
        'Use `eigenpal release <patch|minor|major|X.Y.Z>`.',
        [['release', ...after]]
      );
    if (first === 'promote')
      return hintError(
        'unknown_command',
        '`eigenpal release promote` is not a command.',
        `Use \`eigenpal promote ${positionals(after)[0] ?? '<version>'} --to <environment>\`.`,
        [['promote', ...after]]
      );
    if (first === 'rollback')
      return hintError(
        'unknown_command',
        '`eigenpal release rollback` is not a command.',
        'Use `eigenpal rollback [version] --env <environment>`.',
        [rollbackTokens(after)]
      );
  }
  return null;
}

/**
 * Checks after parsing, before the handler: an environment given as a
 * release, `--env` for `--to`, a secret value as an argument.
 */
export function misplacedWordError(
  command: CommandDef,
  args: Record<string, unknown>,
  flags: Record<string, unknown>,
  global: Parameters<typeof carriedGlobals>[0],
  rest: string[]
): CliError | null {
  if (
    command.path === 'rollback' &&
    typeof args.version === 'string' &&
    looksLikeEnvironment(args.version)
  )
    return hintError(
      'usage',
      `${args.version} is an environment, not a release.`,
      `Write \`eigenpal rollback --env ${args.version}\`. Nothing was rolled back.`,
      [['rollback', '--env', args.version, ...rest.filter((t) => t !== args.version)]]
    );
  if (command.path === 'promote') {
    if (typeof args.version === 'string' && looksLikeEnvironment(args.version))
      return hintError(
        'usage',
        `${args.version} is an environment, not a release.`,
        `Write \`eigenpal promote --to ${args.version}\`. Nothing was promoted.`,
        [['promote', '--to', args.version, ...rest.filter((t) => t !== args.version)]]
      );
    if (
      global.env &&
      flags.to === undefined &&
      rest.some((t) => t === '--env' || t.startsWith('--env='))
    )
      return hintError(
        'usage',
        '`--env` is where the command runs, not where the release goes.',
        `The target is \`--to <environment>\`: \`eigenpal promote --to ${global.env}\`.`,
        [['promote', ...renameFlag(rest, ['env'], 'to')]]
      );
  }
  if (
    command.path === 'variables set' &&
    flags.secret === true &&
    typeof args.value === 'string' &&
    args.value !== '-' &&
    !args.value.startsWith('@')
  ) {
    const again = variablesSetCommand({ args, flags, global }, '@<path>');
    return hintError(
      'usage',
      'A secret value never travels as an argument.',
      `Read it from a file: \`${commandLine(again)}\`, or from stdin: \`-\` in place of \`@<path>\`, and \`< file\` at the end.`,
      [again]
    );
  }
  return null;
}

/** `datasets add <automation> --from-run <run>`: an argument the command does not take. */
export function excessArgumentsError(command: CommandDef, rest: string[]): CliError | null {
  if (command.path === 'datasets add')
    return hintError(
      'usage',
      '`eigenpal datasets add` takes no argument.',
      `The automation comes from the run. Write \`eigenpal datasets add --from-run ${flagValue(rest, ['from-run', 'from', 'run']) ?? '<run>'}\`.`,
      [
        [
          'datasets',
          'add',
          ...rest.filter((t, i) => t.startsWith('-') || rest[i - 1]?.startsWith('--')),
        ],
      ]
    );
  if (command.path === 'clone') {
    const project = positionals(rest)[0] ?? '<project>';
    return hintError(
      'usage',
      '`eigenpal clone` takes only the project.',
      `${CLONE_RULE} To clone somewhere else, run it from that folder.`,
      [['clone', project]]
    );
  }
  return null;
}
