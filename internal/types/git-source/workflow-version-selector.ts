import valid from 'semver/functions/valid';
import maxSatisfying from 'semver/ranges/max-satisfying';

/**
 * Version selectors: what a caller (API run, rerun, CLI, `.invoke`) names when
 * it picks a version of a workflow or an agent. One grammar for both kinds.
 *
 * - `live`: what is live now (the default).
 * - exact `X.Y.Z`: that release, and only that release.
 * - range: the highest released tag that satisfies it (npm semantics):
 *   `1` / `1.2` (prefixes), `1.x` / `1.2.x` / `1.*` / `1.2.*` (x-ranges),
 *   `^1` / `^1.2` / `^1.2.3` (caret), `~1.2` / `~1.2.3` (tilde). A
 *   prerelease tag only matches when the range itself names a prerelease of
 *   the same `X.Y.Z` (`^1.3.0-rc.1`). Comparator sets, every part with its
 *   operator: `>=1`, `>=1 <3`, `>1.2.0 <=2`.
 * - commit: a 40-character commit sha.
 *
 * Unions (`||`) and hyphen ranges are not part of the grammar: they rarely
 * help a caller and are easy to get wrong in a URL. This module is pure; DB
 * resolution lives in `resolve-workflow-version.ts`.
 */

const NUM = '(?:0|[1-9][0-9]*)';
const PRERELEASE = '(?:-[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)';
/** One comparator of a comparator set: an operator and a (partial) version. */
const COMPARATOR = `(?:>=|<=|>|<|=)${NUM}(?:\\.${NUM}(?:\\.${NUM}${PRERELEASE}?)?)?`;

/** Exact release tag. Kept identical to the historic run grammar. */
export const WORKFLOW_VERSION_EXACT_PATTERN = /^[0-9]+\.[0-9]+\.[0-9]+$/;

/** Every range form the grammar accepts (see module docs). */
export const WORKFLOW_VERSION_RANGE_PATTERN = new RegExp(
  [
    // 1, 1.2
    `^${NUM}(?:\\.${NUM})?$`,
    // 1.x, 1.*, 1.2.x, 1.2.*
    `^${NUM}(?:\\.${NUM})?\\.[x*]$`,
    // ^1, ^1.2, ^1.2.3, ^1.2.3-rc.1, and the same with ~
    `^[\\^~]${NUM}(?:\\.${NUM}(?:\\.${NUM}${PRERELEASE}?)?)?$`,
    // >=1, >=1 <3, >1.2.0 <=2
    `^${COMPARATOR}(?: +${COMPARATOR})*$`,
  ].join('|')
);

const WORKFLOW_VERSION_COMMIT_PATTERN = /^[0-9a-f]{40}$/;
/** Version row ids from before 1.0: only stored 0.x definitions and old runs name them. */
const VERSION_ROW_ID_PATTERN = /^(?:wfv_|wfh_|version_)/;

export type WorkflowVersionSelectorKind = 'live' | 'exact' | 'range' | 'commit';

export type WorkflowVersionSelector =
  | { kind: 'live' }
  | { kind: 'exact'; version: string }
  | { kind: 'range'; range: string }
  | { kind: 'commit'; commit: string };

export const WORKFLOW_VERSION_SELECTOR_HINT =
  'Use live, an exact version (1.2.3), a range (1, 1.2, 1.x, 1.2.x, ^1.2.3, ~1.2.3, >=1 <3), or a 40-character commit sha';

export function isVersionRowId(value: string): boolean {
  return VERSION_ROW_ID_PATTERN.test(value);
}

/** A commit sha, short (7 or more characters) or full. */
const COMMIT_PREFIX_PATTERN = /^[0-9a-f]{7,40}$/;
/** What Git allows in a branch name, minus what never is one (a leading `-`, `..`, `@{`, a trailing `.lock`). */
/** Digits, dots and wildcards only: a version, typed wrong. */
const VERSION_LIKE_PATTERN = /^v?[0-9][0-9.x*]*$/;
const BRANCH_NAME_PATTERN = /^(?!-)(?!.*\.\.)(?!.*@\{)(?!.*\.lock$)[A-Za-z0-9._/+@-]{1,255}$/;

/**
 * A version that may name a preview build of the project: a commit sha (short or full) of a branch it
 * previews, or the branch's name. A full sha is a commit selector too (a live version built from it is
 * preferred); any other version grammar (`live`, a release, a range) never names a preview, so a branch
 * named like one is reached by its commit.
 */
export function isPreviewVersionRef(raw: string): boolean {
  const value = raw.trim();
  if (COMMIT_PREFIX_PATTERN.test(value)) return true;
  if (value === 'latest' || value === 'main' || isVersionRowId(value)) return false;
  // A mistyped version (`1.x.3`) stays a version error, never a branch nobody has.
  if (VERSION_LIKE_PATTERN.test(value)) return false;
  return !parseWorkflowVersionSelector(value) && BRANCH_NAME_PATTERN.test(value);
}

/**
 * A preview ref that is no version of the run grammar (a branch, or a commit shorter than 40 characters):
 * only a preview build resolves it.
 */
export function isPreviewOnlyVersionRef(raw: string): boolean {
  return isPreviewVersionRef(raw) && !parseWorkflowVersionSelector(raw) && !isVersionRowId(raw);
}

/** Whether `raw` is a commit sha shorter than 40 characters. */
export function isShortCommitSha(raw: string): boolean {
  const value = raw.trim();
  return COMMIT_PREFIX_PATTERN.test(value) && value.length < 40;
}

/** Why a selector is refused, naming the new form for the spellings 1.0 removed. */
export function versionSelectorProblem(raw: string): string {
  const value = raw.trim();
  if (value === 'latest' || value === 'main')
    return `"${value}" is not a version any more. Use live (the default).`;
  if (isVersionRowId(value))
    return `"${value}" is a version row id, which only names a version in one installation. Use a release number (1.2.3), a range or a commit sha.`;
  return `"${value}" is not a version. ${WORKFLOW_VERSION_SELECTOR_HINT}.`;
}

export function isWorkflowVersionRange(value: string): boolean {
  return WORKFLOW_VERSION_RANGE_PATTERN.test(value);
}

/**
 * Classify a selector string, or return null when it is not valid grammar.
 * Exact `X.Y.Z` wins over the range pattern, so `1.2.3` keeps exact matching.
 */
export function parseWorkflowVersionSelector(raw: string): WorkflowVersionSelector | null {
  const value = raw.trim();
  if (value === 'live') return { kind: 'live' };
  if (WORKFLOW_VERSION_COMMIT_PATTERN.test(value)) return { kind: 'commit', commit: value };
  if (WORKFLOW_VERSION_EXACT_PATTERN.test(value)) return { kind: 'exact', version: value };
  if (WORKFLOW_VERSION_RANGE_PATTERN.test(value)) return { kind: 'range', range: value };
  return null;
}

/**
 * A tag counts for range matching only when it is a canonical semver string
 * (`1.2.3` or `1.2.3-rc.1`). Legacy labels such as `v25` or `v1.2.3` never
 * satisfy a range; they stay reachable by exact lookup.
 */
function isCanonicalSemverTag(tag: string): boolean {
  return valid(tag) === tag;
}

/**
 * Highest tag in `tags` that satisfies `range`, or null. The caller decides
 * which tags are eligible (see the released-only rule in `@eigenpal/db`);
 * this only does the semver math, through the `semver` package.
 */
export function maxSatisfyingWorkflowVersion(
  tags: readonly string[],
  range: string
): string | null {
  if (!isWorkflowVersionRange(range)) return null;
  const candidates = tags.filter(isCanonicalSemverTag);
  return maxSatisfying(candidates, range);
}
