/**
 * `eigenpal auth login|logout|list|use`: saved sign-ins (profiles) in
 * ~/.config/eigenpal/credentials.json. The key is never printed.
 */
import { getProcessEnv } from '../../../env';
import {
  CliError,
  emitChange,
  emitList,
  localSource,
  paginate,
  progress,
  terminal,
  type HandlerContext,
} from '../../../kernel';
import { HOSTED_BASE_URL } from '../../../kernel/context';
import { studioOrigin } from '../../../lib/api-paths';
import { openBrowser } from '../../../lib/browser';
import { ApiClient } from '../../../lib/client';
import {
  activeProfileName,
  deleteProfile,
  listProfiles,
  resolveProfileKey,
  setCurrentProfile,
  upsertProfile,
  type ProfileCredentials,
} from '../../../lib/credentials';
import { normalizeBaseUrl } from './base-url';
import { promptHidden, readTextFile, stripNewline } from './common';

interface AuthCheck {
  ok?: boolean;
  organizationId?: string;
  organizationName?: string | null;
  email?: string | null;
  project?: { id: string; slug: string } | null;
  /** Whether this server hosts new projects on EigenPal Git; absent on older servers. */
  eigenpalGit?: { available?: boolean; message?: string | null };
}

function serverUrl(ctx: HandlerContext): string {
  const raw = ctx.global.baseUrl ?? getProcessEnv().EIGENPAL_BASE_URL ?? HOSTED_BASE_URL;
  const norm = normalizeBaseUrl(raw);
  if (!norm.ok)
    throw new CliError('invalid_value', `"${raw}" is not a server URL: ${norm.error}`, {
      hint: 'Pass the server origin, for example --base-url https://dev.example.com.',
    });
  return norm.url;
}

async function readKey(ctx: HandlerContext, baseUrl: string): Promise<string> {
  const term = terminal();
  if (ctx.flags.withToken === true) {
    if (term.stdinIsTTY)
      throw new CliError('usage', '--with-token reads the API key from stdin.', {
        hint: 'Pipe the key in: `eigenpal auth login --with-token < key.txt`.',
      });
    return stripNewline(readTextFile('-', 'stdin')).trim();
  }
  if (!term.stdinIsTTY || !term.stderrIsTTY)
    throw new CliError('usage', 'eigenpal auth login needs a terminal to ask for the key.', {
      hint: 'Pipe an API key in with `eigenpal auth login --with-token < key.txt`, or set EIGENPAL_API_KEY.',
      next: ['eigenpal auth login --with-token'],
    });
  // `?create=cli` opens the create form there, named "EigenPal CLI".
  const settings = `${studioOrigin(baseUrl)}/developers/api-keys?create=cli`;
  progress(
    `Create an API key in Studio, on the API Keys page (sidebar > API Keys > Create API Key):\n  ${settings}\nOpening it in your browser; if nothing opens, open the link yourself. Copy the key Studio shows once, then paste it here.`
  );
  openBrowser(settings);
  return (await promptHidden('Paste the API key (hidden): ')).trim();
}

export async function login(ctx: HandlerContext): Promise<void> {
  const baseUrl = serverUrl(ctx);
  const apiKey = await readKey(ctx, baseUrl);
  if (!apiKey)
    throw new CliError('invalid_value', 'The API key is empty.', {
      hint: 'Pipe the whole key: `eigenpal auth login --with-token < key.txt`.',
    });
  const check = (await new ApiClient({ baseUrl, apiKey })
    .get('/v1/auth/check')
    .catch((err: unknown) => {
      if ((err as { status?: number }).status === 401)
        throw new CliError('key_rejected', `The server at ${baseUrl} refused this API key.`, {
          hint: `The key is not complete, has expired or was revoked, or it is for another server: a self-hosted EigenPal needs \`--base-url <server>\`. The keys and their dates are in Studio under Developers > API keys; create a new one there when it is not in the list.`,
        });
      throw err;
    })) as AuthCheck;
  if (check.ok === false || !check.organizationId)
    throw new CliError('key_rejected', `The server at ${baseUrl} refused this API key.`);
  const creds: ProfileCredentials = {
    apiKey,
    baseUrl,
    organizationId: check.organizationId,
    ...(check.organizationName ? { organizationName: check.organizationName } : {}),
    ...(check.project ? { project: { id: check.project.id, slug: check.project.slug } } : {}),
  };
  const before = listProfiles().profiles;
  const profile = upsertProfile(creds, ctx.global.profile);
  const previous = before[profile];
  const changed =
    !previous ||
    previous.apiKey !== apiKey ||
    previous.baseUrl !== baseUrl ||
    (previous.project?.id ?? null) !== (creds.project?.id ?? null);
  const organization = check.organizationName ?? check.organizationId;
  const record = {
    profile,
    server: baseUrl,
    user: check.email ?? null,
    organization,
    keyProject: check.project?.slug ?? null,
    active: true,
  };
  // A single-tenant install has no EigenPal Git: say where its projects come from before `init` fails.
  const gitNote =
    check.eigenpalGit?.available === false
      ? ` Projects on this server live in a GitHub or GitLab repository: run \`eigenpal init\` in a clone of it, push, and import it in Studio at ${studioOrigin(baseUrl)}/projects/new?source=github.`
      : '';
  emitChange(record, {
    changed,
    message: `Signed in to ${organization} on ${baseUrl} as profile ${profile}${check.project ? ` (key for project ${check.project.slug})` : ''}.${gitNote}`,
    next: check.project ? [`eigenpal clone ${check.project.slug}`] : ['eigenpal projects list'],
  });
}

function notFoundProfile(name: string): CliError {
  return new CliError('not_found', `There is no saved sign-in named "${name}".`, {
    hint: 'See the saved sign-ins with `eigenpal auth list`.',
    next: ['eigenpal auth list'],
  });
}

export function logout(ctx: HandlerContext): void {
  const { profiles } = listProfiles();
  // The profile named as the argument, else the one --profile names, else the active one.
  const asked =
    typeof ctx.args.profile === 'string'
      ? ctx.args.profile
      : (ctx.global.profile ?? activeProfileName());
  const name = resolveProfileKey(asked, profiles);
  if (!name) throw notFoundProfile(asked);
  deleteProfile(name);
  const remaining = listProfiles();
  const active = remaining.profiles[remaining.current] ? remaining.current : null;
  emitChange(
    { profile: name, removed: true, active },
    {
      changed: true,
      message: `Removed the sign-in ${name}.${active ? ` Active now: ${active}.` : ''}`,
      next: active ? [] : ['eigenpal auth login'],
    }
  );
}

export async function list(ctx: HandlerContext): Promise<void> {
  const { current, profiles } = listProfiles();
  const env = getProcessEnv();
  // EIGENPAL_API_KEY comes before every saved sign-in (CLI_SPEC 8.2): it is the one in use.
  const fromEnv = env.EIGENPAL_API_KEY?.trim()
    ? [
        {
          profile: null,
          source: 'env' as const,
          server: (env.EIGENPAL_BASE_URL?.trim() || HOSTED_BASE_URL).replace(/\/+$/, ''),
          organization: null,
          keyProject: null,
          active: true,
        },
      ]
    : [];
  const items = [
    ...fromEnv,
    ...Object.keys(profiles)
      .sort()
      .map((name) => {
        const p = profiles[name]!;
        return {
          profile: name as string | null,
          source: 'profile' as const,
          server: p.baseUrl,
          organization: p.organizationName ?? p.organizationId ?? null,
          keyProject: p.project?.slug ?? null,
          active: fromEnv.length === 0 && name === current,
        };
      }),
  ];
  emitList(
    await paginate(
      ctx,
      localSource(() => items)
    ),
    {
      noun: 'sign-ins',
      columns: [
        { key: 'active', header: '', format: (v) => (v ? '*' : ' ') },
        {
          key: 'profile',
          header: 'PROFILE',
          format: (v, row) => (row.source === 'env' ? 'EIGENPAL_API_KEY' : String(v)),
        },
        { key: 'organization', header: 'ORGANIZATION', format: (v) => (v ? String(v) : '-') },
        { key: 'server', header: 'SERVER' },
        { key: 'keyProject', header: 'KEY PROJECT', format: (v) => (v ? String(v) : '-') },
      ],
    }
  );
}

export function use(ctx: HandlerContext): void {
  const { current, profiles } = listProfiles();
  const asked = String(ctx.args.profile);
  const name = resolveProfileKey(asked, profiles);
  if (!name) throw notFoundProfile(asked);
  const changed = name !== current;
  setCurrentProfile(name);
  emitChange(
    {
      profile: name,
      server: profiles[name]!.baseUrl,
      organization: profiles[name]!.organizationName ?? profiles[name]!.organizationId ?? null,
    },
    {
      changed,
      message: changed ? `Active sign-in: ${name}.` : `${name} was already the active sign-in.`,
      next: ['eigenpal status'],
    }
  );
}
