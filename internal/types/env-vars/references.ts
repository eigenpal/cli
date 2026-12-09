import { isRecord } from '../core/is-record';
import { isSdkWorkflowDefinition } from '../workflow/sdk-definition';
/**
 * Static detection of `env.NAME` references in a workflow definition.
 *
 * One scanner serves the editor, the Variables page, promotion and the worker,
 * so they always agree on what a workflow needs. It matches Liquid paths
 * `env.NAME`, `env['NAME']` and `env["NAME"]` in every string of the
 * definition. A path that only ends in `env` (`steps.env.output`,
 * `input.env`) is not a reference. Runs load only the names found here, so a
 * name built at run time (`env[name]`) is not supported: write it out.
 */

/** The workflow-level part of a definition, when a reference sits outside any step. */
export const WORKFLOW_LEVEL = '(workflow)';

export interface EnvReference {
  name: string;
  /** Names of the steps that use it, or `WORKFLOW_LEVEL`, in definition order. */
  steps: string[];
}

const REFERENCE =
  /(?<![\w.\]$])env\s*(?:\.\s*([A-Z][A-Z0-9_]*)\b|\[\s*(['"])([A-Z][A-Z0-9_]*)\2\s*\])/g;

/** Variable names referenced in one string, in order of first use. */
export function envNamesIn(text: string): string[] {
  if (!text.includes('env')) return [];
  const names: string[] = [];
  for (const match of text.matchAll(REFERENCE)) {
    const name = match[1] ?? match[3];
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

/** Workflow and step fields that are prose, not templates. */
const SKIPPED_KEYS = new Set(['description']);

/**
 * Every variable a definition references, sorted by name, with the steps that
 * use it. `transform.script` function bodies and `transform.custom` bundles
 * are skipped: scripts receive variables through their `inputs`, code steps
 * through their declared `env`, and both are scanned.
 */
export function collectEnvReferences(definition: unknown): EnvReference[] {
  return collect(definition, envNamesIn);
}

/**
 * What a workflow needs defined, for the screens that list and flag variables:
 * {@link collectEnvReferences}, plus, for an SDK 1.0.0 definition
 * (`engine: 'sdk'`), the names its steps declare in `manifest.env`, which its
 * runs resolve (`sdkWorkflowEnvNames`) but which hold no `env.NAME` text. They
 * count at the workflow level, once each. Run-time readers keep using
 * {@link collectEnvReferences}: SDK runs pass the manifest names themselves.
 */
export function collectRequiredEnvReferences(definition: unknown): EnvReference[] {
  const references = collectEnvReferences(definition);
  const declared = sdkManifestEnv(definition);
  if (!declared.length) return references;
  const byName = new Map(references.map((reference) => [reference.name, reference]));
  for (const name of declared) {
    const existing = byName.get(name);
    if (!existing) byName.set(name, { name, steps: [WORKFLOW_LEVEL] });
    else if (!existing.steps.includes(WORKFLOW_LEVEL)) existing.steps.push(WORKFLOW_LEVEL);
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * An SDK manifest without its display copies: `outline`, `outputFields` and `evaluationCode` preview the selectors for Studio
 * (`{{ env.X }}` where a selector reads a variable), and a variable a step uses is already in `manifest.env`.
 * Scanning them would make that preview a requirement.
 */
function sdkManifestScanned(manifest: unknown): unknown {
  if (!isRecord(manifest)) return manifest;
  const {
    outline: _outline,
    outputFields: _outputFields,
    evaluationCode: _evaluationCode,
    ...rest
  } = manifest;
  return rest;
}

/** Names an SDK definition's manifest declares, as its runs read them (no name filter). */
function sdkManifestEnv(definition: unknown): string[] {
  if (!isSdkWorkflowDefinition(definition)) return [];
  const manifest: unknown = definition.manifest;
  if (!isRecord(manifest) || !Array.isArray(manifest.env)) return [];
  return [...new Set(manifest.env.filter((name): name is string => typeof name === 'string'))];
}

const LOWERCASE_REFERENCE = /(?<![\w.\]$])env\s*\.\s*([a-z_][A-Za-z0-9_]*)\b/g;

/**
 * `env.name` paths that are not uppercase. Variable names are, so these never
 * resolve; the editor points them out rather than letting them render empty.
 * Not a run failure: `env` can also be a loop variable (`{% for env in envs %}`).
 */
export function collectLowercaseEnvReferences(definition: unknown): EnvReference[] {
  return collect(definition, (text) =>
    text.includes('env')
      ? [...new Set([...text.matchAll(LOWERCASE_REFERENCE)].map((m) => m[1]!))]
      : []
  );
}

/** Keys whose arrays hold steps (`then`/`else`, loop bodies, defaults). */
const STEP_LIST_KEYS = new Set(['steps', 'then', 'else', 'default']);
/** Keys whose arrays hold containers of steps (`control.parallel`, `control.switch`). */
const BRANCH_LIST_KEYS = new Set(['branches', 'cases']);

function collect(definition: unknown, namesIn: (text: string) => string[]): EnvReference[] {
  const found = new Map<string, string[]>();
  const note = (name: string, step: string) => {
    const steps = found.get(name) ?? [];
    if (!steps.includes(step)) steps.push(step);
    found.set(name, steps);
  };

  /** Any value inside a step's configuration (or the workflow's own fields). */
  const visit = (value: unknown, owner: string): void => {
    if (typeof value === 'string') {
      for (const name of namesIn(value)) note(name, owner);
    } else if (Array.isArray(value)) {
      for (const item of value) visit(item, owner);
    } else if (value && typeof value === 'object') {
      for (const child of Object.values(value)) visit(child, owner);
    }
  };

  /** A step: its fields belong to it; nested step lists get their own owners. */
  const visitStep = (step: unknown): void => {
    if (!step || typeof step !== 'object' || Array.isArray(step)) return;
    const record = step as Record<string, unknown>;
    const name = typeof record.name === 'string' ? record.name : WORKFLOW_LEVEL;
    for (const [key, value] of Object.entries(record)) {
      if (key === 'name' || SKIPPED_KEYS.has(key)) continue;
      if (STEP_LIST_KEYS.has(key) && Array.isArray(value)) {
        value.forEach(visitStep);
      } else if (BRANCH_LIST_KEYS.has(key) && Array.isArray(value)) {
        for (const branch of value) visitContainer(branch, name);
      } else if (key === 'with' && record.type === 'transform.script' && isRecord(value)) {
        // Scripts get variables through their inputs; the function body is code.
        const { function: _code, ...config } = value;
        visit(config, name);
      } else if (key === 'with' && record.type === 'transform.custom' && isRecord(value)) {
        // Code steps declare their variables in `env`; the bundle is code,
        // including npm packages that read their own process.env defaults.
        const { bundle: _code, ...config } = value;
        visit(config, name);
      } else {
        visit(value, name);
      }
    }
  };

  /** A parallel branch or switch case: its `steps` are steps, the rest belongs to the parent. */
  const visitContainer = (container: unknown, owner: string): void => {
    if (!isRecord(container)) return;
    for (const [key, value] of Object.entries(container)) {
      if (key === 'steps' && Array.isArray(value)) value.forEach(visitStep);
      else if (!SKIPPED_KEYS.has(key) && key !== 'name') visit(value, owner);
    }
  };

  if (isRecord(definition)) {
    for (const [key, value] of Object.entries(definition)) {
      // `bundles` is compiled code, like a code step's `bundle`.
      if (key === 'name' || key === 'bundles' || SKIPPED_KEYS.has(key)) continue;
      if (key === 'steps' && Array.isArray(value)) value.forEach(visitStep);
      else if (key === 'manifest' && isSdkWorkflowDefinition(definition))
        visit(sdkManifestScanned(value), WORKFLOW_LEVEL);
      else visit(value, WORKFLOW_LEVEL);
    }
  }
  return [...found.entries()]
    .map(([name, steps]) => ({ name, steps }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Just the names, sorted. */
export function referencedEnvNames(definition: unknown): string[] {
  return collectEnvReferences(definition).map((reference) => reference.name);
}
