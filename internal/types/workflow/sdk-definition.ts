/**
 * The stored definition of a workflow written with SDK 1.0.0 (spec E.1). A workflow version and every run of
 * it hold this object where a YAML workflow holds its definition: the manifest (what `workflow.describe()`
 * gives: its format, name, description, input and output schemas, triggers, the variables its steps declare,
 * the outline) and the project's bundle, by hash. The bundle is what runs; the manifest is the index the
 * platform reads (triggers, input validation, the run view).
 *
 * The bundle travels inline (`bundles`) from the build and is stored once per organization by hash like any
 * workflow code (`externalizeWorkflowCode`: `bundles` becomes `bundleRefs`); every workflow of one build
 * points at the same bundle.
 */
import { z } from 'zod';
import type { EvalConfigYaml, EvaluatorConfig } from '../eval/evaluator-config';
import { CompiledEvaluationSchema } from '../git-source/agent-definition';
import {
  manifestPropertyOrder,
  orderedPropertyNames,
  propertyOrderOf,
  withPropertyOrder,
} from './schema-order';
import { engineWebhookOptions } from './webhook-trigger';
import type { WorkflowInputDef, WorkflowInputProperty } from './workflow';

export const SDK_ENGINE = 'sdk' as const;

export const SdkWorkflowManifestSchema = z
  .object({
    /** The manifest's format (SDK `Manifest.schemaVersion`). */
    schemaVersion: z.literal(1),
    /** The workflow's name: its folder's name. */
    name: z.string().min(1),
    description: z.string().optional(),
    inputSchema: z.record(z.string(), z.unknown()).optional(),
    outputSchema: z.record(z.string(), z.unknown()).optional(),
    /** The provider id for ai steps that pick none (`createWorkflow({ model })`). */
    model: z.string().optional(),
    triggers: z.record(z.string(), z.unknown()).optional(),
    env: z.array(z.string()).optional(),
    outline: z.array(z.unknown()).optional(),
    /** What `.output()` returns, each field with what it reads; for display (SDK `Manifest.outputFields`). */
    outputFields: z.record(z.string(), z.string()).optional(),
  })
  .passthrough();
export type SdkWorkflowManifest = z.infer<typeof SdkWorkflowManifestSchema>;

export const SdkWorkflowDefinitionSchema = z
  .object({
    engine: z.literal(SDK_ENGINE),
    /** The SDK version that built the bundle. */
    sdkVersion: z.string().min(1),
    /** The workflow's id in its project (its folder under `workflows/`). */
    name: z.string().min(1),
    description: z.string().optional(),
    manifest: SdkWorkflowManifestSchema,
    /** SHA-256 of the project bundle that runs this workflow. */
    bundle: z.string().regex(/^[a-f0-9]{64}$/),
    bundles: z.record(z.string(), z.string()).optional(),
    bundleRefs: z.record(z.string(), z.object({ bytes: z.number() }).passthrough()).optional(),
    /** The build it came from (`project_builds.id`), when a server build made it. */
    projectBuildId: z.string().optional(),
    /**
     * The models the project names for the environment the build is for (eigenpal.config.ts `models`
     * with `environments.<env>.models` over it). Pins: an AI step without its own model runs
     * `default`, a judge without one `judge`, a parse step without a provider `ocr`; a pinned model the
     * installation does not offer fails the run.
     */
    projectModels: z
      .object({
        default: z.string().optional(),
        judge: z.string().optional(),
        ocr: z.string().optional(),
      })
      .optional(),
  })
  .passthrough();
export type SdkWorkflowDefinition = z.infer<typeof SdkWorkflowDefinitionSchema>;

/**
 * Today's trigger methods of an SDK workflow, projected from its manifest at the edge, so every reader of
 * `triggerMethods` (trigger rows, the webhook endpoint, the email router) treats it as it treats a YAML
 * workflow. API and dashboard runs carry the input schema.
 */
export function sdkTriggerMethods(manifest: SdkWorkflowManifest): Array<Record<string, unknown>> {
  const t = (manifest.triggers ?? {}) as {
    manual?: boolean;
    api?: boolean;
    email?: true | { allowlist?: { domains?: string[]; emails?: string[] } };
    webhook?: Record<string, unknown>;
  };
  const inputSchema = manifest.inputSchema ? { inputSchema: manifest.inputSchema } : {};
  return [
    ...(t.api !== false ? [{ type: 'api', ...inputSchema }] : []),
    { type: 'manual', ...(t.manual === false ? { enabled: false } : {}), ...inputSchema },
    ...(t.email
      ? [{ type: 'email', ...(t.email === true ? {} : { whitelist: t.email.allowlist }) }]
      : []),
    ...(t.webhook ? [{ ...engineWebhookOptions(t.webhook), type: 'webhook' }] : []),
  ];
}

/** Stands where the stored shape wants a script: a custom evaluator's code stays in the workflow's bundle. */
const CODE_EVALUATOR_SCRIPT = `function scoreScript(expected: unknown, actual: unknown): number {
  // This evaluator is written in the workflow code (.defineEvaluator in workflow.ts) and runs from there.
  throw new Error('This evaluator runs from the workflow code');
}
`;

/**
 * The manifest's evaluator plan in the shape of the stored `evaluation`, which Studio, the public evaluators
 * read and the dashboards use: names, types, weights, the pass mark and what a built-in evaluator declares.
 * Left out, because the plan does not hold it: descriptions, the code of selectors and custom scores, and a
 * callback pass rule (every evaluator then weighs 1 and there is no pass mark). A projection for readers
 * only: the worker scores `manifest.evaluation`. Undefined without a plan.
 */
export function sdkStoredEvaluation(manifest: SdkWorkflowManifest): EvalConfigYaml | undefined {
  const plan = CompiledEvaluationSchema.safeParse(manifest.evaluation);
  if (!plan.success) return undefined;
  const { evaluators, pass } = plan.data;
  return {
    evaluators: Object.entries(evaluators).map(([name, evaluator]) => {
      const base = { name, weight: pass.kind === 'weighted' ? (pass.weights[name] ?? 0) : 1 };
      return (
        evaluator.kind === 'exact_diff'
          ? { ...base, type: 'exact-diff', config: evaluator.options ?? {} }
          : evaluator.kind === 'llm_judge'
            ? {
                ...base,
                type: 'llm-judge',
                config: {
                  promptExtension: evaluator.prompt,
                  ...(evaluator.model ? { model: evaluator.model } : {}),
                },
              }
            : { ...base, type: 'custom-script', config: { function: CODE_EVALUATOR_SCRIPT } }
      ) as EvaluatorConfig;
    }),
    ...(pass.kind === 'weighted' ? { passThreshold: pass.threshold } : {}),
  };
}

/** The stored definition of one workflow of a build: its manifest, the project bundle, the triggers. */
export function sdkWorkflowDefinition(input: {
  manifest: SdkWorkflowManifest;
  sdkVersion: string;
  bundle: { sha256: string; code?: string };
  projectBuildId?: string;
  projectModels?: { default?: string; judge?: string; ocr?: string } | null;
}): SdkWorkflowDefinition {
  const { manifest } = input;
  const evaluation = sdkStoredEvaluation(manifest);
  // Stored as jsonb, which sorts object keys by length: keep the declared order of the inputs and outputs
  // beside the manifest (which stays exactly what the build described).
  // A build records the declared order in the manifest, whose own keys canonical JSON sorted.
  const inputOrder =
    manifestPropertyOrder(manifest, 'inputSchema') ?? propertyOrderOf(manifest.inputSchema);
  const outputOrder =
    manifestPropertyOrder(manifest, 'outputSchema') ?? propertyOrderOf(manifest.outputSchema);
  return {
    engine: SDK_ENGINE,
    sdkVersion: input.sdkVersion,
    name: manifest.name,
    ...(manifest.description ? { description: manifest.description } : {}),
    // Readers of today's definitions: the version label, enabled, triggers, evaluators. The evaluator plan
    // that scores is the manifest's (`manifest.evaluation`, the shape agents compile to).
    ...(evaluation ? { evaluation } : {}),
    version: '1.0.0',
    enabled: (manifest as { enabled?: boolean }).enabled !== false,
    triggerMethods: sdkTriggerMethods(manifest),
    steps: [],
    manifest,
    ...(inputOrder || outputOrder
      ? {
          propertyOrder: {
            ...(inputOrder ? { inputSchema: inputOrder } : {}),
            ...(outputOrder ? { outputSchema: outputOrder } : {}),
          },
        }
      : {}),
    bundle: input.bundle.sha256,
    ...(input.bundle.code !== undefined
      ? { bundles: { [input.bundle.sha256]: input.bundle.code } }
      : {}),
    ...(input.projectBuildId ? { projectBuildId: input.projectBuildId } : {}),
    ...(input.projectModels && Object.keys(input.projectModels).length
      ? { projectModels: input.projectModels }
      : {}),
  };
}

/**
 * An SDK workflow's input or output schema with its declared property order on every object schema
 * (`x-eigenpal-order`), for readers that list fields: forms, the canvas, JSON views.
 */
export function sdkOrderedSchema(
  definition: SdkWorkflowDefinition,
  which: 'inputSchema' | 'outputSchema'
): Record<string, unknown> | undefined {
  const schema = definition.manifest?.[which];
  if (!schema) return undefined;
  const order = (definition as { propertyOrder?: Record<string, unknown> }).propertyOrder?.[which];
  return withPropertyOrder(schema, order);
}

/** Is this stored definition an SDK 1.0.0 workflow (and not a YAML one)? */
export function isSdkWorkflowDefinition(definition: unknown): definition is SdkWorkflowDefinition {
  return (
    !!definition &&
    typeof definition === 'object' &&
    (definition as { engine?: unknown }).engine === SDK_ENGINE
  );
}

type JsonSchemaNode = Record<string, unknown> & {
  type?: unknown;
  enum?: unknown;
  const?: unknown;
  anyOf?: unknown;
  oneOf?: unknown;
  items?: JsonSchemaNode;
  properties?: Record<string, JsonSchemaNode>;
  required?: unknown;
};

/** The type of one manifest input property, in the words of a stored input. */
function manifestInputShape(node: JsonSchemaNode): Omit<WorkflowInputProperty, 'name'> {
  // zod's `.nullable()`: `anyOf: [X, { type: 'null' }]`, or `type: ['string', 'null']`.
  const union = (node.anyOf ?? node.oneOf) as JsonSchemaNode[] | undefined;
  if (Array.isArray(union)) {
    const rest = union.filter((variant) => variant?.type !== 'null');
    if (rest.length === 1 && rest.length < union.length)
      return { ...manifestInputShape(rest[0]!), nullable: true };
  }
  // `file()` has no JSON Schema type, only this mark.
  if (node['x-eigenpal-type'] === 'file') return { type: 'file' };
  const types = Array.isArray(node.type) ? node.type : node.type ? [node.type] : [];
  const nonNull = types.filter((type) => type !== 'null');
  const nullable = nonNull.length < types.length ? { nullable: true } : {};
  const type = nonNull.length === 1 ? String(nonNull[0]) : 'object';
  const options = Array.isArray(node.enum)
    ? node.enum.filter((value) => value !== null)
    : node.const !== undefined
      ? [node.const]
      : [];
  if (options.length > 0 && options.every((value) => typeof value === 'string'))
    return { type: 'enum', values: options as string[], ...nullable };
  if (type === 'array') {
    if (!node.items) return { type, ...nullable };
    const { type: itemType, values, properties } = manifestInputShape(node.items);
    return {
      type,
      items: {
        type: itemType,
        ...(values ? { values } : {}),
        ...(properties ? { properties } : {}),
      },
      ...nullable,
    };
  }
  if (type === 'object' && node.properties)
    return { type, properties: manifestInputProperties(node), ...nullable };
  return { type, ...nullable };
}

function manifestInputProperties(schema: JsonSchemaNode) {
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  return orderedPropertyNames(schema)
    .map((name) => [name, schema.properties![name]!] as const)
    .map(([name, node]) => ({
      name,
      ...manifestInputShape(node),
      required: required.has(name),
      ...(typeof node.description === 'string' ? { description: node.description } : {}),
    }));
}

/**
 * The inputs of a stored definition, for readers that build a form or document a workflow: the one place
 * that knows where they are. A YAML definition lists them in `inputs`. An SDK workflow declares them as
 * JSON Schema in `manifest.inputSchema`, which stays what runs are validated against; this is a projection of it
 * for display, never to be stored or validated with (it drops limits and unions). A `file({ source })` reads
 * as a plain file: nothing resolves a source for an SDK run, so an upload is what works.
 */
export function workflowInputsOf(definition: unknown): WorkflowInputDef[] {
  const stored = (definition as { inputs?: WorkflowInputDef[] } | null | undefined)?.inputs;
  if (stored?.length || !isSdkWorkflowDefinition(definition)) return stored ?? [];
  const schema = (sdkOrderedSchema(definition, 'inputSchema') ?? {}) as JsonSchemaNode;
  return manifestInputProperties(schema).map((input) => {
    const node = schema.properties![input.name]!;
    return {
      ...input,
      ...(node.default !== undefined ? { default: node.default } : {}),
    };
  });
}

/** The variable names an SDK workflow's steps declare (`env: [...]`), from its manifest. */
export function sdkWorkflowEnvNames(definition: SdkWorkflowDefinition): string[] {
  return [...new Set(definition.manifest.env ?? [])].sort();
}

/**
 * The state of a workflow the release migration could not convert (spec E.1): it stays, read-only and
 * downloadable, and cannot run (`409 workflow_not_migrated`). Studio shows `message` in a banner.
 */
export interface WorkflowMigrationState {
  status: 'not_migrated';
  message: string;
}

/** What every state of {@link WorkflowMigrationRecord} carries. */
interface WorkflowMigrationBase {
  /** The workflow's folder in its project (`workflows/<folder>/`), assigned once for its whole history. */
  folder: string;
  /** The step id ledger over the whole history: the scoped YAML step name to its 1.0.0 id. */
  stepIds: Record<string, string>;
  /** sha256 of the current version's stored definition when it was converted. */
  sourceHash: string;
  at: string;
}

/**
 * What the release migration recorded on a workflow (`workflows.migration`, migration v2 7.6): every saved
 * version became one commit in the project's repository (`workflow_version_migrations` maps each row to it),
 * and no version row was added. `migrated`: the current version converted and its row now holds the SDK
 * definition. `not_migrated`: the current version did not convert; the workflow stays read-only and cannot
 * run, and Studio shows `message`. `reverted`: `0019_revert_workflows_to_git` put the YAML back.
 */
export type WorkflowMigrationRecord =
  | (WorkflowMigrationBase & {
      status: 'migrated';
      /** Taken from the hand-migrated folder of `eigenpal/migration`, not converted. */
      byHand?: boolean;
      /** Dataset step override and review fixture keys the migration changed: 1.0.0 path to YAML key. */
      datasetKeys?: Record<string, string>;
    })
  | (WorkflowMigrationBase & WorkflowMigrationState & { datasetKeys?: Record<string, string> })
  | (WorkflowMigrationBase & {
      status: 'reverted';
      /**
       * The dataset key map of the migration (1.0.0 path to YAML key), kept until the revert has put the
       * keys back in storage, so a revert that stopped half way can finish.
       */
      datasetKeys?: Record<string, string>;
    });
