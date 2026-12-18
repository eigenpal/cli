/** The stored manifest of an agent, and the root manifest of an organization's source repository. */
import { z } from 'zod';
import { AutomationTriggersSchema } from '../automation/trigger-schema';
import { ReasoningEffortSchema } from '../client/ai-client';
import { SOURCE_PACKAGE_SEGMENT_PATTERN } from './grammar';
import { INSTRUCTIONS_MAX_CHARS } from './project-files';

export const RootSourceManifestSchema = z
  .object({
    schemaVersion: z.literal(1),
    eigenpalVersion: z.string().min(1),
  })
  .strict();
export type RootSourceManifest = z.infer<typeof RootSourceManifestSchema>;

const agentFilesystemOptionsSchema = z
  .strictObject({
    cwd: z
      .string()
      .max(512)
      .refine(
        (value) => value === '.' || safePath(value),
        'Use a repository-relative directory without traversal'
      )
      .nullable()
      .optional(),
    files: z
      .record(z.string().refine(safePath, 'Use a safe relative file path'), z.string())
      .optional(),
    packages: z
      .strictObject({
        python: z
          .record(
            z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/),
            z.string().regex(/^[0-9]+(?:\.[0-9]+){1,3}$/)
          )
          .optional(),
        npm: z
          .record(
            z.string().regex(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/),
            z.string().regex(/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/)
          )
          .optional(),
      })
      .optional(),
    /** The variables the agent's shell reads; the worker writes only these to its env. */
    env: z
      .array(z.string().regex(/^[A-Z_][A-Z0-9_]*$/))
      .max(100)
      .optional(),
  })
  .superRefine((value, context) => {
    const files = Object.entries(value.files ?? {});
    if (
      files.length > 100 ||
      files.reduce((total, [path, text]) => total + utf8Length(path + text), 0) > 256 * 1024
    )
      context.addIssue({
        code: 'custom',
        message: 'Workspace files allow at most 100 files and 256 KiB total',
      });
    if (
      Object.keys(value.packages?.python ?? {}).length +
        Object.keys(value.packages?.npm ?? {}).length >
      32
    )
      context.addIssue({
        code: 'custom',
        message: 'Workspace allows at most 32 additional packages',
      });
  });

// No host globals: the public SDK also runs inside the isolated source compiler.
function utf8Length(value: string): number {
  let bytes = 0;
  for (const character of value) {
    const code = character.codePointAt(0)!;
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
  }
  return bytes;
}

function safePath(value: string): boolean {
  return (
    value.length <= 512 &&
    /^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(value) &&
    !value
      .split('/')
      .some((part) =>
        ['.', '..', '.git', '.eigenpal', 'node_modules', 'eigenpal_modules'].includes(part)
      )
  );
}

/**
 * What the app reads about a compiled agent: `createAgent`'s options under the same names, with the
 * defaults filled in (SDK `CompiledAgent.manifest`). A workflow's manifest uses the same names.
 */
export const AgentPackageManifestSchema = z
  .strictObject({
    /** The agent's name: its folder's name, set by the project build. Absent before that. */
    name: z.string().regex(SOURCE_PACKAGE_SEGMENT_PATTERN).optional(),
    description: z.string().optional(),
    model: z.string().optional(),
    reasoningEffort: ReasoningEffortSchema.optional(),
    instructions: z.string().min(1).max(INSTRUCTIONS_MAX_CHARS).optional(),
    filesystem: z.boolean(),
    workspace: agentFilesystemOptionsSchema.optional(),
    maxTurns: z.number().int().positive().safe().optional(),
    /** The whole run's limit, in milliseconds. */
    timeout: z.number().int().positive().safe().optional(),
    maxCredits: z.number().positive().finite().optional(),
    /** Retries of the whole run, from the start. */
    retry: z
      .union([
        z.enum(['never', 'automatic']),
        z.strictObject({ maxAttempts: z.number().int().min(1).max(10) }),
      ])
      .optional(),
    /** The project's verification queue its reviews go to. The author fixes it; no tool argument names one. */
    reviewQueue: z.string().max(200).regex(SOURCE_PACKAGE_SEGMENT_PATTERN).optional(),
    triggers: AutomationTriggersSchema,
    enabled: z.boolean(),
  })
  .refine((manifest) => manifest.workspace === undefined || manifest.filesystem, {
    path: ['workspace'],
    message: 'Workspace requires filesystem capability',
  });
export type AgentPackageManifest = z.infer<typeof AgentPackageManifestSchema>;
