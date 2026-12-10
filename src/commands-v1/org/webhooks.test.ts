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
    data: [{ id: 'wf_1', name: 'slack-events', kind: 'workflow', projectId: 'prj_1' }],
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
afterEach(() => server?.close());

describe('webhooks get', () => {
  test('shows which credentials exist, never a value', async () => {
    server = fakeServer({
      ...LIST,
      'GET /v1/automations/wf_1/webhook': () => ({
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
      id: 'wf_1',
      automation: 'slack-events',
      secretUrl: true,
      bearer: false,
      signingSecret: true,
      verifyToken: false,
      ownerId: 'user_1',
    });
  });

  test('a workflow you do not manage exits 5', async () => {
    server = fakeServer({
      ...LIST,
      'GET /v1/automations/wf_1/webhook': () =>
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
  test('creates a secret URL and prints it once', async () => {
    server = fakeServer({
      ...LIST,
      'GET /v1/automations/wf_1/webhook': () => NONE,
      'POST /v1/automations/wf_1/webhook': () => ({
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
      'GET /v1/automations/wf_1/webhook': () => ({ ...NONE, bearer: true }),
    });
    const r = await server.run(['webhooks', 'rotate', 'slack-events', '--kind', 'bearer'], {
      env: PROJECT,
    });
    expect(r.exitCode).toBe(2);
    expect(server.calls.some((c) => c.method === 'POST')).toBe(false);
  });

  test('Twilio without a public base URL: the server refusal is shown with exit 6', async () => {
    const message =
      'Twilio signs the public URL it calls, and this installation has no public base URL. Set SERVER_BASE_URL.';
    server = fakeServer({
      ...LIST,
      'GET /v1/automations/wf_1/webhook': () => NONE,
      'POST /v1/automations/wf_1/webhook': () =>
        Response.json({ code: 'conflict', message, issues: [] }, { status: 409 }),
    });
    const r = await server.run(['webhooks', 'rotate', 'slack-events'], { env: PROJECT });
    expect(r.exitCode).toBe(6);
    expect(r.stdout + r.stderr).toContain('SERVER_BASE_URL');
  });
});

describe('webhooks revoke', () => {
  test('revokes only what exists, with --yes', async () => {
    server = fakeServer({
      ...LIST,
      'GET /v1/automations/wf_1/webhook': () => ({ ...NONE, url: true }),
      'DELETE /v1/automations/wf_1/webhook': () => NONE,
    });
    const r = await server.run(['webhooks', 'revoke', 'slack-events', '--yes'], {
      env: PROJECT,
    });
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({ secretUrl: false, changed: true });
    expect(server.calls.at(-1)!.path).toBe('/v1/automations/wf_1/webhook');
  });
});

describe('webhooks signing-secret', () => {
  test('a secret from @file is sent but never printed', async () => {
    server = fakeServer({
      ...LIST,
      'PUT /v1/automations/wf_1/webhook/signing-secret': () => ({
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
      'PUT /v1/automations/wf_1/webhook/verify-token': () => ({ ...NONE, verifyToken: true }),
      'GET /v1/automations/wf_1/webhook': () => ({ ...NONE, verifyToken: true }),
      'DELETE /v1/automations/wf_1/webhook/verify-token': () => NONE,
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
