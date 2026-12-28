/** Error mapping, pagination, values and sign-in resolution of the kernel. */
import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { allCommands } from '../commands-v1';
import { getProcessEnv } from '../env';
import { evalSignIn } from '../evals/sign-in';
import { ApiClient, ApiError, HtmlResponseError } from '../lib/client';
import { renderCompletion } from './completion';
import { resolveContext } from './context';
import { renderDocsPages } from './docs';
import { CliError, fromApiError, toCliError } from './errors';
import { GUIDES } from './guides';
import {
  emitLine,
  flushWarnings,
  listFooter,
  namedList,
  newPipedClock,
  printError,
  renderTable,
  resetOutput,
  warning,
  withPipedWait,
} from './output';
import { cursorSource, decodeCursor, encodeCursor, offsetSource, paginate } from './paginate';
import { redactArgv } from './trace';
import { parseDuration, parseInputFlag } from './values';
import { waitFor } from './wait';

describe('server errors map to the catalog', () => {
  test('a version the server cannot resolve keeps its code', () => {
    for (const code of ['no_match', 'not_in_release'])
      expect(fromApiError(new ApiError(404, { code, message: 'No.' }))).toMatchObject({
        code,
        exitCode: 5,
      });
  });

  const cases: Array<[number, unknown, string, number]> = [
    [401, { issues: [{ message: 'Invalid API key' }] }, 'key_rejected', 4],
    [402, { code: 'insufficient_credits', message: 'No credits.' }, 'insufficient_credits', 1],
    [403, { error: 'Forbidden' }, 'forbidden', 4],
    [404, { error: 'Run not found' }, 'not_found', 5],
    [409, { issues: [{ message: 'Version changed' }], hint: 'Get it again.' }, 'conflict', 6],
    [
      422,
      { issues: [{ path: ['input', 'amount'], message: 'Expected number', code: 'invalid_type' }] },
      'validation_failed',
      1,
    ],
    [429, {}, 'rate_limited', 1],
    [500, 'Internal Server Error', 'server_error', 1],
    [503, 'Service Unavailable', 'server_unavailable', 1],
  ];
  for (const [status, body, code, exit] of cases)
    test(`HTTP ${status} is ${code}`, () => {
      const err = toCliError(new ApiError(status, body));
      expect(err.code).toBe(code as CliError['code']);
      expect(err.exitCode).toBe(exit as CliError['exitCode']);
      expect(err.status).toBe(status);
      expect(err.hint.length).toBeGreaterThan(0);
    });

  // The server answers an HTTP client (headers, `Authorization: Bearer`); a CLI user types commands.
  test('a rate limit says how long to wait, not which header holds it', () => {
    const body = {
      code: 'rate_limited',
      message: 'rate limit exceeded',
      hint: 'Wait for the time in the Retry-After header, then try again.',
    };
    expect(toCliError(new ApiError(429, body, 42)).hint).toBe('Wait 42s, then retry.');
    expect(toCliError(new ApiError(429, body)).hint).toBe('Wait a moment, then retry.');
    // Waiting does not empty a full storage.
    const full = { message: 'Storage is full.', hint: 'Delete unused files.' };
    expect(toCliError(new ApiError(429, full)).hint).toBe('Delete unused files.');
  });

  test('a refused key names what to do in the CLI', () => {
    const refused = () =>
      toCliError(
        new ApiError(401, {
          code: 'unauthorized',
          message: 'unauthorized',
          hint: 'Send a valid API key as `Authorization: Bearer <key>`.',
        })
      );
    const env = getProcessEnv();
    const saved = env.EIGENPAL_API_KEY;
    try {
      delete env.EIGENPAL_API_KEY;
      expect(refused()).toMatchObject({
        message: 'The server refused the API key.',
        hint: 'Run `eigenpal auth login` to save a new one (with `--base-url <server>` for a self-hosted EigenPal).',
      });
      // A saved sign-in does not help while the variable holds the refused key.
      env.EIGENPAL_API_KEY = 'old';
      expect(refused().hint).toContain('EIGENPAL_API_KEY');
    } finally {
      if (saved === undefined) delete env.EIGENPAL_API_KEY;
      else env.EIGENPAL_API_KEY = saved;
    }
  });

  test('an issue that repeats the message is not printed again under it', () => {
    const written: string[] = [];
    const write = spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    try {
      resetOutput({ json: false });
      const printed = (err: CliError) => {
        written.length = 0;
        printError(err);
        return written.join('');
      };
      const print = (issues: unknown[]) =>
        printed(toCliError(new ApiError(400, { message: 'Enter a number', issues })));
      const root = { field: '<root>', message: 'Enter a number' };
      expect(print([root])).not.toContain('<root>');
      expect(print([{ field: 'limit', message: 'Enter a number' }])).toContain('limit');
      expect(
        printed(
          toCliError(new ApiError(401, { issues: [{ field: '<root>', message: 'unauthorized' }] }))
        )
      ).not.toContain('<root>');
      expect(print([root, { field: '<root>', message: 'And a unit' }])).toContain('And a unit');
    } finally {
      write.mockRestore();
    }
  });

  test('the 1.0 envelope keeps its code, message, hint, issues and request id', () => {
    const err = toCliError(
      new ApiError(409, {
        code: 'unpushed_commits',
        message: 'The branch has 1 commit that is not on the server.',
        hint: 'Run `git push`.',
        issues: [],
        requestId: 'req_1',
      })
    );
    expect(err.toEnvelope().error).toMatchObject({
      code: 'unpushed_commits',
      exitCode: 6,
      message: 'The branch has 1 commit that is not on the server.',
      hint: 'Run `git push`.',
      requestId: 'req_1',
      status: 409,
    });
  });

  test('extra top-level fields of a refusal travel in the error document', () => {
    const err = toCliError(
      new ApiError(409, {
        code: 'approval_required',
        message: 'Needs a review.',
        hint: 'Merge it.',
        request: { number: 14, url: 'u', state: 'open' },
      })
    );
    expect(err.toEnvelope().error).toMatchObject({
      code: 'approval_required',
      exitCode: 6,
      request: { number: 14 },
    });
  });

  test('issues carry the field path', () => {
    const err = toCliError(
      new ApiError(422, {
        issues: [{ path: ['input', 'amount'], message: 'Expected number', code: 'invalid_type' }],
      })
    );
    expect(err.issues).toEqual([
      { field: 'input.amount', message: 'Expected number', code: 'invalid_type' },
    ]);
    expect(err.message).toBe('Expected number');
  });

  test('a server code outside the catalog falls back to the status', () => {
    expect(toCliError(new ApiError(404, { code: 'workflow_missing', message: 'x' })).code).toBe(
      'not_found'
    );
  });

  test('a fetch that never reached the server is network; HTML is network; anything else is internal', () => {
    const refused = new TypeError('fetch failed', {
      cause: Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }),
    });
    expect(toCliError(refused).code).toBe('network');
    expect(toCliError(new HtmlResponseError('http://x')).code).toBe('network');
    // The load balancer's page while the server restarts, and a path no route has (c-sonnet: `eigenpal
    // api GET /api/v1/openapi.json` was told the API was not reachable).
    expect(toCliError(new HtmlResponseError('http://x/v1/runs', 502))).toMatchObject({
      code: 'server_unavailable',
      status: 502,
    });
    const missing = toCliError(new HtmlResponseError('http://x/v1/openapi.json', 404));
    expect(missing).toMatchObject({ code: 'not_found', exitCode: 5 });
    expect(missing.message).toContain('No API route at http://x/v1/openapi.json');
    expect(toCliError(new ApiError(503, { message: 'down' })).code).toBe('server_unavailable');
    expect(toCliError(new Error('boom'))).toMatchObject({
      code: 'internal',
      exitCode: 1,
      message: 'boom',
    });
  });
});

describe('pagination', () => {
  const rows = Array.from({ length: 250 }, (_, i) => ({ id: `r_${i}` }));
  const source = offsetSource(async ({ limit, offset }) => ({
    items: rows.slice(offset, offset + limit),
    total: rows.length,
  }));

  test('one page of 30 by default, with an opaque cursor to the next', async () => {
    const page = await paginate({ flags: {} }, source);
    expect(page.items).toHaveLength(30);
    expect(page.total).toBe(250);
    const next = await paginate({ flags: { cursor: page.nextCursor } }, source);
    expect(next.items[0]).toEqual({ id: 'r_30' });
  });

  test('--all follows every page; the last page has no cursor', async () => {
    const page = await paginate({ flags: { all: true } }, source);
    expect(page.items).toHaveLength(250);
    expect(page.nextCursor).toBeNull();
  });

  test('--limit is 1 to 100', async () => {
    await expect(paginate({ flags: { limit: 101 } }, source)).rejects.toMatchObject({
      code: 'invalid_value',
    });
    await expect(paginate({ flags: { limit: 0 } }, source)).rejects.toMatchObject({
      code: 'invalid_value',
    });
  });

  test('a native cursor is wrapped, and a foreign cursor is refused', async () => {
    const native = cursorSource(async ({ cursor }) => ({
      items: [{ id: cursor ?? 'first' }],
      nextCursor: cursor ? null : 'abc',
    }));
    const first = await paginate({ flags: {} }, native);
    expect(first.nextCursor).not.toBe('abc');
    const second = await paginate({ flags: { cursor: first.nextCursor } }, native);
    expect(second.items).toEqual([{ id: 'abc' }]);
    expect(() => decodeCursor('not-a-cursor')).toThrow(CliError);
    expect(decodeCursor(encodeCursor({ o: 5 }))).toEqual({ o: 5 });
  });
});

describe('values', () => {
  test('durations', () => {
    expect(parseDuration('90s')).toBe(90_000);
    expect(parseDuration('10m')).toBe(600_000);
    expect(parseDuration('2h')).toBe(7_200_000);
    expect(parseDuration('7d')).toBe(604_800_000);
    expect(() => parseDuration('soon')).toThrow(CliError);
    // R7 (Terra T4): `--timeout 60` read as seconds silently; the unit is required.
    expect(() => parseDuration('60')).toThrow(CliError);
  });

  test('--input takes pairs and documents; pairs win', () => {
    expect(parseInputFlag(['{"amount": 1, "currency": "USD"}', 'currency=EUR'])).toEqual({
      document: { amount: 1, currency: 'USD' },
      pairs: { currency: 'EUR' },
    });
    expect(() => parseInputFlag(['7200'])).toThrow(CliError);
  });

  test('trace argv masks secret-ish values', () => {
    expect(redactArgv(['auth', 'login', '--api-key', 'k', '--token=t'])).toEqual([
      'auth',
      'login',
      '--api-key',
      '***',
      '--token=***',
    ]);
    expect(redactArgv(['variables', 'set', 'A', 'v'])).toEqual(['variables', 'set', 'A', '***']);
  });
});

describe('generated from the table', () => {
  test('completion knows every visible noun and verb in each shell', () => {
    for (const shell of ['bash', 'zsh', 'fish'] as const) {
      const script = renderCompletion(allCommands(), shell);
      expect(script).toContain('automations');
      expect(script).toContain('compare');
      expect(script).toContain('git-credential');
    }
  });

  test('docs pages: one per top-level command, plus global flags, errors, the guides and the surface', () => {
    const pages = renderDocsPages(allCommands());
    const runs = pages.find((p) => p.topic === 'cli/runs')!.markdown;
    expect(runs).toContain('## eigenpal runs list');
    expect(runs).toContain('### Examples');
    expect(pages.find((p) => p.topic === 'cli/status')!.markdown).toContain('## Exit codes');
    expect(pages.find((p) => p.topic === 'cli/errors')?.markdown).toContain(
      '`confirmation_required`'
    );
    const visible = allCommands().filter((c) => !c.hidden);
    const tops = new Set(visible.map((c) => c.path.split(' ')[0]));
    expect(pages.length).toBe(tops.size + 3 + GUIDES.length);
    expect(pages.find((p) => p.topic === 'cli/change-an-automation')?.markdown).toContain(
      'eigenpal run <automation>'
    );
    // Every visible command is on its page.
    for (const c of visible)
      expect(pages.find((p) => p.name === c.path.split(' ')[0])!.markdown).toContain(
        `eigenpal ${c.path}`
      );
  });
});

describe('sign-in resolution (CLI_SPEC 8.2)', () => {
  const env = getProcessEnv();
  let home: string;
  let saved: Record<string, string | undefined>;
  const KEYS = [
    'HOME',
    'EIGENPAL_API_KEY',
    'EIGENPAL_BASE_URL',
    'EIGENPAL_PROFILE',
    'EIGENPAL_PROJECT',
  ];
  const key = (name: string) => `key-${name}-${Math.random().toString(36).slice(2)}`;
  let keys: Record<string, string>;
  let cwd: string;

  beforeEach(() => {
    saved = Object.fromEntries(KEYS.map((k) => [k, env[k]]));
    cwd = process.cwd();
    home = mkdtempSync(join(tmpdir(), 'eigenpal-ctx-'));
    for (const k of KEYS) delete env[k];
    env.HOME = home;
    keys = { dev: key('dev'), prod: key('prod') };
    mkdirSync(join(home, '.config', 'eigenpal'), { recursive: true });
    writeFileSync(
      join(home, '.config', 'eigenpal', 'credentials.json'),
      JSON.stringify({
        current: 'finance-prod',
        profiles: {
          'finance-dev': {
            apiKey: keys.dev,
            baseUrl: 'https://dev.example.com',
            organizationId: 'org_1',
          },
          'finance-prod': {
            apiKey: keys.prod,
            baseUrl: 'https://prod.example.com',
            organizationId: 'org_1',
          },
        },
      })
    );
    process.chdir(home);
  });

  afterEach(() => {
    process.chdir(cwd);
    for (const k of KEYS)
      if (saved[k] === undefined) delete env[k];
      else env[k] = saved[k];
    rmSync(home, { recursive: true, force: true });
  });

  const global = (over: Record<string, unknown> = {}) => ({ yes: false, quiet: false, ...over });

  test('the active profile', async () => {
    const ctx = await resolveContext({ global: global() });
    expect(ctx).toMatchObject({
      baseUrl: 'https://prod.example.com',
      signInSource: 'active',
      profile: { name: 'finance-prod' },
    });
  });

  test('--profile, and --base-url picks the saved profile for that server', async () => {
    expect((await resolveContext({ global: global({ profile: 'finance-dev' }) })).baseUrl).toBe(
      'https://dev.example.com'
    );
    const byUrl = await resolveContext({ global: global({ baseUrl: 'https://dev.example.com/' }) });
    expect(byUrl.profile?.name).toBe('finance-dev');
  });

  test('--base-url of a server without a sign-in is not_signed_in, never another key', async () => {
    await expect(
      resolveContext({ global: global({ baseUrl: 'https://other.example.com' }) })
    ).rejects.toMatchObject({
      code: 'not_signed_in',
      next: ['eigenpal auth login --base-url https://other.example.com'],
    });
  });

  test('--profile for another server than --base-url is wrong_server', async () => {
    await expect(
      resolveContext({
        global: global({ baseUrl: 'https://prod.example.com', profile: 'finance-dev' }),
      })
    ).rejects.toMatchObject({ code: 'wrong_server' });
  });

  test('EIGENPAL_API_KEY reads no profile', async () => {
    env.EIGENPAL_API_KEY = key('env');
    env.EIGENPAL_BASE_URL = 'https://ci.example.com';
    const ctx = await resolveContext({ global: global({ project: 'finance-ops' }) });
    expect(ctx).toMatchObject({
      baseUrl: 'https://ci.example.com',
      profile: null,
      signInSource: 'env-key',
      project: { ref: 'finance-ops', source: 'flag' },
    });
  });

  test('a linked folder picks the profile for its server (step 6)', async () => {
    const root = join(home, 'finance-ops');
    mkdirSync(join(root, '.eigenpal'), { recursive: true });
    writeFileSync(join(root, 'eigenpal.config.ts'), 'export default {};\n');
    writeFileSync(
      join(root, '.eigenpal', 'project.json'),
      JSON.stringify({
        version: 1,
        name: 'finance-ops',
        baseUrl: 'https://dev.example.com',
        gitRepositoryPath: 'projects/prj_1.git',
        remoteUrl: 'https://dev.example.com/git/projects/prj_1.git',
        project: { id: 'prj_1', slug: 'finance-ops' },
      })
    );
    process.chdir(root);
    const ctx = await resolveContext({ global: global() });
    expect(ctx).toMatchObject({
      baseUrl: 'https://dev.example.com',
      signInSource: 'link',
      profile: { name: 'finance-dev' },
      project: { ref: 'prj_1', slug: 'finance-ops', source: 'link' },
    });
    // The Vitest eval runner signs in the same way, not with the active profile (another server).
    const evalConfig = await evalSignIn();
    expect(evalConfig).toMatchObject({ baseUrl: 'https://dev.example.com', apiKey: keys.dev });
  });

  test('a key in the environment for another server than the link: the hint is not to sign in, which changes nothing', async () => {
    const root = join(home, 'finance-ops');
    mkdirSync(join(root, '.eigenpal'), { recursive: true });
    writeFileSync(join(root, 'eigenpal.config.ts'), 'export default {};\n');
    writeFileSync(
      join(root, '.eigenpal', 'project.json'),
      JSON.stringify({
        version: 1,
        name: 'finance-ops',
        baseUrl: 'https://dev.example.com',
        gitRepositoryPath: 'projects/prj_1.git',
        remoteUrl: 'https://dev.example.com/git/projects/prj_1.git',
        project: { id: 'prj_1', slug: 'finance-ops' },
      })
    );
    process.chdir(root);
    env.EIGENPAL_API_KEY = key('env');
    const next = ['export EIGENPAL_BASE_URL=https://dev.example.com'];
    await expect(resolveContext({ global: global() })).rejects.toMatchObject({
      code: 'wrong_server',
      hint: expect.stringContaining('EIGENPAL_BASE_URL is not set'),
      next,
    });
    // Followed literally, it works.
    env.EIGENPAL_BASE_URL = 'https://dev.example.com';
    expect(await resolveContext({ global: global() })).toMatchObject({
      baseUrl: 'https://dev.example.com',
      signInSource: 'env-key',
    });
  });

  test("a linked folder takes its own project's key, never the active profile's other project", async () => {
    const own = key('own');
    const other = key('other');
    const credentials = (current: string, profiles: Record<string, unknown>) =>
      writeFileSync(
        join(home, '.config', 'eigenpal', 'credentials.json'),
        JSON.stringify({ current, profiles })
      );
    const server = { baseUrl: 'https://dev.example.com', organizationId: 'org_1' };
    // Another terminal made the other project's sign-in active.
    credentials('contracts', {
      contracts: { ...server, apiKey: other, project: { id: 'prj_2', slug: 'contracts' } },
      'finance-ops': { ...server, apiKey: own, project: { id: 'prj_1', slug: 'finance-ops' } },
    });
    const root = join(home, 'finance-ops');
    mkdirSync(join(root, '.eigenpal'), { recursive: true });
    writeFileSync(join(root, 'eigenpal.config.ts'), 'export default {};\n');
    writeFileSync(
      join(root, '.eigenpal', 'project.json'),
      JSON.stringify({
        version: 1,
        name: 'finance-ops',
        baseUrl: 'https://dev.example.com',
        gitRepositoryPath: 'projects/prj_1.git',
        remoteUrl: 'https://dev.example.com/git/projects/prj_1.git',
        project: { id: 'prj_1', slug: 'finance-ops' },
      })
    );
    process.chdir(root);
    const ctx = await resolveContext({ global: global() });
    expect(ctx).toMatchObject({ signInSource: 'link', profile: { name: 'finance-ops' } });
    expect(ctx.config.apiKey).toBe(own);

    // Only another project's key for that server: say so, naming both and the fix.
    credentials('contracts', {
      contracts: { ...server, apiKey: other, project: { id: 'prj_2', slug: 'contracts' } },
    });
    const refused = await resolveContext({ global: global() }).catch((err: unknown) => err);
    expect(refused).toMatchObject({
      code: 'key_for_other_project',
      exitCode: 4,
      next: ['eigenpal auth login --base-url https://dev.example.com --profile finance-ops'],
    });
    expect((refused as Error).message).toContain('linked to project finance-ops');
    expect((refused as Error).message).toContain('contracts (project contracts)');
  });

  test('signed out: not_signed_in, exit 4', async () => {
    rmSync(join(home, '.config'), { recursive: true, force: true });
    await expect(resolveContext({ global: global() })).rejects.toMatchObject({
      code: 'not_signed_in',
      exitCode: 4,
    });
  });
});

describe('list footers and named lists', () => {
  test('one item is singular; a page of a total keeps the plural', () => {
    // Dogfood R6 #15: "1 releases".
    expect(listFooter({ items: [{}], nextCursor: null }, 'releases')).toContain('1 release');
    expect(listFooter({ items: [{}], nextCursor: null }, 'releases')).not.toContain('releases');
    expect(listFooter({ items: [{}], nextCursor: null }, 'matches')).toContain('1 match');
    expect(listFooter({ items: [{}, {}], nextCursor: null }, 'releases')).toContain('2 releases');
    expect(listFooter({ items: [{}], total: 3, nextCursor: null }, 'releases')).toContain(
      '1 of 3 releases'
    );
  });

  test('named records read as one line; new and removed say what changed means', () => {
    expect(
      namedList([
        { name: 'employee-note', kind: 'agent', changed: true, added: true },
        { name: 'read-receipt', kind: 'workflow', changed: false },
        { name: 'pass-through', kind: 'workflow', changed: true, removed: true },
      ])
    ).toBe('employee-note (agent, new), read-receipt (workflow), pass-through (workflow, removed)');
    expect(namedList([{ id: 1 }])).toBeNull();
  });
});

// F11 decision: an agent with a 30s tool window saw nothing while run, eval or promote --wait waited.
describe('long waits without a terminal', () => {
  const waitLines = async (state: Parameters<typeof resetOutput>[0], seconds: number) => {
    resetOutput(state);
    const lines: string[] = [];
    const write = process.stderr.write;
    process.stderr.write = ((chunk: string) => {
      lines.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    let now = 0;
    let polls = 0;
    try {
      await waitFor({
        poll: async () => ++polls,
        done: () => now >= seconds * 1000,
        timeoutMs: 3_600_000,
        intervalMs: 2000,
        describe: (_, ms) => `queued: waiting for a sandbox ${Math.round(ms / 1000)}s`,
        now: () => now,
        sleep: async (ms) => {
          now += ms;
        },
      });
    } finally {
      process.stderr.write = write;
      resetOutput({});
    }
    return lines;
  };

  test('piped: one plain line after 10s, then every 30s; stdout untouched', async () => {
    expect(await waitLines({ json: true }, 8)).toEqual([]);
    expect(await waitLines({ json: true }, 75)).toEqual([
      'waiting: queued: waiting for a sandbox 10s\n',
      'waiting: queued: waiting for a sandbox 40s\n',
      'waiting: queued: waiting for a sandbox 70s\n',
    ]);
  });

  test('one long request (the draft build) gets the same line', async () => {
    resetOutput({ json: true });
    const lines: string[] = [];
    const write = process.stderr.write;
    process.stderr.write = ((chunk: string) => {
      lines.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    let calls = 0;
    // Each tick reads the clock once after the start: 12s in on the first tick.
    const now = () => (calls++ === 0 ? 0 : 12_000);
    try {
      const value = await withPipedWait(
        new Promise((done) => setTimeout(() => done('built'), 1300)),
        (ms) => `building the draft of payment-review, ${Math.round(ms / 1000)}s`,
        now
      );
      expect(value).toBe('built');
    } finally {
      process.stderr.write = write;
      resetOutput({});
    }
    expect(lines).toEqual(['waiting: building the draft of payment-review, 12s\n']);
  });

  test('phases in a row share one cadence: 10s after the start, not 10s into each phase', async () => {
    // Dogfood R6 #39: an eval spent its first seconds building the draft, uploading the examples and
    // starting the experiment, each restarting the 10s of silence; a piped caller saw nothing.
    resetOutput({ json: true });
    const lines: string[] = [];
    const write = process.stderr.write;
    process.stderr.write = ((chunk: string) => {
      lines.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    let now = 0;
    const clock = newPipedClock(() => now);
    try {
      // The build: 8s, no line yet.
      await withPipedWait(
        new Promise((done) => {
          now = 8_000;
          setTimeout(done, 1100);
        }),
        () => 'building the draft',
        () => now,
        clock
      );
      // The experiment wait starts at 8s; the line is due 2s in (10s after the start).
      await waitFor({
        poll: async () => now,
        done: () => now >= 8_000 + 6_000,
        timeoutMs: 3_600_000,
        intervalMs: 2000,
        pipedClock: clock,
        describe: (_, ms) => `evb_1 0 of 8 examples done · ${Math.round(ms / 1000)}s`,
        now: () => now,
        sleep: async (ms) => {
          now += ms;
        },
      });
    } finally {
      process.stderr.write = write;
      resetOutput({});
    }
    expect(lines).toEqual(['waiting: evb_1 0 of 8 examples done · 2s\n']);
  });

  test('on a terminal the updating line instead; with -q nothing', async () => {
    const tty = await waitLines({ json: true, stderrIsTTY: true }, 75);
    expect(tty.some((line) => line.startsWith('waiting:'))).toBe(false);
    expect(await waitLines({ json: true, quiet: true }, 75)).toEqual([]);
  });
});

describe('a server that does not answer', () => {
  /** One read of a server that answers only when told, with the clock moved `seconds` on. */
  const read = async (
    state: Parameters<typeof resetOutput>[0],
    seconds: number,
    around: <T>(work: Promise<T>) => Promise<T> = (work) => work,
    request = (client: ApiClient) => client.get('/v1/auth/check')
  ) => {
    let answer = () => {};
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: () => new Promise((done) => (answer = () => done(Response.json({ ok: true })))),
    });
    const lines: string[] = [];
    const write = process.stderr.write;
    resetOutput(state);
    process.stderr.write = ((chunk: string) => (lines.push(String(chunk)), true)) as never;
    jest.useFakeTimers();
    try {
      const client = new ApiClient({ baseUrl: server.url.origin, apiKey: 'test' });
      const reading = around(request(client));
      while (server.pendingRequests === 0) await new Promise((done) => setImmediate(done));
      jest.advanceTimersByTime(seconds * 1000);
      answer();
      expect(await reading).toEqual({ ok: true });
      // Nothing runs on after the answer.
      const said = lines.length;
      jest.advanceTimersByTime(120_000);
      expect(lines.length).toBe(said);
    } finally {
      jest.useRealTimers();
      process.stderr.write = write;
      resetOutput({});
      await server.stop(true);
    }
    return lines.map((line) => line.replace(server.url.origin, '<server>'));
  };

  test('is named after 10s and every 30s, with the way to stop', async () => {
    expect(await read({ json: true }, 9)).toEqual([]);
    expect(await read({ json: true }, 45)).toEqual([
      'waiting: no answer yet from <server> after 10s (Ctrl+C stops waiting)\n',
      'waiting: no answer yet from <server> after 40s (Ctrl+C stops waiting)\n',
    ]);
  });

  test('on a terminal in the updating line, cleared by the answer; with -q not at all', async () => {
    const tty = await read({ stderrIsTTY: true }, 11);
    expect(tty.join('')).toContain('no answer yet from <server> after 11s (Ctrl+C stops waiting)');
    expect(tty.join('')).not.toContain('waiting:');
    expect(tty.at(-1)).toBe('\r\x1b[2K');
    expect(await read({ json: true, quiet: true }, 45)).toEqual([]);
  });

  test('a file that is still being sent is not called a server without an answer', async () => {
    const send = (client: ApiClient) => client.putBytes('/v1/files/uploads/up_1', Buffer.from('x'));
    expect(await read({ json: true }, 11, undefined, send)).toEqual([
      'waiting: sending a file to <server>, not confirmed yet after 10s (Ctrl+C stops)\n',
    ]);
  });

  test('the line fits a narrow terminal, so no row stays behind', async () => {
    const columns = process.stderr.columns;
    process.stderr.columns = 40;
    try {
      const [line] = await read({ stderrIsTTY: true }, 10);
      expect(Bun.stringWidth(line!)).toBe(39);
    } finally {
      process.stderr.columns = columns;
    }
  });

  test('a wait that reports itself is not said twice', async () => {
    const wait = <T>(work: Promise<T>) => withPipedWait(work, () => 'building the draft');
    expect(await read({ json: true }, 11, wait)).toEqual(['waiting: building the draft\n']);
    expect(await read({ stderrIsTTY: true }, 11, wait)).toEqual([]);
  });
});

describe('a rate limit during a wait', () => {
  const waitThrough = async (polls: Array<string | Error>, timeoutMs = 600_000) => {
    let now = 0;
    const slept: number[] = [];
    resetOutput({ json: true, quiet: true });
    try {
      const result = await waitFor({
        poll: async () => {
          const next = polls.length > 1 ? polls.shift()! : polls[0]!;
          if (next instanceof Error) throw next;
          return next;
        },
        done: (value) => value === 'succeeded',
        timeoutMs,
        intervalMs: 2000,
        now: () => now,
        sleep: async (ms) => {
          slept.push(ms);
          now += ms;
        },
      });
      return { ...result, slept };
    } finally {
      resetOutput({});
    }
  };

  test('waits as long as the server asks, then goes on', async () => {
    const limited = new ApiError(429, { message: 'rate limit exceeded' }, 45);
    expect(await waitThrough(['running', limited, 'succeeded'])).toEqual({
      value: 'succeeded',
      timedOut: false,
      slept: [2000, 45_000],
    });
    // The very first read, and one already mapped onto the CLI catalog.
    expect(await waitThrough([fromApiError(limited), 'succeeded'])).toMatchObject({
      value: 'succeeded',
      slept: [45_000],
    });
  });

  test('never past the timeout: the last answer goes out as timed out', async () => {
    const limited = new ApiError(429, { message: 'rate limit exceeded' }, 3600);
    expect(await waitThrough(['running', limited], 10_000)).toEqual({
      value: 'running',
      timedOut: true,
      slept: [2000, 8000],
    });
  });

  test('a rate limit sent as a web page is waited out too', async () => {
    const page = new HtmlResponseError('http://x/v1/runs/run_1', 429);
    expect(await waitThrough(['running', page, 'succeeded'])).toMatchObject({
      value: 'succeeded',
      slept: [2000, 2000],
    });
  });

  test('any other refusal still ends the wait', async () => {
    await expect(waitThrough(['running', new ApiError(403, {})])).rejects.toMatchObject({
      status: 403,
    });
  });
});

describe('piped output keeps its warnings', () => {
  const stderrOf = (fn: () => void) => {
    const lines: string[] = [];
    const write = process.stderr.write;
    const out = process.stdout.write;
    process.stderr.write = ((chunk: string) => (lines.push(String(chunk)), true)) as never;
    process.stdout.write = (() => true) as never;
    try {
      fn();
    } finally {
      process.stderr.write = write;
      process.stdout.write = out;
    }
    return lines.join('');
  };
  test('a warning no JSON document carries (JSON lines, content) goes to stderr at the end', () => {
    const err = stderrOf(() => {
      resetOutput({ json: true, stderrIsTTY: false });
      emitLine({ step: 1 });
      warning('late', 'A warning after the lines.');
      flushWarnings();
    });
    expect(err).toContain('A warning after the lines.');
    const content = stderrOf(() => {
      resetOutput({ json: false, content: true, stderrIsTTY: false });
      warning('stale', 'The docs bundle is old.');
      flushWarnings();
    });
    expect(content).toContain('The docs bundle is old.');
  });
});

test('a value with line breaks stays on the line of its row', () => {
  const table = renderTable(
    [{ id: 'exec_a', error: 'Timed out.\r\nTry again.' }],
    [
      { key: 'id', header: 'RUN' },
      { key: 'error', header: 'ERROR' },
    ]
  );
  expect(table.split('\n')).toHaveLength(2);
  expect(table).toContain('Timed out. Try again.');
});
