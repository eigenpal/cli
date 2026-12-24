import { existsSync, readdirSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { z } from 'zod';
import { getProcessEnv } from '../../env';
import {
  CliError,
  defineCommand,
  emitChange,
  progress,
  resolveContext,
  warning,
} from '../../kernel';
import { invocationCwd } from '../../kernel/cwd';
import { editDistance, nearLimit } from '../../kernel/hints';
import { CLONE_RULE } from '../../lib/clone-rule';
import { gitBranch, gitOrigin } from '../../lib/git';
import { isKeyProject, listProjectsForKey } from '../../lib/key-projects';
import { remoteRepositoryPath } from '../../lib/link';
import { hideProjectConnection, writeProjectConnection } from '../../lib/project';
import { assertReachableGitRemote, gitBootstrapAuthEnv } from '../../lib/source-git';
import { studioUrl } from '../../lib/studio-url';
import { installCommandLine, installDependencies, shellPath } from './lib/dependencies';
import { AGENT_TOOL_ENTRIES, agentToolEntries, cloneRepository } from './lib/git-clone';
import {
  configureGitSignIn,
  enableGitLfs,
  gitLfsInstalled,
  gitLfsMissing,
  isEigenpalGitRemote,
} from './lib/git-setup';
import { installSkillForTools, type InstalledSkill } from './lib/skills';

export const RepositorySchema = z.object({
  gitRepositoryPath: z.string().min(1),
  remoteUrl: z.string().url(),
});

const ProjectRowSchema = z.object({
  id: z.string().min(1),
  slug: z.string().min(1),
  provider: z.string().optional(),
  repository: z.string().nullable().optional(),
  repositoryUrl: z.string().nullable().optional(),
  rootDirectory: z.string().nullable().optional(),
  archivedAt: z.string().nullable().optional(),
});

const PROVIDER_LABEL: Record<string, string> = { github: 'GitHub', gitlab: 'GitLab' };

export const clone = defineCommand({
  path: 'clone',
  sdk: {
    local: 'Clones the project repository with Git.',
    also: ['projects.list', 'projects.get'],
  },
  lane: 'P',
  group: 'project',
  summary: 'Clone a project with plain git, set up sign-in and Git LFS, and link it.',
  description: `${CLONE_RULE} Works for EigenPal Git, GitHub and GitLab projects; an EigenPal Git repository is named by id, so its folder is named after the project. In a repository that holds several projects only the root files and this project's folder are checked out (git sparse checkout); \`otherProjects\` names the others, not checked out. A folder that is already a clone of the repository is used as it is (exit 0, \`changed: false\`); one that does not check this project out refuses with the \`git sparse-checkout add\` that does. The folder may already hold coding agent files (.claude, .codex, .cursor, AGENTS.md, as \`eigenpal skill install\` writes them): they stay, untracked; where the repository has the same file, your version is kept and git shows it as a change (warning \`kept_agent_files\`). clone installs the dependencies of package.json with the lockfile's package manager, without install scripts (\`npm ci --ignore-scripts\`, as EigenPal builds a push; check, test and run do not need them, and locked-down machines block the programs they start): \`--scripts\` runs them and falls back to an install without them when that fails, \`--no-install\` skips the install. A failed install is a warning (\`install_failed\`) with the command to run: the clone itself stands. On EigenPal Git, later git pull and git push sign in through the CLI; GitHub and GitLab use your own Git credentials. git never waits on a prompt, and gives up after 60s without progress (EIGENPAL_GIT_STALL_SECONDS); a failed clone leaves no folder behind.`,
  args: [
    {
      name: 'project',
      summary: 'Project slug or id, or the URL of the GitHub or GitLab repository it is built from',
      required: true,
    },
  ],
  flags: [
    {
      name: 'install',
      type: 'boolean',
      default: true,
      summary: 'Do not install the dependencies of package.json',
    },
    {
      name: 'scripts',
      type: 'boolean',
      summary: 'Run the install scripts of the dependencies (skipped by default)',
    },
  ],
  examples: [
    'eigenpal clone finance-ops',
    'eigenpal clone prj_7Kq2mWx9',
    'eigenpal clone https://github.com/acme/automations',
    'eigenpal clone finance-ops --profile finance-dev',
    'eigenpal clone finance-ops --no-install',
  ],
  result: [
    'path',
    'project',
    'root',
    'otherProjects[]',
    'repository',
    'branch',
    'gitLfs',
    'dependencies{installed,command,skippedScripts[]}',
    'skills[]{tool,path,state}',
    'url',
    'next[]',
  ],
  exitCodes: {
    0: 'cloned, or already cloned in that folder',
    1: 'git clone failed or stalled (certificate, network): read the message and hint',
    4: 'not signed in, or git has no credentials for the repository: follow the hint',
    5: 'no such project: eigenpal projects list',
    6: 'the folder holds other files or a clone that does not check this project out, the project is archived, or git-lfs is missing: follow the hint',
  },
  confirm: 'reversible',
  seeAlso: ['eigenpal link', 'eigenpal status'],
  handler: async (ctx) => {
    const name = String(ctx.args.project);
    if (!gitLfsInstalled()) throw gitLfsMissing(`${name} was not cloned`);
    const resolved = await resolveContext(ctx);
    const { client, config } = resolved;
    const keyProject = resolved.keyProject ?? (await client.keyProject().catch(() => null));
    if (keyProject && !isKeyProject(keyProject, name))
      throw new CliError(
        'key_for_other_project',
        `This API key belongs to project ${keyProject.slug}; use an organization-wide key to clone ${name}.`
      );
    const { data } = z
      .object({ data: z.array(ProjectRowSchema) })
      .parse(await listProjectsForKey(client, { archived: 'true' }));
    // A repository URL (or owner/name) names the project built from that repository.
    const repositoryPath = repositoryArgument(name);
    const named = repositoryPath
      ? data.filter((row) => projectOfRepository(row, name, repositoryPath))
      : data.filter((row) => row.slug === name || row.id === name);
    const found = named.find((row) => !row.archivedAt) ?? named[0];
    if (repositoryPath && named.filter((row) => !row.archivedAt).length > 1)
      throw new CliError(
        'invalid_value',
        `${name} holds ${named.length} projects: ${named.map((row) => row.slug).join(', ')}.`,
        {
          hint: 'Clone one by its name.',
          next: named.map((row) => `eigenpal clone ${row.slug}`),
        }
      );
    if (!found && repositoryPath) throw noProjectForRepository(name, repositoryPath);
    if (!found) {
      // Only a near spelling is a suggestion: an unrelated project of the organization is not one.
      const near = data
        .filter((row) => !row.archivedAt && editDistance(row.slug, name) <= nearLimit(name))
        .map((row) => row.slug)
        .sort((a, b) => editDistance(a, name) - editDistance(b, name) || a.localeCompare(b))
        .slice(0, 3);
      throw new CliError('not_found', `No project named "${name}".`, {
        hint: near.length
          ? `Did you mean ${near.join(', ')}? See every project with \`eigenpal projects list\`.`
          : 'See the projects you can open with `eigenpal projects list`. A GitHub or GitLab repository that is no project yet: clone it with git, then `eigenpal init` and `eigenpal projects create` in it.',
        next: ['eigenpal projects list'],
      });
    }
    if (found.archivedAt)
      throw new CliError('conflict', `${found.slug} is archived.`, {
        hint: 'Unarchive it in Studio (Projects), then clone it.',
      });

    const repository = RepositorySchema.parse(
      await client.get('/v1/source/repository', { project: found.id })
    );
    const provider = found.provider ?? 'eigenpal';
    const cloneUrl = provider === 'eigenpal' ? repository.remoteUrl : found.repositoryUrl;
    if (provider === 'eigenpal') assertReachableGitRemote(repository.remoteUrl, config.baseUrl);
    if (!cloneUrl)
      throw new CliError(
        'not_found',
        `The server does not say where the ${PROVIDER_LABEL[provider] ?? provider} repository of ${found.slug} is.`,
        {
          hint: `Clone it from ${PROVIDER_LABEL[provider] ?? provider} with git, then run \`eigenpal link ${found.slug}\` in it.`,
        }
      );
    const folder = defaultFolder(found, cloneUrl);
    const target = resolve(invocationCwd(), folder);
    // A folder that is a clone of this repository already (a retry) is used as it is.
    const cloned = existsSync(join(target, '.git')) && sameRepository(gitOrigin(target), cloneUrl);
    // A folder that holds only coding agent files (what `eigenpal skill install` writes) is used as it is.
    const kept = existsSync(target) && !cloned ? agentToolEntries(target) : [];
    if (existsSync(target) && !cloned && kept === null) {
      const others = readdirSync(target).filter((name) => !isAgentToolEntry(name));
      throw new CliError(
        'already_exists',
        `${target} already holds files: ${others.slice(0, 5).join(', ')}${others.length > 5 ? ', ...' : ''}.`,
        {
          hint: `clone makes ./${folder}/ in the current folder, and git cannot clone into a folder that holds other files. Run it from another folder (an empty one, or one where ./${folder} does not exist yet).`,
        }
      );
    }
    // The API key signs in to EigenPal Git for this clone only; GitHub and GitLab use the user's credentials.
    const env = isEigenpalGitRemote(cloneUrl)
      ? gitBootstrapAuthEnv(config, {}, cloneUrl)
      : { ...getProcessEnv() };
    if (!cloned) {
      progress(`Cloning ${found.slug} from ${cloneUrl} into ./${folder}...`);
      await cloneRepository({
        url: cloneUrl,
        target,
        cwd: invocationCwd(),
        env,
        eigenpalGit: isEigenpalGitRemote(cloneUrl),
        keep: kept ?? [],
        // A project in a folder of a repository that holds several: check out only that folder.
        ...(found.rootDirectory ? { sparse: found.rootDirectory } : {}),
      });
      await configureGitSignIn({
        gitRoot: target,
        remoteUrl: cloneUrl,
        profile: resolved.profile?.name ?? null,
        config,
      });
      enableGitLfs(target, env, found.rootDirectory || undefined);
    }
    const root = found.rootDirectory ? join(target, found.rootDirectory) : target;
    // A clone of the repository that does not check this project out: the CLI never changes the checkout on
    // its own; plain git adds the folder, then clone links it.
    if (cloned && found.rootDirectory && !existsSync(root))
      throw new CliError(
        'already_exists',
        `${target} is a clone of this repository that does not check ${found.rootDirectory}/ out.`,
        {
          hint: `Add the folder to its checkout with git, then run clone again to link it.`,
          next: [
            `git -C ${shellPath(target)} sparse-checkout add ${found.rootDirectory}`,
            `eigenpal clone ${found.slug}`,
          ],
        }
      );
    const linked = existsSync(join(root, '.eigenpal', 'project.json'));
    // A link an older CLI wrote may still show in `git status`.
    if (cloned && linked) hideProjectConnection(root);
    else
      await writeProjectConnection(root, {
        version: 1,
        name: found.slug,
        baseUrl: config.baseUrl,
        gitRepositoryPath: repository.gitRepositoryPath,
        remoteUrl: repository.remoteUrl,
        project: { id: found.id, slug: found.slug },
      });
    // The skill where the agent works: the project folder, else the clone, else the folder it ran in.
    const here = invocationCwd();
    const skills = installSkillForTools(
      root,
      [target, ...(target.startsWith(`${here}${sep}`) ? [here] : [])],
      { untracked: true }
    );
    // Installed here, so `check` and `run` work at once; a failed install is a warning with the command.
    let dependencies: { installed: boolean; command: string; skippedScripts: string[] } | null =
      null;
    const scripts = ctx.flags.scripts === true;
    const needsInstall =
      existsSync(join(root, 'package.json')) &&
      (!cloned || !existsSync(join(root, 'node_modules')));
    if (needsInstall && ctx.flags.install === false)
      dependencies = {
        installed: false,
        command: installCommandLine(root, scripts),
        skippedScripts: [],
      };
    else if (needsInstall) {
      const command = installCommandLine(root, scripts);
      progress(`Installing dependencies (${command}, usually under a minute)...`);
      const installing = performance.now();
      const result = await installDependencies(root, getProcessEnv(), { scripts });
      dependencies = {
        installed: result.error === null,
        command: result.command,
        skippedScripts: result.skippedScripts,
      };
      if (result.error)
        warning(
          'install_failed',
          `The clone worked; installing its dependencies did not (${result.error}). Run \`${result.command}\` in ${root} before \`eigenpal check\` or \`eigenpal run\`.`
        );
      else {
        if (result.retriedWithoutScripts)
          warning(
            'install_scripts_failed',
            `The install failed with install scripts, so they were skipped (${result.command}).`
          );
        progress(
          `Installed dependencies in ${Math.round((performance.now() - installing) / 1000)}s.`
        );
      }
    }
    // Projects that live in the same repository: named, not checked out (sparse checkout).
    const otherProjects = data
      .filter(
        (row) =>
          row.id !== found.id &&
          !row.archivedAt &&
          (sameRepository(row.repositoryUrl ?? null, found.repositoryUrl ?? null) ||
            (!!found.repository &&
              row.repository === found.repository &&
              (row.provider ?? 'eigenpal') === provider))
      )
      .map((row) => row.slug)
      .sort();
    const cd = `cd ${shellPath(root)}`;
    const next = [
      dependencies && !dependencies.installed ? `${cd} && ${dependencies.command}` : cd,
      'eigenpal status',
      'eigenpal automations list',
    ];
    const url = studioUrl(config.baseUrl, found.slug, '');
    const also = otherProjects.length
      ? ` This repository also holds: ${otherProjects.join(', ')} (${found.rootDirectory ? 'not checked out: `git sparse-checkout add <folder>`, then `eigenpal clone <project>`' : 'their folders came with the clone'}).`
      : '';
    const installed = dependencies?.installed
      ? ` Installed its dependencies (${dependencies.command}).${skippedLine(dependencies.skippedScripts)}`
      : dependencies
        ? ` Dependencies not installed: run \`${dependencies.command}\` in the project folder.`
        : '';
    const changed = !cloned || !linked || dependencies !== null;
    emitChange(
      {
        path: root,
        project: found.slug,
        root: target,
        otherProjects,
        repository: cloneUrl,
        branch: gitBranch(target),
        gitLfs: true,
        dependencies,
        skills,
        url,
      },
      {
        changed,
        message: `Project folder: ${root}\n  ${cd}\n  ${cloned ? `${found.slug} is already cloned in ${target}` : `Cloned ${found.slug} into ${target} and linked it`}${root === target ? '' : ` (the repository; the project is its folder ${found.rootDirectory})`}.${installed}${also}${skillLine(skills)}`,
        url,
        next,
      }
    );
  },
});

/**
 * The folder `clone` makes, where git puts the repository: its name, as `git clone <url>` names it
 * (./invoice-automations; a project in a folder of a shared repository is then ./automations/<folder>). An
 * EigenPal Git repository is named by id, so it takes the project's slug.
 */
export function defaultFolder(
  row: { slug: string; repository?: string | null },
  cloneUrl?: string | null
): string {
  const name = (row.repository || cloneUrl || '')
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
    .split(/[/:]/)
    .filter(Boolean)
    .at(-1);
  return name && !/^prj_/.test(name) ? name : row.slug;
}

/** Two remote URLs name the same repository (credentials, a trailing `.git` or `/` aside). */
export function sameRepository(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  const norm = (url: string) => {
    const trimmed = url
      .trim()
      .replace(/\/+$/, '')
      .replace(/\.git$/, '');
    try {
      const parsed = new URL(trimmed);
      return `${parsed.host}${parsed.pathname}`.toLowerCase();
    } catch {
      return trimmed.toLowerCase();
    }
  };
  return norm(a) === norm(b);
}

/** The packages whose install scripts did not run, in plain words. */
export function skippedLine(names: string[]): string {
  if (!names.length) return '';
  return ` Skipped the install scripts of ${names.join(', ')}: check, test and run do not need them (\`npm rebuild\` runs them).`;
}

/** The skill part of the message: installed now, or there already. */
export function skillLine(skills: InstalledSkill[]): string {
  if (!skills.length) return '';
  const now = skills.filter((s) => s.state === 'installed').map((s) => s.tool);
  const there = skills.filter((s) => s.state === 'already_installed').map((s) => s.tool);
  return [
    now.length ? ` Installed the EigenPal skill for ${now.join(', ')}.` : '',
    there.length ? ` The EigenPal skill was already installed for ${there.join(', ')}.` : '',
  ].join('');
}

/** `owner/name` of a repository URL or an `owner/name` argument, lowercased; null for a project name. */
export function repositoryArgument(text: string): string | null {
  if (/^[\w.-]+@[\w.-]+:|^[a-z+]+:\/\//i.test(text)) return remoteRepositoryPath(text);
  return /^[\w.-]+(\/[\w.-]+)+$/.test(text) ? text.replace(/\.git$/i, '').toLowerCase() : null;
}

function projectOfRepository(
  row: z.infer<typeof ProjectRowSchema>,
  text: string,
  path: string
): boolean {
  if ((row.provider ?? 'eigenpal') === 'eigenpal') return false;
  if (row.repositoryUrl && /:\/\/|@/.test(text)) return sameRepository(row.repositoryUrl, text);
  return row.repository?.toLowerCase() === path;
}

/** A repository no project is built from yet: the steps that make it one. */
function noProjectForRepository(text: string, path: string): CliError {
  const url = /:\/\/|@/.test(text) ? text : `https://github.com/${path}`;
  const folder = path.split('/').at(-1)!;
  return new CliError('not_found', `No EigenPal project is built from ${text} yet.`, {
    hint: `Make it one: clone it with git, write the project files with \`eigenpal init\` in the clone, commit them, then \`eigenpal projects create\` pushes them and creates the project (it needs an owner or admin role and the EigenPal GitHub App on the repository). Already a project under another name? \`eigenpal projects list\` shows the repository of each.`,
    next: [
      `git clone ${url} && cd ${folder}`,
      'eigenpal init',
      'git add . && git commit -m "Add EigenPal project"',
      'eigenpal projects create',
    ],
  });
}

function isAgentToolEntry(name: string): boolean {
  return AGENT_TOOL_ENTRIES.has(name);
}
