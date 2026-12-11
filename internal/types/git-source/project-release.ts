import compare from 'semver/functions/compare';
import inc from 'semver/functions/inc';
import parse from 'semver/functions/parse';

/**
 * Project releases: one Git tag on one commit of a project names one build,
 * and its number is the version of every workflow and agent of the project.
 *
 * - Tag of a project at the repository root: `v1.4.0`.
 * - Tag of a project in a folder (`apps/retail`): `apps/retail/v1.4.0`.
 *
 * The number is `X.Y.Z` (three numbers, no leading zeros, no prerelease).
 * Old per-package tags (`workflows.invoice@1.2.0`, `agents.x@3.0.0`) contain
 * `@`, so they never read as a project release. Promotion's tag helpers
 * (`lib/promotion/project-record.ts`) build on this module.
 */

/**
 * A new project's first release, and the lowest number any release can have: 0.x releases are
 * the project's way to production, and 1.0.0 conventionally names its first version in
 * production. Only a naming convention: nothing requires 1.0.0 to deploy anywhere. 0.0.x stays
 * out of reach, so a release never reads as a dev draft label (`0.0.<ms>`).
 */
export const NEW_PROJECT_FIRST_RELEASE_VERSION = '0.1.0';

/**
 * The first release of a project converted from EigenPal 0.25 (migration 0018): its workflows
 * were already in production, so it starts at 1.0.0, or above its old pins
 * ({@link firstReleaseVersionAbove}). Changing it changes the converter's output.
 */
export const CONVERTED_PROJECT_FIRST_RELEASE_VERSION = '1.0.0';

/** A project release number: `X.Y.Z`, no leading zeros, no prerelease. */
export const PROJECT_RELEASE_VERSION_PATTERN =
  /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/;

export const PROJECT_RELEASE_BUMPS = ['patch', 'minor', 'major'] as const;
export type ProjectReleaseBump = (typeof PROJECT_RELEASE_BUMPS)[number];

/**
 * The first release number of a project whose callers may still name its old per-workflow numbers (an
 * installation that promoted with pins): one major above the highest of them, so no old number, and no
 * range over one, ever matches a release. `labels` are those of every workflow of the project, in the
 * environment where releases are made: a pin of any environment names one of them.
 * {@link CONVERTED_PROJECT_FIRST_RELEASE_VERSION} (1.0.0) without any.
 */
export function firstReleaseVersionAbove(labels: ReadonlyArray<string | null>): string {
  const highest = Math.max(0, ...labels.map((label) => parse(label ?? '')?.major ?? 0));
  return highest ? `${highest + 1}.0.0` : CONVERTED_PROJECT_FIRST_RELEASE_VERSION;
}

export function isProjectReleaseVersion(value: string): boolean {
  return PROJECT_RELEASE_VERSION_PATTERN.test(value);
}

const trimFolder = (path: string) => path.replace(/^\/+|\/+$/g, '');

/** What every release tag of the project starts with: `''` at the root, `apps/retail/` in a folder. */
export function projectReleaseTagPrefix(rootDirectory: string): string {
  const folder = trimFolder(rootDirectory);
  return folder ? `${folder}/` : '';
}

/** The tag of release `version` of the project in `rootDirectory`. Throws on a malformed number. */
export function formatProjectReleaseTag(rootDirectory: string, version: string): string {
  if (!isProjectReleaseVersion(version))
    throw new Error(`Invalid release version "${version}": use X.Y.Z, for example 1.4.0.`);
  return `${projectReleaseTagPrefix(rootDirectory)}v${version}`;
}

/**
 * The release number a tag names for the project in `rootDirectory`, or null
 * when it is not one of that project's release tags (another project's tag,
 * an old per-package tag, a tag of another shape such as `v1.4` or
 * `release-2`). A tag of a project in a subfolder never reads as a release of
 * the parent folder's project: after the parent's prefix it still holds a `/`.
 */
export function parseProjectReleaseTag(rootDirectory: string, tag: string): string | null {
  const prefix = projectReleaseTagPrefix(rootDirectory);
  if (!tag.startsWith(prefix)) return null;
  const rest = tag.slice(prefix.length);
  if (!rest.startsWith('v')) return null;
  const version = rest.slice(1);
  return isProjectReleaseVersion(version) ? version : null;
}

export type NextReleaseVersion =
  | { ok: true; version: string }
  | {
      ok: false;
      /**
       * - `invalid`: neither a bump word nor `X.Y.Z`.
       * - `taken`: that number was released before (a number is never reused).
       * - `not_higher`: not higher than the newest release.
       */
      reason: 'invalid' | 'taken' | 'not_higher';
      message: string;
    };

/**
 * The number of the next release. `requested` is a bump word, counted from the
 * newest release (`existing`, withdrawn ones included: numbers are never
 * reused), or an exact `X.Y.Z`. Without any release yet, a bump word gives
 * 0.1.0 ({@link NEW_PROJECT_FIRST_RELEASE_VERSION}); bumps follow semver from
 * there (0.1.0: patch 0.1.1, minor 0.2.0, major 1.0.0). Every number is higher
 * than every release made before and at least 0.1.0.
 */
export function nextReleaseVersion(
  existing: readonly string[],
  requested: ProjectReleaseBump | string
): NextReleaseVersion {
  const released = existing.filter(isProjectReleaseVersion).sort(compare);
  const newest = released.at(-1) ?? null;
  if ((PROJECT_RELEASE_BUMPS as readonly string[]).includes(requested)) {
    if (!newest) return { ok: true, version: NEW_PROJECT_FIRST_RELEASE_VERSION };
    return { ok: true, version: inc(newest, requested as ProjectReleaseBump)! };
  }
  if (!isProjectReleaseVersion(requested))
    return {
      ok: false,
      reason: 'invalid',
      message: `Invalid release version "${requested}": use patch, minor, major or X.Y.Z (for example 1.4.0).`,
    };
  if (released.includes(requested))
    return {
      ok: false,
      reason: 'taken',
      message: `Release ${requested} exists already; a release number is never used twice.`,
    };
  if (newest && compare(requested, newest) <= 0)
    return {
      ok: false,
      reason: 'not_higher',
      message: `Release ${requested} is not higher than the newest release, ${newest}.`,
    };
  if (compare(requested, NEW_PROJECT_FIRST_RELEASE_VERSION) < 0)
    return {
      ok: false,
      reason: 'invalid',
      message: `Invalid release version "${requested}": release numbers start at ${NEW_PROJECT_FIRST_RELEASE_VERSION}.`,
    };
  return { ok: true, version: requested };
}
