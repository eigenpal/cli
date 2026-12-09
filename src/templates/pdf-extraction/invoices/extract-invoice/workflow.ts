import { createWorkflow, file } from '@eigenpal/automations';
import { z } from 'zod';

const Invoice = z.object({
  invoiceNumber: z.string(),
  totalAmount: z.number(),
  vendorName: z.string(),
  dueDate: z
    .string()
    .nullable()
    .describe('ISO date (YYYY-MM-DD), or null when the invoice has none'),
});

export default createWorkflow({
  description: 'Parse a PDF and extract structured fields with a model.',
  inputSchema: z.object({ document: file({ description: 'PDF or image to extract from' }) }),
  outputSchema: Invoice,
})
  .step({ id: 'parse', type: 'ai.parse', input: ({ input }) => ({ file: input.document }) })
  .step({
    id: 'extract',
    type: 'ai.extract',
    input: ({ steps }) => ({ text: steps.parse.text, schema: Invoice }),
  })
  .output(({ steps }) => ({
    invoiceNumber: steps.extract.invoiceNumber,
    totalAmount: steps.extract.totalAmount,
    vendorName: steps.extract.vendorName,
    dueDate: steps.extract.dueDate,
  }));
