/**
 * The declared order of a JSON Schema's properties. A stored definition lives in a Postgres `jsonb` column,
 * which keeps object keys sorted by length, not as written, so a form or a JSON view read from it lists
 * `total, vendor, currency` where the code said `vendor, currency, total`. When a definition is built, the
 * declared order is recorded beside the schema ({@link propertyOrderOf}); readers put it back on every object
 * schema under this keyword ({@link withPropertyOrder}, an annotation validation ignores) and list
 * properties and values in that order.
 */
export const PROPERTY_ORDER_KEY = 'x-eigenpal-order';

type Node = Record<string, unknown>;

function isNode(value: unknown): value is Node {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The declared order of a schema's properties, compact: `o` the names of an object schema, `p` the order
 * inside each property, `i` inside array items, `a` inside each anyOf/oneOf branch. Recorded beside a stored
 * schema (`propertyOrder` of an SDK definition) and put back with {@link withPropertyOrder}. Undefined when
 * the schema has no object in it.
 */
export interface PropertyOrder {
  o?: string[];
  p?: Record<string, PropertyOrder>;
  i?: PropertyOrder;
  a?: Array<PropertyOrder | null>;
}

export function propertyOrderOf(schema: unknown): PropertyOrder | undefined {
  if (!isNode(schema)) return undefined;
  const out: PropertyOrder = {};
  if (isNode(schema.properties)) {
    out.o = Object.keys(schema.properties);
    const children = Object.entries(schema.properties).flatMap(([name, child]) => {
      const order = propertyOrderOf(child);
      return order ? [[name, order] as const] : [];
    });
    if (children.length) out.p = Object.fromEntries(children);
  }
  const items = propertyOrderOf(schema.items);
  if (items) out.i = items;
  const union = schema.anyOf ?? schema.oneOf;
  if (Array.isArray(union)) {
    const branches = union.map((branch) => propertyOrderOf(branch) ?? null);
    if (branches.some((branch) => branch !== null)) out.a = branches;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * A workflow manifest with the declared order of its input and output schemas recorded beside them
 * (`propertyOrder`). A build writes manifests as canonical JSON, which sorts every object's keys, so the
 * order the code declared has to travel as these arrays; the stored definition reads it back
 * ({@link manifestPropertyOrder}). Call it on the manifest as compiled, before canonical JSON.
 */
export function withManifestPropertyOrder<
  T extends { inputSchema?: unknown; outputSchema?: unknown },
>(manifest: T): T {
  const inputSchema = propertyOrderOf(manifest.inputSchema);
  const outputSchema = propertyOrderOf(manifest.outputSchema);
  const outline = (manifest as { outline?: unknown }).outline;
  const ordered = Array.isArray(outline)
    ? { ...manifest, outline: outline.map(outlineNodeInOrder) }
    : manifest;
  if (!inputSchema && !outputSchema) return ordered;
  return {
    ...ordered,
    propertyOrder: {
      ...(inputSchema ? { inputSchema } : {}),
      ...(outputSchema ? { outputSchema } : {}),
    },
  };
}

/**
 * An outline node (and the nodes inside it) with the declared order marked on the output schema it carries
 * (a createStep step's output, the output of the workflow or agent an invoke runs), so a canvas card lists
 * those fields as the code declares them after canonical JSON and storage sorted the keys.
 */
function outlineNodeInOrder(node: unknown): unknown {
  if (!isNode(node)) return node;
  const out: Node = { ...node };
  if (isNode(node.outputSchema)) out.outputSchema = withPropertyOrder(node.outputSchema);
  if (Array.isArray(node.groups))
    out.groups = node.groups.map((group) =>
      isNode(group) && Array.isArray(group.nodes)
        ? { ...group, nodes: group.nodes.map(outlineNodeInOrder) }
        : group
    );
  return out;
}

/** The order a build recorded in a manifest ({@link withManifestPropertyOrder}), if it did. */
export function manifestPropertyOrder(
  manifest: unknown,
  which: 'inputSchema' | 'outputSchema'
): PropertyOrder | undefined {
  if (!isNode(manifest) || !isNode(manifest.propertyOrder)) return undefined;
  const order = manifest.propertyOrder[which];
  return isNode(order) ? (order as PropertyOrder) : undefined;
}

/**
 * A copy of the schema with the declared property order on every object schema in it: from `order` (what
 * {@link propertyOrderOf} recorded before storage reordered the keys), else the schema's own key order.
 */
export function withPropertyOrder<T>(schema: T, order?: unknown): T {
  if (!isNode(schema)) return schema;
  const tree = isNode(order) ? (order as PropertyOrder) : undefined;
  const out: Node = { ...schema };
  if (isNode(schema.properties)) {
    const properties = schema.properties;
    out.properties = Object.fromEntries(
      Object.entries(properties).map(([name, child]) => [
        name,
        withPropertyOrder(child, tree ? (tree.p?.[name] ?? {}) : undefined),
      ])
    );
    if (!Array.isArray(schema[PROPERTY_ORDER_KEY]))
      out[PROPERTY_ORDER_KEY] = Array.isArray(tree?.o) ? tree.o : Object.keys(properties);
  }
  if (isNode(schema.items))
    out.items = withPropertyOrder(schema.items, tree ? (tree.i ?? {}) : undefined);
  for (const key of ['anyOf', 'oneOf'] as const) {
    const union = schema[key];
    if (Array.isArray(union))
      out[key] = union.map((branch, index) =>
        withPropertyOrder(branch, tree ? (tree.a?.[index] ?? {}) : undefined)
      );
  }
  return out as T;
}

/** The property names of an object schema in declared order (stored order when none is recorded). */
export function orderedPropertyNames(schema: unknown): string[] {
  if (!isNode(schema) || !isNode(schema.properties)) return [];
  const names = Object.keys(schema.properties);
  const order = schema[PROPERTY_ORDER_KEY];
  if (!Array.isArray(order)) return names;
  const declared = order.filter((name): name is string => names.includes(name as string));
  return [...declared, ...names.filter((name) => !declared.includes(name))];
}

/**
 * A marked schema ({@link withPropertyOrder}) as plain JSON Schema: the order is the order of its keys, the
 * mark is gone. For an answer a client reads, where a key order survives and our keyword means nothing.
 */
export function plainOrderedSchema(schema: Node): Node {
  const { [PROPERTY_ORDER_KEY]: _order, ...out } = schema;
  const plain = (value: unknown) => (isNode(value) ? plainOrderedSchema(value) : value);
  const { properties } = schema;
  if (isNode(properties))
    out.properties = Object.fromEntries(
      orderedPropertyNames(schema).map((name) => [name, plain(properties[name])])
    );
  if (isNode(schema.items)) out.items = plain(schema.items);
  for (const key of ['anyOf', 'oneOf'] as const)
    if (Array.isArray(schema[key])) out[key] = schema[key].map(plain);
  return out;
}

/** The object schema a value is checked against: the schema itself, or the object branch of a nullable. */
function objectBranch(schema: unknown): Node | undefined {
  if (!isNode(schema)) return undefined;
  if (isNode(schema.properties)) return schema;
  const union = schema.anyOf ?? schema.oneOf;
  if (Array.isArray(union)) return union.map(objectBranch).find((branch) => branch !== undefined);
  return undefined;
}

/**
 * The value with its object keys in the schema's declared order, at every depth the schema describes;
 * keys the schema does not name follow in their own order. For display only: nothing changes but order.
 */
export function orderBySchema<T>(value: T, schema: unknown): T {
  if (Array.isArray(value)) {
    const items = isNode(schema) ? schema.items : undefined;
    return value.map((item) => orderBySchema(item, items)) as T;
  }
  if (!isNode(value)) return value;
  const branch = objectBranch(schema);
  if (!branch) return value;
  const properties = branch.properties as Node;
  const names = orderedPropertyNames(branch).filter((name) => Object.hasOwn(value, name));
  const rest = Object.keys(value).filter((key) => !names.includes(key));
  return Object.fromEntries([
    ...names.map((name) => [name, orderBySchema(value[name], properties[name])]),
    ...rest.map((key) => [key, value[key]]),
  ]) as T;
}

/**
 * The key order of a value itself, for data stored without a schema to carry it (a review step given
 * `data` and no `schema`): `o` the keys of an object, `p` the order inside each of them, `i` inside array
 * items (the keys of every item, first seen first). Undefined when the value holds no object.
 */
export function valueOrderOf(value: unknown): PropertyOrder | undefined {
  if (Array.isArray(value)) {
    const merged = value.map(valueOrderOf).reduce(mergeOrders, undefined);
    return merged ? { i: merged } : undefined;
  }
  if (!isNode(value)) return undefined;
  const out: PropertyOrder = { o: Object.keys(value) };
  const children = Object.entries(value).flatMap(([key, child]) => {
    const order = valueOrderOf(child);
    return order ? [[key, order] as const] : [];
  });
  if (children.length) out.p = Object.fromEntries(children);
  return out;
}

function mergeOrders(
  a: PropertyOrder | undefined,
  b: PropertyOrder | undefined
): PropertyOrder | undefined {
  if (!a || !b) return a ?? b;
  const out: PropertyOrder = {};
  if (a.o || b.o) out.o = [...new Set([...(a.o ?? []), ...(b.o ?? [])])];
  const keys = new Set([...Object.keys(a.p ?? {}), ...Object.keys(b.p ?? {})]);
  if (keys.size) {
    out.p = Object.fromEntries(
      [...keys].map((key) => [key, mergeOrders(a.p?.[key], b.p?.[key]) ?? {}])
    );
  }
  const items = mergeOrders(a.i, b.i);
  if (items) out.i = items;
  return out;
}

/**
 * The value with its object keys in a recorded order ({@link valueOrderOf}), at every depth the order
 * describes; keys it does not name follow in their own order. For display only: nothing changes but order.
 */
export function orderByValueOrder<T>(value: T, order: unknown): T {
  if (!isNode(order)) return value;
  const tree = order as PropertyOrder;
  if (Array.isArray(value)) return value.map((item) => orderByValueOrder(item, tree.i)) as T;
  if (!isNode(value)) return value;
  const names = (Array.isArray(tree.o) ? tree.o : []).filter((name) => Object.hasOwn(value, name));
  const rest = Object.keys(value).filter((key) => !names.includes(key));
  return Object.fromEntries(
    [...names, ...rest].map((key) => [key, orderByValueOrder(value[key], tree.p?.[key])])
  ) as T;
}
