import { z } from 'zod';

/**
 * The business reason a `fail` step gives for ending a run: a code the workflow's author agreed with whoever
 * reads the run (`WRONG_DOCUMENT_TYPE`), and small data beside it. `@eigenpal/automations` checks both in the
 * project's code with the same limits (`packages/automations/src/workflow/fail.ts`; a test compares them).
 *
 * `reason` is a code and may be shown and searched anywhere the run is. `details` may hold document data: it is
 * kept with the run and returned with it, and must never reach a log line, an audit event, a span, a webhook or
 * an analytics or error tracker.
 */
export const FAIL_REASON_PATTERN = /^[A-Z][A-Z0-9_]*$/;
export const FAIL_REASON_MAX_LENGTH = 64;
/** UTF-8 bytes of `details` as JSON. */
export const FAIL_DETAILS_MAX_BYTES = 4 * 1024;

export const FailReasonSchema = z
  .string()
  .max(FAIL_REASON_MAX_LENGTH)
  .regex(
    FAIL_REASON_PATTERN,
    'Use capital letters, digits and underscores, starting with a letter, for example WRONG_DOCUMENT_TYPE'
  );

export interface FailReason {
  reason?: string;
  details?: Record<string, unknown>;
}

/** The valid parts of a stored or received reason; anything else is left out, so a reader never fails on it. */
export function readFailReason(value: { reason?: unknown; details?: unknown }): FailReason {
  const reason = FailReasonSchema.safeParse(value.reason);
  const { details } = value;
  return {
    ...(reason.success ? { reason: reason.data } : {}),
    ...(details && typeof details === 'object' && !Array.isArray(details)
      ? { details: details as Record<string, unknown> }
      : {}),
  };
}

/**
 * What a project's sandbox sent about the `fail` step that ended the run. Without a valid status code it is no
 * rejection, and nothing of it is kept; details over the limit are left out.
 */
export function acceptRejection(value: {
  statusCode?: unknown;
  reason?: unknown;
  details?: unknown;
}): FailReason & { statusCode?: number } {
  const { statusCode } = value;
  if (typeof statusCode !== 'number' || !Number.isInteger(statusCode)) return {};
  if (statusCode < 400 || statusCode > 599) return {};
  const { details, ...rest } = readFailReason(value);
  const fits =
    details !== undefined &&
    new TextEncoder().encode(JSON.stringify(details)).byteLength <= FAIL_DETAILS_MAX_BYTES;
  return { statusCode, ...rest, ...(fits ? { details } : {}) };
}
