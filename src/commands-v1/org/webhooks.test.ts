import { afterEach, describe, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeServer, type FakeServer } from '../../kernel/testing';

/** Values that look like secrets, made at runtime (gitleaks). */
const SECRET = `s${Math.random().toString(36).slice(2)}${Date.now()}x`;
const ISSUED = `t${Math.random().toString(36).slice(2)}${Date.now()}`;

const PROJECT = { EIGENPAL_PROJECT: 'support' };
const LIST = {
  'GET /v1/automations': () => ({
    data: [
      {
        id: 'wf_1xxxxxxxxxxxxxxxxxxxx',
        name: 'slack-events',
        kind: 'workflow',
        project: { id: 'prj_1', slug: 'finance-ops' },
      },
    ],
    nextCursor: null,
  }),
};
const NONE = {
  bearer: false,
  url: false,
  signingSecret: false,
  previousSigningSecretExpiresAt: null,
  verifyToken: false,
  ownerId: null,
};

let server: FakeServer;
const posted = () => server.calls.filter((c) => c.method === 'POST').map((c) => c.body);
afterEach(() => server?.close());

describe('webhooks get', () => {
  test('an id shows the real name and links to its project, not the id', async () => {
    server = fakeServer({
      'GET /v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx': () => ({
        id: 'wf_1xxxxxxxxxxxxxxxxxxxx',
        name: 'slack-events',
        project: { id: 'prj_1', slug: 'finance-ops' },
      }),
      'GET /v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/webhook': () => ({ ...NONE, url: true }),
    });
    const r = await server.run(['webhooks', 'get', 'wf_1xxxxxxxxxxxxxxxxxxxx']);
    expect(r.exitCode).toBe(0);
    const doc = r.json() as { id: string; automation: string; url: string | null };
    expect(doc).toMatchObject({ id: 'wf_1xxxxxxxxxxxxxxxxxxxx', automation: 'slack-events' });
    expect(doc.url).toContain('/finance-ops/automations/slack-events');
  });

  test('shows which credentials exist, never a value', async () => {
    server = fakeServer({
      ...LIST,
      'GET /v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/webhook': () => ({
        ...NONE,
        url: true,
        signingSecret: true,
        ownerId: 'user_1',
        configured: true,
      }),
    });
    const r = await server.run(['webhooks', 'get', 'slack-events'], { env: PROJECT });
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({
      id: 'wf_1xxxxxxxxxxxxxxxxxxxx',
      automation: 'slack-events',
      secretUrl: true,
      bearer: false,
      signingSecret: true,
      verifyToken: false,
      ownerId: 'user_1',
    });
  });

  test('a workflow that is not live yet: the hint says to release it first', async () => {
    server = fakeServer({ 'GET /v1/automations': () => ({ data: [], nextCursor: null }) });
    const r = await server.run(['webhooks', 'rotate', 'intake'], { env: PROJECT });
    expect(r.exitCode).toBe(5);
    const { error } = r.json() as { error: { code: string; hint: string } };
    expect(error.code).toBe('not_found');
    expect(error.hint).toContain('release it with `eigenpal release`');
  });

  test('a workflow you do not manage exits 5', async () => {
    server = fakeServer({
      ...LIST,
      'GET /v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/webhook': () =>
        Response.json(
          { code: 'not_found', message: 'Automation not found', issues: [] },
          { status: 404 }
        ),
    });
    const r = await server.run(['webhooks', 'get', 'slack-events'], { env: PROJECT });
    expect(r.exitCode).toBe(5);
  });
});

describe('webhooks rotate', () => {
  test('found by its name alone, it still says which project it acted on', async () => {
    server = fakeServer({
      ...LIST,
      'GET /v1/projects': () => ({
        data: [
          { id: 'prj_1', slug: 'finance-ops' },
          { id: 'prj_2', slug: 'claims' },
        ],
      }),
      'GET /v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx': () => ({
        id: 'wf_1xxxxxxxxxxxxxxxxxxxx',
        name: 'slack-events',
        project: { id: 'prj_1', slug: 'finance-ops' },
      }),
      'GET /v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/webhook': () => ({ ...NONE, url: true }),
      'DELETE /v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/webhook': () => NONE,
    });
    const args = ['webhooks', 'revoke', 'slack-events', '--yes'];
    expect((await server.run(args)).json()).toMatchObject({ project: 'finance-ops' });
    const human = await server.run([...args, '--no-json']);
    expect(human.stdout).toContain('of slack-events in project finance-ops.');
  });

  test('creates a secret URL and prints it once', async () => {
    server = fakeServer({
      ...LIST,
      'GET /v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/webhook': () => NONE,
      'POST /v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/webhook': () => ({
        kind: 'url',
        token: `ephk_${ISSUED}`,
        path: `/api/hooks/ephk_${ISSUED}`,
      }),
    });
    const r = await server.run(['webhooks', 'rotate', 'slack-events'], { env: PROJECT });
    expect(r.exitCode).toBe(0);
    const doc = r.json<{ webhookUrl: string; created: boolean; kind: string }>();
    expect(doc.kind).toBe('url');
    expect(doc.created).toBe(true);
    expect(doc.webhookUrl).toEndWith(`/api/hooks/ephk_${ISSUED}`);
    expect(server.calls.at(-1)!.body).toEqual({ kind: 'url' });
  });

  test('replacing an existing one needs --yes without a terminal (exit 2), and nothing changes', async () => {
    server = fakeServer({
      ...LIST,
      'GET /v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/webhook': () => ({ ...NONE, bearer: true }),
      'POST /v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/webhook': () => ({ kind: 'bearer' }),
    });
    const r = await server.run(['webhooks', 'rotate', 'slack-events', '--kind', 'bearer'], {
      env: PROJECT,
    });
    expect(r.exitCode).toBe(2);
    expect(posted()).toEqual([{ kind: 'bearer', dryRun: true }]);
  });

  test('--dry-run creates nothing when there is no credential yet', async () => {
    server = fakeServer({
      ...LIST,
      'GET /v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/webhook': () => NONE,
      'POST /v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/webhook': () => ({ kind: 'bearer' }),
    });
    const r = await server.run(
      ['webhooks', 'rotate', 'slack-events', '--kind', 'bearer', '--dry-run'],
      { env: PROJECT }
    );
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({
      applied: false,
      plan: {
        summary: 'Create the bearer secret of slack-events in project support',
        kind: 'bearer',
      },
    });
    expect(posted()).toEqual([{ kind: 'bearer', dryRun: true }]);
  });

  test('what the server would refuse is refused before a plan is shown', async () => {
    for (const [status, args] of [
      [NONE, ['--dry-run']],
      [{ ...NONE, url: true }, []],
    ] as const) {
      server?.close();
      server = fakeServer({
        ...LIST,
        'GET /v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/webhook': () => status,
        'POST /v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/webhook': () =>
          Response.json(
            { code: 'webhook_credential_not_accepted', message: 'It lists "bearer".', issues: [] },
            { status: 409 }
          ),
      });
      const r = await server.run(['webhooks', 'rotate', 'slack-events', ...args], { env: PROJECT });
      expect(r.exitCode).toBe(6);
      expect(r.stdout + r.stderr).toContain('It lists');
      expect(posted()).toEqual([{ kind: 'url', dryRun: true }]);
    }
  });

  test('a server that does not know dryRun refuses the field: the plan is shown as before', async () => {
    server = fakeServer({
      ...LIST,
      'GET /v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/webhook': () => NONE,
      'POST /v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/webhook': () =>
        Response.json(
          { code: 'invalid_request', message: 'Unrecognized key: "dryRun"', issues: [] },
          { status: 400 }
        ),
    });
    const r = await server.run(['webhooks', 'rotate', 'slack-events', '--dry-run'], {
      env: PROJECT,
    });
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({ applied: false });
  });

  test('Twilio without a public base URL: the server refusal is shown with exit 6', async () => {
    const message =
      'Twilio signs the public URL it calls, and this installation has no public base URL. Set SERVER_BASE_URL.';
    server = fakeServer({
      ...LIST,
      'GET /v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/webhook': () => NONE,
      'POST /v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/webhook': () =>
        Response.json({ code: 'conflict', message, issues: [] }, { status: 409 }),
    });
    const r = await server.run(['webhooks', 'rotate', 'slack-events'], { env: PROJECT });
    expect(r.exitCode).toBe(6);
    expect(r.stdout + r.stderr).toContain('SERVER_BASE_URL');
  });

  test('a kind the live trigger does not accept: exit 6, and the way out is --kind', async () => {
    server = fakeServer({
      ...LIST,
      'GET /v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/webhook': () => NONE,
      'POST /v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/webhook': () =>
        Response.json(
          { code: 'webhook_credential_not_accepted', message: 'It lists "bearer".', issues: [] },
          { status: 409 }
        ),
    });
    const r = await server.run(['webhooks', 'rotate', 'slack-events'], { env: PROJECT });
    expect(r.exitCode).toBe(6);
    expect(r.stdout + r.stderr).toContain('It lists');
    expect(r.stdout + r.stderr).toContain('--kind bearer');
    expect(r.stdout + r.stderr).not.toContain('public base URL');
  });
});

test('rotate of an automation without a webhook trigger: exit 6, and the hint fits', async () => {
  server = fakeServer({
    ...LIST,
    'GET /v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/webhook': () => NONE,
    'POST /v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/webhook': () =>
      Response.json(
        { code: 'webhook_trigger_missing', message: 'No webhook trigger.', issues: [] },
        { status: 409 }
      ),
  });
  const r = await server.run(['webhooks', 'rotate', 'slack-events'], { env: PROJECT });
  expect(r.exitCode).toBe(6);
  expect(r.stdout + r.stderr).toContain('No webhook trigger.');
  expect(r.stdout + r.stderr).toContain('Nothing was created');
  expect(r.stdout + r.stderr).not.toContain('public base URL');
});

describe('webhooks revoke', () => {
  test('revokes only what exists, with --yes', async () => {
    server = fakeServer({
      ...LIST,
      'GET /v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/webhook': () => ({ ...NONE, url: true }),
      'DELETE /v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/webhook': () => NONE,
    });
    const r = await server.run(['webhooks', 'revoke', 'slack-events', '--yes'], {
      env: PROJECT,
    });
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({ secretUrl: false, changed: true });
    expect(server.calls.at(-1)!.path).toBe('/v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/webhook');
  });
});

describe('webhooks signing-secret', () => {
  test('a secret from @file is sent but never printed', async () => {
    server = fakeServer({
      ...LIST,
      'PUT /v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/webhook/signing-secret': () => ({
        ...NONE,
        signingSecret: true,
      }),
    });
    const file = join(server.cwd, 'secret.txt');
    writeFileSync(file, `${SECRET}\n`);
    const r = await server.run(
      ['webhooks', 'signing-secret', 'set', 'slack-events', `@${file}`, '--grace', '3600'],
      { env: PROJECT }
    );
    expect(r.exitCode).toBe(0);
    expect(r.stdout + r.stderr).not.toContain(SECRET);
    expect(server.calls.at(-1)!.body).toEqual({ secret: SECRET, graceSeconds: 3600 });
  });

  test('a secret as an argument is refused before any change (exit 2)', async () => {
    server = fakeServer({ ...LIST });
    const r = await server.run(['webhooks', 'signing-secret', 'set', 'slack-events', SECRET], {
      env: PROJECT,
    });
    expect(r.exitCode).toBe(2);
    expect(server.calls.some((c) => c.method === 'PUT')).toBe(false);
  });
});

describe('webhooks verify-token', () => {
  test('sets the token from @file and clears it with --yes', async () => {
    server = fakeServer({
      ...LIST,
      'PUT /v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/webhook/verify-token': () => ({
        ...NONE,
        verifyToken: true,
      }),
      'GET /v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/webhook': () => ({
        ...NONE,
        verifyToken: true,
      }),
      'DELETE /v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/webhook/verify-token': () => NONE,
    });
    const file = join(server.cwd, 'token.txt');
    writeFileSync(file, SECRET);
    const set = await server.run(['webhooks', 'verify-token', 'set', 'slack-events', `@${file}`], {
      env: PROJECT,
    });
    expect(set.exitCode).toBe(0);
    expect(set.json()).toMatchObject({ verifyToken: true });
    const cleared = await server.run(
      ['webhooks', 'verify-token', 'clear', 'slack-events', '--yes'],
      { env: PROJECT }
    );
    expect(cleared.exitCode).toBe(0);
    expect(cleared.json()).toMatchObject({ verifyToken: false, changed: true });
  });
});
