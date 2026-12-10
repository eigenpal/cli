/**
 * `eigenpal routes` (MULTI_REPO_PROMOTION_SPEC T18): a JSON snapshot per command, a dry run
 * that changes nothing, `get --json` into `set --config` as a no-op, and a delete that needs
 * a yes when no one is at a terminal.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeServer, type FakeServer } from '../../kernel/testing';

const RISK = {
  name: 'risk',
  origin: 'app',
  status: 'active',
  environments: [
    {
      name: 'dev',
      credential: 'risk-dev',
      repository: 'risk/automations',
      branch: 'develop',
      folder: '',
      visible: true,
    },
    {
      name: 'prod',
      credential: 'bank-prod',
      repository: 'bank/prod',
      branch: 'main',
      folder: 'risk',
      acceptsFrom: 'project_15_bot',
      visible: false,
    },
  ],
  projects: 2,
  problems: [],
};
const DEFAULT = {
  name: 'default',
  origin: 'default',
  status: 'active',
  environments: [
    {
      name: 'dev',
      credential: 'automations',
      repository: 'eig/automations',
      branch: 'develop',
      folder: '',
      visible: true,
    },
    {
      name: 'prod',
      credential: 'eig-prod',
      repository: 'eig/prod',
      branch: 'main',
      folder: '',
      visible: false,
    },
  ],
  projects: 1,
  problems: [],
};
const SETTINGS = {
  locked: false,
  environment: 'dev',
  path: [
    { name: 'dev', label: 'Dev', url: null },
    { name: 'prod', label: 'Prod', url: null },
  ],
};
const LIST = { data: [DEFAULT, RISK], nextCursor: null };
const plan = (changes: string[], created = false) => ({
  plan: {
    route: 'risk',
    created,
    changes,
    issues: [],
    checks: [
      {
        environment: 'dev',
        visible: true,
        writesAs: 'project_7_bot',
        branchExists: true,
        problem: null,
      },
    ],
  },
  applied: false,
});

let server: FakeServer;
afterEach(() => server?.close());

const writes = () => server.calls.filter((c) => c.method !== 'GET' && !c.query.dryRun);

describe('routes list and get', () => {
  test('list: one column per environment', async () => {
    server = fakeServer({
      'GET /v1/promotion': () => SETTINGS,
      'GET /v1/promotion/routes': () => LIST,
    });
    const r = await server.run(['routes', 'list']);
    expect(r.exitCode).toBe(0);
    expect(r.doc()).toMatchSnapshot();
  });

  test('get: the document set takes, and what this installation sees', async () => {
    server = fakeServer({ 'GET /v1/promotion/routes/risk': () => RISK });
    const r = await server.run(['routes', 'get', 'risk']);
    expect(r.exitCode).toBe(0);
    expect(r.doc()).toMatchSnapshot();
  });

  test('an installation that does not promote says so, with a hint that names what to do', async () => {
    const off = () => ({
      status: 409,
      body: { code: 'promotion_disabled', message: 'This installation does not promote.' },
    });
    server = fakeServer({ 'GET /v1/promotion': off, 'GET /v1/promotion/routes': off });
    const r = await server.run(['routes', 'list']);
    expect(r.exitCode).toBe(6);
    const error = (r.doc() as { error: { message: string; hint: string } }).error;
    expect(error.message).toBe(
      'This installation does not promote, so it has no promotion routes.'
    );
    expect(error.hint).toContain('eigenpal release');
  });

  test('an unknown route exits 5', async () => {
    server = fakeServer({});
    const r = await server.run(['routes', 'get', 'nope']);
    expect(r.exitCode).toBe(5);
  });
});

describe('routes set', () => {
  test('get --json into set --config is a no-op: nothing is written', async () => {
    server = fakeServer({
      'GET /v1/promotion/routes/risk': () => RISK,
      'PUT /v1/promotion/routes/risk': () => plan([]),
    });
    const got = await server.run(['routes', 'get', 'risk']);
    const file = join(server.cwd, 'risk.json');
    writeFileSync(file, got.stdout);
    const r = await server.run(['routes', 'set', 'risk', '--config', `@${file}`]);
    expect(r.exitCode).toBe(0);
    expect(r.doc()).toMatchSnapshot();
    expect(writes()).toEqual([]);
    // The document sent is the route alone, without what get adds for a person.
    const sent = server.calls.find((c) => c.method === 'PUT')!.body as { environments: object[] };
    expect(sent.environments[1]).toEqual({
      name: 'prod',
      credential: 'bank-prod',
      repository: 'bank/prod',
      branch: 'main',
      folder: 'risk',
      acceptsFrom: 'project_15_bot',
    });
  });

  test('--dry-run prints the plan, changes nothing and exits 0', async () => {
    server = fakeServer({
      'PUT /v1/promotion/routes/risk': () => plan(['environments.prod.folder']),
    });
    const file = join(server.cwd, 'risk.json');
    writeFileSync(file, JSON.stringify({ environments: RISK.environments }));
    const r = await server.run(['routes', 'set', 'risk', '--config', `@${file}`, '--dry-run']);
    expect(r.exitCode).toBe(0);
    expect(r.doc()).toMatchSnapshot();
    expect(writes()).toEqual([]);
  });

  test('a new route is created without asking; replacing one needs a yes', async () => {
    server = fakeServer({ 'PUT /v1/promotion/routes/risk': () => plan(['environments'], true) });
    const file = join(server.cwd, 'risk.json');
    writeFileSync(file, JSON.stringify({ environments: RISK.environments }));
    const created = await server.run(['routes', 'set', 'risk', '--config', `@${file}`]);
    expect(created.exitCode).toBe(0);
    expect(created.doc()).toMatchSnapshot();
    server.routes['PUT /v1/promotion/routes/risk'] = () => plan(['environments.prod.folder']);
    const replaced = await server.run(['routes', 'set', 'risk', '--config', `@${file}`]);
    expect(replaced.exitCode).toBe(2);
    expect(writes()).toHaveLength(1);
  });

  test("the server's codes come through as they are", async () => {
    server = fakeServer({
      'PUT /v1/promotion/routes/risk': () => ({
        ...plan([]),
        plan: {
          ...plan([]).plan,
          changes: ['environments'],
          issues: [
            {
              code: 'location_taken',
              message: 'risk/ in bank/prod is already used by the route finance in prod.',
              field: 'environments.prod.folder',
              other: 'finance',
            },
          ],
        },
      }),
    });
    const file = join(server.cwd, 'risk.json');
    writeFileSync(file, JSON.stringify({ environments: RISK.environments }));
    const r = await server.run(['routes', 'set', 'risk', '--config', `@${file}`, '--yes']);
    expect(r.exitCode).toBe(6);
    expect(r.stdout + r.stderr).toContain('location_taken');
    expect(writes()).toEqual([]);
  });
});

describe('routes delete', () => {
  test('without --yes in a script it is refused and nothing is deleted', async () => {
    server = fakeServer({ 'GET /v1/promotion/routes/risk': () => RISK });
    const r = await server.run(['routes', 'delete', 'risk']);
    expect(r.exitCode).toBe(2);
    expect(writes()).toEqual([]);
  });

  test('with --yes it deletes', async () => {
    server = fakeServer({
      'GET /v1/promotion/routes/risk': () => RISK,
      'DELETE /v1/promotion/routes/risk': () => ({
        plan: { route: 'risk', projects: [] },
        applied: true,
      }),
    });
    const r = await server.run(['routes', 'delete', 'risk', '--yes']);
    expect(r.exitCode).toBe(0);
    expect(r.doc()).toMatchSnapshot();
  });
});
