/**
 * `eigenpal setup` in throwaway Git repositories: a fresh repository, husky, a custom
 * core.hooksPath, lefthook, pre-commit and GitLab CI, and a second run that changes nothing.
 * The hooks it writes are run for real, with a stand-in `npx` on PATH.
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runInProcess } from '../../kernel/testing';
import { CHECK_FAILED, withPackageScripts } from './lib/setup';
import type { SetupDocument } from './setup';

setDefaultTimeout(30_000);
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** No global or system Git config of this machine (a global core.hooksPath would leak in). */
const GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

function sh(cwd: string, args: string[]): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/** A Git repository with an EigenPal project at `projectDir` (default the root). */
function repo(
  options: { origin?: string; projectDir?: string; files?: Record<string, string> } = {}
): { root: string; project: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'eigenpal-setup-')));
  dirs.push(root);
  sh(root, ['init', '-q', '--initial-branch=main']);
  if (options.origin) sh(root, ['remote', 'add', 'origin', options.origin]);
  const project = options.projectDir ? join(root, options.projectDir) : root;
  const files: Record<string, string> = {
    'eigenpal.config.ts': 'export default {};\n',
    // The project's own CLI, installed: the hook runs it through npx.
    'node_modules/.bin/eigenpal': '#!/bin/sh\n',
    'package.json': `${JSON.stringify({ name: 'invoices', private: true, type: 'module', scripts: { typecheck: 'tsc --noEmit' } }, null, 2)}\n`,
    ...options.files,
  };
  for (const [path, text] of Object.entries(files)) {
    const at = path.startsWith('/') ? join(root, path) : join(project, path);
    mkdirSync(join(at, '..'), { recursive: true });
    writeFileSync(at, text);
  }
  return { root, project };
}

async function setup(cwd: string, ...args: string[]) {
  const r = await runInProcess(['setup', ...args], { cwd, env: GIT_ENV });
  return { ...r, doc: r.exitCode === 0 ? r.json<SetupDocument>() : undefined };
}

/** Every file under `root` but .git/objects, with its text: proves a second run wrote nothing. */
function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (rel: string) => {
    for (const entry of spawnSync('ls', ['-A', join(root, rel)], { encoding: 'utf8' })
      .stdout.split('\n')
      .filter(Boolean)) {
      const path = rel ? `${rel}/${entry}` : entry;
      if (path === '.git/objects' || path === '.git/index') continue;
      if (statSync(join(root, path)).isDirectory()) walk(path);
      else out[path] = readFileSync(join(root, path), 'utf8');
    }
  };
  walk('');
  return out;
}

/**
 * Run a pre-push hook the way Git does (from the repository root, refs on stdin) with a stand-in
 * `npx` that records where and how it ran and exits with `npxExit`.
 */
function runHook(root: string, hook: string, npxExit: number) {
  const bin = mkdtempSync(join(tmpdir(), 'eigenpal-setup-bin-'));
  dirs.push(bin);
  const log = join(bin, 'npx.log');
  writeFileSync(join(bin, 'npx'), `#!/bin/sh\necho "$(pwd) $*" >> "${log}"\nexit ${npxExit}\n`);
  chmodSync(join(bin, 'npx'), 0o755);
  const r = spawnSync('sh', [hook, 'origin', 'https://example.com/repo.git'], {
    cwd: root,
    input: 'refs/heads/main 1111 refs/heads/main 0000\n',
    encoding: 'utf8',
    env: { ...process.env, ...GIT_ENV, PATH: `${bin}:${process.env.PATH}` },
  });
  return {
    status: r.status,
    stdout: r.stdout,
    stderr: r.stderr,
    npx: existsSync(log) ? readFileSync(log, 'utf8') : '',
  };
}

describe('eigenpal setup', () => {
  test('a fresh GitHub clone: .git/hooks/pre-push, the Actions workflow and Prettier', async () => {
    const { root } = repo({ origin: 'git@github.com:acme/invoices.git' });
    const r = await setup(root);
    expect(r.exitCode).toBe(0);
    expect(r.doc).toMatchObject({
      root,
      projectDir: '.',
      hookManager: 'git',
      ci: ['github'],
      applied: true,
      changed: true,
      manual: [],
      changes: [
        { file: '.git/hooks/pre-push', action: 'create' },
        { file: '.github/workflows/eigenpal-check.yml', action: 'create' },
        { file: '.prettierrc.json', action: 'create' },
        { file: '.prettierignore', action: 'create' },
        { file: 'package.json', action: 'update' },
      ],
      next: [
        'npm install --save-dev prettier',
        'npm run format',
        'git add .github/workflows/eigenpal-check.yml .prettierrc.json .prettierignore package.json',
      ],
    });
    const hook = join(root, '.git/hooks/pre-push');
    expect(statSync(hook).mode & 0o111).not.toBe(0);
    expect(readFileSync(hook, 'utf8')).toStartWith('#!/bin/sh\n# >>> eigenpal check');

    const workflow = parse(
      readFileSync(join(root, '.github/workflows/eigenpal-check.yml'), 'utf8')
    );
    expect(workflow.on).toEqual({ pull_request: null, push: { branches: ['main'] } });
    expect(workflow.jobs.check.steps.at(-1).run).toBe('npx --no-install eigenpal check --no-json');
    expect(workflow.jobs.check.steps[1].with['registry-url']).toBe('${{ vars.NPM_REGISTRY }}');

    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    expect(pkg.scripts).toEqual({
      typecheck: 'tsc --noEmit',
      format: 'prettier --write .',
      lint: 'prettier --check .',
    });

    // The hook blocks a push when the check fails (and says so), and lets it through when it passes.
    expect(runHook(root, hook, 1)).toMatchObject({
      status: 1,
      npx: `${root} --no-install eigenpal check --no-json\n`,
      stderr: `${CHECK_FAILED}\n`,
    });
    expect(runHook(root, hook, 0).status).toBe(0);
    // Before `npm install` there is no CLI to run: the push goes through, and the hook says why.
    rmSync(join(root, 'node_modules'), { recursive: true });
    expect(runHook(root, hook, 1)).toMatchObject({
      status: 0,
      npx: '',
      stderr:
        "eigenpal check skipped: the project's dependencies are not installed (npm install).\n",
    });
  });

  test("the Actions workflow runs on pushes to the repository's default branch", async () => {
    const { root } = repo({ origin: 'git@github.com:acme/invoices.git' });
    sh(root, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk']);
    expect((await setup(root, '--no-hooks', '--no-lint')).exitCode).toBe(0);
    const text = readFileSync(join(root, '.github/workflows/eigenpal-check.yml'), 'utf8');
    expect(parse(text).on).toEqual({ pull_request: null, push: { branches: ['trunk'] } });
    expect(text).toStartWith(
      '# Written by `eigenpal setup`: runs `eigenpal check` on every pull request and on pushes to trunk.\n'
    );
  });

  test('a second run changes nothing', async () => {
    const { root } = repo({ origin: 'https://gitlab.com/acme/invoices.git' });
    expect((await setup(root)).doc?.changed).toBe(true);
    const before = snapshot(root);
    const again = await setup(root);
    expect(again.exitCode).toBe(0);
    expect(again.doc?.changed).toBe(false);
    expect(again.doc?.changes.every((c) => c.action === 'unchanged')).toBe(true);
    expect(snapshot(root)).toEqual(before);
  });

  test('the lint script goes into package.json as written: indentation and inline objects stay', async () => {
    const pkg = [
      '{',
      '    "name": "invoices",',
      '    "private": true,',
      '    "engines": { "node": ">=22" },',
      '    "scripts": {',
      '        "typecheck": "tsc --noEmit"',
      '    },',
      '    "files": ["dist", "src"]',
      '}',
      '',
    ].join('\n');
    const { root } = repo({ files: { 'package.json': pkg, '.prettierrc': '{}\n' } });
    expect((await setup(root, '--ci', 'none', '--no-hooks')).exitCode).toBe(0);
    expect(readFileSync(join(root, 'package.json'), 'utf8')).toBe(
      pkg.replace(
        '"typecheck": "tsc --noEmit"\n',
        '"typecheck": "tsc --noEmit",\n        "lint": "prettier --check ."\n'
      )
    );
  });

  test('package.json scripts are added in the file own style', () => {
    const add = { format: 'prettier --write .', lint: 'prettier --check .' };
    // Inline scripts stay inline; tabs stay tabs.
    expect(withPackageScripts('{\n\t"name": "a",\n\t"scripts": { "build": "tsc" }\n}\n', add)).toBe(
      '{\n\t"name": "a",\n\t"scripts": { "build": "tsc", "format": "prettier --write .", "lint": "prettier --check ." }\n}\n'
    );
    // No scripts yet: a new object at the end, indented like the file; no final newline stays none.
    expect(
      withPackageScripts('{\n  "name": "a",\n  "deps": { "x": "1" }\n}', { lint: 'eslint .' })
    ).toBe(
      '{\n  "name": "a",\n  "deps": { "x": "1" },\n  "scripts": {\n    "lint": "eslint ."\n  }\n}'
    );
    // An empty scripts object, and a one-line file.
    expect(withPackageScripts('{\n  "scripts": {}\n}\n', { lint: 'eslint .' })).toBe(
      '{\n  "scripts": {\n    "lint": "eslint ."\n  }\n}\n'
    );
    expect(withPackageScripts('{"name":"a"}', { lint: 'eslint .' })).toBe(
      '{"name":"a", "scripts":{ "lint":"eslint ." }}'
    );
    // A "scripts" key nested deeper, or inside a string, is not the scripts object.
    expect(
      withPackageScripts('{\n  "x": { "scripts": {} },\n  "y": "\\"scripts\\": {"\n}\n', {
        lint: 'l',
      })
    ).toBe(
      '{\n  "x": { "scripts": {} },\n  "y": "\\"scripts\\": {",\n  "scripts": {\n    "lint": "l"\n  }\n}\n'
    );
    // A CRLF file keeps CRLF on every inserted line, into scripts or as a new scripts object.
    expect(
      withPackageScripts('{\r\n  "scripts": {\r\n    "build": "tsc"\r\n  }\r\n}\r\n', { lint: 'l' })
    ).toBe('{\r\n  "scripts": {\r\n    "build": "tsc",\r\n    "lint": "l"\r\n  }\r\n}\r\n');
    expect(withPackageScripts('{\r\n  "name": "a"\r\n}\r\n', { lint: 'l' })).toBe(
      '{\r\n  "name": "a",\r\n  "scripts": {\r\n    "lint": "l"\r\n  }\r\n}\r\n'
    );
  });

  test('husky: our step goes into .husky/pre-push before theirs, their other hooks stay', async () => {
    const { root } = repo({
      origin: 'https://github.com/acme/invoices.git',
      files: {
        '.husky/pre-commit': 'npx lint-staged\n',
        '.husky/pre-push': 'echo theirs\n',
        '.prettierrc': '{}\n',
      },
    });
    sh(root, ['config', 'core.hooksPath', '.husky/_']);
    const r = await setup(root, '--ci', 'none');
    expect(r.doc?.hookManager).toBe('husky');
    expect(r.doc?.changes).toEqual([
      {
        file: '.husky/pre-push',
        action: 'update',
        message: 'added eigenpal check before the steps of the existing pre-push hook',
      },
      {
        file: 'package.json',
        action: 'update',
        message:
          'added the lint script `prettier --check .` for the prettier config it has; eigenpal check runs it',
      },
    ]);
    expect(readFileSync(join(root, '.husky/pre-commit'), 'utf8')).toBe('npx lint-staged\n');
    const prePush = readFileSync(join(root, '.husky/pre-push'), 'utf8');
    expect(prePush).toStartWith('# >>> eigenpal check');
    expect(prePush).toEndWith('# <<< eigenpal check <<<\n\necho theirs\n');
    expect(existsSync(join(root, '.git/hooks/pre-push'))).toBe(false);

    expect(runHook(root, join(root, '.husky/pre-push'), 1).stdout).toBe('');
    expect(runHook(root, join(root, '.husky/pre-push'), 0).stdout).toBe('theirs\n');
  });

  test('a custom core.hooksPath: added to its pre-push before a trailing exit, project in a folder', async () => {
    const { root, project } = repo({
      projectDir: 'automations',
      files: {
        '/.githooks/pre-push': '#!/usr/bin/env bash\necho theirs\nexit 0\n',
        '/.githooks/commit-msg': '#!/bin/sh\nexit 0\n',
      },
    });
    sh(root, ['config', 'core.hooksPath', '.githooks']);
    const r = await setup(project, '--ci', 'none', '--no-lint');
    expect(r.doc).toMatchObject({
      projectDir: 'automations',
      hookManager: 'hooks-path',
      changes: [{ file: '.githooks/pre-push', action: 'update' }],
    });
    const text = readFileSync(join(root, '.githooks/pre-push'), 'utf8');
    expect(text).toStartWith('#!/usr/bin/env bash\n# >>> eigenpal check');
    expect(text).toEndWith('echo theirs\nexit 0\n');
    expect(readFileSync(join(root, '.githooks/commit-msg'), 'utf8')).toBe('#!/bin/sh\nexit 0\n');
    // It checks the project folder, not the repository root, and stops before their `exit 0`.
    expect(runHook(root, join(root, '.githooks/pre-push'), 1)).toMatchObject({
      status: 1,
      stdout: '',
      npx: `${project} --no-install eigenpal check --no-json\n`,
    });
  });

  test('a project folder with a space and a quote: the hook, CI and pre-commit quote it', async () => {
    const projectDir = "team's automations";
    const { root, project } = repo({
      projectDir,
      origin: 'https://example.com/acme/invoices.git',
      files: { '/.pre-commit-config.yaml': 'repos: []\n' },
    });
    const r = await setup(project, '--ci', 'both', '--no-lint');
    expect(r.exitCode).toBe(0);
    const workflow = parse(
      readFileSync(join(root, '.github/workflows/eigenpal-check.yml'), 'utf8')
    );
    expect(workflow.jobs.check.defaults.run['working-directory']).toBe(projectDir);
    expect(workflow.jobs.check.steps[1].with['cache-dependency-path']).toBe(
      `${projectDir}/package-lock.json`
    );
    const job = parse(readFileSync(join(root, '.gitlab/eigenpal-check.gitlab-ci.yml'), 'utf8'))[
      'eigenpal-check'
    ];
    expect(job.script[0]).toBe(`cd 'team'\\''s automations'`);
    expect(job.cache.key.files).toEqual([`${projectDir}/package-lock.json`]);
    const entry = parse(readFileSync(join(root, '.pre-commit-config.yaml'), 'utf8')).repos[0]
      .hooks[0].entry as string;
    // pre-commit splits the entry like a shell and runs it without one.
    const argv = spawnSync('sh', ['-c', `printf '%s\\n' ${entry}`], {
      encoding: 'utf8',
    }).stdout;
    expect(argv).toBe(
      `sh\n-c\ncd 'team'\\''s automations' && npx --no-install eigenpal check --no-json\n`
    );

    // The same folder as a plain Git hook: it checks that folder.
    rmSync(join(root, '.pre-commit-config.yaml'));
    await setup(project, '--ci', 'none', '--no-lint');
    expect(runHook(root, join(root, '.git/hooks/pre-push'), 1)).toMatchObject({
      status: 1,
      npx: `${project} --no-install eigenpal check --no-json\n`,
    });
  });

  test('a hook in another language is left alone and named in manual', async () => {
    const { root } = repo({ files: { '/.git/hooks/pre-push': '#!/usr/bin/env node\n' } });
    const r = await setup(root, '--ci', 'none', '--no-lint');
    expect(r.doc?.changes).toEqual([]);
    expect(r.doc?.manual[0]).toContain('npx --no-install eigenpal check --no-json');
    expect(readFileSync(join(root, '.git/hooks/pre-push'), 'utf8')).toBe('#!/usr/bin/env node\n');
  });

  test('lefthook and pre-commit configs get our step next to theirs', async () => {
    const lefthook = repo({
      files: {
        'lefthook.yml':
          '# team hooks\npre-commit:\n  commands:\n    lint:\n      run: npm run lint\n',
      },
    });
    const r = await setup(lefthook.root, '--ci', 'none', '--no-lint');
    expect(r.doc?.hookManager).toBe('lefthook');
    expect(r.doc?.next).toContain('npx lefthook install');
    const text = readFileSync(join(lefthook.root, 'lefthook.yml'), 'utf8');
    expect(text).toStartWith('# team hooks\n');
    expect(parse(text)).toEqual({
      'pre-commit': { commands: { lint: { run: 'npm run lint' } } },
      'pre-push': {
        commands: { 'eigenpal-check': { run: 'npx --no-install eigenpal check --no-json' } },
      },
    });

    const preCommit = repo({
      files: {
        '.pre-commit-config.yaml':
          'repos:\n  - repo: https://github.com/pre-commit/pre-commit-hooks\n    rev: v5.0.0\n    hooks:\n      - id: trailing-whitespace\n',
      },
    });
    const p = await setup(preCommit.root, '--ci', 'none', '--no-lint');
    expect(p.doc?.hookManager).toBe('pre-commit');
    expect(p.doc?.next).toContain('pre-commit install --hook-type pre-push');
    const config = parse(readFileSync(join(preCommit.root, '.pre-commit-config.yaml'), 'utf8'));
    expect(config.repos).toHaveLength(2);
    expect(config.repos[1]).toEqual({
      repo: 'local',
      hooks: [
        {
          id: 'eigenpal-check',
          name: 'eigenpal check',
          entry: 'npx --no-install eigenpal check --no-json',
          language: 'system',
          pass_filenames: false,
          always_run: true,
          stages: ['pre-push'],
        },
      ],
    });
  });

  test('GitLab: the job file is included from an existing pipeline, with a private registry', async () => {
    const { root } = repo({
      origin: 'https://git.example.com/acme/invoices.git',
      files: {
        '.gitlab-ci.yml':
          'include: templates/base.yml\nstages: [build, deploy]\nbuild:\n  stage: build\n  script: [make]\n',
      },
    });
    const r = await setup(
      root,
      '--ci',
      'gitlab',
      '--no-hooks',
      '--no-lint',
      '--registry',
      'https://nexus.example.com/repository/npm/'
    );
    expect(r.doc?.changes.map((c) => [c.file, c.action])).toEqual([
      ['.gitlab/eigenpal-check.gitlab-ci.yml', 'create'],
      ['.gitlab-ci.yml', 'update'],
    ]);
    const pipeline = parse(readFileSync(join(root, '.gitlab-ci.yml'), 'utf8'));
    expect(Object.keys(pipeline)[0]).toBe('include');
    expect(pipeline.include).toEqual([
      'templates/base.yml',
      { local: '.gitlab/eigenpal-check.gitlab-ci.yml' },
    ]);
    expect(pipeline.build).toEqual({ stage: 'build', script: ['make'] });
    const job = parse(readFileSync(join(root, '.gitlab/eigenpal-check.gitlab-ci.yml'), 'utf8'))[
      'eigenpal-check'
    ];
    // Its stages have no `test`: the job runs in .pre, which every pipeline has.
    expect(job.stage).toBe('.pre');
    expect(job.variables.NPM_REGISTRY).toBe('https://nexus.example.com/repository/npm/');
    expect(job.script.at(-1)).toBe('npx --no-install eigenpal check --no-json');
  });

  test('GitLab: an include behind a YAML alias is left alone; long lines are not refolded', async () => {
    const aliased = '.inc: &inc\n  - local: ci/base.yml\ninclude: *inc\nbuild:\n  script: [make]\n';
    const { root } = repo({ files: { '.gitlab-ci.yml': aliased } });
    const r = await setup(root, '--ci', 'gitlab', '--no-hooks', '--no-lint');
    expect(r.exitCode).toBe(0);
    expect(readFileSync(join(root, '.gitlab-ci.yml'), 'utf8')).toBe(aliased);
    expect(r.doc?.manual[0]).toContain('- local: .gitlab/eigenpal-check.gitlab-ci.yml');

    const long = `stages: [build, test]\nbuild:\n  script:\n    - echo ${'x'.repeat(120)}\ninclude: base.yml # theirs\n`;
    const other = repo({ files: { '.gitlab-ci.yml': long } });
    await setup(other.root, '--ci', 'gitlab', '--no-hooks', '--no-lint');
    expect(readFileSync(join(other.root, '.gitlab-ci.yml'), 'utf8')).toBe(
      long.replace(
        'include: base.yml # theirs\n',
        'include:\n  - base.yml # theirs\n  - local: .gitlab/eigenpal-check.gitlab-ci.yml\n'
      )
    );
  });

  test('--dry-run writes nothing; outside Git it says to git init', async () => {
    const { root } = repo({ origin: 'git@github.com:acme/invoices.git' });
    const before = snapshot(root);
    const r = await setup(root, '--dry-run');
    expect(r.doc).toMatchObject({ applied: false, changed: false });
    expect(r.doc?.next[0]).toBe('eigenpal setup');
    expect(snapshot(root)).toEqual(before);

    const plain = realpathSync(mkdtempSync(join(tmpdir(), 'eigenpal-setup-')));
    dirs.push(plain);
    writeFileSync(join(plain, 'eigenpal.config.ts'), 'export default {};\n');
    const outside = await runInProcess(['setup'], { cwd: plain, env: GIT_ENV });
    expect(outside.exitCode).toBe(6);
    expect(outside.json<{ error: { code: string } }>().error.code).toBe('conflict');
  });
});
