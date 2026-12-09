import { z } from 'zod';
import {
  isPreviewVersionRef,
  isVersionRowId,
  parseWorkflowVersionSelector,
  versionSelectorProblem,
} from './workflow-version-selector';

export const SOURCE_PACKAGE_SEGMENT_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;
export const SOURCE_COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/;
export const SOURCE_SEMVER_PATTERN = /^[0-9]+\.[0-9]+\.[0-9]+$/;
export const SOURCE_VERSION_RANGE_PATTERN = /^[0-9]+(?:\.[0-9]+)?\.(?:x|\*)$/;

export const SourcePackageSegmentSchema = z
  .string()
  .regex(SOURCE_PACKAGE_SEGMENT_PATTERN, 'Use lowercase letters, numbers, dashes, and underscores');

export const SourcePackageTypeSchema = z.enum(['agents', 'workflows', 'resources', 'evaluators']);
export type SourcePackageType = z.infer<typeof SourcePackageTypeSchema>;

export const SourcePackagePathSchema = z.string().superRefine((value, ctx) => {
  const parts = value.split('/');
  if (parts.length < 2) {
    ctx.addIssue({
      code: 'custom',
      message: 'Package path must include a root and at least one segment',
    });
    return;
  }
  if (!SourcePackageTypeSchema.safeParse(parts[0]).success) {
    ctx.addIssue({ code: 'custom', message: `Invalid package root: ${parts[0]}` });
  }
  for (const segment of parts.slice(1)) {
    if (!SourcePackageSegmentSchema.safeParse(segment).success) {
      ctx.addIssue({ code: 'custom', message: `Invalid package segment: ${segment}` });
    }
  }
});
export type SourcePackagePath = z.infer<typeof SourcePackagePathSchema>;

export const DottedPackageNameSchema = z.string().superRefine((value, ctx) => {
  const parts = value.split('.');
  if (parts.length < 2) {
    ctx.addIssue({
      code: 'custom',
      message: 'Dotted package name must include a root and at least one segment',
    });
    return;
  }
  if (!SourcePackageTypeSchema.safeParse(parts[0]).success) {
    ctx.addIssue({ code: 'custom', message: `Invalid package root: ${parts[0]}` });
  }
  for (const segment of parts.slice(1)) {
    if (!SourcePackageSegmentSchema.safeParse(segment).success) {
      ctx.addIssue({ code: 'custom', message: `Invalid package segment: ${segment}` });
    }
  }
});
export type DottedPackageName = z.infer<typeof DottedPackageNameSchema>;

/**
 * A stored agent source ref (lockfiles, execution rows, experiments): `latest`
 * or `main` (the live source), `X.Y.Z`, a range, or a 40-character commit. What
 * a caller may send for a new run is {@link RunVersionSchema}.
 */
export const SourceVersionRefSchema = z.string().superRefine((value, ctx) => {
  if (value === 'latest' || value === 'main' || parseWorkflowVersionSelector(value)) return;
  ctx.addIssue({
    code: 'custom',
    message: 'Use latest, X.Y.Z, a range (2, ^2, ~2.1, >=1 <3), or a 40-character commit SHA',
  });
});
export type SourceVersionRef = z.infer<typeof SourceVersionRefSchema>;

/**
 * A workflow version as a stored 0.x definition names it (the YAML
 * `action.invoke` step, experiments): the run grammar plus `latest` and version
 * row ids. Not accepted for new runs.
 */
export const StoredWorkflowVersionRefSchema = z.string().superRefine((value, ctx) => {
  if (value === 'latest' || isVersionRowId(value) || parseWorkflowVersionSelector(value)) return;
  ctx.addIssue({ code: 'custom', message: versionSelectorProblem(value) });
});
export type StoredWorkflowVersionRef = z.infer<typeof StoredWorkflowVersionRefSchema>;

/**
 * Old per-package tags (`agents.<name>@X.Y.Z`, `workflows.<name>@X.Y.Z`),
 * read only to resolve versions from before project releases. A release is
 * now a project tag (`v1.4.0`, `<folder>/v1.4.0`): see `project-release.ts`.
 */
export const ReleaseTagSchema = z.string().superRefine((value, ctx) => {
  const [name, version, extra] = value.split('@');
  if (!name || !version || extra !== undefined) {
    ctx.addIssue({ code: 'custom', message: 'Release tags must be <package>@<X.Y.Z>' });
    return;
  }
  if (!DottedPackageNameSchema.safeParse(name).success) {
    ctx.addIssue({ code: 'custom', message: `Invalid package name: ${name}` });
  }
  if (!SOURCE_SEMVER_PATTERN.test(version)) {
    ctx.addIssue({ code: 'custom', message: `Invalid release version: ${version}` });
  }
});
export type ReleaseTag = z.infer<typeof ReleaseTagSchema>;

export const AutomationTargetSchema = z.string().superRefine((value, ctx) => {
  const [target, ref, extra] = value.split('@');
  if (!target || extra !== undefined) {
    ctx.addIssue({ code: 'custom', message: 'Automation target must be <package>[@ref]' });
    return;
  }
  if (!DottedPackageNameSchema.safeParse(target).success) {
    ctx.addIssue({ code: 'custom', message: `Invalid automation target: ${target}` });
  }
  const root = target.split('.')[0];
  const refSchema =
    root === 'workflows'
      ? z.union([SourceVersionRefSchema, StoredWorkflowVersionRefSchema])
      : SourceVersionRefSchema;
  if (ref && !refSchema.safeParse(ref).success) {
    ctx.addIssue({ code: 'custom', message: `Invalid automation ref: ${ref}` });
  }
});
export type AutomationTarget = z.infer<typeof AutomationTargetSchema>;

/** The version a new run asks for. One grammar for workflows and agents; `live` is the default. */
export const RUN_VERSION_LIVE = 'live';
export const RunVersionSchema = z.string().superRefine((value, ctx) => {
  if (parseWorkflowVersionSelector(value)) return;
  ctx.addIssue({ code: 'custom', message: versionSelectorProblem(value) });
});

/**
 * The version a new run starts: {@link RunVersionSchema}, or a preview build of the project (a branch it
 * previews, or a commit of the build it previews now, short or full). Only a run start and an eval name a
 * preview; a rerun and an `.invoke` pin do not.
 */
export const RunStartVersionSchema = z.string().superRefine((value, ctx) => {
  if (parseWorkflowVersionSelector(value) || isPreviewVersionRef(value)) return;
  ctx.addIssue({ code: 'custom', message: versionSelectorProblem(value) });
});

const RUN_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/** Why a string is not a bare automation name, naming the new form; null when it is one. */
export function automationNameProblem(name: string): string | null {
  const prefixed = /^(?:workflows|agents)\.(.+)$/.exec(name);
  if (prefixed)
    return `"${name}" has a kind prefix. Name the automation alone: "${prefixed[1]}". Its project goes in project.`;
  if (name.includes('@')) return `"${name}" carries a version. Send the version in version.`;
  if (!RUN_NAME_PATTERN.test(name))
    return `"${name}" is not an automation name. Use the bare name (letters, numbers, dashes and underscores); its project goes in project.`;
  return null;
}

export const RunAutomationNameSchema = z.string().superRefine((value, ctx) => {
  const problem = automationNameProblem(value);
  if (problem) ctx.addIssue({ code: 'custom', message: problem });
});

/** One automation to run: which project, which automation, which version. */
export interface RunAddress {
  /** Project slug. Omitted where it is implied (a project folder, a project key). */
  project?: string;
  automation: string;
  /** Omitted: `live`. */
  version?: string;
}

/**
 * The string form of a {@link RunAddress}, for the CLI and `.invoke`:
 * `<project>/<automation>@<version>`, with project and version optional.
 * Throws with the reason when the text is not one.
 */
export function parseRunAddress(text: string): RunAddress {
  const at = text.indexOf('@');
  const path = at < 0 ? text : text.slice(0, at);
  const version = at < 0 ? undefined : text.slice(at + 1);
  const parts = path.split('/');
  if (parts.length > 2 || parts.some((part) => !part))
    throw new Error(`"${text}" is not a run address. Use <project>/<automation>@<version>.`);
  const [project, automation] = parts.length === 2 ? parts : [undefined, parts[0]!];
  const nameProblem = automationNameProblem(automation!);
  if (nameProblem) throw new Error(nameProblem);
  if (version !== undefined && !parseWorkflowVersionSelector(version))
    throw new Error(versionSelectorProblem(version));
  return {
    ...(project ? { project } : {}),
    automation: automation!,
    ...(version !== undefined ? { version } : {}),
  };
}

/** Inverse of {@link parseRunAddress}; `live` is left out. */
export function formatRunAddress(address: RunAddress): string {
  const name = address.project ? `${address.project}/${address.automation}` : address.automation;
  const version = address.version;
  return version && version !== RUN_VERSION_LIVE ? `${name}@${version}` : name;
}

/** The JSON body of `POST /api/v1/runs`; `live` is left out. */
export function runStartBody(
  address: RunAddress,
  input: Record<string, unknown> = {}
): { project?: string; automation: string; version?: string; input: Record<string, unknown> } {
  const { project, automation, version } = address;
  return {
    ...(project ? { project } : {}),
    automation,
    ...(version && version !== RUN_VERSION_LIVE ? { version } : {}),
    input,
  };
}

export function parseAutomationTarget(target: AutomationTarget): {
  packageName: DottedPackageName;
  packagePath: SourcePackagePath;
  type: SourcePackageType;
  slug: string;
  ref: SourceVersionRef | StoredWorkflowVersionRef;
} {
  const parsed = AutomationTargetSchema.parse(target);
  const [rawPackageName, rawRef] = parsed.split('@') as [DottedPackageName, string | undefined];
  const packagePath = dottedPackageNameToPath(rawPackageName);
  const [type, ...slugParts] = packagePath.split('/') as [SourcePackageType, ...string[]];
  const ref = rawRef ?? 'latest';
  return {
    packageName: DottedPackageNameSchema.parse(rawPackageName),
    packagePath,
    type,
    slug: slugParts.join('/'),
    ref:
      type === 'workflows'
        ? StoredWorkflowVersionRefSchema.parse(ref)
        : SourceVersionRefSchema.parse(ref),
  };
}

export function pathToDottedPackageName(path: SourcePackagePath): DottedPackageName {
  const parsed = SourcePackagePathSchema.parse(path);
  return DottedPackageNameSchema.parse(parsed.split('/').join('.'));
}

export function dottedPackageNameToPath(name: DottedPackageName): SourcePackagePath {
  const parsed = DottedPackageNameSchema.parse(name);
  return SourcePackagePathSchema.parse(parsed.split('.').join('/'));
}

export function formatReleaseTag(name: DottedPackageName, version: string): ReleaseTag {
  return ReleaseTagSchema.parse(`${DottedPackageNameSchema.parse(name)}@${version}`);
}

export function parseReleaseTag(tag: ReleaseTag): {
  packageName: DottedPackageName;
  packagePath: SourcePackagePath;
  version: string;
} {
  const parsed = ReleaseTagSchema.parse(tag);
  const [packageName, version] = parsed.split('@') as [DottedPackageName, string];
  return {
    packageName: DottedPackageNameSchema.parse(packageName),
    packagePath: dottedPackageNameToPath(packageName),
    version,
  };
}

export type HostedSourceExportPathInput = {
  gitRepositoryPath: string;
  ref: string;
  packagePath: SourcePackagePath;
};

export function formatHostedSourceExportPath({
  gitRepositoryPath,
  ref,
  packagePath,
}: HostedSourceExportPathInput): string {
  const parsedPackagePath = SourcePackagePathSchema.parse(packagePath);
  if (!gitRepositoryPath.trim()) {
    throw new Error('gitRepositoryPath is required');
  }
  if (!ref.trim()) {
    throw new Error('ref is required');
  }
  return `/export/orgs/${encodeURIComponent(gitRepositoryPath)}/${encodeURIComponent(ref)}/${parsedPackagePath}`;
}
