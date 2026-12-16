import { inputPropertyToJsonSchema } from '../validation/input';
import type { WorkflowInputDef } from './workflow';

/**
 * Maps one declared workflow input to a JSON Schema fragment for AJV. File
 * handling is the only divergence from the run-start validator's converter:
 * here a file arrives as a string id (external source) or a resolved
 * descriptor object, so its shape stays unconstrained — `file` is not a JSON
 * Schema type, and constraining it would make ajv.compile throw or reject
 * valid file values. Every data type delegates to the shared converter so the
 * child-run contract and run-start validation cannot drift.
 */
function inputToJsonSchema(input: WorkflowInputDef): Record<string, unknown> {
  if (input.type === 'file') return {};
  if (input.type === 'array' && (!input.items?.type || input.items.type === 'file')) {
    // Array-of-file (or itemless array) mirrors the scalar `file` case: leave
    // the items unconstrained.
    return { type: 'array' };
  }
  return inputPropertyToJsonSchema(input);
}

/**
 * JSON Schema (AJV-ready) for the object a workflow accepts as input. Inputs with
 * `required !== false` are required; unknown keys are rejected.
 */
export function buildWorkflowInputsJsonSchema(
  inputs: WorkflowInputDef[] | undefined
): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const input of inputs ?? []) {
    properties[input.name] = inputToJsonSchema(input);
    if (input.required !== false) required.push(input.name);
  }
  return { type: 'object', additionalProperties: false, required, properties };
}

/**
 * Whether a declared workflow input accepts a value of the given base JSON type.
 * Used for build-time type checking of the expressions mapped to an
 * invoke-workflow step's inputs. `resolvedType` is the base JSON type a mapped
 * expression resolves to ('string' | 'number' | 'integer' | 'boolean' | 'array'
 * | 'object'); 'unknown'/'null' are treated as compatible because the value
 * cannot be disproven statically. Mirrors `inputToJsonSchema` above so the
 * build-time check and the runtime AJV check agree.
 */
export function workflowInputAcceptsType(
  inputType: WorkflowInputDef['type'] | undefined,
  resolvedType: string
): boolean {
  if (resolvedType === 'unknown' || resolvedType === 'null') return true;
  switch (inputType) {
    case 'string':
    case 'enum':
      return resolvedType === 'string';
    case 'number':
    case 'integer':
      // Liquid resolves numeric literals/paths to 'number'; accept either.
      return resolvedType === 'number' || resolvedType === 'integer';
    case 'boolean':
      return resolvedType === 'boolean';
    case 'array':
      return resolvedType === 'array';
    case 'file':
      // A file input must reference a file, not an arbitrary scalar. A file
      // reference types as 'file'; a resolved descriptor as 'object'; an
      // array-of-files element as 'array'. This rejects bare literals like
      // "xd" (which resolve to 'string') that are clearly not file references.
      return resolvedType === 'file' || resolvedType === 'object' || resolvedType === 'array';
    // Objects stay permissive at build time even when the target declares
    // nested `properties` — a mapped expression's nested shape is not reliably
    // derivable statically, so the runtime AJV check (which does enforce the
    // declared shape) is deliberately stricter than this gate.
    case 'object':
    default:
      return true;
  }
}

/**
 * JSON Schema (AJV-ready) for a workflow's runtime result. The `output:`
 * declaration is a map of key -> template expression; the rendered result is an
 * object with exactly those keys. We validate shape (required keys, no extras),
 * not per-field value types, because Liquid expression types are not reliably
 * derivable at runtime. Returns undefined when no output is declared.
 */
export function buildWorkflowOutputContractSchema(
  output: Record<string, string> | string | undefined
): Record<string, unknown> | undefined {
  // Passthrough output (a single expression) has no enumerable required keys,
  // so there is no key-shape contract to enforce; the resolved value is whatever
  // the expression yields. Skip shape validation in that case.
  if (typeof output === 'string') return undefined;
  const keys = Object.keys(output ?? {});
  if (keys.length === 0) return undefined;
  const properties: Record<string, unknown> = {};
  for (const key of keys) properties[key] = {};
  return { type: 'object', additionalProperties: false, required: keys, properties };
}

/** Whether a workflow declares any output (named fields or a passthrough expression). */
export function hasDeclaredOutput(output: Record<string, string> | string | undefined): boolean {
  if (typeof output === 'string') return output.trim().length > 0;
  return !!output && Object.keys(output).length > 0;
}

export type InvokeExecutionMode = 'inline' | 'child';

export interface InvokeWorkflowTargetRef {
  /** Workflow name or `wf_` id as authored in the step config. */
  ref: string;
  mode: InvokeExecutionMode;
  /** Version selector from `workflows.<ref>@<version>`; `latest` when the target sets none. */
  version: string;
  stepName?: string;
}

/** Liquid targets are resolved at execution time, not as literal workflow names. */
export function isDynamicWorkflowRef(ref: string): boolean {
  return ref.includes('{{') || ref.includes('{%');
}

/**
 * Whether an invoke target is an id the server minted for a workflow, told by its exact form: `wf_` and the
 * 21 characters of a minted id, or the 40 hex digits of a draft's. A folder may be called `wf_notes`, so a name
 * that only starts with `wf_` is a name. Every place that tells an id from a name uses this one function (the
 * SDK's engine and the CLI mirror it; `isAutomationIdRef` is the union).
 */
export function isWorkflowIdRef(ref: string): boolean {
  return /^wf_(?:[A-Za-z0-9_-]{21}|[0-9a-f]{40})$/.test(ref);
}

/** Whether an invoke target is an agent id, by its exact form: `agent_` and 21 letters and digits, or `awf_` and 21 characters (an agent made before 1.1). */
export function isAgentIdRef(ref: string): boolean {
  return /^(?:agent_[A-Za-z0-9]{21}|awf_[A-Za-z0-9_-]{21})$/.test(ref);
}

/** Whether `ref` is the id of a workflow or an agent, never a name. */
export function isAutomationIdRef(ref: string): boolean {
  return isWorkflowIdRef(ref) || isAgentIdRef(ref);
}

/** Resolve `execution` from step `with` config: agents always run as a child; workflows default to `inline`. */
export function getInvokeExecutionMode(
  withConfig: Record<string, unknown> | undefined
): InvokeExecutionMode {
  if (parseInvokeTarget(withConfig?.target)?.kind === 'agent') return 'child';
  return withConfig?.execution === 'child' ? 'child' : 'inline';
}

/** What an `action.invoke` step runs. */
export type InvokeTargetKind = 'workflow' | 'agent';

export interface InvokeTarget {
  kind: InvokeTargetKind;
  /** Workflows: name or `wf_` id. Agents: slug. May be a template. */
  ref: string;
  /** `@<version>` after the ref, when given. */
  version?: string;
}

/**
 * Parse an invoke `target`: `workflows.<ref>` or `agents.<slug>[@<version>]`.
 * The prefix must be literal; the ref may be a template. A version is the
 * text after the last `@` outside a template. Undefined when malformed.
 */
export function parseInvokeTarget(target: unknown): InvokeTarget | undefined {
  if (typeof target !== 'string') return undefined;
  const match = /^(workflows|agents)\.([\s\S]+)$/.exec(target.trim());
  if (!match) return undefined;
  const kind: InvokeTargetKind = match[1] === 'agents' ? 'agent' : 'workflow';
  let ref = match[2]!;
  let version: string | undefined;
  const at = ref.lastIndexOf('@');
  if (at > 0 && !ref.slice(at).includes('}}') && !ref.slice(at).includes('%}')) {
    version = ref.slice(at + 1);
    ref = ref.slice(0, at);
    if (!version) return undefined;
  }
  if (!ref) return undefined;
  return version === undefined ? { kind, ref } : { kind, ref, version };
}

/**
 * Headers the worker sends to the run API to start an invoke step's child
 * run: `<parent run id>:<encoded step scope>`, and an optional lower model-turn
 * limit for an agent. Accepted only from the invoke key bound to that run.
 */
export const INVOKE_PARENT_HEADER = 'x-eigenpal-invoke-parent';
export const INVOKE_MAX_TURNS_HEADER = 'x-eigenpal-invoke-max-turns';

/** The `target` string for a workflow reference (name or `wf_` id). */
export function workflowInvokeTarget(ref: string): string {
  return `workflows.${ref}`;
}

/**
 * Whether an invoke step calls an agent, by the target's prefix alone, so a
 * step whose agent is not picked yet (`agents.`) still counts as an agent step.
 */
export function isAgentInvokeConfig(withConfig: Record<string, unknown> | undefined): boolean {
  const target = withConfig?.target;
  return typeof target === 'string' && target.trim().startsWith('agents.');
}

/**
 * Version selector a workflow invoke step asks for (`workflows.<ref>@<version>`),
 * `latest` when the target names none. Same grammar as run targets: `latest`,
 * `1.2.3`, a range such as `^1`, or a version id.
 */
export function getInvokeWorkflowVersion(withConfig: Record<string, unknown> | undefined): string {
  const target = parseInvokeTarget(withConfig?.target);
  const version = target?.kind === 'workflow' ? target.version?.trim() : undefined;
  return version ? version : 'latest';
}

/**
 * Find the pinned inline snapshot for an invoke step: same workflow (id or
 * name) and same version selector. Snapshots without `version` (including
 * ones stored before steps could pin a version) are the `latest` entry.
 */
export function findInlineSnapshot<
  T extends { workflowId: string; name?: string; version?: string },
>(snapshots: readonly T[], ref: string, version: string): T | undefined {
  return snapshots.find(
    (s) => (s.workflowId === ref || s.name === ref) && (s.version ?? 'latest') === version
  );
}

/** The workflow reference (name or `wf_` id) an invoke step targets; undefined for agents. */
export function getInvokeWorkflowRef(
  withConfig: Record<string, unknown> | undefined
): string | undefined {
  const target = parseInvokeTarget(withConfig?.target);
  return target?.kind === 'workflow' ? target.ref : undefined;
}

/** The agent an invoke step targets; undefined for workflow targets. */
export function getInvokeAgentTarget(
  withConfig: Record<string, unknown> | undefined
): { slug: string; version?: string } | undefined {
  const target = parseInvokeTarget(withConfig?.target);
  if (target?.kind !== 'agent') return undefined;
  return target.version === undefined
    ? { slug: target.ref }
    : { slug: target.ref, version: target.version };
}

/**
 * Upgrade a step written before `action.invoke` replaced
 * `action.invoke-workflow` (`workflow` / `workflowId` -> `target`). Other
 * steps are returned unchanged. Used by the YAML upgrade pipeline and the
 * stored-definition migration.
 */
export function upgradeLegacyInvokeStep<T extends Record<string, unknown>>(step: T): T {
  if (step.type !== 'action.invoke-workflow') return step;
  const withConfig = { ...((step.with ?? {}) as Record<string, unknown>) };
  const ref =
    (typeof withConfig.workflow === 'string' && withConfig.workflow) ||
    (typeof withConfig.workflowId === 'string' && withConfig.workflowId) ||
    undefined;
  const version =
    typeof withConfig.version === 'string' && withConfig.version.trim()
      ? withConfig.version.trim()
      : undefined;
  delete withConfig.workflow;
  delete withConfig.workflowId;
  delete withConfig.version;
  const target = ref
    ? workflowInvokeTarget(version && version !== 'latest' ? `${ref}@${version}` : ref)
    : undefined;
  return {
    ...step,
    type: 'action.invoke',
    with: target ? { target, ...withConfig } : withConfig,
  };
}

/**
 * Upgrade every legacy invoke step anywhere in a stored definition (nested
 * containers included). For runs whose snapshot was written by an app older
 * than the stored-definition migration. Returns the input when nothing changed.
 */
export function upgradeLegacyInvokeSteps<T>(value: T): T {
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => {
      const upgraded = upgradeLegacyInvokeSteps(item);
      if (upgraded !== item) changed = true;
      return upgraded;
    });
    return (changed ? next : value) as T;
  }
  if (!value || typeof value !== 'object') return value;
  let changed = false;
  const entries = Object.entries(value as Record<string, unknown>).map(([key, item]) => {
    const upgraded = upgradeLegacyInvokeSteps(item);
    if (upgraded !== item) changed = true;
    return [key, upgraded] as const;
  });
  const record = changed ? Object.fromEntries(entries) : (value as Record<string, unknown>);
  const upgraded = upgradeLegacyInvokeStep(record);
  return (upgraded === record && !changed ? value : upgraded) as T;
}

interface StepLike {
  type?: unknown;
  with?: { target?: unknown; execution?: unknown } | undefined;
  [key: string]: unknown;
}

/** Yields every step in a definition, descending into nested control containers. */
function* iterateSteps(steps: unknown): Iterable<StepLike> {
  if (!Array.isArray(steps)) return;
  for (const raw of steps) {
    if (!raw || typeof raw !== 'object') continue;
    const step = raw as StepLike;
    yield step;
    for (const value of Object.values(step)) {
      if (!Array.isArray(value)) continue;
      for (const item of value) {
        if (!item || typeof item !== 'object') continue;
        const obj = item as Record<string, unknown>;
        // Nested step arrays (control.if then/else, control.foreach steps, etc.)
        if ('type' in obj) {
          yield* iterateSteps([obj]);
        } else if (Array.isArray(obj.steps)) {
          // Branch wrappers (control.parallel branches: [{ steps: [...] }]).
          yield* iterateSteps(obj.steps);
        }
      }
    }
  }
}

/** Whether any step in the definition is `control.human_review`, including nested containers. */
export function definitionContainsHumanReview(
  definition: { steps?: unknown[] } | undefined
): boolean {
  for (const step of iterateSteps(definition?.steps)) {
    if (step.type === 'control.human_review') return true;
  }
  return false;
}

/** Every workflow invoke target reference (name or id) with its execution mode. Agent targets are skipped. */
export function collectInvokeWorkflowTargets(
  definition: { steps?: unknown[] } | undefined
): InvokeWorkflowTargetRef[] {
  const seen = new Set<string>();
  const targets: InvokeWorkflowTargetRef[] = [];
  for (const step of iterateSteps(definition?.steps)) {
    if (step.type !== 'action.invoke') continue;
    const withConfig = step.with as Record<string, unknown> | undefined;
    const ref = getInvokeWorkflowRef(withConfig);
    if (!ref) continue;
    const version = getInvokeWorkflowVersion(withConfig);
    const key = `${getInvokeExecutionMode(withConfig)}:${ref}@${version}`;
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push({
      ref,
      mode: getInvokeExecutionMode(withConfig),
      version,
      stepName: typeof step.name === 'string' ? step.name : undefined,
    });
  }
  return targets;
}

/** Unique `wf_` ids referenced by action.invoke steps (child gate batch lookup). */
export function collectInvokeWorkflowTargetIds(
  definition: { steps?: unknown[] } | undefined
): string[] {
  const ids = new Set<string>();
  for (const { ref } of collectInvokeWorkflowTargets(definition)) {
    if (isWorkflowIdRef(ref)) ids.add(ref);
  }
  return [...ids];
}

/** Unique workflow names referenced by inline/child invoke steps (tenant name lookup). */
export function collectInvokeWorkflowTargetNames(
  definition: { steps?: unknown[] } | undefined
): string[] {
  const names = new Set<string>();
  for (const { ref } of collectInvokeWorkflowTargets(definition)) {
    if (!isWorkflowIdRef(ref)) names.add(ref);
  }
  return [...names];
}
