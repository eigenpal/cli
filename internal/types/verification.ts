import { z } from 'zod';
import { EvidenceRefSchema } from './document-envelope/evidence';
import {
  DOCUMENT_ENVELOPE_LIMITS,
  DocumentRefSchema,
  FieldEvidenceSchema,
} from './document-envelope/metadata';
import { VerificationQueueDefinitionSchema } from './git-source/verification-queue';
import {
  HUMAN_REVIEW_LIMITS,
  HumanReviewJsonPointerSchema,
  HumanReviewTaskStatusSchema,
} from './human-review';

const Id = z.string().min(1).max(256);
const DocumentId = DocumentRefSchema.shape.id;
const Pointer = z.union([z.literal(''), HumanReviewJsonPointerSchema]);
const IdempotencyKey = z.string().trim().min(1).max(200);

export const VerificationGrantRoleSchema = z.enum(['submitter', 'reviewer', 'manager']);
export type VerificationGrantRole = z.infer<typeof VerificationGrantRoleSchema>;
export const VerificationGrantSchema = z.union([
  z.strictObject({ userId: Id, role: VerificationGrantRoleSchema }),
  z.strictObject({ groupId: Id, role: VerificationGrantRoleSchema }),
]);
export type VerificationGrant = z.infer<typeof VerificationGrantSchema>;
const SourceName = z.string().trim().min(1).max(200);
const Grants = z
  .array(VerificationGrantSchema)
  .max(1000)
  .refine((grants) => {
    const ids = grants.map((g) =>
      'userId' in g ? `user:${g.userId}:${g.role}` : `group:${g.groupId}:${g.role}`
    );
    return new Set(ids).size === ids.length;
  }, 'Each role may be granted only once to a principal.');
export const VerificationGrantsSchema = z
  .strictObject({
    fileSources: z.array(SourceName).max(100).optional(),
    expectedFileSources: z.array(SourceName).max(100).optional(),
    grants: Grants,
    expectedGrants: Grants.optional().describe(
      'Reject the replacement if any grants have changed since the read.'
    ),
  })
  .meta({ id: 'VerificationGrants' });

export const VerificationQueueSchema = z
  .strictObject({
    id: Id,
    projectId: Id,
    name: z.string(),
    definition: VerificationQueueDefinitionSchema,
    archivedAt: z.string().nullable(),
    canSubmit: z.boolean(),
    canReview: z.boolean(),
    canManage: z.boolean(),
  })
  .meta({ id: 'VerificationQueue' });

/** Periods a queue's insights cover, in days. */
export const VERIFICATION_INSIGHTS_DAYS = ['7', '30', '90'] as const;
/** Below this many reviews a correction rate says little. */
export const VERIFICATION_INSIGHTS_SMALL_SAMPLE = 10;

const Count = z.number().int().nonnegative();
const InsightsFieldRef = {
  path: z
    .union([z.literal(''), HumanReviewJsonPointerSchema])
    .describe(
      'JSON Pointer with `*` for array items (`/items/*/price`), as in a queue’s `selection`.'
    ),
  kind: z
    .enum(['field', 'list'])
    .describe(
      '`field`: a value was changed. `list`: rows of the list at `path` were added, removed or moved, or the whole list was filled in.'
    ),
};
export const VerificationInsightsFieldSchema = z
  .strictObject({
    ...InsightsFieldRef,
    reviewed: Count.describe(
      'Times a person was asked to check the field in an approved task. Each array item counts once. For a `list`, the number of approved tasks.'
    ),
    corrected: Count.describe('Of `reviewed`, how many the person changed.'),
    correctedUnselected: Count.describe(
      'Further changes where the queue had not asked for a check. Not part of the rate.'
    ),
    correctionRate: z
      .number()
      .min(0)
      .max(1)
      .nullable()
      .describe('`corrected` divided by `reviewed`. Null when the field was never reviewed.'),
    smallSample: z
      .boolean()
      .describe(
        `Fewer than ${VERIFICATION_INSIGHTS_SMALL_SAMPLE} reviews: read the rate with care.`
      ),
    confidence: z
      .strictObject({
        average: z.number().min(0).max(1).nullable(),
        scored: Count.describe('Reviews with a numeric confidence, which `average` covers.'),
        levels: z
          .strictObject({ low: Count, medium: Count, high: Count })
          .describe('Reviews that reported only a level.'),
      })
      .describe('Confidence the producer reported for the reviewed values.'),
  })
  .meta({ id: 'VerificationInsightsField' });
export type VerificationInsightsField = z.infer<typeof VerificationInsightsFieldSchema>;

export const VerificationInsightsSchema = z
  .strictObject({
    queueId: Id,
    days: z.number().int().positive(),
    from: z.string(),
    to: z.string(),
    pending: z
      .strictObject({
        count: Count,
        oldest: z.strictObject({ taskId: Id, createdAt: z.string() }).nullable(),
      })
      .describe('Tasks waiting for a decision now, whenever they arrived.'),
    arrived: Count.describe('Tasks that arrived in the period.'),
    decided: z.strictObject({
      total: Count.describe('Tasks approved or rejected in the period.'),
      analyzed: Count.describe(
        'The newest of them, up to 10,000, which every other figure here and in `fields` covers.'
      ),
      approved: Count,
      rejected: Count,
      approvedUnchanged: Count.describe('Approved exactly as submitted.'),
      medianSeconds: z
        .number()
        .nonnegative()
        .nullable()
        .describe('Median time from arrival to decision. Includes waiting: not working time.'),
    }),
    fields: z.array(VerificationInsightsFieldSchema).describe('Most corrected first.'),
    fieldsTruncated: z.boolean().describe('More fields exist than are listed.'),
  })
  .meta({ id: 'VerificationInsights' });
export type VerificationInsights = z.infer<typeof VerificationInsightsSchema>;

export const VerificationInsightsTasksSchema = z
  .strictObject({
    ...InsightsFieldRef,
    data: z.array(
      z.strictObject({
        taskId: Id,
        externalId: z.string().nullable(),
        createdAt: z.string(),
        completedAt: z.string(),
      })
    ),
    hasMore: z.boolean().describe('Older tasks also match. Only the newest are listed.'),
  })
  .meta({ id: 'VerificationInsightsTasks' });
export type VerificationInsightsTasks = z.infer<typeof VerificationInsightsTasksSchema>;

export const VerificationAssignmentSchema = z
  .strictObject({
    assignedTo: Id.nullable(),
    expectedVersion: z.number().int().positive(),
  })
  .meta({ id: 'VerificationAssignment' });

/** How the decision of a finished review reached the webhook of its queue. */
export const VerificationDeliverySchema = z
  .strictObject({
    state: z
      .enum(['pending', 'succeeded', 'failed', 'cancelled'])
      .describe('`pending` also while it is being sent, or while it waits for its next attempt.'),
    attempts: z.number().int().nonnegative(),
    status: z.number().int().nullable().describe('The HTTP status the receiver answered last.'),
    error: z
      .string()
      .nullable()
      .describe(
        'Why the last attempt did not arrive: `http`, `transport`, `payload_too_large`, or `unbound` while the webhook is not configured.'
      ),
    failedAt: z.string().nullable(),
    mayResend: z
      .boolean()
      .describe('Whether you may send the decision again: you manage the queue or submitted it.'),
  })
  .meta({ id: 'VerificationDelivery' });
export type VerificationDeliveryStatus = z.infer<typeof VerificationDeliverySchema>;

/** The decision event of a task, queued again, and how its last delivery went. */
export const VerificationRedeliverySchema = z
  .strictObject({
    taskId: z.string(),
    /** The `webhook-id` the receiver sees, the same on every delivery. */
    deliveryId: z.string(),
    previous: z.strictObject({
      state: z.enum(['pending', 'processing', 'succeeded', 'failed', 'cancelled']),
      attempts: z.number().int().nonnegative(),
      /** The HTTP status the receiver answered last. */
      status: z.number().int().nullable(),
      error: z.string().nullable(),
    }),
  })
  .meta({ id: 'VerificationRedelivery' });

export const VerificationSourceFileSchema = z.strictObject({
  id: DocumentId,
  source: SourceName,
  reference: z.union([
    z.string().min(1).max(4096),
    z.record(z.string(), z.union([z.string().max(4096), z.boolean()])),
  ]),
});
export type VerificationSourceFile = z.infer<typeof VerificationSourceFileSchema>;

const RenderedPdf = z
  .union([
    z.strictObject({ sha256: EvidenceRefSchema.shape.sha256, fileId: Id }),
    z.strictObject({ sha256: EvidenceRefSchema.shape.sha256, bytesBase64: z.string().min(1) }),
  ])
  .describe(
    'PDF used for page evidence on this Office document. Supply Base64 or a local reusable PDF upload and its SHA-256 digest.'
  )
  .optional();

export const VerificationFileInputSchema = z.union([
  VerificationSourceFileSchema,
  z.strictObject({ id: DocumentId, fileId: Id, renderedPdf: RenderedPdf }),
  z.strictObject({
    id: DocumentId,
    renderedPdf: RenderedPdf,
    filename: z
      .string()
      .min(1)
      .max(255)
      .refine(
        (name) =>
          !name.includes('/') &&
          !name.includes('\\') &&
          [...name].every((char) => char.charCodeAt(0) >= 32),
        'Expected a file name without a path or control characters.'
      ),
    mimeType: z.string().min(1).max(255).optional(),
    bytesBase64: z.string().min(1).describe('Base64 without a data URL prefix.'),
  }),
]);
export type VerificationFileInput = z.infer<typeof VerificationFileInputSchema>;

export const VerificationFieldSchema = FieldEvidenceSchema;
export const VerificationEnvelopeSchema = z.strictObject({
  data: z.union([z.record(z.string(), z.unknown()), z.array(z.unknown())]),
  fields: z.record(Pointer, FieldEvidenceSchema).optional(),
  documents: z.array(DocumentRefSchema).max(DOCUMENT_ENVELOPE_LIMITS.documents).optional(),
  lineage: z.record(z.string(), z.unknown()).optional(),
});
export type VerificationEnvelope = z.infer<typeof VerificationEnvelopeSchema>;

const Submit = {
  queueId: Id,
  idempotencyKey: IdempotencyKey,
  assignedTo: Id.optional().describe(
    'Signed-in Studio sessions only. A reviewer can claim their own task and a queue manager can assign an eligible reviewer. Omit when submitting with an API key.'
  ),
  externalId: z.string().min(1).max(512).optional(),
};
export const VerificationSubmitSchema = VerificationEnvelopeSchema.extend({
  ...Submit,
  files: z.array(VerificationFileInputSchema).max(HUMAN_REVIEW_LIMITS.attachments).optional(),
}).meta({ id: 'VerificationSubmit' });
export const VerificationRunSubmitSchema = z
  .strictObject({
    ...Submit,
    runId: Id,
  })
  .meta({ id: 'VerificationRunSubmit' });
export type VerificationSubmit = z.infer<typeof VerificationSubmitSchema>;
export type VerificationRunSubmit = z.infer<typeof VerificationRunSubmitSchema>;

/** Paths address the customer data object. Evidence is never part of this patch. */
export const VerificationPatchSchema = z.array(
  z.union([
    z.strictObject({ op: z.enum(['add', 'replace']), path: Pointer, value: z.unknown() }),
    z.strictObject({ op: z.literal('remove'), path: Pointer }),
    z.strictObject({ op: z.literal('move'), path: Pointer, from: Pointer }),
  ])
);
export type VerificationPatch = z.infer<typeof VerificationPatchSchema>;

export const VerificationRowsSchema = z.record(
  HumanReviewJsonPointerSchema,
  HumanReviewJsonPointerSchema.nullable()
);
export type VerificationRows = z.infer<typeof VerificationRowsSchema>;
export const VerificationDataEditSchema = z
  .strictObject({
    expectedVersion: z.number().int().positive(),
    idempotencyKey: IdempotencyKey,
    data: VerificationEnvelopeSchema.shape.data,
    rows: VerificationRowsSchema.optional(),
    confirmed: z.array(Pointer).max(HUMAN_REVIEW_LIMITS.scalarLeaves).optional(),
  })
  .meta({ id: 'VerificationDataEdit' });
export type VerificationDataEdit = z.infer<typeof VerificationDataEditSchema>;

/** Stored and returned envelopes contain a scoped reference, never the submitted graph. */
export const VerificationSnapshotSchema = VerificationEnvelopeSchema.extend({
  lineage: EvidenceRefSchema.optional(),
});
export type VerificationSnapshot = z.infer<typeof VerificationSnapshotSchema>;

export const VerificationResultSchema = VerificationSnapshotSchema.extend({
  rows: VerificationRowsSchema,
  decision: z.enum(['approved', 'rejected']),
  reviewerId: Id,
  reason: z.string().nullable(),
  decidedAt: z.string(),
  patch: VerificationPatchSchema,
}).meta({ id: 'VerificationResult' });
export type VerificationResult = z.infer<typeof VerificationResultSchema>;

export const VerificationTaskSchema = z
  .strictObject({
    taskId: Id,
    queueId: Id,
    status: z.union([HumanReviewTaskStatusSchema, z.literal('preparing')]),
    version: z.number().int().positive(),
    reviewUrl: z.string().describe('Authenticated Studio path for a reviewer.'),
    externalId: z.string().nullable(),
    result: VerificationResultSchema.nullable(),
  })
  .meta({ id: 'VerificationTask' });
export type VerificationTask = z.infer<typeof VerificationTaskSchema>;

export type VerificationDecisionEvent = {
  id: string;
  type: 'verification.decided';
  createdAt: string;
  data: VerificationTask;
};
