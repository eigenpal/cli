import { discoverProject } from '@eigenpal/project-compiler';
import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  discoverRepo,
  findRepoRoot,
  listRepoFiles,
  loadRootConfig,
  ROOT_CONFIG_TEMPLATE,
} from './repo';

const dirs: string[] = [];
function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'eigenpal-repo-'));
  dirs.push(root);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('source repository', () => {
  test('finds the root from a subfolder', () => {
    const root = repo({ 'eigenpal.config.ts': ROOT_CONFIG_TEMPLATE, 'workflows/a/steps/x.ts': '' });
    expect(findRepoRoot(join(root, 'workflows/a/steps'))).toEqual({ root });
  });

  test('eigenpal.yaml does not mark a project', () => {
    const root = repo({ 'eigenpal.yaml': 'schemaVersion: 1\n', 'agents/x/agent.ts': '' });
    expect(findRepoRoot(join(root, 'agents/x'))).toBeUndefined();
  });

  test('discovers automations without a Git work tree, skipping installed packages', async () => {
    const root = repo({
      'eigenpal.config.ts': ROOT_CONFIG_TEMPLATE,
      'workflows/kyc-check/workflow.ts': '',
      'agents/credit-reviewer/agent.ts': '',
      'node_modules/pkg/workflows/x/workflow.ts': '',
    });
    const { automations } = await discoverRepo(root);
    expect(automations.map((a) => `${a.kind}:${a.name}`)).toEqual([
      'agent:credit-reviewer',
      'workflow:kyc-check',
    ]);
  });

  test('honors .gitignore for a project in a subfolder of a Git repository', async () => {
    const top = repo({
      '.gitignore': 'app/workflows/scratch/\n',
      'app/eigenpal.config.ts': ROOT_CONFIG_TEMPLATE,
      'app/workflows/kyc-check/workflow.ts': '',
      'app/workflows/scratch/workflow.ts': '',
    });
    spawnSync('git', ['init', '-q'], { cwd: top });
    const files = await listRepoFiles(join(top, 'app'));
    expect(files).toContain('workflows/kyc-check/workflow.ts');
    expect(files).not.toContain('workflows/scratch/workflow.ts');
  });

  test('agrees with the compiler on a gitignored out/scoring copy, in Git and outside it', async () => {
    for (const inGit of [false, true]) {
      const root = repo({
        'eigenpal.config.ts': ROOT_CONFIG_TEMPLATE,
        '.gitignore': 'out/\n',
        'sales/scoring/workflow.ts': '',
        'out/scoring/workflow.ts': '',
      });
      if (inGit) expect(spawnSync('git', ['init', '-q'], { cwd: root }).status).toBe(0);
      const cli = await discoverRepo(root);
      const compiler = discoverProject(root);
      expect(cli).toEqual(compiler);
      expect(cli.diagnostics).toEqual([]);
      expect(cli.automations.map((a) => a.entry)).toEqual(['sales/scoring/workflow.ts']);
    }
  });

  test('loads a minimal config and rejects unknown settings', async () => {
    const ok = repo({ 'eigenpal.config.ts': ROOT_CONFIG_TEMPLATE });
    expect(await loadRootConfig(ok)).toEqual({});

    const typo = repo({
      'eigenpal.config.ts': `export default { defaultModle: 'x' };\n`,
    });
    await expect(loadRootConfig(typo)).rejects.toThrow(/unknown setting defaultModle/);

    const wrong = repo({ 'eigenpal.config.ts': 'export default { workflows: [] };\n' });
    await expect(loadRootConfig(wrong)).rejects.toThrow(/EigenPal/);
  });
});
