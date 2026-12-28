import { isNodeReadableStream, type StreamableRequestInit } from '@eigenpal/sdk/upload';
import { isRecord } from '@eigenpal/types';
import { sayingWhenUnanswered } from '../kernel/output';
import { canonicalApiPath, resolveRequestUrl } from './api-paths';
import { isAutomationId } from './automation-id';
import { assertKeyProject, type CliConfig, type KeyProject } from './config';
import { fetchNamingUrl, isConnectionFailure, UnreachableError } from './format-error';
import { noteServerVersion } from './server-version';
import { buildCliTelemetryHeaders } from './telemetry';
import { dim } from './ui';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: unknown,
    /** Seconds from the `Retry-After` header, when the server sent one (429). */
    public readonly retryAfterSeconds?: number
  ) {
    super(apiErrorMessage(status, body));
    this.name = 'ApiError';
  }

  /**
   * The stable error code on the body or its first issue. The module gate can
   * answer before the route runs and uses `error.code` instead.
   */
  get code(): string | undefined {
    if (typeof this.body !== 'object' || this.body === null) return undefined;
    const body = this.body as {
      code?: unknown;
      issues?: Array<{ code?: unknown }>;
      error?: { code?: unknown };
    };
    // `{ error: { code, message } }` alone is what older deployments answer for a switched-off module.
    const code =
      body.code ??
      (Array.isArray(body.issues) ? body.issues[0]?.code : undefined) ??
      (typeof body.error === 'object' && body.error !== null ? body.error.code : undefined);
    return typeof code === 'string' ? code : undefined;
  }
}

/**
 * Message for a non-2xx response: the first issue of the
 * `{ message, issues, requestId }` envelope, then `message`, then
 * `HTTP <status>`. Appends the request id so a user can quote it to support.
 */
function apiErrorMessage(status: number, body: unknown): string {
  if (typeof body !== 'object' || body === null) return `HTTP ${status}`;
  const envelope = body as {
    issues?: unknown;
    message?: unknown;
    requestId?: unknown;
    error?: { message?: unknown } | null;
  };
  const firstIssue = Array.isArray(envelope.issues)
    ? (envelope.issues[0] as { message?: unknown } | undefined)
    : undefined;
  const nested = typeof envelope.error === 'object' ? envelope.error?.message : undefined;
  const base =
    typeof firstIssue?.message === 'string' && firstIssue.message.length > 0
      ? firstIssue.message
      : typeof envelope.message === 'string' && envelope.message.length > 0
        ? envelope.message
        : typeof nested === 'string' && nested.length > 0
          ? nested
          : `HTTP ${status}`;
  return typeof envelope.requestId === 'string' && envelope.requestId.length > 0
    ? `${base} (request id: ${envelope.requestId})`
    : base;
}

/**
 * Thrown when the server replies with `Content-Type: text/html` instead of JSON. What it means depends on
 * the status: a 5xx page comes from the load balancer while the server restarts or is overloaded; a 404
 * page (or its JSON form, code `unknown_address`) means no API route has that path; anything else means the base URL is not the API (the dashboard's
 * Next.js pages, say). One line each, never 100 KB of HTML.
 */
export class HtmlResponseError extends Error {
  constructor(
    public readonly resolvedUrl: string,
    public readonly status = 200
  ) {
    super(htmlResponseMessage(resolvedUrl, status));
    this.name = 'HtmlResponseError';
  }
}

function htmlResponseMessage(url: string, status: number): string {
  if (status >= 500)
    return `The server is not answering: ${url} returned HTTP ${status} (a web page from the load balancer, not the API). It is restarting or overloaded.`;
  if (status === 404)
    return `No API route at ${url} (HTTP 404). /v1/... and /api/v1/... name the same routes.`;
  return `API not reachable at ${url}: got HTML response (likely wrong base URL or API not running)`;
}

/** HTTP statuses of a server that is down for a moment (a restart, a deploy, an overload). */
const UNAVAILABLE_STATUSES = new Set([502, 503, 504]);

/**
 * The server is away for a moment, so asking again later can work: a 502/503/504 (as JSON or as the load
 * balancer's web page) or no connection at all. A wait keeps following through this.
 */
export function isServerUnavailable(err: unknown): boolean {
  // A failure mapped onto the CLI catalog (a CliError) keeps the HTTP failure as its cause: look
  // through it, or a 502 while a release builds ends the wait instead of being ridden out.
  let cursor: unknown = err;
  for (let i = 0; i < 4 && cursor instanceof Error; i++) {
    if (cursor instanceof HtmlResponseError) return cursor.status >= 500;
    if (cursor instanceof ApiError) return UNAVAILABLE_STATUSES.has(cursor.status);
    if (cursor instanceof UnreachableError) return true;
    cursor = cursor.cause;
  }
  return isConnectionFailure(err);
}

/**
 * The seconds a rate limit (HTTP 429) asks to wait, also when the failure was mapped onto a CliError: 0 when
 * the server named no time, null when `err` is no rate limit.
 */
export function rateLimitedFor(err: unknown): number | null {
  let cursor: unknown = err;
  for (let i = 0; i < 4 && cursor instanceof Error; i++) {
    if (cursor instanceof ApiError)
      return cursor.status === 429 ? (cursor.retryAfterSeconds ?? 0) : null;
    // A rate limit from the edge in front of the API comes as a web page.
    if (cursor instanceof HtmlResponseError) return cursor.status === 429 ? 0 : null;
    cursor = cursor.cause;
  }
  return null;
}

/**
 * Throw a structured error when no API route answered: the server sends back
 * HTML instead of the expected JSON envelope, or a 404 with the code
 * `unknown_address` (older servers send their HTML 404 page). Skips reading an
 * HTML body: Next.js 404 pages weigh ~100 KB and dumping them buries the
 * actual problem.
 */
async function assertApiRoute(res: Response, resolvedUrl: string): Promise<void> {
  const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
  if (contentType.startsWith('text/html')) throw new HtmlResponseError(resolvedUrl, res.status);
  if (res.status !== 404 || !contentType.includes('json')) return;
  const body = (await res
    .clone()
    .json()
    .catch(() => null)) as { code?: unknown } | null;
  if (body?.code === 'unknown_address') throw new HtmlResponseError(resolvedUrl, 404);
}

/**
 * 429 retry policy. A rate-limited request was refused before the server did
 * any work, so every replayable request (all but streamed uploads) is sent
 * again: after `Retry-After` when the server names one, else after an
 * exponential backoff. Bounded: a few attempts, and a `Retry-After` longer
 * than `maxDelayMs` fails at once so the caller sees how long to wait.
 */
interface RateLimitRetryOptions {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  sleep: (ms: number) => Promise<void>;
}

const DEFAULT_RATE_LIMIT_RETRY: RateLimitRetryOptions = {
  maxRetries: 3,
  baseDelayMs: 1_000,
  maxDelayMs: 30_000,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** `Retry-After` as seconds (delta-seconds or an HTTP date), or undefined. */
export function parseRetryAfterSeconds(
  header: string | null,
  now = Date.now()
): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  const at = Date.parse(trimmed);
  if (Number.isNaN(at)) return undefined;
  return Math.max(0, Math.ceil((at - now) / 1000));
}

/**
 * Calls that act on one project: the source API, opening a dev session or a
 * preview draft, looking a workflow up by name and every
 * `/v1/automations/<name>` route (a name resolves inside the project). The linked project goes along as `project`;
 * without one the server answers 400 (or resolves a name across projects).
 */
function isProjectScopedPath(bare: string, method = 'GET'): boolean {
  if (bare.startsWith('/v1/source/') || bare === '/api/dev-sessions') return true;
  // An automation named by its bare name (not an id), and any route under it.
  const automation = /^\/v1\/automations\/([^/]+)/.exec(bare)?.[1];
  if (automation && !isAutomationId(decodeURIComponent(automation))) return true;
  // Listing runs or drafts takes no project; uploading a draft does.
  return method === 'POST' && (bare === '/api/workflow-drafts' || bare === '/api/agent-drafts');
}

/** Whether a path's query names a project. */
export function namesProject(path: string): boolean {
  return /[?&]project=/.test(path);
}

/** The path a URL is sent with, as `/v1/...`: dot segments resolved, repeated slashes and prefixes dropped. */
function sentPath(url: string): string {
  const pathname = new URL(url).pathname.replace(/\/{2,}/g, '/');
  return canonicalApiPath(pathname);
}

/**
 * Setting or deleting a variable: without a project it means the organization's variable, so a project is
 * never added here, or the project's variable of the same name would be changed instead.
 */
function isVariablePath(path: string): boolean {
  return /^\/v1\/variables\/./.test(path);
}

/** A run start names its project in the body: the server refuses `?project=` on it. */
function isRunStart(path: string, method: string): boolean {
  return method === 'POST' && path === '/v1/runs';
}

/**
 * Socket errors from a kept-alive connection the server had already closed
 * (its keep-alive timeout ran out while the CLI was busy). The request either
 * never left (`EPIPE`) or met a closed socket before any response.
 */
const DROPPED_CONNECTION_CODES = new Set(['EPIPE', 'ECONNRESET', 'UND_ERR_SOCKET']);

/** The dropped-connection code anywhere in `fetch`'s cause chain, if any. */
function droppedConnectionCode(err: unknown): string | undefined {
  let cursor: unknown = err;
  for (let i = 0; i < 4 && cursor instanceof Error; i++) {
    const code = (cursor as { code?: unknown }).code;
    if (typeof code === 'string' && DROPPED_CONNECTION_CODES.has(code)) return code;
    cursor = (cursor as { cause?: unknown }).cause;
  }
  return undefined;
}

/** Methods a server may receive twice with the same effect. */
const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD', 'PUT', 'DELETE', 'OPTIONS']);

/** `fetch`, sent once more on a fresh connection when the pooled one was dead. */
async function fetchReconnecting(
  url: string,
  init: RequestInit,
  replaySafe: boolean
): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (err) {
    const code = droppedConnectionCode(err);
    if (!code || (code !== 'EPIPE' && !replaySafe)) throw namingUrl(url, err);
    return fetchNamingUrl(url, init);
  }
}

/** A failure to connect, as an error that names the URL it tried; any other error as it is. */
function namingUrl(url: string, err: unknown): unknown {
  return isConnectionFailure(err) && !(err instanceof UnreachableError)
    ? new UnreachableError(url, err)
    : err;
}

/** What to do when the project a folder is linked to does not exist for the key in use. */
export const LINKED_PROJECT_UNSEEN =
  'This folder is linked to a project the sign-in in use cannot see: it may be a key of another organization, or the project was deleted. Sign in with a key of the organization the project is in (`eigenpal auth login`; an EIGENPAL_API_KEY that is set wins over it), or link the folder to another project with `eigenpal link <project> --force`.';

/** Project scope and effective modules come from the same /v1/auth/check response. */
type KeyAccess = { project: KeyProject | null; modules?: readonly string[] };
const keyAccess = new Map<string, Promise<KeyAccess | null>>();

/** Test hook: forget the memoized key projects. */
export function resetEnvKeyProjectCache(): void {
  keyAccess.clear();
}

/** Query parameters; a list is sent as the key repeated. */
export type QueryParams = Record<string, string | readonly string[]>;

export class ApiClient {
  private baseUrl: string;
  private apiKey: string;
  private tenantId?: string;
  private project?: string;
  private linkedProject?: string;
  private keyFromEnv: boolean;
  private cachedKeyProject?: KeyProject;
  private retry: RateLimitRetryOptions;

  constructor(
    config: CliConfig,
    options: { rateLimitRetry?: Partial<RateLimitRetryOptions> } = {}
  ) {
    this.baseUrl = config.baseUrl;
    this.apiKey = config.apiKey;
    this.tenantId = config.tenantId;
    this.project = config.project;
    this.linkedProject = config.linkedProject;
    this.keyFromEnv = !!config.keyFromEnv;
    this.cachedKeyProject = config.keyProject;
    this.retry = { ...DEFAULT_RATE_LIMIT_RETRY, ...options.rateLimitRetry };
  }

  /**
   * `fetch` with the 429 retry policy. Pass `replayable: false` for bodies
   * that can only be read once (Node streams); those return the 429 as is.
   *
   * A request that meets a connection the server already closed is sent once
   * more on a fresh one: always when it never left (`EPIPE`), otherwise only
   * when sending it twice is harmless (an idempotent method, or a caller that
   * says so, like creating a project whose replay answers 409).
   */
  private async send(
    url: string,
    init: RequestInit,
    replayable = true,
    replaySafe = IDEMPOTENT_METHODS.has((init.method ?? 'GET').toUpperCase())
  ): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      const res = await sayingWhenUnanswered(url, init.body, () =>
        replayable ? fetchReconnecting(url, init, replaySafe) : fetchNamingUrl(url, init)
      );
      noteServerVersion(this.baseUrl, res.headers);
      if (res.status !== 429 || !replayable || attempt >= this.retry.maxRetries) return res;
      const retryAfter = parseRetryAfterSeconds(res.headers.get('retry-after'));
      const delayMs =
        retryAfter !== undefined
          ? retryAfter * 1000
          : Math.min(this.retry.baseDelayMs * 2 ** attempt, this.retry.maxDelayMs);
      if (delayMs > this.retry.maxDelayMs) return res;
      await res.body?.cancel().catch(() => undefined);
      dim(
        `Rate limited by the server, retrying in ${Math.ceil(delayMs / 1000)}s (${attempt + 1} of ${this.retry.maxRetries})`
      );
      await this.retry.sleep(delayMs);
    }
  }

  /** One lookup for this command, even if project inference already asked about the key. */
  private access(): Promise<KeyAccess | null> {
    const cacheKey = `${this.baseUrl}\n${this.tenantId ?? ''}\n${this.apiKey}`;
    let pending = keyAccess.get(cacheKey);
    if (!pending) {
      pending = (async () => {
        try {
          const url = resolveRequestUrl(this.baseUrl, '/v1/auth/check');
          const res = await this.send(url, { headers: this.headers() });
          if (!res.ok) return null;
          const { project, modules } = (await res.json()) as {
            project?: { id?: unknown; slug?: unknown } | null;
            modules?: unknown;
          };
          const { id, slug } = project ?? {};
          return {
            project: typeof id === 'string' && typeof slug === 'string' ? { id, slug } : null,
            modules:
              Array.isArray(modules) && modules.every((key) => typeof key === 'string')
                ? modules
                : undefined,
          };
        } catch {
          return null;
        }
      })();
      keyAccess.set(cacheKey, pending);
    }
    return pending;
  }

  /** An empty list means core only. Older or unreachable servers leave availability unknown. */
  async serverModules(): Promise<readonly string[] | undefined> {
    return (await this.access())?.modules;
  }

  /**
   * The project this key is limited to, or null for an organization-wide key:
   * cached at login, else one memoized `/v1/auth/check`. A project key cannot
   * list or create projects, so commands that would ask for its own project.
   */
  async keyProject(): Promise<KeyProject | null> {
    return this.cachedKeyProject ?? (await this.access())?.project ?? null;
  }

  /**
   * The project a request goes out with although its path does not name one: the linked or named project, or
   * the key's own. Decided on the path that is sent (a base URL may end in `/api/v1`, a path may hold `..`).
   */
  async addedProject(path: string, method = 'GET'): Promise<string | undefined> {
    const sent = sentPath(resolveRequestUrl(this.baseUrl, path));
    // Both say their project themselves.
    if (isRunStart(sent, method) || isVariablePath(sent)) return undefined;
    if (isProjectScopedPath(sent, method)) {
      if (this.keyFromEnv) {
        const keyProject = await this.keyProject();
        if (keyProject) {
          if (this.project) assertKeyProject(keyProject, this.project, this.linkedProject);
          else this.project = keyProject.id;
        }
      }
      return this.project;
    }
    // A project key names its project on every other call: the server refuses a
    // write without it and answers reads inside it anyway. An env key's
    // project costs one `/v1/auth/check`, so reads skip that lookup.
    const read = method === 'GET' || method === 'HEAD';
    const keyProject =
      this.cachedKeyProject ?? (this.keyFromEnv && !read ? await this.keyProject() : null);
    return keyProject?.id;
  }

  private async buildUrl(path: string, params?: QueryParams, method = 'GET'): Promise<string> {
    const url = resolveRequestUrl(this.baseUrl, path);
    // A list filter repeats its key (`?tag=a&tag=b`).
    const query = new URLSearchParams(
      Object.entries(params ?? {}).flatMap(([key, value]) =>
        (typeof value === 'string' ? [value] : value).map((one) => [key, one])
      )
    );
    if (!query.has('project') && !namesProject(path)) {
      const project = await this.addedProject(path, method);
      if (project) query.set('project', project);
    }
    const qs = query.toString();
    return qs ? `${url}${url.includes('?') ? '&' : '?'}${qs}` : url;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      ...buildCliTelemetryHeaders(),
      Authorization: `Bearer ${this.apiKey}`,
      // Run-start endpoints record this as the run's trigger provenance so
      // CLI-started runs show up as `cli` (not `api`) in run history.
      'X-Eigenpal-Trigger': 'cli',
      ...(this.tenantId ? { 'x-eigenpal-tenant-id': this.tenantId } : {}),
      ...extra,
    };
  }

  /** Whether a 404 says that the project this folder is linked to (not another one that was named) is not there. */
  private missesLinkedProject(message: string, url: string): boolean {
    const missing = /^Project (?:(\S+) )?not found/.exec(message);
    if (!missing || !this.linkedProject) return false;
    const linked = [this.linkedProject, this.project];
    if (missing[1]) return linked.includes(missing[1]);
    const { pathname, searchParams } = new URL(url);
    const inPath = /\/v1\/projects\/([^/]+)/.exec(pathname)?.[1];
    const asked = inPath ? decodeURIComponent(inPath) : searchParams.get('project');
    return asked !== null && linked.includes(asked);
  }

  private async handleResponse(res: Response, resolvedUrl: string): Promise<unknown> {
    if (res.status === 204) return null;

    // HTML on the wire == wrong port / API down. Detect before we ever try to
    // parse the body — a Next.js 404 page is ~100 KB and the parsed-as-JSON
    // failure that follows hides the real problem.
    await assertApiRoute(res, resolvedUrl);

    const contentType = res.headers.get('content-type') || '';

    if (!res.ok) {
      let body: unknown;
      try {
        body = contentType.includes('json') ? await res.json() : await res.text();
      } catch {
        body = `HTTP ${res.status}`;
      }
      if (
        res.status === 404 &&
        isRecord(body) &&
        this.missesLinkedProject(String(body.message), resolvedUrl)
      )
        body = { ...body, hint: LINKED_PROJECT_UNSEEN };
      throw new ApiError(res.status, body, parseRetryAfterSeconds(res.headers.get('retry-after')));
    }

    if (contentType.includes('json')) {
      return res.json();
    }

    return res;
  }

  async get(path: string, params?: QueryParams): Promise<unknown> {
    return (await this.getWithHeaders(path, params)).body;
  }

  /** A normal GET plus response metadata such as the model catalog's environment. */
  async getWithHeaders(path: string, params?: QueryParams) {
    const url = await this.buildUrl(path, params);
    const res = await this.send(url, { headers: this.headers() });
    return { body: await this.handleResponse(res, url), headers: res.headers };
  }

  /**
   * `replaySafe`: a second delivery of this POST does no harm (it answers a
   * conflict instead of creating twice), so a dropped connection is retried.
   */
  async post(
    path: string,
    body?: unknown,
    options: { replaySafe?: boolean } = {}
  ): Promise<unknown> {
    const url = await this.buildUrl(path, undefined, 'POST');
    const res = await this.send(
      url,
      {
        method: 'POST',
        headers: this.headers({ 'Content-Type': 'application/json' }),
        body: body !== undefined ? JSON.stringify(body) : undefined,
      },
      true,
      options.replaySafe ?? false
    );
    return this.handleResponse(res, url);
  }

  async put(path: string, body?: unknown): Promise<unknown> {
    const url = await this.buildUrl(path, undefined, 'PUT');
    const res = await this.send(url, {
      method: 'PUT',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return this.handleResponse(res, url);
  }

  /** Authenticated PUT of raw bytes (http-chunked file uploads). */
  async putBytes(path: string, body: BodyInit): Promise<unknown> {
    const url = await this.buildUrl(path, undefined, 'PUT');
    const stream = isNodeReadableStream(body);
    const init: StreamableRequestInit = {
      method: 'PUT',
      headers: this.headers({ 'Content-Type': 'application/octet-stream' }),
      body,
      ...(stream ? { duplex: 'half' as const } : {}),
    };
    const res = await this.send(url, init, !stream);
    return this.handleResponse(res, url);
  }

  async patch(path: string, body: unknown): Promise<unknown> {
    const url = await this.buildUrl(path, undefined, 'PATCH');
    const res = await this.send(url, {
      method: 'PATCH',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
    });
    return this.handleResponse(res, url);
  }

  async postFormData(path: string, formData: FormData): Promise<unknown> {
    const url = await this.buildUrl(path, undefined, 'POST');
    const res = await this.send(url, {
      method: 'POST',
      headers: this.headers(),
      body: formData,
    });
    return this.handleResponse(res, url);
  }

  async putFormData(path: string, formData: FormData): Promise<unknown> {
    const url = await this.buildUrl(path, undefined, 'PUT');
    const res = await this.send(url, {
      method: 'PUT',
      headers: this.headers(),
      body: formData,
    });
    return this.handleResponse(res, url);
  }

  async patchFormData(path: string, formData: FormData): Promise<unknown> {
    const url = await this.buildUrl(path, undefined, 'PATCH');
    const res = await this.send(url, {
      method: 'PATCH',
      headers: this.headers(),
      body: formData,
    });
    return this.handleResponse(res, url);
  }

  async delete(path: string): Promise<unknown> {
    const url = await this.buildUrl(path, undefined, 'DELETE');
    const res = await this.send(url, {
      method: 'DELETE',
      headers: this.headers(),
    });
    return this.handleResponse(res, url);
  }

  async getStream(path: string): Promise<Response> {
    const url = await this.buildUrl(path);
    const res = await this.send(url, {
      headers: this.headers(),
    });
    await assertApiRoute(res, url);
    if (!res.ok) {
      // Keep the JSON error envelope (its `code`) when the server sent one.
      const text = await res.text().catch(() => '');
      let body: unknown = `Failed to download: HTTP ${res.status}`;
      try {
        if (text) body = JSON.parse(text);
      } catch {
        // not JSON: keep the plain message
      }
      throw new ApiError(res.status, body, parseRetryAfterSeconds(res.headers.get('retry-after')));
    }
    return res;
  }

  /**
   * POST and return raw Response for streaming (e.g. SSE).
   * Caller must check res.ok and consume res.body.
   */
  async postStream(path: string, body: unknown): Promise<Response> {
    const url = await this.buildUrl(path, undefined, 'POST');
    const res = await this.send(url, {
      method: 'POST',
      headers: this.headers({ 'Content-Type': 'application/json' }),
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    // Throw before the caller reads the body — a 404 HTML page from the wrong
    // base URL would otherwise look like a corrupt SSE stream.
    await assertApiRoute(res, url);
    return res;
  }

  /**
   * POST a multipart form-data body and return the raw Response for streaming
   * (e.g. NDJSON import progress). Caller must check `res.ok` and consume the
   * body. HTML responses are caught up-front so a wrong base URL doesn't dump
   * a 100 KB Next.js 404 page into the import-progress parser.
   */
  async postFormDataStream(path: string, formData: FormData): Promise<Response> {
    const url = await this.buildUrl(path, undefined, 'POST');
    const res = await this.send(url, {
      method: 'POST',
      headers: this.headers(),
      body: formData,
    });
    await assertApiRoute(res, url);
    return res;
  }
}
