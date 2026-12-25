/**
 * `eigenpal routes`: promotion routes (`/v1/promotion/routes`). A route says, for each
 * environment, where its projects live (credential, repository, branch, folder). `set` takes
 * the route as one JSON document; `get --json` prints the same document, so
 * `eigenpal routes get risk --json | eigenpal routes set risk --env prod --config -` copies a
 * route to another installation. Tokens never pass through here.
 */
import {
  CliError,
  confirm,
  emitChange,
  emitList,
  emitRecord,
  localSource,
  paginate,
  readJsonValue,
  resolveContext,
  type HandlerContext,
  type Issue,
} from '../../../kernel';
import { ApiError, type ApiClient } from '../../../lib/client';
import { studioUrl } from '../../../lib/studio-url';

const PATH = '/v1/promotion/routes';

interface RouteEnvironment {
  name: string;
  credential: string;
  repository: string;
  branch: string;
  folder: string;
  bot: string;
  acceptsFrom?: string;
  visible?: boolean;
}

interface RouteView {
  name: string;
  origin: 'config' | 'app';
  status: string;
  environments: RouteEnvironment[];
  projects: number;
  problems: Array<{ code: string; message: string; field?: string; other?: string }>;
}

interface RouteList {
  locked: boolean;
  environment: string;
  path?: Array<{ name: string; label: string }>;
  data: RouteView[];
}

/** The installation's promotion settings (`GET /v1/promotion`) with its routes. */
async function readRouteList(client: ApiClient): Promise<RouteList> {
  const [settings, routes] = await Promise.all([
    client.get('/v1/promotion') as Promise<Omit<RouteList, 'data'>>,
    client.get(PATH) as Promise<{ data: RouteView[] }>,
  ]);
  return { ...settings, data: routes.data };
}

interface RoutePlan {
  plan: {
    route: string;
    created: boolean;
    changes: string[];
    issues: Array<{ code: string; message: string; field?: string; other?: string }>;
    checks: Array<{
      environment: string;
      visible: boolean;
      writesAs: string | null;
      branchExists: boolean | null;
      problem: string | null;
    }>;
  };
  applied: boolean;
}

const url = (baseUrl: string) => studioUrl(baseUrl, null, '/settings/promotion');
const LIST_NEXT = ['eigenpal routes list'];

/** `repository · branch/folder`: where a route's projects live in one environment. */
function where(env: RouteEnvironment): string {
  const folder = env.folder ? ` · ${env.folder}/` : '';
  return `${env.repository} · ${env.branch}${folder}`;
}

/** A route as `get` prints it: the document `set --config` takes, and what this installation sees. */
export function routeRecord(baseUrl: string, r: RouteView) {
  return {
    name: r.name,
    origin: r.origin,
    status: r.status,
    environments: r.environments.map(({ visible: _visible, ...e }) => e),
    visible: Object.fromEntries(r.environments.map((e) => [e.name, e.visible !== false])),
    projects: r.projects,
    problems: r.problems,
    url: url(baseUrl),
  };
}

/** A route by name, or null. */
async function lookupRoute(client: ApiClient, name: string): Promise<RouteView | null> {
  try {
    return (await client.get(`${PATH}/${encodeURIComponent(name)}`)) as RouteView;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

/** The installation has no promotion (EigenPal Cloud, or no promotion block): there are no routes to show or change. */
function withPromotion(handler: (ctx: HandlerContext) => Promise<void>) {
  return async (ctx: HandlerContext): Promise<void> => {
    try {
      await handler(ctx);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'promotion_disabled')
        throw new CliError(
          'conflict',
          'This installation does not promote, so it has no promotion routes.',
          {
            hint: 'Promotion routes are for self-hosted installations that promote projects between environments (a promotion block in the installation settings). Here a project goes live with `eigenpal release`.',
            next: ['eigenpal status'],
          }
        );
      throw err;
    }
  };
}

function notFound(name: string): CliError {
  return new CliError('not_found', `There is no route "${name}".`, {
    hint: 'See the routes with `eigenpal routes list`.',
    next: LIST_NEXT,
  });
}

export const listRoutes = withPromotion(async (ctx: HandlerContext): Promise<void> => {
  const rc = await resolveContext(ctx);
  const body = await readRouteList(rc.client);
  const envs = body.path?.map((p) => p.name) ?? [
    ...new Set(body.data.flatMap((r) => r.environments.map((e) => e.name))),
  ];
  const items = body.data.map((r) => ({
    name: r.name,
    origin: r.origin,
    status: r.status,
    projects: r.projects,
    ...Object.fromEntries(
      envs.map((name) => {
        const env = r.environments.find((e) => e.name === name);
        return [name, env ? where(env) : null];
      })
    ),
    url: url(rc.baseUrl),
  }));
  const page = await paginate(
    ctx,
    localSource(() => items)
  );
  emitList(page, {
    noun: 'routes',
    columns: [
      { key: 'name', header: 'NAME' },
      { key: 'origin', header: 'ORIGIN' },
      { key: 'status', header: 'STATUS' },
      ...envs.map((name) => ({ key: name, header: name.toUpperCase() })),
      { key: 'projects', header: 'PROJECTS', align: 'right' as const },
    ],
    extra: { environment: body.environment, locked: body.locked },
    ...(body.locked
      ? {
          note: 'Routes are set in the installation settings here: `set` and `delete` are refused.',
        }
      : {}),
  });
});

export const getRoute = withPromotion(async (ctx: HandlerContext): Promise<void> => {
  const rc = await resolveContext(ctx);
  const name = String(ctx.args.route);
  const route = await lookupRoute(rc.client, name);
  if (!route) throw notFound(name);
  emitRecord(routeRecord(rc.baseUrl, route), { title: route.name });
});

/** The environments of a `--config` document: `{environments: [...]}` (what `get --json` prints) or the array. */
function environmentsOf(doc: unknown): unknown[] {
  const list = Array.isArray(doc)
    ? doc
    : doc && typeof doc === 'object'
      ? (doc as { environments?: unknown }).environments
      : undefined;
  if (!Array.isArray(list))
    throw new CliError('invalid_value', '--config must hold the route: {"environments": [...]}.', {
      hint: 'Start from `eigenpal routes get <route> --json`, or see `eigenpal routes set --help`.',
    });
  // What `get` adds for a person is not part of the document.
  return list.map((e) => {
    if (!e || typeof e !== 'object') return e;
    const { visible: _visible, ...rest } = e as Record<string, unknown>;
    return rest;
  });
}

/** A refusal the server explained as route issues, with the codes as they are. */
function refusal(name: string, issues: RoutePlan['plan']['issues']): CliError {
  const first = issues[0]!;
  const code =
    first.code === 'location_taken' || first.code === 'branch_taken' ? first.code : 'invalid_route';
  return new CliError(code, `The route ${name} cannot be saved: ${first.message}`, {
    issues: issues.map((i) => ({
      field: i.field ?? null,
      message: i.message,
      code: i.code,
    })) as Issue[],
    next: LIST_NEXT,
  });
}

export const setRoute = withPromotion(async (ctx: HandlerContext): Promise<void> => {
  const name = String(ctx.args.name);
  const environments = environmentsOf(readJsonValue(String(ctx.flags.config), '--config'));
  const rc = await resolveContext(ctx);
  const route = `${PATH}/${encodeURIComponent(name)}`;
  const dry = (await rc.client.put(`${route}?dryRun=true`, { environments })) as RoutePlan;
  if (dry.plan.issues.length) throw refusal(name, dry.plan.issues);
  const plan = {
    summary: `${dry.plan.created ? 'Create' : 'Replace'} route ${name} of the organization`,
    route: name,
    created: dry.plan.created,
    changes: dry.plan.changes,
    checks: dry.plan.checks,
  };
  if (!dry.plan.changes.length) {
    emitChange(
      {
        name,
        scope: 'organization',
        created: false,
        changes: [],
        checks: dry.plan.checks,
        url: url(rc.baseUrl),
      },
      { changed: false, message: `Route ${name} already has these settings.`, url: url(rc.baseUrl) }
    );
    return;
  }
  // A new route is applied without asking; replacing one shows the plan and needs a yes.
  if ((!dry.plan.created || ctx.flags.dryRun === true) && !(await confirm(ctx, plan))) return;
  const saved = (await rc.client.put(route, { environments })) as RoutePlan;
  emitChange(
    {
      name,
      scope: 'organization',
      created: saved.plan.created,
      changes: saved.plan.changes,
      checks: saved.plan.checks,
      url: url(rc.baseUrl),
    },
    {
      changed: true,
      message: `${saved.plan.created ? 'Created' : 'Updated'} route ${name} of the organization (${saved.plan.changes.join(', ')}).`,
      url: url(rc.baseUrl),
      next: [`eigenpal routes get ${name}`],
    }
  );
});

export const deleteRoute = withPromotion(async (ctx: HandlerContext): Promise<void> => {
  const name = String(ctx.args.route);
  const rc = await resolveContext(ctx);
  const route = await lookupRoute(rc.client, name);
  if (!route) throw notFound(name);
  if (
    !(await confirm(ctx, {
      summary: `Delete route ${name} of the organization`,
      route: name,
      origin: route.origin,
      projects: route.projects,
    }))
  )
    return;
  await rc.client.delete(`${PATH}/${encodeURIComponent(name)}`);
  emitChange(
    { name, scope: 'organization', deleted: true },
    { changed: true, message: `Deleted route ${name} of the organization.`, next: LIST_NEXT }
  );
});
