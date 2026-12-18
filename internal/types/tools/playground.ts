import { z } from 'zod';
import { ReasoningEffortSchema } from '../client/ai-client';
import { ID_PREFIXES } from '../core/common';

/**
 * Playground (Tools, `/tools/playground`): drop in a file, pick a parsing
 * model, optionally an extraction model and a schema, and look at what the
 * 1.2.0 parse and extract engines make of it. The shared contract of the API
 * routes (`/api/tools/playground/*`), the page and the worker.
 *
 * Privacy rules every consumer keeps:
 * - Filenames, schema contents and extracted values are never logged or
 *   audited. Audit metadata holds formats, sizes, model ids and counts.
 * - A run is private to the person who started it.
 */

export const PLAYGROUND_RUN_STATUSES = ['queued', 'running', 'succeeded', 'failed'] as const;
export type PlaygroundRunStatus = (typeof PLAYGROUND_RUN_STATUSES)[number];

/** Where a running run is: parsing the file, then (optionally) extracting from it. */
export const PLAYGROUND_STAGES = ['parsing', 'extracting'] as const;
export type PlaygroundStage = (typeof PLAYGROUND_STAGES)[number];

/**
 * Why a run failed:
 * - `input`: the file or the settings cannot be run as they are. Never retried.
 * - `transient`: provider 429, 5xx, overload, network. Retried with backoff.
 * - `timeout`: over the wall clock per run. Retried once.
 * - `credits`: the organization has no credits left.
 * - `module_off`: the module was switched off for the organization.
 */
export const PLAYGROUND_ERROR_KINDS = [
  'input',
  'transient',
  'timeout',
  'credits',
  'module_off',
] as const;
export type PlaygroundErrorKind = (typeof PLAYGROUND_ERROR_KINDS)[number];

/** Why a run was deleted (`playground_runs.delete_reason`). */
export const PLAYGROUND_RUN_DELETE_REASONS = ['owner', 'expired', 'user_removed'] as const;
export type PlaygroundRunDeleteReason = (typeof PLAYGROUND_RUN_DELETE_REASONS)[number];

/** Defaults and bounds of the `EIGENPAL_PLAYGROUND_*` settings and of one run. */
export const PLAYGROUND_LIMITS = {
  /** Days from the run's creation until it and its files are deleted. */
  defaultRetentionDays: 7,
  minRetentionDays: 1,
  maxRetentionDays: 90,
  /** Runs one worker runs at once. 0 disables the pool on that worker. */
  defaultWorkerConcurrency: 2,
  maxWorkerConcurrency: 16,
  /** Largest upload. */
  maxFileBytes: 25 * 1024 * 1024,
  /** Runs shown in the history list. */
  historyLimit: 50,
  /** Claims of one run (lost leases and transient retries) before it fails. */
  maxAttempts: 3,
} as const;

export const PLAYGROUND_RUN_ID_PREFIX = ID_PREFIXES.PLAYGROUND_RUN;
export const PlaygroundRunIdSchema = z
  .string()
  .regex(/^plr_[A-Za-z0-9_-]+$/, 'Expected plr_… id')
  .max(128);

/** Extraction settings of a run. The model is an id from the organization's model list. */
export const PlaygroundExtractSettingsSchema = z.object({
  model: z.string().min(1).max(200),
  /** JSON Schema of an object, as `ai.extract` takes it. */
  schema: z
    .object({
      type: z.literal('object'),
      properties: z.record(z.string(), z.unknown()),
      required: z.array(z.string()).optional(),
    })
    .refine((schema) => Object.keys(schema.properties).length > 0, {
      message: 'The schema needs at least one field',
    }),
  reasoningEffort: ReasoningEffortSchema.optional(),
  /** Source locations for each value (grounding). Default on. */
  grounded: z.boolean().optional(),
});
export type PlaygroundExtractSettings = z.infer<typeof PlaygroundExtractSettingsSchema>;

/** What a run was asked to do (`playground_runs.config`). */
export const PlaygroundRunConfigSchema = z.object({
  parse: z.object({
    /** An id from the organization's parsing models (`/api/models?feature=ocr`). */
    model: z.string().min(1).max(200),
  }),
  extract: PlaygroundExtractSettingsSchema.optional(),
});
export type PlaygroundRunConfig = z.infer<typeof PlaygroundRunConfigSchema>;

/** `playground_runs.stats`: counts only, never values. */
export const PlaygroundRunStatsSchema = z.object({
  pages: z.number().int().min(0),
  parseModel: z.string().nullable(),
  parserType: z.string().nullable(),
  /** Pages the parser could not resolve; the run still succeeds. */
  unresolvedPages: z.number().int().min(0),
  extractModel: z.string().nullable(),
  fields: z.number().int().min(0).nullable(),
  parseMs: z.number().int().min(0),
  extractMs: z.number().int().min(0).nullable(),
});
export type PlaygroundRunStats = z.infer<typeof PlaygroundRunStatsSchema>;

/** One run as the history list and the status poll show it. Never values. */
export const PlaygroundRunSummarySchema = z.object({
  id: z.string(),
  filename: z.string(),
  contentType: z.string(),
  sizeBytes: z.number().int().min(0),
  status: z.enum(PLAYGROUND_RUN_STATUSES),
  stage: z.enum(PLAYGROUND_STAGES).nullable(),
  config: PlaygroundRunConfigSchema,
  stats: PlaygroundRunStatsSchema.nullable(),
  /** Plain-language reason when `failed`. */
  error: z.string().nullable(),
  errorKind: z.enum(PLAYGROUND_ERROR_KINDS).nullable(),
  expiresAt: z.string(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
});
export type PlaygroundRunSummary = z.infer<typeof PlaygroundRunSummarySchema>;

export const PlaygroundRunListResponseSchema = z.object({
  data: z.array(PlaygroundRunSummarySchema),
});
export type PlaygroundRunListResponse = z.infer<typeof PlaygroundRunListResponseSchema>;

/**
 * `parsed.json` of a run (`playgroundParsedS3Path`): what `ai.parse-v2` makes
 * of the file. `document` is the `openparser@1` ParsedDocument the shared
 * result views draw (validated with `ParsedDocumentSchema` where it is read).
 */
export const PlaygroundParsedFileSchema = z.object({
  version: z.literal(1),
  text: z.string(),
  parserType: z.string().nullable(),
  model: z.string().nullable(),
  pageCount: z.number().int().min(0),
  completeness: z.object({
    status: z.enum(['complete', 'partial']),
    unresolvedPageIndexes: z.array(z.number().int().min(0)),
  }),
  usage: z.record(z.string(), z.unknown()),
  document: z.unknown(),
});
export type PlaygroundParsedFile = z.infer<typeof PlaygroundParsedFileSchema>;

/**
 * `extraction.json` of a run (`playgroundExtractionS3Path`): what `ai.extract`
 * makes of the parsed document, shaped as the extractor's answer is
 * (`data`, per-field evidence `fields`, and the `lineage` graph when the
 * engine made one). The schema asked for rides along so the view needs
 * nothing else.
 */
export const PlaygroundExtractionFileSchema = z.object({
  version: z.literal(1),
  model: z.string().nullable(),
  schema: z.record(z.string(), z.unknown()),
  data: z.unknown(),
  fields: z.record(z.string(), z.unknown()),
  lineage: z.unknown().optional(),
  /**
   * The extractor's grounding by dotted field path (`FieldGrounding`, with the
   * reserved `_degraded` and `_reason` markers removed). Absent when grounding
   * was off. The result view rebuilds each value's source citations from it.
   */
  grounding: z.record(z.string(), z.unknown()).optional(),
  /** Grounding could not run its full pass; values are still the model's. */
  groundingDegraded: z.boolean(),
  groundingReason: z.string().optional(),
});
export type PlaygroundExtractionFile = z.infer<typeof PlaygroundExtractionFileSchema>;

/** A finished run's results as `GET /api/tools/playground/runs/:id/result` answers. */
export const PlaygroundRunResultSchema = z.object({
  run: PlaygroundRunSummarySchema,
  parsed: PlaygroundParsedFileSchema,
  extraction: PlaygroundExtractionFileSchema.nullable(),
});
export type PlaygroundRunResult = z.infer<typeof PlaygroundRunResultSchema>;

export const PLAYGROUND_DEFAULT_RUN_ERROR = 'The run failed. Try it again.';
