import { runEventReader } from '@eigenpal/sdk/shared/run-events';
import type { ApiClient } from './client';
import type { RunEvent } from './run-events';

/** Reads the events of a run, each once: `recent()` while it goes, `all()` first and when it has ended. */
export function readRunEvents(client: Pick<ApiClient, 'get'>, runId: string) {
  return runEventReader<RunEvent>(async (cursor) => {
    const body = (await client.get(
      `/v1/runs/${encodeURIComponent(runId)}/events`,
      cursor ? { cursor } : undefined
    )) as { data?: unknown; nextCursor?: unknown } | null;
    const data = Array.isArray(body?.data) ? (body.data as RunEvent[]) : [];
    return {
      data: data.filter((e) => typeof e?.type === 'string' && typeof e.timestamp === 'string'),
      nextCursor: typeof body?.nextCursor === 'string' ? body.nextCursor : null,
    };
  });
}
