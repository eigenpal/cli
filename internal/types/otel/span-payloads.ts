/**
 * Lean span rows: a large string attribute of a span (an LLM call's full prompt in `input.value`, its answer
 * in `output.value`) is stored as an object of the run's storage
 * (`automations/<automation>/runs/<run>/span-payloads/<span>/<name>`), and the span row keeps a short
 * preview under the same key plus a reference in `eigenpal.payloads`. Token, cost and model attributes are
 * small and always stay on the row: the usage roll-ups and the `metric_series_spans` trigger read them there.
 *
 * Browser-safe: the worker (on write), the backfill and the trace drawer (on read) share these rules.
 */

import { rootS3Path } from '../storage/s3-paths';

/** The object key of one stored span attribute (the worker writes it, the trace drawer and exports read it). */
export function spanPayloadKey(o: {
  tenantId: string;
  automationId: string;
  runId: string;
  spanId: string;
  /** The object name from the span's `eigenpal.payloads` (`input.value.txt`). */
  payloadName: string;
}): string {
  return rootS3Path('automations/:automationId/runs/:runId/span-payloads/:spanId/:payloadName', o);
}

/** The attribute that names a span's attributes stored in object storage, by attribute key. */
export const SPAN_PAYLOADS_ATTRIBUTE = 'eigenpal.payloads';

/** A string attribute longer than this (in UTF-8 bytes) is moved to object storage. */
export const SPAN_PAYLOAD_INLINE_LIMIT_BYTES = 8 * 1024;

/** How many characters of a moved attribute stay on the span row as its preview. */
export const SPAN_PAYLOAD_PREVIEW_CHARS = 2_000;

/** What `eigenpal.payloads` records about one moved attribute. */
export interface SpanPayloadRef {
  /** The object's name under the span's folder (`input.value.txt`). */
  name: string;
  /** The full text's size in UTF-8 bytes. */
  bytes: number;
}

const NAME_RX = /^[A-Za-z0-9_.-]+$/;

/** The object name of a span attribute, or undefined when its key cannot be a storage segment. */
export function spanPayloadName(attribute: string): string | undefined {
  if (!NAME_RX.test(attribute) || attribute === '.' || attribute === '..') return undefined;
  return `${attribute}.txt`;
}

const utf8Bytes = (value: string): number => new TextEncoder().encode(value).length;

/** The attributes of a span row that were moved to object storage (empty for a span that kept all). */
export function spanPayloadRefs(
  attributes: Record<string, unknown> | null | undefined
): Record<string, SpanPayloadRef> {
  const refs = attributes?.[SPAN_PAYLOADS_ATTRIBUTE];
  if (!refs || typeof refs !== 'object' || Array.isArray(refs)) return {};
  const out: Record<string, SpanPayloadRef> = {};
  for (const [key, ref] of Object.entries(refs as Record<string, unknown>)) {
    const r = ref as Partial<SpanPayloadRef> | null;
    if (r && typeof r.name === 'string' && typeof r.bytes === 'number')
      out[key] = { name: r.name, bytes: r.bytes };
  }
  return out;
}

export interface LeanSpanAttributes {
  /** The attributes to store on the row: previews in place of the moved values, and their references. */
  attributes: Record<string, unknown>;
  /** The full text of every moved attribute, by object name. */
  payloads: Record<string, string>;
}

/**
 * Split a span's attributes into what stays on its row and what goes to object storage. Undefined when no
 * attribute is over the limit. An attribute already moved (named in `eigenpal.payloads`) is left as it is,
 * so splitting a lean row again changes nothing.
 */
export function leanSpanAttributes(
  attributes: Record<string, unknown> | null | undefined,
  limitBytes: number = SPAN_PAYLOAD_INLINE_LIMIT_BYTES
): LeanSpanAttributes | undefined {
  if (!attributes || typeof attributes !== 'object') return undefined;
  const moved = spanPayloadRefs(attributes);
  const lean: Record<string, unknown> = { ...attributes };
  const payloads: Record<string, string> = {};
  const refs: Record<string, SpanPayloadRef> = { ...moved };
  for (const [key, value] of Object.entries(attributes)) {
    if (typeof value !== 'string' || key === SPAN_PAYLOADS_ATTRIBUTE || key in moved) continue;
    // A UTF-16 code unit is at most 3 UTF-8 bytes: shorter strings are under the limit without counting.
    if (value.length * 3 <= limitBytes) continue;
    const bytes = utf8Bytes(value);
    if (bytes <= limitBytes) continue;
    const name = spanPayloadName(key);
    if (!name) continue;
    payloads[name] = value;
    refs[key] = { name, bytes };
    lean[key] = value.slice(0, SPAN_PAYLOAD_PREVIEW_CHARS);
  }
  if (Object.keys(payloads).length === 0) return undefined;
  lean[SPAN_PAYLOADS_ATTRIBUTE] = refs;
  return { attributes: lean, payloads };
}
