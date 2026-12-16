import { describe, expect, test } from 'bun:test';
import { draftVersion, isDraftVersion, uploadWorkflowDraft } from './dev-draft';

function fakeClient(existingId?: string) {
  const posts: Array<{ path: string; body: Record<string, unknown> }> = [];
  return {
    posts,
    client: {
      get: async () => ({ data: existingId ? [{ id: existingId }] : [] }),
      post: async (path: string, body?: unknown) => {
        posts.push({ path, body: body as Record<string, unknown> });
        return {
          id: 'wf_privatexxxxxxxxxxxxxx',
          version: (body as { version: string }).version,
          created: !existingId,
          buildWaitMs: 41_000,
        };
      },
    },
  };
}

/** A working-tree commit on the dev branch: the server builds it. */
const source = { commit: 'c'.repeat(40), branch: 'eigenpal-dev/ann-0123456789ab' };

describe('workflow dev drafts', () => {
  test('an existing live workflow is never looked up or mutated when syncing its private preview', async () => {
    const { client, posts } = fakeClient('wf_livexxxxxxxxxxxxxxxxx');
    const draft = await uploadWorkflowDraft(client, 'loan-intake', source, 1793780067123);

    expect(posts).toHaveLength(1);
    expect(posts[0]!.path).toBe('/api/workflow-drafts?reuse=1');
    expect(posts[0]!.body.name).toBe('loan-intake');
    expect(posts[0]!.body.version).toBe('0.0.1793780067123');
    // The draft is the build of a commit, never a definition the CLI compiled.
    expect(posts[0]!.body.source).toEqual(source);
    expect(posts[0]!.body.yaml).toBeUndefined();
    expect(draft).toEqual({
      version: '0.0.1793780067123',
      target: 'wf_privatexxxxxxxxxxxxxx@0.0.1793780067123',
      created: false,
      reused: false,
      // The build's wait for a worker and a sandbox, which the run record counts as queued.
      buildWaitMs: 41_000,
    });
  });

  test('a new workflow is created', async () => {
    const { client, posts } = fakeClient();
    const draft = await uploadWorkflowDraft(client, 'kyc-check', source, 1793780067123);
    expect(posts[0]!.path).toBe('/api/workflow-drafts?reuse=1');
    expect(draft.created).toBe(true);
    expect(draft.target).toBe('wf_privatexxxxxxxxxxxxxx@0.0.1793780067123');
  });

  test('unchanged source reuses the draft the server answers with', async () => {
    const client = {
      get: async () => ({ data: [] }),
      post: async () => ({
        id: 'wf_privatexxxxxxxxxxxxxx',
        version: '0.0.1793780000000',
        reused: true,
      }),
    };
    const draft = await uploadWorkflowDraft(client, 'kyc-check', source, 1793780067123);
    expect(draft.version).toBe('0.0.1793780000000');
    expect(draft.target).toBe('wf_privatexxxxxxxxxxxxxx@0.0.1793780000000');
  });

  test('a different version without reuse is refused', async () => {
    const client = {
      get: async () => ({ data: [] }),
      post: async () => ({ id: 'wf_privatexxxxxxxxxxxxxx', version: '0.0.1793780000000' }),
    };
    await expect(uploadWorkflowDraft(client, 'kyc-check', source, 1793780067123)).rejects.toThrow(
      'matching version'
    );
  });

  test('a missing server ID fails instead of masquerading as a stable workflow ID', async () => {
    const client = { get: async () => ({ data: [] }), post: async () => ({}) };
    await expect(uploadWorkflowDraft(client, 'kyc-check', source)).rejects.toThrow(
      'stable workflow ID'
    );
  });

  test('draft versions are recognizable', () => {
    expect(isDraftVersion(draftVersion(1793780067123))).toBe(true);
    expect(isDraftVersion('1.4.0')).toBe(false);
  });
});

describe('where a draft build stands (F12)', () => {
  test('the wait names the phase: waiting for a build slot with how many are ahead, then building', async () => {
    const { draftPhaseText, watchDraftBuild } = await import('./local-automations');
    const answers = [
      { data: [{ status: 'queued', ahead: 3 }] },
      { data: [{ status: 'queued', ahead: 1 }] },
      { data: [{ status: 'running', ahead: 0 }] },
    ];
    const asked: Array<{ path: string; query: unknown }> = [];
    const client = {
      get: async (path: string, query?: unknown) => {
        asked.push({ path, query });
        return answers.shift() ?? { data: [{ status: 'running', ahead: 0 }] };
      },
    };
    const seen: string[] = [];
    const stop = watchDraftBuild(
      client,
      'finance-ops',
      source.commit,
      (phase) => seen.push(draftPhaseText(phase)),
      5
    );
    for (let i = 0; i < 50 && seen.length < 3; i++) await Bun.sleep(5);
    stop();
    expect(seen.slice(0, 3)).toEqual([
      'waiting for a build slot, 3 ahead',
      'waiting for a build slot, 1 ahead',
      'building',
    ]);
    expect(asked[0]).toEqual({
      path: '/v1/projects/finance-ops/builds',
      query: { commit: source.commit },
    });
    expect(draftPhaseText({ stage: 'uploading' })).toBe('uploading the local source');
    expect(draftPhaseText({ stage: 'queued', ahead: 0 })).toBe('waiting for a build slot');
  });

  test('a server without the builds route: the watch stops, the wait goes on', async () => {
    const { watchDraftBuild } = await import('./local-automations');
    let calls = 0;
    const client = {
      get: async () => {
        calls += 1;
        throw new Error('404');
      },
    };
    const stop = watchDraftBuild(client, 'finance-ops', source.commit, () => {}, 5);
    await Bun.sleep(60);
    stop();
    expect(calls).toBe(1);
  });
});
