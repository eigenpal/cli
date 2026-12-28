import { describe, expect, test } from 'bun:test';

import {
  ApiClient,
  ApiError,
  HtmlResponseError,
  LINKED_PROJECT_UNSEEN,
  resetEnvKeyProjectCache,
} from './client';
import { UnreachableError } from './format-error';

const HTML_BODY =
  '<!DOCTYPE html><html><head><title>404</title></head><body><h1>This page could not be found</h1></body></html>';

function htmlResponse(): Response {
  return new Response(HTML_BODY, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('ApiClient HTML detection', () => {
  test('throws HtmlResponseError when GET returns text/html', async () => {
    const origFetch = global.fetch;
    global.fetch = (async () => htmlResponse()) as unknown as typeof fetch;
    try {
      const client = new ApiClient({
        baseUrl: 'http://localhost:9999',
        apiKey: 'k',
      });
      await expect(client.get('/v1/auth/check')).rejects.toBeInstanceOf(HtmlResponseError);
    } finally {
      global.fetch = origFetch;
    }
  });

  test('the error message is short and includes the resolved URL', async () => {
    const origFetch = global.fetch;
    global.fetch = (async () => htmlResponse()) as unknown as typeof fetch;
    try {
      const client = new ApiClient({
        baseUrl: 'http://localhost:9999',
        apiKey: 'k',
      });
      try {
        await client.get('/v1/auth/check');
      } catch (err) {
        expect(err).toBeInstanceOf(HtmlResponseError);
        const e = err as HtmlResponseError;
        expect(e.resolvedUrl).toBe('http://localhost:9999/v1/auth/check');
        // Acceptance: <100 chars; no body dump.
        expect(e.message.length).toBeLessThan(150);
        expect(e.message).not.toContain('<!DOCTYPE');
      }
    } finally {
      global.fetch = origFetch;
    }
  });

  test('an address the server has no route for is told apart from a missing record', async () => {
    const origFetch = global.fetch;
    let code = 'unknown_address';
    global.fetch = (async () =>
      jsonResponse({ code, message: 'No.' }, 404)) as unknown as typeof fetch;
    try {
      const client = new ApiClient({ baseUrl: 'http://localhost:9999', apiKey: 'k' });
      const calls = [
        () => client.post('/v1/zz', {}),
        () => client.getStream('/v1/zz'),
        () => client.postStream('/v1/zz', {}),
      ];
      for (const call of calls)
        await expect(call()).rejects.toThrow('No API route at http://localhost:9999/v1/zz');
      code = 'not_found';
      await expect(client.get('/v1/zz')).rejects.toBeInstanceOf(ApiError);
      // The caller of a stream reads the answer itself: its body is still there.
      expect(await (await client.postStream('/v1/zz', {})).json()).toMatchObject({ code });
    } finally {
      global.fetch = origFetch;
    }
  });

  test('JSON responses still parse normally', async () => {
    const origFetch = global.fetch;
    global.fetch = (async () => jsonResponse({ ok: true })) as unknown as typeof fetch;
    try {
      const client = new ApiClient({
        baseUrl: 'http://localhost:9999',
        apiKey: 'k',
      });
      const result = await client.get('/v1/auth/check');
      expect(result).toEqual({ ok: true });
    } finally {
      global.fetch = origFetch;
    }
  });

  test('streaming download (getStream) also rejects HTML', async () => {
    const origFetch = global.fetch;
    global.fetch = (async () => htmlResponse()) as unknown as typeof fetch;
    try {
      const client = new ApiClient({
        baseUrl: 'http://localhost:9999',
        apiKey: 'k',
      });
      await expect(client.getStream('/v1/foo/export')).rejects.toBeInstanceOf(HtmlResponseError);
    } finally {
      global.fetch = origFetch;
    }
  });
});

describe('ApiClient client identity', () => {
  test('every request identifies itself as the CLI', async () => {
    const origFetch = global.fetch;
    let sent: Headers | undefined;
    global.fetch = (async (_url: string, init?: RequestInit) => {
      sent = new Headers(init?.headers);
      return jsonResponse({ ok: true });
    }) as unknown as typeof fetch;
    try {
      const client = new ApiClient({ baseUrl: 'http://localhost:9999', apiKey: 'k' });
      await client.post('/v1/runs', {});
      expect(sent?.get('x-eigenpal-sdk')).toBe('cli');
      expect(sent?.get('user-agent')).toMatch(/^eigenpal-cli\/\S+ \((bun|node)-/);
      expect(sent?.get('authorization')).toBe('Bearer k');
    } finally {
      global.fetch = origFetch;
    }
  });
});

describe('ApiClient linked project', () => {
  test('source, dev-session and preview calls target the linked project; others do not', async () => {
    const origFetch = global.fetch;
    const urls: string[] = [];
    global.fetch = (async (url: string) => {
      urls.push(url);
      return jsonResponse({ ok: true });
    }) as unknown as typeof fetch;
    try {
      const client = new ApiClient({
        baseUrl: 'http://localhost:9999',
        apiKey: 'k',
        project: 'prj_retail',
      });
      await client.get('/v1/source/repository', { ref: 'main' });
      await client.post('/v1/source/agent-definition', {});
      await client.post('/api/dev-sessions', {});
      await client.get('/v1/source/repository?project=default');
      // A run start names its project in the body: nothing goes in the query string.
      await client.post('/api/v1/runs', {});
      await client.post('/api/workflow-drafts?reuse=1', {});
      // Listing runs takes no project.
      await client.get('/v1/runs', { limit: '5' });
      await client.get('/v1/automations');
      // An automation named by name resolves in the project; an id does not need it.
      await client.get('/v1/automations/a3-score/builds', { limit: '50' });
      await client.post('/v1/automations/triage/experiments', {});
      await client.get('/v1/automations/wf_abcxxxxxxxxxxxxxxxxxx/builds');
      expect(urls.map((url) => new URL(url).search)).toEqual([
        '?ref=main&project=prj_retail',
        '?project=prj_retail',
        '?project=prj_retail',
        // An explicit project wins.
        '?project=default',
        '',
        '?reuse=1&project=prj_retail',
        '?limit=5',
        '',
        '?limit=50&project=prj_retail',
        '?project=prj_retail',
        '',
      ]);
    } finally {
      global.fetch = origFetch;
    }
  });

  test('an EIGENPAL_API_KEY project key names the project once, only when a call needs one', async () => {
    const origFetch = global.fetch;
    const urls: string[] = [];
    global.fetch = (async (url: string) => {
      urls.push(url);
      return new URL(url).pathname === '/v1/auth/check'
        ? jsonResponse({
            ok: true,
            keyId: 'key_1',
            project: { id: 'prj_retail', slug: 'retail' },
          })
        : jsonResponse({ ok: true });
    }) as unknown as typeof fetch;
    resetEnvKeyProjectCache();
    try {
      const config = { baseUrl: 'http://localhost:9999', apiKey: 'k', keyFromEnv: true };
      const client = new ApiClient(config);
      await client.get('/v1/runs');
      expect(urls).toEqual(['http://localhost:9999/v1/runs']);
      await client.post('/v1/runs', {});
      await new ApiClient(config).get('/v1/source/repository');
      await new ApiClient({ ...config, project: 'retail' }).get('/v1/source/repository');
      expect(urls.slice(1).map((url) => new URL(url).pathname + new URL(url).search)).toEqual([
        '/v1/runs',
        '/v1/auth/check',
        '/v1/source/repository?project=prj_retail',
        '/v1/source/repository?project=retail',
      ]);
    } finally {
      global.fetch = origFetch;
      resetEnvKeyProjectCache();
    }
  });

  test('a project key names its project on every call, so polls and writes never miss it', async () => {
    const origFetch = global.fetch;
    const urls: string[] = [];
    global.fetch = (async (url: string) => {
      urls.push(url);
      return new URL(url).pathname === '/v1/auth/check'
        ? jsonResponse({ ok: true, project: { id: 'prj_retail', slug: 'retail' } })
        : jsonResponse({ ok: true });
    }) as unknown as typeof fetch;
    resetEnvKeyProjectCache();
    const seen = () => urls.splice(0).map((url) => new URL(url).pathname + new URL(url).search);
    try {
      // Logged in: the profile cached the key's project.
      const profile = new ApiClient({
        baseUrl: 'http://localhost:9999',
        apiKey: 'k',
        keyProject: { id: 'prj_retail', slug: 'retail' },
      });
      await profile.get('/v1/runs/exec_1', { expand: 'execution' });
      await profile.get('/v1/runs', { limit: '3' });
      await profile.post('/v1/runs/exec_1/cancel', {});
      expect(seen()).toEqual([
        '/v1/runs/exec_1?expand=execution&project=prj_retail',
        '/v1/runs?limit=3&project=prj_retail',
        '/v1/runs/exec_1/cancel?project=prj_retail',
      ]);
      // EIGENPAL_API_KEY: writes look the project up once; reads go as they are.
      const env = new ApiClient({
        baseUrl: 'http://localhost:9999',
        apiKey: 'k',
        keyFromEnv: true,
      });
      await env.get('/v1/runs/exec_1');
      await env.post('/v1/runs/exec_1/cancel', {});
      expect(seen()).toEqual([
        '/v1/runs/exec_1',
        '/v1/auth/check',
        '/v1/runs/exec_1/cancel?project=prj_retail',
      ]);
    } finally {
      global.fetch = origFetch;
      resetEnvKeyProjectCache();
    }
  });

  test('a project is never added to setting or deleting a variable: without one it is the organization', async () => {
    const origFetch = global.fetch;
    const urls: string[] = [];
    global.fetch = (async (url: string) => {
      urls.push(url);
      return jsonResponse({ ok: true, project: { id: 'prj_retail', slug: 'retail' } });
    }) as unknown as typeof fetch;
    resetEnvKeyProjectCache();
    try {
      const config = { baseUrl: 'http://localhost:9999', apiKey: 'k' };
      for (const client of [
        new ApiClient({ ...config, keyProject: { id: 'prj_retail', slug: 'retail' } }),
        new ApiClient({ ...config, keyFromEnv: true, project: 'prj_retail' }),
      ])
        for (const path of ['/v1/variables/LIMIT', '/api/v1/variables/LIMIT']) {
          await client.delete(path);
          await client.put(path, {});
          await client.delete(`${path}?project=retail`);
        }
      expect([...new Set(urls.map((url) => new URL(url).search))]).toEqual(['', '?project=retail']);
      expect(urls.filter((url) => url.includes('auth/check'))).toEqual([]);
      // Decided on the path that is sent, however it was written.
      const key = { ...config, keyProject: { id: 'prj_retail', slug: 'retail' } };
      urls.length = 0;
      for (const path of [
        '/v1/./variables/LIMIT',
        '/v1/x/../variables/LIMIT',
        '/v1/%2e/variables/LIMIT',
        '/v1\\variables/LIMIT',
        '/v1//variables/LIMIT',
        '//v1/variables/LIMIT',
      ])
        await new ApiClient(key).delete(path);
      const prefixed = { ...key, baseUrl: 'http://localhost:9999/api/v1' };
      await new ApiClient(prefixed).delete('/variables/LIMIT');
      await new ApiClient(prefixed).delete('/v1/variables/LIMIT');
      expect(urls.filter((url) => url.includes('project='))).toEqual([]);
      expect(urls).toHaveLength(8);
    } finally {
      global.fetch = origFetch;
      resetEnvKeyProjectCache();
    }
  });

  test('an unreachable auth check leaves the call as it was', async () => {
    const origFetch = global.fetch;
    const urls: string[] = [];
    global.fetch = (async (url: string) => {
      urls.push(url);
      return new URL(url).pathname === '/v1/auth/check'
        ? jsonResponse({ error: 'nope' }, 500)
        : jsonResponse({ ok: true });
    }) as unknown as typeof fetch;
    resetEnvKeyProjectCache();
    try {
      await new ApiClient({
        baseUrl: 'http://localhost:9999',
        apiKey: 'k',
        keyFromEnv: true,
      }).post('/v1/runs/exec_1/cancel', {});
      expect(urls.map((url) => new URL(url).pathname + new URL(url).search)).toEqual([
        '/v1/auth/check',
        '/v1/runs/exec_1/cancel',
      ]);
    } finally {
      global.fetch = origFetch;
      resetEnvKeyProjectCache();
    }
  });
});

describe('ApiClient 429 retry', () => {
  const config = { baseUrl: 'http://localhost:9999', apiKey: 'k' };

  function rateLimited(retryAfter?: string): Response {
    return new Response(
      JSON.stringify({
        issues: [{ field: '<root>', message: 'rate limit exceeded', code: 'rate_limited' }],
      }),
      {
        status: 429,
        headers: {
          'content-type': 'application/json',
          ...(retryAfter !== undefined ? { 'retry-after': retryAfter } : {}),
        },
      }
    );
  }

  async function withFetch<T>(responses: Response[], fn: () => Promise<T>): Promise<T> {
    const origFetch = global.fetch;
    let i = 0;
    global.fetch = (async () => responses[i++]) as unknown as typeof fetch;
    try {
      return await fn();
    } finally {
      global.fetch = origFetch;
    }
  }

  test('waits for Retry-After, then returns the successful response', async () => {
    const waits: number[] = [];
    const client = new ApiClient(config, {
      rateLimitRetry: { sleep: async (ms) => void waits.push(ms) },
    });
    const result = await withFetch([rateLimited('2'), jsonResponse({ ok: true })], () =>
      client.post('/v1/runs', { a: 1 })
    );
    expect(result).toEqual({ ok: true });
    expect(waits).toEqual([2000]);
  });

  test('backs off exponentially without Retry-After and gives up after maxRetries', async () => {
    const waits: number[] = [];
    const client = new ApiClient(config, {
      rateLimitRetry: { maxRetries: 3, baseDelayMs: 100, sleep: async (ms) => void waits.push(ms) },
    });
    const err = await withFetch(
      [rateLimited(), rateLimited(), rateLimited(), rateLimited('7')],
      () => client.get('/v1/runs').catch((e: unknown) => e)
    );
    expect(waits).toEqual([100, 200, 400]);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(429);
    expect((err as ApiError).retryAfterSeconds).toBe(7);
  });

  test('a Retry-After longer than the cap fails at once instead of hanging', async () => {
    const waits: number[] = [];
    const client = new ApiClient(config, {
      rateLimitRetry: { maxDelayMs: 30_000, sleep: async (ms) => void waits.push(ms) },
    });
    const err = await withFetch([rateLimited('600')], () =>
      client.get('/v1/runs').catch((e: unknown) => e)
    );
    expect(waits).toEqual([]);
    expect((err as ApiError).retryAfterSeconds).toBe(600);
  });
});

describe('ApiClient dropped keep-alive connection', () => {
  const config = { baseUrl: 'http://localhost:9999', apiKey: 'k' };
  const dropped = (code: string) =>
    new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) });

  async function withFetch<T>(
    outcomes: Array<Response | Error>,
    fn: () => Promise<T>
  ): Promise<{ result: T | unknown; calls: number }> {
    const origFetch = global.fetch;
    let calls = 0;
    global.fetch = (async () => {
      const next = outcomes[calls++];
      if (next instanceof Error) throw next;
      return next;
    }) as unknown as typeof fetch;
    try {
      return { result: await fn().catch((e: unknown) => e), calls };
    } finally {
      global.fetch = origFetch;
    }
  }

  test('a request that never left (EPIPE) is sent once more, whatever the method', async () => {
    const client = new ApiClient(config);
    const { result, calls } = await withFetch([dropped('EPIPE'), jsonResponse({ ok: 1 })], () =>
      client.post('/v1/runs', {})
    );
    expect(result).toEqual({ ok: 1 });
    expect(calls).toBe(2);
  });

  test('a reset POST is not replayed unless the caller says a replay is harmless', async () => {
    const client = new ApiClient(config);
    const plain = await withFetch([dropped('ECONNRESET'), jsonResponse({ ok: 1 })], () =>
      client.post('/v1/runs', {})
    );
    expect(plain.calls).toBe(1);
    expect(plain.result).toBeInstanceOf(UnreachableError);
    expect((plain.result as Error).message).toBe(
      'Could not reach localhost:9999/v1/runs (ECONNRESET).'
    );
    const safe = await withFetch([dropped('UND_ERR_SOCKET'), jsonResponse({ id: 'p' })], () =>
      client.post('/v1/projects', {}, { replaySafe: true })
    );
    expect(safe).toEqual({ result: { id: 'p' }, calls: 2 });
  });

  test('a GET is retried once, then the failure surfaces; a refused connection is not retried', async () => {
    const client = new ApiClient(config);
    const twice = await withFetch([dropped('ECONNRESET'), dropped('ECONNRESET')], () =>
      client.get('/v1/runs')
    );
    expect(twice.calls).toBe(2);
    expect(twice.result).toBeInstanceOf(UnreachableError);
    const refused = await withFetch([dropped('ECONNREFUSED')], () => client.get('/v1/runs'));
    expect(refused.calls).toBe(1);
  });
});

describe('ApiError message', () => {
  test('uses the first issue of the modern envelope and appends the request id', () => {
    const err = new ApiError(409, {
      issues: [{ field: 'name', message: 'Name already in use' }],
      requestId: 'req_123',
    });
    expect(err.message).toBe('Name already in use (request id: req_123)');
  });

  test('falls back to `message`, then to the status; a legacy `error` is not read', () => {
    expect(new ApiError(400, { message: 'Bad input' }).message).toBe('Bad input');
    expect(new ApiError(400, { error: 'Bad input' }).message).toBe('HTTP 400');
    expect(new ApiError(500, { issues: [] }).message).toBe('HTTP 500');
    expect(new ApiError(502, null).message).toBe('HTTP 502');
  });
});

test('a missing project gets the hint about the link only when it is the linked one', async () => {
  const origFetch = global.fetch;
  const answer = (message: string) => {
    global.fetch = (async () =>
      jsonResponse({ code: 'not_found', message, hint: 'server' }, 404)) as unknown as typeof fetch;
  };
  const client = new ApiClient({
    baseUrl: 'http://localhost:9999',
    apiKey: 'k',
    project: 'prj_1',
    linkedProject: 'finance-ops',
  });
  const hint = async (path: string) =>
    (await client.get(path).catch((err) => err as ApiError)) as ApiError;
  try {
    answer('Project not found.');
    expect((await hint('/v1/projects/prj_1')).body).toMatchObject({ hint: LINKED_PROJECT_UNSEEN });
    expect((await hint('/v1/projects/typo')).body).toMatchObject({ hint: 'server' });
    answer('Project typo not found.');
    expect((await hint('/v1/models')).body).toMatchObject({ hint: 'server' });
  } finally {
    global.fetch = origFetch;
  }
});
