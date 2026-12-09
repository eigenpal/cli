import type { ApiClient } from './client';
import type { KeyProject } from './config';

/**
 * The projects this key can work with, as the `{ data }` of `GET /v1/projects`.
 * A project key may not list projects (the server answers 403), so for one
 * this is its own project, read with `GET /v1/projects/<id>`, as the only row.
 */
export async function listProjectsForKey(
  client: ApiClient,
  params?: Record<string, string>
): Promise<{ data: unknown[] }> {
  const keyProject = await client.keyProject();
  if (!keyProject) return (await client.get('/v1/projects', params)) as { data: unknown[] };
  return { data: [await client.get(`/v1/projects/${encodeURIComponent(keyProject.id)}`)] };
}

/** Whether `name` (a slug or an id) is the key's own project. */
export function isKeyProject(keyProject: KeyProject, name: string): boolean {
  return name === keyProject.slug || name === keyProject.id;
}

/** A project key asked to act on another project. */
export function otherProjectError(keyProject: KeyProject, action: string): Error {
  return new Error(
    `This API key belongs to project ${keyProject.slug}; use an organization-wide key to ${action}.`
  );
}
