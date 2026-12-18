/**
 * A verification queue as a build holds it: what `createQueue({...})` in a `queue.ts` compiles to. Settings
 * only. Who may submit or review, assignments, callback addresses and their secrets belong to the environment
 * that receives the release, never to Git, so the schema has no place for them and refuses unknown fields.
 */
import { z } from 'zod';
import { HumanReviewSelectionSchema } from '../human-review';
import { SOURCE_PACKAGE_SEGMENT_PATTERN } from './grammar';

/** The longest instructions a review shows (`instructions` of a `review` step). */
export const VERIFICATION_QUEUE_INSTRUCTIONS_MAX = 10_000;

export const VerificationQueueNameSchema = z
  .string()
  .max(200)
  .regex(SOURCE_PACKAGE_SEGMENT_PATTERN);

/** A logical webhook name (`erp-callback`): each environment binds it to an address. Never an address. */
export const VerificationQueueWebhookSchema = z
  .string()
  .max(100)
  .regex(
    /^[a-z0-9][a-z0-9_-]*$/,
    'A webhook is a logical name (lowercase letters, digits, "-" and "_"), which each environment binds to an address; never the address itself'
  );

const LEVELS = ['low', 'medium', 'high'];
/** A queue is plain settings: a threshold is a number or a level, never a template a run fills in. */
const literalThreshold = (value: unknown) => typeof value !== 'string' || LEVELS.includes(value);

export const VerificationQueueSettingsSchema = z.strictObject({
  description: z.string().max(5_000).optional(),
  /** What the reviewer should check, shown above the review. */
  instructions: z.string().max(VERIFICATION_QUEUE_INSTRUCTIONS_MAX).optional(),
  /** JSON Schema of the data a task holds; a reviewer's edits are checked against it. */
  schema: z.record(z.string(), z.unknown()).optional(),
  /** Which fields need a person. */
  selection: HumanReviewSelectionSchema.superRefine((selection, ctx) => {
    const bad = (path: (string | number)[]) =>
      ctx.addIssue({
        code: 'custom',
        path,
        message: 'A threshold is a number from 0 to 1, or low, medium or high',
      });
    if (selection.mode === 'confidence' && !literalThreshold(selection.threshold))
      bad(['threshold']);
    for (const [pointer, policy] of Object.entries(selection.fields ?? {}))
      if (!literalThreshold(policy.threshold)) bad(['fields', pointer, 'threshold']);
  }).optional(),
  webhook: VerificationQueueWebhookSchema.optional(),
});
export type VerificationQueueSettings = z.infer<typeof VerificationQueueSettingsSchema>;

export const VerificationQueueDefinitionSchema = VerificationQueueSettingsSchema.extend({
  /** The name of the folder that holds its `queue.ts`. */
  name: VerificationQueueNameSchema,
  /** The `queue.ts`, project-relative. */
  path: z.string().min(1),
});
export type VerificationQueueDefinition = z.infer<typeof VerificationQueueDefinitionSchema>;
