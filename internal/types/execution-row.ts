/**
 * Durable `executions` table lifecycle — shared by workflow + agent runtimes.
 * Kept in @eigenpal/types so CLI and browser code can import without @eigenpal/db.
 */

/** `executions.type` — workflow vs agent (distinct from processor prod/eval/playground `ExecutionType`). */
export const DURABLE_EXECUTION_TYPES = ['workflow', 'agent'] as const;
export type DurableExecutionType = (typeof DURABLE_EXECUTION_TYPES)[number];

/** Sentinel for `GET /api/v1/runs?triggeredBy=` — matches runs with no `created_by`. */
export const RUNS_TRIGGERED_BY_SYSTEM = '__system__';

/** Order for the runs "Triggered by" options: by name (or email), System last. */
export function compareTriggeredByActors(
  a: { id: string; name: string | null; email: string },
  b: { id: string; name: string | null; email: string }
): number {
  if (a.id === RUNS_TRIGGERED_BY_SYSTEM) return 1;
  if (b.id === RUNS_TRIGGERED_BY_SYSTEM) return -1;
  return (a.name ?? a.email).localeCompare(b.name ?? b.email);
}

export const EXECUTION_STATUSES = [
  'created',
  'pending',
  'running',
  'waiting',
  'finalizing',
  'completed',
  'failed',
  'cancelled',
  'rejected',
] as const;
export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number];

/**
 * The six words the public API and the CLI use for where a run or an
 * experiment stands (CLI_SPEC 4.4). `waiting`: a person must act (a human
 * review). The stored statuses keep their own words.
 */
export const RUN_STATES = [
  'queued',
  'running',
  'waiting',
  'succeeded',
  'failed',
  'cancelled',
] as const;
export type RunState = (typeof RUN_STATES)[number];

/**
 * How a run was started: the one list the platform writes on a run, the API
 * (`trigger.type`), webhooks and the docs use. `cron`: its schedule.
 * `workflow`: a step of another run (an agent or a sub-workflow it invoked).
 */
export const RUN_TRIGGER_TYPES = [
  'api',
  'cli',
  'manual',
  'webhook',
  'email',
  'cron',
  'eval',
  'workflow',
] as const;
export type RunTriggerKind = (typeof RUN_TRIGGER_TYPES)[number];
const RUN_TRIGGER_TYPE_SET = new Set<string>(RUN_TRIGGER_TYPES);

/** The public trigger word of a stored run's trigger; null for a value outside the list. */
export function publicRunTriggerType(stored: string | null | undefined): RunTriggerKind | null {
  return stored && RUN_TRIGGER_TYPE_SET.has(stored) ? (stored as RunTriggerKind) : null;
}

/** The shared word of a stored run status; an unknown one reads as `running`. */
export function runStateOf(status: string | null | undefined): RunState {
  switch (status) {
    case 'created':
    case 'pending':
    case 'queued':
      return 'queued';
    case 'waiting':
      return 'waiting';
    case 'completed':
    case 'succeeded':
    case 'success':
      return 'succeeded';
    case 'failed':
    case 'failure':
    case 'rejected':
      return 'failed';
    case 'cancelled':
      return 'cancelled';
    default:
      return 'running';
  }
}

export const EXECUTION_PHASES = [
  'queued',
  'starting',
  'preparing_inputs',
  'preparing_environment',
  'installing_dependencies',
  'running',
  'collecting_outputs',
  'finalizing',
] as const;
export type ExecutionPhase = (typeof EXECUTION_PHASES)[number];

export const EXECUTION_PHASE_ORDER: Record<ExecutionPhase, number> = {
  queued: 10,
  starting: 20,
  preparing_inputs: 30,
  preparing_environment: 40,
  installing_dependencies: 50,
  running: 60,
  collecting_outputs: 70,
  finalizing: 80,
};

/** User-facing phase names for run timelines and error copy. */
export const EXECUTION_PHASE_LABELS: Record<ExecutionPhase, string> = {
  queued: 'Waiting in line',
  starting: 'Starting run',
  preparing_inputs: 'Preparing inputs',
  preparing_environment: 'Preparing environment',
  installing_dependencies: 'Installing dependencies',
  running: 'Running',
  collecting_outputs: 'Collecting outputs',
  finalizing: 'Finalizing',
};

export function executionPhaseLabel(phase: ExecutionPhase): string {
  return EXECUTION_PHASE_LABELS[phase];
}

export const EXECUTION_PHASE_STATUSES = [
  'pending',
  'running',
  'completed',
  'failed',
  'skipped',
  'cancelled',
] as const;
export type ExecutionPhaseStatus = (typeof EXECUTION_PHASE_STATUSES)[number];

export const EXECUTION_FAILURE_CATEGORIES = [
  'input',
  'source',
  'environment',
  'runtime',
  'output',
  'finalization',
  'system',
] as const;
export type ExecutionFailureCategory = (typeof EXECUTION_FAILURE_CATEGORIES)[number];

/** Failure code of a run stopped because its worker crashed each time: it ends without its evaluators. */
export const WORKER_CRASH_LOOP = 'worker_crash_loop';

export interface InternalExecutionFailure {
  phase: ExecutionPhase;
  code: string;
  category: ExecutionFailureCategory;
  provider?: string;
  retryable: boolean;
  /** Business rejection code and step, independent of the API HTTP status. */
  statusCode?: number;
  /** Business reason code of a `fail` step. Its `details` stay in `rawMessage` only: they may hold document data. */
  reason?: string;
  step?: string;
  userMessage: string;
  operatorMessage: string;
  rawMessage?: string;
  /** The whole error for the person who reads the run: every message with its stack and output, secrets masked. */
  trace?: string;
  occurredAt: string;
  metadata?: Record<string, unknown>;
  /** Authored input location and run id only; never document text or storage URLs. */
  diagnostic?: { inputPath?: string; correlationId: string };
}

export type PublicExecutionFailure = Pick<
  InternalExecutionFailure,
  | 'phase'
  | 'code'
  | 'category'
  | 'provider'
  | 'retryable'
  | 'statusCode'
  | 'reason'
  | 'step'
  | 'userMessage'
  | 'trace'
  | 'occurredAt'
  | 'diagnostic'
>;

export interface ExecutionPhaseSpan {
  executionId: string;
  phase: ExecutionPhase;
  phaseOrder: number;
  status: ExecutionPhaseStatus;
  startedAt: string | Date | null;
  completedAt: string | Date | null;
  message?: string | null;
  metadata?: Record<string, unknown> | null;
  failureCode?: string | null;
  durationMs?: number | null;
}

export interface ExecutionObservability {
  phases: ExecutionPhaseSpan[];
  currentPhase?: ExecutionPhase;
  failure?: PublicExecutionFailure;
  derived: boolean;
}

export function executionPhaseDurationMs(
  startedAt: Date | string | null | undefined,
  completedAt: Date | string | null | undefined
): number | null {
  return executionWallClockMs(startedAt, completedAt);
}

export function publicExecutionFailure(
  failure: InternalExecutionFailure | null | undefined
): PublicExecutionFailure | undefined {
  if (!failure) return undefined;
  const { phase, code, category, provider, retryable, userMessage, occurredAt } = failure;
  return {
    phase,
    code,
    category,
    provider,
    retryable,
    userMessage,
    ...(failure.statusCode !== undefined ? { statusCode: failure.statusCode } : {}),
    ...(failure.reason ? { reason: failure.reason } : {}),
    ...(failure.step ? { step: failure.step } : {}),
    ...(failure.trace ? { trace: failure.trace } : {}),
    occurredAt,
    ...(failure.diagnostic ? { diagnostic: failure.diagnostic } : {}),
  };
}

/**
 * Terminal statuses: no further lifecycle transitions except archival/cleanup.
 * Callers treating “finished” runs should accept all of these.
 */
export const TERMINAL_EXECUTION_STATUSES = [
  'completed',
  'failed',
  'cancelled',
  'rejected',
] as const satisfies readonly ExecutionStatus[];
export type TerminalExecutionStatus = (typeof TERMINAL_EXECUTION_STATUSES)[number];

const TERMINAL_STATUS_SET = new Set<string>(TERMINAL_EXECUTION_STATUSES);

/** True when `status` is one of {@link TERMINAL_EXECUTION_STATUSES}. */
export function isTerminalExecutionStatus(status: string | null | undefined): boolean {
  return status != null && TERMINAL_STATUS_SET.has(status);
}

/** Every `executions.status` value that is not {@link TERMINAL_EXECUTION_STATUSES}. */
export type ExecutionNonTerminalStatus = Exclude<ExecutionStatus, TerminalExecutionStatus>;
export const EXECUTION_NON_TERMINAL_STATUSES = EXECUTION_STATUSES.filter(
  (s) => !TERMINAL_STATUS_SET.has(s)
) as ExecutionNonTerminalStatus[];

/**
 * Terminal outcomes excluding successful completion (failure summaries, exit codes).
 */
export const NON_SUCCESS_TERMINAL_EXECUTION_STATUSES = [
  'failed',
  'cancelled',
  'rejected',
] as const satisfies readonly ExecutionStatus[];

const NON_SUCCESS_TERMINAL_SET = new Set<string>(NON_SUCCESS_TERMINAL_EXECUTION_STATUSES);

export function isNonSuccessTerminalExecutionStatus(status: string | null | undefined): boolean {
  return status != null && NON_SUCCESS_TERMINAL_SET.has(status);
}

/**
 * Rows that count toward tenant/type/batch concurrency while their lease is
 * still treated as active in queue queries (running work + post-run lease).
 */
export const EXECUTION_CONCURRENCY_ACTIVE_STATUSES = ['running', 'finalizing'] as const;
export type ExecutionConcurrencyActiveStatus =
  (typeof EXECUTION_CONCURRENCY_ACTIVE_STATUSES)[number];

/** Shared-queue rows where a cancel request may still be applied. */
export const EXECUTION_SHARED_CANCEL_REQUESTABLE_STATUSES = [
  'created',
  'pending',
  'running',
  'waiting',
  'finalizing',
] as const satisfies readonly ExecutionStatus[];

/** Agent executions: cancel may be requested before the row is terminal. */
export const EXECUTION_AGENT_CANCEL_REQUESTABLE_STATUSES = [
  'created',
  'pending',
  'running',
  'waiting',
] as const satisfies readonly ExecutionStatus[];

/** Queued agent rows (not leased): {@link createAgentExecutionsRepo}.failQueuedCancel applies here. */
export const EXECUTION_AGENT_QUEUED_STATUSES = [
  'pending',
  'created',
] as const satisfies readonly ExecutionStatus[];

/** Agent reap / stale scan considers these non-terminal rows. */
export const EXECUTION_AGENT_REAP_SCAN_STATUSES = [
  'running',
  'finalizing',
  'pending',
  'created',
] as const satisfies readonly ExecutionStatus[];

/** Counted as “running” in lightweight eval aggregates (pending + running). */
export const EXECUTION_EVAL_RUNNING_STATUSES = [
  'running',
  'pending',
] as const satisfies readonly ExecutionStatus[];

/** Terminal-ish error outcomes sometimes aggregated separately from `failed`. */
export const EXECUTION_FAILED_OR_CANCELLED_STATUSES = [
  'failed',
  'cancelled',
] as const satisfies readonly ExecutionStatus[];

/**
 * Lifecycle semantics for {@link EXECUTION_STATUSES}:
 *
 * - `created` — Row inserted; worker-visible prep (e.g. agent sandbox wiring) before enqueue.
 * - `pending` — Eligible for dequeue / lease; not actively executing.
 * - `running` — Worker holds a lease and is executing.
 * - `waiting` — Runtime paused for human/tool continuation (workflow step or agent review). Lease-free; excluded from active concurrency.
 * - `finalizing` — Run finished in sandbox but post-run side effects / uploads still run.
 * - `completed` — Successful terminal state.
 * - `failed` — Error or timeout terminal state.
 * - `cancelled` — User/API cancelled before completion terminal state.
 * - `rejected` — Terminal state for runs refused before start (e.g. email policy).
 */

/** Wall-clock duration from timestamps when both ends are known (not persisted). */
export function executionWallClockMs(
  startedAt: Date | string | null | undefined,
  completedAt: Date | string | null | undefined
): number | null {
  if (startedAt == null || completedAt == null) return null;
  const start = typeof startedAt === 'string' ? Date.parse(startedAt) : startedAt.getTime();
  const end = typeof completedAt === 'string' ? Date.parse(completedAt) : completedAt.getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const ms = end - start;
  return ms >= 0 ? ms : null;
}
