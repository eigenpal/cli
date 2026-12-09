import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { git, gitIgnored, gitMust, withGitConfig } from './git';

const dirs: string[] = [];
function repo(): string {
  const root = mkdtempSync(join(tmpdir(), 'eigenpal-git-'));
  dirs.push(root);
  gitMust(root, ['init', '-q']);
  return root;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('git', () => {
  test('reads output larger than the 1 MiB spawn default', () => {
    const root = repo();
    writeFileSync(join(root, 'big.txt'), 'x'.repeat(3 * 1024 * 1024));
    const blob = gitMust(root, ['hash-object', '-w', 'big.txt']);
    const shown = git(root, ['cat-file', '-p', blob]);
    expect(shown.ok).toBe(true);
    expect(shown.stdout.length).toBe(3 * 1024 * 1024);
  });

  test('runs in the C locale whatever the user language, so messages can be matched', () => {
    const root = repo();
    const env = { ...process.env, LC_ALL: 'de_DE.UTF-8', LANGUAGE: 'de' };
    const shown = gitMust(root, ['-c', 'alias.locale=!echo "$LC_ALL/$LANGUAGE"', 'locale'], {
      env,
    });
    expect(shown).toBe('C/C');
  });

  test('disables hooks when the environment carries credentials', () => {
    const root = repo();
    gitMust(root, ['config', 'core.hooksPath', '.hooks']);
    expect(gitMust(root, ['config', 'core.hooksPath'])).toBe('.hooks');
    const env = withGitConfig(process.env, 'http.https://x.invalid/.extraHeader', 'X: y');
    expect(gitMust(root, ['config', 'core.hooksPath'], { env })).toBe('/dev/null');
  });

  test('gitIgnored names the saved paths .gitignore leaves out', () => {
    const root = repo();
    writeFileSync(join(root, '.gitignore'), 'build/\n*.log\n');
    expect(gitIgnored(root, ['build/out.js', 'workflow.ts', 'debug.log'])).toEqual(
      new Set(['build/out.js', 'debug.log'])
    );
    expect(gitIgnored(root, ['workflow.ts'])).toEqual(new Set());
  });

  test('withGitConfig appends after existing entries', () => {
    const env = withGitConfig(
      { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'a.b', GIT_CONFIG_KEY_1: 'c.d' },
      'e.f',
      'g'
    );
    expect(env).toMatchObject({
      GIT_CONFIG_COUNT: '3',
      GIT_CONFIG_KEY_0: 'a.b',
      GIT_CONFIG_KEY_1: 'c.d',
      GIT_CONFIG_KEY_2: 'e.f',
      GIT_CONFIG_VALUE_2: 'g',
    });
  });
});
