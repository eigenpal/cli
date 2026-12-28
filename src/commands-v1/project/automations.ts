import {
  automationFamily,
  PUBLIC_AUTOMATION_KINDS,
  type DiscoveredAutomation,
  type PublicAutomationKind,
} from '@eigenpal/types';
import { join } from 'node:path';
import pc from 'picocolors';
import { getProcessEnv } from '../../env';
import {
  CliError,
  defineCommand,
  emit,
  emitList,
  LIST_FLAGS,
  localSource,
  paginate,
  progress,
  resolveContext,
  type HandlerContext,
  type ResolvedContext,
} from '../../kernel';
import { agentErrorText, buildLocalAgents } from '../../lib/agent-build';
import { isAutomationId } from '../../lib/automation-id';
import { fieldsFromJsonSchema, inputTypeLabel, type InputField } from '../../lib/automation-inputs';
import { ApiError, type ApiClient } from '../../lib/client';
import {
  automationState,
  knownAutomations,
  loadRepo,
  localBaselineRef,
  localDetails,
  publicKind,
  removedAutomations,
  resolveLocalAutomation,
  type RepoContext,
} from '../../lib/local-automations';
import { automationUrl } from '../../lib/studio-url';
import { buildLocalWorkflows, invokedNames, type WorkflowManifest } from '../../lib/workflow-build';
import { nameOfAutomationRef, projectPrefix } from '../runs/lib/start';
import { datasetExamples } from './lib/local';

/** State against what is live (the tracked branch): CLI_SPEC 2.2. */
export type ListedState = 'new' | 'changed' | 'same' | 'removed' | 'does_not_build' | 'live' | null;

export interface ListedAutomation extends Record<string, unknown> {
  name: string;
  kind: PublicAutomationKind;
  path: string | null;
  state: ListedState;
  examples: number | null;
  error: string | null;
}

export const automationsList = defineCommand({
  path: 'automations list',
  sdk: { op: 'automations.list', also: ['projects.builds.list', 'projects.list'] },
  lane: 'P',
  group: 'records',
  summary: 'The automations of the project and their state against live.',
  description:
    'In a project folder it lists the local source: state is new, changed, same, removed or does_not_build against the tracked branch. With --live, or outside a project, it lists what is live (source live). examples is counted from the dataset folders of the source, so it is null when listing what is live or a removed automation, and a number (0 included) otherwise.',
  flags: [
    { name: 'live', type: 'boolean', summary: 'What is live, not what is in this folder' },
    ...LIST_FLAGS,
  ],
  examples: [
    'eigenpal automations list',
    'eigenpal automations list --live',
    'eigenpal automations list --project finance-ops --live',
  ],
  result: [
    'project',
    'source',
    'comparedWith (local: the ref state compares with, origin/main)',
    'items[]{name,kind (workflow, agent, parser or extractor),path,state,examples,error}',
    "queues[]{name,path} (local: the project's verification queues, which never run)",
    'nextCursor',
  ],
  exitCodes: {
    0: 'listed',
    4: 'not signed in (only with --live): eigenpal auth login',
    5: 'not in a project: pass --project or cd into one',
  },
  confirm: 'read',
  seeAlso: ['eigenpal automations get <automation>', 'eigenpal run <automation>'],
  handler: async (ctx) => {
    const repo = await localRepo(ctx);
    if (repo) return listLocal(ctx, repo);
    return listLive(ctx);
  },
});

/**
 * The project folder to read, or undefined for what is live: `--live` (`@live`), outside
 * a project, or `--project` naming another project than this folder's link.
 */
async function localRepo(
  ctx: HandlerContext,
  live = ctx.flags.live === true
): Promise<RepoContext | undefined> {
  if (live) return undefined;
  const repo = await loadRepo();
  if (!repo || !ctx.global.project) return repo;
  const { readProjectConnection } = await import('../../lib/project');
  const linked = (() => {
    try {
      return readProjectConnection(repo.root)?.connection.project;
    } catch {
      return undefined;
    }
  })();
  return linked && (linked.slug === ctx.global.project || linked.id === ctx.global.project)
    ? repo
    : undefined;
}

const COLUMNS = [
  { key: 'name', header: 'NAME' },
  { key: 'kind', header: 'KIND' },
  {
    key: 'state',
    header: 'STATE',
    format: (value: unknown) =>
      value === 'does_not_build' ? pc.red('does not build') : value === null ? '-' : String(value),
  },
  { key: 'examples', header: 'EXAMPLES', align: 'right' as const },
  { key: 'path', header: 'PATH' },
];

function localState(
  repo: RepoContext,
  automation: DiscoveredAutomation,
  files: string[]
): ListedState {
  const state = automationState(repo.root, automation, files);
  if (state === 'unchanged') return 'same';
  if (state === 'new' || state === 'changed' || state === 'removed') return state;
  return null;
}

/**
 * The one rule for dataset counts, said the same way by `list` and `get`: they count the files in
 * this folder's source; what is live has no count (null), because datasets live in Git.
 */
export const COUNTS_RULE_LOCAL =
  'examples counts the dataset folders in this folder (the local source, uncommitted files included), not what the server has.';
export const COUNTS_RULE_LIVE =
  'Dataset examples are files in the source, so what is live has no count (null): run this in a clone (eigenpal clone <project>) to count them.';

async function listLocal(ctx: HandlerContext, repo: RepoContext): Promise<void> {
  const slug = await linkedSlug(repo);
  progress(`Building ${repo.automations.length} automations...`);
  const build = await buildLocalWorkflows(repo);
  const agents = await buildLocalAgents(repo);
  const items: ListedAutomation[] = [];
  for (const automation of repo.automations) {
    const agent = agents.get(automation.name);
    const error = agent
      ? agent.ok
        ? null
        : agentErrorText(agent)
      : build.manifests.has(automation.name)
        ? null
        : (build.errors.get(automation.name) ?? `${automation.name} did not build`);
    items.push({
      name: automation.name,
      kind: publicKind(automation),
      path: automation.dir,
      // Its own folder and the files its code imports (shared helpers), never another workflow's.
      state: error
        ? 'does_not_build'
        : localState(repo, automation, [
            automation.dir,
            ...(agent
              ? agent.ok
                ? agent.projectFiles
                : []
              : (build.filesOf.get(automation.name) ?? [])),
          ]),
      examples: datasetExamples(repo.root, automation).length,
      error: error ? error.split('\n')[0]! : null,
    });
  }
  for (const automation of await removedAutomations(repo))
    items.push({
      name: automation.name,
      kind: publicKind(automation),
      path: automation.dir,
      state: 'removed',
      examples: null,
      error: null,
    });
  const queues = repo.queues.map(({ name, dir }) => ({ name, path: dir }));
  emitList(
    await paginate(
      ctx,
      localSource(() => items)
    ),
    {
      noun: 'automations',
      columns: COLUMNS,
      // `state` is against this ref (T1 Haiku R9: "same as what?").
      extra: { project: slug, source: 'local', comparedWith: localBaselineRef(repo.root), queues },
      note: `state compares this folder with ${localBaselineRef(repo.root)} (the tracked branch as last fetched): same, changed, new or removed there. ${COUNTS_RULE_LOCAL}${queues.length ? ` Verification queues: ${queues.map((q) => q.name).join(', ')}.` : ''}`,
    }
  );
}

/** The slug of this folder's link, else its folder name. */
async function linkedSlug(repo: RepoContext): Promise<string | null> {
  const { readProjectConnection } = await import('../../lib/project');
  try {
    return readProjectConnection(repo.root)?.connection.project.slug ?? null;
  } catch {
    return null;
  }
}

type LiveRow = {
  id?: string;
  kind?: string;
  /** The folder name. */
  name?: string;
  /** `archived`: the live build no longer contains it (its folder was removed), so it does not run. */
  status?: string;
};

/** Pages of `GET /v1/automations` read to find the named ones (branch previews fill most rows). */
const LIVE_PAGE = 100;
const LIVE_MAX = 2000;

async function listLive(ctx: HandlerContext): Promise<void> {
  const resolved = await resolveContext(ctx, { needProject: true });
  const project = resolved.project!;
  // A row named by its id is a branch preview's placeholder, nothing a user runs: read every page,
  // keep the named rows, then page through those.
  const named: ListedAutomation[] = [];
  let cursor: string | null = null;
  for (let read = 0; read < LIVE_MAX; read += LIVE_PAGE) {
    const body = (await resolved.client.get('/v1/automations', {
      limit: String(LIVE_PAGE),
      ...(cursor ? { cursor } : {}),
      project: project.ref,
    })) as { data?: LiveRow[]; nextCursor?: string | null };
    const rows = body.data ?? [];
    for (const row of rows)
      if (row.name && row.status !== 'archived' && row.name !== row.id)
        named.push({
          name: row.name,
          kind: liveKind(row.kind),
          path: null,
          state: 'live',
          examples: null,
          error: null,
          url: liveUrl(resolved, row),
        });
    cursor = body.nextCursor ?? null;
    if (!cursor) break;
  }
  named.sort((a, b) => a.name.localeCompare(b.name));
  const page = await paginate(
    ctx,
    localSource(() => named)
  );
  emitList(page, {
    noun: 'automations',
    columns: COLUMNS.filter((c) => c.key !== 'examples'),
    extra: { project: project.slug ?? project.ref, source: 'live' },
    note: `What is live. ${COUNTS_RULE_LIVE}`,
  });
}

/** The kind as the server says it; one this CLI does not know runs like a workflow. */
function liveKind(kind: string | undefined): PublicAutomationKind {
  return PUBLIC_AUTOMATION_KINDS.find((known) => known === kind) ?? 'workflow';
}

function liveUrl(resolved: ResolvedContext, row: LiveRow): string | null {
  const project = resolved.project?.slug ?? resolved.project?.ref ?? null;
  return row.name ? automationUrl(resolved.baseUrl, project, row.name) : null;
}

// ---------------------------------------------------------------------------
// automations get
// ---------------------------------------------------------------------------

export interface AutomationInput {
  name: string;
  type: string;
  required: boolean;
  /** A file input: pass a local path (`--input <name>=./file.pdf`), the CLI uploads it. */
  file: boolean;
  /** The schema's default, used when the input is left out; null when it has none. */
  default: unknown;
  /** The values an enum input takes; null for other types. */
  values: string[] | null;
  description: string | null;
}

export const automationsGet = defineCommand({
  path: 'automations get',
  sdk: {
    op: 'automations.get',
    also: ['automations.evaluators.get', 'variables.list', 'projects.builds.list', 'projects.list'],
  },
  lane: 'P',
  group: 'records',
  summary: 'An automation: inputs, output schema, variables, dataset and a ready run command.',
  description:
    'An automation is a folder, so there is no create or delete: add or remove the folder and commit.',
  usage: '[<project>/]<automation>[@live]',
  args: [
    {
      name: 'automation',
      summary:
        'Name, path or id; <project>/<automation> for another project. @live for what is live, not the local source',
      required: true,
    },
  ],
  examples: [
    'eigenpal automations get payment-review',
    'eigenpal automations get finance/payment-review',
    'eigenpal automations get invoice-extraction@live',
    'eigenpal automations get lending/loan-review',
  ],
  result: [
    'name',
    'kind',
    'path (its folder, relative to the project folder)',
    'dir (that folder on disk, absolute; null for what is live)',
    'source',
    'inputs[]{name,type,required,file,default,values,description}',
    'outputSchema',
    'variables[]{name,defined,scope}',
    "dataset{examples,names,counted ('clone' when @live counted the examples of this clone)}",
    'evaluator (true when eval can grade it: .defineEvaluator in its source; null when the server does not say)',
    'example',
    'exampleJson',
    'url',
    'note',
  ],
  exitCodes: {
    0: 'shown',
    1: 'the local source does not build: eigenpal check',
    5: 'no such automation: eigenpal automations list',
  },
  confirm: 'read',
  seeAlso: ['eigenpal run <automation>', 'eigenpal automations list'],
  handler: async (ctx) => {
    const text = String(ctx.args.automation);
    const at = text.indexOf('@');
    const given = at > 0 ? text.slice(0, at) : text;
    const version = at > 0 ? text.slice(at + 1) : null;
    // An id of a live automation of this project is its name, so a clone shows its local source; any other id
    // goes to the server as it is.
    let name = given;
    if (isAutomationId(given)) {
      const named = await nameOfAutomationRef(
        await resolveContext(ctx, { preferProject: true }),
        given
      );
      name = named;
    }
    if (version !== null && version !== 'live')
      throw new CliError(
        'invalid_value',
        `\`automations get\` shows the local source or what is live, not version ${version}.`,
        {
          hint: `Write \`eigenpal automations get ${name}@live\`; a release's source is in Git at its tag.`,
          next: [`eigenpal automations get ${name}@live`],
        }
      );
    const live = version === 'live';
    const repo = await localRepo(ctx, live);
    const other = await otherProject(ctx, repo, name);
    const here = async () =>
      repo
        ? { ...(await getLocal(ctx, repo, name)), note: null }
        : // A name that points at a project was looked up there first: here it is a path, not only its last part.
          await getLive(ctx, name, { live, ...(other ? { path: name } : {}) });
    const record = other
      ? await getInProject(ctx, name, other, live).catch(async (error) => {
          if (!notInProject(error)) throw error;
          // The name may be a folder path of the project in use. In a clone that has no such path, say both.
          return here().catch((elsewhere) => {
            if (!repo || !(elsewhere instanceof CliError)) throw error;
            const there =
              error instanceof CliError && error.code === 'not_found'
                ? `none is live in a project ${other}`
                : `the API key in use cannot read a project ${other}`;
            throw new CliError(
              'not_found',
              `No automation named ${name} in this project, and ${there}.`,
              { hint: elsewhere.hint, next: elsewhere.next }
            );
          });
        })
      : await here();
    emit(record, () => renderAutomation(record));
  },
});

export function toInputs(schema: unknown): AutomationInput[] {
  return fieldsFromJsonSchema(schema).map((field: InputField) => ({
    name: field.name,
    type: inputTypeLabel(field),
    required: field.required,
    file: field.type === 'file' || field.type === 'files',
    default: defaultOf(schema, field.name) ?? null,
    values: field.enumValues ?? null,
    description: field.description ?? null,
  }));
}

function defaultOf(schema: unknown, name: string): unknown {
  return (schema as { properties?: Record<string, Record<string, unknown>> } | undefined)
    ?.properties?.[name]?.default;
}

/** `--input <name>=<value>` for one input: an example or default from the schema, else a sample of its type. */
function sampleValue(field: InputField, schema: unknown): string {
  const property = (schema as { properties?: Record<string, Record<string, unknown>> } | undefined)
    ?.properties?.[field.name];
  const given =
    !field.required && property?.default !== undefined
      ? property.default
      : Array.isArray(property?.examples)
        ? property.examples[0]
        : property?.default;
  if (given !== undefined && field.type !== 'file' && field.type !== 'files')
    return typeof given === 'string' ? given : JSON.stringify(given);
  if (field.enumValues?.length) return field.enumValues[0]!;
  switch (field.type) {
    case 'file':
      return `./${field.name}.pdf`;
    case 'files':
      return `./${field.name}-1.pdf`;
    case 'number':
    case 'integer':
      return '1';
    case 'boolean':
      return 'true';
    case 'array':
    case 'object':
      // Every required field filled in, so the example is accepted as it stands.
      return JSON.stringify(sampleOf(property, field.name, 0));
    default:
      return `<${field.name}>`;
  }
}

/** A JSON value that fits a schema: each required property sampled, an array with one item when it needs one. */
function sampleOf(schema: unknown, name: string, depth: number): unknown {
  const prop = (schema ?? {}) as Record<string, unknown>;
  if (prop.default !== undefined) return prop.default;
  if (Array.isArray(prop.examples) && prop.examples.length) return prop.examples[0];
  if (Array.isArray(prop.enum)) return prop.enum.find((v) => v !== null) ?? null;
  if (prop.const !== undefined) return prop.const;
  const variants = (Array.isArray(prop.anyOf) ? prop.anyOf : prop.oneOf) as unknown[] | undefined;
  if (Array.isArray(variants)) {
    const first = variants.find((v) => (v as { type?: unknown } | null)?.type !== 'null');
    return first ? sampleOf(first, name, depth) : null;
  }
  if (prop['x-eigenpal-type'] === 'file') return { $file: `./${name}.pdf` };
  const types = Array.isArray(prop.type) ? prop.type : [prop.type];
  const type = types.find((t) => t !== 'null') ?? (prop.properties ? 'object' : undefined);
  switch (type) {
    case 'object': {
      if (depth > 4) return {};
      const required = Array.isArray(prop.required) ? prop.required.map(String) : [];
      const properties = (prop.properties ?? {}) as Record<string, unknown>;
      return Object.fromEntries(
        required.map((key) => [key, sampleOf(properties[key], key, depth + 1)])
      );
    }
    case 'array': {
      const min = typeof prop.minItems === 'number' ? prop.minItems : 0;
      if (depth > 4 || min === 0) return [];
      return Array.from({ length: min }, () => sampleOf(prop.items, name, depth + 1));
    }
    case 'number':
    case 'integer':
      return typeof prop.minimum === 'number' ? prop.minimum : 1;
    case 'boolean':
      return true;
    case 'string':
      return `<${name}>`;
    default:
      return null;
  }
}

function shellQuote(value: string): string {
  return /^[A-Za-z0-9_./@:=+,-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * The run command with every required input filled in (CLI_SPEC 16 row 2: the
 * `--input` form), and every optional input that has a default, at its default:
 * the knobs an agent can turn are visible.
 */
export function exampleRun(name: string, schema: unknown): string {
  const parts = ['eigenpal', 'run', name];
  for (const field of fieldsFromJsonSchema(schema).filter(
    (f) =>
      f.required ||
      (f.type !== 'file' && f.type !== 'files' && defaultOf(schema, f.name) !== undefined)
  ))
    parts.push('--input', shellQuote(`${field.name}=${sampleValue(field, schema)}`));
  return parts.join(' ');
}

/**
 * The same run with the whole input as one JSON document (`--input '{...}'`), typed: numbers and
 * booleans as JSON values, a file input as `{"$file": "<path>"}`.
 */
export function exampleRunJson(name: string, schema: unknown): string {
  const input: Record<string, unknown> = {};
  for (const field of fieldsFromJsonSchema(schema).filter(
    (f) =>
      f.required ||
      (f.type !== 'file' && f.type !== 'files' && defaultOf(schema, f.name) !== undefined)
  )) {
    const text = sampleValue(field, schema);
    if (field.type === 'file') input[field.name] = { $file: text };
    else if (field.type === 'files') input[field.name] = [{ $file: text }];
    else if (field.type === 'string' || field.enumValues?.length) input[field.name] = text;
    else {
      try {
        input[field.name] = JSON.parse(text);
      } catch {
        input[field.name] = text;
      }
    }
  }
  return ['eigenpal', 'run', name, '--input', shellQuote(JSON.stringify(input))].join(' ');
}

export interface VariableUse {
  name: string;
  /** Set on the server for this project (its own or the organization's); null when it cannot say. */
  defined: boolean | null;
  /** Which value an automation of this project reads: the project's wins over the organization's. */
  scope: 'project' | 'organization' | null;
}

/** The variables an automation reads, with whether and where each is set; null scope when it is not. */
async function variableUses(ctx: HandlerContext, names: string[]): Promise<VariableUse[]> {
  if (!names.length) return [];
  let items: Array<{ name: string; scope?: string }> | null = null;
  // A project key lists only its project's own variables: a name not there may be set organization-wide.
  let projectOnly = false;
  try {
    const resolved = await resolveContext(ctx);
    const list = async (query: Record<string, string>) =>
      (
        (await resolved.client.get('/v1/variables', query)) as {
          data?: Array<{ name: string; scope?: string }>;
        }
      ).data ?? [];
    try {
      items = await list(resolved.project ? { project: resolved.project.ref, scope: 'all' } : {});
    } catch (error) {
      if (
        !(error instanceof ApiError && error.code === 'project_key_out_of_scope') ||
        !resolved.project
      )
        throw error;
      items = await list({ project: resolved.project.ref, scope: 'project' });
      projectOnly = true;
    }
  } catch {
    items = null;
  }
  return [...new Set(names)].sort().map((name) => {
    if (!items) return { name, defined: null, scope: null };
    if (projectOnly && !items.some((v) => v.name === name))
      return { name, defined: null, scope: null };
    const scopes = new Set(items.filter((v) => v.name === name).map((v) => v.scope));
    const scope = scopes.has('project')
      ? 'project'
      : scopes.has('organization')
        ? 'organization'
        : null;
    return { name, defined: scope !== null, scope };
  });
}

/**
 * The project a `<project>/<automation>` name points at, or null: as in `run`, a path of this folder wins.
 * With --project or EIGENPAL_PROJECT the project is said already, so the name is a path in it.
 */
async function otherProject(
  ctx: HandlerContext,
  repo: RepoContext | undefined,
  name: string
): Promise<string | null> {
  const project = projectPrefix(name);
  if (!project || ctx.global.project || getProcessEnv().EIGENPAL_PROJECT) return null;
  const clone = repo ?? (await loadRepo());
  return clone && resolveLocalAutomation(clone, name) ? null : project;
}

/** What is live as `<project>/<automation>`. */
async function getInProject(
  ctx: HandlerContext,
  name: string,
  project: string,
  live: boolean
): Promise<Record<string, unknown>> {
  const there: HandlerContext = { ...ctx, global: { ...ctx.global, project } };
  // This folder's own project by its name: what is live there, not the source in this folder.
  const own = (await localRepo(there, false)) !== undefined;
  return getLive(there, name.slice(project.length + 1), { live: live || own, project });
}

/** Whether a read in a named project failed because it holds no such automation for this key. */
function notInProject(error: unknown): boolean {
  if (error instanceof ApiError) return error.code === 'project_key_out_of_scope';
  return (
    error instanceof CliError &&
    (error.code === 'not_found' || error.code === 'key_for_other_project')
  );
}

async function getLocal(
  ctx: HandlerContext,
  repo: RepoContext,
  name: string
): Promise<Record<string, unknown>> {
  const automation = resolveLocalAutomation(repo, name);
  if (!automation)
    throw new CliError('not_found', `No automation named ${name} in this project.`, {
      hint: `${knownAutomations(repo)} See them with \`eigenpal automations list\`, or the live ones with \`eigenpal automations list --live\`.`,
      next: ['eigenpal automations list'],
    });
  const detail = await localDetails(repo, automation);
  if (detail.error)
    throw new CliError(
      'build_failed',
      `${automation.name} does not build: ${detail.error.split('\n')[0]}`,
      {
        hint: 'Run `eigenpal check` to see every error.',
        next: [`eigenpal check ${automation.name}`],
      }
    );
  const variables = await variableUses(
    ctx,
    detail.manifest ? await variablesWithSubWorkflows(repo, detail.manifest) : (detail.env ?? [])
  );
  const examples = datasetExamples(repo.root, automation);
  return {
    name: automation.name,
    kind: publicKind(automation),
    path: automation.dir,
    // The folder on disk: its files (workflow.ts, what it imports, dataset/) are there (T2 Sonnet R8).
    dir: join(repo.root, automation.dir),
    source: 'local',
    description: detail.description ?? null,
    inputs: toInputs(detail.inputSchema),
    outputSchema: detail.outputSchema ?? null,
    variables,
    dataset: { examples: examples.length, names: examples },
    evaluator: detail.evaluation !== undefined,
    example: exampleRun(automation.name, detail.inputSchema),
    exampleJson: exampleRunJson(automation.name, detail.inputSchema),
    url: null,
  };
}

/**
 * The variables a workflow reads, with those of the workflows of this project it invokes (at any depth):
 * a run needs them all, since a sub-workflow reads its variables from the same project.
 */
async function variablesWithSubWorkflows(
  repo: RepoContext,
  manifest: WorkflowManifest
): Promise<string[]> {
  const names = new Set(manifest.env ?? []);
  const seen = new Set<string>();
  let next = invokedNames(manifest);
  while (next.length) {
    const local = next.filter(
      (name) =>
        !seen.has(name) && repo.automations.some((a) => a.kind === 'workflow' && a.name === name)
    );
    for (const name of local) seen.add(name);
    if (!local.length) break;
    const built = await buildLocalWorkflows(repo, local);
    next = [];
    for (const child of built.manifests.values()) {
      for (const variable of child.env ?? []) names.add(variable);
      next.push(...invokedNames(child));
    }
  }
  return [...names];
}

type LiveAutomation = {
  id?: string;
  kind?: string;
  name?: string;
  description?: string | null;
  inputSchema?: unknown;
  outputSchema?: unknown;
  /** The variables its steps read (servers from CLI 1.0 on). */
  variables?: string[];
  status?: string;
  settings?: { file?: string } | null;
};

async function getLive(
  ctx: HandlerContext,
  name: string,
  {
    live,
    project,
    path,
  }: {
    live: boolean;
    /** The project the name was given with: the run command and the errors name it too. */
    project?: string;
    /** The automation's folder path (`finance/payment-review`): one of the same name elsewhere is not it. */
    path?: string;
  }
): Promise<Record<string, unknown>> {
  const slug = name.split('@')[0]!.split('/').pop()!;
  // An id says its project.
  const byId = isAutomationId(slug);
  const resolved = await resolveContext(
    ctx,
    byId ? { preferProject: true } : { needProject: true }
  );
  const row = await fetchLive(
    resolved.client,
    slug,
    project ?? (byId ? undefined : resolved.project!.ref)
  );
  const list = `eigenpal automations list --live${project ? ` --project ${project}` : ''}`;
  const home =
    resolved.project?.slug ??
    resolved.project?.ref ??
    (row as { project?: { slug?: string } } | null)?.project?.slug ??
    '<project>';
  // Without a folder (an older server or build, or one this key may not know) the name decides.
  const file = row?.settings?.file ?? '';
  const elsewhere = path && file.includes('/') ? !`/${file}`.includes(`/${path}/`) : false;
  // An archived automation keeps its row, but the live build no longer contains it.
  if (!row || row.status === 'archived' || elsewhere)
    throw new CliError(
      'not_found',
      `No live automation named ${slug}${project ? ` in project ${project}` : byId ? '' : ' in this project'}.`,
      {
        hint: `See the live automations with \`${list}\`.`,
        next: [list],
      }
    );
  const kind = liveKind(row.kind);
  const shown = row.name ?? slug;
  const target = `${project ? `${project}/` : ''}${shown}@live`;
  // @live from a clone of this project: its examples are counted there (b-sonnet R8 #12 said "- examples"
  // and asked to run it in a clone, from inside one). What is live may hold other examples.
  const clone = live ? await localRepo(ctx, false).catch(() => undefined) : undefined;
  const local = clone ? resolveLocalAutomation(clone, name) : undefined;
  const cloneExamples =
    clone && local && local.kind === automationFamily(kind)
      ? datasetExamples(clone.root, local)
      : null;
  const where = ctx.global.env ? ` in ${ctx.global.env}` : '';
  // Not the local source: say so, and where a change starts (a draft runs from a project folder).
  const note = `${
    live
      ? `What is live${where} (@live), not the source in this folder.`
      : resolved.root
        ? `What is live${where}: this folder is a clone of another project, so its source is not shown. To change ${shown}, work in a clone of ${home}.`
        : `What is live${where}, not a draft: there is no project folder here. To change ${shown}, run \`eigenpal clone ${home}\`, cd into its path and edit there; \`eigenpal run ${shown}\` in that folder runs your change as a draft.`
  } ${cloneExamples ? 'Dataset examples are counted in this clone; what is live may hold others.' : COUNTS_RULE_LIVE}`;
  return {
    name: shown,
    kind,
    path: null,
    dir: null,
    source: 'live',
    description: row.description ?? null,
    inputs: row.inputSchema ? toInputs(row.inputSchema) : null,
    outputSchema: row.outputSchema ?? null,
    // Null: this server does not say which variables the automation reads.
    variables: Array.isArray(row.variables) ? await variableUses(ctx, row.variables) : null,
    dataset: cloneExamples
      ? { examples: cloneExamples.length, names: cloneExamples, counted: 'clone' }
      : { examples: null, names: null },
    evaluator: await liveEvaluator(resolved.client, row.id),
    example: exampleRun(target, row.inputSchema),
    exampleJson: exampleRunJson(target, row.inputSchema),
    url: liveUrl(resolved, row),
    note,
  };
}

/** Whether what is live has an evaluator: its evaluation plan or evaluator YAML; null when it cannot say. */
async function liveEvaluator(client: ApiClient, id: string | undefined): Promise<boolean | null> {
  if (!id) return null;
  try {
    const body = (await client.get(`/v1/automations/${encodeURIComponent(id)}/evaluators`)) as {
      evaluation?: unknown;
      config?: { evaluators?: unknown[] };
    };
    return body.evaluation != null || (body.config?.evaluators?.length ?? 0) > 0;
  } catch {
    return null;
  }
}

async function fetchLive(
  client: ApiClient,
  slug: string,
  project: string | undefined
): Promise<LiveAutomation | null> {
  try {
    return (await client.get(
      `/v1/automations/${encodeURIComponent(slug)}`,
      project ? { project } : undefined
    )) as LiveAutomation;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

function renderAutomation(r: Record<string, unknown>): string {
  const lines = [
    `${pc.bold(String(r.name))}  ${r.kind}  ${pc.dim(String(r.path ?? ''))}  (${r.source})`,
    ...(r.dir ? [pc.dim(`folder: ${String(r.dir)}`)] : []),
  ];
  if (r.description) lines.push(String(r.description));
  const inputs = r.inputs as AutomationInput[] | null;
  lines.push('', pc.bold('Inputs'));
  if (inputs === null) lines.push(pc.dim('  not known: this server does not say'));
  else if (inputs.length === 0) lines.push(pc.dim('  none'));
  for (const input of inputs ?? [])
    lines.push(
      `  --input ${input.name}=${input.file ? '<path of a local file>' : `<${input.type}>`}${input.required ? '' : pc.dim(input.default === null ? ' (optional)' : ` (optional, default ${JSON.stringify(input.default)})`)}${input.description ? `  ${pc.dim(input.description)}` : ''}`
    );
  if (r.outputSchema) lines.push('', pc.bold('Output'), `  ${JSON.stringify(r.outputSchema)}`);
  const variables = r.variables as VariableUse[] | null;
  if (variables === null)
    lines.push('', pc.bold('Variables'), pc.dim('  not known: this server does not say'));
  else if (variables.length) {
    lines.push('', pc.bold('Variables'));
    for (const v of variables)
      lines.push(
        `  ${v.name}  ${v.defined === null ? pc.dim('unknown') : v.scope ? `set (${v.scope} value)` : pc.yellow('not set: eigenpal variables set ' + v.name)}`
      );
  }
  const dataset = r.dataset as { examples: number | null; counted?: string };
  lines.push(
    '',
    `${pc.dim('Dataset')}  ${
      dataset.examples === null
        ? 'not counted (examples are files in the source)'
        : `${dataset.examples} example${dataset.examples === 1 ? '' : 's'}${dataset.counted === 'clone' ? ' in this clone' : ''}`
    }`,
    `${pc.dim('Evaluator')}  ${r.evaluator === null ? 'unknown' : r.evaluator ? 'yes' : pc.yellow(`none: eval checks nothing until one is added ${r.kind === 'workflow' ? 'after .output(...)' : `with .defineEvaluator(...) on the ${r.kind}`}`)}`
  );
  if (r.url) lines.push(`${pc.dim('Studio')}   ${r.url}`);
  lines.push('', `${pc.dim('Example:')} ${r.example}`);
  if (r.exampleJson) lines.push(`${pc.dim('As JSON:')} ${r.exampleJson}`);
  if (r.note) lines.push('', pc.dim(String(r.note)));
  return `${lines.join('\n')}\n`;
}
