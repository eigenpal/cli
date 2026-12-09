import { studioOrigin } from './api-paths';
import type { CliConfig } from './config';

/**
 * A Studio page URL. Project pages live under the project, Vercel style
 * (`/<project>/runs?selected=exec_1`); without a project the page covers All
 * projects. `project` is a slug or an id; Studio accepts both.
 */
export function studioUrl(
  baseUrl: string,
  project: string | null | undefined,
  path: string
): string {
  return `${studioOrigin(baseUrl)}${project ? `/${encodeURIComponent(project)}` : ''}${path}`;
}

/** The project Studio links name: the linked or key project's name when it is the target, else `--project` as given. */
export function studioProject(
  config: Pick<CliConfig, 'project' | 'linkedProject' | 'keyProject'>
): string | undefined {
  if (config.linkedProject) return config.linkedProject;
  if (config.keyProject && config.project === config.keyProject.id) return config.keyProject.slug;
  return config.project;
}
