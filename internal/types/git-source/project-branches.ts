/**
 * What the app (polling imported repositories) and git-server (pushes to
 * EigenPal Git) share to find new commits of a project and tell whether a
 * branch changes it.
 */
import { createHash } from 'node:crypto';
import { discoverAutomations } from './discovery';

/**
 * The project compiler's version. Equal versions turn equal sources into equal
 * bundles, so a promotion compares build digests only when the versions match
 * (the `EigenPal-Compiler` trailer). Bump it with
 * `packages/project-compiler/package.json` whenever a change can alter a
 * bundle, a compiled definition or the build digest. Here (not in the
 * compiler) so services that only ask for builds do not load the compiler.
 *
 * 1.1.0: definitions no longer carry the clone's origin (`source.repository`),
 * and the build digest leaves out the source commit (`buildDigest`). Builds
 * and checks of 1.0.0 keep their digests; every digest comparison is between
 * builds of one compiler version, so the two kinds are never compared.
 *
 * 1.2.0: an agent's `agent.json` no longer carries the compiling platform's
 * Bun, SDK and Zod versions (`toolchain`) or the hash of its intermediate
 * bundle (`bundleSha256`), so environments on different platform releases
 * give one project the same digest whenever the compiled agent is the same.
 *
 * 1.3.0: a workflow or agent is named by its own folder wherever it is
 * (`ops/triage/agent.ts` is `triage`, no longer `ops/triage`), which changes
 * the agent references a workflow bundle carries.
 *
 * 1.4.0: a module outside the project (the fallback SDK and its packages) is
 * named from a stable point (`@eigenpal/automations/...`,
 * `node_modules/<package>/...`) instead of its path from the build folder, so
 * the bundle no longer depends on where the checkout sits.
 *
 * 1.6.0: the build digest covers the compiled files only, not the compiler or
 * the SDK version (`buildDigest`).
 */
export const PROJECT_COMPILER_VERSION = '1.6.0';

/** The file that makes a folder a project. */
export const PROJECT_CONFIG_FILE = 'eigenpal.config.ts';

/**
 * EigenPal's own refs in a repository on EigenPal Git, outside `refs/heads/` so no clone lists them as
 * branches (`git branch -r` and Git hosting tools read only `refs/heads/`). They are still advertised, so
 * a fetch of one of their commits works.
 */
export const INTERNAL_REF_PREFIX = 'refs/eigenpal/';

/** Stored builds (a CLI deploy and server builds): `refs/eigenpal/builds/<sha256 of the manifest>`. */
export const BUILD_REF_PREFIX = `${INTERNAL_REF_PREFIX}builds/`;

/** CLI dev drafts (`eigenpal run`, `dev`, `eval` on local source): `refs/eigenpal/drafts/<user>-<hash>`. */
export const DRAFT_REF_PREFIX = `${INTERNAL_REF_PREFIX}drafts/`;

/** Where the 0.x agent builder's session branches go once EigenPal Git moves them off `refs/heads/`. */
export const LEGACY_BUILDER_REF_PREFIX = `${INTERNAL_REF_PREFIX}legacy-builder/`;

/**
 * Branches EigenPal itself pushed to a repository on EigenPal Git before its refs moved to
 * {@link INTERNAL_REF_PREFIX}: stored builds (`eigenpal-builds/...`) and dev drafts
 * (`eigenpal-dev/<user>`). EigenPal Git moves them to `refs/eigenpal/` when a repository is next
 * fetched (`git-server/src/internal-refs.ts`); until then they are still read and never built.
 */
export const INTERNAL_BRANCH_PREFIXES = ['eigenpal-builds/', 'eigenpal-dev/'] as const;

/**
 * Where each old internal branch moves: `eigenpal-builds/<x>` to `refs/eigenpal/builds/<x>`,
 * `eigenpal-dev/<x>` to `refs/eigenpal/drafts/<x>`, `builder/<agent>/<session>` to
 * `refs/eigenpal/legacy-builder/<agent>/<session>`. Null for any other branch.
 */
export function internalRefForLegacyBranch(branch: string): string | null {
  if (branch.startsWith('eigenpal-builds/') && branch.length > 'eigenpal-builds/'.length)
    return `${BUILD_REF_PREFIX}${branch.slice('eigenpal-builds/'.length)}`;
  if (branch.startsWith('eigenpal-dev/') && branch.length > 'eigenpal-dev/'.length)
    return `${DRAFT_REF_PREFIX}${branch.slice('eigenpal-dev/'.length)}`;
  if (LEGACY_BUILDER_BRANCH_PATTERN.test(branch))
    return `${LEGACY_BUILDER_REF_PREFIX}${branch.slice('builder/'.length)}`;
  return null;
}

/**
 * The 0.x agent builder's session branches, `builder/<agent>/<session>`, which the 1.0 migration
 * carried into each project's repository. They hold no project (no `eigenpal.config.ts`), so a preview
 * of one could only ever fail.
 */
export const LEGACY_BUILDER_BRANCH_PATTERN = /^builder\/[^/]+\/[^/]+$/;

/**
 * Whether EigenPal itself pushes `branch` (see {@link INTERNAL_BRANCH_PREFIXES}), or pushed it before
 * 1.0 ({@link LEGACY_BUILDER_BRANCH_PATTERN}).
 */
export function isInternalBranch(branch: string): boolean {
  return (
    INTERNAL_BRANCH_PREFIXES.some((prefix) => branch.startsWith(prefix)) ||
    LEGACY_BUILDER_BRANCH_PATTERN.test(branch)
  );
}

/**
 * Studio's personal branches, `eigenpal/<project>/<user-handle>`
 * (docs/STUDIO_EDITING.md): a person's unreleased drafts, never built or
 * previewed. `eigenpal/` is reserved for EigenPal (docs/WORKFLOWS_AS_CODE.md);
 * promotion request branches ({@link PROJECT_PROMOTION_BRANCH_PREFIX}) share the prefix.
 */
export const STUDIO_BRANCH_PREFIX = 'eigenpal/';

/**
 * Head branches of project promotion requests,
 * `eigenpal/promote/<project>/<full source commit>`, start with this.
 */
export const PROJECT_PROMOTION_BRANCH_PREFIX = `${STUDIO_BRANCH_PREFIX}promote/`;

/**
 * Head branches of the requests that set up where a project lives in later environments, when its
 * tracked branch takes changes only by request: `eigenpal/_setup/<project>`. The leading `_` is
 * never part of a project name (`PROJECT_SLUG_PATTERN`), so it never collides with a Studio
 * personal branch of a project named `setup`.
 */
export const PROJECT_SETUP_BRANCH_PREFIX = `${STUDIO_BRANCH_PREFIX}_setup/`;

/** The branch a setup request for `project` comes from (see {@link PROJECT_SETUP_BRANCH_PREFIX}). */
export const projectSetupBranch = (project: string): string =>
  `${PROJECT_SETUP_BRANCH_PREFIX}${project}`;

/**
 * Head branches of the requests EigenPal opens (and merges at once) for a dataset edit saved in
 * Studio on a protected branch, `eigenpal/dataset-<edit>`: never previewed or checked, since the
 * edit changes only the dataset.
 */
export const DATASET_EDIT_BRANCH_PREFIX = `${STUDIO_BRANCH_PREFIX}dataset-`;

/**
 * Whether `branch` is a Studio personal branch (see {@link STUDIO_BRANCH_PREFIX}):
 * exactly `eigenpal/<project>/<user-handle>`. The migration's review branch
 * (`eigenpal/migration-1.0.0`), promotion branches and setup branches are not.
 */
export function isStudioBranch(branch: string): boolean {
  if (
    !branch.startsWith(STUDIO_BRANCH_PREFIX) ||
    branch.startsWith(PROJECT_PROMOTION_BRANCH_PREFIX) ||
    branch.startsWith(PROJECT_SETUP_BRANCH_PREFIX)
  ) {
    return false;
  }
  const parts = branch.slice(STUDIO_BRANCH_PREFIX.length).split('/');
  return parts.length === 2 && parts.every((part) => part.length > 0);
}

/** `prefix/` for a project folder, '' for the repository root (`''`, `.` or `/`). */
export function folderPrefix(rootDirectory: string): string {
  const folder = rootDirectory
    .split('/')
    .filter((part) => part && part !== '.')
    .join('/');
  return folder ? `${folder}/` : '';
}

/**
 * A digest of the files under a project folder at one commit (paths relative
 * to the repository root, their blob ids and file modes), or null when the
 * folder holds no file. Two commits with the same digest hold the same
 * project, so a commit that changes nothing under the folder needs no build,
 * and a promotion's merge is told by it: a commit that only makes a file
 * executable (or a symbolic link) has another digest. A plain file
 * (`100644`, or no mode given) adds no mode, so digests of trees without
 * other modes stay what they were.
 */
export function projectFolderDigest(
  tree: ReadonlyArray<{ path: string; sha: string; mode?: string }>,
  rootDirectory: string
): string | null {
  const prefix = folderPrefix(rootDirectory);
  const entries = tree
    .filter((entry) => entry.path.startsWith(prefix))
    .map((entry) =>
      entry.mode && entry.mode !== '100644'
        ? `${entry.sha} ${entry.mode} ${entry.path}`
        : `${entry.sha} ${entry.path}`
    )
    .sort();
  if (entries.length === 0) return null;
  return createHash('sha256').update(entries.join('\n')).digest('hex');
}

/**
 * {@link projectFolderDigest} without the automations' dataset folders (`<automation>/dataset/`): what
 * a build reads. Two commits with the same code digest build the same thing, so a commit that only
 * changes datasets reuses the live build and only syncs the dataset (DATASETS_LFS_SPEC 13.13).
 */
export function projectCodeDigest(
  tree: ReadonlyArray<{ path: string; sha: string; mode?: string }>,
  rootDirectory: string
): string | null {
  const prefix = folderPrefix(rootDirectory);
  const inFolder = tree.filter((entry) => entry.path.startsWith(prefix));
  const datasetFolders = discoverAutomations(
    inFolder.map((entry) => entry.path.slice(prefix.length))
  ).automations.map((a) => `${prefix}${a.dir}/dataset/`);
  return projectFolderDigest(
    inFolder.filter((entry) => !datasetFolders.some((folder) => entry.path.startsWith(folder))),
    rootDirectory
  );
}

/**
 * The project folders in a repository tree: every folder holding an
 * `eigenpal.config.ts` ('' for the root), outermost only, because a project
 * cannot sit inside another project (the compiler rejects it; the inner
 * folder belongs to the outer project), and never inside node_modules.
 */
export function findProjectFolders(paths: ReadonlyArray<string>): string[] {
  const folders = paths
    .filter((path) => path === PROJECT_CONFIG_FILE || path.endsWith(`/${PROJECT_CONFIG_FILE}`))
    // A dependency's own config (a template package, say) is never a project.
    .filter((path) => !path.split('/').includes('node_modules'))
    .map((path) => path.slice(0, path.length - PROJECT_CONFIG_FILE.length).replace(/\/$/, ''))
    .sort((a, b) => a.length - b.length || a.localeCompare(b));
  const outermost: string[] = [];
  for (const folder of folders) {
    const inside = outermost.some((outer) => outer === '' || folder.startsWith(`${outer}/`));
    if (!inside && !outermost.includes(folder)) outermost.push(folder);
  }
  return outermost.sort();
}

/**
 * The preview key of a branch preview: one detached preview per project,
 * branch and workflow name, refreshed by every build of that branch. Pull
 * request previews (a CI deploy (0.x CLI)) use `<github|gitlab>:...#<n>`.
 */
export function branchPreviewKey(projectId: string, branch: string): string {
  return `branch:${projectId}:${branch}`;
}

/** The project and branch of a branch preview key, or null for any other key. */
export function parseBranchPreviewKey(key: string): { projectId: string; branch: string } | null {
  const match = /^branch:(prj_[A-Za-z0-9_-]+):(.+)$/.exec(key);
  return match ? { projectId: match[1]!, branch: match[2]! } : null;
}
