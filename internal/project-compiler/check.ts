/**
 * `eigenpal check` for SDK 1.0.0 workflows: the text rules of check/rules.ts on every `workflow.ts` of a
 * project, wherever it is (discover.ts). The type check (typecheck.ts) runs after it in the CLI.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, errors, type Finding } from './check/rules';
import { discoverProject } from './discover';

export { check as checkWorkflowSource, errors as errorFindings } from './check/rules';
export type { Finding } from './check/rules';

export interface CheckedFile {
  /** The entry, relative to the project (`invoices/acme/workflow.ts`). */
  file: string;
  /** The workflow's slug (its folder's name). */
  id: string;
  findings: Finding[];
}
export interface ProjectCheck {
  files: CheckedFile[];
  /** How many findings are errors (the run of such a workflow is refused). */
  errors: number;
  /** What discovery refused: an entry at the root, two entries in one folder, one slug twice. */
  discovery: { message: string; paths: string[] }[];
}

/** Check every workflow of a project. Nothing is executed. */
export function checkProject(root: string): ProjectCheck {
  const found = discoverProject(root);
  const files = found.automations
    .filter((a) => a.kind === 'workflow')
    .map((a) => {
      const path = join(root, a.entry);
      return { file: a.entry, id: a.name, findings: check(readFileSync(path, 'utf8'), path) };
    });
  return {
    files,
    errors: found.diagnostics.length + files.reduce((n, f) => n + errors(f.findings).length, 0),
    discovery: found.diagnostics.map(({ message, paths }) => ({ message, paths })),
  };
}

/** The findings as `eigenpal check` prints them: one line each. */
export function formatFindings(result: ProjectCheck): string[] {
  const out: string[] = result.discovery.map((d) => `${d.paths[0]}: error discovery: ${d.message}`);
  for (const f of result.files) {
    const bad = errors(f.findings).length;
    const locked = f.findings.filter((x) => x.severity === 'locked').length;
    out.push(
      `${f.file}: ${bad ? `${bad} error${bad === 1 ? '' : 's'}` : 'ok'}${locked ? `, ${locked} part${locked === 1 ? '' : 's'} read-only in Studio` : ''}`
    );
    for (const x of f.findings)
      out.push(
        `  ${f.file}:${x.line} ${x.severity === 'locked' ? 'note' : x.severity} ${x.rule}: ${x.message}`
      );
  }
  return out;
}
