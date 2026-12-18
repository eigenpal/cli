import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { fakeServer, type FakeCall, type FakeServer } from '../../kernel/testing';
import {
  cli,
  environment,
  refusal,
  release,
  signedInHome,
  statusBody,
  virtualClock,
} from './lib/fake.testing';
import type { EnvironmentStatus } from './lib/shared';

const PROMOTE = '/v1/projects/finance-ops/promote';
const STATUS = '/v1/projects/finance-ops/status';
const SOURCE = '1800000'.padEnd(40, 'a');
const REQUEST = {
  number: 14,
  url: 'https://github.com/acme/finance/pull/14',
  branch: `eigenpal/promote/finance-ops/${SOURCE}`,
};

let dev: FakeServer;
let staging: FakeServer;
let home: { home: string; cleanup: () => void };
let clockState: ReturnType<typeof virtualClock>;

/** Dev's view of the chain; `staging` overrides Staging's entry. */
function devStatus(
  stagingOver: Partial<EnvironmentStatus> = {},
  releases = [release('1.8.0', { live: true }), release('1.7.0')]
) {
  return statusBody({
    releases,
    environments: [
      environment('dev', { current: true, url: dev.url, release: '1.8.0' }),
      environment('staging', { url: staging.url, release: '1.7.0', ...stagingOver }),
      environment('prod', { url: 'https://prod.invalid', release: '1.5.1' }),
    ],
  });
}

const promotion = (status: string, over: Record<string, unknown> = {}) => ({
  status,
  project: { id: 'prj_1', slug: 'finance-ops' },
  environment: { name: 'staging', label: 'Staging' },
  source: { commit: SOURCE, kind: 'tag', tag: 'v1.8.0', branch: null },
  record: { source: SOURCE, tag: 'v1.8.0', digest: 'sha256:abc', compiler: '1.0.0' },
  changedFiles: 4,
  branch: REQUEST.branch,
  ...over,
});

const OPERATION = '/v1/projects/finance-ops/operations/pop_1';

/** A promotion answer (or refusal) as the operation a poll of it reads. */
async function asOperation(out: unknown): Promise<Record<string, unknown>> {
  const op = (
    state: string,
    step: Record<string, unknown>,
    extra: Record<string, unknown> = {}
  ) => ({
    id: 'pop_1',
    kind: 'promotion',
    state,
    project: { id: 'prj_1', slug: 'finance-ops' },
    steps: [{ at: '2026-12-02T10:00:00.000Z', detail: null, url: null, ...step }],
    result: null,
    error: null,
    createdAt: '2026-12-02T10:00:00.000Z',
    updatedAt: '2026-12-02T10:00:00.000Z',
    completedAt: null,
    ...extra,
  });
  if (out instanceof Response) {
    const {
      code,
      message,
      hint,
      issues: _issues,
      requestId: _id,
      ...details
    } = (await out.json()) as Record<string, unknown>;
    return op('failed', { name: 'failed' }, { error: { code, message, hint, details } });
  }
  const body = ((out as { body?: unknown }).body ?? out) as Record<string, unknown>;
  if (body.status === 'building')
    return op('running', {
      name: 'building',
      detail: (body.build as { status?: string } | null)?.status ?? null,
    });
  return op('succeeded', { name: String(body.status) }, { result: body });
}

/**
 * The server's operations on `server`: a test sets `POST promote` as the route answered before
 * operations (a dry run, then each step); a real call stores the operation (202) and each poll of
 * it reads the route's next answer.
 */
function withOperations(server: FakeServer): void {
  let handler: ((call: FakeCall, nth: number) => unknown) | undefined;
  let last: FakeCall | undefined;
  let steps = 0;
  const route = async (call: FakeCall, nth: number) => {
    if (!handler) return undefined;
    if (call.body?.dryRun) return handler(call, nth);
    last = call;
    return { status: 202, body: await asOperation(await handler(call, steps++)) };
  };
  Object.defineProperty(server.routes, `POST ${PROMOTE}`, {
    configurable: true,
    enumerable: true,
    get: () => route,
    set: (next) => {
      handler = next;
    },
  });
  server.routes[`GET ${OPERATION}`] = async () =>
    last && handler ? { body: await asOperation(await handler(last, steps++)) } : undefined;
}

beforeEach(() => {
  dev = fakeServer();
  staging = fakeServer();
  home = signedInHome({ 'finance-dev': dev.url, 'finance-staging': staging.url }, 'finance-dev');
  clockState = virtualClock();
  withOperations(dev);
  withOperations(staging);
  dev.routes[`GET ${STATUS}`] = () => devStatus();
});

afterEach(() => {
  dev.close();
  staging.close();
  home.cleanup();
  clockState.restore();
});

const run = (args: string[]) =>
  cli(['promote', ...args, '--project', 'finance-ops'], { home: home.home });
const realCalls = (on = dev) => on.callsTo('POST', PROMOTE).filter((c) => !c.body?.dryRun);

describe('eigenpal promote', () => {
  test('opens the request for the newest release into the next environment, returns at once', async () => {
    let opened = false;
    dev.routes[`POST ${PROMOTE}`] = (call) => {
      if (call.body?.dryRun) return promotion('planned');
      opened = true;
      return { status: 201, body: promotion('requested', { request: REQUEST }) };
    };
    dev.routes[`GET ${STATUS}`] = () =>
      devStatus(
        opened
          ? {
              request: {
                number: 14,
                url: REQUEST.url,
                source: SOURCE,
                version: 'v1.8.0',
                check: 'building',
              },
            }
          : {}
      );
    const r = await run(['--yes']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toEqual({
      project: 'finance-ops',
      version: '1.8.0',
      environment: 'staging',
      from: 'dev',
      status: 'open',
      request: { number: 14, url: REQUEST.url, state: 'open', check: 'building' },
      note: "The request #14 is open and its check is still running. Merging it is the approval, a person's step: do not merge it yourself. Nothing more to do now; `eigenpal promote 1.8.0 --to staging --wait --yes --project finance-ops` follows it until it is live.",
      jump: { from: '1.7.0', to: '1.8.0', releases: ['1.8.0'], withdrawn: [] },
      closed: [],
      relabel: null,
      waited: null,
      url: REQUEST.url,
      changed: true,
      next: [
        'eigenpal promote 1.8.0 --to staging --wait --yes --project finance-ops',
        'eigenpal status --project finance-ops',
      ],
      warnings: [],
    });
    // The server picks the latest release, then the real call names the one the plan showed.
    expect(dev.callsTo('POST', PROMOTE).map((c) => c.body)).toEqual([
      { environment: 'staging', dryRun: true },
      { environment: 'staging', ref: 'v1.8.0' },
    ]);
  });

  test('a newer release off the tracked branch: the server picks the latest, not the newest number', async () => {
    // 1.9.0 was tagged on a hotfix branch: newest by number, not a release of Dev's branch.
    dev.routes[`GET ${STATUS}`] = () =>
      devStatus({}, [release('1.9.0'), release('1.8.0', { live: true }), release('1.7.0')]);
    dev.routes[`POST ${PROMOTE}`] = (call) =>
      call.body?.ref && call.body.ref !== 'v1.8.0'
        ? refusal(409, 'not_latest_release', 'Only the latest release is promoted from Dev.', {
            hint: 'Promote 1.8.0.',
          })
        : call.body?.dryRun
          ? promotion('planned')
          : { status: 201, body: promotion('requested', { request: REQUEST }) };
    const r = await run(['--yes']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({ version: '1.8.0', status: 'open' });
    expect(dev.callsTo('POST', PROMOTE).map((c) => c.body)).toEqual([
      { environment: 'staging', dryRun: true },
      { environment: 'staging', ref: 'v1.8.0' },
    ]);
  });

  test('--dry-run without --to: next names the target with --to, the one form the skill shows', async () => {
    dev.routes[`POST ${PROMOTE}`] = () => promotion('planned');
    const r = await run(['1.8.0', '--dry-run']);
    expect(r.exitCode).toBe(0);
    expect(r.json<{ plan: { next: string[] } }>().plan.next).toEqual([
      'eigenpal promote 1.8.0 --to staging --yes --project finance-ops',
    ]);
  });

  test('--dry-run shows the plan, with the automations and files it changes, and opens nothing', async () => {
    dev.routes[`POST ${PROMOTE}`] = () =>
      promotion('planned', {
        files: [
          { path: 'checks/queue.ts', change: 'added' },
          { path: 'invoice-extraction/workflow.ts', change: 'modified' },
          { path: 'old-intake/workflow.ts', change: 'deleted' },
          { path: 'payment-review/prompt.md', change: 'modified' },
        ],
        automations: [
          { kind: 'queue', name: 'checks', change: 'added' },
          { kind: 'workflow', name: 'invoice-extraction' },
          { kind: 'workflow', name: 'old-intake' },
          { kind: 'workflow', name: 'payment-review' },
        ],
      });
    const r = await run(['1.7.0', '--to', 'staging', '--dry-run']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toEqual({
      plan: {
        summary: 'Promote finance-ops 1.7.0 to Staging',
        project: 'finance-ops',
        version: '1.7.0',
        from: 'dev',
        to: 'staging',
        source: { commit: SOURCE, kind: 'tag', branch: null },
        changedFiles: 4,
        queueChanges: [{ name: 'checks', change: 'added' }],
        automations: ['checks', 'invoice-extraction', 'old-intake', 'payment-review'],
        files: [
          'added checks/queue.ts',
          'modified invoice-extraction/workflow.ts',
          'deleted old-intake/workflow.ts',
          'modified payment-review/prompt.md',
        ],
        branch: REQUEST.branch,
        openRequest: null,
        // Staging runs 1.7.0 already: no jump.
        jump: null,
        relabel: null,
        closes: [],
        next: ['eigenpal promote 1.7.0 --to staging --yes --project finance-ops'],
      },
      applied: false,
      warnings: [],
    });
    expect(dev.callsTo('POST', PROMOTE).map((c) => c.body)).toEqual([
      { environment: 'staging', ref: 'v1.7.0', dryRun: true },
    ]);
  });

  test('without a terminal and without --yes: confirmation_required, exit 2, nothing opened', async () => {
    dev.routes[`POST ${PROMOTE}`] = () => promotion('planned');
    const r = await run([]);
    expect(r.exitCode).toBe(2);
    expect(r.json()).toMatchObject({
      error: {
        code: 'confirmation_required',
        plan: { summary: 'Promote finance-ops 1.8.0 to Staging (1.7.0 -> 1.8.0)' },
        next: ['eigenpal promote 1.8.0 --to staging --yes --project finance-ops'],
      },
    });
    expect(realCalls()).toHaveLength(0);
  });

  test('the plan and the result name the version jump and the older request it closes', async () => {
    const older = {
      number: 13,
      url: 'https://github.com/acme/finance/pull/13',
      source: '1700000'.padEnd(40, 'b'),
      version: 'finance-ops/v1.7.0',
      check: 'passed' as const,
    };
    dev.routes[`GET ${STATUS}`] = () =>
      devStatus({ release: '1.4.0', request: older }, [
        release('1.8.0', { live: true }),
        release('1.7.1'),
        // Withdrawn on dev (rolled back): the jump still carries it, and the plan says so (T5 Haiku R8).
        release('1.7.0', { withdrawn: { at: '2026-11-28T11:00:00.000Z', reason: 'rolled_back' } }),
        release('1.4.0'),
        release('1.3.0'),
      ]);
    dev.routes[`POST ${PROMOTE}`] = (call) =>
      call.body?.dryRun
        ? promotion('planned')
        : {
            status: 201,
            body: promotion('requested', {
              request: REQUEST,
              superseded: [
                { number: 13, url: older.url, branch: 'eigenpal/promote/finance-ops/old' },
              ],
            }),
          };
    const dry = await run(['--to', 'staging', '--dry-run']);
    expect(dry.exitCode).toBe(0);
    expect(dry.json<{ plan: Record<string, unknown> }>().plan).toMatchObject({
      summary:
        'Promote finance-ops 1.8.0 to Staging (1.4.0 -> 1.8.0: 1.7.0 (withdrawn), 1.7.1, 1.8.0); closes the older request #13 (1.7.0)',
      jump: {
        from: '1.4.0',
        to: '1.8.0',
        releases: ['1.7.0', '1.7.1', '1.8.0'],
        withdrawn: ['1.7.0'],
      },
      closes: [{ number: 13, url: older.url, version: '1.7.0' }],
    });
    const done = await run(['--to', 'staging', '--yes']);
    expect(done.exitCode).toBe(0);
    expect(done.json()).toMatchObject({
      jump: {
        from: '1.4.0',
        to: '1.8.0',
        releases: ['1.7.0', '1.7.1', '1.8.0'],
        withdrawn: ['1.7.0'],
      },
      closed: [{ number: 13, url: older.url }],
    });
  });

  test('the source commit is building: the server builds it, polls of the operation follow, then it opens', async () => {
    let real = 0;
    dev.routes[`POST ${PROMOTE}`] = (call) => {
      if (call.body?.dryRun) return promotion('planned');
      return real++ < 2
        ? promotion('building', { build: { id: 'bld_8', status: 'running' } })
        : { status: 201, body: promotion('requested', { request: REQUEST }) };
    };
    const r = await run(['--yes']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({ status: 'open', changed: true });
    expect(realCalls()).toHaveLength(1);
    expect(dev.callsTo('GET', OPERATION)).toHaveLength(2);
    expect(clockState.slept).toEqual([10_000, 10_000]);
  });

  test('a release not built yet: the plan says it is built first, the real call builds it, then opens', async () => {
    let real = 0;
    dev.routes[`POST ${PROMOTE}`] = (call) => {
      // A dry run asks for no build: it says one is needed.
      if (call.body?.dryRun)
        return promotion('build_needed', {
          record: undefined,
          changedFiles: undefined,
          branch: undefined,
        });
      return real++ < 1
        ? { status: 202, body: promotion('building', { build: { id: 'bld_9', status: 'queued' } }) }
        : { status: 201, body: promotion('requested', { request: REQUEST }) };
    };
    const plan = await run(['1.8.0', '--to', 'staging', '--dry-run']);
    expect(plan.exitCode).toBe(0);
    expect(plan.json<{ plan: { summary: string } }>().plan.summary).toBe(
      'Promote finance-ops 1.8.0 to Staging (1.7.0 -> 1.8.0); 1800000 is built first'
    );
    const r = await run(['1.8.0', '--to', 'staging', '--yes']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({ status: 'open', changed: true });
    // The release by its tag, never the bare commit: an environment that requires tags takes it.
    expect(realCalls().map((c) => c.body)).toEqual([{ environment: 'staging', ref: 'v1.8.0' }]);
    expect(dev.callsTo('GET', OPERATION)).toHaveLength(1);
  });

  test('still building when --timeout runs out: exit 3 with next', async () => {
    dev.routes[`POST ${PROMOTE}`] = (call) =>
      call.body?.dryRun
        ? promotion('planned')
        : promotion('building', { build: { id: 'bld_8', status: 'running' } });
    const r = await run(['--yes', '--timeout', '1m']);
    expect(r.exitCode).toBe(3);
    expect(r.json()).toMatchObject({
      status: 'building',
      operation: 'pop_1',
      build: { status: 'running' },
      next: ['eigenpal promote 1.8.0 --to staging --yes --project finance-ops'],
    });
  });

  test('--wait follows the request until the receiving installation runs it', async () => {
    let polls = 0;
    dev.routes[`POST ${PROMOTE}`] = (call) =>
      call.body?.dryRun
        ? promotion('planned')
        : { status: 201, body: promotion('requested', { request: REQUEST }) };
    dev.routes[`GET ${STATUS}`] = () => {
      polls += 1;
      if (polls <= 2) return devStatus();
      if (polls === 3)
        return devStatus({
          request: {
            number: 14,
            url: REQUEST.url,
            source: SOURCE,
            version: 'v1.8.0',
            check: 'passed',
          },
        });
      return devStatus({
        running: { commit: null, source: SOURCE, version: 'v1.8.0', state: 'merged' },
      });
    };
    let stagingPolls = 0;
    staging.routes[`GET ${STATUS}`] = () => {
      stagingPolls += 1;
      return statusBody({
        environments: [
          environment('dev', { url: dev.url }),
          environment('staging', {
            current: true,
            url: staging.url,
            running:
              stagingPolls > 1
                ? { commit: 'b'.repeat(40), source: SOURCE, version: '1.8.0', state: 'live' }
                : {
                    commit: 'b'.repeat(40),
                    source: '1700000'.padEnd(40, 'a'),
                    version: '1.7.0',
                    state: 'live',
                  },
          }),
        ],
      });
    };
    const r = await run(['--wait', '--yes']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({
      status: 'live',
      environment: 'staging',
      version: '1.8.0',
      request: { url: REQUEST.url, state: 'merged', check: null },
      changed: true,
    });
    // Piped, stdout is the one final document; it says what happened while it waited.
    expect(
      r.json<{ waited: { steps: Array<{ message: string }> } }>().waited.steps.map((s) => s.message)
    ).toEqual([
      'Waiting until Staging runs 1.8.0...',
      `The check passed. Waiting for a person to merge ${REQUEST.url} (merging is the approval); the request stays open if this wait ends.`,
      'Live in Staging.',
    ]);
    // F11: a wait over 10s without a terminal says so on stderr, one plain line (then every 30s).
    expect(r.stderr).toBe('waiting: open (check passed) 10s\n');
    expect(stagingPolls).toBe(2);
  });

  test('--wait: the receiving check fails: check_not_passed, exit 6', async () => {
    dev.routes[`POST ${PROMOTE}`] = (call) =>
      call.body?.dryRun
        ? promotion('planned')
        : { status: 201, body: promotion('requested', { request: REQUEST }) };
    dev.routes[`GET ${STATUS}`] = () =>
      devStatus({
        request: {
          number: 14,
          url: REQUEST.url,
          source: SOURCE,
          version: 'v1.8.0',
          check: 'failed',
        },
      });
    const r = await run(['--wait', '--yes']);
    expect(r.exitCode).toBe(6);
    expect(r.json()).toMatchObject({
      error: { code: 'check_not_passed', request: { url: REQUEST.url, check: 'failed' } },
    });
  });

  test('a request whose check passed and that waits for a person ends at once: exit 0, the note says so', async () => {
    dev.routes[`POST ${PROMOTE}`] = (call) =>
      call.body?.dryRun
        ? promotion('planned')
        : { status: 201, body: promotion('requested', { request: REQUEST }) };
    dev.routes[`GET ${STATUS}`] = () =>
      devStatus({
        request: {
          number: 14,
          url: REQUEST.url,
          source: SOURCE,
          version: 'v1.8.0',
          check: 'passed',
        },
      });
    const r = await run(['1.8.0', '--to', 'staging', '--yes']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({
      status: 'open',
      request: { state: 'open', check: 'passed' },
      note: expect.stringContaining('#14 is open and its check passed. Merging it is the approval'),
      next: [
        'eigenpal promote 1.8.0 --to staging --wait --yes --project finance-ops',
        'eigenpal status --project finance-ops',
      ],
    });
    // --wait keeps following it, says once what it waits for, and runs out with exit 3.
    const waited = await run([
      '1.8.0',
      '--to',
      'staging',
      '--wait',
      '--yes',
      '--timeout',
      '1m',
      '--no-json',
    ]);
    expect(waited.exitCode).toBe(3);
    expect(waited.stderr.match(/Waiting for a person to merge/g)).toHaveLength(1);
  });

  test('--wait: not merged when --timeout runs out: exit 3, next follows it again', async () => {
    dev.routes[`POST ${PROMOTE}`] = (call) =>
      call.body?.dryRun
        ? promotion('planned')
        : { status: 201, body: promotion('requested', { request: REQUEST }) };
    dev.routes[`GET ${STATUS}`] = () =>
      devStatus({
        request: { number: 14, url: REQUEST.url, source: SOURCE, version: 'v1.8.0', check: 'held' },
      });
    const r = await run(['--wait', '--yes', '--timeout', '2m']);
    expect(r.exitCode).toBe(3);
    expect(r.json()).toMatchObject({
      status: 'open',
      request: { state: 'open', check: 'held' },
      note: expect.stringContaining(
        '#14 is open and its check is held. Merging it is the approval'
      ),
      next: ['eigenpal promote 1.8.0 --to staging --wait --yes --project finance-ops'],
    });
  });

  test('a failed check of the open request is said to have failed, named, not as not reported', async () => {
    dev.routes[`POST ${PROMOTE}`] = (call) =>
      call.body?.dryRun
        ? promotion('planned')
        : { status: 201, body: promotion('requested', { request: REQUEST }) };
    dev.routes[`GET ${STATUS}`] = () =>
      devStatus({
        request: {
          number: 14,
          url: REQUEST.url,
          source: SOURCE,
          version: 'v1.8.0',
          check: 'failed',
        },
      });
    const r = await run(['1.8.0', '--to', 'staging', '--yes']);
    expect(r.exitCode).toBe(0);
    const out = r.json();
    expect(out).toMatchObject({ status: 'open', request: { state: 'open', check: 'failed' } });
    expect(out.note).toContain('#14 is open and its check "EigenPal / staging" failed.');
    expect(out.note).not.toContain('not reported');
  });

  test('--to prod from Dev runs from Staging, with its sign-in', async () => {
    staging.routes[`GET ${STATUS}`] = () =>
      statusBody({
        releases: [release('1.8.0'), release('1.7.0', { live: true })],
        environments: [
          environment('dev', { url: dev.url }),
          environment('staging', { current: true, url: staging.url }),
          environment('prod', { url: 'https://prod.invalid' }),
        ],
      });
    staging.routes[`POST ${PROMOTE}`] = (call) =>
      call.body?.dryRun
        ? promotion('planned', { environment: { name: 'prod', label: 'Prod' } })
        : {
            status: 201,
            body: promotion('requested', {
              environment: { name: 'prod', label: 'Prod' },
              request: REQUEST,
            }),
          };
    const r = await run(['1.8.0', '--to', 'prod', '--yes']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({ environment: 'prod', from: 'staging', status: 'open' });
    expect(realCalls(dev)).toHaveLength(0);
    expect(realCalls(staging).map((c) => c.body)).toEqual([{ environment: 'prod', ref: 'v1.8.0' }]);
  });

  test('already there: up_to_date, changed false, no confirmation needed', async () => {
    dev.routes[`POST ${PROMOTE}`] = () => promotion('up_to_date');
    const r = await run([]);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({ status: 'up_to_date', changed: false });
    expect(realCalls()).toHaveLength(0);
  });

  test('the same code under an older release: the plan and the result say it re-labels', async () => {
    const relabel = { from: 'v1.7.0' };
    dev.routes[`POST ${PROMOTE}`] = (call) =>
      call.body?.dryRun
        ? promotion('planned', { changedFiles: 0, files: [], automations: [], relabel })
        : {
            status: 201,
            body: promotion('requested', { changedFiles: 0, relabel, request: REQUEST }),
          };
    const dry = await run(['--to', 'staging', '--dry-run']);
    expect(dry.exitCode).toBe(0);
    expect(dry.json<{ plan: Record<string, unknown> }>().plan).toMatchObject({
      summary:
        'Promote finance-ops 1.8.0 to Staging: Staging runs the same code as 1.7.0, so it only re-labels it (no files change)',
      changedFiles: 0,
      relabel: { from: '1.7.0', to: '1.8.0' },
    });
    const done = await run(['--to', 'staging', '--yes']);
    expect(done.exitCode).toBe(0);
    expect(done.json()).toMatchObject({
      status: 'open',
      changed: true,
      relabel: { from: '1.7.0', to: '1.8.0' },
    });
    expect(realCalls()).toHaveLength(1);
  });

  test('an environment of the project as the version: usage, exit 2, with the --to form', async () => {
    dev.routes[`GET ${STATUS}`] = () =>
      statusBody({
        environments: [
          environment('dev', { current: true }),
          environment('uat'),
          environment('live'),
        ],
      });
    const r = await run(['uat']);
    expect(r.exitCode).toBe(2);
    expect(r.json()).toMatchObject({
      error: { code: 'usage', next: ['eigenpal promote --to uat --project finance-ops'] },
    });
  });

  test('a project that runs only in Dev: environments_not_set_up, exit 6, names the setting to add', async () => {
    dev.routes[`GET ${STATUS}`] = () => ({
      ...statusBody({
        releases: [release('1.8.0', { live: true })],
        environments: [environment('dev', { current: true, url: dev.url, release: '1.8.0' })],
      }),
      mapping: null,
      setup: {
        environment: { name: 'staging', label: 'Staging' },
        current: {
          name: 'dev',
          label: 'Dev',
          repo: 'https://github.com/acme/finance',
          branch: 'main',
          path: '.',
        },
        repo: 'https://github.com/acme/finance',
        path: '.',
      },
    });
    const r = await run(['--yes']);
    expect(r.exitCode).toBe(6);
    expect(r.json()).toMatchObject({
      error: {
        code: 'environments_not_set_up',
        message: expect.stringContaining('does not say where it lives in Staging'),
        hint: expect.stringContaining('environments.staging ({ repo, branch, path })'),
      },
    });
    expect(dev.callsTo('POST', PROMOTE)).toHaveLength(0);
  });

  test('the plan names where the project lives in the target, from its eigenpal.config.ts', async () => {
    dev.routes[`GET ${STATUS}`] = () => ({
      ...devStatus({ repository: 'acme/finance-test', branch: 'deploy/staging', folder: 'ops' }),
      mapping: 'project',
    });
    dev.routes[`POST ${PROMOTE}`] = () => promotion('planned');
    const r = await run(['1.8.0', '--to', 'staging', '--dry-run']);
    expect(r.exitCode).toBe(0);
    expect(r.json<{ plan: { into: unknown } }>().plan.into).toEqual({
      repository: 'acme/finance-test',
      branch: 'deploy/staging',
      path: 'ops',
      from: 'project',
    });
  });

  const MISSING = {
    name: 'deploy/staging',
    repository: 'acme/finance',
    exists: false,
    from: 'main',
  };

  test('a target branch that does not exist: refused without --create-branch, naming the flag', async () => {
    dev.routes[`POST ${PROMOTE}`] = () => promotion('planned', { targetBranch: MISSING });
    const r = await run(['1.8.0', '--to', 'staging', '--yes']);
    expect(r.exitCode).toBe(6);
    expect(r.json()).toMatchObject({
      error: {
        code: 'target_branch_missing',
        message: expect.stringContaining('deploy/staging does not exist in acme/finance'),
        hint: expect.stringContaining('--create-branch'),
        next: ['eigenpal promote 1.8.0 --to staging --create-branch --yes --project finance-ops'],
      },
    });
    // Only the plan was asked for: nothing is created or opened implicitly.
    expect(realCalls()).toHaveLength(0);
  });

  test('--dry-run reports whether the target branch exists, and changes nothing', async () => {
    dev.routes[`POST ${PROMOTE}`] = () => promotion('planned', { targetBranch: MISSING });
    const r = await run(['1.8.0', '--to', 'staging', '--dry-run']);
    expect(r.exitCode).toBe(0);
    const plan = r.json<{ plan: { targetBranch: unknown; next: string[] } }>().plan;
    expect(plan.targetBranch).toEqual({
      name: 'deploy/staging',
      exists: false,
      from: 'main',
      create: false,
    });
    expect(plan.next).toEqual([
      'eigenpal promote 1.8.0 --to staging --create-branch --yes --project finance-ops',
    ]);
    expect(realCalls()).toHaveLength(0);
  });

  test('--create-branch asks the server to create the missing target branch', async () => {
    dev.routes[`POST ${PROMOTE}`] = (call) =>
      call.body?.dryRun
        ? promotion('planned', { targetBranch: MISSING })
        : {
            status: 201,
            body: promotion('requested', {
              request: REQUEST,
              targetBranch: { ...MISSING, exists: true, created: true },
            }),
          };
    const r = await run(['1.8.0', '--to', 'staging', '--create-branch', '--yes']);
    expect(r.exitCode).toBe(0);
    expect(dev.callsTo('POST', PROMOTE).map((c) => c.body)).toEqual([
      { environment: 'staging', ref: 'v1.8.0', createBranch: true, dryRun: true },
      { environment: 'staging', ref: 'v1.8.0', createBranch: true },
    ]);
  });

  test('a host that refuses to create the branch: branch_create_refused, exit 6, says whom to ask', async () => {
    dev.routes[`POST ${PROMOTE}`] = (call) =>
      call.body?.dryRun
        ? promotion('planned', { targetBranch: MISSING })
        : refusal(
            409,
            'branch_create_refused',
            "EigenPal could not create deploy/staging in acme/finance with Dev's Git credential: the Git host refused (403).",
            { hint: 'Ask your Git admin to create deploy/staging from main.' }
          );
    const r = await run(['1.8.0', '--to', 'staging', '--create-branch', '--yes']);
    expect(r.exitCode).toBe(6);
    expect(r.json()).toMatchObject({
      error: {
        code: 'branch_create_refused',
        hint: expect.stringContaining('Ask your Git admin'),
      },
    });
  });

  test('no release yet: not_released, exit 6', async () => {
    dev.routes[`GET ${STATUS}`] = () => devStatus({}, []);
    const r = await run(['--yes']);
    expect(r.exitCode).toBe(6);
    expect(r.json()).toMatchObject({ error: { code: 'not_released' } });
  });

  test('a release that is not the latest: not_latest_release, exit 6, nothing asked; --ref is gone', async () => {
    dev.routes[`POST ${PROMOTE}`] = () =>
      refusal(
        409,
        'not_latest_release',
        'Only the latest release is promoted from Dev, and that is 1.8.0, not v1.7.1.',
        { hint: 'Promote 1.8.0, or make a new release first.' }
      );
    const r = await run(['1.7.1', '--to', 'staging', '--yes']);
    expect(r.exitCode).toBe(6);
    expect(r.json()).toMatchObject({
      error: { code: 'not_latest_release', hint: 'Promote 1.8.0, or make a new release first.' },
    });
    // The plan named the release the caller expected; nothing was promoted.
    expect(dev.callsTo('POST', PROMOTE).map((c) => c.body)).toEqual([
      { environment: 'staging', ref: 'v1.7.1', dryRun: true },
    ]);
    // A branch or a commit is no source: the flag that named one does not exist.
    const flag = await run(['--ref', 'hotfix/limit', '--yes']);
    expect(flag.exitCode).toBe(2);
    expect(realCalls()).toHaveLength(0);
  });

  test('a plan the release rules refuse: forbidden, exit 4, nothing asked', async () => {
    dev.routes[`POST ${PROMOTE}`] = () =>
      promotion('planned', { refusal: 'Members may not promote into Staging.' });
    const r = await run(['--yes']);
    expect(r.exitCode).toBe(4);
    expect(r.json()).toMatchObject({
      error: { code: 'forbidden', message: 'Members may not promote into Staging.' },
    });
    expect(realCalls()).toHaveLength(0);
  });

  test('a source commit whose build failed: build_failed, exit 1 (a check is never asked)', async () => {
    dev.routes[`POST ${PROMOTE}`] = () =>
      refusal(409, 'build_failed', 'The build of c0ffee1 failed: workflow.ts:1 Type error.');
    const r = await run(['--yes']);
    expect(r.exitCode).toBe(1);
    expect(r.json()).toMatchObject({ error: { code: 'build_failed', status: 409 } });
  });

  test('approval_required from the server: exit 6 with its request', async () => {
    dev.routes[`POST ${PROMOTE}`] = () =>
      refusal(409, 'approval_required', 'Staging asks for an approval first.', {
        request: { number: 14, url: REQUEST.url, state: 'open' },
      });
    const r = await run(['--yes']);
    expect(r.exitCode).toBe(6);
    expect(r.json()).toMatchObject({
      error: { code: 'approval_required', request: { url: REQUEST.url } },
    });
  });
});
