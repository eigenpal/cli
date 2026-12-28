/**
 * `eigenpal setup`: make a project's repository run `eigenpal check` before a push (a pre-push hook)
 * and on every pull or merge request (a GitHub Actions workflow, a GitLab CI job), and give it a
 * lint script when it has none. Everything is added next to what the repository already has:
 * a hook manager (husky, lefthook, pre-commit), a `core.hooksPath` folder or an existing hook keeps
 * its own steps, and a second run changes nothing.
 *
 * `planSetup` reads the repository and returns the writes; `applySetup` makes them. The command
 * (`../setup.ts`) and `init` share both.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isAlias, isMap, isSeq, parseDocument, YAMLSeq, type Document, type YAMLMap } from 'yaml';
import { git } from '../../../lib/git';

/** The command every hook and pipeline runs: the project's own CLI, at its pinned version. */
export const CHECK_COMMAND = 'npx --no-install eigenpal check --no-json';
const MARK_START = '# >>> eigenpal check (eigenpal setup) >>>';
const MARK_END = '# <<< eigenpal check <<<';
/** The id of our step in lefthook and pre-commit configs. */
const STEP_ID = 'eigenpal-check';

export const GITHUB_WORKFLOW = '.github/workflows/eigenpal-check.yml';
export const GITLAB_JOB_FILE = '.gitlab/eigenpal-check.gitlab-ci.yml';
const GITLAB_CI = '.gitlab-ci.yml';

export type HookManager = 'husky' | 'lefthook' | 'pre-commit' | 'hooks-path' | 'git';
export type CiHost = 'github' | 'gitlab';

/** One file `setup` writes or found already set up, relative to the repository root. */
export interface SetupChange {
  file: string;
  action: 'create' | 'update' | 'unchanged';
  message: string;
}

interface Write extends SetupChange {
  path: string;
  content: string;
  executable?: boolean;
}

export interface SetupPlan {
  /** The repository root (absolute). */
  gitRoot: string;
  /** The project folder relative to the repository root (`.` at the root). */
  projectDir: string;
  /** The hook mechanism the pre-push step went into; null without --hooks. */
  hookManager: HookManager | null;
  /** Every file, written or already set up. */
  changes: SetupChange[];
  /** What setup could not do itself: one sentence each, with the line to add. */
  manual: string[];
  /** Commands to run after the writes (install a hook manager's hooks, install Prettier, commit). */
  next: string[];
  writes: Write[];
}

export interface SetupOptions {
  /** The project folder (holds eigenpal.config.ts). */
  projectRoot: string;
  hooks: boolean;
  ci: CiHost[];
  lint: boolean;
  /** The npm registry CI installs from by default (CI variables still override it). */
  registry?: string;
}

/** The repository root of `dir`, or null outside a Git work tree. */
export function gitRootOf(dir: string): string | null {
  const top = git(dir, ['rev-parse', '--show-toplevel']);
  return top.ok ? resolve(top.stdout.trim()) : null;
}

/**
 * The repository's default branch as this clone knows it (`origin/HEAD`, set by clone), else main.
 * Read locally: setup never reaches the network.
 */
export function defaultBranchOf(gitRoot: string): string {
  const head = git(gitRoot, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD']);
  const name = head.ok ? head.stdout.trim() : '';
  return name.startsWith('origin/') && name.length > 'origin/'.length
    ? name.slice('origin/'.length)
    : 'main';
}

/** The CI host of the repository's origin: GitHub or GitLab, or null when the host says neither. */
export function ciHostOf(origin: string | null | undefined): CiHost | null {
  if (!origin) return null;
  const host = (
    origin.match(/^[a-z+]+:\/\/(?:[^@/]+@)?([^/:]+)/i)?.[1] ??
    origin.match(/^[^@/]+@([^:/]+):/)?.[1] ??
    ''
  ).toLowerCase();
  if (/(^|\.)github\b/.test(host) || host.startsWith('github')) return 'github';
  if (/gitlab/.test(host)) return 'gitlab';
  return null;
}

export function planSetup(options: SetupOptions): SetupPlan {
  const projectRoot = resolve(options.projectRoot);
  const gitRoot = gitRootOf(projectRoot);
  if (!gitRoot) throw new NotAGitRepository(projectRoot);
  const projectDir = toPosix(relative(gitRoot, projectRoot)) || '.';
  const plan: SetupPlan = {
    gitRoot,
    projectDir,
    hookManager: null,
    changes: [],
    manual: [],
    next: [],
    writes: [],
  };
  if (options.hooks) planHook(plan);
  for (const host of options.ci) {
    if (host === 'github') planGithub(plan, options.registry);
    else planGitlab(plan, options.registry);
  }
  if (options.lint) planLint(plan, projectRoot);
  return plan;
}

export function applySetup(plan: SetupPlan): void {
  for (const write of plan.writes) {
    mkdirSync(dirname(write.path), { recursive: true });
    writeFileSync(write.path, write.content);
    if (write.executable) chmodSync(write.path, 0o755);
  }
}

export class NotAGitRepository extends Error {
  constructor(readonly dir: string) {
    super(`${dir} is not in a Git repository.`);
  }
}

// ---------------------------------------------------------------------------
// The pre-push hook
// ---------------------------------------------------------------------------

/** The shell lines our step adds to a hook script. */
function shellBlock(projectDir: string): string {
  const dir = projectDir === '.' ? '' : `/${shellArg(projectDir)}`;
  return [
    MARK_START,
    '# Checks the EigenPal project before every push: the TypeScript typecheck, the lint script,',
    '# the workflow graph and the datasets, the way the EigenPal build does.',
    '# Skip it once with `git push --no-verify`. Before `npm install` there is nothing to run it with.',
    `eigenpal_project="$(git rev-parse --show-toplevel)"${dir}`,
    'if [ -e "$eigenpal_project/node_modules/.bin/eigenpal" ]; then',
    `  ( cd "$eigenpal_project" && ${CHECK_COMMAND} ) </dev/null || {`,
    `    echo "${CHECK_FAILED}" >&2`,
    '    exit 1',
    '  }',
    'else',
    `  echo "eigenpal check skipped: the project's dependencies are not installed (npm install${projectDir === '.' ? '' : ' in $eigenpal_project'})." >&2`,
    'fi',
    MARK_END,
    '',
  ].join('\n');
}

/** The line our hook prints when the check stops a push (`projects create` shows it). */
export const CHECK_FAILED =
  'eigenpal check failed, so Git did not push. Fix what it reports, or skip it once with git push --no-verify.';

/** A word for a POSIX shell: as it is when it is safe, else in single quotes. */
export function shellArg(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/** A YAML scalar: plain when it is safe, else double-quoted (JSON strings are valid YAML). */
function yamlScalar(value: string): string {
  return /^[\w./][\w ./@-]*$/.test(value) && !value.endsWith(' ') ? value : JSON.stringify(value);
}

/** Write YAML back without folding long lines or respacing flow lists the file already had. */
function yamlText(doc: Document): string {
  return doc.toString({ lineWidth: 0, flowCollectionPadding: false });
}

/** Whether a hook or config already runs our check (ours, or one a person added by hand). */
function runsCheck(text: string): boolean {
  return text.includes(MARK_START) || /\beigenpal\s+check\b/.test(text);
}

function planHook(plan: SetupPlan): void {
  const root = plan.gitRoot;
  const hooksPath = git(root, ['config', '--get', 'core.hooksPath']);
  const configured = hooksPath.ok ? hooksPath.stdout.trim() : '';
  const lefthook = LEFTHOOK_FILES.find((name) => existsSync(join(root, name)));
  // A .husky folder counts only while Git runs its hooks (or no other hooks path is set): with
  // core.hooksPath somewhere else, a step in .husky/pre-push would never run.
  const husky =
    /(^|[/\\])\.husky([/\\]_)?[/\\]?$/.test(configured) ||
    (!configured && existsSync(join(root, '.husky')));
  if (lefthook) return planLefthook(plan, lefthook);
  if (husky) return planHusky(plan, /(^|[/\\])\.husky[/\\]?$/.test(configured));
  if (existsSync(join(root, PRE_COMMIT_FILE))) return planPreCommit(plan);
  if (configured) {
    const dir = resolve(root, configured.replace(/^~(?=$|\/)/, homedir()));
    if (!isInside(root, dir)) {
      plan.hookManager = 'hooks-path';
      plan.manual.push(
        `Git runs its hooks from ${configured} (core.hooksPath), which is outside this repository and may serve every repository on this machine, so setup left it alone. Add this line to its pre-push hook: ${hookLine(plan.projectDir)}`
      );
      return;
    }
    plan.hookManager = 'hooks-path';
    return planScriptHook(plan, join(dir, 'pre-push'), { shebang: true });
  }
  plan.hookManager = 'git';
  const hooks = git(root, ['rev-parse', '--git-path', 'hooks']);
  const dir = resolve(root, hooks.ok ? hooks.stdout.trim() : '.git/hooks');
  // .git/hooks is not part of the repository: a fresh clone runs `eigenpal setup --ci none` again.
  planScriptHook(plan, join(dir, 'pre-push'), { shebang: true });
}

/** The one line for a hook somebody else manages, to paste by hand. */
function hookLine(projectDir: string): string {
  return projectDir === '.' ? CHECK_COMMAND : `(cd ${shellArg(projectDir)} && ${CHECK_COMMAND})`;
}

function cdPrefix(projectDir: string): string {
  return projectDir === '.' ? '' : `cd ${shellArg(projectDir)} && `;
}

/** Our block in a hook that holds no step besides it (a hook `setup` created), else null. */
export function onlyCheckBlock(text: string): string | null {
  const start = text.indexOf(MARK_START);
  const end = text.indexOf(MARK_END);
  if (start === -1 || end < start) return null;
  const rest = text.slice(0, start).replace(/^#!.*/, '') + text.slice(end + MARK_END.length);
  return rest.trim() === '' ? `${text.slice(start, end + MARK_END.length)}\n` : null;
}

/** A hook script with our block right after its shebang (and husky's own source line). */
export function withCheckBlock(text: string, block: string): string {
  const lines = text.split('\n');
  let at = lines[0]?.startsWith('#!') ? 1 : 0;
  while (at < lines.length && /husky\.sh/.test(lines[at] ?? '')) at++;
  return [...lines.slice(0, at), block, ...lines.slice(at)].join('\n');
}

/**
 * Add our block to a shell hook (or create it). Our block goes right after the shebang (and husky's
 * own source line), before the hook's steps, so a trailing `exit 0` of theirs cannot skip it. A hook
 * in another language is left alone and named in `manual`.
 */
function planScriptHook(
  plan: SetupPlan,
  path: string,
  options: { shebang: boolean; huskySource?: boolean }
): void {
  const file = shown(plan.gitRoot, path);
  if (!existsSync(path)) {
    const head = options.shebang ? '#!/bin/sh\n' : '';
    const husky = options.huskySource ? '. "$(dirname -- "$0")/_/husky.sh"\n' : '';
    add(plan, {
      file,
      path,
      action: 'create',
      message: 'pre-push hook that runs eigenpal check',
      content: `${head}${husky}${shellBlock(plan.projectDir)}`,
      executable: true,
    });
    return;
  }
  const text = readFileSync(path, 'utf8');
  if (runsCheck(text)) {
    plan.changes.push({
      file,
      action: 'unchanged',
      message: 'pre-push hook already runs eigenpal check',
    });
    return;
  }
  const shebang = /^#!.*/.exec(text)?.[0];
  if (shebang && !/\b(sh|bash|zsh|dash|ksh)\b/.test(shebang)) {
    plan.manual.push(
      `${file} is not a shell script (${shebang}), so setup left it alone. Make it run: ${hookLine(plan.projectDir)}`
    );
    return;
  }
  add(plan, {
    file,
    path,
    action: 'update',
    message: 'added eigenpal check before the steps of the existing pre-push hook',
    content: withCheckBlock(text, shellBlock(plan.projectDir)),
    executable: true,
  });
}

function planHusky(plan: SetupPlan, legacy: boolean): void {
  plan.hookManager = 'husky';
  // husky 9 runs `.husky/pre-push` with sh (no shebang); husky 8 needs the shebang and its source line.
  planScriptHook(plan, join(plan.gitRoot, '.husky', 'pre-push'), {
    shebang: legacy,
    huskySource: legacy,
  });
  if (!git(plan.gitRoot, ['config', '--get', 'core.hooksPath']).ok)
    // husky installs its hooks from its prepare script.
    plan.next.push(`${cdPrefix(plan.projectDir)}npm install`);
}

const LEFTHOOK_FILES = [
  'lefthook.yml',
  '.lefthook.yml',
  'lefthook.yaml',
  '.lefthook.yaml',
  'lefthook.json',
  '.lefthook.json',
  'lefthook.toml',
  '.lefthook.toml',
];

function planLefthook(plan: SetupPlan, name: string): void {
  plan.hookManager = 'lefthook';
  const path = join(plan.gitRoot, name);
  if (!/\.ya?ml$/.test(name)) {
    plan.manual.push(
      `${name} is not YAML, so setup left it alone. Add a pre-push command named ${STEP_ID} that runs: ${hookLine(plan.projectDir)}`
    );
    return;
  }
  const doc = parseYaml(plan, path, name);
  if (!doc) return;
  const prePush = doc.get('pre-push', true);
  if (prePush !== undefined && !isMap(prePush)) {
    plan.manual.push(
      `pre-push in ${name} is not a map, so setup left it alone. Add a command named ${STEP_ID} that runs: ${hookLine(plan.projectDir)}`
    );
    return;
  }
  if (prePush && runsCheck(JSON.stringify(prePush.toJSON()))) {
    plan.changes.push({
      file: name,
      action: 'unchanged',
      message: 'lefthook pre-push already runs eigenpal check',
    });
    return;
  }
  const step: Record<string, string> = { run: CHECK_COMMAND };
  if (plan.projectDir !== '.') step.root = `${plan.projectDir}/`;
  const jobs = prePush?.get('jobs', true);
  if (isSeq(jobs)) jobs.add(doc.createNode({ name: STEP_ID, ...step }));
  else doc.setIn(['pre-push', 'commands', STEP_ID], doc.createNode(step));
  add(plan, {
    file: name,
    path,
    action: 'update',
    message: `added the pre-push command ${STEP_ID} to lefthook`,
    content: yamlText(doc),
  });
  plan.next.push('npx lefthook install');
}

const PRE_COMMIT_FILE = '.pre-commit-config.yaml';

function planPreCommit(plan: SetupPlan): void {
  plan.hookManager = 'pre-commit';
  const path = join(plan.gitRoot, PRE_COMMIT_FILE);
  const doc = parseYaml(plan, path, PRE_COMMIT_FILE);
  if (!doc) return;
  const text = readFileSync(path, 'utf8');
  if (runsCheck(text) || text.includes(STEP_ID)) {
    plan.changes.push({
      file: PRE_COMMIT_FILE,
      action: 'unchanged',
      message: 'pre-commit already runs eigenpal check',
    });
    return;
  }
  const repos = doc.get('repos', true);
  if (repos !== undefined && !isSeq(repos)) {
    plan.manual.push(
      `repos in ${PRE_COMMIT_FILE} is not a list, so setup left it alone. Add a local pre-push hook that runs: ${hookLine(plan.projectDir)}`
    );
    return;
  }
  const entry =
    plan.projectDir === '.'
      ? CHECK_COMMAND
      : `sh -c ${shellArg(`cd ${shellArg(plan.projectDir)} && ${CHECK_COMMAND}`)}`;
  const repo = doc.createNode({
    repo: 'local',
    hooks: [
      {
        id: STEP_ID,
        name: 'eigenpal check',
        entry,
        language: 'system',
        pass_filenames: false,
        always_run: true,
        stages: ['pre-push'],
      },
    ],
  });
  if (repos) repos.add(repo);
  else doc.set('repos', doc.createNode([repo]));
  add(plan, {
    file: PRE_COMMIT_FILE,
    path,
    action: 'update',
    message: `added the pre-push hook ${STEP_ID} to pre-commit`,
    content: yamlText(doc),
  });
  plan.next.push('pre-commit install --hook-type pre-push');
}

function parseYaml(plan: SetupPlan, path: string, name: string): Document | null {
  const doc = parseDocument(readFileSync(path, 'utf8'));
  if (doc.errors.length || (doc.contents !== null && !isMap(doc.contents))) {
    plan.manual.push(
      `${name} could not be read as a YAML map (${doc.errors[0]?.message ?? 'not a map'}), so setup left it alone. Add a step that runs: ${hookLine(plan.projectDir)}`
    );
    return null;
  }
  return doc;
}

// ---------------------------------------------------------------------------
// CI
// ---------------------------------------------------------------------------

const CHECK_EXPLAINED =
  '# `eigenpal check` type-checks the whole project, runs its lint script and checks the workflow graph\n# and the datasets, the way the EigenPal build does.';

export function githubWorkflow(
  projectDir: string,
  registry?: string,
  defaultBranch = 'main'
): string {
  const lock = yamlScalar(
    projectDir === '.' ? 'package-lock.json' : `${projectDir}/package-lock.json`
  );
  const registryValue = registry
    ? `\${{ vars.NPM_REGISTRY || '${registry.replace(/'/g, "''")}' }}`
    : '${{ vars.NPM_REGISTRY }}';
  return `# Written by \`eigenpal setup\`: runs \`eigenpal check\` on every pull request and on pushes to ${defaultBranch}.
${CHECK_EXPLAINED}
#
# Private npm registry: set the repository variable NPM_REGISTRY (Settings > Secrets and variables >
# Actions > Variables) and, when it needs a sign-in, the secret NPM_TOKEN.
# Optional: with the secret EIGENPAL_API_KEY (and the variable EIGENPAL_BASE_URL for a self-hosted
# EigenPal) the models and environments of eigenpal.config.ts are checked against the server too.
name: EigenPal check

on:
  pull_request:
  push:
    branches: [${yamlScalar(defaultBranch)}]

permissions:
  contents: read

jobs:
  check:
    runs-on: ubuntu-latest
    defaults:
      run:
        working-directory: ${yamlScalar(projectDir)}
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 24
          cache: npm
          cache-dependency-path: ${lock}
          registry-url: ${registryValue}
      - run: npm ci
        env:
          NODE_AUTH_TOKEN: \${{ secrets.NPM_TOKEN }}
      # The EigenPal key reaches only this step, not the install scripts of the dependencies.
      - run: ${CHECK_COMMAND}
        env:
          EIGENPAL_API_KEY: \${{ secrets.EIGENPAL_API_KEY }}
          EIGENPAL_BASE_URL: \${{ vars.EIGENPAL_BASE_URL }}
`;
}

export function gitlabJob(projectDir: string, stage: string, registry?: string): string {
  const lock = yamlScalar(
    projectDir === '.' ? 'package-lock.json' : `${projectDir}/package-lock.json`
  );
  return `# Written by \`eigenpal setup\`: runs \`eigenpal check\` on every merge request and on the default branch.
${CHECK_EXPLAINED}
#
# Set these in Settings > CI/CD > Variables (they override the defaults below):
#   NPM_REGISTRY         a private npm registry to install from (for example a Nexus or Artifactory proxy)
#   NPM_TOKEN            its token, when it needs a sign-in (masked)
#   EIGENPAL_NODE_IMAGE  the Node.js image, for runners that pull from an internal registry
#   EIGENPAL_API_KEY     (masked) and EIGENPAL_BASE_URL, optional: the models and environments of
#                        eigenpal.config.ts are then checked against the server too
eigenpal-check:
  stage: ${stage}
  image: $EIGENPAL_NODE_IMAGE
  variables:
    EIGENPAL_NODE_IMAGE: node:24
    NPM_REGISTRY: ${JSON.stringify(registry ?? '')}
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
  cache:
    key:
      files:
        - ${lock}
    paths:
      - .npm/
  script:
${projectDir === '.' ? '' : `    - ${yamlScalar(`cd ${shellArg(projectDir)}`)}\n`}    - 'if [ -n "$NPM_REGISTRY" ]; then npm config set registry "$NPM_REGISTRY"; fi'
    - 'if [ -n "$NPM_REGISTRY" ] && [ -n "$NPM_TOKEN" ]; then REGISTRY_PATH="\${NPM_REGISTRY#*:}"; npm config set "\${REGISTRY_PATH%/}/:_authToken" "$NPM_TOKEN"; fi'
    - npm ci --cache "$CI_PROJECT_DIR/.npm" --prefer-offline
    - ${CHECK_COMMAND}
`;
}

function planGithub(plan: SetupPlan, registry?: string): void {
  const path = join(plan.gitRoot, GITHUB_WORKFLOW);
  if (existsSync(path)) {
    plan.changes.push({
      file: GITHUB_WORKFLOW,
      action: 'unchanged',
      message: 'GitHub Actions workflow already there (left as it is)',
    });
    return;
  }
  add(plan, {
    file: GITHUB_WORKFLOW,
    path,
    action: 'create',
    message: 'GitHub Actions workflow that runs eigenpal check on every pull request',
    content: githubWorkflow(plan.projectDir, registry, defaultBranchOf(plan.gitRoot)),
  });
}

function planGitlab(plan: SetupPlan, registry?: string): void {
  const ciPath = join(plan.gitRoot, GITLAB_CI);
  const jobPath = join(plan.gitRoot, GITLAB_JOB_FILE);
  let stage = 'test';
  let ciDoc: Document | null = null;
  if (existsSync(ciPath)) {
    ciDoc = parseDocument(readFileSync(ciPath, 'utf8'));
    if (ciDoc.errors.length || (ciDoc.contents !== null && !isMap(ciDoc.contents))) {
      plan.manual.push(
        `${GITLAB_CI} could not be read as a YAML map, so setup did not change it. Add \`include: { local: ${GITLAB_JOB_FILE} }\` to it.`
      );
      ciDoc = null;
    } else {
      // A pipeline with its own stages and no `test`: run first, in .pre, which every pipeline has.
      const stages = pipelineJs(ciDoc).stages;
      if (Array.isArray(stages) && !stages.some((item) => String(item) === 'test')) stage = '.pre';
    }
  }
  if (existsSync(jobPath))
    plan.changes.push({
      file: GITLAB_JOB_FILE,
      action: 'unchanged',
      message: 'GitLab CI job already there (left as it is)',
    });
  else
    add(plan, {
      file: GITLAB_JOB_FILE,
      path: jobPath,
      action: 'create',
      message: 'GitLab CI job that runs eigenpal check on every merge request',
      content: gitlabJob(plan.projectDir, stage, registry),
    });

  if (!existsSync(ciPath)) {
    add(plan, {
      file: GITLAB_CI,
      path: ciPath,
      action: 'create',
      message: `GitLab CI pipeline that includes ${GITLAB_JOB_FILE}`,
      content: `include:\n  - local: ${GITLAB_JOB_FILE}\n`,
    });
    return;
  }
  if (!ciDoc) return;
  if (includes(ciDoc, GITLAB_JOB_FILE)) {
    plan.changes.push({
      file: GITLAB_CI,
      action: 'unchanged',
      message: `already includes ${GITLAB_JOB_FILE}`,
    });
    return;
  }
  const entry = ciDoc.createNode({ local: GITLAB_JOB_FILE });
  const include = ciDoc.get('include', true);
  if (isAlias(include) || (isSeq(include) && include.items.some(isAlias))) {
    // An anchored include cannot take an entry without changing what the anchor means elsewhere.
    plan.manual.push(
      `The include of ${GITLAB_CI} uses a YAML alias, so setup did not change it. Add \`- local: ${GITLAB_JOB_FILE}\` to it.`
    );
    return;
  }
  if (include === undefined || include === null) {
    ciDoc.set('include', ciDoc.createNode([entry]));
    // A new `include` reads best at the top, where GitLab's own examples put it. An existing one stays
    // where it is (an alias in it may need an anchor above it).
    const map = ciDoc.contents as YAMLMap;
    const at = map.items.findIndex((pair) => String(toJs(pair.key)) === 'include');
    if (at > 0) map.items.unshift(...map.items.splice(at, 1));
  } else if (isSeq(include)) include.add(entry);
  else {
    // A single include (a path or a map): the same node, with its comments, becomes the first item.
    const list = new YAMLSeq(ciDoc.schema);
    list.items.push(include, entry);
    ciDoc.set('include', list);
  }
  add(plan, {
    file: GITLAB_CI,
    path: ciPath,
    action: 'update',
    message: `added include ${GITLAB_JOB_FILE}`,
    content: yamlText(ciDoc),
  });
}

/** The pipeline as plain values, aliases resolved; empty when it cannot be resolved. */
function pipelineJs(doc: Document): Record<string, unknown> {
  try {
    const value = doc.toJS() as unknown;
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function includes(doc: Document, file: string): boolean {
  const value = pipelineJs(doc).include;
  const list = Array.isArray(value) ? value : value === undefined ? [] : [value];
  return list.some(
    (item) =>
      item === file ||
      item === `/${file}` ||
      (typeof item === 'object' &&
        item !== null &&
        [file, `/${file}`].includes(String((item as { local?: unknown }).local)))
  );
}

function toJs(node: unknown): unknown {
  return node && typeof node === 'object' && 'toJSON' in node
    ? (node as { toJSON(): unknown }).toJSON()
    : node;
}

// ---------------------------------------------------------------------------
// Lint
// ---------------------------------------------------------------------------

/** Lint and format tools by config file, and the lint script each gets. */
const LINTERS: Array<{ tool: string; files: string[]; packageKey?: string; script: string }> = [
  {
    tool: 'eslint',
    files: [
      'eslint.config.js',
      'eslint.config.mjs',
      'eslint.config.cjs',
      'eslint.config.ts',
      'eslint.config.mts',
      'eslint.config.cts',
      '.eslintrc',
      '.eslintrc.js',
      '.eslintrc.cjs',
      '.eslintrc.json',
      '.eslintrc.yml',
      '.eslintrc.yaml',
    ],
    packageKey: 'eslintConfig',
    script: 'eslint .',
  },
  { tool: '@biomejs/biome', files: ['biome.json', 'biome.jsonc'], script: 'biome check .' },
  { tool: 'oxlint', files: ['.oxlintrc.json', 'oxlint.json'], script: 'oxlint' },
  { tool: 'dprint', files: ['dprint.json', '.dprint.json'], script: 'dprint check' },
  {
    tool: 'prettier',
    files: [
      '.prettierrc',
      '.prettierrc.json',
      '.prettierrc.json5',
      '.prettierrc.yml',
      '.prettierrc.yaml',
      '.prettierrc.toml',
      '.prettierrc.js',
      '.prettierrc.cjs',
      '.prettierrc.mjs',
      'prettier.config.js',
      'prettier.config.cjs',
      'prettier.config.mjs',
      'prettier.config.ts',
    ],
    packageKey: 'prettier',
    script: 'prettier --check .',
  },
];

/** What the starter writes; ignores what EigenPal writes or vendors. */
export const PRETTIER_CONFIG = '{ "singleQuote": true, "printWidth": 100 }\n';
export const PRETTIER_IGNORE = `node_modules
# Dataset JSON keeps the form EigenPal writes it in.
**/dataset/
.eigenpal
dist
# Generated by \`eigenpal check --fix\` and \`eigenpal dev\`: left as written, so it stays unchanged.
eigenpal-env.d.ts
# The EigenPal skill (\`eigenpal skill install\`, \`init\`, \`clone\`) is vendored: left as installed.
**/skills/eigenpal/
`;

/**
 * `eigenpal check` runs the project's `lint` script. A project without one gets one: for the linter
 * or formatter it already configures, else Prettier with the starter's config.
 */
function planLint(plan: SetupPlan, projectRoot: string): void {
  const pkgPath = join(projectRoot, 'package.json');
  const pkgFile = shown(plan.gitRoot, pkgPath);
  if (!existsSync(pkgPath)) {
    plan.manual.push(
      'The project has no package.json, so setup added no lint script. Run `npm init -y`, then setup again.'
    );
    return;
  }
  const raw = readFileSync(pkgPath, 'utf8');
  let pkg: Record<string, unknown>;
  try {
    pkg = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    plan.manual.push(`${pkgFile} is not valid JSON, so setup added no lint script.`);
    return;
  }
  const scripts = { ...((pkg.scripts as Record<string, string> | undefined) ?? {}) };
  const added: Record<string, string> = {};
  if (scripts.lint) {
    plan.changes.push({
      file: pkgFile,
      action: 'unchanged',
      message: `has a lint script (${scripts.lint}); eigenpal check runs it`,
    });
    return;
  }
  const deps = {
    ...((pkg.dependencies as Record<string, string> | undefined) ?? {}),
    ...((pkg.devDependencies as Record<string, string> | undefined) ?? {}),
  };
  const roots = [...new Set([projectRoot, plan.gitRoot])];
  const found = LINTERS.find(
    (linter) =>
      (linter.packageKey !== undefined && pkg[linter.packageKey] !== undefined) ||
      linter.files.some((file) => roots.some((root) => existsSync(join(root, file))))
  );
  const linter = found ?? LINTERS.find((l) => l.tool === 'prettier')!;
  if (!found) {
    add(plan, {
      file: shown(plan.gitRoot, join(projectRoot, '.prettierrc.json')),
      path: join(projectRoot, '.prettierrc.json'),
      action: 'create',
      message: 'Prettier config (the project had no lint or format config)',
      content: PRETTIER_CONFIG,
    });
    if (!existsSync(join(projectRoot, '.prettierignore')))
      add(plan, {
        file: shown(plan.gitRoot, join(projectRoot, '.prettierignore')),
        path: join(projectRoot, '.prettierignore'),
        action: 'create',
        message: 'Prettier ignore file (leaves dataset JSON and generated files alone)',
        content: PRETTIER_IGNORE,
      });
    if (!scripts.format) added.format = 'prettier --write .';
  }
  added.lint = linter.script;
  add(plan, {
    file: pkgFile,
    path: pkgPath,
    action: 'update',
    message: `added the lint script \`${linter.script}\`${found ? ` for the ${linter.tool} config it has` : ''}${found ? '' : ' and the format script'}; eigenpal check runs it`,
    content: withPackageScripts(raw, added),
  });
  if (!deps[linter.tool])
    plan.next.push(`${cdPrefix(plan.projectDir)}npm install --save-dev ${linter.tool}`);
  // New Prettier rules fail every file not yet in its format, and the hook would refuse the next push.
  if (!found) plan.next.push(`${cdPrefix(plan.projectDir)}npm run format`);
}

/**
 * `raw` (a package.json) with `scripts` entries added at the end of its `scripts` object, or a new `scripts`
 * object at the end of the file. Everything else stays as written: indentation, inline objects, key order,
 * the final newline. Only the inserted text is new.
 */
export function withPackageScripts(raw: string, scripts: Record<string, string>): string {
  const entries = Object.entries(scripts);
  if (!entries.length) return raw;
  // One pass over the JSON text: the top-level object's braces and the braces of its `scripts` value.
  let depth = 0;
  let key: string | undefined;
  let rootOpen = -1;
  let rootClose = -1;
  let scriptsOpen = -1;
  let scriptsClose = -1;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]!;
    if (c === '"') {
      let end = i + 1;
      while (end < raw.length && raw[end] !== '"') end += raw[end] === '\\' ? 2 : 1;
      if (depth === 1 && /^\s*:/.test(raw.slice(end + 1)))
        key = JSON.parse(raw.slice(i, end + 1)) as string;
      i = end;
    } else if (c === '{' || c === '[') {
      depth++;
      if (depth === 1) rootOpen = i;
      else if (depth === 2 && c === '{' && key === 'scripts' && scriptsOpen < 0) scriptsOpen = i;
    } else if (c === '}' || c === ']') {
      if (depth === 2 && scriptsOpen >= 0 && scriptsClose < 0) scriptsClose = i;
      if (depth === 1) rootClose = i;
      depth--;
    }
  }
  const unit = raw.match(/^[ \t]+(?=")/m)?.[0] ?? '  ';
  // The file's own line ending: a CRLF package.json stays CRLF throughout.
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const colon = /"\s*:\s/.test(raw) ? ': ' : ':';
  const member = ([k, v]: [string, string]) => `${JSON.stringify(k)}${colon}${JSON.stringify(v)}`;
  /** Insert members at the end of the object `open`..`close`, in that object's own style. */
  const insert = (open: number, close: number, members: string[], fallbackIndent: string) => {
    const inner = raw.slice(open + 1, close);
    const lastEnd = open + 1 + inner.trimEnd().length;
    const empty = !inner.trim();
    // The indentation of the line the object starts on (where its closing brace goes when it was `{}`).
    const closeIndent = /^[ \t]*/.exec(raw.slice(raw.lastIndexOf('\n', open) + 1))![0];
    const multiline =
      inner.includes('\n') || (empty && raw.slice(rootOpen, rootClose).includes('\n'));
    if (!multiline) {
      const sep = /,\s/.test(inner) || !inner.includes(',') ? ', ' : ',';
      const text = empty ? members.join(sep) : `${sep}${members.join(sep)}`;
      return raw.slice(0, lastEnd) + text + raw.slice(lastEnd);
    }
    const lineStart = raw.lastIndexOf('\n', lastEnd - 1) + 1;
    const indent = empty
      ? closeIndent + fallbackIndent
      : (/^[ \t]*/.exec(raw.slice(lineStart))?.[0] ?? closeIndent + fallbackIndent);
    const text = members.map((m) => `${eol}${indent}${m}`).join(',');
    return empty
      ? `${raw.slice(0, open + 1)}${text}${eol}${closeIndent}${raw.slice(close)}`
      : `${raw.slice(0, lastEnd)},${text}${raw.slice(lastEnd)}`;
  };
  if (scriptsOpen >= 0 && scriptsClose > scriptsOpen)
    return insert(scriptsOpen, scriptsClose, entries.map(member), unit);
  if (rootOpen < 0 || rootClose < 0) throw new Error('package.json has no top-level object');
  const multiline = raw.slice(rootOpen, rootClose).includes('\n');
  const rootIndent = /(?:^|\n)([ \t]*)$/.exec(raw.slice(0, rootClose))?.[1] ?? '';
  const object = multiline
    ? `{${entries.map((e) => `${eol}${rootIndent}${unit}${unit}${member(e)}`).join(',')}${eol}${rootIndent}${unit}}`
    : `{ ${entries.map(member).join(', ')} }`;
  return insert(rootOpen, rootClose, [`${JSON.stringify('scripts')}${colon}${object}`], unit);
}

// ---------------------------------------------------------------------------

function add(plan: SetupPlan, write: Write): void {
  plan.writes.push(write);
  plan.changes.push({ file: write.file, action: write.action, message: write.message });
}

function isInside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** A path as the result shows it: relative to the repository root when inside it. */
function shown(root: string, path: string): string {
  return isInside(root, path) ? toPosix(relative(root, path)) : path;
}

function toPosix(path: string): string {
  return path.split(sep).join('/');
}
