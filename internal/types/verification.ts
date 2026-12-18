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

export const VerificationAssignmentSchema = z
  .strictObject({
    assignedTo: Id.nullable(),
    expectedVersion: z.number().int().positive(),
  })
  .meta({ id: 'VerificationAssignment' });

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
