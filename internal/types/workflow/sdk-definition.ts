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
import { AutomationTriggersSchema } from '../automation/trigger-schema';
import { DOCUMENT_KINDS, type DocumentKind } from '../modules';
import { orderedPropertyNames, withPropertyOrder } from './schema-order';
import type { WorkflowInputDef, WorkflowInputProperty } from './workflow';

export const SDK_ENGINE = 'sdk' as const;

const RetrySchema = z.union([
  z.enum(['never', 'automatic']),
  z.strictObject({ maxAttempts: z.number().int().min(1).max(10) }),
]);

const manifestSchema = z
  .object({
    /** The workflow's name: its folder's name. */
    name: z.string().min(1),
    /** A document definition (`createParser`, `createExtractor`): what it is to people. It runs as a workflow. */
    documentKind: z.enum(DOCUMENT_KINDS).optional(),
    description: z.string().optional(),
    inputSchema: z.record(z.string(), z.unknown()).optional(),
    outputSchema: z.record(z.string(), z.unknown()).optional(),
    /** The provider id for ai steps that pick none (`createWorkflow({ model })`). */
    model: z.string().optional(),
    triggers: AutomationTriggersSchema.partial({ manual: true, api: true }).optional(),
    /** The whole run's limit, in milliseconds. Absent: none. */
    timeout: z.number().int().positive().optional(),
    /** The timeout of every step that declares none, in milliseconds. */
    stepTimeout: z.number().int().positive().optional(),
    /** Retries of the whole run. */
    retry: RetrySchema.optional(),
    /** The retry of every step that declares none. */
    stepRetry: RetrySchema.optional(),
    enabled: z.boolean().optional(),
    env: z.array(z.string()).optional(),
    outline: z.array(z.unknown()).optional(),
    /** What `.output()` returns, each field with what it reads; for display (SDK `Manifest.outputFields`). */
    outputFields: z.record(z.string(), z.string()).optional(),
  })
  .passthrough();
export const SdkWorkflowManifestSchema = manifestSchema;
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
 * The inputs a JSON Schema declares (a workflow's or an agent's `inputSchema`), to build a form from. A
 * projection for display, never to be stored or validated with (it drops limits and unions). A
 * `file({ source })` reads as a plain file: nothing resolves a source for an SDK run, so an upload is what
 * works.
 */
export function schemaInputsOf(inputSchema: Record<string, unknown>): WorkflowInputDef[] {
  const schema = inputSchema as JsonSchemaNode;
  return manifestInputProperties(schema).map((input) => {
    const node = schema.properties![input.name]!;
    return {
      ...input,
      ...(node.default !== undefined ? { default: node.default } : {}),
    };
  });
}

/**
 * The inputs of a stored definition, for readers that build a form or document a workflow: the one place
 * that knows where they are. A YAML definition lists them in `inputs`. An SDK workflow declares them as
 * JSON Schema in `manifest.inputSchema`, which stays what runs are validated against ({@link schemaInputsOf}).
 */
export function workflowInputsOf(definition: unknown): WorkflowInputDef[] {
  const stored = (definition as { inputs?: WorkflowInputDef[] } | null | undefined)?.inputs;
  if (stored?.length || !isSdkWorkflowDefinition(definition)) return stored ?? [];
  return schemaInputsOf(sdkOrderedSchema(definition, 'inputSchema') ?? {});
}

/** What a stored definition is to people: `parser`, `extractor`, or undefined for an ordinary workflow. */
export function documentKindOf(definition: unknown): DocumentKind | undefined {
  return isSdkWorkflowDefinition(definition) ? definition.manifest?.documentKind : undefined;
}

/**
 * The output an evaluation compares. An extractor answers an envelope (`data`, with its evidence beside it),
 * and a dataset's expected output is the complete intended `data`: the evidence is never scored. Every other
 * automation is compared whole. Project with this before scoring, and validate with
 * {@link documentEvaluationSchema}.
 */
export function documentEvaluationOutput(
  manifest: Pick<SdkWorkflowManifest, 'documentKind'>,
  output: unknown
): unknown {
  if (manifest.documentKind !== 'extractor') return output;
  return output && typeof output === 'object' && Object.hasOwn(output, 'data')
    ? (output as { data: unknown }).data
    : undefined;
}

/** The JSON Schema of what {@link documentEvaluationOutput} gives: for an extractor, the schema its author wrote. */
export function documentEvaluationSchema(
  manifest: Pick<SdkWorkflowManifest, 'documentKind' | 'outputSchema'>
): Record<string, unknown> | undefined {
  if (manifest.documentKind !== 'extractor') return manifest.outputSchema;
  const properties = manifest.outputSchema?.properties as Record<string, unknown> | undefined;
  return standaloneRefs(properties?.data) as Record<string, unknown> | undefined;
}

/** The references of the schema at `properties.data` point into the envelope; alone, the schema is its own root. */
function standaloneRefs(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(standaloneRefs);
  if (!schema || typeof schema !== 'object') return schema;
  return Object.fromEntries(
    Object.entries(schema).map(([key, value]) => [
      key,
      key === '$ref' && typeof value === 'string'
        ? value.replace(/^#\/properties\/data(?=\/|$)/, '#')
        : standaloneRefs(value),
    ])
  );
}

/**
 * The verification queues a manifest's `review` steps name in writing, at any depth, with the step of each.
 * A queue computed while the run runs is not listed: the run refuses one that is not there.
 */
export function queueReferences(manifest: unknown): Array<{ step: string; queue: string }> {
  const walk = (nodes: unknown): Array<{ step: string; queue: string }> =>
    (Array.isArray(nodes) ? nodes : []).flatMap((node) => {
      const queue = node?.type === 'review' ? node.settings?.queue : undefined;
      return [
        ...(typeof queue === 'string' && !queue.includes('{{')
          ? [{ step: String(node.id), queue }]
          : []),
        ...(Array.isArray(node?.groups) ? node.groups : []).flatMap((g: { nodes?: unknown }) =>
          walk(g?.nodes)
        ),
      ];
    });
  return walk((manifest as { outline?: unknown } | null | undefined)?.outline);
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
