import { describe, expect, test } from 'bun:test';
import { toCliError } from '../kernel/errors';
import { ApiClient, ApiError } from './client';
import { isConnectionFailure, readsProxyVariables, UnreachableError } from './format-error';
import { WorkflowSourceError } from './workflow-source';

describe('isConnectionFailure', () => {
  const refused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:9999'), {
    code: 'ECONNREFUSED',
  });
  test.each([
    ['fetch failed', new TypeError('fetch failed'), true],
    ['a DNS failure', new Error('getaddrinfo ENOTFOUND nope.invalid'), true],
    ['an error code', Object.assign(new Error('connect refused'), { code: 'ECONNREFUSED' }), true],
    ['the cause of fetch failed', new TypeError('request', { cause: refused }), true],
    ['a server answer', new ApiError(404, { error: 'Not found' }), false],
    ['anything else', new Error('boom'), false],
    ['a string', 'fetch failed', false],
  ])('%s: %p', (_, err, expected) => {
    expect(isConnectionFailure(err)).toBe(expected);
  });
});

test("a failed install is the project's, whatever npm's output says about a registry", () => {
  const error = new WorkflowSourceError(
    '`npm ci` failed in the project.\nnpm error code ECONNREFUSED\nnpm error connect ECONNREFUSED 127.0.0.1:4873'
  );
  const cli = toCliError(error);
  expect(cli.code).toBe('check_failed');
  expect(cli.message).toBe(error.message);
});

describe('a request that gets no answer names the URL it tried', () => {
  test('the API client and the kernel say which address failed, without the query', async () => {
    const client = new ApiClient({ baseUrl: 'http://127.0.0.1:9', apiKey: 'k' });
    const error = await client.get('/v1/source/repository?project=p').catch((err) => err);
    const cli = toCliError(error);
    expect(cli.code).toBe('network');
    expect(cli.message).toStartWith('Could not reach 127.0.0.1:9/');
    expect(cli.message).toContain('/source/repository');
    expect(cli.message).not.toContain('project=p');
    expect(cli.hint).toContain('127.0.0.1 is this computer');
    // First whether it runs, then the server's own address.
    expect(cli.hint).toMatch(/Is EigenPal running here.*SERVER_BASE_URL/);
  });

  test('a remote host gets a hint for its error code, and no credentials or query', () => {
    const notFound = Object.assign(new Error('getaddrinfo ENOTFOUND git.acme.test'), {
      code: 'ENOTFOUND',
    });
    const error = new UnreachableError(
      'https://user:pass@git.acme.test/projects/prj_1.git/info/refs?sig=abc',
      new TypeError('fetch failed', { cause: notFound })
    );
    expect(error.message).toBe(
      'Could not reach git.acme.test/projects/prj_1.git/info/refs (ENOTFOUND).'
    );
    expect(error.hint).toContain('git.acme.test does not resolve');
  });

  test('https to a server that speaks plain HTTP says to write http://', () => {
    const tls = Object.assign(new Error('wrong version number'), {
      code: 'ERR_SSL_WRONG_VERSION_NUMBER',
    });
    const error = new UnreachableError(
      'https://localhost:3000/v1/auth/check',
      new TypeError('fetch failed', { cause: tls })
    );
    expect(error.hint).toContain('--base-url http://localhost:3000');
    expect(error.hint).not.toContain('nothing answered');
  });

  const failed = (url: string, code: string, extra: Record<string, unknown> = {}) =>
    new UnreachableError(
      url,
      new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code, ...extra }) })
    ).hint;

  test("a certificate Node does not trust names the variable for the organization's own authority", () => {
    for (const url of ['https://eigenpal.acme.test', 'https://localhost:3000'])
      expect(failed(url, 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY')).toContain('NODE_EXTRA_CA_CERTS');
  });

  test('on this computer, "nothing answered" only when nothing did', () => {
    const url = 'http://localhost:3000';
    expect(failed(url, 'ECONNREFUSED')).toContain('nothing answered');
    expect(failed(url, 'UND_ERR_SOCKET')).not.toContain('nothing answered');
    // A redirect to another host: that host is the one to name.
    expect(failed(url, 'ENOTFOUND', { hostname: 'sso.acme.test' })).toContain(
      'sso.acme.test does not resolve'
    );
  });

  test('the Node.js releases that read the proxy variables', () => {
    const reads = ['22.20.0', '22.21.0', '23.9.0', '24.0.0', '26.0.0'].map((v) =>
      readsProxyVariables(v)
    );
    expect(reads).toEqual([false, true, false, true, true]);
  });

  test('a proxy that is set but not used by Node is said', () => {
    const names = [
      ...['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'],
      ...['NO_PROXY', 'no_proxy', 'NODE_USE_ENV_PROXY'],
    ];
    const before = names.map((name) => [name, process.env[name]] as const);
    try {
      for (const name of names) delete process.env[name];
      const hint = () => failed('https://eigenpal.acme.test', 'ENOTFOUND');
      expect(hint()).toContain('does not resolve');
      process.env.HTTPS_PROXY = 'http://proxy.acme.test:8080';
      expect(hint()).toContain('NODE_USE_ENV_PROXY=1');
      // As Node reads it: a name is that host only, `.name` the hosts under it, a port must match.
      for (const [list, left] of [
        ['localhost,.acme.test', true],
        ['*.acme.test', true],
        ['eigenpal.acme.test:443', true],
        ['*', true],
        ['acme.test', false],
        ['.eigenpal.acme.test', false],
        ['eigenpal.acme.test:8443', false],
      ] as const) {
        process.env.NO_PROXY = list;
        expect([list, hint().includes('does not resolve')]).toEqual([list, left]);
      }
      delete process.env.NO_PROXY;
      process.env.NODE_USE_ENV_PROXY = '1';
      expect(hint()).toContain(
        readsProxyVariables() ? 'goes through the proxy' : 'NODE_USE_ENV_PROXY=1'
      );
    } finally {
      for (const [name, value] of before)
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
  });
});
