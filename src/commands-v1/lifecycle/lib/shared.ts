/**
 * What release, promote, rollback and releases share: the server shapes
 * (lane S contract, LANE_CLI_S.md), one POST step that keeps the HTTP status
 * and Retry-After, server codes mapped onto the CLI catalog, the project's
 * status (S2) read tolerantly, and the commands an answer names in `next`.
 */
import type { HiddenItems, PublicAutomationKind } from '@eigenpal/types';
import {
  CliError,
  carriedGlobals,
  commandLine,
  progress,
  toCliError,
  withNulls,
  type ErrorCode,
  type HandlerContext,
  type Plan,
} from '../../../kernel';
import { ApiError, parseRetryAfterSeconds, type ApiClient } from '../../../lib/client';
import { studioUrl } from '../../../lib/studio-url';

// ---------------------------------------------------------------------------
// Server shapes

/** `ProjectRelease` of `/v1/projects/{id}/releases`. */
export interface ProjectRelease {
  id: string;
  version: string;
  tag: string;
  commit: string;
  buildId: string;
  origin: string;
  notes: string | null;
  createdAt: string;
  createdBy: string | null;
  /** The name (or email) of whoever made it; null for releases from Git or a promotion. */
  createdByName?: string | null;
  withdrawn: { at: string; reason: string | null } | null;
  live: boolean;
  /**
   * `releases get` only: every workflow and agent of the build, `changed` since the release before,
   * then those the release before held and this one removed (`removed`).
   */
  queues?: string[];
  /** How many more items it covers that the caller cannot open, by kind. */
  hidden?: HiddenItems;
  automations?: Array<{
    name: string;
    kind: PublicAutomationKind;
    changed: boolean;
    /** Not in the release before (every automation of the first release). */
    added?: boolean;
    removed?: boolean;
  }>;
  /**
   * `releases get` only: the eval results recorded when its build went live, one experiment per
   * workflow that ran its dataset then. Undefined from a server that does not say.
   */
  evals?: Array<{
    automation: string;
    kind: PublicAutomationKind;
    experimentId: string;
    state: string;
    total: number;
    completed: number;
    passed: number;
    failed: number;
    errored: number;
    avgScore: number | null;
  }>;
}

export interface ReleaseRequestRef {
  number: number;
  url: string;
  state: 'open' | 'merged' | 'closed';
  /** The head the Git host lists for the request; behind the branch head until it processed a push. */
  head?: string;
}

export interface ReleaseCheck {
  name: string;
  status: 'queued' | 'running' | 'passed' | 'failed' | 'neutral';
  summary: string | null;
  /** The commit it checks: the branch head (the request head once merged). */
  commit?: string;
  /** The check's details page, else the request. */
  url?: string;
}

export interface ReleaseBranchRef {
  name: string;
  head: string;
  trackedBranch: string;
  ahead: number | null;
  behind: number | null;
}

/** `CreatedProjectRelease`: planned (dry run), or released (a release operation's `result`). */
export type QueueChange = { name: string; change: 'added' | 'modified' | 'deleted' };

export interface ReleaseAnswer {
  queueChanges?: QueueChange[];
  /** How many more items it covers that the caller cannot open, by kind. */
  hidden?: HiddenItems;
  status: 'planned' | 'released';
  version?: string;
  tag?: string | null;
  commit?: string | null;
  buildId?: string | null;
  /** Dry run without a branch to land: what is live. Servers that send it take it back as `planned`. */
  live?: { buildId: string; commit: string } | null;
  /** Dry run without a branch to land: the tracked branch. */
  trackedBranch?: string;
  queues?: string[];
  automations?: Array<{
    name: string;
    kind: PublicAutomationKind;
    changed?: boolean;
    added?: boolean;
    removed?: boolean;
  }> | null;
  /** The list leaves out workflows or agents this person cannot open. */
  automationsHidden?: boolean;
  release?: ProjectRelease;
  changed?: boolean;
  branch?: ReleaseBranchRef | null;
  steps?: Array<'update' | 'request' | 'merge' | 'approval' | 'build' | 'tag'>;
  request?: ReleaseRequestRef | null;
  /**
   * The request's pull request check (`EigenPal / <slug>`) as it stands: shown, never waited for.
   * Null without a request (EigenPal Git) or right after the branch was updated.
   */
  check?: ReleaseCheck | null;
  /** Branch dry run with the `approval` step: the branch rule that leaves merging to a person. */
  approvalReason?: string | null;
  /** Dry run with `head` or `ref`: your operation that made `version` of that commit, null when none did. */
  operationId?: string | null;
  /** `waiting: update`: the merge commit that brought the tracked branch in; null while prepared. */
  updated?: { commit: string; commits: number | null } | null;
}

export interface EnvironmentStatus {
  name: string;
  label: string;
  current: boolean;
  url: string | null;
  /** Where the project lives there: repository, branch and folder ('' is the root). */
  repository: string | null;
  branch: string;
  folder: string;
  release: string | null;
  running: {
    commit: string | null;
    source: string | null;
    version: string | null;
    state: 'live' | 'merged';
  } | null;
  behind: number | null;
  request: {
    number: number;
    url: string;
    source: string | null;
    version: string | null;
    check: 'building' | 'passed' | 'failed' | 'held' | null;
  } | null;
  problem: string | null;
}

/** The parts of `GET /v1/projects/{id}/status` (S2) these commands read. */
export interface ProjectStatus {
  project: { id: string; slug: string; trackedBranch: string; provider: string } | null;
  current: { commit: string; buildId: string; release: string | null; at: string | null } | null;
  releases: ProjectRelease[];
  environments: EnvironmentStatus[];
  /** Where the environments come from: the project's eigenpal.config.ts, a server route, or null. */
  mapping: 'project' | 'installation' | null;
  /** The project runs only in this environment: what its first promotion sets up, else null. */
  setup: {
    environment: { name: string; label: string };
    current: { name: string; label: string };
  } | null;
  /** Why the project cannot promote here (no route, or its config does not fit), else null. */
  routeProblem: string | null;
  /** The newest build of the tracked branch, and what is wrong with it. */
  live: {
    build: {
      id: string;
      commitSha: string;
      status: string;
      error?: string | null;
      failureCause?: string | null;
      warnings?: string[];
    } | null;
    /** What is live, when that is not the newest build. */
    appliedBuild?: { id: string; commitSha: string; warnings?: string[] } | null;
    problem: string | null;
    /** The newest commit of the branch; its build is an older commit's when nothing of the project changed since. */
    headCommit?: string;
    /** Set when what is live is there by a rollback; absent on an older server. */
    rolledBack?: { fromCommit: string } | null;
  } | null;
}

// ---------------------------------------------------------------------------
// Clock (tests replace it so a 30 minute wait takes no time)

export const clock: {
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
} = {};

/** What happened while a command waited: `waited` in its final document. */
export interface Waited {
  durationMs: number;
  steps: Array<{ atMs: number; message: string }>;
}

/**
 * The steps of a wait. On a terminal each one is a progress line as it
 * happens; piped, nothing is printed (the contract), so the final document
 * carries them as `waited` instead.
 */
export class WaitLog {
  private readonly started: number;
  private readonly steps: Waited['steps'] = [];
  constructor() {
    this.started = (clock.now ?? Date.now)();
  }

  private elapsed(): number {
    return Math.round((clock.now ?? Date.now)() - this.started);
  }

  note(message: string): void {
    progress(message);
    this.steps.push({ atMs: this.elapsed(), message });
  }

  /** Null when the command did not wait. */
  result(): Waited | null {
    return this.steps.length ? { durationMs: this.elapsed(), steps: [...this.steps] } : null;
  }
}

// ---------------------------------------------------------------------------
// Versions

const EXACT = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export const BUMPS = ['patch', 'minor', 'major'] as const;

/** `1.8.0`, `v1.8.0` or a tag `finance/v1.8.0` to `1.8.0`; null when it is no release number. */
export function exactVersion(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = value
    .trim()
    .replace(/^.*\//, '')
    .replace(/^v(?=\d)/, '');
  return EXACT.test(v) ? v : null;
}

export const short = (sha: string | null | undefined): string | null =>
  sha ? sha.slice(0, 7) : null;

// ---------------------------------------------------------------------------
// HTTP

export const projectPath = (project: string, rest = '') =>
  `/v1/projects/${encodeURIComponent(project)}${rest}`;

export interface StepAnswer<T> {
  httpStatus: number;
  body: T;
  /** Seconds the server asked to wait before the next call (202 building). */
  retryAfter: number | null;
}

/** One POST that keeps the HTTP status and Retry-After (202 `building` answers carry both). */
export async function postStep<T>(
  client: ApiClient,
  path: string,
  body: unknown
): Promise<StepAnswer<T>> {
  let res: Response;
  try {
    res = await client.postStream(path, body);
  } catch (err) {
    throw serverError(err);
  }
  const retryAfter = parseRetryAfterSeconds(res.headers.get('retry-after')) ?? null;
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    // Not JSON: keep the text for the error message.
  }
  if (!res.ok) throw serverError(new ApiError(res.status, parsed, retryAfter ?? undefined));
  return { httpStatus: res.status, body: parsed as T, retryAfter };
}

/** `ReleaseOperation` / `PromotionOperation`: what the server works on after a release or promotion POST. */
export interface ProjectOperation<T> {
  id: string;
  kind: 'release' | 'promotion';
  state: 'queued' | 'running' | 'waiting' | 'succeeded' | 'failed';
  steps: Array<{ name: string; at: string; detail?: string | null; url?: string | null }>;
  result: T | null;
  error: {
    code: string;
    message: string;
    hint?: string | null;
    details?: Record<string, unknown>;
  } | null;
}

/** Queued or running: the server is still working on it. */
export const operationOpen = (op: ProjectOperation<unknown>) =>
  op.state === 'queued' || op.state === 'running';

/** The newest step of an operation (`merging`, `building`, `approval`, ...), or its state. */
export const operationStep = (op: ProjectOperation<unknown>) =>
  op.steps[op.steps.length - 1] ?? { name: op.state, at: '', detail: null, url: null };

/**
 * A failed (or `waiting`: a person must act) operation as the refusal the route used to answer, so
 * callers map it like any server error (`code`, `hint`, the details such as `request` in `data`).
 */
export function operationError(op: ProjectOperation<unknown>): CliError {
  const error = op.error ?? {
    code: op.state === 'waiting' ? 'approval_required' : 'server_error',
    message: `The ${op.kind} ${op.state === 'waiting' ? 'waits for a person' : 'failed'}.`,
  };
  return serverError(
    new ApiError(409, {
      ...(error.details ?? {}),
      code: error.code,
      message: error.message,
      ...(error.hint ? { hint: error.hint } : {}),
    })
  );
}

/** Poll an operation (`GET /v1/projects/{id}/operations/{operationId}`). */
export function getOperation<T>(
  client: ApiClient,
  project: string,
  id: string
): Promise<ProjectOperation<T>> {
  return getJson<ProjectOperation<T>>(
    client,
    projectPath(project, `/operations/${encodeURIComponent(id)}`)
  );
}

/** GET through the client, with server refusals mapped onto the catalog. */
export async function getJson<T>(
  client: ApiClient,
  path: string,
  params?: Record<string, string>
): Promise<T> {
  try {
    return (await client.get(path, params)) as T;
  } catch (err) {
    throw serverError(err);
  }
}

/** The code a server refusal carries (S5 `code`, else the first issue's). */
export function serverCode(err: unknown): string | null {
  const cause = err instanceof CliError ? err.cause : err;
  if (!(cause instanceof ApiError)) return null;
  const body = cause.body as { code?: unknown; issues?: Array<{ code?: unknown }> } | null;
  if (body && typeof body === 'object') {
    if (typeof body.code === 'string') return body.code;
    const issue = body.issues?.[0]?.code;
    if (typeof issue === 'string') return issue;
  }
  return null;
}

/** Server codes that have a catalog entry under another name (CLI_SPEC 4.5). */
const SERVER_CODES: Record<string, ErrorCode> = {
  not_first_environment: 'environment_read_only',
  tag_exists: 'already_exists',
  taken: 'already_exists',
  invalid_version: 'invalid_value',
  invalid_environment: 'invalid_value',
  invalid_ref: 'invalid_value',
  invalid_branch: 'invalid_value',
  ambiguous_ref: 'invalid_value',
  release_not_found: 'not_found',
  ref_not_found: 'not_found',
  last_environment: 'not_found',
  promotion_disabled: 'not_found',
  environments_not_set_up: 'environments_not_set_up',
  environments_invalid: 'environments_invalid',
  target_branch_missing: 'target_branch_missing',
  branch_create_refused: 'branch_create_refused',
};

/** Any failure as a CliError, with server codes mapped onto the catalog. */
export function serverError(err: unknown): CliError {
  const mapped = toCliError(err);
  const code = serverCode(err);
  const target = code ? SERVER_CODES[code] : undefined;
  if (!target || target === mapped.code) return mapped;
  const body = (mapped.cause instanceof ApiError ? mapped.cause.body : null) as {
    hint?: unknown;
  } | null;
  return new CliError(target, mapped.message, {
    hint: typeof body?.hint === 'string' && body.hint ? body.hint : undefined,
    next: mapped.next,
    issues: mapped.issues,
    status: mapped.status,
    requestId: mapped.requestId,
    data: mapped.data,
    cause: mapped.cause,
  });
}

/** A CliError with another message, hint or next, everything else kept. */
export function withAdvice(
  err: CliError,
  advice: { message?: string; hint?: string; next?: string[]; data?: Record<string, unknown> }
): CliError {
  return new CliError(err.code, advice.message ?? err.message, {
    hint: advice.hint ?? err.hint,
    next: advice.next ?? err.next,
    issues: err.issues,
    status: err.status,
    requestId: err.requestId,
    data: { ...err.data, ...advice.data },
    cause: err.cause,
  });
}

// ---------------------------------------------------------------------------
// Project status (S2)

/**
 * The project's status (`GET /v1/projects/{id}/status`). A server without the route (404/405) gives an
 * empty status; `null` fields stay null.
 */
export async function projectStatus(
  client: ApiClient,
  project: string,
  options: { environments?: boolean } = {}
): Promise<ProjectStatus> {
  type Body = Partial<Omit<ProjectStatus, 'environments'>> & {
    environments?: Array<Partial<EnvironmentStatus>>;
  };
  let body: Body | null = null;
  try {
    body = (await client.get(
      projectPath(project, '/status'),
      options.environments === false ? { environments: 'false' } : undefined
    )) as Body;
  } catch (err) {
    const status = err instanceof ApiError ? err.status : null;
    if (status !== 404 && status !== 405) throw serverError(err);
  }
  return {
    project: body?.project ?? null,
    current: body?.current ?? null,
    releases: body?.releases ?? [],
    environments: (body?.environments ?? []).map(environmentOf),
    mapping: body?.mapping ?? null,
    setup: body?.setup ?? null,
    routeProblem: body?.routeProblem ?? null,
    live: body?.live
      ? {
          build: body.live.build ?? null,
          appliedBuild: body.live.appliedBuild ?? null,
          problem: body.live.problem ?? null,
          headCommit: body.live.headCommit,
          rolledBack: body.live.rolledBack ?? null,
        }
      : null,
  };
}

function environmentOf(
  raw: Partial<EnvironmentStatus> & Record<string, unknown>
): EnvironmentStatus {
  const request = raw.request
    ? {
        number: raw.request.number,
        url: raw.request.url,
        source: raw.request.source ?? null,
        version: raw.request.version ?? null,
        check: raw.request.check ?? null,
      }
    : null;
  return {
    name: String(raw.name ?? ''),
    label: String(raw.label ?? raw.name ?? ''),
    current: raw.current === true,
    url: raw.url ?? null,
    repository: raw.repository ?? null,
    branch: String(raw.branch ?? ''),
    folder: String(raw.folder ?? ''),
    release: exactVersion(raw.release ?? raw.running?.version ?? null),
    running: raw.running ?? null,
    behind: raw.behind ?? null,
    request,
    problem: raw.problem ?? null,
  };
}

/** The environment named (by name or label, any case), or undefined. */
export function findEnvironment(
  environments: EnvironmentStatus[],
  name: string
): EnvironmentStatus | undefined {
  const wanted = name.toLowerCase();
  return environments.find(
    (e) => e.name.toLowerCase() === wanted || e.label.toLowerCase() === wanted
  );
}

/** Where a release is live: the environments that run it. */
export function liveIn(release: ProjectRelease, environments: EnvironmentStatus[]): string[] {
  if (!environments.length) return release.live ? ['here'] : [];
  return environments
    .filter((e) => e.release === release.version || (e.current && release.live))
    .map((e) => e.name);
}

// ---------------------------------------------------------------------------
// Commands for `next`

export function nextCommand(ctx: Pick<HandlerContext, 'global'>, tokens: string[]): string {
  return commandLine([...tokens, ...carriedGlobals(ctx.global)]);
}

/** The Studio page of the project's releases: its settings, Deployments (`/<project>/settings#releases`). */
export function releasesUrl(baseUrl: string, project: string): string {
  return studioUrl(baseUrl, project, '/settings#releases');
}

/** Usage error for a word that is neither a release nor (one of) the project's environments. */
export function notAVersion(
  value: string,
  environments: EnvironmentStatus[],
  forEnvironment: (name: string) => { hint: string; next: string }
): CliError {
  const env = findEnvironment(environments, value);
  if (env) {
    const { hint, next } = forEnvironment(env.name);
    return new CliError('usage', `${value} is an environment, not a release.`, {
      hint,
      next: [next],
    });
  }
  return new CliError('invalid_value', `A release is a number X.Y.Z, not "${value}".`, {
    hint: 'See the releases with `eigenpal releases list`.',
    next: ['eigenpal releases list'],
  });
}

/** A confirmation plan: the summary line, then the fields, `null` for each absent one. */
export function planOf(
  summary: string,
  fields: Record<string, unknown>,
  nullable: string[] = []
): Plan {
  return { summary, ...withNulls(fields, nullable) };
}
