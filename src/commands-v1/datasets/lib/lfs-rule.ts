/**
 * Dataset example files of a new dataset follow the project's own LFS choice. The 1.0 migration
 * tracked each migrated dataset with its own `<automation>/dataset/.gitattributes` and wrote no
 * project-wide rule, so the first dataset a person adds would otherwise go to plain Git.
 */
import { DATASET_GITATTRIBUTES } from '@eigenpal/types';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { git } from '../../../lib/git';

/** Whether Git stores `path` (repository-relative to `root`) with the LFS filter. */
function storedInLfs(root: string, path: string): boolean {
  const out = git(root, ['check-attr', 'filter', '--', path]);
  return out.ok && /: filter: lfs\s*$/.test(out.stdout);
}

/** Whether another dataset of the project keeps its example files in LFS through its own rule. */
function datasetsUseLfs(root: string): boolean {
  const listed = git(root, ['ls-files', '-z', '--', ':(glob)**/dataset/.gitattributes']);
  if (!listed.ok) return false;
  return listed.stdout
    .split('\0')
    .filter(Boolean)
    .some((path) => storedInLfs(root, path.replace(/\.gitattributes$/, 'x/input/x')));
}

/**
 * Track the example files of `datasetAbs` with LFS when the project's other datasets are and the
 * new files would not be. Returns the rule file it wrote (repository-relative), or null.
 */
export async function matchDatasetLfs(args: {
  root: string;
  datasetAbs: string;
  datasetRel: string;
  /** Repository-relative paths of the example files just written. */
  files: string[];
}): Promise<string | null> {
  const rule = join(args.datasetAbs, '.gitattributes');
  if (args.files.length === 0 || existsSync(rule)) return null;
  if (args.files.every((path) => storedInLfs(args.root, path))) return null;
  if (!datasetsUseLfs(args.root)) return null;
  await writeFile(rule, DATASET_GITATTRIBUTES);
  return `${args.datasetRel}/.gitattributes`;
}
