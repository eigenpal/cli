import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveContext } from '../kernel/context';
import { keyProjectMismatch } from './config';
import { projectIdFromOrigin } from './project';

const dirs: string[] = [];
const cwd = process.cwd();
afterEach(() => {
  process.chdir(cwd);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function clone(origin: string): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'eigenpal-origin-')));
  dirs.push(root);
  writeFileSync(join(root, 'eigenpal.config.ts'), 'export default {};');
  mkdirSync(join(root, 'workflows'));
  spawnSync('git', ['init', '-q'], { cwd: root });
  spawnSync('git', ['remote', 'add', 'origin', origin], { cwd: root });
  return root;
}

/** The project of this folder, without a sign-in. */
async function localProject(project?: string) {
  const resolved = await resolveContext(
    { global: { yes: false, quiet: false, ...(project ? { project } : {}) } },
    { signIn: false }
  );
  return resolved.project;
}

describe('a fresh clone of a project repository', () => {
  test('targets the project its origin names', async () => {
    // `.eigenpal/project.json` is gitignored, so a clone only has its origin.
    process.chdir(join(clone('https://git.example.test/projects/prj_retail42.git'), 'workflows'));
    expect(await localProject()).toMatchObject({ ref: 'prj_retail42', source: 'origin' });
    // A --project flag wins over the folder.
    expect(await localProject('loans')).toMatchObject({ ref: 'loans', source: 'flag' });
  });

  test('a project key for another project blames the folder, not a --project nobody passed', () => {
    const key = { id: 'prj_cards', slug: 'cards' };
    const fromFolder = keyProjectMismatch(key, 'prj_retail42', 'prj_retail42');
    expect(fromFolder.headline).toBe(
      'This folder is linked to project prj_retail42, but your API key belongs to project cards.'
    );
    expect(fromFolder.hint).toContain('eigenpal auth use <profile>');
    expect(fromFolder.hint).not.toContain('--project');
    expect(keyProjectMismatch(key, 'loans').hint).toBe(
      'Leave out --project, or log in with a key for loans.'
    );
  });

  test('any other origin names no project', async () => {
    process.chdir(clone('https://git.example.test/projects/tenant_1.git'));
    expect(await localProject()).toBeNull();
  });

  test('reads only project repository paths', () => {
    expect(projectIdFromOrigin('https://git.example.test/api/git/projects/prj_a1.git')).toBe(
      'prj_a1'
    );
    expect(projectIdFromOrigin('https://github.com/acme/prj_a1.git')).toBeUndefined();
    expect(projectIdFromOrigin('git@github.com:acme/projects.git')).toBeUndefined();
    expect(projectIdFromOrigin('https://git.example.test/orgs/prj_a1.git')).toBeUndefined();
    expect(projectIdFromOrigin(null)).toBeUndefined();
  });
});

describe('a broken .eigenpal/project.json', () => {
  test('says which file is wrong and how to fix it', async () => {
    const root = clone('https://github.com/acme/loans.git');
    mkdirSync(join(root, '.eigenpal'));
    writeFileSync(join(root, '.eigenpal/project.json'), '{"version": 1,');
    process.chdir(root);
    const broken = await localProject().catch((err: unknown) => err as Error & { hint?: string });
    expect(String((broken as Error).message)).toMatch(/project\.json is not valid/);
    expect((broken as { hint?: string }).hint).toContain('eigenpal link --force');
    writeFileSync(
      join(root, '.eigenpal/project.json'),
      JSON.stringify({ version: 1, project: { id: 'prj_1' } })
    );
    await expect(localProject()).rejects.toThrow(/project\.json is not valid/);
  });
});
