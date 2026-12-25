/**
 * `eigenpal api <METHOD> <path>`: the REST API with your sign-in, for
 * everything without a command. Prints the response body. A method other
 * than GET is consequential and confirms.
 */
import {
  CliError,
  confirm,
  emitContent,
  progress,
  readValue,
  resolveContext,
  warning,
  type HandlerContext,
} from '../../../kernel';
import { namesProject, type ApiClient } from '../../../lib/client';

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
type Method = (typeof METHODS)[number];

/** Items followed by `--paginate`, at most. */
const MAX_ITEMS = 10_000;

/** `/v1/runs?limit=1` plus `--query k=v` pairs, as a bare path and its query. */
export function splitPath(
  path: string,
  queries: string[]
): { path: string; query: Record<string, string> } {
  if (!path.startsWith('/'))
    throw new CliError('invalid_value', `The path "${path}" does not start with /.`, {
      hint: 'Write the path as in the API reference, for example /v1/runs.',
    });
  const [bare, search = ''] = path.split('?', 2) as [string, string?];
  const query: Record<string, string> = Object.fromEntries(new URLSearchParams(search));
  for (const pair of queries) {
    const eq = pair.indexOf('=');
    if (eq <= 0)
      throw new CliError('invalid_value', `--query ${pair} is not key=value.`, {
        hint: 'Write --query state=failed, once per parameter.',
      });
    query[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  return { path: bare, query };
}

function withQuery(path: string, query: Record<string, string>): string {
  const qs = new URLSearchParams(query).toString();
  return qs ? `${path}?${qs}` : path;
}

async function call(
  client: ApiClient,
  method: Method,
  path: string,
  query: Record<string, string>,
  body: unknown
): Promise<unknown> {
  const target = withQuery(path, query);
  let result: unknown;
  switch (method) {
    case 'GET':
      result = await client.get(target);
      break;
    case 'POST':
      result = await client.post(target, body);
      break;
    case 'PUT':
      result = await client.put(target, body);
      break;
    case 'PATCH':
      result = await client.patch(target, body ?? {});
      break;
    case 'DELETE':
      result = await client.delete(target);
      break;
  }
  if (result instanceof Response) return result.text();
  return result;
}

/** The array a list response carries, and its key. */
function pageItems(body: unknown): { key: string; items: unknown[] } | null {
  if (Array.isArray(body)) return { key: '', items: body };
  if (!body || typeof body !== 'object') return null;
  const record = body as Record<string, unknown>;
  if (Array.isArray(record.data)) return { key: 'data', items: record.data as unknown[] };
  const arrays = Object.entries(record).filter(([, v]) => Array.isArray(v));
  return arrays.length === 1 ? { key: arrays[0]![0], items: arrays[0]![1] as unknown[] } : null;
}

/** Every page of a GET list, following `nextCursor`. */
export async function followPages(
  client: ApiClient,
  path: string,
  query: Record<string, string>
): Promise<unknown[]> {
  const all: unknown[] = [];
  const q = { ...query };
  for (;;) {
    const body = await call(client, 'GET', path, q, undefined);
    const page = pageItems(body);
    if (!page)
      throw new CliError(
        'invalid_value',
        `${path} does not answer with a list, so --paginate cannot follow it.`,
        {
          hint: 'Leave out --paginate.',
        }
      );
    all.push(...page.items);
    if (all.length >= MAX_ITEMS) {
      warning('list_truncated', `Stopped at ${MAX_ITEMS.toLocaleString('en-US')} items.`);
      return all.slice(0, MAX_ITEMS);
    }
    const record = (Array.isArray(body) ? {} : body) as Record<string, unknown>;
    if (typeof record.nextCursor === 'string' && record.nextCursor) {
      q.cursor = record.nextCursor;
      continue;
    }
    return all;
  }
}

function render(body: unknown): string {
  if (typeof body === 'string') return body.endsWith('\n') || body === '' ? body : `${body}\n`;
  if (body === null || body === undefined) return '';
  return `${JSON.stringify(body, null, 2)}\n`;
}

export async function api(ctx: HandlerContext): Promise<void> {
  const method = String(ctx.args.method).toUpperCase() as Method;
  if (!METHODS.includes(method))
    throw new CliError('invalid_value', `"${String(ctx.args.method)}" is not an HTTP method.`, {
      hint: `Use one of ${METHODS.join(', ')}.`,
    });
  const { path, query } = splitPath(String(ctx.args.path), (ctx.flags.query as string[]) ?? []);
  let body: unknown;
  if (typeof ctx.flags.data === 'string') {
    if (method === 'GET')
      throw new CliError('usage', 'A GET request has no body.', {
        hint: 'Pass parameters with --query key=value, or use another method.',
      });
    const text = readValue(ctx.flags.data);
    try {
      body = JSON.parse(text);
    } catch (err) {
      throw new CliError('invalid_value', `--data is not valid JSON: ${(err as Error).message}`, {
        hint: 'Pass JSON, @file.json or - (stdin) to --data.',
      });
    }
  }
  if (ctx.flags.paginate === true && method !== 'GET')
    throw new CliError('usage', '--paginate follows the pages of a GET list.', {
      hint: 'Leave out --paginate, or use GET.',
    });
  const rc = await resolveContext(ctx);
  if (method !== 'GET') {
    const target = withQuery(path, query);
    // The project the CLI adds to a path that names none (the linked folder's, or the key's).
    const ref = namesProject(target) ? undefined : await rc.client.addedProject(target, method);
    // A saved sign-in knows its key's project; the answer for an environment key is already here.
    const keyProject =
      ref && !rc.profile ? await rc.client.keyProject().catch(() => null) : rc.keyProject;
    const known = [rc.project, keyProject].find((project) => project?.id && project.id === ref);
    const added = known?.slug ?? ref;
    const ok = await confirm(ctx, {
      summary: `${method} ${target}${added ? ` in project ${added}` : ''} on ${rc.baseUrl}`,
      method,
      // As it is sent: the summary has its name.
      ...(ref ? { project: ref } : {}),
      path: target,
      server: rc.baseUrl,
      ...(body !== undefined ? { body } : {}),
    });
    if (!ok) return;
    if (added) progress(`Sending with project ${added}, which the path does not name.`);
  }
  const result =
    ctx.flags.paginate === true
      ? await followPages(rc.client, path, query)
      : await call(rc.client, method, path, query, body);
  emitContent(render(result), result ?? null);
}
