/**
 * The project build for SDK 1.0.0: check, then one bundle for the whole project and a manifest per workflow
 * (spec B.9, E.1). The bundle holds the SDK, every workflow and agent, their helper files and their packages;
 * it is all a sandbox needs. Its entry tells the SDK every workflow's id (the name of its folder, wherever the
 * folder is in the project: discover.ts), so `.invoke` can name its target, and exports `runSession` for the runner and `describeProject` for the manifests.
 *
 * Bundling is compile.ts's `bundleSource` (the project boundary, one SDK and one zod, no native addons), and
 * the manifests come from loading the bundle the way a workflow module is loaded: a separate process with no
 * environment under Node's permission model, or the code sandbox of a server build (`compile.evaluate`).
 */
import {
  DOCUMENT_ENTRIES,
  DOCUMENT_KINDS,
  getEigenpalAjv,
  isProjectFileImport,
  isSkillEntry,
  SKILL_ENTRY,
  workflowSourceFingerprint,
} from '@eigenpal/types';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AGENT_SOURCE_MAX_FILES, skillFolderLocalFiles } from './agent-source';
import { assertNoNestedProjects } from './boundary';
import type { Finding } from './check';
import { check, errors } from './check/rules';
import {
  bundleSource,
  describeProjectBundle,
  evaluateDefaultExport,
  installPackages,
  ProjectLoadError,
  type BundleOptions,
  type CompileOptions,
} from './compile';
import { authorFrame } from './compile-agents';
import { automationFiles, discoverProject } from './discover';
import { WorkflowSourceError } from './errors';
import { withSourceEvaluationCode } from './evaluation-source';
import { isOldSdkManifest, OLD_SDK } from './sdk-version';

/** The build format of a 1.0.0 project build: one bundle and `workflows/<id>/manifest.json`. */
export const PROJECT_BUILD_FORMAT = 2;

export interface ProjectBundleOptions {
  /** Where `project.js` and `workflows/<id>/manifest.json` are written. */
  outDir: string;
  /**
   * The SDK's source folder (`packages/automations/src`), to bundle when the project has no SDK installed. The
   * CLI sets it when it runs from the EigenPal monorepo; tests set it.
   */
  sdkSource?: string;
  /** Run the text rules first and leave out a workflow that fails them. Default true. */
  check?: boolean;
  /** Load the bundle and write the manifests. Default true. */
  describe?: boolean;
  /** How to bundle and where to load the bundle (the server build passes its sandbox evaluator). */
  compile?: CompileOptions;
  /** Install the project's packages from its lockfile first (`compile.install`, or npm / Bun). Default true. */
  install?: boolean;
  /** The workflows to bundle, id to file. Default: every `workflow.ts` of the project (discover.ts). */
  workflows?: Record<string, string>;
  /** The agents to bundle, name to file. Default: every `agent.ts` of the project. */
  agents?: Record<string, string>;
}
export interface ProjectBundle {
  format: typeof PROJECT_BUILD_FORMAT;
  /** The bundle's path. */
  bundle: string;
  sha256: string;
  bytes: number;
  /** The workflows in the bundle. */
  ids: string[];
  agents: string[];
  /** Workflows left out because `eigenpal check` refused them. */
  skipped: Record<string, Finding[]>;
  /** What `describe()` gives for every workflow in the bundle, by id. */
  manifests: Record<string, unknown>;
  /** Local source files the bundle was built from (for watching). */
  inputs: string[];
  /**
   * Per workflow id, the sha256 of the project files it reaches through its imports (paths and contents):
   * two builds of a workflow with equal sources run the same code, whatever the rest of the project holds.
   */
  sources: Record<string, string>;
  /**
   * Per workflow id, the absolute paths of the project files it reaches through its imports, with every
   * file of each skill folder whose SKILL.md it imports.
   */
  reached: Record<string, string[]>;
  /**
   * Per workflow id, the absolute paths of the project files it imports as references (`importedProjectFiles`
   * of `reached`, without files imported only `with { type }`, whose content the bundle holds): what the build
   * stores and the workflow's `filesDigest` covers.
   */
  projectFiles: Record<string, string[]>;
}

const binding = (prefix: string, name: string, i: number) =>
  `${prefix}${i}_${name.replace(/[^A-Za-z0-9]/g, '_')}`;

/** The generated entry of the bundle: workflows and agents, id to entry file. */
export function bundleEntry(
  workflows: Record<string, string>,
  agentFiles: Record<string, string>
): string {
  const imp = (name: string, path: string) => `import ${name} from ${JSON.stringify(path)};`;
  const ids = Object.keys(workflows);
  const agents = Object.keys(agentFiles);
  return [
    '// Generated by EigenPal. The only file that knows which workflow has which id.',
    "import { describeProject, identify, runSession } from '@eigenpal/automations/runtime';",
    ...ids.map((id, i) => imp(binding('w', id, i), workflows[id]!)),
    ...agents.map((name, i) => imp(binding('a', name, i), agentFiles[name]!)),
    `export const workflows = { ${ids.map((id, i) => `${JSON.stringify(id)}: ${binding('w', id, i)}`).join(', ')} };`,
    `export const agents = { ${agents.map((s, i) => `${JSON.stringify(s)}: ${binding('a', s, i)}`).join(', ')} };`,
    'identify(workflows, agents);',
    'export { describeProject, runSession };',
    '',
  ].join('\n');
}

export async function bundleProject(
  rootDir: string,
  options: ProjectBundleOptions
): Promise<ProjectBundle> {
  const root = resolve(rootDir);
  const discovered = options.workflows && options.agents ? [] : discoverProject(root).automations;
  const allFiles = options.workflows ?? automationFiles(root, 'workflow', discovered);
  const all = Object.keys(allFiles).sort();
  const skipped: Record<string, Finding[]> = {};
  let ids = all;
  if (options.check !== false) {
    for (const id of all) {
      const file = allFiles[id]!;
      const found = errors(check(readFileSync(file, 'utf8'), file));
      if (found.length) skipped[id] = found;
    }
    ids = all.filter((id) => !skipped[id]);
  }
  const workflowFiles = Object.fromEntries(ids.map((id) => [id, allFiles[id]!]));
  const agentFiles = options.agents ?? automationFiles(root, 'agent', discovered);
  const agents = Object.keys(agentFiles).sort();
  const compile = options.compile ?? {};
  await assertNoNestedProjects(root, {
    upperBound: compile.repositoryRoot,
    cache: compile.nestedProjectCache,
  });
  if (options.install !== false)
    await (compile.install ? compile.install(root) : installPackages(root, compile));
  // The entry is a file inside the project, so the bundler's project boundary holds for it too. Its name is
  // fixed: it appears in the bundle, and every checkout of a commit must give the same bytes. So builds of one
  // project take turns while the entry exists.
  const scratch = join(root, '.eigenpal', 'build-entry');
  const entry = join(scratch, 'entry.ts');
  const sdk = options.sdkSource ? resolve(options.sdkSource) : undefined;
  const bundleWith = async (
    agentsInEntry: Record<string, string>,
    more: Partial<BundleOptions> = {}
  ) => {
    await writeFile(entry, bundleEntry(workflowFiles, agentsInEntry));
    return bundleSource(entry, [], {
      ...compile,
      projectRoot: compile.projectRoot ?? root,
      ...(sdk && !compile.sdkFallback
        ? { sdkFallback: { entry: join(sdk, 'index.ts'), resolveDir: resolve(sdk, '..') } }
        : {}),
      ...more,
    });
  };
  const bundled = await withBuildLock(root, async () => {
    await mkdir(scratch, { recursive: true });
    try {
      const first = await bundleWith(agentFiles);
      // A workflow may import an agent (`.invoke({ agent: reviewer })`) the entry does not list. The entry
      // names it too, so the SDK knows its name (its folder's) for the manifest and the run. Its code is in
      // the bundle already; naming it adds none.
      const imported = importedAgents(root, first.inputs, agentFiles, discovered);
      return Object.keys(imported).length
        ? await bundleWith({ ...agentFiles, ...imported })
        : first;
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
  const code = bundled.code;
  mkdirSync(options.outDir, { recursive: true });
  const bundle = join(resolve(options.outDir), 'project.js');
  writeFileSync(bundle, code);
  const sha256 = bundled.sha256;
  /**
   * All workflows load as one bundle, so an error in one (a wrong `inputMapping`) says nothing about whose it
   * is. Load it once more with a source map to name the file and line. The build itself never carries the map.
   */
  const locate = async (error: ProjectLoadError): Promise<WorkflowSourceError> => {
    const { code: mapped } = await withBuildLock(root, async () => {
      await mkdir(scratch, { recursive: true });
      try {
        return await bundleWith(agentFiles, {
          sourceRoot: `${pathToFileURL(realpathSync(scratch)).href}/`,
          maxBytes: Infinity,
        });
      } finally {
        await rm(scratch, { recursive: true, force: true });
      }
    });
    const again = await describeProjectBundle(mapped, compile).then(
      () => undefined,
      (thrown: unknown) => thrown
    );
    const frame =
      again instanceof ProjectLoadError
        ? authorFrame(realpathSync(root), again.loadStack)
        : undefined;
    // The second error's own message, so message and place always belong together.
    return again instanceof ProjectLoadError && frame?.file
      ? new WorkflowSourceError(again.message, [{ message: again.message, ...frame }])
      : error;
  };
  const described: Record<string, unknown> =
    options.describe !== false && ids.length
      ? await describeProjectBundle(code, compile).catch(async (error: unknown) => {
          // Where it is only helps: whatever goes wrong looking for it, the error itself stands.
          throw error instanceof ProjectLoadError ? await locate(error).catch(() => error) : error;
        })
      : {};
  // Studio shows the evaluator callbacks as written in workflow.ts, not as the bundler renamed them. The
  // file is the bundle's own entry (inside the project, checked above); any trouble reading it keeps the
  // bundle's text and never fails the build.
  const sourceShown = (id: string, manifest: unknown) => {
    const file = workflowFiles[id];
    try {
      return file && existsSync(file)
        ? withSourceEvaluationCode(manifest, readFileSync(file, 'utf8'))
        : manifest;
    } catch {
      return manifest;
    }
  };
  const reachedOf = (id: string) =>
    withSkillFolders(root, reachedFiles(resolve(workflowFiles[id]!), bundled.imports));
  const manifests = Object.fromEntries(
    Object.entries(described).map(([id, manifest]) => [id, sourceShown(id, manifest)])
  );
  if (Object.values(manifests).some(isOldSdkManifest)) throw new WorkflowSourceError(OLD_SDK);
  const misnamed = Object.entries(manifests).flatMap(([id, manifest]) => {
    const message = definitionKindProblem(workflowFiles[id]!, manifest);
    return message ? [{ message, file: workflowFiles[id]! }] : [];
  });
  // A local document call by name runs the same code as an import. Include its source
  // and referenced files in the caller's version, even when the name came from a constant.
  for (const [id, manifest] of Object.entries(manifests)) {
    const file = workflowFiles[id]!;
    const visit = (nodes: InvokeOutlineNode[]) => {
      for (const node of nodes) {
        for (const group of node.groups ?? []) visit(group.nodes ?? []);
        if (node.kind !== 'invoke' || !node.document || node.mode !== 'inline') continue;
        const name = node.target;
        if (!name || name === `(private ${node.document})`) continue;
        const target = manifests[name] as { documentKind?: string } | undefined;
        if (target?.documentKind !== node.document) {
          misnamed.push({
            file,
            message: `Step "${node.id}" needs a local ${node.document} named "${name}".`,
          });
          continue;
        }
        (bundled.imports[resolve(file)] ??= []).push(resolve(workflowFiles[name]!));
      }
    };
    visit((manifest as { outline?: InvokeOutlineNode[] }).outline ?? []);
  }
  if (misnamed.length)
    throw new WorkflowSourceError(misnamed.map((d) => d.message).join('\n'), misnamed);
  for (const [id, manifest] of Object.entries(manifests)) {
    const dir = join(resolve(options.outDir), 'workflows', id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  }
  return {
    format: PROJECT_BUILD_FORMAT,
    bundle,
    sha256,
    bytes: Buffer.byteLength(code),
    ids,
    agents,
    skipped,
    manifests,
    inputs: bundled.inputs.filter((file) => file !== entry),
    sources: Object.fromEntries(ids.map((id) => [id, sourceFingerprint(root, reachedOf(id))])),
    reached: Object.fromEntries(ids.map((id) => [id, reachedOf(id)])),
    projectFiles: Object.fromEntries(
      ids.map((id) => [
        id,
        importedProjectFiles(reachedOf(id).filter((file) => !bundled.assets.includes(file))),
      ])
    ),
  };
}

/** Why the default export of an entry file is not what the file's name says, if it is not. */
function definitionKindProblem(file: string, manifest: unknown): string | undefined {
  const expected = DOCUMENT_KINDS.find((kind) => DOCUMENT_ENTRIES[kind].file === basename(file));
  const actual = (manifest as { documentKind?: string } | undefined)?.documentKind;
  if (actual === expected) return undefined;
  return `${basename(file)} default-exports ${actual === 'extractor' ? 'an' : 'a'} ${actual ?? 'workflow'}, not ${expected === 'extractor' ? 'an' : 'a'} ${expected ?? 'workflow'}. Name the file after what it holds: ${actual ?? 'workflow'}.ts.`;
}

/**
 * The settings of the project's verification queues (`queues`: name to `queue.ts`), as their `createQueue()`
 * gives them: plain data, not yet checked against what the platform takes. They are bundled apart from the
 * workflows: a queue never runs, so a change to one changes no workflow's version. `null` for a file whose
 * default export is no queue.
 */
export async function bundleQueues(
  rootDir: string,
  queues: Record<string, string>,
  options: Pick<ProjectBundleOptions, 'sdkSource' | 'compile'> = {}
): Promise<Record<string, Record<string, unknown> | null>> {
  const names = Object.keys(queues).sort();
  if (!names.length) return {};
  const root = resolve(rootDir);
  const compile = options.compile ?? {};
  const sdk = options.sdkSource ? resolve(options.sdkSource) : undefined;
  const scratch = join(root, '.eigenpal', 'build-entry');
  const entry = join(scratch, 'queues.ts');
  return withBuildLock(root, async () => {
    await mkdir(scratch, { recursive: true });
    try {
      await writeFile(
        entry,
        [
          "import { describeQueue } from '@eigenpal/automations/runtime';",
          ...names.map((name, i) => `import q${i} from ${JSON.stringify(queues[name])};`),
          "const of = (queue: any) => (queue?.kind === 'queue' ? describeQueue(queue) : null);",
          `export default { ${names.map((name, i) => `${JSON.stringify(name)}: of(q${i})`).join(', ')} };`,
          '',
        ].join('\n')
      );
      return (await evaluateDefaultExport(entry, {
        ...compile,
        projectRoot: compile.projectRoot ?? root,
        ...(sdk && !compile.sdkFallback
          ? { sdkFallback: { entry: join(sdk, 'index.ts'), resolveDir: resolve(sdk, '..') } }
          : {}),
      })) as Record<string, Record<string, unknown> | null>;
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
}

/** An outline node of a manifest, as far as its invokes go (`describe()` of `@eigenpal/automations`). */
interface InvokeOutlineNode {
  id: string;
  kind: string;
  target?: string;
  document?: string;
  mode?: string;
  groups?: { nodes?: InvokeOutlineNode[] }[];
}

/**
 * The invokes of a manifest whose target has no name: an agent or a workflow object that is not the default
 * export of an `agent.ts` or `workflow.ts` of this project (the SDK labels them "(an agent)" and "(a workflow
 * of this project)"). Such a run cannot start, so the build and `eigenpal check` refuse it.
 */
export function unresolvedInvokes(manifest: unknown): Array<{ step: string; message: string }> {
  return invokeTargets(manifest).flatMap(({ step, target }) => {
    if (target === '(an agent)')
      return {
        step,
        message: `"${step}" runs an agent that is not an agent of this project, so it has no name and cannot run. Import the default export of an agent.ts of this project (import reviewer from '../reviewer/agent.ts'), or name it: agent: 'reviewer'.`,
      };
    if (target === '(a workflow of this project)')
      return {
        step,
        message: `"${step}" runs a workflow that is not a workflow of this project, so it has no name and cannot run. Import the default export of a workflow.ts of this project (import vendorCheck from '../vendor-check/workflow.ts'), or name it: workflow: 'vendor-check'.`,
      };
    return [];
  });
}

/** Every `.invoke` of a manifest with its target as the outline shows it, in every nested block. */
export function invokeTargets(manifest: unknown): Array<{ step: string; target: string }> {
  const walk = (nodes: readonly InvokeOutlineNode[]): Array<{ step: string; target: string }> =>
    nodes.flatMap((node) => [
      ...(node.kind === 'invoke' && node.target ? [{ step: node.id, target: node.target }] : []),
      ...(node.groups ?? []).flatMap((group) => walk(group.nodes ?? [])),
    ]);
  const outline = (manifest as { outline?: unknown } | null | undefined)?.outline;
  return Array.isArray(outline) ? walk(outline as InvokeOutlineNode[]) : [];
}

/**
 * The input and output schemas of a manifest that the platform's validator cannot load. A run, a child run
 * (`.invoke`) and the API check run data with that one validator (`getEigenpalAjv`), so `eigenpal check` and
 * the server build load every schema with it too: a schema this refuses would fail every run (dogfood R7 #1).
 */
export function unloadableSchemas(manifest: unknown): Array<{ field: string; message: string }> {
  const out: Array<{ field: string; message: string }> = [];
  for (const field of ['inputSchema', 'outputSchema'] as const) {
    const schema = (manifest as Record<string, unknown> | undefined)?.[field];
    if (!schema || typeof schema !== 'object') continue;
    const ajv = getEigenpalAjv();
    try {
      ajv.compile(schema);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      out.push({
        field,
        message: `The ${field === 'inputSchema' ? 'input' : 'output'} schema cannot be checked on the platform (${reason}), so every run would fail. Change the ${field} of this workflow, or report this to EigenPal if the schema looks right.`,
      });
    } finally {
      ajv.removeSchema(schema);
    }
  }
  return out;
}

/** The project's agents a bundle reaches through imports and the entry does not list, name to file. */
function importedAgents(
  root: string,
  inputs: readonly string[],
  listed: Record<string, string>,
  discovered: ReturnType<typeof discoverProject>['automations']
): Record<string, string> {
  const real = (path: string) => {
    try {
      return realpathSync(path);
    } catch {
      return resolve(path);
    }
  };
  const reached = new Set(inputs.filter((p) => /[\\/]agent\.[cm]?[jt]sx?$/.test(p)).map(real));
  if (!reached.size) return {};
  const have = new Set(Object.values(listed).map(real));
  const all = automationFiles(
    root,
    'agent',
    discovered.length ? discovered : discoverProject(root).automations
  );
  return Object.fromEntries(
    Object.entries(all).filter(([, file]) => reached.has(real(file)) && !have.has(real(file)))
  );
}

/** A build lock older than this is left over from a build that did not finish, whatever its process. */
const LOCK_STALE_MS = 5 * 60_000;

/**
 * Run `fn` holding the project's build lock (`.eigenpal/build.lock`, a folder: creating it is atomic), so two
 * builds of one project at once, in one process or two (`eigenpal dev` beside `eigenpal check`), do not
 * overwrite or delete each other's entry. A lock whose process is gone, or that is older than
 * {@link LOCK_STALE_MS}, is taken over.
 */
async function withBuildLock<T>(root: string, fn: () => Promise<T>): Promise<T> {
  const lock = join(root, '.eigenpal', 'build.lock');
  await mkdir(dirname(lock), { recursive: true });
  for (let wait = 10; ; wait = Math.min(wait * 2, 200)) {
    try {
      await mkdir(lock);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (await staleLock(lock)) await rm(lock, { recursive: true, force: true });
      else await new Promise((done) => setTimeout(done, wait));
    }
  }
  try {
    await writeFile(join(lock, 'pid'), String(process.pid));
    return await fn();
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}

async function staleLock(lock: string): Promise<boolean> {
  const info = await stat(lock).catch(() => undefined);
  if (!info) return false;
  if (Date.now() - info.mtimeMs > LOCK_STALE_MS) return true;
  // No pid yet: its owner has just created it.
  const pid = Number(await readFile(join(lock, 'pid'), 'utf8').catch(() => ''));
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

/** Whether a project folder holds an SDK 1.0.0 workflow (a `workflow.ts` anywhere). */
export const hasWorkflows = (root: string) =>
  discoverProject(root).automations.some((a) => a.kind === 'workflow');

/** The local files `start` reaches through its imports, itself included, sorted. */
function reachedFiles(start: string, imports: Record<string, string[]>): string[] {
  const seen = new Set<string>([start]);
  const queue = [start];
  while (queue.length)
    for (const next of imports[queue.pop()!] ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  return [...seen].sort();
}

/**
 * `files` (absolute) with every file of each skill folder whose `SKILL.md` is among them: an import of
 * `skills/invoice-check/SKILL.md` brings the whole folder, so a change to any file of it is a change to what
 * imports it (its version, its pull request evals). Sorted.
 */
export function withSkillFolders(projectRoot: string, files: readonly string[]): string[] {
  const root = resolve(projectRoot);
  const out = new Set(files);
  for (const file of files)
    if (isSkillEntry(file) && dirname(file) !== root && file.startsWith(`${root}${sep}`))
      for (const path of skillFolderFiles(root, relative(root, dirname(file)).split(sep).join('/')))
        out.add(path);
  return [...out].sort();
}

/**
 * The files of a skill folder (`dir`, project-relative), absolute, as the build captures them
 * (`skillFolderOwnFiles`: no hidden, dependency or secret files, no `dataset/`, no sub-folder holding an
 * automation of its own; no symlinks), its SKILL.md included. Throws for a folder with more files than an
 * agent takes ({@link AGENT_SOURCE_MAX_FILES}).
 */
export function skillFolderFiles(projectRoot: string, dir: string): string[] {
  const found = skillFolderLocalFiles(join(projectRoot, dir), { symlinks: 'skip' });
  if (found.length > AGENT_SOURCE_MAX_FILES)
    throw new WorkflowSourceError(
      `The skill folder ${dir} holds more than ${AGENT_SOURCE_MAX_FILES} files, the most an agent takes: keep only what the skill needs in it.`
    );
  return found.map((local) => join(projectRoot, dir, local));
}

/**
 * The imported project files among `files` (project-relative, as `ProjectBundle.reached` and an agent's
 * source give them): every non-code file an import turns into a reference (`isProjectFileImport`), and every
 * file of a skill folder whose SKILL.md is among them. What the build stores and a definition digests.
 */
export function importedProjectFiles(files: readonly string[]): string[] {
  // A SKILL.md at the project root is no skill folder (the build refuses it); it never takes the project.
  const skills = files
    .filter(isSkillEntry)
    .map((file) => file.slice(0, -SKILL_ENTRY.length))
    .filter(Boolean);
  return files
    .filter((file) => isProjectFileImport(file) || skills.some((dir) => file.startsWith(dir)))
    .sort();
}

/** sha256 over the project-relative path and contents of every file in `files`. */
function sourceFingerprint(root: string, files: readonly string[]): string {
  return workflowSourceFingerprint(
    files.map((file) => ({
      path: relative(root, file).split(sep).join('/'),
      bytes: readFileSync(file),
    }))
  );
}
