// The Studio header needs branch protection without the TypeScript config parser.
/** A repository address read from `repo`. */
export interface RepositoryAddress {
  /** Lower-cased host (and port): `gitlab.example.com`. */
  host: string;
  /** The repository path on the host: `owner/name`, or a GitLab project's full path. */
  path: string;
  /** `https://<host>/<path>`, without `.git` or a trailing slash. */
  url: string;
}

/**
 * The repository a `repo` value names, or null when it is not a web address of one
 * (`https://<host>/<owner>/<name>`, optionally ending in `.git`).
 */
export function parseRepositoryUrl(value: string): RepositoryAddress | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.username || url.password || url.search || url.hash) return null;
  let parts: string[];
  try {
    parts = url.pathname
      .replace(/\/+$/, '')
      .replace(/\.git$/, '')
      .split('/')
      .filter(Boolean)
      .map((p) => decodeURIComponent(p));
  } catch {
    return null;
  }
  // Checked after decoding: `a%2F..%2Fb` would otherwise put `..` (or another `/`) in the path an
  // environment's credential reaches the Git host's API with.
  if (
    parts.length < 2 ||
    parts.some((p) => p === '.' || p === '..' || p === '-' || /[/\\]/.test(p))
  )
    return null;
  const host = url.host.toLowerCase();
  const path = parts.join('/');
  return { host, path, url: `${url.protocol}//${host}/${path}` };
}

/** Whether two `repo` values name the same repository (host and path, ignoring case). */
export function sameRepository(a: string, b: string): boolean {
  const x = parseRepositoryUrl(a);
  const y = parseRepositoryUrl(b);
  return !!x && !!y && x.host === y.host && x.path.toLowerCase() === y.path.toLowerCase();
}

/** One environment's location as a branch check needs it: values may be missing in an unchecked file. */
export type EnvironmentBranchInput = { repo?: string | null; branch?: string | null };

/** A branch another environment runs, and where. */
export interface OtherEnvironmentBranch {
  environment: string;
  branch: string;
  /** The repository as given (a web address, or a route's `group/name`); null when unknown. */
  repo: string | null;
}

/**
 * A repository compared without scheme, credentials, `.git` and case: a web address, an SSH
 * address (`git@host:group/name`) or a route's bare `group/name`.
 */
function repositoryKey(repo: string): string {
  const url = parseRepositoryUrl(repo);
  if (url) return `${url.host}/${url.path}`.toLowerCase();
  return repo
    .trim()
    .toLowerCase()
    .replace(/^[a-z+]+:\/\//, '')
    .replace(/^[^@/]+@/, '')
    .replace(/:(?!\d)/, '/')
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
    .replace(/^\/+/, '');
}

/**
 * The branches environments other than `current` run in `current`'s repository: what a branch
 * picker or the previews of `current` leave out, since they are another environment's. The one
 * helper for this (branch selector, previews' ignored branches, routes).
 *
 * - `environments`: the parsed config's `environments` (or a route's locations, by name). Entries
 *   may be unchecked: a missing repository counts as the same one, a missing branch is skipped.
 * - `order`: the installation's environment names; the answer follows it, then the rest in the
 *   order given. Without it, the order given.
 * - `current`'s own branch is never listed (an environment released with it shares it).
 * Empty when `current` is not listed.
 */
export function otherEnvironmentBranches(
  environments:
    | Readonly<Record<string, EnvironmentBranchInput>>
    | ReadonlyArray<EnvironmentBranchInput & { name: string }>,
  current: string,
  order: readonly string[] = []
): OtherEnvironmentBranch[] {
  const entries: Array<[string, EnvironmentBranchInput]> = Array.isArray(environments)
    ? (environments as ReadonlyArray<EnvironmentBranchInput & { name: string }>).map((e) => [
        e.name,
        e,
      ])
    : Object.entries(environments);
  const here = entries.find(([name]) => name === current)?.[1];
  if (!here) return [];
  const rank = (name: string) => {
    const index = order.indexOf(name);
    return index === -1 ? order.length : index;
  };
  const same = (repo: string | null | undefined) =>
    !repo || !here.repo || repositoryKey(repo) === repositoryKey(here.repo);
  return entries
    .map(([name, entry], index) => ({ name, entry, index }))
    .filter(
      ({ name, entry }) =>
        name !== current && !!entry.branch && entry.branch !== here.branch && same(entry.repo)
    )
    .sort((a, b) => rank(a.name) - rank(b.name) || a.index - b.index)
    .map(({ name, entry }) => ({
      environment: name,
      branch: entry.branch!,
      repo: entry.repo ?? null,
    }));
}
