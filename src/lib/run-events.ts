/**
 * Live run output in the terminal: step progress, what code steps print and
 * agent turns, read from `GET /v1/runs/{id}/events` while the run executes.
 *
 * Which events are new is the SDK's rule (`runEventReader`), for the tail here and
 * `eigenpal runs logs --follow` alike.
 */
import type { ApiClient } from './client';
import { readRunEvents } from './event-reader';
import { line, ui } from './ui';

export type RunEvent = {
  id?: string;
  type: string;
  timestamp: string;
  status?: string | null;
  message?: string | null;
  metadata?: Record<string, unknown>;
};

/** Reads that fail in a row before the tail gives up (an older server, say). */
const MAX_FAILURES = 3;

function duration(ms: unknown): string {
  if (typeof ms !== 'number') return '';
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

/** `tried 3 times` of a step that was tried again, as Studio's "3×"; empty for one try. */
export function triedTimes(attempts: unknown, separator: string): string {
  return typeof attempts === 'number' && attempts > 1 ? `${separator}tried ${attempts} times` : '';
}

/** One event as terminal lines, or undefined for events the terminal skips. */
function formatRunEvent(event: RunEvent, prefix = ''): string | undefined {
  const meta = event.metadata ?? {};
  const step = typeof meta.step === 'string' ? meta.step : '';
  const lead = prefix ? `${ui.dim(prefix)} ` : '';
  switch (event.type) {
    case 'step.started':
      return `${lead}${ui.info('▸')} ${ui.bold(step)}  ${ui.dim(String(meta.stepType ?? ''))}`;
    case 'step.success':
      return `${lead}${ui.ok('✓')} ${step}  ${ui.dim(`${duration(meta.durationMs)}${triedTimes(meta.attempt, '  ')}`)}`;
    case 'step.failure':
      return `${lead}${ui.err('✗')} ${step}  ${ui.dim(`${duration(meta.durationMs)}${triedTimes(meta.attempt, '  ')}`)}${
        event.message ? `\n${indent(event.message, `${lead}  `)}` : ''
      }`;
    case 'step.output': {
      const text = (event.message ?? '').replace(/\n$/, '');
      const bar = meta.stream === 'stderr' ? ui.warn('│') : ui.dim('│');
      const body = meta.stream === 'eigenpal' ? ui.dim(text) : text;
      return body
        .split('\n')
        .map((part) => `${lead}  ${bar} ${part}`)
        .join('\n');
    }
    case 'agent.turn': {
      const text = event.message ?? '';
      if (meta.kind === 'tool') return `${lead}  ${ui.info('⚙')} ${text}`;
      if (meta.kind === 'eigenpal') return `${lead}  ${ui.dim(text)}`;
      return indent(text, `${lead}  ${ui.dim('│')} `);
    }
    default:
      // Lifecycle and review events: the command reports the outcome itself.
      return undefined;
  }
}

function indent(text: string, prefix: string): string {
  return text
    .split('\n')
    .map((part) => `${prefix}${part}`)
    .join('\n');
}

/**
 * Follow one run's events. `poll()` reads what is new and prints it: with
 * `jsonl`, one `{"runId", "event"}` object per line on stdout; otherwise
 * formatted lines on stderr. Read errors are ignored, and after a few in a
 * row the tail stops (the run itself is still awaited by the caller).
 */
export function createRunEventTail(
  client: Pick<ApiClient, 'get'>,
  runId: string,
  options: { jsonl?: boolean; prefix?: string; write?: (text: string) => void } = {}
) {
  const events = readRunEvents(client, runId);
  let failures = 0;
  const writeJson = options.write ?? ((text: string) => process.stdout.write(text));
  const print = (event: RunEvent) => {
    if (options.jsonl) {
      writeJson(`${JSON.stringify({ runId, event })}\n`);
      return;
    }
    const text = formatRunEvent(event, options.prefix);
    if (text === undefined) return;
    if (options.write) options.write(`${text}\n`);
    else line(text);
  };
  return {
    /** `ended`: the run was final before this read, so read everything once more. */
    async poll(ended = false): Promise<void> {
      if (failures >= MAX_FAILURES && !ended) return;
      try {
        for await (const event of ended ? events.all() : events.recent()) print(event);
        failures = 0;
      } catch {
        failures++;
      }
    },
  };
}
