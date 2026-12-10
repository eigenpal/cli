/**
 * The local build of a project's SDK 1.0.0 workflows, for the commands that read a workflow without running it
 * (`ls`, `describe`, the input flags of `run`, `dev`, `eval`): one bundle for the project, and what `describe()`
 * gives for every workflow (its manifest). The server build stores the same manifests (`project/workflows/<name>/manifest.json`).
 *
 * Nothing runs locally (spec B.9): a run of local source uploads the working tree as a draft and the server
 * builds and runs it (`prepareDevRun`).
 */
import { bundleProject, isInside, type Finding } from '@eigenpal/project-compiler';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import type { RepoContext } from './local-automations';
import { bundleOptions } from './workflow-source';

/** What `workflow.describe()` gives (spec B.7); the SDK's `Manifest`, read structurally. */
export interface WorkflowManifest {
  schemaVersion?: 1;
  /** The workflow's name: its folder's name. */
  name?: string;
  description?: string;
  /** JSON Schema of the input. */
  inputSchema: unknown;
  /** JSON Schema of the declared output. */
  outputSchema?: unknown;
  /** The provider id for ai steps that pick none. */
  model?: string;
  triggers?: Record<string, unknown>;
  /** The variables the workflow's steps declare in `env`. */
  env?: string[];
  outline?: OutlineNode[];
  /** The evaluator plan (`.defineEvaluator()` ... `.defineEvalPass()`), the shape an agent compiles to. */
  evaluation?: {
    evaluators: Record<string, { kind: string; judgedOnly?: string[] }>;
    pass:
      | { kind: 'callback' }
      | { kind: 'weighted'; weights: Record<string, number>; threshold: number };
  };
}

/** One step or block of a manifest's outline. */
export interface OutlineNode {
  id: string;
  kind?: string;
  type?: string;
  description?: string;
  target?: string;
  groups?: { label: string; nodes: OutlineNode[] }[];
}

export interface LocalWorkflowBuild {
  /** Manifests by workflow name. */
  manifests: Map<string, WorkflowManifest>;
  /** Why a workflow did not build, by name: `eigenpal check` findings or the bundler's message. */
  errors: Map<string, string>;
  /** Repository-relative files the bundle was built from. */
  files: string[];
  /** Per workflow, the repository-relative files it reaches through its imports (itself included). */
  filesOf: Map<string, string[]>;
}

const formatFindings = (findings: Finding[]) =>
  findings.map((f) => `${f.line ? `line ${f.line}: ` : ''}${f.message}`).join('\n');

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function bundle(
  repo: RepoContext,
  workflows: Record<string, string>
): Promise<LocalWorkflowBuild> {
  const out = await mkdtemp(join(tmpdir(), 'eigenpal-local-build-'));
  try {
    const built = await bundleProject(repo.root, {
      outDir: out,
      workflows,
      // Not every agent: then the files a workflow is built from are what it imports, and an edit of an agent
      // it does not import leaves it alone. An imported agent is still named by its folder: bundleProject
      // names every agent a workflow imports.
      agents: {},
      compile: bundleOptions(),
    });
    const errors = new Map(
      Object.entries(built.skipped).map(([name, findings]) => [name, formatFindings(findings)])
    );
    return {
      manifests: new Map(
        Object.entries(built.manifests).map(([name, m]) => [name, m as WorkflowManifest])
      ),
      errors,
      files: built.inputs
        .filter((path) => isInside(repo.root, path))
        .map((path) => relative(repo.root, path)),
      filesOf: new Map(
        Object.entries(built.reached ?? {}).map(([name, paths]) => [
          name,
          paths
            .filter((path) => isInside(repo.root, path))
            .map((path) => relative(repo.root, path)),
        ])
      ),
    };
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}

/**
 * Build the named workflows (default: every workflow of the repository). One bundle for all of them; when it
 * fails (one workflow does not bundle or load), each is built alone so the error lands on the one at fault.
 */
export async function buildLocalWorkflows(
  repo: RepoContext,
  names?: readonly string[]
): Promise<LocalWorkflowBuild> {
  const built = await buildEach(repo, names);
  for (const [name, error] of built.errors) built.errors.set(name, locateError(repo, name, error));
  return built;
}

/**
 * A describe() error names no file: point it at the workflow's entry and the
 * line it is about (`payments/payment-review/workflow.ts:46: ...`).
 */
function locateError(repo: RepoContext, name: string, error: string): string {
  if (!/must end with defineEvalPass/.test(error) || /^line \d+:/.test(error)) return error;
  const entry = repo.automations.find((a) => a.kind === 'workflow' && a.name === name)?.entry;
  if (!entry) return error;
  let line = 0;
  try {
    readFileSync(join(repo.root, entry), 'utf8')
      .split('\n')
      .forEach((text, i) => {
        if (text.includes('.defineEvaluator(')) line = i + 1;
      });
  } catch {
    return error;
  }
  return `${entry}${line ? `:${line}` : ''}: ${error}`;
}

async function buildEach(
  repo: RepoContext,
  names?: readonly string[]
): Promise<LocalWorkflowBuild> {
  const workflows = Object.fromEntries(
    repo.automations
      .filter((a) => a.kind === 'workflow' && (!names || names.includes(a.name)))
      .map((a) => [a.name, join(repo.root, a.entry)])
  );
  const all = Object.keys(workflows);
  if (all.length === 0)
    return { manifests: new Map(), errors: new Map(), files: [], filesOf: new Map() };
  try {
    return await bundle(repo, workflows);
  } catch (error) {
    if (all.length === 1)
      return {
        manifests: new Map(),
        errors: new Map([[all[0]!, message(error)]]),
        files: [],
        filesOf: new Map(),
      };
  }
  const result: LocalWorkflowBuild = {
    manifests: new Map(),
    errors: new Map(),
    files: [],
    filesOf: new Map(),
  };
  for (const name of all) {
    const one = await buildEach(repo, [name]);
    for (const [key, value] of one.manifests) result.manifests.set(key, value);
    for (const [key, value] of one.errors) result.errors.set(key, value);
    for (const [key, value] of one.filesOf) result.filesOf.set(key, value);
    result.files.push(...one.files.filter((file) => !result.files.includes(file)));
  }
  return result;
}

/** The workflows of this project a manifest's outline invokes, by folder name, in every nested block. */
export function invokedWorkflows(manifest: WorkflowManifest): string[] {
  const found = new Set<string>();
  const walk = (nodes: readonly OutlineNode[] | undefined) => {
    for (const node of nodes ?? []) {
      // Not an agent, an inline workflow (`(name)`) or another project's workflow (`project/name`).
      if (
        node.kind === 'invoke' &&
        typeof node.target === 'string' &&
        !node.target.startsWith('agents.') &&
        !node.target.startsWith('(') &&
        !node.target.includes('/')
      )
        found.add(node.target.split('@')[0]!);
      for (const group of node.groups ?? []) walk(group.nodes);
    }
  };
  walk(manifest.outline);
  return [...found].sort();
}

/** The agents a manifest's outline invokes (`agents.<slug>`), in every nested block. */
export function invokedAgents(manifest: WorkflowManifest): string[] {
  const found = new Set<string>();
  const walk = (nodes: readonly OutlineNode[] | undefined) => {
    for (const node of nodes ?? []) {
      if (node.kind === 'invoke' && typeof node.target === 'string') {
        const match = /^agents\.([^@]+)/.exec(node.target);
        if (match) found.add(match[1]!);
      }
      for (const group of node.groups ?? []) walk(group.nodes);
    }
  };
  walk(manifest.outline);
  return [...found].sort();
}
