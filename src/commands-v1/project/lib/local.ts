/**
 * The project in this folder, for the lane P commands: finding it, counting an
 * automation's dataset examples, and the hook lane D fills
 * with the dataset folder checks of CLI_SPEC 11.2.
 */
import type { DiscoveredAutomation } from '@eigenpal/types';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { CliError } from '../../../kernel';
import { loadRepo, type RepoContext } from '../../../lib/local-automations';

/** The project folder (the nearest `eigenpal.config.ts` up from here), or `not_a_project`. */
export async function requireRepo(start?: string): Promise<RepoContext> {
  const repo = await loadRepo(start);
  if (!repo)
    throw new CliError(
      'not_a_project',
      'This folder is not an EigenPal project: there is no eigenpal.config.ts here or above.',
      {
        hint: 'Run it inside a project folder, or get one with `eigenpal clone <project>` or `eigenpal init <name>`.',
        next: ['eigenpal projects list'],
      }
    );
  return repo;
}

/** The folder holding an automation's dataset examples. */
export function datasetDir(root: string, automation: DiscoveredAutomation): string {
  return join(root, automation.dir, 'dataset');
}

/** The examples of an automation: the folders under `<automation>/dataset/`. */
export function datasetExamples(root: string, automation: DiscoveredAutomation): string[] {
  const dir = datasetDir(root, automation);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort();
}

/** The automation whose folder holds `file` (repository-relative), if any. */
export function automationOfFile(
  repo: RepoContext,
  file: string | undefined
): DiscoveredAutomation | undefined {
  if (!file) return undefined;
  const path = file.split('\\').join('/');
  // Queues are checked project-wide, even in a folder beneath an automation.
  if (repo.queues.some((queue) => queue.entry === path)) return undefined;
  return [...repo.automations]
    .sort((a, b) => b.dir.length - a.dir.length)
    .find((a) => path === a.dir || path.startsWith(`${a.dir}/`));
}

// ---------------------------------------------------------------------------
// Dataset checks: the hook for lane D (CLI_SPEC 11.2).
// ---------------------------------------------------------------------------

/** One finding of a dataset check, in the shape of `eigenpal check` diagnostics. */
export interface DatasetDiagnostic {
  severity: 'error' | 'warning';
  /** snake_case, e.g. `dataset_input_invalid`. */
  code: string;
  /** Repository-relative. */
  file: string | null;
  line?: number | null;
  column?: number | null;
  message: string;
  hint?: string | null;
  /** `eigenpal check --fix` can repair it. */
  fixable?: boolean;
}

export interface DatasetCheck {
  /** Stable name, for the report. */
  name: string;
  /**
   * Findings for one automation's dataset folder. `inputSchema` and
   * `outputSchema` are the automation's (undefined when it did not build).
   */
  check(input: {
    root: string;
    automation: DiscoveredAutomation;
    examples: string[];
    inputSchema: unknown;
    outputSchema: unknown;
    /** The compiled evaluator plan, when the automation has one (judged-only fields). */
    evaluation?: unknown;
  }): Promise<DatasetDiagnostic[]> | DatasetDiagnostic[];
}

const datasetChecks: DatasetCheck[] = [];

/** Lane D: register a dataset folder check; `eigenpal check` runs every registered one. */
export function registerDatasetCheck(check: DatasetCheck): void {
  if (!datasetChecks.some((existing) => existing.name === check.name)) datasetChecks.push(check);
}

export function registeredDatasetChecks(): readonly DatasetCheck[] {
  return datasetChecks;
}
