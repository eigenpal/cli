/**
 * `eigenpal email-servers`: outbound email servers (`/v1/email-servers`).
 * `set` takes one JSON document (secrets included) from a file or stdin, so
 * no secret is ever a flag; nothing printed carries a secret.
 */
import { keptSmtpConnection } from '@eigenpal/sdk/shared/smtp';
import {
  CreateEmailServerRequestSchema,
  EMAIL_SERVER_ID_PATTERN,
  getEmailServerUpdateError,
  UpdateEmailServerRequestSchema,
  type EmailServer,
  type TestEmailServerResponse,
} from '@eigenpal/types';
import type { z } from 'zod';
import {
  CliError,
  confirm,
  cursorSource,
  emit,
  emitChange,
  emitList,
  emitRecord,
  paginate,
  readJsonValue,
  resolveContext,
  setExitCode,
  type HandlerContext,
  type Issue,
} from '../../../kernel';
import { ApiError, type ApiClient } from '../../../lib/client';
import { studioUrl } from '../../../lib/studio-url';

const SECRET_KEYS = new Set(['apiKey', 'password', 'caPem', 'ciphertext']);

/** Defense in depth: secret fields never reach the output, at any depth. */
function redactEmailServerPayload<T>(value: T): T {
  if (Array.isArray(value)) return value.map(redactEmailServerPayload) as T;
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, nested]) => [
      key,
      SECRET_KEYS.has(key) ? '[redacted]' : redactEmailServerPayload(nested),
    ])
  ) as T;
}

const PATH = '/v1/email-servers';

function serverUrl(baseUrl: string): string {
  return studioUrl(baseUrl, null, '/settings/email-servers');
}

export function compactServer(baseUrl: string, s: EmailServer) {
  return {
    id: s.id,
    name: s.name,
    kind: s.transport,
    host: s.transport === 'smtp' ? s.host : null,
    from: s.fromEmail,
    status: s.enabled ? 'enabled' : 'disabled',
    updatedAt: String(s.updatedAt),
    url: serverUrl(baseUrl),
  };
}

/** The `get` record: settings without secrets, only whether each is set. */
export function serverRecord(baseUrl: string, raw: EmailServer) {
  const s = redactEmailServerPayload(raw);
  const smtp = s.transport === 'smtp' ? s : null;
  return {
    id: s.id,
    name: s.name,
    kind: s.transport,
    status: s.enabled ? 'enabled' : 'disabled',
    enabled: s.enabled,
    fromEmail: s.fromEmail,
    fromName: s.fromName,
    host: smtp?.host ?? null,
    port: smtp?.port ?? null,
    security: smtp?.security ?? null,
    username: smtp?.username ?? null,
    passwordSet: smtp ? smtp.passwordConfigured : null,
    caPemSet: smtp ? smtp.caPemConfigured : null,
    apiKeySet: s.transport === 'resend' ? true : null,
    createdAt: String(s.createdAt),
    updatedAt: String(s.updatedAt),
    url: serverUrl(baseUrl),
  };
}

async function allServers(client: ApiClient): Promise<EmailServer[]> {
  const out: EmailServer[] = [];
  let cursor: string | null = null;
  do {
    const body = (await client.get(PATH, { limit: '100', ...(cursor ? { cursor } : {}) })) as {
      data?: EmailServer[];
      nextCursor?: string | null;
    };
    out.push(...(body.data ?? []));
    cursor = body.nextCursor ?? null;
  } while (cursor);
  return out;
}

/** An email server by id or name, or null when there is none. */
export async function lookupServer(client: ApiClient, ref: string): Promise<EmailServer | null> {
  if (EMAIL_SERVER_ID_PATTERN.test(ref)) {
    try {
      return (await client.get(`${PATH}/${encodeURIComponent(ref)}`)) as EmailServer;
    } catch (err) {
      // An older server can still have a name that looks like an id: look for that name below.
      if (!(err instanceof ApiError && err.status === 404)) throw err;
    }
  }
  const matches = (await allServers(client)).filter((s) => s.name === ref);
  if (matches.length > 1)
    throw new CliError('invalid_value', `${matches.length} email servers are named "${ref}".`, {
      hint: `Name one by its id: ${matches.map((s) => s.id).join(', ')}.`,
    });
  return matches[0] ?? null;
}

async function findServer(client: ApiClient, ref: string): Promise<EmailServer> {
  const server = await lookupServer(client, ref);
  if (!server)
    throw new CliError('not_found', `There is no email server "${ref}".`, {
      hint: 'See the email servers with `eigenpal email-servers list`.',
      next: ['eigenpal email-servers list'],
    });
  return server;
}

export async function listServers(ctx: HandlerContext): Promise<void> {
  const rc = await resolveContext(ctx);
  const page = await paginate(
    ctx,
    cursorSource(async ({ limit, cursor }) => {
      const body = (await rc.client.get(PATH, {
        limit: String(limit),
        ...(cursor ? { cursor } : {}),
      })) as { data?: EmailServer[]; nextCursor?: string | null };
      return {
        items: (body.data ?? []).map((s) => compactServer(rc.baseUrl, s)),
        nextCursor: body.nextCursor ?? null,
      };
    })
  );
  emitList(page, {
    noun: 'email servers',
    columns: [
      { key: 'name', header: 'NAME' },
      { key: 'kind', header: 'KIND' },
      { key: 'host', header: 'HOST' },
      { key: 'from', header: 'FROM' },
      { key: 'status', header: 'STATUS' },
      { key: 'id', header: 'ID' },
    ],
  });
}

export async function getServer(ctx: HandlerContext): Promise<void> {
  const rc = await resolveContext(ctx);
  const s = await findServer(rc.client, String(ctx.args.server));
  emitRecord(serverRecord(rc.baseUrl, s), { title: s.name });
}

function zodIssues(error: z.ZodError): Issue[] {
  return error.issues.map((i) => ({
    field: i.path.length ? i.path.join('.') : null,
    message: i.message,
    code: 'invalid_value',
  })) as Issue[];
}

function refused(message: string, issues: Issue[]): CliError {
  return new CliError('validation_failed', message, {
    hint: 'Fix the fields named in issues in the --config document, then run the command again.',
    issues,
  });
}

/** Fields of the public view that a person sets, to tell whether a replace changed anything. */
function settings(s: EmailServer): string {
  const {
    id: _id,
    createdAt: _c,
    updatedAt: _u,
    ...rest
  } = s as EmailServer & Record<string, unknown>;
  return JSON.stringify(rest, Object.keys(rest).sort());
}

const SECRET_FIELDS = ['apiKey', 'password', 'caPem'];

export async function setServer(ctx: HandlerContext): Promise<void> {
  const ref = String(ctx.args.name);
  const doc = readJsonValue(String(ctx.flags.config), '--config');
  if (!doc || typeof doc !== 'object' || Array.isArray(doc))
    throw new CliError('invalid_value', '--config must be one JSON object.', {
      hint: 'Pass the settings as an object: {"transport": "smtp", "host": "...", ...}.',
    });
  const config = doc as Record<string, unknown>;
  const rc = await resolveContext(ctx);
  const existing = await lookupServer(rc.client, ref);
  let saved: EmailServer;
  let changed: boolean;
  if (!existing) {
    if (EMAIL_SERVER_ID_PATTERN.test(ref))
      throw new CliError('not_found', `There is no email server ${ref}.`, {
        hint: 'To create one, name it: `eigenpal email-servers set <name> --config @file.json`.',
      });
    const parsed = CreateEmailServerRequestSchema.safeParse({
      ...config,
      name: config.name ?? ref,
    });
    if (!parsed.success)
      throw refused(
        `The settings for a new email server ${ref} are not valid.`,
        zodIssues(parsed.error)
      );
    saved = (await rc.client.post(PATH, parsed.data)) as EmailServer;
    changed = true;
  } else {
    const { kept, problem: mismatch } = keptSmtpConnection(existing, config);
    if (mismatch)
      throw refused(mismatch, [
        { field: 'security', message: mismatch, code: 'invalid_value' } as Issue,
      ]);
    const parsed = UpdateEmailServerRequestSchema.safeParse({ ...config, ...kept });
    if (!parsed.success)
      throw refused(
        `The settings for email server ${existing.name} are not valid.`,
        zodIssues(parsed.error)
      );
    const problem = getEmailServerUpdateError(
      existing.transport,
      parsed.data,
      existing.transport === 'smtp'
        ? {
            host: existing.host,
            username: existing.username,
            passwordConfigured: existing.passwordConfigured,
          }
        : undefined
    );
    if (problem)
      throw refused(problem, [{ field: null, message: problem, code: 'invalid_value' } as Issue]);
    saved = (await rc.client.patch(
      `${PATH}/${encodeURIComponent(existing.id)}`,
      parsed.data
    )) as EmailServer;
    changed =
      settings(saved) !== settings(existing) || SECRET_FIELDS.some((k) => config[k] !== undefined);
  }
  const record = serverRecord(rc.baseUrl, saved);
  emitChange(
    { ...record, scope: 'organization', created: !existing },
    {
      changed,
      message: existing
        ? changed
          ? `Updated email server ${saved.name} of the organization.`
          : `Email server ${saved.name} of the organization already had these settings.`
        : `Created email server ${saved.name} (${saved.transport}) for the organization.`,
      url: record.url,
      next: [`eigenpal email-servers test ${saved.name} --to <address>`],
    }
  );
}

export async function testServer(ctx: HandlerContext): Promise<void> {
  const rc = await resolveContext(ctx);
  const s = await findServer(rc.client, String(ctx.args.server));
  const to = String(ctx.flags.to);
  const result = (await rc.client.post(`${PATH}/${encodeURIComponent(s.id)}/test`, {
    to,
  })) as TestEmailServerResponse;
  const record = {
    id: s.id,
    name: s.name,
    ok: result.ok,
    to,
    checks: [
      {
        name: 'send',
        ok: result.ok,
        message: result.ok
          ? `Sent a test message to ${to} through ${result.transport} (${result.messageId}).`
          : result.error,
      },
    ],
  };
  if (!result.ok) setExitCode(1);
  emit(record, () =>
    result.ok
      ? `✓ ${record.checks[0]!.message}`
      : `✗ The test message through ${s.name} failed: ${result.error}`
  );
}

export async function deleteServer(ctx: HandlerContext): Promise<void> {
  const rc = await resolveContext(ctx);
  const s = await findServer(rc.client, String(ctx.args.server));
  if (
    !(await confirm(ctx, {
      summary: `Delete email server ${s.name} (${s.id}) of the organization`,
      id: s.id,
      name: s.name,
      kind: s.transport,
    }))
  )
    return;
  await rc.client.delete(`${PATH}/${encodeURIComponent(s.id)}`);
  emitChange(
    { id: s.id, name: s.name, scope: 'organization', deleted: true },
    {
      changed: true,
      message: `Deleted email server ${s.name} of the organization.`,
      next: ['eigenpal email-servers list'],
    }
  );
}
