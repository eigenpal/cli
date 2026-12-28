/**
 * The output contract (CLI_SPEC section 4). stdout holds the result and only
 * the result: one JSON document in JSON mode, one table or block for a person.
 * For a person, stderr holds progress, warnings and the error line. In JSON
 * mode the warnings go into the document (`warnings: [{ code, message }]`,
 * always present) and stderr stays empty unless it is a terminal: agents often
 * read both streams merged, so a line there would land in front of the JSON.
 *
 * Handlers never call `console.log` or `process.stdout.write`; they call one
 * of the `emit*` helpers exactly once (a second call throws, so a piped
 * command can never print two documents).
 */
import pc from 'picocolors';
import { seenServerVersion, versionWarning } from '../lib/server-version';
import { CLI_VERSION } from '../lib/telemetry';
import { CliError } from './errors';

export interface OutputState {
  /** JSON mode: `--json`, or stdout is not a terminal (unless `--no-json` / EIGENPAL_OUTPUT=human). */
  json: boolean;
  /** `--json` was passed (content commands wrap only then). */
  explicitJson: boolean;
  quiet: boolean;
  /** The command's output is content (CLI_SPEC 4.2). */
  content: boolean;
  stderrIsTTY: boolean;
  emitted: boolean;
  exitCode: number;
  /** Warnings so far; JSON documents carry them as `warnings`. */
  warnings: Warning[];
}

/** A warning in a JSON document: a stable snake_case `code` and the sentence. */
export interface Warning {
  code: string;
  message: string;
}

const state: OutputState = {
  json: false,
  explicitJson: false,
  quiet: false,
  content: false,
  stderrIsTTY: false,
  emitted: false,
  exitCode: 0,
  warnings: [],
};

/**
 * The project the command was pointed at from outside a clone (`--project`, or the only project you can
 * open): every `next` command of a project-scoped noun carries `--project <it>` too (F11), so it runs
 * from the same folder. Null in a clone: the folder names the project.
 */
let hintProject: string | null = null;
export function setHintProject(project: string | null): void {
  hintProject = project;
}

/** Commands that are not about one project: their `next` lines never get `--project`. */
const UNSCOPED_COMMANDS = new Set([
  'api',
  'auth',
  'clone',
  'completion',
  'docs',
  'email-servers',
  'init',
  'link',
  'models',
  'projects',
  'skill',
]);

/** `next` with `--project <slug>` on each eigenpal command that needs it from outside a clone. */
export function scopedNext(next: readonly string[]): string[] {
  if (!hintProject) return [...next];
  return next.map((command) => {
    const top = /^eigenpal (\S+)/.exec(command)?.[1];
    if (!top || UNSCOPED_COMMANDS.has(top) || /\s--project(\s|=|$)/.test(command)) return command;
    return `${command} --project ${hintProject}`;
  });
}

/**
 * `--progress ndjson` (eval): progress goes to stderr as one JSON object per line (`event`, `at`, ...),
 * for an agent that follows a long command; the text progress and `waiting:` lines stop. stdout keeps
 * only the result.
 */
let ndjsonProgress = false;
export function setNdjsonProgress(on: boolean): void {
  ndjsonProgress = on;
}
export function ndjsonProgressOn(): boolean {
  return ndjsonProgress;
}

/** One progress event on stderr when `--progress ndjson` is on; nothing otherwise. */
export function progressEvent(event: string, fields: Record<string, unknown> = {}): void {
  if (!ndjsonProgress) return;
  (directStderr ?? writeStderr)(
    `${JSON.stringify({ event, at: new Date().toISOString(), ...fields })}\n`
  );
}

/** Set by the kernel before the handler runs. */
export function resetOutput(next: Partial<OutputState>): void {
  hintProject = null;
  ndjsonProgress = false;
  interruptNote = null;
  Object.assign(state, {
    json: false,
    explicitJson: false,
    quiet: false,
    content: false,
    stderrIsTTY: false,
    emitted: false,
    exitCode: 0,
    warnings: [],
    ...next,
  });
}

export function outputState(): Readonly<OutputState> {
  return state;
}

/** Whether the result goes out as JSON. */
export function isJson(): boolean {
  return state.json;
}

/** Non-zero exit without an error (exit 3 after a timeout, exit 1 for a failed run shown as a record). */
export function setExitCode(code: number): void {
  state.exitCode = code;
}

export function writeStdout(text: string): void {
  process.stdout.write(text);
}

export function writeStderr(text: string): void {
  process.stderr.write(text);
}

function claim(): void {
  if (state.emitted)
    throw new CliError('internal', 'The command printed its result twice (emit called twice).');
  state.emitted = true;
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/**
 * A JSON document with the invocation's warnings as `warnings` (always
 * present, `[]` when none). Only plain objects carry it.
 */
export function withWarnings(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  for (const w of state.warnings) delivered.add(w);
  const versionNote = cliVersionWarning();
  return {
    ...(value as Record<string, unknown>),
    warnings: [...state.warnings],
    ...(versionNote ? { cliVersionWarning: versionNote } : {}),
  };
}

/**
 * The CLI-to-server version warning (see `lib/server-version.ts`) when a response of this
 * invocation named a server version this CLI does not match; null otherwise. JSON documents
 * carry it as `cliVersionWarning` (only when set), so an agent sees it without reading stderr.
 */
export function cliVersionWarning(): string | null {
  const seen = seenServerVersion();
  return seen ? versionWarning(CLI_VERSION, seen.version, seen.baseUrl) : null;
}

/** Warnings already on stderr or in a JSON document. */
const delivered = new WeakSet<Warning>();

/**
 * At the end of a command: every warning that neither reached stderr nor a JSON document (JSON lines,
 * content, a list, a warning after the result) goes to stderr now, so piped output never drops one.
 */
export function flushWarnings(): void {
  // Past the stray-stderr guard (it would turn the line back into a warning): this is the last word.
  for (const w of [...state.warnings])
    if (!delivered.has(w)) {
      delivered.add(w);
      (directStderr ?? writeStderr)(`! ${w.message}\n`);
    }
}

function document(value: unknown): string {
  const scoped =
    value && typeof value === 'object' && Array.isArray((value as { next?: unknown }).next)
      ? { ...(value as object), next: scopedNext((value as { next: string[] }).next) }
      : value;
  return json(withWarnings(scoped));
}

/** Whether a line may go to stderr: on a terminal, or for a person reading a record (not content, which may be JSON too). */
function stderrOpen(): boolean {
  return state.stderrIsTTY || (!state.json && !state.content);
}

/** A label/value block plus a `Next:` line, for any record. */
function renderValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'object') return `${String(value)}\n`;
  if (Array.isArray(value)) return value.map((v) => renderValue(v)).join('');
  return renderBlock(value as Record<string, unknown>);
}

function cell(value: unknown): string {
  if (value === null || value === undefined) return '-';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** `label  value` lines for the scalar fields, then nested objects as sections. */
export function renderBlock(
  record: Record<string, unknown>,
  fields?: Array<[label: string, key: string]>
): string {
  const pairs: Array<[string, string]> = fields
    ? fields.map(([label, key]) => [label, cell(record[key])])
    : Object.entries(record)
        .filter(([key, v]) => key !== 'next' && (v === null || typeof v !== 'object'))
        .map(([key, v]) => [key, cell(v)]);
  const width = Math.max(0, ...pairs.map(([label]) => label.length));
  const lines = pairs.map(([label, v]) => `${pc.dim(label.padEnd(width))}  ${v}`);
  if (!fields) {
    for (const [key, v] of Object.entries(record)) {
      if (key === 'next' || v === null || typeof v !== 'object') continue;
      if (Array.isArray(v) && v.length === 0) continue;
      lines.push('', pc.bold(key));
      if (Array.isArray(v)) for (const item of v) lines.push(`  ${cell(item)}`);
      else
        for (const [k, inner] of Object.entries(v as Record<string, unknown>))
          lines.push(`  ${pc.dim(k)}  ${cell(inner)}`);
    }
  }
  return `${lines.join('\n')}\n${nextLine(record.next)}`;
}

function nextLine(next: unknown): string {
  if (!Array.isArray(next) || next.length === 0) return '';
  return `${pc.dim('Next:')} ${scopedNext(next as string[]).join('   ')}\n`;
}

/**
 * Print a result. JSON mode: the value as one document. Human: `human(value)`
 * when given, else a label/value block.
 */
export function emit(value: unknown, human?: (value: unknown) => string): void {
  claim();
  if (state.json) writeStdout(document(value));
  else writeStdout(human ? ensureNewline(human(value)) : renderValue(value));
}

function ensureNewline(text: string): string {
  return text.endsWith('\n') || text === '' ? text : `${text}\n`;
}

export interface Column {
  key: string;
  header: string;
  format?: (value: unknown, row: Record<string, unknown>) => string;
  align?: 'left' | 'right';
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
  /** The total on the server, when it says. */
  total?: number | null;
}

/**
 * A list: `{ items, nextCursor }` in JSON; an aligned table and the line
 * `30 of 214 runs · next: --cursor <token>` for a person.
 */
export function emitList<T extends Record<string, unknown>>(
  page: Page<T>,
  options: {
    noun: string;
    columns: Column[];
    extra?: Record<string, unknown>;
    /** A dim line under the table for a person (why a column is empty); JSON carries it in its fields. */
    note?: string;
  }
): void {
  claim();
  if (state.json) {
    writeStdout(
      document({ ...options.extra, items: page.items, nextCursor: page.nextCursor ?? null })
    );
    return;
  }
  const note = options.note ? `${pc.dim(options.note)}\n` : '';
  writeStdout(
    `${renderTable(page.items, options.columns)}\n${listFooter(page, options.noun)}\n${note}`
  );
}

export function listFooter(page: Page<unknown>, noun: string): string {
  const count =
    typeof page.total === 'number' && page.total !== page.items.length
      ? `${page.items.length} of ${page.total} ${noun}`
      : `${page.items.length} ${page.items.length === 1 ? singular(noun) : noun}`;
  return pc.dim(page.nextCursor ? `${count} · next: --cursor ${page.nextCursor}` : count);
}

/** `1 release`, not `1 releases`: the singular of a list's plural noun (`matches` is `match`). */
function singular(noun: string): string {
  if (/(ch|sh|x|ss)es$/.test(noun)) return noun.slice(0, -2);
  return noun.endsWith('s') ? noun.slice(0, -1) : noun;
}

export function renderTable(rows: Array<Record<string, unknown>>, columns: Column[]): string {
  if (rows.length === 0) return pc.dim('(none)');
  const cells = rows.map((row) =>
    columns.map((col) =>
      // One line per row, also when a value has line breaks.
      (col.format ? col.format(row[col.key], row) : cell(row[col.key])).replace(/[\r\n]+/g, ' ')
    )
  );
  const widths = columns.map((col, i) =>
    Math.max(col.header.length, ...cells.map((r) => r[i]!.length))
  );
  const pad = (text: string, i: number) =>
    columns[i]!.align === 'right' ? text.padStart(widths[i]!) : text.padEnd(widths[i]!);
  const header = pc.bold(
    columns
      .map((c, i) => pad(c.header, i))
      .join('  ')
      .trimEnd()
  );
  return [header, ...cells.map((r) => r.map(pad).join('  ').trimEnd())].join('\n');
}

/** A `get`: the record in JSON; a label/value block (optionally only `fields`) for a person. */
export function emitRecord(
  record: Record<string, unknown>,
  options: { title?: string; fields?: Array<[label: string, key: string]> } = {}
): void {
  claim();
  if (state.json) {
    writeStdout(document(record));
    return;
  }
  const title = options.title ? `${pc.bold(options.title)}\n` : '';
  writeStdout(title + renderBlock(record, options.fields));
}

/**
 * A change (`release`, `variables set`, `runs cancel`): the record plus
 * `changed` (and `next`) in JSON; one line saying what is true now, the URL
 * and `Next:` for a person.
 */
export function emitChange(
  record: Record<string, unknown>,
  options: { changed: boolean; message: string; url?: string | null; next?: string[] }
): void {
  claim();
  const next = options.next ?? [];
  if (state.json) {
    writeStdout(
      document({ ...record, changed: options.changed, ...(next.length ? { next } : {}) })
    );
    return;
  }
  const lines = [`${options.changed ? pc.green('✓') : pc.dim('=')} ${options.message}`];
  if (options.url) lines.push(`  ${options.url}`);
  writeStdout(`${lines.join('\n')}\n${nextLine(next)}`);
}

/**
 * Something started or followed (`run`, `eval`, `promote`): the record with
 * its status. When it is not final (`--no-wait`, or the wait ran out), `next`
 * holds the command that follows it, and a timeout exits 3.
 */
export function emitStarted(
  record: Record<string, unknown>,
  options: {
    next?: string[];
    timedOut?: boolean;
    human?: (record: Record<string, unknown>) => string;
  } = {}
): void {
  const next = options.next ?? [];
  const value = next.length ? { ...record, next } : record;
  if (options.timedOut) setExitCode(3);
  emit(value, options.human ? (v) => options.human!(v as Record<string, unknown>) : undefined);
}

/** Content (`docs read`, `completion`, logs): as is; wrapped as `{ content }` only with an explicit `--json`. */
export function emitContent(text: string, jsonValue?: unknown): void {
  claim();
  if (state.explicitJson) writeStdout(document(jsonValue ?? { content: text }));
  else writeStdout(text);
}

/** One JSON object per line (`dev`, `run --jsonl`): may be called many times. */
export function emitLine(value: unknown): void {
  state.emitted = true;
  writeStdout(`${JSON.stringify(value)}\n`);
}

/**
 * Progress on stderr. Silent with `-q`, and in JSON mode unless stderr is a
 * terminal. Never on stdout.
 */
export function progress(message: string): void {
  if (ndjsonProgress) return progressEvent('note', { message });
  if (state.quiet || !stderrOpen()) return;
  writeStderr(`${pc.dim(message)}\n`);
}

/**
 * A warning: in JSON mode an entry of the document's `warnings` (and a line on
 * stderr only when it is a terminal); for a person a line on stderr, shown
 * with `-q` too. `code` is a stable snake_case word scripts may branch on.
 */
export function warning(code: string, message: string): void {
  const w = { code, message };
  state.warnings.push(w);
  if (stderrOpen()) {
    delivered.add(w);
    writeStderr(`${pc.yellow('!')} ${message}\n`);
  }
}

/**
 * A warning that must be seen before the command does its work: said at once also where stderr is no
 * terminal (a CI log), as the `waiting:` lines are, and in the document's `warnings` like every other.
 */
export function warningFirst(code: string, message: string): void {
  warning(code, message);
  if (ndjsonProgress) progressEvent('note', { message });
  else if (!stderrOpen() && !state.quiet) (directStderr ?? writeStderr)(`warning: ${message}\n`);
}

/**
 * Whether a write to stderr was taken as a warning: in JSON mode while stderr
 * is not a terminal, nothing goes there, and any line that still tries to
 * (old library code, `console.error`) is kept in `warnings` with code `note`.
 */
export function strayStderr(chunk: string | Uint8Array): boolean {
  if (!state.json || state.stderrIsTTY) return false;
  const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
  // eslint-disable-next-line no-control-regex
  const plain = text.replace(/\x1b\[[0-9;?]*[A-Za-z]|\r/g, '');
  for (const line of plain.split('\n')) {
    const message = line.replace(/^\s*[!✗✓ℹ]\s+/, '').trim();
    if (message) state.warnings.push({ code: 'note', message });
  }
  return true;
}

let statusShown = false;
/** One updating line while waiting: only on a terminal, never with `-q`. */
export function waitingLine(message: string): void {
  if (ndjsonProgress || state.quiet || !state.stderrIsTTY) return;
  statusShown = true;
  // One row: what wraps stays behind, because only the last row is cleared.
  const width = (process.stderr.columns || Infinity) - 1;
  const line = message.length > width ? `${message.slice(0, width - 1)}…` : message;
  writeStderr(`\r\x1b[2K${pc.dim(line)}`);
}

/** A wait this long without a terminal says it is still waiting; then again every PIPED_WAIT_EVERY_MS. */
export const PIPED_WAIT_AFTER_MS = 10_000;
export const PIPED_WAIT_EVERY_MS = 30_000;

/**
 * One plain line on stderr while a long wait runs and stderr is not a terminal (an agent's tool reads
 * it): `waiting: <message>`. The one exception to "stderr is silent unless a terminal" (F11): an agent
 * with a short tool window otherwise sees nothing for minutes. Never with `-q`; stdout is untouched.
 */
export function pipedWaitLine(message: string): void {
  if (ndjsonProgress) return progressEvent('waiting', { message });
  if (state.quiet || state.stderrIsTTY) return;
  (directStderr ?? writeStderr)(`waiting: ${message}\n`);
}

/**
 * A piped `waiting:` line written at once, not on the wait cadence: the command started something that
 * outlives it (an experiment), and an agent's shell that stops the command at its own timeout must still
 * know its id. Counts as the clock's last line (dogfood R9 B2: an eval killed 30s after it started its
 * experiment never said which one).
 */
export function pipedNowLine(message: string, clock?: PipedClock, now: () => number = Date.now) {
  if (ndjsonProgress || state.quiet || state.stderrIsTTY) return;
  pipedWaitLine(message);
  if (clock) clock.last = now() - clock.started;
}

/** What to say when the command is stopped (Ctrl-C, SIGTERM): what keeps running and how to follow it. */
let interruptNote: string | null = null;
export function setInterruptNote(note: string | null): void {
  interruptNote = note;
}
export function takeInterruptNote(): string | null {
  const note = interruptNote;
  interruptNote = null;
  return note;
}

/** What a command that runs until it is stopped does on Ctrl-C or SIGTERM, instead of the exit at once. */
let interruptHandler: (() => void) | null = null;
export function setInterruptHandler(handler: (() => void) | null): void {
  interruptHandler = handler;
}
/** Taken once: a second Ctrl-C, while the command closes, exits at once. */
export function takeInterruptHandler(): (() => void) | null {
  const handler = interruptHandler;
  interruptHandler = null;
  return handler;
}

/** The stderr write that skips the stray-line guard (set by the kernel while a command runs). */
let directStderr: ((text: string) => void) | null = null;
export function setDirectStderr(write: ((text: string) => void) | null): void {
  directStderr = write;
}

/**
 * Whether a wait that has run `elapsedMs` and last wrote a piped line at `lastMs` (null: none yet) writes
 * one now: after PIPED_WAIT_AFTER_MS, then every PIPED_WAIT_EVERY_MS.
 */
export function pipedWaitDue(elapsedMs: number, lastMs: number | null): boolean {
  return lastMs === null
    ? elapsedMs >= PIPED_WAIT_AFTER_MS
    : elapsedMs - lastMs >= PIPED_WAIT_EVERY_MS;
}

/**
 * The piped wait cadence of a command with several long phases in a row (eval: build the draft,
 * upload the examples, start the experiment, wait for it). Shared by its waits, the first line comes
 * 10s after the command started and the next every 30s, whichever phase is running; without it each
 * phase restarted the 10s of silence, so a run of phases said nothing for minutes (dogfood R6 #39).
 */
export interface PipedClock {
  /** When the command started (ms). */
  started: number;
  /** When the last piped line went out, in ms since `started` (null: none yet). */
  last: number | null;
}

export function newPipedClock(now: () => number = Date.now): PipedClock {
  return { started: now(), last: null };
}

/**
 * While `work` runs (one long request, such as the draft build), the piped wait line every so often;
 * `describe` says what it waits for (with the time this phase has run). On a terminal the progress
 * line before it is enough. `clock` shares the cadence with the other phases of the command.
 */
export async function withPipedWait<T>(
  work: Promise<T>,
  describe: (elapsedMs: number) => string,
  now: () => number = Date.now,
  clock?: PipedClock
): Promise<T> {
  reportedWaits++;
  if (!ndjsonProgress && (state.quiet || state.stderrIsTTY))
    return work.finally(() => void reportedWaits--);
  const started = now();
  const cadence = clock ?? { started, last: null };
  const tick = () => {
    const at = now();
    const sinceStart = at - cadence.started;
    if (!pipedWaitDue(sinceStart, cadence.last)) return;
    cadence.last = sinceStart;
    pipedWaitLine(describe(at - started));
  };
  const timer = setInterval(tick, 1000);
  try {
    return await work;
  } finally {
    clearInterval(timer);
    reportedWaits--;
  }
}

/** How many `withPipedWait` run now: they already say what the command waits for. */
let reportedWaits = 0;
/** The requests without an answer so far, oldest first: the server each went to, and when (ms). */
const unanswered = new Set<{ origin: string; sendsFile: boolean; since: number }>();
let unansweredTimer: ReturnType<typeof setInterval> | null = null;
/** When a request last said it is still waiting (ms). */
let unansweredSaid: number | null = null;

function sayUnanswered(): void {
  const [oldest] = unanswered;
  if (!oldest || reportedWaits > 0) return;
  const now = Date.now();
  const elapsed = now - oldest.since;
  if (elapsed < PIPED_WAIT_AFTER_MS) return;
  const seconds = Math.round(elapsed / 1000);
  const line = oldest.sendsFile
    ? `sending a file to ${oldest.origin}, not confirmed yet after ${seconds}s (Ctrl+C stops)`
    : `no answer yet from ${oldest.origin} after ${seconds}s (Ctrl+C stops waiting)`;
  waitingLine(line);
  if (unansweredSaid !== null && now - unansweredSaid < PIPED_WAIT_EVERY_MS) return;
  unansweredSaid = now;
  pipedWaitLine(line);
}

/**
 * One request to `url`. A server that takes the connection and does not answer would leave the command
 * silent for minutes, so after 10s this says which server it waits for and how to stop: the updating line
 * on a terminal, else a `waiting:` line, again every 30s. Requests at the same time share one line, and
 * a `withPipedWait` around them speaks instead. A large file takes longer than 10s to send, so a request
 * with one (a body that is not text) does not blame the server. Only the origin is named: a storage URL holds a signature.
 */
export async function sayingWhenUnanswered<T>(
  url: string | URL,
  body: unknown,
  request: () => Promise<T>
): Promise<T> {
  const sendsFile = body != null && typeof body !== 'string';
  const entry = { origin: new URL(url).origin, sendsFile, since: Date.now() };
  unanswered.add(entry);
  if (!unansweredTimer) {
    unansweredTimer = setInterval(sayUnanswered, 1000);
    unansweredTimer.unref?.();
  }
  try {
    return await request();
  } finally {
    unanswered.delete(entry);
    if (Date.now() - entry.since >= PIPED_WAIT_AFTER_MS) clearWaitingLine();
    if (unanswered.size === 0) {
      clearInterval(unansweredTimer);
      unansweredTimer = null;
      unansweredSaid = null;
    }
  }
}

/** Clear the waiting line (call before printing the result). */
export function clearWaitingLine(): void {
  if (!statusShown) return;
  statusShown = false;
  writeStderr('\r\x1b[2K');
}

/**
 * `null`, never missing (CLI_SPEC 4.4): a copy of `record` where every key of
 * `keys` is present, `null` when it had no value.
 */
export function withNulls<K extends string>(
  record: Record<string, unknown> | null | undefined,
  keys: readonly K[]
): Record<K, unknown> & Record<string, unknown> {
  const out: Record<string, unknown> = { ...record };
  for (const key of keys) if (out[key] === undefined) out[key] = null;
  return out as Record<K, unknown> & Record<string, unknown>;
}

/**
 * Print a CliError: the envelope (with `warnings`) on stdout in JSON mode, plus
 * the one human line on stderr when stderr is a terminal.
 */
export function printError(err: CliError): void {
  const next = scopedNext(err.next);
  clearWaitingLine();
  if (state.json) {
    const envelope = err.toEnvelope();
    writeStdout(document({ ...envelope, error: { ...envelope.error, next } }));
    if (state.stderrIsTTY) writeStderr(`${pc.red('✗')} ${err.message}\n`);
    return;
  }
  let text = `${pc.red('✗')} ${err.message}\n  ${err.hint}\n`;
  if (err.detail) text += err.detail.endsWith('\n') ? err.detail : `${err.detail}\n`;
  // An issue about the whole request that only repeats the message adds nothing for a person.
  const issues = err.issues.filter(
    ({ field, message }) =>
      !((!field || field === '<root>') && (message === err.message || err.code === 'key_rejected'))
  );
  if (issues.length)
    text += issues.map((i) => `  ${pc.dim(i.field ?? '-')}  ${i.message}`).join('\n') + '\n';
  if (next.length) text += `  ${pc.dim('Next:')} ${next.join('   ')}\n`;
  // A server fault asks the reader to report the request id: show it.
  if (err.requestId && (err.status ?? 0) >= 500)
    text += `  ${pc.dim('Request id:')} ${err.requestId}\n`;
  if (err.code === 'confirmation_required' && err.data.plan)
    text = `${renderPlan(err.data.plan)}${text}`;
  writeStderr(text);
}

/**
 * A plan (confirmation, `--dry-run`) for a person. `pending` (field name to words) says why a field is
 * still null, such as a commit the command makes later: those words stand in for the bare `-`.
 */
export function renderPlan(plan: unknown): string {
  if (!plan || typeof plan !== 'object') return '';
  const record = plan as Record<string, unknown>;
  const summary = typeof record.summary === 'string' ? `${pc.bold(record.summary)}\n` : '';
  const pending =
    record.pending && typeof record.pending === 'object'
      ? (record.pending as Record<string, unknown>)
      : {};
  const rest = Object.fromEntries(
    Object.entries(record)
      .filter(([k]) => k !== 'summary' && k !== 'pending')
      .map(([k, v]) => [
        k,
        (v === null || v === undefined) && typeof pending[k] === 'string'
          ? pending[k]
          : (namedList(v) ?? v),
      ])
  );
  return summary + (Object.keys(rest).length ? renderBlock(rest) : '');
}

/**
 * A list of named records (the automations of a release plan) as one line a person reads,
 * `employee-note (agent, new), pass-through (workflow, removed)`, instead of a JSON object per item.
 * Its words are the string fields and the flags that are true; `added` reads as `new`, and `changed`
 * is left out when `new` or `removed` already says it.
 */
export function namedList(value: unknown): string | null {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every(
      (item) =>
        !!item && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string'
    )
  )
    return null;
  return value
    .map((item) => {
      const { name, ...rest } = item as Record<string, unknown>;
      const said = rest.added === true || rest.removed === true;
      const words = Object.entries(rest).flatMap(([key, v]) => {
        if (typeof v === 'string') return [v];
        if (v !== true || (key === 'changed' && said)) return [];
        return [key === 'added' ? 'new' : key];
      });
      return words.length ? `${String(name)} (${words.join(', ')})` : String(name);
    })
    .join(', ');
}
