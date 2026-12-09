import { z } from 'zod';
import { TemplateIdSchema, TemplateRevisionIdSchema } from '../../core/common';

/**
 * Template Processor Schemas
 *
 * Renders DOCX and XLSX templates with data (docxtemplater and xlsx-template).
 * DOCX supports {placeholder} syntax, loops, and missing-value highlighting.
 * XLSX uses {placeholder} and {table:array.prop} row syntax; highlighting is DOCX-only.
 */

export const TemplateInputSchema = z.object({
  data: z.record(z.string(), z.unknown()).describe('Data to merge into the template'),
});

export const TemplateOutputSchema = z.object({
  fileId: z.string().describe('File ID from files table'),
  filename: z.string().describe('Filename of the produced file'),
  mimeType: z.string().describe('MIME type of the produced file'),
  size: z.number().int().min(0).describe('Size of the produced file in bytes'),
});

export const TemplateConfigSchema = z.object({
  // Runtime compatibility only (deprecated templates table, until 1.3.0): old published workflows may
  // still contain a tmpl_ or files-table id. New workflows name a File template by its slug
  // (`template` in TransformTemplateConfigSchema), read from the run's build, not through this processor config.
  templateId: z
    .union([TemplateIdSchema, z.string().regex(/^file_[A-Za-z0-9_-]{21}$/)])
    .optional()
    .describe(
      'Deprecated templates-table ID. Legacy file ids are runtime-only compatibility. Left out with a templateRevisionId.'
    ),
  templateRevisionId: TemplateRevisionIdSchema.optional().describe(
    'Deprecated: an immutable templates-table revision ID (tmpr_...), kept until 1.3.0.'
  ),
  outputFilename: z
    .string()
    .optional()
    .describe('Resolved output filename. The document extension is added if omitted.'),
  highlightNotFound: z
    .boolean()
    .default(true)
    .optional()
    .describe(
      'Highlight missing variables with red-colored text in the output document (DOCX only; ignored for XLSX)'
    ),
  notFoundText: z
    .string()
    .default('NOT FOUND')
    .optional()
    .describe(
      'Text to display for missing variables when highlightNotFound is enabled (DOCX only; ignored for XLSX)'
    ),
});

export type TemplateInput = z.infer<typeof TemplateInputSchema>;
export type TemplateOutput = z.infer<typeof TemplateOutputSchema>;
export type TemplateConfig = z.infer<typeof TemplateConfigSchema>;
