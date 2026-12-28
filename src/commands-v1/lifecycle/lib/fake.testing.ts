/**
 * Test fixtures for the lifecycle commands: lane S answer shapes for the
 * kernel fake server, a HOME with one saved
 * sign-in per installation, a virtual clock, and a Git clone with a remote.
 * Keys are made at runtime (no secret-looking literals in the repository).
 */
import { ROOT_CONFIG_FILE } from '@eigenpal/types';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getProcessEnv } from '../../../env';
import { reply, runInProcess } from '../../../kernel/testing';
import { lifecycleCommands } from '../index';
import { clock, type EnvironmentStatus, type ProjectRelease } from './shared';

/** A refusal in the S5 envelope, with route extras at the top level. */
export function refusal(
  status: number,
  code: string,
  message: string,
  extras: Record<string, unknown> = {}
): Response {
  return reply(status, {
    code,
    message,
    hint: `Server hint for ${code}.`,
    issues: [{ field: '<root>', message, code, severity: 'error' }],
    requestId: 'req_test',
    ...extras,
  });
}

export function release(version: string, over: Partial<ProjectRelease> = {}): ProjectRelease {
  return {
    id: `rel_${version}`,
    version,
    tag: `v${version}`,
    commit: `${version.replace(/\./g, '')}`.padEnd(40, 'a'),
    buildId: `bld_${version}`,
    origin: 'cli',
    notes: null,
    createdAt: '2026-11-28T10:00:00.000Z',
    createdBy: 'usr_1',
    withdrawn: null,
    live: false,
    ...over,
  };
}

export function environment(
  name: string,
  over: Partial<EnvironmentStatus> = {}
): EnvironmentStatus {
  return {
    name,
    label: name[0]!.toUpperCase() + name.slice(1),
    current: false,
    url: null,
    repository: null,
    branch: name === 'dev' ? 'main' : name,
    folder: '',
    release: null,
    running: null,
    behind: null,
    request: null,
    problem: null,
    ...over,
  };
}

export function statusBody(options: {
  releases?: ProjectRelease[];
  environments?: EnvironmentStatus[];
  current?: Record<string, unknown> | null;
  live?: Record<string, unknown> | null;
}): Record<string, unknown> {
  return {
    project: {
      id: 'prj_1',
      slug: 'finance-ops',
      provider: 'github',
      repository: 'https://github.com/acme/finance',
      rootDirectory: '',
      trackedBranch: 'main',
      archived: false,
    },
    current: options.current ?? null,
    releases: options.releases ?? [],
    environments: options.environments ?? [],
    live: options.live ?? null,
    previews: [],
    checks: [],
  };
}

/** A temporary HOME with one saved sign-in per installation (`active` is the current one). */
export function signedInHome(
  installations: Record<string, string>,
  active: string
): { home: string; cleanup: () => void } {
  const home = mkdtempSync(join(tmpdir(), 'eigenpal-lifecycle-'));
  mkdirSync(join(home, '.config', 'eigenpal'), { recursive: true });
  const profiles = Object.fromEntries(
    Object.entries(installations).map(([name, baseUrl]) => [
      name,
      {
        apiKey: `test-${name}-${Math.random().toString(36).slice(2)}`,
        baseUrl,
        organizationId: 'org_1',
      },
    ])
  );
  writeFileSync(
    join(home, '.config', 'eigenpal', 'credentials.json'),
    JSON.stringify({ current: active, profiles })
  );
  return { home, cleanup: () => rmSync(home, { recursive: true, force: true }) };
}

/** Run a lifecycle command piped (JSON mode), in `cwd` (default: HOME, not a project). */
export function cli(
  argv: string[],
  options: { home: string; cwd?: string; tty?: boolean; env?: Record<string, string | undefined> }
) {
  return runInProcess(argv, {
    commands: lifecycleCommands,
    tty: options.tty ?? false,
    cwd: options.cwd ?? options.home,
    env: {
      HOME: options.home,
      EIGENPAL_API_KEY: undefined,
      EIGENPAL_BASE_URL: undefined,
      EIGENPAL_PROFILE: undefined,
      EIGENPAL_PROJECT: undefined,
      EIGENPAL_OUTPUT: undefined,
      NO_COLOR: '1',
      ...options.env,
    },
  });
}

/** A clock where sleeping takes no time; `slept` records each sleep. */
export function virtualClock(): { slept: number[]; restore: () => void } {
  let now = 1_000_000;
  const slept: number[] = [];
  clock.now = () => now;
  clock.sleep = async (ms) => {
    slept.push(ms);
    now += ms;
  };
  return {
    slept,
    restore: () => {
      clock.now = undefined;
      clock.sleep = undefined;
    },
  };
}

function run(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...getProcessEnv(),
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/**
 * A project clone on `branch`, pushed to a local bare remote. `git(...)` runs
 * more git in it (commit, push) for the dirty and unpushed cases.
 */
export function projectClone(root: string, branch = 'timur/limit-7500') {
  const remote = join(root, 'remote.git');
  const work = join(root, 'work');
  mkdirSync(work, { recursive: true });
  run(root, 'init', '--bare', '-q', '-b', 'main', remote);
  run(work, 'init', '-q', '-b', 'main');
  writeFileSync(join(work, ROOT_CONFIG_FILE), 'export default {};\n');
  run(work, 'add', '.');
  run(work, 'commit', '-q', '-m', 'first');
  run(work, 'remote', 'add', 'origin', remote);
  run(work, 'push', '-q', '-u', 'origin', 'main');
  if (branch !== 'main') {
    run(work, 'checkout', '-q', '-b', branch);
    writeFileSync(join(work, 'limit.ts'), 'export const limit = 7500;\n');
    run(work, 'add', '.');
    run(work, 'commit', '-q', '-m', 'limit');
    run(work, 'push', '-q', '-u', 'origin', branch);
  }
  return {
    work,
    head: () => run(work, 'rev-parse', 'HEAD'),
    git: (...args: string[]) => run(work, ...args),
  };
}

/**
 * A sparse clone of a repository that holds two projects (`finance-ops/`, `claims/`), as `eigenpal clone`
 * makes it (./automations, the folder git names after the repository): the root files and `finance-ops/` checked
 * out, on `branch`, pushed. `work` is the project folder.
 */
export function sparseProjectClone(root: string, branch = 'timur/limit-7500') {
  const remote = join(root, 'shared.git');
  const seed = join(root, 'seed');
  const top = join(root, 'automations');
  mkdirSync(root, { recursive: true });
  run(root, 'init', '--bare', '-q', '-b', 'main', remote);
  mkdirSync(join(seed, 'finance-ops'), { recursive: true });
  mkdirSync(join(seed, 'claims'), { recursive: true });
  run(seed, 'init', '-q', '-b', 'main');
  writeFileSync(join(seed, 'CLAUDE.md'), '# Agents\n');
  writeFileSync(join(seed, 'finance-ops', ROOT_CONFIG_FILE), 'export default {};\n');
  writeFileSync(join(seed, 'claims', ROOT_CONFIG_FILE), 'export default {};\n');
  run(seed, 'add', '.');
  run(seed, 'commit', '-q', '-m', 'first');
  run(seed, 'push', '-q', remote, 'HEAD:refs/heads/main');
  run(root, 'clone', '-q', '--sparse', remote, top);
  run(top, 'sparse-checkout', 'set', '--cone', 'finance-ops');
  run(top, 'checkout', '-q', '-b', branch);
  const work = join(top, 'finance-ops');
  writeFileSync(join(work, 'limit.ts'), 'export const limit = 7500;\n');
  run(top, 'add', '.');
  run(top, 'commit', '-q', '-m', 'limit');
  run(top, 'push', '-q', '-u', 'origin', branch);
  return { top, work, head: () => run(top, 'rev-parse', 'HEAD') };
}
