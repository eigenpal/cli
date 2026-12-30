import { z } from 'zod';
import { parseCron } from './cron';

/**
 * How an automation starts, as a manifest holds it: one shape for agents and workflows, with `manual` and
 * `api` filled in by the SDK (its `triggers.ts`, which checks what an author writes).
 */
const InputMappingSchema = z.record(
  z.string(),
  z.union([z.string(), z.strictObject({ pointer: z.string(), default: z.unknown().optional() })])
);
export const EmailAliasSchema = z.strictObject({
  /** The chosen part of the address: `invoices` receives at `invoices+<organization>@agent.eigenpal.com`. */
  address: z.string().min(1),
  /** Who may start a run: `*`, `*@domain` or exact addresses. Empty accepts nobody. */
  allowlist: z.array(z.string()),
  replyConfig: z
    .strictObject({
      on: z.enum(['always', 'never']).optional(),
      mode: z.enum(['sender', 'all']).optional(),
    })
    .optional(),
  requireSenderAuth: z.boolean().optional(),
  enabled: z.boolean().optional(),
});
export type EmailAlias = z.infer<typeof EmailAliasSchema>;
export const EmailTriggerSchema = z.strictObject({
  enabled: z.boolean().optional(),
  aliases: z.array(EmailAliasSchema),
  inputMapping: InputMappingSchema.optional(),
});
export type EmailTrigger = z.infer<typeof EmailTriggerSchema>;
export const CronTriggerSchema = z.strictObject({
  /** Five-field cron strings, in UTC. A time that several of them name starts one run. */
  schedule: z
    .array(
      z.string().superRefine((schedule, context) => {
        try {
          parseCron(schedule);
        } catch (error) {
          context.addIssue({ code: 'custom', message: (error as Error).message });
        }
      })
    )
    .min(1)
    .max(10),
  /** false keeps the schedule and starts nothing. */
  enabled: z.boolean(),
});
export type CronTrigger = z.infer<typeof CronTriggerSchema>;
export const AutomationTriggersSchema = z.strictObject({
  manual: z.boolean(),
  api: z.boolean(),
  email: EmailTriggerSchema.optional(),
  webhook: z.record(z.string(), z.unknown()).optional(),
  cron: CronTriggerSchema.optional(),
});
export type AutomationTriggers = z.infer<typeof AutomationTriggersSchema>;
