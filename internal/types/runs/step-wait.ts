/**
 * Why a waiting step waits. The engines store it in the step row's `error` column as a machine reason
 * (`human_review:<task>`, `child_invoke:<run>`, `wait_until:<iso>`, `retry:<step>`, `capacity:<step>`);
 * it is never an error and never shown as one.
 */
export type StepWait =
  | { kind: 'review'; reviewTaskId: string | null }
  | { kind: 'run'; runId: string }
  | { kind: 'timer'; until: string | null }
  | { kind: 'retry' }
  | { kind: 'sandbox' };

const PARSERS: Record<string, (rest: string) => StepWait | null> = {
  human_review: (rest) => ({ kind: 'review', reviewTaskId: rest || null }),
  child_invoke: (rest) => (rest ? { kind: 'run', runId: rest } : null),
  wait_until: (rest) => ({ kind: 'timer', until: rest || null }),
  retry: () => ({ kind: 'retry' }),
  capacity: () => ({ kind: 'sandbox' }),
};

/** The wait a step row's `error` names, or null when it holds a real error (or nothing). */
export function stepWaitOf(error: unknown): StepWait | null {
  if (typeof error !== 'string') return null;
  const colon = error.indexOf(':');
  const prefix = colon < 0 ? error : error.slice(0, colon);
  const parse = Object.hasOwn(PARSERS, prefix) ? PARSERS[prefix] : undefined;
  return parse ? parse(colon < 0 ? '' : error.slice(colon + 1)) : null;
}

/** A step row's error as people read it: a wait reason is no error. */
export function stepErrorText(error: unknown): string | null {
  if (typeof error !== 'string' || error.length === 0) return null;
  return stepWaitOf(error) ? null : error;
}
