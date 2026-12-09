/** `projects list`, `models list` and `docs list|search|read`. */
import { afterEach, describe, expect, test } from 'bun:test';
import { fakeServer, type FakeServer } from '../../kernel/testing';

let server: FakeServer;
afterEach(() => server?.close());

const PROJECT = {
  id: 'prj_1',
  slug: 'finance-ops',
  provider: 'eigenpal',
  repository: 'finance-ops',
  rootDirectory: '',
  trackedBranch: 'main',
  previews: true,
  connectionId: null,
  repositoryUrl: null,
  createdAt: '2026-11-01T10:00:00.000Z',
  archivedAt: null,
  myAccess: 'manager',
};

describe('projects list', () => {
  test('the projects you can open, paged locally', async () => {
    server = fakeServer({
      'GET /v1/projects': () => ({
        data: [
          PROJECT,
          {
            ...PROJECT,
            id: 'prj_2',
            slug: 'hr',
            provider: 'github',
            repositoryUrl: 'https://github.com/acme/hr',
            archivedAt: '2026-11-02T00:00:00.000Z',
          },
        ],
      }),
    });
    const r = await server.run(['projects', 'list']);
    expect(r.exitCode).toBe(0);
    expect(r.doc()).toMatchSnapshot();
  });

  test('signed out exits 4', async () => {
    server = fakeServer({});
    const r = await server.run(['projects', 'list'], {
      env: { EIGENPAL_API_KEY: '', EIGENPAL_BASE_URL: '' },
    });
    expect(r.exitCode).toBe(4);
    expect(r.json<{ error: { code: string } }>().error.code).toBe('not_signed_in');
  });
});

describe('models list', () => {
  test('passes --capability and marks defaults', async () => {
    server = fakeServer({
      'GET /v1/models': () => ({
        data: [
          {
            id: 'claude-sonnet',
            kind: 'llm',
            provider: 'anthropic',
            label: 'Claude Sonnet',
            capabilities: ['text', 'vision'],
            configured: true,
            available: true,
            health: 'configured',
            defaultFor: ['vision'],
            location: 'hosted',
            aliases: [],
            tags: [],
          },
        ],
        total: 1,
      }),
    });
    const r = await server.run(['models', 'list', '--capability', 'vision']);
    expect(r.exitCode).toBe(0);
    expect(r.doc()).toMatchSnapshot();
    expect(server.calls[0]!.query).toEqual({ capability: 'vision' });
  });

  test('an unknown capability exits 2', async () => {
    server = fakeServer({});
    const r = await server.run(['models', 'list', '--capability', 'audio']);
    expect(r.exitCode).toBe(2);
  });
});

describe('docs', () => {
  test('list under a prefix', async () => {
    server = fakeServer({});
    const r = await server.run(['docs', 'list', 'cli', '--all']);
    expect(r.exitCode).toBe(0);
    const doc = r.json<{ items: Array<{ topic: string; title: string }>; nextCursor: null }>();
    expect(doc.nextCursor).toBeNull();
    // Paged like every list: the first page and the cursor to the next.
    const first = await server.run(['docs', 'list', 'cli', '--limit', '5']);
    const page = first.json<{ items: unknown[]; nextCursor: string | null }>();
    expect(page.items).toHaveLength(5);
    expect(page.nextCursor).not.toBeNull();
    expect(doc.items.length).toBeGreaterThan(0);
    expect(doc.items.every((i) => i.topic.startsWith('cli'))).toBe(true);
    expect(Object.keys(doc.items[0]!).sort()).toEqual(['description', 'source', 'title', 'topic']);
  });

  test('search returns topics with an excerpt and honors --limit', async () => {
    server = fakeServer({});
    const r = await server.run(['docs', 'search', 'workflow', '--limit', '2']);
    expect(r.exitCode).toBe(0);
    const doc = r.json<{ items: Array<Record<string, unknown>> }>();
    expect(doc.items).toHaveLength(2);
    expect(Object.keys(doc.items[0]!).sort()).toEqual(['excerpt', 'title', 'topic']);
  });

  test('search splits words, ranks the page that answers first, and says what to do when nothing matches', async () => {
    server = fakeServer({});
    const add = await server.run(['docs', 'search', 'how', 'do', 'I', 'add', 'an', 'automation']);
    // The guide is in the bundle twice (skill reference and the docs site); either answers.
    expect(add.json<{ items: Array<{ topic: string }> }>().items[0]!.topic).toMatch(
      /^(reference\/)?cli\/add-an-automation$/
    );
    const live = await server.run([
      'docs',
      'search',
      'change',
      'automation',
      'without',
      'touching',
      'live',
    ]);
    expect(live.json<{ items: Array<{ topic: string }> }>().items[0]!.topic).toMatch(
      /^(reference\/)?cli\/change-an-automation$/
    );
    // `auto-approval` is two words; a page needs half of them, not every one.
    const limit = await server.run(['docs', 'search', 'auto-approval limit']);
    expect(limit.json<{ items: unknown[] }>().items.length).toBeGreaterThan(0);
    const none = await server.run(['docs', 'search', 'qqzx']);
    expect(none.exitCode).toBe(0);
    expect(none.json()).toEqual({
      next: ['eigenpal docs list'],
      items: [],
      nextCursor: null,
      warnings: [{ code: 'no_match', message: expect.stringContaining('eigenpal docs list') }],
    });
    expect(none.stderr).toBe('');
  });

  test('read prints Markdown as is when piped, and a document with --json', async () => {
    server = fakeServer({});
    const listed = await server.run(['docs', 'list', 'cli']);
    const topic = listed.json<{ items: Array<{ topic: string }> }>().items[0]!.topic;
    const md = await server.run(['docs', 'read', topic]);
    expect(md.exitCode).toBe(0);
    expect(() => JSON.parse(md.stdout)).toThrow();
    const json = await server.run(['docs', 'read', topic, '--json']);
    expect(json.json()).toMatchObject({ topic });
    expect(Object.keys(json.json()).sort()).toEqual(['markdown', 'title', 'topic', 'warnings']);
  });

  test('an unknown topic exits 5 and suggests a search', async () => {
    server = fakeServer({});
    const r = await server.run(['docs', 'read', 'no-such-topic-anywhere']);
    expect(r.exitCode).toBe(5);
    expect(r.json<{ error: { next: string[] } }>().error.next).toEqual([
      'eigenpal docs search no-such-topic-anywhere',
    ]);
  });
});
