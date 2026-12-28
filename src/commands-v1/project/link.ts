import { relative } from 'node:path';
import { getProcessEnv } from '../../env';
import {
  CliError,
  confirm,
  defineCommand,
  emitChange,
  resolveContext,
  type ResolvedContext,
} from '../../kernel';
import { editDistance, nearLimit } from '../../kernel/hints';
import { gitOrigin, gitTopLevel } from '../../lib/git';
import { isKeyProject, listProjectsForKey } from '../../lib/key-projects';
import { chooseProject, type LinkableProject } from '../../lib/link';
import {
  hideProjectConnection,
  ProjectConnectionSchema,
  readProjectConnection,
  writeProjectConnection,
  type ProjectConnection,
} from '../../lib/project';
import { gitBootstrapAuthEnv, isOnSameEigenpalGit } from '../../lib/source-git';
import { studioUrl } from '../../lib/studio-url';
import { RepositorySchema } from './clone';
import {
  configureGitSignIn,
  enableGitLfs,
  gitLfsInstalled,
  gitLfsMissing,
  isEigenpalGitRemote,
  removeGitSignIn,
} from './lib/git-setup';
import { requireRepo } from './lib/local';

export const link = defineCommand({
  path: 'link',
  sdk: {
    local: 'Links this folder to a project in the local config.',
    also: ['projects.list', 'projects.get'],
  },
  lane: 'P',
  group: 'project',
  summary:
    'Link an existing clone to its project. The project is found from the Git origin when omitted.',
  args: [{ name: 'project', summary: 'Project slug (default: found from the Git origin)' }],
  flags: [{ name: 'force', type: 'boolean', summary: 'Replace an existing link' }],
  examples: [
    'eigenpal link',
    'eigenpal link finance-ops',
    'eigenpal link finance-ops --force --yes',
  ],
  result: ['project', 'path', 'repository', 'gitLfs', 'changed', 'url'],
  exitCodes: {
    0: 'linked',
    1: 'the folder is not in a Git repository: eigenpal clone <project>',
    2: '--force needs --yes without a terminal',
    4: 'not signed in: eigenpal auth login',
    5: 'not in a project folder, or no project for this origin: eigenpal projects list',
    6: 'already linked to another project (add --force), or git-lfs is missing',
  },
  // `link --force` is consequential (CLI_SPEC 7); the handler calls confirm() for it.
  confirm: 'reversible',
  seeAlso: ['eigenpal status', 'eigenpal clone <project>'],
  handler: async (ctx) => {
    const slug = ctx.args.project as string | undefined;
    const repo = await requireRepo();
    if (!gitLfsInstalled()) throw gitLfsMissing('this folder was not linked');
    // --force writes the link again, so the link there now (broken, or for another server) does not steer it.
    const resolved = await resolveContext(ctx, { ignoreLink: ctx.flags.force === true });
    const { client, config } = resolved;
    const keyProject = resolved.keyProject ?? (await client.keyProject().catch(() => null));
    if (keyProject && slug && !isKeyProject(keyProject, slug))
      throw new CliError(
        'key_for_other_project',
        `This API key belongs to project ${keyProject.slug}, not ${slug}.`,
        { hint: `Run \`eigenpal link ${keyProject.slug}\`, or use an organization-wide key.` }
      );
    const projects = (await listProjectsForKey(client)).data as LinkableProject[];
    const gitRoot = gitTopLevel(repo.root);
    const top = gitRoot ?? repo.root;
    const origin = gitOrigin(repo.root);
    const decision = chooseProject(
      projects,
      { origin, relativeRoot: relative(top, repo.root).split('\\').join('/') },
      slug
    );
    if ('error' in decision) {
      // Only this repository's projects, or near spellings of a mistyped name, are suggestions:
      // an unrelated project of the organization is not one.
      const names = (
        decision.sameRepository
          ? decision.candidates
          : slug
            ? decision.candidates.filter((p) => editDistance(p.slug, slug) <= nearLimit(slug))
            : []
      )
        .map((p) => p.slug)
        .slice(0, 10);
      // Not a clone at all: say that, not what a clone would lack.
      if (!gitRoot && !slug) throw notInGit(repo.root, 'not_found');
      throw new CliError('not_found', decision.error, {
        hint: names.length
          ? `${decision.sameRepository ? 'Name one' : 'Did you mean'}: ${names.join(', ')}?`
          : slug
            ? 'See the projects you can open with `eigenpal projects list`.'
            : 'Create the project from this repository with `eigenpal projects create`, or see the projects you can open with `eigenpal projects list`.',
        next: names.length
          ? [`eigenpal link ${names[0]}`]
          : slug
            ? ['eigenpal projects list']
            : ['eigenpal projects create', 'eigenpal projects list'],
      });
    }
    const linked = decision.project;
    const { connection, repository } = await projectConnection(resolved, linked);

    let previous: ProjectConnection | 'invalid' | undefined;
    try {
      previous = readProjectConnection(repo.root)?.connection;
    } catch {
      previous = 'invalid';
    }
    const same =
      previous !== undefined &&
      previous !== 'invalid' &&
      previous.baseUrl === connection.baseUrl &&
      previous.gitRepositoryPath === connection.gitRepositoryPath &&
      previous.project.id === connection.project.id;
    if (previous && !same) {
      const from =
        previous === 'invalid'
          ? 'a link file that does not parse'
          : `project ${previous.project.slug} on ${previous.baseUrl}`;
      if (ctx.flags.force !== true)
        throw new CliError('already_exists', `This folder is linked to ${from}.`, {
          hint: `Replace the link with \`eigenpal link ${linked.slug} --force\`.`,
          next: [`eigenpal link ${linked.slug} --force --yes`],
        });
      const ok = await confirm(ctx, {
        summary: `Replace the link to ${from} with project ${linked.slug} on ${config.baseUrl}`,
        from: previous === 'invalid' ? null : previous.project.slug,
        to: linked.slug,
      });
      if (!ok) return;
    }
    if (!gitRoot) throw notInGit(repo.root, 'git_failed', linked.slug);
    // A link an older CLI wrote may still show in `git status`.
    if (same) hideProjectConnection(repo.root);
    else await writeProjectConnection(repo.root, connection);

    await setUpLinkedGit(resolved, top, origin, repository.remoteUrl);
    const url = studioUrl(config.baseUrl, linked.slug, '');
    emitChange(
      {
        project: linked.slug,
        path: relative(process.cwd(), repo.root) || '.',
        repository: origin ?? repository.remoteUrl,
        gitLfs: true,
        url,
      },
      {
        changed: !same,
        message: same
          ? `Already linked to project ${linked.slug} on ${config.baseUrl}.`
          : `Linked to project ${linked.slug} on ${config.baseUrl}.`,
        url,
        next: ['eigenpal status'],
      }
    );
  },
});

/** Project files that are in no Git repository: a link there would not make them a clone. */
function notInGit(root: string, code: 'git_failed' | 'not_found', slug?: string): CliError {
  return new CliError(
    code,
    `${root} holds the project files but is not in a Git repository, so it was not linked.`,
    {
      hint: `Clone the project with \`eigenpal clone ${slug ?? '<project>'}\` and work in that folder. For a project that is not on EigenPal yet, run \`eigenpal init <name>\` in a new folder, or \`git init\` here first.`,
      next: [slug ? `eigenpal clone ${slug}` : 'eigenpal projects list'],
    }
  );
}

/** What `.eigenpal/project.json` holds for `project` on the signed-in server. */
export async function projectConnection(
  resolved: ResolvedContext,
  project: { id: string; slug: string }
): Promise<{ connection: ProjectConnection; repository: { remoteUrl: string } }> {
  const repository = RepositorySchema.parse(
    await resolved.client.get('/v1/source/repository', { project: project.id })
  );
  const connection = ProjectConnectionSchema.parse({
    version: 1,
    name: project.slug,
    baseUrl: resolved.config.baseUrl,
    gitRepositoryPath: repository.gitRepositoryPath,
    remoteUrl: repository.remoteUrl,
    project: { id: project.id, slug: project.slug },
  });
  return { connection, repository };
}

/**
 * Plain `git pull` and `git push` sign in through the CLI, and LFS is on for the clone. Sign-in is only for a
 * clone from the EigenPal Git of this server (`serverRemoteUrl`): the name of the origin proves nothing, a
 * GitLab repository may be called `projects/prj_loans`, and it must never get the API key.
 */
export async function setUpLinkedGit(
  resolved: ResolvedContext,
  top: string,
  origin: string | null,
  serverRemoteUrl: string
): Promise<void> {
  const { config } = resolved;
  const eigenpalOrigin = isOnSameEigenpalGit(origin, serverRemoteUrl) ? origin : null;
  if (!eigenpalOrigin && isEigenpalGitRemote(origin)) removeGitSignIn(top, origin);
  await configureGitSignIn({
    gitRoot: top,
    remoteUrl: eigenpalOrigin,
    profile: resolved.profile?.name ?? null,
    config,
  });
  enableGitLfs(
    top,
    eigenpalOrigin ? gitBootstrapAuthEnv(config, {}, eigenpalOrigin) : getProcessEnv()
  );
}
