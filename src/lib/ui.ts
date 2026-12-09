/**
 * Shared CLI UI helpers — colors + status icons + tables + --json toggle.
 *
 * Backed by picocolors, which auto-detects `NO_COLOR`, `FORCE_COLOR`, and
 * non-TTY stdout. Anything we colorize is safe to pipe / redirect.
 *
 * Two surfaces:
 * 1. `ui.{ok,err,warn,info,dim,bold}(text)` — inline color, returns the
 *    string so it can be embedded in `console.log` calls.
 * 2. `success/error/info/warn(message)` — full-line print with a leading
 *    status icon (`✓` / `✗` / `ℹ` / `!`). Use these for command outcomes.
 *
 * Stream convention: stdout is for *data* (JSON, table rows, file contents);
 * stderr is for *status* (success / info / warn / error chrome). This keeps
 * `eigenpal foo --json | jq .` clean even when a success line gets printed.
 * `--quiet` / `-q` (set via `setQuiet(true)` from `cli.ts`) silences the
 * status helpers (`success`, `info`, `dim`); `error` and `warn` always fire,
 * and stdout (data) is never touched.
 *
 * `--json` mode (set via `setJsonMode(true)` from the `preAction` hook in
 * `cli.ts`) goes further: every stderr helper except `error` is silent, so
 * `cmd --json 2>&1 | jq` parses even with merged streams. Errors stay human
 * text on stderr with a non-zero exit (gh parity).
 *
 * Color: picocolors auto-disables on `NO_COLOR=1`, `FORCE_COLOR=0`, or
 * non-TTY stdout. Set the env var to disable; we don't ship a `--no-color`
 * CLI flag because it would just be a verbose alias for the env.
 */

import pc from 'picocolors';

export { pc };

export const ui = {
  ok: pc.green,
  err: pc.red,
  warn: pc.yellow,
  info: pc.cyan,
  dim: pc.dim,
  bold: pc.bold,
};

// Module-level flag toggled by `setQuiet(true)` from `cli.ts` before
// `program.parseAsync` runs. Read lazily inside helpers so commands picked
// up after the flag is set behave correctly. Only `success` / `info` / `dim`
// honor it — `error` / `warn` are too important to ever silence, and JSON
// (stdout) is never silenced regardless.
let quietMode = false;

export function setQuiet(value: boolean): void {
  quietMode = value;
}

// `--json` pipe-safety. Enabled centrally from the `preAction` hook in
// `cli.ts` whenever the invoked command carries `--json`: stdout must stay
// pure JSON even when the caller merges streams (`2>&1 | jq`). While active,
// every stderr status helper EXCEPT `error` is silent — spinners, success
// ticks, info/dim lines, hints, and warnings would otherwise interleave the
// JSON. `error` stays loud: a failing command must still say why on stderr
// (gh parity — `gh --json` errors are human text on stderr, exit non-zero).
// Tests reset with `setJsonMode(false)` between cases.
let jsonMode = false;

export function setJsonMode(value: boolean): void {
  jsonMode = value;
}

export function success(message: string): void {
  if (quietMode || jsonMode) return;
  process.stderr.write(`${pc.green('✓')} ${message}\n`);
}

export function error(message: string): void {
  process.stderr.write(`${pc.red('✗')} ${message}\n`);
}

export function info(message: string): void {
  if (quietMode || jsonMode) return;
  process.stderr.write(`${pc.cyan('ℹ')} ${message}\n`);
}

export function warn(message: string): void {
  if (jsonMode) return;
  process.stderr.write(`${pc.yellow('!')} ${message}\n`);
}

export function dim(message: string): void {
  if (quietMode || jsonMode) return;
  process.stderr.write(`${pc.dim(message)}\n`);
}

/** A status line with no icon (layout, indented detail). Silent in --quiet and --json. */
export function line(message = ''): void {
  if (quietMode || jsonMode) return;
  process.stderr.write(`${message}\n`);
}
