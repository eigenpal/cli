import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  draftName,
  snapshotWorkingTree,
  snapshotWorkingTreeWithTree,
  uploadAgentDraft,
} from './agent-draft';

const identity = { name: 'Dev', email: 'dev.person@example.com' };
const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Dev',
  GIT_AUTHOR_EMAIL: 'dev@example.com',
  GIT_COMMITTER_NAME: 'Dev',
  GIT_COMMITTER_EMAIL: 'dev@example.com',
};
const git = (cwd: string, ...args: string[]) =>
  spawnSync('git', args, { cwd, env, encoding: 'utf8' }).stdout.trim();

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('agent drafts', () => {
  test('snapshot holds edited and untracked files, skips ignored ones, and leaves HEAD and the index alone', () => {
    const root = mkdtempSync(join(tmpdir(), 'eigenpal-draft-'));
    dirs.push(root);
    git(root, 'init', '-q', '-b', 'main');
    writeFileSync(join(root, '.gitignore'), 'secret.txt\n');
    writeFileSync(join(root, 'agent.ts'), 'v1');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'init');
    const head = git(root, 'rev-parse', 'HEAD');

    writeFileSync(join(root, 'agent.ts'), 'v2');
    writeFileSync(join(root, 'new.ts'), 'new');
    writeFileSync(join(root, 'secret.txt'), 'nope');

    const commit = snapshotWorkingTree(root, identity);

    expect(git(root, 'show', `${commit}:agent.ts`)).toBe('v2');
    expect(git(root, 'show', `${commit}:new.ts`)).toBe('new');
    expect(git(root, 'ls-tree', '--name-only', commit)).not.toContain('secret.txt');
    expect(git(root, 'rev-parse', `${commit}^`)).toBe(head);
    expect(git(root, 'rev-parse', 'HEAD')).toBe(head);
    expect(git(root, 'status', '--porcelain')).toContain('?? new.ts');
    expect(git(root, 'diff', '--cached', '--name-only')).toBe('');
  });

  test('a project that ignores .eigenpal (the eigenpal init template) snapshots, without the link folder', () => {
    const root = mkdtempSync(join(tmpdir(), 'eigenpal-draft-'));
    dirs.push(root);
    git(root, 'init', '-q', '-b', 'main');
    writeFileSync(join(root, '.gitignore'), 'node_modules/\n.eigenpal/\n');
    writeFileSync(join(root, 'agent.ts'), 'v1');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'init');
    mkdirSync(join(root, '.eigenpal'));
    writeFileSync(join(root, '.eigenpal/project.json'), '{}');
    writeFileSync(join(root, 'agent.ts'), 'v2');

    const commit = snapshotWorkingTree(root, identity);

    expect(git(root, 'show', `${commit}:agent.ts`)).toBe('v2');
    expect(git(root, 'ls-tree', '-r', '--name-only', commit)).not.toContain(
      '.eigenpal/project.json'
    );
  });

  test('an unchanged working tree is the same draft commit later, so the server reuses its build', async () => {
    const root = mkdtempSync(join(tmpdir(), 'eigenpal-draft-'));
    dirs.push(root);
    git(root, 'init', '-q', '-b', 'main');
    writeFileSync(join(root, 'workflow.ts'), 'v1');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'init');
    writeFileSync(join(root, 'workflow.ts'), 'v2');

    const first = snapshotWorkingTree(root, identity);
    // Commit dates have one-second resolution: a draft dated "now" would differ here.
    await Bun.sleep(1100);
    expect(snapshotWorkingTree(root, identity)).toBe(first);

    writeFileSync(join(root, 'workflow.ts'), 'v3');
    expect(snapshotWorkingTree(root, identity)).not.toBe(first);
  });

  test('editing a workflow keeps the agents draft; editing an agent makes a new one', () => {
    const root = mkdtempSync(join(tmpdir(), 'eigenpal-draft-'));
    dirs.push(root);
    git(root, 'init', '-q', '-b', 'main');
    mkdirSync(join(root, 'agents/notes'), { recursive: true });
    mkdirSync(join(root, 'workflows/triage'), { recursive: true });
    writeFileSync(join(root, 'agents/notes/agent.ts'), 'a1');
    writeFileSync(join(root, 'workflows/triage/workflow.ts'), 'w1');

    const workflowDirs = ['workflows/triage'];
    const first = snapshotWorkingTreeWithTree(root, identity, undefined, workflowDirs);
    writeFileSync(join(root, 'workflows/triage/workflow.ts'), 'w2');
    expect(snapshotWorkingTreeWithTree(root, identity, first, workflowDirs)).toBe(first);

    writeFileSync(join(root, 'agents/notes/agent.ts'), 'a2');
    const second = snapshotWorkingTreeWithTree(root, identity, first, workflowDirs);
    expect(second.commit).not.toBe(first.commit);
    expect(git(root, 'show', `${second.commit}:agents/notes/agent.ts`)).toBe('a2');
  });

  test('a flat-layout workflow edit keeps the agents draft', () => {
    const root = mkdtempSync(join(tmpdir(), 'eigenpal-draft-'));
    dirs.push(root);
    git(root, 'init', '-q', '-b', 'main');
    mkdirSync(join(root, 'notes'), { recursive: true });
    mkdirSync(join(root, 'triage'), { recursive: true });
    writeFileSync(join(root, 'notes/agent.ts'), 'a1');
    writeFileSync(join(root, 'triage/workflow.ts'), 'w1');

    const first = snapshotWorkingTreeWithTree(root, identity, undefined, ['triage']);
    writeFileSync(join(root, 'triage/workflow.ts'), 'w2');
    expect(snapshotWorkingTreeWithTree(root, identity, first, ['triage'])).toBe(first);
    writeFileSync(join(root, 'notes/agent.ts'), 'a2');
    expect(snapshotWorkingTreeWithTree(root, identity, first, ['triage'])).not.toBe(first);
  });

  test('refuses to upload an uncommitted file that looks like a credential', () => {
    const root = mkdtempSync(join(tmpdir(), 'eigenpal-draft-'));
    dirs.push(root);
    git(root, 'init', '-q', '-b', 'main');
    writeFileSync(join(root, 'agent.ts'), 'v1');
    writeFileSync(join(root, '.env'), 'TOKEN=1');
    expect(() => snapshotWorkingTree(root, identity)).toThrow(/\.env looks like credentials/);
    writeFileSync(join(root, '.gitignore'), '.env\n');
    expect(snapshotWorkingTree(root, identity)).toMatch(/^[0-9a-f]{40}$/);
  });

  test('without EigenPal Git (a Helm install) it says so, and how to try a change', async () => {
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: () => Response.json({ remoteUrl: 'https://gitlab.example.com/acme/automations' }),
    });
    try {
      const error = await uploadAgentDraft(tmpdir(), {
        baseUrl: `http://127.0.0.1:${server.port}`,
        apiKey: 'test',
      } as Parameters<typeof uploadAgentDraft>[1]).catch((e) => e);
      expect(error).toMatchObject({ code: 'conflict' });
      expect(error.message).toContain('no EigenPal Git');
    } finally {
      server.stop(true);
    }
  });

  test('never sends the API key to a Git host, not even to a group named projects', async () => {
    let repository = '';
    const requests: string[] = [];
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: (request) => {
        const { origin, pathname } = new URL(request.url);
        requests.push(pathname);
        return Response.json({ remoteUrl: `${origin}/acme/projects/${repository}` });
      },
    });
    try {
      for (repository of ['foo.git', 'foo', 'prj_loans']) {
        const error = await uploadAgentDraft(tmpdir(), {
          baseUrl: `http://127.0.0.1:${server.port}`,
          apiKey: 'test',
        } as Parameters<typeof uploadAgentDraft>[1]).catch((e) => e);
        expect(error).toMatchObject({ code: 'conflict' });
      }
      expect(
        requests.filter((path) => path.includes('/projects/') || path.includes('/init/'))
      ).toEqual([]);
    } finally {
      server.stop(true);
    }
  });

  test('each developer gets one draft name', () => {
    expect(draftName('Jan.Kowalski+x@bank.example')).toBe('jan.kowalski-x');
  });
});
