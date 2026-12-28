/**
 * The declarative command table of CLI 1.0. Every command is one
 * `defineCommand({ ... })` value; the kernel turns the table into the parser,
 * `--help`, `--help --json`, shell completion and the docs pages.
 * Guide for lanes: ./KERNEL.md.
 */

/** Exit codes, the same for every command (CLI_SPEC section 5). */
export type ExitCode = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 130;

/** The lane that owns a command's handler (CLI_SPEC section 13). */
export type Lane = 'K' | 'P' | 'R' | 'L' | 'O' | 'D';

/** The three groups of `eigenpal --help` (CLI_SPEC section 2). */
export type CommandGroup = 'project' | 'records' | 'organization';

/** Confirmation class (CLI_SPEC section 7). */
export type ConfirmClass = 'read' | 'reversible' | 'consequential';

/**
 * - `boolean`: a bare flag. Every boolean accepts both `--<name>` and
 *   `--no-<name>` (CLI_SPEC 3); never declare a `no-` name. Set `default`:
 *   help shows the form that changes it (`default: true` shows `--no-<name>`).
 *   The handler reads `flags.<name>`: the default, or what was passed.
 * - `string`: takes a value. `@path` and `-` are read by the handler with `readValue`.
 * - `number`: a whole number, refused with `invalid_value` otherwise.
 * - `duration`: `90s`, `10m`, `2h`, `7d` (also `500ms`); the handler gets milliseconds.
 */
export type FlagType = 'boolean' | 'string' | 'number' | 'duration';

export interface FlagDef {
  /** Long name without dashes, kebab case: `dry-run`, `wait`, `automation`. Never `no-...`. */
  name: string;
  /** One letter, only for the global `-y`, `-q`. */
  short?: string;
  type: FlagType;
  /** Placeholder shown in help: `<path|->`. Default `<name>`. */
  value?: string;
  /** One line for help. */
  summary: string;
  choices?: readonly string[];
  /** May be given more than once; the handler gets an array. */
  repeatable?: boolean;
  required?: boolean;
  default?: string | number | boolean;
  /** Hidden from help and completion (kept parseable). */
  hidden?: boolean;
}

export interface ArgDef {
  /** kebab case; the handler reads `args.<camelCase>`. */
  name: string;
  summary: string;
  required?: boolean;
  /** Takes the rest of the positional arguments (an array). */
  variadic?: boolean;
}

/** What a handler receives. */
export interface HandlerContext {
  /** The command being run. */
  command: CommandDef;
  /** Positional arguments by camelCase name; variadic ones are arrays. */
  args: Record<string, string | string[] | undefined>;
  /**
   * Flags by camelCase name, the command's own and the global ones
   * (`json`, `yes`, `quiet`, `project`, `env`, `profile`, `baseUrl`).
   * Types follow the declaration (see `FlagType`).
   */
  flags: Record<string, unknown>;
  /** The global flags, typed. */
  global: GlobalFlags;
  /** The invocation's tokens after `eigenpal` (for `next` commands that repeat it). */
  argv?: string[];
}

export interface GlobalFlags {
  /** `true` for `--json`, `false` for `--no-json`, undefined when neither. */
  json?: boolean;
  yes: boolean;
  quiet: boolean;
  project?: string;
  env?: string;
  profile?: string;
  baseUrl?: string;
}

/**
 * The SDK link of a command (SDK_GEN_DECISION section 3.1): the route it is,
 * or why it has none. `scripts/sdk-gen` joins it with the OpenAPI document and
 * emits the method of the same name in both SDKs; the parity tests hold the
 * command, both SDK methods and the route together.
 */
export type SdkLink =
  | {
      /** operationId of the route this command is. The SDK method named after the command calls it. */
      op: string;
      /** Other operations the handler calls (lookups, follow-ups, polls). Not public methods. */
      also?: string[];
      /** The body is hand-written in both SDKs (files, composites, waits on several calls). */
      custom?: true;
      /** Path param -> SDK positional, only where the order rule cannot decide. */
      params?: Record<string, string>;
      /** SDK option name -> wire name, where a flag and a route parameter differ. */
      options?: Record<string, string>;
      /** What the SDK method does, where it does not do quite what the command does. */
      summary?: string;
    }
  | {
      /** No route of its own (it works on this machine). The reason, one sentence. */
      local: string;
      /** Operations it still reads (for the fake server's parity check). */
      also?: string[];
    };

export interface CommandDef {
  /** Space-separated words: `runs list`, `datasets reviews create`, `status`. */
  path: string;
  lane: Lane;
  group: CommandGroup;
  /** One sentence: what it does and what it does not touch. */
  summary: string;
  /** Optional second paragraph for `--help` (keep it to a few lines). */
  description?: string;
  /** Overrides the generated synopsis after the path, e.g. `<automation>[@<version>] [file]`. */
  usage?: string;
  args?: ArgDef[];
  /** The command's own flags. Never `json`, `yes`, `base-url` (global). */
  flags?: FlagDef[];
  /** Three to five working commands, the most common first. */
  examples: string[];
  /** The JSON keys of the result, in order: `['id', 'status', 'steps[]', 'url']`. */
  result: string[];
  /** Only the exit codes this command can return, each with what to do. */
  exitCodes: Partial<Record<ExitCode, string>>;
  confirm: ConfirmClass;
  /** The route this command is, for the SDKs (required; see `SdkLink`). */
  sdk: SdkLink;
  /** Output is content, not a record (CLI_SPEC 4.2): printed as is unless `--json` is passed. */
  content?: boolean;
  hidden?: boolean;
  /** Other words for the same command (only `list` for `ls`). */
  aliases?: string[];
  seeAlso?: string[];
  /**
   * The work. Call `emit*` from `../kernel` to print the result, or return a
   * value and the kernel emits it. Throw `CliError` for failures.
   */
  handler: (ctx: HandlerContext) => Promise<unknown> | unknown;
}
