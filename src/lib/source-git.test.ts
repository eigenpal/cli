import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { isEigenpalGitRemote } from '../commands-v1/project/lib/git-setup';
import {
  assertReachableGitRemote,
  configureSourceGitRepo,
  credentialHelperCommand,
  gitAuthorEnv,
  gitBootstrapAuthEnv,
  resolveGitAuthorIdentity,
  sourceRepositoryFromRemoteUrl,
} from './source-git';

function git(args: string[], cwd?: string): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

function makeSourceRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'eigenpal-source-git-'));
  git(['init', '-b', 'main', root]);
  mkdirSync(join(root, 'agents', 'invoice-agent'), { recursive: true });
  writeFileSync(join(root, 'eigenpal.yaml'), 'schemaVersion: 1\neigenpalVersion: 1.0.0\n');
  writeFileSync(
    join(root, 'agents', 'invoice-agent', 'eigenpal.yaml'),
    'schemaVersion: 1\nname: Invoice Agent\ndescription: Extract invoices\n'
  );
  writeFileSync(join(root, 'agents', 'invoice-agent', 'AGENT.md'), 'Extract invoices.\n');
  git(['config', 'user.email', 'test@example.com'], root);
  git(['config', 'user.name', 'Test User'], root);
  git(['add', '.'], root);
  git(['commit', '-m', 'Initial source'], root);
  git(['config', '--local', '--unset', 'user.email'], root);
  git(['config', '--local', '--unset', 'user.name'], root);
  return root;
}

describe('source git setup', () => {
  test('source-mode helper survives a Homebrew runtime upgrade', async () => {
    const root = makeSourceRepo();
    const prefix = join(root, "brew's prefix");
    const runtime = join(prefix, 'Cellar', 'bun', '1.0', 'bin', 'bun');
    const stable = join(prefix, 'bin', 'bun');
    const remoteUrl = 'https://git.eigenpal.com/projects/prj_repo1.git';
    const originalArgv = process.argv;
    const originalOverride = process.env.EIGENPAL_CLI_HELPER_COMMAND;
    const originalName = process.env.GIT_AUTHOR_NAME;
    const originalEmail = process.env.GIT_AUTHOR_EMAIL;
    const installRuntime = (file: string) => {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, '#!/bin/sh\nprintf "username=fixture\\npassword=fixture\\n\\n"\n');
      chmodSync(file, 0o755);
    };
    try {
      installRuntime(runtime);
      mkdirSync(dirname(stable), { recursive: true });
      process.argv = [runtime, join(root, 'packages/cli/src/cli.ts')];
      delete process.env.EIGENPAL_CLI_HELPER_COMMAND;
      process.env.GIT_AUTHOR_NAME = 'Fixture';
      process.env.GIT_AUTHOR_EMAIL = 'fixture@example.com';
      const configure = () =>
        configureSourceGitRepo({
          gitRoot: root,
          remoteUrl,
          config: { baseUrl: 'http://127.0.0.1:1', apiKey: 'fixture' },
        });
      const helper = () =>
        git(['config', '--local', '--get', `credential.${remoteUrl}.helper`], root);

      // A missing or unrelated prefix binary must not replace the working runtime.
      await configure();
      expect(helper()).toContain('/Cellar/bun/1.0/bin/bun');
      const unrelated = join(prefix, 'unrelated-bun');
      installRuntime(unrelated);
      symlinkSync(unrelated, stable);
      await configure();
      expect(helper()).toContain('/Cellar/bun/1.0/bin/bun');
      rmSync(stable);
      symlinkSync(runtime, stable);
      await configure();
      expect(helper()).not.toContain('/Cellar/');

      process.env.EIGENPAL_CLI_HELPER_COMMAND = 'custom-helper get';
      await configure();
      expect(helper()).toBe('!custom-helper get');
      delete process.env.EIGENPAL_CLI_HELPER_COMMAND;
      // A global install: `eigenpal` is on PATH.
      const globalBin = join(root, 'global-bin');
      mkdirSync(globalBin);
      writeFileSync(join(globalBin, 'eigenpal'), '#!/bin/sh\n');
      chmodSync(join(globalBin, 'eigenpal'), 0o755);
      const originalPath = process.env.PATH;
      process.env.PATH = `${globalBin}:${originalPath ?? ''}`;
      process.argv = [runtime, join(root, 'dist/cli.js')];
      await configure();
      process.env.PATH = originalPath;
      expect(helper()).toBe('!eigenpal auth git-credential');
      process.argv = [runtime, join(root, 'packages/cli/src/cli.ts')];
      await configure();

      // A Homebrew upgrade removes the old Cellar binary and retargets the stable symlink.
      rmSync(runtime);
      rmSync(stable);
      const upgraded = join(prefix, 'Cellar', 'bun', '2.0', 'bin', 'bun');
      installRuntime(upgraded);
      symlinkSync(upgraded, stable);
      const result = spawnSync('git', ['credential', 'fill'], {
        cwd: root,
        encoding: 'utf8',
        input: `url=${remoteUrl}\n\n`,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      });
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('password=fixture');
    } finally {
      process.argv = originalArgv;
      for (const [name, value] of Object.entries({
        EIGENPAL_CLI_HELPER_COMMAND: originalOverride,
        GIT_AUTHOR_NAME: originalName,
        GIT_AUTHOR_EMAIL: originalEmail,
      })) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('recognizes Eigenpal organization remotes only', () => {
    expect(sourceRepositoryFromRemoteUrl('https://git.eigenpal.com/projects/prj_123.git')).toEqual({
      gitRepositoryPath: 'prj_123',
      remoteUrl: 'https://git.eigenpal.com/projects/prj_123.git',
    });
    expect(sourceRepositoryFromRemoteUrl('https://github.com/eigenpal/eigenpal.git')).toBeNull();
  });

  test('refuses the 0.x /orgs/ path and a Git host group named projects', () => {
    const config = { baseUrl: 'https://studio.eigenpal.com', apiKey: 'eig_test_key' };
    for (const url of [
      'https://git.eigenpal.com/orgs/prj_123.git',
      // The API key must never reach another Git host.
      'https://gitlab.com/projects/automations.git',
    ]) {
      expect(sourceRepositoryFromRemoteUrl(url)).toBeNull();
      expect(isEigenpalGitRemote(url)).toBe(false);
      expect(gitBootstrapAuthEnv(config, {}, url).GIT_CONFIG_KEY_0).toBeUndefined();
    }
    expect(isEigenpalGitRemote('https://git.eigenpal.com/projects/prj_123.git/')).toBe(true);
  });

  test('bootstrap env uses Basic auth only for Eigenpal Git remotes', () => {
    const config = { baseUrl: 'https://studio.eigenpal.com', apiKey: 'eig_test_key' };
    const env = gitBootstrapAuthEnv(config, {}, 'https://git.eigenpal.com/projects/prj_123.git');
    expect(env.GIT_CONFIG_KEY_0).toBe(
      'http.https://git.eigenpal.com/projects/prj_123.git.extraHeader'
    );
    expect(env.GIT_CONFIG_VALUE_0).toStartWith('Authorization: Basic ');

    const githubEnv = gitBootstrapAuthEnv(config, {}, 'https://github.com/eigenpal/eigenpal.git');
    expect(githubEnv.GIT_CONFIG_KEY_0).toBeUndefined();
  });

  test('bootstrap env keeps git config the environment already carries', () => {
    const config = { baseUrl: 'https://studio.eigenpal.com', apiKey: 'eig_test_key' };
    const env = gitBootstrapAuthEnv(
      config,
      { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: '*' },
      'https://git.eigenpal.com/projects/prj_123.git'
    );
    expect(env.GIT_CONFIG_COUNT).toBe('2');
    expect(env.GIT_CONFIG_KEY_0).toBe('safe.directory');
    expect(env.GIT_CONFIG_VALUE_0).toBe('*');
    expect(env.GIT_CONFIG_KEY_1).toBe(
      'http.https://git.eigenpal.com/projects/prj_123.git.extraHeader'
    );
  });

  test('resolves author identity and commit env from auth check', async () => {
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === '/v1/auth/check') {
          return Response.json({
            ok: true,
            email: 'author@example.com',
            name: 'Source Author',
            keyId: 'ak_test',
          });
        }
        return Response.json({ error: 'not found' }, { status: 404 });
      },
    });
    try {
      const identity = await resolveGitAuthorIdentity({
        baseUrl: `http://127.0.0.1:${server.port}`,
        apiKey: 'eig_test_key',
      });
      expect(identity).toEqual({ name: 'Source Author', email: 'author@example.com' });
      expect(gitAuthorEnv(identity)).toMatchObject({
        GIT_AUTHOR_NAME: 'Source Author',
        GIT_AUTHOR_EMAIL: 'author@example.com',
        GIT_COMMITTER_NAME: 'Source Author',
        GIT_COMMITTER_EMAIL: 'author@example.com',
      });
    } finally {
      await server.stop(true);
    }
  });

  test('configures helper, path scoping, and local author without writing secrets', async () => {
    const root = makeSourceRepo();
    const remoteUrl = 'https://git.eigenpal.com/projects/prj_repo1.git';
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === '/v1/auth/check') {
          return Response.json({
            ok: true,
            email: 'author@example.com',
            name: 'Source Author',
            keyId: 'ak_test',
          });
        }
        return Response.json({ error: 'not found' }, { status: 404 });
      },
    });
    try {
      git(['remote', 'add', 'origin', remoteUrl], root);
      await configureSourceGitRepo({
        gitRoot: root,
        remoteUrl,
        config: {
          baseUrl: `http://127.0.0.1:${server.port}`,
          apiKey: 'eig_test_key',
        },
      });

      expect(git(['config', '--local', '--get', 'credential.useHttpPath'], root)).toBe('true');
      expect(
        git(['config', '--local', '--get-all', `credential.${remoteUrl}.helper`], root)
      ).toContain('auth git-credential');
      expect(git(['config', '--local', '--get', 'user.name'], root)).toBe('Source Author');
      expect(git(['config', '--local', '--get', 'user.email'], root)).toBe('author@example.com');
      expect(git(['config', '--local', '--list'], root)).not.toContain('eig_test_key');
    } finally {
      await server.stop(true);
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('credentialHelperCommand', () => {
  const node = '/opt/node/bin/node';
  test('uses eigenpal on PATH, else the project install by path, else npx', () => {
    const bin = mkdtempSync(join(tmpdir(), 'eigenpal-helper-bin-'));
    writeFileSync(join(bin, 'eigenpal'), '#!/bin/sh\n');
    const projectCli = '/work/loans/node_modules/@eigenpal/cli/dist/cli.js';
    expect(credentialHelperCommand({ argv: [node, projectCli], path: bin, override: '' })).toBe(
      '!eigenpal auth git-credential'
    );
    expect(
      credentialHelperCommand({
        argv: [node, projectCli],
        path: '/nowhere',
        execPath: node,
        override: '',
      })
    ).toBe(`!'${node}' '${projectCli}' auth git-credential`);
    // npx runs from a temporary cache that can vanish: go through npx again.
    expect(
      credentialHelperCommand({
        argv: [node, '/home/u/.npm/_npx/1a2b/node_modules/@eigenpal/cli/dist/cli.js'],
        path: '/nowhere',
        execPath: node,
        override: '',
      })
    ).toBe('!npx --no-install @eigenpal/cli auth git-credential');
    rmSync(bin, { recursive: true, force: true });
  });
});

describe('assertReachableGitRemote', () => {
  test("refuses a server's internal 127.0.0.1 Git address, naming it", () => {
    expect(() =>
      assertReachableGitRemote(
        'http://127.0.0.1:4010/projects/prj_abc.git',
        'https://workflow-preview.eigenpal.com'
      )
    ).toThrow(/internal Git address 127\.0\.0\.1:4010\/projects\/prj_abc\.git/);
  });

  test('accepts a public address, and loopback when the server is local too', () => {
    assertReachableGitRemote(
      'https://workflow-preview.eigenpal.com/api/git/projects/prj_abc.git',
      'https://workflow-preview.eigenpal.com'
    );
    assertReachableGitRemote('http://localhost:4010/projects/prj_abc.git', 'http://localhost:3000');
  });
});
