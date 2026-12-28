/**
 * Whether the JSON of a dataset example fits a schema of its automation: the one check `eigenpal check`
 * and the dataset import make.
 */
import { validateInput, type InputValidationIssue } from '../validation';

export function isDatasetSchema(value: unknown): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    ('type' in value || 'properties' in value || 'anyOf' in value || 'oneOf' in value)
  );
}

/** Field paths (in validateInput's `a.b[0]` form) that hold a `$file` reference. */
function fileRefFields(value: unknown, at = ''): string[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => fileRefFields(v, `${at}[${i}]`));
  if (!value || typeof value !== 'object') return [];
  if (typeof (value as Record<string, unknown>).$file === 'string') return [at || '<root>'];
  return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) =>
    fileRefFields(v, at ? `${at}.${k}` : k)
  );
}

/** Where `value` does not fit `schema`. A field that holds a `$file` reference fits any schema. */
export function datasetSchemaIssues(
  value: unknown,
  schema: Record<string, unknown>
): InputValidationIssue[] {
  let result: ReturnType<typeof validateInput>;
  try {
    result = validateInput(value, schema);
  } catch {
    return []; // A schema the validator cannot compile is the build's error, not the dataset's.
  }
  if (result.ok) return [];
  const refs = fileRefFields(value);
  return result.issues.filter(
    (i) => !refs.some((r) => i.field === r || i.field.startsWith(`${r}.`))
  );
}

/** An issue as people read it: `total: field is required`. */
export function datasetIssueText({ field, message }: InputValidationIssue): string {
  return `${field === '<root>' ? 'the input' : field}: ${message}`;
}
