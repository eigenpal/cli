/**
 * Reading the events of a run that is still going, for the SDK and the CLI (which bundles this
 * file; it is no public entry point). `Runs.logs` of the Python SDK follows the same rules.
 */

/** Output is stored in batches, so a followed run is read again from this long before its newest event. */
const OVERLAP_MS = 10_000;

interface EventLike {
  id?: string;
  type: string;
  timestamp: string;
  metadata?: Record<string, unknown>;
}

/**
 * What names an event across reads. A step that runs again can keep its ids, with new times. When the
 * whole run is tried again, output of the try before moves from `out:<step>:<attempt>:<seq>` to
 * `out:<step>~<try>:<attempt>:<seq>`: still the same output. A `~` in a step's own name is not at that
 * place. Lifecycle events have no id, and their status changes with the run.
 */
const eventKey = (event: EventLike): string =>
  JSON.stringify([
    event.id?.replace(/~\d+(?=:\d+:\d+$)/, '') || event.type,
    event.timestamp,
    event.metadata?.taskId,
  ]);

/**
 * Gives each event of a run once over any number of reads. While the run goes, read `recent`. When
 * its state says it has ended, read `all` once more: whatever was stored late is not lost.
 */
export function runEventReader<E extends EventLike>(
  readPage: (cursor?: string) => Promise<{ data: E[]; nextCursor?: string | null }>,
  start?: string
) {
  const seen = new Set<string>();
  let first = '';
  let newest = '';
  async function* unseen(from?: string): AsyncGenerator<E> {
    let cursor = from;
    for (;;) {
      const page = await readPage(cursor);
      for (const event of page.data) {
        const key = eventKey(event);
        if (seen.has(key)) continue;
        seen.add(key);
        first ||= event.timestamp;
        if (event.timestamp > newest) newest = event.timestamp;
        yield event;
      }
      if (!page.nextCursor || page.nextCursor === cursor || page.data.length === 0) return;
      cursor = page.nextCursor;
    }
  }
  return {
    /** What is new, on every page from the start. */
    all: () => unseen(start),
    /** What is new since a little before the newest event so far. */
    recent: () => {
      const since = newest && new Date(Date.parse(newest) - OVERLAP_MS).toISOString();
      return unseen(since > first ? since : start);
    },
  };
}
