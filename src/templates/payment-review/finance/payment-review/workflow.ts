import { createStep, createWorkflow, exactDiff, weightedScore } from '@eigenpal/automations';
import { z } from 'zod';
import { routePayment } from './policy.js';

const Payment = z.object({
  amount: z.number().nonnegative(),
  approved: z.boolean(),
  beneficiary: z.string().min(1),
});
const Decision = z.object({
  route: z.enum(['accept', 'review']),
  beneficiary: z.string(),
  amount: z.number(),
  paymentSent: z.literal(false),
});

// A step type of its own: typed input, validated output, testable alone.
const recordDecision = createStep({
  name: 'recordDecision',
  inputSchema: Payment.extend({ route: z.enum(['accept', 'review']) }),
  outputSchema: Decision,
  execute: async ({ input: data }) => ({ ...data, paymentSent: false as const }),
});

// The workflow's id is its folder's name: finance/payment-review/workflow.ts is "payment-review", in the folder
// "finance". Put workflows in any folders you like; the path above the workflow's own folder is where it shows.
export default createWorkflow({
  description: 'Apply the payment approval policy and record a decision.',
  inputSchema: Payment,
  outputSchema: Decision,
})
  .step({
    id: 'route',
    type: 'code',
    description: 'The approval policy decides the route.',
    execute: ({ input }) => routePayment(input),
  })
  .step({
    id: 'decision',
    type: recordDecision,
    description: 'Record the review decision without sending a payment.',
    input: ({ input, steps }) => ({ ...input, route: steps.route }),
  })
  .output(({ steps }) => steps.decision)
  // Evaluators score a run against the expected.json of a dataset example, as an agent's do.
  .defineEvaluator(
    'expected-output',
    exactDiff({
      select: (output) => output,
      options: { rules: { $: { allowExtraFields: false } } },
    }),
  )
  .defineEvalPass(weightedScore({ weights: { 'expected-output': 1 }, threshold: 1 }));
