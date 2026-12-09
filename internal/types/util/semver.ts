/**
 * SemVer 2.0 versions, compared by precedence (section 11). One reading of a
 * version for every place that orders releases, tags or compiler versions;
 * the `semver` package (what npm uses) does the parsing and comparing, so
 * these agree with the range checks built on it (`sdkTooOld`).
 */
// per-function imports keep the rest of semver out of the browser bundle
import parse from 'semver/functions/parse';

export type ParsedSemver = {
  /** major, minor, patch */
  core: [number, number, number];
  /** Prerelease identifiers (`rc.1` is `['rc', '1']`); empty for a release. */
  pre: string[];
};

/** A version (`1.2.3`, `v1.2.3-rc.1+build`), or null when it is not SemVer. */
export function parseSemver(version: string): ParsedSemver | null {
  const v = parse(version);
  return v ? { core: [v.major, v.minor, v.patch], pre: v.prerelease.map(String) } : null;
}

/** major, minor and patch of a plain release (`1.2.3`, no prerelease), else null. */
export function releaseVersionParts(version: string): [number, number, number] | null {
  const parsed = /^\d+\.\d+\.\d+$/.test(version) ? parseSemver(version) : null;
  return parsed ? parsed.core : null;
}

/**
 * SemVer 2.0 precedence of two versions: negative when `a` is lower. A
 * prerelease is lower than its release; prerelease identifiers compare
 * numerically when both are numbers, else as text, numbers first. Build
 * metadata is ignored; a version that does not parse sorts below every one
 * that does.
 */
export function compareSemver(a: string, b: string): number {
  const [x, y] = [parse(a), parse(b)];
  if (!x || !y) return (x ? 1 : 0) - (y ? 1 : 0);
  return x.compare(y);
}
