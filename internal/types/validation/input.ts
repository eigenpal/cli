import type { ErrorObject } from 'ajv';
import { BUILTIN_FILE_SOURCE_DESCRIPTORS } from '../file-source/descriptor';
import { WORKFLOW_FILE_REF_JSON_SCHEMA } from '../files/runtime-file-ref';
import { getEigenpalAjv } from './ajv';

/**
 * Machine-readable discriminator for an input validation issue. Closed set so
 * SDKs and the CLI can branch on a known code; `message` is the human-readable
 * counterpart that we ship straight to UI / stderr.
 */
export const INPUT_VALIDATION_CODES = [
  'missing_required',
  'type_mismatch',
  'enum_mismatch',
  'file_required',
  'array_length',
  'invalid_value',
] as const;
export type InputValidationCode = (typeof INPUT_VALIDATION_CODES)[number];

export interface InputValidationIssue {
  /** Dot/bracket path to the offending field — e.g. `contracts[0].fileId`. */
  field: string;
  code: InputValidationCode;
  message: string;
}

export type InputValidationResult =
  { ok: true; value: Record<string, unknown> } | { ok: false; issues: InputValidationIssue[] };

/**
 * Workflow-side input definition shape (kept loose here to avoid a circular
 * import on the Zod-validated `WorkflowInputDef`).
 */
/**
 * Nested property of an object input (structural mirror of
 * `WorkflowInputProperty` in `workflow/workflow.ts`, kept loose here for the
 * same circular-import reason as `WorkflowInputDefLike`).
 */
export interface WorkflowInputPropertyLike {
  name: string;
  type: string;
  description?: string;
  required?: boolean;
  nullable?: boolean;
  values?: string[];
  items?: { type: string; values?: string[]; properties?: WorkflowInputPropertyLike[] };
  properties?: WorkflowInputPropertyLike[];
}

export interface WorkflowInputDefLike {
  name: string;
  type: string;
  description?: string;
  required?: boolean;
  nullable?: boolean;
  default?: unknown;
  values?: string[];
  items?: { type: string; values?: string[]; properties?: WorkflowInputPropertyLike[] };
  /** Nested shape for `type: 'object'` inputs. Absent = free-form object. */
  properties?: WorkflowInputPropertyLike[];
  /**
   * External file source (single-tenant). When set on a `type: 'file'` input
   * (or an `array` of `file`), the run carries a file **reference** for this
   * field (or a list of them), resolved to file artifacts by the worker, so
   * the input validates as references, not platform file refs.
   */
  source?: string;
}

/**
 * Most file references one sourced file-list input takes in a run. Each is
 * fetched in turn and stored, and a reference is only a few bytes, so without
 * a cap one run start could queue thousands of fetches.
 */
export const MAX_FILE_REFERENCES_PER_INPUT = 100;

/**
 * Inputs declared with an external file `source` (single-tenant string-id file
 * resolution). Single source of truth for "which inputs need resolution", so
 * the gate, the worker phase guard, and the resolver pass agree.
 */
export function inputsWithSource<T extends { source?: string }>(inputs: T[] | undefined): T[] {
  return (inputs ?? []).filter((i) => Boolean(i.source));
}

/**
 * Convert a workflow's flat `inputs: [{ name, type, ... }]` array into a JSON
 * Schema object. Workflow authors never see JSON Schema directly; this is
 * how the shared validator engine speaks both dialects.
 */
export function workflowInputsToJsonSchema(
  inputs: WorkflowInputDefLike[]
): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];

  for (const def of inputs) {
    properties[def.name] = workflowInputTypeToJsonSchema(def);
    if (def.required !== false) required.push(def.name);
  }

  const schema: Record<string, unknown> = {
    type: 'object',
    properties,
  };
  if (required.length > 0) schema.required = required;
  return schema;
}

function workflowInputTypeToJsonSchema(def: WorkflowInputDefLike): Record<string, unknown> {
  // A file input sourced from an external resolver receives a file reference
  // at run start, as a string (`stackId/fileId`) or as an object of its two
  // parts (`{ stackId, fileId }`); the worker resolves it to a file artifact
  // before execution and checks the parts match the connection's type.
  if (def.source && def.type === 'file') {
    return fileReferenceJsonSchema();
  }
  // A sourced file list receives one reference per file; each is resolved to
  // its own file artifact. A required list needs at least one reference.
  if (def.source && def.type === 'array' && def.items?.type === 'file') {
    return {
      type: 'array',
      items: fileReferenceJsonSchema(),
      maxItems: MAX_FILE_REFERENCES_PER_INPUT,
      ...(def.required !== false ? { minItems: 1 } : {}),
    };
  }
  if (def.type === 'file') {
    return { ...WORKFLOW_FILE_REF_JSON_SCHEMA };
  }
  // Every data type shares the nested-property converter (a WorkflowInputDefLike
  // is structurally a WorkflowInputPropertyLike). Unknown type labels hit its
  // permissive `{}` catch-all so existing workflows keep working.
  return inputPropertyToJsonSchema(def);
}

function itemsToJsonSchema(items?: {
  type: string;
  values?: string[];
  properties?: WorkflowInputPropertyLike[];
}): Record<string, unknown> {
  if (!items) return {};
  if (items.type === 'file') return { ...WORKFLOW_FILE_REF_JSON_SCHEMA };
  if (items.type === 'enum' && items.values && items.values.length > 0) {
    return { type: 'string', enum: items.values };
  }
  if (items.type === 'object' && items.properties && items.properties.length > 0) {
    return workflowInputPropertiesToJsonSchema(items.properties);
  }
  return { type: items.type };
}

/**
 * JSON Schema for a declared nested-object shape. Required mirrors top-level
 * inputs (`required !== false` = required). Extra keys stay allowed — the
 * declared properties constrain what callers must send, not everything they
 * may send, matching the permissive stance of the rest of this converter.
 */
export function workflowInputPropertiesToJsonSchema(
  props: WorkflowInputPropertyLike[]
): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const prop of props) {
    properties[prop.name] = inputPropertyToJsonSchema(prop);
    if (prop.required !== false) required.push(prop.name);
  }
  const schema: Record<string, unknown> = { type: 'object', properties };
  if (required.length > 0) schema.required = required;
  return schema;
}

/**
 * JSON Schema for one declared data-typed input or nested property. Exported
 * so the invoke-workflow child-run contract shares this exact converter —
 * file/source handling stays with each caller (`workflowInputTypeToJsonSchema`
 * here; `inputToJsonSchema` in `workflow/invoke-workflow-contract.ts`).
 */
export function inputPropertyToJsonSchema(
  prop: WorkflowInputPropertyLike
): Record<string, unknown> {
  const base = ((): Record<string, unknown> => {
    switch (prop.type) {
      case 'string':
        return { type: 'string' };
      case 'enum':
        return prop.values && prop.values.length > 0
          ? { type: 'string', enum: prop.values }
          : { type: 'string' };
      case 'number':
        return { type: 'number' };
      case 'integer':
        return { type: 'integer' };
      case 'boolean':
        return { type: 'boolean' };
      case 'array':
        return { type: 'array', items: itemsToJsonSchema(prop.items) };
      case 'object':
        return prop.properties && prop.properties.length > 0
          ? workflowInputPropertiesToJsonSchema(prop.properties)
          : { type: 'object' };
      default:
        // Unknown type label: stay permissive so we don't reject valid inputs
        // just because a workflow uses a type the validator hasn't learned
        // about yet.
        return {};
    }
  })();
  if (prop.description) base.description = prop.description;
  return prop.nullable ? withNull(base) : base;
}

/**
 * Let a declared schema also accept `null`. `type` becomes `[type, 'null']`
 * (properties, items and required only constrain values of their own type);
 * an enum lists `null` too. The permissive `{}` already accepts it.
 */
function withNull(schema: Record<string, unknown>): Record<string, unknown> {
  if (typeof schema.type !== 'string') return schema;
  const out: Record<string, unknown> = { ...schema, type: [schema.type, 'null'] };
  if (Array.isArray(schema.enum)) out.enum = [...schema.enum, null];
  return out;
}

/**
 * Validate an input map against a JSON Schema. Returns the validated value on
 * success or a list of structured issues on failure.
 */
export function validateInput(
  input: unknown,
  schema: Record<string, unknown>
): InputValidationResult {
  const validate = getEigenpalAjv().compile(schema);
  const ok = validate(input);

  if (ok) {
    return { ok: true, value: (input ?? {}) as Record<string, unknown> };
  }

  const issues = (validate.errors ?? []).map(ajvErrorToIssue);
  return { ok: false, issues };
}

function ajvErrorToIssue(err: ErrorObject): InputValidationIssue {
  const field = instancePathToField(err.instancePath, err.params);
  const { code, message } = classifyAjvError(err);
  return { field, code, message };
}

/**
 * Turn AJV's `/contracts/0/fileId` into the `contracts[0].fileId` form humans
 * (and stack traces in client code) actually read. Empty path collapses to
 * `<root>` for messages that target the whole input map.
 */
function instancePathToField(instancePath: string, params: ErrorObject['params']): string {
  let path = instancePath;
  // `required` errors hang the missing field off `params.missingProperty`
  // instead of the instance path. Splice it on so the issue points at the
  // exact field rather than the parent object.
  if (typeof params?.missingProperty === 'string') {
    path = `${path}/${params.missingProperty}`;
  }
  if (!path) return '<root>';

  const segments = path.split('/').filter(Boolean);
  let out = '';
  for (const seg of segments) {
    if (/^\d+$/.test(seg)) {
      out += `[${seg}]`;
    } else {
      out += out ? `.${seg}` : seg;
    }
  }
  return out || '<root>';
}

/** The message for an object in place of a file. Its other issues are about the forms a file can have. */
export const NOT_A_FILE_REFERENCE = 'not a file reference';

function classifyAjvError(err: ErrorObject): { code: InputValidationCode; message: string } {
  const params = (err.params ?? {}) as Record<string, unknown>;
  switch (err.keyword) {
    case 'required':
      return {
        code: 'missing_required',
        message: `field is required`,
      };
    case 'type': {
      const expected = Array.isArray(params.type) ? params.type.join(' | ') : String(params.type);
      // The file-ref shape is `{ fileId, ... }` modeled as `type: 'object'`
      // with `x-eigenpal-type: 'file'`. When an input declared as `file`
      // arrives as a bare string, AJV reads `expected object` against that
      // marked subschema — discriminate via `parentSchema` so generic
      // `type: 'object'` inputs still surface as `type_mismatch`.
      const parent = (err as ErrorObject & { parentSchema?: Record<string, unknown> }).parentSchema;
      if (parent && parent['x-eigenpal-type'] === 'file') {
        return {
          code: 'file_required',
          message: `expected a file reference, got ${typeOf(err)}`,
        };
      }
      return { code: 'type_mismatch', message: `expected ${expected}, got ${typeOf(err)}` };
    }
    case 'enum': {
      const allowed = Array.isArray(params.allowedValues)
        ? params.allowedValues.map((v) => JSON.stringify(v)).join(', ')
        : '';
      return {
        code: 'enum_mismatch',
        message: `value must be one of ${allowed} (got ${JSON.stringify((err as { data?: unknown }).data ?? null)})`,
      };
    }
    case 'minItems':
    case 'maxItems': {
      const limit = params.limit;
      const verb = err.keyword === 'minItems' ? 'at least' : 'at most';
      return { code: 'array_length', message: `must have ${verb} ${limit} items` };
    }
    case 'anyOf': {
      const parent = (err as ErrorObject & { parentSchema?: Record<string, unknown> }).parentSchema;
      if (parent?.['x-eigenpal-type'] === 'file')
        return { code: 'invalid_value', message: NOT_A_FILE_REFERENCE };
      return { code: 'invalid_value', message: err.message ?? 'invalid value' };
    }
    default:
      return { code: 'invalid_value', message: err.message ?? 'invalid value' };
  }
}

function typeOf(err: ErrorObject): string {
  const value = (err as { data?: unknown }).data;
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

/**
 * Project uploaded agent input files into `inputJson` so the validator can
 * check file fields declared with `x-eigenpal-type: 'file'`. Agents store
 * files separately from `inputJson`; this bridges the two views by writing
 * each file's name into the JSON under its `fieldName`. Multi-file fields
 * (schema `type: 'array'`) collect into an array. Pure — never mutates
 * `inputJson`.
 */
export function projectAgentInputFiles(
  inputJson: Record<string, unknown>,
  files: Array<{ name: string; fieldName: string }>,
  schema: Record<string, unknown>
): Record<string, unknown> {
  if (files.length === 0) return inputJson;
  const properties = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
  const filesByField: Record<string, string[]> = {};
  for (const f of files) {
    (filesByField[f.fieldName] ??= []).push(f.name);
  }
  const merged: Record<string, unknown> = { ...inputJson };
  for (const [field, filenames] of Object.entries(filesByField)) {
    const prop = properties[field];
    // Only project files into fields the schema actually marks as file-typed.
    // A `{type:'string'}` field (without x-eigenpal-type:'file') shouldn't get
    // a filename silently dropped on top; let the validator flag the upload
    // as an unexpected file instead.
    const isFileScalar = prop?.['x-eigenpal-type'] === 'file';
    const isFileArray =
      prop?.type === 'array' &&
      typeof prop?.items === 'object' &&
      prop.items !== null &&
      (prop.items as Record<string, unknown>)['x-eigenpal-type'] === 'file';
    if (!isFileScalar && !isFileArray) continue;
    merged[field] = isFileArray ? filenames : filenames[0];
  }
  return merged;
}

/**
 * Build the post-upload "virtual" input for workflow runs so the schema can
 * validate file fields up front (before storage I/O). Each pending multipart
 * upload becomes a synthetic `{ "$file": "input/..." }` ref; multiple
 * files under the same field name collapse into an array. Counterpart to
 * `projectAgentInputFiles` for the workflow run shape.
 */
export interface PendingMultipartFile {
  fieldName: string;
  filename: string;
  mimeType: string;
}

export const PENDING_FILE_REF = '__pending_upload__';

export function withPendingFileRefs(
  input: Record<string, unknown>,
  files: PendingMultipartFile[]
): Record<string, unknown> {
  if (files.length === 0) return input;
  const refsByField: Record<string, Array<{ $file: string }>> = {};
  for (const f of files) {
    (refsByField[f.fieldName] ??= []).push({
      $file: `input/${f.fieldName}/${PENDING_FILE_REF}-${f.filename}`,
    });
  }
  const merged = { ...input };
  for (const [field, refs] of Object.entries(refsByField)) {
    merged[field] = refs.length === 1 ? refs[0] : refs;
  }
  return merged;
}

/**
 * Parse the contents of an `input-schema.json` blob into a usable JSON
 * Schema object. Returns `undefined` for absent or malformed payloads —
 * callers treat both as "skip validation". Pure function so app + worker
 * loaders (which differ only in S3 path) can share parse semantics.
 */
export function parseInputSchemaJson(body: Buffer | null): Record<string, unknown> | undefined {
  if (!body) return undefined;
  try {
    const parsed = JSON.parse(body.toString('utf-8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * A single file sent for a file-list input (`type: 'array'`, `items.type:
 * 'file'`) becomes a one-item list, so callers uploading one file need no
 * list. Only declared file lists are touched; a single file can never satisfy
 * them, so this only turns a rejected input into a valid one. Pure.
 */
export function wrapSingleFileListInputs(
  input: Record<string, unknown>,
  inputs: readonly WorkflowInputDefLike[] | undefined
): Record<string, unknown> {
  let out: Record<string, unknown> | undefined;
  for (const def of inputs ?? []) {
    if (def.type !== 'array' || def.items?.type !== 'file') continue;
    const value = input[def.name];
    const isSingleRef =
      (typeof value === 'string' && value.length > 0) ||
      (!!value && typeof value === 'object' && !Array.isArray(value));
    if (!isSingleRef) continue;
    out ??= { ...input };
    out[def.name] = [value];
  }
  return out ?? input;
}

/**
 * Walk multipart-derived string values and coerce them to the declared type
 * (`"true"` → `true`, `"42"` → `42`). No-op for keys not declared in the
 * schema, for already-typed values, or for non-`type` declarations. Pure —
 * does not mutate the input map.
 */
export function coerceInput(
  input: Record<string, unknown>,
  schema: Record<string, unknown>
): Record<string, unknown> {
  const properties = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
  const out: Record<string, unknown> = { ...input };

  for (const [key, value] of Object.entries(out)) {
    const prop = properties[key];
    if (!prop || typeof value !== 'string') continue;
    const coerced = coerceScalar(value, prop.type);
    if (coerced !== undefined) out[key] = coerced;
  }

  return out;
}

function coerceScalar(value: string, type: unknown): unknown {
  if (type === 'boolean') {
    if (value === 'true') return true;
    if (value === 'false') return false;
    return undefined;
  }
  if (type === 'number' || type === 'integer') {
    if (value.trim() === '') return undefined;
    const n = Number(value);
    if (!Number.isFinite(n)) return undefined;
    if (type === 'integer' && !Number.isInteger(n)) return undefined;
    return n;
  }
  return undefined;
}

/** A file reference: a string (`container/id`) or one of its object forms. */
function fileReferenceJsonSchema(): Record<string, unknown> {
  return { anyOf: [{ type: 'string', minLength: 1 }, ...fileReferenceObjectSchemas()] };
}

/** JSON Schemas for the object forms of a file reference, one per built-in type. */
function fileReferenceObjectSchemas(): Array<Record<string, unknown>> {
  return BUILTIN_FILE_SOURCE_DESCRIPTORS.flatMap((descriptor) => {
    const parts = descriptor.referenceParts;
    if (!parts) return [];
    return [
      {
        type: 'object',
        properties: {
          [parts.container]: { type: 'string', minLength: 1 },
          [parts.id]: { type: 'string', minLength: 1 },
          ...(descriptor.supportsMetadata ? { includeMetadata: { type: 'boolean' } } : {}),
        },
        required: [parts.container, parts.id],
        additionalProperties: false,
      },
    ];
  });
}
