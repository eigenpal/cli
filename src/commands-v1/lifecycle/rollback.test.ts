import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { fakeServer, type FakeServer } from '../../kernel/testing';
import { cli, environment, refusal, release, signedInHome, statusBody } from './lib/fake.testing';

const ROLLBACK = '/v1/projects/finance-ops/rollback';
const RELEASES = '/v1/projects/finance-ops/releases';
const STATUS = '/v1/projects/finance-ops/status';

let staging: FakeServer;
let dev: FakeServer;
let home: { home: string; cleanup: () => void };

const r180 = release('1.8.0', { live: true });
const r170 = release('1.7.0');

const answer = (status: 'planned' | 'rolled_back', over: Record<string, unknown> = {}) => ({
  status,
  project: { id: 'prj_1', slug: 'finance-ops' },
  environment: { name: 'staging', label: 'Staging' },
  from: { id: r180.buildId, commit: r180.commit, digest: null },
  to: { id: r170.buildId, commit: r170.commit, digest: null },
  changed: ['payment-review'],
  note: 'A rollback archives workflows and agents added after the target build.',
  release: '1.7.0',
  withdrawn: ['1.8.0'],
  refusal: null,
  ...over,
});

beforeEach(() => {
  dev = fakeServer();
  staging = fakeServer();
  home = signedInHome({ 'finance-dev': dev.url, 'finance-staging': staging.url }, 'finance-dev');
  // --env staging: Dev says where Staging runs; the call goes to Staging.
  dev.routes[`GET ${STATUS}`] = () =>
    statusBody({
      environments: [
        environment('dev', { current: true, url: dev.url }),
        environment('staging', { url: staging.url }),
      ],
    });
  staging.routes[`GET ${RELEASES}`] = () => ({ data: [r180, r170], nextCursor: null, live: null });
  staging.routes[`POST ${ROLLBACK}`] = (call) =>
    answer(call.body?.dryRun ? 'planned' : 'rolled_back');
});

afterEach(() => {
  dev.close();
  staging.close();
  home.cleanup();
});

const run = (args: string[]) =>
  cli(['rollback', ...args, '--env', 'staging', '--project', 'finance-ops'], { home: home.home });
const realCalls = () => staging.callsTo('POST', ROLLBACK).filter((c) => !c.body?.dryRun);

describe('eigenpal rollback', () => {
  test('makes the previous build live in the environment --env names, withdraws the release it leaves', async () => {
    const r = await run(['--yes']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toEqual({
      project: 'finance-ops',
      environment: 'staging',
      from: { release: '1.8.0', commit: r180.commit, buildId: r180.buildId },
      to: { release: '1.7.0', commit: r170.commit, buildId: r170.buildId },
      status: 'live',
      withdrawn: ['1.8.0'],
      url: `${staging.url}/finance-ops/settings?org=org_1#releases`,
      changed: true,
      next: [
        'eigenpal status --env staging --project finance-ops',
        'eigenpal releases list --env staging --project finance-ops',
      ],
      warnings: [],
    });
    expect(staging.callsTo('POST', ROLLBACK).map((c) => c.body)).toEqual([
      { environment: 'staging', dryRun: true },
      { environment: 'staging' },
    ]);
    expect(dev.callsTo('POST', ROLLBACK)).toHaveLength(0);
  });

  test('--dry-run shows the plan and changes nothing', async () => {
    const queueChanges = [{ name: 'checks', change: 'modified' }];
    staging.routes[`POST ${ROLLBACK}`] = () => answer('planned', { queueChanges });
    const r = await run(['1.7.0', '--keep-release', '--dry-run']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toEqual({
      plan: {
        summary: 'Roll back finance-ops in Staging from 1.8.0 to 1.7.0',
        project: 'finance-ops',
        environment: 'staging',
        from: { release: '1.8.0', commit: r180.commit, buildId: r180.buildId },
        to: { release: '1.7.0', commit: r170.commit, buildId: r170.buildId },
        queueChanges,
        withdrawn: ['1.8.0'],
        note: 'A rollback archives workflows and agents added after the target build.',
        next: ['eigenpal rollback 1.7.0 --keep-release --yes --env staging --project finance-ops'],
      },
      applied: false,
      warnings: [],
    });
    expect(staging.callsTo('POST', ROLLBACK).map((c) => c.body)).toEqual([
      { environment: 'staging', to: '1.7.0', keepRelease: true, dryRun: true },
    ]);
  });

  test('without a terminal and without --yes: confirmation_required, exit 2', async () => {
    const r = await run([]);
    expect(r.exitCode).toBe(2);
    expect(r.json()).toMatchObject({
      error: { code: 'confirmation_required', applied: false, plan: { withdrawn: ['1.8.0'] } },
    });
    expect(realCalls()).toHaveLength(0);
  });

  test('the release named is live already: changed false, exit 0', async () => {
    staging.routes[`POST ${ROLLBACK}`] = () =>
      refusal(409, 'already_live', 'Release 1.7.0 is what is live already.');
    const r = await run(['1.7.0', '--yes']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({ changed: false, status: 'live', to: { release: '1.7.0' } });
  });

  test.each([
    ['nothing earlier to go back to', [], 409, 'no_previous_build', 6, 'conflict'],
    ['an unknown release', ['1.2.0'], 404, 'release_not_found', 5, 'not_found'],
    ['approval_required from the server', [], 409, 'approval_required', 6, 'approval_required'],
  ])('%s', async (_, args, status, code, exitCode, cliCode) => {
    staging.routes[`POST ${ROLLBACK}`] = () => refusal(status, code, `Refused: ${code}.`);
    const r = await run([...args, '--yes']);
    expect(r.exitCode).toBe(exitCode);
    expect(r.json()).toMatchObject({ error: { code: cliCode } });
  });

  test('the release rules refuse: forbidden, exit 4, before asking', async () => {
    staging.routes[`POST ${ROLLBACK}`] = () =>
      answer('planned', { refusal: 'Members may not roll back Staging.' });
    const r = await run([]);
    expect(r.exitCode).toBe(4);
    expect(r.json()).toMatchObject({ error: { code: 'forbidden' } });
  });

  test('an environment of the project as the version: usage, exit 2, with the --env form', async () => {
    staging.routes[`GET ${STATUS}`] = () =>
      statusBody({
        environments: [
          environment('dev'),
          environment('staging', { current: true }),
          environment('uat'),
        ],
      });
    const r = await run(['uat']);
    expect(r.exitCode).toBe(2);
    expect(r.json()).toMatchObject({
      error: { code: 'usage', next: ['eigenpal rollback --env uat --project finance-ops'] },
    });
    expect(staging.callsTo('POST', ROLLBACK)).toHaveLength(0);
  });
});
