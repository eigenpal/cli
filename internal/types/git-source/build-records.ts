/**
 * Pure helpers over what a project build records: the workflows its manifest
 * lists, its eval suites' hash, compiler version order and a version's
 * provenance columns. They live here, not in `@eigenpal/db` repositories, so
 * code without a database can use them; `@eigenpal/db` re-exports them.
 */
import { createHash } from 'node:crypto';
import { compareSemver, parseSemver } from '../util/semver';
import { canonicalArtifactJson } from './build-artifact';
import { DottedPackageNameSchema, dottedPackageNameToPath } from './grammar';
import { repositoryLink } from './repository-link';

/** The workflow slugs a build's manifest lists (`workflows.billing.monthly` is `billing/monthly`). */
export function buildWorkflowSlugs(
  items: readonly { kind: 'workflow' | 'agent'; target: string }[]
): string[] {
  const slugs: string[] = [];
  for (const item of items) {
    if (item.kind !== 'workflow') continue;
    const parsed = DottedPackageNameSchema.safeParse(item.target.split('@')[0]);
    if (!parsed.success) continue;
    const [root, ...rest] = dottedPackageNameToPath(parsed.data).split('/');
    if (root === 'workflows' && rest.length) slugs.push(rest.join('/'));
  }
  return slugs;
}

/**
 * The hash a passing check records for its build's eval suites: sha256 of
 * their canonical JSON.
 */
export function evalSuitesHash(suites: readonly { workflow: string }[] | null): string | null {
  if (suites === null) return null;
  const sorted = [...suites].sort((a, b) => a.workflow.localeCompare(b.workflow));
  return createHash('sha256').update(canonicalArtifactJson(sorted)).digest('hex');
}

/**
 * Order of two compiler versions (semver `major.minor.patch[-pre]`):
 * negative when `a` is older; a prerelease is older than its release. A
 * version that does not parse compares equal, so nothing is superseded on a
 * guess.
 */
export function compareCompilerVersions(a: string, b: string): number {
  if (!parseSemver(a) || !parseSemver(b)) return 0;
  return compareSemver(a, b);
}

/**
 * Where a version's definition came from, as an ingestion path knows it.
 * Every field is optional: drafts and Studio saves have none.
 */
export interface VersionProvenance {
  /** The author's source commit (build manifest `source.commit`). Never the published commit. */
  commitSha?: string | null;
  /** Commit of the published build artifact on the organization's source repository. */
  publishedCommitSha?: string | null;
  /** Platform release ref the version was synced from. */
  releaseRef?: string | null;
  compilerVersion?: string | null;
  runtimeProtocol?: number | null;
}

/** The provenance columns of a `workflow_history` row. */
export interface VersionProvenanceColumns {
  commitSha: string | null;
  publishedCommitSha: string | null;
  releaseRef: string | null;
  compilerVersion: string | null;
  runtimeProtocol: number | null;
  repositoryUrl: string | null;
}

/**
 * Provenance columns for a version: what the definition records about itself
 * (`gitSource` is the published commit, the release ref and the link to the
 * repository the source commit is in; versions compiled before that link
 * existed carry the compiling clone's origin on `source.repository`), stored
 * without credentials, overridden by what the ingestion path passes.
 */
export function versionProvenance(
  definition: unknown,
  explicit: VersionProvenance = {}
): VersionProvenanceColumns {
  const record =
    definition && typeof definition === 'object'
      ? (definition as {
          gitSource?: { commit?: unknown; ref?: unknown; repository?: unknown };
          source?: { repository?: unknown };
        })
      : {};
  const text = (value: unknown) => (typeof value === 'string' && value ? value : null);
  const pick = <K extends keyof VersionProvenance>(key: K, fallback: VersionProvenance[K]) =>
    explicit[key] !== undefined ? explicit[key] : fallback;
  const repository = text(record.gitSource?.repository) ?? text(record.source?.repository);
  return {
    commitSha: pick('commitSha', null) ?? null,
    publishedCommitSha: pick('publishedCommitSha', text(record.gitSource?.commit)) ?? null,
    releaseRef: pick('releaseRef', text(record.gitSource?.ref)) ?? null,
    compilerVersion: pick('compilerVersion', null) ?? null,
    runtimeProtocol: pick('runtimeProtocol', null) ?? null,
    repositoryUrl: repository ? (repositoryLink(repository)?.url ?? null) : null,
  };
}
