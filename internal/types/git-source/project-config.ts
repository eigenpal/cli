/**
 * `eigenpal.config.ts`, read as data (docs/PROJECT_ENVIRONMENTS.md).
 *
 * The file is a plain static object literal:
 *
 *     export default {
 *       environments: {
 *         dev: { repo: 'https://gitlab.example/eig/automations', branch: 'main', path: '.' },
 *         t: { repo: 'https://gitlab.example/eig/automations', branch: 'deploy/t', path: '.' },
 *         p: { repo: 'https://gitlab.example/eig/prod', branch: 'main', path: 'mortgage' },
 *       },
 *     } satisfies EigenPalConfig;
 *
 * so an installation reads it from Git without running the repository's code:
 * {@link readProjectConfig} parses the text (comments, quotes of every kind, trailing commas,
 * `satisfies` / `as const` are fine; a computed value is refused, naming its line) and
 * {@link parseProjectConfig} checks the value. {@link setProjectEnvironments} rewrites the
 * `environments` of a file's text and leaves the rest of it as it was (the first promotion's
 * setup commit).
 *
 * `environments` maps an environment name (one of the installation's `promotion.environments`)
 * to where the project lives there: the repository's web address, the branch that environment
 * runs and the project's folder in it (`.` for the repository root). No `environments`, or only
 * the first environment, is a project that lives in the editable environment only.
 *
 * Pure: no file system, no network. The CLI, the worker and the app share it.
 */
import { parse } from '@babel/parser';
import type { ExportDefaultDeclaration, Expression, ObjectProperty } from '@babel/types';
import { z } from 'zod';

/** The file (`ROOT_CONFIG_FILE`, `PROJECT_CONFIG_FILE` elsewhere: the same name). */
const PROJECT_CONFIG_FILE = 'eigenpal.config.ts';

/** Environment names: lower case letters, digits and dashes, as `promotion.environments[].name`. */
export const PROJECT_ENVIRONMENT_NAME = /^[a-z0-9][a-z0-9-]*$/;

/** Why `branch` is not a short branch name an environment can run, or null when it is. */
export function projectBranchError(branch: string): string | null {
  if (branch.trim() === '') return 'is empty';
  if (/\s/.test(branch)) return 'has whitespace';
  if (branch.startsWith('refs/')) return 'starts with "refs/": give the short name';
  if (/[*?~^:\\[\]]/.test(branch) || [...branch].some((c) => c.charCodeAt(0) < 32))
    return 'has a character Git does not allow in a branch name';
  if (branch.startsWith('/') || branch.endsWith('/') || branch.includes('//'))
    return 'has an empty path segment';
  if (branch.includes('..') || branch.includes('@{')) return 'contains ".." or "@{"';
  if (branch.startsWith('-')) return 'starts with "-"';
  if (
    branch.endsWith('.') ||
    branch.split('/').some((p) => p.startsWith('.') || p.endsWith('.lock'))
  )
    return 'has a segment that starts with "." or ends with "." or ".lock"';
  return null;
}

/** Why `path` is not a project folder (`.` or `a/b`, relative), or null when it is. */
export function projectPathError(path: string): string | null {
  if (path === '' || path === '.' || path === './') return null;
  if (path.includes('\\') || path.includes('\0')) return 'has a backslash or a null character';
  if (path.startsWith('/')) return 'starts with "/": give a folder relative to the repository root';
  const parts = path.replace(/^\.\//, '').replace(/\/$/, '').split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..'))
    return 'has an empty, "." or ".." segment';
  return null;
}

/** `path` as a repository-relative folder: '' for the root (`.`), never a leading `./` or trailing `/`. */
export function normalizeEnvironmentPath(path: string): string {
  if (path === '.' || path === './' || path === '') return '';
  return path.replace(/^\.\//, '').replace(/\/$/, '');
}

/** A repository address read from `repo`. */
export interface RepositoryAddress {
  /** Lower-cased host (and port): `gitlab.example.com`. */
  host: string;
  /** The repository path on the host: `owner/name`, or a GitLab project's full path. */
  path: string;
  /** `https://<host>/<path>`, without `.git` or a trailing slash. */
  url: string;
}

/**
 * The repository a `repo` value names, or null when it is not a web address of one
 * (`https://<host>/<owner>/<name>`, optionally ending in `.git`).
 */
export function parseRepositoryUrl(value: string): RepositoryAddress | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password || url.search || url.hash) return null;
  let parts: string[];
  try {
    parts = url.pathname
      .replace(/\/+$/, '')
      .replace(/\.git$/, '')
      .split('/')
      .filter(Boolean)
      .map((p) => decodeURIComponent(p));
  } catch {
    return null;
  }
  // Checked after decoding: `a%2F..%2Fb` would otherwise put `..` (or another `/`) in the path an
  // environment's credential reaches the Git host's API with.
  if (
    parts.length < 2 ||
    parts.some((p) => p === '.' || p === '..' || p === '-' || /[/\\]/.test(p))
  )
    return null;
  const host = url.host.toLowerCase();
  const path = parts.join('/');
  return { host, path, url: `${url.protocol}//${host}/${path}` };
}

/** Whether two `repo` values name the same repository (host and path, ignoring case). */
export function sameRepository(a: string, b: string): boolean {
  const x = parseRepositoryUrl(a);
  const y = parseRepositoryUrl(b);
  return !!x && !!y && x.host === y.host && x.path.toLowerCase() === y.path.toLowerCase();
}

/** A canonical model id: `provider/model`, as the installation's model catalog lists it. */
const CANONICAL_MODEL_ID = /^[a-z0-9][a-z0-9_.-]*\/[^\s/][^\s]*$/i;

/** The roles a project names a default model for, with the installation role each must have. */
export const PROJECT_MODEL_ROLES = ['default', 'judge', 'ocr'] as const;
export type ProjectModelRole = (typeof PROJECT_MODEL_ROLES)[number];

const modelId = (role: string) =>
  z
    .string({ error: `models.${role} is a model id, such as 'openai/gpt-5.4'` })
    .refine((value) => CANONICAL_MODEL_ID.test(value), {
      message: `Use a canonical provider/model id, such as 'openai/gpt-5.4'`,
    });

/**
 * Default models by role (`models`, and `environments.<env>.models`). A role left out falls back to
 * the organization's default, then the installation's.
 */
export const ProjectModelsSchema = z
  .strictObject({
    /** AI steps of workflows and agents that do not name a model. Must support both. */
    default: modelId('default').optional(),
    /** LLM-judge evaluators that do not name a model. */
    judge: modelId('judge').optional(),
    /** Document parsing OCR when a parse step names no provider: an OCR model id of the catalog. */
    ocr: z
      .string({ error: "models.ocr is an OCR model id, such as 'openparser-paddle'" })
      .regex(/^\S+$/, { message: 'An OCR model id has no spaces' })
      .optional(),
  })
  .meta({ id: 'ProjectModels' });

export type ProjectModels = z.infer<typeof ProjectModelsSchema>;

/** Which eval suites run on a pull request (`pullRequests.evals`). */
export const PULL_REQUEST_EVALS_MODES = ['off', 'changed', 'all'] as const;
export type PullRequestEvalsMode = (typeof PULL_REQUEST_EVALS_MODES)[number];
/** What a project that does not set `pullRequests.evals` gets. */
export const DEFAULT_PULL_REQUEST_EVALS: PullRequestEvalsMode = 'changed';

/** Pull request checks (`pullRequests`). */
export const ProjectPullRequestsSchema = z
  .strictObject({
    evals: z
      .enum(PULL_REQUEST_EVALS_MODES, {
        error: "pullRequests.evals is 'changed', 'all' or 'off'",
      })
      .optional(),
  })
  .meta({ id: 'ProjectPullRequests' });

/** Where a project lives in one environment, as written in `eigenpal.config.ts`. */
export const ProjectEnvironmentSchema = z
  .strictObject({
    repo: z
      .string({
        error:
          'Set repo: the repository web address, such as https://gitlab.example.com/group/automations',
      })
      .refine((value) => parseRepositoryUrl(value) !== null, {
        message:
          'Use the repository web address, such as https://gitlab.example.com/group/automations',
      }),
    branch: z
      .string({ error: 'Set branch: the branch this environment runs' })
      .superRefine((value, ctx) => {
        const error = projectBranchError(value);
        if (error) ctx.addIssue({ code: 'custom', message: `branch "${value}" ${error}` });
      }),
    path: z
      .string({ error: "Set path: the project's folder in the repository, '.' for its root" })
      .superRefine((value, ctx) => {
        const error = projectPathError(value);
        if (error) ctx.addIssue({ code: 'custom', message: `path "${value}" ${error}` });
      }),
    /**
     * Only when this environment cannot offer a model the project uses elsewhere: replaces the named
     * roles of the top-level `models` here; roles left out keep the top-level value.
     */
    models: ProjectModelsSchema.optional(),
  })
  .meta({ id: 'ProjectEnvironment' });

export type ProjectEnvironment = z.infer<typeof ProjectEnvironmentSchema>;

const ENVIRONMENT_NAME_MESSAGE =
  'Environment names are lower case letters, digits and dashes, as the installation names them';

/** The settings `eigenpal.config.ts` may hold. Unknown settings are checked by {@link parseProjectConfig}. */
export const EigenPalConfigSchema = z
  .looseObject({
    /** Where the project lives in each environment, by the installation's environment names. */
    environments: z
      .record(
        z.string().regex(PROJECT_ENVIRONMENT_NAME, { message: ENVIRONMENT_NAME_MESSAGE }),
        ProjectEnvironmentSchema
      )
      .optional(),
    /** The models the project uses when code names none. */
    models: ProjectModelsSchema.optional(),
    /** What EigenPal checks on pull requests into the editable environment's branch. */
    pullRequests: ProjectPullRequestsSchema.optional(),
    /** Build a preview of every other branch that changes the project's folder. Default true. */
    previews: z.boolean({ error: 'previews is true or false' }).optional(),
  })
  .meta({ id: 'EigenPalConfig' });

/** What `eigenpal.config.ts` default-exports, checked. */
export type EigenPalConfig = {
  environments?: Record<string, ProjectEnvironment>;
  models?: ProjectModels;
  pullRequests?: { evals?: PullRequestEvalsMode };
  previews?: boolean;
};

/** The settings this version knows. */
export const PROJECT_CONFIG_KEYS = ['environments', 'models', 'pullRequests', 'previews'] as const;

const CONFIG_EXPORT = 'export default { ... } satisfies EigenPalConfig';

export type ProjectConfigResult =
  | { ok: true; config: EigenPalConfig; warnings: string[] }
  | { ok: false; message: string };

/**
 * Check what `eigenpal.config.ts` exports. `strict` (the CLI, where the author is) refuses an
 * unknown setting, so a misspelled one fails instead of being ignored. Without it (an
 * installation reading the file) an unknown setting is a warning: an installation that is not
 * upgraded yet must still take a project that uses a newer setting.
 */
export function parseProjectConfig(
  value: unknown,
  options: { strict: boolean }
): ProjectConfigResult {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return { ok: false, message: `${PROJECT_CONFIG_FILE} must \`${CONFIG_EXPORT}\`` };
  const unknown = Object.keys(value).filter(
    (key) => !(PROJECT_CONFIG_KEYS as readonly string[]).includes(key)
  );
  const unknownMessage = unknown.length
    ? `unknown setting${unknown.length > 1 ? 's' : ''} ${unknown.join(', ')}`
    : null;
  if (unknownMessage && options.strict)
    return {
      ok: false,
      message: `${PROJECT_CONFIG_FILE} must \`${CONFIG_EXPORT}\`: ${unknownMessage}`,
    };
  const environments = (value as { environments?: unknown }).environments;
  if (environments && typeof environments === 'object' && !Array.isArray(environments)) {
    const bad = Object.keys(environments).find((name) => !PROJECT_ENVIRONMENT_NAME.test(name));
    if (bad !== undefined)
      return {
        ok: false,
        message: `${PROJECT_CONFIG_FILE}: environments.${bad}: ${ENVIRONMENT_NAME_MESSAGE}`,
      };
  }
  const parsed = EigenPalConfigSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const where = issue.path.length ? `${issue.path.join('.')}: ` : '';
    return { ok: false, message: `${PROJECT_CONFIG_FILE}: ${where}${issue.message}` };
  }
  const config: EigenPalConfig = {};
  for (const key of PROJECT_CONFIG_KEYS)
    if (parsed.data[key] !== undefined) (config as Record<string, unknown>)[key] = parsed.data[key];
  const warnings = unknownMessage
    ? [`${PROJECT_CONFIG_FILE}: ${unknownMessage}, ignored by this installation.`]
    : [];
  return { ok: true, config, warnings };
}

/**
 * Read `eigenpal.config.ts` from its text without running it, and check it
 * ({@link parseProjectConfig}). Refuses anything that is not a static value, naming the line.
 */
export function readProjectConfig(text: string, options: { strict: boolean }): ProjectConfigResult {
  let value: unknown;
  try {
    value = toValue(parseConfigText(text).value);
  } catch (error) {
    if (error instanceof ConfigSyntaxError)
      return { ok: false, message: `${PROJECT_CONFIG_FILE}: ${error.message}` };
    throw error;
  }
  return parseProjectConfig(value, options);
}

/**
 * The models a project names for `environment` (an installation's environment name, or null on an
 * installation that does not promote): `environments.<environment>.models` over the top-level
 * `models`, role by role. A role neither sets is left out (the organization's default applies).
 */
export function projectModelsFor(
  config: EigenPalConfig | null | undefined,
  environment: string | null | undefined
): ProjectModels {
  const top = config?.models ?? {};
  const own = (environment && config?.environments?.[environment]?.models) || {};
  const out: ProjectModels = {};
  for (const role of PROJECT_MODEL_ROLES) {
    const value = own[role] ?? top[role];
    if (value) out[role] = value;
  }
  return out;
}

/** Where a resolved setting comes from, for Studio and messages. */
export type ProjectSettingSource = 'project' | 'environment' | 'organization' | 'installation';

/** The source of each role {@link projectModelsFor} sets: the environment's entry or the top level. */
export function projectModelSources(
  config: EigenPalConfig | null | undefined,
  environment: string | null | undefined
): Partial<Record<ProjectModelRole, 'project' | 'environment'>> {
  const own = (environment && config?.environments?.[environment]?.models) || {};
  const out: Partial<Record<ProjectModelRole, 'project' | 'environment'>> = {};
  for (const role of PROJECT_MODEL_ROLES)
    if (own[role]) out[role] = 'environment';
    else if (config?.models?.[role]) out[role] = 'project';
  return out;
}

/** Which eval suites a pull request of a project runs: `pullRequests.evals`, else `changed`. */
export function pullRequestEvalsOf(
  config: EigenPalConfig | null | undefined
): PullRequestEvalsMode {
  return config?.pullRequests?.evals ?? DEFAULT_PULL_REQUEST_EVALS;
}

/** Whether the project wants branch previews: `previews`, else true. The installation may still refuse. */
export function previewsOf(config: EigenPalConfig | null | undefined): boolean {
  return config?.previews ?? true;
}

/**
 * The `environments` entries of `eigenpal.config.ts` as written, read without running it and
 * without checking them, in the order the file lists them: `branch` and `repo` are null where an
 * entry has no string there. For what must hold even while the config has a mistake elsewhere
 * (a branch another environment runs is never offered for editing). Null when the file is not a
 * static config ({@link readProjectConfig} says why).
 */
export function readProjectConfigEnvironments(
  text: string
): Array<{ name: string; repo: string | null; branch: string | null }> | null {
  let value: unknown;
  try {
    value = toValue(parseConfigText(text).value);
  } catch (error) {
    if (error instanceof ConfigSyntaxError) return null;
    throw error;
  }
  const environments =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as { environments?: unknown }).environments
      : undefined;
  if (!environments || typeof environments !== 'object' || Array.isArray(environments)) return [];
  const stringAt = (entry: unknown, key: string) => {
    const field =
      entry && typeof entry === 'object' ? (entry as Record<string, unknown>)[key] : null;
    return typeof field === 'string' ? field : null;
  };
  return Object.entries(environments).map(([name, entry]) => ({
    name,
    repo: stringAt(entry, 'repo'),
    branch: stringAt(entry, 'branch'),
  }));
}

/** One environment's location with the repository read and the path normalized. */
export interface ProjectLocation {
  environment: string;
  repo: RepositoryAddress;
  branch: string;
  /** Repository-relative folder, '' for the root. */
  path: string;
}

/** Every environment of a checked config, in the order the file lists them. */
export function projectLocations(config: EigenPalConfig): ProjectLocation[] {
  return Object.entries(config.environments ?? {}).flatMap(([environment, entry]) => {
    const repo = parseRepositoryUrl(entry.repo);
    return repo
      ? [{ environment, repo, branch: entry.branch, path: normalizeEnvironmentPath(entry.path) }]
      : [];
  });
}

/** One environment's location as a branch check needs it: values may be missing in an unchecked file. */
export type EnvironmentBranchInput = { repo?: string | null; branch?: string | null };

/** A branch another environment runs, and where. */
export interface OtherEnvironmentBranch {
  environment: string;
  branch: string;
  /** The repository as given (a web address, or a route's `group/name`); null when unknown. */
  repo: string | null;
}

/**
 * A repository compared without scheme, credentials, `.git` and case: a web address, an SSH
 * address (`git@host:group/name`) or a route's bare `group/name`.
 */
function repositoryKey(repo: string): string {
  const url = parseRepositoryUrl(repo);
  if (url) return `${url.host}/${url.path}`.toLowerCase();
  return repo
    .trim()
    .toLowerCase()
    .replace(/^[a-z+]+:\/\//, '')
    .replace(/^[^@/]+@/, '')
    .replace(/:(?!\d)/, '/')
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
    .replace(/^\/+/, '');
}

/**
 * The branches environments other than `current` run in `current`'s repository: what a branch
 * picker or the previews of `current` leave out, since they are another environment's. The one
 * helper for this (branch selector, previews' ignored branches, routes).
 *
 * - `environments`: the parsed config's `environments` (or a route's locations, by name). Entries
 *   may be unchecked: a missing repository counts as the same one, a missing branch is skipped.
 * - `order`: the installation's environment names; the answer follows it, then the rest in the
 *   order given. Without it, the order given.
 * - `current`'s own branch is never listed (an environment released with it shares it).
 * Empty when `current` is not listed.
 */
export function otherEnvironmentBranches(
  environments:
    | Readonly<Record<string, EnvironmentBranchInput>>
    | ReadonlyArray<EnvironmentBranchInput & { name: string }>,
  current: string,
  order: readonly string[] = []
): OtherEnvironmentBranch[] {
  const entries: Array<[string, EnvironmentBranchInput]> = Array.isArray(environments)
    ? (environments as ReadonlyArray<EnvironmentBranchInput & { name: string }>).map((e) => [
        e.name,
        e,
      ])
    : Object.entries(environments);
  const here = entries.find(([name]) => name === current)?.[1];
  if (!here) return [];
  const rank = (name: string) => {
    const index = order.indexOf(name);
    return index === -1 ? order.length : index;
  };
  const same = (repo: string | null | undefined) =>
    !repo || !here.repo || repositoryKey(repo) === repositoryKey(here.repo);
  return entries
    .map(([name, entry], index) => ({ name, entry, index }))
    .filter(
      ({ name, entry }) =>
        name !== current && !!entry.branch && entry.branch !== here.branch && same(entry.repo)
    )
    .sort((a, b) => rank(a.name) - rank(b.name) || a.index - b.index)
    .map(({ name, entry }) => ({
      environment: name,
      branch: entry.branch!,
      repo: entry.repo ?? null,
    }));
}

/**
 * Problems with a config's environments: two environments on one branch of one repository, and,
 * against the installation's release path (`installation.environments`, in order), an environment
 * name it does not have, a first environment the config leaves out, or a gap in the order. Empty
 * when it fits. Without the release path only what the config alone shows is checked.
 *
 * An environment released with the one before it (`releasedWith`) shares that one's repository,
 * branch and path: both go live from one request. `installation.releasedWith` names those pairs
 * (environment to the one it is released with); without it two environments at the very same
 * location are left to the installation, which knows its pairs.
 */
export function projectEnvironmentProblems(
  config: EigenPalConfig,
  installation: {
    environments?: readonly string[];
    releasedWith?: Readonly<Record<string, string>>;
  } = {}
): string[] {
  const problems: string[] = [];
  const names = Object.keys(config.environments ?? {});
  if (!names.length) return problems;
  const known = installation.environments;
  if (known) {
    for (const name of names)
      if (!known.includes(name))
        problems.push(
          `environments.${name}: this installation has no environment "${name}" (its environments are ${known.join(', ')})`
        );
    const first = known[0];
    if (first && names.some((n) => n !== first) && !names.includes(first))
      problems.push(
        `environments.${first} is missing: list where the project lives in ${first}, the environment it is edited in`
      );
    // The listed environments follow the release path from the first, without gaps.
    let last = -1;
    known.forEach((name, i) => {
      if (names.includes(name)) last = i;
    });
    const missing = known.slice(0, last).filter((name) => !names.includes(name));
    if (!problems.length && missing.length)
      problems.push(
        `environments: list every environment up to ${known[last]} in release order (${known.join(', ')}); ${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} missing`
      );
  }
  const pairs = installation.releasedWith;
  const releasedTogether = (a: ProjectLocation, b: ProjectLocation) =>
    a.path === b.path &&
    (pairs
      ? pairs[a.environment] === b.environment || pairs[b.environment] === a.environment
      : true);
  const seen = new Map<string, ProjectLocation>();
  for (const location of projectLocations(config)) {
    const key = `${location.repo.host}/${location.repo.path.toLowerCase()}#${location.branch}`;
    const other = seen.get(key);
    if (other && !releasedTogether(other, location))
      problems.push(
        `environments.${other.environment} and environments.${location.environment} both run branch ${location.branch} of ${location.repo.url}: give each environment its own branch`
      );
    else if (!other) seen.set(key, location);
  }
  return problems;
}

// ---------------------------------------------------------------------------
// The static reader and writer
// ---------------------------------------------------------------------------

class ConfigSyntaxError extends Error {}

/** A parsed value with where it sits in the text. */
type Node =
  | { kind: 'object'; start: number; end: number; properties: Property[] }
  | { kind: 'array'; start: number; end: number; items: Node[] }
  | { kind: 'literal'; start: number; end: number; value: string | number | boolean | null };

interface Property {
  key: string;
  /** From the key's first character to the value's last. */
  start: number;
  end: number;
  value: Node;
}

const PLAIN_VALUES =
  'holds only plain values (strings, numbers, true/false, objects, arrays) so EigenPal can read it from Git without running it';

/** The default export's value: `export default <value>` or `export default <name>` of a top-level `const`. */
function parseConfigText(text: string): { value: Node } {
  let ast: ReturnType<typeof parse>;
  try {
    ast = parse(text, { sourceType: 'module', plugins: ['typescript'], errorRecovery: false });
  } catch (error) {
    const loc = (error as { loc?: { line: number } }).loc;
    const reason =
      error instanceof Error ? error.message.replace(/\s*\(\d+:\d+\)$/, '') : String(error);
    throw new ConfigSyntaxError(`${reason}${loc ? ` (line ${loc.line})` : ''}`);
  }
  const fail = (message: string, node?: { loc?: { start: { line: number } } | null }): never => {
    throw new ConfigSyntaxError(`${message}${node?.loc ? ` (line ${node.loc.start.line})` : ''}`);
  };
  const exported = ast.program.body.filter((node) => node.type === 'ExportDefaultDeclaration');
  if (exported.length !== 1 || exported[0]!.type !== 'ExportDefaultDeclaration')
    fail(`there is no ${CONFIG_EXPORT}`);
  const declaration = (exported[0] as ExportDefaultDeclaration).declaration;
  const constants = new Map<string, Expression>();
  for (const statement of ast.program.body) {
    const variables =
      statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement;
    if (variables?.type !== 'VariableDeclaration' || variables.kind !== 'const') continue;
    for (const item of variables.declarations)
      if (item.id.type === 'Identifier' && item.init) constants.set(item.id.name, item.init);
  }
  let value = unwrap(declaration as Expression);
  if (value.type === 'Identifier') {
    const found = constants.get(value.name);
    if (!found)
      fail(
        `the default export is computed (${value.name}); write the settings as a plain object: ${CONFIG_EXPORT}`,
        value
      );
    value = unwrap(found!);
  } else if (value.type === 'CallExpression')
    fail(
      `the default export is computed (a call); write the settings as a plain object: ${CONFIG_EXPORT}`,
      value
    );
  return { value: toNode(text, value, fail) };
}

/** An expression without what TypeScript adds around it: `satisfies`, `as`, `!`, parentheses. */
function unwrap(node: Expression): Expression {
  let current = node as Expression;
  for (;;) {
    if (
      current.type === 'TSSatisfiesExpression' ||
      current.type === 'TSAsExpression' ||
      current.type === 'TSNonNullExpression' ||
      current.type === 'ParenthesizedExpression' ||
      current.type === 'TSTypeAssertion'
    )
      current = current.expression;
    else return current;
  }
}

function toNode(
  text: string,
  raw: Expression,
  fail: (message: string, node?: { loc?: { start: { line: number } } | null }) => never
): Node {
  const node = unwrap(raw);
  const span = { start: node.start ?? 0, end: node.end ?? 0 };
  switch (node.type) {
    case 'StringLiteral':
      return { kind: 'literal', ...span, value: node.value };
    case 'TemplateLiteral':
      if (node.expressions.length)
        fail('a template string with ${...} is computed; write the value itself', node);
      return {
        kind: 'literal',
        ...span,
        value: node.quasis.map((q) => q.value.cooked ?? '').join(''),
      };
    case 'NumericLiteral':
      return { kind: 'literal', ...span, value: node.value };
    case 'UnaryExpression':
      if (node.operator === '-' && node.argument.type === 'NumericLiteral')
        return { kind: 'literal', ...span, value: -node.argument.value };
      break;
    case 'BooleanLiteral':
      return { kind: 'literal', ...span, value: node.value };
    case 'NullLiteral':
      return { kind: 'literal', ...span, value: null };
    case 'ArrayExpression':
      return {
        kind: 'array',
        ...span,
        items: node.elements.map((item) => {
          if (!item) return fail('an array has a hole', node);
          if (item.type === 'SpreadElement')
            return fail('a spread (...) is computed; write the values out', item);
          return toNode(text, item, fail);
        }),
      };
    case 'ObjectExpression': {
      const properties: Property[] = [];
      for (const property of node.properties) {
        if (property.type === 'SpreadElement')
          fail('a spread (...) is computed; write the settings out', property);
        if (property.type === 'ObjectMethod') fail('a method is not a plain value', property);
        const item = property as ObjectProperty;
        if (item.computed) fail('a computed key ([...]) is not a plain value', item);
        if (item.shorthand)
          fail(
            `${(item.key as { name?: string }).name ?? 'a setting'} needs a value, not a variable`,
            item
          );
        const key =
          item.key.type === 'Identifier'
            ? item.key.name
            : item.key.type === 'StringLiteral'
              ? item.key.value
              : item.key.type === 'NumericLiteral'
                ? String(item.key.value)
                : fail('a setting name must be a name or a string', item);
        if (properties.some((p) => p.key === key)) fail(`${key} is set twice`, item);
        const value = toNode(text, item.value as Expression, fail);
        properties.push({ key, start: item.start ?? 0, end: item.end ?? value.end, value });
      }
      return { kind: 'object', ...span, properties };
    }
  }
  const source = text.slice(node.start ?? 0, node.end ?? 0).replace(/\s+/g, ' ');
  const name = source.length > 40 ? `${source.slice(0, 37)}...` : source;
  return fail(`"${name}" is computed; ${PROJECT_CONFIG_FILE} ${PLAIN_VALUES}`, node);
}

function toValue(node: Node): unknown {
  if (node.kind === 'literal') return node.value;
  if (node.kind === 'array') return node.items.map(toValue);
  const out: Record<string, unknown> = {};
  // Own properties only: a key named __proto__ is a setting like any other, never the prototype.
  for (const property of node.properties)
    Object.defineProperty(out, property.key, {
      value: toValue(property.value),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  return out;
}

const quote = (value: string) =>
  `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`;

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const keyOf = (key: string) => (IDENTIFIER.test(key) ? key : quote(key));

/** The `environments` value as TypeScript source, indented by `indent` per level from `base`. */
function formatEnvironments(
  environments: Record<string, ProjectEnvironment>,
  base: string,
  indent: string
): string {
  const inner = base + indent;
  const lines = Object.entries(environments).map(
    ([name, entry]) =>
      `${inner}${keyOf(name)}: { repo: ${quote(entry.repo)}, branch: ${quote(entry.branch)}, path: ${quote(entry.path)} },`
  );
  return lines.length ? `{\n${lines.join('\n')}\n${base}}` : '{}';
}

/** The whitespace a line starts with, at `offset`. */
function indentAt(text: string, offset: number): string {
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  return /^[ \t]*/.exec(text.slice(lineStart))![0];
}

/**
 * `text` (an `eigenpal.config.ts`) with its `environments` set to `environments`, everything
 * else as it was: the value is replaced where the file has one, added as the first setting
 * otherwise. Throws when the file is not a static config ({@link readProjectConfig} says why).
 */
export function setProjectEnvironments(
  text: string,
  environments: Record<string, ProjectEnvironment>
): string {
  let root: Node;
  try {
    root = parseConfigText(text).value;
  } catch (error) {
    if (error instanceof ConfigSyntaxError)
      throw new Error(`${PROJECT_CONFIG_FILE}: ${error.message}`);
    throw error;
  }
  if (root.kind !== 'object') throw new Error(`${PROJECT_CONFIG_FILE} must \`${CONFIG_EXPORT}\``);
  const existing = root.properties.find((p) => p.key === 'environments');
  const objectIndent = indentAt(text, root.start);
  const first = root.properties[0];
  const propertyIndent = first ? indentAt(text, first.start) : `${objectIndent}  `;
  const unit = propertyIndent.slice(objectIndent.length) || '  ';
  const value = formatEnvironments(environments, propertyIndent, unit);
  if (existing) return text.slice(0, existing.value.start) + value + text.slice(existing.value.end);
  if (!first) {
    return `${text.slice(0, root.start)}{\n${propertyIndent}environments: ${value},\n${objectIndent}}${text.slice(root.end)}`;
  }
  const lineStart = text.lastIndexOf('\n', first.start - 1) + 1;
  const sameLine = text.slice(root.start + 1, first.start).includes('\n') === false;
  if (sameLine)
    return `${text.slice(0, first.start)}environments: ${value}, ${text.slice(first.start)}`;
  return `${text.slice(0, lineStart)}${propertyIndent}environments: ${value},\n${text.slice(lineStart)}`;
}

/** A plain value (string, boolean, number, object of them) as TypeScript source. */
function formatPlain(value: unknown, base: string, indent: string): string {
  if (typeof value === 'string') return quote(value);
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    if (!entries.length) return '{}';
    const flat = entries.every(([, v]) => typeof v !== 'object' || v === null);
    if (flat)
      return `{ ${entries.map(([k, v]) => `${keyOf(k)}: ${formatPlain(v, base, indent)}`).join(', ')} }`;
    const inner = base + indent;
    return `{\n${entries.map(([k, v]) => `${inner}${keyOf(k)}: ${formatPlain(v, inner, indent)},`).join('\n')}\n${base}}`;
  }
  throw new Error(`${PROJECT_CONFIG_FILE}: only plain values can be written`);
}

/** The settings {@link setProjectConfigSettings} writes. */
export type ProjectConfigSettings = Pick<EigenPalConfig, 'models' | 'pullRequests' | 'previews'>;

/**
 * `text` (an `eigenpal.config.ts`) with each given setting set, everything else as it was: a setting
 * the file has is replaced, a new one is added after the last setting. Settings given as undefined are
 * left alone. Throws when the file is not a static config ({@link readProjectConfig} says why).
 */
export function setProjectConfigSettings(text: string, settings: ProjectConfigSettings): string {
  let out = text;
  for (const key of ['models', 'pullRequests', 'previews'] as const) {
    const value = settings[key];
    if (value === undefined) continue;
    let root: Node;
    try {
      root = parseConfigText(out).value;
    } catch (error) {
      if (error instanceof ConfigSyntaxError)
        throw new Error(`${PROJECT_CONFIG_FILE}: ${error.message}`);
      throw error;
    }
    if (root.kind !== 'object') throw new Error(`${PROJECT_CONFIG_FILE} must \`${CONFIG_EXPORT}\``);
    const objectIndent = indentAt(out, root.start);
    const first = root.properties[0];
    const propertyIndent = first ? indentAt(out, first.start) : `${objectIndent}  `;
    const unit = propertyIndent.slice(objectIndent.length) || '  ';
    const source = formatPlain(value, propertyIndent, unit);
    const existing = root.properties.find((p) => p.key === key);
    if (existing) {
      out = out.slice(0, existing.value.start) + source + out.slice(existing.value.end);
      continue;
    }
    const last = root.properties.at(-1);
    if (!last) {
      out = `${out.slice(0, root.start)}{\n${propertyIndent}${key}: ${source},\n${objectIndent}}${out.slice(root.end)}`;
      continue;
    }
    // After the last setting and its comma, if it has one.
    let at = last.end;
    const after = /^\s*,/.exec(out.slice(at));
    if (after) at += after[0].length;
    const sameLine = !out.slice(root.start + 1, last.start).includes('\n');
    out = sameLine
      ? `${out.slice(0, at)}${after ? '' : ','} ${key}: ${source}${out.slice(at)}`
      : `${out.slice(0, at)}${after ? '' : ','}\n${propertyIndent}${key}: ${source},${out.slice(at)}`;
  }
  return out;
}
