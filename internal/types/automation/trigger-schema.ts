import { z } from 'zod';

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
export const AutomationTriggersSchema = z.strictObject({
  manual: z.boolean(),
  api: z.boolean(),
  email: EmailTriggerSchema.optional(),
  webhook: z.record(z.string(), z.unknown()).optional(),
});
export type AutomationTriggers = z.infer<typeof AutomationTriggersSchema>;
