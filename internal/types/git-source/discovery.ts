/**
 * Automation discovery from a source repository's file list.
 *
 * Like Next.js routes: any `workflow.ts` anywhere in the project is a
 * workflow and any `agent.ts` is an agent ({@link AUTOMATION_KINDS}). The
 * folder that holds the file names it: `invoices/acme/workflow.ts` is the
 * workflow `acme`, and the path above that folder (`invoices`) is its folder in
 * EigenPal. Every folder counts the same; `workflows/` and `agents/` are folders
 * like any other. Moving a folder keeps the automation (the name is the same);
 * renaming it is a new name.
 *
 * Errors, each naming the paths at fault: an entry at the project root (it has
 * no folder to be named by), a folder with both entry files, two automations
 * with one name anywhere in the project (workflows and agents share one
 * namespace), and names that are not lowercase names (letters, digits, `-`, `_`). Automations may nest (a
 * workflow folder inside another one's folder), as routes nest. Skipped:
 * `node_modules`, dot folders and the top-level `legacy/` (workflows the
 * migration could not port). The CLI calls this with the working tree's files
 * (`.gitignore` applies there) and the platform with the Git tree's, so both
 * always see the same automations and the same errors.
 *
 * Pure: it never reads files. Export checks (the default export's kind) happen
 * when the entry is compiled. `@eigenpal/automations/testing` carries a copy
 * (its `discovery.ts`); a parity test there holds the two together.
 */
import { SOURCE_PACKAGE_SEGMENT_PATTERN } from './grammar';
import {
  parseProjectConfig,
  type EigenPalConfig,
  type ProjectConfigResult,
} from './project-config';

/**
 * Every kind of automation a project can hold, one row each: the entry file
 * that makes a folder one, and `root`, the run target's namespace
 * (`workflows.<name>`). A new kind
 * (a parser, an extractor) is a new row.
 */
export const AUTOMATION_KINDS = {
  workflow: { file: 'workflow.ts', root: 'workflows' },
  agent: { file: 'agent.ts', root: 'agents' },
} as const satisfies Record<string, { file: string; root: string }>;

export type AutomationKind = keyof typeof AUTOMATION_KINDS;

/** The kinds, in table order (`z.enum(AUTOMATION_KIND_NAMES)`). */
export const AUTOMATION_KIND_NAMES = Object.keys(AUTOMATION_KINDS) as [
  AutomationKind,
  ...AutomationKind[],
];

export type DiscoveredAutomation = {
  kind: AutomationKind;
  /** Identity: the name of the folder that holds the entry file ({@link automationName}). */
  name: string;
  /** The automation's own folder, repository-relative. */
  dir: string;
  /** Entry file, repository-relative. */
  entry: string;
  /** Its folder in EigenPal: the path from the project root to `dir`'s parent. Empty at the top. */
  folder: string;
};

export type DiscoveryDiagnostic = {
  code: 'invalid_name' | 'duplicate_name' | 'root_entry' | 'two_entries';
  message: string;
  paths: string[];
};

export type DiscoveryResult = {
  automations: DiscoveredAutomation[];
  diagnostics: DiscoveryDiagnostic[];
};

export const ROOT_CONFIG_FILE = 'eigenpal.config.ts';
/** What new repositories get as their root file. */
export const ROOT_CONFIG_TEMPLATE = `import type { EigenPalConfig } from '@eigenpal/automations';

export default {} satisfies EigenPalConfig;
`;

/** The top folder where the migration keeps workflows it could not port; never discovered. */
export const LEGACY_SOURCE_DIR = 'legacy';

export const AUTOMATION_NAME_PATTERN = SOURCE_PACKAGE_SEGMENT_PATTERN;

/** The run target: `workflows.<name>` or `agents.<name>`. */
export function automationTarget(automation: Pick<DiscoveredAutomation, 'kind' | 'name'>): string {
  return `${AUTOMATION_KINDS[automation.kind].root}.${automation.name}`;
}

/** The kind whose entry file is `file` (`workflow.ts`), if any. */
export function automationKindOfFile(file: string): AutomationKind | undefined {
  return AUTOMATION_KIND_NAMES.find((kind) => AUTOMATION_KINDS[kind].file === file);
}

/** The EigenPal folder of an automation folder `dir`: its parent. */
export function automationFolder(dir: string): string {
  return dir.split('/').filter(Boolean).slice(0, -1).join('/');
}

/** An automation's identity from its folder inside the project (`sales/scoring`): the folder's own name. */
export function automationName(dir: string): string {
  return dir.split('/').filter(Boolean).at(-1) ?? '';
}

/** The automation an entry file (`sales/scoring/workflow.ts`) defines, if any. */
export function automationOfEntry(
  path: string
): { kind: AutomationKind; name: string; dir: string; folder: string } | undefined {
  const match = matchEntry(path);
  return match?.dir
    ? { kind: match.kind, name: match.name, dir: match.dir, folder: match.folder }
    : undefined;
}

const skipped = (dirs: string[]) =>
  dirs[0] === LEGACY_SOURCE_DIR ||
  dirs.some((part) => part === 'node_modules' || part.startsWith('.'));

/** Which automation, if any, a repository-relative path is the entry of. `dir` empty: at the root. */
function matchEntry(
  path: string
): { kind: AutomationKind; name: string; dir: string; folder: string } | undefined {
  const parts = path.split('/');
  const kind = automationKindOfFile(parts.at(-1)!);
  if (!kind) return undefined;
  const dirs = parts.slice(0, -1);
  if (skipped(dirs)) return undefined;
  const dir = dirs.join('/');
  return { kind, name: automationName(dir), dir, folder: automationFolder(dir) };
}

export function discoverAutomations(paths: Iterable<string>): DiscoveryResult {
  const diagnostics: DiscoveryDiagnostic[] = [];
  const byDir = new Map<string, DiscoveredAutomation[]>();
  for (const raw of paths) {
    const path = raw.replace(/^\.\//, '').replace(/\\/g, '/');
    const match = matchEntry(path);
    if (!match) continue;
    if (!match.dir) {
      diagnostics.push({
        code: 'root_entry',
        message: `${path} is not in a folder of its own; the folder that holds a ${match.kind} names it, so move it to <name>/${AUTOMATION_KINDS[match.kind].file}`,
        paths: [path],
      });
      continue;
    }
    if (!match.dir.split('/').every((segment) => AUTOMATION_NAME_PATTERN.test(segment))) {
      diagnostics.push({
        code: 'invalid_name',
        message: `"${match.dir}" is not a valid ${match.kind} folder: use lowercase letters, digits, "-" and "_", starting with a letter or digit`,
        paths: [path],
      });
      continue;
    }
    const automation = { ...match, entry: path };
    byDir.set(match.dir, [...(byDir.get(match.dir) ?? []), automation]);
  }

  const automations: DiscoveredAutomation[] = [];
  for (const [dir, found] of byDir) {
    if (found.length > 1) {
      diagnostics.push({
        code: 'two_entries',
        message: `${dir} holds ${found.map((a) => AUTOMATION_KINDS[a.kind].file).join(' and ')}; a folder is one workflow or one agent`,
        paths: found.map((a) => a.entry).sort(),
      });
      continue;
    }
    automations.push(found[0]!);
  }

  const byName = new Map<string, DiscoveredAutomation[]>();
  for (const automation of automations)
    byName.set(automation.name, [...(byName.get(automation.name) ?? []), automation]);
  const duplicates = new Set<string>();
  for (const [name, found] of byName) {
    if (found.length < 2) continue;
    duplicates.add(name);
    const paths = found.map((automation) => automation.entry).sort();
    diagnostics.push({
      code: 'duplicate_name',
      message: `"${name}" names more than one automation (${paths.join(', ')}); an automation's name is its folder's name and must be unique in the project, for workflows and agents together`,
      paths,
    });
  }

  return {
    // A duplicated name deploys nothing until it is resolved.
    automations: automations
      .filter((automation) => !duplicates.has(automation.name))
      .sort((a, b) => a.entry.localeCompare(b.entry)),
    diagnostics,
  };
}

/**
 * The default export of `eigenpal.config.ts`, checked: `project-config.ts` holds the schema, the
 * static reader and the writer.
 */
export type RootConfig = EigenPalConfig;
export type RootConfigResult = ProjectConfigResult;

/**
 * Check what `eigenpal.config.ts` exports. `strict` (the CLI, where the author is) refuses an unknown
 * setting, so a misspelled one fails instead of being ignored. Without it (the server build) an
 * unknown setting is a warning: an installation that is not upgraded yet must still build a project
 * that uses a newer setting.
 */
export const parseRootConfig = parseProjectConfig;
