import { afterEach, describe, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeServer, type FakeServer } from '../../kernel/testing';

/** Made at runtime so no fixture looks like a credential (gitleaks). */
const PASSWORD = `p${Math.random().toString(36).slice(2)}`;

const SMTP = {
  id: 'ems_smtp1',
  name: 'outbox',
  enabled: true,
  transport: 'smtp',
  fromEmail: 'noreply@example.com',
  fromName: 'EigenPal',
  host: 'smtp.example.com',
  port: 587,
  security: 'starttls',
  username: 'mailer',
  passwordConfigured: true,
  caPemConfigured: false,
  createdAt: '2026-11-01T10:00:00.000Z',
  updatedAt: '2026-11-01T10:00:00.000Z',
};

const RESEND = {
  id: 'ems_resend1',
  name: 'alerts',
  enabled: false,
  transport: 'resend',
  fromEmail: 'alerts@example.com',
  fromName: 'Alerts',
  apiKeyConfigured: true,
  createdAt: '2026-11-01T10:00:00.000Z',
  updatedAt: '2026-11-02T10:00:00.000Z',
};

let server: FakeServer;
afterEach(() => server?.close());

const list = () => ({ data: [SMTP, RESEND], nextCursor: null });

describe('email-servers list and get', () => {
  test('list wraps the server cursor in its own', async () => {
    server = fakeServer({ 'GET /v1/email-servers': list });
    const r = await server.run(['email-servers', 'list', '--limit', '2']);
    expect(r.exitCode).toBe(0);
    expect(r.doc()).toMatchSnapshot();
    expect(server.calls[0]!.query).toEqual({ limit: '2' });
  });

  test('get by name redacts anything secret the server might leak', async () => {
    server = fakeServer({
      'GET /v1/email-servers': () => ({
        ...list(),
        data: [{ ...SMTP, password: PASSWORD }, RESEND],
      }),
    });
    const r = await server.run(['email-servers', 'get', 'outbox']);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).not.toContain(PASSWORD);
    expect(r.doc()).toMatchSnapshot();
  });

  test('an older server whose name looks like an id is still found by it', async () => {
    server = fakeServer({
      'GET /v1/email-servers/ems_alerts': () => Response.json({ message: 'no' }, { status: 404 }),
      'GET /v1/email-servers': () => ({
        data: [{ ...RESEND, name: 'ems_alerts' }],
        nextCursor: null,
      }),
    });
    const r = await server.run(['email-servers', 'get', 'ems_alerts']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({ id: 'ems_resend1', name: 'ems_alerts' });
  });

  test('an unknown name exits 5', async () => {
    server = fakeServer({ 'GET /v1/email-servers': list });
    const r = await server.run(['email-servers', 'get', 'nope']);
    expect(r.exitCode).toBe(5);
  });
});

describe('email-servers set', () => {
  test('a new name creates the server from the document, secrets included, and prints none', async () => {
    server = fakeServer({
      'GET /v1/email-servers': () => ({ data: [], nextCursor: null }),
      'POST /v1/email-servers': () => SMTP,
    });
    const file = join(server.cwd, 'smtp.json');
    writeFileSync(
      file,
      JSON.stringify({
        transport: 'smtp',
        host: 'smtp.example.com',
        fromEmail: 'noreply@example.com',
        fromName: 'EigenPal',
        username: 'mailer',
        password: PASSWORD,
      })
    );
    const r = await server.run(['email-servers', 'set', 'outbox', '--config', `@${file}`]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout + r.stderr).not.toContain(PASSWORD);
    expect(r.doc()).toMatchSnapshot();
    expect(server.calls.at(-1)!.body).toMatchObject({
      name: 'outbox',
      transport: 'smtp',
      port: 587,
      security: 'starttls',
      password: PASSWORD,
    });
  });

  test('an existing name replaces its settings with a PATCH', async () => {
    server = fakeServer({
      'GET /v1/email-servers': list,
      'PATCH /v1/email-servers/ems_resend1': () => ({ ...RESEND, enabled: true }),
    });
    const file = join(server.cwd, 'on.json');
    writeFileSync(file, '{"enabled": true}');
    const r = await server.run(['email-servers', 'set', 'alerts', '--config', `@${file}`]);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({
      id: 'ems_resend1',
      status: 'enabled',
      changed: true,
      created: false,
    });
    expect(server.calls.at(-1)!.body).toEqual({ enabled: true });
  });

  /** `set outbox` with this document; what it answered and the PATCH it sent, if any. */
  async function setOutbox(fields: Record<string, unknown>) {
    server = fakeServer({
      'GET /v1/email-servers': list,
      'PATCH /v1/email-servers/ems_smtp1': () => SMTP,
    });
    const file = join(server.cwd, 'smtp.json');
    const base = {
      transport: 'smtp',
      host: SMTP.host,
      fromEmail: SMTP.fromEmail,
      fromName: 'Billing',
    };
    writeFileSync(file, JSON.stringify({ ...base, ...fields }));
    const r = await server.run(['email-servers', 'set', 'outbox', '--config', `@${file}`]);
    return { r, sent: server.calls.find((c) => c.method === 'PATCH')?.body };
  }

  test('an update keeps the stored port and security that are left out', async () => {
    const same = await setOutbox({});
    expect(same.r.exitCode).toBe(0);
    expect(same.sent).toMatchObject({ port: 587, security: 'starttls', fromName: 'Billing' });
    expect((await setOutbox({ port: 2525 })).sent).toMatchObject({
      port: 2525,
      security: 'starttls',
    });
  });

  test('a new port that rarely goes with the stored security asks for security', async () => {
    const { r, sent } = await setOutbox({ port: 465 });
    expect(r.exitCode).toBe(1);
    expect(sent).toBeUndefined();
    const { error } = r.json<{ error: { message: string; issues: Array<{ field: string }> } }>();
    expect(error.message).toContain('Port 465 usually goes with security "tls"');
    expect(error.issues.map((i) => i.field)).toEqual(['security']);
    // Unusual, but somebody said so.
    expect((await setOutbox({ port: 465, security: 'starttls' })).sent).toMatchObject({
      port: 465,
      security: 'starttls',
    });
  });

  test('an incomplete SMTP replacement is refused locally with issues (exit 1)', async () => {
    server = fakeServer({ 'GET /v1/email-servers': list });
    const file = join(server.cwd, 'bad.json');
    writeFileSync(file, '{"transport": "smtp", "host": "smtp.other.example"}');
    const r = await server.run(['email-servers', 'set', 'outbox', '--config', `@${file}`]);
    expect(r.exitCode).toBe(1);
    const err = r.json<{ error: { code: string; issues: Array<{ field: string }> } }>().error;
    expect(err.code).toBe('validation_failed');
    expect(err.issues.map((i) => i.field)).toContain('port');
    expect(server.calls.some((s) => s.method === 'PATCH')).toBe(false);
  });

  test('a document that is not JSON exits 2', async () => {
    server = fakeServer({});
    const file = join(server.cwd, 'x.json');
    writeFileSync(file, 'not json');
    const r = await server.run(['email-servers', 'set', 'outbox', '--config', `@${file}`]);
    expect(r.exitCode).toBe(2);
  });
});

describe('email-servers test and delete', () => {
  test('test sends to --to and reports the check', async () => {
    server = fakeServer({
      'GET /v1/email-servers': list,
      'POST /v1/email-servers/ems_smtp1/test': () => ({
        ok: true,
        transport: 'smtp',
        messageId: 'msg_1',
      }),
    });
    const r = await server.run(['email-servers', 'test', 'outbox', '--to', 'ops@example.com']);
    expect(r.exitCode).toBe(0);
    expect(r.doc()).toMatchSnapshot();
    expect(server.calls.at(-1)!.body).toEqual({ to: 'ops@example.com' });
  });

  test('a failed send prints the record and exits 1', async () => {
    server = fakeServer({
      'GET /v1/email-servers': list,
      'POST /v1/email-servers/ems_smtp1/test': () => ({ ok: false, error: 'Connection refused' }),
    });
    const r = await server.run(['email-servers', 'test', 'outbox', '--to', 'ops@example.com']);
    expect(r.exitCode).toBe(1);
    expect(r.json()).toMatchObject({ ok: false, checks: [{ name: 'send', ok: false }] });
  });

  test('test without --to is a usage error (exit 2)', async () => {
    server = fakeServer({});
    const r = await server.run(['email-servers', 'test', 'outbox']);
    expect(r.exitCode).toBe(2);
  });

  test('delete needs a yes, then deletes by id', async () => {
    server = fakeServer({
      'GET /v1/email-servers/ems_smtp1': () => SMTP,
      'DELETE /v1/email-servers/ems_smtp1': () => ({ deleted: true, id: 'ems_smtp1' }),
    });
    const refused = await server.run(['email-servers', 'delete', 'ems_smtp1']);
    expect(refused.exitCode).toBe(2);
    expect(server.calls.some((s) => s.method === 'DELETE')).toBe(false);
    const r = await server.run(['email-servers', 'delete', 'ems_smtp1', '--yes']);
    expect(r.exitCode).toBe(0);
    expect(r.doc()).toMatchSnapshot();
  });
});
