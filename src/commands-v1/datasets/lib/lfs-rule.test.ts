import { DATASET_GITATTRIBUTES } from '@eigenpal/types';
import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { matchDatasetLfs } from './lfs-rule';

function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'lfs-rule-'));
  spawnSync('git', ['init', '-q'], { cwd: root });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  spawnSync('git', ['add', '.'], { cwd: root });
  return root;
}

const add = (root: string) => {
  const datasetAbs = join(root, 'new-flow', 'dataset');
  mkdirSync(join(datasetAbs, 'ex-1', 'input'), { recursive: true });
  writeFileSync(join(datasetAbs, 'ex-1', 'input', 'a.pdf'), '%PDF');
  return matchDatasetLfs({
    root,
    datasetAbs,
    datasetRel: 'new-flow/dataset',
    files: ['new-flow/dataset/ex-1/input/a.pdf'],
  });
};

describe('matchDatasetLfs', () => {
  it('tracks a new dataset with LFS like the migrated ones', async () => {
    const root = repo({ 'old-flow/dataset/.gitattributes': DATASET_GITATTRIBUTES });
    try {
      expect(await add(root)).toBe('new-flow/dataset/.gitattributes');
      expect(readFileSync(join(root, 'new-flow/dataset/.gitattributes'), 'utf8')).toBe(
        DATASET_GITATTRIBUTES
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('leaves a project without LFS datasets, or with a root rule, as it is', async () => {
    const plain = repo({ 'README.md': 'x' });
    const rooted = repo({
      '.gitattributes': '**/dataset/*/input/** filter=lfs diff=lfs merge=lfs -text\n',
      'old-flow/dataset/.gitattributes': DATASET_GITATTRIBUTES,
    });
    try {
      expect(await add(plain)).toBeNull();
      expect(await add(rooted)).toBeNull();
    } finally {
      rmSync(plain, { recursive: true, force: true });
      rmSync(rooted, { recursive: true, force: true });
    }
  });
});
