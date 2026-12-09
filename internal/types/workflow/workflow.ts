import { z } from 'zod';
import { JsonSchemaSchema, TimestampSchema } from '../core/common';
import { EvalConfigYamlSchema } from '../eval/evaluator-config';
import {
  TriggerTypeSchema as ProcessorTriggerTypeSchema,
  TriggerTypeValue as ProcessorTriggerTypeValue,
} from '../processor/execution';
import { WorkflowRetryPolicySchema } from './retry';
import { StepSchema } from './steps';
import { WebhookTriggerMethodSchema } from './webhook-trigger';

/**
 * Workflow `name:` is the human-readable slug. Must be URL-safe and
 * shell-safe so it can stand in for the workflow id in CLI commands and
 * URL paths without quoting or percent-encoding. The shape mirrors
 * `DATASET_NAME_PATTERN` (in `eval/dataset-archive.ts`) — same constraint
 * for the same kind of identifier.
 *
 * Valid:   `my-agent`, `my_agent`, `parse-invoices-v2`, `agent_2`
 * Invalid: `My Agent`, `My-Agent`, `_leading`, `-leading`, `agent!`
 */
export const WORKFLOW_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;

/**
 * Best-effort canonicalization of a free-form string into a valid workflow
 * name. Lowercases ASCII, replaces every run of non-alphanumeric characters
 * with `-`, strips leading/trailing `-`/`_`, and clamps to 64 chars. Used
 * only for the "did you mean" hint — the validator still rejects the
 * original string.
 *
 *   suggestWorkflowName('My Agent')          === 'my-agent'
 *   suggestWorkflowName('Parse Invoices v2') === 'parse-invoices-v2'
 *   suggestWorkflowName('--')                === ''   (caller must guard)
 */
export function suggestWorkflowName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[_-]+|[_-]+$/g, '')
    .slice(0, 64);
}

export const WorkflowNameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(
    WORKFLOW_NAME_PATTERN,
    'Workflow name must start with a lowercase letter or digit and contain only lowercase letters, digits, "_" or "-".'
  )
  .describe(
    'URL-safe workflow slug: 1-64 lowercase letters, digits, underscores, or hyphens; must start with a letter or digit.'
  );

/**
 * Trigger type - re-exported from processor for consistency
 */
export const TriggerTypeSchema = ProcessorTriggerTypeSchema;
export type TriggerType = z.infer<typeof TriggerTypeSchema>;
export const TriggerTypeValue = ProcessorTriggerTypeValue;

/**
 * Nested property of an object-typed workflow input (or of object items in an
 * array-typed input). A restricted, recursive subset of `WorkflowInputDef`:
 * data types only — no `file` (file materialization and multipart uploads are
 * keyed by top-level input names) and no external `source`.
 */
export interface WorkflowInputProperty {
  /** Property name (JSON object key) */
  name: string;
  /** 'string' | 'enum' | 'number' | 'integer' | 'boolean' | 'array' | 'object' */
  type: string;
  description?: string;
  /** Defaults to required (mirrors top-level inputs: required unless `false`). */
  required?: boolean;
  /** Also accepts `null` besides a value of `type`. */
  nullable?: boolean;
  /** Closed set of allowed values for `type: 'enum'`. */
  values?: string[];
  /** For `type: 'array'`: the element type. */
  items?: {
    type: string;
    values?: string[];
    /** Element shape when `items.type: 'object'`. */
    properties?: WorkflowInputProperty[];
  };
  /** Nested shape when `type: 'object'`. */
  properties?: WorkflowInputProperty[];
}

export const WorkflowInputPropertySchema: z.ZodType<WorkflowInputProperty> = z.lazy(() =>
  z.object({
    // Same charset the builder's sanitizeFieldName enforces. Template paths
    // address nested fields by dot-joining names, so a name containing dots,
    // brackets, or spaces would validate in the shape yet be unreachable from
    // any Liquid expression.
    name: z
      .string()
      .min(1)
      .regex(
        /^[a-zA-Z_][a-zA-Z0-9_]*$/,
        'Property names must start with a letter or underscore and contain only letters, numbers, and underscores'
      )
      .describe('JSON object key, addressable in templates with dot notation.'),
    type: z.string().describe('One of string, enum, number, integer, boolean, array, or object.'),
    description: z.string().optional().describe('Human-readable field meaning.'),
    required: z
      .boolean()
      .optional()
      .describe('Whether this property must be present; defaults to true when omitted.'),
    nullable: z
      .boolean()
      .optional()
      .describe('Whether null is accepted besides a value of the declared type.'),
    values: z.array(z.string()).optional().describe('Allowed strings when type is enum.'),
    items: z
      .object({
        type: z
          .string()
          .describe('Array element type: string, enum, number, integer, boolean, or object.'),
        values: z.array(z.string()).optional().describe('Allowed strings when items.type is enum.'),
        properties: z
          .array(WorkflowInputPropertySchema)
          .optional()
          .describe('Recursive object fields when items.type is object.'),
      })
      .optional()
      .describe('Element definition when type is array.'),
    properties: z
      .array(WorkflowInputPropertySchema)
      .optional()
      .describe('Recursive fields when type is object.'),
  })
);

/**
 * Recursive structural checks for nested input properties that Zod's shape
 * alone can't express: `properties` only on objects, no nested files, and no
 * duplicate sibling names (duplicates would silently collide as JSON keys).
 */
function validateInputProperties(
  props: WorkflowInputProperty[],
  path: (string | number)[],
  inputName: string,
  ctx: z.RefinementCtx
): void {
  const seen = new Set<string>();
  props.forEach((prop, i) => {
    const propPath = [...path, i];
    if (seen.has(prop.name)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [...propPath, 'name'],
        message: `Duplicate property name "${prop.name}" on input "${inputName}"`,
      });
    }
    seen.add(prop.name);
    if (prop.type === 'file' || prop.items?.type === 'file') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [...propPath, 'type'],
        message: `File-typed properties are not supported inside object inputs (property "${prop.name}" on input "${inputName}"). Declare the file as its own top-level input.`,
      });
    }
    if (prop.properties && prop.type !== 'object') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [...propPath, 'properties'],
        message: `"properties" is only valid on an object property; "${prop.name}" has type "${prop.type}"`,
      });
    }
    if (prop.items?.properties && prop.items.type !== 'object') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [...propPath, 'items', 'properties'],
        message: `"items.properties" is only valid with "items.type: object"; "${prop.name}" has item type "${prop.items.type}"`,
      });
    }
    if (prop.properties)
      validateInputProperties(prop.properties, [...propPath, 'properties'], inputName, ctx);
    if (prop.items?.properties) {
      validateInputProperties(
        prop.items.properties,
        [...propPath, 'items', 'properties'],
        inputName,
        ctx
      );
    }
  });
}

/** A `type: 'file'` input, or a list of files (`type: 'array'`, `items.type: 'file'`). */
function isFileOrFileArrayInput(def: { type: string; items?: { type: string } }): boolean {
  return def.type === 'file' || (def.type === 'array' && def.items?.type === 'file');
}

/**
 * Input definition for workflow inputs
 */
export const WorkflowInputDefSchema = z
  .object({
    /** Input variable name */
    name: z
      .string()
      .min(1)
      .describe('Top-level input name used as `input.<name>` in template expressions.'),
    /** JSON Schema type */
    type: z
      .string()
      .describe('One of string, enum, number, integer, boolean, array, object, or file.'),
    /** Human-readable description */
    description: z.string().optional().describe('Human-readable input meaning shown to callers.'),
    /** Whether this input is required */
    required: z.boolean().default(true).describe('Whether callers must provide this input.'),
    /** Also accepts `null` besides a value of `type` (a zod `.nullable()` field). */
    nullable: z
      .boolean()
      .optional()
      .describe('Whether null is accepted besides a value of the declared type.'),
    /** Default value if not provided */
    default: z.unknown().optional().describe('Value used when an optional input is omitted.'),
    /**
     * Closed set of allowed values for `type: 'enum'`. Renders as a `<Select>`
     * in the run form and is enforced by the input validator on the /run path.
     * Internally converted to the JSON Schema `{ type: 'string', enum: [...] }`
     * shape, but workflow YAML uses the more natural `type: enum, values: [...]`.
     */
    values: z
      .array(z.string())
      .optional()
      .describe('Closed set of allowed strings when type is enum.'),
    /** For array types: describes the element type (e.g. { type: 'file' }) */
    items: z
      .object({
        type: z
          .string()
          .describe('Array element type: string, enum, number, integer, boolean, object, or file.'),
        /** Closed set of allowed values for `items.type: 'enum'` (array of enum). */
        values: z
          .array(z.string())
          .optional()
          .describe('Closed set of allowed strings when items.type is enum.'),
        /** Element shape for `items.type: 'object'` (array of objects). */
        properties: z
          .array(WorkflowInputPropertySchema)
          .optional()
          .describe('Recursive fields when items.type is object.'),
      })
      .optional()
      .describe('Element definition when type is array.'),
    /**
     * Nested shape for `type: 'object'` inputs. Declares the object's fields so
     * the run-start validator enforces them and downstream steps can reference
     * `{{ input.<name>.<field> }}` with full autocomplete. Optional — an object
     * input without `properties` stays free-form.
     */
    properties: z
      .array(WorkflowInputPropertySchema)
      .optional()
      .describe('Recursive field definitions when type is object.'),
    /**
     * External file source (single-tenant only). When set on a `type: 'file'`
     * input, the run is started with a file **reference** for this field and the
     * worker resolves it to a file artifact via the named `FileSourceResolver`
     * before the workflow executes. On a file list (`type: 'array'`,
     * `items.type: 'file'`) the run passes a list of references, each resolved
     * to its own file. The name must match a registered resolver
     * (e.g. `'gpfs'`). See `@eigenpal/types/file-source`.
     */
    source: z
      .string()
      .min(1)
      .optional()
      .describe(
        'Named external file source connection for single-tenant file-reference inputs, for example documents-s3; valid on type file or an array of file (one reference per file).'
      ),
    /**
     * Optional author hint for the resolved file's type when `source` is set.
     * The resolver response Content-Type and magic-byte detection are used as
     * fallbacks; this hint wins when present. Provide either an extension
     * (`'pdf'`, `'jpg'`) or a full MIME type.
     */
    mimeType: z
      .string()
      .min(1)
      .optional()
      .describe(
        'MIME hint such as application/pdf for a sourced file; mutually exclusive with extension.'
      ),
    extension: z
      .string()
      .min(1)
      .optional()
      .describe('Extension hint such as pdf for a sourced file; mutually exclusive with mimeType.'),
  })
  .superRefine((def, ctx) => {
    // Nested `properties` only make sense on object shapes — anywhere else they
    // would be silently ignored by the validator, so reject at authoring time.
    if (def.properties && def.type !== 'object') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['properties'],
        message: `"properties" is only valid on an object input; input "${def.name}" has type "${def.type}"`,
      });
    }
    if (def.items?.properties && def.items.type !== 'object') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['items', 'properties'],
        message: `"items.properties" is only valid with "items.type: object"; input "${def.name}" has item type "${def.items.type}"`,
      });
    }
    if (def.properties) validateInputProperties(def.properties, ['properties'], def.name, ctx);
    if (def.items?.properties) {
      validateInputProperties(def.items.properties, ['items', 'properties'], def.name, ctx);
    }

    // `source` only makes sense on a file input (`type: 'file'`, or an array of
    // files) — the worker resolves each reference to a file artifact. On any
    // other type a reference would overwrite a scalar with a file descriptor, so
    // reject it at authoring/push time instead.
    const isFileShaped = isFileOrFileArrayInput(def);
    // A null file reference has nothing to materialize: a missing file is `required: false`.
    if (def.nullable && isFileShaped) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['nullable'],
        message: `File input "${def.name}" cannot be nullable; set "required: false" when the file may be missing.`,
      });
    }
    if (def.source && !isFileShaped) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['source'],
        message: `"source" is only valid on a file or file-list input; input "${def.name}" has type "${def.type}"`,
      });
    }

    // `mimeType` / `extension` are resolver type-hints — they only do anything on
    // a sourced file input, where the worker uses them to name the materialized
    // artifact. Accepting them on any other input silently does nothing, so flag
    // it. At most one may be set (runtime uses `mimeType ?? extension`; setting
    // both is ambiguous). Validate their basic shape so a typo is caught here.
    const hasHint = def.mimeType !== undefined || def.extension !== undefined;
    if (hasHint && !(isFileShaped && def.source)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [def.mimeType !== undefined ? 'mimeType' : 'extension'],
        message: `"mimeType"/"extension" hints are only valid on a file input with a "source"; input "${def.name}" is not.`,
      });
    }
    if (def.mimeType !== undefined && def.extension !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['extension'],
        message: `Set at most one of "mimeType" or "extension" on input "${def.name}".`,
      });
    }
    if (def.mimeType !== undefined && !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(def.mimeType.trim())) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['mimeType'],
        message: `"mimeType" on input "${def.name}" must look like "application/pdf".`,
      });
    }
    if (def.extension !== undefined && !/^\.?[a-z0-9]+$/i.test(def.extension.trim())) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['extension'],
        message: `"extension" on input "${def.name}" must be a bare extension like "pdf".`,
      });
    }
  });
export type WorkflowInputDef = z.infer<typeof WorkflowInputDefSchema>;

// ==================
// Trigger Method Schemas (new array-based approach)
// ==================

/**
 * Manual trigger method - invoked via UI
 */
export const ManualTriggerMethodSchema = z.object({
  type: z.literal('manual').describe('Dashboard/manual run trigger.'),
  /**
   * Whether dashboard runs are allowed. Manual is ON by default — omit this
   * field (or set `true`) to keep it enabled. Set `false` to disable manual
   * runs while keeping the workflow's other triggers. Absence of a manual
   * entry in `triggerMethods` ALSO means enabled (default on).
   */
  enabled: z
    .boolean()
    .optional()
    .describe('Set false to disable dashboard runs; manual triggering is enabled by default.'),
  /** Input schema for validation */
  inputSchema: JsonSchemaSchema.optional().describe('Optional JSON Schema for trigger input.'),
});
export type ManualTriggerMethod = z.infer<typeof ManualTriggerMethodSchema>;

/**
 * API trigger method - invoked via REST API with API key
 */
export const ApiTriggerMethodSchema = z.object({
  type: z.literal('api').describe('Public API run trigger.'),
  /** Input schema for validation */
  inputSchema: JsonSchemaSchema.optional().describe('Optional JSON Schema for API input.'),
});
export type ApiTriggerMethod = z.infer<typeof ApiTriggerMethodSchema>;

/**
 * Email trigger method - invoked via email
 */
export const EmailTriggerMethodSchema = z.object({
  type: z.literal('email').describe('Inbound email trigger.'),
  /** Whitelist for allowed senders */
  whitelist: z
    .object({
      domains: z.array(z.string()).optional().describe('Allowed sender domains.'),
      emails: z.array(z.string()).optional().describe('Allowed exact sender email addresses.'),
    })
    .optional()
    .describe('Optional sender allowlist by exact email address or domain.'),
});
export type EmailTriggerMethod = z.infer<typeof EmailTriggerMethodSchema>;

export { WebhookTriggerMethodSchema };

/**
 * Discriminated union of all trigger method types
 */
export const TriggerMethodSchema = z.discriminatedUnion('type', [
  WebhookTriggerMethodSchema,
  ManualTriggerMethodSchema,
  ApiTriggerMethodSchema,
  EmailTriggerMethodSchema,
]);
export type TriggerMethod = z.infer<typeof TriggerMethodSchema>;

/**
 * Array of trigger methods with default to manual
 */
export const TriggerMethodsSchema = z.array(TriggerMethodSchema).default([{ type: 'manual' }]);
export type TriggerMethods = z.infer<typeof TriggerMethodsSchema>;

/**
 * Workflow settings
 */
export const WorkflowSettingsSchema = z
  .object({
    /** Default timeout for all steps (ms) */
    timeout: z.number().positive().optional().describe('Default step timeout in milliseconds.'),
    /** Default retry behavior inherited by executable leaf steps. */
    retry: WorkflowRetryPolicySchema.optional().describe('Default durable retry policy for steps.'),
    /** @deprecated Parsed for compatibility; no longer drives execution. */
    retries: z.number().int().min(0).optional(),
    /** @deprecated Parsed for compatibility; no longer drives execution. */
    retryDelay: z.number().positive().optional(),
  })
  .strict();
export type WorkflowSettings = z.infer<typeof WorkflowSettingsSchema>;

/**
 * Get triggerMethods from a workflow definition
 */
export function getTriggerMethods(definition: WorkflowDefinition): TriggerMethod[] {
  if (definition.triggerMethods && definition.triggerMethods.length > 0) {
    return definition.triggerMethods;
  }
  return [{ type: 'manual' }];
}

/**
 * Check if a workflow has a specific trigger method enabled
 */
export function hasTriggerMethod(
  definition: WorkflowDefinition,
  type: TriggerMethod['type']
): boolean {
  const methods = getTriggerMethods(definition);
  return methods.some((m) => m.type === type);
}

/**
 * Whether the manual (dashboard) trigger is enabled.
 *
 * Manual is ON by default: it is enabled unless `triggerMethods` contains an
 * explicit manual entry with `enabled: false`. A missing manual entry (e.g. an
 * API-only `triggerMethods`) still counts as enabled — only an explicit opt-out
 * disables it. This mirrors agents, which always allow manual runs, while still
 * letting authors turn it off via YAML/CLI/API/UI.
 */
export function isManualTriggerEnabled(definition: WorkflowDefinition): boolean {
  const manual = getTriggerMethods(definition).find((m) => m.type === 'manual');
  return manual?.enabled !== false;
}

/**
 * Workflow definition - the complete YAML structure
 */
export const WorkflowDefinitionSchema = z.object({
  gitSource: z
    .object({
      commit: z.string().regex(/^[a-f0-9]{40}$/),
      path: z.string().min(1),
      ref: z.string().min(1),
      /**
       * Browser link (no credentials) to the repository the version's source
       * commit is in, attached when the build went live. Provenance like the
       * rest of `gitSource`: not part of the build digest.
       */
      repository: z.string().url().optional(),
    })
    .optional(),
  evaluation: EvalConfigYamlSchema.optional().describe(
    'Code-owned evaluators pinned to this workflow version. Edit the source repository to change them.'
  ),
  /**
   * Workflow name — also serves as the URL-safe slug. Must match
   * `WORKFLOW_NAME_PATTERN` (lowercase letters/digits/`_`/`-`, 1–64 chars).
   */
  name: WorkflowNameSchema,
  /** @deprecated Use triggerMethods / automation_triggers instead of kind. */
  kind: z
    .enum(['workflow'])
    .default('workflow')
    .optional()
    .describe('Deprecated compatibility discriminator; omit for new workflows.'),
  /** Semantic version */
  version: z
    .string()
    .default('1.0.0')
    .describe('Author-provided semantic version label stored with the definition.'),
  /** Human-readable description */
  description: z.string().optional().describe('Human-readable purpose of the workflow.'),
  /** Whether the workflow is enabled */
  enabled: z.boolean().default(true).describe('Whether the workflow may be run.'),

  /**
   * Array of trigger methods - ways to invoke this workflow
   * Available types: manual, api, email
   */
  triggerMethods: z
    .array(TriggerMethodSchema)
    .default([{ type: 'manual' }])
    .describe('Ways this workflow can be invoked: manual, api, or email.'),

  /** Input variable definitions */
  inputs: z
    .array(WorkflowInputDefSchema)
    .optional()
    .describe('Top-level inputs available under `input` in template expressions.'),

  /** Steps execute sequentially unless control flow changes order */
  steps: z.array(StepSchema).describe('Ordered workflow steps; names must be unique.'),

  /**
   * Workflow output. Either:
   * - a map of field name -> template expression (named fields), or
   * - a single template expression that resolves to the whole output object
   *   (passthrough, e.g. "{{ steps.invoke.output }}").
   */
  output: z
    .union([z.record(z.string(), z.string()), z.string()])
    .optional()
    .describe(
      'Final output as named field-to-template mappings or one passthrough template expression.'
    ),

  /** Global workflow settings */
  settings: WorkflowSettingsSchema.optional().describe('Workflow-wide timeout and retry defaults.'),

  /**
   * Default LLM provider id for AI steps (`ai.parse` / `ai.extract` /
   * `ai.split`). The id refers to a provider configured in the workspace's
   * `eigenpal.installation.yaml`.
   *
   * Resolution chain (most specific wins):
   *   step.with.model  >  workflow.defaultModel  >  tenant.defaultLlmProvider  >  worker default
   *
   * Per-step `model:` continues to take precedence; this only fills in the
   * gap when a step doesn't specify one.
   */
  defaultModel: z
    .string()
    .optional()
    .describe(
      'Default configured LLM provider id used by AI steps when the step does not select one.'
    ),

  /**
   * Workflows as code: the TypeScript this definition was compiled
   * from. When present it is the workflow; the rest of the definition is the
   * step graph derived from it.
   */
  source: z
    .object({
      language: z.literal('typescript'),
      /**
       * @deprecated Versions compiled before 1.1.0 of the project compiler
       * carry the compiling clone's origin here; newer ones carry
       * `gitSource.repository`.
       */
      repository: z.string().url().optional(),
      /**
       * Folder-relative path -> file content (workflow.ts, steps/, schema.ts).
       * What the project build emits and what older stored versions carry.
       */
      files: z.record(z.string(), z.string()).optional(),
      /**
       * The same files once the platform stored them as one code artifact
       * (see `code-artifacts.ts`). Stored versions carry this instead of
       * `files`; the files are fetched by hash when a page shows them.
       */
      filesRef: z
        .object({
          sha256: z.string().regex(/^[a-f0-9]{64}$/),
          bytes: z.number().int().nonnegative(),
        })
        .optional(),
    })
    .refine((source) => (source.files === undefined) !== (source.filesRef === undefined), {
      message: 'TypeScript source needs exactly one of `files` or `filesRef`.',
    })
    .optional()
    .describe('TypeScript source this definition was compiled from.'),
  /**
   * Compiled code of a TypeScript workflow's custom steps, once per bundle,
   * keyed by SHA-256. Each `transform.custom` step names its bundle by
   * `bundleSha256`.
   */
  bundles: z
    .record(
      z.string().regex(/^[a-f0-9]{64}$/),
      // SANDBOX_BUNDLE_MAX_BYTES (step-configs.ts); repeated to avoid an import cycle.
      z
        .string()
        .min(1)
        .max(10 * 1024 * 1024, 'code bundle is too large (max 10 MiB)')
    )
    .optional()
    .describe("Custom step code by SHA-256, shared by the workflow's code steps."),
  /**
   * Code bundles the platform stored by SHA-256 (see `code-artifacts.ts`).
   * Stored versions and run snapshots carry these references instead of
   * `bundles`; workers fetch the code by hash from the tenant's storage.
   */
  bundleRefs: z
    .record(
      z.string().regex(/^[a-f0-9]{64}$/),
      z.object({
        bytes: z
          .number()
          .int()
          .positive()
          .max(10 * 1024 * 1024, 'code bundle is too large (max 10 MiB)'),
      })
    )
    .optional()
    .describe('Stored custom step code by SHA-256, fetched by hash when a code step runs.'),
  /**
   * The workflow document exactly as it was uploaded, stored by SHA-256 when
   * its code was moved to storage (see `code-artifacts.ts`). Exports return
   * that text, so a stored version reads back byte for byte. Set only by the
   * platform; ignored and dropped when it arrives in an upload.
   */
  documentRef: z
    .object({
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
      bytes: z.number().int().nonnegative(),
    })
    .optional()
    .describe('The uploaded workflow document, stored by SHA-256 (set by the platform).'),
});

export type WorkflowDefinition = z.infer<typeof WorkflowDefinitionSchema>;

/**
 * Stored workflow definition (with metadata)
 */
export const StoredWorkflowDefinitionSchema = z.object({
  /** Database ID */
  id: z.string(),
  /** Tenant ID */
  tenantId: z.string(),
  /** Original YAML content */
  yamlContent: z.string(),
  /** Parsed definition */
  definition: WorkflowDefinitionSchema,
  /** Whether this is the current version */
  isCurrent: z.boolean().default(true),
  /** Creation timestamp */
  createdAt: TimestampSchema,
  /** Last update timestamp */
  updatedAt: TimestampSchema.optional(),
  /** Creator user ID */
  createdBy: z.string(),
});
export type StoredWorkflowDefinition = z.infer<typeof StoredWorkflowDefinitionSchema>;

/**
 * Create workflow definition input
 */
export const CreateWorkflowDefinitionSchema = z.object({
  tenantId: z.string(),
  yamlContent: z.string(),
  createdBy: z.string(),
});
export type CreateWorkflowDefinition = z.infer<typeof CreateWorkflowDefinitionSchema>;
