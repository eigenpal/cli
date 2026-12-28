/**
 * `eigenpal webhooks`: the credentials of the webhook trigger of a workflow or an agent
 * (`/v1/automations/<id>/webhook`): secret URL, bearer secret, signing secret
 * and verify token. New values are printed once; stored ones never are.
 */
import {
  CliError,
  confirm,
  emitChange,
  emitRecord,
  resolveContext,
  type HandlerContext,
  type ResolvedContext,
} from '../../../kernel';
import { isAutomationId } from '../../../lib/automation-id';
import { ApiError } from '../../../lib/client';
import { automationUrl } from '../../../lib/studio-url';
import {
  automationIdByName,
  promptHidden,
  readTextFile,
  stdinIsPiped,
  stripNewline,
} from './common';

export interface WebhookCredentials {
  bearer: boolean;
  url: boolean;
  signingSecret: boolean;
  previousSigningSecretExpiresAt: string | null;
  verifyToken: boolean;
  ownerId: string | null;
  /** Missing on a server older than this field. */
  ownerProblem?: string | null;
}

type Target = {
  rc: ResolvedContext;
  id: string;
  name: string;
  /** The automation's project (its slug), null when the server does not say. */
  project: string | null;
  /** The automation and its project, for messages. */
  label: string;
  path: string;
  url: string | null;
};

async function target(ctx: HandlerContext): Promise<Target> {
  const given = String(ctx.args.automation);
  const rc = await resolveContext(ctx, { preferProject: true });
  const project = rc.project?.ref ?? null;
  const id = await automationIdByName(rc.client, given, project).catch((err: unknown) => {
    if (!(err instanceof CliError && err.code === 'not_found')) throw err;
    throw new CliError('not_found', err.message, {
      hint: 'Check the name. Webhook credentials belong to the live version of a workflow or agent. A new one has none yet: release it with `eigenpal release`, then run this again.',
      next: ['eigenpal automations list --live'],
    });
  });
  let name = given;
  let projectSlug = rc.project?.slug ?? project;
  if (isAutomationId(given)) {
    // An id says neither its name nor its project: read both, so messages and the Studio link are the real ones.
    const found = (await rc.client
      .get(`/v1/automations/${encodeURIComponent(id)}`)
      .catch((err: unknown) => {
        if (err instanceof ApiError && err.status === 404) return null;
        throw err;
      })) as { name?: string; project?: { slug?: string } } | null;
    if (!found?.name)
      throw new CliError('not_found', `${given} is not a deployed automation you manage here.`, {
        hint: 'Webhook credentials belong to the live version of a workflow or agent; deploy it first, and check you are a Manager of it.',
        next: ['eigenpal automations list --live'],
      });
    name = found.name;
    projectSlug = found.project?.slug ?? projectSlug;
  } else if (!projectSlug || projectSlug.startsWith('prj_')) {
    // A name found without a project, or in one known only by id: say which one it is in.
    const found = (await rc.client
      .get(`/v1/automations/${encodeURIComponent(id)}`)
      .catch(() => null)) as { project?: { slug?: string } } | null;
    projectSlug = found?.project?.slug ?? projectSlug;
  }
  return {
    rc,
    id,
    name,
    project: projectSlug,
    label: projectSlug ? `${name} in project ${projectSlug}` : name,
    path: `/v1/automations/${encodeURIComponent(id)}/webhook`,
    url: automationUrl(rc.baseUrl, projectSlug, name.split('/').at(-1)!),
  };
}

/** The status record: which credentials exist, never a value. */
function record(t: Target, status: WebhookCredentials) {
  return {
    id: t.id,
    automation: t.name,
    project: t.project,
    url: t.url,
    secretUrl: status.url === true,
    bearer: status.bearer === true,
    signingSecret: status.signingSecret === true,
    previousSigningSecretExpiresAt: status.previousSigningSecretExpiresAt ?? null,
    verifyToken: status.verifyToken === true,
    ownerId: status.ownerId ?? null,
    ownerProblem: status.ownerProblem ?? null,
  };
}

/** Errors the server explains (a missing automation, Twilio without a public URL) keep its message. */
async function call<T>(t: Target, run: () => Promise<unknown>): Promise<T> {
  try {
    return (await run()) as T;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404)
      throw new CliError('not_found', `${t.name} is not a deployed automation you manage here.`, {
        hint: 'Webhook credentials belong to the live version of a workflow or agent; deploy it first, and check you are a Manager of it.',
        next: ['eigenpal automations list --live'],
      });
    if (err instanceof ApiError && err.status === 409)
      throw new CliError('conflict', err.message, {
        hint:
          err.code === 'webhook_credential_not_accepted'
            ? 'The message says what the trigger uses. `--kind url` and `--kind bearer` pick the credential here.'
            : err.code === 'webhook_trigger_missing'
              ? 'Nothing was created. `eigenpal webhooks revoke` still removes a credential of an earlier version.'
              : 'Ask the operator of this EigenPal installation to set its public base URL.',
      });
    throw err;
  }
}

async function readStatus(t: Target): Promise<WebhookCredentials> {
  return call<WebhookCredentials>(t, () => t.rc.client.get(t.path));
}

export async function getWebhook(ctx: HandlerContext): Promise<void> {
  const t = await target(ctx);
  emitRecord(record(t, await readStatus(t)), {
    title: `Webhook credentials of ${t.name}`,
  });
}

/** A secret from `@file`, `-` (stdin) or a hidden prompt; never a literal argument. */
async function secretValue(ctx: HandlerContext, what: string, command: string): Promise<string> {
  const arg = typeof ctx.args.value === 'string' ? ctx.args.value : undefined;
  let value: string;
  if (arg === '-') value = stripNewline(readTextFile('-', 'stdin'));
  else if (arg?.startsWith('@')) value = stripNewline(readTextFile(arg.slice(1), '@file'));
  else if (arg !== undefined)
    throw new CliError('usage', `A ${what} never travels as an argument.`, {
      hint: `Read it from a file or stdin: \`${command} @<path>\` or \`${command} - < file\`.`,
    });
  else if (!stdinIsPiped()) value = await promptHidden(`${what} (hidden): `);
  else value = stripNewline(readTextFile('-', 'stdin'));
  if (!value.trim())
    throw new CliError('invalid_value', `The ${what} is empty.`, {
      hint: `Read it from a file that is not empty: \`${command} @<path>\`.`,
    });
  return value;
}

/** The refusal a real rotate would get; a server too old to know `dryRun` refuses the field and changes nothing. */
async function checkRotate(t: Target, kind: 'url' | 'bearer'): Promise<void> {
  await call(t, () =>
    t.rc.client.post(t.path, { kind, dryRun: true }).catch((err: unknown) => {
      if (!(err instanceof ApiError && err.status === 400)) throw err;
    })
  );
}

export async function rotateWebhook(ctx: HandlerContext): Promise<void> {
  const t = await target(ctx);
  const kind = ctx.flags.kind === 'bearer' ? 'bearer' : 'url';
  const label = kind === 'url' ? 'secret URL' : 'bearer secret';
  const before = await readStatus(t);
  const exists = kind === 'url' ? before.url : before.bearer;
  // Before the plan is shown: a plan the server would refuse is no plan.
  if ((exists && !ctx.global.yes) || ctx.flags.dryRun === true) await checkRotate(t, kind);
  // Creating the first one replaces nothing, so it skips the prompt; --dry-run still only prints the plan.
  if (
    (exists || ctx.flags.dryRun === true) &&
    !(await confirm(ctx, {
      summary: exists
        ? `Rotate the ${label} of ${t.label}: the current one stops working at once`
        : `Create the ${label} of ${t.label}`,
      automation: t.name,
      project: t.project,
      kind,
    }))
  )
    return;
  const issued = await call<{ kind: string; token?: string; path?: string; secret?: string }>(
    t,
    () => t.rc.client.post(t.path, { kind })
  );
  const hookUrl = issued.path ? new URL(issued.path, t.rc.baseUrl).toString() : null;
  emitChange(
    {
      id: t.id,
      automation: t.name,
      project: t.project,
      kind,
      created: !exists,
      webhookUrl: hookUrl,
      secret: issued.secret ?? null,
      url: t.url,
    },
    {
      changed: true,
      message:
        kind === 'url'
          ? `${exists ? 'Rotated' : 'Created'} the secret URL of ${t.label}. Copy it now, it is not shown again:\n  ${hookUrl}`
          : `${exists ? 'Rotated' : 'Created'} the bearer secret of ${t.label}. Copy it now, it is not shown again:\n  ${issued.secret}`,
      url: t.url,
      next: [`eigenpal webhooks get ${t.name}`],
    }
  );
}

export async function revokeWebhook(ctx: HandlerContext): Promise<void> {
  const t = await target(ctx);
  const kind = typeof ctx.flags.kind === 'string' ? (ctx.flags.kind as 'url' | 'bearer') : null;
  const before = await readStatus(t);
  const kinds = (kind ? [kind] : (['url', 'bearer'] as const)).filter((k) => before[k]);
  const label = kinds.map((k) => (k === 'url' ? 'secret URL' : 'bearer secret')).join(' and ');
  if (!kinds.length) {
    emitChange(record(t, before), {
      changed: false,
      message: `${t.label} has no ${kind === 'bearer' ? 'bearer secret' : kind === 'url' ? 'secret URL' : 'secret URL or bearer secret'} to revoke.`,
      url: t.url,
    });
    return;
  }
  if (
    !(await confirm(ctx, {
      summary: `Revoke the ${label} of ${t.label}: requests with it are refused at once`,
      automation: t.name,
      project: t.project,
      kinds,
    }))
  )
    return;
  const query = kind ? `?kind=${kind}` : '';
  const after = await call<WebhookCredentials>(t, () => t.rc.client.delete(`${t.path}${query}`));
  emitChange(record(t, after), {
    changed: true,
    message: `Revoked the ${label} of ${t.label}.`,
    url: t.url,
  });
}

export async function setSigningSecret(ctx: HandlerContext): Promise<void> {
  const t = await target(ctx);
  const secret = await secretValue(
    ctx,
    'Signing secret',
    `eigenpal webhooks signing-secret set ${t.name}`
  );
  const grace = typeof ctx.flags.grace === 'string' ? Number(ctx.flags.grace) : undefined;
  if (grace !== undefined && (!Number.isInteger(grace) || grace < 0 || grace > 604_800))
    throw new CliError('invalid_value', '--grace is a whole number of seconds, 0 to 604800.', {
      hint: 'For example --grace 3600 keeps the old secret working for an hour.',
    });
  const after = await call<WebhookCredentials>(t, () =>
    t.rc.client.put(`${t.path}/signing-secret`, {
      secret,
      ...(grace !== undefined ? { graceSeconds: grace } : {}),
    })
  );
  emitChange(record(t, after), {
    changed: true,
    message: after.previousSigningSecretExpiresAt
      ? `Set the signing secret of ${t.label}. The old one keeps working until ${after.previousSigningSecretExpiresAt}.`
      : `Set the signing secret of ${t.label}.`,
    url: t.url,
  });
}

export async function clearSigningSecret(ctx: HandlerContext): Promise<void> {
  const t = await target(ctx);
  const before = await readStatus(t);
  if (!before.signingSecret) {
    emitChange(record(t, before), {
      changed: false,
      message: `${t.label} has no signing secret.`,
      url: t.url,
    });
    return;
  }
  if (
    !(await confirm(ctx, {
      summary: `Clear the signing secret of ${t.label}: signed requests fail until a new one is set`,
      automation: t.name,
      project: t.project,
    }))
  )
    return;
  const after = await call<WebhookCredentials>(t, () =>
    t.rc.client.delete(`${t.path}/signing-secret`)
  );
  emitChange(record(t, after), {
    changed: true,
    message: `Cleared the signing secret of ${t.label}.`,
    url: t.url,
  });
}

export async function setVerifyToken(ctx: HandlerContext): Promise<void> {
  const t = await target(ctx);
  const token = await secretValue(
    ctx,
    'Verify token',
    `eigenpal webhooks verify-token set ${t.name}`
  );
  const after = await call<WebhookCredentials>(t, () =>
    t.rc.client.put(`${t.path}/verify-token`, { token })
  );
  emitChange(record(t, after), {
    changed: true,
    message: `Set the verify token of ${t.label}.`,
    url: t.url,
  });
}

export async function clearVerifyToken(ctx: HandlerContext): Promise<void> {
  const t = await target(ctx);
  const before = await readStatus(t);
  if (!before.verifyToken) {
    emitChange(record(t, before), {
      changed: false,
      message: `${t.label} has no verify token.`,
      url: t.url,
    });
    return;
  }
  if (
    !(await confirm(ctx, {
      summary: `Clear the verify token of ${t.label}: handshakes that need it fail until a new one is set`,
      automation: t.name,
      project: t.project,
    }))
  )
    return;
  const after = await call<WebhookCredentials>(t, () =>
    t.rc.client.delete(`${t.path}/verify-token`)
  );
  emitChange(record(t, after), {
    changed: true,
    message: `Cleared the verify token of ${t.label}.`,
    url: t.url,
  });
}
