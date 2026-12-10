import { z } from 'zod';
import { ReasoningEffortSchema } from '../../client/ai-client';

/**
 * Extract Processor Schemas
 *
 * Extracts structured data from text/document using AI.
 *
 * For per-page extraction, use control.parallel_map with ai.extract inside to
 * iterate over pages concurrently.
 */

export const ExtractInputSchema = z
  .object({
    // Support both 'content' (direct) and 'text' (from document parser output)
    content: z.string().optional().describe('Text content to extract from'),
    text: z
      .string()
      .optional()
      .describe('Text content (alternative to content, e.g., from document parser)'),
    /**
     * Optional structured document from ai.parse (or a ParsedDocument).
     * Kept as unknown here so input validation does not weaken the type;
     * the worker validates `@openparser/schema` ParsedDocument at the use
     * boundary.
     */
    structured: z
      .unknown()
      .optional()
      .describe(
        'Optional structured document (ParsedDocument or parser-owned structured output). Validated at the extract use boundary.'
      ),
    contentType: z.enum(['text', 'image']).default('text'),
    /** Base64 image data (required if contentType is 'image') */
    imageData: z.string().optional(),
    imageMimeType: z.string().optional(),
  })
  .refine((data) => data.content || data.text || data.structured !== undefined, {
    message: 'Either content, text, or structured must be provided',
  });

export const ExtractOutputSchema = z
  .record(z.string(), z.unknown())
  .describe(
    'Extracted structured data matching the provided schema. Unless grounding is disabled (grounded: false), the output also carries a reserved `_grounding` map keyed by dotted field path: `_grounding["line_items.0.amount"] = { confidence: high|medium|low, score?, recognitionScore?, needsReview, reason?, quote?, citations?, source_span }`. When the parsed document carries per-word OCR confidence, `recognitionScore` is the recognition of the cited words and caps the field: `score` never exceeds it, below 0.8 the field is low, below 0.9 at most medium. The map also holds reserved `_degraded: true` / `_reason` markers when grounding could not run the shared algorithm or the EigenPal text pass. Lineage is never included in this JSON.'
  );

/**
 * `temperature` is intentionally NOT exposed here — Eigenpal is a
 * deterministic framework, so the worker hardcodes `temperature: 0` on every
 * LLM call. Older YAMLs that include `temperature: …` parse cleanly because
 * Zod strips unknown keys by default; the value is silently ignored.
 */
export const ExtractConfigSchema = z.object({
  schema: z
    .record(z.string(), z.unknown())
    .describe(
      'JSON Schema defining the structure to extract. Fields not listed in `required` come back null when the document does not contain them; a missing required field fails the step (unless `requiredFields` is `always_answered`).'
    ),
  prompt: z.string().optional().describe('Custom prompt template for extraction'),
  provider: z
    .string()
    .optional()
    .describe('Provider ID to use (e.g., "openai/gpt-6-luna", "anthropic/claude-sonnet-5-5")'),
  model: z.string().optional().describe('Model to use (overrides provider default)'),
  reasoningEffort: ReasoningEffortSchema.optional().describe(
    'Reasoning effort for the extraction model. Omit to use the model default.'
  ),
  maxInputTokens: z
    .number()
    .int()
    .optional()
    .describe(
      'Max input tokens. Truncates input text and logs a warning when exceeded. Omit for no limit.'
    ),
  // --- Grounding (on by default) ---
  grounded: z
    .boolean()
    .optional()
    .describe(
      'Grounding is ON by default: a grounding pass runs over the schema fields and attaches per-field source spans + confidence under a reserved `_grounding` output key, flagging fields whose value cannot be located in the source for human review. The pass runs through the workspace LLM (any provider) and chunks long documents automatically. Tri-state: unset (default) = on, degrading gracefully to deterministic text alignment (`_grounding._degraded: true`) if no grounding model is available; `true` = strict, the step fails when the grounding model cannot be resolved; `false` = off, no `_grounding` key at all.'
    ),
  groundingModel: z
    .string()
    .optional()
    .describe(
      'Provider/model for the grounding pass. Defaults to the workspace default LLM. Any configured provider works; the pass only fails the step when `grounded: true` is set explicitly and no model resolves.'
    ),
  groundingReasoningEffort: ReasoningEffortSchema.optional().describe(
    'Reasoning effort for the grounding model. Omit to use the model default.'
  ),
  groundingExamples: z
    .array(
      z.object({
        text: z.string(),
        extractions: z.array(z.object({ field: z.string(), text: z.string() })),
      })
    )
    .optional()
    .describe('Few-shot examples for grounding (verbatim source text per field). Optional.'),
  reviewOn: z
    .enum(['medium_or_low', 'low_only'])
    .optional()
    .describe(
      'Which grounding confidences set needsReview on a field. Default: low_only (only fields whose value could not be located in the source). Use medium_or_low to also flag approximate and derived matches.'
    ),
  requiredFields: z
    .enum(['must_be_found', 'always_answered'])
    .optional()
    .describe(
      'How the step treats a required field the document may not have. `must_be_found` (default): the model may answer that a required field is missing; the step then asks once more, naming the missing fields, and fails when they are still missing, so a wrong document never passes with made-up values. `always_answered`: the model is asked with the schema as written, so it must give a value for every required field; there is no second question and no missing-field failure (blank list items are kept as returned). Use it when a best-effort value is worth more than a failed run; workflows converted from EigenPal 0.25 use it, which behaved this way.'
    ),
});

export type ExtractInput = z.infer<typeof ExtractInputSchema>;
export type ExtractOutput = z.infer<typeof ExtractOutputSchema>;
export type ExtractConfig = z.infer<typeof ExtractConfigSchema>;
