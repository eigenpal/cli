/**
 * Which EigenPal project a clone belongs to, decided from its Git origin.
 * `eigenpal link` uses this so nobody types a provider or a repository path:
 * the clone already says where it came from.
 */
import { projectIdFromOrigin } from './project';

export type LinkableProject = {
  id: string;
  slug: string;
  provider: 'eigenpal' | 'github' | 'gitlab';
  repository: string;
  rootDirectory: string;
  /** The provider's clone URL, when the server sends it: its host must be the origin's. */
  repositoryUrl?: string | null;
};

/** The host of a Git remote in HTTPS or SSH form, lowercased; null when it has none. */
function remoteHost(remote: string): string | null {
  const value = remote.trim();
  const scp = /^[\w.-]+@([\w.-]+):/.exec(value);
  if (scp) return scp[1]!.toLowerCase();
  try {
    return new URL(value).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

/**
 * `owner/name` (or a GitLab group path) of a Git remote, lowercased, for
 * HTTPS and SSH forms alike: `git@github.com:Bank/Retail.git` and
 * `https://github.com/bank/retail` both give `bank/retail`.
 */
export function remoteRepositoryPath(remote: string): string | null {
  const value = remote.trim();
  let path: string;
  const scp = /^[\w.-]+@[\w.-]+:(.+)$/.exec(value);
  if (scp) path = scp[1]!;
  else {
    try {
      path = new URL(value).pathname;
    } catch {
      return null;
    }
  }
  const clean = path
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.git$/i, '')
    .toLowerCase();
  return clean.includes('/') ? clean : null;
}

type LinkDecision =
  | { project: LinkableProject }
  /** `sameRepository`: the candidates are the projects of the clone's own repository. */
  | { error: string; candidates: LinkableProject[]; sameRepository?: boolean };

/**
 * Picks the project for a clone.
 *
 * - An explicit slug wins.
 * - Otherwise the EigenPal Git project whose repository is the origin
 *   (`.../projects/<project id>.git`, the remote `eigenpal init` sets).
 * - Otherwise an imported project whose repository is the origin, and whose
 *   root directory is where the project sits inside the clone.
 */
export function chooseProject(
  projects: readonly LinkableProject[],
  clone: { origin: string | null; relativeRoot: string },
  slug?: string
): LinkDecision {
  if (slug) {
    const named = projects.find((p) => p.slug === slug);
    return named
      ? { project: named }
      : { error: `No project named "${slug}".`, candidates: [...projects] };
  }
  const ownRepository = projectIdFromOrigin(clone.origin);
  const own = ownRepository && projects.find((p) => p.id === ownRepository);
  if (own) return { project: own };
  const path = clone.origin ? remoteRepositoryPath(clone.origin) : null;
  const relativeRoot = clone.relativeRoot.replace(/^\/+|\/+$/g, '');
  if (path) {
    // The same owner/name on another host (a GitHub fork of a GitLab project) is another repository.
    const host = remoteHost(clone.origin!);
    const sameRepository = projects.filter(
      (p) =>
        p.repository.toLowerCase() === path &&
        (!p.repositoryUrl || !host || remoteHost(p.repositoryUrl) === host)
    );
    const here = sameRepository.filter((p) => p.rootDirectory === relativeRoot);
    if (here.length === 1) return { project: here[0]! };
    if (sameRepository.length > 0)
      return {
        error: `This repository holds ${sameRepository.length} projects; none is rooted at "${relativeRoot || '.'}". Name one: eigenpal link <project>.`,
        candidates: sameRepository,
        sameRepository: true,
      };
  }
  return {
    error: clone.origin
      ? `No project you can open is built from ${clone.origin}. Create it with \`eigenpal projects create\`, or name one: eigenpal link <project>.`
      : 'This clone has no origin. Name the project: eigenpal link <project>.',
    candidates: [...projects],
  };
}
