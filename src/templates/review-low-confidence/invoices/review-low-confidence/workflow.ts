import { createWorkflow, file } from '@eigenpal/automations';
import { z } from 'zod';

const Invoice = z.object({ vendor: z.string(), total: z.number(), currency: z.string() });

export default createWorkflow({
  description: 'Extract invoice fields, then pause only when confidence is below the threshold.',
  inputSchema: z.object({ document: file({ description: 'Invoice PDF or image' }) }),
  outputSchema: Invoice,
})
  .step({ id: 'parse', type: 'ai.parse', input: ({ input }) => ({ file: input.document }) })
  .step({
    id: 'extract',
    type: 'ai.extract',
    input: ({ steps }) => ({ text: steps.parse.text, schema: Invoice }),
  })
  .step({
    id: 'reviewExceptions',
    type: 'review',
    input: ({ steps }) => ({
      data: steps.extract,
      // Confidence comes from the extraction's grounding; only fields below 0.85 need a look.
      metadataFrom: 'ai.extract' as const,
      selection: {
        mode: 'confidence' as const,
        threshold: 0.85,
        missingConfidence: 'review' as const,
      },
      fieldMetadata: {
        '/vendor': { label: 'Vendor' },
        '/total': { label: 'Invoice total' },
        '/currency': { label: 'Currency' },
      },
      instructions: 'Confirm low-confidence totals before posting.',
      files: { includeRunInputs: true },
    }),
  })
  .output(({ steps }) => ({
    vendor: steps.reviewExceptions.vendor,
    total: steps.reviewExceptions.total,
    currency: steps.reviewExceptions.currency,
  }));
