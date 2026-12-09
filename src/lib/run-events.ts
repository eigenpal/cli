/**
 * Live run output in the terminal: step progress, what code steps print and
 * agent turns, read from `GET /v1/runs/{id}/events` while the run executes.
 *
 * The server stores output in batches, so each read asks for events since a
 * little before the newest one seen and drops ids it already printed. A
 * response that holds only part of the events names where the rest starts
 * (`next`); the tail reads on from there at once.
 */
import type { ApiClient } from './client';
import { line, ui } from './ui';

export type RunEvent = {
  id?: string;
  type: string;
  timestamp: string;
  status?: string | null;
  message?: string | null;
  metadata?: Record<string, unknown>;
};

/** How far back each read reaches before the newest event seen. */
const OVERLAP_MS = 30_000;
/** Reads that fail in a row before the tail gives up (an older server, say). */
const MAX_FAILURES = 3;
/** Pages read in one poll; the rest waits for the next poll. */
const MAX_PAGES_PER_POLL = 20;

function eventKey(event: RunEvent): string {
  return event.id ?? `${event.type}|${event.timestamp}|${event.message ?? ''}`;
}

function duration(ms: unknown): string {
  if (typeof ms !== 'number') return '';
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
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
      return `${lead}${ui.ok('✓')} ${step}  ${ui.dim(duration(meta.durationMs))}`;
    case 'step.failure':
      return `${lead}${ui.err('✗')} ${step}  ${ui.dim(duration(meta.durationMs))}${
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
  const seen = new Set<string>();
  let newest: string | undefined;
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
    async poll(): Promise<void> {
      if (failures >= MAX_FAILURES) return;
      let since = newest
        ? new Date(Math.max(0, Date.parse(newest) - OVERLAP_MS)).toISOString()
        : undefined;
      for (let page = 0; page < MAX_PAGES_PER_POLL; page++) {
        let body: { data?: unknown; nextCursor?: unknown };
        try {
          body = (await client.get(
            `/v1/runs/${encodeURIComponent(runId)}/events${since ? `?cursor=${encodeURIComponent(since)}` : ''}`
          )) as { data?: unknown; nextCursor?: unknown };
          failures = 0;
        } catch {
          failures++;
          return;
        }
        const events = Array.isArray(body?.data) ? (body.data as RunEvent[]) : [];
        for (const event of events) {
          if (!event || typeof event.type !== 'string' || typeof event.timestamp !== 'string')
            continue;
          const key = eventKey(event);
          if (seen.has(key)) continue;
          seen.add(key);
          if (!newest || event.timestamp > newest) newest = event.timestamp;
          print(event);
        }
        if (typeof body?.nextCursor !== 'string' || body.nextCursor === since) return;
        since = body.nextCursor;
      }
    },
  };
}
