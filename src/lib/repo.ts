/**
 * The source repository the CLI is working in, found like Next.js finds its
 * project: walk up from the current directory to `eigenpal.config.ts`.
 * Automations are discovered from the file list with the same rules the
 * platform applies to the Git tree (`discoverAutomations` in @eigenpal/types).
 */
import { listProjectFilesAsync, projectReader } from '@eigenpal/project-compiler';
import {
  discoverAutomations,
  parseRootConfig,
  ROOT_CONFIG_FILE,
  ROOT_CONFIG_TEMPLATE,
  type DiscoveryResult,
  type RootConfig,
} from '@eigenpal/types';
import { join } from 'node:path';
import { evaluateDefaultExport, WorkflowSourceError } from './workflow-source';

export { ROOT_CONFIG_TEMPLATE };

export { findRepoRoot, type RepoRoot } from './project';

/**
 * Files relative to `root`: the listing `eigenpal check`, `types`, `build` and the server build use too
 * (`listProjectFilesAsync` of @eigenpal/project-compiler), so the CLI and the compiler agree on which
 * folders belong to the project. In a Git work tree (also as a subfolder of a larger repository) what Git
 * lists, tracked plus untracked, not ignored; elsewhere a walk that skips installed packages and dot
 * folders and honours `.gitignore` files.
 */
export const listRepoFiles: (root: string) => Promise<string[]> = listProjectFilesAsync;

/** A `parser.ts`, `extractor.ts` or `queue.ts` may be a helper of that name, so its text is read. */
export async function discoverRepo(root: string): Promise<DiscoveryResult> {
  return discoverAutomations(await listRepoFiles(root), { read: projectReader(root) });
}

/** Compile and validate `eigenpal.config.ts`. */
export async function loadRootConfig(root: string): Promise<RootConfig> {
  const entry = join(root, ROOT_CONFIG_FILE);
  const parsed = parseRootConfig(await evaluateDefaultExport(entry), { strict: true });
  if (!parsed.ok) throw new WorkflowSourceError(parsed.message);
  return parsed.config;
}
