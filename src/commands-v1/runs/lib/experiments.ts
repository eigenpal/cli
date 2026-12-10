/** Experiments on the server: resolve by id, follow, list, compare, baseline. */
import { isDevDraftVersion } from '@eigenpal/types';
import { CliError, waitFor, type PipedClock } from '../../../kernel';
import { ApiError, type ApiClient } from '../../../lib/client';
import { outcomeChange } from '../../../lib/experiment-compare';
import {
  experimentSettled,
  experimentState,
  experimentView,
  FINAL_STATES,
  NO_WORKER,
  obj,
  runState,
  runWaitInfo,
  stepRows,
  waitedRunIds,
  type ExperimentContext,
} from './view';

type Obj = Record<string, unknown>;

export interface LoadedExperiment {
  automationId: string;
  automation: Obj | null;
  detail: Obj;
  ctx: ExperimentContext;
}

function notFound(id: string): CliError {
  return new CliError('not_found', `No experiment ${id} here.`, {
    hint: 'See the experiments with `eigenpal experiments list`.',
    next: ['eigenpal experiments list'],
  });
}

export function experimentPath(automationId: string, id?: string): string {
  const base = `/v1/automations/${encodeURIComponent(automationId)}/experiments`;
  return id ? `${base}/${encodeURIComponent(id)}` : base;
}

/** The Studio path segment of an automation's pages. */
export function studioPathOf(automation: Obj | null, workflowId?: string | null): string | null {
  if (!automation) return null;
  if (automation.kind === 'agent' && typeof automation.name === 'string')
    return `agents/${encodeURIComponent(automation.name)}`;
  const id =
    workflowId ??
    (typeof automation.id === 'string' && automation.id.startsWith('wf_') ? automation.id : null);
  if (id) return `workflows/${encodeURIComponent(id)}`;
  return null;
}

/** An id the server minted for a workflow or agent (a draft's `wf_<hash>`): never a name to pass to a command. */
export function isMintedId(value: string): boolean {
  return /^(wf|wfrc|awf)_[A-Za-z0-9]+$/.test(value);
}

/** The automation's name, as commands take it; null when the server knows it only by id. */
export function automationName(automation: Obj | null): string | null {
  const name = automation?.name;
  return typeof name === 'string' && name && !isMintedId(name) ? name : null;
}

export async function getAutomationById(client: ApiClient, id: string): Promise<Obj | null> {
  try {
    return (await client.get(`/v1/automations/${encodeURIComponent(id)}`)) as Obj;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

/** The first run of an experiment, for what it says about its automation (a draft's name). */
async function firstRun(client: ApiClient, detail: Obj): Promise<Obj | null> {
  const runs = Array.isArray(detail.runs) ? (detail.runs as Obj[]) : [];
  const first = runs[0];
  if (!first || typeof first.id !== 'string') return null;
  try {
    return (await client.get(`/v1/runs/${encodeURIComponent(first.id)}`)) as Obj;
  } catch {
    return null;
  }
}

/** An experiment by id, with its automation. */
export async function loadExperiment(
  client: ApiClient,
  id: string,
  base: { baseUrl: string; project: string | null },
  known?: { automationId: string; automation?: Obj | null; studioPath?: string | null }
): Promise<LoadedExperiment> {
  let automationId = known?.automationId;
  // The server's name for the automation: also a draft's that was never live (its id is no name).
  let refName: string | null = null;
  if (!automationId) {
    try {
      const ref = (await client.get(`/v1/experiments/${encodeURIComponent(id)}`)) as Obj;
      automationId = String(ref.automationId ?? '');
      refName = typeof ref.automation === 'string' && ref.automation ? ref.automation : null;
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) throw notFound(id);
      throw err;
    }
    if (!automationId) throw notFound(id);
  }
  let detail: Obj;
  try {
    detail = (await client.get(experimentPath(automationId, id))) as Obj;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) throw notFound(id);
    throw err;
  }
  const automation =
    known?.automation !== undefined
      ? known.automation
      : await getAutomationById(client, automationId);
  let name = automationName(automation) ?? refName;
  let studioPath = known?.studioPath ?? studioPathOf(automation);
  // The experiment's project is its runs' (a draft's experiment is reached by id from anywhere):
  // links never name the project this command happens to run in.
  let project = base.project;
  if (!known) {
    const run = await firstRun(client, detail);
    name ??=
      typeof run?.automation === 'string' && !isMintedId(run.automation) ? run.automation : null;
    // Runs are stored under the automation's id: it is the workflow page's id too.
    studioPath ??= studioPathOf(automation, automationId);
    const slug = run?.project;
    if (typeof slug === 'string' && slug) project = slug;
  }
  return {
    automationId,
    automation,
    detail,
    ctx: { ...base, project, automation: name, studioPath },
  };
}

/**
 * What the examples of an experiment that has not ended are doing, from their runs (at most 10 read): how many
 * are queued for a worker or a sandbox, starting, or running their steps. Null when it ended or none is pending.
 */
export async function pendingRunsLine(client: ApiClient, detail: Obj): Promise<string | null> {
  if (FINAL_STATES.has(experimentState(detail))) return null;
  const runs = (Array.isArray(detail.runs) ? (detail.runs as Obj[]) : [])
    .filter((run) => run.outcome === 'pending' && typeof run.id === 'string')
    .slice(0, 10);
  if (runs.length === 0) return null;
  const counts = {
    noWorker: 0,
    worker: 0,
    sandbox: 0,
    starting: 0,
    running: 0,
    person: 0,
    child: 0,
    other: 0,
  };
  for (const run of runs) {
    const record = (await client
      .get(`/v1/runs/${encodeURIComponent(String(run.id))}`, { expand: 'steps' })
      .catch(() => null)) as Obj | null;
    if (!record) continue;
    const state = runState(record);
    if (state === 'queued' && obj(record.timing)?.waitingForWorker === true) counts.noWorker++;
    else if (state === 'queued') counts.worker++;
    else if (state === 'waiting') {
      // An evaluation simulates reviews: a waiting example usually waits for a run it started (an agent).
      const info = runWaitInfo(record);
      if (info.reviewTaskId || info.waits?.some((wait) => wait.kind === 'review')) counts.person++;
      else if (waitedRunIds(info).length) counts.child++;
      else counts.other++;
    } else if (state !== 'running') continue;
    else if (obj(record.timing)?.waitingForSandbox === true) counts.sandbox++;
    else if (stepRows(record).length === 0) counts.starting++;
    else counts.running++;
  }
  const parts = [
    counts.noWorker ? `${counts.noWorker} queued: ${NO_WORKER}` : null,
    counts.worker ? `${counts.worker} queued for a worker` : null,
    counts.sandbox
      ? `${counts.sandbox} queued for a code sandbox to run their steps in (every one is busy)`
      : null,
    counts.starting ? `${counts.starting} starting` : null,
    counts.running
      ? `${counts.running} running ${counts.running === 1 ? 'its' : 'their'} steps`
      : null,
    counts.person ? `${counts.person} waiting for a person` : null,
    counts.child
      ? `${counts.child} waiting for a run ${counts.child === 1 ? 'it' : 'they'} started`
      : null,
    counts.other ? `${counts.other} waiting for a step` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : null;
}

/** The view's summary with what its pending examples are doing, for an experiment that has not ended. */
export async function withPendingRuns(client: ApiClient, detail: Obj, view: Obj): Promise<Obj> {
  const line = await pendingRunsLine(client, detail);
  if (line && typeof view.summary === 'string') view.summary = `${view.summary}; ${line}`;
  return view;
}

/** Follow an experiment until every example has a verdict, at most `timeoutMs`. */
export async function followExperiment(
  client: ApiClient,
  loaded: LoadedExperiment,
  options: {
    timeoutMs: number;
    intervalMs?: number;
    sleep?: (ms: number) => Promise<void>;
    /** The piped wait cadence of the command (eval), so its earlier phases count. */
    pipedClock?: PipedClock;
    /** Every state of the experiment read while waiting. */
    onPoll?: (detail: Obj, elapsedMs: number) => void;
  }
): Promise<{ detail: Obj; timedOut: boolean }> {
  const id = String(loaded.detail.id);
  const { value, timedOut } = await waitFor<Obj>({
    poll: async () => (await client.get(experimentPath(loaded.automationId, id))) as Obj,
    done: experimentSettled,
    timeoutMs: options.timeoutMs,
    intervalMs: options.intervalMs ?? 2000,
    sleep: options.sleep,
    pipedClock: options.pipedClock,
    onPoll: options.onPoll,
    describe: (detail, ms) => {
      const view = experimentView(detail, loaded.ctx);
      return `${id} ${String(view.summary ?? view.status)} · ${Math.round(ms / 1000)}s`;
    },
  });
  return { detail: value, timedOut };
}

/**
 * The experiment to compare with: an id, or `live` (the newest finished
 * experiment of the automation on a version that is not a draft).
 */
export async function findBaseline(
  client: ApiClient,
  automationId: string,
  current: string,
  /** An experiment id, or null for the newest succeeded experiment of a released version. */
  baseline: string | null
): Promise<string | null> {
  if (baseline !== null) return baseline;
  const body = (await client.get(experimentPath(automationId), { limit: '30' })) as {
    data?: Obj[];
  };
  const match = (body.data ?? []).find(
    (e) =>
      e.id !== current &&
      // A draft's list holds its automation's live experiments too: the baseline is a live one.
      (e.source == null || e.source === 'live') &&
      experimentState(e) === 'succeeded' &&
      typeof e.version === 'string' &&
      !isDevDraftVersion(e.version)
  );
  return match ? String(match.id) : null;
}

/**
 * Which examples got worse or better against a baseline experiment view, by the rule of
 * `eigenpal experiments compare`: an example is worse when its outcome dropped (passed, ungraded,
 * failed, errored) or an evaluator's score fell, better when neither happened and its outcome rose
 * or a score went up. (Only pass flips were counted here, so a score that fell under a still-passing
 * pass rule showed nothing worse while `compare` listed it.)
 */
export function baselineSummary(now: Obj, before: Obj): Obj {
  const byName = (view: Obj) =>
    new Map(((view.examples as Obj[]) ?? []).map((e) => [String(e.name), e]));
  const a = byName(before);
  const b = byName(now);
  const worse: string[] = [];
  const better: string[] = [];
  for (const [name, after] of b) {
    const then = a.get(name);
    if (!then) continue;
    const change = exampleChange(then, after);
    if (change === 'worse') worse.push(name);
    if (change === 'better') better.push(name);
  }
  return {
    id: before.id,
    passed: before.passed,
    failed: before.failed,
    total: before.total,
    worse: worse.sort(),
    better: better.sort(),
    url: before.url,
  };
}

/** Whether one example got worse or better between two experiment views (see `baselineSummary`). */
export function exampleChange(before: Obj, after: Obj): 'worse' | 'better' | null {
  const scores = (example: Obj) =>
    new Map(
      ((example.evaluators as Obj[]) ?? []).flatMap((ev) =>
        typeof ev.name === 'string' && typeof ev.score === 'number' ? [[ev.name, ev.score]] : []
      ) as Array<[string, number]>
    );
  const then = scores(before);
  let fell = false;
  let rose = false;
  for (const [name, score] of scores(after)) {
    const old = then.get(name);
    if (old === undefined) continue;
    if (score < old) fell = true;
    if (score > old) rose = true;
  }
  const outcome = outcomeChange(String(before.outcome), String(after.outcome));
  if (outcome === 'worse' || fell) return 'worse';
  if (outcome === 'better' || rose) return 'better';
  return null;
}
