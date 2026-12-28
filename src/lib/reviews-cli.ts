import { plainNumber } from '@eigenpal/types';

/** Parse a CLI scalar for PUT /v1/reviews/:id/fields. */
export function parseReviewScalarValue(raw: string): string | number | boolean | null {
  const trimmed = raw.trim();
  if (trimmed === 'null') return null;
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  // Without its zeros `00123` is another code: it stays text.
  return plainNumber(trimmed) ?? raw;
}
