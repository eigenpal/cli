/**
 * Build a whole project into the artifact a build publishes (format 4): one bundle for the project
 * (`project/project.js`), a manifest per workflow (`project/workflows/<name>/manifest.json`, what
 * `describe()` gives; a parser or an extractor is one of them, marked with its `documentKind`) and one
 * canonical JSON file per agent (`agents/<name>/agent.json`). Verification queues are settings in the build's own
 * manifest. The server build uses it.
 */
import {
  agentArtifact,
  artifactSha256,
  canonicalArtifactJson,
  discoverAutomations,
  instructionsFileProblem,
  isProjectFileImport,
  isSkillEntry,
  joinInstructions,
  parseFileTemplateReference,
  PROJECT_FILE_MAX_BYTES,
  PROJECT_FILE_PATH_MAX_LENGTH,
  PROJECT_FILES_MAX_COUNT,
  PROJECT_FILES_MAX_TOTAL_BYTES,
  ProjectFilePathSchema,
  ProjectFileReferenceSchema,
  projectFilesDigest,
  queueReferences,
  sha256Hex,
  TEMPLATE_FILE_NAMES,
  VerificationQueueSettingsSchema,
  verifyBuildArtifact,
  withManifestPropertyOrder,
  type BuildArtifactManifest,
  type CapturedSourceFile,
  type CompiledAgentSnapshot,
  type DiscoveredAutomation,
  type DiscoveredQueue,
  type InstructionsPart,
  type StoredProjectFile,
  type VerificationQueueDefinition,
} from '@eigenpal/types';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { captureAgentSourceFiles } from './agent-source';
import { assertNoNestedProjects, PROJECT_CONFIG } from './boundary';
import {
  bundleProject,
  bundleQueues,
  importedProjectFiles,
  unloadableSchemas,
  unresolvedInvokes,
} from './build';
import { unknownQueue, unknownReviewQueue } from './check/rules';
import type { CompileOptions } from './compile';
import { listProjectFilesAsync as listProject, projectReader } from './discover';
import { isBuildInterruption, WorkflowSourceError, type BuildDiagnostic } from './errors';
import { sdkVersionOf } from './sdk-version';

/** Most automations one build may hold (the activation route takes 1 to 200). */
const MAX_AUTOMATIONS = 200;

/** What the platform's agent compiler returns: the build records the project's own `sdkVersion` on it. */
export type PlatformCompiledAgent = Omit<CompiledAgentSnapshot, 'definition'> & {
  definition: Omit<CompiledAgentSnapshot['definition'], 'sdkVersion'>;
};

export interface ProjectBuildOptions {
  /** How workflows compile. `projectRoot` is set to the project folder. */
  compile: CompileOptions;
  /** The platform's agent compiler; without it a project with agents fails. */
  compileAgent?: (source: {
    entry: string;
    files: Record<string, CapturedSourceFile>;
  }) => Promise<PlatformCompiledAgent>;
  /** Recorded as `source.commit`. */
  sourceCommit: string | null;
  compiler: BuildArtifactManifest['compiler'];
  /** Project-relative file paths; by default the folder is listed (without node_modules and hidden folders). */
  files?: string[];
  /** Stops the build between steps; the abort reason is thrown. */
  signal?: AbortSignal;
}

export type ProjectBuildResult =
  | {
      ok: true;
      manifest: BuildArtifactManifest;
      files: Record<string, string>;
      /**
       * Per workflow, the sha256 of the project files it imports (`ProjectBundle.sources`). Not part of the
       * artifact: a manifest describes the graph, not the code, so this is what says a workflow's code changed.
       */
      sources: Record<string, string>;
      /**
       * Per workflow, the project-relative paths of the project files it reaches through its imports
       * (`ProjectBundle.reached`), its own `workflow.ts` included, with every file of each skill folder it
       * imports: a pull request check selects the workflows a change affects from these, and `sources`
       * hashes the same files. Not part of the artifact.
       */
      imports: Record<string, string[]>;
      /**
       * Per agent, the project-relative paths of the source the build compiled it from: its own files, the
       * files it imports (imported project files and skill folders included: `captureAgentSource`). A pull
       * request check selects the agents a change affects from these. Not part of the artifact.
       */
      agentImports: Record<string, string[]>;
      /**
       * Every project file a workflow or agent imports (and every file of an imported skill folder), by
       * project-relative path, with its SHA-256 and size: the build stores each one's bytes (read from the
       * project folder) and this index (`StoredProjectFiles`), and a run reads a file by path from it.
       */
      projectFiles: StoredProjectFile[];
    }
  | { ok: false; errors: BuildDiagnostic[] };

/**
 * Absolute paths as project-relative ones with forward slashes, sorted; a path outside the project
 * (a package, a symlinked folder) is left out: it is not a project file a request can change.
 */
function projectRelative(root: string, paths: readonly string[]): string[] {
  const base = resolve(root);
  return [
    ...new Set(
      paths
        .map((path) => relative(base, path).split(sep).join('/'))
        .filter((path) => path && !path.startsWith('../') && path !== '..' && !isAbsolute(path))
    ),
  ].sort();
}

/** A diagnostic with its file relative to the project, and the project folder removed from the message. */
function located(root: string, diagnostic: BuildDiagnostic, fallbackFile: string): BuildDiagnostic {
  const file = diagnostic.file
    ? isAbsolute(diagnostic.file)
      ? relative(root, diagnostic.file).split(sep).join('/')
      : diagnostic.file
    : fallbackFile;
  return {
    ...diagnostic,
    message: diagnostic.message.split(`${root}${sep}`).join(''),
    file,
  };
}

function diagnosticsOf(root: string, error: unknown, file: string): BuildDiagnostic[] {
  if (isBuildInterruption(error)) throw error;
  if (error instanceof WorkflowSourceError && error.diagnostics.length > 0)
    return error.diagnostics.map((diagnostic) => located(root, diagnostic, file));
  const message = error instanceof Error ? error.message : String(error);
  return [located(root, { message }, file)];
}

async function compileAgent(
  root: string,
  automation: DiscoveredAutomation,
  options: ProjectBuildOptions
): Promise<{
  artifact: unknown;
  reviewQueue: unknown;
  sourceFiles: string[];
  projectFiles: string[];
}> {
  if (!options.compileAgent)
    throw new WorkflowSourceError('Agents need the platform agent compiler, which is not set up.');
  const { source, projectFiles } = captureAgentSourceFiles(join(root, automation.dir), 'agent.ts', {
    projectRoot: root,
  });
  const compiled = await options.compileAgent(source);
  return {
    artifact: agentArtifact(
      withAgentName(
        { ...compiled, definition: { ...compiled.definition, sdkVersion: sdkVersionOf(root) } },
        automation.name
      )
    ),
    reviewQueue: compiled.definition.manifest.reviewQueue,
    sourceFiles: Object.keys(source.files).sort(),
    projectFiles,
  };
}

/** The AI steps that take `instructions`: texts and imported text files the model always reads. */
const AI_INSTRUCTIONS_STEPS = new Set([
  'ai.extract',
  'ai.classify',
  'ai.labelPages',
  'ai.split',
  'ai.segment',
  'ai.inspect',
]);

/**
 * The parts of `instructions`: texts and project files, in the order written. An object shaped like a
 * reference whose path a run would refuse (a hidden folder, too long) is `invalid`.
 */
function instructionsIn(
  value: unknown
): Array<string | { path: string; kind: 'file' | 'skill'; invalid?: true }> {
  type Part = string | { path: string; kind: 'file' | 'skill'; invalid?: true };
  const list: unknown[] = Array.isArray(value) ? value : value === undefined ? [] : [value];
  return list.flatMap((item): Part[] => {
    if (typeof item === 'string') return [item];
    const parsed = ProjectFileReferenceSchema.safeParse(item);
    if (parsed.success) return [parsed.data];
    const shaped = item as { kind?: unknown; path?: unknown } | null;
    if (
      shaped &&
      typeof shaped === 'object' &&
      (shaped.kind === 'file' || shaped.kind === 'skill') &&
      typeof shaped.path === 'string'
    )
      return [{ kind: shaped.kind, path: shaped.path, invalid: true as const }];
    return [];
  });
}

/** Why a project file path cannot be stored and read by a run, or undefined when it can. */
export function projectFilePathProblem(path: string): string | undefined {
  if (ProjectFilePathSchema.safeParse(path).success) return undefined;
  return path.length > PROJECT_FILE_PATH_MAX_LENGTH
    ? `${path.slice(0, 60)}... is ${path.length} characters long, over the ${PROJECT_FILE_PATH_MAX_LENGTH} an imported file's path may be: use a shorter path.`
    : `${path} cannot be imported as a project file: move it out of hidden folders (names starting with ".") and node_modules.`;
}

/**
 * What is wrong with the project files a workflow imports (`files`, project-relative, as the bundle reaches
 * them): a skill's SKILL.md, which only an agent takes.
 */
export function workflowSkillProblems(files: readonly string[]): string[] {
  return files
    .filter((file) => isSkillEntry(file) && isProjectFileImport(file))
    .map(
      (file) =>
        `${file} is a skill, and workflows do not take skills: give it to an agent (files: [skill], with .withFilesystem()) and invoke the agent, or import the file with { type: 'text' } to read its text.`
    );
}

/**
 * What is wrong with the project files a workflow manifest's steps use, at any depth (branch and loop
 * groups): a `file.fillTemplate` template that is not a .docx or .xlsx file, AI step `instructions` files
 * that are not text, or more text than an AI step takes. `readText` gives a file's text by project-relative
 * path (undefined: not readable). Shared by the server build and `eigenpal check`.
 */
export function projectFileProblems(
  manifest: unknown,
  readText: (path: string) => string | undefined
): string[] {
  const problems: string[] = [];
  const visit = (nodes: unknown): void => {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes as Array<Record<string, unknown>>) {
      if (!node || typeof node !== 'object') continue;
      for (const group of (node.groups as Array<{ nodes?: unknown }> | undefined) ?? [])
        visit(group?.nodes);
      const settings = node.settings as Record<string, unknown> | undefined;
      if (node.kind !== 'step' || !settings) continue;
      const step = `Step "${String(node.id)}"`;
      if (node.type === 'file.fillTemplate') {
        const reference = parseFileTemplateReference(settings.template);
        if (reference.kind === 'wrong-file')
          problems.push(
            `${step}: template takes ${TEMPLATE_FILE_NAMES}; ${reference.path} is not one.`
          );
        continue;
      }
      if (!AI_INSTRUCTIONS_STEPS.has(String(node.type))) continue;
      const parts: InstructionsPart[] = [];
      let readable = true;
      for (const part of instructionsIn(settings.instructions)) {
        if (typeof part === 'string') {
          parts.push(part);
          continue;
        }
        const problem = part.invalid
          ? projectFilePathProblem(part.path)
          : part.kind === 'skill'
            ? `instructions take text files, not a skill (${part.path}): give skills to an agent in files.`
            : instructionsFileProblem(part.path);
        if (problem) {
          problems.push(`${step}: ${problem}`);
          readable = false;
          continue;
        }
        const text = readText(part.path);
        if (text === undefined) {
          problems.push(
            `${step}: the instructions file ${part.path} cannot be read as UTF-8 text.`
          );
          readable = false;
          continue;
        }
        parts.push({ path: part.path, text });
      }
      if (!readable) continue;
      try {
        joinInstructions(parts);
      } catch (error) {
        problems.push(`${step}: ${(error as Error).message}`);
      }
    }
  };
  visit((manifest as { outline?: unknown } | null)?.outline);
  return problems;
}

/** A project file's text, or undefined when it is missing or not UTF-8. */
export function readProjectText(root: string, path: string): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      readFileSync(join(root, path))
    );
  } catch {
    return undefined;
  }
}

/**
 * The index entries of the imported project files `paths` (project-relative), read from the project folder,
 * and what is wrong with them: a path a run cannot read (hidden folder, too long), a file over
 * {@link PROJECT_FILE_MAX_BYTES}, a SKILL.md at the project root, more than {@link PROJECT_FILES_MAX_COUNT}
 * files or {@link PROJECT_FILES_MAX_TOTAL_BYTES} bytes in the build.
 */
export function projectFileEntries(
  root: string,
  paths: Iterable<string>
): { files: StoredProjectFile[]; errors: BuildDiagnostic[] } {
  const files: StoredProjectFile[] = [];
  const errors: BuildDiagnostic[] = [];
  const unique = [...new Set(paths)].sort();
  if (unique.length > PROJECT_FILES_MAX_COUNT)
    errors.push({
      message: `The project imports ${unique.length} files (skill folder files included), over the ${PROJECT_FILES_MAX_COUNT} one build stores. Import fewer files.`,
      file: unique[PROJECT_FILES_MAX_COUNT]!,
    });
  let total = 0;
  for (const path of unique) {
    const pathProblem = projectFilePathProblem(path);
    if (pathProblem) {
      errors.push({ message: pathProblem, file: path });
      continue;
    }
    if (isSkillEntry(path) && !path.includes('/')) {
      errors.push({
        message:
          'A skill is a folder: move SKILL.md and its files into a folder of their own (skills/<name>/SKILL.md) and import it from there.',
        file: path,
      });
      continue;
    }
    const size = statSync(join(root, path)).size;
    if (size > PROJECT_FILE_MAX_BYTES) {
      errors.push({
        message: `${path} is ${megabytes(size)} MB, over the ${megabytes(PROJECT_FILE_MAX_BYTES)} MB limit of an imported file.`,
        file: path,
      });
      continue;
    }
    total += size;
    files.push({ path, sha256: sha256Hex(readFileSync(join(root, path))), size });
  }
  if (total > PROJECT_FILES_MAX_TOTAL_BYTES)
    errors.push({
      message: `The files the project imports are ${megabytes(total)} MB together, over the ${megabytes(PROJECT_FILES_MAX_TOTAL_BYTES)} MB one build stores. Import fewer or smaller files.`,
      file: files.at(-1)!.path,
    });
  return { files, errors };
}

/** Megabytes (MiB) rounded up to one decimal, so a file just over the limit never reads as the limit. */
function megabytes(bytes: number): string {
  return String(Math.ceil((bytes / (1024 * 1024)) * 10) / 10);
}

/**
 * The workflows of a build: one bundle for the project (`project/project.js`)
 * and a manifest per workflow (`project/workflows/<name>/manifest.json`), made by `bundleProject` as
 * the project build makes them. A workflow `eigenpal check` refuses fails the build with its findings.
 */
async function bundleWorkflows(
  root: string,
  workflows: DiscoveredAutomation[],
  options: ProjectBuildOptions
): Promise<
  | {
      files: Record<string, string>;
      bundle: { file: string; sha256: string; sdkVersion: string };
      sources: Record<string, string>;
      imports: Record<string, string[]>;
      projectFiles: Record<string, string[]>;
    }
  | { errors: BuildDiagnostic[] }
> {
  // One bundle for the project, so one install: a workflow folder has no packages of its own.
  const ownPackages = workflows
    .filter((w) => existsSync(join(root, w.dir, 'package.json')))
    .map((w) => ({
      message: `A workflow has no packages of its own in SDK 1.0.0: move the dependencies of ${w.dir}/package.json to the project's package.json.`,
      file: `${w.dir}/package.json`,
    }));
  if (ownPackages.length) return { errors: ownPackages };
  const outDir = await mkdtemp(join(tmpdir(), 'eigenpal-project-build-'));
  try {
    const built = await bundleProject(root, {
      outDir,
      workflows: Object.fromEntries(workflows.map((w) => [w.name, join(root, w.entry)])),
      agents: {},
      compile: { ...options.compile, projectRoot: root },
      install: false,
    });
    const errors: BuildDiagnostic[] = [];
    for (const [id, findings] of Object.entries(built.skipped))
      for (const finding of findings)
        errors.push({
          message: finding.message,
          file: workflows.find((w) => w.name === id)!.entry,
          ...(finding.line ? { line: finding.line } : {}),
        });
    if (errors.length) return { errors };
    const files: Record<string, string> = {
      'project/project.js': readFileSync(built.bundle, 'utf8'),
    };
    for (const w of workflows) {
      const manifest = built.manifests[w.name];
      if (!manifest) {
        errors.push({ message: `The bundle has no workflow ${w.name}.`, file: w.entry });
        continue;
      }
      // A target without a name cannot start: refuse the build rather than make it live.
      for (const { message } of unresolvedInvokes(manifest))
        errors.push({ message, file: w.entry });
      for (const { message } of unloadableSchemas(manifest))
        errors.push({ message, file: w.entry });
      // The digest of the project files it imports is part of what runs: a run reads them from the build
      // that wrote its version, and a version is written only when the definition changes, so a commit that
      // changes only an imported .docx or .md gives the workflows that import it (and no other) a new version.
      const imported = projectRelative(root, built.projectFiles[w.name] ?? []);
      const digest = projectFilesDigest(
        imported.map((path) => ({ path, sha256: sha256Hex(readFileSync(join(root, path))) }))
      );
      // Canonical JSON sorts keys: the declared order of the inputs and outputs travels beside them.
      files[`project/workflows/${w.name}/manifest.json`] = canonicalArtifactJson(
        withManifestPropertyOrder(digest ? { ...manifest, filesDigest: digest } : manifest)
      );
    }
    if (errors.length) return { errors };
    return {
      files,
      bundle: {
        file: 'project/project.js',
        sha256: artifactSha256(files['project/project.js']!),
        sdkVersion: sdkVersionOf(root),
      },
      sources: built.sources,
      imports: Object.fromEntries(
        Object.entries(built.reached).map(([id, paths]) => [id, projectRelative(root, paths)])
      ),
      projectFiles: Object.fromEntries(
        Object.entries(built.projectFiles).map(([id, paths]) => [id, projectRelative(root, paths)])
      ),
    };
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}

/** The settings of the project's queues, checked as the platform reads them. The CLI's check uses it too. */
export async function compileQueues(
  root: string,
  queues: DiscoveredQueue[],
  options: Pick<ProjectBuildOptions, 'compile'>
): Promise<{ queues: VerificationQueueDefinition[]; errors: BuildDiagnostic[] }> {
  const out: VerificationQueueDefinition[] = [];
  const errors: BuildDiagnostic[] = [];
  const load = (some: DiscoveredQueue[]) =>
    bundleQueues(root, Object.fromEntries(some.map((q) => [q.name, join(root, q.entry)])), {
      compile: { ...options.compile, projectRoot: root },
    });
  let settings: Awaited<ReturnType<typeof load>> = {};
  try {
    settings = await load(queues);
  } catch (error) {
    if (isBuildInterruption(error)) throw error;
    // One file that does not load fails them all: load each alone, so the error lands on that file.
    for (const queue of queues) {
      try {
        Object.assign(settings, await load([queue]));
      } catch (alone) {
        errors.push(
          ...diagnosticsOf(root, alone, queue.entry).map((d) => ({
            ...d,
            // The generated entry is no file of the project.
            file: d.file?.startsWith('.eigenpal/') ? queue.entry : d.file,
          }))
        );
      }
    }
  }
  for (const queue of queues) {
    if (!Object.hasOwn(settings, queue.name)) continue;
    const fail = (message: string) => errors.push({ message, file: queue.entry });
    const given = settings[queue.name];
    if (!given) {
      fail('A queue.ts default-exports createQueue({ ... }).');
      continue;
    }
    const parsed = VerificationQueueSettingsSchema.safeParse(given);
    if (!parsed.success) {
      for (const issue of parsed.error.issues)
        fail(`createQueue({ ${issue.path.join('.') || 'options'} }): ${issue.message}.`);
      continue;
    }
    const [unloadable] = unloadableSchemas({ outputSchema: parsed.data.schema });
    if (unloadable) {
      fail(
        'createQueue({ schema }) cannot be checked on the platform, so no task could be decided. Change the schema, or report this to EigenPal if it looks right.'
      );
      continue;
    }
    out.push({ ...parsed.data, name: queue.name, path: queue.entry });
  }
  return { queues: out, errors };
}

/**
 * Every workflow folder under a project root, found the way a build finds
 * them (`discoverAutomations`), or the folder itself when it holds
 * `workflow.ts`. Folders a build would refuse (nested, invalid names) are
 * left out; the build reports them.
 */
export async function findWorkflowFolders(root: string): Promise<string[]> {
  const base = resolve(root);
  if (existsSync(join(base, 'workflow.ts'))) return [base];
  return discoverAutomations(await listProject(base))
    .automations.filter((automation) => automation.kind === 'workflow' && !automation.documentKind)
    .map((automation) => join(base, automation.dir))
    .sort();
}

/** An agent's name is its folder's name, which its definition does not know: the build writes it in. */
export function withAgentName<
  T extends { definition: { manifest: { name?: string | undefined } } },
>(compiled: T, name: string): T {
  return {
    ...compiled,
    definition: { ...compiled.definition, manifest: { ...compiled.definition.manifest, name } },
  };
}

/**
 * Compile every workflow and agent in the project at `root`. Every problem is
 * collected (not only the first), each with the file and, when the compiler
 * knows it, the line, relative to the project folder.
 */
export async function buildProject(
  root: string,
  options: ProjectBuildOptions
): Promise<ProjectBuildResult> {
  if (!existsSync(join(root, PROJECT_CONFIG)))
    return { ok: false, errors: [{ message: `No ${PROJECT_CONFIG} in the project folder.` }] };
  options.signal?.throwIfAborted();
  try {
    await assertNoNestedProjects(root, {
      upperBound: options.compile.repositoryRoot,
      cache: options.compile.nestedProjectCache,
    });
    // The project's own packages (the SDK, zod), shared by its workflows.
    await options.compile.install?.(root);
  } catch (error) {
    return { ok: false, errors: diagnosticsOf(root, error, PROJECT_CONFIG) };
  }

  const projectFiles = options.files ?? (await listProject(root));
  const discovered = discoverAutomations(projectFiles, { read: projectReader(root) });
  const errors: BuildDiagnostic[] = discovered.diagnostics.map((diagnostic) => ({
    message: diagnostic.message,
    ...(diagnostic.paths[0] ? { file: diagnostic.paths[0] } : {}),
  }));
  const automations = [...discovered.automations].sort((a, b) => a.entry.localeCompare(b.entry));
  // A project with no automation yet (a fresh scaffold without its starter, or every workflow removed)
  // builds into an empty build: nothing runs, and that is not a failure to show in red.
  if (automations.length > MAX_AUTOMATIONS)
    errors.push({
      message: `A build holds at most ${MAX_AUTOMATIONS} automations; this project has ${automations.length}.`,
    });
  if (discovered.queues.length > MAX_AUTOMATIONS)
    errors.push({
      message: `A build holds at most ${MAX_AUTOMATIONS} queues; this project has ${discovered.queues.length}.`,
    });

  const files: Record<string, string> = {};
  const sources: Record<string, string> = {};
  const imports: Record<string, string[]> = {};
  // Per workflow, the project files it imports as references (`ProjectBundle.projectFiles`), project-relative.
  const workflowProjectFiles: Record<string, string[]> = {};
  const agentImports: Record<string, string[]> = {};
  const agentProjectFiles: string[] = [];
  const entries: BuildArtifactManifest['automations'] = [];
  let bundle: BuildArtifactManifest['bundle'];
  const workflows = automations.filter((automation) => automation.kind === 'workflow');
  if (workflows.length > 0 && errors.length === 0) {
    options.signal?.throwIfAborted();
    try {
      const bundled = await bundleWorkflows(root, workflows, options);
      if ('errors' in bundled)
        errors.push(...bundled.errors.map((d) => located(root, d, d.file ?? PROJECT_CONFIG)));
      else {
        Object.assign(files, bundled.files);
        Object.assign(sources, bundled.sources);
        Object.assign(imports, bundled.imports);
        Object.assign(workflowProjectFiles, bundled.projectFiles);
        bundle = bundled.bundle;
        for (const w of workflows) {
          const file = `project/workflows/${w.name}/manifest.json`;
          entries.push({
            name: w.name,
            kind: 'workflow',
            ...(w.documentKind ? { documentKind: w.documentKind } : {}),
            path: w.entry,
            file,
            sha256: artifactSha256(files[file]!),
          });
        }
      }
    } catch (error) {
      errors.push(...diagnosticsOf(root, error, workflows[0]!.entry));
    }
  }
  let queues: VerificationQueueDefinition[] = [];
  if (discovered.queues.length > 0) {
    options.signal?.throwIfAborted();
    const compiled = await compileQueues(root, discovered.queues, options);
    queues = compiled.queues;
    errors.push(...compiled.errors);
  }
  // A review that names a queue the project does not have could never hand its task over.
  const queueNames = discovered.queues.map((queue) => queue.name);
  for (const w of workflows) {
    const file = files[`project/workflows/${w.name}/manifest.json`];
    for (const { step, queue } of file ? queueReferences(JSON.parse(file)) : [])
      if (!queueNames.includes(queue))
        errors.push({ message: unknownQueue(step, queue, queueNames), file: w.entry });
  }
  for (const automation of automations) {
    if (automation.kind === 'workflow') continue;
    options.signal?.throwIfAborted();
    let compiled: Awaited<ReturnType<typeof compileAgent>>;
    try {
      compiled = await compileAgent(root, automation, options);
    } catch (error) {
      errors.push(...diagnosticsOf(root, error, automation.entry));
      continue;
    }
    const { reviewQueue } = compiled;
    if (typeof reviewQueue === 'string' && !queueNames.includes(reviewQueue))
      errors.push({
        message: unknownReviewQueue(reviewQueue, queueNames),
        file: automation.entry,
      });
    agentImports[automation.name] = compiled.sourceFiles;
    agentProjectFiles.push(...compiled.projectFiles);
    const content = canonicalArtifactJson(compiled.artifact);
    const file = `agents/${automation.name}/agent.json`;
    files[file] = content;
    entries.push({
      name: automation.name,
      kind: automation.kind,
      path: automation.entry,
      file,
      sha256: artifactSha256(content),
    });
  }
  // The files workflows and agents import: each is checked where it is used, and stored with the build.
  for (const w of workflows) {
    for (const message of workflowSkillProblems(workflowProjectFiles[w.name] ?? []))
      errors.push({ message, file: w.entry });
    const file = `project/workflows/${w.name}/manifest.json`;
    if (!files[file]) continue;
    for (const message of projectFileProblems(JSON.parse(files[file]!), (path) =>
      readProjectText(root, path)
    ))
      errors.push({ message, file: w.entry });
  }
  const stored = projectFileEntries(
    root,
    importedProjectFiles([...Object.values(workflowProjectFiles).flat(), ...agentProjectFiles])
  );
  errors.push(...stored.errors);
  if (errors.length > 0) return { ok: false, errors };
  entries.sort((a, b) => a.path.localeCompare(b.path));
  const manifest = verifyBuildArtifact(
    {
      format: 4,
      compiler: options.compiler,
      source: { commit: options.sourceCommit },
      ...(bundle ? { bundle } : {}),
      automations: entries,
      ...(queues.length ? { queues } : {}),
    },
    files
  );
  return {
    ok: true,
    manifest,
    files,
    sources,
    imports,
    agentImports,
    projectFiles: stored.files,
  };
}
