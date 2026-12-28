/**
 * The kernel's entry point: route argv to a command of the table, parse its
 * arguments and flags (commander, one leaf at a time), print help, run the
 * handler, and print every failure through the error catalog.
 */
import { Command, CommanderError, InvalidArgumentError, Option } from 'commander';
import { relative } from 'node:path';
import { getProcessEnv } from '../env';
import { setRegistrySignIn } from '../lib/package-registry';
import {
  fetchServerVersion,
  nodeWarning,
  resetSeenServerVersion,
  seenServerVersion,
  versionWarning,
  warningDue,
} from '../lib/server-version';
import { setStudioOrganization } from '../lib/studio-url';
import { CLI_VERSION } from '../lib/telemetry';
import { setJsonMode as setLegacyJsonMode, setQuiet as setLegacyQuiet } from '../lib/ui';
import { signInOf } from './context';
import { linkedFoldersBelow, resetInvocationCwd } from './cwd';
import { GLOBAL_FLAGS } from './define';
import { CliError, toCliError } from './errors';
import { helpDocument, renderCommandHelp, renderGroupHelp, renderRootHelp } from './help';
import {
  commandLine,
  excessArgumentsError,
  misplacedVerbError,
  misplacedWordError,
  unknownCommandError,
  unknownFlagError,
} from './hints';
import {
  cliVersionWarning,
  emit,
  flushWarnings,
  outputState,
  printError,
  resetOutput,
  setDirectStderr,
  strayStderr,
  warning,
  writeStderr,
  writeStdout,
} from './output';
import { setTerminal, terminal, type Terminal } from './terminal';
import { writeTrace } from './trace';
import { allFlags, buildTree, camel, childFor, leaves, synopsis, type TreeNode } from './tree';
import type { CommandDef, FlagDef, GlobalFlags, HandlerContext } from './types';
import { parseDuration } from './values';

export interface RunOptions {
  /** The command table (default: the CLI's). */
  commands?: readonly CommandDef[];
  /** Which streams are terminals (default: the process's). */
  terminal?: Terminal;
}

const GLOBAL_VALUE_FLAGS = new Set(
  GLOBAL_FLAGS.filter((f) => f.type !== 'boolean').map((f) => `--${f.name}`)
);

/** The tokens before a bare `--` (after it everything is an argument). */
function beforeSeparator(tokens: string[]): string[] {
  const i = tokens.indexOf('--');
  return i === -1 ? tokens : tokens.slice(0, i);
}

/** Leading words, skipping flags (and the values of global value flags) placed before the command. */
function splitWords(tokens: string[]): { words: string[]; leading: string[]; afterWords: number } {
  const leading: string[] = [];
  let i = 0;
  while (i < tokens.length && tokens[i]!.startsWith('-') && tokens[i] !== '--') {
    leading.push(tokens[i]!);
    if (GLOBAL_VALUE_FLAGS.has(tokens[i]!) && i + 1 < tokens.length) leading.push(tokens[++i]!);
    i++;
  }
  const words: string[] = [];
  while (i < tokens.length && !tokens[i]!.startsWith('-')) words.push(tokens[i++]!);
  return { words, leading, afterWords: i };
}

export function jsonFlagOf(tokens: string[]): boolean | undefined {
  let value: boolean | undefined;
  for (const t of beforeSeparator(tokens)) {
    if (t === '--json') value = true;
    if (t === '--no-json') value = false;
  }
  return value;
}

/** JSON mode (CLI_SPEC 4.2). */
export function jsonModeFor(
  explicit: boolean | undefined,
  content: boolean,
  stdoutIsTTY: boolean
): boolean {
  if (explicit !== undefined) return explicit;
  if (content) return false;
  const env = getProcessEnv().EIGENPAL_OUTPUT?.toLowerCase();
  if (env === 'human') return false;
  if (env === 'json') return true;
  return !stdoutIsTTY;
}

function flagOption(flag: FlagDef, negative = false): Option {
  if (flag.type === 'boolean') {
    const long = negative ? `--no-${flag.name}` : `--${flag.name}`;
    return new Option(flag.short && !negative ? `-${flag.short}, ${long}` : long, flag.summary);
  }
  const option = new Option(`--${flag.name} <value>`, flag.summary);
  if (flag.choices) option.choices(flag.choices as string[]);
  const parse = (value: string): unknown => {
    if (flag.type === 'number') {
      if (!/^-?\d+(\.\d+)?$/.test(value))
        throw new InvalidArgumentError(`--${flag.name} takes a number, not "${value}".`);
      return Number(value);
    }
    if (flag.type === 'duration') {
      try {
        return parseDuration(value);
      } catch {
        throw new InvalidArgumentError(
          /^\d+(\.\d+)?$/.test(value.trim())
            ? `--${flag.name} takes a duration with its unit: ${value.trim()}s, ${value.trim()}m or ${value.trim()}h, not "${value}".`
            : `--${flag.name} takes a duration like 90s, 10m or 2h, not "${value}".`
        );
      }
    }
    return value;
  };
  if (flag.repeatable)
    option.argParser((value: string, previous: unknown[] | undefined) => [
      ...(previous ?? []),
      parse(value),
    ]);
  else if (flag.type !== 'string' || !flag.choices)
    option.argParser((value: string) => parse(value));
  if (flag.required) option.makeOptionMandatory();
  return option;
}

function leafCommand(def: CommandDef): Command {
  const cmd = new Command(def.path.split(' ').at(-1)!);
  cmd.exitOverride();
  cmd.configureOutput({ writeOut: () => {}, writeErr: () => {}, outputError: () => {} });
  cmd.helpOption(false);
  cmd.allowExcessArguments(false);
  for (const arg of def.args ?? [])
    cmd.argument(
      arg.required
        ? `<${arg.name}${arg.variadic ? '...' : ''}>`
        : `[${arg.name}${arg.variadic ? '...' : ''}]`,
      arg.summary
    );
  for (const flag of allFlags(def)) {
    cmd.addOption(flagOption(flag));
    if (flag.type === 'boolean') cmd.addOption(flagOption(flag, true).hideHelp());
  }
  cmd.action(() => {});
  return cmd;
}

function commanderError(
  err: CommanderError,
  def: CommandDef,
  commands: readonly CommandDef[],
  rest: string[]
): CliError {
  const usage = `Usage: eigenpal ${def.path}${synopsis(def) ? ` ${synopsis(def)}` : ''}. See \`eigenpal ${def.path} --help\`.`;
  const text = err.message.replace(/^error:\s*/, '');
  switch (err.code) {
    case 'commander.unknownOption': {
      const flag = /'([^']+)'/.exec(text)?.[1] ?? text;
      return unknownFlagError(commands, def, flag, rest);
    }
    case 'commander.excessArguments':
      return (
        excessArgumentsError(def, rest) ??
        new CliError('usage', `Too many arguments for \`eigenpal ${def.path}\`.`, { hint: usage })
      );
    case 'commander.missingArgument': {
      const name = /'([^']+)'/.exec(text)?.[1] ?? 'an argument';
      return new CliError('missing_argument', `\`eigenpal ${def.path}\` needs <${name}>.`, {
        hint: usage,
      });
    }
    case 'commander.optionMissingArgument':
    case 'commander.missingMandatoryOptionValue': {
      const flag = /'([^']+)'/.exec(text)?.[1] ?? 'a flag';
      return new CliError(
        'missing_argument',
        `\`eigenpal ${def.path}\` needs ${flag.replace(/ <value>$/, ' <value>')}.`,
        { hint: usage }
      );
    }
    case 'commander.invalidArgument':
      return new CliError('invalid_value', text.replace(/^option '([^']+)' argument /, '$1: '), {
        hint: usage,
      });
    default:
      return new CliError('usage', text, { hint: usage });
  }
}

interface Parsed {
  args: Record<string, string | string[] | undefined>;
  flags: Record<string, unknown>;
  global: GlobalFlags;
}

/** The first flag in `rest` the command does not declare, if any. */
function firstUnknownFlag(def: CommandDef, rest: string[]): string | undefined {
  const names = new Set<string>();
  for (const f of allFlags(def)) {
    names.add(`--${f.name}`);
    if (f.short) names.add(`-${f.short}`);
    if (f.type === 'boolean') names.add(`--no-${f.name}`);
  }
  for (const token of rest) {
    if (token === '--') return undefined;
    if (token.startsWith('-') && token !== '-' && !names.has(token.split('=')[0]!)) return token;
  }
  return undefined;
}

function parseLeaf(def: CommandDef, commands: readonly CommandDef[], rest: string[]): Parsed {
  const verb = misplacedVerbError(def, rest);
  if (verb) throw verb;
  const cmd = leafCommand(def);
  try {
    cmd.parse(rest, { from: 'user' });
  } catch (err) {
    if (err instanceof CommanderError) {
      // An unknown flag says more than the missing argument it caused.
      const unknown = firstUnknownFlag(def, rest);
      if (unknown) throw unknownFlagError(commands, def, unknown, rest);
      throw commanderError(err, def, commands, rest);
    }
    throw err;
  }
  const opts = cmd.opts() as Record<string, unknown>;
  const flags: Record<string, unknown> = {};
  for (const flag of allFlags(def)) {
    const key = camel(flag.name);
    flags[key] = opts[key] ?? flag.default ?? (flag.repeatable ? [] : undefined);
  }
  const args: Parsed['args'] = {};
  (def.args ?? []).forEach((arg, i) => {
    const value = cmd.processedArgs[i] as string | string[] | undefined;
    args[camel(arg.name)] = arg.variadic ? ((value as string[] | undefined) ?? []) : value;
  });
  const global: GlobalFlags = {
    json: opts.json as boolean | undefined,
    yes: opts.yes === true,
    quiet: opts.quiet === true,
    project: opts.project as string | undefined,
    // EIGENPAL_ENV is `--env` for a shell; an explicit --profile or --base-url picks the server instead.
    env:
      (opts.env as string | undefined) ??
      (opts.profile || opts.baseUrl ? undefined : getProcessEnv().EIGENPAL_ENV || undefined),
    profile: opts.profile as string | undefined,
    baseUrl: opts.baseUrl as string | undefined,
  };
  return { args, flags, global };
}

interface Outcome {
  exitCode: number;
  command: string | null;
  errorCode: string | null;
}

async function dispatch(tokens: string[], commands: readonly CommandDef[]): Promise<Outcome> {
  const tree = buildTree(commands);
  const front = beforeSeparator(tokens);
  const help = front.includes('--help') || front.includes('-h');
  const explicitJson = jsonFlagOf(tokens);
  const { words, leading, afterWords } = splitWords(tokens);
  const isTTY = terminal().stdoutIsTTY;

  // `eigenpal help [command...]` reads as `eigenpal [command...] --help`.
  if (words[0] === 'help')
    return dispatch([...tokens.filter((t) => t !== 'help'), '--help'], commands);

  let node: TreeNode = tree;
  let used = 0;
  for (const word of words) {
    if (node.command) break;
    const child = childFor(node, word);
    if (!child) break;
    node = child;
    used++;
  }

  const content = (text: string, doc?: unknown): Outcome => {
    resetOutput({ json: false, explicitJson: explicitJson === true, content: true });
    if (explicitJson === true && doc !== undefined)
      writeStdout(`${JSON.stringify(doc, null, 2)}\n`);
    else writeStdout(text);
    return { exitCode: 0, command: node.path.length ? node.path.join(' ') : null, errorCode: null };
  };

  const def = node.command;
  const versionAsked =
    (front.includes('--version') || front.includes('-v')) &&
    !(def && (def.path === 'release' || (def.flags ?? []).some((f) => f.name === 'version')));
  if (versionAsked && !help) {
    const report = await versionReport(tokens);
    const outcome = content(report.text, report.doc);
    if (report.warning && explicitJson !== true) writeStderr(`! ${report.warning}\n`);
    return outcome;
  }

  if (!def) {
    if (used < words.length)
      return fail(
        unknownCommandError(commands, [...tokens.slice(leading.length), ...leading]),
        explicitJson,
        isTTY,
        null
      );
    if (node === tree) {
      if (help && explicitJson === true) return content('', helpDocument(commands));
      return content(renderRootHelp(commands));
    }
    if (help && explicitJson === true) return content('', helpDocument(leaves(node)));
    return content(renderGroupHelp(node));
  }

  const path = def.path;
  const rest = [...tokens.slice(afterWords - (words.length - used)), ...leading];
  if (help) {
    if (explicitJson === true) {
      const doc = helpDocument([def]) as { commands: unknown[] };
      return content('', doc.commands[0]);
    }
    return content(renderCommandHelp(def));
  }

  const json = jsonModeFor(explicitJson, Boolean(def.content), isTTY);
  resetOutput({
    json,
    explicitJson: explicitJson === true,
    content: Boolean(def.content),
    stderrIsTTY: terminal().stderrIsTTY,
  });
  setLegacyJsonMode(json);

  try {
    const oldNode = nodeWarning();
    if (oldNode) warning('node_too_old', oldNode);
    const parsed = parseLeaf(def, commands, rest);
    resetOutput({
      json,
      explicitJson: explicitJson === true,
      content: Boolean(def.content),
      quiet: parsed.global.quiet,
      stderrIsTTY: terminal().stderrIsTTY,
      warnings: [...outputState().warnings],
    });
    setLegacyQuiet(parsed.global.quiet);
    const misplaced = misplacedWordError(def, parsed.args, parsed.flags, parsed.global, rest);
    if (misplaced) throw misplaced;
    setRegistrySignIn(() => signInOf(parsed.global));
    const ctx: HandlerContext = { command: def, ...parsed, argv: tokens };
    const result = await def.handler(ctx);
    if (result !== undefined && !outputState().emitted) emit(result);
    flushWarnings();
    warnVersionMismatch();
    return { exitCode: outputState().exitCode, command: path, errorCode: null };
  } catch (err) {
    if (isExitSignal(err)) throw err;
    const outcome = fail(
      withProjectNext(toCliError(err), tokens),
      explicitJson,
      isTTY,
      path,
      Boolean(def.content)
    );
    flushWarnings();
    warnVersionMismatch();
    return outcome;
  } finally {
    resetInvocationCwd();
  }
}

/** The value of a global flag (`--profile x` or `--profile=x`) before any `--`. */
function flagValue(tokens: string[], name: string): string | undefined {
  const front = beforeSeparator(tokens);
  for (let i = 0; i < front.length; i++) {
    if (front[i] === name) return front[i + 1];
    if (front[i]!.startsWith(`${name}=`)) return front[i]!.slice(name.length + 1);
  }
  return undefined;
}

/**
 * `eigenpal --version`: the CLI version, and with a sign-in also the version of its server
 * (asked with a short timeout) and the upgrade command when they do not match. Without a
 * sign-in it is the CLI version alone, as before.
 */
async function versionReport(
  tokens: string[]
): Promise<{ text: string; doc: unknown; warning: string | null }> {
  const signIn = signInOf({
    yes: false,
    quiet: false,
    profile: flagValue(tokens, '--profile'),
    baseUrl: flagValue(tokens, '--base-url'),
  });
  if (!signIn) return { text: `${CLI_VERSION}\n`, doc: { version: CLI_VERSION }, warning: null };
  const url = signIn.baseUrl;
  const { reachable, version } = await fetchServerVersion(url);
  const warning = version ? versionWarning(CLI_VERSION, version, url) : null;
  const server = !reachable
    ? `server unreachable (${url})`
    : version
      ? `server ${version} (${url})`
      : `server version unknown (${url})`;
  return {
    warning,
    text: `cli    ${CLI_VERSION}\n${server}\n`,
    doc: {
      version: CLI_VERSION,
      server: { version, url, reachable },
      cliVersionWarning: warning,
    },
  };
}

/**
 * After a command: a person whose CLI does not match the server it just talked to gets one
 * stderr line with the upgrade command, at most once a day per server. JSON documents carry
 * the same sentence as `cliVersionWarning` instead. Never fails the command.
 */
function warnVersionMismatch(): void {
  try {
    const seen = seenServerVersion();
    const warning = cliVersionWarning();
    if (!seen || !warning || outputState().json) return;
    if (warningDue(seen.baseUrl)) writeStderr(`! ${warning}\n`);
  } catch {
    // A version note is never worth a failed command.
  }
}

function fail(
  err: CliError,
  explicitJson: boolean | undefined,
  isTTY: boolean,
  command: string | null,
  content = false
): Outcome {
  const json = content
    ? explicitJson === true || jsonModeFor(explicitJson, false, isTTY)
    : jsonModeFor(explicitJson, false, isTTY);
  const state = outputState();
  resetOutput({
    json,
    explicitJson: explicitJson === true,
    quiet: state.quiet,
    stderrIsTTY: state.stderrIsTTY,
    warnings: [...state.warnings],
  });
  printError(err);
  return { exitCode: err.exitCode, command, errorCode: err.code };
}

/** A path as one shell word. */
function shellWord(path: string): string {
  return /^[\w./@+-]+$/.test(path) ? path : `'${path.replace(/'/g, `'\\''`)}'`;
}

/** At most this many `--project` commands in `next`. */
const PROJECT_NEXT = 5;

/**
 * An ambiguous automation name, or a project needed while several can be
 * opened: `next` is the same command once per project, with `--project`
 * (project_required: the first few, then `eigenpal clone <first>`).
 */
function withProjectNext(err: CliError, tokens: string[]): CliError {
  if (err.code === 'not_a_project') {
    // Not in a project folder, with clones below: cd into one first.
    const clones = linkedFoldersBelow().map(
      (dir) => `cd ${shellWord(relative(process.cwd(), dir) || '.')}`
    );
    return clones.length ? withNext(err, [...clones, ...err.next]) : err;
  }
  if (err.code !== 'ambiguous_project' && err.code !== 'project_required') return err;
  if (err.next.length) return err;
  const projects = Array.isArray(err.data.projects) ? (err.data.projects as string[]) : [];
  // Clones below this folder: the agent cds into one, the CLI never picks it.
  const clones =
    err.code === 'project_required'
      ? linkedFoldersBelow().map((dir) => `cd ${shellWord(relative(process.cwd(), dir) || '.')}`)
      : [];
  if (!projects.length && !clones.length) return err;
  const next =
    err.code === 'ambiguous_project'
      ? projects.map((project) => commandLine([...tokens, '--project', project]))
      : [
          ...clones,
          ...projects
            .slice(0, PROJECT_NEXT)
            .map((project) => commandLine([...tokens, '--project', project])),
          ...(projects.length && !clones.length ? [`eigenpal clone ${projects[0]}`] : []),
        ];
  return withNext(err, next);
}

function withNext(err: CliError, next: string[]): CliError {
  return new CliError(err.code, err.message, {
    hint: err.hint,
    next,
    issues: err.issues,
    status: err.status,
    requestId: err.requestId,
    docs: err.docs,
    data: err.data,
    cause: err.cause,
  });
}

/** A test's fake `process.exit` (see testing.ts): passes through untouched. */
function isExitSignal(err: unknown): boolean {
  return Boolean(
    err && typeof err === 'object' && (err as { exitSignal?: unknown }).exitSignal === true
  );
}

let defaultCommands: (() => readonly CommandDef[]) | undefined;

/** The table `runCli` uses when none is passed (set by `cli.ts`). */
export function setDefaultCommands(load: () => readonly CommandDef[]): void {
  defaultCommands = load;
}

/**
 * Run one invocation. Returns the exit code; never calls `process.exit`
 * (the bin does). With EIGENPAL_TRACE set, appends one JSON line.
 */
export async function runCli(tokens: string[], options: RunOptions = {}): Promise<number> {
  const started = Date.now();
  const commands = options.commands ?? defaultCommands?.() ?? [];
  setTerminal(options.terminal);
  resetOutput({});
  resetSeenServerVersion();
  setStudioOrganization(null);
  let stdoutBytes = 0;
  let stderrBytes = 0;
  const out = process.stdout.write.bind(process.stdout);
  const errWrite = process.stderr.write.bind(process.stderr);
  const originalLog = console.log;
  const originalError = console.error;
  const originalWarn = console.warn;
  process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    stdoutBytes += typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length;
    return (out as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    // JSON mode with stderr not a terminal: a stray line (old library code)
    // becomes a warning of the document instead of landing in front of it.
    if (strayStderr(chunk)) return true;
    stderrBytes += typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length;
    return (errWrite as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stderr.write;
  setDirectStderr((text) => {
    stderrBytes += Buffer.byteLength(text);
    (errWrite as (chunk: string) => boolean)(text);
  });
  console.log = (...args: unknown[]) => {
    process.stdout.write(
      `${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`
    );
  };
  console.error = console.warn = (...args: unknown[]) => {
    process.stderr.write(`${args.map((a) => (typeof a === 'string' ? a : String(a))).join(' ')}\n`);
  };

  const traceFile = getProcessEnv().EIGENPAL_TRACE;
  let traced = false;
  let outcome: Outcome = { exitCode: 1, command: null, errorCode: 'internal' };
  const trace = (exitCode = outcome.exitCode) => {
    if (traced || !traceFile) return;
    traced = true;
    writeTrace(traceFile, {
      ts: new Date(started).toISOString(),
      argv: tokens,
      command: outcome.command,
      exitCode,
      errorCode: outcome.errorCode,
      durationMs: Date.now() - started,
      stdoutBytes,
      stderrBytes,
    });
  };
  // A handler that calls process.exit itself (old library code) still leaves a trace line.
  const onExit = (code: number) => trace(code);
  process.once('exit', onExit);
  try {
    outcome = await dispatch(tokens, commands);
    return outcome.exitCode;
  } catch (err) {
    if (isExitSignal(err)) throw err;
    const error = toCliError(err);
    printError(error);
    outcome = { exitCode: error.exitCode, command: null, errorCode: error.code };
    return outcome.exitCode;
  } finally {
    trace();
    process.removeListener('exit', onExit);
    process.stdout.write = out as typeof process.stdout.write;
    process.stderr.write = errWrite as typeof process.stderr.write;
    setDirectStderr(null);
    console.log = originalLog;
    console.error = originalError;
    console.warn = originalWarn;
    setLegacyJsonMode(false);
    setLegacyQuiet(false);
    setTerminal(undefined);
  }
}
