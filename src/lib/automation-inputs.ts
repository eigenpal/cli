/**
 * The inputs of an automation, read from its JSON Schema: the fields `run`
 * takes as `--<name> <value>` and `automations get` lists.
 */

export type InputField = {
  name: string;
  /** string | number | integer | boolean | array | object | file | files (a list of files) | enum */
  type: string;
  required: boolean;
  /** Also accepts `null` (pass the flag value `null`). */
  nullable?: boolean;
  description?: string;
  enumValues?: string[];
};

/** The value placeholder of an input, such as `string`, `string|null` or `enum: a|b`. */
export function inputTypeLabel(field: InputField): string {
  const type = field.enumValues ? `enum: ${field.enumValues.join('|')}` : field.type;
  return field.nullable ? `${type}|null` : type;
}

type JsonSchemaProperty = {
  type?: unknown;
  description?: unknown;
  enum?: unknown;
  format?: unknown;
  anyOf?: unknown;
  oneOf?: unknown;
  /** `file()` of the SDK: `{ fileId }`, given on the command line as a local path. */
  'x-eigenpal-type'?: unknown;
};

/**
 * One property's type, with `null` split off: `type: ['string', 'null']` and
 * zod's `.nullable()` (`anyOf: [{ type: 'string' }, { type: 'null' }]`) both
 * read as a nullable string.
 */
function jsonSchemaField(prop: JsonSchemaProperty): {
  type: string;
  nullable: boolean;
  enumValues?: string[];
} {
  const variants = Array.isArray(prop.anyOf) ? prop.anyOf : prop.oneOf;
  if (Array.isArray(variants)) {
    const isNull = (v: unknown) => (v as JsonSchemaProperty | null)?.type === 'null';
    const rest = variants.filter((v) => !isNull(v)) as JsonSchemaProperty[];
    if (rest.length === 1 && rest.length < variants.length) {
      return { ...jsonSchemaField(rest[0]!), nullable: true };
    }
  }
  const types = Array.isArray(prop.type) ? prop.type.map(String) : [prop.type];
  const nullable = types.includes('null');
  if (prop['x-eigenpal-type'] === 'file') return { type: 'file', nullable };
  const nonNull = types.filter((t) => t !== 'null');
  // `z.array(file())`: a list of files, given as one path per --input <name>=<path>.
  const items = (prop as { items?: unknown }).items as JsonSchemaProperty | undefined;
  if (nonNull.length === 1 && nonNull[0] === 'array' && items?.['x-eigenpal-type'] === 'file')
    return { type: 'files', nullable };
  if (Array.isArray(prop.enum)) {
    const values = prop.enum.filter((v) => v !== null).map(String);
    return { type: 'enum', nullable: nullable || prop.enum.includes(null), enumValues: values };
  }
  const type = nonNull.length === 1 && typeof nonNull[0] === 'string' ? nonNull[0] : 'object';
  return { type, nullable };
}

/** Top-level properties of a JSON Schema object (a workflow's or an agent's input). */
export function fieldsFromJsonSchema(schema: unknown): InputField[] {
  const object = schema as {
    properties?: Record<string, JsonSchemaProperty>;
    required?: unknown;
  } | null;
  if (!object?.properties) return [];
  const required = new Set(Array.isArray(object.required) ? object.required.map(String) : []);
  return Object.entries(object.properties).map(([name, prop]) => {
    const { type, nullable, enumValues } = jsonSchemaField(prop);
    return {
      name,
      type,
      required: required.has(name),
      ...(nullable ? { nullable: true } : {}),
      ...(typeof prop.description === 'string' ? { description: prop.description } : {}),
      ...(enumValues ? { enumValues } : {}),
    };
  });
}
