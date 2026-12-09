/**
 * Which files of a skill folder belong to the skill. An agent's import of `<folder>/SKILL.md` brings the
 * folder; the build, the CLI's and the git server's agent capture and Studio's file list all keep the same
 * files through {@link skillFolderOwnFiles}, so what Studio shows is what the build stores.
 */
import { isResourceAssetPath } from './definition-imports';
import { automationKindOfFile } from './discovery';

/** The most files a skill folder may bring (`AGENT_SOURCE_MAX_FILES`): a larger one fails the build. */
export const SKILL_FOLDER_MAX_FILES = 128;

/**
 * The files of a skill folder that are the skill's, sorted. `paths` are relative to the skill folder
 * (`SKILL.md`, `scripts/check.ts`). Left out: hidden, dependency, secret and Office lock files
 * (`isResourceAssetPath`), anything under a `dataset/` folder, and every sub-folder holding an automation
 * of its own (a `workflow.ts` or `agent.ts`): another automation's code and data are never the skill's.
 */
export function skillFolderOwnFiles(paths: Iterable<string>): string[] {
  const kept = [...paths].filter(isResourceAssetPath);
  const automations = kept.flatMap((path) => {
    const slash = path.lastIndexOf('/');
    return slash > 0 && automationKindOfFile(path.slice(slash + 1))
      ? [`${path.slice(0, slash)}/`]
      : [];
  });
  return kept
    .filter(
      (path) =>
        !path.split('/').slice(0, -1).includes('dataset') &&
        !automations.some((folder) => path.startsWith(folder))
    )
    .sort();
}
