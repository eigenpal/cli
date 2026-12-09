import {
  defineCommand,
  emitList,
  LIST_FLAGS,
  localSource,
  paginate,
  resolveContext,
  type HandlerContext,
} from '../../kernel';
import { listProjectsForKey } from '../../lib/key-projects';
import { studioUrl } from '../../lib/studio-url';

interface ProjectRow {
  id: string;
  slug: string;
  provider?: string;
  repository?: string;
  repositoryUrl?: string | null;
  trackedBranch?: string;
  archivedAt?: string | null;
  myAccess?: string;
}

/** The list item of a project. */
export function compactProject(baseUrl: string, p: ProjectRow) {
  return {
    slug: p.slug,
    id: p.id,
    provider: p.provider ?? null,
    repository: p.repositoryUrl ?? p.repository ?? null,
    trackedBranch: p.trackedBranch ?? null,
    access: p.myAccess ?? null,
    archived: Boolean(p.archivedAt),
    url: studioUrl(baseUrl, p.slug, ''),
  };
}

async function listProjects(ctx: HandlerContext): Promise<void> {
  const rc = await resolveContext(ctx);
  const page = await paginate(
    ctx,
    localSource(async () => {
      const body = await listProjectsForKey(rc.client, { limit: '100' });
      return (body.data as ProjectRow[]).map((p) => compactProject(rc.baseUrl, p));
    })
  );
  emitList(page, {
    noun: 'projects',
    columns: [
      { key: 'slug', header: 'PROJECT' },
      { key: 'provider', header: 'GIT' },
      { key: 'trackedBranch', header: 'BRANCH' },
      { key: 'access', header: 'ACCESS' },
      { key: 'repository', header: 'REPOSITORY' },
    ],
  });
}

export const projectsList = defineCommand({
  path: 'projects list',
  sdk: { op: 'projects.list' },
  lane: 'O',
  group: 'organization',
  summary: 'The projects you can open.',
  flags: [...LIST_FLAGS],
  examples: [
    'eigenpal projects list',
    'eigenpal projects list --env prod',
    'eigenpal projects list --all',
  ],
  result: ['items[]{slug,id,provider,repository,trackedBranch,access,archived,url}', 'nextCursor'],
  exitCodes: { 0: 'listed', 4: 'not signed in: eigenpal auth login' },
  confirm: 'read',
  seeAlso: ['eigenpal clone <project>'],
  handler: listProjects,
});
