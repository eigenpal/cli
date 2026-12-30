// Keep Node crypto and automation discovery out of the browser's branch picker.
import { createHash } from 'node:crypto';
import { DOCUMENT_ENTRIES } from './automation-kinds';
import { discoverAutomations, isDefinitionSource } from './discovery';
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

/** How many files `projectCodeDigest` reads at a time. */
const READ_AT_ONCE = 8;

/**
 * {@link projectFolderDigest} without the automations' dataset folders (`<automation>/dataset/`): what
 * a build reads. Two commits with the same code digest build the same thing, so a commit that only
 * changes datasets reuses the live build and only syncs the dataset (DATASETS_LFS_SPEC 13.13).
 *
 * `read` gives the text of a file of the tree. A `parser.ts` or `extractor.ts` may be a helper, and then the
 * `dataset/` folder next to it is code: only its text tells, as in a build. Without `read` those folders count
 * as code. So does one the dataset sync does not find by its paths (a helper of such a name shares the folder or
 * the name): without a build nothing would load its examples. Digests are only compared, never stored: compare
 * two that were made the same way.
 */
export async function projectCodeDigest<T extends { path: string; sha: string; mode?: string }>(
  tree: ReadonlyArray<T>,
  rootDirectory: string,
  read?: (file: T) => Promise<string>
): Promise<string | null> {
  const prefix = folderPrefix(rootDirectory);
  const inFolder = tree.filter((entry) => entry.path.startsWith(prefix));
  const datasetFolders: string[] = [];
  const undecided: Array<{ file: T; folder: string; create: string }> = [];
  // The lookup of the dataset sync (`syncProjectDatasetsAt`).
  for (const { dir, entry, documentKind } of discoverAutomations(
    inFolder.map((file) => file.path.slice(prefix.length)),
    { candidates: true }
  ).automations) {
    const folder = `${prefix}${dir}/dataset/`;
    if (!documentKind) datasetFolders.push(folder);
    else if (read && inFolder.some((file) => file.path.startsWith(folder)))
      undecided.push({
        file: inFolder.find((file) => file.path === prefix + entry)!,
        folder,
        create: DOCUMENT_ENTRIES[documentKind].create,
      });
  }
  for (let i = 0; i < undecided.length; i += READ_AT_ONCE)
    await Promise.all(
      undecided.slice(i, i + READ_AT_ONCE).map(async ({ file, folder, create }) => {
        if (isDefinitionSource(await read!(file), create)) datasetFolders.push(folder);
      })
    );
  return projectFolderDigest(
    inFolder.filter((entry) => !datasetFolders.some((folder) => entry.path.startsWith(folder))),
    rootDirectory
  );
}
