/**
 * Builds: the identity of what was deployed.
 *
 * A build is one workflow definition with its code, identified by the SHA-256
 * of its canonical JSON. Deploying the same definition and code twice (from
 * two commits that did not change the workflow, or a promotion that copies it)
 * yields the same digest and therefore the same build.
 *
 * Provenance is left out of the digest on purpose: `gitSource` (the commit and
 * ref it came from), `documentRef` (the uploaded text with its comments and
 * formatting), the top-level `version` tag and an SDK definition's
 * `projectBuildId` (the server build that made it). They describe where a
 * definition came from, not what runs. Code is hashed by reference, so a
 * definition carrying its bundles inline and one carrying `bundleRefs` to the
 * same bytes have the same digest. Object keys are sorted, so key order never
 * matters, but values do: a default written out explicitly (`enabled: true`)
 * is a different digest from the same default left out.
 *
 * The digest covers the stored definition and the code it references. It
 * does not cover what a run adds at start: pinned inline invoke targets,
 * per-run step overrides, or organization settings resolved at run time.
 */
import { artifactSha256, canonicalArtifactJson } from '../git-source/build-artifact';
import { externalizeWorkflowCode } from './code-artifacts';

/** Prefix of every short build id, e.g. `b-k3xq9m2a`. */
export const BUILD_ID_PREFIX = 'b-';
/** Length of the base32 part of a short build id before it is extended on collision. */
export const BUILD_ID_MIN_LENGTH = 8;
export const BUILD_ID_PATTERN = /^b-[a-z2-7]{8,52}$/;
export const BUILD_DIGEST_PATTERN = /^[a-f0-9]{64}$/;

const PROVENANCE_KEYS = new Set(['gitSource', 'documentRef', 'version', 'projectBuildId']);

function withoutProvenance(definition: unknown): unknown {
  if (!definition || typeof definition !== 'object' || Array.isArray(definition)) return definition;
  return Object.fromEntries(
    Object.entries(definition as Record<string, unknown>).filter(
      ([key]) => !PROVENANCE_KEYS.has(key)
    )
  );
}

/** SHA-256 (hex) identifying the deployed definition and its code. */
export function workflowBuildDigest(definition: unknown): string {
  let normalized = withoutProvenance(definition);
  if (normalized && typeof normalized === 'object') {
    try {
      normalized = externalizeWorkflowCode(normalized as object, artifactSha256).definition;
    } catch {
      // A bundle that does not match its hash (or code over the limit) never
      // reaches a stored version; hash what is there rather than refuse.
    }
  }
  return artifactSha256(canonicalArtifactJson(normalized));
}

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';

/**
 * Short, human id for a build: `b-` plus the first `length` base32 characters
 * of its digest. Callers extend `length` when the shorter id is taken by
 * another digest in the same organization.
 */
export function buildShortId(digest: string, length = BUILD_ID_MIN_LENGTH): string {
  if (!BUILD_DIGEST_PATTERN.test(digest)) throw new Error('Build digest must be a SHA-256 hex.');
  let bits = 0;
  let value = 0;
  let out = '';
  for (let i = 0; i < digest.length && out.length < length; i += 2) {
    value = (value << 8) | parseInt(digest.slice(i, i + 2), 16);
    bits += 8;
    while (bits >= 5 && out.length < length) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  return BUILD_ID_PREFIX + out;
}
