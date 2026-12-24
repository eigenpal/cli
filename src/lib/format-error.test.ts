import { describe, expect, test } from 'bun:test';
import { toCliError } from '../kernel/errors';
import { ApiClient, ApiError } from './client';
import { isConnectionFailure, UnreachableError } from './format-error';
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
});
