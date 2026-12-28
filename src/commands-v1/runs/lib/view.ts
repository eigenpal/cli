/**
 * The 1.0 run and experiment records (CLI_SPEC 4.4) built from the server's
 * run objects.
 */
import {
  apiEvaluatorType,
  caseIdOfExample,
  isDevDraftVersion,
  runStateOf,
  stepErrorText,
  stepWaitOf,
  suspectExpectedValues,
  SUSPICION_ADVICE,
  suspicionParts,
  type RunState,
  type StepWait,
} from '@eigenpal/types';
import { triedTimes } from '../../../lib/run-events';
import { automationUrl, studioUrl } from '../../../lib/studio-url';

export type { RunState };

export const FINAL_STATES: ReadonlySet<string> = new Set(['succeeded', 'failed', 'cancelled']);
/**
 * The status of an eval or experiment that compared nothing (no evaluator, no examples): it ran to its
 * end and exits 0, like Studio, but never says `succeeded`.
 */
export const NOT_CHECKED = 'not_checked';
/** An experiment record's status that will not change any more. */
export const experimentFinal = (status: unknown): boolean =>
  status === NOT_CHECKED || FINAL_STATES.has(String(status));

type Obj = Record<string, unknown>;

export function obj(value: unknown): Obj | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : null;
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** A timestamp as ISO 8601 UTC (some routes send Postgres text). */
export function isoOrNull(value: unknown): string | null {
  const text = str(value);
  if (!text) return null;
  const time = Date.parse(
    text.replace(/^(\d{4}-\d{2}-\d{2}) /, '$1T').replace(/([+-]\d{2})$/, '$1:00')
  );
  return Number.isNaN(time) ? text : new Date(time).toISOString();
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Where a run stands, in the six words. */
export function runState(run: Obj): RunState {
  return runStateOf(str(run.state) ?? str(run.status));
}

/** A step's status in the run words; `skipped` stays itself. */
/** A step's `state` (the run's words, plus `skipped`). */
function stepState(state: unknown): string {
  return str(state) ?? 'queued';
}

/** The task a waiting run asks a person to do. */
export function reviewTaskId(run: Obj): string | null {
  return str(run.reviewTaskId);
}

export interface RunContext {
  baseUrl: string;
  /** The state of each run a waiting run waits for, when read (`runs get`). */
  childStates?: Record<string, string>;
  /** Project slug (or id) for Studio links, when known. */
  project: string | null;
  /** How it was started, when this CLI started it. */
  source?: 'draft' | 'preview' | 'live' | 'release';
  /** The automation name as the user knows it (a draft's folder name). */
  automation?: string;
  /**
   * A draft run: how long this CLI took to upload and build the local source before starting it, the build's
   * wait for a build slot included (`buildQueuedMs`). Not part of `queuedMs`, which is the run's own wait (the
   * same in `run` and `runs get`, F12).
   */
  buildMs?: number | null;
  /** A draft run: of `buildMs`, how long its build waited for a build slot (a worker and a code sandbox). */
  buildQueuedMs?: number | null;
  /** `runs rerun`: the run whose input this one reran. */
  rerunOf?: string | null;
}

/** The keys of a run record, the same in `run`, `runs get` and `runs rerun` (`runView`). */
export const RUN_RESULT: readonly string[] = [
  'id',
  'automation',
  'kind',
  'project',
  'source',
  'version (null when what ran has no release number: see commit)',
  'commit (the project commit that ran)',
  'trigger (what started it: api, cli, eval, workflow, ...)',
  'parentRunId (the run whose step started this one; null for a top-level run)',
  'status',
  'waitingFor',
  'startedAt',
  'endedAt',
  'queuedMs',
  'buildMs',
  'buildQueuedMs',
  'reviewWaitMs (how long people held the run at a review)',
  'durationMs',
  'stepsMs',
  'input (null when the server does not send it; a file in it is {"$file": "input/<path>"}, stored with the run: eigenpal runs download <run> input/<path> saves it)',
  'output',
  'error{code,statusCode (the status a fail step ended the run with, what $error.code is compared with),reason (the business reason code the fail step gave; null when it gave none),details (the data it gave beside it; may hold document data),message,step,model,provider,upstream}',
  'steps[] (in workflow order: a block before its steps, loop items by index; childRunId names the run an invoke step started; attempts, when over 1, says how often the step was tried)',
  'files[]',
  'review{id,status,step,reviewer,decidedAt,reason,url} (the waiting review, else the last one decided; null if none)',
  'tags[]',
  'rerunOf (runs rerun: the run it reran; else null)',
  'url',
];

export function runUrl(ctx: Pick<RunContext, 'baseUrl' | 'project'>, id: string): string {
  return studioUrl(ctx.baseUrl, ctx.project, `/runs?selected=${encodeURIComponent(id)}`);
}

/**
 * The run's error. A run that failed in a step names that step and its error
 * even when the server's run error is the generic "Run failed while running."
 * without a step: the first failed step is the cause.
 */
/**
 * A model provider's error, read out of an error message that carries its raw JSON body
 * (`Step extract failed: 400 {"type":"error","error":{"type":"invalid_request_error",...}}`):
 * `{ provider, status, type, message }`, or null when the message holds no such body.
 * `provider` comes from the step's model call (`failedStepModel`), null until then.
 */
export function upstreamError(message: string | null): Obj | null {
  if (!message) return null;
  const start = message.indexOf('{');
  const end = message.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let body: Obj | null = null;
  try {
    body = obj(JSON.parse(message.slice(start, end + 1))) ?? null;
  } catch {
    return null;
  }
  if (!body) return null;
  const inner = obj(body.error) ?? null;
  const text = str(inner?.message) ?? str(body.message);
  if (!text) return null;
  const before = /(\d{3})\D*$/.exec(message.slice(0, start))?.[1];
  const status =
    num(body.status) ??
    num(inner?.status) ??
    num(body.statusCode) ??
    (before ? Number(before) : null);
  const type =
    str(inner?.type) ??
    (str(body.type) !== 'error' ? str(body.type) : null) ??
    str(inner?.code) ??
    str(body.code);
  return { provider: null, status, type, message: text };
}

function runError(value: unknown, steps: Obj[] = []): Obj | null {
  if (value === null || value === undefined) return null;
  const error =
    typeof value === 'string' ? { message: value } : (obj(value) as Obj | null | undefined);
  if (!error) return null;
  // The deepest failed step says what went wrong; the blocks around it failed because of it.
  const depth = (step: Obj) => pathParts(str(step.name) ?? '').length;
  const failed = steps
    .filter((step) => stepState(step.state) === 'failed')
    .reduce<Obj | undefined>(
      (deepest, step) => (!deepest || depth(step) > depth(deepest) ? step : deepest),
      undefined
    );
  const failedName = failed ? str(failed.name) : null;
  const named = str(error.step);
  const step = named ?? failedName;
  const stepError = failed && (named === null || named === failedName) ? str(failed.error) : null;
  const message = str(error.message) ?? str(error.userMessage);
  const shown = stepError
    ? `Step ${step} failed: ${stepError}`
    : (message ?? (step ? `Step ${step} failed.` : 'The run failed.'));
  return {
    code: str(error.code),
    // The status code a fail step ended the run with (`fail(422, ...)`), what an example's
    // `$error.code` is compared with; null for other failures.
    statusCode: num(error.statusCode),
    // The business reason and data the fail step gave; null when it gave none.
    reason: str(error.reason),
    details: obj(error.details) ?? null,
    // Filled by `failedStepModel` from the failed step's LLM calls; null when unknown or not an AI step.
    model: null,
    provider: null,
    message: shown,
    // The provider's own error, normalized, when the message carries its raw JSON body.
    upstream: upstreamError(shown),
    step,
  };
}

/** The output files of a run: `output/offer/offer.docx` is `offer/offer.docx`. */
export function runFiles(value: unknown): Array<{ path: string; bytes: number | null }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const file = obj(item);
    const path = str(file?.path) ?? str(file?.name);
    if (!path) return [];
    return [{ path: path.replace(/^output\//, ''), bytes: num(file?.size) ?? num(file?.bytes) }];
  });
}

export interface StepView {
  name: string;
  status: string;
  durationMs: number | null;
  error: string | null;
  [key: string]: unknown;
}

/** A run's steps in the order the workflow reads: a block before its steps, loop items by index. */
export function stepRows(run: Obj): Obj[] {
  const steps = run.steps;
  const rows = Array.isArray(steps) ? (steps.filter((s) => obj(s)) as Obj[]) : [];
  const children = childRunIds(run);
  const withChild = children.size
    ? rows.map((row) => {
        const child = children.get(str(row.name) ?? '');
        return child ? { ...row, childRunId: child } : row;
      })
    : rows;
  return sortStepsByPath(withChild);
}

/** The run each step of this run started (an invoked workflow or agent), by step name. */
function childRunIds(run: Obj): Map<string, string> {
  const ids = new Map<string, string>();
  if (!Array.isArray(run.childRuns)) return ids;
  for (const entry of run.childRuns) {
    const child = obj(entry);
    const step = str(child?.parentStepName);
    const id = str(child?.runId);
    // Only this run's own children: a grandchild's step name belongs to its parent run.
    const chain = Array.isArray(child?.invokeChain) ? child.invokeChain.length : 1;
    if (step && id && chain <= 1 && !ids.has(step)) ids.set(step, id);
  }
  return ids;
}

/** `readings[10].receipt/classify` as comparable parts: names, and item indexes as numbers. */
function pathParts(name: string): Array<string | number> {
  return name
    .split(/[/.]|(?=\[)/)
    .filter(Boolean)
    .map((part) => {
      const index = /^\[(\d+)\]$/.exec(part);
      return index ? Number(index[1]) : part;
    });
}

/**
 * Steps in path order: a block (`readings`) before the steps inside it, the items of a loop by index (`[2]`
 * before `[10]`), and otherwise in the order the server lists them. The server lists them in the order the
 * workflow is written (an older one in the order they started), so its order wins over each row's `order`,
 * which is only when the step started.
 */
export function sortStepsByPath(rows: Obj[]): Obj[] {
  const order = (_row: Obj, at: number) => at;
  const keyed = rows.map((row, at) => ({ row, at, parts: pathParts(str(row.name) ?? '') }));
  // The first time each prefix shows up decides where its group sits among its siblings.
  const firstSeen = new Map<string, number>();
  for (const { row, at, parts } of keyed)
    for (let depth = 1; depth <= parts.length; depth++) {
      const prefix = JSON.stringify(parts.slice(0, depth));
      const seen = firstSeen.get(prefix);
      const value = order(row, at);
      if (seen === undefined || value < seen) firstSeen.set(prefix, value);
    }
  const rank = (parts: Array<string | number>, depth: number) =>
    firstSeen.get(JSON.stringify(parts.slice(0, depth))) ?? 0;
  return keyed
    .sort((a, b) => {
      const depth = Math.min(a.parts.length, b.parts.length);
      for (let i = 0; i < depth; i++) {
        const x = a.parts[i]!;
        const y = b.parts[i]!;
        if (x === y) continue;
        if (typeof x === 'number' && typeof y === 'number') return x - y;
        return rank(a.parts, i + 1) - rank(b.parts, i + 1) || (String(x) < String(y) ? -1 : 1);
      }
      return a.parts.length - b.parts.length || order(a.row, a.at) - order(b.row, b.at);
    })
    .map(({ row }) => row);
}

export function stepView(step: Obj, full = false, runId?: string): StepView {
  const view: StepView = {
    name: str(step.name) ?? '',
    status: stepState(step.state),
    durationMs: num(step.durationMs) ?? elapsedMs(step.startedAt, step.completedAt),
    // A waiting step's reason is not an error (older servers send it as one).
    error: stepErrorText(step.error),
  };
  // The API counts the retries before the last attempt; only a step tried again says how often.
  const attempts = (num(step.attempt) ?? 0) + 1;
  if (attempts > 1) view.attempts = attempts;
  // The run an invoke step started (`eigenpal runs get <it>`).
  if (str(step.childRunId)) view.childRunId = str(step.childRunId);
  if (full) {
    view.input = step.input ?? null;
    view.output = step.output ?? null;
    view.startedAt = str(step.startedAt);
    view.endedAt = str(step.completedAt);
    view.models = stepModels(step);
    view.note = missingNote(view, runId);
    // An evaluation never waits for a person: the worker completes review steps and marks them.
    if (obj(view.input)?._humanReviewEvaluation) {
      view.simulatedReview = true;
      view.note =
        "Simulated review: an evaluation completed this review step without a person, with the edits in the example's meta.json when it has any.";
    }
  }
  return view;
}

/** Milliseconds between two timestamps (a failed step's row has no duration of its own). */
function elapsedMs(start: unknown, end: unknown): number | null {
  const from = Date.parse(String(start ?? ''));
  const to = Date.parse(String(end ?? ''));
  return Number.isNaN(from) || Number.isNaN(to) || to < from ? null : to - from;
}

/**
 * Step types that only group other steps: their time is their steps' time. An invoke is not one: when it ran a
 * workflow inline its steps are listed under it (`read/parse`) and it is left out as their container, and when
 * it ran an agent or a child run, that run's time is the step's own.
 */
const BLOCK_STEP_TYPES = new Set(['forEach', 'branch', 'parallel']);
/** Step types that wait for a person: that wait is `reviewWaitMs`, not step time. */
const REVIEW_STEP_TYPES = new Set(['review', 'control.human_review']);

/**
 * The time the steps themselves took, as wall-clock time: steps that ran side by side count once, and a
 * block, its steps and a wait for a person count once or not at all. Null when no step reported its time.
 */
export function stepsTotal(rows: Obj[]): number | null {
  const names = rows.map((row) => str(row.name) ?? '');
  const isContainer = (name: string) =>
    name.length > 0 &&
    names.some(
      (other) =>
        other !== name &&
        (other.startsWith(`${name}/`) ||
          other.startsWith(`${name}[`) ||
          other.startsWith(`${name}.`))
    );
  const intervals: Array<[number, number]> = [];
  let untimed = 0;
  let any = false;
  for (const row of rows) {
    const type = str(row.type) ?? '';
    const name = str(row.name) ?? '';
    if (BLOCK_STEP_TYPES.has(type) || REVIEW_STEP_TYPES.has(type) || isContainer(name)) continue;
    const from = Date.parse(String(row.startedAt ?? ''));
    const to = Date.parse(String(row.completedAt ?? ''));
    if (!Number.isNaN(from) && !Number.isNaN(to) && to >= from) {
      intervals.push([from, to]);
      any = true;
    } else if (typeof row.durationMs === 'number') {
      untimed += row.durationMs;
      any = true;
    }
  }
  if (!any) return null;
  intervals.sort((a, b) => a[0] - b[0]);
  let total = 0;
  let end = -Infinity;
  for (const [from, to] of intervals) {
    if (from >= end) {
      total += to - from;
      end = to;
    } else if (to > end) {
      total += to - end;
      end = to;
    }
  }
  return total + untimed;
}

/** Why a step shows no input or output, or null when it shows both. */
function missingNote(view: StepView, runId?: string): string | null {
  if (view.input !== null && view.output !== null) return null;
  const logs = runId ? ` \`eigenpal runs logs ${runId}\` shows what it printed.` : '';
  if (view.status === 'failed')
    return view.input === null
      ? `A failed step has no output, and the server kept no input for it (a code step records what it read only when it succeeds). Its error is above.${logs}`
      : `A failed step has no output. Its error is above.${logs}`;
  if (view.status === 'queued' || view.status === 'running' || view.status === 'waiting')
    return 'Not recorded yet: the step has not finished.';
  return view.input === null ? 'The server kept no input for this step.' : null;
}

/**
 * The models a step called (`models` of the step route), else the model its
 * settings name; [] when it named none (not an AI step, or the default model
 * on a server that does not report its calls).
 */
export function stepModels(step: Obj): Array<{ model: string; provider: string | null }> {
  if (Array.isArray(step.models))
    return step.models.flatMap((item) => {
      const m = obj(item);
      const model = str(m?.model);
      return model ? [{ model, provider: str(m?.provider) }] : [];
    });
  const config = obj(step.input);
  const model = str(config?.model) ?? str(obj(config?.with)?.model);
  return model ? [{ model, provider: model.includes('/') ? model.split('/')[0]! : null }] : [];
}

/** Which version ran: a draft, or a release number. */
function versionOf(run: Obj): {
  source: 'draft' | 'preview' | 'live';
  version: string | null;
} {
  const version = str(run.version);
  // The server says what ran (a draft's eval runs and the agents a draft invoked included).
  const said = str(run.source);
  if (said === 'draft' || said === 'preview') return { source: said, version: null };
  if (said === 'live') return { source: 'live', version };
  const requested = str(run.requested);
  if (requested && isDevDraftVersion(requested)) return { source: 'draft', version: null };
  if (run.tags && Array.isArray(run.tags) && run.tags.includes('dev') && !version)
    return { source: 'draft', version: null };
  return { source: 'live', version };
}

/** What a run that has not ended waits on, as the server reports it. */
export interface RunWaitInfo {
  waitingForSandbox?: boolean;
  /** Queued while no worker is running (EigenPal is being updated, or its worker is down). */
  waitingForWorker?: boolean;
  /** Known only with the run's steps (`expand=steps`). */
  stepsStarted?: boolean;
  /** The review task a person must answer, when one holds the run. */
  reviewTaskId?: string | null;
  /** What its waiting steps wait for; undefined without the run's steps. */
  waits?: StepWait[];
  /** The state of each run it waits for, when read (`runs get`). */
  childStates?: Record<string, string>;
}

/** What a waiting step waits for: the server's `waitingOn`, or the reason older servers sent as its error. */
export function stepWait(step: Obj): StepWait | null {
  const on = obj(step.waitingOn);
  if (on && typeof on.kind === 'string') return on as unknown as StepWait;
  return stepState(step.state) === 'waiting' ? stepWaitOf(step.error) : null;
}

/** What a run waits on, from its record (its steps when it has them). */
export function runWaitInfo(run: Obj): RunWaitInfo {
  const hasSteps = Array.isArray(run.steps);
  const waits =
    agentReviewWait(run) ??
    (hasSteps
      ? stepRows(run).flatMap((step) => {
          const wait = stepWait(step);
          return wait ? [wait] : [];
        })
      : undefined);
  return {
    waitingForSandbox: obj(run.timing)?.waitingForSandbox === true,
    waitingForWorker: obj(run.timing)?.waitingForWorker === true,
    stepsStarted: hasSteps ? stepRows(run).length > 0 : undefined,
    // The server names the run's newest review only; an older one that the key can open is on its step.
    reviewTaskId:
      reviewTaskId(run) ??
      waits?.flatMap((wait) => (wait.kind === 'review' ? (wait.reviewTaskId ?? []) : []))[0] ??
      null,
    waits,
  };
}

/** An agent's run has no steps to name its review: the run itself says since when it waits for one. */
function agentReviewWait(run: Obj): StepWait[] | undefined {
  return run.kind === 'agent' && runState(run) === 'waiting' && obj(run.timing)?.reviewWaitSince
    ? [{ kind: 'review', reviewTaskId: reviewTaskId(run) }]
    : undefined;
}

/** The runs a run waits for (its invoke steps' children). */
export function waitedRunIds(info: RunWaitInfo): string[] {
  const ids = (info.waits ?? []).flatMap((wait) => (wait.kind === 'run' ? [wait.runId] : []));
  return [...new Set(ids)];
}

/** Why a queued run (or example) is not starting while no worker is running. */
export const NO_WORKER =
  'no worker is running right now (EigenPal is probably being updated); it starts when one is back';

/**
 * What a run that has not ended is doing, in words: queued for a worker, queued for a code sandbox (every
 * sandbox busy: the run stays `running` on the server but none of its steps runs), starting (a worker has it,
 * no step started yet), running its steps, or waiting: for a person, for a run it started (an agent or a
 * workflow), or for a timer. Null once it ended.
 */
export function waitingFor(state: string, run: RunWaitInfo = {}): string | null {
  if (state === 'queued' && run.waitingForWorker) return `queued: ${NO_WORKER}`;
  if (state === 'queued') return 'queued: waiting for a worker';
  if (state === 'running' && run.waitingForSandbox)
    return 'queued: waiting for a code sandbox to run its steps in (every one is busy)';
  if (state === 'running' && run.stepsStarted === false)
    return 'starting: a worker is preparing the run, no step has started';
  if (state === 'running') return 'running its steps';
  if (state !== 'waiting') return null;
  const waits = run.waits ?? [];
  const reasons: string[] = [];
  const task = run.reviewTaskId;
  // The server names no task of a review that the key cannot open: those of a queue, which only a person
  // who is signed in to Studio can decide.
  const closed = waits.some((wait) => wait.kind === 'review' && !wait.reviewTaskId);
  if (task)
    reasons.push(
      `a person: review ${task} holds it${closed ? ', and so does a review that this key cannot open' : ''}`
    );
  else if (closed)
    reasons.push(
      'a person: a review that this key cannot open holds it (a reviewer decides it in Studio)'
    );
  const ids = waitedRunIds(run);
  const ended = (id: string) => FINAL_STATES.has(run.childStates?.[id] ?? '');
  const children = ids
    .filter((id) => !ended(id))
    .map((id) => {
      const childState = run.childStates?.[id];
      return childState ? `${id} (${childState})` : id;
    });
  if (children.length) reasons.push(`another run it started: ${children.join(', ')}`);
  // The run it waited for has ended: the run goes back to the queue in a moment and carries on. Saying it
  // waits for a finished run hid the review it was about to reach.
  if (!reasons.length && ids.length && ids.every(ended))
    return `resuming: ${ids.map((id) => `${id} (${run.childStates?.[id]})`).join(', ')} ended, the run carries on`;
  const timer = waits.find((wait) => wait.kind === 'timer');
  if (timer?.kind === 'timer')
    reasons.push(timer.until ? `a timer: until ${timer.until}` : 'a timer');
  if (waits.some((wait) => wait.kind === 'retry')) reasons.push('a retry of a step that failed');
  if (waits.some((wait) => wait.kind === 'sandbox')) reasons.push('a free sandbox');
  if (reasons.length) return reasons.join('; ');
  // Without its steps the record cannot say which wait holds it.
  return run.waits === undefined
    ? 'a step: a review, a run it started or a timer (`eigenpal runs get` shows which)'
    : 'a step that has not finished';
}

/**
 * The run's own wait: for a worker, plus for a sandbox; null before a worker took it. Only what the run
 * record says, so `run` and `runs get` give the same number (F12); a draft build's wait is `buildQueuedMs`.
 */
function queuedOf(timing: Obj | null | undefined, run: Obj): number | null {
  // A server that says it (`timing.queuedMs`): its number, the one Studio shows.
  if (timing && 'queuedMs' in timing) return num(timing.queuedMs);
  const worker = elapsedMs(timing?.createdAt, timing?.startedAt ?? run.startedAt);
  const sandbox = num(timing?.sandboxWaitMs) ?? 0;
  if (worker === null) return sandbox ? sandbox : null;
  return worker + sandbox;
}

/** The time the run ran: the server's duration without its waits for a sandbox and for a person. */
function runningOf(timing: Obj | null | undefined, run: Obj): number | null {
  // A server that sends `queuedMs` sends `durationMs` with its waits already left out.
  if (timing && 'queuedMs' in timing) return num(timing.durationMs);
  const duration = num(timing?.durationMs) ?? num(run.durationMs);
  if (duration === null) return null;
  return Math.max(
    0,
    duration - (num(timing?.sandboxWaitMs) ?? 0) - (num(timing?.reviewWaitMs) ?? 0)
  );
}

/** How long people held the run at a review; null when the server does not say. */
function reviewWaitOf(timing: Obj | null | undefined): number | null {
  const ms = num(timing?.reviewWaitMs);
  return ms === null ? null : Math.max(0, ms);
}

/**
 * The run's review: the one a person must answer while it waits, else the latest one a person
 * decided (who, what, when), so the approval stays on the run after it ends. Null when no person
 * reviewed it.
 */
export function runReview(
  run: Obj,
  waitingTask: string | null,
  reviewUrl: (id: string) => string
): Obj | null {
  const trail = (Array.isArray(run.humanReviews) ? run.humanReviews : [])
    .map((entry) => obj(entry))
    .filter((entry): entry is Obj => Boolean(entry && str(entry.taskId)))
    .sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')));
  const entry = waitingTask
    ? trail.find((e) => e.taskId === waitingTask)
    : trail.filter((e) => e.status !== 'pending').at(-1);
  const id = waitingTask ?? (entry ? String(entry.taskId) : null);
  if (!id) return null;
  return {
    id,
    status: str(entry?.status) ?? (waitingTask ? 'pending' : null),
    step: str(entry?.step),
    reviewer: str(entry?.reviewer),
    decidedAt: str(entry?.decidedAt),
    reason: str(entry?.reason),
    url: reviewUrl(id),
  };
}

/** A server run object as the 1.0 run record. */
export function runView(run: Obj, ctx: RunContext, options: { steps?: StepView[] } = {}): Obj {
  const id = String(run.id ?? '');
  const timing = obj(run.timing);
  const state = runState(run);
  const ran = versionOf(run);
  const projectSlug = str(run.project) ?? ctx.project;
  const waits = runWaitInfo(run);
  const task = state === 'waiting' ? (waits.reviewTaskId ?? null) : null;
  const linkCtx = { baseUrl: ctx.baseUrl, project: projectSlug };
  const steps = options.steps ?? stepRows(run).map((step) => stepView(step));
  return {
    id,
    automation: ctx.automation ?? str(run.automation),
    kind: str(run.kind),
    project: projectSlug,
    // The server's word wins for a draft or a preview (`run x@branch` pins a version, yet runs a preview).
    // `run x@<commit>` pins a version too, but it is a release only when what ran has a release number.
    source:
      ran.source !== 'live' || (ctx.source === 'release' && !ran.version)
        ? ran.source
        : (ctx.source ?? ran.source),
    version: ctx.source === 'draft' || ran.source !== 'live' ? null : ran.version,
    // What ran when it has no release number (a build of the live branch, a preview): its commit.
    commit: str(run.commit),
    // What started it (an eval's runs say `eval`, whichever source they ran), and the run whose step did.
    trigger: str(obj(run.trigger)?.type),
    parentRunId: str(run.parentRunId),
    status: state,
    waitingFor: waitingFor(state, { ...waits, childStates: ctx.childStates }),
    startedAt: str(timing?.startedAt) ?? str(run.startedAt) ?? str(timing?.createdAt),
    endedAt: str(timing?.completedAt) ?? str(run.completedAt),
    // Where the time went: building the draft (of it, waiting for a build slot), queued (the run's wait for a
    // worker and a code sandbox), waiting for a person at a review, running (steps are part of it).
    // buildMs, queuedMs, reviewWaitMs and durationMs add up.
    queuedMs: queuedOf(timing, run),
    buildMs: ctx.buildMs ?? null,
    buildQueuedMs: ctx.buildQueuedMs ?? null,
    reviewWaitMs: reviewWaitOf(timing),
    durationMs: runningOf(timing, run),
    stepsMs: stepsTotal(stepRows(run)),
    // The input it was started with, when the server sent it (`expand=input`: runs get); else null.
    input: obj(run.input)?.args ?? null,
    output: run.output ?? null,
    // There is an output, and the server cannot read it at the moment.
    ...(run.outputUnavailable === true ? { outputUnavailable: true } : {}),
    error: FINAL_STATES.has(state) ? runError(run.error, stepRows(run)) : null,
    steps,
    files: runFiles(run.artifacts),
    review: runReview(run, task, (id) =>
      studioUrl(ctx.baseUrl, projectSlug, `/reviews/${encodeURIComponent(id)}`)
    ),
    tags: Array.isArray(run.tags) ? run.tags : [],
    rerunOf: ctx.rerunOf ?? null,
    url: runUrl(linkCtx, id),
  };
}

/** The compact list item of `runs list`. */
export function runListItem(run: Obj, ctx: RunContext): Obj {
  const view = runView(run, ctx, { steps: [] });
  return {
    id: view.id,
    automation: view.automation,
    // Outside a clone the list spans every project you can open: each row names its project.
    project: view.project ?? null,
    kind: view.kind,
    source: view.source,
    trigger: view.trigger,
    parentRunId: view.parentRunId,
    status: view.status,
    // The list is newest first by when each run was created; a run that waited for a build or a
    // worker starts later, so `createdAt` is the order and `startedAt` may not be.
    createdAt: str(obj(run.timing)?.createdAt) ?? str(run.createdAt) ?? view.startedAt,
    startedAt: view.startedAt,
    durationMs: view.durationMs,
    error: view.error
      ? {
          code: (view.error as Obj).code ?? null,
          reason: (view.error as Obj).reason ?? null,
          step: (view.error as Obj).step ?? null,
          message: shortMessage((view.error as Obj).message),
        }
      : null,
    review: view.review ? (view.review as Obj).id : null,
    url: view.url,
  };
}

/** An error message for a list row: its first line, at most {@link SHORT} characters. */
export function shortMessage(value: unknown): string | null {
  const line = str(value)
    ?.split('\n')
    .find((l) => l.trim())
    ?.trim()
    .replace(/\s+/g, ' ');
  if (!line) return null;
  return line.length > SHORT ? `${line.slice(0, SHORT - 3)}...` : line;
}
const SHORT = 160;

/** The commands that follow a run record that is not final, or that failed. */
export function runNext(view: Obj): string[] {
  const id = String(view.id);
  switch (view.status) {
    case 'waiting':
      return view.review
        ? [`eigenpal reviews get ${(view.review as Obj).id}`, `eigenpal runs get ${id} --wait`]
        : [`eigenpal runs get ${id} --wait`];
    case 'queued':
    case 'running':
      return [`eigenpal runs get ${id} --wait`];
    case 'failed':
      return [`eigenpal runs get ${id} --full`, `eigenpal runs logs ${id}`];
    case 'succeeded':
      // A draft that ran: the next step of the loop grades the change on the dataset (F12).
      return view.source === 'draft' && view.automation
        ? [`eigenpal eval ${String(view.automation)}`]
        : [];
    default:
      return [];
  }
}

/** A run record for a person: status line, output, failed step. */
export function renderRun(view: Obj): string {
  const lines: string[] = [];
  const id = String(view.id);
  const head = `${view.automation ?? 'run'} ${id}  ${String(view.status)}`;
  lines.push(head);
  if (view.waitingFor) lines.push(`  now: ${String(view.waitingFor)}`);
  if (view.rerunOf) lines.push(`  rerun of: ${String(view.rerunOf)}`);
  if (view.parentRunId) lines.push(`  started by run: ${String(view.parentRunId)}`);
  if (view.input !== null && view.input !== undefined) {
    const input = JSON.stringify(view.input) ?? 'null';
    lines.push(`  input: ${input.length > 200 ? `${input.slice(0, 197)}...` : input}`);
  }
  const error = obj(view.error);
  if (error) lines.push(`  error: ${String(error.message)}`);
  if (error?.reason) lines.push(`  reason: ${String(error.reason)}`);
  if (error?.details) lines.push(`  details: ${JSON.stringify(error.details)}`);
  if (error?.model)
    lines.push(
      `  model: ${String(error.model)}${error.provider ? ` (${String(error.provider)})` : ''}`
    );
  const took = timeLine(view);
  if (took) lines.push(`  ${took}`);
  const ran = [
    view.source && view.source !== 'live' ? String(view.source) : null,
    view.version ? `v${String(view.version)}` : null,
    view.commit ? `commit ${String(view.commit).slice(0, 7)}` : null,
  ].filter(Boolean);
  if (ran.length) lines.push(`  ran: ${ran.join(', ')}`);
  const steps = Array.isArray(view.steps) ? (view.steps as StepView[]) : [];
  for (const step of steps) {
    const mark =
      step.status === 'succeeded'
        ? '✓'
        : step.status === 'failed'
          ? '✗'
          : step.status === 'skipped'
            ? '-'
            : '·';
    lines.push(
      `  ${mark} ${step.name}${step.durationMs !== null ? `  ${step.durationMs}ms` : ''}${triedTimes(step.attempts, '  ')}${step.childRunId ? `  run ${String(step.childRunId)}` : ''}${step.error ? `\n      ${step.error}` : ''}`
    );
    if ('output' in step) lines.push(indentJson(step.output, '      '));
  }
  if (view.output !== null && view.output !== undefined)
    lines.push('output:', indentJson(view.output, '  '));
  else if (view.outputUnavailable) lines.push('output: cannot be read at the moment');
  const files = Array.isArray(view.files) ? (view.files as Array<{ path: string }>) : [];
  if (files.length) lines.push(`files: ${files.map((f) => f.path).join(', ')}`);
  const review = obj(view.review);
  if (review && (review.status === 'pending' || !review.status))
    lines.push(`waiting for a person: review ${String(review.id)}`, `  ${String(review.url)}`);
  else if (review)
    lines.push(
      `reviewed: ${String(review.status)}${review.reviewer ? ` by ${String(review.reviewer)}` : ''}${review.decidedAt ? ` at ${String(review.decidedAt)}` : ''}${review.reason ? ` (${String(review.reason)})` : ''}, review ${String(review.id)}`,
      `  ${String(review.url)}`
    );
  lines.push(String(view.url));
  const next = Array.isArray(view.next) ? (view.next as string[]) : [];
  if (next.length) lines.push(`Next: ${next.join('   ')}`);
  return `${lines.join('\n')}\n`;
}

/** The steps `runs get --step` named, for a person: each one's status, times, models, input, output and error. */
export function renderRunSteps(view: Obj): string {
  const lines = [`${view.automation ?? 'run'} ${String(view.id)}  ${String(view.status)}`];
  const steps = Array.isArray(view.steps) ? (view.steps as StepView[]) : [];
  for (const step of steps) {
    lines.push(
      '',
      `step ${step.name}  ${step.status}${step.durationMs !== null ? `  ${step.durationMs}ms` : ''}${triedTimes(step.attempts, '  ')}`
    );
    if (step.startedAt || step.endedAt)
      lines.push(`  ran: ${String(step.startedAt ?? '?')} to ${String(step.endedAt ?? '?')}`);
    const models = Array.isArray(step.models) ? (step.models as Obj[]) : [];
    if (models.length)
      lines.push(
        `  model: ${models.map((m) => `${String(m.model)}${m.provider ? ` (${String(m.provider)})` : ''}`).join(', ')}`
      );
    if (step.childRunId) lines.push(`  run: ${String(step.childRunId)}`);
    if (step.error) lines.push(`  error: ${step.error}`);
    lines.push('  input:', indentJson(step.input, '    '));
    lines.push('  output:', indentJson(step.output, '    '));
    if (step.note) lines.push(`  ${String(step.note)}`);
  }
  lines.push('', String(view.url));
  return `${lines.join('\n')}\n`;
}

function indentJson(value: unknown, prefix: string): string {
  const text = JSON.stringify(value ?? null, null, 2) ?? 'null';
  const all = text.split('\n');
  const shown = all.slice(0, 40).map((line) => `${prefix}${line}`);
  if (all.length > 40) shown.push(`${prefix}... ${all.length - 40} more lines (--json)`);
  return shown.join('\n');
}

// ---------------------------------------------------------------------------
// experiments
// ---------------------------------------------------------------------------

/** Experiment state: S4 `state`, else from the old status and counts. */
export function experimentState(experiment: Obj): RunState {
  const state = str(experiment.state);
  if (state) return runStateOf(state);
  const status = str(experiment.status);
  if (status === 'completed') return 'succeeded';
  if (status === 'queued') return 'queued';
  return 'running';
}

export interface ExperimentContext {
  baseUrl: string;
  project: string | null;
  automation: string | null;
  /** `workflow`, `agent`, `parser` or `extractor`: where an evaluator goes. Not known: advised as a workflow. */
  kind?: string | null;
  /** Studio has a page for the automation: false for a workflow that only ever ran as a draft. */
  hasPage?: boolean;
  /**
   * The id its page is opened by, for an agent that ran as a draft or a preview: a branch can turn a live
   * workflow into the agent, and the name then opens the workflow.
   */
  pageId?: string | null;
  /** The file an evaluator goes in (`workflow.ts`, `extractor.ts`, ...), relative to here, in a clone. */
  evaluatorFile?: string | null;
}

export function experimentUrl(ctx: ExperimentContext, id: string): string {
  const page =
    ctx.hasPage && ctx.automation
      ? automationUrl(
          ctx.baseUrl,
          ctx.project,
          ctx.pageId ?? ctx.automation,
          `/evals/experiments/${encodeURIComponent(id)}`
        )
      : null;
  return page ?? studioUrl(ctx.baseUrl, ctx.project, `/runs?experiment=${encodeURIComponent(id)}`);
}

/** Counts of an experiment: passed, failed (failed and errored examples), total. */
export function experimentCounts(experiment: Obj): {
  passed: number;
  failed: number;
  total: number;
} {
  const total =
    num(experiment.runCount) ?? (Array.isArray(experiment.runs) ? experiment.runs.length : 0);
  const passed = num(experiment.passedCount) ?? 0;
  // A run that errored is a failed example too (the server counts it apart: it had nothing to grade).
  const failed = (num(experiment.failedCount) ?? 0) + (num(experiment.erroredCount) ?? 0);
  return { passed, failed, total };
}

export function experimentListItem(experiment: Obj, ctx: ExperimentContext): Obj {
  const id = String(experiment.id ?? '');
  return {
    id,
    automation: ctx.automation,
    status: experimentState(experiment),
    ...experimentCounts(experiment),
    // Stopped before they finished (a release merged the pull request mid-eval): not scored, not failed.
    cancelled: num(experiment.cancelledCount) ?? 0,
    // The average score, errored examples counted as 0 (as Studio shows it).
    score: num(experiment.avgScore),
    version: versionLabel(str(experiment.version)),
    // live, draft or preview: the server lists an automation's drafts and previews with it.
    source: str(experiment.source),
    startedAt: isoOrNull(experiment.createdAt),
    url: experimentUrl(ctx, id),
  };
}

function versionLabel(version: string | null): string | null {
  return version && isDevDraftVersion(version) ? 'draft' : version;
}

/** An example's name as people know it: its folder, without the digest a draft's copy carries in front. */
export function exampleName(name: string | null): string | null {
  return name && (caseIdOfExample(name) ?? name);
}

interface EvaluatorResult {
  evaluatorName?: unknown;
  evaluatorType?: unknown;
  score?: unknown;
  passed?: unknown;
  label?: unknown;
  error?: unknown;
  details?: unknown;
}

/**
 * Why the review routing check (`human-review-routing`) failed, one sentence per finding: a field routed
 * otherwise than the example's review fixture expects, a review step or field that never showed up, a wrong
 * value that went through without a person. Empty for any other evaluator (dogfood, 4 Dec: only score 0 was
 * shown, and the cause was in the raw result).
 */
export function reviewRoutingReasons(details: unknown): string[] {
  const d = obj(details);
  if (!d || !Array.isArray(d.failures)) return [];
  const list = (key: string) => (Array.isArray(d[key]) ? (d[key] as unknown[]) : []);
  const reasons: string[] = [];
  for (const item of list('failures')) {
    const f = obj(item) ?? {};
    const where = `${String(f.stepPath ?? '?')} ${String(f.path ?? '?')}`;
    const assertion = str(f.assertion) ?? 'route';
    if (f.expected === undefined) {
      reasons.push(`${where}: its ${assertion} is not what the review fixture expects`);
      continue;
    }
    const unnamed =
      assertion === 'route' && f.actual === 'skip' && f.actualReason === 'unmatched'
        ? ": the review step does not name this field, so the person sees it with the record but confirms nothing on it. Name it in the step's selection (include or fields)"
        : assertion === 'route' && str(f.actualReason)
          ? ` (${String(f.actualReason)})`
          : '';
    reasons.push(
      `${where}: expected ${assertion} ${String(f.expected)}, got ${String(f.actual)}${unnamed}`
    );
  }
  for (const step of list('missingSteps'))
    reasons.push(`review step ${String(step)} did not run in this example`);
  for (const item of list('missingFields')) {
    const f = obj(item) ?? {};
    reasons.push(
      `${String(f.stepPath ?? '?')} ${String(f.path ?? '?')}: the review had no such field`
    );
  }
  for (const step of list('duplicateSteps'))
    reasons.push(`review step ${String(step)} ran more than once, so it cannot be checked`);
  const unsafe = num(d.unsafeAutoApprovalCount) ?? 0;
  if (unsafe > 0)
    reasons.push(
      `${unsafe} wrong value${unsafe === 1 ? '' : 's'} went through without a person confirming ${unsafe === 1 ? 'it' : 'them'}`
    );
  return reasons;
}

/** The review routing check EigenPal adds; a custom evaluator's own `failures` detail means something else. */
function isReviewRouting(r: EvaluatorResult): boolean {
  return r.evaluatorName === 'human-review-routing';
}

/** The fields a review routing check names in its findings. */
function reviewRoutingFields(details: unknown): string[] {
  const d = obj(details);
  const items = [
    ...(Array.isArray(d?.failures) ? d.failures : []),
    ...(Array.isArray(d?.missingFields) ? d.missingFields : []),
  ];
  return items.flatMap((item) => (str(obj(item)?.path) ? [str(obj(item)?.path)!] : []));
}

/** Paths of mismatched fields an evaluator reported. */
function mismatchedFields(details: unknown): string[] {
  const mismatches = obj(details)?.mismatches;
  if (Array.isArray(mismatches) && mismatches.length && obj(details)?.mode !== 'failure-expected')
    return mismatches.flatMap((item) => {
      const path = obj(item)?.path;
      return typeof path === 'string' && path ? [path] : [];
    });
  // Older SDK evaluator rows stored the paths only.
  const paths = obj(details)?.mismatchedPaths;
  return Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string' && !!p) : [];
}

/** Longest expected or actual value shown per field (JSON); the run and the dataset hold the rest. */
const MAX_DIFF_VALUE_CHARS = 200;

/** A value as a record shows it: a long one cut, a missing one null. */
function cutValue(value: unknown): unknown {
  if (value === undefined) return null;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text && text.length > MAX_DIFF_VALUE_CHARS
    ? `${text.slice(0, MAX_DIFF_VALUE_CHARS)}…`
    : value;
}

/** The fields an exact comparison found different, with the expected and the actual value. */
function fieldDifferences(details: unknown): Obj[] {
  const d = obj(details);
  if (!d || d.mode === 'failure-expected' || !Array.isArray(d.mismatches)) return [];
  return d.mismatches.flatMap((item) => {
    const m = obj(item);
    const path = str(m?.path);
    if (!m || !path) return [];
    return [{ path, expected: cutValue(m.expected), actual: cutValue(m.actual) }];
  });
}

/**
 * Fields whose differences follow one pattern in most examples of a finished experiment (always 1,000 times
 * the expected value), so the expected values are worth a look first. `says` is the sentence for people.
 */
function suspicionsOf(experiment: Obj): Obj[] {
  if (!experimentSettled(experiment)) return [];
  const runs = Array.isArray(experiment.runs) ? (experiment.runs as Obj[]) : [];
  const results = obj(experiment.resultsByRun) ?? {};
  const examples = runs.map((run) => {
    const runId = String(run.id ?? '');
    const list = Array.isArray(results[runId]) ? (results[runId] as EvaluatorResult[]) : [];
    return {
      example: exampleName(str(run.example)) ?? runId,
      runId,
      results: list.map((r) => ({ evaluator: str(r.evaluatorName) ?? '', details: r.details })),
    };
  });
  return suspectExpectedValues(examples).map((suspicion) => {
    const { pattern, samples, fieldOfOthers: _named, ...s } = suspicion;
    const { before, name, after } = suspicionParts(suspicion);
    return {
      ...s,
      says: `${before}\`${name}\`${after} ${SUSPICION_ADVICE}`,
      pattern,
      samples: samples.map((sample) => ({
        ...sample,
        expected: cutValue(sample.expected),
        actual: cutValue(sample.actual),
      })),
    };
  });
}

/** Arrays an exact comparison let have extra output items (`items: 'at_least'`, the default). */
function allowedExtrasOf(details: unknown): Array<{ path: string; extra: number }> {
  const items = obj(details)?.allowedExtraItems;
  return Array.isArray(items)
    ? items.flatMap((item) => {
        const path = str(obj(item)?.path);
        const extra = num(obj(item)?.extra);
        return path && typeof extra === 'number' ? [{ path, extra }] : [];
      })
    : [];
}

/** The files a judge was given and could not read, with why. */
function unreadableOf(details: Obj): Array<{ file: string; reason: string | null }> {
  return (Array.isArray(details.unreadable) ? details.unreadable : []).flatMap((item) => {
    const file = str(obj(item)?.file);
    return file ? [{ file, reason: str(obj(item)?.reason) }] : [];
  });
}

/** An SDK evaluator has no pass of its own (`passed` null): it falls short only below a full score. */
function fellShort(r: EvaluatorResult): boolean {
  return (
    r.passed === false ||
    !!r.error ||
    (r.passed == null && typeof num(r.score) === 'number' && num(r.score)! < 1)
  );
}

/** One example of an experiment, by outcome, failed fields and evaluators, in name order. */
export function experimentExamples(
  experiment: Obj,
  ctx: Pick<RunContext, 'baseUrl' | 'project'>
): Obj[] {
  const runs = Array.isArray(experiment.runs) ? (experiment.runs as Obj[]) : [];
  const results = obj(experiment.resultsByRun) ?? {};
  const examples = runs.map((run) => {
    const id = String(run.id ?? '');
    // By name: the server's order varies from run to run.
    const evaluators = (
      (Array.isArray(results[id]) ? [...results[id]] : []) as EvaluatorResult[]
    ).sort((x, y) => String(x.evaluatorName ?? '').localeCompare(String(y.evaluatorName ?? '')));
    // The pass rule accepted what an evaluator without a pass of its own scored in an example that passed.
    const failedEvaluators = evaluators.filter(
      (r) => fellShort(r) && !(run.evalPassed === true && r.passed == null && !r.error)
    );
    const runStatus = str(run.state) ? runStateOf(String(run.state)) : runStateOf(str(run.status));
    const reported =
      str(run.outcome) ??
      (run.evalPassed === true ? 'passed' : run.evalPassed === false ? 'failed' : 'pending');
    // Stopped before it finished (a release merged the pull request mid-eval): nothing to score, so
    // not an error. Older servers answer `errored` for it.
    const outcome = runStatus === 'cancelled' && reported !== 'passed' ? 'cancelled' : reported;
    return {
      name: exampleName(str(run.example)),
      outcome,
      runId: id,
      runStatus,
      score: num(run.evalScore),
      // Why an errored example failed, or a cancelled one never started, so a reader need not open each run.
      error: outcome === 'errored' || outcome === 'cancelled' ? (str(run.error) ?? null) : null,
      // The evaluation answered a review step of this run itself: no person approved it.
      ...(run.simulatedReview === true ? { simulatedReview: true } : {}),
      // The evaluators that fell short (a judge, a callback, a comparison) and the fields that differed.
      failedBy: failedEvaluators.flatMap((r) =>
        str(r.evaluatorName) ? [str(r.evaluatorName)!] : []
      ),
      fields: [
        ...new Set(
          failedEvaluators.flatMap((r) => [
            ...mismatchedFields(r.details),
            ...(isReviewRouting(r) ? reviewRoutingFields(r.details) : []),
          ])
        ),
      ],
      evaluators: evaluators.map((r) => {
        const differences = fieldDifferences(r.details);
        return {
          name: str(r.evaluatorName),
          // null: the evaluator only scores; the pass rule decides the example (never read as a failure).
          passed: typeof r.passed === 'boolean' ? r.passed : null,
          score: num(r.score),
          error: str(r.error),
          // What the evaluator concluded in a word (`review-misrouted`), when it says.
          ...(str(r.label) ? { label: str(r.label) } : {}),
          // A model judge gave the score: asked again, it can differ by a few points.
          // A workflow's experiment names it as stored, `llm-judge`.
          ...(apiEvaluatorType(str(r.evaluatorType) ?? '') === 'llm_judge' ? { judge: true } : {}),
          // A model judge's reason for its score.
          ...(str(obj(r.details)?.rationale) ? { rationale: str(obj(r.details)?.rationale) } : {}),
          // What a judge did not see, one sentence each: its score can miss that.
          ...(warningsOf(r.details).length ? { warnings: warningsOf(r.details) } : {}),
          // The review routing check: what was routed wrong, one sentence each.
          ...(isReviewRouting(r) && reviewRoutingReasons(r.details).length && fellShort(r)
            ? { reasons: reviewRoutingReasons(r.details) }
            : {}),
          // An exact comparison: each field that differed, with the expected and the actual value.
          ...(differences.length ? { differences } : {}),
          // An exact comparison: arrays whose extra output items passed, because arrays default to
          // `items: 'at_least'` (`items: 'exactly'` fails them).
          ...(allowedExtrasOf(r.details).length
            ? { allowedExtraItems: allowedExtrasOf(r.details) }
            : {}),
          // An example that expects the run to fail: how the failure differed from expected.json's `$error`.
          ...(obj(r.details)?.mode === 'failure-expected'
            ? { failure: expectedFailureOf(obj(r.details)!) }
            : {}),
          // Not scored: the example expects the run to fail, so its failure match alone decides it.
          ...(obj(r.details)?.skippedReason === 'failure-expected' ? { skipped: true } : {}),
          // Not scored: a judge given a file it cannot read (a scan, an image) is not asked.
          ...(obj(r.details)?.skippedReason === 'unreadable-input'
            ? { skipped: true, couldNotRead: unreadableOf(obj(r.details)!) }
            : {}),
        };
      }),
      runUrl: runUrl(ctx, id),
    };
  });
  // By name, as the dataset lists them: the server returns runs in the order they finished.
  return examples.sort((x, y) =>
    String(x.name ?? '').localeCompare(String(y.name ?? ''), undefined, { numeric: true })
  );
}

function warningsOf(details: unknown): string[] {
  const warnings = obj(details)?.warnings;
  return Array.isArray(warnings) ? warnings.flatMap((w) => str(w) ?? []) : [];
}

/** Each evaluator's mean score over the examples it scored, by name (all examples of the experiment). */
export function evaluatorAverages(examples: Obj[]): Array<{ name: string; score: number }> {
  const sums = new Map<string, { sum: number; n: number }>();
  for (const example of examples)
    for (const ev of (example.evaluators as Obj[]) ?? []) {
      if (typeof ev.name !== 'string' || typeof ev.score !== 'number') continue;
      const cur = sums.get(ev.name) ?? { sum: 0, n: 0 };
      cur.sum += ev.score;
      cur.n += 1;
      sums.set(ev.name, cur);
    }
  return [...sums]
    .sort(([x], [y]) => x.localeCompare(y))
    .map(([name, { sum, n }]) => ({ name, score: sum / n }));
}

/**
 * Why an example that expects its run to fail did not match, from its comparison: the run succeeded,
 * crashed without a typed failure, or failed with another code, message or step (expected and actual).
 */
function expectedFailureOf(details: Obj): Obj {
  const mismatches = Array.isArray(details.mismatches)
    ? (details.mismatches as Obj[]).map((m) => ({
        field: str(m.field),
        expected: m.expected ?? null,
        actual: m.actual ?? null,
      }))
    : [];
  return {
    actualStatus: str(details.actualStatus),
    succeeded: details.expectedFailureButSucceeded === true,
    untyped: details.actualWasUntypedError === true,
    mismatches,
  };
}

/** One line for a failure that did not match `$error`, or null when it matched. */
export function expectedFailureLine(failure: Obj | null | undefined): string | null {
  if (!failure) return null;
  if (failure.succeeded === true) return 'expected the run to fail, but it succeeded';
  if (failure.untyped === true)
    return 'the run crashed instead of ending at a fail step, so there is no code, reason, message or step to compare';
  const mismatches = (failure.mismatches as Obj[]) ?? [];
  if (!mismatches.length) return null;
  const label = (field: unknown) =>
    field === 'messageContains' ? 'message containing' : String(field);
  return mismatches
    .map(
      (m) =>
        `expected ${label(m.field)} ${JSON.stringify(m.expected)}, the run failed with ${m.field === 'messageContains' ? 'message' : String(m.field)} ${JSON.stringify(m.actual)}`
    )
    .join('; ');
}

/** The 1.0 experiment record. */
/** An example that ran and was not graded: no evaluator. Studio counts it neither passed nor failed. */
export function isUngraded(example: Obj): boolean {
  return example.outcome === 'ungraded';
}

/** An example that failed (failed, errored or timed out), not one still pending, ungraded or cancelled. */
export function isFailedExample(example: Obj): boolean {
  return (
    example.outcome !== 'passed' &&
    example.outcome !== 'pending' &&
    example.outcome !== 'cancelled' &&
    !isUngraded(example)
  );
}

/** The two calls that make an automation gradable: one evaluator and its pass rule. */
const evaluatorSnippet = (name: string, select: string) =>
  `.defineEvaluator('${name}', exactDiff({ select: (output) => ${select} })).defineEvalPass(weightedScore({ weights: { ${name}: 1 }, threshold: 1 }))`;

/** One evaluator over the whole output. */
const EVALUATOR_SNIPPET = evaluatorSnippet('fields', 'output');

/**
 * Where an evaluator goes, by kind, and one that compiles there. Only a workflow has `.output(...)`; the other
 * kinds chain evaluators on the call that creates them.
 */
const EVALUATOR_PLACE: Record<
  string,
  { after: string; file: string; snippet?: string; needs?: string }
> = {
  workflow: { after: '.output(...)', file: 'workflow.ts' },
  agent: {
    after: 'createAgent({ ... })',
    file: 'agent.ts',
    // Without one the type of the output is not known, and the evaluator does not compile.
    needs: 'the agent needs an outputSchema',
  },
  parser: {
    after: 'createParser({ ... })',
    file: 'parser.ts',
    // The whole output of a parser (pages, words, boxes) is not something to write down in expected.json.
    snippet: evaluatorSnippet('text', '({ text: output.text })'),
  },
  extractor: { after: 'createExtractor({ ... })', file: 'extractor.ts' },
};

const evaluatorPlace = (kind: string | null | undefined) =>
  EVALUATOR_PLACE[kind ?? 'workflow'] ?? EVALUATOR_PLACE.workflow!;

/** How to add an evaluator to an automation of this kind: the two calls (both are needed) and where they go. */
export function addEvaluator(kind: string | null | undefined): string {
  const { after, snippet = EVALUATOR_SNIPPET, needs } = evaluatorPlace(kind);
  return `after ${after} add ${snippet} (exactDiff and weightedScore from '@eigenpal/automations'${needs ? `; ${needs}` : ''}; eigenpal docs read reference/evaluators)`;
}

/** One line for an experiment with ungraded examples: why, and how to grade them. */
/**
 * Examples that went through a review step: an evaluation never waits for a person, it completes the
 * review itself (with the edits in the example's meta.json, if any). Said once, so a held case that
 * `succeeded` is not read as approved by someone.
 */
export function simulatedReviewNote(examples: Obj[]): string | null {
  const n = examples.filter((e) => e.simulatedReview === true).length;
  if (n === 0) return null;
  return `Simulated review: ${n} example${n === 1 ? '' : 's'} reached a review step, which the evaluation completed without a person, with the edits in the example's meta.json when it has any.`;
}

/**
 * The judges that did not score some examples (a file they were given has no text, or an image their model
 * cannot see), by evaluator, with how many examples and the first file it could not read. A criterion that
 * was never measured must not hide behind a pass.
 */
export function notScoredOf(
  examples: Obj[]
): Array<{ evaluator: string; examples: number; file: string | null; reason: string | null }> {
  const by = new Map<string, { examples: number; file: string | null; reason: string | null }>();
  for (const example of examples)
    for (const ev of (example.evaluators as Obj[]) ?? []) {
      if (typeof ev.name !== 'string' || !Array.isArray(ev.couldNotRead)) continue;
      const first = obj((ev.couldNotRead as unknown[])[0]);
      const cur = by.get(ev.name) ?? {
        examples: 0,
        file: str(first?.file),
        reason: str(first?.reason),
      };
      cur.examples += 1;
      by.set(ev.name, cur);
    }
  return [...by]
    .sort(([x], [y]) => x.localeCompare(y))
    .map(([evaluator, item]) => ({ evaluator, ...item }));
}

/** One clause per judge that did not score: "summary not scored on 8 of 8 examples (...)". */
export function notScoredClause(
  notScored: ReturnType<typeof notScoredOf>,
  total: number
): string | null {
  if (!notScored.length) return null;
  return notScored
    .map(
      (item) =>
        `${item.evaluator} not scored on ${item.examples} of ${total} example${total === 1 ? '' : 's'}${item.file ? ` (could not read ${item.file}${item.reason ? `: ${item.reason}` : ''})` : ''}`
    )
    .join('; ');
}

export function ungradedNote(
  automation: string | null,
  ungraded: number,
  total = ungraded,
  kind?: string | null
): string | null {
  if (ungraded === 0) return null;
  const ran = `${ungraded} example${ungraded === 1 ? '' : 's'} ran`;
  return ungraded >= total
    ? `${ran}, none graded (${automation ?? 'the automation'} has no evaluator); to compare outputs with expected.json, ${addEvaluator(kind)}.`
    : `${ran} ungraded, not failed (no evaluator); to grade ${ungraded === 1 ? 'it' : 'them'}, ${addEvaluator(kind)}.`;
}

/**
 * What the experiment checked, in one line: an ungraded experiment says first that nothing was
 * checked, so a green exit code never reads as a pass.
 */
export function experimentSummary(c: {
  automation?: string | null;
  status: string;
  passed: number;
  failed: number;
  ungraded: number;
  total: number;
  /** Of `failed`, the examples whose run errored (no output, so no score). */
  errored?: number;
  /** Stopped before they finished: not scored, not failed. */
  cancelled?: number;
  /** Why the server did not start the cancelled ones, when it says. */
  notStarted?: string | null;
}): string | null {
  if (c.total === 0) return null;
  const cancelled = c.cancelled ?? 0;
  const done = c.passed + c.failed + c.ungraded + cancelled;
  if (!FINAL_STATES.has(c.status))
    return `${c.status === 'queued' ? 'queued: waiting for a worker' : c.status}: ${done} of ${c.total} examples done`;
  const examples = (n: number) => `${n} example${n === 1 ? '' : 's'}`;
  if (cancelled > 0 && c.passed + c.failed === 0)
    return `Not finished: cancelled before ${cancelled >= c.total ? 'any example was scored' : `${examples(cancelled)} finished`}, so it has no score (${c.notStarted ?? 'a release merges its pull request without waiting for the check, or someone cancelled it'})`;
  if (c.ungraded >= c.total)
    return `${nothingChecked(c.automation ?? null, 'no evaluator')}. ${examples(c.ungraded)} ran; none was compared with expected.json`;
  const graded = `${c.passed} passed, ${c.failed} failed${c.errored ? ` (${c.errored} errored, counted as 0)` : ''}`;
  const stopped =
    cancelled > 0
      ? `; ${examples(cancelled)} cancelled before ${cancelled === 1 ? 'it' : 'they'} finished (${c.notStarted ?? 'not scored'})`
      : '';
  return c.ungraded > 0
    ? `${graded}; ${examples(c.ungraded)} not checked (no evaluator)${stopped}`
    : `${graded}${stopped}`;
}

/**
 * The first words of every result that graded nothing (F12): "Nothing was checked: <automation> has no
 * evaluator" (or "no examples", "no live examples"), so exit 0 never reads as a pass.
 */
/** Why an eval graded nothing; `no examples at <ref>` for a branch preview or a release. */
export type NothingCheckedWhy =
  'no evaluator' | 'no examples' | 'no live examples' | `no examples at ${string}`;

export function nothingChecked(automation: string | null, why: NothingCheckedWhy): string {
  return `Nothing was checked: ${automation ?? 'the automation'} has ${why}`;
}

/**
 * The one step that grades an ungraded experiment (F12): the snippet, where it goes and the file (absolute in a
 * clone; outside one, the automation's file in a clone of the project).
 */
export function addEvaluatorNext(
  ctx: Pick<ExperimentContext, 'automation' | 'kind' | 'evaluatorFile'>
): string {
  const { after, file: entry, snippet = EVALUATOR_SNIPPET, needs } = evaluatorPlace(ctx.kind);
  const file =
    ctx.evaluatorFile ?? `${ctx.automation ?? '<automation>'}/${entry} of a clone of the project`;
  return `add ${snippet} after ${after} in ${file} (exactDiff and weightedScore from '@eigenpal/automations'${needs ? `; ${needs}` : ''})`;
}

/** Why these never started, when it is the same for all of them. */
function sameReason(examples: Obj[]): string | null {
  const [reason, ...others] = new Set(examples.map((e) => str(e.error)));
  return others.length ? null : (reason ?? null);
}

export function experimentView(experiment: Obj, ctx: ExperimentContext): Obj {
  const id = String(experiment.id ?? '');
  const examples = experimentExamples(experiment, ctx);
  const counts = experimentCounts(experiment);
  const passed = examples.length
    ? examples.filter((e) => e.outcome === 'passed').length
    : counts.passed;
  const failed = examples.length ? examples.filter(isFailedExample).length : counts.failed;
  const errored = examples.length
    ? examples.filter((e) => e.outcome === 'errored').length
    : (num(experiment.erroredCount) ?? 0);
  const ungraded = examples.length
    ? examples.filter(isUngraded).length
    : (num(experiment.ungradedCount) ?? 0);
  const cancelled = examples.length
    ? examples.filter((e) => e.outcome === 'cancelled').length
    : (num(experiment.cancelledCount) ?? 0);
  const total = examples.length || counts.total;
  const status = experimentState(experiment);
  const notScored = notScoredOf(examples);
  // true once an example was graded; false when every example ran ungraded (no evaluator), so
  // nothing was compared with expected.json; null while that is not known yet (none graded so far).
  const checked =
    passed + failed > 0
      ? true
      : total > 0 && ungraded >= total && status === 'succeeded'
        ? false
        : null;
  return {
    id,
    automation: ctx.automation,
    // An experiment that graded nothing never reads as a pass (F11): `not_checked`, not `succeeded`.
    status: checked === false ? NOT_CHECKED : status,
    checked,
    summary: withNotScored(
      experimentSummary({
        automation: ctx.automation,
        status,
        passed,
        failed,
        ungraded,
        total,
        errored,
        cancelled,
        notStarted: sameReason(examples.filter((e) => e.outcome === 'cancelled')),
      }),
      notScoredClause(notScored, total)
    ),
    // Judges that never scored some examples: their criterion was not measured there.
    notScored,
    ungraded,
    passed,
    failed,
    errored,
    cancelled,
    total,
    note:
      [ungradedNote(ctx.automation, ungraded, total, ctx.kind), simulatedReviewNote(examples)]
        .filter(Boolean)
        .join(' ') || null,
    version: versionLabel(str(experiment.version)),
    source: str(experiment.source),
    // A preview's branch (or pull request) and commit: which code was scored.
    preview: previewOf(experiment),
    score: num(experiment.avgScore),
    startedAt: isoOrNull(experiment.createdAt),
    endedAt: isoOrNull(experiment.completedAt),
    // Each evaluator's mean over every example: `--failed` narrows `examples`, never these.
    evaluators: evaluatorAverages(examples),
    // Also over every example.
    suspicions: suspicionsOf(experiment),
    examples,
    url: experimentUrl(ctx, id),
  };
}

/** The branch or pull request and commit a preview experiment ran, from the server's record. */
function previewOf(
  experiment: Obj
): { branch: string | null; pullRequest: number | null; commit: string | null } | null {
  const preview = obj(experiment.preview);
  if (!preview) return null;
  return {
    branch: str(preview.branch),
    pullRequest: num(preview.pullRequest),
    commit: str(preview.commit),
  };
}

/** `preview of timur/ap at 8d95578`: what a preview experiment ran, in one phrase. */
export function previewLabel(preview: unknown): string {
  const p = obj(preview);
  if (!p) return 'preview';
  const pr = num(p.pullRequest);
  const branch = str(p.branch);
  const commit = str(p.commit);
  const of = pr !== null ? ` of pull request #${pr}` : branch ? ` of ${branch}` : '';
  return `preview${of}${commit ? ` at ${commit.slice(0, 7)}` : ''}`;
}

function withNotScored(summary: string | null, clause: string | null): string | null {
  if (!clause) return summary;
  return summary ? `${summary}; ${clause}` : clause;
}

/** Whether every example has a verdict (the server's outcome per run), so the experiment is done. */
export function experimentSettled(experiment: Obj): boolean {
  const state = experimentState(experiment);
  if (!FINAL_STATES.has(state)) return false;
  const runs = Array.isArray(experiment.runs) ? (experiment.runs as Obj[]) : [];
  return runs.every((run) => run.outcome !== 'pending');
}

const seconds = (ms: number) => (ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`);

/**
 * `took 43.0s: queued 30.2s, draft build 2.1s, worked 10.7s (steps 11ms)`, with `waiting for a review` when a
 * person held the run, or null before it ran. `worked` is `durationMs`, the run's time without the waits named
 * before it, as Studio's Worked.
 */
export function timeLine(view: Obj): string | null {
  const run = typeof view.durationMs === 'number' ? view.durationMs : null;
  const queued = typeof view.queuedMs === 'number' ? view.queuedMs : null;
  const build = typeof view.buildMs === 'number' ? view.buildMs : null;
  const buildQueued =
    typeof view.buildQueuedMs === 'number' && view.buildQueuedMs > 0 ? view.buildQueuedMs : null;
  const stepsMs = typeof view.stepsMs === 'number' ? view.stepsMs : null;
  const review =
    typeof view.reviewWaitMs === 'number' && view.reviewWaitMs > 0 ? view.reviewWaitMs : null;
  if (run === null) return null;
  const total = run + (queued ?? 0) + (build ?? 0) + (review ?? 0);
  const parts = [
    build !== null
      ? `draft build ${seconds(build)}${buildQueued !== null ? ` (${seconds(buildQueued)} of it waiting for a build slot)` : ''}`
      : null,
    queued !== null ? `queued ${seconds(queued)}` : null,
    review !== null ? `waiting for a review ${seconds(review)}` : null,
    `worked ${seconds(run)}${stepsMs !== null ? ` (steps ${seconds(stepsMs)}; the rest is time between steps, such as starting the run's sandbox and saving results)` : ''}`,
  ].filter(Boolean);
  return `took ${seconds(total)}: ${parts.join(', ')}`;
}
