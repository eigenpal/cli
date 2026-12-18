import { describe, expect, test } from 'bun:test';
import { createDevRunFollower, sessionRunNames } from './dev-runs';
import type { SessionAutomation } from './dev-session';

const automation = (
  name: string,
  target: string | null,
  kind: SessionAutomation['kind'] = 'workflow'
): SessionAutomation => ({
  kind,
  name,
  target,
  error: null,
  updatedAt: '2026-01-01T00:00:00.000Z',
});

describe('eigenpal dev run follower', () => {
  test("asks the server for runs of the session's automations only", async () => {
    const queries: Array<Record<string, string> | undefined> = [];
    const client = {
      get: async (path: string, query?: Record<string, string>) => {
        if (path === '/v1/runs') queries.push(query);
        return { data: [] };
      },
    };
    const sessions = [
      automation('loan-intake', 'wf_abcxxxxxxxxxxxxxxxxxx@0.0.1794400000000'),
      automation('triage', 'agent_triage@abc123', 'agent'),
      automation('broken', null),
    ];
    const follower = createDevRunFollower(client as never, () => sessions, '2026-01-01T00:00:00Z');
    await follower.tick();
    expect(queries).toEqual([
      { createdAfter: '2026-01-01T00:00:00Z', automation: 'loan-intake,triage', limit: '50' },
    ]);
    expect(sessionRunNames([automation('broken', null)])).toEqual([]);
  });

  test('follows the run of an extractor draft, which syncs as a workflow', async () => {
    const read: string[] = [];
    const run = { id: 'exec_1', automation: 'invoice', requested: '0.0.1', state: 'running' };
    const client = {
      get: async (path: string) => {
        read.push(path);
        if (path !== '/v1/runs') return run;
        return {
          data: [
            { ...run, kind: 'extractor' },
            { ...run, id: 'exec_2', kind: 'agent' },
          ],
        };
      },
    };
    await createDevRunFollower(client as never, () => [
      { ...automation('invoice', 'wf_1@0.0.1'), documentKind: 'extractor' },
    ]).tick();
    expect(read.some((path) => path.includes('exec_1'))).toBe(true);
    expect(read.some((path) => path.includes('exec_2'))).toBe(false);
  });

  test('lists nothing while no draft exists', async () => {
    let listed = 0;
    const client = { get: async () => void listed++ };
    await createDevRunFollower(client as never, () => [automation('x', null)]).tick();
    expect(listed).toBe(0);
  });
});
