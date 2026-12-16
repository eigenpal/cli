/**
 * `defineCommand` and the flags every lane shares (CLI_SPEC section 2 tables).
 * Use the shared constants instead of declaring `--dry-run`, `--limit` and the
 * like yourself, so a flag has one name and one meaning across the CLI.
 */
import { notImplemented } from './errors';
import type { CommandDef, FlagDef, HandlerContext, Lane } from './types';

/** Identity with type checking; the table lives in `src/commands-v1`. */
export function defineCommand(def: CommandDef): CommandDef {
  return def;
}

/** The handler of a command its lane has not built yet: exit 1, `not_implemented`. */
export function pending(lane: Lane): (ctx: HandlerContext) => never {
  return (ctx) => {
    throw notImplemented(ctx.command.path, lane);
  };
}

/** Global flags: valid on every command, added by the kernel. Never declare them on a command. */
export const GLOBAL_FLAGS: readonly FlagDef[] = [
  {
    name: 'json',
    type: 'boolean',
    summary:
      'One JSON document on stdout, warnings inside it (automatic when piped); --no-json for human output',
  },
  { name: 'yes', short: 'y', type: 'boolean', summary: 'Answer yes to the confirmation' },
  {
    name: 'quiet',
    short: 'q',
    type: 'boolean',
    summary: 'No progress on stderr; results and errors still print',
  },
  { name: 'project', type: 'string', value: '<slug>', summary: 'The project to act on' },
  {
    name: 'env',
    type: 'string',
    value: '<name>',
    summary: 'The environment to act on (dev, staging, prod); also EIGENPAL_ENV',
  },
  { name: 'profile', type: 'string', value: '<name>', summary: 'The saved sign-in to use' },
  { name: 'base-url', type: 'string', value: '<url>', summary: 'The server, for one command' },
];

/** Names no command may declare itself (the contract test checks). */
export const RESERVED_FLAG_NAMES = new Set([...GLOBAL_FLAGS.map((f) => f.name), 'help', 'no-json']);

export const DRY_RUN: FlagDef = {
  name: 'dry-run',
  type: 'boolean',
  summary: 'Show the plan, change nothing, exit 0',
};

/**
 * `--wait` / `--no-wait` on a command that waits by default (`run`, `eval`,
 * `release`, `rollback`, `runs rerun`). Help shows `--no-wait`; the handler
 * reads `flags.wait` (true unless `--no-wait`).
 */
export const NO_WAIT: FlagDef = {
  name: 'wait',
  type: 'boolean',
  default: true,
  summary: 'Return as soon as it is started (--no-wait)',
};

/**
 * `--wait` / `--no-wait` on a command that does not wait by default
 * (`promote`, `runs get`, `experiments get`, `datasets reviews get`).
 */
export const WAIT: FlagDef = {
  name: 'wait',
  type: 'boolean',
  default: false,
  summary: 'Follow it to its end',
};

export const TIMEOUT: FlagDef = {
  name: 'timeout',
  type: 'duration',
  value: '<duration>',
  summary: 'How long to wait, with its unit: 90s, 10m, 2h (default 30m), then exit 3',
};

export const LIMIT: FlagDef = {
  name: 'limit',
  type: 'number',
  value: '<n>',
  summary: 'How many items (default 30, at most 100)',
};
export const CURSOR: FlagDef = {
  name: 'cursor',
  type: 'string',
  value: '<token>',
  summary: 'Continue a list where the last page ended',
};
export const ALL: FlagDef = {
  name: 'all',
  type: 'boolean',
  summary: 'Follow every page (up to 10,000 items)',
};
/** `--limit`, `--cursor`, `--all`: every `list` (CLI_SPEC section 6). */
export const LIST_FLAGS: readonly FlagDef[] = [LIMIT, CURSOR, ALL];

export function outFlag(summary = 'Where to write: a file, a folder, or - for stdout'): FlagDef {
  return { name: 'out', type: 'string', value: '<path>', summary };
}

/** `--automation <name|id>`: the filter on lists. */
export const AUTOMATION_FILTER: FlagDef = {
  name: 'automation',
  type: 'string',
  value: '<name|id>',
  summary: 'Only this automation, by name or id',
};
