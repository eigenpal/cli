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
 * Document definitions: a `parser.ts` or `extractor.ts` whose default export is made with `createParser` /
 * `createExtractor` is a parser or an extractor, and a `queue.ts` made with `createQueue` a verification
 * queue ({@link DOCUMENT_ENTRIES}). They run as workflows inside, so their `kind` is `workflow` and
 * `documentKind` says what they are. Those file names were ordinary helper names before EigenPal 1.1.x, so
 * the file's text decides ({@link isDefinitionSource}): callers that have the files pass `read`. Without it
 * only workflows and agents are found, as before. A caller with paths alone that can live with a helper among
 * the results asks for `candidates`: every such file that shares no folder or name with a workflow, an agent
 * or another candidate, and no diagnostic about the rest.
 *
 * Pure: it reads files only through `read`. Export checks (the default export's kind) happen
 * when the entry is compiled. `@eigenpal/automations/testing` carries a copy
 * (its `discovery.ts`); a parity test there holds the two together.
 */
import { parse, tokTypes } from '@babel/parser';
import { DOCUMENT_KINDS, type DocumentKind } from '../modules';
import { SOURCE_PACKAGE_SEGMENT_PATTERN } from './grammar';
import {
  parseProjectConfig,
  type EigenPalConfig,
  type ProjectConfigResult,
} from './project-config';

/**
 * Every kind of automation a project can hold, one row each: the entry file that makes a folder one. A new
 * kind (a parser, an extractor) is a new row.
 */
export const AUTOMATION_KINDS = {
  workflow: { file: 'workflow.ts' },
  agent: { file: 'agent.ts' },
} as const satisfies Record<string, { file: string }>;

/** The public kinds of document definitions, and the entry file of each. Inside they are workflows. */
export const DOCUMENT_ENTRIES = {
  parser: { file: 'parser.ts', create: 'createParser' },
  extractor: { file: 'extractor.ts', create: 'createExtractor' },
} as const satisfies Record<DocumentKind, { file: string; create: string }>;
/** The entry file of a verification queue. */
export const QUEUE_ENTRY = { file: 'queue.ts', create: 'createQueue' } as const;

export type AutomationKind = keyof typeof AUTOMATION_KINDS;

/** The kinds, in table order (`z.enum(AUTOMATION_KIND_NAMES)`). */
export const AUTOMATION_KIND_NAMES = Object.keys(AUTOMATION_KINDS) as [
  AutomationKind,
  ...AutomationKind[],
];

export type DiscoveredAutomation = {
  kind: AutomationKind;
  /** A parser or an extractor (`parser.ts`, `extractor.ts`); its `kind` is `workflow`. Absent otherwise. */
  documentKind?: DocumentKind;
  /** Identity: the name of the folder that holds the entry file ({@link automationName}). */
  name: string;
  /** The automation's own folder, repository-relative. */
  dir: string;
  /** Entry file, repository-relative. */
  entry: string;
  /** Its folder in EigenPal: the path from the project root to `dir`'s parent. Empty at the top. */
  folder: string;
};

/** A verification queue (`queue.ts`): a definition of the project that never runs. */
export type DiscoveredQueue = { name: string; dir: string; entry: string; folder: string };

export type DiscoveryDiagnostic = {
  code: 'invalid_name' | 'duplicate_name' | 'root_entry' | 'two_entries';
  message: string;
  paths: string[];
};

export type DiscoveryResult = {
  automations: DiscoveredAutomation[];
  /** The verification queues. They share the automations' namespace: a folder's name is one thing. */
  queues: DiscoveredQueue[];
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

type Entry = { kind: AutomationKind; name: string; dir: string; folder: string };

/** Which automation, if any, a repository-relative path is the entry of. `dir` empty: at the root. */
function matchEntry(path: string): Entry | undefined {
  const kind = automationKindOfFile(path.slice(path.lastIndexOf('/') + 1));
  const place = kind && placeOf(path);
  return place ? { kind, ...place } : undefined;
}

/** The folder a path is in, as the name and folder of a definition. Undefined for a skipped folder. */
function placeOf(path: string): { name: string; dir: string; folder: string } | undefined {
  const dirs = path.split('/').slice(0, -1);
  if (skipped(dirs)) return undefined;
  const dir = dirs.join('/');
  return { name: automationName(dir), dir, folder: automationFolder(dir) };
}

type DocumentEntry = { what: DocumentKind | 'queue'; create: string; file: string };
function documentEntryOf(path: string): DocumentEntry | undefined {
  const file = path.slice(path.lastIndexOf('/') + 1);
  if (file === QUEUE_ENTRY.file) return { what: 'queue', ...QUEUE_ENTRY };
  const what = DOCUMENT_KINDS.find((kind) => DOCUMENT_ENTRIES[kind].file === file);
  return what ? { what, ...DOCUMENT_ENTRIES[what] } : undefined;
}

/**
 * What the entry file at `path` defines when it is one: {@link automationOfEntry} with parsers and
 * extractors. The path alone cannot tell a definition from a helper file of the same name, so use it only
 * for paths known to be entries (a build's manifest).
 */
export function definitionOfEntry(
  path: string
): (Entry & { documentKind?: DocumentKind }) | undefined {
  const automation = automationOfEntry(path);
  if (automation) return automation;
  const document = documentEntryOf(path);
  const place = document && document.what !== 'queue' ? placeOf(path) : undefined;
  return place?.dir
    ? { kind: 'workflow', documentKind: document!.what as DocumentKind, ...place }
    : undefined;
}

/** The queue a `queue.ts` path defines when it is one (see {@link definitionOfEntry}). */
export function queueOfEntry(path: string): Omit<DiscoveredQueue, 'entry'> | undefined {
  const place = documentEntryOf(path)?.what === 'queue' ? placeOf(path) : undefined;
  return place?.dir ? place : undefined;
}

/** Only a value default export can be a definition. Inspect identifier tokens too, so
 * imported aliases and local bindings work without mistaking literal examples for SDK calls.
 * Keep this in sync between the compiler and the published testing helpers. */
export function isDefinitionSource(text: string, create: string): boolean {
  let file;
  try {
    file = parse(text, {
      sourceType: 'module',
      plugins: ['typescript', 'decorators-legacy'],
      tokens: true,
      errorRecovery: true,
    });
  } catch {
    // A broken entry must reach the compiler for a diagnostic instead of silently disappearing.
    return /\bexport\b/.test(text) && /\bcreate(?:Parser|Extractor|Queue)\b/.test(text);
  }

  const exported = file.program.body.find(
    (node) =>
      (node.type === 'ExportDefaultDeclaration' &&
        !['TSInterfaceDeclaration', 'TSDeclareFunction'].includes(node.declaration.type)) ||
      (node.type === 'ExportNamedDeclaration' &&
        node.exportKind !== 'type' &&
        node.specifiers.some(
          (specifier) =>
            specifier.type === 'ExportSpecifier' &&
            specifier.exportKind !== 'type' &&
            (specifier.exported.type === 'Identifier'
              ? specifier.exported.name
              : specifier.exported.value) === 'default'
        ))
  );
  if (!exported) return false;
  // Include a direct call to the wrong factory so the compiler can explain the mismatch.
  if (
    exported.type === 'ExportDefaultDeclaration' &&
    exported.declaration.type === 'CallExpression'
  ) {
    const { callee } = exported.declaration;
    if (callee.type === 'Identifier' && /^create(?:Parser|Extractor|Queue)$/.test(callee.name))
      return true;
  }
  return (
    file.tokens?.some((token) => token.type === tokTypes.name && token.value === create) ?? false
  );
}

type Candidate = {
  what: AutomationKind | DocumentKind | 'queue';
  file: string;
  entry: string;
  name: string;
  dir: string;
  folder: string;
};
const isAutomationKind = (what: Candidate['what']): what is AutomationKind =>
  what in AUTOMATION_KINDS;

export interface DiscoverOptions {
  /** The text of a project file, to tell a `parser.ts`, `extractor.ts` or `queue.ts` from a helper. */
  read?: (path: string) => string | undefined;
  /**
   * Without `read`: also give the files that may be definitions by their names. For looking up what belongs to a
   * definition known to exist (its dataset folder), never for deciding what a project defines.
   */
  candidates?: boolean;
}

export function discoverAutomations(
  paths: Iterable<string>,
  options: DiscoverOptions = {}
): DiscoveryResult {
  const { read, candidates: guess } = options;
  const diagnostics: DiscoveryDiagnostic[] = [];
  const candidates: Candidate[] = [];
  for (const raw of paths) {
    const path = raw.replace(/^\.\//, '').replace(/\\/g, '/');
    const automation = matchEntry(path);
    const document = automation || !(read || guess) ? undefined : documentEntryOf(path);
    const place = automation ?? (document && placeOf(path));
    if (!place) continue;
    if (document && read && !isDefinitionSource(read(path) ?? '', document.create)) continue;
    const what = automation?.kind ?? document!.what;
    const file = automation ? AUTOMATION_KINDS[automation.kind].file : document!.file;
    const { name, dir, folder } = place;
    // Without the text, a document entry may be a helper: it is left out where it could not be one.
    const problem = (diagnostic: DiscoveryDiagnostic) => {
      if (automation || read) diagnostics.push(diagnostic);
    };
    if (!dir) {
      problem({
        code: 'root_entry',
        message: `${path} is not in a folder of its own; the folder that holds a ${what} names it, so move it to <name>/${file}`,
        paths: [path],
      });
      continue;
    }
    if (!dir.split('/').every((segment) => AUTOMATION_NAME_PATTERN.test(segment))) {
      problem({
        code: 'invalid_name',
        message: `"${dir}" is not a valid ${what} folder: use lowercase letters, digits, "-" and "_", starting with a letter or digit`,
        paths: [path],
      });
      continue;
    }
    candidates.push({ what, file, entry: path, name, dir, folder });
  }

  const certain = (c: Candidate) => !!read || isAutomationKind(c.what);
  const grouped = (list: Candidate[], key: 'dir' | 'name') => {
    const by = new Map<string, Candidate[]>();
    for (const c of list) by.set(c[key], [...(by.get(c[key]) ?? []), c]);
    return by;
  };
  /** Per folder or name: what may be a helper gives way to what is certain, and to its equals. */
  const settle = (found: Candidate[]): Candidate[] => {
    const sure = found.filter(certain);
    return sure.length ? sure : found.length === 1 ? found : [];
  };

  const alone: Candidate[] = [];
  for (const [dir, all] of grouped(candidates, 'dir')) {
    const found = settle(all);
    if (found.length > 1) {
      const legacy = found.every((c) => isAutomationKind(c.what));
      diagnostics.push({
        code: 'two_entries',
        message: `${dir} holds ${found.map((c) => c.file).join(' and ')}; a folder is ${
          legacy
            ? 'one workflow or one agent'
            : 'one definition, so move each into a folder of its own'
        }`,
        paths: found.map((c) => c.entry).sort(),
      });
      continue;
    }
    alone.push(...found);
  }

  const named: Candidate[] = [];
  for (const [name, all] of grouped(alone, 'name')) {
    const found = settle(all);
    if (found.length > 1) {
      const legacy = found.every((c) => isAutomationKind(c.what));
      const entries = found.map((c) => c.entry).sort();
      diagnostics.push({
        code: 'duplicate_name',
        message: legacy
          ? `"${name}" names more than one automation (${entries.join(', ')}); an automation's name is its folder's name and must be unique in the project, for workflows and agents together`
          : `"${name}" names more than one definition (${entries.join(', ')}); a definition's name is its folder's name and must be unique in the project, for workflows, agents, parsers, extractors and queues together`,
        paths: entries,
      });
      // A duplicated name deploys nothing until it is resolved.
      continue;
    }
    named.push(...found);
  }
  named.sort((a, b) => a.entry.localeCompare(b.entry));

  return {
    automations: named.flatMap(({ what, name, dir, entry, folder }): DiscoveredAutomation[] =>
      what === 'queue'
        ? []
        : isAutomationKind(what)
          ? [{ kind: what, name, dir, folder, entry }]
          : [{ kind: 'workflow', documentKind: what, name, dir, folder, entry }]
    ),
    queues: named
      .filter((c) => c.what === 'queue')
      .map(({ name, dir, entry, folder }) => ({ name, dir, entry, folder })),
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
