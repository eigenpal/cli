import { createWorkflow, exactDiff, weightedScore } from '@eigenpal/automations';
import { z } from 'zod';

// Replace this with what your workflow does. Its id is its folder name: "pass-through".
export default createWorkflow({
  description: 'Replace this with what your workflow does.',
  inputSchema: z.object({ text: z.string().describe('Free-form text to process') }),
  outputSchema: z.object({ length: z.number(), original: z.string() }),
})
  // A code step is plain TypeScript; its return value is the step's output, typed.
  .step({
    id: 'measure',
    type: 'code',
    execute: ({ input }) => ({ length: input.text.length, original: input.text }),
  })
  .output(({ steps }) => steps.measure)
  // Evaluators score a run against the expected.json of a dataset example, as an agent's do.
  .defineEvaluator(
    'expected-output',
    exactDiff({
      select: (output) => output,
      options: { rules: { $: { allowExtraFields: false } } },
    }),
  )
  .defineEvalPass(weightedScore({ weights: { 'expected-output': 1 }, threshold: 1 }));
