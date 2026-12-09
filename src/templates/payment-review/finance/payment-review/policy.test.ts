import { expect, test } from 'vitest';
import { routePayment } from './policy.js';

test('only approved payments below the threshold are accepted', () => {
  const payment = { beneficiary: 'Example supplier', amount: 100, approved: true };
  expect(routePayment(payment)).toBe('accept');
  expect(routePayment({ ...payment, approved: false })).toBe('review');
  expect(routePayment({ ...payment, amount: 10_000 })).toBe('review');
});
