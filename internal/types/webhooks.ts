import { z } from 'zod';
import { WebhookClientCertificateInputSchema } from './client-certificate';
import { RUN_STATES, RUN_TRIGGER_TYPES, runStateOf, type RunState } from './execution-row';
import { HumanReviewSourceKindSchema, type HumanReviewSourceKind } from './human-review';
import { RunErrorSchema } from './run-error';

/** The 1.0 wire contract. The 0.25 translation (`webhooks-v0.ts`) keeps sending `2026-07-01`. */
export const WEBHOOK_API_VERSION = '2026-12-01' as const;
/**
 * When a rotated signing secret stops signing deliveries. `now` is for a
 * leaked secret; the others give receivers time to switch.
 */
export const WEBHOOK_PREVIOUS_SECRET_EXPIRY_MS = {
  now: 0,
  '1h': 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
} as const;
export type WebhookPreviousSecretExpiry = keyof typeof WEBHOOK_PREVIOUS_SECRET_EXPIRY_MS;
export const WEBHOOK_NOTIFY_CHANNEL = 'eigenpal:webhooks' as const;
export const WEBHOOK_MAX_PAYLOAD_BYTES = 1024 * 1024;
export const WEBHOOK_MAX_HEADERS = 20;
export const WEBHOOK_MAX_HEADER_BYTES = 16 * 1024;
export const WEBHOOK_EVENT_TYPES = ['run.created', 'run.state_changed'] as const;
export const WEBHOOK_DELIVERY_STATES = [
  'pending',
  'processing',
  'succeeded',
  'failed',
  'cancelled',
] as const;
export const WEBHOOK_RESERVED_HEADERS = [
  'connection',
  'content-length',
  'content-type',
  'host',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'user-agent',
  'webhook-id',
  'webhook-signature',
  'webhook-timestamp',
] as const;
const RESERVED_HEADER_SET = new Set<string>(WEBHOOK_RESERVED_HEADERS);

export const WebhookEventTypeSchema = z.enum(WEBHOOK_EVENT_TYPES);
export const WebhookDeliveryStateSchema = z.enum(WEBHOOK_DELIVERY_STATES);
export const WebhookEndpointIdSchema = z.string().regex(/^whep_[A-Za-z0-9_-]+$/);
export const WebhookEventIdSchema = z.string().regex(/^whev_[A-Za-z0-9_-]+$/);
export const WebhookDeliveryIdSchema = z.string().regex(/^whdl_[A-Za-z0-9_-]+$/);

const HeaderNameSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/);

export const WebhookCustomHeaderSchema = z.object({
  name: HeaderNameSchema.refine(
    (name) =>
      !RESERVED_HEADER_SET.has(name.toLowerCase()) && !name.toLowerCase().startsWith('webhook-'),
    { message: 'Reserved webhook header' }
  ),
  value: z
    .string()
    .min(1)
    .max(8192)
    .refine((value) => !/[\r\n]/.test(value), {
      message: 'Header values cannot contain CR or LF',
    }),
});

const RetainedWebhookCustomHeaderSchema = z.object({
  name: WebhookCustomHeaderSchema.shape.name,
  retained: z.literal(true),
});

export const RedactedWebhookCustomHeaderSchema = z.object({
  name: HeaderNameSchema,
  configured: z.literal(true),
});

/** The names a receiver can read a run by, next to its database id. */
export const WebhookRunNamesSchema = z.object({
  /** The project's slug. */
  project: z.string().min(1),
  /** The automation's name within the project. */
  automation: z.string().min(1),
  /** The release number the run used (`X.Y.Z`), or null when what ran has no release. */
  version: z.string().nullable(),
});

/**
 * The run a webhook carries: the fields of the API's run list item
 * (`GET /api/v1/runs`) with the same names and shapes, plus `automationId`
 * (endpoints are scoped by automation id) and the optional `output`. Receivers
 * must tolerate fields added later.
 */
export const PublicWebhookRunSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(['workflow', 'agent']),
  ...WebhookRunNamesSchema.shape,
  automationId: z.string().min(1),
  /** One of the six public run states (`RUN_STATES`), the same words the API and CLI use. */
  state: z.enum(RUN_STATES),
  /** Tags the run was started with; kept when `output` is omitted. */
  tags: z.array(z.string()).default([]),
  timing: z.object({
    createdAt: z.string().datetime(),
    startedAt: z.string().datetime().nullable(),
    completedAt: z.string().datetime().nullable(),
    durationMs: z.number().int().nonnegative().nullable(),
  }),
  /** How the run was started; null for a start the public list has no word for. */
  trigger: z.object({ type: z.enum(RUN_TRIGGER_TYPES).nullable() }),
  output: z.unknown().optional(),
  outputOmitted: z.boolean().optional(),
  /**
   * Set when a `fail` step rejected the run: the codes of the run's `error`. Its message and `details` may hold
   * document data and are not sent; a receiver reads them from the run.
   */
  error: RunErrorSchema.pick({ code: true, statusCode: true, reason: true, step: true })
    .meta({ id: undefined })
    .optional(),
});

export const HUMAN_REVIEW_WEBHOOK_OUTCOMES = [
  'created',
  'approved',
  'rejected',
  'cancelled',
] as const;

/** Identifiers and counts only — never field values, file bytes, or metadata. */
export const PublicHumanReviewEventMetadataSchema = z
  .object({
    taskId: z.string().min(1),
    sourceKind: HumanReviewSourceKindSchema,
    sourceLabel: z.string().min(1),
    requiredCount: z.number().int().nonnegative(),
    confirmedCount: z.number().int().nonnegative().optional(),
    actorUserId: z.string().nullable().optional(),
  })
  .strict();

export const PublicWebhookHumanReviewSchema = PublicHumanReviewEventMetadataSchema.extend({
  outcome: z.enum(HUMAN_REVIEW_WEBHOOK_OUTCOMES),
}).strict();

const EnvelopeBaseSchema = z.object({
  id: WebhookEventIdSchema,
  apiVersion: z.literal(WEBHOOK_API_VERSION),
  createdAt: z.string().datetime(),
  test: z.boolean().default(false),
});

export const RunCreatedWebhookEventSchema = EnvelopeBaseSchema.extend({
  type: z.literal('run.created'),
  data: z.object({ run: PublicWebhookRunSchema }),
});

export const RunStateChangedWebhookEventSchema = EnvelopeBaseSchema.extend({
  type: z.literal('run.state_changed'),
  data: z.object({
    run: PublicWebhookRunSchema,
    previousState: z.enum(RUN_STATES),
    currentState: z.enum(RUN_STATES),
    humanReview: PublicWebhookHumanReviewSchema.optional(),
  }),
});

export const WebhookEventEnvelopeSchema = z.discriminatedUnion('type', [
  RunCreatedWebhookEventSchema,
  RunStateChangedWebhookEventSchema,
]);

/** Serialize once so the exact validated bytes can be persisted and signed. */
export function serializeWebhookEvent(event: WebhookEventEnvelope): string {
  return JSON.stringify(WebhookEventEnvelopeSchema.parse(event));
}

/**
 * Drop only the optional output when the complete wire envelope would exceed
 * the configured limit. The returned envelope is always schema-valid.
 */
export function boundWebhookEventOutput(
  event: WebhookEventEnvelope,
  maxBytes: number
): WebhookEventEnvelope {
  const parsed = WebhookEventEnvelopeSchema.parse(event);
  if (new TextEncoder().encode(JSON.stringify(parsed)).byteLength <= maxBytes) return parsed;
  const run = { ...parsed.data.run };
  delete run.output;
  run.outputOmitted = true;
  const bounded = { ...parsed, data: { ...parsed.data, run } } as WebhookEventEnvelope;
  const serialized = JSON.stringify(bounded);
  if (new TextEncoder().encode(serialized).byteLength > maxBytes) {
    throw new Error('Webhook envelope exceeds payload limit without output');
  }
  return WebhookEventEnvelopeSchema.parse(bounded);
}

export const WebhookEndpointSchema = z.object({
  id: WebhookEndpointIdSchema,
  tenantId: z.string(),
  name: z.string().min(1).max(200),
  url: z.string().url(),
  eventTypes: z.array(WebhookEventTypeSchema).min(1),
  workflowIds: z.array(z.string()).nullable(),
  restricted: z.boolean(),
  enabled: z.boolean(),
  signingConfigured: z.literal(true),
  customHeaders: z.array(RedactedWebhookCustomHeaderSchema),
  clientCertificate: z
    .discriminatedUnion('source', [
      z.object({
        source: z.literal('deployment'),
        name: z.string(),
        commonName: z.string().nullable().optional(),
        expiresAt: z.string().nullable().optional(),
      }),
      z.object({
        source: z.literal('custom'),
        commonName: z.string().nullable(),
        expiresAt: z.string(),
      }),
    ])
    .nullable()
    .optional(),
  createdBy: z.string().nullable(),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
  deletedAt: z.coerce.date().nullable(),
});

const WebhookDestinationUrlSchema = z
  .string()
  .url()
  .superRefine((raw, ctx) => {
    if (!URL.canParse(raw)) return;
    const url = new URL(raw);
    if (url.protocol !== 'https:') {
      ctx.addIssue({ code: 'custom', message: 'Webhook URLs must use HTTPS' });
    }
    if (url.username || url.password) {
      ctx.addIssue({ code: 'custom', message: 'Webhook URLs cannot contain credentials' });
    }
    if (url.hash) {
      ctx.addIssue({ code: 'custom', message: 'Webhook URLs cannot contain fragments' });
    }
  });

export function getWebhookDestinationUrlError(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return 'Enter a valid HTTPS URL.';
  const result = WebhookDestinationUrlSchema.safeParse(trimmed);
  if (result.success) return null;
  return result.error.issues[0]?.message ?? 'Enter a valid HTTPS URL.';
}

function validateWebhookHeaderCollection(
  input: {
    customHeaders?: Array<
      z.infer<typeof WebhookCustomHeaderSchema> | z.infer<typeof RetainedWebhookCustomHeaderSchema>
    >;
  },
  ctx: z.RefinementCtx
) {
  if (input.customHeaders) {
    const seen = new Set<string>();
    let bytes = 0;
    input.customHeaders.forEach((header, index) => {
      const normalized = header.name.toLowerCase();
      if (seen.has(normalized)) {
        ctx.addIssue({
          code: 'custom',
          path: ['customHeaders', index, 'name'],
          message: 'Duplicate webhook header',
        });
      }
      seen.add(normalized);
      bytes += new TextEncoder().encode(
        header.name + ('value' in header ? header.value : '')
      ).byteLength;
    });
    if (bytes > WEBHOOK_MAX_HEADER_BYTES) {
      ctx.addIssue({
        code: 'custom',
        path: ['customHeaders'],
        message: 'Custom webhook headers are too large',
      });
    }
  }
}

export const WEBHOOK_MAX_SCOPED_WORKFLOWS = 100;

/**
 * The workflows whose runs an endpoint receives. Null means every run in the
 * organization (workflows and agents), which only owners and admins may set.
 */
export const WebhookWorkflowScopeSchema = z
  .array(z.string().trim().min(1).max(200))
  .min(1, 'Choose at least one workflow')
  .max(WEBHOOK_MAX_SCOPED_WORKFLOWS)
  .transform((ids) => [...new Set(ids)])
  .nullable();

export const CreateWebhookEndpointSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    url: WebhookDestinationUrlSchema,
    eventTypes: z.array(WebhookEventTypeSchema).min(1),
    workflowIds: WebhookWorkflowScopeSchema.default(null),
    customHeaders: z.array(WebhookCustomHeaderSchema).max(WEBHOOK_MAX_HEADERS).default([]),
    /** Presented on delivery (mutual TLS). Omitted: none. */
    clientCertificate: WebhookClientCertificateInputSchema.optional(),
  })
  .superRefine(validateWebhookHeaderCollection);

export const UpdateWebhookEndpointSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    url: WebhookDestinationUrlSchema.optional(),
    eventTypes: z.array(WebhookEventTypeSchema).min(1).optional(),
    workflowIds: WebhookWorkflowScopeSchema.optional(),
    customHeaders: z
      .array(z.union([WebhookCustomHeaderSchema, RetainedWebhookCustomHeaderSchema]))
      .max(WEBHOOK_MAX_HEADERS)
      .optional(),
    enabled: z.boolean().optional(),
    /** Omitted: keep the current certificate (a pasted key is never sent back). */
    clientCertificate: WebhookClientCertificateInputSchema.optional(),
  })
  .superRefine(validateWebhookHeaderCollection);

export const RotateWebhookSigningSecretSchema = z
  .object({
    previousSecretExpiresIn: z
      .enum(Object.keys(WEBHOOK_PREVIOUS_SECRET_EXPIRY_MS) as [WebhookPreviousSecretExpiry])
      .default('24h'),
  })
  .strict();

export const CreateWebhookEndpointResponseSchema = z.object({
  endpoint: WebhookEndpointSchema,
  signingSecret: z.string().regex(/^whsec_[A-Za-z0-9+/]+={0,2}$/),
});

export type WebhookEventType = z.infer<typeof WebhookEventTypeSchema>;
export type WebhookDeliveryState = z.infer<typeof WebhookDeliveryStateSchema>;
export type WebhookCustomHeader = z.infer<typeof WebhookCustomHeaderSchema>;
export type PublicWebhookRun = z.infer<typeof PublicWebhookRunSchema>;
export type WebhookRunNames = z.infer<typeof WebhookRunNamesSchema>;
export type PublicHumanReviewEventMetadata = z.infer<typeof PublicHumanReviewEventMetadataSchema>;
export type PublicWebhookHumanReview = z.infer<typeof PublicWebhookHumanReviewSchema>;
export type HumanReviewWebhookOutcome = (typeof HUMAN_REVIEW_WEBHOOK_OUTCOMES)[number];
export type WebhookEventEnvelope = z.infer<typeof WebhookEventEnvelopeSchema>;
export type RunCreatedWebhookEvent = z.infer<typeof RunCreatedWebhookEventSchema>;
export type RunStateChangedWebhookEvent = z.infer<typeof RunStateChangedWebhookEventSchema>;
export type CreateWebhookEndpoint = z.infer<typeof CreateWebhookEndpointSchema>;
export type UpdateWebhookEndpoint = z.infer<typeof UpdateWebhookEndpointSchema>;

/**
 * The public states a stored status change moves between. Undefined when both
 * stored statuses read as the same public state (for example `created` and
 * `pending`, or `running` and `finalizing`): such a change sends no event.
 */
export function webhookStateChange(
  previousStatus: string,
  currentStatus: string
): { previousState: RunState; currentState: RunState } | undefined {
  const previousState = runStateOf(previousStatus);
  const currentState = runStateOf(currentStatus);
  return previousState === currentState ? undefined : { previousState, currentState };
}

export function humanReviewWebhookOutcome(input: {
  previousStatus: string;
  currentStatus: string;
  taskStatus: string;
}): HumanReviewWebhookOutcome | undefined {
  if (input.taskStatus === 'preparing') return undefined;
  if (input.currentStatus === 'waiting') return 'created';
  if (input.previousStatus !== 'waiting') return undefined;
  if (
    input.taskStatus === 'approved' ||
    input.taskStatus === 'rejected' ||
    input.taskStatus === 'cancelled'
  ) {
    return input.taskStatus;
  }
  return undefined;
}

function pickPublicHumanReviewEventMetadata(input: {
  taskId: string;
  sourceKind: HumanReviewSourceKind;
  sourceLabel: string;
  requiredCount: number;
  confirmedCount?: number;
  actorUserId?: string | null;
}): PublicHumanReviewEventMetadata {
  return PublicHumanReviewEventMetadataSchema.parse({
    taskId: input.taskId,
    sourceKind: input.sourceKind,
    sourceLabel: input.sourceLabel,
    requiredCount: input.requiredCount,
    ...(input.confirmedCount !== undefined ? { confirmedCount: input.confirmedCount } : {}),
    ...(input.actorUserId !== undefined ? { actorUserId: input.actorUserId } : {}),
  });
}

export function toPublicHumanReviewEventMetadata(input: {
  taskId: string;
  sourceKind: HumanReviewSourceKind;
  sourceLabel: string;
  requiredCount: number;
  confirmedCount?: number;
  actorUserId?: string | null;
}): PublicHumanReviewEventMetadata {
  return pickPublicHumanReviewEventMetadata(input);
}

export function toPublicWebhookHumanReview(input: {
  taskId: string;
  sourceKind: HumanReviewSourceKind;
  sourceLabel: string;
  requiredCount: number;
  confirmedCount?: number;
  outcome: HumanReviewWebhookOutcome;
  actorUserId?: string | null;
}): PublicWebhookHumanReview {
  return PublicWebhookHumanReviewSchema.parse({
    ...pickPublicHumanReviewEventMetadata(input),
    outcome: input.outcome,
  });
}

/** Drop run output whenever a state-change webhook describes human review. */
export function omitWebhookRunOutput(run: PublicWebhookRun): PublicWebhookRun {
  const next = { ...run };
  delete next.output;
  delete next.outputOmitted;
  return PublicWebhookRunSchema.parse(next);
}

export function humanReviewWebhookOmitsOutput(
  previousStatus: string,
  currentStatus: string
): boolean {
  return previousStatus === 'waiting' || currentStatus === 'waiting';
}
