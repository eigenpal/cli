/** `eigenpal --version` with a server, and the CLI-to-server version warning on commands. */
import { afterEach, describe, expect, test } from 'bun:test';
import { CLI_VERSION } from '../lib/telemetry';
import { fakeServer, type FakeServer } from './testing';

let server: FakeServer;
afterEach(() => server?.close());

/** A release one minor ahead of this CLI. */
const NEWER = (() => {
  const [major, minor] = (/^(\d+)\.(\d+)/.exec(CLI_VERSION) ?? ['', '1', '0']).slice(1).map(Number);
  return `${major}.${minor! + 1}.0`;
})();

function serving(version: string): FakeServer {
  const fake = fakeServer({
    'GET /v1/models': () =>
      new Response(JSON.stringify({ data: [], total: 0 }), {
        headers: { 'content-type': 'application/json', 'X-Eigenpal-Version': version },
      }),
  });
  fake.on('GET', '/api/health/live', () =>
    Response.json({ status: 'healthy', version }, { headers: { 'X-Eigenpal-Version': version } })
  );
  return fake;
}

describe('eigenpal --version', () => {
  test('signed in: the CLI and the server version, with the upgrade command when behind', async () => {
    server = serving(NEWER);
    const r = await server.run(['--version', '--json']);
    expect(r.exitCode).toBe(0);
    expect(r.doc()).toEqual({
      version: CLI_VERSION,
      server: { version: NEWER, url: 'http://eigenpal.test', reachable: true },
      cliVersionWarning: `This CLI is ${CLI_VERSION} and the server at http://eigenpal.test runs ${NEWER}. Install the matching CLI: npm i -g @eigenpal/cli@${NEWER}`,
    });

    const human = await server.run(['--version'], { tty: true });
    expect(human.stdout).toBe(`cli    ${CLI_VERSION}\nserver ${NEWER} (${server.url})\n`);
    expect(human.stderr).toContain(`npm i -g @eigenpal/cli@${NEWER}`);
  });

  test('a matching server: no warning', async () => {
    server = serving(CLI_VERSION);
    const r = await server.run(['--version', '--json']);
    expect(r.json<{ cliVersionWarning: unknown }>().cliVersionWarning).toBeNull();
  });

  test('an unreachable server still prints the CLI version', async () => {
    server = fakeServer();
    const r = await server.run(['--version'], {
      tty: true,
      env: { EIGENPAL_BASE_URL: 'http://127.0.0.1:9' },
    });
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toBe(`cli    ${CLI_VERSION}\nserver unreachable (http://127.0.0.1:9)\n`);
  });

  test('not signed in: the CLI version alone, as before', async () => {
    server = fakeServer();
    const r = await server.run(['--version', '--json'], {
      env: { EIGENPAL_API_KEY: '', EIGENPAL_BASE_URL: '' },
    });
    expect(r.json()).toEqual({ version: CLI_VERSION });
  });
});

describe('the version warning on a command', () => {
  test('JSON carries cliVersionWarning from the response header; no extra request', async () => {
    server = serving(NEWER);
    const r = await server.run(['models', 'list']);
    expect(r.exitCode).toBe(0);
    expect(r.json<{ cliVersionWarning?: string }>().cliVersionWarning).toContain(
      `npm i -g @eigenpal/cli@${NEWER}`
    );
    expect(server.callsTo('GET', '/api/health/live')).toEqual([]);
  });

  test('a person sees one stderr line, then not again the same day', async () => {
    server = serving(NEWER);
    const first = await server.run(['models', 'list'], { tty: true });
    expect(first.stderr).toContain(`npm i -g @eigenpal/cli@${NEWER}`);
    const second = await server.run(['models', 'list'], { tty: true });
    expect(second.exitCode).toBe(0);
    expect(second.stderr).not.toContain('npm i -g');
  });

  test('a matching server adds nothing', async () => {
    server = serving(CLI_VERSION);
    const r = await server.run(['models', 'list']);
    expect(r.json()).not.toHaveProperty('cliVersionWarning');
  });
});
