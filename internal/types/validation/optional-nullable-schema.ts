// Structured extraction steps (ai.extract, ai.vision) treat an optional field
// the document does not contain as `null`: OpenAI strict mode requires every
// key, so optionality becomes nullability, and other providers are prompted
// with the same contract. The provider request, the processor-boundary
// validation, and the types downstream steps see must all agree on it.

interface Options {
  /**
   * Also list every key in `required`, matching OpenAI strict-mode semantics
   * ("all fields required, use null for absent values") so `zodResponseFormat`
   * accepts the converted schema. Leaves `enum` / `const` untouched so the
   * request shape stays what strict mode already accepts.
   */
  requireAll?: boolean;
  /**
   * Add `null` to required properties too, keeping `required` as declared. Use
   * it for the extraction request only: the model may then answer "not in the
   * document" for any field instead of inventing `""` or `0`, and
   * `requiredFieldsLeftNull` finds the required ones it could not fill.
   *
   * A required yes/no field (`type: 'boolean'`) stays true or false: a document
   * that does not say yes answers no, so `null` would only turn a "no" into a
   * failed step. Make it nullable in the schema to let the model say "unknown".
   */
  allNullable?: boolean;
}

/** Keywords whose value is a map of name -> subschema. */
const SCHEMA_MAP_KEYS = ['properties', 'patternProperties', '$defs', 'definitions'] as const;
/** Keywords whose value is a subschema or a list of subschemas. */
const SUBSCHEMA_KEYS = [
  'items',
  'prefixItems',
  'additionalProperties',
  'anyOf',
  'oneOf',
  'not',
  'if',
  'then',
  'else',
] as const;

/**
 * Add `null` to every optional (not `required`) property, recursively.
 *
 * Default mode keeps `required` as declared: use it to validate step output and
 * to type it for downstream steps. An optional field may be missing or `null`;
 * a required one must be present and typed. Only real schema positions are
 * walked, so a field literally named `properties` or an object-valued
 * `enum`/`default` is never mistaken for a schema node.
 */
export function makeOptionalNullable(value: unknown, options: Options = {}): unknown {
  return walk(value, options, new Set());
}

function walk(value: unknown, options: Options, inheritedRequired: ReadonlySet<string>): unknown {
  if (Array.isArray(value)) return value.map((item) => walk(item, options, new Set()));
  if (value === null || typeof value !== 'object') return value;
  const out: Record<string, unknown> = options.requireAll
    ? { ...(value as Record<string, unknown>) }
    : collapseNullable(value as Record<string, unknown>);

  // `required` on a node also applies to properties declared in its allOf branches.
  const required = new Set([
    ...inheritedRequired,
    ...(Array.isArray(out.required) ? (out.required as string[]) : []),
  ]);

  for (const key of SCHEMA_MAP_KEYS) {
    const map = out[key];
    if (!map || typeof map !== 'object' || Array.isArray(map)) continue;
    const next: Record<string, unknown> = {};
    for (const [name, sub] of Object.entries(map as Record<string, unknown>)) {
      next[name] = walk(sub, options, new Set());
    }
    out[key] = next;
  }
  for (const key of SUBSCHEMA_KEYS) {
    if (out[key] !== undefined) out[key] = walk(out[key], options, new Set());
  }
  if (Array.isArray(out.allOf)) {
    out.allOf = out.allOf.map((branch) => walk(branch, options, required));
  }

  const props = out.properties as Record<string, unknown> | undefined;
  if (props && typeof props === 'object' && !Array.isArray(props)) {
    for (const name of Object.keys(props)) {
      if (!required.has(name)) props[name] = addNull(props[name], options);
      else if (options.allNullable && !isBoolean(props[name]))
        props[name] = addNull(props[name], options);
    }
    if (options.requireAll) out.required = Object.keys(props);
  }
  return out;
}

/** Keywords that may sit beside `anyOf` on a zod `.nullable()` node without changing what it accepts. */
const ANNOTATION_KEYS = new Set(['anyOf', 'description', 'title', 'default']);
/** Composition keywords: a branch with one of them is not a single schema to widen in place. */
const COMPOSITION_KEYS = ['anyOf', 'oneOf', 'allOf', '$ref', 'not', 'if'];

/**
 * zod writes `.nullable()` as `{ anyOf: [field, { type: 'null' }] }` for an enum, an integer, a literal or a
 * field with `.describe()` before `.nullable()`. Grounded extraction does not take `anyOf`, so that one
 * nullable field would move the whole step off it. Rewrite it as the one schema it means: `type` gains
 * `'null'`, and an `enum` (or `const`) lists `null`, the same form `addNull` gives an optional field. Any
 * other `anyOf` stays as written.
 */
function collapseNullable(node: Record<string, unknown>): Record<string, unknown> {
  const branches = node.anyOf;
  if (!Array.isArray(branches) || branches.length !== 2) return { ...node };
  if (Object.keys(node).some((k) => !ANNOTATION_KEYS.has(k))) return { ...node };
  const isNull = (b: unknown) =>
    b !== null &&
    typeof b === 'object' &&
    Object.keys(b).length === 1 &&
    (b as Record<string, unknown>).type === 'null';
  const field = branches.find((b) => !isNull(b));
  if (!branches.some(isNull) || field === undefined || field === null || typeof field !== 'object')
    return { ...node };
  const inner = field as Record<string, unknown>;
  if (typeof inner.type !== 'string' || inner.type === 'null') return { ...node };
  if (COMPOSITION_KEYS.some((k) => k in inner)) return { ...node };
  const { anyOf: _anyOf, ...annotations } = node;
  const out: Record<string, unknown> = { ...inner, ...annotations, type: [inner.type, 'null'] };
  if (out.const !== undefined) {
    out.enum = [out.const, null];
    delete out.const;
  } else if (Array.isArray(out.enum) && !out.enum.includes(null)) {
    out.enum = [...out.enum, null];
  }
  return out;
}

/** A plain yes/no field: `{ type: 'boolean' }` (with a description or a default, nothing that widens it). */
function isBoolean(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === 'object' &&
    (value as Record<string, unknown>).type === 'boolean' &&
    !('anyOf' in value) &&
    !('oneOf' in value)
  );
}

function addNull(value: unknown, options: Options): unknown {
  if (value === null || typeof value !== 'object') return value;
  const node = { ...(value as Record<string, unknown>) };
  if (node.type === 'null') return node;
  if (Array.isArray(node.type) && node.type.includes('null')) return node;
  if (!options.requireAll) {
    // Widen value constraints in place rather than wrapping in `anyOf`, which
    // the grounded extraction path does not support. A fixed value becomes a
    // two-value enum; `enum` constrains values independently of `type`, so
    // null must be listed there too.
    if (node.const !== undefined) {
      node.enum = [node.const, null];
      delete node.const;
    } else if (Array.isArray(node.enum) && !node.enum.includes(null)) {
      node.enum = [...node.enum, null];
    }
    if (Array.isArray(node.enum) && node.type === undefined) return node;
  }
  if (typeof node.type === 'string') {
    node.type = [node.type, 'null'];
    return node;
  }
  if (Array.isArray(node.type)) {
    node.type = [...node.type, 'null'];
    return node;
  }
  // Type-less node (anyOf/oneOf/allOf/$ref/enum/const): offer null as an alternative.
  if (Array.isArray(node.anyOf)) {
    if (!node.anyOf.some((s) => (s as Record<string, unknown>)?.type === 'null')) {
      node.anyOf = [...node.anyOf, { type: 'null' }];
    }
    return node;
  }
  return { anyOf: [node, { type: 'null' }] };
}

/**
 * Paths of required properties whose value is `null`, read against the schema
 * as declared (before `makeOptionalNullable`). Used after an extraction request
 * built with `allNullable`: a null required field means the document did not
 * contain it. Paths read like `total` or `lines[2].description`.
 */
export function requiredFieldsLeftNull(schema: unknown, value: unknown): string[] {
  const out: string[] = [];
  collectNullRequired(schema, value, '', new Set(), out);
  return out;
}

function collectNullRequired(
  schema: unknown,
  value: unknown,
  path: string,
  inheritedRequired: ReadonlySet<string>,
  out: string[]
): void {
  if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) return;
  if (value === null || typeof value !== 'object') return;
  const node = schema as Record<string, unknown>;
  if (Array.isArray(value)) {
    if (node.items && typeof node.items === 'object' && !Array.isArray(node.items)) {
      value.forEach((item, index) =>
        collectNullRequired(node.items, item, `${path}[${index}]`, new Set(), out)
      );
    }
    return;
  }
  const record = value as Record<string, unknown>;
  const required = new Set([
    ...inheritedRequired,
    ...(Array.isArray(node.required) ? (node.required as string[]) : []),
  ]);
  if (Array.isArray(node.allOf)) {
    for (const branch of node.allOf) collectNullRequired(branch, value, path, required, out);
  }
  const props = node.properties;
  if (!props || typeof props !== 'object' || Array.isArray(props)) return;
  for (const [name, sub] of Object.entries(props as Record<string, unknown>)) {
    const childPath = path ? `${path}.${name}` : name;
    const child = record[name];
    if (child === null) {
      if (required.has(name) && !allowsNull(sub)) out.push(childPath);
      continue;
    }
    collectNullRequired(sub, child, childPath, new Set(), out);
  }
}

function allowsNull(schema: unknown): boolean {
  if (schema === null || typeof schema !== 'object') return true;
  const node = schema as Record<string, unknown>;
  if (node.type === 'null') return true;
  if (Array.isArray(node.type) && node.type.includes('null')) return true;
  if (Array.isArray(node.enum) && node.enum.includes(null)) return true;
  if (node.const === null) return true;
  for (const key of ['anyOf', 'oneOf'] as const) {
    if (Array.isArray(node[key]) && (node[key] as unknown[]).some(allowsNull)) return true;
  }
  // A schema with no constraint on the value (`{}`) accepts null too.
  return Object.keys(node).every((key) => key === 'description' || key === 'title');
}
