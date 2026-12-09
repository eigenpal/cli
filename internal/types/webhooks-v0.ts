import type { RunState } from './execution-row';
import type { WebhookEventEnvelope } from './webhooks';

/**
 * 0.25 compatibility for webhook payloads. Removed by 1.3.0 together with the
 * `EIGENPAL_COMPAT_LEGACY_API_V0` switch (see apps/docs/guides/upgrading-to-1-0.mdx).
 */

/** RFC 9745 `Deprecation` (2026-12-01, the 1.0 release), RFC 8594 `Sunset`, and where to read about it. */
export const LEGACY_V0_DEPRECATION_HEADERS: Readonly<Record<string, string>> = {
  Deprecation: '@1796083200',
  Sunset: 'Sat, 30 Jan 2027 00:00:00 GMT',
  Link: '<https://docs.eigenpal.com/guides/upgrading-to-1-0>; rel="deprecation"',
};

/** The 0.25 run status words (a subset of 0.25's execution statuses) for each 1.0 run state. */
const LEGACY_V0_STATUS: Record<RunState, string> = {
  queued: 'pending',
  running: 'running',
  waiting: 'waiting',
  succeeded: 'completed',
  failed: 'failed',
  cancelled: 'cancelled',
};

type V1Run = WebhookEventEnvelope['data']['run'];

/** The 0.25 webhook contract version, event name and trigger word. */
export const LEGACY_V0_WEBHOOK_API_VERSION = '2026-07-01' as const;
const LEGACY_V0_STATE_CHANGED_EVENT = 'run.status_changed' as const;

function legacyRun(run: V1Run) {
  return {
    id: run.id,
    automationId: run.automationId,
    type: run.kind,
    status: LEGACY_V0_STATUS[run.state],
    // Webhook-eligible runs always have a public trigger word; 0.25 sent a plain string.
    triggerType: run.trigger.type ?? 'unknown',
    tags: run.tags,
    createdAt: run.timing.createdAt,
    startedAt: run.timing.startedAt,
    completedAt: run.timing.completedAt,
    ...(run.output !== undefined ? { output: run.output } : {}),
    ...(run.outputOmitted !== undefined ? { outputOmitted: run.outputOmitted } : {}),
  };
}

/**
 * The 1.0 webhook envelope as 0.25 sent it: `apiVersion` is `2026-07-01`,
 * `run.state_changed` is `run.status_changed`, `state` is `status`, `kind` is
 * `type`, `trigger.type` is `triggerType`, `timing.*` sit flat on the run,
 * `previousState`/`currentState` are `previousStatus`/`currentStatus` (0.25
 * words), and `project`, `automation`, `version` and `durationMs` are gone.
 */
export function toLegacyV0WebhookEvent(event: WebhookEventEnvelope) {
  const base = {
    id: event.id,
    apiVersion: LEGACY_V0_WEBHOOK_API_VERSION,
    createdAt: event.createdAt,
    test: event.test,
  };
  if (event.type === 'run.created') {
    return { ...base, type: event.type, data: { run: legacyRun(event.data.run) } };
  }
  const { run, previousState, currentState, humanReview } = event.data;
  return {
    ...base,
    type: LEGACY_V0_STATE_CHANGED_EVENT,
    data: {
      run: legacyRun(run),
      previousStatus: LEGACY_V0_STATUS[previousState],
      currentStatus: LEGACY_V0_STATUS[currentState],
      ...(humanReview ? { humanReview } : {}),
    },
  };
}
