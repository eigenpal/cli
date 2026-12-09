import { createWorkflow, file } from '@eigenpal/automations';
import { z } from 'zod';

const Payment = z.object({
  vendor: z.string(),
  total: z.number(),
  iban: z.string(),
  reference: z.string().nullable().describe('Payment reference, or null when the invoice has none'),
});

export default createWorkflow({
  description: 'Extract payment fields, then require explicit review of the critical ones only.',
  inputSchema: z.object({ document: file({ description: 'Invoice PDF or image' }) }),
  outputSchema: Payment,
})
  .step({ id: 'parse', type: 'ai.parse', input: ({ input }) => ({ file: input.document }) })
  .step({
    id: 'extract',
    type: 'ai.extract',
    input: ({ steps }) => ({ text: steps.parse.text, schema: Payment }),
  })
  .step({
    id: 'reviewCriticalFields',
    type: 'review',
    input: ({ steps }) => ({
      data: steps.extract,
      selection: { mode: 'explicit' as const, include: ['/total', '/iban'] },
      fieldMetadata: {
        '/total': { label: 'Invoice total', review: 'always' as const },
        '/iban': { label: 'Beneficiary IBAN' },
        '/vendor': { label: 'Vendor' },
      },
      instructions: 'Confirm payment amount and beneficiary IBAN before release.',
      files: { includeRunInputs: true },
    }),
  })
  .output(({ steps }) => ({
    vendor: steps.reviewCriticalFields.vendor,
    total: steps.reviewCriticalFields.total,
    iban: steps.reviewCriticalFields.iban,
    reference: steps.reviewCriticalFields.reference,
  }));
