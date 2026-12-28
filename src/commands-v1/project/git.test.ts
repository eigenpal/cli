/**
 * `eigenpal init`, `clone` and `link` against a fake EigenPal API and EigenPal
 * Git (`git http-backend`), through the real bin. Replaces the 0.x
 * `lib/remote.ts`: the same recovery cases, with 1.0 exit
 * codes, the error catalog, the `auth git-credential` helper and Git LFS.
 */
import { writeProjectEnvTypes } from '@eigenpal/project-compiler';
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installSkillInto } from '../org/lib/skill';
import { classifyGitError } from './lib/git-clone';
import { gitLfsInstallCommand, gitLfsMissing, projectUsesGitLfs } from './lib/git-setup';
import { connectionCause, projectSlug } from './lib/remote';
import { projectGitattributes } from './lib/scaffold';
import { installSkillForTools } from './lib/skills';

setDefaultTimeout(30_000);
const cliPath = new URL('../../cli.ts', import.meta.url).pathname;
const dirs: string[] = [];
const servers: Array<{ stop: (force?: boolean) => void }> = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const tempDir = (prefix: string) => {
  // Real path: the CLI reports absolute paths as the system resolves them (/private/var on macOS).
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
};
// A key made at runtime, so no fixture looks like a secret.
const KEY = `fixture-${Math.random().toString(36).slice(2)}`;

/** `git http-backend` as CGI: enough smart HTTP for a clone and a push. */
async function gitHttpBackend(request: Request, projectRoot: string): Promise<Response> {
  const url = new URL(request.url);
  const body = new Uint8Array(await request.arrayBuffer());
  const child = spawn('git', ['http-backend'], {
    env: {
      ...process.env,
      GIT_PROJECT_ROOT: projectRoot,
      GIT_HTTP_EXPORT_ALL: '1',
      PATH_INFO: url.pathname,
      QUERY_STRING: url.search.slice(1),
      REQUEST_METHOD: request.method,
      CONTENT_TYPE: request.headers.get('content-type') ?? '',
      CONTENT_LENGTH: String(body.byteLength),
      HTTP_CONTENT_ENCODING: request.headers.get('content-encoding') ?? '',
      REMOTE_USER: 'eigenpal',
    },
  });
  child.stdin.end(body);
  const chunks: Buffer[] = [];
  child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
  await new Promise((done) => child.on('close', done));
  const output = Buffer.concat(chunks);
  const split = output.indexOf('\r\n\r\n');
  const headers = new Headers();
  let status = 200;
  for (const line of output.subarray(0, split).toString('utf8').split('\r\n')) {
    const [key, ...rest] = line.split(':');
    const value = rest.join(':').trim();
    if (key!.toLowerCase() === 'status') status = Number.parseInt(value, 10);
    else if (key) headers.set(key, value);
  }
  return new Response(output.subarray(split + 4), { status, headers });
}

/** The EigenPal API and EigenPal Git of one organization (project `prj_1`). */
function instance(
  options: {
    createProject?: number;
    /** The message of a refused create (default `Forbidden`). */
    createMessage?: string;
    existing?: {
      slug: string;
      provider?: string;
      commits?: boolean;
      archived?: boolean;
      repositoryUrl?: string;
      /** The repository as owner/name (default projects/prj_1) and the project's folder in it. */
      repository?: string;
      rootDirectory?: string;
      /** More files in the first commit. */
      files?: Record<string, string>;
      /** Other projects in the same repository (their slug is their folder). */
      siblings?: string[];
    };
    refusePush?: boolean;
    /** The first read of a project's repository is refused with a rate limit (429). */
    limitRepositoryOnce?: boolean;
    /** The production branch takes changes only through a pull request: what the server says. */
    protectedMain?: 'merges' | 'needs_approval';
    /** What the Git host does when EigenPal merges that pull request (`fromBranch` into main). */
    land?: (fromBranch: string) => 'merge' | 'squash';
    /** A server older than the plan route: unknown routes answer Next's HTML 404. */
    noPlanRoute?: boolean;
    projectKey?: boolean;
    /** A single-tenant install: no EigenPal Git, `/v1/auth/check` says why. */
    noEigenpalGit?: string;
    /** The release rules do not let this key deploy: `/v1/auth/check` says so ('older': it does not yet). */
    mayNotDeploy?: true | 'older';
  } = {}
) {
  const storage = tempDir('eigenpal-fake-git-');
  const bare = join(storage, 'projects', 'prj_1.git');
  const state = {
    created: [] as unknown[],
    gitAuth: [] as string[],
    refusePush: options.refusePush ?? false,
    /** Reads of a project's repository still to refuse with a rate limit (429). */
    limitRepository: options.limitRepositoryOnce ? 1 : 0,
  };
  if (options.existing) {
    spawnSync('git', ['init', '-q', '--bare', '--initial-branch=main', bare]);
    if (options.existing.commits) {
      const work = tempDir('eigenpal-fake-work-');
      spawnSync('git', ['init', '-q', '--initial-branch=main'], { cwd: work });
      writeFileSync(join(work, 'CLAUDE.md'), '# Agents\n');
      writeFileSync(join(work, 'eigenpal.config.ts'), 'export default {};\n');
      for (const [path, text] of Object.entries(options.existing.files ?? {})) {
        mkdirSync(join(work, path, '..'), { recursive: true });
        writeFileSync(join(work, path), text);
      }
      spawnSync('git', ['add', '-A'], { cwd: work });
      spawnSync(
        'git',
        ['-c', 'user.name=T', '-c', 'user.email=t@example.test', 'commit', '-qm', 'x'],
        {
          cwd: work,
        }
      );
      spawnSync('git', ['push', '-q', bare, 'HEAD:refs/heads/main'], { cwd: work });
    }
  }
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request): Promise<Response> {
      const url = new URL(request.url);
      if (url.pathname.startsWith('/projects/')) {
        state.gitAuth.push(request.headers.get('authorization') ?? '');
        if (state.refusePush && url.pathname.endsWith('/git-receive-pack'))
          return new Response('unavailable', { status: 503 });
        // As EigenPal Git does (`git-server/src/refused-push.ts`).
        if (options.mayNotDeploy && url.pathname.endsWith('/git-receive-pack')) {
          const line = (text: string) => (text.length + 4).toString(16).padStart(4, '0') + text;
          const report = [
            line('unpack ok\n'),
            line('ng refs/heads/main release rules: not allowed\n'),
            '0000',
          ].join('');
          return new Response(
            line(
              "\u0002main was not changed: a push to it goes live, and the organization's release rules do not let members deploy.\n"
            ) +
              line(`\u0001${report}`) +
              '0000',
            { headers: { 'content-type': 'application/x-git-receive-pack-result' } }
          );
        }
        if (!request.headers.get('authorization'))
          return new Response('Unauthorized', {
            status: 401,
            headers: { 'www-authenticate': 'Basic realm="EigenPal Git"' },
          });
        return gitHttpBackend(request, storage);
      }
      if (options.projectKey && url.pathname.endsWith('/v1/projects'))
        return Response.json({ code: 'forbidden', message: 'forbidden' }, { status: 403 });
      if (options.projectKey && url.pathname.endsWith('/v1/projects/prj_1'))
        return Response.json({
          id: 'prj_1',
          slug: options.existing!.slug,
          provider: options.existing!.provider ?? 'eigenpal',
          archivedAt: null,
        });
      // --dry-run plans the create on a route of its own; an older server has none (HTML 404).
      const planned = /\/v1\/projects\/([^/]+)\/plan$/.exec(url.pathname)?.[1];
      if (planned && request.method === 'POST') {
        if (options.noPlanRoute)
          return new Response('<!DOCTYPE html><title>404</title>', {
            status: 404,
            headers: { 'content-type': 'text/html' },
          });
        const body = (await request.json()) as { repository: string; slug?: string };
        if (body.slug) throw new Error('the plan takes its name from the path');
        return Response.json({
          slug: planned,
          repository: body.repository,
          rootDirectory: '',
          trackedBranch: 'main',
          holdsProject: false,
          protection: options.protectedMain
            ? 'a ruleset requires a pull request before changes reach main'
            : null,
        });
      }
      if (url.pathname.endsWith('/v1/projects') && request.method === 'POST') {
        if (options.createProject && options.createProject !== 201)
          return Response.json(
            { message: options.createMessage ?? 'Forbidden' },
            { status: options.createProject }
          );
        const body = (await request.json()) as {
          slug: string;
          repository: string;
          fromBranch?: string;
        };
        const pull = { number: 1, url: `https://github.com/${body.repository}/pull/1` };
        if (body.fromBranch && options.protectedMain === 'needs_approval')
          return Response.json(
            {
              code: 'approval_required',
              message: `main of ${body.repository} takes changes only through a pull request, and EigenPal may not merge PR #1 (${pull.url}) from ${body.fromBranch}: At least 1 approving review is required.`,
              hint: `Ask someone allowed to merge into main to approve and merge ${pull.url}, then run \`eigenpal projects create ${body.slug}\` again.`,
              request: pull,
            },
            { status: 409 }
          );
        const taken = [options.existing, ...(state.created as Array<{ slug: string }>)];
        if (taken.some((row) => row?.slug === body.slug))
          return Response.json({ message: 'A project named it already exists.' }, { status: 409 });
        state.created.push(body);
        spawnSync('git', ['init', '-q', '--bare', bare]);
        const method = body.fromBranch ? options.land?.(body.fromBranch) : undefined;
        return Response.json(
          {
            id: 'prj_1',
            slug: body.slug,
            ...(body.fromBranch ? { request: { ...pull, ...(method ? { method } : {}) } } : {}),
          },
          { status: 201 }
        );
      }
      // Read back by name (a create that got no answer): the project made from that repository.
      const named = /\/v1\/projects\/([^/]+)$/.exec(url.pathname)?.[1];
      if (named && request.method === 'GET' && !named.startsWith('prj_')) {
        const made = (state.created as Array<{ slug: string; repository: string }>).find(
          (row) => row.slug === named
        );
        return made
          ? Response.json({ id: 'prj_1', slug: made.slug, repository: made.repository })
          : Response.json({ message: 'Project not found.' }, { status: 404 });
      }
      if (url.pathname.endsWith('/v1/projects') && request.method === 'GET') {
        const rows: Array<Record<string, unknown>> = [
          {
            id: 'prj_core',
            slug: 'core',
            provider: 'eigenpal',
            repository: 'x/core',
            rootDirectory: '',
          },
        ];
        if (
          options.existing &&
          (!options.existing.archived || url.searchParams.get('archived') === 'true')
        )
          rows.push({
            id: 'prj_1',
            slug: options.existing.slug,
            provider: options.existing.provider ?? 'eigenpal',
            repository: options.existing.repository ?? 'projects/prj_1',
            rootDirectory: options.existing.rootDirectory ?? '',
            ...(options.existing.repositoryUrl
              ? { repositoryUrl: options.existing.repositoryUrl }
              : {}),
            ...(options.existing.archived ? { archivedAt: '2026-11-20T10:00:00.000Z' } : {}),
          });
        for (const [i, sibling] of (options.existing?.siblings ?? []).entries())
          rows.push({
            id: `prj_s${i}`,
            slug: sibling,
            provider: options.existing!.provider ?? 'eigenpal',
            repository: options.existing!.repository ?? 'projects/prj_1',
            rootDirectory: sibling,
          });
        for (const body of state.created as Array<{ slug: string }>)
          rows.push({
            id: 'prj_1',
            slug: body.slug,
            provider: 'eigenpal',
            repository: 'projects/prj_1',
            rootDirectory: '',
          });
        return Response.json({ data: rows });
      }
      if (url.pathname.endsWith('/v1/source/repository')) {
        if (state.limitRepository > 0) {
          state.limitRepository -= 1;
          // Longer than the CLI waits by itself, so the command ends.
          return Response.json(
            { code: 'rate_limited', message: 'rate limit exceeded' },
            { status: 429, headers: { 'retry-after': '120' } }
          );
        }
        const project = url.searchParams.get('project') ?? '';
        if (project !== 'prj_1' && project !== 'prj_core' && !project.startsWith('prj_s'))
          return Response.json({ error: 'Not found' }, { status: 404 });
        // A sibling project lives in the repository of prj_1.
        const repo = project.startsWith('prj_s') ? 'prj_1' : project;
        return Response.json({
          gitRepositoryPath: repo,
          remoteUrl: `${server.url.origin}/projects/${repo}.git`,
        });
      }
      if (url.pathname.endsWith('/v1/auth/check'))
        return Response.json({
          ok: true,
          keyId: 'key_1',
          name: 'Dana',
          email: 'dana@example.com',
          ...(options.projectKey ? { project: { id: 'prj_1', slug: options.existing!.slug } } : {}),
          eigenpalGit: options.noEigenpalGit
            ? { available: false, message: options.noEigenpalGit }
            : { available: true, message: null },
          ...(options.mayNotDeploy === true
            ? { deployRights: { trackedBranch: false, restricted: true } }
            : {}),
        });
      return new Response('unexpected request', { status: 500 });
    },
  });
  servers.push(server);
  return { server, state, bare };
}

const DROP_FIRST_CREATE = `
const realFetch = globalThis.fetch;
let dropped = false;
globalThis.fetch = async (input, init) => {
  const response = await realFetch(input, init);
  if (!dropped && (init?.method ?? 'GET') === 'POST' && String(input).includes('/v1/projects')) {
    dropped = true;
    const cause = Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' });
    throw new TypeError('fetch failed', { cause });
  }
  return response;
};
`;

type Run = { out: string; err: string; code: number; json: () => Record<string, any> };

const LFS_WITH_HOOKS = `#!/bin/sh
[ "$1" = version ] && echo git-lfs/3.6.0
[ "$1 $2" = "install --local" ] || exit 0
git config --local filter.lfs.clean cat
hook="$(git rev-parse --git-path hooks)/pre-push"
printf '#!/bin/sh\\ngit lfs pre-push "$@"\\n' > lfs-hook.tmp
if [ -e "$hook" ] && ! cmp -s "$hook" lfs-hook.tmp; then
  rm lfs-hook.tmp
  echo "Hook already exists: pre-push" >&2
  exit 2
fi
mv lfs-hook.tmp "$hook"
chmod +x "$hook"
`;

/**
 * The bin with a fresh home, a stand-in npm, and a stand-in git-lfs that
 * records its calls (`lfs: false` puts a git-lfs first on PATH that fails, as
 * a machine without Git LFS).
 */
async function cli(
  cwd: string,
  url: string | null,
  args: string[],
  options: {
    preload?: string;
    /**
     * false: no git-lfs; 'hook-conflict': `install --local` sets the filter, then fails on a hook;
     * 'hooks': it writes its pre-push hook, and refuses a hook that is not its own, as git-lfs does;
     * 'filter-conflict': it refuses the filter that is set.
     */
    lfs?: boolean | 'hook-conflict' | 'hooks' | 'filter-conflict';
    env?: Record<string, string>;
    /** The stand-in npm's script, in place of one that records its arguments and works. */
    npm?: string;
    /** git refuses to write the clone's sign-in (`credential.<url>.helper`), as with a locked .git/config. */
    refuseSignIn?: boolean;
    /** false: no Git on this machine. */
    git?: boolean;
    stdin?: string;
  } = {}
): Promise<Run & { home: string }> {
  const home = tempDir('eigenpal-p-home-');
  const bin = join(home, 'bin');
  mkdirSync(bin);
  writeFileSync(
    join(bin, 'npm'),
    options.npm ??
      `#!/bin/sh\necho "$@" > npm-args.log\necho '{"lockfileVersion":3}' > package-lock.json\n`
  );
  writeFileSync(
    join(bin, 'git-lfs'),
    options.lfs === false
      ? '#!/bin/sh\nexit 1\n'
      : options.lfs === 'hooks'
        ? LFS_WITH_HOOKS
        : options.lfs === 'filter-conflict'
          ? `#!/bin/sh\n[ "$1" = version ] && exit 0\necho 'the "filter.lfs.smudge" attribute should be "git-lfs smudge -- %f"' >&2\nexit 2\n`
          : // `install --local` sets up the clone's filter as git-lfs does (here a pass-through).
            `#!/bin/sh\necho "$@" >> "${home}/lfs.log"\n[ -n "$GIT_CONFIG_KEY_0" ] && echo "$GIT_CONFIG_KEY_0" >> "${home}/lfs-sign-in.log"\n[ "$1" = version ] && echo git-lfs/3.6.0\n[ "$1 $2" = "install --local" ] && [ "$(git config core.hooksPath)" = /dev/null ] && echo "mkdir /dev/null: not a directory" >&2 && exit 2\n[ "$1 $2" = "install --local" ] && git config --local filter.lfs.clean cat${options.lfs === 'hook-conflict' ? ' && echo "Hook already exists: pre-push" >&2 && exit 2' : ''}\nexit 0\n`
  );
  if (options.refuseSignIn) {
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh\ncase "$*" in *--local*credential.http*) echo "error: could not lock config file .git/config: File exists" >&2; exit 255;; esac\nexec "${Bun.which('git')}" "$@"\n`
    );
    chmodSync(join(bin, 'git'), 0o755);
  }
  if (options.git === false) {
    writeFileSync(join(bin, 'git'), '#!/bin/sh\nexit 127\n');
    chmodSync(join(bin, 'git'), 0o755);
  }
  chmodSync(join(bin, 'npm'), 0o755);
  chmodSync(join(bin, 'git-lfs'), 0o755);
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    HOME: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    GIT_CONFIG_GLOBAL: join(home, '.gitconfig'),
    GIT_TERMINAL_PROMPT: '0',
    // No system credential helper (a locked macOS keychain blocks it).
    GIT_CONFIG_NOSYSTEM: '1',
    ...options.env,
  };
  for (const key of [
    'EIGENPAL_API_KEY',
    'EIGENPAL_PROFILE',
    'EIGENPAL_BASE_URL',
    'EIGENPAL_PROJECT',
    'EIGENPAL_OUTPUT',
  ])
    delete env[key];
  if (url) {
    env.EIGENPAL_API_KEY = KEY;
    env.EIGENPAL_BASE_URL = url;
  }
  const preload: string[] = [];
  if (options.preload) {
    writeFileSync(join(home, 'preload.ts'), options.preload);
    preload.push('--preload', join(home, 'preload.ts'));
  }
  const child = Bun.spawn(['bun', ...preload, cliPath, ...args], {
    cwd,
    env,
    stdin: new Blob([options.stdin ?? '']),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { out, err, code, home, json: () => JSON.parse(out) };
}

const git = (cwd: string, ...args: string[]) =>
  spawnSync('git', args, { cwd, encoding: 'utf8' }).stdout.trim();

describe('eigenpal init', () => {
  test('a rate limit after the create names the project it left, and the next command finishes it', async () => {
    const cwd = tempDir('eigenpal-init-cwd-');
    const { server, state, bare } = instance({ limitRepositoryOnce: true });
    const r = await cli(cwd, server.url.origin, ['init', 'alpha', '--starter', 'blank']);
    expect(r.code).toBe(1);
    const { error } = r.json();
    expect(error).toMatchObject({
      code: 'rate_limited',
      project: { id: 'prj_1', slug: 'alpha' },
      next: ['cd alpha && eigenpal init alpha --dir .'],
    });
    expect(error.message).toStartWith(
      'Scaffolded alpha. Project alpha exists, but nothing was pushed to it: '
    );
    expect(error.hint).toContain('This command created the project, and it is empty. Wait 120s');
    const again = await cli(join(cwd, 'alpha'), server.url.origin, ['init', 'alpha', '--dir', '.']);
    expect(again.code, again.err).toBe(0);
    expect(state.created).toHaveLength(1);
    expect(git(bare, 'rev-parse', 'refs/heads/main')).toBe(
      git(join(cwd, 'alpha'), 'rev-parse', 'HEAD')
    );
  });

  test('creates the project, pushes the scaffold as main, links it and installs the skill', async () => {
    const cwd = tempDir('eigenpal-init-cwd-');
    const { server, state, bare } = instance();
    const r = await cli(cwd, server.url.origin, ['init', 'loan_intake']);
    expect(r.code, r.err).toBe(0);
    const root = join(cwd, 'loan_intake');
    expect(r.json()).toEqual({
      project: 'loan-intake',
      path: 'loan_intake',
      repository: `${server.url.origin}/projects/prj_1.git`,
      starter: 'payment-review',
      skills: expect.arrayContaining([
        { tool: 'claude', path: join(root, '.claude/skills/eigenpal'), state: 'installed' },
      ]),
      // `eigenpal setup` after the push: the hook, and no CI (EigenPal Git checks every push itself).
      setup: [
        {
          file: '.git/hooks/pre-push',
          action: 'create',
          message: 'pre-push hook that runs eigenpal check',
        },
      ],
      url: `${server.url.origin}/loan-intake`,
      changed: true,
      next: ['cd loan_intake && npm install', 'eigenpal check', 'eigenpal dev'],
      warnings: [],
    });
    expect(state.created).toEqual([{ slug: 'loan-intake', provider: 'eigenpal' }]);
    expect(git(bare, 'rev-parse', 'refs/heads/main')).toBe(git(root, 'rev-parse', 'HEAD'));
    expect(git(bare, 'ls-tree', '--name-only', 'main')).toContain('package-lock.json');
    // An EigenPal Git remote: the dataset is part of the repository.
    expect(git(bare, 'ls-tree', '-r', '--name-only', 'main')).toContain(
      'finance/payment-review/dataset/large/input.json'
    );
    expect(readFileSync(join(root, '.git', 'config'), 'utf8')).not.toContain(KEY);
    const helper = git(
      root,
      'config',
      '--get-all',
      `credential.${server.url.origin}/projects/prj_1.git.helper`
    );
    expect(helper).toContain('auth git-credential');
    expect(helper).not.toContain('credential-helper');
    expect(existsSync(join(root, '.claude/skills/eigenpal/SKILL.md'))).toBe(true);
    // `eigenpal release` refuses uncommitted changes: a new project starts without any, and
    // `eigenpal dev` finds the types it writes already committed.
    expect(git(bare, 'ls-tree', '--name-only', 'main')).toContain('eigenpal-env.d.ts');
    expect(writeProjectEnvTypes(root).changed).toBe(false);
    expect(git(root, 'status', '--porcelain')).toBe('');
    expect(JSON.parse(readFileSync(join(root, '.eigenpal/project.json'), 'utf8'))).toMatchObject({
      project: { id: 'prj_1', slug: 'loan-intake' },
    });
  });

  test('signed out it writes nothing and says how to go on; --no-remote only writes files', async () => {
    const cwd = tempDir('eigenpal-init-cwd-');
    const signedOut = await cli(cwd, null, ['init', 'alpha']);
    expect(signedOut.code).toBe(4);
    expect(signedOut.json().error).toMatchObject({
      code: 'not_signed_in',
      next: ['eigenpal auth login'],
    });
    expect(signedOut.json().error.hint).toContain('--no-remote');
    expect(existsSync(join(cwd, 'alpha'))).toBe(false);

    const local = await cli(cwd, null, ['init', 'beta', '--no-remote']);
    expect(local.code, local.err).toBe(0);
    expect(local.json()).toMatchObject({
      project: 'beta',
      repository: null,
      url: null,
      changed: true,
    });
    expect(local.json().next).toContain('eigenpal init beta --dir .');
    expect(existsSync(join(cwd, 'beta', 'eigenpal.config.ts'))).toBe(true);
    // No remote: the starter's examples are written.
    expect(existsSync(join(cwd, 'beta', 'finance/payment-review/dataset/large/input.json'))).toBe(
      true
    );
  });

  test('in a clone of a GitHub or GitLab repository it writes the project there, with no sign-in', async () => {
    const clone = tempDir('eigenpal-init-clone-');
    spawnSync('git', ['init', '-q', '--initial-branch=main'], { cwd: clone });
    spawnSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/automations.git'], {
      cwd: clone,
    });
    writeFileSync(join(clone, 'README.md'), '# acme automations\n');
    mkdirSync(join(clone, '.github'));
    writeFileSync(join(clone, '.github', 'CODEOWNERS'), '* @acme/automations\n');
    // Signed out, at the root of the clone: the repository's own README stays.
    const root = await cli(clone, null, ['init', 'loans', '--dir', '.', '--no-remote']);
    expect(root.code, root.err).toBe(0);
    expect(root.json()).toMatchObject({
      project: 'loans',
      repository: 'acme/automations',
      changed: true,
    });
    // No input.json at the root: examples live in the dataset folders.
    expect(existsSync(join(clone, 'input.json'))).toBe(false);
    // Next: commit, then create the project from the repository.
    expect(root.json().next).toEqual([
      'npm install',
      'eigenpal check',
      'git add . && git commit -m "Add EigenPal project"',
      'eigenpal projects create loans',
    ]);
    expect(root.err).not.toContain('in ..');
    // `eigenpal setup` ran: the pre-push hook and, on GitHub, the Actions workflow.
    expect(
      root.json().setup.map((c: { file: string; action: string }) => [c.file, c.action])
    ).toEqual([
      ['.git/hooks/pre-push', 'create'],
      ['.github/workflows/eigenpal-check.yml', 'create'],
    ]);
    expect(existsSync(join(clone, 'eigenpal.config.ts'))).toBe(true);
    expect(readFileSync(join(clone, 'README.md'), 'utf8')).toBe('# acme automations\n');
    // `npm run format` (prettier) leaves the repository's own README as it is.
    const prettierIgnore = readFileSync(join(clone, '.prettierignore'), 'utf8');
    expect(prettierIgnore).toContain('\n/README.md\n');
    // A folder the starter writes into too is ignored by the repository's files in it only.
    expect(prettierIgnore).toContain('\n/.github/CODEOWNERS\n');
    expect(prettierIgnore).not.toContain('\n/.github\n');
    expect(readFileSync(join(clone, '.github', 'CODEOWNERS'), 'utf8')).toBe(
      '* @acme/automations\n'
    );
    // Dogfood R6 #36: git-lfs installed but never set up, on GitHub: init turns it on for the clone
    // and writes the LFS lines live, as the dataset-format reference says.
    expect(readFileSync(join(root.home, 'lfs.log'), 'utf8')).toContain('install --local');
    expect(readFileSync(join(clone, '.gitattributes'), 'utf8')).toMatch(
      /^\*\*\/dataset\/\*\/input\/\*\* filter=lfs/m
    );

    // git-lfs refuses a clone with a pre-push hook of its own after setting the filter: init undoes
    // the filter (no clone that reads as LFS-ready without the upload hook) and says why.
    const hooked = tempDir('eigenpal-init-clone-');
    spawnSync('git', ['init', '-q', '--initial-branch=main'], { cwd: hooked });
    spawnSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/hooked.git'], {
      cwd: hooked,
    });
    const conflict = await cli(hooked, null, ['init', 'loans', '--dir', '.', '--no-remote'], {
      lfs: 'hook-conflict',
    });
    expect(conflict.code, conflict.err).toBe(0);
    expect(JSON.stringify(conflict.json().warnings)).toContain('Hook already exists: pre-push');
    expect(
      spawnSync('git', ['config', '--local', '--get', 'filter.lfs.clean'], { cwd: hooked }).status
    ).not.toBe(0);
    expect(readFileSync(join(hooked, '.gitattributes'), 'utf8')).toMatch(
      /^# \*\*\/dataset\/\*\/input\/\*\* filter=lfs/m
    );

    // Without --no-remote too: a clone of another host never creates an EigenPal Git project.
    const other = tempDir('eigenpal-init-clone-');
    spawnSync('git', ['init', '-q', '--initial-branch=main'], { cwd: other });
    spawnSync('git', ['remote', 'add', 'origin', 'git@gitlab.example.test:group/repo.git'], {
      cwd: other,
    });
    const sub = await cli(other, null, ['init', 'loans', '--dir', 'automations']);
    expect(sub.code, sub.err).toBe(0);
    expect(sub.json()).toMatchObject({ project: 'loans', repository: 'group/repo' });
    expect(existsSync(join(other, 'automations', 'eigenpal.config.ts'))).toBe(true);
    // A GitLab clone gets the GitLab job, which checks the project's folder.
    expect(readFileSync(join(other, '.gitlab/eigenpal-check.gitlab-ci.yml'), 'utf8')).toContain(
      '- cd automations\n'
    );

    // Without a name the project is named after the repository, not the clone's folder.
    const unnamed = join(tempDir('eigenpal-init-clone-'), 'repo');
    mkdirSync(unnamed);
    spawnSync('git', ['init', '-q', '--initial-branch=main'], { cwd: unnamed });
    spawnSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/vendor-invoices.git'], {
      cwd: unnamed,
    });
    const byRepo = await cli(unnamed, null, ['init', '--dir', '.']);
    expect(byRepo.code, byRepo.err).toBe(0);
    expect(byRepo.json()).toMatchObject({ project: 'vendor-invoices', path: '.' });
    expect(byRepo.json().next).toContain('eigenpal projects create vendor-invoices');

    // A name without --dir writes into the clone too, never a nested ./<name>.
    const named = tempDir('eigenpal-init-clone-');
    spawnSync('git', ['init', '-q', '--initial-branch=main'], { cwd: named });
    spawnSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/named.git'], {
      cwd: named,
    });
    const flat = await cli(named, null, ['init', 'loans']);
    expect(flat.code, flat.err).toBe(0);
    expect(flat.json()).toMatchObject({ project: 'loans', path: '.' });
    expect(existsSync(join(named, 'eigenpal.config.ts'))).toBe(true);
    expect(existsSync(join(named, 'loans'))).toBe(false);

    // A package.json of the clone (`npm install @eigenpal/cli` wrote it) is merged, not refused.
    writeFileSync(
      join(other, 'package.json'),
      JSON.stringify({
        description: 'Ours',
        engines: { node: '>=22' },
        // What `npm init -y` writes: it always fails, so the project's own test script replaces it.
        scripts: {
          build: 'tsc -b',
          format: 'biome format .',
          test: 'echo "Error: no test specified" && exit 1',
        },
        dependencies: { '@eigenpal/cli': '1.0.0' },
        devDependencies: { typescript: '5.9.0' },
      })
    );
    writeFileSync(join(other, 'package-lock.json'), '{}');
    const merged = await cli(other, null, ['init', 'loans', '--dir', '.']);
    expect(merged.code, merged.err).toBe(0);
    const pkg = JSON.parse(readFileSync(join(other, 'package.json'), 'utf8'));
    expect(pkg).toMatchObject({ name: 'loans', private: true, type: 'module' });
    // The clone's own entry stays where it was; what the project needs is added.
    expect(pkg.dependencies['@eigenpal/cli']).toBe('1.0.0');
    expect(pkg.devDependencies['@eigenpal/cli']).toBeUndefined();
    expect(pkg.dependencies['@eigenpal/automations']).toBeDefined();
    expect(pkg.scripts.check).toBe('eigenpal check --tests');
    // Nothing of the clone's is dropped or overwritten: its fields, scripts and versions stay.
    expect(pkg).toMatchObject({ description: 'Ours', engines: { node: '>=22' } });
    expect(pkg.scripts).toMatchObject({
      build: 'tsc -b',
      format: 'biome format .',
      test: 'vitest run --passWithNoTests',
    });
    expect(pkg.devDependencies.typescript).toBe('5.9.0');
    expect(existsSync(join(other, 'eigenpal.config.ts'))).toBe(true);

    // Another file the starter would replace: refused, nothing written, and the hint fits a clone.
    const third = tempDir('eigenpal-init-clone-');
    spawnSync('git', ['init', '-q', '--initial-branch=main'], { cwd: third });
    spawnSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/third.git'], {
      cwd: third,
    });
    writeFileSync(join(third, 'tsconfig.json'), '{}');
    const taken = await cli(third, null, ['init', 'loans', '--dir', '.']);
    expect(taken.code).toBe(6);
    expect(taken.json().error.message).toContain('tsconfig.json');
    expect(taken.json().error.next).toEqual(['eigenpal init loans --dir loans']);
    expect(existsSync(join(third, 'eigenpal.config.ts'))).toBe(false);
  });

  test('in a clone: no starter asked for writes blank, and a folder you named names the project', async () => {
    const parent = tempDir('eigenpal-init-clone-');
    const clone = join(parent, 'expenses-audit');
    mkdirSync(clone);
    spawnSync('git', ['init', '-q', '--initial-branch=main'], { cwd: clone });
    spawnSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/dogfood-b.git'], {
      cwd: clone,
    });
    const r = await cli(clone, null, ['init', '--dir', '.']);
    expect(r.code, r.err).toBe(0);
    expect(r.json()).toMatchObject({ project: 'expenses-audit', starter: 'blank' });
    expect(r.json().next).toContain('eigenpal projects create expenses-audit');
    expect(existsSync(join(clone, 'pass-through', 'workflow.ts'))).toBe(true);
    expect(existsSync(join(clone, 'finance'))).toBe(false);
  });

  test('without the permission it scaffolds, exits 4 with the rerun, and the rerun finishes', async () => {
    const cwd = tempDir('eigenpal-init-cwd-');
    const refused = instance({ createProject: 403 });
    const r = await cli(cwd, refused.server.url.origin, ['init', 'loans']);
    expect(r.code).toBe(4);
    expect(r.json().error).toMatchObject({
      code: 'forbidden',
      next: ['cd loans && eigenpal init loans --dir .'],
    });
    expect(r.json().error.message).toContain('cannot create projects');
    const root = join(cwd, 'loans');
    expect(existsSync(join(root, 'eigenpal.config.ts'))).toBe(true);

    const allowed = instance();
    const rerun = await cli(root, allowed.server.url.origin, ['init', 'loans', '--dir', '.']);
    expect(rerun.code, rerun.err).toBe(0);
    expect(git(allowed.bare, 'ls-tree', '--name-only', 'main')).toContain('eigenpal.config.ts');
  });

  test("a create the server refuses with 409 shows the server's reason, not 'already exists'", async () => {
    const cwd = tempDir('eigenpal-init-cwd-');
    const reason =
      'This installation promotes between environments, so its projects come from the environment config.';
    const { server } = instance({ createProject: 409, createMessage: reason });
    const r = await cli(cwd, server.url.origin, ['init', 'es-lfs']);
    expect(r.code).toBe(6);
    expect(r.json().error.code).toBe('conflict');
    expect(r.json().error.message).toContain(reason);
    expect(r.json().error.message).not.toContain('already exists');
  });

  test('without Git: said before a project or a file is made', async () => {
    const cwd = tempDir('eigenpal-init-cwd-');
    const { server, state } = instance();
    const r = await cli(cwd, server.url.origin, ['init', 'loans'], { git: false });
    expect(r.code).toBe(1);
    expect(r.json().error.message).toContain('Git is not installed');
    expect(state.created).toEqual([]);
    expect(existsSync(join(cwd, 'loans'))).toBe(false);
  });

  test('a server without EigenPal Git: says so and the supported path before writing a file', async () => {
    const cwd = tempDir('eigenpal-init-cwd-');
    const reason =
      'EigenPal Git is not available on this instance. Connect a GitHub or GitLab repository instead.';
    const { server, state } = instance({ noEigenpalGit: reason });
    const r = await cli(cwd, server.url.origin, ['init', 'loans']);
    expect(r.code).toBe(6);
    const error = r.json().error;
    expect(error).toMatchObject({
      code: 'conflict',
      message: `${reason} Nothing was written.`,
      next: ['eigenpal init loans --no-remote'],
    });
    expect(error.hint).toContain(`${server.url.origin}/projects/new?source=github`);
    expect(state.created).toEqual([]);
    expect(existsSync(join(cwd, 'loans'))).toBe(false);
  });

  test('someone the release rules do not let deploy is told before a project or file is made', async () => {
    const cwd = tempDir('eigenpal-init-cwd-');
    const { server, state } = instance({ mayNotDeploy: true });
    const r = await cli(cwd, server.url.origin, ['init', 'loans']);
    const error = r.json().error;
    expect(error).toMatchObject({
      code: 'forbidden',
      message: expect.stringContaining('release rules'),
      hint: expect.stringContaining('owner or admin'),
      next: ['eigenpal init loans --no-remote'],
    });
    expect(state.created).toEqual([]);
    expect(existsSync(join(cwd, 'loans'))).toBe(false);
    // The suggestion keeps the folder and the starter.
    mkdirSync(join(cwd, 'claims'));
    const next = async (dir: string, ...args: string[]) =>
      (await cli(dir, server.url.origin, ['init', ...args])).json().error.next;
    expect(await next(join(cwd, 'claims'))).toEqual(['eigenpal init claims --no-remote --dir .']);
    expect(await next(cwd, 'loans', '--dir', 'apps/loans', '--starter', 'blank')).toEqual([
      'eigenpal init loans --no-remote --dir apps/loans --starter blank',
    ]);
    // The files alone need no right to deploy.
    expect((await cli(cwd, server.url.origin, ['init', 'loans', '--no-remote'])).code).toBe(0);
    // In that folder init would make the repository: refused again, and it does not suggest --no-remote.
    const again = await cli(join(cwd, 'loans'), server.url.origin, ['init', 'loans', '--dir', '.']);
    expect(again.json().error).toMatchObject({ code: 'forbidden', next: [] });
    expect(state.created).toEqual([]);
  });

  test('a first push the release rules refuse is `forbidden`, and the same push is not suggested', async () => {
    const cwd = tempDir('eigenpal-init-cwd-');
    const { server, bare } = instance({ mayNotDeploy: 'older' });
    const r = await cli(cwd, server.url.origin, ['init', 'loans']);
    const error = r.json().error;
    expect(error, r.err).toMatchObject({
      code: 'forbidden',
      message: expect.stringContaining('Project loans exists and is empty'),
      hint: expect.stringContaining('owner or admin'),
      next: [],
    });
    expect(error.message).toContain('release rules');
    expect(git(bare, 'for-each-ref')).toBe('');
  });

  test('a connection dropped while creating the project is retried without a second project', async () => {
    const cwd = tempDir('eigenpal-init-cwd-');
    const { server, state, bare } = instance();
    const r = await cli(cwd, server.url.origin, ['init', 'loans'], { preload: DROP_FIRST_CREATE });
    expect(r.code, r.err).toBe(0);
    expect(state.created).toHaveLength(1);
    expect(git(bare, 'rev-parse', 'refs/heads/main')).toBe(
      git(join(cwd, 'loans'), 'rev-parse', 'HEAD')
    );
  });

  test('an unreachable server is `network` (exit 1) and the scaffold stays', async () => {
    const cwd = tempDir('eigenpal-init-cwd-');
    const r = await cli(cwd, 'http://127.0.0.1:9', ['init', 'loans']);
    expect(r.code).toBe(1);
    expect(r.json().error.code).toBe('network');
    expect(r.json().error.message).toContain('Could not reach the server at http://127.0.0.1:9');
    expect(existsSync(join(cwd, 'loans', 'eigenpal.config.ts'))).toBe(true);
  });

  test('reuses the project an earlier init created while its repository is empty', async () => {
    const cwd = tempDir('eigenpal-init-cwd-');
    const { server, state, bare } = instance({ existing: { slug: 'loans' } });
    const r = await cli(cwd, server.url.origin, ['init', 'loans']);
    expect(r.code, r.err).toBe(0);
    expect(state.created).toEqual([]);
    expect(git(bare, 'ls-tree', '--name-only', 'main')).toContain('eigenpal.config.ts');
  });

  test('refuses a taken name before writing a file (already_exists, exit 6)', async () => {
    const cwd = tempDir('eigenpal-init-cwd-');
    const { server } = instance({ existing: { slug: 'loans', commits: true } });
    const r = await cli(cwd, server.url.origin, ['init', 'loans']);
    expect(r.code).toBe(6);
    expect(r.json().error).toMatchObject({
      code: 'already_exists',
      message:
        'A project named loans already exists. Clone it with `eigenpal clone loans`, or pick another name.',
    });
    expect(existsSync(join(cwd, 'loans'))).toBe(false);
  });

  test("a project's own key fills the empty project made in Studio, and nothing else", async () => {
    const init = async (existing: { commits?: boolean; provider?: string }) => {
      const { server, bare } = instance({
        existing: { slug: 'loans', ...existing },
        projectKey: true,
      });
      const result = await cli(tempDir('eigenpal-init-key-'), server.url.origin, ['init', 'loans']);
      const heads = spawnSync('git', ['-C', bare, 'rev-list', '--count', '--all']);
      return { ...result, commits: Number(heads.stdout.toString()) };
    };
    const empty = await init({});
    expect(empty.code, empty.err).toBe(0);
    expect(empty.commits).toBe(1);
    const filled = await init({ commits: true });
    expect(filled.code).toBe(6);
    expect(filled.commits).toBe(1);
    const imported = await init({ provider: 'github' });
    expect(imported.code).toBe(6);
    expect(imported.commits).toBe(0);
  });

  test('in a clone that is already pushed, init has nothing to do', async () => {
    const cwd = tempDir('eigenpal-init-cwd-');
    const { server, state } = instance({ existing: { slug: 'loans', commits: true } });
    expect((await cli(cwd, server.url.origin, ['clone', 'loans'])).code).toBe(0);
    const again = await cli(join(cwd, 'loans'), server.url.origin, ['init']);
    expect(again.code, again.err).toBe(0);
    expect(again.json()).toMatchObject({ project: 'loans', changed: false });
    expect(state.created).toEqual([]);
  });

  test('a failed push keeps the origin, exits 1 with git push in next, and a rerun pushes', async () => {
    const cwd = tempDir('eigenpal-init-cwd-');
    const fake = instance({ refusePush: true });
    const r = await cli(cwd, fake.server.url.origin, ['init', 'loans']);
    expect(r.code).toBe(1);
    expect(r.json().error.next).toContain('cd loans && git push -u origin HEAD:main');
    const root = join(cwd, 'loans');
    expect(git(root, 'remote', 'get-url', 'origin')).toBe(
      `${fake.server.url.origin}/projects/prj_1.git`
    );
    fake.state.refusePush = false;
    const rerun = await cli(root, fake.server.url.origin, ['init', 'loans', '--dir', '.']);
    expect(rerun.code, rerun.err).toBe(0);
    expect(fake.state.created).toHaveLength(1);
    expect(git(fake.bare, 'rev-parse', 'refs/heads/main')).toBe(git(root, 'rev-parse', 'HEAD'));
  });

  test('a Git sign-in that could not be set up is said, on a push that worked and on one that failed', async () => {
    const cwd = tempDir('eigenpal-init-cwd-');
    const { server, bare } = instance();
    const run = await cli(cwd, server.url.origin, ['init', 'finance-ops'], { refuseSignIn: true });
    expect(run.code).toBe(0);
    expect(git(bare, 'log', '--oneline', 'main')).toContain('Scaffold finance-ops');
    const warned = (r: Run) =>
      (r.json().warnings as Array<{ code: string; message: string }>).find(
        (w) => w.code === 'git_sign_in_not_set_up'
      )?.message;
    expect(warned(run)).toContain('could not lock config file');
    expect(warned(run)).toContain('eigenpal link');

    const refusing = instance({ refusePush: true });
    const failed = await cli(
      tempDir('eigenpal-init-cwd-'),
      refusing.server.url.origin,
      ['init', 'finance-ops'],
      { refuseSignIn: true }
    );
    expect(failed.code).toBe(1);
    expect(warned(failed)).toContain('git config');
    // A plain `git push` could not sign in: only the rerun is offered.
    expect(failed.json().error.next).toEqual([
      'cd finance-ops && eigenpal init finance-ops --dir .',
    ]);
  });

  test('a rate limit on the rerun of a failed push is a rate limit, not another failed push', async () => {
    const cwd = tempDir('eigenpal-init-cwd-');
    const fake = instance({ refusePush: true });
    expect((await cli(cwd, fake.server.url.origin, ['init', 'loans'])).code).toBe(1);
    const root = join(cwd, 'loans');
    fake.state.refusePush = false;
    fake.state.limitRepository = 1;
    const r = await cli(root, fake.server.url.origin, ['init', 'loans', '--dir', '.']);
    expect(r.code).toBe(1);
    const { error } = r.json();
    expect(error).toMatchObject({
      code: 'rate_limited',
      project: { id: 'prj_1', slug: 'loans' },
      next: ['cd . && eigenpal init loans --dir .'],
    });
    expect(error.message).toStartWith('Project loans exists; this command pushed nothing to it: ');
    expect(error.hint).toContain('Wait 120s');
  });

  test('starters list prints the starters; an unknown starter or bad name is exit 2', async () => {
    const cwd = tempDir('eigenpal-init-cwd-');
    const list = await cli(cwd, null, ['starters', 'list']);
    expect(list.code).toBe(0);
    expect(list.json().items.map((t: { name: string }) => t.name)).toContain('payment-review');
    const bad = await cli(cwd, null, ['init', 'x', '--starter', 'nope', '--no-remote']);
    expect(bad.code).toBe(2);
    expect(bad.json().error).toMatchObject({
      code: 'invalid_value',
      next: ['eigenpal starters list'],
    });
    const name = await cli(cwd, null, ['init', 'Bad Name', '--no-remote']);
    expect(name.code).toBe(2);
  });
});

describe('eigenpal clone', () => {
  test('clones, signs git in through `auth git-credential`, enables LFS, links and installs the skill', async () => {
    const cwd = tempDir('eigenpal-clone-cwd-');
    const { server, state, bare } = instance({ existing: { slug: 'loans', commits: true } });
    const r = await cli(cwd, server.url.origin, ['clone', 'loans']);
    expect(r.code, r.err).toBe(0);
    const root = join(cwd, 'loans');
    const remoteUrl = `${server.url.origin}/projects/prj_1.git`;
    expect(r.json()).toEqual({
      path: root,
      project: 'loans',
      root,
      otherProjects: [],
      repository: remoteUrl,
      branch: 'main',
      gitLfs: true,
      dependencies: null,
      skills: [{ tool: 'claude', path: join(root, '.claude/skills/eigenpal'), state: 'installed' }],
      url: `${server.url.origin}/loans`,
      changed: true,
      next: [`cd ${root}`, 'eigenpal status', 'eigenpal automations list'],
      warnings: [],
    });
    const humanCwd = tempDir('eigenpal-clone-cwd-');
    const human = await cli(humanCwd, server.url.origin, ['clone', 'loans', '--no-json']);
    expect(human.out.split('\n')[0]).toBe(`✓ Project folder: ${join(humanCwd, 'loans')}`);
    expect(human.out.split('\n')[1]).toBe(`  cd ${join(humanCwd, 'loans')}`);
    expect(git(root, 'rev-parse', 'HEAD')).toBe(git(bare, 'rev-parse', 'refs/heads/main'));
    expect(state.gitAuth.some((value) => value.startsWith('Basic '))).toBe(true);
    expect(readFileSync(join(root, '.git', 'config'), 'utf8')).not.toContain(KEY);
    expect(git(root, 'config', '--get-all', `credential.${remoteUrl}.helper`)).toContain(
      'auth git-credential'
    );
    const lfs = readFileSync(join(r.home, 'lfs.log'), 'utf8');
    expect(lfs).toContain('install --local');
    expect(lfs).toContain('pull');
    expect(JSON.parse(readFileSync(join(root, '.eigenpal/project.json'), 'utf8'))).toMatchObject({
      project: { id: 'prj_1', slug: 'loans' },
      remoteUrl,
    });
  });

  test('leaves a clean tree: a new skill is excluded, one the repository tracks is not touched', async () => {
    const fresh = tempDir('eigenpal-clone-cwd-');
    const plain = instance({ existing: { slug: 'loans', commits: true } });
    expect((await cli(fresh, plain.server.url.origin, ['clone', 'loans'])).code).toBe(0);
    const clean = join(fresh, 'loans');
    expect(existsSync(join(clean, '.claude/skills/eigenpal/SKILL.md'))).toBe(true);
    expect(git(clean, 'status', '--porcelain')).toBe('');

    const cwd = tempDir('eigenpal-clone-cwd-');
    const tracked = instance({
      existing: {
        slug: 'loans',
        commits: true,
        files: { '.claude/skills/eigenpal/SKILL.md': 'the version the team committed\n' },
      },
    });
    const r = await cli(cwd, tracked.server.url.origin, ['clone', 'loans']);
    expect(r.code, r.err).toBe(0);
    const root = join(cwd, 'loans');
    expect(r.json().skills).toEqual([
      { tool: 'claude', path: join(root, '.claude/skills/eigenpal'), state: 'already_installed' },
    ]);
    expect(git(root, 'status', '--porcelain')).toBe('');
  });

  test('a shared repository that tracks the skill at its root: the sparse clone checks it out, unchanged', async () => {
    const cwd = tempDir('eigenpal-clone-cwd-');
    const { server } = instance({
      existing: {
        slug: 'loans',
        commits: true,
        repository: 'finance/automations',
        rootDirectory: 'loans',
        files: {
          'loans/eigenpal.config.ts': 'export default {};\n',
          'cards/eigenpal.config.ts': 'export default {};\n',
          '.claude/skills/eigenpal/SKILL.md': 'the version the team committed\n',
        },
        siblings: ['cards'],
      },
    });
    const r = await cli(cwd, server.url.origin, ['clone', 'loans']);
    expect(r.code, r.err).toBe(0);
    const top = join(cwd, 'automations');
    expect(r.json().skills).toEqual([
      { tool: 'claude', path: join(top, '.claude/skills/eigenpal'), state: 'already_installed' },
    ]);
    expect(readFileSync(join(top, '.claude/skills/eigenpal/SKILL.md'), 'utf8')).toBe(
      'the version the team committed\n'
    );
    expect(existsSync(join(top, 'cards'))).toBe(false);
    expect(git(top, 'status', '--porcelain')).toBe('');
  });

  test('excluding the skill keeps the last pattern of an exclude file without a final newline', () => {
    const root = tempDir('eigenpal-exclude-');
    spawnSync('git', ['init', '-q'], { cwd: root });
    writeFileSync(join(root, 'CLAUDE.md'), '# notes\n');
    writeFileSync(join(root, 'my-notes'), 'mine\n');
    writeFileSync(join(root, '.git/info/exclude'), 'my-notes');
    installSkillForTools(root, [], { untracked: true });
    expect(git(root, 'status', '--porcelain')).toBe('?? CLAUDE.md');
  });

  test('a skill already in the folder the clone went into is reported as already installed', () => {
    const cwd = tempDir('eigenpal-clone-cwd-');
    installSkillInto(join(cwd, '.claude/skills/eigenpal'));
    const project = join(cwd, 'finance-ops');
    mkdirSync(project);
    expect(installSkillForTools(project, [cwd])).toEqual([
      { tool: 'claude', path: join(cwd, '.claude/skills/eigenpal'), state: 'already_installed' },
    ]);
  });

  test('into a folder that holds only coding agent files: they stay, untracked and out of git status', async () => {
    const cwd = tempDir('eigenpal-clone-cwd-');
    const folder = join(cwd, 'loans');
    mkdirSync(join(folder, '.claude/skills/eigenpal'), { recursive: true });
    writeFileSync(join(folder, '.claude/skills/eigenpal/SKILL.md'), 'skill\n');
    writeFileSync(join(folder, 'AGENTS.md'), '# Mine\n');
    writeFileSync(join(folder, 'CLAUDE.md'), '# My notes\n');
    const { server, bare } = instance({ existing: { slug: 'loans', commits: true } });
    const r = await cli(cwd, server.url.origin, ['clone', 'loans']);
    expect(r.code, r.err).toBe(0);
    expect(r.json()).toMatchObject({
      root: folder,
      path: folder,
      next: [`cd ${folder}`, 'eigenpal status', 'eigenpal automations list'],
    });
    expect(git(folder, 'rev-parse', 'HEAD')).toBe(git(bare, 'rev-parse', 'refs/heads/main'));
    expect(readFileSync(join(folder, 'AGENTS.md'), 'utf8')).toBe('# Mine\n');
    // The repository tracks CLAUDE.md too: the user's version stays, and git shows it as a change.
    expect(readFileSync(join(folder, 'CLAUDE.md'), 'utf8')).toBe('# My notes\n');
    expect(JSON.stringify(r.json().warnings)).toContain('CLAUDE.md');
    expect(existsSync(join(folder, 'eigenpal.config.ts'))).toBe(true);
    expect(git(folder, 'status', '--porcelain')).toBe('M CLAUDE.md');

    const other = tempDir('eigenpal-clone-cwd-');
    mkdirSync(join(other, 'loans'));
    writeFileSync(join(other, 'loans', 'notes.txt'), 'x');
    const refused = await cli(other, server.url.origin, ['clone', 'loans']);
    expect(refused.code).toBe(6);
    expect(refused.json().error).toMatchObject({ code: 'already_exists' });
    expect(refused.json().error.message).toContain('notes.txt');
    expect(refused.json().error.hint).toContain('clone makes ./loans/ in the current folder');
    expect(readFileSync(join(other, 'loans', 'notes.txt'), 'utf8')).toBe('x');
  });

  test('clone takes no folder: the repository always goes where git puts it', async () => {
    const cwd = tempDir('eigenpal-clone-cwd-');
    const { server } = instance({ existing: { slug: 'loans', commits: true } });
    const r = await cli(cwd, server.url.origin, ['clone', 'loans', 'loans']);
    expect(r.code).toBe(2);
    expect(r.json().error).toMatchObject({ code: 'usage', next: ['eigenpal clone loans'] });
    expect(existsSync(join(cwd, 'loans', 'loans'))).toBe(false);
  });

  /** A project whose lockfile records esbuild's install script. */
  const npmProject = () =>
    instance({
      existing: {
        slug: 'loans',
        commits: true,
        files: {
          'package.json': '{"dependencies":{"@eigenpal/automations":"^1.0.0","zod":"^4.0.0"}}\n',
          'package-lock.json':
            '{"lockfileVersion":3,"packages":{"":{},"node_modules/esbuild":{"hasInstallScript":true},"node_modules/zod":{}}}\n',
        },
      },
    });
  /** npm on a locked-down machine: an install that runs scripts fails (esbuild.exe is blocked). */
  const blockedScriptsNpm = `#!/bin/sh\necho "$@" >> npm-args.log\ncase " $* " in *" --ignore-scripts "*) exit 0;; esac\necho "npm error path node_modules/esbuild: spawn EPERM" >&2\nexit 1\n`;

  test('installs the dependencies with its lockfile and without install scripts (npm ci --ignore-scripts)', async () => {
    const cwd = tempDir('eigenpal-clone-cwd-');
    const { server } = npmProject();
    const r = await cli(cwd, server.url.origin, ['clone', 'loans'], { npm: blockedScriptsNpm });
    expect(r.code, r.err).toBe(0);
    const root = join(cwd, 'loans');
    expect(r.json().dependencies).toEqual({
      installed: true,
      command: 'npm ci --ignore-scripts',
      skippedScripts: ['esbuild'],
    });
    expect(readFileSync(join(root, 'npm-args.log'), 'utf8').trim()).toBe(
      'ci --ignore-scripts --no-audit --no-fund'
    );
  });

  test('--scripts: an install that fails with install scripts is tried again without them', async () => {
    const cwd = tempDir('eigenpal-clone-cwd-');
    const { server } = npmProject();
    const r = await cli(cwd, server.url.origin, ['clone', 'loans', '--scripts'], {
      npm: blockedScriptsNpm,
    });
    expect(r.code, r.err).toBe(0);
    expect(r.json().dependencies).toEqual({
      installed: true,
      command: 'npm ci --ignore-scripts',
      skippedScripts: ['esbuild'],
    });
    expect(r.json().warnings.map((w: { code: string }) => w.code)).toEqual([
      'install_scripts_failed',
    ]);
    expect(
      readFileSync(join(cwd, 'loans', 'npm-args.log'), 'utf8')
        .trim()
        .split('\n')
    ).toEqual(['ci --no-audit --no-fund', 'ci --ignore-scripts --no-audit --no-fund']);
  });

  test('a failed install leaves the clone standing: exit 0, a warning and the command to run', async () => {
    const cwd = tempDir('eigenpal-clone-cwd-');
    const { server } = npmProject();
    const r = await cli(cwd, server.url.origin, ['clone', 'loans'], {
      npm: '#!/bin/sh\necho "npm error network ETIMEDOUT" >&2\nexit 1\n',
    });
    expect(r.code, r.err).toBe(0);
    const root = join(cwd, 'loans');
    expect(existsSync(join(root, '.eigenpal/project.json'))).toBe(true);
    expect(r.json().dependencies).toEqual({
      installed: false,
      command: 'npm ci --ignore-scripts',
      skippedScripts: [],
    });
    expect(r.json().next[0]).toBe(`cd ${root} && npm ci --ignore-scripts`);
    expect(JSON.stringify(r.json().warnings)).toContain(
      'The clone worked; installing its dependencies did not'
    );
  });

  test('--no-install: clones without installing and names the command', async () => {
    const cwd = tempDir('eigenpal-clone-cwd-');
    const { server } = npmProject();
    const r = await cli(cwd, server.url.origin, ['clone', 'loans', '--no-install']);
    expect(r.code, r.err).toBe(0);
    const root = join(cwd, 'loans');
    expect(existsSync(join(root, 'npm-args.log'))).toBe(false);
    expect(r.json().dependencies).toEqual({
      installed: false,
      command: 'npm ci --ignore-scripts',
      skippedScripts: [],
    });
    expect(r.json().next[0]).toBe(`cd ${root} && npm ci --ignore-scripts`);
  });

  test('git-lfs missing: git_lfs_missing (exit 6) with the install command, nothing cloned', async () => {
    const cwd = tempDir('eigenpal-clone-cwd-');
    const { server, state } = instance({ existing: { slug: 'loans', commits: true } });
    const r = await cli(cwd, server.url.origin, ['clone', 'loans'], { lfs: false });
    expect(r.code).toBe(6);
    expect(r.json().error.code).toBe('git_lfs_missing');
    expect(r.json().error.next).toEqual([gitLfsInstallCommand(), 'git lfs install']);
    expect(existsSync(join(cwd, 'loans'))).toBe(false);
    expect(state.gitAuth).toEqual([]);
  });

  test('Git itself missing is not called a missing Git LFS', async () => {
    const cwd = tempDir('eigenpal-clone-cwd-');
    const { server } = instance({ existing: { slug: 'loans', commits: true } });
    const r = await cli(cwd, server.url.origin, ['clone', 'loans'], { git: false });
    expect(r.code).toBe(6);
    expect(r.json().error).toMatchObject({
      code: 'git_lfs_missing',
      message: 'Git is not installed, so loans was not cloned.',
    });
  });

  test('link in project files that are no Git repository: says that, and writes no link', async () => {
    const root = tempDir('eigenpal-link-cwd-');
    writeFileSync(join(root, 'eigenpal.config.ts'), 'export default {};\n');
    const { server } = instance({ existing: { slug: 'loans', commits: true } });
    const r = await cli(root, server.url.origin, ['link', 'loans']);
    expect(r.code).toBe(1);
    expect(r.json().error).toMatchObject({
      code: 'git_failed',
      message: expect.stringContaining('not in a Git repository'),
      next: ['eigenpal clone loans'],
    });
    expect(existsSync(join(root, '.eigenpal'))).toBe(false);
  });

  test("git's rule (F13): the clone folder is where git puts the repository; the output leads with the project folder", async () => {
    // F13 (final): the clone folder is ./<repository name>, as `git clone` names it. A project at the root of
    // its repository (the common case) is that folder itself: path == root.
    const cwd = tempDir('eigenpal-clone-cwd-');
    const { server } = instance({
      existing: { slug: 'invoices', commits: true, repository: 'acme/invoice-automations' },
    });
    const r = await cli(cwd, server.url.origin, ['clone', 'invoices']);
    expect(r.code, r.err).toBe(0);
    const path = join(cwd, 'invoice-automations');
    expect(Object.keys(r.json())[0]).toBe('path');
    expect(r.json()).toMatchObject({
      path,
      root: path,
      next: [`cd ${path}`, 'eigenpal status', 'eigenpal automations list'],
    });
    expect(existsSync(join(cwd, 'invoices'))).toBe(false);
    expect(existsSync(join(path, '.eigenpal/project.json'))).toBe(true);
    // Retried (the first answer was lost): the clone is used as it is; the first line is the project folder.
    const again = await cli(cwd, server.url.origin, ['clone', 'invoices', '--no-json']);
    expect(again.code, again.err).toBe(0);
    expect(again.out.split('\n')[0]).toBe(`= Project folder: ${path}`);
    expect(again.out.split('\n')[1]).toBe(`  cd ${path}`);
    // Status from the project folder resolves the project.
    const status = await cli(path, server.url.origin, ['status']);
    expect(status.code, status.err).toBe(0);
    expect(status.json().project).toMatchObject({ slug: 'invoices' });

    // A project in a folder of a repository that holds several: ./<repository>/<folder>, never named after
    // the project (no ./loans/loans).
    const shared = tempDir('eigenpal-clone-cwd-');
    const other = instance({
      existing: {
        slug: 'loans',
        commits: true,
        repository: 'finance/automations',
        rootDirectory: 'loans',
        files: { 'loans/eigenpal.config.ts': 'export default {};\n' },
      },
    });
    const sub = await cli(shared, other.server.url.origin, ['clone', 'loans']);
    expect(sub.code, sub.err).toBe(0);
    expect(Object.keys(sub.json())[0]).toBe('path');
    expect(sub.json()).toMatchObject({
      path: join(shared, 'automations', 'loans'),
      root: join(shared, 'automations'),
      next: [
        `cd ${join(shared, 'automations', 'loans')}`,
        'eigenpal status',
        'eigenpal automations list',
      ],
    });
    expect(existsSync(join(shared, 'loans'))).toBe(false);
  });

  test('a shared repository: only this project is checked out (sparse), the others are named; push and status work', async () => {
    // F11 decision (R3-R8): a clone of one project of a shared repository showed every sibling project.
    const cwd = tempDir('eigenpal-clone-cwd-');
    const { server, bare } = instance({
      existing: {
        slug: 'loans',
        commits: true,
        repository: 'finance/automations',
        rootDirectory: 'loans',
        files: {
          'loans/eigenpal.config.ts': 'export default {};\n',
          'loans/review/policy.ts': 'export const limit = 5000;\n',
          'cards/eigenpal.config.ts': 'export default {};\n',
          'leases/eigenpal.config.ts': 'export default {};\n',
        },
        siblings: ['cards', 'leases'],
      },
    });
    const r = await cli(cwd, server.url.origin, ['clone', 'loans']);
    expect(r.code, r.err).toBe(0);
    const top = join(cwd, 'automations');
    const root = join(top, 'loans');
    expect(r.json()).toMatchObject({ path: root, otherProjects: ['cards', 'leases'] });
    // The repository's root files and this project's folder; the sibling projects are not checked out.
    expect(existsSync(join(top, 'CLAUDE.md'))).toBe(true);
    expect(existsSync(join(root, 'review/policy.ts'))).toBe(true);
    expect(existsSync(join(top, 'cards'))).toBe(false);
    expect(existsSync(join(top, 'leases'))).toBe(false);
    expect(git(top, 'sparse-checkout', 'list')).toBe('loans');
    // Nothing reads as deleted or changed: the siblings are outside the checkout, not missing.
    expect(git(top, 'status', '--porcelain', '--untracked-files=no')).toBe('');
    // Commands run in the project folder (one rule: no special case for the repository folder).
    const { projectRoot } = await import('../../lib/project');
    expect(projectRoot(join(root, 'review'))).toBe(root);
    const status = await cli(root, server.url.origin, ['status']);
    expect(status.code, status.err).toBe(0);
    expect(status.json().project).toMatchObject({ slug: 'loans' });
    // A change in the project commits, pushes and counts as ahead of live like in a full clone.
    const live = git(top, 'rev-parse', 'HEAD');
    writeFileSync(join(root, 'review/policy.ts'), 'export const limit = 6000;\n');
    git(top, '-c', 'user.name=T', '-c', 'user.email=t@example.test', 'commit', '-qam', 'limit');
    // (Straight to the bare repository: the sign-in of origin is covered by the first clone test.)
    const pushed = spawnSync('git', ['push', '-q', bare, 'HEAD:refs/heads/timur/limit'], {
      cwd: top,
      encoding: 'utf8',
    });
    expect(pushed.status, pushed.stderr).toBe(0);
    expect(git(bare, 'rev-parse', 'refs/heads/timur/limit')).toBe(git(top, 'rev-parse', 'HEAD'));
    const { localState } = await import('./status');
    expect(localState(root, live)).toMatchObject({ aheadOfLive: 1, differsFromLive: true });
    // Human output: the project folder first, what else the repository holds, that the install ran.
    const humanCwd = tempDir('eigenpal-clone-cwd-');
    const human = await cli(humanCwd, server.url.origin, ['clone', 'loans', '--no-json']);
    expect(human.out.split('\n')[0]).toBe(
      `✓ Project folder: ${join(humanCwd, 'automations', 'loans')}`
    );
    expect(human.out).toContain(
      'This repository also holds: cards, leases (not checked out: `git sparse-checkout add <folder>`, then `eigenpal clone <project>`)'
    );
    // A second project of the same repository: git's folder is taken by this clone, which does not check it
    // out. The CLI does not change the checkout on its own; next is the plain git command, then clone again.
    const cards = await cli(cwd, server.url.origin, ['clone', 'cards']);
    expect(cards.code).toBe(6);
    expect(cards.json().error).toMatchObject({
      code: 'already_exists',
      next: [`git -C ${top} sparse-checkout add cards`, 'eigenpal clone cards'],
    });
    expect(git(top, 'sparse-checkout', 'list')).toBe('loans');
    git(top, 'sparse-checkout', 'add', 'cards');
    const cardsAgain = await cli(cwd, server.url.origin, ['clone', 'cards']);
    expect(cardsAgain.code, cardsAgain.err).toBe(0);
    expect(cardsAgain.json()).toMatchObject({ path: join(top, 'cards'), root: top, changed: true });
    expect(existsSync(join(top, 'cards/.eigenpal/project.json'))).toBe(true);
    expect(existsSync(join(top, 'leases'))).toBe(false);
  });

  test('clones by project id', async () => {
    const cwd = tempDir('eigenpal-clone-cwd-');
    const { server } = instance({ existing: { slug: 'loans', commits: true } });
    const byId = await cli(cwd, server.url.origin, ['clone', 'prj_1']);
    expect(byId.code, byId.err).toBe(0);
    expect(existsSync(join(cwd, 'loans', '.eigenpal/project.json'))).toBe(true);
  });

  test('an existing folder, an archived project, an unknown name', async () => {
    const cwd = tempDir('eigenpal-clone-cwd-');
    const live = instance({ existing: { slug: 'loans', commits: true } });
    mkdirSync(join(cwd, 'loans'));
    writeFileSync(join(cwd, 'loans', 'notes.txt'), 'x');
    const exists = await cli(cwd, live.server.url.origin, ['clone', 'loans']);
    expect(exists.code).toBe(6);
    expect(exists.json().error.code).toBe('already_exists');

    const unknown = await cli(cwd, live.server.url.origin, ['clone', 'loan']);
    expect(unknown.code).toBe(5);
    expect(unknown.json().error).toMatchObject({
      code: 'not_found',
      next: ['eigenpal projects list'],
    });
    // Only a near spelling is suggested, never an unrelated project of the organization.
    expect(unknown.json().error.hint).toContain('Did you mean loans?');
    expect(unknown.json().error.hint).not.toContain('core');
    const unrelated = await cli(cwd, live.server.url.origin, ['clone', 'zzzz']);
    expect(unrelated.json().error.hint).not.toContain('core');

    // A repository no project is built from: the steps that make it one, no other projects.
    const repo = await cli(cwd, live.server.url.origin, [
      'clone',
      'https://github.com/acme/automations',
    ]);
    expect(repo.code).toBe(5);
    expect(repo.json().error.message).toBe(
      'No EigenPal project is built from https://github.com/acme/automations yet.'
    );
    expect(repo.json().error.next).toEqual([
      'git clone https://github.com/acme/automations && cd automations',
      'eigenpal init',
      'git add . && git commit -m "Add EigenPal project"',
      'eigenpal projects create',
    ]);
    expect(repo.json().error.hint).not.toContain('core');

    const archived = instance({ existing: { slug: 'old', commits: true, archived: true } });
    const r = await cli(cwd, archived.server.url.origin, ['clone', 'old']);
    expect(r.code).toBe(6);
    expect(r.json().error.message).toBe('old is archived.');
  });

  test('a GitLab repository that refuses git: the error of git with a code and hint, no folder left', async () => {
    const gitlab = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: () =>
        new Response('HTTP Basic: Access denied', {
          status: 401,
          headers: { 'www-authenticate': 'Basic realm="GitLab"' },
        }),
    });
    servers.push(gitlab);
    const url = `${gitlab.url.origin}/finance/automations.git`;
    const cwd = tempDir('eigenpal-clone-cwd-');
    const { server } = instance({
      existing: { slug: 'loans', provider: 'gitlab', commits: true, repositoryUrl: url },
    });
    const r = await cli(cwd, server.url.origin, ['clone', 'loans']);
    expect(r.code).toBe(4);
    const error = r.json().error;
    expect(error).toMatchObject({
      code: 'not_signed_in',
      git: { reason: 'authentication', url },
    });
    expect(error.message).toContain(`${gitlab.url.host} did not accept the sign-in`);
    expect(error.hint).toContain(`GIT_TERMINAL_PROMPT=0 git ls-remote ${url}`);
    expect(existsSync(join(cwd, 'loans'))).toBe(false);
  });

  test('a server that never answers: git gives up after the stall limit, no folder left', async () => {
    const sockets: Array<{ destroy: () => void }> = [];
    const silent: Server = createServer((socket) => sockets.push(socket));
    await new Promise<void>((done) => silent.listen(0, '127.0.0.1', done));
    servers.push({
      stop: () => {
        for (const socket of sockets) socket.destroy();
        silent.close();
      },
    });
    const port = (silent.address() as { port: number }).port;
    const url = `http://127.0.0.1:${port}/finance/automations.git`;
    const cwd = tempDir('eigenpal-clone-cwd-');
    const { server } = instance({
      existing: { slug: 'loans', provider: 'gitlab', commits: true, repositoryUrl: url },
    });
    const started = Date.now();
    const r = await cli(cwd, server.url.origin, ['clone', 'loans'], {
      env: { EIGENPAL_GIT_STALL_SECONDS: '2' },
    });
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(r.code).toBe(1);
    expect(r.json().error).toMatchObject({ code: 'network', git: { reason: 'stalled', url } });
    expect(r.json().error.message).toContain('no progress for 2s');
    expect(existsSync(join(cwd, 'loans'))).toBe(false);
  });

  test("git's TLS and network errors read as their reason", () => {
    expect(
      classifyGitError(
        "Cloning into 'x'...\nfatal: unable to access 'https://gitlab.localhost:8929/finance/automations/': SSL certificate problem: unable to get local issuer certificate"
      )
    ).toEqual({
      reason: 'tls_certificate',
      message:
        "unable to access 'https://gitlab.localhost:8929/finance/automations/': SSL certificate problem: unable to get local issuer certificate",
    });
    expect(classifyGitError('fatal: unable to access: Could not resolve host: x').reason).toBe(
      'unreachable'
    );
    expect(
      classifyGitError("remote: Repository not found.\nfatal: repository 'x' not found").reason
    ).toBe('not_found');
  });

  test('a project key clones its own project and refuses another (exit 4)', async () => {
    const cwd = tempDir('eigenpal-clone-cwd-');
    const { server } = instance({ existing: { slug: 'loans', commits: true }, projectKey: true });
    const own = await cli(cwd, server.url.origin, ['clone', 'loans']);
    expect(own.code, own.err).toBe(0);
    const other = await cli(cwd, server.url.origin, ['clone', 'claims']);
    expect(other.code).toBe(4);
    expect(other.json().error).toMatchObject({
      code: 'key_for_other_project',
      message:
        'This API key belongs to project loans; use an organization-wide key to clone claims.',
    });
    const init = await cli(cwd, server.url.origin, ['init', 'claims']);
    expect(init.code).toBe(4);
    expect(init.json().error.code).toBe('key_for_other_project');
  });
});

describe('eigenpal projects create', () => {
  /** A clone of github.com/acme/automations whose pushes go to a local bare repository. */
  function githubClone() {
    const bare = join(tempDir('eigenpal-gh-'), 'automations.git');
    spawnSync('git', ['init', '-q', '--bare', '--initial-branch=main', bare]);
    const clone = tempDir('eigenpal-gh-clone-');
    const url = 'https://github.com/acme/automations.git';
    spawnSync('git', ['init', '-q', '--initial-branch=main'], { cwd: clone });
    spawnSync('git', ['remote', 'add', 'origin', url], { cwd: clone });
    spawnSync('git', ['config', `url.file://${bare}.insteadOf`, url], { cwd: clone });
    return { bare, clone };
  }
  const commit = (cwd: string) => {
    spawnSync('git', ['add', '-A'], { cwd });
    spawnSync(
      'git',
      ['-c', 'user.name=T', '-c', 'user.email=t@example.test', 'commit', '-qm', 'Add project'],
      { cwd }
    );
  };

  test('in a clone: pushes the committed project to the empty production branch, creates it, links the clone', async () => {
    const { server, state } = instance();
    const { bare, clone } = githubClone();
    expect((await cli(clone, null, ['init', 'loans'])).code).toBe(0);

    // Not committed yet: says so, pushes and creates nothing.
    const early = await cli(clone, server.url.origin, ['projects', 'create']);
    expect(early.code).toBe(6);
    expect(early.json().error.code).toBe('uncommitted_changes');
    expect(early.json().error.next).toEqual([
      'git add . && git commit -m "Add EigenPal project"',
      'eigenpal projects create loans',
    ]);
    expect(state.created).toEqual([]);

    commit(clone);
    // The first commit goes live: without --yes it says what goes live and asks; nothing is pushed.
    const asked = await cli(clone, server.url.origin, ['projects', 'create']);
    expect(asked.code).toBe(2);
    expect(asked.json().error).toMatchObject({
      code: 'confirmation_required',
      next: ['eigenpal projects create --yes'],
    });
    // Plain about it (dogfood R8, a-haiku and c-haiku): main goes live now, no release and no eval first,
    // and how to evaluate an automation first.
    expect(asked.json().error.message).toContain(
      'This makes main live right away: its first build runs pass-through'
    );
    expect(asked.json().error.message).toContain('with no release and no eval first');
    expect(asked.json().error.message).toContain(
      'run `eigenpal eval <name>@<branch>` on its preview'
    );
    expect(asked.json().error.message).toContain('pass-through');
    const dry = await cli(clone, server.url.origin, ['projects', 'create', '--dry-run']);
    expect(dry.code, dry.err).toBe(0);
    expect(dry.json()).toMatchObject({ applied: false, plan: { automations: ['pass-through'] } });
    expect(state.created).toEqual([]);
    expect(
      spawnSync('git', ['rev-parse', '--verify', '-q', 'refs/heads/main'], { cwd: bare }).status
    ).not.toBe(0);

    const r = await cli(clone, server.url.origin, ['projects', 'create', '--yes']);
    expect(r.code, r.err).toBe(0);
    const head = git(clone, 'rev-parse', 'HEAD');
    expect(r.json()).toMatchObject({
      project: 'loans',
      id: 'prj_1',
      repository: 'acme/automations',
      rootDirectory: '',
      trackedBranch: 'main',
      pushed: head,
      linked: '.',
      changed: true,
      next: ['eigenpal status', 'eigenpal check'],
    });
    // The name comes from the project's package.json; the server finds the connection itself.
    expect(state.created).toEqual([
      { slug: 'loans', repository: 'acme/automations', trackedBranch: 'main' },
    ]);
    expect(git(bare, 'rev-parse', 'refs/heads/main')).toBe(head);
    expect(JSON.parse(readFileSync(join(clone, '.eigenpal/project.json'), 'utf8'))).toMatchObject({
      project: { id: 'prj_1', slug: 'loans' },
    });
  });

  test('a create that got no answer reads the project back: created once, never a failure', async () => {
    // Dogfood R4 #2: `projects create` failed on a 502 after it had pushed main and (maybe) made it.
    const { server, state } = instance();
    const { clone } = githubClone();
    expect((await cli(clone, null, ['init', 'loans'])).code).toBe(0);
    commit(clone);
    const r = await cli(clone, server.url.origin, ['projects', 'create', '--yes'], {
      preload: DROP_FIRST_CREATE,
    });
    expect(r.code, r.err).toBe(0);
    expect(r.json()).toMatchObject({ project: 'loans', id: 'prj_1', changed: true });
    expect(state.created).toHaveLength(1);
  });

  test('--no-push says what the production branch lacks; outside a clone --repo is needed', async () => {
    const { server, state } = instance();
    const { clone } = githubClone();
    expect((await cli(clone, null, ['init', 'loans'])).code).toBe(0);
    commit(clone);
    const r = await cli(clone, server.url.origin, ['projects', 'create', '--no-push']);
    expect(r.code).toBe(6);
    expect(r.json().error).toMatchObject({
      code: 'unpushed_commits',
      next: ['git push origin HEAD:main', 'eigenpal projects create loans'],
    });
    expect(state.created).toEqual([]);

    const outside = await cli(tempDir('eigenpal-empty-'), server.url.origin, [
      'projects',
      'create',
    ]);
    expect(outside.code).toBe(2);
    expect(outside.json().error.hint).toContain('--repo owner/name');
  });

  test('a protected main: --dry-run warns, the create lands the commit through a pull request', async () => {
    // Dogfood R6 #2: the push of the first commit to a protected main failed as `network`.
    const { server, state } = instance({ protectedMain: 'merges' });
    const { bare, clone } = githubClone();
    // What GitHub answers a push to a branch that takes changes only through a pull request.
    writeFileSync(
      join(bare, 'hooks', 'pre-receive'),
      `#!/bin/sh\nwhile read old new ref; do\n  if [ "$ref" = refs/heads/main ]; then\n    echo "error: GH006: Protected branch update failed for refs/heads/main." >&2\n    echo "error: Changes must be made through a pull request." >&2\n    exit 1\n  fi\ndone\n`
    );
    chmodSync(join(bare, 'hooks', 'pre-receive'), 0o755);
    spawnSync('git', ['switch', '-q', '-c', 'timur/contracts'], { cwd: clone });
    expect((await cli(clone, null, ['init', 'loans'])).code).toBe(0);
    commit(clone);

    const dry = await cli(clone, server.url.origin, ['projects', 'create', '--dry-run']);
    expect(dry.code, dry.err).toBe(0);
    expect(dry.json().plan).toMatchObject({
      protection: 'a ruleset requires a pull request before changes reach main',
      landing: 'timur/contracts',
      firstBuildGoesLive: true,
    });
    expect(dry.json().plan.summary).toContain('opens a pull request from it into main');
    // The checked-out branch is the landing branch: no advice to pick one.
    expect(dry.json().plan.summary).not.toContain('To use a branch name of your own');
    expect(state.created).toEqual([]);

    const r = await cli(clone, server.url.origin, ['projects', 'create', '--yes']);
    expect(r.code, r.err).toBe(0);
    const head = git(clone, 'rev-parse', 'HEAD');
    expect(r.json()).toMatchObject({
      project: 'loans',
      pushed: head,
      fromBranch: 'timur/contracts',
      request: { number: 1, url: 'https://github.com/acme/automations/pull/1' },
      live: { branch: 'main', release: null },
    });
    expect(state.created).toEqual([
      {
        slug: 'loans',
        repository: 'acme/automations',
        trackedBranch: 'main',
        fromBranch: 'timur/contracts',
      },
    ]);
    // main was never pushed; the branch holds the commit for the pull request.
    expect(
      spawnSync('git', ['rev-parse', '--verify', '-q', 'refs/heads/main'], { cwd: bare }).status
    ).not.toBe(0);
    expect(git(bare, 'rev-parse', 'refs/heads/timur/contracts')).toBe(head);
  });

  test('--dry-run against a server without the plan route creates nothing', async () => {
    // A dry run must never reach the create: an older server would ignore a flag and create.
    const { server, state } = instance({ protectedMain: 'merges', noPlanRoute: true });
    const { bare, clone } = githubClone();
    expect((await cli(clone, null, ['init', 'loans'])).code).toBe(0);
    commit(clone);
    const dry = await cli(clone, server.url.origin, ['projects', 'create', '--dry-run']);
    expect(dry.code).not.toBe(0);
    expect(dry.json().error.message).toContain('Nothing was pushed or created');
    expect(state.created).toEqual([]);
    expect(
      spawnSync('git', ['rev-parse', '--verify', '-q', 'refs/heads/main'], { cwd: bare }).status
    ).not.toBe(0);
  });

  test('a protected main whose rules need an approval names the pull request to merge', async () => {
    const { server, state } = instance({ protectedMain: 'needs_approval' });
    const { bare, clone } = githubClone();
    writeFileSync(
      join(bare, 'hooks', 'pre-receive'),
      `#!/bin/sh\nwhile read old new ref; do\n  [ "$ref" = refs/heads/main ] && { echo "error: GH006: Protected branch update failed for refs/heads/main." >&2; exit 1; }\ndone\nexit 0\n`
    );
    chmodSync(join(bare, 'hooks', 'pre-receive'), 0o755);
    expect((await cli(clone, null, ['init', 'loans'])).code).toBe(0);
    commit(clone);
    // On local main the landing branch is eigenpal/add-loans; the plan says how to use your own name
    // (dogfood R8, a-haiku and b-haiku).
    const dry = await cli(clone, server.url.origin, ['projects', 'create', '--dry-run']);
    expect(dry.code, dry.err).toBe(0);
    expect(dry.json().plan.landing).toBe('eigenpal/add-loans');
    expect(dry.json().plan.summary).toContain(
      'To use a branch name of your own, check it out first (`git switch -c <your-branch>`)'
    );
    const r = await cli(clone, server.url.origin, ['projects', 'create', '--yes']);
    expect(r.code).toBe(6);
    expect(r.json().error).toMatchObject({
      code: 'approval_required',
      request: { number: 1, url: 'https://github.com/acme/automations/pull/1' },
    });
    expect(r.json().error.hint).toContain('eigenpal projects create loans');
    // On local main, the commit goes to a branch of its own.
    expect(git(bare, 'rev-parse', 'refs/heads/eigenpal/add-loans')).toBe(
      git(clone, 'rev-parse', 'HEAD')
    );
    expect(state.created).toEqual([]);
  });

  test('a push refused for another reason is git_failed with the remote words, never network', async () => {
    const { server } = instance();
    const { bare, clone } = githubClone();
    writeFileSync(
      join(bare, 'hooks', 'pre-receive'),
      '#!/bin/sh\necho "error: the repository is archived" >&2\nexit 1\n'
    );
    chmodSync(join(bare, 'hooks', 'pre-receive'), 0o755);
    expect((await cli(clone, null, ['init', 'loans'])).code).toBe(0);
    commit(clone);
    const r = await cli(clone, server.url.origin, ['projects', 'create', '--yes']);
    expect(r.code).toBe(1);
    expect(r.json().error.code).toBe('git_failed');
    expect(r.json().error.message).toContain('the repository is archived');
  });

  test('a production branch your commit does not follow is never overwritten', async () => {
    const { server, state } = instance();
    const { bare, clone } = githubClone();
    // Someone else's commit on main that the clone has not seen.
    const other = tempDir('eigenpal-gh-other-');
    spawnSync('git', ['clone', '-q', bare, other]);
    writeFileSync(join(other, 'README.md'), '# automations\n');
    commit(other);
    spawnSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: other });
    const theirs = git(bare, 'rev-parse', 'refs/heads/main');

    expect((await cli(clone, null, ['init', 'loans'])).code).toBe(0);
    commit(clone);
    const r = await cli(clone, server.url.origin, ['projects', 'create', '--yes']);
    expect(r.code).toBe(6);
    expect(r.json().error.code).toBe('branch_diverged');
    expect(git(bare, 'rev-parse', 'refs/heads/main')).toBe(theirs);
    expect(state.created).toEqual([]);
  });
});

describe('projects create on a protected main, then the first release (dogfood R7 #3, #9)', () => {
  const run = (cwd: string, ...args: string[]) =>
    spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.test', ...args], {
      cwd,
      encoding: 'utf8',
    });
  const out = (cwd: string, ...args: string[]) => run(cwd, ...args).stdout.trim();

  /**
   * github.com/acme/automations: main holds a README and takes changes only through a pull request;
   * the clone has a branch off main holding the committed project.
   */
  function protectedRepository() {
    const bare = join(tempDir('eigenpal-gh-'), 'automations.git');
    spawnSync('git', ['init', '-q', '--bare', '--initial-branch=main', bare]);
    const seed = tempDir('eigenpal-gh-seed-');
    spawnSync('git', ['init', '-q', '--initial-branch=main'], { cwd: seed });
    writeFileSync(join(seed, 'README.md'), '# automations\n');
    run(seed, 'add', '-A');
    run(seed, 'commit', '-qm', 'Initial commit');
    run(seed, 'push', '-q', bare, 'HEAD:refs/heads/main');
    writeFileSync(
      join(bare, 'hooks', 'pre-receive'),
      `#!/bin/sh\nwhile read old new ref; do\n  if [ "$ref" = refs/heads/main ]; then\n    echo "error: GH006: Protected branch update failed for refs/heads/main." >&2\n    exit 1\n  fi\ndone\n`
    );
    chmodSync(join(bare, 'hooks', 'pre-receive'), 0o755);
    const clone = tempDir('eigenpal-gh-clone-');
    const url = 'https://github.com/acme/automations.git';
    spawnSync('git', ['init', '-q', '--initial-branch=main'], { cwd: clone });
    spawnSync('git', ['remote', 'add', 'origin', url], { cwd: clone });
    spawnSync('git', ['config', `url.file://${bare}.insteadOf`, url], { cwd: clone });
    // The person who commits the project has a Git identity; the CLI's own merge commit uses it.
    spawnSync('git', ['config', 'user.name', 'T'], { cwd: clone });
    spawnSync('git', ['config', 'user.email', 't@example.test'], { cwd: clone });
    run(clone, 'fetch', '-q', 'origin');
    run(clone, 'switch', '-q', '-c', 'timur/contracts', 'origin/main');
    // How the Git host merges the pull request: a squash (one new commit with the branch's files) or
    // a merge commit (both parents), straight into the bare repository.
    const land = (how: 'merge' | 'squash') => (fromBranch: string) => {
      const parents = how === 'merge' ? ['-p', 'main', '-p', fromBranch] : ['-p', 'main'];
      const sha = out(
        bare,
        'commit-tree',
        `${fromBranch}^{tree}`,
        ...parents,
        '-m',
        'Add project (#1)'
      );
      run(bare, 'update-ref', 'refs/heads/main', sha);
      return how;
    };
    return { bare, clone, land };
  }

  /** The tester's next step: change the workflow on the same branch, then release merges main in. */
  function nextChangeMergesCleanly(clone: string): boolean {
    const workflow = join(clone, 'pass-through', 'workflow.ts');
    writeFileSync(workflow, `${readFileSync(workflow, 'utf8')}\n// limit raised\n`);
    run(clone, 'commit', '-qam', 'Raise the limit');
    run(clone, 'fetch', '-q', 'origin');
    // What the server does on release: merge the tracked branch into the branch.
    return run(clone, 'merge-tree', '--write-tree', 'HEAD', 'origin/main').status === 0;
  }

  for (const how of ['squash', 'merge'] as const) {
    test(`a ${how} of the scaffold pull request leaves the branch sharing history with main`, async () => {
      const repo = protectedRepository();
      const { server } = instance({ protectedMain: 'merges', land: repo.land(how) });
      expect((await cli(repo.clone, null, ['init', 'loans'])).code).toBe(0);
      run(repo.clone, 'add', '-A');
      run(repo.clone, 'commit', '-qm', 'Add project');

      const r = await cli(repo.clone, server.url.origin, ['projects', 'create', '--yes']);
      expect(r.code, r.err).toBe(0);
      expect(r.json().history).toMatchObject({
        state: how === 'squash' ? 'merged' : 'fast_forwarded',
        branch: 'timur/contracts',
        pushed: true,
      });
      // The branch contains main, and the server's branch is the clone's: release finds nothing unpushed.
      expect(run(repo.clone, 'merge-base', '--is-ancestor', 'origin/main', 'HEAD').status).toBe(0);
      expect(out(repo.bare, 'rev-parse', 'refs/heads/timur/contracts')).toBe(
        out(repo.clone, 'rev-parse', 'HEAD')
      );
      expect(out(repo.clone, 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe(
        'origin/timur/contracts'
      );
      expect(nextChangeMergesCleanly(repo.clone)).toBe(true);
    });
  }

  test('without the fix a squash conflicts: the case the alignment prevents', () => {
    const repo = protectedRepository();
    run(repo.clone, 'switch', '-q', '-c', 'feature');
    mkdirSync(join(repo.clone, 'pass-through'));
    writeFileSync(join(repo.clone, 'pass-through', 'workflow.ts'), 'export default 1;\n');
    run(repo.clone, 'add', '-A');
    run(repo.clone, 'commit', '-qm', 'Add project');
    run(repo.clone, 'push', '-q', 'origin', 'HEAD:refs/heads/feature');
    repo.land('squash')('feature');
    expect(nextChangeMergesCleanly(repo.clone)).toBe(false);
  });

  test('a branch that holds more than main took is left alone, with a warning and the commands', async () => {
    const repo = protectedRepository();
    // The host squashes and someone else's change lands on main right after.
    const { server } = instance({
      protectedMain: 'merges',
      land: (fromBranch) => {
        repo.land('squash')(fromBranch);
        const other = tempDir('eigenpal-gh-other-');
        run(other, 'clone', '-q', repo.bare, '.');
        writeFileSync(join(other, 'pass-through', 'workflow.ts'), 'export default 2;\n');
        run(other, 'commit', '-qam', 'Theirs');
        // Fetched, not pushed: the branch rule (the hook) refuses pushes to main.
        run(repo.bare, 'fetch', '-q', other, '+HEAD:refs/heads/main');
        return 'squash';
      },
    });
    expect((await cli(repo.clone, null, ['init', 'loans'])).code).toBe(0);
    run(repo.clone, 'add', '-A');
    run(repo.clone, 'commit', '-qm', 'Add project');
    const head = out(repo.clone, 'rev-parse', 'HEAD');
    const r = await cli(repo.clone, server.url.origin, ['projects', 'create', '--yes']);
    expect(r.code, r.err).toBe(0);
    expect(r.json().history).toMatchObject({ state: 'diverged', pushed: false });
    expect(r.json().next[0]).toBe('git pull --no-rebase origin main');
    expect(r.json().warnings.map((w: { code: string }) => w.code)).toContain('history_diverged');
    expect(out(repo.clone, 'rev-parse', 'HEAD')).toBe(head);
  });

  test('--dry-run lists what the commit holds, not uncommitted or untracked work, and says it is left out', async () => {
    const repo = protectedRepository();
    const { server } = instance({ protectedMain: 'merges' });
    expect((await cli(repo.clone, null, ['init', 'loans'])).code).toBe(0);
    writeFileSync(join(repo.clone, '02 costs.csv'), 'cost\n1\n');
    run(repo.clone, 'add', '-A');
    run(repo.clone, 'commit', '-qm', 'Add project');
    // b-haiku's state: a whole workflow folder still untracked.
    cpSync(join(repo.clone, 'pass-through'), join(repo.clone, 'expense-audit'), {
      recursive: true,
    });
    const untracked = out(repo.clone, 'ls-files', '--others', '--exclude-standard').split('\n');
    // A renamed file is one, whatever its old name looks like.
    run(repo.clone, 'mv', '02 costs.csv', 'costs.csv');
    const dry = await cli(repo.clone, server.url.origin, ['projects', 'create', '--dry-run']);
    expect(dry.code, dry.err).toBe(0);
    expect(dry.json().plan).toMatchObject({
      automations: ['pass-through'],
      commit: out(repo.clone, 'rev-parse', 'HEAD'),
      leftOut: { files: untracked.length + 1, automations: ['expense-audit'] },
    });
    expect(dry.json().plan.summary).toContain('Not committed, so left out');
    expect(dry.json().warnings.map((w: { code: string }) => w.code)).toContain(
      'uncommitted_left_out'
    );
  });

  // a-haiku, 4 Dec 2026: a commit made before the .gitignore of `eigenpal init` reached main held 1,942
  // node_modules files, and the dry run did not say so.
  test('--dry-run warns when the commit that goes live holds files the .gitignore keeps out', async () => {
    const repo = protectedRepository();
    const { server } = instance({ protectedMain: 'merges' });
    expect((await cli(repo.clone, null, ['init', 'loans'])).code).toBe(0);
    mkdirSync(join(repo.clone, 'node_modules', 'left-pad'), { recursive: true });
    writeFileSync(
      join(repo.clone, 'node_modules', 'left-pad', 'index.js'),
      'module.exports = 1;\n'
    );
    writeFileSync(join(repo.clone, 'node_modules', 'left-pad', 'package.json'), '{}\n');
    run(repo.clone, 'add', '-A');
    run(repo.clone, 'add', '-f', 'node_modules');
    run(repo.clone, 'commit', '-qm', 'Add project');
    const dry = await cli(repo.clone, server.url.origin, ['projects', 'create', '--dry-run']);
    expect(dry.code, dry.err).toBe(0);
    expect(dry.json().plan.ignored).toEqual({ files: 2, paths: ['node_modules/'] });
    expect(dry.json().plan.summary).toContain('git rm -r --cached node_modules/');
    expect(dry.json().warnings.map((w: { code: string }) => w.code)).toContain(
      'ignored_files_committed'
    );
  });

  test('--dry-run of a clean commit warns about no ignored files', async () => {
    const repo = protectedRepository();
    const { server } = instance({ protectedMain: 'merges' });
    expect((await cli(repo.clone, null, ['init', 'loans'])).code).toBe(0);
    run(repo.clone, 'add', '-A');
    run(repo.clone, 'commit', '-qm', 'Add project');
    const dry = await cli(repo.clone, server.url.origin, ['projects', 'create', '--dry-run']);
    expect(dry.code, dry.err).toBe(0);
    expect(dry.json().plan.ignored).toBeNull();
  });
});

describe('eigenpal link', () => {
  test('links a clone from its origin; again is unchanged; another project needs --force and a yes', async () => {
    const cwd = tempDir('eigenpal-link-cwd-');
    const { server } = instance({ existing: { slug: 'loans', commits: true } });
    const remoteUrl = `${server.url.origin}/projects/prj_1.git`;
    const root = join(cwd, 'loans');
    // A plain clone: no link yet.
    // Async: the fake server runs in this process, so a blocking spawn would never get an answer.
    const plain = Bun.spawn(
      [
        'git',
        'clone',
        '-q',
        '-c',
        `http.extraHeader=Authorization: Basic ${btoa(`eigenpal:${KEY}`)}`,
        remoteUrl,
        root,
      ],
      { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }
    );
    expect(await plain.exited).toBe(0);
    rmSync(join(root, '.eigenpal'), { recursive: true, force: true });

    const first = await cli(root, server.url.origin, ['link']);
    expect(first.code, first.err).toBe(0);
    expect(first.json()).toEqual({
      project: 'loans',
      path: '.',
      repository: remoteUrl,
      gitLfs: true,
      url: `${server.url.origin}/loans`,
      changed: true,
      next: ['eigenpal status'],
      warnings: [],
    });
    expect(git(root, 'config', '--get-all', `credential.${remoteUrl}.helper`)).toContain(
      'auth git-credential'
    );
    // A link an older CLI wrote is not excluded yet: linking again keeps it out of `git status`.
    writeFileSync(join(root, '.git/info/exclude'), '');
    expect((await cli(root, server.url.origin, ['link'])).json().changed).toBe(false);
    expect(git(root, 'status', '--porcelain')).toBe('');

    const other = await cli(root, server.url.origin, ['link', 'core']);
    expect(other.code).toBe(6);
    expect(other.json().error).toMatchObject({
      code: 'already_exists',
      next: ['eigenpal link core --force --yes'],
    });
    const noYes = await cli(root, server.url.origin, ['link', 'core', '--force']);
    expect(noYes.code).toBe(2);
    expect(noYes.json().error.code).toBe('confirmation_required');
    expect(noYes.json().error.plan).toMatchObject({ from: 'loans', to: 'core' });
    const replaced = await cli(root, server.url.origin, ['link', 'core', '--force', '--yes']);
    expect(replaced.code, replaced.err).toBe(0);
    expect(replaced.json()).toMatchObject({ project: 'core', changed: true });

    // A link file that does not parse: link refuses it, and --force writes it again.
    writeFileSync(join(root, '.eigenpal', 'project.json'), '{ broken');
    const broken = await cli(root, server.url.origin, ['link', 'loans']);
    expect(broken.json().error.hint).toContain('--force');
    const repaired = await cli(root, server.url.origin, ['link', 'loans', '--force', '--yes']);
    expect(repaired.code, repaired.err).toBe(0);
    expect(repaired.json()).toMatchObject({ project: 'loans', changed: true });
  });

  test('an origin that only looks like EigenPal Git never gets the API key', async () => {
    const { server } = instance({ existing: { slug: 'loans', commits: true } });
    const remoteUrl = `${server.url.origin}/projects/prj_1.git`;
    // A repository named prj_loans in a GitLab group named projects.
    const gitlab = 'https://gitlab.example.test/acme/projects/prj_loans.git';
    for (const [origin, signsIn] of [
      [remoteUrl, true],
      [gitlab, false],
    ] as const) {
      const root = tempDir('eigenpal-link-lookalike-');
      git(root, 'init', '-q', '--initial-branch=main');
      git(root, 'remote', 'add', 'origin', origin);
      writeFileSync(join(root, 'eigenpal.config.ts'), 'export default {};\n');
      // What an earlier CLI wrote there.
      git(root, 'config', `credential.${origin}.helper`, '!eigenpal auth git-credential');
      git(root, 'config', 'eigenpal.gitRemoteUrl', origin);
      const linked = await cli(root, server.url.origin, ['link', 'loans']);
      expect(linked.code, linked.err + linked.out).toBe(0);
      const config = readFileSync(join(root, '.git/config'), 'utf8');
      expect(config.includes('git-credential')).toBe(signsIn);
      expect(existsSync(join(linked.home, 'lfs-sign-in.log'))).toBe(signsIn);

      // A clone an earlier CLI linked and nobody linked again: Git still asks the helper.
      git(root, 'config', 'eigenpal.gitRemoteUrl', origin);
      const { protocol, host, pathname } = new URL(origin);
      const answer = await cli(root, server.url.origin, ['auth', 'git-credential', 'get'], {
        stdin: `protocol=${protocol.slice(0, -1)}\nhost=${host}\npath=${pathname.slice(1)}\n\n`,
      });
      expect(answer.out.includes('password=')).toBe(signsIn);
    }
  });

  test("Git LFS and the hook of `eigenpal setup` share pre-push; somebody else's hook is left alone", async () => {
    const { server } = instance({ existing: { slug: 'loans', commits: true } });
    const cwd = tempDir('eigenpal-link-cwd-');
    const root = join(cwd, 'loans');
    expect((await cli(cwd, server.url.origin, ['clone', 'loans'])).code).toBe(0);
    const hook = join(root, '.git/hooks/pre-push');
    const setup = () => cli(root, null, ['setup', '--ci', 'none', '--no-lint']);
    const link = () => cli(root, server.url.origin, ['link'], { lfs: 'hooks' });
    const both = (text: string) => {
      expect(text.startsWith('#!/bin/sh\n# >>> eigenpal check')).toBe(true);
      expect(text.match(/npx --no-install eigenpal check/g)).toHaveLength(1);
      expect(text.match(/git lfs pre-push "\$@"/g)).toHaveLength(1);
      expect(text.indexOf('eigenpal check')).toBeLessThan(text.indexOf('git lfs pre-push'));
    };

    // `eigenpal init` leaves this: our check alone. Linking adds the Git LFS step after it.
    expect((await setup()).code).toBe(0);
    const added = await link();
    expect(added.code, added.err + added.out).toBe(0);
    const text = readFileSync(hook, 'utf8');
    both(text);
    expect(statSync(hook).mode & 0o111).not.toBe(0);
    // Git LFS refuses a hook that is not word for word its own, also one that runs it.
    expect((await link()).code).toBe(0);
    expect(readFileSync(hook, 'utf8')).toBe(text);

    // The other order, as after `eigenpal clone`: Git LFS first, then our check.
    rmSync(hook);
    expect((await link()).code).toBe(0);
    expect((await setup()).code).toBe(0);
    both(readFileSync(hook, 'utf8'));
    expect((await link()).code).toBe(0);

    // Another refusal of Git LFS is not about this hook, though the hook runs Git LFS: still an error.
    const filter = await cli(root, server.url.origin, ['link'], { lfs: 'filter-conflict' });
    expect(filter.code).toBe(1);
    expect(filter.json().error.message).toContain('filter.lfs.smudge');

    // A step of their own next to our check: nothing is written, and the error says where to look.
    rmSync(hook);
    writeFileSync(hook, '#!/bin/sh\necho theirs\n');
    expect((await setup()).code).toBe(0);
    const theirs = readFileSync(hook, 'utf8');
    const refused = await link();
    expect(refused.code).toBe(1);
    expect(refused.json().error.message).toContain('Hook already exists: pre-push');
    expect(readFileSync(hook, 'utf8')).toBe(theirs);
  });

  test('outside a project folder: not_a_project (exit 5)', async () => {
    const cwd = tempDir('eigenpal-link-cwd-');
    const r = await cli(cwd, null, ['link']);
    expect(r.code).toBe(5);
    expect(r.json().error.code).toBe('not_a_project');
  });
});

describe('helpers', () => {
  test('projectSlug turns an init name into a project slug', () => {
    expect(projectSlug('loan_intake')).toBe('loan-intake');
    expect(projectSlug('a__b--c')).toBe('a-b-c');
  });

  test('connectionCause falls back to the error code', () => {
    const refused = Object.assign(new AggregateError([], ''), { code: 'ECONNREFUSED' });
    expect(connectionCause(new TypeError('fetch failed', { cause: refused }))).toBe('ECONNREFUSED');
  });

  test('a project uses Git LFS only when .gitattributes turns it on, not when the lines are commented out', () => {
    const repo = tempDir('eigenpal-lfs-attr-');
    spawnSync('git', ['init', '-q'], { cwd: repo });
    writeFileSync(join(repo, '.gitattributes'), projectGitattributes(false));
    expect(projectUsesGitLfs(repo)).toBe(false);
    writeFileSync(join(repo, '.gitattributes'), projectGitattributes(true));
    expect(projectUsesGitLfs(repo)).toBe(true);
  });

  test('git_lfs_missing names the install command for each platform', () => {
    expect(gitLfsMissing('x', 'darwin').hint).toContain('brew install git-lfs');
    expect(gitLfsMissing('x', 'linux').hint).toContain('sudo apt install git-lfs');
    expect(gitLfsMissing('x', 'win32').hint).toContain('winget install GitHub.GitLFS');
    expect(gitLfsMissing('x').exitCode).toBe(6);
  });
});
