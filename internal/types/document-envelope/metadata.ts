/** The evidence beside a result, as schemas that need only zod: the API types and the CLI import them too. */
import { z } from 'zod';

/** Limits of one result. `lineage@1` holds at most 10,000 outputs, the snapshot of a decision included. */
export const DOCUMENT_ENVELOPE_LIMITS = {
  leaves: 9_000,
  depth: 64,
  documents: 100,
  sourcesPerField: 64,
} as const;

const unit = z.number().min(0).max(1);
/** `[left, top, right, bottom]` as fractions of the page, from its top left corner. */
export const FieldBoxSchema = z
  .tuple([unit, unit, unit, unit])
  .refine(([left, top, right, bottom]) => right > left && bottom > top, {
    message: 'a box is [left, top, right, bottom] with a positive size',
  });

export const FieldSourceSchema = z.strictObject({
  /** The id of an entry of `documents`. */
  document: z.string().min(1).max(200),
  /** The page of that document, from 1. */
  page: z.number().int().min(1).optional(),
  bbox: FieldBoxSchema.optional(),
  /** The text the value was read from. */
  quote: z.string().max(10_000).optional(),
});
export type FieldSource = z.infer<typeof FieldSourceSchema>;

export const FieldEvidenceSchema = z.strictObject({
  /** Reported by whoever made the value; left out when nobody did, and on values a person gave. */
  confidence: z.union([unit, z.enum(['low', 'medium', 'high'])]).optional(),
  source: z.array(FieldSourceSchema).max(DOCUMENT_ENVELOPE_LIMITS.sourcesPerField).optional(),
  /** The entity of the lineage that holds this value. */
  entity: z.string().min(1).max(512).optional(),
  needsReview: z.boolean().optional(),
  reason: z.string().max(10_000).optional(),
  status: z.enum(['confirmed', 'corrected', 'added']).optional(),
  /** No value was found. */
  missing: z.boolean().optional(),
});
export type FieldEvidence = z.infer<typeof FieldEvidenceSchema>;
export type FieldEvidenceMap = Record<string, FieldEvidence>;

export const DocumentRefSchema = z.strictObject({
  id: z.string().min(1).max(200),
  fileId: z.string().min(1).max(200).optional(),
  filename: z.string().min(1).max(1_024).optional(),
  mimeType: z.string().min(1).max(256).optional(),
  pageCount: z.number().int().min(0).optional(),
  /** The page of the merged result this document starts at, from 1. */
  firstPage: z.number().int().min(1).optional(),
  sha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  /** The archive the document was taken from, and its path there. */
  archive: z
    .strictObject({
      fileId: z.string().min(1).max(200).optional(),
      filename: z.string().min(1).max(1_024).optional(),
      path: z.string().min(1).max(4_096),
    })
    .optional(),
  /** The PDF an Office file was rendered to; its boxes are measured on that PDF. */
  rendered: z.strictObject({ artifactId: z.string().min(1).max(2_048) }).optional(),
});
export type DocumentRef = z.infer<typeof DocumentRefSchema>;
