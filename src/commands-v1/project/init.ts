import { ROOT_CONFIG_FILE } from '@eigenpal/types';
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import {
  CliError,
  defineCommand,
  emitChange,
  emitList,
  LIST_FLAGS,
  localSource,
  paginate,
  progress,
  resolveContext,
  warning,
  type HandlerContext,
  type ResolvedContext,
} from '../../kernel';
import { studioOrigin } from '../../lib/api-paths';
import { git } from '../../lib/git';
import { remoteRepositoryPath } from '../../lib/link';
import { projectIdFromOrigin, readProjectConnection } from '../../lib/project';
import { studioUrl } from '../../lib/studio-url';
import { configureGitSignIn, gitInstalled, gitLfsInstalled, lfsBesideCheck } from './lib/git-setup';
import {
  createProjectRemote,
  initRefusal,
  originOf,
  projectNameProblem,
  projectSlug,
  type ProjectRemoteResult,
} from './lib/remote';
import {
  DEFAULT_STARTER,
  isStarterName,
  isValidProjectName,
  lfsReady,
  missingIgnoreLines,
  pushedToOrigin,
  resolveStartersRoot,
  scaffold,
  STARTER_DESCRIPTIONS,
  STARTER_NAMES,
  writeLockfile,
  type StarterName,
} from './lib/scaffold';
import { applySetup, planSetup, type CiHost, type SetupChange } from './lib/setup';
import { installSkillForTools } from './lib/skills';
import { ciFor } from './setup';

export const init = defineCommand({
  path: 'init',
  sdk: { local: 'Writes a new project folder from a starter on this machine.' },
  lane: 'P',
  group: 'project',
  summary: 'Write a new project: files only in a GitHub or GitLab clone, else on EigenPal Git.',
  description:
    'In a clone of a GitHub or GitLab repository it only writes the files, into the folder you are in (or --dir), next to what the repository holds, and needs no sign-in, and without --starter it writes the one-step blank starter (the first commit goes live as it is); the project is named after the folder of the clone (after the repository when the folder only repeats its name or is a generic one such as repo) unless you name it. A package.json the clone has is merged: what the project needs is added, and what it holds stays. Commit them, then `eigenpal projects create` pushes them to the production branch and creates the project. Elsewhere it creates the project on EigenPal Git, which EigenPal cloud and the single-node image have (a Helm install answers conflict: use a GitHub or GitLab clone there): without --no-remote it needs a sign-in, and nothing is written when the name is taken. It installs the EigenPal skill for the coding tools the project uses, and runs `eigenpal setup` without its lint step: a pre-push hook that runs `eigenpal check` and, in a GitHub or GitLab clone, the CI job that runs it on every pull or merge request.',
  args: [{ name: 'name', summary: 'Project name (default: the folder name)' }],
  flags: [
    {
      name: 'starter',
      type: 'string',
      value: '<name>',
      summary:
        'The starter project (default: payment-review, or blank in a GitHub or GitLab clone); `eigenpal starters list` shows them',
    },
    {
      name: 'dir',
      type: 'string',
      value: '<dir>',
      summary:
        'Target folder (default ./<name>, or . without a name or in a GitHub or GitLab clone)',
    },
    {
      name: 'remote',
      type: 'boolean',
      default: true,
      summary: 'Only write files; do not create the project on EigenPal Git',
    },
  ],
  examples: [
    'eigenpal init finance-ops',
    'eigenpal init --dir .',
    'eigenpal init invoices --starter pdf-extraction',
    'eigenpal init scratch --no-remote',
  ],
  result: [
    'project',
    'path',
    'repository',
    'starter',
    'skills[]{tool,path,state}',
    'setup[]{file,action,message} (what `eigenpal setup` wrote: the pre-push hook, and CI in a GitHub or GitLab clone)',
    'url',
    'changed',
    'next[]',
  ],
  exitCodes: {
    0: 'created (or already set up)',
    1: 'the project was scaffolded but creating or pushing it failed: run the command in next',
    2: 'bad name or starter: eigenpal starters list',
    4: 'not signed in or not allowed: eigenpal auth login, or add --no-remote',
    6: 'the folder is not empty, the project exists, or this server has no EigenPal Git: see next',
  },
  confirm: 'reversible',
  seeAlso: ['eigenpal starters list', 'eigenpal clone <project>', 'eigenpal status'],
  handler: runInit,
});

export const startersList = defineCommand({
  path: 'starters list',
  sdk: { local: 'Lists the starter projects bundled with the CLI.' },
  lane: 'P',
  group: 'project',
  summary: 'The starter projects `eigenpal init --starter <name>` can create.',
  flags: [...LIST_FLAGS],
  examples: [
    'eigenpal starters list',
    'eigenpal starters list --json',
    'eigenpal init invoices --starter pdf-extraction',
  ],
  result: ['items[]{name,default,description}', 'nextCursor'],
  exitCodes: { 0: 'listed' },
  confirm: 'read',
  seeAlso: ['eigenpal init [name]'],
  handler: async (ctx) => {
    const page = await paginate(
      ctx,
      localSource(async () =>
        STARTER_NAMES.map((name) => ({
          name,
          default: name === DEFAULT_STARTER,
          description: STARTER_DESCRIPTIONS[name],
        }))
      )
    );
    emitList(page, {
      noun: 'starters',
      columns: [
        { key: 'name', header: 'STARTER' },
        { key: 'description', header: 'DESCRIPTION' },
      ],
    });
  },
});

async function runInit(ctx: HandlerContext): Promise<void> {
  const given = ctx.args.name as string | undefined;
  const dirFlag = ctx.flags.dir as string | undefined;
  if (dirFlag !== undefined && !dirFlag.startsWith('/') && dirFlag.split(/[/\\]/).includes('..'))
    throw new CliError('invalid_value', `--dir ${dirFlag} leaves this folder.`, {
      hint: 'Pass an absolute path if you mean it.',
    });
  // In a clone of a GitHub or GitLab repository the project goes where you are, never in a new ./<name>.
  const inHostClone = dirFlag === undefined && hostCloneOf(process.cwd()) !== null;
  const target = resolve(process.cwd(), dirFlag ?? (inHostClone ? '.' : (given ?? '.')));
  // In a clone of a GitHub or GitLab repository the project is named after the folder it sits in: a
  // folder you named when cloning (`git clone <url> invoices`) names the project. A folder that only
  // repeats the repository, or a generic one (`repo`), gives the repository's name.
  const host = hostCloneOf(target);
  const folder = basename(target);
  const name =
    given ??
    (host && host.root === target && (GENERIC_FOLDERS.has(folder) || !isValidProjectName(folder))
      ? repositoryName(host.origin)
      : null) ??
    folder;
  if (!isValidProjectName(name))
    throw new CliError('invalid_value', `"${name}" is not a project name.`, {
      hint: 'Use lowercase letters, digits, - and _ (for example parse-invoices), at most 60 characters.',
    });
  // In a clone the first commit goes live as it is (`projects create`), so it holds the one-step blank
  // starter unless one is asked for: a project built from your own brief does not ship an example.
  const starter = (ctx.flags.starter as string | undefined) ?? (host ? 'blank' : DEFAULT_STARTER);
  if (!isStarterName(starter))
    throw new CliError('invalid_value', `There is no starter "${starter}".`, {
      hint: `The starters are: ${STARTER_NAMES.join(', ')} (eigenpal starters list).`,
      next: ['eigenpal starters list'],
    });
  const shown = relative(process.cwd(), target) || '.';
  // In a clone of a GitHub or GitLab repository the project lives there: write the files only.
  if (host) return initInHostClone(starter, target, name, shown, host.origin);
  const remote = ctx.flags.remote !== false;

  // A scaffold whose repository or push did not go through: running init again finishes it.
  const origin = originOf(target);
  if (
    remote &&
    existsSync(join(target, ROOT_CONFIG_FILE)) &&
    (!origin || projectIdFromOrigin(origin))
  ) {
    if (origin && pushedToOrigin(target)) {
      const linked = safeLink(target);
      emitChange(
        {
          project: linked?.project.slug ?? projectSlug(name),
          path: shown,
          repository: origin,
          starter: null,
          skills: [],
          url: linked ? studioUrl(linked.baseUrl, linked.project.slug, '') : null,
        },
        {
          changed: false,
          message: `Already set up: ${shown} is linked to project ${linked?.project.slug ?? name}. Nothing to do.`,
          next: ['eigenpal status'],
        }
      );
      return;
    }
    const resolved = await signIn(ctx);
    await assertMayInit(resolved, null);
    assertGit();
    progress(`${shown} is already scaffolded; creating its repository.`);
    await writeLockfile(target);
    const created = await finishRemote(target, name, shown, resolved);
    return done({ target, shown, name, starter: null, created, resolved });
  }

  if (existsSync(target) && readdirSync(target).some((entry) => entry !== '.git'))
    throw new CliError('already_exists', `${shown} exists and is not empty.`, {
      hint: `Pick an empty folder (--dir <dir>), or another name.`,
    });

  // Signed in, and the name is free, before a file is written.
  let resolved: ResolvedContext | null = null;
  if (remote) {
    resolved = await signIn(ctx);
    await assertMayInit(resolved, filesOnlyCommand(ctx, name));
    const problem = await projectNameProblem(resolved.config, name);
    if (problem)
      throw new CliError(
        /API key belongs to project/.test(problem) ? 'key_for_other_project' : 'already_exists',
        problem
      );
  }

  if (remote) assertGit();

  // EigenPal Git serves Git LFS: dataset files go there when git-lfs is set up on this machine.
  scaffold(starter, join(resolveStartersRoot(), starter), target, name, {
    lfs: remote && lfsReady(),
  });
  progress(`Wrote the ${starter} starter into ${folderName(shown)}.`);
  let created: (ProjectRemoteResult & { ok: true }) | null = null;
  if (remote && resolved) {
    await writeLockfile(target);
    created = await finishRemote(target, name, shown, resolved);
  }
  return done({ target, shown, name, starter, created, resolved });
}

/** Folder names that say nothing about the project: a clone in one is named after its repository. */
const GENERIC_FOLDERS = new Set([
  'repo',
  'repository',
  'clone',
  'src',
  'app',
  'code',
  'project',
  'workspace',
  'work',
]);

/**
 * README.md, .gitignore and .gitattributes of the repository stay; the starter's are left out
 * (the lines the project needs are added to a kept .gitignore).
 */
const KEPT_FROM_REPOSITORY = new Set(['README.md', '.gitignore', '.gitattributes']);

/**
 * Hosts known to serve Git LFS. A self-hosted GitHub or GitLab (or another host) may have it off,
 * so there dataset files stay plain Git files unless the user turns LFS on in .gitattributes.
 */
const LFS_HOSTS = new Set(['github.com', 'gitlab.com']);

export function originServesLfs(origin: string): boolean {
  const host =
    origin.match(/^[a-z+]+:\/\/(?:[^@/]+@)?([^/:]+)/i)?.[1] ??
    origin.match(/^[^@/]+@([^:/]+):/)?.[1];
  return host ? LFS_HOSTS.has(host.toLowerCase()) : false;
}

/**
 * Whether `git add` in this clone stores dataset files with Git LFS, turning it on for the clone
 * (`git lfs install --local`, nothing outside its .git) when git-lfs is installed but was never set
 * up. Dogfood R6 #36: git-lfs 3.8.1 was installed, `git lfs install` had never run, and init left the
 * LFS lines commented out although the docs say it turns them on.
 */
function lfsOnInClone(target: string): boolean {
  if (lfsReady(target)) return true;
  if (!gitLfsInstalled()) return false;
  const install = git(target, ['lfs', 'install', '--local']);
  if ((install.ok || lfsBesideCheck(target, install.stderr)) && lfsReady(target)) {
    progress(
      'Turned on Git LFS for this clone (git lfs install --local): dataset files go to LFS.'
    );
    return true;
  }
  // git-lfs refuses a clone with a pre-push hook of its own (exit 2) after it has set the filter, so
  // the clone would read as LFS-ready without the hook that uploads LFS files on push. Undo the filter
  // (it was not set before: lfsReady said so) and leave the LFS lines commented out.
  git(target, ['config', '--local', '--remove-section', 'filter.lfs']);
  const reason = install.stderr.split('\n').find((line) => line.trim()) ?? 'no output';
  warning(
    'git_lfs_not_set_up',
    `Git LFS is installed but could not be turned on for this clone (${reason.trim()}), so dataset files stay plain Git files. Run \`git lfs install --local\` and resolve what it reports, then remove the \`#\` from the LFS lines in .gitattributes.`
  );
  return false;
}

/**
 * The clone `target` is in (itself or a folder above it), when its origin is a repository on
 * another Git host (GitHub, GitLab) rather than an EigenPal Git project.
 */
export function hostCloneOf(target: string): { root: string; origin: string } | null {
  for (let dir = target; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) {
      const origin = originOf(dir);
      return origin && !projectIdFromOrigin(origin) ? { root: dir, origin } : null;
    }
    if (dirname(dir) === dir) return null;
  }
}

function filesUnder(root: string, rel = ''): string[] {
  return readdirSync(join(root, rel)).flatMap((entry) => {
    const path = rel ? `${rel}/${entry}` : entry;
    return statSync(join(root, path)).isDirectory() ? filesUnder(root, path) : [path];
  });
}

/**
 * Scaffold into a clone of another host's repository: beside the files it holds, never over one
 * (its README.md and .gitignore stay). Nothing is created on EigenPal and no sign-in is needed:
 * the user commits and pushes, then imports the repository in Studio (or its push builds it).
 */
async function initInHostClone(
  starter: StarterName,
  target: string,
  name: string,
  shown: string,
  origin: string
): Promise<void> {
  if (existsSync(join(target, ROOT_CONFIG_FILE)))
    throw new CliError('already_exists', `${shown} already holds an EigenPal project.`, {
      hint: 'Run eigenpal check there, or pick another folder with --dir <folder>.',
      next: ['eigenpal check'],
    });
  const staging = mkdtempSync(join(tmpdir(), 'eigenpal-init-'));
  // The starter's workflow folder, so the message can say where the example went.
  let starterFolder: string | undefined;
  let mergedPackageJson = false;
  try {
    scaffold(starter, join(resolveStartersRoot(), starter), staging, name, {
      lfs: originServesLfs(origin) && lfsOnInClone(target),
    });
    // A package.json of the clone (often one `npm install @eigenpal/cli` wrote) is merged, not replaced.
    const ownPackage = join(target, 'package.json');
    const mergedPackage = existsSync(ownPackage)
      ? mergePackageJson(
          shown,
          readFileSync(ownPackage, 'utf8'),
          readFileSync(join(staging, 'package.json'), 'utf8')
        )
      : null;
    const files = filesUnder(staging).filter(
      (path) =>
        !(KEPT_FROM_REPOSITORY.has(path) && existsSync(join(target, path))) &&
        !(path === 'package.json' && mergedPackage !== null)
    );
    const taken = files.filter((path) => existsSync(join(target, path)));
    if (taken.length)
      throw new CliError(
        'already_exists',
        `${shown} already has ${taken.slice(0, 3).join(', ')}${taken.length > 3 ? ` and ${taken.length - 3} more` : ''}, which the starter would replace. Nothing was written.`,
        {
          hint: `Move ${taken.length > 1 ? 'those files' : 'that file'} out of the way and run init again, or put the project in a folder of the clone: \`eigenpal init ${name} --dir <folder>\` (that folder becomes the project's folder in the repository).`,
          next: [`eigenpal init ${name} --dir ${name}`],
        }
      );
    if (mergedPackage !== null) {
      writeFileSync(ownPackage, mergedPackage);
      mergedPackageJson = true;
    }
    // What the repository already holds in this folder is its own: `npm run format` leaves it as it
    // is. A folder the starter also writes into (often `.github`) is listed by its own entries, so
    // the starter's files in it stay formatted.
    const ownEntries = (rel: string): string[] =>
      readdirSync(join(target, rel)).flatMap((entry) => {
        const path = rel ? `${rel}/${entry}` : entry;
        if (!rel && ['.git', '.gitignore', '.gitattributes', 'node_modules'].includes(entry))
          return [];
        const shared =
          files.some((file) => file.startsWith(`${path}/`)) &&
          statSync(join(target, path)).isDirectory();
        return shared ? ownEntries(path) : [path];
      });
    const own = existsSync(target) ? ownEntries('') : [];
    for (const path of files) cpSync(join(staging, path), join(target, path));
    if (own.length && files.includes('.prettierignore'))
      appendFileSync(
        join(target, '.prettierignore'),
        `# The repository's own files, there before EigenPal: npm run format leaves them as they are.\n${own
          .sort()
          .map((entry) => `/${entry}`)
          .join('\n')}\n`
      );
    const workflow = files.find((path) => path.endsWith('/workflow.ts'));
    if (workflow) {
      const folder = workflow.slice(0, -'/workflow.ts'.length);
      starterFolder = shown === '.' ? folder : `${shown}/${folder}`;
    }
    // The repository's own .gitignore stays; it gets what keeps node_modules and secrets out.
    const ignore = join(target, '.gitignore');
    if (!files.includes('.gitignore') && existsSync(ignore)) {
      const text = readFileSync(ignore, 'utf8');
      const missing = missingIgnoreLines(text);
      if (missing.length)
        appendFileSync(
          ignore,
          `${text === '' || text.endsWith('\n') ? '' : '\n'}# EigenPal project\n${missing.join('\n')}\n`
        );
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  progress(`Wrote the ${starter} starter into ${folderName(shown)}.`);
  // A merged package.json needs its lockfile brought up to date, so the server's install matches it.
  await writeLockfile(target, { refresh: mergedPackageJson });
  const skills = installSkillForTools(target);
  const { changes: setup, next: setupNext } = setUpChecks(target, ciFor(undefined, origin));
  const cd = shown === '.' ? '' : `cd ${shown} && `;
  const slug = projectSlug(name);
  emitChange(
    {
      project: slug,
      path: shown,
      repository: remoteRepositoryPath(origin) ?? origin,
      starter,
      skills,
      setup,
      url: null,
    },
    {
      changed: true,
      message: `Wrote the project files in ${folderName(shown)}${setupNote(setup)}${starterFolder ? `, with the ${starter} starter in ${starterFolder} (an example: delete that folder if you do not want it)` : ''}. Commit them, then \`eigenpal projects create ${slug}\` pushes them to the production branch and creates the project from the repository. The production branch is live: what that first commit holds goes live, and later changes ship from a branch with \`eigenpal release\`.`,
      next: [
        `${cd}npm install`,
        ...setupNext,
        'eigenpal check',
        'git add . && git commit -m "Add EigenPal project"',
        `${cd}eigenpal projects create ${slug}`,
      ],
    }
  );
}

/**
 * The clone's package.json with what the starter's needs: its dependencies, scripts, `private` and
 * `"type": "module"`. What the clone has already stays (its versions, scripts and name).
 */
export function mergePackageJson(shown: string, own: string, starter: string): string {
  let mine: Record<string, unknown>;
  try {
    mine = JSON.parse(own) as Record<string, unknown>;
  } catch (err) {
    throw new CliError(
      'invalid_value',
      `${shown === '.' ? '' : `${shown}/`}package.json is not valid JSON: ${(err as Error).message}`,
      {
        hint: 'Fix it (or move it away), then run init again.',
      }
    );
  }
  const theirs = JSON.parse(starter) as Record<string, Record<string, string> | string | boolean>;
  if (mine.type !== undefined && mine.type !== 'module')
    throw new CliError(
      'conflict',
      `package.json says "type": "${String(mine.type)}", and an EigenPal project is an ES module project ("type": "module"). Nothing was written.`,
      {
        hint: 'Set "type": "module" in package.json, or put the project in a folder of the clone: eigenpal init <name> --dir <folder>.',
      }
    );
  const out: Record<string, unknown> = { ...mine };
  out.name ??= theirs.name;
  out.private ??= true;
  out.type = 'module';
  const has = (dep: string) =>
    [mine.dependencies, mine.devDependencies].some(
      (deps) => !!deps && typeof deps === 'object' && dep in (deps as object)
    );
  for (const key of ['scripts', 'dependencies', 'devDependencies'] as const) {
    const merged: Record<string, string> = { ...((mine[key] as Record<string, string>) ?? {}) };
    for (const [k, v] of Object.entries((theirs[key] as Record<string, string>) ?? {}))
      if (key === 'scripts' ? merged[k] === undefined || isNpmPlaceholder(k, merged[k]) : !has(k))
        merged[k] = v;
    out[key] = merged;
  }
  return `${JSON.stringify(out, null, 2)}\n`;
}

/** The `test` script `npm init` writes, which always fails: `eigenpal check --tests` would fail on it. */
function isNpmPlaceholder(name: string, script: string | undefined): boolean {
  return (
    name === 'test' && /^echo "Error: no test specified" && exit 1$/.test(script?.trim() ?? '')
  );
}

/** The name of the repository an origin points at (`acme/invoices.git` is invoices), when it is a project name. */
function repositoryName(origin: string): string | null {
  const name = remoteRepositoryPath(origin)?.split('/').at(-1);
  return name && isValidProjectName(name) ? name : null;
}

/** `.` reads as "this folder" in a sentence. */
function folderName(shown: string): string {
  return shown === '.' ? 'this folder' : shown;
}

function safeLink(root: string) {
  try {
    return readProjectConnection(root)?.connection;
  } catch {
    return undefined;
  }
}

/** Without Git the first commit cannot be pushed: said before a project is made that would stay empty. */
function assertGit(): void {
  if (!gitInstalled())
    throw new CliError('server_error', 'Git is not installed, so nothing was created or written.', {
      hint: 'Install Git (https://git-scm.com/downloads), then run the command again.',
      next: [],
    });
}

async function signIn(ctx: HandlerContext): Promise<ResolvedContext> {
  try {
    return await resolveContext(ctx);
  } catch (err) {
    if (err instanceof CliError && err.code === 'not_signed_in')
      throw new CliError('not_signed_in', err.message, {
        hint: 'Sign in with `eigenpal auth login` to create the project on EigenPal Git, or add --no-remote to only write the files. On a server without EigenPal Git (a Helm install), or to keep the project in GitHub or GitLab, run `eigenpal init` in a clone of your repository instead (it needs no sign-in), commit, then `eigenpal projects create`.',
        next: ['eigenpal auth login'],
      });
    throw err;
  }
}

/** This `init` again with `--no-remote`: the same folder and starter. */
function filesOnlyCommand(ctx: HandlerContext, name: string): string {
  const quote = (value: string) =>
    /^[\w./@-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
  // Without a name `init` is about the current folder.
  const dir = (ctx.flags.dir as string | undefined) ?? (ctx.args.name ? undefined : '.');
  const starter = ctx.flags.starter as string | undefined;
  return [
    `eigenpal init ${name} --no-remote`,
    ...(dir ? [`--dir ${quote(dir)}`] : []),
    ...(starter ? [`--starter ${starter}`] : []),
  ].join(' ');
}

const ASK_TO_DEPLOY =
  'Ask an organization owner or admin to run this command, or to change Settings > Release rules.';

/**
 * Before a file is written or a project created. A server without EigenPal Git (a single-tenant
 * install) cannot take the project: show the supported path, a GitHub or GitLab repository. Somebody
 * the release rules do not let deploy cannot make the first push: say who can.
 */
async function assertMayInit(
  resolved: ResolvedContext,
  /** The same command writing only the files; null when they are there already. */
  filesOnly: string | null
): Promise<void> {
  const refusal = await initRefusal(resolved.config);
  if (!refusal) return;
  const next = filesOnly ? [filesOnly] : [];
  if (refusal.why === 'may_not_deploy')
    throw new CliError(
      'forbidden',
      `The organization's release rules do not let you deploy, and the first push of a new project goes live. Nothing was created${filesOnly ? ' or written' : ''}.`,
      {
        hint: `${ASK_TO_DEPLOY}${filesOnly ? ' With --no-remote init writes only the files, and they can run init in that folder later.' : ''}`,
        next,
      }
    );
  const importPage = `${studioOrigin(resolved.baseUrl)}/projects/new?source=github`;
  throw new CliError('conflict', `${refusal.reason} Nothing was written.`, {
    hint: `Projects on ${resolved.baseUrl} live in a GitHub or GitLab repository. Clone your repository, run \`eigenpal init\` inside it, commit, then run \`eigenpal projects create\` there: it pushes the files to the production branch and creates the project (or import the repository in Studio: ${importPage}).`,
    next,
  });
}

/** Git in the folder is not signed in to EigenPal: say it, and that `link` sets it up. */
function warnGitSignIn(shown: string, reason: string): void {
  warning(
    'git_sign_in_not_set_up',
    `\`git pull\` and \`git push\` in ${folderName(shown)} cannot sign in to EigenPal yet: ${reason.trim().replace(/\.$/, '')}. Run \`eigenpal link\` in the folder to set it up.`
  );
}

/** Create the repository and push; a failure after the scaffold is an error that says how to finish. */
async function finishRemote(
  target: string,
  name: string,
  shown: string,
  resolved: ResolvedContext
): Promise<ProjectRemoteResult & { ok: true }> {
  const result = await createProjectRemote({ root: target, name, config: resolved.config });
  if (result.ok) {
    // `createProjectRemote` writes the old helper name; the 1.0 helper replaces it. The project is
    // pushed by now, so a clone Git cannot be set up in is a warning.
    await configureGitSignIn({
      gitRoot: target,
      remoteUrl: result.remoteUrl,
      profile: resolved.profile?.name ?? null,
      config: resolved.config,
    }).catch((error: Error) => warnGitSignIn(shown, error.message));
    return result;
  }
  const rerun = `cd ${shown} && eigenpal init ${name} --dir .`;
  if (result.gitSignInError) warnGitSignIn(shown, result.gitSignInError);
  if (result.project && result.mayNotDeploy)
    throw new CliError(
      'forbidden',
      `Project ${result.project.slug} exists and is empty: the organization's release rules do not let you deploy, and its first push goes live.`,
      {
        hint: `The files are in ${folderName(shown)}. Ask an organization owner or admin to make the first push, or to change Settings > Release rules.`,
        next: [],
        data: { project: result.project },
      }
    );
  if (result.project && result.stage === 'git' && originOf(target))
    throw new CliError(
      'network',
      `Project ${result.project.slug} exists, but the push failed: ${result.reason}`,
      {
        // `init` signs in by itself; without the clone's sign-in a plain `git push` cannot.
        ...(result.gitSignInError
          ? {
              hint: 'The files are scaffolded and the origin is set. Run init again in the folder to push them.',
              next: [rerun],
            }
          : {
              hint: 'The files are scaffolded and the origin is set. Push them, or run init again in the folder.',
              next: [`cd ${shown} && git push -u origin HEAD:main`, rerun],
            }),
      }
    );
  const code = !result.attempted
    ? 'conflict'
    : result.signIn
      ? 'key_rejected'
      : result.rateLimited
        ? 'rate_limited'
        : /cannot create projects/.test(result.reason)
          ? 'forbidden'
          : /already has commits|already exists/.test(result.reason)
            ? 'already_exists'
            : result.conflict
              ? 'conflict'
              : /Could not reach/.test(result.reason)
                ? 'network'
                : 'server_error';
  const wait = !result.rateLimited
    ? null
    : result.retryAfterSeconds !== undefined
      ? `Wait ${result.retryAfterSeconds}s`
      : 'Wait a moment';
  // The project exists but nothing was pushed: name it, or a project this run made stays behind
  // empty and unnoticed. (A project that already has commits is someone's own, not a leftover.)
  if (result.project && code !== 'already_exists') {
    // A rerun in the folder (`--dir .`) scaffolded nothing new.
    const scaffolded = shown === '.' ? '' : `Scaffolded ${shown}. `;
    throw new CliError(
      code,
      result.createdProject
        ? `${scaffolded}Project ${result.project.slug} exists, but nothing was pushed to it: ${result.reason}`
        : `${scaffolded}Project ${result.project.slug} exists; this command pushed nothing to it: ${result.reason}`,
      {
        hint: `${result.createdProject ? 'This command created the project, and it is empty. ' : ''}${wait ? `${wait}, then finish` : 'Finish'} it from the folder: \`${rerun}\`.`,
        next: [rerun],
        data: { project: result.project },
      }
    );
  }
  throw new CliError(code, `Scaffolded ${folderName(shown)} only: ${result.reason}`, {
    hint: `${wait ? `${wait}, then` : 'When that is sorted out,'} create its repository and push from the folder: \`${rerun}\`.`,
    next: [rerun],
  });
}

async function done(input: {
  target: string;
  shown: string;
  name: string;
  starter: string | null;
  created: (ProjectRemoteResult & { ok: true }) | null;
  resolved: ResolvedContext | null;
}): Promise<void> {
  const { created, resolved, shown } = input;
  // The first commit is pushed already: the skill stays out of `git status`, or `release` would refuse.
  const skills = installSkillForTools(input.target, [], { untracked: created !== null });
  // After the push: the hook runs `eigenpal check`, which needs the project's dependencies. EigenPal Git
  // checks every push itself and runs no CI. A folder that is no repository yet (--no-remote) gets none.
  const { changes: setup, next: setupNext } = existsSync(join(input.target, '.git'))
    ? setUpChecks(input.target, [])
    : { changes: [], next: [] };
  const url = created && resolved ? studioUrl(resolved.baseUrl, created.project.slug, '') : null;
  const cd = shown === '.' ? '' : `cd ${shown} && `;
  emitChange(
    {
      project: created?.project.slug ?? projectSlug(input.name),
      path: shown,
      repository: created?.remoteUrl ?? null,
      starter: input.starter,
      skills,
      setup,
      url,
    },
    {
      changed: true,
      message: created
        ? `${created.createdProject ? `Created project ${created.project.slug} on EigenPal Git and pushed its first commit` : `Pushed the first commit to project ${created.project.slug} on EigenPal Git`}${setupNote(setup)}.`
        : `Wrote the project files in ${folderName(shown)}${setupNote(setup)} (not on EigenPal yet).`,
      url,
      next: created
        ? [`${cd}npm install`, ...setupNext, 'eigenpal check', 'eigenpal dev']
        : [`${cd}npm install`, 'eigenpal check', `eigenpal init ${input.name} --dir .`],
    }
  );
}

/**
 * `eigenpal setup` for a new project: the pre-push hook, and the CI job of the clone's host. Not
 * its lint step: the starter brings Prettier and its format scripts. A failure is a warning: the
 * project files are written, and `eigenpal setup` can run again.
 */
function setUpChecks(target: string, ci: CiHost[]): { changes: SetupChange[]; next: string[] } {
  try {
    const plan = planSetup({ projectRoot: target, hooks: true, ci, lint: false });
    applySetup(plan);
    for (const item of plan.manual) warning('setup_manual', item);
    // A hook manager's own install step (lefthook, pre-commit) makes the hook live; `npm install` is
    // already the first next step.
    return { changes: plan.changes, next: plan.next.filter((step) => !/npm install$/.test(step)) };
  } catch (err) {
    warning(
      'setup_failed',
      `Could not set up the pre-push hook and CI (${(err as Error).message}). Run \`eigenpal setup\` in the project folder.`
    );
    return { changes: [], next: [] };
  }
}

/** ", with a pre-push hook and the GitHub Actions workflow that run eigenpal check", or nothing. */
function setupNote(changes: SetupChange[]): string {
  const written = changes.filter((change) => change.action !== 'unchanged');
  if (!written.length) return '';
  const parts = [
    written.some(
      (c) => /pre-push|lefthook|pre-commit/.test(c.file) || c.message.includes('pre-push')
    )
      ? 'a pre-push hook'
      : '',
    written.some((c) => c.file.startsWith('.github/')) ? 'a GitHub Actions workflow' : '',
    written.some((c) => c.file.includes('gitlab')) ? 'a GitLab CI job' : '',
  ].filter(Boolean);
  return parts.length
    ? `, with ${parts.join(' and ')} that run${parts.length === 1 ? 's' : ''} eigenpal check`
    : '';
}
