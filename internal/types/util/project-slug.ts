/** Lowercase letters, digits and single hyphens; 1 to 63 characters. */
export const PROJECT_SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,62}$/;

/**
 * Studio's top-level URL segments. A project's pages live at `/<slug>/...`,
 * so a project cannot take one of these names. `all` is the selector's "All
 * projects" value. `packages/app/src/hooks/project-scope.test.ts` fails
 * when a top-level route of the app is missing here.
 */
export const RESERVED_PROJECT_SLUGS: ReadonlySet<string> = new Set([
  'agents',
  'all',
  'api',
  'apple-icon',
  'automations',
  'change-password',
  'connect',
  'developers',
  'environments',
  'favicon',
  'icon0',
  'icon1',
  'icons',
  'invite',
  'local',
  'manifest',
  'metrics',
  'monaco',
  'monitoring',
  'opengraph-image',
  'openparser',
  'overview',
  'pdfium',
  'previews',
  'process-discovery',
  'projects',
  'reviews',
  'run',
  'runs',
  'settings',
  'shared-resources',
  'sign-in',
  'sign-up',
  'telemetry-relay',
  'templates',
  'tools',
  'twitter-image',
  'usage',
  'v1',
  'variables',
  'vendor-xlsx',
  'webhooks',
  'workflows',
]);

/** Why `slug` cannot name a project, or null when it can. */
export function projectSlugProblem(slug: string): string | null {
  if (!PROJECT_SLUG_PATTERN.test(slug))
    return 'Use lowercase letters, digits and hyphens for the project name.';
  if (RESERVED_PROJECT_SLUGS.has(slug))
    return `"${slug}" is the name of a Studio page. Choose another project name.`;
  return null;
}

/**
 * A valid project name suggested from free text (a folder, a repository, an
 * init name): lowercase letters, digits and single hyphens, cut to
 * `maxLength` (at most 63) with no hyphen left at either end, and prefixed
 * with `project-` when it would name a Studio page. Never empty.
 */
export function suggestProjectSlug(text: string, maxLength = 63): string {
  const cut = (value: string) => value.slice(0, Math.min(maxLength, 63)).replace(/-+$/, '');
  const base = cut(
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+/, '')
  );
  if (!base) return 'project';
  return projectSlugProblem(base) ? cut(`project-${base}`) : base;
}
