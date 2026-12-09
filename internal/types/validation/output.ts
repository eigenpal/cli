import type Ajv from 'ajv';
import { getEigenpalAjv } from './ajv';

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

/**
 * Validate an output JSON object against a JSON Schema.
 */
export function validateOutput(output: unknown, schema: Record<string, unknown>): ValidationResult {
  const validate = getEigenpalAjv().compile(schema);
  const valid = validate(output);

  if (valid) {
    return { valid: true, errors: [] };
  }

  const errors = (validate.errors ?? []).map(
    (e) => `${e.instancePath || '/'}: ${e.message ?? 'unknown error'}`
  );
  return { valid: false, errors };
}

type SchemaError = NonNullable<ReturnType<Ajv['compile']>['errors']>[number];

function fieldLabel(instancePath: string): string {
  if (!instancePath) return 'The value';
  return instancePath
    .slice(1)
    .split('/')
    .map((segment) => segment.replace(/~1/g, '/').replace(/~0/g, '~'))
    .join('.');
}

function quoteAllowed(value: unknown): string {
  return value === null ? 'empty' : typeof value === 'string' ? `"${value}"` : String(value);
}

/**
 * Schema errors as sentences a person can act on: one per field, naming the
 * allowed values. A nullable enum fails three ways at once (`enum`, `type`
 * null and `anyOf`); those collapse into `approver must be one of "a", "b" or
 * empty.` instead of three validator lines that never list the values.
 */
export function readableSchemaErrors(errors: readonly SchemaError[]): string[] {
  const byPath = new Map<string, SchemaError[]>();
  for (const error of errors) {
    const list = byPath.get(error.instancePath) ?? [];
    list.push(error);
    byPath.set(error.instancePath, list);
  }
  const messages: string[] = [];
  for (const [path, pathErrors] of byPath) {
    const label = fieldLabel(path);
    const allowed: unknown[] = [];
    const types: string[] = [];
    const other: string[] = [];
    for (const error of pathErrors) {
      const params = error.params as Record<string, unknown>;
      if (error.keyword === 'enum' && Array.isArray(params.allowedValues)) {
        for (const value of params.allowedValues) if (!allowed.includes(value)) allowed.push(value);
      } else if (error.keyword === 'const') {
        if (!allowed.includes(params.allowedValue)) allowed.push(params.allowedValue);
      } else if (error.keyword === 'type') {
        const declared = Array.isArray(params.type)
          ? params.type
          : String(params.type ?? '').split(',');
        for (const type of declared) {
          if (typeof type === 'string' && type && !types.includes(type)) types.push(type);
        }
      } else if (error.keyword !== 'anyOf' && error.keyword !== 'oneOf') {
        other.push(`${label} ${error.message ?? 'is not valid'}.`);
      }
    }
    const before = messages.length;
    if (allowed.length > 0) {
      const values = allowed.map(quoteAllowed);
      if (types.includes('null') && !allowed.includes(null)) values.push('empty');
      messages.push(
        values.length === 1
          ? `${label} must be ${values[0]}.`
          : `${label} must be one of ${values.slice(0, -1).join(', ')} or ${values.at(-1)}.`
      );
    } else if (types.length > 0) {
      const names = types.map((type) => (type === 'null' ? 'empty' : `a ${type}`));
      messages.push(`${label} must be ${names.join(' or ')}.`);
    }
    messages.push(...other);
    if (messages.length === before) messages.push(`${label} does not match its schema.`);
  }
  return [...new Set(messages)];
}

/** `validateOutput` with `readableSchemaErrors`, for people who fix the value by hand. */
export function validateOutputReadable(
  output: unknown,
  schema: Record<string, unknown>
): ValidationResult {
  const validate = getEigenpalAjv().compile(schema);
  if (validate(output)) return { valid: true, errors: [] };
  return { valid: false, errors: readableSchemaErrors(validate.errors ?? []) };
}
