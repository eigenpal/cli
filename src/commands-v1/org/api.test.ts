import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeServer, type FakeServer } from '../../kernel/testing';

let server: FakeServer;
afterEach(() => server?.close());

describe('api', () => {
  test('GET prints the body as is, with --query merged into the path query', async () => {
    server = fakeServer({
      'GET /v1/runs': (req) => ({ data: [{ id: 'run_1' }], query: req.query }),
    });
    const r = await server.run(['api', 'GET', '/v1/runs?limit=1', '--query', 'status=failed']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchSnapshot();
  });

  test('--paginate follows nextCursor into one array', async () => {
    server = fakeServer({
      'GET /v1/reviews': (req) =>
        req.query.cursor
          ? { data: [{ id: 'hrt_2' }], nextCursor: null }
          : { data: [{ id: 'hrt_1' }], nextCursor: 'c2' },
    });
    const r = await server.run(['api', 'GET', '/v1/reviews', '--paginate']);
    expect(r.exitCode).toBe(0);
    expect(r.json<unknown[]>()).toEqual([{ id: 'hrt_1' }, { id: 'hrt_2' }]);
  });

  test('--paginate does not follow the offset paging 1.0 removed', async () => {
    server = fakeServer({
      'GET /v1/templates': () => ({ data: [{ id: 'a' }], total: 3 }),
    });
    const r = await server.run(['api', 'get', '/v1/templates', '--paginate']);
    expect(r.json<unknown[]>()).toEqual([{ id: 'a' }]);
    expect(server.calls).toHaveLength(1);
  });

  test('a method other than GET needs a yes without a terminal, and sends nothing', async () => {
    server = fakeServer({});
    const r = await server.run(['api', 'POST', '/v1/runs/run_1/cancel']);
    expect(r.exitCode).toBe(2);
    expect(r.doc()).toMatchSnapshot();
    expect(server.calls).toHaveLength(0);
  });

  test('says which project it adds to a path that names none', async () => {
    server = fakeServer({
      'DELETE /v1/automations/invoice': (req) => ({ project: req.query.project }),
    });
    const args = ['api', 'DELETE', '/v1/automations/invoice'];
    const env = { EIGENPAL_PROJECT: 'finance-ops' };
    const asked = await server.run(args, { env });
    expect(asked.stdout + asked.stderr).toContain(
      'DELETE /v1/automations/invoice in project finance-ops'
    );
    const sent = await server.run([...args, '--yes'], { env });
    expect(sent.json()).toEqual({ project: 'finance-ops' });
    // A path that names its project is sent, and shown, as it is.
    const named = await server.run(['api', 'DELETE', '/v1/automations/invoice?project=claims'], {
      env,
    });
    expect(named.stdout + named.stderr).not.toContain('in project');
  });

  test('the project of a key is shown by its name, and sent by its id', async () => {
    server = fakeServer({
      'GET /v1/auth/check': () => ({
        ok: true,
        tenantId: 'org_test',
        project: { id: 'prj_1', slug: 'finance-ops' },
      }),
      'POST /v1/runs/run_1/cancel': (req) => ({ project: req.query.project }),
    });
    const args = ['api', 'POST', '/v1/runs/run_1/cancel'];
    const asked = await server.run(args);
    expect(asked.stdout).toContain('/cancel in project finance-ops on');
    expect(asked.json()).toMatchObject({ error: { plan: { project: 'prj_1' } } });
    expect((await server.run([...args, '--yes'])).json()).toEqual({ project: 'prj_1' });
  });

  test('a saved sign-in names the linked project without asking the server about its key', async () => {
    let checks = 0;
    server = fakeServer({
      'GET /v1/auth/check': () => {
        checks++;
        return { ok: true, tenantId: 'org_test', project: null };
      },
      'DELETE /v1/automations/invoice': (req) => ({ project: req.query.project }),
    });
    mkdirSync(join(server.home, '.config/eigenpal'), { recursive: true });
    writeFileSync(
      join(server.home, '.config/eigenpal/credentials.json'),
      JSON.stringify({
        version: 1,
        current: 'work',
        profiles: { work: { apiKey: crypto.randomUUID(), baseUrl: server.url } },
      })
    );
    writeFileSync(join(server.cwd, 'eigenpal.config.ts'), 'export default {};\n');
    mkdirSync(join(server.cwd, '.eigenpal'), { recursive: true });
    writeFileSync(
      join(server.cwd, '.eigenpal/project.json'),
      JSON.stringify({
        version: 1,
        name: 'finance-ops',
        baseUrl: server.url,
        gitRepositoryPath: 'prj_1',
        remoteUrl: `${server.url}/projects/prj_1.git`,
        project: { id: 'prj_1', slug: 'finance-ops' },
      })
    );
    const env = { EIGENPAL_API_KEY: undefined, EIGENPAL_BASE_URL: undefined };
    const args = ['api', 'DELETE', '/v1/automations/invoice'];
    const asked = await server.run(args, { env });
    expect(asked.stdout).toContain('in project finance-ops on');
    expect((await server.run([...args, '--yes'], { env })).json()).toEqual({ project: 'prj_1' });
    expect(checks).toBe(0);
  });

  test('--yes sends the --data body', async () => {
    server = fakeServer({
      'PATCH /v1/projects/finance-ops': (req) => ({ ok: true, got: req.body }),
    });
    const r = await server.run([
      'api',
      'PATCH',
      '/v1/projects/finance-ops',
      '--data',
      '{"previews":false}',
      '--yes',
    ]);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toEqual({ ok: true, got: { previews: false } });
  });

  test('a 404 exits 5 with the error document', async () => {
    server = fakeServer({});
    const r = await server.run(['api', 'GET', '/v1/runs/run_9']);
    expect(r.exitCode).toBe(5);
    expect(r.json<{ error: { code: string; status: number } }>().error).toMatchObject({
      code: 'not_found',
      status: 404,
    });
  });

  test('bad input is refused before any call (exit 2)', async () => {
    server = fakeServer({});
    for (const argv of [
      ['api', 'FETCH', '/v1/runs'],
      ['api', 'GET', 'v1/runs'],
      ['api', 'GET', '/v1/runs', '--data', '{}'],
      ['api', 'POST', '/v1/runs', '--data', '{nope', '--yes'],
      ['api', 'GET', '/v1/runs', '--query', 'novalue'],
    ]) {
      const r = await server.run(argv);
      expect(r.exitCode).toBe(2);
    }
    expect(server.calls).toHaveLength(0);
  });
});
