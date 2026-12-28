import { expect, test } from 'bun:test';
import { parseReviewScalarValue } from './reviews-cli';

test('a code set on an empty review field stays text', () => {
  expect(parseReviewScalarValue('00123')).toBe('00123');
  expect(parseReviewScalarValue('12345678901234567890')).toBe('12345678901234567890');
  expect(parseReviewScalarValue('1303.50')).toBe(1303.5);
});
