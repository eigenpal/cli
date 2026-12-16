import { z } from 'zod';

// ── Per-alias reply config ────────────────────────────────────────────────────

/**
 * Per-alias reply configuration schema (stored in `agent_workflow_email_aliases.reply_config`).
 *
 * Parse any raw DB value (including `{}`, `null`, or `undefined`) through this
 * schema to get a fully-populated, trusted object with correct defaults.
 * `.catch()` on every field means invalid stored values (e.g. `on: 42`) are
 * silently replaced by the default rather than throwing.
 */
export const aliasReplyConfigSchema = z
  .object({
    /** Whether to send an automated reply at all. Default: always. */
    on: z.enum(['never', 'always']).catch('always'),
    /**
     * Who receives the reply.
     * - `'sender'` (default): reply to the original sender only.
     * - `'all'`: reply-all — mirrors the original To/Cc recipients.
     */
    mode: z.enum(['sender', 'all']).catch('sender'),
  })
  .catch({ on: 'always', mode: 'sender' });

export type AliasReplyConfig = z.infer<typeof aliasReplyConfigSchema>;
