import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { fakeServer, type FakeServer } from '../../kernel/testing';
import { cli, environment, refusal, release, signedInHome, statusBody } from './lib/fake.testing';

const RELEASES = '/v1/projects/finance-ops/releases';
const STATUS = '/v1/projects/finance-ops/status';

let dev: FakeServer;
let home: { home: string; cleanup: () => void };

const withdrawn = { at: '2026-11-28T12:00:00.000Z', reason: 'withdrawn' };
const r180 = release('1.8.0', { live: true });
const r171 = release('1.7.1', { withdrawn });
const r170 = release('1.7.0');

beforeEach(() => {
  dev = fakeServer();
  home = signedInHome({ 'finance-dev': dev.url }, 'finance-dev');
  dev.routes[`GET ${RELEASES}`] = () => ({
    data: [r180, r171, r170],
    nextCursor: null,
    live: { buildId: r180.buildId, commit: r180.commit, release: '1.8.0' },
  });
  dev.routes[`GET ${STATUS}`] = () =>
    statusBody({
      environments: [
        environment('dev', { current: true, release: '1.8.0' }),
        environment('staging', { release: '1.7.0' }),
        environment('prod', { release: '1.7.0' }),
      ],
    });
  for (const r of [r180, r171, r170]) dev.routes[`GET ${RELEASES}/${r.version}`] = () => r;
});

afterEach(() => {
  dev.close();
  home.cleanup();
});

const run = (args: string[]) =>
  cli(['releases', ...args, '--project', 'finance-ops'], { home: home.home });
const url = () => `${dev.url}/finance-ops/settings?org=org_1#releases`;

describe('eigenpal releases list', () => {
  test('the table marks where each release is live, next to its number', async () => {
    const r = await cli(['releases', 'list', '--project', 'finance-ops', '--no-json'], {
      home: home.home,
      env: { NO_COLOR: '1' },
    });
    const row = r.stdout.split('\n').find((line) => line.startsWith('1.7.0'))!;
    expect(row).toContain('● staging, prod');
    // Dogfood R6 #15: never "live in live", and one release is "1 release".
    expect(r.stdout).not.toContain('live in');
  });

  test('newest first, with where each is live', async () => {
    const r = await run(['list']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toEqual({
      items: [
        {
          id: r180.id,
          version: '1.8.0',
          tag: 'v1.8.0',
          commit: r180.commit,
          createdAt: r180.createdAt,
          origin: 'cli',
          by: 'cli',
          withdrawn: null,
          liveIn: ['dev'],
          url: url(),
        },
        {
          id: r171.id,
          version: '1.7.1',
          tag: 'v1.7.1',
          commit: r171.commit,
          createdAt: r171.createdAt,
          origin: 'cli',
          by: 'cli',
          withdrawn,
          liveIn: [],
          url: url(),
        },
        {
          id: r170.id,
          version: '1.7.0',
          tag: 'v1.7.0',
          commit: r170.commit,
          createdAt: r170.createdAt,
          origin: 'cli',
          by: 'cli',
          withdrawn: null,
          liveIn: ['staging', 'prod'],
          url: url(),
        },
      ],
      nextCursor: null,
      warnings: [],
    });
  });

  test('--limit pages with an opaque cursor', async () => {
    const first = await run(['list', '--limit', '2']);
    const page = first.json<{ items: Array<{ version: string }>; nextCursor: string }>();
    expect(page.items.map((i) => i.version)).toEqual(['1.8.0', '1.7.1']);
    expect(typeof page.nextCursor).toBe('string');
    const second = await run(['list', '--limit', '2', '--cursor', page.nextCursor]);
    expect(second.json()).toMatchObject({ items: [{ version: '1.7.0' }], nextCursor: null });
  });

  test('a server without the status route: liveIn from the release itself', async () => {
    delete dev.routes[`GET ${STATUS}`];
    const r = await run(['list']);
    expect(r.exitCode).toBe(0);
    expect(r.json<{ items: Array<{ liveIn: string[] }> }>().items.map((i) => i.liveIn)).toEqual([
      ['here'],
      [],
      [],
    ]);
  });
});

describe('eigenpal releases get', () => {
  test('the release, null for what the server does not say', async () => {
    // Who made it, named as Studio names it (Dogfood R3 #15: CLI said `by cli`).
    dev.routes[`GET ${RELEASES}/1.7.0`] = () => ({ ...r170, createdByName: 'Dana Reviewer' });
    const r = await run(['get', 'v1.7.0']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toEqual({
      id: r170.id,
      version: '1.7.0',
      tag: 'v1.7.0',
      commit: r170.commit,
      buildId: r170.buildId,
      origin: 'cli',
      notes: null,
      createdAt: r170.createdAt,
      createdBy: 'usr_1',
      by: 'Dana Reviewer',
      withdrawn: null,
      liveIn: ['staging', 'prod'],
      url: url(),
      automations: null,
      evals: null,
      warnings: [],
    });
  });

  test('the eval scores recorded when it went live, per workflow (dogfood R7 #31)', async () => {
    // The pull request check of a release merged before its evals points here for the scores.
    const evals = [
      {
        automation: 'payment-review',
        kind: 'workflow',
        experimentId: 'evb_live1',
        state: 'succeeded',
        total: 12,
        completed: 12,
        passed: 11,
        failed: 0,
        errored: 1,
        avgScore: 0.9166,
      },
      {
        automation: 'refunds',
        kind: 'workflow',
        experimentId: 'evb_live2',
        state: 'running',
        total: 8,
        completed: 3,
        passed: 3,
        failed: 0,
        errored: 0,
        avgScore: null,
      },
    ];
    dev.routes[`GET ${RELEASES}/1.8.0`] = () => ({ ...r180, automations: [], evals });
    const r = await run(['get', '1.8.0']);
    expect(r.json().evals).toEqual([
      {
        automation: 'payment-review',
        kind: 'workflow',
        experimentId: 'evb_live1',
        state: 'succeeded',
        total: 12,
        completed: 12,
        passed: 11,
        failed: 0,
        errored: 1,
        avgScore: 0.9166,
        summary: '11 of 12 passed, average score 0.92, 1 errored (counted as 0)',
      },
      {
        automation: 'refunds',
        kind: 'workflow',
        experimentId: 'evb_live2',
        state: 'running',
        total: 8,
        completed: 3,
        passed: 3,
        failed: 0,
        errored: 0,
        avgScore: null,
        summary: 'running: 3 of 8 done',
      },
    ]);
    const human = await cli(['releases', 'get', '1.8.0', '--project', 'finance-ops', '--no-json'], {
      home: home.home,
      env: { NO_COLOR: '1' },
    });
    expect(human.stdout).toContain(
      'payment-review: 11 of 12 passed, average score 0.92, 1 errored (counted as 0) (evb_live1); refunds: running: 3 of 8 done (evb_live2)'
    );
  });

  test("the build's automations, changed since the release before; a person reads one line", async () => {
    const automations = [
      { name: 'credit-note-extraction', kind: 'agent', changed: false },
      { name: 'payment-review', kind: 'workflow', changed: true },
      { name: 'refunds', kind: 'workflow', changed: true, added: true },
    ];
    const hidden = [{ kind: 'workflow', count: 1 }];
    dev.routes[`GET ${RELEASES}/1.8.0`] = () => ({ ...r180, automations, hidden });
    const r = await run(['get', '1.8.0']);
    expect(r.json()).toMatchObject({ automations, hidden });
    const human = await cli(['releases', 'get', '1.8.0', '--project', 'finance-ops', '--no-json'], {
      home: home.home,
      env: { NO_COLOR: '1' },
    });
    expect(human.stdout).toContain(
      'credit-note-extraction (agent), payment-review (workflow, changed), refunds (workflow, new), 1 workflow you cannot open'
    );
  });

  test('an unknown release: not_found, exit 5, with the list command', async () => {
    const r = await run(['get', '9.9.9']);
    expect(r.exitCode).toBe(5);
    expect(r.json()).toMatchObject({
      error: { code: 'not_found', next: ['eigenpal releases list --project finance-ops'] },
    });
  });

  test('not a number: invalid_value, exit 2', async () => {
    const r = await run(['get', 'latest']);
    expect(r.exitCode).toBe(2);
  });
});

describe('eigenpal releases withdraw and restore', () => {
  const posts = (verb: string, version: string) =>
    dev.callsTo('POST', `${RELEASES}/${version}/${verb}`);

  test('withdraw --dry-run: the plan, nothing posted', async () => {
    const r = await run(['withdraw', '1.8.0', '--dry-run']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toEqual({
      plan: {
        summary: 'Withdraw finance-ops 1.8.0',
        project: 'finance-ops',
        version: '1.8.0',
        tag: 'v1.8.0',
        effect:
          'Ranges such as ^1 skip it from then on; the exact number still resolves. What is live stays live.',
        reason: null,
        next: ['eigenpal releases withdraw 1.8.0 --yes --project finance-ops'],
      },
      applied: false,
      warnings: [],
    });
    expect(posts('withdraw', '1.8.0')).toHaveLength(0);
  });

  test('withdraw without --yes: confirmation_required, exit 2', async () => {
    const r = await run(['withdraw', '1.8.0']);
    expect(r.exitCode).toBe(2);
    expect(r.json()).toMatchObject({ error: { code: 'confirmation_required' } });
    expect(posts('withdraw', '1.8.0')).toHaveLength(0);
  });

  test('withdraw --yes: changed true', async () => {
    dev.routes[`POST ${RELEASES}/1.8.0/withdraw`] = () => ({ ...r180, withdrawn });
    const r = await run(['withdraw', '1.8.0', '--reason', 'Wrong limit', '--yes']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toEqual({
      version: '1.8.0',
      withdrawn,
      reason: 'withdrawn',
      url: url(),
      changed: true,
      next: ['eigenpal releases restore 1.8.0 --project finance-ops'],
      warnings: [{ code: 'reason_not_recorded', message: expect.any(String) }],
    });
    expect(posts('withdraw', '1.8.0').map((c) => c.body)).toEqual([{ reason: 'Wrong limit' }]);
  });

  test('withdraw of a withdrawn release: changed false, nothing posted, no --yes needed', async () => {
    const r = await run(['withdraw', '1.7.1']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({ version: '1.7.1', changed: false });
    expect(posts('withdraw', '1.7.1')).toHaveLength(0);
  });

  test('withdraw of a release only a rollback withdrew: posted, so an undo leaves it withdrawn', async () => {
    dev.routes[`GET ${RELEASES}/1.8.0`] = () => ({
      ...r180,
      withdrawn: { ...withdrawn, reason: 'rolled_back' },
    });
    dev.routes[`POST ${RELEASES}/1.8.0/withdraw`] = () => ({ ...r180, withdrawn });
    const r = await run(['withdraw', '1.8.0', '--yes']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({ reason: 'withdrawn', changed: true });
  });

  test('withdrawn by someone else in between (409 withdraw_unchanged): changed false', async () => {
    dev.routes[`POST ${RELEASES}/1.8.0/withdraw`] = () =>
      refusal(409, 'withdraw_unchanged', 'Release 1.8.0 is withdrawn already.');
    const r = await run(['withdraw', '1.8.0', '--yes']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({ changed: false });
  });

  test('restore --yes: changed true', async () => {
    dev.routes[`POST ${RELEASES}/1.7.1/restore`] = () => ({ ...r171, withdrawn: null });
    const r = await run(['restore', '1.7.1', '--yes']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toEqual({
      version: '1.7.1',
      withdrawn: null,
      url: url(),
      changed: true,
      next: ['eigenpal promote 1.7.1 --dry-run --project finance-ops'],
      warnings: [],
    });
  });

  test('restore suggests no promotion where no environment follows this one', async () => {
    dev.routes[`POST ${RELEASES}/1.7.1/restore`] = () => ({ ...r171, withdrawn: null });
    for (const environments of [
      [environment('live', { current: true, release: '1.8.0' })],
      [environment('dev', { release: '1.8.0' }), environment('prod', { current: true })],
    ]) {
      dev.routes[`GET ${STATUS}`] = () => statusBody({ environments });
      const r = await run(['restore', '1.7.1', '--yes']);
      expect(r.exitCode).toBe(0);
      expect(r.json()).toMatchObject({
        changed: true,
        next: ['eigenpal releases get 1.7.1 --project finance-ops'],
      });
    }
  });

  test('restore of an unknown release: not_found, exit 5, nothing asked', async () => {
    const r = await run(['restore', '2.0.0']);
    expect(r.exitCode).toBe(5);
  });

  test('withdraw refused by the release rules: forbidden, exit 4', async () => {
    dev.routes[`POST ${RELEASES}/1.8.0/withdraw`] = () =>
      refusal(403, 'forbidden', 'You may not release in this project.');
    const r = await run(['withdraw', '1.8.0', '--yes']);
    expect(r.exitCode).toBe(4);
  });
});
