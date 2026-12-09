/**
 * Test helpers: run a command in-process (captures stdout, stderr and the exit
 * code, sets `process.env` for the call and fakes the terminals), and a fake
 * EigenPal server that answers in the 1.0 shapes.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { allCommands } from '../commands-v1';
import { getProcessEnv } from '../env';
import { runCli } from './run';
import type { Terminal } from './terminal';
import type { CommandDef } from './types';

export interface InProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  /** stdout parsed as one JSON document (throws when it is not exactly one). */
  json<T = Record<string, unknown>>(): T;
}

class ExitSignal extends Error {
  readonly exitSignal = true;
  constructor(readonly code: number) {
    super(`process.exit(${code})`);
  }
}

export async function runInProcess(
  argv: string[],
  options: {
    env?: Record<string, string | undefined>;
    /** Whether stdin, stdout and stderr are terminals (default false: piped, JSON mode). */
    tty?: boolean;
    /** Override single streams, e.g. `{ stderrIsTTY: true }` for stdout piped into a terminal session. */
    terminal?: Partial<Terminal>;
    commands?: readonly CommandDef[];
    cwd?: string;
  } = {}
): Promise<InProcessResult> {
  let stdout = '';
  let stderr = '';
  const realOut = process.stdout.write;
  const realErr = process.stderr.write;
  const realExit = process.exit;
  const env = getProcessEnv();
  const savedEnv = { ...env };
  const savedCwd = process.cwd();
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return true;
  }) as typeof process.stderr.write;
  process.exit = ((code?: number) => {
    throw new ExitSignal(code ?? 0);
  }) as typeof process.exit;
  for (const [key, value] of Object.entries(options.env ?? {})) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  if (options.cwd) process.chdir(options.cwd);
  let exitCode: number;
  currentCommand = commandOf(argv, options.commands ?? allCommands());
  const undeclared: string[] = [];
  undeclaredSink = undeclared;
  try {
    const tty = options.tty ?? false;
    exitCode = await runCli(argv, {
      commands: options.commands ?? allCommands(),
      terminal: { stdinIsTTY: tty, stdoutIsTTY: tty, stderrIsTTY: tty, ...options.terminal },
    });
  } catch (err) {
    if (err instanceof ExitSignal) exitCode = err.code;
    else throw err;
  } finally {
    process.stdout.write = realOut;
    process.stderr.write = realErr;
    process.exit = realExit;
    currentCommand = undefined;
    undeclaredSink = undefined;
    for (const key of Object.keys(env)) if (!(key in savedEnv)) delete env[key];
    Object.assign(env, savedEnv);
    if (options.cwd) process.chdir(savedCwd);
  }
  if (undeclared.length > 0) {
    throw new Error(
      `\`eigenpal ${argv.join(' ')}\` called routes its command does not declare:\n  ${[...new Set(undeclared)].join('\n  ')}\n` +
        "Add the operation to the command's sdk.also (or sdk.op), then run `bun sdk:generate`."
    );
  }
  return {
    stdout,
    stderr,
    exitCode,
    json<T>() {
      return JSON.parse(stdout) as T;
    },
  };
}

/** One request the fake server received (`path` without the `/api` prefix). */
export interface FakeCall {
  method: string;
  path: string;
  query: Record<string, string>;
  /** The raw query string, for keys that repeat (`?tag=a&tag=b`). */
  search: string;
  /** JSON bodies parsed, forms as an object, PUT bytes as a Uint8Array, else text or null. */
  // oxlint-disable-next-line typescript/no-explicit-any
  body: any;
  auth: string | null;
}

/**
 * Answers a call: a Response is sent as it is, `{ status?, body, headers? }`
 * as that JSON answer, any other value as JSON 200; `undefined` falls through
 * to the next route (and finally a 404).
 */
export type FakeRoute = (call: FakeCall, nth: number) => unknown;

export interface FakeServer {
  url: string;
  /** Every call except the default sign-in check. */
  calls: FakeCall[];
  /** Exact routes by `METHOD /v1/path` (no query); tests may add or replace them. */
  routes: Record<string, FakeRoute>;
  /** A pattern route, tried in order after the exact ones; a non-function is the JSON answer. */
  on(method: string, path: string | RegExp, route: FakeRoute | object): void;
  callsTo(method: string, path: string): FakeCall[];
  /** Forget routes and calls (for a server shared by a file's tests). */
  reset(): void;
  /** A throwaway HOME and working folder, removed by `close`. */
  home: string;
  cwd: string;
  /** Run the CLI against this server, piped (JSON mode) unless `tty`. */
  run(
    argv: string[],
    options?: { tty?: boolean; env?: Record<string, string | undefined>; cwd?: string }
  ): Promise<InProcessResult & { doc(): unknown }>;
  close(): Promise<void>;
}

/** A JSON answer with a status (and headers). */
export function reply(status: number, body: unknown, headers?: Record<string, string>): Response {
  return Response.json(body, { status, headers });
}

type Answer = { status?: number; body: unknown; headers?: Record<string, string> };
const isAnswer = (v: unknown): v is Answer =>
  !!v &&
  typeof v === 'object' &&
  'body' in v &&
  Object.keys(v).every((k) => ['status', 'body', 'headers'].includes(k));

async function readBody(request: Request): Promise<unknown> {
  const type = request.headers.get('content-type') ?? '';
  if (type.includes('form')) return Object.fromEntries((await request.formData()).entries());
  if (request.method === 'PUT' && !type.includes('json'))
    return new Uint8Array(await request.arrayBuffer());
  const text = await request.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * The SDK parity check (SDK_GEN_DECISION section 8, row 7): while a command
 * runs, the fake server refuses every request that is not an operation its
 * `sdk` declares (op, also), one every command may make (sign-in check,
 * project lookup), or the CLI's own protocol. `eigenpal api` may call anything.
 * Reads the manifest `bun sdk:generate` writes; outside the monorepo (no
 * manifest) the check is off.
 */
let currentCommand: string | undefined;
let undeclaredSink: string[] | undefined;

interface ParityManifest {
  escape: string;
  commands: Array<{ command: string; op?: string | null; also: string[] }>;
  operations: Array<{ id: string; method: string; path: string }>;
  cliProtocol: Array<{ method: string; path: string }>;
}

let parity: { manifest: ParityManifest; byCommand: Map<string, Set<string>> } | null | undefined;

function loadParity() {
  if (parity !== undefined) return parity;
  const file = join(import.meta.dir, '../../../app/openapi/sdk-manifest.json');
  if (!existsSync(file)) return (parity = null);
  const manifest = JSON.parse(readFileSync(file, 'utf8')) as ParityManifest;
  const byCommand = new Map(
    manifest.commands.map((c) => [c.command, new Set([...(c.op ? [c.op] : []), ...c.also])])
  );
  return (parity = { manifest, byCommand });
}

const templateMatch = (template: string, path: string) =>
  new RegExp(
    `^${template
      .split(/(\{[^}]+\})/)
      .map((part) =>
        part.startsWith('{')
          ? part === '{path}' || part === '{filename}'
            ? '.+'
            : '[^/]+'
          : part.replace(/[.*+?^$()|[\]\\]/g, '\\$&')
      )
      .join('')}$`
  ).test(path);

/** Why a request is not allowed for the running command, or null when it is. */
function undeclaredRequest(method: string, path: string): string | null {
  const p = loadParity();
  if (!p || !currentCommand || currentCommand === p.manifest.escape) return null;
  if (!path.startsWith('/v1/') && !path.startsWith('/api/')) return null;
  if (p.manifest.cliProtocol.some((r) => r.method === method && templateMatch(r.path, path)))
    return null;
  const allowed = p.byCommand.get(currentCommand) ?? new Set<string>();
  const matches = p.manifest.operations
    .filter((op) => op.method === method && templateMatch(op.path, path))
    .sort(
      (a, b) => b.path.replace(/\{[^}]+\}/g, '').length - a.path.replace(/\{[^}]+\}/g, '').length
    );
  const op = matches[0]?.id;
  if (op && (allowed.has(op) || ['auth.check', 'projects.list', 'projects.get'].includes(op)))
    return null;
  return `${method} ${path}${op ? ` (${op})` : ' (no operation)'}`;
}

function commandOf(argv: string[], commands: readonly CommandDef[]): string | undefined {
  const words: string[] = [];
  for (const t of argv) {
    if (t.startsWith('-')) break;
    words.push(t);
  }
  const paths = new Set(commands.map((c) => c.path));
  for (let n = words.length; n > 0; n--) {
    const p = words.slice(0, n).join(' ');
    if (paths.has(p)) return p;
  }
  return undefined;
}

export function fakeServer(routes: Record<string, FakeRoute> = {}): FakeServer {
  const calls: FakeCall[] = [];
  const counts = new Map<string, number>();
  let patterns: Array<{ method: string; path: string | RegExp; route: FakeRoute }> = [];
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const path = url.pathname.replace(/^\/api(?=\/v1\/)/, '');
      const key = `${request.method} ${path}`;
      if (path === '/v1/auth/check' && !fake.routes[key])
        return Response.json({
          ok: true,
          organizationId: 'org_test',
          organizationName: 'Finance',
          project: null,
        });
      const call: FakeCall = {
        method: request.method,
        path,
        query: Object.fromEntries(url.searchParams),
        search: url.search,
        body: await readBody(request),
        auth: request.headers.get('authorization'),
      };
      calls.push(call);
      const refused = undeclaredRequest(call.method, call.path);
      if (refused) {
        undeclaredSink?.push(refused);
        return reply(500, {
          code: 'undeclared_request',
          message: `The command does not declare ${refused} in its sdk link.`,
          issues: [],
        });
      }
      const nth = counts.get(key) ?? 0;
      counts.set(key, nth + 1);
      const candidates = [
        ...(fake.routes[key] ? [fake.routes[key]] : []),
        ...patterns
          .filter((p) => p.method === request.method)
          .filter((p) => (typeof p.path === 'string' ? p.path === path : p.path.test(path)))
          .map((p) => p.route),
      ];
      for (const route of candidates) {
        const out = await route(call, nth);
        if (out === undefined) continue;
        if (out instanceof Response) return out;
        return isAnswer(out) ? reply(out.status ?? 200, out.body, out.headers) : Response.json(out);
      }
      return reply(404, {
        code: 'not_found',
        message: `No route ${key}`,
        hint: 'Check the id with a list command.',
        issues: [],
      });
    },
  });
  const url = `http://127.0.0.1:${server.port}`;
  const home = mkdtempSync(join(tmpdir(), 'eigenpal-test-home-'));
  const cwd = mkdtempSync(join(tmpdir(), 'eigenpal-test-cwd-'));
  const fake: FakeServer = {
    url,
    calls,
    routes,
    home,
    cwd,
    on(method, path, route) {
      patterns.push({
        method,
        path,
        route: typeof route === 'function' ? (route as FakeRoute) : () => route,
      });
    },
    callsTo: (method, path) => calls.filter((c) => c.method === method && c.path === path),
    reset() {
      calls.length = 0;
      counts.clear();
      patterns = [];
      for (const key of Object.keys(fake.routes)) delete fake.routes[key];
    },
    async run(argv, options = {}) {
      const r = await runInProcess(argv, {
        env: {
          EIGENPAL_API_KEY: `test-${crypto.randomUUID()}`,
          EIGENPAL_BASE_URL: url,
          HOME: home,
          EIGENPAL_PROJECT: undefined,
          EIGENPAL_PROFILE: undefined,
          ...options.env,
        },
        tty: options.tty ?? false,
        cwd: options.cwd ?? cwd,
      });
      return {
        ...r,
        /** stdout as JSON with this server's URL replaced, for snapshots. */
        doc: () => JSON.parse(r.stdout.replaceAll(url, 'http://eigenpal.test')),
      };
    },
    async close() {
      await server.stop(true);
      rmSync(home, { recursive: true, force: true });
      rmSync(cwd, { recursive: true, force: true });
    },
  };
  return fake;
}
