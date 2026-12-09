import { afterEach, describe, expect, test } from 'bun:test';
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
