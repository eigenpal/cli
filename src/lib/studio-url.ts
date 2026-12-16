import { studioOrigin } from './api-paths';
import type { CliConfig } from './config';

/**
 * The organization of this invocation's sign-in, for Studio links: a person in several organizations
 * opens a link in the organization the CLI used, not the one the browser last had (every
 * organization has a project called `default`, so `/default/runs` alone is ambiguous). Set when the
 * kernel makes the API client; reset at the start of each invocation.
 */
let linkOrganization: { origin: string; id: string } | null = null;

export function setStudioOrganization(baseUrl: string | null, organizationId?: string): void {
  linkOrganization =
    baseUrl && organizationId ? { origin: studioOrigin(baseUrl), id: organizationId } : null;
}

/** `url` with `org=<id>` when it is a page of the signed-in installation (another installation's links stay as they are). */
function withOrganization(url: string): string {
  const org = linkOrganization;
  if (!org || (!url.startsWith(`${org.origin}/`) && url !== org.origin)) return url;
  const hashAt = url.indexOf('#');
  const base = hashAt < 0 ? url : url.slice(0, hashAt);
  const hash = hashAt < 0 ? '' : url.slice(hashAt);
  const path = base === org.origin ? `${base}/` : base;
  return `${path}${path.includes('?') ? '&' : '?'}org=${encodeURIComponent(org.id)}${hash}`;
}

/**
 * A Studio page URL. Project pages live under the project, Vercel style
 * (`/<project>/runs?selected=exec_1`); without a project the page covers All
 * projects. `project` is a slug or an id; Studio accepts both. A page of the
 * signed-in installation names its organization (`?org=<id>`), which Studio
 * switches to before it shows the page.
 */
export function studioUrl(
  baseUrl: string,
  project: string | null | undefined,
  path: string
): string {
  return withOrganization(
    `${studioOrigin(baseUrl)}${project ? `/${encodeURIComponent(project)}` : ''}${path}`
  );
}

/**
 * The Studio page of an automation, workflow or agent, or a page under it (`/evals/experiments/<id>`).
 * Null without a project: an automation's name is its name in one project.
 */
export function automationUrl(
  baseUrl: string,
  project: string | null | undefined,
  name: string,
  path = ''
): string | null {
  return project
    ? studioUrl(baseUrl, project, `/automations/${encodeURIComponent(name)}${path}`)
    : null;
}

/** The project Studio links name: the linked or key project's name when it is the target, else `--project` as given. */
export function studioProject(
  config: Pick<CliConfig, 'project' | 'linkedProject' | 'keyProject'>
): string | undefined {
  if (config.linkedProject) return config.linkedProject;
  if (config.keyProject && config.project === config.keyProject.id) return config.keyProject.slug;
  return config.project;
}
