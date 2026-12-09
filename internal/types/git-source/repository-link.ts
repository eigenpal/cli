/** Convert a Git origin to a credential-free browser link. Local paths have no link. */
export function repositoryLink(
  remote: string | null | undefined
): { name: string; url: string } | null {
  if (!remote) return null;
  const scp = remote.match(/^[^/@\s]+@([^/:\s]+):(.+)$/);
  try {
    let url = new URL(scp ? `https://${scp[1]}/${scp[2]}` : remote);
    if (!['https:', 'http:', 'ssh:'].includes(url.protocol)) return null;
    if (url.protocol === 'ssh:') {
      url = new URL(`https://${url.hostname}${url.pathname}`);
    }
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    url.pathname = url.pathname.replace(/\.git\/?$/, '').replace(/\/$/, '');
    const name = url.pathname.split('/').filter(Boolean).slice(-2).join('/');
    return name ? { name, url: url.toString() } : null;
  } catch {
    return null;
  }
}

/**
 * The project id in the path of a project repository on EigenPal Git
 * (`.../projects/prj_<id>.git`), else undefined. The `prj_` prefix keeps a
 * GitHub or GitLab group named `projects` from reading as EigenPal Git.
 */
export function eigenpalGitProjectId(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).pathname.match(/\/projects\/(prj_[A-Za-z0-9_-]+?)(?:\.git)?\/?$/)?.[1];
  } catch {
    return undefined;
  }
}

/**
 * Whether a browser link points at EigenPal Git, which serves Git, not web
 * pages: links into it 404.
 */
export function isEigenpalGitRepositoryUrl(url: string | null | undefined): boolean {
  return eigenpalGitProjectId(url) !== undefined;
}
