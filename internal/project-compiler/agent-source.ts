/**
 * The source of one agent definition, as the platform's agent compiler takes
 * it: the entry file, AGENT.md, the files it imports (any file of the project,
 * as for workflows: code, and project files like `style.md` or `policy.pdf`,
 * captured as data) and the folder of every skill whose `SKILL.md` it imports.
 * Shared by the CLI and the server build; neither imports or runs the
 * definition here.
 */
import {
  automationKindOfFile,
  definitionAssetImports,
  definitionImportCandidates,
  definitionImports,
  definitionPlainImports,
  isProjectFileImport,
  isResourceAssetPath,
  isSkillEntry,
  skillFolderOwnFiles,
  sourceFileText,
  type CapturedSourceFile,
} from '@eigenpal/types';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { declarationLine } from './compile';
import { WorkflowSourceError } from './errors';

/** The most files an agent's source may hold: its code, AGENT.md, imported files and skill folders. */
export const AGENT_SOURCE_MAX_FILES = 128;
/** The most bytes an agent's source may hold, imported files and skill folders counted base64-encoded. */
export const AGENT_SOURCE_MAX_BYTES = 2 * 1024 * 1024;

/**
 * The files of the skill folder at `folder` (absolute) that are the skill's, relative to it and sorted
 * (`skillFolderOwnFiles`, the rule Studio's file list and the git server share). The walk never enters a
 * folder the rule drops (hidden or dependency folders, `dataset/`, a sub-folder holding an automation) and
 * stops past {@link AGENT_SOURCE_MAX_FILES} files, so a stray folder is never walked whole. Symlinks are
 * skipped or refused.
 */
export function skillFolderLocalFiles(
  folder: string,
  options: { symlinks: 'skip' | 'throw' }
): string[] {
  const found: string[] = [];
  const walk = (sub: string) => {
    const items = readdirSync(path.join(folder, sub), { withFileTypes: true });
    // A sub-folder holding a workflow.ts or agent.ts is another automation's, never the skill's.
    if (sub && items.some((item) => item.isFile() && automationKindOfFile(item.name))) return;
    for (const item of items) {
      const local = sub ? `${sub}/${item.name}` : item.name;
      if (!isResourceAssetPath(local) || found.length > AGENT_SOURCE_MAX_FILES) continue;
      if (item.isSymbolicLink()) {
        if (options.symlinks === 'throw') throw new Error('Skill folders cannot contain symlinks');
        continue;
      }
      if (item.isDirectory()) {
        if (item.name !== 'dataset') walk(local);
      } else if (lstatSync(path.join(folder, local)).isFile()) found.push(local);
    }
  };
  walk('');
  return skillFolderOwnFiles(found);
}

/**
 * The agent compiler's size or file count cap: an agent compiles its imported files (instructions, files,
 * skills) into its definition, so it takes far less than the 5 MiB an imported file of a workflow may be.
 */
export class AgentSourceLimitError extends Error {
  constructor() {
    super(
      `Agent source exceeds the compilation limit: an agent's code, AGENT.md and the files it imports (instructions, files and skill folders) take at most ${AGENT_SOURCE_MAX_FILES} files and 2 MiB together, imported files counted base64-encoded (about 1.5 MiB of documents). Give the agent fewer or smaller files.`
    );
    this.name = 'AgentSourceLimitError';
  }
}

/**
 * Capture source only: neither the CLI nor the server build imports or runs
 * the definition here. Paths are relative to `options.projectRoot`; without
 * it, to the nearest folder above `root` holding eigenpal.yaml,
 * eigenpal.config.ts or .git.
 */
export function captureAgentSource(
  root: string,
  filename = 'agent.ts',
  options: { projectRoot?: string } = {}
): {
  entry: string;
  files: Record<string, CapturedSourceFile>;
} {
  return captureAgentSourceFiles(root, filename, options).source;
}

/**
 * {@link captureAgentSource}, and the project files among its `files` the agent imports as references
 * (`import style from './style.md'`) with every file of an imported skill folder, sorted: what the build
 * stores. Imports `with { type }` are not among them (they are part of the source).
 */
export function captureAgentSourceFiles(
  root: string,
  filename = 'agent.ts',
  options: { projectRoot?: string } = {}
): {
  source: { entry: string; files: Record<string, CapturedSourceFile> };
  projectFiles: string[];
} {
  for (const name of ['eigenpal.yaml', 'eigenpal.yml', 'input-schema.json', 'output-schema.json'])
    if (existsSync(path.join(root, name)))
      throw new Error('Define the agent manifest and schemas exclusively in agent.ts');
  let project = options.projectRoot ?? root;
  while (
    !options.projectRoot &&
    !existsSync(path.join(project, 'eigenpal.yaml')) &&
    !existsSync(path.join(project, 'eigenpal.config.ts')) &&
    !existsSync(path.join(project, '.git')) &&
    path.dirname(project) !== project
  )
    project = path.dirname(project);
  if (!options.projectRoot && path.dirname(project) === project) project = root;
  const entry = path.relative(project, path.join(root, filename)).split(path.sep).join('/');
  const scope = path.relative(project, root).split(path.sep).join('/');
  const limit = () => {
    if (Object.keys(files).length >= AGENT_SOURCE_MAX_FILES || bytes > AGENT_SOURCE_MAX_BYTES)
      throw new AgentSourceLimitError();
  };
  const files: Record<string, CapturedSourceFile> = Object.create(null);
  const projectFiles = new Set<string>();
  const regularFile = (relative: string) => {
    const components = relative.split('/');
    for (let n = 1; n <= components.length; n++)
      if (lstatSync(path.join(project, ...components.slice(0, n))).isSymbolicLink())
        throw new Error('Resource imports cannot follow symlinks');
    const stat = lstatSync(path.join(project, relative));
    if (!stat.isFile()) throw new Error('Definition imports must be regular files');
    return stat;
  };
  let bytes = 0;
  for (const name of [filename, ...(filename === 'agent.ts' ? ['AGENT.md'] : [])]) {
    const absolute = path.join(root, name);
    if (!existsSync(absolute)) continue;
    const relative = path.posix.join(scope, name);
    bytes += regularFile(relative).size + Buffer.byteLength(relative);
    if (bytes > AGENT_SOURCE_MAX_BYTES) throw new AgentSourceLimitError();
    const data = readFileSync(absolute);
    files[relative] = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
  }
  /** Every file of a skill folder (project-relative) that is the skill's, as data: its SKILL.md brings them. */
  const captureSkill = (directory: string) => {
    for (const local of skillFolderLocalFiles(path.join(project, directory), {
      symlinks: 'throw',
    })) {
      const relative = path.posix.join(directory, local);
      projectFiles.add(relative);
      if (Object.hasOwn(files, relative)) continue;
      const stat = regularFile(relative);
      bytes += Math.ceil(stat.size / 3) * 4 + Buffer.byteLength(relative);
      limit();
      files[relative] = {
        encoding: 'base64',
        content: readFileSync(path.join(project, relative)).toString('base64'),
        ...(stat.mode & 0o111 ? { executable: true } : {}),
      };
    }
  };
  const queue = [entry];
  const queued = new Set(queue);
  for (let i = 0; i < queue.length; i++) {
    const importer = queue[i]!;
    if (!/\.(ts|js)$/.test(importer)) continue;
    const text = sourceFileText(files[importer]!);
    // One file may be imported both plainly (a reference, or code) and `with { type }` (its content): each
    // import keeps its own meaning.
    const assetImports = definitionAssetImports(text);
    const plainImports = definitionPlainImports(text);
    for (const specifier of new Set(definitionImports(text))) {
      const candidates = definitionImportCandidates(importer, specifier);
      if (!candidates.length) continue;
      const selected = candidates.find((candidate) => existsSync(path.join(project, candidate)));
      if (!selected) {
        const message = `Could not resolve "${specifier}"`;
        throw new WorkflowSourceError(`${importer}: ${message}`, [
          {
            message,
            file: path.join(project, importer),
            line: declarationLine(text, specifier),
          },
        ]);
      }
      const assetMode = assetImports.get(specifier);
      const plain = plainImports.has(specifier);
      // An imported project file (`import style from './style.md'`) is data, its bytes as they are; a skill's
      // SKILL.md brings its whole folder.
      const projectFile = plain && isProjectFileImport(selected);
      if (projectFile && isSkillEntry(selected)) {
        if (!selected.includes('/'))
          throw new Error(
            'A skill is a folder: move SKILL.md and its files into a folder of their own (skills/<name>/SKILL.md)'
          );
        captureSkill(path.posix.dirname(selected));
        continue;
      }
      if (projectFile) projectFiles.add(selected);
      if (plain && !projectFile && !queued.has(selected)) {
        queued.add(selected);
        queue.push(selected);
      }
      if (Object.hasOwn(files, selected)) continue;
      const absolute = path.join(project, selected);
      const size = regularFile(selected).size;
      // A project file's bytes as they are (base64), also when another import reads it as text.
      const base64 = assetMode === 'bytes' || projectFile;
      bytes += (base64 ? Math.ceil(size / 3) * 4 : size) + Buffer.byteLength(selected);
      limit();
      const data = readFileSync(absolute);
      files[selected] = base64
        ? { encoding: 'base64', content: data.toString('base64') }
        : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
    }
  }
  if (!Object.hasOwn(files, entry)) throw new Error('Agent entry must be a regular agent.ts file');
  return { source: { entry, files }, projectFiles: [...projectFiles].sort() };
}
