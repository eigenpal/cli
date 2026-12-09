/**
 * CLI env — validated at module load via @t3-oss/env-core.
 *
 * Every `process.env.*` read in this package goes through this file.
 */

import { createEnv } from '@t3-oss/env-core';
import { z } from 'zod';

export const env = createEnv({
  server: {
    /** Internal recursion guard for project lint/test scripts. */
    EIGENPAL_CHECK_RUNNING: z.string().optional(),
    EIGENPAL_BASE_URL: z.string().optional(),
    EIGENPAL_API_KEY: z.string().optional(),
    EIGENPAL_ORGANIZATION_ID: z.string().optional(),
    /** Max aggregate multipart bytes before run files are pre-uploaded.
     *  `none`, `null`, or `unlimited` disables pre-uploading. */
    EIGENPAL_MULTIPART_MAX_BYTES: z.string().optional(),
    /** Per-shell profile override. See `eigenpal auth use <name>` for the
     *  persisted equivalent. */
    EIGENPAL_PROFILE: z.string().optional(),
    /** The project to act on (CLI_SPEC 8.1), after --project. */
    EIGENPAL_PROJECT: z.string().optional(),
    /** The environment to act on, as `--env` (which wins); ignored with --profile or --base-url. */
    EIGENPAL_ENV: z.string().optional(),
    /** The folder of the sign-ins file (credentials.json); default $XDG_CONFIG_HOME/eigenpal, else ~/.config/eigenpal. */
    EIGENPAL_CONFIG_DIR: z.string().optional(),
    /** `human` turns JSON mode off when stdout is not a terminal; `json` turns it on. */
    EIGENPAL_OUTPUT: z.string().optional(),
    /** Append one JSON line per invocation to this file (the usability loop). */
    EIGENPAL_TRACE: z.string().optional(),
    /** `off` installs workflow packages with your own npm configuration only,
     *  ignoring the organization's package registry settings. */
    EIGENPAL_PACKAGE_REGISTRY: z.string().optional(),
    /** Test-only override (milliseconds) for the evaluator-rollup grace
     *  window. Lets integration tests exercise the rollup-timeout path
     *  without waiting the real 90s. Not documented for end users. */
    EIGENPAL_EVAL_GRACE_MS: z.string().optional(),
    /** Test-only: the EigenPal monorepo root, for a test that bundles CLI
     *  code and runs it outside `packages/cli/src` (see lib/monorepo.ts). */
    EIGENPAL_DEV_MONOREPO_ROOT: z.string().optional(),

    // Standard Node vars — declared for consistency.
    DEBUG: z.string().optional(),
    NO_COLOR: z.string().optional(),
    CI: z.string().optional(),
    XDG_CONFIG_HOME: z.string().optional(),
  },
  runtimeEnv: process.env,
  emptyStringAsUndefined: true,
  skipValidation:
    process.env.SKIP_ENV_VALIDATION === 'true' || process.env.npm_lifecycle_event === 'lint',
});

export function getProcessEnv(): NodeJS.ProcessEnv {
  return process.env;
}
