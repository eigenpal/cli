import { createWorkflow, exactDiff, weightedScore } from '@eigenpal/automations';
import { z } from 'zod';

export default createWorkflow({
  description: 'Classify free-form text into one of a fixed set of labels.',
  inputSchema: z.object({ text: z.string().describe('Text to classify') }),
  outputSchema: z.object({
    label: z.enum(['positive', 'neutral', 'negative']),
    confidence: z.enum(['low', 'medium', 'high']),
    reason: z.string(),
  }),
})
  .step({
    id: 'classify',
    type: 'ai.classify',
    input: ({ input }) => ({
      text: input.text,
      labels: ['positive', 'neutral', 'negative'] as const,
    }),
  })
  .output(({ steps }) => steps.classify)
  // Only the label is compared; the reason is free text.
  .defineEvaluator('label-match', exactDiff({ select: (output) => ({ label: output.label }) }))
  .defineEvalPass(weightedScore({ weights: { 'label-match': 1 }, threshold: 1 }));
