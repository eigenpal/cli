import { createHash } from 'node:crypto';
import { z } from 'zod';
import { CompiledAgentSnapshotSchema, type CompiledAgentSnapshot } from './agent-definition';
import {
  DottedPackageNameSchema,
  SOURCE_COMMIT_SHA_PATTERN,
  SOURCE_PACKAGE_SEGMENT_PATTERN,
  SourcePackagePathSchema,
  SourceVersionRefSchema,
  dottedPackageNameToPath,
} from './grammar';

/** An agent's folder in its project, such as `finance/triage`. Its last segment is the agent's name. */
export const AgentFolderSchema = z
  .string()
  .refine((folder) =>
    folder.split('/').every((segment) => SOURCE_PACKAGE_SEGMENT_PATTERN.test(segment))
  );

export const SourceLockPackageSchema: z.ZodType<SourceLockPackage> = z.lazy(() =>
  z.object({
    packagePath: SourcePackagePathSchema,
    folder: AgentFolderSchema.optional(),
    requestedRef: SourceVersionRefSchema,
    resolvedRef: z.string().min(1),
    resolvedTag: z.string().min(1).optional(),
    commit: z.string().regex(SOURCE_COMMIT_SHA_PATTERN),
    dependencies: z.array(SourceLockPackageSchema),
    compiledAgent: CompiledAgentSnapshotSchema.optional(),
    /** The lower turn limit of the invoke step that started this agent run. */
    maxTurns: z.number().int().positive().optional(),
  })
);

export type SourceLockPackage = {
  /** The identity: an agent is `agents/<name>` here wherever its folder is. */
  packagePath: z.infer<typeof SourcePackagePathSchema>;
  /** The agent's folder, when it is not `packagePath`. */
  folder?: string;
  requestedRef: z.infer<typeof SourceVersionRefSchema>;
  resolvedRef: string;
  resolvedTag?: string;
  commit: string;
  dependencies: SourceLockPackage[];
  compiledAgent?: CompiledAgentSnapshot;
  maxTurns?: number;
};

/** Where a locked agent is in its project's source. */
export const agentFolderOf = (root: Pick<SourceLockPackage, 'packagePath' | 'folder'>): string =>
  root.folder ?? root.packagePath;

export const SourceLockfileSchema = z.object({
  lockfileVersion: z.literal(1),
  eigenpalVersion: z.string().min(1),
  inputHash: z.string().min(1),
  root: SourceLockPackageSchema,
});

export type SourceLockfile = z.infer<typeof SourceLockfileSchema>;

export function parseSourcePackageRef(input: string): {
  packagePath: z.infer<typeof SourcePackagePathSchema>;
  ref: z.infer<typeof SourceVersionRefSchema>;
} {
  const [rawPackage, rawRef, extra] = input.split('@');
  if (!rawPackage || extra !== undefined) {
    throw new Error('Package ref must be <package>[@latest|main|version|range|commit].');
  }
  const packagePath = rawPackage.includes('/')
    ? SourcePackagePathSchema.parse(rawPackage)
    : dottedPackageNameToPath(DottedPackageNameSchema.parse(rawPackage));
  return {
    packagePath,
    ref: SourceVersionRefSchema.parse(rawRef || 'latest'),
  };
}

export function sourceLockfileInputHash(input: unknown): string {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}
