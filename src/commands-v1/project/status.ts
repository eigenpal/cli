import { relative } from 'node:path';
import pc from 'picocolors';
import {
  defineCommand,
  emit,
  resolveContext,
  setExitCode,
  toCliError,
  type HandlerContext,
  type ResolvedContext,
} from '../../kernel';
import { HOSTED_BASE_URL } from '../../kernel/context';
import { linkedFoldersBelow } from '../../kernel/cwd';
import { buildFailureHint } from '../../lib/build-failure';
import { sayBuildWarnings } from '../../lib/build-warnings';
import { ApiError, LINKED_PROJECT_UNSEEN, type ApiClient } from '../../lib/client';
import { listProfiles } from '../../lib/credentials';
import { isConnectionFailure, UnreachableError } from '../../lib/format-error';
import { git, gitBranch, gitHead, gitStatus, gitTopLevel } from '../../lib/git';
import { listProjectsForKey } from '../../lib/key-projects';
import { projectRoot, readProjectConnection } from '../../lib/project';
import { studioUrl } from '../../lib/studio-url';
import { CLI_VERSION } from '../../lib/telemetry';
import { exactVersion } from '../lifecycle/lib/shared';
import { previewState, type PreviewStatus } from '../runs/lib/start';
import { shellPath } from './lib/dependencies';
import { gitLfsInstalled, projectUsesGitLfs } from './lib/git-setup';

export interface StatusProblem {
  code: string;
  message: string;
  hint: string;
}

/** `GET /v1/projects/{id}/status` (lane S, S2): the fields `status` reads. */
interface ProjectStatusBody {
  project?: {
    id: string;
    slug: string;
    provider?: string;
    repository?: string;
    rootDirectory?: string;
    trackedBranch?: string;
    archived?: boolean;
  };
  current?: { commit: string; buildId: string; release: string | null; at: string | null } | null;
  environments?: Array<{
    name: string;
    label?: string;
    current?: boolean;
    url: string | null;
    /** Where the project lives there (the project's eigenpal.config.ts, or a legacy route). */
    repository?: string | null;
    branch?: string;
    folder?: string;
    release: string | null;
    request: {
      number: number;
      url: string;
      version: string | null;
      check: 'building' | 'passed' | 'failed' | 'held' | null;
    } | null;
    problem: string | null;
  }>;
  /** Promotion is on and the project cannot promote: why (no route, or its config does not fit). */
  routeProblem?: string | null;
  /** Where the environments come from: the project's eigenpal.config.ts, a legacy route, or null. */
  mapping?: 'project' | 'installation' | null;
  /** Environments the project's config does not place yet (editable environment only). */
  setup?: {
    environment: { name: string; label: string };
    environments?: Array<{ name: string; label: string; releasedWith: string | null }>;
    current: { name: string; label: string; repo: string; branch: string; path: string };
  } | null;
  /** Today's shape (before S2): what is live on the tracked branch. */
  live?: {
    detected?: { queues?: string[] } | null;
    branch?: string;
    headCommit?: string;
    build?: {
      id: string;
      commitSha: string;
      status?: 'queued' | 'running' | 'succeeded' | 'failed';
      /** Whose problem a failed build is; an older server does not say. */
      failureCause?: string | null;
      warnings?: string[];
      activatedAt?: string | null;
    } | null;
    /** The build that is live, when it is not the latest one. */
    appliedBuild?: { id: string; commitSha: string; activatedAt?: string | null } | null;
    /** The latest build is live. */
    live?: boolean;
    problem?: string | null;
  } | null;
  /** The branch previews: pushed branches other than the production branch that change the project. */
  previews?: PreviewStatus[];
}

export const status = defineCommand({
  path: 'status',
  sdk: { op: 'projects.status', also: ['projects.get'] },
  lane: 'P',
  group: 'project',
  summary: 'Who and where you are, what differs from live, and each environment.',
  description:
    "Outside a clone it uses the project named by --project, else the only project you can open (warning project_assumed), and lists the projects you can open; next is `cd <folder>` for each clone below this folder, then `eigenpal clone <slug>` for each project. A failed promotion check or an environment problem is state of that environment (environments[].request.check, environments[].problem), not a problem of this folder. local.aheadOfLive counts only the commits that touch this project's folder (a repository can hold several projects); local.gitLfs is true when the project's .gitattributes stores dataset files with Git LFS (Git LFS must then be installed: problem git_lfs_missing). local.differsFromLive is true when this project's folder differs from the live commit, false when it is the same (also when only other projects' folders of the repository differ: note says so), null when it cannot tell. auth.profile is there only for a saved sign-in (auth.source profile; env is EIGENPAL_API_KEY); auth.keyScope is organization (the key opens every project you can) or project (auth.keyProject names it); auth.role is your organization role, null for a key without a member (or a server that does not say). environments[].profile is the saved profile whose URL is that environment's, null when none is saved (commands with --env <name> still reach it with this sign-in). previews lists the branch previews: each pushed branch other than the production branch that changes this project builds one, which runs as <automation>@<branch> once its state is ready; a branch merged into the production branch drops out. What the latest production build and the build of the branch checked out here warned about is in warnings (code build_warning). An open request into an environment (environments[].request) is merged by a person in the Git host, never by EigenPal: request.approval says so.",
  examples: [
    'eigenpal status',
    'eigenpal status --env staging',
    'eigenpal status --project finance-ops',
  ],
  result: [
    'cli',
    'server{url,reachable}',
    'auth{source,profile,user,organization,role,keyId,keyScope,keyProject,modules}',
    'project{slug,id,repository,path,trackedBranch,url,queues} (queues from the most recent successful production build when visible)',
    'local{branch,commit,uncommitted,unpushed,aheadOfLive,behindLive,differsFromLive,gitLfs}',
    'live{environment,commit,release,buildId,at} (environment: the one of this server, null when not one of environments[])',
    'goingLive{commit,buildId,status} (nothing is live yet and the first build is on its way: waiting (not started yet, buildId null), queued, running or activating; it goes live without a release when it finishes)',
    'environments[]{name,url,repository,branch,path,release,profile,request{release,state,check,url,approval},problem} (repository, branch and path: where the project lives there)',
    "environmentsFrom (project: the project's eigenpal.config.ts `environments`; installation: a promotion route of the server's settings, read for one more release; null: not promoted)",
    'previews[]{branch,commit,state,automations,problem} (state: ready, building, waiting_for_slot or failed; run one with <automation>@<branch>)',
    'projects[]{slug,id,url}',
    'problems[]{code,message,hint}',
    'note',
    'next[]',
  ],
  exitCodes: {
    0: 'shown (also when signed out: auth is null)',
    1: 'the server could not be reached: check --base-url',
  },
  confirm: 'read',
  seeAlso: ['eigenpal automations list', 'eigenpal releases list'],
  handler: runStatus,
});

const normalize = (url: string) => url.replace(/\/+$/, '');

/** The sign-in status runs with: an environment on its server is this organization, not just this URL. */
interface CurrentSignIn {
  baseUrl: string;
  profile: string | null;
  organizationId: string | null;
}

/**
 * The saved profile for an environment's URL. On the server of the current sign-in it is that
 * sign-in's own profile (or one of the same organization), never a profile of another organization
 * on the same server.
 */
function profileForUrl(url: string | null, current: CurrentSignIn | null): string | null {
  if (!url) return null;
  const here = current !== null && normalize(current.baseUrl) === normalize(url);
  if (here && current.profile) return current.profile;
  try {
    const match = Object.entries(listProfiles().profiles)
      .filter(([, creds]) => creds.baseUrl && normalize(creds.baseUrl) === normalize(url))
      .filter(
        ([, creds]) =>
          !here || (!!current.organizationId && creds.organizationId === current.organizationId)
      )
      .map(([name]) => name)
      .sort();
    return match[0] ?? null;
  } catch {
    return null;
  }
}

function count(root: string, args: string[]): number | null {
  const out = git(root, args);
  if (!out.ok) return null;
  const n = Number.parseInt(out.stdout.trim(), 10);
  return Number.isFinite(n) ? n : null;
}

/** The working copy against its upstream and against the live commit. */
export function localState(root: string, liveCommit: string | null) {
  const head = gitHead(root);
  const changes = gitStatus(root, ['.eigenpal']);
  const hasUpstream = git(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']).ok;
  const known = liveCommit && git(root, ['cat-file', '-e', `${liveCommit}^{commit}`]).ok;
  const state = {
    branch: gitBranch(root),
    commit: head ? head.slice(0, 7) : null,
    uncommitted: changes.ok ? changes.files.length : null,
    unpushed: head && hasUpstream ? count(root, ['rev-list', '--count', '@{u}..HEAD']) : null,
    // Only commits that touch this project's folder: a repository can hold several projects.
    aheadOfLive:
      head && known ? count(root, ['rev-list', '--count', `${liveCommit}..HEAD`, '--', '.']) : null,
    behindLive: head && known ? count(root, ['rev-list', '--count', `HEAD..${liveCommit}`]) : null,
    gitLfs: projectUsesGitLfs(root),
  };
  const differs = differsFromLive(root, head, known ? liveCommit : null);
  // Another commit with the very same files as the live one: a release squash-merged (or rebased)
  // this branch, so its commits are not in the live history although everything in them is. Counting
  // them as ahead and behind reads as work that is not live, or other projects that do not exist.
  const sameFiles = differs ? differs.commit && !differs.tree : false;
  // A release lands a branch with a merge commit where the repository allows one: the live commit
  // then holds this commit itself, and the branch can go on (dogfood R10 E3: the note said squash).
  const merged =
    sameFiles && !!head && !!liveCommit
      ? git(root, ['merge-base', '--is-ancestor', head, liveCommit]).ok
      : false;
  return {
    ...state,
    ...(sameFiles ? { aheadOfLive: 0, behindLive: 0 } : {}),
    // About this project's folder only (F11): false when only other projects' folders differ.
    differsFromLive: differs?.project ?? null,
    /** Not in the JSON: the commit differs from the live one, but only outside this folder (the note). */
    otherFoldersDiffer: differs ? !differs.project && differs.tree : false,
    /** Not in the JSON: another commit with exactly the live files (the note). */
    sameFilesAsLive: sameFiles,
    /** Not in the JSON: and the live commit is a merge commit that holds this one (the note). */
    mergedIntoLive: merged,
  };
}

/**
 * Whether this commit differs from the live one (`commit`) and whether this project's folder does
 * (`project`: its files are not those of the live commit), or null when it cannot tell.
 */
function differsFromLive(
  root: string,
  head: string | null,
  liveCommit: string | null
): { commit: boolean; tree: boolean; project: boolean } | null {
  if (!head || !liveCommit) return null;
  const live = git(root, ['rev-parse', `${liveCommit}^{commit}`]);
  if (!live.ok) return null;
  if (live.stdout.trim() === head) return { commit: false, tree: false, project: false };
  // The whole repository's files: equal after a squash merge of this branch.
  const trees = [live.stdout.trim(), head].map((c) => git(root, ['rev-parse', `${c}^{tree}`]));
  const tree = !trees.every((t) => t.ok) || trees[0]!.stdout.trim() !== trees[1]!.stdout.trim();
  // The files of this folder in the two commits, whatever the commits between them did.
  const diff = git(root, [
    'diff',
    '--name-only',
    '--no-renames',
    live.stdout.trim(),
    head,
    '--',
    '.',
  ]);
  if (!diff.ok) return null;
  return { commit: true, tree, project: diff.stdout.trim() !== '' };
}

const SIGN_IN_CODES = new Set([
  'not_signed_in',
  'wrong_server',
  'key_rejected',
  'key_for_other_project',
]);

async function runStatus(ctx: HandlerContext): Promise<void> {
  const problems: StatusProblem[] = [];
  let link: ReturnType<typeof readProjectConnection> | undefined;
  try {
    link = readProjectConnection(process.cwd());
  } catch (err) {
    problems.push({
      code: 'invalid_value',
      message: (err as Error).message,
      hint: 'Run `eigenpal link --force` to write the link again.',
    });
  }
  const root = link?.root ?? projectRoot(process.cwd()) ?? null;

  let resolved: ResolvedContext | null = null;
  try {
    resolved = await resolveContext(ctx, { preferProject: true });
  } catch (err) {
    const cli = toCliError(err);
    if (!SIGN_IN_CODES.has(cli.code)) throw cli;
    problems.push({ code: cli.code, message: cli.message, hint: cli.hint });
  }
  const serverUrl =
    resolved?.baseUrl ??
    (link ? normalize(link.connection.baseUrl) : normalize(ctx.global.baseUrl ?? HOSTED_BASE_URL));
  const server = {
    url: serverUrl,
    reachable: null as boolean | null,
  };

  let auth: Record<string, unknown> | null = null;
  let signedIn: CurrentSignIn | null = null;
  let client: ApiClient | null = resolved?.client ?? null;
  if (resolved) {
    try {
      const check = (await resolved.client.get('/v1/auth/check')) as {
        email?: string | null;
        name?: string | null;
        organizationSlug?: string | null;
        organizationName?: string | null;
        organizationId?: string;
        keyId?: string;
        modules?: string[];
        role?: string | null;
        project?: { id: string; slug: string } | null;
      };
      server.reachable = true;
      signedIn = {
        baseUrl: serverUrl,
        profile: resolved.profile?.name ?? null,
        organizationId: check.organizationId ?? null,
      };
      // No null that needs explaining: a profile only for a saved sign-in, a key project only for a
      // project key (keyScope says which).
      auth = {
        source: resolved.profile ? 'profile' : 'env',
        ...(resolved.profile ? { profile: resolved.profile.name } : {}),
        user: check.email ?? check.name ?? null,
        organization:
          check.organizationSlug ?? check.organizationName ?? check.organizationId ?? null,
        role: check.role ?? null,
        keyId: check.keyId ?? null,
        ...(check.modules ? { modules: check.modules } : {}),
        keyScope: check.project ? 'project' : 'organization',
        ...(check.project ? { keyProject: check.project.slug } : {}),
      };
    } catch (err) {
      client = null;
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
        server.reachable = true;
        const cli = toCliError(err);
        problems.push({
          code: 'key_rejected',
          message: err.status === 403 ? cli.message : 'The server refused the API key.',
          hint: cli.hint,
        });
      } else if (isConnectionFailure(err)) {
        server.reachable = false;
        problems.push({
          code: 'network',
          message: `Could not reach ${serverUrl}.`,
          hint:
            err instanceof UnreachableError
              ? err.hint
              : 'Check the server URL (--base-url, EIGENPAL_BASE_URL or the saved sign-in) and your connection.',
        });
        setExitCode(1);
      } else throw err;
    }
  }

  const projectRef = resolved?.project ?? null;
  let project: Record<string, unknown> | null = link
    ? {
        slug: link.connection.project.slug,
        id: link.connection.project.id,
        repository: link.connection.remoteUrl,
        path: null,
        trackedBranch: null,
        url: studioUrl(link.connection.baseUrl, link.connection.project.slug, ''),
        datasets: null,
      }
    : null;
  let live: Record<string, unknown> | null = null;
  let environments: Array<Record<string, unknown>> = [];
  let environmentsFrom: 'project' | 'installation' | null = null;
  let setupNote: string | null = null;
  let previews: Array<Record<string, unknown>> | null = null;
  let projects: Array<Record<string, unknown>> | null = null;
  let liveCommit: string | null = null;
  // Nothing live yet, and the first build of the live branch on its way (right after projects create).
  let goingLive: Record<string, unknown> | null = null;
  let latestBuild: NonNullable<ProjectStatusBody['live']>['build'] = null;
  let previewBuilds = new Map<string, PreviewStatus['build']>();

  if (client && projectRef) {
    try {
      const body = (await client.get(
        `/v1/projects/${encodeURIComponent(projectRef.ref)}/status`
      )) as ProjectStatusBody;
      // Only a build that went live: the latest one when it is live, else the one still live.
      const running = body.live?.live ? body.live.build : (body.live?.appliedBuild ?? null);
      liveCommit = body.current?.commit ?? running?.commitSha ?? null;
      // Before S2 the status route has no `project`: read it from the project route.
      const p =
        body.project ??
        ((await client
          .get(`/v1/projects/${encodeURIComponent(projectRef.ref)}`)
          .then((row) => {
            const r = row as {
              id: string;
              slug: string;
              repositoryUrl?: string | null;
              rootDirectory?: string;
              archivedAt?: string | null;
            };
            return {
              id: r.id,
              slug: r.slug,
              repository: r.repositoryUrl ?? undefined,
              rootDirectory: r.rootDirectory,
              trackedBranch: body.live?.branch,
              archived: !!r.archivedAt,
            };
          })
          .catch(() => undefined)) as ProjectStatusBody['project']);
      if (p)
        project = {
          slug: p.slug,
          id: p.id,
          repository: p.repository ?? null,
          path: p.rootDirectory ?? '',
          trackedBranch: p.trackedBranch ?? null,
          url: studioUrl(serverUrl, p.slug, ''),
          ...(body.live?.detected?.queues && { queues: body.live.detected.queues }),
        };
      if (p?.archived)
        problems.push({
          code: 'project_archived',
          message: `Project ${p.slug} is archived.`,
          hint: 'Unarchive it in Studio (Projects) to work on it.',
        });
      const current = body.current ?? null;
      if (current)
        live = {
          commit: current.commit.slice(0, 7),
          release: releaseVersion(current.release),
          buildId: current.buildId,
          at: current.at,
        };
      else if (running)
        live = {
          commit: running.commitSha.slice(0, 7),
          release: null,
          buildId: running.id,
          at: running.activatedAt ?? null,
        };
      const latest = body.live?.build;
      latestBuild = latest ?? null;
      // Right after projects create the first build may not exist yet (the server picks the branch
      // up within a minute), or be built and not switched live yet: still on its way (dogfood R7 #24).
      if (
        !live &&
        latest &&
        (latest.status === 'queued' || latest.status === 'running' || latest.status === 'succeeded')
      )
        goingLive = {
          commit: latest.commitSha.slice(0, 7),
          buildId: latest.id,
          status: latest.status === 'succeeded' ? 'activating' : latest.status,
        };
      else if (!live && !latest && body.live?.headCommit && !body.live.problem)
        goingLive = {
          commit: body.live.headCommit.slice(0, 7),
          buildId: null,
          status: 'waiting',
        };
      if (body.live?.problem) {
        // A branch also says what is no build error: its repository cannot be read, a commit is
        // not a verified promotion, a build that passed cannot go live.
        const failed = body.live.build?.status === 'failed';
        problems.push({
          code: failed ? 'build_failed' : 'not_live',
          message: body.live.problem,
          hint: failed
            ? buildFailureHint(
                body.live.build?.failureCause,
                'Run `eigenpal check` to see what does not build, fix it and push.'
              )
            : 'Do what the message says. The newest build did not fail, so `eigenpal check` does not show this.',
        });
      }
      // A failed promotion check or a problem of an environment is that environment's state:
      // it stays on the environment, not in problems (which are about this folder and sign-in).
      environmentsFrom = body.mapping ?? null;
      if (body.routeProblem)
        problems.push({
          code: 'promotion_unavailable',
          message: body.routeProblem,
          // The server names the config when it is the config that does not fit.
          hint: body.routeProblem.includes('eigenpal.config.ts')
            ? 'Fix environments in eigenpal.config.ts (`eigenpal check` names the setting), commit and push.'
            : 'List the environments in eigenpal.config.ts (environments: { <name>: { repo, branch, path } }), or ask an admin to add a promotion route for its folder.',
        });
      if (body.setup)
        setupNote = `${String(body.project?.slug ?? 'This project')} is not set up in ${(body.setup.environments ?? [body.setup.environment]).map((env) => env.label).join(', ')}: to promote it to ${body.setup.environment.label}, add environments.${body.setup.environment.name} ({ repo, branch, path }) to eigenpal.config.ts, or set it up in Studio (project settings > Environments), which asks for the branches and commits them for you.`;
      environments = (body.environments ?? []).map((env) => {
        return {
          name: env.name,
          url: env.url,
          repository: env.repository ?? null,
          branch: env.branch ?? null,
          path: env.folder === undefined ? null : env.folder || '.',
          release: releaseVersion(env.release),
          profile: profileForUrl(env.url, signedIn),
          request: env.request
            ? {
                release: releaseVersion(env.request.version),
                state: 'open',
                check: env.request.check,
                url: env.request.url,
                approval: `A person allowed to merge into ${env.label ?? env.name}'s branch merges it in the Git host; that merge is the approval, EigenPal does not merge it.`,
              }
            : null,
          problem: env.problem ?? null,
        };
      });
      // The live build is this server's environment: name it, so `live` never reads as "live everywhere".
      if (live)
        live = {
          environment:
            (environments.find(
              (env) => env.url && normalize(String(env.url)) === normalize(serverUrl)
            )?.name as string | undefined) ?? null,
          ...live,
        };
      previewBuilds = new Map(body.previews?.map((preview) => [preview.branch, preview.build]));
      previews = (body.previews ?? []).map((preview) => ({
        branch: preview.branch,
        commit: preview.headCommit.slice(0, 7),
        state: previewState(preview),
        automations: [
          ...(preview.workflows ?? []).map((workflow) => workflow.name),
          ...(preview.agents ?? []),
        ],
        problem: preview.problem ?? null,
      }));
      if (project && !project.repository) project.repository = link?.connection.remoteUrl ?? null;
    } catch (err) {
      const cli = toCliError(err);
      if (cli.code === 'not_found')
        problems.push({
          code: 'not_found',
          message: `Project ${projectRef.slug ?? projectRef.ref} was not found on ${serverUrl}${typeof auth?.organization === 'string' ? ` in organization ${auth.organization}, which this sign-in is for` : ''}.`,
          hint:
            projectRef.source === 'link'
              ? LINKED_PROJECT_UNSEEN
              : 'See the projects you can open with `eigenpal projects list`.',
        });
      else if (cli.code === 'network') {
        server.reachable = false;
        setExitCode(1);
        problems.push({ code: cli.code, message: cli.message, hint: cli.hint });
      } else problems.push({ code: cli.code, message: cli.message, hint: cli.hint });
    }
  }
  // Outside a clone, unless a project was named: the projects you can open (also when the only one was assumed).
  if (
    client &&
    !root &&
    (!projectRef || projectRef.source === 'only' || projectRef.source === 'key')
  ) {
    try {
      const rows = (await listProjectsForKey(client)).data as Array<{ id: string; slug: string }>;
      projects = rows.map((row) => ({
        slug: row.slug,
        id: row.id,
        url: studioUrl(serverUrl, row.slug, ''),
      }));
    } catch (err) {
      const cli = toCliError(err);
      problems.push({ code: cli.code, message: cli.message, hint: cli.hint });
    }
  }

  // Outside a clone: not a problem, but where to go next. Record commands work
  // here too (they read the server), so a clone is only the way to change source.
  // Several projects and none named: no project is "the" next one, so `next`
  // stays empty and `note` lists them unranked.
  const next: string[] = [];
  let note: string | null = null;
  if (!root && auth) {
    // Clones below this folder first (cd into one), then a clone of each project you can open.
    for (const dir of linkedFoldersBelow(process.cwd()))
      next.push(`cd ${shellPath(relative(process.cwd(), dir) || '.')}`);
    const slug = projectRef ? (project?.slug ?? projectRef.slug ?? projectRef.ref) : null;
    if (slug) next.push(`eigenpal clone ${slug}`);
    else if (projects?.length) {
      for (const p of projects.slice(0, 10)) next.push(`eigenpal clone ${String(p.slug)}`);
      if (projects.length > 1)
        note = `Not in a project folder, and no project named: pass --project <slug> to read one (${projects.map((p) => p.slug).join(', ')}), or clone one and work in its folder.`;
    }
  }

  const gitRoot = root ? (gitTopLevel(root) ? root : null) : null;
  const local = gitRoot ? localState(gitRoot, liveCommit) : null;
  // The builds this folder's author waits for: the production branch's and the one of the branch here.
  sayBuildWarnings(latestBuild);
  sayBuildWarnings(previewBuilds.get(local?.branch ?? ''));
  // A clone the server resolved to a project (by its repository and folder) is not unlinked.
  if (root && !link && !project)
    problems.push({
      code: 'not_linked',
      message: 'This project folder is not linked to a project on the server.',
      hint: 'Run `eigenpal link` in this folder, or create the project from this repository with `eigenpal projects create`.',
    });
  if (local?.gitLfs && !gitLfsInstalled())
    problems.push({
      code: 'git_lfs_missing',
      message:
        'This project stores dataset files with Git LFS (.gitattributes), and Git LFS is not installed: they cannot be read or added here.',
      hint: 'Install Git LFS (`brew install git-lfs` on macOS, `sudo apt install git-lfs` on Debian or Ubuntu), then run `git lfs install`.',
    });

  const tracked = String(project?.trackedBranch ?? 'the tracked branch');
  if (local?.mergedIntoLive)
    note = `This commit is live: ${tracked} holds it through a merge commit (from a release or from \`eigenpal projects create\`), with exactly these files, so ${String(project?.slug ?? 'this project')}'s source is what is live. Your next change can go on from this branch (a release merges ${tracked} into it first), or start from ${tracked}: \`git switch ${String(project?.trackedBranch ?? 'main')}\`, \`git pull\`.`;
  else if (local?.sameFilesAsLive)
    note = `This commit holds exactly the files that are live (this branch reached ${tracked} as one squash merge, from a release or from \`eigenpal projects create\`, so its commits are not in the live history): ${String(project?.slug ?? 'this project')}'s source is what is live. Start your next change from ${tracked}: \`git switch ${String(project?.trackedBranch ?? 'main')}\`, \`git pull\`.`;
  else if (local?.otherFoldersDiffer)
    note = `This commit differs from the live one only in other folders of the repository (other projects), so ${String(project?.slug ?? 'this project')}'s source is what is live (local.differsFromLive false).`;
  const doc = {
    cli: CLI_VERSION,
    server,
    auth,
    project,
    local: local
      ? (({ otherFoldersDiffer: _, sameFilesAsLive: __, mergedIntoLive: ___, ...rest }) => rest)(
          local
        )
      : null,
    live,
    goingLive,
    environments,
    environmentsFrom,
    previews,
    projects,
    problems,
    note:
      note ??
      setupNote ??
      (goingLive
        ? `Nothing is live yet: the first build of ${String(project?.trackedBranch ?? 'the live branch')} (${String(goingLive.commit)}) ${goingLiveWords(String(goingLive.status))}, and it goes live without a release or an eval when it finishes (usually within a minute or two). Run \`eigenpal status\` again then.`
        : null),
    next,
  };
  emit(doc, (value) => renderStatus(value as typeof doc));
}

/** Where the first build stands, as words after its commit. */
function goingLiveWords(status: string): string {
  if (status === 'waiting')
    return 'has not started yet (the server picks the branch up within a minute)';
  if (status === 'queued') return 'is waiting for a worker';
  if (status === 'activating') return 'is built and going live';
  return 'is building';
}

/** A release as its number (`1.5.1`), also where the server names it by tag (`finance-ops/v1.5.1`). */
function releaseVersion(value: string | null | undefined): string | null {
  if (!value) return null;
  return exactVersion(value) ?? value;
}

function renderStatus(doc: {
  cli: string;
  server: { url: string; reachable: boolean | null };
  auth: Record<string, unknown> | null;
  project: Record<string, unknown> | null;
  local: Omit<
    ReturnType<typeof localState>,
    'otherFoldersDiffer' | 'sameFilesAsLive' | 'mergedIntoLive'
  > | null;
  live: Record<string, unknown> | null;
  goingLive: Record<string, unknown> | null;
  environments: Array<Record<string, unknown>>;
  environmentsFrom: 'project' | 'installation' | null;
  previews: Array<Record<string, unknown>> | null;
  projects: Array<Record<string, unknown>> | null;
  problems: StatusProblem[];
  note: string | null;
  next: string[];
}): string {
  const rows: Array<[string, string]> = [];
  const dim = pc.dim;
  rows.push([
    'Server',
    `${doc.server.url}${doc.server.reachable === false ? pc.red(' (not reachable)') : ''}`,
  ]);
  rows.push([
    'Signed in',
    doc.auth
      ? `${doc.auth.user ?? doc.auth.keyId} in ${doc.auth.organization}${doc.auth.profile ? dim(` (profile ${doc.auth.profile})`) : dim(' (EIGENPAL_API_KEY)')}${doc.auth.keyProject ? dim(`, key for project ${doc.auth.keyProject}`) : ''}`
      : pc.yellow('no'),
  ]);
  if (Array.isArray(doc.auth?.modules))
    rows.push(['Modules', doc.auth.modules.join(', ') || 'none']);
  if (doc.project)
    rows.push([
      'Project',
      `${pc.bold(String(doc.project.slug))}${doc.project.trackedBranch ? dim(` tracks ${doc.project.trackedBranch}`) : ''}  ${dim(String(doc.project.url))}`,
    ]);
  if (Array.isArray(doc.project?.queues) && doc.project.queues.length)
    rows.push(['Built queues', doc.project.queues.join(', ')]);
  if (doc.local) {
    const l = doc.local;
    const parts = [
      l.uncommitted ? `${l.uncommitted} uncommitted` : null,
      l.unpushed ? `${l.unpushed} unpushed` : null,
      l.aheadOfLive
        ? `${l.aheadOfLive} ahead of live${doc.project?.path ? ` (commits touching ${String(doc.project.path)}/)` : ''}`
        : null,
      l.behindLive ? `${l.behindLive} behind live` : null,
      l.differsFromLive === false &&
      l.commit &&
      doc.live?.commit &&
      !String(doc.live.commit).startsWith(String(l.commit)) &&
      !l.aheadOfLive &&
      !l.behindLive
        ? 'same files as live here'
        : l.differsFromLive === false &&
            l.commit &&
            doc.live?.commit &&
            !String(doc.live.commit).startsWith(String(l.commit))
          ? 'same as live here (other folders of the repository differ)'
          : null,
    ].filter(Boolean);
    rows.push([
      'Local',
      `${l.branch ?? 'detached'} at ${l.commit ?? '-'}${parts.length ? `  ${parts.join(', ')}` : dim('  clean')}`,
    ]);
  }
  if (doc.project)
    rows.push([
      // An environment called live is not said twice ("Live in live").
      doc.live?.environment && String(doc.live.environment).toLowerCase() !== 'live'
        ? `Live in ${String(doc.live.environment)}`
        : 'Live',
      doc.live
        ? `${doc.live.commit}${doc.live.release ? ` (release ${doc.live.release})` : dim(' (not released)')}`
        : doc.goingLive
          ? `nothing yet: the first build (${String(doc.goingLive.commit)}) ${goingLiveWords(String(doc.goingLive.status))} and goes live without a release when it finishes`
          : // The path is null until the server answered for the project: what is live is not known then.
            dim(doc.project.path === null ? 'not known, see below' : 'nothing live yet'),
    ]);
  const width = Math.max(...rows.map(([label]) => label.length));
  const lines = rows.map(([label, value]) => `${dim(label.padEnd(width))}  ${value}`);
  if (doc.environments.length) {
    // By name, from the project: only these exist (no environment is assumed).
    lines.push(
      '',
      `${pc.bold('Environments of this project')}: ${doc.environments.map((e) => String(e.name)).join(', ')}${
        doc.environmentsFrom === 'project'
          ? dim(' (from eigenpal.config.ts)')
          : doc.environmentsFrom === 'installation'
            ? dim(" (from the server's promotion routes: list them in eigenpal.config.ts)")
            : ''
      }`
    );
    for (const env of doc.environments) {
      const request = env.request as {
        release: string | null;
        check: string | null;
        url: string;
      } | null;
      const check =
        request?.check === 'failed' ? pc.yellow('check failed') : (request?.check ?? 'open');
      lines.push(
        `  ${String(env.name).padEnd(10)} ${env.release ?? dim(doc.live ? 'no release' : doc.goingLive ? 'no release yet (first build on its way)' : 'no release, nothing live')}${request ? `  request ${request.release ?? ''} ${check} ${dim(request.url)} ${dim('(a person merges it in the Git host)')}` : ''}`
      );
      if (env.branch)
        lines.push(
          `  ${''.padEnd(10)} ${dim(`${env.repository ? `${String(env.repository)} ` : ''}${String(env.branch)}${env.path && env.path !== '.' ? ` ${String(env.path)}/` : ''}`)}`
        );
      if (env.problem) lines.push(`  ${''.padEnd(10)} ${pc.yellow(String(env.problem))}`);
    }
  }
  if (doc.previews?.length) {
    lines.push('', pc.bold('Branch previews'));
    for (const preview of doc.previews) {
      const state = String(preview.state);
      const label =
        state === 'ready'
          ? pc.green('ready')
          : state === 'failed'
            ? pc.yellow('failed')
            : state === 'waiting_for_slot'
              ? dim('waiting for a slot')
              : dim('building');
      const names = (preview.automations as string[]).slice(0, 3);
      const example =
        state === 'ready' && names[0]
          ? dim(`  eigenpal run ${names[0]}@${String(preview.branch)}`)
          : '';
      lines.push(`  ${String(preview.branch)} at ${String(preview.commit)}  ${label}${example}`);
      if (preview.problem) lines.push(`    ${pc.yellow(String(preview.problem))}`);
    }
  }
  if (doc.projects) {
    lines.push('', pc.bold('Projects you can open'));
    if (doc.projects.length === 0) lines.push(dim('  none yet: eigenpal init <name>'));
    for (const p of doc.projects) lines.push(`  ${p.slug}  ${dim(`eigenpal clone ${p.slug}`)}`);
  }
  if (doc.problems.length) {
    lines.push('');
    for (const p of doc.problems) lines.push(`${pc.yellow('!')} ${p.message}`, `  ${dim(p.hint)}`);
  }
  if (doc.note) lines.push('', dim(doc.note));
  if (doc.next.length) {
    lines.push(
      '',
      dim(
        doc.project
          ? `Not a clone of ${String(doc.project.slug)}: clone it to change its source.`
          : 'Not in a project folder: clone one to change its source.'
      )
    );
    lines.push(`${dim('Next:')} ${doc.next.join('   ')}`);
  }
  return `${lines.join('\n')}\n`;
}
