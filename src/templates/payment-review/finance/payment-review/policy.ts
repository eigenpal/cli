export type Payment = { amount: number; approved: boolean; beneficiary: string };

// Synthetic example policy. Replace with the bank's reviewed business rules.
export function routePayment(payment: Payment): 'accept' | 'review' {
  return payment.approved && payment.amount < 10_000 ? 'accept' : 'review';
}
