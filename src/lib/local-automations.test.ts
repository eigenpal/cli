import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { draftAddress } from '../commands-v1/runs/lib/start';
import { ApiError } from './client';
import type { CliConfig } from './config';
import {
  automationState,
  ensureAgentDraftRunnable,
  loadRepo,
  localDetails,
  prepareDevRun,
  removedAutomations,
  resolveLocalAutomation,
} from './local-automations';

const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Dev',
  GIT_AUTHOR_EMAIL: 'dev@example.com',
  GIT_COMMITTER_NAME: 'Dev',
  GIT_COMMITTER_EMAIL: 'dev@example.com',
};
const git = (cwd: string, ...args: string[]) =>
  spawnSync('git', args, { cwd, env, encoding: 'utf8' });

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function write(root: string, path: string, content: string) {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), content);
}

/** A repository whose origin/main has `deployed`, `edited` and `gone`. */
async function repo() {
  const root = mkdtempSync(join(tmpdir(), 'eigenpal-state-'));
  dirs.push(root);
  git(root, 'init', '-q', '-b', 'main');
  write(root, 'eigenpal.config.ts', 'export default {}');
  write(root, 'workflows/deployed/workflow.ts', 'a');
  write(root, 'workflows/edited/workflow.ts', 'a');
  write(root, 'agents/finance/gone/agent.ts', 'a');
  write(root, 'workflows/shared/format.ts', 'a');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'main');
  git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  write(root, 'workflows/edited/workflow.ts', 'b');
  write(root, 'workflows/new-one/workflow.ts', 'a');
  rmSync(join(root, 'agents'), { recursive: true });
  return (await loadRepo(root))!;
}

describe('local automations', () => {
  test('matching origin/main is unchanged, not proof of deployment', async () => {
    const context = await repo();
    const state = (name: string) =>
      automationState(context.root, resolveLocalAutomation(context, name)!);
    expect(state('deployed')).toBe('unchanged');
    expect(state('edited')).toBe('changed');
    expect(state('new-one')).toBe('new');
    expect((await removedAutomations(context)).map((a) => `${a.kind}:${a.name}`)).toEqual([
      'agent:gone',
    ]);
  });

  test('a flat-layout automation removed locally is listed as removed', async () => {
    const root = mkdtempSync(join(tmpdir(), 'eigenpal-flat-'));
    dirs.push(root);
    git(root, 'init', '-q', '-b', 'main');
    write(root, 'eigenpal.config.ts', 'export default {}');
    write(root, 'invoice/workflow.ts', 'a');
    write(root, 'sales/notes/agent.ts', 'a');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'main');
    git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    rmSync(join(root, 'sales'), { recursive: true });
    const context = (await loadRepo(root))!;
    expect((await removedAutomations(context)).map((a) => `${a.kind}:${a.name}`)).toEqual([
      'agent:notes',
    ]);
  });

  test("the baseline is the remote's default branch when origin/HEAD names one", async () => {
    const context = await repo();
    // origin's default branch is trunk, where edited is unchanged.
    expect(automationState(context.root, resolveLocalAutomation(context, 'edited')!)).toBe(
      'changed'
    );
    git(context.root, 'add', '-A');
    git(context.root, 'commit', '-q', '-m', 'trunk');
    git(context.root, 'update-ref', 'refs/remotes/origin/trunk', 'HEAD');
    git(context.root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk');
    const edited = resolveLocalAutomation(context, 'edited')!;
    expect(automationState(context.root, edited)).toBe('unchanged');
  });

  test('a change in a shared file the workflow is built from counts as changed', async () => {
    const context = await repo();
    write(context.root, 'workflows/shared/format.ts', 'b');
    const automation = resolveLocalAutomation(context, 'deployed')!;
    expect(automationState(context.root, automation)).toBe('unchanged');
    expect(
      automationState(context.root, automation, [
        'workflows/deployed/workflow.ts',
        'workflows/shared/format.ts',
      ])
    ).toBe('changed');
  });

  test('resolves names, but not versions', async () => {
    const context = await repo();
    expect(resolveLocalAutomation(context, 'edited')?.kind).toBe('workflow');
    expect(resolveLocalAutomation(context, 'edited@1.0.0')).toBeUndefined();
  });

  test('a nested layout resolves by name and by folder path', async () => {
    const root = mkdtempSync(join(tmpdir(), 'eigenpal-nested-'));
    dirs.push(root);
    write(root, 'eigenpal.config.ts', 'export default {}');
    write(root, 'invoices/acme/workflow.ts', 'a');
    write(root, 'ops/emea/triage/agent.ts', 'a');
    write(root, 'agents/finance/invoice/agent.ts', 'a');
    const local = (await loadRepo(root))!;
    expect(local.diagnostics).toEqual([]);
    const at = (target: string) => resolveLocalAutomation(local, target)?.entry;
    expect(at('acme')).toBe('invoices/acme/workflow.ts');
    expect(at('invoices/acme')).toBe('invoices/acme/workflow.ts');
    expect(at('triage')).toBe('ops/emea/triage/agent.ts');
    expect(at('ops/emea/triage')).toBe('ops/emea/triage/agent.ts');
    // `agents/` is a folder like any other: the agent is `invoice`.
    expect(at('invoice')).toBe('agents/finance/invoice/agent.ts');
    expect(at('agents/finance/invoice')).toBe('agents/finance/invoice/agent.ts');
  });
});

describe('ensureAgentDraftRunnable', () => {
  const source = { commit: 'c'.repeat(40), branch: 'eigenpal-dev/dev' };
  const fake = (first?: Error) => {
    const posts: Array<{ path: string; body: unknown }> = [];
    let registered = !first;
    const client = {
      get: async () => {
        if (!registered) throw first;
        return { id: 'agent_risk' };
      },
      post: async (path: string, body: unknown) => {
        posts.push({ path, body });
        registered = true;
        return {};
      },
    } as unknown as Parameters<typeof ensureAgentDraftRunnable>[0];
    return { client, posts };
  };

  test('an agent the project never had is registered from the draft build, not refused', async () => {
    const { client, posts } = fake(new ApiError(404, { error: 'Not found' }));
    expect(await ensureAgentDraftRunnable(client, 'vendor-risk', source)).toBe('agent_risk');
    expect(posts).toEqual([{ path: '/api/agent-drafts', body: { source } }]);
  });

  test('an agent the project has (live or registered by a preview) needs nothing', async () => {
    const { client, posts } = fake();
    expect(await ensureAgentDraftRunnable(client, 'vendor-risk', source)).toBe('agent_risk');
    expect(posts).toEqual([]);
  });

  test('a live workflow of that name is not taken for the agent the source turns it into', async () => {
    const posts: string[] = [];
    const client = (answer: object) =>
      ({
        get: async () => ({ id: 'wf_risk', kind: 'workflow' }),
        post: async (path: string) => {
          posts.push(path);
          return answer;
        },
      }) as unknown as Parameters<typeof ensureAgentDraftRunnable>[0];
    const turned = client({ agentIds: { 'vendor-risk': 'agent_risk' } });
    expect(await ensureAgentDraftRunnable(turned, 'vendor-risk', source)).toBe('agent_risk');
    expect(posts).toEqual(['/api/agent-drafts']);
    // An older server does not say: refused, never the workflow at a commit it has no version of.
    await expect(ensureAgentDraftRunnable(client({}), 'vendor-risk', source)).rejects.toThrow(
      'vendor-risk is a live workflow'
    );
    // This server says that it registered no such agent.
    await expect(
      ensureAgentDraftRunnable(client({ agentIds: {} }), 'vendor-risk', source)
    ).rejects.toThrow('did not register it');
  });

  test('its run names the agent by id, a workflow draft by name', () => {
    expect(draftAddress({ kind: 'agent', name: 'risk' }, 'agent_1@abc', 'loans')).toEqual({
      project: 'loans',
      automation: 'agent_1',
      version: 'abc',
    });
    expect(draftAddress({ kind: 'workflow', name: 'risk' }, 'wf_1@0.0.5')).toEqual({
      automation: 'risk',
      version: '0.0.5',
    });
  });

  test('a failure other than not found is not taken for a new agent', async () => {
    const { client, posts } = fake(new ApiError(403, { error: 'Forbidden' }));
    await expect(ensureAgentDraftRunnable(client, 'vendor-risk', source)).rejects.toThrow();
    expect(posts).toEqual([]);
  });
});

test("a workflow's run flags come from its manifest, a file() input included", async () => {
  const root = mkdtempSync(join(tmpdir(), 'eigenpal-inputs-'));
  dirs.push(root);
  write(root, 'eigenpal.config.ts', 'export default {}');
  write(
    root,
    'workflows/intake/workflow.ts',
    `import { createWorkflow, file } from '@eigenpal/automations';
import { z } from 'zod';
export default createWorkflow({
  inputSchema: z.object({ document: file({ description: 'The loan PDF' }), limit: z.number().optional() }),
  outputSchema: z.object({ limit: z.number() }),
})
  .step({ id: 'limit', type: 'code', execute: ({ input }) => input.limit ?? 1000 })
  .output(({ steps }) => ({ limit: steps.limit }));
`
  );
  const local = (await loadRepo(root))!;
  const details = await localDetails(local, resolveLocalAutomation(local, 'intake')!);
  expect(details.error).toBeUndefined();
  expect(details.inputs).toEqual([
    { name: 'document', type: 'file', required: true, description: 'The loan PDF' },
    { name: 'limit', type: 'number', required: false },
  ]);
  expect(details.outputSchema).toMatchObject({ properties: { limit: { type: 'number' } } });
  expect(details.digest).toMatch(/^[a-f0-9]{64}$/);
});

test("an agent's run flags come from its local compile, and a broken one says where", async () => {
  const root = mkdtempSync(join(tmpdir(), 'eigenpal-agent-inputs-'));
  dirs.push(root);
  const agent = (options: string) =>
    `import { createAgent, file } from '@eigenpal/automations';
import { z } from 'zod';
export default createAgent({
  inputSchema: z.object({ contract: file(), strict: z.boolean().optional() }),
  ${options}
});
`;
  write(root, 'eigenpal.config.ts', 'export default {}');
  write(root, 'legal/reviewer/agent.ts', agent("description: 'Reviews contracts.',"));
  write(root, 'legal/broken/agent.ts', agent('maxTurns: 0,'));
  const local = (await loadRepo(root))!;
  const details = await localDetails(local, resolveLocalAutomation(local, 'reviewer')!);
  expect(details).toMatchObject({
    description: 'Reviews contracts.',
    inputs: [
      { name: 'contract', type: 'file', required: true },
      { name: 'strict', type: 'boolean', required: false },
    ],
    // Without an output schema, the answer is text.
    outputSchema: { properties: { text: { type: 'string' } } },
  });
  const broken = await localDetails(local, resolveLocalAutomation(local, 'broken')!);
  expect(broken.inputs).toBeUndefined();
  expect(broken.error).toMatch(/^legal\/broken\/agent\.ts:\d+: .*maxTurns/s);
});

test('a workflow dev run does not ask whether the local agents it invokes are live', async () => {
  const root = mkdtempSync(join(tmpdir(), 'eigenpal-new-agent-'));
  dirs.push(root);
  write(root, 'eigenpal.config.ts', 'export default {}');
  write(root, 'agents/vendor-risk/agent.ts', 'a');
  write(root, 'workflows/vendor/workflow.ts', 'a');
  const local = (await loadRepo(root))!;
  const gets: string[] = [];
  const client = {
    get: async (path: string) => {
      gets.push(path);
      throw new ApiError(404, { error: 'Not found' });
    },
    post: async () => ({}),
  } as unknown as Parameters<typeof prepareDevRun>[2];
  const details = {
    automation: resolveLocalAutomation(local, 'vendor')!,
    manifest: {
      inputSchema: { type: 'object' },
      outline: [{ id: 'risk', kind: 'invoke', target: 'vendor-risk' }],
    },
  } as Parameters<typeof prepareDevRun>[1];
  // The folder is no Git clone, so the upload fails; nothing refused the never-live agent first.
  await expect(
    prepareDevRun(local, details, client, { baseUrl: 'http://localhost' } as CliConfig)
  ).rejects.not.toThrow(/gone live|exists only in this repository/);
  expect(gets).toEqual([]);
});
