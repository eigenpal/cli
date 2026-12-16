// Keep Node crypto and automation discovery out of the browser's branch picker.
import { createHash } from 'node:crypto';
import { discoverAutomations } from './discovery';
import { folderPrefix } from './project-branches';

/**
 * A digest of the files under a project folder at one commit (paths relative
 * to the repository root, their blob ids and file modes), or null when the
 * folder holds no file. Two commits with the same digest hold the same
 * project, so a commit that changes nothing under the folder needs no build,
 * and a promotion's merge is told by it: a commit that only makes a file
 * executable (or a symbolic link) has another digest. A plain file
 * (`100644`, or no mode given) adds no mode, so digests of trees without
 * other modes stay what they were.
 */
export function projectFolderDigest(
  tree: ReadonlyArray<{ path: string; sha: string; mode?: string }>,
  rootDirectory: string
): string | null {
  const prefix = folderPrefix(rootDirectory);
  const entries = tree
    .filter((entry) => entry.path.startsWith(prefix))
    .map((entry) =>
      entry.mode && entry.mode !== '100644'
        ? `${entry.sha} ${entry.mode} ${entry.path}`
        : `${entry.sha} ${entry.path}`
    )
    .sort();
  if (entries.length === 0) return null;
  return createHash('sha256').update(entries.join('\n')).digest('hex');
}

/**
 * {@link projectFolderDigest} without the automations' dataset folders (`<automation>/dataset/`): what
 * a build reads. Two commits with the same code digest build the same thing, so a commit that only
 * changes datasets reuses the live build and only syncs the dataset (DATASETS_LFS_SPEC 13.13).
 */
export function projectCodeDigest(
  tree: ReadonlyArray<{ path: string; sha: string; mode?: string }>,
  rootDirectory: string
): string | null {
  const prefix = folderPrefix(rootDirectory);
  const inFolder = tree.filter((entry) => entry.path.startsWith(prefix));
  const datasetFolders = discoverAutomations(
    inFolder.map((entry) => entry.path.slice(prefix.length))
  ).automations.map((a) => `${prefix}${a.dir}/dataset/`);
  return projectFolderDigest(
    inFolder.filter((entry) => !datasetFolders.some((folder) => entry.path.startsWith(folder))),
    rootDirectory
  );
}
