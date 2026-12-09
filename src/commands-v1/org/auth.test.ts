import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { fakeServer, type FakeServer } from '../../kernel/testing';
import { normalizeBaseUrl } from './lib/base-url';
import { promptHidden } from './lib/common';

const CLI = resolve(import.meta.dir, '..', '..', 'cli.ts');
/** Keys made at runtime (gitleaks). */
const KEY = `k${Math.random().toString(36).slice(2)}`;
const OTHER_KEY = `k${Math.random().toString(36).slice(2)}`;

let server: FakeServer;
afterEach(() => server?.close());

function credentialsPath(home: string): string {
  return join(home, '.config', 'eigenpal', 'credentials.json');
}

function writeProfiles(home: string, current: string, profiles: Record<string, unknown>): void {
  mkdirSync(join(home, '.config', 'eigenpal'), { recursive: true });
  writeFileSync(credentialsPath(home), JSON.stringify({ current, profiles }), { mode: 0o600 });
}

/** The bin as a child process, with stdin (the in-process runner has none). */
async function spawnCli(args: string[], home: string, stdin: string) {
  const child = Bun.spawn(['bun', CLI, ...args], {
    env: {
      ...process.env,
      HOME: home,
      EIGENPAL_API_KEY: '',
      EIGENPAL_BASE_URL: '',
      EIGENPAL_PROFILE: '',
    },
    stdin: new Blob([stdin]),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, exitCode };
}

describe('auth login --with-token', () => {
  test('checks the key, saves a profile named after the organization, never prints the key', async () => {
    server = fakeServer({});
    const r = await spawnCli(
      ['auth', 'login', '--with-token', '--base-url', server.url],
      server.home,
      `${KEY}\n`
    );
    expect(r.exitCode).toBe(0);
    expect(r.stdout + r.stderr).not.toContain(KEY);
    const doc = JSON.parse(r.stdout.replaceAll(server.url, 'http://eigenpal.test'));
    expect(doc).toMatchSnapshot();
    const saved = JSON.parse(readFileSync(credentialsPath(server.home), 'utf8'));
    expect(saved.current).toBe('finance');
    expect(saved.profiles.finance).toMatchObject({
      apiKey: KEY,
      baseUrl: server.url,
      organizationId: 'org_test',
    });
  });

  test('--profile names the profile', async () => {
    server = fakeServer({});
    const r = await spawnCli(
      ['auth', 'login', '--with-token', '--base-url', server.url, '--profile', 'finance-dev'],
      server.home,
      KEY
    );
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(r.stdout).profile).toBe('finance-dev');
  });

  test('a refused key exits 4 and saves nothing', async () => {
    server = fakeServer({});
    const refusing = Bun.serve({
      port: 0,
      fetch: () =>
        Response.json(
          { code: 'key_rejected', message: 'Invalid key', hint: 'x', issues: [] },
          { status: 401 }
        ),
    });
    try {
      const url = `http://127.0.0.1:${refusing.port}`;
      const r = await spawnCli(
        ['auth', 'login', '--with-token', '--base-url', url],
        server.home,
        KEY
      );
      expect(r.exitCode).toBe(4);
      expect(JSON.parse(r.stdout).error.code).toBe('key_rejected');
      expect(() => readFileSync(credentialsPath(server.home))).toThrow();
    } finally {
      await refusing.stop(true);
    }
  });

  test('without a terminal and without --with-token: usage (exit 2)', async () => {
    server = fakeServer({});
    const r = await server.run(['auth', 'login'], { env: { EIGENPAL_API_KEY: '' } });
    expect(r.exitCode).toBe(2);
    expect(r.json<{ error: { next: string[] } }>().error.next).toEqual([
      'eigenpal auth login --with-token',
    ]);
  });

  test('input closed at the key prompt (Ctrl+D): a usage error, not a prompt left waiting', async () => {
    const input = new PassThrough();
    const answer = promptHidden('Paste the API key (hidden): ', input);
    input.end();
    await expect(answer).rejects.toMatchObject({ code: 'usage' });
  });
});

describe('auth list, use, logout', () => {
  const profiles = (url: string) => ({
    'finance-dev': {
      apiKey: KEY,
      baseUrl: url,
      organizationId: 'org_1',
      organizationName: 'Finance',
    },
    'finance-prod': {
      apiKey: OTHER_KEY,
      baseUrl: 'https://prod.example.com',
      organizationId: 'org_1',
      organizationName: 'Finance',
      project: { id: 'prj_1', slug: 'finance-ops' },
    },
  });

  test('list marks the active profile and never shows a key', async () => {
    server = fakeServer({});
    writeProfiles(server.home, 'finance-dev', profiles(server.url));
    const r = await server.run(['auth', 'list'], { env: { EIGENPAL_API_KEY: '' } });
    expect(r.exitCode).toBe(0);
    expect(r.stdout).not.toContain(KEY);
    expect(r.stdout).not.toContain(OTHER_KEY);
    expect(r.doc()).toMatchSnapshot();
  });

  test('list shows a sign-in from EIGENPAL_API_KEY as the one in use', async () => {
    server = fakeServer({});
    writeProfiles(server.home, 'finance-dev', profiles(server.url));
    const r = await server.run(['auth', 'list'], {
      env: { EIGENPAL_API_KEY: KEY, EIGENPAL_BASE_URL: 'https://dev.example.com/' },
    });
    expect(r.stdout).not.toContain(KEY);
    const items = r.json<{ items: Array<Record<string, unknown>> }>().items;
    expect(items[0]).toEqual({
      profile: null,
      source: 'env',
      server: 'https://dev.example.com',
      organization: null,
      keyProject: null,
      active: true,
    });
    expect(items.slice(1).map((i) => i.active)).toEqual([false, false]);
  });

  test('use switches, and says when it was already so', async () => {
    server = fakeServer({});
    writeProfiles(server.home, 'finance-dev', profiles(server.url));
    const r = await server.run(['auth', 'use', 'finance-prod'], { env: { EIGENPAL_API_KEY: '' } });
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({ profile: 'finance-prod', changed: true });
    expect(JSON.parse(readFileSync(credentialsPath(server.home), 'utf8')).current).toBe(
      'finance-prod'
    );
    const again = await server.run(['auth', 'use', 'finance-prod'], {
      env: { EIGENPAL_API_KEY: '' },
    });
    expect(again.json()).toMatchObject({ changed: false });
  });

  test('use of an unknown profile exits 5', async () => {
    server = fakeServer({});
    writeProfiles(server.home, 'finance-dev', profiles(server.url));
    const r = await server.run(['auth', 'use', 'nope'], { env: { EIGENPAL_API_KEY: '' } });
    expect(r.exitCode).toBe(5);
  });

  test('logout --profile removes that profile, not the active one', async () => {
    server = fakeServer({});
    writeProfiles(server.home, 'finance-dev', profiles(server.url));
    const r = await server.run(['auth', 'logout', '--profile', 'finance-prod'], {
      env: { EIGENPAL_API_KEY: '' },
    });
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({ profile: 'finance-prod', active: 'finance-dev' });
    expect(
      Object.keys(JSON.parse(readFileSync(credentialsPath(server.home), 'utf8')).profiles)
    ).toEqual(['finance-dev']);
  });

  test('logout removes the active profile and names the next one', async () => {
    server = fakeServer({});
    writeProfiles(server.home, 'finance-dev', profiles(server.url));
    const r = await server.run(['auth', 'logout'], { env: { EIGENPAL_API_KEY: '' } });
    expect(r.exitCode).toBe(0);
    expect(r.json()).toEqual({
      profile: 'finance-dev',
      removed: true,
      active: 'finance-prod',
      changed: true,
      warnings: [],
    });
    expect(
      Object.keys(JSON.parse(readFileSync(credentialsPath(server.home), 'utf8')).profiles)
    ).toEqual(['finance-prod']);
  });
});

describe('normalizeBaseUrl', () => {
  test.each([
    ['https://studio.eigenpal.com', 'https://studio.eigenpal.com', false],
    ['https://studio.eigenpal.com///', 'https://studio.eigenpal.com', false],
    ['  https://studio.eigenpal.com  ', 'https://studio.eigenpal.com', false],
    // A bare host gets https, never http.
    ['eigenpal.example.com', 'https://eigenpal.example.com', false],
    ['https://eigenpal.example.com:8443', 'https://eigenpal.example.com:8443', false],
    ['http://localhost:3000', 'http://localhost:3000', false],
    ['http://127.0.0.1:3000', 'http://127.0.0.1:3000', false],
    ['http://[::1]:3000', 'http://[::1]:3000', false],
    ['http://eigenpal.example.com', 'http://eigenpal.example.com', true],
  ])('%p is %p (insecure %p), and stays so when normalized again', (input, url, insecure) => {
    const first = normalizeBaseUrl(input);
    expect(first).toEqual({ ok: true, url, insecure });
    expect(normalizeBaseUrl(url)).toEqual(first);
  });

  test.each([
    ['', 'Enter a URL'],
    ['   ', 'Enter a URL'],
    ['file:///etc/passwd', 'Unsupported scheme'],
    ['ws://eigenpal.example.com', 'Unsupported scheme'],
    // The path refusal names the origin to use instead.
    ['https://eigenpal.example.com/api/v1', 'Try https://eigenpal.example.com instead'],
    ['https://eigenpal.example.com/?foo=bar', 'origin only'],
    ['https://eigenpal.example.com/#section', 'origin only'],
    ['https://', ''],
    ['not a url at all !!', ''],
    ['sdfsd', 'looks incomplete'],
    ['https://asdf', 'looks incomplete'],
  ])('%p is refused (%p)', (input, message) => {
    const r = normalizeBaseUrl(input);
    expect(r).toEqual({ ok: false, error: expect.stringContaining(message) });
  });
});
