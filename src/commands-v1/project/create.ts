/**
 * `eigenpal projects create`: a project from a GitHub or GitLab repository, from the CLI. In a clone it
 * finds the repository from the origin and the folder from where the project sits, pushes the project to
 * the production branch when that branch does not hold it yet (EigenPal builds a project from there), then
 * creates the project and links the clone.
 */
import { ROOT_CONFIG_FILE } from '@eigenpal/types';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import {
  CliError,
  confirm,
  defineCommand,
  DRY_RUN,
  emitChange,
  progress,
  resolveContext,
  toCliError,
  waitFor,
  warning,
  type HandlerContext,
} from '../../kernel';
import { ApiError, HtmlResponseError, isServerUnavailable, type ApiClient } from '../../lib/client';
import { git, gitHead, gitText, gitTopLevel } from '../../lib/git';
import { remoteRepositoryPath } from '../../lib/link';
import { discoverAtRef } from '../../lib/local-automations';
import { projectIdFromOrigin, projectRoot, writeProjectConnection } from '../../lib/project';
import { discoverRepo } from '../../lib/repo';
import { studioUrl } from '../../lib/studio-url';
import { gitLfsInstalled } from './lib/git-setup';
import { projectSlug } from './lib/remote';
import { CHECK_FAILED } from './lib/setup';
import { projectConnection, setUpLinkedGit } from './link';

export const projectsCreate = defineCommand({
  path: 'projects create',
  sdk: {
    op: 'projects.create',
    options: { repo: 'repository', dir: 'rootDirectory', branch: 'trackedBranch' },
    // A create that got no answer (a 502) is read back: the project of that name. --dry-run plans it.
    also: ['projects.get', 'projects.plan'],
  },
  lane: 'P',
  group: 'project',
  summary: 'Create a project from a GitHub or GitLab repository (in a clone, link the clone too).',
  description:
    "The way from a GitHub or GitLab repository to a project: clone it, run `eigenpal init` in the clone (it writes the project files), commit, then `eigenpal projects create`. In a clone the repository comes from the origin and the folder from where eigenpal.config.ts sits; outside one, name them with --repo and --dir. EigenPal builds a project from its production branch (--branch, default the repository's default branch), so that branch must hold eigenpal.config.ts: when it does not yet and your commit follows it (a new repository, or main checked out), the command pushes your commit there first and says so; --no-push only says what to push. A production branch that takes changes only through pull requests (a protected main, a ruleset) refuses that push: the command then pushes your commit to a branch (the one checked out, else eigenpal/add-<name>: check out a branch of your own first to choose the name), and EigenPal opens a pull request from it into the production branch and merges it through the organization's GitHub App or GitLab connection when the branch rules allow; a rule that needs an approval answers approval_required with the request, and once a person merged it, running this again creates the project. EigenPal merges that pull request with a merge commit where the repository allows one. After the create the clone's branch is brought in line with the production branch (history: fast-forwarded, or merged without a file change where the host squashed it) and pushed, so your first release from it merges cleanly; when that is not possible the output warns (history_diverged) and next holds the commands. --dry-run says when the branch is protected. EigenPal reaches the repository through the organization's GitHub App or GitLab connection (Settings > Git providers); importing a repository is for owners and admins. After the create the clone is linked (`eigenpal link`) and the first build of the production branch starts. The production branch is the live one: that first build goes live without a release, with every workflow and agent the commit holds, and has no release number (`eigenpal releases list` stays empty until your first `eigenpal release`, 0.1.0), so commit only what should be live (the starter is an example you may delete). So it first shows what goes live and asks (--yes answers, --dry-run only shows it): the workflows and agents of the commit that goes live (commit), never the working tree; uncommitted or untracked files are left out and named (leftOut, warning uncommitted_left_out), and committed files the .gitignore keeps out, such as node_modules, are named so you can remove them first (ignored, warning ignored_files_committed). Its dataset examples run once as the eval baseline (a workflow that reads project variables not set yet runs them at the first build after they are set; until then every pull request case must pass). After that, ship changes from a branch with `eigenpal release`.",
  args: [
    {
      name: 'name',
      summary:
        "Project name (default: the name in the project's package.json, else the repository's)",
    },
  ],
  flags: [
    {
      name: 'repo',
      type: 'string',
      value: '<owner/name>',
      summary: 'The repository (default: the origin of this clone); a URL works too',
    },
    {
      name: 'dir',
      type: 'string',
      value: '<folder>',
      summary: 'The folder in the repository that holds eigenpal.config.ts (default: this project)',
    },
    {
      name: 'branch',
      type: 'string',
      value: '<branch>',
      summary: "The production branch (default: the repository's default branch)",
    },
    {
      name: 'push',
      type: 'boolean',
      default: true,
      summary: 'Never push: only say what the production branch is missing',
    },
    DRY_RUN,
  ],
  examples: [
    'eigenpal projects create --dry-run',
    'eigenpal projects create invoices --yes',
    'eigenpal projects create invoices --repo acme/automations --dir invoices --yes',
  ],
  result: [
    'project',
    'id',
    'repository',
    'rootDirectory',
    'trackedBranch',
    'pushed',
    'fromBranch',
    'request',
    'live',
    'linked',
    'history{state,branch,pushed,message,next[]}',
    'note',
    'url',
    'changed',
    'next[]',
  ],
  exitCodes: {
    0: 'created (and the clone linked), or --dry-run showed what goes live',
    1: 'the push to the production branch failed (git_failed): run the push in next to see why',
    2: 'no repository to create it from, a bad name (name it with --repo), or it needs --yes',
    4: 'not signed in, or your role cannot import a repository (owners and admins can)',
    5: 'no Git connection of the organization reaches the repository: see the message',
    6: 'the name or folder is taken, the production branch lacks the project and the command may not push it, or its rules need a person to merge the pull request (approval_required): see next',
  },
  confirm: 'consequential',
  seeAlso: ['eigenpal init [name]', 'eigenpal link', 'eigenpal status'],
  handler: createProject,
});

/** `owner/name` from `--repo` (owner/name or a URL), else from the origin. */
function repositoryOf(flag: string | undefined, origin: string | null): string {
  if (flag) {
    const path = /^[\w.-]+(\/[\w.-]+)+$/.test(flag) ? flag : remoteRepositoryPath(flag);
    if (!path)
      throw new CliError('invalid_value', `--repo ${flag} is not a repository.`, {
        hint: 'Name it as owner/name (acme/automations) or by its URL.',
      });
    return path.replace(/\.git$/i, '');
  }
  if (origin && projectIdFromOrigin(origin))
    throw new CliError('already_exists', 'This clone is a project on EigenPal Git already.', {
      hint: 'Link it with `eigenpal link`.',
      next: ['eigenpal link'],
    });
  const path = origin ? remoteRepositoryPath(origin) : null;
  if (!path)
    throw new CliError('usage', 'No repository to create the project from.', {
      hint: 'Run it in a clone of your GitHub or GitLab repository, or name the repository: eigenpal projects create <name> --repo owner/name.',
    });
  return path;
}

/** The repository's default branch as this clone knows it, else main (an empty repository). */
function defaultBranchOf(top: string): string {
  const head = gitText(top, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  if (head?.startsWith('origin/')) return head.slice('origin/'.length);
  const remote = gitText(top, ['ls-remote', '--symref', 'origin', 'HEAD']);
  const named = remote?.match(/^ref: refs\/heads\/(\S+)\s+HEAD/m)?.[1];
  return named ?? 'main';
}

function packageName(root: string): string | null {
  try {
    const name = (
      JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name?: unknown }
    ).name;
    return typeof name === 'string' ? name : null;
  } catch {
    return null;
  }
}

/**
 * Make the production branch hold the project: nothing when it does, else push HEAD there when HEAD
 * holds the project and follows the branch (or the branch does not exist yet). Returns the pushed commit.
 */
async function pushProject(input: {
  /**
   * Asked right before the push, with the commit that goes live (`HEAD`, or the production branch
   * when it holds the project already); false (a dry run) pushes nothing.
   */
  before: (live: string) => Promise<boolean>;
  top: string;
  branch: string;
  configPath: string;
  repository: string;
  push: boolean;
  rerun: string;
  /** Where the commit goes when the production branch refuses a direct push. */
  landing: string;
}): Promise<{ commit: string; fromBranch: string | null } | null | false> {
  const { top, branch, configPath, repository, rerun } = input;
  const fetched = git(top, [
    'fetch',
    '-q',
    'origin',
    `refs/heads/${branch}:refs/remotes/origin/${branch}`,
  ]);
  const remoteRef = `refs/remotes/origin/${branch}`;
  const exists = fetched.ok && git(top, ['rev-parse', '--verify', '-q', remoteRef]).ok;
  if (exists && git(top, ['cat-file', '-e', `${remoteRef}:${configPath}`]).ok)
    return (await input.before(remoteRef)) ? null : false;
  const head = gitHead(top);
  if (!head || !git(top, ['cat-file', '-e', `HEAD:${configPath}`]).ok)
    throw new CliError(
      'uncommitted_changes',
      `${configPath} is not committed yet, and branch ${branch} of ${repository} does not hold it either.`,
      {
        hint: `EigenPal builds a project from its production branch. Commit the project, then run this again: it pushes the commit to ${branch}.`,
        next: ['git add . && git commit -m "Add EigenPal project"', rerun],
      }
    );
  const pushCommand = `git push origin HEAD:${branch}`;
  if (exists && !git(top, ['merge-base', '--is-ancestor', remoteRef, 'HEAD']).ok)
    throw new CliError(
      'branch_diverged',
      `Branch ${branch} of ${repository} does not hold ${configPath}, and your commit does not follow it.`,
      {
        hint: `Bring the project into ${branch} (a pull request, or merge ${branch} into your branch and push), then run this again.`,
        next: [`git pull --no-rebase origin ${branch}`, rerun],
      }
    );
  if (!input.push)
    throw new CliError(
      'unpushed_commits',
      `Branch ${branch} of ${repository} does not hold ${configPath} yet.`,
      {
        hint: `EigenPal builds a project from its production branch: push the project there (\`${pushCommand}\`), then run this again.`,
        next: [pushCommand, rerun],
      }
    );
  if (!(await input.before('HEAD'))) return false;
  // Every commit of yours that the branch lacks goes with it (never a force push): say how many.
  const count = Number(
    gitText(top, ['rev-list', '--count', exists ? `${remoteRef}..HEAD` : 'HEAD']) ?? '1'
  );
  progress(
    `Pushing ${count > 1 ? `${count} commits (up to ${head.slice(0, 7)})` : head.slice(0, 7)} to ${branch} of ${repository}: EigenPal builds the project from there, and ${branch} is the live branch, so this commit goes live with every workflow and agent it holds.`
  );
  const pushed = git(top, ['push', 'origin', `HEAD:refs/heads/${branch}`]);
  if (pushed.ok) return { commit: head, fromBranch: null };
  // A protected production branch (GH006, a ruleset, GitLab's protected branch) takes the project
  // through a pull request: the commit goes to a branch of its own, and the create opens and
  // merges the request through the organization's GitHub App or GitLab connection.
  if (PROTECTED_BRANCH.test(pushed.stderr)) {
    const landing = input.landing;
    progress(
      `${branch} of ${repository} takes changes only through a pull request (${pushRefusal(pushed.stderr)}). Pushing ${head.slice(0, 7)} to the branch ${landing} instead: EigenPal opens a pull request from it into ${branch} and merges it when the branch rules allow.`
    );
    const side = git(top, ['push', 'origin', `HEAD:refs/heads/${landing}`]);
    if (!side.ok)
      throw new CliError(
        'git_failed',
        `${branch} of ${repository} takes changes only through a pull request, and pushing to the branch ${landing} failed too: ${pushRefusal(side.stderr)}`,
        {
          hint: `Push your commit to a branch yourself (\`git push origin HEAD:${landing}\`), then run this again: it opens the pull request into ${branch}.`,
          next: [`git push origin HEAD:refs/heads/${landing}`, rerun],
        }
      );
    return { commit: head, fromBranch: landing };
  }
  throw new CliError(
    'git_failed',
    `Could not push to ${branch} of ${repository}: ${pushRefusal(pushed.stderr)}`,
    {
      hint: `Run \`${pushCommand}\` yourself to see Git's whole answer (credentials, network, the branch rules), fix the cause, then run this again.`,
      next: [pushCommand, rerun],
    }
  );
}

/**
 * What the Git host said when it refused a push: its `remote:` lines (GitHub's "GH006: Protected
 * branch update failed ... Changes must be made through a pull request."), else Git's last line.
 */
function pushRefusal(stderr: string): string {
  const lines = stderr.split('\n').map((line) => line.trim());
  // The pre-push hook of `eigenpal setup` stopped it: say so, not Git's "failed to push some refs".
  if (lines.includes(CHECK_FAILED)) return CHECK_FAILED;
  const remote = lines
    .filter((line) => line.startsWith('remote:'))
    .map((line) => line.replace(/^remote:\s*(error:\s*)?/, '').trim())
    .filter(
      (line) => line && !/^-+$/.test(line) && !/^Resolving deltas|^Processing changes/.test(line)
    );
  return (
    (remote.length ? remote.join(' ') : lines.filter(Boolean).at(-1)) ?? 'git push failed'
  ).replace(/\s+/g, ' ');
}

/** The words hosts use when a branch rule refuses a direct push. */
const PROTECTED_BRANCH =
  /GH006|GH013|protected branch|through a pull request|rule violations?|not allowed to push|push declined due to repository rule|required status check/i;

/**
 * What goes live: the workflows and agents the commit `ref` holds in the project folder (the commit
 * pushed, or the production branch when it holds the project already), never the working tree. With
 * `ref` HEAD, also what the working tree has that the commit lacks: uncommitted and untracked files,
 * and the automations only they hold, which are left out (dogfood R7 #9).
 */
export async function automationsAt(
  root: string,
  ref: string
): Promise<{
  names: string[];
  commit: string | null;
  leftOut: { files: number; automations: string[] };
  ignored: { files: number; paths: string[] };
}> {
  const listed = git(root, ['ls-tree', '-r', '-z', '--name-only', ref]);
  const paths = listed.ok ? listed.stdout.split('\0').filter(Boolean) : [];
  const names = paths.length ? (await discoverAtRef(root, ref)).automations.map((a) => a.name) : [];
  const commit = gitText(root, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]) || null;
  const ignored = committedIgnored(root, paths);
  if (ref !== 'HEAD') return { names, commit, leftOut: { files: 0, automations: [] }, ignored };
  const status = git(root, ['status', '--porcelain', '-z', '--untracked-files=all', '--', '.']);
  const files = status.ok
    ? status.stdout.split('\0').filter((entry) => /^.. /.test(entry)).length
    : 0;
  const committed = new Set(names);
  const working = files ? (await discoverRepo(root)).automations.map((a) => a.name) : [];
  return {
    names,
    commit,
    leftOut: { files, automations: working.filter((name) => !committed.has(name)) },
    ignored,
  };
}

/**
 * Files a commit holds that the project's .gitignore keeps out (node_modules, .env, build output): they
 * were committed before the .gitignore from `eigenpal init` reached the branch, and would go live with it
 * (dogfood R8: 1,942 node_modules files on main). `paths` are relative to `root`. A node_modules folder
 * counts even without a .gitignore. `paths` names the folders and files, up to 5.
 */
export function committedIgnored(
  root: string,
  paths: readonly string[]
): { files: number; paths: string[] } {
  if (paths.length === 0) return { files: 0, paths: [] };
  const checked = git(root, ['check-ignore', '--no-index', '-z', '--stdin'], {
    input: `${paths.join('\0')}\0`,
  });
  const ignored = new Set(checked.ok ? checked.stdout.split('\0').filter(Boolean) : []);
  for (const path of paths) if (/(^|\/)node_modules\//.test(path)) ignored.add(path);
  const shown: string[] = [];
  for (const path of ignored) {
    const folder = path.match(/^(.*?(?:^|\/)node_modules)\//)?.[1];
    const name = folder ? `${folder}/` : path;
    if (!shown.includes(name)) shown.push(name);
  }
  return { files: ignored.size, paths: shown.slice(0, 5) };
}

/** `a`, `a and b`, `a, b and c`. */
function listNames(names: readonly string[]): string {
  return names.length <= 1
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * How the clone's branch stands to the production branch after the create. The scaffold reached the
 * production branch through a pull request when that branch is protected; merged as a squash (or a
 * rebase) the branch holds commits the production branch has only copies of, so the first release
 * conflicts on every file both sides "added" (dogfood R7 #3). Brought in line here, never forced:
 * - `shared`: the branch is the production branch's head, or already contains it;
 * - `fast_forwarded`: the production branch only added a merge commit: the branch moved up to it;
 * - `merged`: the production branch holds exactly the branch's files (a squash): merged without a
 *   change, so both share history;
 * - `reset`: the same, with the production branch itself checked out: it moves to the server's commit;
 * - `diverged`: neither, and `next` holds the commands that reconcile it by hand.
 * The branch is pushed after a fast-forward or merge when it is on the server (and tracks it).
 */
export type CloneHistory = {
  state: 'shared' | 'fast_forwarded' | 'merged' | 'reset' | 'diverged' | 'unknown';
  branch: string | null;
  pushed: boolean;
  message: string | null;
  next: string[];
};

export function alignClone(input: {
  top: string;
  tracked: string;
  /** The branch the create pushed for its pull request, if any. */
  fromBranch: string | null;
}): CloneHistory {
  const { top, tracked } = input;
  const branch = gitText(top, ['symbolic-ref', '--short', '-q', 'HEAD']) || null;
  const remote = `refs/remotes/origin/${tracked}`;
  const result = (
    state: CloneHistory['state'],
    pushed = false,
    message: string | null = null,
    next: string[] = []
  ): CloneHistory => ({ state, branch, pushed, message, next });
  const fetched = git(top, ['fetch', '-q', 'origin', `refs/heads/${tracked}:${remote}`]);
  if (!fetched.ok || !branch) return result('unknown');
  if (git(top, ['merge-base', '--is-ancestor', remote, 'HEAD']).ok) return result('shared');
  // Push only a branch that is on the server: the one this create pushed, or one with an upstream.
  const push = (): boolean => {
    if (branch === tracked) return false;
    const onServer =
      input.fromBranch === branch ||
      git(top, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${branch}`]).ok;
    return onServer && git(top, ['push', '-q', '-u', 'origin', `HEAD:refs/heads/${branch}`]).ok;
  };
  const diverged = (): CloneHistory => {
    const steps = [`git pull --no-rebase origin ${tracked}`, 'git push'];
    return result(
      'diverged',
      false,
      `${branch} and ${tracked} do not share history (${tracked} holds your commit as a squash or a copy), so your first \`eigenpal release\` from ${branch} would conflict. Merge ${tracked} into ${branch} now and keep your side where they differ: ${steps.map((c) => `\`${c}\``).join(', then ')}.`,
      steps
    );
  };
  if (git(top, ['merge-base', '--is-ancestor', 'HEAD', remote]).ok) {
    if (!git(top, ['merge', '-q', '--ff-only', remote]).ok) return diverged();
    const pushed = push();
    return result(
      'fast_forwarded',
      pushed,
      `${branch} moved up to ${tracked} (${short(gitHead(top))})${pushed ? ' and was pushed' : ''}, so your next commit follows what is live.`
    );
  }
  const sameFiles =
    gitText(top, ['rev-parse', 'HEAD^{tree}']) === gitText(top, ['rev-parse', `${remote}^{tree}`]);
  if (sameFiles && branch === tracked && git(top, ['reset', '-q', '--keep', remote]).ok)
    return result(
      'reset',
      false,
      `${tracked} took your commit as a squash: your ${tracked} now points at the server's commit (${short(gitHead(top))}), with the same files.`
    );
  if (sameFiles && branch !== tracked) {
    // The production branch holds exactly this commit's files (a squash of it): a merge that keeps
    // every file as it is gives both one history.
    const merged = git(top, [
      'merge',
      '-q',
      '-s',
      'ours',
      '--no-edit',
      '-m',
      `Merge ${tracked} (the project's first commit) into ${branch}`,
      remote,
    ]);
    if (merged.ok) {
      const pushed = push();
      return result(
        'merged',
        pushed,
        `${tracked} took your commit as a squash, so ${branch} merged it (no file changed)${pushed ? ' and was pushed' : ''}: both share history now and your first release merges cleanly.`
      );
    }
  }
  return diverged();
}

const short = (sha: string | null | undefined) => (sha ? sha.slice(0, 7) : '-');

type ProjectPlan = {
  trackedBranch?: string;
  holdsProject?: boolean;
  protection?: string | null;
};

/** `POST /v1/projects/{name}/plan`: what the create would do, with nothing created. */
async function planProject(
  client: ApiClient,
  slug: string,
  body: { slug: string } & Record<string, unknown>
): Promise<ProjectPlan> {
  const { slug: _name, ...fields } = body;
  try {
    return (await client.post(
      `/v1/projects/${encodeURIComponent(slug)}/plan`,
      fields
    )) as ProjectPlan;
  } catch (err) {
    // No route there (a web page, or no error code as an API answer has): a server older than
    // this CLI.
    const noRoute =
      (err instanceof HtmlResponseError && err.status === 404) ||
      (err instanceof ApiError && (err.status === 404 || err.status === 405) && !err.code);
    if (noRoute)
      throw new CliError(
        'not_implemented',
        'This EigenPal server cannot plan a project create (it is older than this CLI), so --dry-run cannot check the repository. Nothing was pushed or created.',
        {
          hint: 'Run the command without --dry-run: it shows what goes live and asks before anything is pushed or created (--yes answers). Or update the server.',
          next: [`eigenpal projects create ${slug}`],
        }
      );
    throw err;
  }
}

type CreatedProject = {
  id: string;
  slug: string;
  /** The pull request EigenPal opened and merged to put `fromBranch` on the production branch. */
  request?: { number: number; url: string; method?: 'merge' | 'squash' | 'rebase' };
  repository?: string;
  trackedBranch?: string;
  rootDirectory?: string;
};

/** `acme/automations` from `https://github.com/Acme/automations.git`, for comparing repositories. */
const repositoryKey = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/\.git$/, '')
    .replace(/\/+$/, '');

/** How long a create waits for a server that stopped answering (a restart takes a minute or two). */
const READ_BACK_TIMEOUT_MS = 5 * 60_000;

/**
 * POST the project. A 502/503/504 or a lost connection does not say whether the server made it, so
 * read it back: the project of that name on that repository is the answer, else the same POST again
 * (it answers already_exists for a name someone else holds). Never a second project.
 */
async function createOrReadBack(
  client: ApiClient,
  body: { slug: string; repository: string } & Record<string, unknown>,
  context: { pushed: string | null; branch: string | null; rerun: string }
): Promise<CreatedProject> {
  try {
    return (await client.post('/v1/projects', body)) as CreatedProject;
  } catch (err) {
    if (!isServerUnavailable(err)) throw err;
  }
  progress(
    `The server did not answer the create request, so ${body.slug} may or may not exist. Reading back what it did...`
  );
  const readBack = async (): Promise<CreatedProject> => {
    const found = (await client
      .get(`/v1/projects/${encodeURIComponent(body.slug)}`)
      .catch((err: unknown) => {
        if (err instanceof ApiError && err.status === 404) return null;
        throw err;
      })) as CreatedProject | null;
    if (
      found &&
      found.repository &&
      repositoryKey(found.repository).endsWith(repositoryKey(body.repository))
    )
      return found;
    return (await client.post('/v1/projects', body)) as CreatedProject;
  };
  try {
    const { value } = await waitFor<CreatedProject>({
      poll: readBack,
      done: () => true,
      timeoutMs: READ_BACK_TIMEOUT_MS,
      intervalMs: 5000,
    });
    return value;
  } catch (err) {
    const e = toCliError(err);
    if (!isServerUnavailable(err)) throw e;
    const pushedNote = context.pushed
      ? `${context.branch ?? 'The production branch'} holds your commit ${context.pushed.slice(0, 7)} already, so running this again does not push again. `
      : '';
    throw new CliError(e.code, e.message, {
      hint: `${pushedNote}The project may have been made before the server stopped answering. Once it answers, \`eigenpal projects list\` shows it; \`${context.rerun}\` then creates it, or answers that ${body.slug} exists (link this clone with \`eigenpal link ${body.slug}\`).`,
      next: ['eigenpal projects list', context.rerun],
      status: e.status,
      cause: err,
    });
  }
}

async function createProject(ctx: HandlerContext): Promise<void> {
  const root = projectRoot(process.cwd()) ?? null;
  const top = gitTopLevel(root ?? process.cwd());
  // The origin as configured (an `insteadOf` rewrite is how git reaches it, not which repository it is).
  const origin = top ? gitText(top, ['config', '--get', 'remote.origin.url']) || null : null;
  const repository = repositoryOf(ctx.flags.repo as string | undefined, origin);
  // A clone of that repository: the folder and branch come from it, and it can push.
  const clone =
    top && origin && remoteRepositoryPath(origin) === repository.toLowerCase() ? top : null;
  const dirFlag = ctx.flags.dir as string | undefined;
  const rootDirectory = (
    dirFlag ?? (clone && root ? relative(clone, root).split('\\').join('/') : '')
  ).replace(/^\.?\/+|\/+$/g, '');
  const given = ctx.args.name as string | undefined;
  const name =
    given ?? (root && packageName(root)) ?? basename(rootDirectory || repository) ?? repository;
  const slug = projectSlug(name);
  const resolved = await resolveContext(ctx);

  const branchFlag = ctx.flags.branch as string | undefined;
  const rerun = `eigenpal projects create ${slug}${ctx.flags.repo ? ` --repo ${repository}` : ''}${dirFlag ? ` --dir ${dirFlag}` : ''}${branchFlag ? ` --branch ${branchFlag}` : ''}`;
  let landed: { commit: string; fromBranch: string | null } | null | false = null;
  let branch = branchFlag;
  if (clone) {
    if (root && !existsSync(join(root, ROOT_CONFIG_FILE)))
      throw new CliError('not_a_project', 'This folder holds no eigenpal.config.ts.', {
        hint: 'Write the project files first with `eigenpal init` in the clone.',
        next: ['eigenpal init'],
      });
    if (!root && !dirFlag)
      throw new CliError('not_a_project', 'This clone holds no EigenPal project yet.', {
        hint: 'Write the project files with `eigenpal init`, commit them, then run this again.',
        next: ['eigenpal init', 'git add . && git commit -m "Add EigenPal project"', rerun],
      });
    branch ??= defaultBranchOf(clone);
  }
  // A protected production branch refuses the push of the first commit: it then goes to this
  // branch (the one checked out, else one of its own) and through a pull request.
  const current = clone ? gitText(clone, ['symbolic-ref', '--short', '-q', 'HEAD']) : null;
  const landing = current && current !== branch ? current : `eigenpal/add-${slug}`;
  const body = {
    slug,
    repository,
    ...(rootDirectory ? { rootDirectory } : {}),
    ...(branch ? { trackedBranch: branch } : {}),
  };
  // A dry run asks the server what it would do: whether the organization reaches the repository,
  // the name and folder are free, and the production branch's rules may refuse a direct push. Its
  // own route, never a flag on the create: a server without it answers 404 and creates nothing.
  const planned = ctx.flags.dryRun === true ? await planProject(resolved.client, slug, body) : null;
  branch ??= planned?.trackedBranch;
  const protection = planned?.protection ?? null;
  // The production branch is live: its head goes live the moment the project exists. Say what that is
  // and ask, after the checks that would refuse anyway and before anything is pushed or created.
  // What goes live is a commit (the one this pushes, or the production branch's head when it holds the
  // project already), never the working tree: the plan reads it from that commit (dogfood R7 #9).
  const liveBranch = branch ?? 'Its production branch';
  let liveAutomations: string[] | null = null;
  const askLive = async (ref: string | null) => {
    const at = root && clone && ref ? await automationsAt(root, ref) : null;
    const automations = at?.names ?? null;
    liveAutomations = automations;
    const leftOut = at?.leftOut.files ? at.leftOut : null;
    const leftOutText = leftOut
      ? `Not committed, so left out of what goes live: ${leftOut.files} uncommitted or untracked file${leftOut.files === 1 ? '' : 's'} in the project folder${leftOut.automations.length ? `, holding ${listNames(leftOut.automations)}` : ''}. Commit them first if they should go live.`
      : null;
    if (leftOutText) warning('uncommitted_left_out', leftOutText);
    const ignored = at?.ignored.files ? at.ignored : null;
    const ignoredText = ignored
      ? `The commit that goes live holds ${ignored.files} file${ignored.files === 1 ? '' : 's'} the project's .gitignore keeps out (${ignored.paths.join(', ')}${ignored.files > ignored.paths.length ? ', ...' : ''}). Remove them from Git first (\`git rm -r --cached ${ignored.paths[0]}\`, then commit), or they go live with the project.`
      : null;
    if (ignoredText) warning('ignored_files_committed', ignoredText);
    // The landing branch is the checked-out one; without one of your own it is eigenpal/add-<name>.
    const ownLanding = landing !== `eigenpal/add-${slug}`;
    const pullRequestText =
      protection && !planned?.holdsProject
        ? ` ${liveBranch} takes changes only through pull requests (${protection}), so the command pushes your commit to the branch ${landing} and EigenPal opens a pull request from it into ${liveBranch} and merges it when the branch rules allow (with approvals required, a person merges it and you run this again).${ownLanding ? '' : ` To use a branch name of your own, check it out first (\`git switch -c <your-branch>\`) and run this again: the command uses the checked-out branch.`}`
        : '';
    return confirm(ctx, {
      summary: `Create project ${slug} from ${repository}${rootDirectory ? ` (folder ${rootDirectory})` : ''}. This makes ${liveBranch} live right away: its first build runs ${automations ? (automations.length ? listNames(automations) : 'no automations') : 'what it holds'}${at?.commit ? ` (commit ${short(at.commit)}${ref === 'HEAD' ? '' : `, the head of ${liveBranch}`})` : ''} in production, with no release and no eval first.${leftOutText ? ` ${leftOutText}` : ''}${ignoredText ? ` ${ignoredText}` : ''} To evaluate an automation before it is live, leave it out of this commit, create the project, then add it on a branch: push the branch, run \`eigenpal eval <name>@<branch>\` on its preview, and \`eigenpal release\` when the score is good.${pullRequestText}`,
      project: slug,
      repository,
      rootDirectory: rootDirectory || null,
      trackedBranch: branch ?? null,
      automations,
      // The commit that goes live, and what the working tree holds beyond it (left out).
      commit: at?.commit ?? null,
      leftOut,
      ignored,
      firstBuildGoesLive: true,
      ...(planned ? { protection } : {}),
      ...(protection && !planned?.holdsProject ? { landing } : {}),
    });
  };
  let asked = false;
  if (clone && branch) {
    landed = await pushProject({
      before: async (ref) => {
        asked = true;
        return askLive(ref);
      },
      top: clone,
      branch,
      configPath: rootDirectory ? `${rootDirectory}/${ROOT_CONFIG_FILE}` : ROOT_CONFIG_FILE,
      repository,
      push: ctx.flags.push !== false,
      rerun,
      landing,
    });
  }

  if (!asked && !(await askLive(null))) return;
  if (landed === false) return;
  const pushed = landed?.commit ?? null;
  const fromBranch = landed?.fromBranch ?? null;

  const created = await createOrReadBack(
    resolved.client,
    {
      ...body,
      ...(branch ? { trackedBranch: branch } : {}),
      ...(fromBranch ? { fromBranch } : {}),
    },
    { pushed, branch: branch ?? null, rerun }
  );

  // The clone is linked, so every command in it acts on the new project.
  let linked: string | null = null;
  if (clone && root) {
    const { connection } = await projectConnection(resolved, created);
    await writeProjectConnection(root, connection);
    if (gitLfsInstalled()) await setUpLinkedGit(resolved, clone, origin);
    linked = relative(process.cwd(), root) || '.';
  }
  const url = studioUrl(resolved.baseUrl, created.slug, '');
  const trackedBranch = created.trackedBranch ?? branch ?? null;
  const live = trackedBranch ?? 'the production branch';
  // The production branch is the live one: say so, since its first build goes live without a release.
  const request = created.request ?? null;
  const first = request
    ? `the merge of pull request #${request.number}`
    : pushed
      ? pushed.slice(0, 7)
      : `the head of ${live}`;
  // A squash-merged scaffold leaves the clone's branch without the production branch's history, and
  // the first release then conflicts: bring the clone in line now (dogfood R7 #3).
  const history =
    clone && trackedBranch ? alignClone({ top: clone, tracked: trackedBranch, fromBranch }) : null;
  if (history?.state === 'diverged' && history.message)
    warning('history_diverged', history.message);
  const names = liveAutomations as string[] | null;
  // One plain line first: it is live now, with no release and no eval in between (dogfood R7 #12).
  const note = `Live now, without a release or an eval: ${names ? (names.length ? listNames(names) : 'no automations') : `what ${live} holds`} (the first build of ${live}, ${first}). To score a change before it goes live, run \`eigenpal eval <name>@<branch>\` on a branch before \`eigenpal release\`; anything that reaches ${live} goes live. The dataset examples run once now as the baseline later checks compare with (a workflow that reads project variables not set yet runs them once \`eigenpal variables set\` sets them). \`eigenpal releases list\` stays empty until your first release (0.1.0).`;
  emitChange(
    {
      project: created.slug,
      id: created.id,
      repository,
      rootDirectory: created.rootDirectory ?? rootDirectory,
      trackedBranch,
      pushed,
      fromBranch,
      request,
      live: {
        branch: trackedBranch,
        release: null,
        firstBuild: request ? null : pushed,
        automations: names,
      },
      linked,
      history,
      note,
      url,
    },
    {
      changed: true,
      message: `Created project ${created.slug} from ${repository}${rootDirectory ? ` (folder ${rootDirectory})` : ''}${request ? `, after merging pull request #${request.number} (${request.url}) from ${fromBranch} into ${trackedBranch}${request.method === 'squash' ? ' as a squash commit' : ''}` : pushed ? `, after pushing ${pushed.slice(0, 7)} to ${trackedBranch}` : ''}${linked ? '; this clone is linked to it' : ''}.${history?.message && history.state !== 'diverged' ? `\n${history.message}` : ''}\n${note}`,
      url,
      next: [
        ...(history?.state === 'diverged' ? history.next : []),
        ...(linked
          ? ['eigenpal status', 'eigenpal check']
          : [`eigenpal clone ${created.slug}`, `eigenpal status --project ${created.slug}`]),
      ],
    }
  );
}
