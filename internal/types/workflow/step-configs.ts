/**
 * Step Configuration Schemas
 *
 * Single source of truth for ALL step type configurations.
 * Used by:
 * - Frontend: Workflow builder validation + React Hook Form
 * - Worker: Runtime config validation before execution
 * - LLM: JSON Schema export for workflow generation
 *
 * Each step type has:
 * - configSchema: What goes in step.with (or step-level for control steps)
 * - outputSchema: What the step produces
 */

import { z } from 'zod';
import { ClientCertificateNameSchema } from '../client-certificate';
import { ReasoningEffortSchema } from '../client/ai-client';
import {
  ID_PREFIXES,
  TemplateIdSchema,
  TemplateRevisionIdSchema,
  toJsonSchema,
  type JsonSchema7Type,
} from '../core/common';
import { EmailServerIdSchema } from '../email-servers';
import { StoredWorkflowVersionRefSchema } from '../git-source/grammar';
import { ProjectFileReferenceSchema, TEMPLATE_FILE } from '../git-source/project-files';
import { HumanReviewStepConfigSchema } from '../human-review';
import {
  PARSE_OUTPUT_FORMAT_DESCRIPTION,
  ParseModeSchema,
  ParseOutputFormatSchema,
  ParseResultSchema,
  refineLayoutOutputFormat,
  refineNativeParseModeConflicts,
} from '../parser/parser';
import {
  AiParseV2ConfigSchema,
  ParseV2ResultSchema,
} from '../processor/configs/document-parser-v2';
import {
  JsonToXlsxColumnSchema,
  JsonToXlsxLimitsSchema,
  JsonToXlsxOutputSchema,
  JsonToXlsxResolvedRowsSchema,
  JsonToXlsxSheetNameSchema,
  refineJsonToXlsxLayout,
} from '../processor/configs/json-to-xlsx';
import {
  XlsxToJsonConfigSchema,
  XlsxToJsonOutputSchema,
  refineXlsxToJsonHeaderRowColumns,
} from '../processor/configs/xlsx-to-json';
import { compileTypedScript } from '../typed-script';
import {
  ACTION_EMAIL_RECIPIENT_LIMIT_MESSAGE,
  actionEmailRecipientCountExceedsLimit,
} from './email-recipients';
import { parseInvokeTarget } from './invoke-workflow-contract';
import type { StepRetryCapability } from './retry';
import { SCRIPT_FN_MAX_BYTES } from './script-function';
import type { StepType } from './steps';
import { STEP_TYPES } from './steps';

export { ACTION_EMAIL_MAX_RECIPIENTS } from './email-recipients';

const OptionalReasoningEffortSchema = ReasoningEffortSchema.optional().describe(
  "Reasoning effort for models that support it. Omit to use the selected model's default."
);

// ============================================================================
// AI Step Schemas
// ============================================================================

/**
 * ai.parse - Parse documents using OCR/LLM
 * Config goes in step.with
 */
export const AiParseConfigSchema = z
  .object({
    input: z.string().describe('Storage reference or template expression for the document'),
    parseMode: ParseModeSchema.optional().describe(
      'Base parser for PDF/image inputs. OCR is the default; vision uses the selected LLM. `native` extracts PDF embedded text only and never calls OCR or vision. `native-or-ocr` extracts native text, runs page-quality diagnostics, and requests OCR when pages have detectable anomalies (empty, U+FFFD, lone surrogates, forbidden controls, unassigned/noncharacter, heavy PUA). Page selection, subset egress, and billing are provider-dependent. Valid-looking wrong text and literal "?" are not flagged. Text and Office files always use local parsing.'
    ),
    ocrModel: z.string().optional().describe('OCR provider ID for PDF/image parsing'),
    llmModel: z.string().optional().describe('LLM provider ID for vision-based parsing'),
    llmReasoningEffort: OptionalReasoningEffortSchema,
    figureModel: z
      .string()
      .optional()
      .describe('Vision model used only for the optional figure-description pass'),
    figureReasoningEffort: OptionalReasoningEffortSchema,
    maxConcurrency: z
      .number()
      .min(1)
      .max(10)
      .default(3)
      .optional()
      .describe('Max concurrent VLM batch requests'),
    pagesPerBatch: z
      .number()
      .min(1)
      .max(20)
      .default(5)
      .optional()
      .describe('Number of page images per VLM request'),
    pdfRenderScale: z
      .number()
      .min(1)
      .max(4)
      .default(1)
      .optional()
      .describe(
        'Scale factor for rendering PDF pages before VLM parsing. Higher values produce sharper images at larger payload sizes.'
      ),
    imageQuality: z
      .number()
      .int()
      .min(1)
      .max(100)
      .default(85)
      .optional()
      .describe(
        'JPEG quality for rendered PDF page images sent to VLM parsing. Higher values reduce compression artifacts at larger payload sizes.'
      ),
    prompt: z.string().optional().describe('Custom extraction prompt'),
    languages: z.array(z.string()).optional().describe('OCR language hints'),
    outputFormat: ParseOutputFormatSchema.default('markdown')
      .optional()
      .describe(PARSE_OUTPUT_FORMAT_DESCRIPTION),
    nativeText: z
      .boolean()
      .default(false)
      .optional()
      .describe(
        'Extract native/embedded text from PDFs without OCR/VLM. Faster and uses no credits. Falls back to OCR/VLM if the PDF has no embedded text.'
      ),
    describeFigures: z
      .boolean()
      .optional()
      .describe(
        'Opt-in (default off). After text extraction, detect which pages contain figures with an in-worker layout model, then caption those pages with a vision model and append `<figure>description</figure>` to their text — so image-only pages (property photos, signatures, charts) become findable by text-based steps like ai.split. Note: the layout scan runs over all pages, and the caption step and its vision calls are billed. Skipped for plaintext.'
      ),
    figureInstructions: z
      .string()
      .optional()
      .describe(
        'Custom instruction for the figure-description pass, e.g. "Describe each figure; label a handwritten signature as `<figure>signature</figure>` and a stamp as `<figure>stamp</figure>`; for property photos note the room or exterior shown." Applied only when describeFigures runs.'
      ),
    cache: z
      .boolean()
      .default(false)
      .optional()
      .describe(
        'When true, reuse a prior parse for identical file bytes and parse settings. Skips OCR/vision on cache hit. Stored in the organization storage with no automatic expiry (TTL/lifecycle is a follow-up). Default off.'
      ),
  })
  .superRefine(refineNativeParseModeConflicts)
  .superRefine(refineLayoutOutputFormat);

export const AiParseOutputSchema = ParseResultSchema.omit({ rawResponse: true });

/**
 * ai.figure-crops - Crop + caption figure elements from a parsed document
 * Config goes in step.with. Pairs with ai.parse (openparser@1 output): renders
 * the source PDF, crops each kind=figure element bbox, and captions the crop
 * with a vision model. Powers evidence-agent corpora and citation viewers.
 */
export const AiFigureCropsConfigSchema = z.object({
  input: z.string().describe('Storage reference or template expression for the source PDF'),
  parseOutput: z
    .unknown()
    .describe(
      'ai.parse output object (template {{steps.<parse>.output}}); figure elements are read from its `elements` array'
    ),
  provider: z
    .string()
    .optional()
    .describe(
      'Provider ID of the vision model for captions (e.g. "openai/gpt-6-luna"). Falls back to the tenant default LLM provider when omitted.'
    ),
  model: z.string().optional().describe('Vision model for captions (defaults to workspace model)'),
  figureInstructions: z
    .string()
    .optional()
    .describe('Custom caption instruction; applied per figure crop'),
  maxFigures: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(40)
    .optional()
    .describe('Cap on figures processed per document'),
  minAreaFrac: z
    .number()
    .min(0)
    .max(1)
    .default(0)
    .optional()
    .describe('Skip figures below this page-area fraction (logos/decorations)'),
  includeCrops: z
    .boolean()
    .default(false)
    .optional()
    .describe('Include base64 JPEG crops in output (heavy; default off — captions + bboxes only)'),
  renderScale: z
    .number()
    .min(1)
    .max(4)
    .default(1)
    .optional()
    .describe('Scale factor for rendering PDF pages before cropping'),
  imageQuality: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(85)
    .optional()
    .describe('JPEG quality for crops'),
  llmReasoningEffort: OptionalReasoningEffortSchema,
});

export const AiFigureCropsFigureSchema = z.object({
  id: z.string(),
  page: z.number(),
  bboxNorm: z.tuple([z.number(), z.number(), z.number(), z.number()]).nullable(),
  areaFrac: z.number(),
  caption: z.string().nullable(),
  cropJpegBase64: z.string().optional(),
});

export const AiFigureCropsOutputSchema = z.object({
  figures: z.array(AiFigureCropsFigureSchema),
  _figureCrops: z.object({
    pages: z.array(z.number()),
    model: z.string().optional(),
    skippedSmall: z.number(),
  }),
});

/**
 * ai.extract - Extract structured data using LLM
 * Config goes in step.with
 *
 * For per-page extraction, use control.parallel_map to iterate over pages
 * and apply ai.extract to each page individually.
 */
export const AiExtractConfigSchema = z.object({
  input: z.string().describe('Text content or template expression'),
  schema: z
    .object({
      type: z.literal('object'),
      properties: z.record(z.string(), z.unknown()),
      required: z.array(z.string()).optional(),
    })
    .refine((schema) => Object.keys(schema.properties).length > 0, {
      message: 'Extraction schema must define at least one field',
    })
    .describe(
      'JSON Schema defining the structure to extract. Fields not listed in `required` come back null when the document does not contain them; a missing required field fails the step (unless `requiredFields` is `always_answered`).'
    ),
  prompt: z.string().optional().describe('Custom prompt template for extraction'),
  provider: z.string().optional().describe('Provider ID (e.g., "openai/gpt-6-luna")'),
  model: z.string().optional().describe('Model override'),
  reasoningEffort: OptionalReasoningEffortSchema,
  // temperature is intentionally NOT user-controllable — Eigenpal is a
  // deterministic framework so the worker hardcodes `temperature: 0` on
  // every LLM call. Older YAMLs with `temperature: …` parse cleanly
  // (Zod strips unknown keys); the value is silently ignored.
  maxInputTokens: z
    .number()
    .int()
    .optional()
    .describe(
      'Max input tokens. Truncates input text and logs a warning when exceeded. Omit for no limit.'
    ),
  grounded: z
    .boolean()
    .optional()
    .describe(
      'Grounding is ON by default: each schema field gets a source span + confidence (high=verbatim, medium=fuzzy, low=ungrounded) under a reserved `_grounding` output key, and fields whose value cannot be located in the source are flagged for human review. Values stay the reliable schema-typed ones. The pass runs through the workspace LLM (any provider) and chunks long documents automatically. Tri-state: unset (default) = on, degrading gracefully to deterministic text alignment (`_grounding._degraded: true`) if no grounding model is available; `true` = strict, the step fails when the grounding model cannot be resolved; `false` = off, no `_grounding` key at all.'
    ),
  groundingModel: z
    .string()
    .optional()
    .describe(
      'Provider/model for the grounding pass. Defaults to the workspace default LLM. Any configured provider works; the pass only fails the step when `grounded: true` is set explicitly and no model resolves.'
    ),
  groundingReasoningEffort: OptionalReasoningEffortSchema,
  groundingExamples: z
    .array(
      z.object({
        text: z.string(),
        extractions: z.array(z.object({ field: z.string(), text: z.string() })),
      })
    )
    .optional()
    .describe('Optional few-shot examples pinning grounding to verbatim source text per field.'),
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

export const AiExtractOutputSchema = z
  .record(z.string(), z.unknown())
  .describe(
    'Extracted structured data matching the provided schema. Unless grounding is disabled (grounded: false), the output also carries a reserved `_grounding` map keyed by dotted field path: `_grounding["line_items.0.amount"] = { confidence: high|medium|low, score?, recognitionScore?, needsReview, reason?, quote?, citations?, source_span }`. When the parsed document carries per-word OCR confidence, `recognitionScore` is the recognition of the cited words and caps the field: `score` never exceeds it, below 0.8 the field is low, below 0.9 at most medium. The map also holds reserved `_degraded: true` / `_reason` markers when grounding could not run the shared algorithm or the EigenPal text pass. Lineage is never included in this JSON.'
  );

/**
 * ai.vision - Inspect rendered page images with a vision model.
 *
 * The visual counterpart to ai.extract: instead of reasoning over parsed text,
 * it rasterizes a page range of the input document (PDF, image, or Office/Word)
 * and sends the page images to a vision-capable LLM, returning JSON that matches
 * the user-defined `schema`. The `prompt` is optional — the schema drives the
 * extraction; the prompt only refines it. Use it for conclusions that live in
 * the pixels, not the text (signatures present? photo quality? stamp/logo?).
 */
const VisionPageRangeSchema = z
  .tuple([z.number().int().min(0), z.number().int().min(0)])
  .describe('Inclusive 0-based [start, end] page range, matching ai.split page_range.');

export const AiVisionConfigSchema = z.object({
  document: z
    .string()
    .describe('Template expression resolving to the input file (PDF, image, or Office document).'),
  pageFrom: z
    .union([z.number().int().min(0), z.string()])
    .optional()
    .describe(
      'First page to inspect (0-based, inclusive). Optional. Accepts a template expression. When omitted, starts from the first page.'
    ),
  pageTo: z
    .union([z.number().int().min(0), z.string()])
    .optional()
    .describe(
      'Last page to inspect (0-based, inclusive). Optional. Accepts a template expression. When omitted, runs to the last page. When BOTH pageFrom and pageTo are omitted, the whole document is inspected in chunks of maxPages (divide-and-conquer, results merged).'
    ),
  pageIndices: z
    .union([z.array(z.number().int().min(0)).min(1), z.string()])
    .optional()
    .describe(
      'Explicit list of 0-based page indices to inspect — supports NON-contiguous selections, e.g. [4, 11, 19], or a template resolving to a number[] such as "{{ steps.label_pages.output.byLabel.photo }}". Highest priority: when set, pageFrom/pageTo and pages are ignored.'
    ),
  pages: z
    .union([z.literal('all'), VisionPageRangeSchema, z.array(VisionPageRangeSchema), z.string()])
    .optional()
    .describe(
      'DEPRECATED — prefer pageIndices (scattered) or pageFrom/pageTo (contiguous). Which pages to inspect: "all", a single [start,end] range, a list of ranges, or a template expression resolving to one of those.'
    ),
  schema: z
    .object({
      type: z.literal('object'),
      properties: z.record(z.string(), z.unknown()),
      required: z.array(z.string()).optional(),
    })
    .refine((schema) => Object.keys(schema.properties).length > 0, {
      message: 'Vision schema must define at least one field',
    })
    .describe(
      'JSON Schema defining the structure the vision model should return. Fields not listed in `required` come back null when not found; a missing required field fails the step (unless `requiredFields` is `always_answered`).'
    ),
  prompt: z
    .string()
    .optional()
    .describe('Optional instruction refining the extraction. The schema drives it when omitted.'),
  provider: z.string().optional().describe('Provider ID (must support vision).'),
  model: z.string().optional().describe('Model override (must support vision).'),
  reasoningEffort: OptionalReasoningEffortSchema,
  renderScale: z
    .number()
    .positive()
    .max(6)
    .optional()
    .describe(
      'PDF render scale (1.0 = 72 DPI). Raise for small text or weak VLM OCR. Capped at 6 to avoid oversized page rasters.'
    ),
  imageQuality: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe('JPEG quality for rendered pages (default 85).'),
  maxPages: z
    .number()
    .int()
    .positive()
    .max(100)
    .optional()
    .describe(
      'Chunk size: the maximum pages sent to the vision model in a single call. When the inspected range (or the whole document) is larger, it is split into chunks of this size and the per-chunk results are merged by a reduce pass. The reduce follows each field\'s DESCRIPTION: a boolean described as "present on any page" is OR-ed, one described as "true for every page" is AND-ed, and list fields are concatenated. The merge is most reliable for boolean/scalar claims; for schemas that AGGREGATE long lists across chunks it can still drop or reorder items, so prefer a bounded page range for large list extraction. Default 20, capped at 100.'
    ),
});

export const AiVisionOutputSchema = z
  .record(z.string(), z.unknown())
  .describe(
    'Structured data matching the provided schema. The output also carries a reserved `_vision` key recording the inspected source document ref and the page indices that were rendered, so the UI can re-rasterize exactly those pages client-side. `_vision` is excluded from user-schema validation.'
  );

/**
 * ai.search-files - Read-only investigation of a ZIP archive.
 *
 * Point the step at a ZIP file, ask a question, and get an answer with
 * citations plus the list of files inspected. The step never writes back
 * into the archive. ZIP is the only accepted format in this version.
 */
export const AI_SEARCH_FILES_DEFAULT_MAX_ITERATIONS = 12;
export const AI_SEARCH_FILES_MAX_ITERATIONS = 50;
export const AI_SEARCH_FILES_DEFAULT_MAX_FILES = 50;
export const AI_SEARCH_FILES_MAX_FILES = 200;
export const AI_SEARCH_FILES_MAX_CITATION_EXCERPT_CHARS = 2000;

export const AiSearchFilesConfigSchema = z.object({
  archive: z
    .string()
    .min(1)
    .describe(
      'Template expression or file reference for the ZIP archive to inspect. ZIP is the only accepted format in this version.'
    ),
  query: z
    .string()
    .min(1)
    .describe('Natural-language question to answer from files inside the archive.'),
  root: z
    .string()
    .optional()
    .describe(
      'Optional folder prefix inside the archive. When set, only files under this path are in scope.'
    ),
  provider: z
    .string()
    .optional()
    .describe(
      'Provider ID from eigenpal.installation.yaml. Falls back to the organization default LLM provider when omitted.'
    ),
  model: z.string().optional().describe('Model override (advanced).'),
  reasoningEffort: OptionalReasoningEffortSchema,
  maxIterations: z
    .number()
    .int()
    .min(1)
    .max(AI_SEARCH_FILES_MAX_ITERATIONS)
    .default(AI_SEARCH_FILES_DEFAULT_MAX_ITERATIONS)
    .optional()
    .describe(
      `Maximum investigation turns. Default ${AI_SEARCH_FILES_DEFAULT_MAX_ITERATIONS}, capped at ${AI_SEARCH_FILES_MAX_ITERATIONS}.`
    ),
  maxFiles: z
    .number()
    .int()
    .min(1)
    .max(AI_SEARCH_FILES_MAX_FILES)
    .default(AI_SEARCH_FILES_DEFAULT_MAX_FILES)
    .optional()
    .describe(
      `Maximum files the step may open. Default ${AI_SEARCH_FILES_DEFAULT_MAX_FILES}, capped at ${AI_SEARCH_FILES_MAX_FILES}.`
    ),
});

export const AiSearchFilesCitationSchema = z.object({
  path: z.string().min(1).describe('Archive-relative path of a file the step inspected and cited.'),
  excerpt: z
    .string()
    .max(AI_SEARCH_FILES_MAX_CITATION_EXCERPT_CHARS)
    .optional()
    .describe(
      'Optional excerpt copied from the inspected file text. Omitted when no verbatim excerpt was supplied.'
    ),
});

export const AiSearchFilesOutputSchema = z.object({
  answer: z
    .string()
    .min(1)
    .describe(
      'The investigation answer. Citations point at inspected files; the answer text itself is model-generated.'
    ),
  citations: z
    .array(AiSearchFilesCitationSchema)
    .describe(
      'Citations to files the step inspected. Excerpts, when present, are copied from inspected text.'
    ),
  filesInspected: z
    .array(z.string())
    .describe('Archive-relative paths of files the step opened during investigation.'),
});

/**
 * ai.split - Split a parsed document into named sections using an LLM.
 *
 * Consumes the output of ai.parse (per-page text). Pages are chunked into
 * windows under a token budget; for each window the LLM identifies anchor
 * pages where each named section begins. Anchor merge + continuity fill
 * produces the final page ranges. Inspired by Reducto's /split.
 */
export const AiSplitConfigSchema = z.object({
  input: z
    .string()
    .describe('Template expression resolving to ai.parse output, e.g. "{{ steps.parse.output }}"'),
  sections: z
    .array(
      z.object({
        name: z
          .string()
          .min(1)
          .describe('Stable id, used as the key in output and template references'),
        description: z
          .string()
          .min(1)
          .describe(
            'What this section looks like in the document. Use the document\'s own terminology (e.g. "Príloha 2 / Anlage 2") and visual cues. Multilingual variants belong here.'
          ),
        required: z
          .boolean()
          .optional()
          .describe(
            'If true, log a warn when this section is not found, and lean the LLM toward expecting it. Default: false (sections may be absent).'
          ),
        endHints: z
          .array(z.string())
          .optional()
          .describe(
            'Natural-language hints fed to the LLM about what marks the END of this section (e.g. ["PRÍPAD PORUŠENIA ZMLUVY", "*Koniec prílohy*"]). The LLM uses these as guidance — not a regex match — so casing variants, missing diacritics, and multilingual phrasings all close the section correctly.'
          ),
      })
    )
    .min(1)
    .describe('Named sections to find in the document'),
  rules: z
    .string()
    .optional()
    .describe(
      'Optional natural-language rules appended to the system prompt. E.g. "End-of-section markers like *Koniec prílohy 2* close the current section."'
    ),
  provider: z
    .string()
    .optional()
    .describe(
      'Provider ID from eigenpal.installation.yaml (e.g. "openai/gpt-6-luna"). Falls back to the organization default LLM provider when omitted.'
    ),
  reasoningEffort: OptionalReasoningEffortSchema,
  windowTokenBudget: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'Override the estimated per-window token ceiling. Oversized pages are subdivided with overlap while retaining their original page index. Defaults to env SPLIT_WINDOW_TOKEN_BUDGET or 20000. Inputs requiring more than 64 LLM windows are rejected before calls begin.'
    ),
});

const AiSplitSectionSchema = z.object({
  name: z.string().describe('Section name from the config'),
  page_range: z
    .tuple([z.number().int(), z.number().int()])
    .describe('[startIndex, endIndex] inclusive, 0-based page indices'),
  confidence: z
    .enum(['low', 'medium', 'high'])
    .describe(
      'LLM confidence at the anchor page. Coarse enum (low | medium | high) — numeric scores cluster meaninglessly at 0.85-0.95.'
    ),
  notes: z.string().describe("LLM's justification for the anchor — useful for debugging"),
  evidence: z
    .object({
      // .nullable() is defensive — the operator strips nulls in
      // mergeAnchors, but if one slips through we accept it rather
      // than abort the run. LLMs sometimes emit `null` here for
      // sections they can't anchor (despite prompt saying to omit).
      start_heading_text: z
        .string()
        .nullable()
        .optional()
        .describe('Verbatim heading text the LLM cited as the section start'),
      start_page: z
        .number()
        .int()
        .nullable()
        .optional()
        .describe('Page where start_heading_text appears'),
    })
    .optional()
    .describe('Structured start-anchor evidence — parse this instead of regexing over `notes`.'),
  end_evidence: z
    .object({
      end_page: z.number().int().describe('LAST page of the section (inclusive)'),
      confidence: z.enum(['low', 'medium', 'high']),
      notes: z
        .string()
        .describe("LLM's justification for the end. Pair with start `notes` for reconciliation."),
    })
    .optional()
    .describe(
      "Set when the LLM detected an end-of-section cue (matched against the section's `endHints` or an explicit closing marker). Absent when the section was closed by continuity-fill alone."
    ),
  text: z
    .string()
    .describe('Joined per-page content for this section, ready for downstream ai.extract'),
  pages: z
    .array(
      z.object({
        pageIndex: z.number().int(),
        text: z.string(),
        pageName: z.string().optional(),
        source: z
          .enum(['anchored', 'inferred'])
          .describe(
            'Whether this page is direct LLM evidence (anchored) or continuity-filled (inferred)'
          ),
      })
    )
    .describe(
      'Raw per-page records covered by this split (in page order). Iterate when downstream needs per-page context (e.g. control.parallel_map over section pages).'
    ),
  pages_anchored: z.array(z.number().int()).describe('Pages with direct LLM evidence'),
  pages_inferred: z
    .array(z.number().int())
    .describe('Pages assigned by deterministic continuity fill'),
});

export const AiSplitOutputSchema = z.object({
  splits: z
    .array(AiSplitSectionSchema)
    .describe('Sections found in the document, in page order. Absent sections are omitted.'),
  sections: z
    .record(z.string(), AiSplitSectionSchema)
    .describe(
      'The same sections keyed by config name, so a downstream step can reference one directly: `{{ steps.<split>.output.sections.<name>.page_range }}`. Prefer this over filtering `splits`. On a duplicate name the last wins.'
    ),
});

/**
 * ai.segment - Separate a concatenated batch into typed document instances.
 *
 * The inverse of ai.split: instead of locating a KNOWN, ordered list of named
 * sections inside one document, segment takes ONLY a type taxonomy and discovers
 * an UNKNOWN number of documents in arbitrary order, finding each boundary and
 * assigning a type. Repeated instances of the same type are first-class. Reuses
 * split's windowed boundary-detection engine.
 */
export const AiSegmentConfigSchema = z.object({
  input: z
    .string()
    .describe('Template expression resolving to ai.parse output, e.g. "{{ steps.parse.output }}"'),
  documentTypes: z
    .array(
      z.object({
        name: z
          .string()
          .min(1)
          .describe('Type label returned in documents[].type (e.g. "timesheet", "deal-memo")'),
        description: z
          .string()
          .optional()
          .describe(
            'What this document type looks like — headings, layout, vocabulary, and the cues that mark its FIRST page. Fed to the LLM for both boundary detection and typing.'
          ),
      })
    )
    .min(1)
    .describe(
      'The document-type taxonomy. The LLM tags each detected document with one of these names, or the reserved "unknown" type when none fit.'
    ),
  rules: z
    .string()
    .optional()
    .describe('Optional natural-language rules appended to the system prompt.'),
  provider: z
    .string()
    .optional()
    .describe(
      'Provider ID from eigenpal.installation.yaml. Falls back to the organization default LLM provider when omitted.'
    ),
  reasoningEffort: OptionalReasoningEffortSchema,
  windowTokenBudget: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      'Override the per-window token ceiling. Defaults to env SPLIT_WINDOW_TOKEN_BUDGET or 20000.'
    ),
});

export const AiSegmentOutputSchema = z.object({
  summary: z
    .object({
      total: z.number().int().describe('Total documents discovered.'),
      labelled: z.number().int().describe('Documents assigned a known taxonomy type.'),
      unlabelled: z
        .number()
        .int()
        .describe(
          'Documents the segmenter could not label (type "unknown") — escalate to a human.'
        ),
      lowConfidence: z.number().int().describe('Documents with low boundary/type confidence.'),
      byType: z.record(z.string(), z.number().int()).describe('Per-type document counts.'),
      needsReview: z
        .array(
          z.object({
            index: z.number().int(),
            type: z.string(),
            page_range: z.tuple([z.number().int(), z.number().int()]),
            reason: z.enum(['unlabelled', 'low_confidence']),
            notes: z.string(),
          })
        )
        .describe('Documents to escalate to a human operator, with the reason for each.'),
    })
    .describe(
      'Batch-level escalation summary: labelled vs unlabelled counts + docs needing review.'
    ),
  documents: z
    .array(
      z.object({
        index: z.number().int().describe('0-based position of this document in the batch'),
        type: z.string().describe('Chosen type name from the taxonomy, or "unknown"'),
        page_range: z
          .tuple([z.number().int(), z.number().int()])
          .describe('[startIndex, endIndex] inclusive, 0-based page indices'),
        confidence: z
          .enum(['low', 'medium', 'high'])
          .describe('LLM confidence at the boundary + type. Coarse enum (low | medium | high).'),
        notes: z.string().describe('LLM justification for the boundary — useful for debugging'),
        evidence: z
          .object({
            start_heading_text: z
              .string()
              .nullable()
              .optional()
              .describe('Verbatim heading/title text the LLM cited as the document start'),
            start_page: z
              .number()
              .int()
              .nullable()
              .optional()
              .describe('Page where the start appears'),
          })
          .optional()
          .describe('Structured start evidence — parse this instead of regexing over `notes`.'),
        text: z
          .string()
          .describe('Joined per-page content for this document, ready for downstream ai.extract'),
        pages: z
          .array(
            z.object({
              pageIndex: z.number().int(),
              text: z.string(),
              pageName: z.string().optional(),
              source: z.enum(['anchored', 'inferred']),
            })
          )
          .describe('Raw per-page records covered by this document, in page order.'),
        pages_anchored: z
          .array(z.number().int())
          .describe('Pages with direct LLM boundary evidence'),
        pages_inferred: z
          .array(z.number().int())
          .describe('Pages assigned by deterministic continuity fill'),
      })
    )
    .describe('Documents discovered in the batch, in page order. The full batch is covered.'),
});

/**
 * ai.classify - Classify a document or text into one of a fixed label set.
 *
 * Customizable prompt + pre-selected enum. Under the hood the worker
 * synthesizes an extract schema with `label: enum(labels[].name)` and routes
 * through the existing ai.extract LLM pipeline — same provider cascade, same
 * structured-output guarantees, no extra LLM logic to maintain.
 */
export const AiClassifyConfigSchema = z.object({
  input: z
    .string()
    .describe(
      'Template expression for the text to classify. Typically the output of ai.parse, e.g. "{{ steps.parse.output.text }}".'
    ),
  labels: z
    .array(
      z.object({
        name: z
          .string()
          .min(1)
          .describe(
            'The label value returned in output.label. Keep it short and stable (used in downstream conditions).'
          ),
        description: z
          .string()
          .optional()
          .describe('What documents fall into this label. Fed to the LLM as guidance.'),
      })
    )
    .min(2)
    .describe('Allowed labels. The LLM is constrained to pick exactly one of these names.'),
  prompt: z
    .string()
    .optional()
    .describe(
      'Custom classification instructions appended to the system prompt. Use to clarify edge cases or emphasize evidence the model should weigh.'
    ),
  provider: z
    .string()
    .optional()
    .describe(
      'Provider ID from eigenpal.installation.yaml (e.g. "openai/gpt-6-luna"). Falls back to the organization default LLM provider when omitted.'
    ),
  model: z.string().optional().describe('Model override (advanced)'),
  reasoningEffort: OptionalReasoningEffortSchema,
  maxInputTokens: z
    .number()
    .int()
    .optional()
    .describe('Max input tokens. Truncates input text when exceeded. Omit for no limit.'),
});

export const AiClassifyOutputSchema = z.object({
  label: z
    .string()
    .describe(
      'The selected label name (one of the configured labels). Compare against literal strings to gate downstream steps.'
    ),
  confidence: z
    .enum(['low', 'medium', 'high'])
    .describe(
      'LLM confidence in the classification. Coarse enum — numeric scores cluster meaninglessly at 0.85-0.95.'
    ),
  reason: z.string().describe('Short justification for the chosen label — useful for debugging.'),
});

/**
 * ai.classify-pages - Assign ZERO or MORE labels to EACH page independently
 * (multi-label). Where ai.classify picks one label for one text blob, and
 * ai.split / ai.segment detect CONTIGUOUS boundaries, this tags pages
 * independently — so a NON-contiguous set (e.g. every signature/stamp/photo
 * page, wherever it sits) can be collected and routed downstream. The
 * `byLabel` map pairs directly with ai.vision's `pageIndices`.
 */

/** A label is either a bare name (sugar) or `{ name, description }`. */
const ClassifyPagesLabelSchema = z.union([
  z.string().min(1),
  z.object({
    name: z
      .string()
      .min(1)
      .describe('Label value — the key in output.byLabel and an entry in pages[].labels.'),
    description: z
      .string()
      .optional()
      .describe('What a page must show to earn this label. Fed to the LLM as guidance.'),
  }),
]);

export const AiClassifyPagesConfigSchema = z
  .object({
    input: z
      .string()
      .describe(
        'The ai.parse output to label, e.g. "{{ steps.parse.output }}". Each page is labelled independently.'
      ),
    labels: z
      .array(ClassifyPagesLabelSchema)
      .min(1)
      .describe(
        'Labels a page can carry. A page may match ZERO, ONE, or MANY of them. Each entry is a bare name (e.g. "photo") or { name, description }. Names must be unique.'
      ),
    prompt: z
      .string()
      .optional()
      .describe('Extra classification guidance appended to the system prompt.'),
    provider: z
      .string()
      .optional()
      .describe(
        'Provider ID from eigenpal.installation.yaml. Falls back to the organization default.'
      ),
    model: z.string().optional().describe('Model override (advanced).'),
    reasoningEffort: OptionalReasoningEffortSchema,
    windowTokenBudget: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        'Per-window token ceiling. Pages are packed into windows under this budget; one LLM call per window. Defaults to env SPLIT_WINDOW_TOKEN_BUDGET (20000).'
      ),
  })
  .superRefine((cfg, ctx) => {
    // Label names become object keys in `byLabel` AND template dot-paths
    // (`byLabel.<label>`), so they must be template-safe identifiers and must
    // not be reserved object keys (a label named "__proto__" would otherwise
    // mutate the map's prototype instead of adding a key).
    const RESERVED = new Set(['__proto__', 'prototype', 'constructor']);
    const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
    const names = cfg.labels.map((l) => (typeof l === 'string' ? l : l.name));
    const seen = new Set<string>();
    names.forEach((name, i) => {
      if (!IDENTIFIER.test(name)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `label name "${name}" must be a template-safe identifier (letters, digits, underscore; no dots or spaces)`,
          path: ['labels', i],
        });
      } else if (RESERVED.has(name)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `label name "${name}" is reserved`,
          path: ['labels', i],
        });
      }
      if (seen.has(name)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `duplicate label name "${name}"`,
          path: ['labels', i],
        });
      }
      seen.add(name);
    });
  });

export const AiClassifyPagesOutputSchema = z.object({
  pages: z
    .array(
      z.object({
        pageIndex: z.number().int(),
        labels: z.array(z.string()).describe('Labels assigned to this page (possibly empty).'),
      })
    )
    .describe('Every input page, in order, with the labels the model assigned to it.'),
  byLabel: z
    .record(z.string(), z.array(z.number().int()))
    .describe(
      'Label name -> ascending page indices carrying it. Every configured label is present (empty array when no page matched), so dot access is always safe: `{{ steps.<step>.output.byLabel.<label> }}` resolves to a number[] ready for ai.vision `pageIndices`.'
    ),
});

// ============================================================================
// Transform Step Schemas
// ============================================================================

/**
 * transform.set - Set key-value pairs in output
 * Config goes in step.with
 */
export const TransformSetConfigSchema = z.object({
  fields: z
    .record(z.string(), z.unknown())
    .refine((obj) => Object.keys(obj).length > 0, {
      message: 'At least one field must be defined',
    })
    .describe('Key-value pairs to set in output'),
  input: z.record(z.string(), z.unknown()).optional().describe('Base object to extend'),
});

export const TransformSetOutputSchema = z
  .record(z.string(), z.unknown())
  .describe('Object with all fields set');

/**
 * transform.remove - Remove fields from object
 * Config goes in step.with
 */
export const TransformRemoveConfigSchema = z.object({
  input: z.record(z.string(), z.unknown()).optional().describe('Object to remove fields from'),
  fields: z
    .array(z.string())
    .min(1, 'At least one field to remove is required')
    .describe('Field names to remove'),
});

export const TransformRemoveOutputSchema = z
  .record(z.string(), z.unknown())
  .describe('Object with fields removed');

/**
 * transform.combine - Merge multiple objects or arrays
 * Config goes in step.with
 */
export const TransformCombineConfigSchema = z.object({
  sources: z
    .array(z.string())
    .min(1, 'At least one source is required')
    .describe('Template expressions for sources to combine'),
  target: z.string().min(1, 'Target path is required').describe('Target path in output'),
  mode: z.enum(['merge', 'concat', 'deep']).default('merge').optional(),
});

export const TransformCombineOutputSchema = z
  .union([z.record(z.string(), z.unknown()), z.array(z.unknown())])
  .describe('Combined result');

/**
 * transform.split - Split string or object
 * Config goes in step.with
 */
export const TransformSplitConfigSchema = z.object({
  input: z
    .union([z.string(), z.record(z.string(), z.unknown())])
    .optional()
    .describe('String or object to split'),
  source: z.string().optional().describe('Template expression for source'),
  by: z.string().default(',').optional().describe('Delimiter for string splitting'),
  delimiter: z.string().optional().describe('Alias for by'),
  limit: z.number().optional().describe('Max number of splits'),
  keys: z.array(z.string()).optional().describe('Keys to extract from object'),
});

export const TransformSplitOutputSchema = z
  .union([
    z.array(z.string()),
    z.object({
      extracted: z.record(z.string(), z.unknown()),
      remaining: z.record(z.string(), z.unknown()),
    }),
  ])
  .describe('Split result - array or extracted/remaining object');

/**
 * transform.merge - Merge multiple named inputs
 * Config goes in step.with
 */
export const TransformMergeConfigSchema = z.object({
  input: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Named inputs to merge; each key becomes a key in the merged output'),
  preservePortNames: z.boolean().default(true).optional(),
  outputKey: z.string().optional(),
});

export const TransformMergeOutputSchema = z.object({
  items: z.array(z.unknown()),
  count: z.number(),
  merged: z.record(z.string(), z.unknown()).optional(),
});

/**
 * True when a transform.template templateId looks like a files-table ID.
 * Authoring/publish validation rejects these; the worker still resolves them
 * for on-prem/legacy workflows.
 */
export function isLegacyFileTemplateId(templateId: string): boolean {
  return templateId.startsWith(`${ID_PREFIXES.FILE}_`);
}

/**
 * Source-controlled Office path used in YAML instead of a tmpl_ id.
 * Resolved relative to the workflow file by the CLI on push.
 */
export function isLocalTemplatePath(value: string): boolean {
  if (typeof value !== 'string' || value.length === 0) return false;
  if (value.includes('\0') || value.includes('\\') || value.includes('://')) return false;
  if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) return false;
  if (
    value.startsWith(`${ID_PREFIXES.TEMPLATE}_`) ||
    value.startsWith(`${ID_PREFIXES.TEMPLATE_REVISION}_`) ||
    value.startsWith(`${ID_PREFIXES.FILE}_`)
  ) {
    return false;
  }
  return /^(?:\.\.?\/|[A-Za-z0-9._-]).*\.(docx|xlsx)$/i.test(value);
}

/**
 * The placeholder syntax of File templates, as the renderers read it (packages/common
 * office-template-render.ts): docxtemplater with its default parser for Word, the vendored xlsx-template for
 * Excel. Shown in Studio and in the step's documentation.
 */
export const FILE_TEMPLATE_SYNTAX = {
  word: "Word (.docx, docxtemplater): {field} for a value; {#items}...{/items} repeats for each item of a list, with the item's fields inside ({#items}{name}{/items}); {#flag}...{/flag} shows when flag is set and {^flag}...{/flag} when it is not; an object's fields go inside its section ({#client}{name}{/client}), dotted names such as {client.name} are not read.",
  excel:
    'Excel (.xlsx, xlsx-template): {field} or {client.name} in a cell for a value; {table:items.field} in a row repeats that row for each item of items. One pair of braces, as in Word.',
} as const;

/** What a `file.fillTemplate` `template` names: an imported project file, or a deprecated templates-table id. */
export type FileTemplateReference =
  | { kind: 'file'; path: string }
  | { kind: 'template-id'; id: string }
  | { kind: 'revision-id'; id: string }
  | { kind: 'path'; path: string }
  /** An imported project file of a type file.fillTemplate does not fill (`style.md`), or a skill. */
  | { kind: 'wrong-file'; path: string }
  | { kind: 'invalid'; value: unknown };

/**
 * Read a `file.fillTemplate` `template`. The value a workflow gets when it imports a .docx or .xlsx file
 * (`import offerLetter from './offer-letter.docx'`, a `ProjectFileReference`) names the file by its project
 * path; `tmpl_...` and `tmpr_...` are ids of the deprecated templates table, kept so that converted 0.25
 * workflows run. A path string is not a reference: the workflow imports the file.
 */
// TODO(1.3.0): remove with the 0.25 API layer: tmpl_/tmpr_ ids and the /v1/templates routes (docs/VUB_1_0_HANDOVER.md section 8).
export function parseFileTemplateReference(value: unknown): FileTemplateReference {
  const reference = ProjectFileReferenceSchema.safeParse(value);
  if (reference.success)
    return reference.data.kind === 'file' && TEMPLATE_FILE.test(reference.data.path)
      ? { kind: 'file', path: reference.data.path }
      : { kind: 'wrong-file', path: reference.data.path };
  if (typeof value !== 'string') return { kind: 'invalid', value };
  if (value.startsWith(`${ID_PREFIXES.TEMPLATE}_`)) return { kind: 'template-id', id: value };
  if (value.startsWith(`${ID_PREFIXES.TEMPLATE_REVISION}_`))
    return { kind: 'revision-id', id: value };
  if (/\.(docx|xlsx)$/i.test(value) || value.startsWith('./') || value.startsWith('../'))
    return { kind: 'path', path: value };
  return { kind: 'invalid', value };
}

/** How to name a File template, for messages: import the file. */
export const FILE_TEMPLATE_HOW =
  "import the .docx or .xlsx file (import offerLetter from './offer-letter.docx') and pass it: template: offerLetter";

/**
 * transform.template - Fill DOCX or XLSX template with data (SDK 1.0: `file.fillTemplate`).
 * Config goes in step.with
 */
export const TransformTemplateConfigSchema = z
  .object({
    templateId: TemplateIdSchema.optional().describe(
      'Deprecated: a templates-table ID (tmpl_...). Kept so that converted 0.25 workflows run; new workflows import the .docx or .xlsx file and pass it as `template`. Mutually exclusive with `template`.'
    ),
    template: z
      .union([ProjectFileReferenceSchema, z.string()])
      .optional()
      .describe(
        "A .docx or .xlsx file of the project, imported (import offerLetter from './offer-letter.docx'). A run fills the file as of its own project build. Mutually exclusive with templateId."
      ),
    templateRevisionId: TemplateRevisionIdSchema.optional().describe(
      'Deprecated: an immutable templates-table revision ID (tmpr_...). Kept so that converted 0.25 workflows that pinned one run. Not used with `template`.'
    ),
    data: z
      .record(z.string(), z.unknown())
      .describe(
        'Data object to merge into template. Each key must be explicitly defined - cannot pass a whole object as single expression.'
      ),
    outputFilename: z
      .string()
      .optional()
      .describe(
        'Output filename. Compute dynamic names in a code step; the document extension is added if omitted.'
      ),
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
  })
  .superRefine((value, ctx) => {
    const hasId = typeof value.templateId === 'string' && value.templateId.length > 0;
    const hasRevision =
      typeof value.templateRevisionId === 'string' && value.templateRevisionId.length > 0;
    const hasTemplate =
      value.template !== undefined && !(typeof value.template === 'string' && !value.template);
    if (hasTemplate && (hasId || hasRevision)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Set template (an imported .docx or .xlsx file) or templateId, not both',
        path: ['template'],
      });
    }
    if (!hasId && !hasRevision && !hasTemplate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Provide template: ${FILE_TEMPLATE_HOW}`,
        path: ['template'],
      });
    }
    if (hasTemplate) {
      const ref = parseFileTemplateReference(value.template);
      // A string is a deprecated id here; the worker maps tmpl_/tmpr_ to templateId before this check.
      if (ref.kind !== 'file' && ref.kind !== 'template-id' && ref.kind !== 'revision-id')
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            ref.kind === 'path'
              ? `template takes an imported file, not a path: ${FILE_TEMPLATE_HOW}`
              : ref.kind === 'wrong-file'
                ? `template takes a .docx or .xlsx file; ${ref.path} is not one`
                : `template must be a File template: ${FILE_TEMPLATE_HOW}`,
          path: ['template'],
        });
    }
  });

export const TransformTemplateOutputSchema = z.object({
  fileId: z.string().describe('File ID from files table'),
  filename: z.string().describe('Filename of the produced file'),
  mimeType: z.string().describe('MIME type of the produced file'),
  size: z.number().int().min(0).describe('Size of the produced file in bytes'),
});

/**
 * transform.pdf-embed - Embed text layer into scanned PDFs/images
 * Requires ai.parse step to run first to get word positions
 * Config goes in step.with
 */
export const TransformPdfEmbedConfigSchema = z.object({
  // Source file (from workflow input)
  input: z.string().describe('File input - template expression e.g. {{input.document}}'),
  // Parse result from ai.parse step
  parseResult: z
    .string()
    .describe('Parse result - template expression e.g. {{steps.parse.output}}'),
  // Output options
  outputFilename: z
    .string()
    .optional()
    .describe('Output filename. Defaults to the source filename with a -searchable.pdf suffix.'),
  confidenceThreshold: z
    .number()
    .min(0)
    .max(1)
    .default(0.7)
    .optional()
    .describe('Minimum OCR confidence (0-1) to include a word'),
});

export const TransformPdfEmbedOutputSchema = z.object({
  fileId: z.string().describe('File ID from files table'),
  filename: z.string().describe('Filename of the produced file'),
  mimeType: z.string().describe('MIME type of the produced file'),
  size: z.number().int().min(0).describe('Size of the produced file in bytes'),
  pageCount: z.number().describe('Number of pages in the output PDF'),
  wordCount: z.number().describe('Number of words embedded'),
  text: z.string().describe('Extracted text from the document'),
});

/** Normalized page bbox for transform.crop-regions — origin top-left, values in [0, 1]. */
export const CropRegionBboxSchema = z.tuple([
  z.number().min(0).max(1),
  z.number().min(0).max(1),
  z.number().min(0).max(1),
  z.number().min(0).max(1),
]);

export const CropRegionSpecSchema = z.object({
  id: z
    .string()
    .optional()
    .describe('Stable region id used in output and crop filenames (defaults to region-N)'),
  pageIndex: z
    .number()
    .int()
    .min(0)
    .default(0)
    .optional()
    .describe('0-based page index to crop from (images use page 0)'),
  bbox: CropRegionBboxSchema.describe('Normalized axis-aligned bbox [x0, y0, x1, y1]'),
});

export const CropRegionSpecListSchema = z
  .array(CropRegionSpecSchema)
  .min(1)
  .describe('Regions to crop from the rendered document');

/** Resolved at runtime — may be empty when upstream scripts find no figures. */
export const CropRegionSpecListResolvedSchema = z
  .array(CropRegionSpecSchema)
  .describe('Regions to crop from the rendered document (may be empty)');

/**
 * transform.crop-regions — Render a PDF/image and crop normalized bounding boxes.
 * Deterministic; pairs with ai.parse layout output via transform.script region lists,
 * or any workflow-authored bbox array. Each crop is stored as a JPEG run output artifact.
 */
export const TransformCropRegionsConfigSchema = z.object({
  input: z
    .string()
    .describe(
      'File input — template expression e.g. {{ input.document }} resolving to a PDF or image'
    ),
  regions: z
    .union([
      z
        .string()
        .min(1)
        .describe(
          'Template expression resolving to a region array, e.g. {{ steps.list-figures.output.regions }}'
        ),
      CropRegionSpecListSchema,
    ])
    .describe('Regions to crop — pageIndex + normalized bbox per entry'),
  renderScale: z
    .number()
    .min(0.5)
    .max(4)
    .default(1)
    .optional()
    .describe('Scale factor when rasterizing PDF pages before cropping'),
  imageQuality: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(85)
    .optional()
    .describe('JPEG quality for cropped outputs'),
  paddingFrac: z
    .number()
    .min(0)
    .max(0.2)
    .default(0.02)
    .optional()
    .describe('Padding around each bbox as a fraction of the shorter page edge'),
  minCropPx: z
    .number()
    .int()
    .min(1)
    .default(8)
    .optional()
    .describe('Minimum crop width/height in pixels; smaller crops fall back to the full page'),
  maxRegions: z
    .number()
    .int()
    .min(1)
    .max(200)
    .default(100)
    .optional()
    .describe('Maximum regions processed per invocation'),
});

export const TransformCropRegionsCropSchema = z.object({
  id: z.string().describe('Region id (from input or auto-generated)'),
  pageIndex: z.number().int().min(0).describe('0-based page index the crop was taken from'),
  bbox: CropRegionBboxSchema.describe('Normalized bbox that was cropped'),
  width: z.number().int().min(1).describe('Crop width in pixels'),
  height: z.number().int().min(1).describe('Crop height in pixels'),
  fileId: z.string().describe('Run output file id for the JPEG crop'),
  filename: z.string().describe('Stored crop filename'),
  mimeType: z.literal('image/jpeg').describe('Always image/jpeg'),
  size: z.number().int().min(0).describe('JPEG size in bytes'),
});

export const TransformCropRegionsOutputSchema = z.object({
  regions: z.array(TransformCropRegionsCropSchema).describe('Successfully cropped regions'),
  skipped: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Regions skipped (invalid bbox or missing page)'),
});

/** Worker processor config — `input` is resolved separately as the file handle. */
export const CropRegionsProcessorConfigSchema = TransformCropRegionsConfigSchema.omit({
  input: true,
  regions: true,
}).extend({
  regions: z
    .union([
      z
        .string()
        .min(1)
        .describe(
          'Template expression resolving to a region array, e.g. {{ steps.list-figures.output.regions }}'
        ),
      CropRegionSpecListResolvedSchema,
    ])
    .describe('Regions to crop — may be empty when upstream scripts find no figures'),
});

/**
 * transform.xlsx-to-json — Spreadsheet to JSON (XLS / XLSX)
 * Config goes in step.with. Shared conversion fields live on the processor schema.
 */
export const TransformXlsxToJsonConfigSchema = z
  .object({
    input: z
      .string()
      .min(1, 'Input is required')
      .describe(
        'File input - template expression e.g. {{input.document}} resolving to a scoped $file artifact at runtime'
      ),
  })
  .extend(XlsxToJsonConfigSchema.shape)
  .extend({
    outputFilename: z
      .string()
      .optional()
      .describe(
        'Output CSV filename when outputCsv is true - supports LiquidJS e.g. {{filename}}.csv'
      ),
  })
  .superRefine(refineXlsxToJsonHeaderRowColumns);

export const TransformXlsxToJsonOutputSchema = XlsxToJsonOutputSchema;

/**
 * transform.json-to-xlsx - Convert JSON rows into an XLSX spreadsheet file
 * Config goes in step.with
 *
 * Authoring accepts a template expression for rows (string). After template
 * resolution the worker requires an array of row objects. Column/sheet-name
 * schemas and the sheets XOR columns+rows contract are shared with the
 * processor config.
 */
const JsonToXlsxAuthoringRowsSchema = z
  .union([
    z
      .string()
      .min(1)
      .describe(
        'Template expression resolving to an array of row objects, e.g. {{ steps.extract.output.items }}'
      ),
    JsonToXlsxResolvedRowsSchema,
  ])
  .describe('Array of row objects, or a template expression that resolves to one');

const JsonToXlsxSheetConfigSchema = z.object({
  name: JsonToXlsxSheetNameSchema.optional(),
  columns: z.array(JsonToXlsxColumnSchema).min(1).describe('Ordered columns for this sheet'),
  rows: JsonToXlsxAuthoringRowsSchema,
});

export const TransformJsonToXlsxConfigSchema = z
  .object({
    filename: z
      .string()
      .optional()
      .describe('Output filename — supports LiquidJS; .xlsx is added if omitted'),
    columns: z
      .array(JsonToXlsxColumnSchema)
      .min(1)
      .optional()
      .describe('Ordered columns for a single-sheet workbook. Use sheets for multiple sheets.'),
    rows: JsonToXlsxAuthoringRowsSchema.optional(),
    sheets: z
      .array(JsonToXlsxSheetConfigSchema)
      .min(1)
      .optional()
      .describe('Multiple sheets. Do not combine with top-level columns/rows.'),
    limits: JsonToXlsxLimitsSchema.optional(),
  })
  .superRefine(refineJsonToXlsxLayout);

export const TransformJsonToXlsxOutputSchema = JsonToXlsxOutputSchema;

/**
 * Maximum entries `transform.archive-list` may return in one page.
 * Matches the ZIP central-directory cap (`DEFAULT_ZIP_ARCHIVE_LIMITS.maxEntries`).
 */
export const ARCHIVE_LIST_MAX_ENTRIES = 10_000;

/**
 * transform.archive-list - Deterministic listing of ZIP archive entries.
 * Config goes in step.with. ZIP is the only accepted format in this version.
 */
export const TransformArchiveListConfigSchema = z.object({
  archive: z
    .string()
    .min(1)
    .describe(
      'Template expression or file reference for the ZIP archive to list. ZIP is the only accepted format in this version.'
    ),
  prefix: z
    .string()
    .optional()
    .describe(
      'Optional folder prefix inside the archive after path normalization (for example invoices or invoices/).'
    ),
  search: z
    .string()
    .optional()
    .describe('Optional case-insensitive substring match on the normalized archive path.'),
  offset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Number of matching entries to skip after sorting. Default 0.'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(ARCHIVE_LIST_MAX_ENTRIES)
    .optional()
    .describe(
      `Maximum matching entries to return after sorting. Capped at ${ARCHIVE_LIST_MAX_ENTRIES}. Omit to return every matching entry up to that cap.`
    ),
});

export const TransformArchiveListEntrySchema = z.object({
  path: z.string().describe('Normalized archive-relative path'),
  compressedSize: z.number().int().min(0).describe('Declared compressed size in bytes'),
  uncompressedSize: z.number().int().min(0).describe('Declared uncompressed size in bytes'),
});

export const TransformArchiveListOutputSchema = z.object({
  entries: z
    .array(TransformArchiveListEntrySchema)
    .describe('Matching files, sorted by normalized path. Directories and junk paths are omitted.'),
  total: z
    .number()
    .int()
    .min(0)
    .describe('Number of matching entries before offset/limit pagination.'),
});

/**
 * transform.archive-extract - Extract exactly one ZIP entry as a run output file.
 * Config goes in step.with. ZIP is the only accepted format in this version.
 * Nested ZIP entries are stored as application/zip files, not parsed.
 * Size limits: 64 MiB per entry, 512 MiB cumulative per reader, and a
 * process-wide concurrent declared-inflation budget (default 512 MiB).
 * The process budget is live admission, not a persisted per-run quota.
 */
export const TransformArchiveExtractConfigSchema = z.object({
  archive: z
    .string()
    .min(1)
    .describe(
      'Template expression or file reference for the ZIP archive. ZIP is the only accepted format in this version.'
    ),
  path: z
    .string()
    .min(1)
    .describe(
      'Archive-relative path of the single file to extract, for example {{ item.path }} from a prior archive-list step.'
    ),
});

export const TransformArchiveExtractOutputSchema = z.object({
  fileId: z.string().describe('File ID from the files table'),
  path: z.string().describe('Normalized archive-relative path that was extracted'),
  filename: z.string().describe('Basename of the extracted file'),
  mimeType: z.string().describe('Detected MIME type of the extracted file'),
  size: z.number().int().min(0).describe('Uncompressed size in bytes'),
});

/**
 * transform.merge-documents - Concatenate several files into one PDF run output.
 * Config goes in step.with. Accepts PDFs, images (multi-page TIFF included) and
 * paginated Office documents; each source keeps its order and its pages. The
 * merged file gives downstream page-indexed steps (ai.parse-v2, ai.classify-pages,
 * ai.vision) one continuous page numbering across every source.
 */
export const TransformMergeDocumentsConfigSchema = z.object({
  files: z
    .string()
    .min(1)
    .describe(
      'Template expression resolving to the files to merge, in order: a file list input such as {{ input.documents }}, or a single file. PDF, images (JPEG, PNG, TIFF, WebP, GIF) and Word, PowerPoint, OpenDocument or RTF documents.'
    ),
  filename: z
    .string()
    .optional()
    .describe('Filename of the merged PDF. Defaults to merged.pdf; .pdf is appended when missing.'),
});

export const TransformMergeDocumentsSourceSchema = z.object({
  filename: z.string().describe('Filename of the source file'),
  mimeType: z.string().describe('MIME type of the source file'),
  pageCount: z.number().int().min(0).describe('Pages this source contributed'),
  pageRange: z
    .tuple([z.number().int(), z.number().int()])
    .describe('[startIndex, endIndex] inclusive, 0-based page indices in the merged PDF'),
});

export const TransformMergeDocumentsOutputSchema = z.object({
  file: z
    .object({
      fileId: z.string().describe('File ID of the merged PDF'),
      filename: z.string().describe('Filename of the merged PDF'),
      mimeType: z.string().describe('Always application/pdf'),
      size: z.number().int().min(0).describe('Size of the merged PDF in bytes'),
    })
    .describe(
      'The merged PDF. Pass {{ steps.<step>.output.file }} to Parse, Vision or any other file input.'
    ),
  pageCount: z.number().int().min(0).describe('Total pages in the merged PDF'),
  sources: z
    .array(TransformMergeDocumentsSourceSchema)
    .describe(
      'One entry per input file, in merge order, with the merged page range it occupies. Use it to map a merged page index back to its source file.'
    ),
});

/**
 * transform.script — Execute a TypeScript function in a QuickJS sandbox.
 *
 * The user provides a typed function declaration:
 *   `function script(p1: T1, p2: T2): R { … }`
 *
 * Three rules, all enforced at YAML push time and edit time:
 *   1. Function name MUST be `script`.
 *   2. Parameter names MUST equal the keys of `inputs`; order is irrelevant.
 *   3. **Return type annotation `: R` is required.** R becomes this step's
 *      output schema (no separate `outputSchema:` field exists). R drives
 *      both downstream autocomplete and runtime AJV validation of the
 *      sandbox's actual return value.
 *
 * The worker compiles the TS source through sucrase before the sandbox
 * runs (sub-millisecond on small functions). Babel parses the same source
 * to walk the return-type AST and derive the JSON Schema. Both happen
 * once per push and once per worker run.
 */
export const TransformScriptConfigSchema = z
  .object({
    inputs: z
      .record(z.string(), z.string())
      .optional()
      .describe(
        'Named inputs mapped from template expressions. Keys become function parameters; parameter order is independent of YAML/JSON key order: `inputs: { items, taxRate }` accepts `function script(taxRate: …, items: …): R { … }`.'
      ),

    function: z
      .string()
      .min(1)
      .max(
        SCRIPT_FN_MAX_BYTES,
        `script function is too long (max ${(SCRIPT_FN_MAX_BYTES / 1000).toFixed(0)}k characters)`
      )
      .describe(
        "TypeScript function declaration. Must be `function script(args): R { … }` where parameter names exactly match the configured input keys in any order and `R` is a return type annotation. The annotation IS this step's output schema."
      ),

    timeout: z
      .number()
      .positive()
      .default(5000)
      .optional()
      .describe('Max execution time in milliseconds (default: 5000)'),

    memoryLimit: z
      .number()
      .positive()
      .default(10 * 1024 * 1024)
      .optional()
      .describe('Max memory in bytes (default: 10MB)'),
  })
  .superRefine((cfg, ctx) => {
    // Input keys become function parameter names, so they must be valid JS
    // identifiers. Catch this here with a clear, field-targeted error
    // rather than letting it surface as a confusing param-list mismatch.
    for (const key of Object.keys(cfg.inputs ?? {})) {
      if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `input key \`${key}\` is not a valid JavaScript identifier; it becomes a function parameter name, so use letters, digits, \`_\`, or \`$\` (and don't start with a digit)`,
          path: ['inputs', key],
        });
      }
    }
    const result = compileTypedScript({
      kind: 'transform',
      source: cfg.function,
      paramNames: Object.keys(cfg.inputs ?? {}),
    });
    if (result.ok) return;
    for (const issue of result.issues) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: issue.message,
        path: ['function'],
      });
    }
  });

/**
 * transform.custom - a custom step: one `createStep` from a TypeScript workflow,
 * run in the run's sandbox (async, imports, npm packages, network).
 * Produced by the workflows-as-code compiler, not written by hand.
 */
export const SANDBOX_BUNDLE_MAX_BYTES = 10 * 1024 * 1024;

export const TransformCustomConfigSchema = z.object({
  step: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]*$/, 'step ids are lowercase letters, digits, "_" or "-"')
    .describe('Id of the custom step inside the bundle.'),
  input: z
    .unknown()
    .optional()
    .describe('Step input. Template expressions are resolved before the step runs.'),
  env: z
    .record(z.string().regex(/^[A-Z][A-Z0-9_]*$/), z.unknown())
    .optional()
    .describe(
      'Variables the step declares, as `{ NAME: "{{ env.NAME }}" }`. Resolved values reach the step as `env`, not as input.'
    ),
  bundleSha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .describe(
      "SHA-256 of the compiled bundle in the workflow's `bundles` map that holds this step."
    ),
  outputSchema: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('JSON Schema the step output must match.'),
  timeout: z
    .number()
    .int()
    .positive()
    .max(15 * 60 * 1000)
    .optional()
    .describe('Max execution time in milliseconds (default: 60000)'),
});

export const TransformCustomOutputSchema = z
  .unknown()
  .describe('Value returned by the custom step, validated against `outputSchema`.');

export const TransformScriptOutputSchema = z
  .unknown()
  .describe(
    "Value returned from script. Validated at runtime against the JSON Schema derived from the function's return type annotation."
  );

/**
 * Deterministic text chunker. Replaces hand-rolled `transform.script` chunking
 * (clause-aligned splits, paragraph fallback, header preservation, max-cap).
 *
 * Input: either a raw string OR a parsed-document shape `{ pages: [{ pageIndex, text }] }`.
 * When pages are provided each output chunk carries the source `pages: number[]`
 * (page indexes that contributed text). For raw-string input `pages` is empty.
 */
const ParsedDocPageSchema = z.object({
  pageIndex: z.number().int().nonnegative(),
  text: z.string(),
});

export const TransformTextChunkerConfigSchema = z.object({
  input: z
    .union([z.string(), z.object({ pages: z.array(ParsedDocPageSchema).min(1) }).passthrough()])
    .describe(
      'Either raw text or a parsed-document object `{ pages: [{ pageIndex, text }] }` (e.g. `{{ steps.parse.output }}`). Pages preserve per-chunk page provenance.'
    ),
  maxChars: z
    .number()
    .int()
    .min(100)
    .max(100_000)
    .describe('Target chunk size in characters. Hard ceiling per chunk is 1.5×.'),
  overlap: z
    .number()
    .int()
    .nonnegative()
    .default(0)
    .describe('Characters duplicated at chunk boundaries (default 0). Must be < maxChars / 2.'),
  splitOn: z
    .array(z.string())
    .optional()
    .describe(
      'Ordered list of regexes; the first that matches near the chunk boundary wins. Falls back to char-cut when none match. Tip: list narrowest first (e.g. /\\d+\\.\\d+\\s+/ before /\\n\\n+/).'
    ),
  maxChunks: z
    .number()
    .int()
    .min(1)
    .max(1000)
    .default(64)
    .describe('Safety cap; later chunks are dropped and `summary.truncated` flips to true.'),
  preserveHeader: z
    .number()
    .int()
    .nonnegative()
    .default(0)
    .describe(
      'Prepend the first N characters of the input to every chunk (good for "always include the contract title").'
    ),
  minChunkChars: z
    .number()
    .int()
    .nonnegative()
    .default(0)
    .describe('Trailing chunks shorter than this are merged into the previous chunk.'),
});

export const TransformTextChunkerOutputSchema = z.object({
  chunks: z.array(
    z.object({
      text: z.string(),
      index: z.number().int().nonnegative(),
      total: z.number().int().nonnegative(),
      startOffset: z.number().int().nonnegative(),
      endOffset: z.number().int().nonnegative(),
      pages: z
        .array(z.number().int().nonnegative())
        .describe('Page indexes that contributed text to this chunk (empty for raw-string input).'),
    })
  ),
  summary: z.object({
    inputChars: z.number().int().nonnegative(),
    totalChunks: z.number().int().nonnegative(),
    avgChunkChars: z.number().int().nonnegative(),
    maxChunkChars: z.number().int().nonnegative(),
    truncated: z.boolean(),
  }),
});

/**
 * Deterministic field extraction by named regex patterns. The deterministic
 * counterpart to ai.extract — pulls a few fields (contract numbers, dates,
 * IDs) without an LLM round-trip.
 *
 * Input mirrors text-chunker: raw string OR `{ pages: [{ pageIndex, text }] }`.
 * When pages are provided each match's source `pageIndex` is recorded in the
 * `_evidence` envelope so callers can trace which page yielded which value.
 */
const RegexNormalizerSchema = z.enum([
  'strip-spaces',
  'strip-punct',
  'collapse-whitespace',
  'lower',
  'upper',
  'trim',
]);

const RegexFormatSchema = z.enum(['iso-date', 'iso-number', 'lower', 'upper', 'trim']);

/**
 * Validate a regex flag string is a subset of `gimsuy` with no duplicates.
 * Caught at parse/push time so a typo like `flags: "ix"` is a config error,
 * not a runtime worker explosion.
 */
const REGEX_FLAGS = /^(?!.*(.).*\1)[gimsuy]*$/;

const RegexFieldSchema = z
  .object({
    pattern: z
      .string()
      .min(1)
      .refine(
        (p) => {
          try {
            new RegExp(p);
            return true;
          } catch {
            return false;
          }
        },
        { message: 'Invalid regex — pattern fails RegExp() compilation.' }
      )
      .describe('Regex source. Must contain at least one capturing group.'),
    flags: z
      .string()
      .regex(REGEX_FLAGS, 'flags must be a unique subset of "gimsuy"')
      .optional()
      .describe('Per-field regex flags (overrides the step-level `flags`). Subset of "gimsuy".'),
    max: z
      .union([z.literal(1), z.literal('all'), z.number().int().positive()])
      .default(1)
      .describe(
        'Max matches to keep. Default 1. Use "all" plus `select` to combine multiple hits.'
      ),
    select: z
      .enum(['first', 'last', 'min', 'max', 'all'])
      .optional()
      .describe(
        'When max ≠ 1: which match to surface. "first" (default), "last", "min", "max", or "all" — `all` returns the full array of matches AND a parallel array of evidence entries.'
      ),
    normalize: RegexNormalizerSchema.optional(),
    format: RegexFormatSchema.optional().describe(
      'Post-processing. iso-date accepts DD.MM.YYYY (1 group) or DD/MM/YYYY split across 3 groups → "YYYY-MM-DD".'
    ),
    exclude: z
      .array(z.string())
      .optional()
      .describe('Post-normalize values to skip (known wrong matches).'),
    default: z.string().optional().describe('Value when nothing matches.'),
    contextChars: z
      .number()
      .int()
      .nonnegative()
      .max(2000)
      .optional()
      .describe(
        'When > 0, evidence entries gain `contextBefore` and `contextAfter` snippets of N characters surrounding the match. Useful for UI/debug display.'
      ),
  })
  // `select: 'all'` is incompatible with `max: 1` — the loop would break after
  // the first match and silently emit a single-element array. Force `max` to
  // 'all' (or any explicit number ≥ 2) when `select === 'all'`.
  .refine((v) => !(v.select === 'all' && v.max === 1), {
    message:
      "select: 'all' requires max: 'all' or a number ≥ 2 (otherwise only the first match is collected).",
    path: ['max'],
  });

export const TransformRegexExtractConfigSchema = z.object({
  input: z
    .union([z.string(), z.object({ pages: z.array(ParsedDocPageSchema).min(1) }).passthrough()])
    .describe(
      'Either raw text or a parsed-document object `{ pages: [{ pageIndex, text }] }`. Pages enable per-match `_evidence.pageIndex`.'
    ),
  fields: z.record(z.string(), RegexFieldSchema).describe('Named field → pattern mapping.'),
  flags: z
    .string()
    .regex(REGEX_FLAGS, 'flags must be a unique subset of "gimsuy"')
    .optional()
    .describe(
      'Default regex flags applied when a field omits its own `flags`. Subset of "gimsuy".'
    ),
  searchWindow: z
    .number()
    .int()
    .min(100)
    .optional()
    .describe('Only search the first N characters of input (perf). Omit for full search.'),
});

export const TransformRegexExtractOutputSchema = z
  .record(z.string(), z.unknown())
  .describe(
    'Field name → extracted value (or default), plus `_evidence: { [field]: { pageIndex, matchOffset, raw } }` and `_unmatched: string[]`.'
  );

// ============================================================================
// Action Step Schemas
// ============================================================================

/**
 * action.http - Make HTTP request
 * Config goes in step.with
 */
/**
 * A custom client certificate and key on `action.http` come only from
 * variables (`{{ env.NAME }}`), so no PEM is ever committed with a workflow and
 * each environment supplies its own. The key's variable must be a secret.
 */
export const HTTP_SECRET_VARIABLE_REFERENCE = /^\{\{\s*env\.([A-Z][A-Z0-9_]*)\s*\}\}$/;
const HTTP_SECRET_VARIABLE_MESSAGE =
  'Reference a variable, e.g. "{{ env.PARTNER_KEY }}"; never put PEM in the workflow';

export const ActionHttpConfigSchema = z
  .object({
    url: z
      .string()
      .min(1, 'URL is required')
      .describe('Request URL (supports template expressions)'),
    method: z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']).default('GET').optional(),
    headers: z.record(z.string(), z.string()).optional().describe('HTTP headers'),
    body: z.unknown().optional().describe('Request body (JSON or string)'),
    timeout: z.number().positive().default(30000).optional().describe('Timeout in milliseconds'),
    insecureSkipTlsVerify: z
      .boolean()
      .default(false)
      .optional()
      .describe(
        'If true, skip TLS certificate verification (use only for read-only public endpoints with bad/expired certs)'
      ),
    clientCertificate: ClientCertificateNameSchema.optional().describe(
      "Client certificate (mutual TLS) to present: the name of a certificate configured in this deployment's clientCertificates. Single-tenant only, and only to hosts listed in that certificate's workflowHosts. Each environment configures its own certificate under the same name."
    ),
    clientCertificatePem: z
      .string()
      .regex(HTTP_SECRET_VARIABLE_REFERENCE, HTTP_SECRET_VARIABLE_MESSAGE)
      .optional()
      .describe(
        'Custom client certificate (PEM chain) as a variable reference, e.g. "{{ env.PARTNER_CERT }}". Use with clientPrivateKey, instead of clientCertificate.'
      ),
    clientPrivateKey: z
      .string()
      .regex(HTTP_SECRET_VARIABLE_REFERENCE, HTTP_SECRET_VARIABLE_MESSAGE)
      .optional()
      .describe(
        'Private key (PEM) of clientCertificatePem, as a reference to a secret variable, e.g. "{{ env.PARTNER_KEY }}". Never put PEM in the workflow.'
      ),
  })
  .superRefine((config, ctx) => {
    if (config.clientCertificate && (config.clientCertificatePem || config.clientPrivateKey)) {
      ctx.addIssue({
        code: 'custom',
        path: ['clientCertificate'],
        message:
          'Use either clientCertificate or clientCertificatePem with clientPrivateKey, not both',
      });
    }
    if (Boolean(config.clientCertificatePem) !== Boolean(config.clientPrivateKey)) {
      ctx.addIssue({
        code: 'custom',
        path: [config.clientCertificatePem ? 'clientPrivateKey' : 'clientCertificatePem'],
        message: 'Set both clientCertificatePem and clientPrivateKey',
      });
    }
  });

export const ActionHttpOutputSchema = z.object({
  status: z.number().describe('HTTP status code'),
  statusText: z.string(),
  headers: z.record(z.string(), z.string()),
  body: z.unknown().describe('Response body (parsed JSON or string)'),
  responseCharset: z
    .string()
    .describe('Charset used to decode the response body (e.g. utf-8, windows-1250)'),
});

/**
 * The longest `timeout` an invoked child run may have: 30 days. A longer wait belongs to a human review (which
 * pauses durably, with no timeout). The platform also clamps a stored larger value to this, so a parent's
 * deadline (its child's start plus the timeout) always fits a date.
 */
export const MAX_INVOKE_TIMEOUT_MS = 30 * 24 * 60 * 60_000;

/**
 * action.invoke - Run another automation (a workflow or an agent) and return its output.
 * Config goes in step.with
 */
export const ActionInvokeConfigSchema = z
  .object({
    target: z
      .string()
      .min(1)
      .describe(
        'Automation to run: `workflows.<name or wf_ id>[@<version>]` or `agents.<slug>[@<version>]`. The `workflows.` / `agents.` prefix must be written literally; the rest may be a template (e.g. `workflows.{{ input.kind }}`). A workflow version is `latest` (default: its current version, so every save of the target goes live here), an exact tag (`1.2.3`), a range (`^1`, `1.2.x`, `~1.2.3`, `>=1 <3`; the highest released tag that matches, never a candidate) or a version id; it is a literal, not a template, and is checked when the workflow is saved. An agent without a version runs its latest version; the agent run records the version that ran.'
      ),
    tags: z
      .union([z.string().min(1), z.array(z.string().min(1)).max(100)])
      .optional()
      .describe(
        'Child runs only. One tag or a list. Supports templates resolving to a string or string array. Tags are not inherited.'
      ),
    execution: z
      .enum(['inline', 'child'])
      .optional()
      .describe(
        'Workflows: inline runs the target steps in this execution (default); child spawns a separate run with lineage. Agents always run as a child.'
      ),
    input: z
      .union([z.record(z.string(), z.unknown()), z.string()])
      .optional()
      .describe(
        "Input record keyed by the target's declared inputs (a workflow's inputs or an agent's input schema), or one template that resolves to that object (e.g. `{{ steps.review.output }}`)"
      ),
    wait: z
      .boolean()
      .optional()
      .describe(
        'Workflow child runs only. Wait for the child to complete and return its output (default: true). Set false for fire-and-forget. Agent runs are always awaited.'
      ),
    timeout: z
      .number()
      .int()
      .positive()
      .max(MAX_INVOKE_TIMEOUT_MS)
      .optional()
      .describe(
        'Child runs only. Max wait time in ms while the child is queued or running (default: 300000; at most 2592000000, 30 days). The deadline survives worker restarts; when it passes, the child is cancelled and the step fails. Once a child workflow pauses for human review, the parent pauses durably instead of using this timeout.'
      ),
    maxTurns: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        "Agents only. Lower the agent's model-turn limit for this call; it can never raise the agent's own limit."
      ),
    pollInterval: z
      .number()
      .optional()
      .describe(
        'Child runs only. Accepted for compatibility. Durable child waits no longer poll or occupy a worker slot.'
      ),
  })
  .superRefine((data, ctx) => {
    const target = parseInvokeTarget(data.target);
    if (!target) {
      const bare = typeof data.target === 'string' ? data.target.trim() : '';
      ctx.addIssue({
        code: 'custom',
        message:
          bare === 'agents.'
            ? 'Select an agent to run'
            : bare === 'workflows.' || bare === ''
              ? 'Select a workflow to run'
              : 'target must start with workflows. or agents. (e.g. workflows.invoice-extraction or agents.contract-reviewer@3)',
        path: ['target'],
      });
      return;
    }
    if (target.kind === 'agent') {
      if (data.execution === 'inline') {
        ctx.addIssue({
          code: 'custom',
          message: 'Agents always run as a child run; remove execution: inline',
          path: ['execution'],
        });
      }
      if (data.wait === false) {
        ctx.addIssue({
          code: 'custom',
          message: 'Agent runs are always awaited; remove wait: false',
          path: ['wait'],
        });
      }
      return;
    }
    if (target.version !== undefined) {
      const version = StoredWorkflowVersionRefSchema.safeParse(target.version);
      if (!version.success) {
        ctx.addIssue({
          code: 'custom',
          message: version.error.issues[0]?.message ?? 'Invalid workflow version',
          path: ['target'],
        });
      }
    }
    if (data.maxTurns !== undefined) {
      ctx.addIssue({
        code: 'custom',
        message: 'maxTurns is only supported for agent targets',
        path: ['maxTurns'],
      });
    }
    const mode = data.execution === 'child' ? 'child' : 'inline';
    if (mode === 'inline') {
      if (data.tags !== undefined)
        ctx.addIssue({
          code: 'custom',
          message: 'tags are only supported with execution: child',
          path: ['tags'],
        });
      if (data.wait === false) {
        ctx.addIssue({
          code: 'custom',
          message: 'wait: false is not supported with execution: inline',
          path: ['wait'],
        });
      }
      if (data.timeout !== undefined) {
        ctx.addIssue({
          code: 'custom',
          message: 'timeout is only supported with execution: child',
          path: ['timeout'],
        });
      }
      if (data.pollInterval !== undefined) {
        ctx.addIssue({
          code: 'custom',
          message: 'pollInterval is only supported with execution: child',
          path: ['pollInterval'],
        });
      }
    }
  });

export const ActionInvokeOutputSchema = z
  .record(z.string(), z.unknown())
  .describe(
    "Agents: the agent's output (its declared output schema, or `{ text }` when it declares none). Workflows: when wait is true, the invoked workflow's declared output fields are flattened to the top level alongside a `files` array; reference them as {{ steps.<invoke>.output.<field> }} (there is no `.data` or `.result` wrapper). When wait is false, execution metadata. CLI authors can run `eigenpal automations get <automation>` to inspect resolved fields (`outputSchema`); Studio builder agents can call `get_workflow_output_schema`."
  );

/**
 * action.website-reader - Fetch and parse website content to markdown
 * Config goes in step.with
 */
export const ActionWebsiteReaderConfigSchema = z.object({
  url: z
    .string()
    .min(1, 'URL is required')
    .describe('Website URL to fetch (supports template expressions)'),
  timeout: z.number().positive().default(30000).optional().describe('Timeout in milliseconds'),
  encoding: z
    .enum(['auto', 'utf-8', 'latin1', 'windows-1250', 'windows-1252', 'iso-8859-2'])
    .default('auto')
    .optional()
    .describe('Response encoding. Auto detects from Content-Type header and HTML meta tags.'),
});

export const ActionWebsiteReaderOutputSchema = z.object({
  markdown: z.string().describe('Page content converted to markdown'),
  title: z.string().nullable().describe('Page title'),
  excerpt: z.string().nullable().describe('Page excerpt/description'),
  byline: z.string().nullable().describe('Author information'),
  siteName: z.string().nullable().describe('Site name'),
  length: z.number().describe('Content length in characters'),
  url: z.string().describe('Final URL after redirects'),
});

/**
 * action.email - Send an email via an organization email server (`ems_…`).
 * Config goes in step.with. Recipient fields accept a single address/template,
 * a comma-separated list, or an array. At most 10 recipients combined across
 * to, cc, and bcc; template expressions count as one slot at authoring time.
 */
export const ACTION_EMAIL_MAX_ATTACHMENTS = 10;
export const ACTION_EMAIL_MAX_ATTACHMENT_BYTES = 12 * 1024 * 1024;
export const ACTION_EMAIL_BODY_MAX_BYTES = 50 * 1024;

const emailBodyMaxBytes = (value: string) =>
  new TextEncoder().encode(value).byteLength <= ACTION_EMAIL_BODY_MAX_BYTES;

const ActionEmailRecipientListSchema = z.array(z.string().min(1));

const ActionEmailToSchema = z.union([
  z.string().min(1, 'To is required'),
  ActionEmailRecipientListSchema.min(1, 'To requires at least one recipient'),
]);

const ActionEmailOptionalRecipientsSchema = z.union([
  z.string().min(1),
  ActionEmailRecipientListSchema,
]);

export const ActionEmailAttachmentSchema = z.union([
  z.string().min(1).describe('File id or template expression that resolves to a file id'),
  z.object({
    fileId: z.string().min(1).describe('File id or template expression that resolves to a file id'),
    filename: z.string().min(1).optional().describe('Optional download filename override'),
  }),
]);

export const ActionEmailConfigSchema = z
  .object({
    server: EmailServerIdSchema.describe('Outbound email server id (`ems_…`)'),
    to: ActionEmailToSchema.describe(
      'Primary recipient(s). String, comma-separated list, or nonempty string array. Combined with cc and bcc, at most 10 recipients.'
    ),
    cc: ActionEmailOptionalRecipientsSchema.optional().describe(
      'Carbon-copy recipient(s). String, comma-separated list, or string array. Combined with to and bcc, at most 10 recipients.'
    ),
    bcc: ActionEmailOptionalRecipientsSchema.optional().describe(
      'Blind carbon-copy recipient(s). String, comma-separated list, or string array. Combined with to and cc, at most 10 recipients.'
    ),
    replyTo: z
      .string()
      .min(1)
      .optional()
      .describe('Reply-To address (supports template expressions)'),
    subject: z.string().min(1, 'Subject is required').describe('Email subject'),
    text: z
      .string()
      .min(1, 'Body is required')
      .refine(emailBodyMaxBytes, {
        message: `Email body must be at most ${ACTION_EMAIL_BODY_MAX_BYTES} bytes`,
      })
      .describe('Plain-text email body (max 50KiB)'),
    attachments: z
      .array(ActionEmailAttachmentSchema)
      .max(ACTION_EMAIL_MAX_ATTACHMENTS, `At most ${ACTION_EMAIL_MAX_ATTACHMENTS} attachments`)
      .optional()
      .describe(
        'Optional same-run attachments as { fileId, filename? } or a bare fileId string (12MiB combined)'
      ),
  })
  .superRefine((config, ctx) => {
    if (actionEmailRecipientCountExceedsLimit(config)) {
      ctx.addIssue({
        code: 'custom',
        message: ACTION_EMAIL_RECIPIENT_LIMIT_MESSAGE,
        path: ['to'],
      });
    }
  });

export const ActionEmailOutputSchema = z.object({
  serverId: EmailServerIdSchema.describe('Email server that sent (or would have sent) the message'),
  messageId: z
    .string()
    .nullable()
    .describe('Provider message id. Null when delivery was skipped (evaluation runs).'),
  provider: z
    .enum(['resend', 'smtp'])
    .nullable()
    .describe('Email provider that sent the message. Null when delivery was skipped.'),
  to: z.array(z.string()).describe('Normalized To recipients'),
  cc: z.array(z.string()).describe('Normalized Cc recipients'),
  bcc: z.array(z.string()).describe('Normalized Bcc recipients'),
  attachmentCount: z.number().int().nonnegative().describe('Number of attachments sent'),
  totalBytes: z.number().int().nonnegative().describe('Total attachment size in bytes'),
});

// ============================================================================
// Control Step Schemas
// ============================================================================

/**
 * control.if - Conditional branching
 * Config is step-level (condition), not in step.with
 */
export const ControlIfConfigSchema = z.object({
  condition: z
    .string()
    .min(1, 'Condition is required')
    .describe('LiquidJS expression that evaluates to boolean'),
});

export const ControlIfOutputSchema = z.object({
  condition: z.boolean().describe('Evaluated condition result'),
  branch: z.enum(['then', 'else']).describe('Which branch was executed'),
  result: z.unknown().describe('Output from executed branch'),
});

/**
 * control.switch - Multi-way routing. Config is step-level (on, cases, default),
 * not in step.with.
 */
export const ControlSwitchConfigSchema = z.object({
  on: z
    .string()
    .min(1, 'Switch `on` expression is required')
    .describe('Template expression whose resolved value selects the case, e.g. "{{ doc.type }}".'),
  cases: z
    .array(
      z.object({
        when: z
          .union([z.string(), z.number(), z.boolean()])
          .describe('Value matched (string-compared) against the resolved `on` value.'),
      })
    )
    .min(1)
    .describe('Ordered cases; the first whose `when` matches runs. Each case has its own `steps`.'),
});

export const ControlSwitchOutputSchema = z.object({
  matched: z
    .union([z.string(), z.number(), z.boolean()])
    .nullable()
    .describe('The `when` value that matched, or null when the default (or no) branch ran.'),
  branch: z.enum(['case', 'default', 'none']).describe('Which branch executed.'),
  result: z.unknown().describe('Output from the executed branch (its last step).'),
});

/**
 * control.foreach - Loop over array
 * Config is step-level (items, as, indexAs), not in step.with
 */
export const ControlForeachConfigSchema = z.object({
  items: z
    .string()
    .min(1, 'Items expression is required')
    .describe('Expression resolving to array'),
  as: z.string().min(1, 'Variable name is required').describe('Variable name for current item'),
  indexAs: z.string().optional().describe('Variable name for current index'),
});

export const ControlForeachOutputSchema = z.object({
  items: z.array(z.unknown()).describe('Results from each iteration'),
  count: z.number().describe('Number of completed iterations'),
  totalIterations: z.number().describe('Total iterations'),
});

/**
 * control.parallel_map - Concurrent iteration with limited parallelism
 * Config is step-level (items, as, indexAs, concurrency), not in step.with
 */
export const ControlParallelMapConfigSchema = z.object({
  items: z
    .string()
    .min(1, 'Items expression is required')
    .describe('Expression resolving to array'),
  as: z.string().min(1, 'Variable name is required').describe('Variable name for current item'),
  indexAs: z.string().optional().describe('Variable name for current index'),
  concurrency: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(5)
    .optional()
    .describe('Maximum concurrent executions (1-50, default 5)'),
});

export const ControlParallelMapOutputSchema = z.object({
  items: z.array(z.unknown()).describe('Results from each iteration (maintains original order)'),
  count: z.number().describe('Number of completed iterations'),
  totalIterations: z.number().describe('Total iterations'),
});

/**
 * control.parallel - Parallel branch execution
 * Config is step-level (branches), not in step.with
 */
export const ControlParallelConfigSchema = z.object({
  // branches is handled separately as it contains nested steps
});

export const ControlParallelOutputSchema = z
  .record(z.string(), z.unknown())
  .describe('Results keyed by branch name');

/**
 * control.wait - Pause for duration
 * Config is step-level (duration), not in step.with
 */
export const ControlWaitConfigSchema = z.object({
  duration: z.number().positive().describe('Duration in milliseconds'),
});

export const ControlWaitOutputSchema = z.object({
  waited: z.number().describe('Actual milliseconds waited'),
});

export const ControlHumanReviewConfigSchema = HumanReviewStepConfigSchema;

export const ControlHumanReviewOutputSchema = z
  .unknown()
  .describe('The complete reviewed data in the same object or array shape as the input.');

/**
 * control.fail - Terminate the workflow with a typed status code + message.
 *
 * When `condition` is empty, the step always fails when reached. When set,
 * the condition (LiquidJS) is evaluated against the current scope; truthy
 * → fail with the given code+message, falsy → skip and continue. The
 * executor catches the typed `WorkflowFailedError`, persists `{code, message}`
 * as JSON before failure classification. The Runs API exposes the code in
 * `error.statusCode`, independently of the HTTP response status.
 */
export const ControlFailConfigSchema = z.object({
  condition: z
    .string()
    .optional()
    .describe(
      'Optional LiquidJS expression. When set, the step only fails if this evaluates truthy; when omitted, it always fails when reached (compose with control.if for legacy gating).'
    ),
  statusCode: z
    .number()
    .int()
    .min(400)
    .max(599)
    .default(422)
    .describe(
      'Business rejection code exposed as error.statusCode on the run. Does not change the API HTTP response status. Default 422 (Unprocessable Entity).'
    ),
  message: z
    .string()
    .min(1)
    .describe(
      'Human-readable failure message. Supports template expressions, e.g. "Document classified as {{ steps.classify.output.label }}".'
    ),
});

export const ControlFailOutputSchema = z
  .never()
  .describe('control.fail never produces output — it terminates the workflow when triggered.');

// ============================================================================
// Step Schema Registry
// ============================================================================

export type StepCategory = 'ai' | 'transform' | 'action' | 'control';

export interface StepSchemaDefinition {
  type: StepType;
  category: StepCategory;
  name: string;
  description: string;
  configSchema: z.ZodType;
  outputSchema: z.ZodType;
  /** Whether config goes in step.with (true) or step-level properties (false) */
  configInWith: boolean;
}

const AI_RETRY_CAPABILITY: StepRetryCapability = {
  replaySafety: 'safe',
  automaticCategories: [
    'timeout',
    'rate_limited',
    'temporarily_unavailable',
    'invalid_provider_output',
  ],
  hasProviderRequestRetries: true,
};

const DETERMINISTIC_RETRY_CAPABILITY: StepRetryCapability = {
  replaySafety: 'safe',
  automaticCategories: [],
};

const CONTROL_RETRY_CAPABILITY: StepRetryCapability = {
  replaySafety: 'never',
  automaticCategories: [],
};

// These processors publish durable file rows and object-storage keys during
// execution. Keep replay disabled until attempt-scoped artifact staging can
// atomically promote their outputs.
const FILE_OUTPUT_RETRY_CAPABILITY: StepRetryCapability = {
  replaySafety: 'never',
  automaticCategories: [],
};

// Sandboxed code may call external systems, so it is replayed only when the
// step itself asks for retries (`retry` on the step; workflow defaults do not
// apply). Each attempt receives the same idempotency key. Steps the compiler
// generates (map, branch conditions, outputs) ask for `automatic`, which the
// worker applies to sandbox failures and timeouts only, never to a throw.
const CUSTOM_RETRY_CAPABILITY: StepRetryCapability = {
  replaySafety: 'safe',
  automaticCategories: ['timeout', 'rate_limited', 'temporarily_unavailable', 'unknown'],
  stepPolicyOnly: true,
};

export const STEP_RETRY_CAPABILITIES: Record<StepType, StepRetryCapability> = {
  'ai.parse': AI_RETRY_CAPABILITY,
  'ai.parse-v2': AI_RETRY_CAPABILITY,
  'ai.extract': AI_RETRY_CAPABILITY,
  'ai.split': AI_RETRY_CAPABILITY,
  'ai.segment': AI_RETRY_CAPABILITY,
  'ai.classify': AI_RETRY_CAPABILITY,
  'ai.classify-pages': AI_RETRY_CAPABILITY,
  'ai.vision': AI_RETRY_CAPABILITY,
  'ai.search-files': AI_RETRY_CAPABILITY,
  'ai.figure-crops': AI_RETRY_CAPABILITY,
  'transform.set': DETERMINISTIC_RETRY_CAPABILITY,
  'transform.remove': DETERMINISTIC_RETRY_CAPABILITY,
  'transform.combine': DETERMINISTIC_RETRY_CAPABILITY,
  'transform.split': DETERMINISTIC_RETRY_CAPABILITY,
  'transform.merge': DETERMINISTIC_RETRY_CAPABILITY,
  'transform.template': FILE_OUTPUT_RETRY_CAPABILITY,
  'transform.pdf-embed': FILE_OUTPUT_RETRY_CAPABILITY,
  'transform.crop-regions': FILE_OUTPUT_RETRY_CAPABILITY,
  'transform.xlsx-to-json': FILE_OUTPUT_RETRY_CAPABILITY,
  'transform.json-to-xlsx': FILE_OUTPUT_RETRY_CAPABILITY,
  'transform.script': DETERMINISTIC_RETRY_CAPABILITY,
  'transform.custom': CUSTOM_RETRY_CAPABILITY,
  'transform.text-chunker': DETERMINISTIC_RETRY_CAPABILITY,
  'transform.regex-extract': DETERMINISTIC_RETRY_CAPABILITY,
  'transform.archive-list': DETERMINISTIC_RETRY_CAPABILITY,
  'transform.archive-extract': FILE_OUTPUT_RETRY_CAPABILITY,
  'transform.merge-documents': FILE_OUTPUT_RETRY_CAPABILITY,
  'action.http': {
    replaySafety: 'requires-idempotency',
    automaticCategories: ['timeout', 'rate_limited', 'temporarily_unavailable'],
  },
  'action.invoke': {
    replaySafety: 'requires-idempotency',
    automaticCategories: ['timeout', 'temporarily_unavailable'],
  },
  'action.website-reader': {
    replaySafety: 'safe',
    automaticCategories: ['timeout', 'rate_limited', 'temporarily_unavailable'],
  },
  // The email handler marks a failure transient only when the provider did not
  // accept the message (SMTP connect-phase errors, Resend with its idempotency
  // key on network errors, 429 and 5xx), so replaying cannot send twice.
  'action.email': {
    replaySafety: 'safe',
    automaticCategories: ['timeout', 'rate_limited', 'temporarily_unavailable'],
  },
  'control.if': CONTROL_RETRY_CAPABILITY,
  'control.switch': CONTROL_RETRY_CAPABILITY,
  'control.foreach': CONTROL_RETRY_CAPABILITY,
  'control.parallel': CONTROL_RETRY_CAPABILITY,
  'control.parallel_map': CONTROL_RETRY_CAPABILITY,
  'control.wait': CONTROL_RETRY_CAPABILITY,
  'control.human_review': CONTROL_RETRY_CAPABILITY,
  'control.fail': CONTROL_RETRY_CAPABILITY,
};

export const STEP_SCHEMAS: Record<StepType, StepSchemaDefinition> = {
  // AI Steps
  'ai.parse-v2': {
    type: 'ai.parse-v2',
    category: 'ai',
    name: 'Parse Document',
    description:
      'Automatically read native, scanned, and mixed documents with capability-aware OCR/vision fallback and explicit completeness.',
    configSchema: AiParseV2ConfigSchema,
    outputSchema: ParseV2ResultSchema,
    configInWith: true,
  },
  'ai.parse': {
    type: 'ai.parse',
    category: 'ai',
    name: 'Parse Document v1',
    description:
      'Parse Document v1, the retired parser, kept only so existing workflows run unchanged. Do not add it to workflows: use ai.parse-v2 (Parse Document), which picks native text, OCR or vision per page.',
    configSchema: AiParseConfigSchema,
    outputSchema: AiParseOutputSchema,
    configInWith: true,
  },
  'ai.extract': {
    type: 'ai.extract',
    category: 'ai',
    name: 'Structured Data',
    description:
      'Turn text into structured data with AI, shaped by a JSON schema: extract fields, summarize, group or answer questions',
    configSchema: AiExtractConfigSchema,
    outputSchema: AiExtractOutputSchema,
    configInWith: true,
  },
  'ai.split': {
    type: 'ai.split',
    category: 'ai',
    name: 'Split Document',
    description:
      'Split a parsed document into named sections using an LLM. Consumes ai.parse output; emits per-section page ranges and text ready for downstream ai.extract via control.parallel_map.',
    configSchema: AiSplitConfigSchema,
    outputSchema: AiSplitOutputSchema,
    configInWith: true,
  },
  'ai.segment': {
    type: 'ai.segment',
    category: 'ai',
    name: 'Separate Documents',
    description:
      'Separate a concatenated batch (one big scan) into typed document instances using an LLM. Consumes ai.parse output and a type taxonomy; discovers an unknown number of documents in any order and emits per-document page ranges + text + type, ready for type-specific ai.extract via control.parallel_map. The inverse of ai.split.',
    configSchema: AiSegmentConfigSchema,
    outputSchema: AiSegmentOutputSchema,
    configInWith: true,
  },
  'ai.classify': {
    type: 'ai.classify',
    category: 'ai',
    name: 'Classify',
    description:
      'Classify a document or text into one of a fixed label set using an LLM. Output exposes the picked label (constrained to the configured names), a coarse confidence, and a short justification. Pair with control.fail to reject documents that match an undesired label.',
    configSchema: AiClassifyConfigSchema,
    outputSchema: AiClassifyOutputSchema,
    configInWith: true,
  },
  'ai.classify-pages': {
    type: 'ai.classify-pages',
    category: 'ai',
    name: 'Label Pages',
    description:
      'Assign zero or more labels to each page independently (multi-label) using an LLM. Consumes ai.parse output; emits per-page labels and a byLabel map (label -> page indices) that supports NON-contiguous selections. Feed byLabel.<label> straight into ai.vision `pageIndices` to inspect scattered pages of a type (e.g. every signature or property-photo page).',
    configSchema: AiClassifyPagesConfigSchema,
    outputSchema: AiClassifyPagesOutputSchema,
    configInWith: true,
  },
  'ai.vision': {
    type: 'ai.vision',
    category: 'ai',
    name: 'Inspect Pages (Vision)',
    description:
      'Inspect rendered page images with a vision model and return structured JSON matching a schema. The visual counterpart to Structured Data: use it for conclusions that live in the pixels rather than the text (is the document signed? are the photos usable?). Renders PDF, image, or Office/Word inputs; route to specific pages with an ai.split page range to keep it cheap.',
    configSchema: AiVisionConfigSchema,
    outputSchema: AiVisionOutputSchema,
    configInWith: true,
  },
  'ai.search-files': {
    type: 'ai.search-files',
    category: 'ai',
    name: 'Search Files',
    description:
      'Investigate a ZIP archive with a question and return an answer plus file citations. Read-only: the step opens files in the archive and never writes back. ZIP is the only accepted format in this version. Optionally scope the search to a folder prefix and cap how many files and investigation turns may run.',
    configSchema: AiSearchFilesConfigSchema,
    outputSchema: AiSearchFilesOutputSchema,
    configInWith: true,
  },
  'ai.figure-crops': {
    type: 'ai.figure-crops',
    category: 'ai',
    name: 'Figure Crops',
    description:
      'Crop and caption figure elements from a parsed PDF. Renders the source document, crops each kind=figure bbox from ai.parse output, and describes the crop with a vision model. Output is captions plus normalized bboxes for evidence viewers.',
    configSchema: AiFigureCropsConfigSchema,
    outputSchema: AiFigureCropsOutputSchema,
    configInWith: true,
  },

  // Transform Steps
  'transform.set': {
    type: 'transform.set',
    category: 'transform',
    name: 'Set Value',
    description: 'Set key-value pairs in the output object',
    configSchema: TransformSetConfigSchema,
    outputSchema: TransformSetOutputSchema,
    configInWith: true,
  },
  'transform.remove': {
    type: 'transform.remove',
    category: 'transform',
    name: 'Remove Fields',
    description: 'Remove specified fields from an object',
    configSchema: TransformRemoveConfigSchema,
    outputSchema: TransformRemoveOutputSchema,
    configInWith: true,
  },
  'transform.combine': {
    type: 'transform.combine',
    category: 'transform',
    name: 'Combine Data',
    description: 'Merge multiple objects or concatenate arrays',
    configSchema: TransformCombineConfigSchema,
    outputSchema: TransformCombineOutputSchema,
    configInWith: true,
  },
  'transform.split': {
    type: 'transform.split',
    category: 'transform',
    name: 'Split Data',
    description: 'Split a string by delimiter or extract keys from an object',
    configSchema: TransformSplitConfigSchema,
    outputSchema: TransformSplitOutputSchema,
    configInWith: true,
  },
  'transform.merge': {
    type: 'transform.merge',
    category: 'transform',
    name: 'Merge Inputs',
    description: 'Merge multiple named inputs into a single output',
    configSchema: TransformMergeConfigSchema,
    outputSchema: TransformMergeOutputSchema,
    configInWith: true,
  },
  'transform.template': {
    type: 'transform.template',
    category: 'transform',
    name: 'Fill Template',
    description:
      "Fill a Word (.docx) or Excel (.xlsx) File template of the project with data from previous steps. Import the file and pass it in `template` (import offerLetter from './offer-letter.docx'). A run fills the template as its own build has it. In the file use {placeholder} and {table:array.prop}; {{placeholder}} in an XLSX file is rejected. Deprecated: a templates-table id (tmpl_...) still runs until 1.3.0.",
    configSchema: TransformTemplateConfigSchema,
    outputSchema: TransformTemplateOutputSchema,
    configInWith: true,
  },
  'transform.pdf-embed': {
    type: 'transform.pdf-embed',
    category: 'transform',
    name: 'Embed PDF Text',
    description: 'Embed OCR text layer into scanned PDFs/images to make them searchable',
    configSchema: TransformPdfEmbedConfigSchema,
    outputSchema: TransformPdfEmbedOutputSchema,
    configInWith: true,
  },
  'transform.crop-regions': {
    type: 'transform.crop-regions',
    category: 'transform',
    name: 'Crop Regions',
    description:
      'Render a PDF or image and crop normalized bounding boxes into JPEG run output artifacts. Pair with transform.script (bbox lists from ai.parse layout) and ai.extract or ai.vision for captions.',
    configSchema: TransformCropRegionsConfigSchema,
    outputSchema: TransformCropRegionsOutputSchema,
    configInWith: true,
  },
  'transform.xlsx-to-json': {
    type: 'transform.xlsx-to-json',
    category: 'transform',
    name: 'Spreadsheet to JSON',
    description:
      'Convert an XLS or XLSX spreadsheet to a JSON array of row objects. Supports headerless files, named or positional columns, displayed text, and a single rectangular range.',
    configSchema: TransformXlsxToJsonConfigSchema,
    outputSchema: TransformXlsxToJsonOutputSchema,
    configInWith: true,
  },
  'transform.json-to-xlsx': {
    type: 'transform.json-to-xlsx',
    category: 'transform',
    name: 'JSON to XLSX',
    description:
      'Convert JSON rows into an XLSX spreadsheet. Pair with transform.xlsx-to-json. Formula-looking strings stay text; nested cell values are rejected.',
    configSchema: TransformJsonToXlsxConfigSchema,
    outputSchema: TransformJsonToXlsxOutputSchema,
    configInWith: true,
  },
  'transform.script': {
    type: 'transform.script',
    category: 'transform',
    name: 'Script',
    description:
      "Execute a TypeScript function in a QuickJS sandbox. Input keys become function parameters in any order, and the required `: R` return-type annotation IS this step's output schema: `inputs: { items, taxRate }` accepts `function script(taxRate: …, items: …): R { … }`.",
    configSchema: TransformScriptConfigSchema,
    outputSchema: TransformScriptOutputSchema,
    configInWith: true,
  },
  'transform.custom': {
    type: 'transform.custom',
    category: 'transform',
    name: 'Step',
    description:
      'A step (`createStep`) from a TypeScript workflow, run in a sandbox. It may be async, import helpers and npm packages, and call the network. Written by the workflow compiler.',
    configSchema: TransformCustomConfigSchema,
    outputSchema: TransformCustomOutputSchema,
    configInWith: true,
  },
  'transform.text-chunker': {
    type: 'transform.text-chunker',
    category: 'transform',
    name: 'Text Chunker',
    description:
      'Split long text into chunks with regex-anchored boundaries, overlap, and header preservation. Accepts raw text or a parsed-document object; chunks carry source page indexes when pages are provided.',
    configSchema: TransformTextChunkerConfigSchema,
    outputSchema: TransformTextChunkerOutputSchema,
    configInWith: true,
  },
  'transform.regex-extract': {
    type: 'transform.regex-extract',
    category: 'transform',
    name: 'Regex Extract',
    description:
      'Pull named fields from text via regex patterns (deterministic counterpart to ai.extract). Accepts raw text or a parsed-document object; matches carry `_evidence.pageIndex` when pages are provided.',
    configSchema: TransformRegexExtractConfigSchema,
    outputSchema: TransformRegexExtractOutputSchema,
    configInWith: true,
  },
  'transform.archive-list': {
    type: 'transform.archive-list',
    category: 'transform',
    name: 'List Archive',
    description:
      'List files inside a ZIP archive. Returns sorted normalized paths with compressed and uncompressed sizes. Optionally filter by folder prefix or substring, then page with offset and limit. ZIP is the only accepted format in this version. Pair with foreach or parallel_map and transform.archive-extract to open individual files.',
    configSchema: TransformArchiveListConfigSchema,
    outputSchema: TransformArchiveListOutputSchema,
    configInWith: true,
  },
  'transform.archive-extract': {
    type: 'transform.archive-extract',
    category: 'transform',
    name: 'Extract Archive File',
    description:
      'Extract exactly one file from a ZIP archive and store it as a run output file. Downstream steps can pass {{ steps.extract.output }} into Parse, Vision, or another archive step. Nested ZIPs are stored as ZIP files, not unpacked. Each extraction is capped at 64 MiB. ZIP is the only accepted format in this version.',
    configSchema: TransformArchiveExtractConfigSchema,
    outputSchema: TransformArchiveExtractOutputSchema,
    configInWith: true,
  },

  'transform.merge-documents': {
    type: 'transform.merge-documents',
    category: 'transform',
    name: 'Merge Documents',
    description:
      'Concatenate several files into one PDF run output, in order. Accepts PDFs, images (multi-page TIFF included) and Word, PowerPoint, OpenDocument or RTF documents. Use it when one logical document arrives as several uploads: pass {{ steps.merge.output.file }} into Parse so page labels, page ranges and vision page indices stay continuous across every source. Output sources[] maps each input file to its merged page range.',
    configSchema: TransformMergeDocumentsConfigSchema,
    outputSchema: TransformMergeDocumentsOutputSchema,
    configInWith: true,
  },

  // Action Steps
  'action.http': {
    type: 'action.http',
    category: 'action',
    name: 'HTTP Request',
    description: 'Make an HTTP request to an external API',
    configSchema: ActionHttpConfigSchema,
    outputSchema: ActionHttpOutputSchema,
    configInWith: true,
  },
  'action.invoke': {
    type: 'action.invoke',
    category: 'action',
    name: 'Invoke',
    description: 'Run another workflow or an agent and return its output',
    configSchema: ActionInvokeConfigSchema,
    outputSchema: ActionInvokeOutputSchema,
    configInWith: true,
  },
  'action.website-reader': {
    type: 'action.website-reader',
    category: 'action',
    name: 'Website Reader',
    description: 'Fetch a webpage and convert content to markdown',
    configSchema: ActionWebsiteReaderConfigSchema,
    outputSchema: ActionWebsiteReaderOutputSchema,
    configInWith: true,
  },
  'action.email': {
    type: 'action.email',
    category: 'action',
    name: 'Send Email',
    description:
      'Send an email with optional attachments via a selected email server. At most 10 recipients combined across to, cc, and bcc.',
    configSchema: ActionEmailConfigSchema,
    outputSchema: ActionEmailOutputSchema,
    configInWith: true,
  },

  // Control Steps
  'control.if': {
    type: 'control.if',
    category: 'control',
    name: 'Condition',
    description: 'Branch execution based on a condition expression',
    configSchema: ControlIfConfigSchema,
    outputSchema: ControlIfOutputSchema,
    configInWith: false,
  },
  'control.switch': {
    type: 'control.switch',
    category: 'control',
    name: 'Switch',
    description:
      'Multi-way routing: resolve an expression and run the first case whose value matches (else default). Cleaner than a nested control.if chain for routing an item to one of N pipelines by a discriminator field like a document type.',
    configSchema: ControlSwitchConfigSchema,
    outputSchema: ControlSwitchOutputSchema,
    configInWith: false,
  },
  'control.foreach': {
    type: 'control.foreach',
    category: 'control',
    name: 'For Each',
    description: 'Loop over an array and execute steps for each item',
    configSchema: ControlForeachConfigSchema,
    outputSchema: ControlForeachOutputSchema,
    configInWith: false,
  },
  'control.parallel_map': {
    type: 'control.parallel_map',
    category: 'control',
    name: 'Parallel Map',
    description: 'Iterate over an array with concurrent execution up to a limit',
    configSchema: ControlParallelMapConfigSchema,
    outputSchema: ControlParallelMapOutputSchema,
    configInWith: false,
  },
  'control.parallel': {
    type: 'control.parallel',
    category: 'control',
    name: 'Parallel',
    description: 'Execute multiple branches concurrently',
    configSchema: ControlParallelConfigSchema,
    outputSchema: ControlParallelOutputSchema,
    configInWith: false,
  },
  'control.wait': {
    type: 'control.wait',
    category: 'control',
    name: 'Wait',
    description: 'Pause workflow execution for a specified duration',
    configSchema: ControlWaitConfigSchema,
    outputSchema: ControlWaitOutputSchema,
    // YAML: `duration` (a number) on the step. The SDK's step('control.wait',
    // { with: { duration } }) writes it under `with`, where it may be a
    // template; the worker reads both (flow-wait.ts).
    configInWith: false,
  },
  'control.human_review': {
    type: 'control.human_review',
    category: 'control',
    name: 'Human Review',
    description:
      'Pause the run for selective field confirmation or correction, then continue with the reviewed data.',
    configSchema: ControlHumanReviewConfigSchema,
    outputSchema: ControlHumanReviewOutputSchema,
    configInWith: true,
  },
  'control.fail': {
    type: 'control.fail',
    category: 'control',
    name: 'Fail',
    description:
      'Terminate the workflow with a typed status code + message. With an optional condition, only fails when the condition is truthy; otherwise always fails when reached. Pair with ai.classify or any prior step to fail fast on bad inputs.',
    configSchema: ControlFailConfigSchema,
    outputSchema: ControlFailOutputSchema,
    // Step-level config like every other control.* step — fields sit at the
    // step root, not inside `step.with`.
    configInWith: false,
  },
};

// ============================================================================
// Utility Functions
// ============================================================================

/**
 * Get the complete schema definition for a step type
 */
export function getStepSchema(stepType: StepType): StepSchemaDefinition | undefined {
  return STEP_SCHEMAS[stepType];
}

/**
 * Get just the config schema for a step type (for validation)
 */
export function getStepConfigSchema(stepType: StepType): z.ZodType | undefined {
  return STEP_SCHEMAS[stepType]?.configSchema;
}

/**
 * Get just the output schema for a step type
 */
export function getStepOutputSchema(stepType: StepType): z.ZodType | undefined {
  return STEP_SCHEMAS[stepType]?.outputSchema;
}

/**
 * List all available step types
 */
export function listStepTypes(): StepType[] {
  return [...STEP_TYPES];
}

/**
 * List step types by category
 */
/**
 * Get all step schemas as JSON Schema (for LLM consumption)
 */
export function getAllStepJsonSchemas(): Array<{
  type: StepType;
  category: StepCategory;
  name: string;
  description: string;
  configSchema: JsonSchema7Type;
  outputSchema: JsonSchema7Type;
  configInWith: boolean;
}> {
  return Object.values(STEP_SCHEMAS).map((def) => ({
    type: def.type,
    category: def.category,
    name: def.name,
    description: def.description,
    configSchema: toJsonSchema(def.configSchema),
    outputSchema: toJsonSchema(def.outputSchema),
    configInWith: def.configInWith,
  }));
}

/**
 * Validate a step config against its schema
 * Returns { success: true, data } or { success: false, error }
 */
function isZodOptional(schema: unknown): boolean {
  return schema instanceof z.ZodOptional;
}

/**
 * Get the top-level required keys for a step type's output schema.
 * Returns null if the output schema is unknown (e.g. transform.script) or not an object.
 * Used to decide if an override has "all" outputs: if override has all required keys and
 * passes validation, the step can be skipped.
 */
export function getRequiredOutputKeys(stepType: StepType): string[] | null {
  const schema = getStepOutputSchema(stepType);
  if (!schema) return null;

  // Unwrap ZodOptional/ZodNullable to get to the inner type
  let current: z.ZodType = schema;
  while (true) {
    const def = (current as { _def?: { typeName?: string; innerType?: z.ZodType } })._def;
    if (def?.typeName === 'ZodOptional' || def?.typeName === 'ZodNullable') {
      current = def.innerType ?? current;
    } else {
      break;
    }
  }

  // Record schemas (e.g. z.record(z.string(), z.unknown())) accept any object;
  // there are no fixed required keys, so we return [] to signal this. The caller decides how to handle:
  // - resolveStepOverride treats [] as partial override (can't know runtime keys without expectedOutputKeys)
  if (current instanceof z.ZodRecord) return [];

  if (!(current instanceof z.ZodObject)) return null;
  const shape = (current as z.ZodObject<z.ZodRawShape>).shape;
  const required: string[] = [];
  for (const key of Object.keys(shape)) {
    if (!isZodOptional(shape[key])) required.push(key);
  }
  return required;
}

/**
 * True if the step type's output schema is z.unknown() (e.g. transform.script).
 * For such steps we cannot validate "all outputs" so overrides are always partial (run step + merge).
 */
export function isOutputSchemaUnknown(stepType: StepType): boolean {
  const schema = getStepOutputSchema(stepType);
  if (!schema) return true;
  const def = (schema as { _def?: { typeName?: string } })._def;
  return def?.typeName === 'ZodUnknown';
}

// ============================================================================
// Type exports
// ============================================================================

export type AiSearchFilesOutput = z.infer<typeof AiSearchFilesOutputSchema>;
export type AiSearchFilesCitation = z.infer<typeof AiSearchFilesCitationSchema>;
export type CropRegionSpec = z.infer<typeof CropRegionSpecSchema>;
export type TransformCropRegionsOutput = z.infer<typeof TransformCropRegionsOutputSchema>;
export type CropRegionsProcessorConfig = z.infer<typeof CropRegionsProcessorConfigSchema>;
export type TransformArchiveListConfig = z.infer<typeof TransformArchiveListConfigSchema>;
export type TransformArchiveListOutput = z.infer<typeof TransformArchiveListOutputSchema>;
export type TransformArchiveExtractConfig = z.infer<typeof TransformArchiveExtractConfigSchema>;
export type TransformArchiveExtractOutput = z.infer<typeof TransformArchiveExtractOutputSchema>;
export type TransformMergeDocumentsConfig = z.infer<typeof TransformMergeDocumentsConfigSchema>;
export type TransformMergeDocumentsOutput = z.infer<typeof TransformMergeDocumentsOutputSchema>;
export type TransformMergeDocumentsSource = z.infer<typeof TransformMergeDocumentsSourceSchema>;
export type TransformTextChunkerConfig = z.infer<typeof TransformTextChunkerConfigSchema>;
export type TransformTextChunkerOutput = z.infer<typeof TransformTextChunkerOutputSchema>;
export type TransformRegexExtractOutput = z.infer<typeof TransformRegexExtractOutputSchema>;
