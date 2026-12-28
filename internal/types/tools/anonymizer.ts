import { z } from 'zod';
import { ID_PREFIXES } from '../core/common';
import { moduleDisabledError } from '../modules';

/**
 * Batch document anonymizer (Tools, `/tools/anonymize`): the shared contract of
 * the API routes (`/api/v1/tools/anonymize/*`), the page, the CLI and the
 * worker. Spec: `tmp/specs/tools-batch-anonymizer.md`, sections 6 and 8.
 *
 * Privacy rules every consumer keeps:
 * - Filenames, batch names, original values, replacements and box text are
 *   never logged or audited. Audit metadata holds counts, formats, sizes, PII
 *   types and model ids only.
 * - The analysis (original-to-fake mapping) only reaches the batch owner's
 *   review (`AnonymizerReviewResponse`). Status and list responses carry
 *   counts, never values.
 *
 * The wire tuples below (`ANONYMIZER_FORMATS`, `ANONYMIZER_PII_TYPES`) mirror
 * the engine's `ANONYMIZE_FORMATS` and `PII_TYPES` in `@eigenpal/anonymize`;
 * keep them equal (the engine tests compare them).
 */

// ---------------------------------------------------------------------------
// Enumerations
// ---------------------------------------------------------------------------

/** Document formats the anonymizer reads and writes (`anonymizer_documents.format`). */
export const ANONYMIZER_FORMATS = ['pdf', 'docx', 'pptx', 'xlsx', 'text'] as const;
export type AnonymizerFormat = (typeof ANONYMIZER_FORMATS)[number];

/** The file extensions the anonymizer knows, with the format each is read as. */
export const ANONYMIZER_FORMAT_BY_EXTENSION: ReadonlyMap<string, AnonymizerFormat> = new Map<
  string,
  AnonymizerFormat
>([
  ['pdf', 'pdf'],
  ['docx', 'docx'],
  ['pptx', 'pptx'],
  ['xlsx', 'xlsx'],
  ...'txt text csv tsv md markdown json jsonl ndjson html htm xml yaml yml log eml'
    .split(' ')
    .map((extension): [string, AnonymizerFormat] => [extension, 'text']),
]);

/** Kinds of personal data an edit replaces. */
export const ANONYMIZER_PII_TYPES = [
  'person_name',
  'birth_number',
  'date_of_birth',
  'id_number',
  'address',
  'iban',
  'account_number',
  'card_number',
  'phone',
  'email',
  'organization',
  'signature',
  'url',
  'other',
] as const;
export type AnonymizerPiiType = (typeof ANONYMIZER_PII_TYPES)[number];

/**
 * Lifecycle of one document (it is also its own job):
 * `queued` → `anonymizing` → `ready` → `reviewed`, or `failed`.
 * Any review change after `reviewed` sets it back to `ready`; Run again sets
 * `queued`. Uploading is a client-only state: a row exists only once its
 * upload is stored.
 */
export const ANONYMIZER_DOCUMENT_STATUSES = [
  'queued',
  'anonymizing',
  'ready',
  'reviewed',
  'failed',
] as const;
export type AnonymizerDocumentStatus = (typeof ANONYMIZER_DOCUMENT_STATUSES)[number];

/** Statuses with work left for the worker (what `--wait` waits out). */
export const ANONYMIZER_PENDING_STATUSES = [
  'queued',
  'anonymizing',
] as const satisfies readonly AnonymizerDocumentStatus[];

/**
 * Why a document failed:
 * - `input`: the file cannot be anonymized as is (not a PDF, password
 *   protected, too much text). Never retried automatically.
 * - `transient`: provider 429, 5xx, overload, network. Retried with backoff.
 * - `timeout`: over the per-document wall clock. Retried once.
 * - `credits`: the organization has no credits left.
 * - `module_off`: the module was switched off for the organization.
 */
export const ANONYMIZER_ERROR_KINDS = [
  'input',
  'transient',
  'timeout',
  'credits',
  'module_off',
] as const;
export type AnonymizerErrorKind = (typeof ANONYMIZER_ERROR_KINDS)[number];

/** Why a batch was deleted (`anonymizer_batches.delete_reason`). */
export const ANONYMIZER_BATCH_DELETE_REASONS = [
  'owner',
  'admin',
  'expired',
  'user_removed',
] as const;
export type AnonymizerBatchDeleteReason = (typeof ANONYMIZER_BATCH_DELETE_REASONS)[number];

/** Tools that write `tool_model_calls` rows (closed list, checked in the table). */
export const TOOL_MODEL_CALL_TOOLS = ['anonymizer'] as const;
export type ToolModelCallTool = (typeof TOOL_MODEL_CALL_TOOLS)[number];

export const TOOL_MODEL_CALL_STATUSES = ['ok', 'failed'] as const;
export type ToolModelCallStatus = (typeof TOOL_MODEL_CALL_STATUSES)[number];

// ---------------------------------------------------------------------------
// Module-off answer and limits
// ---------------------------------------------------------------------------

/**
 * `error.code` and message of the 404 every anonymizer route answers while the
 * module is off for the deployment: the registry's standard answer
 * (`moduleDisabledError`), so clients and the proxy never disagree.
 */
export const ANONYMIZER_DISABLED_CODE = moduleDisabledError('anonymizer', 'deployment').code;
export const ANONYMIZER_DISABLED_MESSAGE = moduleDisabledError('anonymizer', 'deployment').message;

/** Defaults and bounds of the `EIGENPAL_ANONYMIZER_*` settings. */
export const ANONYMIZER_LIMITS = {
  /** Days from batch creation until everything is deleted. */
  defaultRetentionDays: 7,
  minRetentionDays: 1,
  maxRetentionDays: 90,
  /** Documents one worker anonymizes at once. 0 disables the pool on that worker. */
  defaultWorkerConcurrency: 2,
  maxWorkerConcurrency: 16,
  /** Hard cap of documents per batch. */
  defaultMaxDocumentsPerBatch: 200,
  maxMaxDocumentsPerBatch: 10_000,
  /** Largest upload, per document. */
  maxDocumentBytes: 25 * 1024 * 1024,
  /** Claims of one document (lost leases and transient retries) before it fails. */
  maxAttempts: 3,
  /** Concurrent browser uploads. */
  browserUploadConcurrency: 4,
} as const;

// ---------------------------------------------------------------------------
// Ids and small fields
// ---------------------------------------------------------------------------

export const ANONYMIZER_BATCH_ID_PREFIX = ID_PREFIXES.ANONYMIZER_BATCH;
export const ANONYMIZER_DOCUMENT_ID_PREFIX = ID_PREFIXES.ANONYMIZER_DOCUMENT;

export const AnonymizerBatchIdSchema = z
  .string()
  .regex(/^anb_[A-Za-z0-9_-]+$/, 'Expected anb_… id')
  .max(128);
export const AnonymizerDocumentIdSchema = z
  .string()
  .regex(/^and_[A-Za-z0-9_-]+$/, 'Expected and_… id')
  .max(128);

export const AnonymizerBatchNameSchema = z.string().trim().min(1).max(200);

export const AnonymizerFilenameSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine((value) => !/[\\/\p{Cc}]/u.test(value), {
    message: 'filename cannot contain slashes or control characters',
  });

/**
 * Folder of a document inside a dropped folder (`contracts/2026`), kept so the
 * zip has the same structure. Forward slashes only, no leading or trailing
 * slash, no `.` or `..` segments.
 */
export const AnonymizerRelativePathSchema = z
  .string()
  .trim()
  .max(1024)
  .refine(
    (value) =>
      value === '' ||
      (value.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..') &&
        !/[\\\p{Cc}]/u.test(value)),
    { message: 'relativePath must be a folder path like "contracts/2026"' }
  );

// ---------------------------------------------------------------------------
// Analysis pieces (stored in `analysis.json`, served only to the owner)
// ---------------------------------------------------------------------------

const fraction = z.number().min(0).max(1);

/** A place on a rendered PDF page, as page fractions (top-left origin). */
export const AnonymizerPdfRegionSchema = z.object({
  page: z.number().int().min(1),
  x: fraction,
  y: fraction,
  width: fraction,
  height: fraction,
});
export type AnonymizerPdfRegion = z.infer<typeof AnonymizerPdfRegionSchema>;

/** The part of a region that is on the page (text can cross the page edge). */
export function clampAnonymizerPdfRegion(region: AnonymizerPdfRegion): AnonymizerPdfRegion {
  const clamp = (n: number) => Math.min(1, Math.max(0, n));
  const x = clamp(region.x);
  const y = clamp(region.y);
  return {
    page: region.page,
    x,
    y,
    width: clamp(region.x + region.width) - x,
    height: clamp(region.y + region.height) - y,
  };
}

/**
 * A box the reviewer drew (same limits as `/api/anonymize/render`). `text` is
 * fake text the reviewer typed; it is never logged.
 */
export const AnonymizerPdfBoxSchema = AnonymizerPdfRegionSchema.extend({
  id: z.string().min(1).max(40),
  text: z.string().max(200),
});
export type AnonymizerPdfBox = z.infer<typeof AnonymizerPdfBoxSchema>;

export const AnonymizerSegmentSchema = z.object({
  id: z.string(),
  location: z.string(),
  text: z.string(),
});
export type AnonymizerSegment = z.infer<typeof AnonymizerSegmentSchema>;

export const AnonymizerEditSchema = z.object({
  id: z.string().max(40),
  groupId: z.string().max(40),
  segmentId: z.string().max(300),
  start: z.number().int().min(0),
  end: z.number().int().min(1),
  original: z.string().max(300),
  replacement: z.string().max(300),
  type: z.enum(ANONYMIZER_PII_TYPES),
  reason: z.string().max(200),
});
export type AnonymizerEdit = z.infer<typeof AnonymizerEditSchema>;

export const ANONYMIZER_MAX_EDITS = 20_000;
export const ANONYMIZER_MAX_BOXES = 1_000;

/**
 * `analysis.json` of one document revision
 * (`anonymizerAnalysisS3Path`). Written by the worker, read by the review,
 * preview and download routes. Holds the original values: owner only.
 */
export const AnonymizerAnalysisFileSchema = z.object({
  version: z.literal(1),
  format: z.enum(ANONYMIZER_FORMATS),
  scanned: z.boolean(),
  warnings: z.array(z.string()),
  segments: z.array(AnonymizerSegmentSchema),
  edits: z.array(AnonymizerEditSchema).max(ANONYMIZER_MAX_EDITS),
  /** PDF only: where each edit sits, keyed by edit id. */
  regions: z.record(z.string(), AnonymizerPdfRegionSchema).optional(),
  /** PDF only: word positions, so a click can cover one word with a box. */
  words: z.array(AnonymizerPdfRegionSchema).optional(),
  /** Model id that proposed the edits; absent for scans. */
  model: z.string().optional(),
});
export type AnonymizerAnalysisFile = z.infer<typeof AnonymizerAnalysisFileSchema>;

const StoredPdfRegionSchema = AnonymizerPdfRegionSchema.extend({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
}).transform(clampAnonymizerPdfRegion);

/**
 * Reads a stored `analysis.json`. Files written before regions were clamped can
 * hold a word that crosses the page edge; it is cut to the page, not refused.
 */
export const StoredAnonymizerAnalysisSchema = AnonymizerAnalysisFileSchema.extend({
  regions: z.record(z.string(), StoredPdfRegionSchema).optional(),
  words: z.array(StoredPdfRegionSchema).optional(),
});

// ---------------------------------------------------------------------------
// Document state (database jsonb columns)
// ---------------------------------------------------------------------------

/** `anonymizer_documents.progress`: the live "N values found" count. */
export const AnonymizerProgressSchema = z.object({
  valuesFound: z.number().int().min(0),
  window: z.number().int().min(0),
  windows: z.number().int().min(0),
});
export type AnonymizerProgress = z.infer<typeof AnonymizerProgressSchema>;

/** `anonymizer_documents.stats`: counts only, never values. */
export const AnonymizerStatsSchema = z.object({
  editCount: z.number().int().min(0),
  editsByType: z.partialRecord(z.enum(ANONYMIZER_PII_TYPES), z.number().int().min(0)),
  /** Number of warnings (the texts are in `analysis.json`). */
  warnings: z.number().int().min(0),
  model: z.string().nullable(),
  windows: z.number().int().min(0),
});
export type AnonymizerStats = z.infer<typeof AnonymizerStatsSchema>;

/** `anonymizer_documents.review`: what the reviewer changed. */
export const AnonymizerReviewStateSchema = z.object({
  revertedEditIds: z.array(z.string().max(40)).max(ANONYMIZER_MAX_EDITS),
  boxes: z.array(AnonymizerPdfBoxSchema).max(ANONYMIZER_MAX_BOXES),
});
export type AnonymizerReviewState = z.infer<typeof AnonymizerReviewStateSchema>;

export const EMPTY_ANONYMIZER_REVIEW: AnonymizerReviewState = { revertedEditIds: [], boxes: [] };

/**
 * Quality report (Q11): proposed = edits the model made, reverted = edits the
 * reviewer undid (wrongly replaced), kept = proposed minus reverted, boxes =
 * boxes the reviewer drew (missed values). The engine's `qualityReport` and
 * the repo's batch totals compute the same numbers.
 */
export const AnonymizerQualitySchema = z.object({
  proposed: z.number().int().min(0),
  kept: z.number().int().min(0),
  reverted: z.number().int().min(0),
  boxes: z.number().int().min(0),
});
export type AnonymizerQuality = z.infer<typeof AnonymizerQualitySchema>;

/** Counts of a batch's documents by status; absent statuses are 0. */
export const AnonymizerStatusCountsSchema = z.object(
  Object.fromEntries(ANONYMIZER_DOCUMENT_STATUSES.map((status) => [status, z.number().int()])) as {
    [S in AnonymizerDocumentStatus]: z.ZodNumber;
  }
);
export type AnonymizerStatusCounts = z.infer<typeof AnonymizerStatusCountsSchema>;

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

/** One document as status and list responses show it. Never values. */
export const AnonymizerDocumentSchema = z
  .object({
    id: z.string(),
    batchId: z.string(),
    /** 1-based order in the batch; names the download (`<batch>-<nn>.<ext>`). */
    position: z.number().int().min(1),
    filename: z.string(),
    relativePath: z.string().nullable(),
    format: z.enum(ANONYMIZER_FORMATS),
    contentType: z.string(),
    sizeBytes: z.number().int().min(0),
    status: z.enum(ANONYMIZER_DOCUMENT_STATUSES),
    revision: z.number().int().min(1),
    progress: AnonymizerProgressSchema.nullable(),
    /** No text layer: nothing was proposed; the reviewer covers values with boxes. */
    scanned: z.boolean().nullable(),
    stats: AnonymizerStatsSchema.nullable(),
    /** Null until the document is ready. */
    quality: AnonymizerQualitySchema.nullable(),
    /** Plain-language reason when `failed`. */
    error: z.string().nullable(),
    errorKind: z.enum(ANONYMIZER_ERROR_KINDS).nullable(),
    reviewedAt: z.string().nullable(),
    createdAt: z.string(),
    finishedAt: z.string().nullable(),
  })
  .meta({ id: 'AnonymizerDocument' });
export type AnonymizerDocument = z.infer<typeof AnonymizerDocumentSchema>;

/**
 * A batch without its documents (list items, create and update responses).
 * In an `owner=all` list, `name` is null on batches the caller does not own:
 * admins see owner, counts, sizes, status and expiry, never content.
 */
export const AnonymizerBatchSummarySchema = z
  .object({
    id: z.string(),
    name: z.string().nullable(),
    ownerId: z.string().nullable(),
    keepOriginalNames: z.boolean(),
    /** When the batch and everything in it is deleted (retention). */
    expiresAt: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
    documentCount: z.number().int().min(0),
    totalBytes: z.number().int().min(0),
    counts: AnonymizerStatusCountsSchema,
    /** Sum of the per-document quality reports of ready and reviewed documents. */
    quality: AnonymizerQualitySchema,
  })
  .meta({ id: 'AnonymizerBatchSummary' });
export type AnonymizerBatchSummary = z.infer<typeof AnonymizerBatchSummarySchema>;

/** `GET /batches/{batchId}`: the batch with its documents in position order. */
export const AnonymizerBatchSchema = AnonymizerBatchSummarySchema.extend({
  name: z.string(),
  documents: z.array(AnonymizerDocumentSchema),
}).meta({ id: 'AnonymizerBatch' });
export type AnonymizerBatch = z.infer<typeof AnonymizerBatchSchema>;

/** `GET /batches`: the shared list envelope. */
export const AnonymizerBatchListResponseSchema = z.object({
  data: z.array(AnonymizerBatchSummarySchema),
  nextCursor: z.string().nullable(),
});
export type AnonymizerBatchListResponse = z.infer<typeof AnonymizerBatchListResponseSchema>;

/** `GET .../review`: the analysis plus the saved review. Owner only; audited as the open. */
export const AnonymizerReviewResponseSchema = z
  .object({
    documentId: z.string(),
    revision: z.number().int().min(1),
    status: z.enum(ANONYMIZER_DOCUMENT_STATUSES),
    analysis: AnonymizerAnalysisFileSchema,
    review: AnonymizerReviewStateSchema,
    /** Send back as `If-Match` on `PUT .../review`. */
    reviewVersion: z.number().int().min(0),
    reviewedAt: z.string().nullable(),
    quality: AnonymizerQualitySchema,
  })
  .meta({ id: 'AnonymizerReview' });
export type AnonymizerReviewResponse = z.infer<typeof AnonymizerReviewResponseSchema>;

/** `PUT .../review` answer. */
export const AnonymizerReviewSaveResponseSchema = z
  .object({
    reviewVersion: z.number().int().min(0),
    status: z.enum(ANONYMIZER_DOCUMENT_STATUSES),
    reviewedAt: z.string().nullable(),
    quality: AnonymizerQualitySchema,
  })
  .meta({ id: 'AnonymizerReviewSave' });
export type AnonymizerReviewSaveResponse = z.infer<typeof AnonymizerReviewSaveResponseSchema>;

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

/** `POST /batches`. Without a name the server uses `defaultAnonymizerBatchName`. */
export const AnonymizerBatchCreateRequestSchema = z
  .object({
    name: AnonymizerBatchNameSchema.optional(),
    keepOriginalNames: z.boolean().optional(),
  })
  .strict();
export type AnonymizerBatchCreateRequest = z.infer<typeof AnonymizerBatchCreateRequestSchema>;

/** `PATCH /batches/{batchId}`. At least one field. */
export const AnonymizerBatchUpdateRequestSchema = z
  .object({
    name: AnonymizerBatchNameSchema.optional(),
    keepOriginalNames: z.boolean().optional(),
  })
  .strict()
  .refine((value) => value.name !== undefined || value.keepOriginalNames !== undefined, {
    message: 'Send name or keepOriginalNames',
  });
export type AnonymizerBatchUpdateRequest = z.infer<typeof AnonymizerBatchUpdateRequestSchema>;

/** `GET /batches` query. `owner=all` needs `anonymizer.manage`. */
export const AnonymizerBatchListQuerySchema = z.object({
  owner: z.enum(['me', 'all']).default('me'),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export type AnonymizerBatchListQuery = z.infer<typeof AnonymizerBatchListQuerySchema>;

/**
 * Text fields of `POST /batches/{batchId}/documents` (`multipart/form-data`;
 * the file itself is the `file` part). `filename` overrides the part's name.
 */
export const AnonymizerDocumentCreateFieldsSchema = z.object({
  filename: AnonymizerFilenameSchema.optional(),
  relativePath: AnonymizerRelativePathSchema.optional(),
});
export type AnonymizerDocumentCreateFields = z.infer<typeof AnonymizerDocumentCreateFieldsSchema>;

/**
 * `PUT .../review` body, with header `If-Match: <reviewVersion>`. `reviewed:
 * true` marks the document reviewed; any change without it sets it back to
 * ready. Unknown edit ids are refused.
 */
export const AnonymizerReviewUpdateRequestSchema = AnonymizerReviewStateSchema.extend({
  reviewed: z.boolean().optional(),
}).strict();
export type AnonymizerReviewUpdateRequest = z.infer<typeof AnonymizerReviewUpdateRequestSchema>;

/** `POST .../preview` body: render with this (unsaved) review state. */
export const AnonymizerPreviewRequestSchema = AnonymizerReviewStateSchema.strict();
export type AnonymizerPreviewRequest = z.infer<typeof AnonymizerPreviewRequestSchema>;

const queryBoolean = z
  .enum(['true', 'false'])
  .optional()
  .transform((value) => value === 'true');

/** `GET .../documents/{documentId}/download` query: unreviewed copies need `unreviewed=true`. */
export const AnonymizerDocumentDownloadQuerySchema = z.object({ unreviewed: queryBoolean });

/** `GET /batches/{batchId}/download` query: `include=unreviewed` adds ready, unreviewed documents. */
export const AnonymizerBatchDownloadQuerySchema = z.object({
  include: z.enum(['unreviewed']).optional(),
});

// ---------------------------------------------------------------------------
// Names (Q1)
// ---------------------------------------------------------------------------

const EXTENSION_BY_FORMAT: Record<AnonymizerFormat, string> = {
  pdf: 'pdf',
  docx: 'docx',
  pptx: 'pptx',
  xlsx: 'xlsx',
  text: 'txt',
};

/** `Loan contracts, 7 Dec` → `loan-contracts-7-dec`; diacritics dropped, at most 60 characters. */
export function slugifyAnonymizerBatchName(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return slug || 'batch';
}

/** `filename` in two: its extension only when it is one we know, as in `contract.novak` it is part of the name. */
function splitExtension(filename: string): { base: string; extension: string | null } {
  const dot = filename.lastIndexOf('.');
  const extension = filename.slice(dot + 1).toLowerCase();
  return dot > 0 && ANONYMIZER_FORMAT_BY_EXTENSION.has(extension)
    ? { base: filename.slice(0, dot), extension }
    : { base: filename, extension: null };
}

/**
 * File name of a downloaded copy (Q1). By default `<batch slug>-<nn>.<ext>`,
 * `nn` the 1-based position zero-padded to the width of the batch size (at
 * least 2), so client names in file names never leave. With
 * `keepOriginalNames`, `<original name>-anonymized.<ext>`.
 */
export function anonymizedDownloadName(
  batch: { name: string; keepOriginalNames: boolean; documentCount: number },
  document: { position: number; filename: string; format: AnonymizerFormat }
): string {
  const { base, extension } = splitExtension(document.filename);
  const ext = extension ?? EXTENSION_BY_FORMAT[document.format];
  if (batch.keepOriginalNames) return `${base}-anonymized.${ext}`;
  const width = Math.max(2, String(Math.max(batch.documentCount, document.position)).length);
  const nn = String(document.position).padStart(width, '0');
  return `${slugifyAnonymizerBatchName(batch.name)}-${nn}.${ext}`;
}

/**
 * Path of a copy inside the batch zip. With "Keep original file names" on,
 * its `relativePath` folders, then the kept name. Off, the entry is flat
 * (`<batch>-<nn>.<ext>`): folder names can name a client just like file
 * names do, so none of them leave.
 */
export function anonymizedZipEntryPath(
  batch: { name: string; keepOriginalNames: boolean; documentCount: number },
  document: {
    position: number;
    filename: string;
    format: AnonymizerFormat;
    relativePath: string | null;
  }
): string {
  const name = anonymizedDownloadName(batch, document);
  return batch.keepOriginalNames && document.relativePath
    ? `${document.relativePath}/${name}`
    : name;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `Batch, 7 Dec 2026 14:05` (UTC unless a time zone is given). */
export function defaultAnonymizerBatchName(at: Date, timeZone = 'UTC'): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(at)
      .map((part) => [part.type, part.value])
  ) as Record<string, string>;
  const month = MONTHS[Number(parts.month) - 1];
  return `Batch, ${Number(parts.day)} ${month} ${parts.year} ${parts.hour}:${parts.minute}`;
}
