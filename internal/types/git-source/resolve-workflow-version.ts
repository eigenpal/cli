import { isDevDraftVersion } from '../workflow/version-label';
import {
  isVersionRowId,
  maxSatisfyingWorkflowVersion,
  parseWorkflowVersionSelector,
  versionSelectorProblem,
} from './workflow-version-selector';

/** The fields of a workflow version row the resolver reads. */
export interface WorkflowVersionRowLike {
  id: string;
  workflowId: string;
}

/** The project release a selector resolved through. */
export interface ResolvedProjectRelease {
  id: string;
  version: string;
  /**
   * The release's project build: a run pinned to the release starts on it, so its agents, child workflows
   * and project files are the release's, also for a workflow whose row an older build wrote.
   */
  projectBuildId?: string;
}

/**
 * A release of the workflow's project looked up by number: the release, and
 * the workflow's version row in its build (`row` undefined when the release
 * does not hold the workflow).
 */
export interface ProjectReleaseMatch<Row> {
  release: ResolvedProjectRelease;
  row: Row | undefined;
}

/**
 * Versions are per project since 1.0.0 (PROJECT_RELEASES_SPEC, amendment
 * "clean break"): a number names a project release, never an old
 * per-workflow version. The message of the 400 `version_scheme_changed`.
 */
export const VERSION_SCHEME_CHANGED_MESSAGE =
  'Versions are per project since 1.0.0; use a project release like 1.0.0, a range of releases like ^1, or live.';

/**
 * The same answer for a project with no release yet: its organization has not
 * moved to 1.0, so there is no project release to name.
 */
export const VERSION_SCHEME_PENDING_MESSAGE =
  'Versions become per project when your organization moves to EigenPal 1.0; until then, use live.';

/** The `version_scheme_changed` message, by whether the project has any release yet. */
export function versionSchemeMessage(hasReleases: boolean): string {
  return hasReleases ? VERSION_SCHEME_CHANGED_MESSAGE : VERSION_SCHEME_PENDING_MESSAGE;
}

/**
 * Lookups the resolver needs; `createWorkflowsRepo` from `@eigenpal/db`
 * satisfies it. Kept structural so this stays pure and importable by the
 * app, the worker engine and the headless runtime alike.
 */
export interface WorkflowVersionLookup<Row extends WorkflowVersionRowLike> {
  findCurrentVersion(workflowId: string): Promise<Row | undefined>;
  findVersionById(id: string): Promise<Row | undefined>;
  /** The workflow's version in the build of this commit of its project, whether or not the commit changed it. */
  findVersionByCommit?(workflowId: string, commit: string): Promise<Row | undefined>;
  /**
   * The row carrying label `version`. Read only for a dev draft version
   * (`0.0.<ms>`, `isDevDraftVersion`) that `eigenpal run` / `eigenpal dev`
   * uploaded; an old per-workflow number never comes here.
   */
  findVersionByNumber(workflowId: string, version: string): Promise<Row | undefined>;
  /**
   * Release `version` of the workflow's project (withdrawn ones included), or
   * null when the project has no such release.
   */
  findReleaseVersion(workflowId: string, version: string): Promise<ProjectReleaseMatch<Row> | null>;
  /** Numbers of the project's releases that are not withdrawn. */
  listReleaseVersions(workflowId: string): Promise<string[]>;
  /**
   * The old per-workflow version labels of the workflow's rows (from before
   * project releases, or written by a pin-mode receiver). Never resolved:
   * only read, after a number missed every release, to answer
   * `version_scheme_changed` instead of `not_found`.
   */
  listOldVersionLabels?(workflowId: string): Promise<string[]>;
}

export type WorkflowVersionFailureReason =
  'invalid' | 'no_current' | 'no_match' | 'not_found' | 'not_in_release' | 'version_scheme_changed';

export type WorkflowVersionResolution<Row extends WorkflowVersionRowLike = WorkflowVersionRowLike> =
  | {
      ok: true;
      version: Row;
      /** The project release the selector named or matched; absent for `live` and commits. */
      release?: ResolvedProjectRelease;
    }
  | {
      ok: false;
      /**
       * - `invalid`: the selector is not valid grammar (400).
       * - `no_current`: `live` on a workflow with no current version (400).
       * - `no_match`: a valid range no release satisfies (404).
       * - `not_found`: an exact number or commit that names nothing for
       *   this workflow (404).
       * - `not_in_release`: the release the selector names does not hold the
       *   workflow (404). A range never falls back to a lower release.
       * - `version_scheme_changed`: the number or range misses every release
       *   but names an old per-workflow version (400). Old numbers are not
       *   selectable; reruns by run id still reach their rows.
       */
      reason: WorkflowVersionFailureReason;
      message: string;
    };

/**
 * The shared selection rule of workflows and agents (spec "Selectors"):
 *
 * - exact `X.Y.Z`: the project release of that number (withdrawn included).
 * - range: the highest release that is not withdrawn, then as exact. When
 *   that release does not hold the automation, `not_in_release`: never a
 *   lower release, so two calls with one selector into one project run the
 *   same commit.
 *
 * `oldLabels`, when given, only turns a miss into `version_scheme_changed`.
 */
interface ReleaseSelection<Target> {
  findRelease(
    version: string
  ): Promise<{ release: ResolvedProjectRelease; target: Target | undefined } | null>;
  listReleases(): Promise<string[]>;
  oldLabels?(): Promise<string[]>;
  projectClosed?: boolean;
}

export interface VersionSelectorOptions {
  /**
   * The caller cannot open the automation's project: a release without the automation is refused in the
   * words of one that does not exist, and no message says whether the project has releases. A range that
   * picks such a release is refused too, never resolved lower, so that one stopped resolving can still be seen.
   */
  projectClosed?: boolean;
}

type Selected<Target> =
  | { ok: true; target: Target; release: ResolvedProjectRelease }
  | {
      ok: false;
      reason: 'no_match' | 'not_found' | 'not_in_release' | 'version_scheme_changed';
      message: string;
    };

async function schemeChanged<Target>(lookup: ReleaseSelection<Target>): Promise<Selected<Target>> {
  return {
    ok: false,
    reason: 'version_scheme_changed',
    message: versionSchemeMessage(lookup.projectClosed || (await lookup.listReleases()).length > 0),
  };
}

async function selectExact<Target>(
  lookup: ReleaseSelection<Target>,
  version: string,
  name: string
): Promise<Selected<Target>> {
  const release = await lookup.findRelease(version);
  if (release && (release.target || !lookup.projectClosed)) {
    return release.target
      ? { ok: true, target: release.target, release: release.release }
      : {
          ok: false,
          reason: 'not_in_release',
          message: `${name} is not part of release ${version}`,
        };
  }
  if (lookup.oldLabels && (await lookup.oldLabels()).includes(version))
    return schemeChanged(lookup);
  return { ok: false, reason: 'not_found', message: 'Version not found' };
}

async function selectRange<Target>(
  lookup: ReleaseSelection<Target>,
  range: string,
  name: string
): Promise<Selected<Target>> {
  const match = maxSatisfyingWorkflowVersion(await lookup.listReleases(), range);
  if (match) {
    const selected = await selectExact(lookup, match, name);
    if (selected.ok || !lookup.projectClosed) return selected;
  }
  if (lookup.oldLabels && maxSatisfyingWorkflowVersion(await lookup.oldLabels(), range))
    return schemeChanged(lookup);
  return { ok: false, reason: 'no_match', message: `No version matches ${range}` };
}

/**
 * The one resolver every workflow version selector goes through: API v1
 * runs, the legacy run route, reruns, the OpenAPI scope and invoke-workflow
 * steps (save-time validation and the worker). `workflowId` must already be
 * a workflow the caller passed access checks for; this only picks the row,
 * and never returns a row from another workflow.
 *
 * Rules:
 * - `live` -> the current version (what is live).
 * - exact `X.Y.Z` -> release `X.Y.Z` of the workflow's project: its build's
 *   row for the workflow. A dev draft version (`0.0.<ms>`) is that draft row.
 * - range -> the highest of the project's releases that are not withdrawn,
 *   then as exact.
 * - commit -> the workflow as the build of that commit holds it, also when the commit did not change it.
 *
 * Old per-workflow numbers never resolve: a number or range that misses
 * every release but names an old label answers `version_scheme_changed`.
 */
export async function resolveWorkflowVersionSelector<Row extends WorkflowVersionRowLike>(
  repo: WorkflowVersionLookup<Row>,
  workflowId: string,
  raw: string,
  options: VersionSelectorOptions = {}
): Promise<WorkflowVersionResolution<Row>> {
  const selector = parseWorkflowVersionSelector(raw);
  const sameWorkflow = (row: Row | undefined) =>
    row && row.workflowId === workflowId ? row : undefined;

  if (!selector) {
    return {
      ok: false,
      reason: 'invalid',
      message: versionSelectorProblem(raw),
    };
  }

  const selection: ReleaseSelection<Row> = {
    ...options,
    findRelease: async (version) => {
      const found = await repo.findReleaseVersion(workflowId, version);
      return found ? { release: found.release, target: sameWorkflow(found.row) } : null;
    },
    listReleases: () => repo.listReleaseVersions(workflowId),
    ...(repo.listOldVersionLabels
      ? { oldLabels: () => repo.listOldVersionLabels!(workflowId) }
      : {}),
  };
  const done = (selected: Selected<Row>): WorkflowVersionResolution<Row> =>
    selected.ok ? { ok: true, version: selected.target, release: selected.release } : selected;

  switch (selector.kind) {
    case 'live': {
      const current = sameWorkflow(await repo.findCurrentVersion(workflowId));
      return current
        ? { ok: true, version: current }
        : { ok: false, reason: 'no_current', message: 'No current version found for workflow' };
    }
    case 'exact': {
      // A dev draft is a label on a draft workflow, never a release (releases start at 0.1.0).
      if (isDevDraftVersion(selector.version)) {
        const draft = sameWorkflow(await repo.findVersionByNumber(workflowId, selector.version));
        return draft
          ? { ok: true, version: draft }
          : { ok: false, reason: 'not_found', message: 'Version not found' };
      }
      return done(await selectExact(selection, selector.version, 'The workflow'));
    }
    case 'commit': {
      const row = sameWorkflow(await repo.findVersionByCommit?.(workflowId, selector.commit));
      return row
        ? { ok: true, version: row }
        : { ok: false, reason: 'not_found', message: 'Version not found' };
    }
    case 'range':
      return done(await selectRange(selection, selector.range, 'The workflow'));
  }
}

/**
 * {@link resolveWorkflowVersionSelector} for a version a stored 0.x definition
 * or an old run names: also `latest` (what is live) and a version row id. Never
 * for what a caller asks of a new run.
 */
export async function resolveStoredWorkflowVersion<Row extends WorkflowVersionRowLike>(
  repo: WorkflowVersionLookup<Row>,
  workflowId: string,
  raw: string,
  options: VersionSelectorOptions = {}
): Promise<WorkflowVersionResolution<Row>> {
  const value = raw.trim();
  if (isVersionRowId(value)) {
    const row = await repo.findVersionById(value);
    return row && row.workflowId === workflowId
      ? { ok: true, version: row }
      : { ok: false, reason: 'not_found', message: 'Version not found' };
  }
  return resolveWorkflowVersionSelector(
    repo,
    workflowId,
    value === 'latest' ? 'live' : value,
    options
  );
}

/**
 * Lookups for an agent of one project. An agent version is a source commit:
 * the publication commit of a release's build. Old `agents.<slug>@X.Y.Z`
 * tags are not versions any more.
 */
export interface AgentVersionLookup {
  /** The agent's live source commit, or undefined when it has none. */
  currentCommit(): Promise<string | undefined>;
  /**
   * Release `version` of the agent's project (withdrawn included): the
   * agent's commit in its build (undefined when the build does not hold the
   * agent), or null when there is no such release.
   */
  findRelease(
    version: string
  ): Promise<{ release: ResolvedProjectRelease; commit: string | undefined } | null>;
  /** Numbers of the project's releases that are not withdrawn. */
  listReleases(): Promise<string[]>;
  /** Whether a build of the agent's project owns this commit. */
  ownsCommit(commit: string): Promise<boolean>;
}

export type AgentVersionResolution =
  | { ok: true; commit: string; release?: ResolvedProjectRelease }
  | { ok: false; reason: WorkflowVersionFailureReason; message: string };

/**
 * The agent counterpart of {@link resolveWorkflowVersionSelector}: the same
 * grammar and rules, with a commit in place of a row id. `live` is the live
 * source commit.
 */
export async function resolveAgentVersionSelector(
  lookup: AgentVersionLookup,
  raw: string,
  name = 'The agent',
  options: VersionSelectorOptions = {}
): Promise<AgentVersionResolution> {
  const selector = parseWorkflowVersionSelector(raw);
  if (!selector) return { ok: false, reason: 'invalid', message: versionSelectorProblem(raw) };
  if (selector.kind === 'commit') {
    return (await lookup.ownsCommit(selector.commit))
      ? { ok: true, commit: selector.commit }
      : { ok: false, reason: 'not_found', message: 'Version not found' };
  }
  if (selector.kind === 'live') {
    const commit = await lookup.currentCommit();
    return commit
      ? { ok: true, commit }
      : { ok: false, reason: 'no_current', message: 'The agent has no live version' };
  }
  const selection: ReleaseSelection<string> = {
    ...options,
    findRelease: async (version) => {
      const found = await lookup.findRelease(version);
      return found ? { release: found.release, target: found.commit } : null;
    },
    listReleases: () => lookup.listReleases(),
  };
  const selected =
    selector.kind === 'exact'
      ? await selectExact(selection, selector.version, name)
      : await selectRange(selection, selector.range, name);
  return selected.ok ? { ok: true, commit: selected.target, release: selected.release } : selected;
}
