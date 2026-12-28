/**
 * `eigenpal variables`: server variables of a project and of the
 * organization (`/v1/variables`). A secret value comes from stdin or a file,
 * never from an argument, and is never printed.
 */
import { looksLikeCredentialName } from '@eigenpal/types';
import type { ResolvedContext } from '../../../kernel';
import {
  CliError,
  commandLine,
  confirm,
  emitChange,
  emitList,
  localSource,
  paginate,
  readValue,
  resolveContext,
  variablesSetCommand,
  warning,
  type HandlerContext,
} from '../../../kernel';
import { keyProjectMismatch } from '../../../lib/config';
import { isKeyProject, listProjectsForKey } from '../../../lib/key-projects';
import { studioUrl } from '../../../lib/studio-url';
import { promptHidden, readTextFile, stdinIsPiped, stripNewline } from './common';

export interface Variable {
  id: string;
  name: string;
  type?: string;
  secret: boolean;
  value?: string | null;
  description?: string | null;
  availableToDrafts?: boolean;
  scope: 'organization' | 'project';
  project?: { id: string; slug: string } | null;
  updatedAt?: string | null;
  updatedBy?: string | null;
  created?: boolean;
  changed?: boolean;
  deleted?: boolean;
}

/** The record the CLI prints: never a secret value. */
export function variableRecord(baseUrl: string, v: Variable) {
  return {
    id: v.id ?? null,
    name: v.name,
    scope: v.scope,
    project: v.project?.slug ?? null,
    secret: v.secret === true,
    availableToDrafts: v.secret === true && v.availableToDrafts === true,
    value: v.secret ? null : (v.value ?? null),
    type: v.type ?? 'string',
    description: v.description ?? null,
    updatedAt: v.updatedAt ?? null,
    url: studioUrl(baseUrl, v.project?.slug, '/variables'),
  };
}

function scopeLabel(record: { scope: string; project: string | null }): string {
  return record.scope === 'project' && record.project
    ? `project ${record.project}`
    : 'the organization';
}

/** At most this many project lists in flight at once. */
const PROJECT_FETCHES = 5;

async function variablesOf(
  rc: ResolvedContext,
  query: Record<string, string>
): Promise<Variable[]> {
  const body = (await rc.client.get('/v1/variables', query)) as { data?: Variable[] };
  return body.data ?? [];
}

/** Every project the caller can open, and each one's own variables (one request per project). */
async function everyProjectsOwn(
  rc: ResolvedContext
): Promise<{ projects: string[]; items: Variable[] }> {
  const body = await listProjectsForKey(rc.client, { limit: '100' });
  const projects = (body.data as Array<{ slug?: string; id: string }>).map((p) => p.slug ?? p.id);
  const items: Variable[] = [];
  for (let i = 0; i < projects.length; i += PROJECT_FETCHES) {
    const lists = await Promise.all(
      projects.slice(i, i + PROJECT_FETCHES).map(async (slug) =>
        (await variablesOf(rc, { project: slug, scope: 'project' })).map((v) => ({
          ...v,
          project: v.project ?? { id: slug, slug },
        }))
      )
    );
    items.push(...lists.flat());
  }
  return { projects, items };
}

/**
 * The organization's variables and each project's own: with a project
 * (`--project`, a clone) only that one, else every project the caller can
 * open (one request each). `inEffect`: whether an automation in view reads
 * this value (a project's own value wins over the organization's there).
 * `overriddenIn` names the projects whose own value wins over an
 * organization value.
 */
export async function listVariables(ctx: HandlerContext): Promise<void> {
  const rc = await resolveContext(ctx);
  const project = rc.project?.ref ?? null;
  // An EIGENPAL_API_KEY's project is known only after one (memoized) auth check.
  const keyProject = rc.keyProject ?? (await rc.client.keyProject().catch(() => null));
  // Never list the key's project in place of the one that was named.
  if (keyProject && project && !isKeyProject(keyProject, project)) {
    const { headline, hint } = keyProjectMismatch(
      keyProject,
      project,
      rc.project?.source === 'link' ? (rc.project.slug ?? project) : undefined
    );
    throw new CliError('key_for_other_project', headline, { hint });
  }
  const page = await paginate(
    ctx,
    localSource(async () => {
      let items: Variable[];
      let projectCount: number;
      if (keyProject) {
        // A project key reads only its project's own variables; the
        // organization's stay with organization-wide keys.
        items = await variablesOf(rc, { project: keyProject.id, scope: 'project' });
        projectCount = 1;
        warning(
          'organization_variables_hidden',
          `This API key belongs to project ${keyProject.slug}, so only its own variables are listed. An organization-wide key also lists the organization's.`
        );
      } else if (project) {
        items = await variablesOf(rc, { project, scope: 'all' });
        projectCount = 1;
      } else {
        const organization = await variablesOf(rc, {});
        const own = await everyProjectsOwn(rc);
        items = [...organization.filter((v) => v.scope === 'organization'), ...own.items];
        projectCount = own.projects.length;
      }
      const ownBy = new Map<string, string[]>();
      for (const v of items)
        if (v.scope === 'project') {
          const slug = v.project?.slug ?? rc.project?.slug ?? project!;
          ownBy.set(v.name, [...(ownBy.get(v.name) ?? []), slug]);
        }
      return items
        .map((v) => {
          const overriddenIn =
            v.scope === 'organization' ? [...(ownBy.get(v.name) ?? [])].sort() : [];
          // An organization value is in effect unless every project in view has its own.
          const inEffect =
            v.scope === 'project' || projectCount === 0 || overriddenIn.length < projectCount;
          return { ...variableRecord(rc.baseUrl, v), inEffect, overriddenIn };
        })
        .sort(
          (a, b) =>
            a.name.localeCompare(b.name) ||
            (a.scope === b.scope ? 0 : a.scope === 'organization' ? -1 : 1) ||
            String(a.project).localeCompare(String(b.project))
        );
    })
  );
  emitList(page, {
    noun: 'variables',
    columns: [
      { key: 'name', header: 'NAME' },
      {
        key: 'scope',
        header: 'SCOPE',
        format: (_v, row) =>
          row.scope === 'project' ? `project ${String(row.project)}` : 'organization',
      },
      {
        key: 'value',
        header: 'VALUE',
        format: (v, row) => (row.secret ? '(secret)' : v == null ? '-' : String(v)),
      },
      {
        key: 'inEffect',
        header: 'IN EFFECT',
        format: (v, row) => {
          const over = (row.overriddenIn as string[] | undefined) ?? [];
          if (!v) return 'no: the project value wins';
          return over.length ? `yes, except in ${over.join(', ')} (own value)` : 'yes';
        },
      },
      { key: 'description', header: 'DESCRIPTION', format: (v) => (v ? String(v) : '-') },
    ],
  });
}

/**
 * The project a set or delete acts on: null with --scope organization, else the resolved one. A project key
 * cannot change the organization's variables: refused here, before a value travels (the server refuses it too).
 */
async function target(
  ctx: HandlerContext
): Promise<{ rc: ResolvedContext; project: string | null }> {
  const organization = ctx.flags.scope === 'organization';
  const rc = await resolveContext(ctx, { needProject: !organization });
  const keyProject = organization ? await rc.client.keyProject().catch(() => null) : null;
  if (keyProject)
    throw new CliError(
      'forbidden',
      `This API key belongs to project ${keyProject.slug}, so it cannot change the organization's variable ${String(ctx.args.name)}. Nothing was changed.`,
      {
        hint: `Use an organization-wide key of an owner or admin, or leave out --scope organization to act on the variable of ${keyProject.slug}.`,
      }
    );
  return { rc, project: organization ? null : (rc.project?.ref ?? null) };
}

/** The flag that makes a suggested command act on the same variable: its scope, or the project that was named. */
function targetFlag(ctx: HandlerContext, project: string | null): string {
  if (!project) return ' --scope organization';
  return ctx.global.project ? ` --project ${ctx.global.project}` : '';
}

/**
 * A value typed as an argument stays in the shell's history. `--secret` refuses one, but without it the
 * variable can still be a secret (a replace keeps it one), or a new plain one may be meant as a secret.
 * Warns, after the value is saved.
 */
function warnTypedSecret(
  ctx: HandlerContext,
  name: string,
  secret: boolean,
  project: string | null
): void {
  const arg = ctx.args.value;
  if (typeof arg !== 'string' || arg === '-' || arg.startsWith('@')) return;
  const command = `eigenpal variables set ${name} @<path>${targetFlag(ctx, project)}`;
  if (secret)
    warning(
      'secret_value_in_history',
      `${name} is a secret and its value was typed on the command line, so it may be in your shell history. Remove it there, or replace the secret. Next time read it from a file (\`${command}\`) or from stdin (\`-\`).`
    );
  // `--no-secret` says it is not one.
  else if (ctx.flags.secret === undefined && looksLikeCredentialName(name))
    warning(
      'secret_value_in_history',
      `${name} looks like a secret, but it is saved as a plain variable whose value every list shows, and what you typed may be in your shell history. To keep it secret, run \`${command} --secret\` (- instead of @<path> reads stdin).`
    );
}

/**
 * The value of `variables set`: the argument (`@file` reads a file, `-` stdin), or a hidden prompt
 * for a secret on a terminal. A secret never travels as a literal argument.
 */
export async function variableValue(ctx: HandlerContext): Promise<string> {
  const name = String(ctx.args.name);
  const secret = ctx.flags.secret === true;
  const arg = typeof ctx.args.value === 'string' ? ctx.args.value : undefined;
  // The same command with another value: same project, scope and settings.
  const again = (value: string) => `\`${commandLine(variablesSetCommand(ctx, value))}\``;
  const fromFile = `Read it from a file: ${again('@<path>')}, or from stdin: \`-\` in place of \`@<path>\`, and \`< file\` at the end.`;
  let value: string;
  if (arg === '-') value = stripNewline(readTextFile('-', 'stdin'));
  else if (arg?.startsWith('@')) value = stripNewline(readTextFile(arg.slice(1), '@file'));
  else if (arg !== undefined) {
    if (secret)
      throw new CliError('usage', 'A secret value never travels as an argument.', {
        hint: fromFile,
      });
    value = arg;
  } else if (secret && !stdinIsPiped()) value = await promptHidden(`Value of ${name} (hidden): `);
  else
    throw new CliError('missing_argument', `eigenpal variables set ${name} needs a value.`, {
      hint: secret
        ? fromFile
        : `Write ${again('<value>')}, with \`@<path>\` as the value to read a file, or \`-\` to read stdin.`,
    });
  if (value === '')
    throw new CliError('invalid_value', `The value of ${name} is empty.`, {
      hint: secret
        ? `Read the value from a file that is not empty: ${again('@<path>')}.`
        : 'Pass a value that is not empty.',
    });
  return value;
}

export async function setVariable(ctx: HandlerContext): Promise<void> {
  const name = String(ctx.args.name);
  // `--drafts` or `--no-drafts` without a value changes only that setting of an existing secret: its value stays.
  // With --secret a value is required (a new secret is created, or one is replaced), so it is still asked for.
  const flagOnly =
    ctx.args.value === undefined &&
    typeof ctx.flags.drafts === 'boolean' &&
    ctx.flags.secret === undefined;
  const value = flagOnly ? undefined : await variableValue(ctx);
  const { rc, project } = await target(ctx);
  const secret = ctx.flags.secret === true;
  const type = typeof ctx.flags.type === 'string' ? ctx.flags.type : undefined;
  if (secret && type && type !== 'string')
    throw new CliError('usage', `A secret is text: ${name} cannot be a secret ${type}.`, {
      hint: `Leave out --type, or set ${name} without --secret.`,
    });
  // Without --type the server keeps the type of a variable it replaces (a new one is a string), and
  // without --secret or --no-secret it keeps its secrecy: setting a secret again never turns it into a
  // plain variable that shows its value. A new one is plain, with a warning to pass one next time.
  const body: Record<string, unknown> = {
    project,
    ...(value !== undefined ? { value } : {}),
    ...(typeof ctx.flags.secret === 'boolean' ? { secret: ctx.flags.secret } : {}),
    ...(type ? { type } : {}),
    // Without --drafts or --no-drafts the server keeps a replaced variable's setting (a new one: off).
    ...(typeof ctx.flags.drafts === 'boolean' ? { availableToDrafts: ctx.flags.drafts } : {}),
  };
  if (typeof ctx.flags.description === 'string')
    body.description = readValue(ctx.flags.description);
  const saved = (await rc.client.put(
    `/v1/variables/${encodeURIComponent(name)}`,
    body
  )) as Variable;
  // The other scope of the same name: a project value wins over the organization's for that project.
  const other = await rc.client
    .get('/v1/variables', {
      ...(rc.project ? { project: rc.project.ref } : {}),
      scope: project ? 'organization' : 'project',
    })
    .then((body) => ((body as { data?: Variable[] }).data ?? []).some((v) => v.name === name))
    .catch(() => false);
  const record = {
    ...variableRecord(rc.baseUrl, { ...saved, secret: saved.secret ?? secret }),
    created: saved.created === true,
    overrides: project && other ? ('organization' as const) : null,
    overriddenBy: !project && rc.project && other ? ('project' as const) : null,
  };
  warnTypedSecret(ctx, name, record.secret, project);
  if (record.created && ctx.flags.secret === undefined && !record.secret)
    warnSecretChoiceMissing(ctx, name, project);
  const changed = saved.changed !== false;
  const precedence = record.overrides
    ? ` It overrides the organization value of ${name} for the automations of ${record.project ?? 'this project'}; the organization value stays for other projects.`
    : record.overriddenBy
      ? ` Project ${rc.project?.slug ?? rc.project?.ref} has its own ${name}, which still wins there.`
      : '';
  emitChange(record, {
    changed,
    message: changed
      ? `${name} is set for ${scopeLabel(record)}${record.secret ? ` (secret, value hidden; ${record.availableToDrafts ? 'drafts and previews read it too' : 'only released runs read it'})` : ''}.${precedence}`
      : `${name} already ${flagOnly ? 'was so' : 'had this value'} for ${scopeLabel(record)}.${precedence}`,
    url: record.url,
    next: ['eigenpal variables list'],
  });
}

/**
 * A new variable created without --secret or --no-secret is plain, as it always was. Say so, and which
 * flag to pass next time; a credential-like name gets the stronger text. Exit stays 0.
 */
function warnSecretChoiceMissing(ctx: HandlerContext, name: string, project: string | null): void {
  const scope = targetFlag(ctx, project);
  if (looksLikeCredentialName(name)) {
    warning(
      'secret_choice_missing',
      `${name} looks like a credential but was saved as a plain variable whose value every list shows. Encrypt it in place with \`eigenpal variables set ${name} @<path>${scope} --secret\` (- instead of @<path> reads stdin; same name, workflows keep reading it), and rotate it if it is a real credential. Pass --secret or --no-secret when you create a variable.`
    );
    return;
  }
  warning(
    'secret_choice_missing',
    `${name} was saved as a plain variable because neither --secret nor --no-secret was given. Pass --no-secret to keep a plain value, or --secret for a token, key, password or other credential.`
  );
}

export async function deleteVariable(ctx: HandlerContext): Promise<void> {
  const name = String(ctx.args.name);
  const { rc, project } = await target(ctx);
  const scope = project ? 'project' : 'organization';
  const listed = (await rc.client.get('/v1/variables', {
    ...(project ? { project } : {}),
    scope,
  })) as { data?: Variable[] };
  const existing = (listed.data ?? []).find((v) => v.name === name && v.scope === scope);
  if (!existing)
    throw new CliError(
      'not_found',
      `There is no variable ${name} for ${project ? `project ${rc.project?.slug ?? project}` : 'the organization'}.`,
      {
        hint: project
          ? 'See the variables with `eigenpal variables list`; an organization variable needs --scope organization.'
          : 'See the variables with `eigenpal variables list`.',
        next: ['eigenpal variables list'],
      }
    );
  const before = variableRecord(rc.baseUrl, existing);
  if (
    !(await confirm(ctx, {
      summary: `Delete variable ${name} of ${scopeLabel(before)}`,
      name,
      scope: before.scope,
      project: before.project,
      secret: before.secret,
    }))
  )
    return;
  const query = project ? `?project=${encodeURIComponent(project)}` : '';
  const deleted = (await rc.client.delete(
    `/v1/variables/${encodeURIComponent(name)}${query}`
  )) as Variable | null;
  const record = { ...variableRecord(rc.baseUrl, deleted ?? existing), deleted: true };
  emitChange(record, {
    changed: true,
    message: `Deleted ${name} of ${scopeLabel(record)}.`,
    url: record.url,
  });
}
