/**
 * `eigenpal dev` follows the runs of this session's drafts (started from
 * Studio or anywhere else) and prints their live output, one prefix per run.
 */
import { automationFamily, type PublicAutomationKind } from '@eigenpal/types';
import type { ApiClient } from './client';
import type { SessionAutomation } from './dev-session';
import { createRunEventTail } from './run-events';
import { error, success } from './ui';

type RunRow = {
  id?: string;
  kind?: PublicAutomationKind;
  automation?: string | null;
  /** The version the start asked for: a draft's version (`0.0.<ms>`) or draft commit. */
  requested?: string | null;
  state?: string;
};

const ENDED = new Set(['succeeded', 'failed', 'cancelled']);

/** What the runs list filters on (`automation`): the names of the session's drafts. */
export function sessionRunNames(automations: readonly SessionAutomation[]): string[] {
  return [...new Set(automations.flatMap(({ name, target }) => (target ? [name] : [])))].sort();
}

/**
 * Runs of a draft this session synced: of that kind and name, asked for at that draft. A run of a
 * parser or an extractor says so, while its draft syncs as a workflow.
 */
function isSessionRun(run: RunRow, automations: readonly SessionAutomation[]): boolean {
  return automations.some(
    ({ kind, name, target }) =>
      Boolean(target) &&
      run.kind !== undefined &&
      automationFamily(run.kind) === kind &&
      run.automation === name &&
      run.requested === target!.slice(target!.lastIndexOf('@') + 1)
  );
}

export function createDevRunFollower(
  client: Pick<ApiClient, 'get'>,
  automations: () => readonly SessionAutomation[],
  since: string = new Date().toISOString()
) {
  const followed = new Map<string, ReturnType<typeof createRunEventTail>>();
  const done = new Set<string>();
  let busy = false;
  return {
    /** List new runs, print what each followed run did since the last tick. */
    async tick(): Promise<void> {
      if (busy) return;
      busy = true;
      try {
        // The server narrows to this session's automations; the draft version is checked here.
        const names = sessionRunNames(automations());
        const list =
          names.length === 0
            ? { data: [] as RunRow[] }
            : ((await client.get('/v1/runs', {
                createdAfter: since,
                automation: names.join(','),
                limit: '50',
              })) as { data?: RunRow[] });
        const rows = new Map<string, RunRow>();
        for (const run of list.data ?? []) {
          if (!run.id || done.has(run.id) || !isSessionRun(run, automations())) continue;
          rows.set(run.id, run);
          if (!followed.has(run.id))
            followed.set(
              run.id,
              createRunEventTail(client, run.id, {
                prefix: `${run.automation ?? 'run'} ${run.id.slice(-6)}`,
              })
            );
        }
        for (const [id, tail] of followed) {
          const run =
            rows.get(id) ??
            ((await client.get(`/v1/runs/${id}`).catch(() => null)) as RunRow | null);
          const ended = !!run?.state && ENDED.has(run.state);
          await tail.poll(ended);
          if (!ended) continue;
          followed.delete(id);
          done.add(id);
          if (run.state === 'succeeded') success(`Run ${id} ${run.state}`);
          else error(`Run ${id} ${run.state}`);
        }
      } catch {
        // Offline or a transient error: the heartbeat reports connectivity.
      } finally {
        busy = false;
      }
    },
  };
}
