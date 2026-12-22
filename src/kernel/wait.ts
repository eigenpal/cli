/**
 * Waiting (CLI_SPEC 2 shared flags): follow something until it is final,
 * at most `--timeout` (default 30m). A wait that runs out is not an error:
 * the record goes out with its current status and `next`, and the command
 * exits 3 (use `emitStarted(record, { timedOut, next })`).
 *
 * A server that is away for a moment (a restart: HTTP 502/503/504, or no
 * connection) does not end the wait: what is followed goes on without the
 * CLI, so the wait keeps asking until the server answers or the time is up.
 * A rate limit (HTTP 429) does not end it either: the wait asks again after
 * the time the server names.
 */
import { isServerUnavailable, rateLimitedFor } from '../lib/client';
import {
  clearWaitingLine,
  pipedWaitDue,
  pipedWaitLine,
  waitingLine,
  type PipedClock,
} from './output';
import type { HandlerContext } from './types';
import { DEFAULT_TIMEOUT_MS } from './values';

export interface WaitResult<T> {
  value: T;
  timedOut: boolean;
}

/** The `--timeout` of a command in milliseconds. */
export function timeoutOf(ctx: Pick<HandlerContext, 'flags'>): number {
  return typeof ctx.flags.timeout === 'number' ? ctx.flags.timeout : DEFAULT_TIMEOUT_MS;
}

export async function waitFor<T>(options: {
  /** Read the current state. */
  poll: () => Promise<T>;
  /** Final? */
  done: (value: T) => boolean;
  timeoutMs: number;
  /** Between polls (default 2s). */
  intervalMs?: number;
  /**
   * The updating line on a terminal. Without a terminal the same words go to stderr as one plain
   * `waiting: ...` line after 10s, then every 30s (F11), so an agent sees the wait is alive.
   */
  describe?: (value: T, elapsedMs: number) => string;
  /** Every answer read (the `--progress ndjson` events of eval). */
  onPoll?: (value: T, elapsedMs: number) => void;
  /** The piped cadence shared with the command's earlier phases (default: this wait's own). */
  pipedClock?: PipedClock;
  /** Test hook. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}): Promise<WaitResult<T>> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const intervalMs = options.intervalMs ?? 2000;
  const started = now();
  const cadence = options.pipedClock ?? { started, last: null };
  /** Why the server is away (null while it answers); without a terminal, its line goes out once per reason. */
  let away: string | null = null;
  /** Until the next poll: longer when a rate limit asked for it. */
  let pauseMs = intervalMs;
  /** One poll; null while the server is away or refuses for now (then the last answer stands). */
  const poll = async (last: T | undefined): Promise<{ value: T } | null> => {
    try {
      const value = await options.poll();
      away = null;
      pauseMs = intervalMs;
      options.onPoll?.(value, now() - started);
      return { value };
    } catch (err) {
      const limited = rateLimitedFor(err);
      if (limited === null && !isServerUnavailable(err)) throw err;
      pauseMs = Math.max(intervalMs, (limited ?? 0) * 1000);
      const what =
        last !== undefined && options.describe
          ? options.describe(last, now() - started)
          : 'waiting';
      const why = limited === null ? 'the server is not answering' : 'rate limited';
      const line = `${what} (${why}, asking again: ${err instanceof Error ? err.message : String(err)})`;
      waitingLine(line);
      // Once per outage without a terminal, not every poll (and again when the reason changes).
      if (away !== why) pipedWaitLine(line);
      away = why;
      // Nothing read yet and no time left: the outage is the answer.
      if (last === undefined && now() - started >= options.timeoutMs) throw err;
      return null;
    }
  };
  try {
    let first = await poll(undefined);
    while (!first) {
      await sleep(Math.min(pauseMs, Math.max(0, options.timeoutMs - (now() - started))));
      first = await poll(undefined);
    }
    let value = first.value;
    while (!options.done(value)) {
      const elapsed = now() - started;
      // If the time runs out while the server is away, the last answer goes out as timed out (exit 3, `next`).
      if (elapsed >= options.timeoutMs) return { value, timedOut: true };
      // While the server is away its line stays up instead.
      if (options.describe && !away) {
        const line = options.describe(value, elapsed);
        waitingLine(line);
        const sinceStart = elapsed + (started - cadence.started);
        if (pipedWaitDue(sinceStart, cadence.last)) {
          cadence.last = sinceStart;
          pipedWaitLine(line);
        }
      }
      await sleep(Math.min(pauseMs, Math.max(0, options.timeoutMs - elapsed)));
      value = (await poll(value))?.value ?? value;
    }
    return { value, timedOut: false };
  } finally {
    clearWaitingLine();
  }
}

/**
 * Do one step of a command that comes before (or instead of) a wait, asking again while the server
 * is away (HTTP 502/503/504 or no connection), until `deadline` (ms since the epoch). A restart that
 * outlasts it throws the outage's error, which the caller turns into what to run again.
 *
 * `work` must be safe to send twice, or come with `recover`: after an outage, once the server answers,
 * `recover` looks for what the failed attempt may have done anyway (a load balancer can answer 502
 * after the server took the request) and returns it, or null to send `work` again.
 */
export async function rideOutOutage<T>(
  work: () => Promise<T>,
  options: {
    /** What the step does, for the waiting line ("starting the experiment"). */
    what: string;
    deadline: number;
    recover?: () => Promise<T | null>;
    intervalMs?: number;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
  }
): Promise<T> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const intervalMs = options.intervalMs ?? 2000;
  let away = false;
  try {
    for (;;) {
      try {
        if (away && options.recover) {
          const found = await options.recover();
          if (found !== null) return found;
        }
        return await work();
      } catch (err) {
        if (!isServerUnavailable(err)) throw err;
        const line = `${options.what} (the server is not answering, asking again: ${err instanceof Error ? err.message : String(err)})`;
        waitingLine(line);
        // Once per outage without a terminal, not every attempt.
        if (!away) pipedWaitLine(line);
        away = true;
        const left = options.deadline - now();
        if (left <= 0) throw err;
        await sleep(Math.min(intervalMs, left));
      }
    }
  } finally {
    clearWaitingLine();
  }
}
