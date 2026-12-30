/**
 * What a workflow's code says that its manifest cannot, read from TypeScript itself. A step written as
 * `execute: ({ input }) => routePayment(input)` declares no schema, yet its types are known: this asks the type
 * checker for them and writes them as JSON Schema, for Studio to show. Settings that a selector computes, what
 * an invoke passes on and what a loop goes over are given as the code writes them.
 *
 * The server build runs this file in the code sandbox, after the type check, with the project's own TypeScript
 * (`stepTypesProgram`). It is sent there as text, so it imports nothing but types and is given `ts`.
 */
import type * as TS from 'typescript-api';

type Schema = Record<string, unknown>;
export interface CodeField {
  name: string;
  code: string;
  /**
   * A function or a table picks the value by what the run is given (`rulesFor(input.market)`). The outline ran
   * it on a stand-in, so a value it has for this setting is one outcome, not what the setting is.
   */
  picked?: true;
}
export interface StepTypes {
  /** What the step is given. For inline code: each thing it reads (`input`, `steps.parse`), by that name. */
  input?: Schema;
  output?: Schema;
  /**
   * A platform step of which some settings are computed: the others, as data. A read is a template
   * (`{{ steps.parse.output.text }}`) and a zod schema is JSON Schema, as in the manifest's outline.
   */
  settings?: Record<string, unknown>;
  /**
   * Settings as the code writes them, in its order (a stored object has none): the computed ones of a
   * platform step, everything an invoke passes. What is spread has the name `...`, input that is no object
   * literal the empty name.
   */
  inCode?: CodeField[];
  /** An invoke: whether the step waits for the run it starts. Absent when the code computes it. */
  wait?: boolean;
  /** An invoke whose target the code picks: that code. */
  target?: string;
  /** A loop: the list as written, and the type of one item. */
  items?: string;
  item?: Schema;
}
export interface WorkflowTypes {
  /** By step id. */
  steps: Record<string, StepTypes>;
  /** What `.output()` returns, for a workflow that declares no `outputSchema`. */
  output?: Schema;
}
/** By workflow name. */
export type ProjectTypes = Record<string, WorkflowTypes>;

/** Past these a type is cut short (`{}`): an SDK or library type can go on for thousands of fields. */
const MAX_DEPTH = 8;
const MAX_FIELDS = 100;
const MAX_NODES = 1_500;
/** Code is shown on one line, cut at this length. */
const MAX_CODE = 300;

interface Field {
  name: string;
  value: TS.Expression;
  /** Which field it is, or which fields, is only known when it runs. */
  computed?: boolean;
}

/** The calls of a chain that add a step this reads. */
const STEP_CALLS = new Set(['step', 'invoke', 'forEach']);

export function readStepTypes(
  ts: typeof TS,
  program: TS.Program,
  /** Per workflow, its entry file first and then the project files it imports; absolute paths. */
  workflows: Record<string, readonly string[]>
): ProjectTypes {
  const checker = program.getTypeChecker();
  const { TypeFlags, SymbolFlags } = ts;

  function schemaOf(root: TS.Type, at: TS.Node): Schema {
    let nodes = 0;
    const visit = (type: TS.Type, open: readonly TS.Type[]): Schema => {
      nodes += 1;
      if (nodes > MAX_NODES || open.length > MAX_DEPTH || open.includes(type)) return {};
      const { flags } = type;
      if (flags & TypeFlags.Null) return { type: 'null' };
      if (type.isStringLiteral()) return { type: 'string', const: type.value };
      if (type.isNumberLiteral()) return { type: 'number', const: type.value };
      if (flags & TypeFlags.BooleanLiteral)
        return { type: 'boolean', const: checker.typeToString(type) === 'true' };
      if (flags & TypeFlags.StringLike) return { type: 'string' };
      if (flags & TypeFlags.NumberLike) return { type: 'number' };
      if (type.isUnion()) return union(type.types, open);
      // `unknown`, `any`, `never` and a type parameter say nothing about the value.
      if (!(flags & (TypeFlags.Object | TypeFlags.Intersection))) return {};

      const name = type.aliasSymbol?.name ?? type.getSymbol()?.name;
      if (name === 'FileRef') return { 'x-eigenpal-type': 'file' };
      if (name === 'Date') return { type: 'string', format: 'date-time' };
      const inside = [...open, type];
      if (checker.isArrayType(type) || checker.isTupleType(type)) {
        const items = checker.getTypeArguments(type as TS.TypeReference);
        const item =
          items.length === 1 ? visit(items[0]!, inside) : items.length ? union(items, inside) : {};
        return { type: 'array', items: item };
      }
      return object(checker.getPropertiesOfType(type), type, inside);
    };

    const object = (fields: TS.Symbol[], type: TS.Type, open: readonly TS.Type[]): Schema => {
      const properties: Schema = {};
      const required: string[] = [];
      for (const field of fields.slice(0, MAX_FIELDS)) {
        // `__@iterator` and the like: a symbol, never a key of the stored JSON.
        if (field.name.startsWith('__@')) continue;
        const given = checker.getTypeOfSymbolAtLocation(field, at);
        const value = checker.getNonNullableType(given);
        // A method is not data either.
        if (value.getCallSignatures().length) continue;
        const schema = visit(given, open);
        const description = ts.displayPartsToString(field.getDocumentationComment(checker)).trim();
        properties[field.name] = description ? { ...schema, description } : schema;
        if (!(field.flags & SymbolFlags.Optional) && !admitsUndefined(given))
          required.push(field.name);
      }
      const rest = checker.getIndexTypeOfType(type, ts.IndexKind.String);
      return {
        type: 'object',
        ...(Object.keys(properties).length
          ? { properties, 'x-eigenpal-order': Object.keys(properties) }
          : {}),
        ...(required.length ? { required } : {}),
        ...(rest ? { additionalProperties: visit(rest, open) } : {}),
      };
    };

    const union = (types: readonly TS.Type[], open: readonly TS.Type[]): Schema => {
      const real = types.filter((type) => !(type.flags & (TypeFlags.Undefined | TypeFlags.Void)));
      const some = real.filter((type) => !(type.flags & TypeFlags.Null));
      const nullable = some.length < real.length;
      const options: Schema[] = [];
      const add = (schema: Schema) => {
        if (!options.some((one) => JSON.stringify(one) === JSON.stringify(schema)))
          options.push(schema);
      };
      const literals = (type: 'string' | 'number', values: (string | number)[]) =>
        // TypeScript keeps them in the order it met them, which another file can change.
        values.length &&
        add(values.length === 1 ? { type, const: values[0] } : { type, enum: values.sort() });
      literals(
        'string',
        some.flatMap((type) => (type.isStringLiteral() ? [type.value] : []))
      );
      literals(
        'number',
        some.flatMap((type) => (type.isNumberLiteral() ? [type.value] : []))
      );
      const booleans = some.filter((type) => type.flags & TypeFlags.BooleanLiteral);
      if (booleans.length > 1) add({ type: 'boolean' });
      for (const type of some) {
        if (type.isStringLiteral() || type.isNumberLiteral()) continue;
        if (booleans.length > 1 && booleans.includes(type)) continue;
        add(visit(type, open));
      }
      if (nullable) options.push({ type: 'null' });
      return options.length === 1 ? options[0]! : options.length ? { anyOf: options } : {};
    };
    return visit(root, []);
  }

  const admitsUndefined = (type: TS.Type): boolean =>
    type.isUnion()
      ? type.types.some(admitsUndefined)
      : Boolean(type.flags & (TypeFlags.Undefined | TypeFlags.Void));

  /** Whether the type says anything: not `any`, `unknown`, `void` or `never`. */
  const says = (type: TS.Type): boolean =>
    !(
      type.flags &
      (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.Void | TypeFlags.Undefined | TypeFlags.Never)
    );

  /** The function an expression is: written in place, or declared elsewhere in the project and named here. */
  function functionOf(node: TS.Expression): TS.FunctionLikeDeclaration | undefined {
    if (ts.isParenthesizedExpression(node)) return functionOf(node.expression);
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return node;
    if (!ts.isIdentifier(node)) return undefined;
    let symbol = checker.getSymbolAtLocation(node);
    if (symbol && symbol.flags & SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const declared = symbol?.valueDeclaration;
    if (!declared) return undefined;
    if (ts.isFunctionDeclaration(declared)) return declared;
    return ts.isVariableDeclaration(declared) &&
      declared.initializer &&
      !ts.isIdentifier(declared.initializer)
      ? functionOf(declared.initializer)
      : undefined;
  }

  /**
   * What inline code reads of its context: `input` and `steps.<id>`, each as a whole or, when only some of its
   * fields are used, with those.
   */
  function readsOf(code: TS.FunctionLikeDeclaration): Schema | undefined {
    const context = code.parameters[0];
    const reads = new Map<string, { type: TS.Type; at: TS.Node; fields: Set<string> | null }>();
    const read = (name: string, type: TS.Type, at: TS.Node, field: string | null) => {
      const seen = reads.get(name);
      if (!seen) reads.set(name, { type, at, fields: field === null ? null : new Set([field]) });
      else if (field === null) seen.fields = null;
      else seen.fields?.add(field);
    };
    let followed = true;
    /** `value` is the context (`[]`), its `steps` (`['steps']`), or something read (`['steps', 'parse']`). */
    const follow = (
      path: readonly string[],
      type: TS.Type,
      at: TS.Node,
      use: TS.Node | null
    ): void => {
      const known = path[0] === 'input' ? 1 : 2;
      if (path.length && path[0] !== 'input' && path[0] !== 'steps') return;
      const next = memberOf(use);
      if (path.length >= known) {
        const name = path.slice(0, known).join('.');
        const field =
          next && checker.getPropertyOfType(checker.getNonNullableType(type), next.name);
        // A method of the value (`input.lines` is a field, `steps.rows.map` is not) uses all of it.
        const method =
          field && checker.getTypeOfSymbolAtLocation(field, at).getCallSignatures().length > 0;
        read(name, type, at, field && !method ? field.name : null);
        return;
      }
      if (!next) {
        // The context, or all of `steps`, is handed on: what is read of it is not in this function.
        followed = false;
        return;
      }
      follow([...path, next.name], checker.getTypeAtLocation(next.node), next.node, next.node);
    };
    /** `{ input: { amount }, steps }`: the names a pattern takes out of what is at `path`. */
    const unpack = (path: readonly string[], pattern: TS.BindingName, type: TS.Type): void => {
      if (ts.isIdentifier(pattern)) return uses(path, pattern);
      if (!ts.isObjectBindingPattern(pattern)) return void (followed = false);
      for (const element of pattern.elements) {
        const key = element.propertyName ?? element.name;
        if (element.dotDotDotToken || !ts.isIdentifier(key)) return void (followed = false);
        const symbol = checker.getPropertyOfType(checker.getNonNullableType(type), key.text);
        const value = symbol && checker.getTypeOfSymbolAtLocation(symbol, pattern);
        if (path.length === (path[0] === 'input' ? 1 : 2))
          read(path.join('.'), type, pattern, key.text);
        else if (value) unpack([...path, key.text], element.name, value);
      }
    };
    /** Every use of a name inside the function. */
    const uses = (path: readonly string[], name: TS.Identifier): void => {
      if (path.length && path[0] !== 'input' && path[0] !== 'steps') return;
      const symbol = checker.getSymbolAtLocation(name);
      const walk = (node: TS.Node): void => {
        if (ts.isIdentifier(node) && node !== name && referenced(node) === symbol) {
          const from = ts.isVariableDeclaration(node.parent) && node.parent.initializer === node;
          if (from && ts.isObjectBindingPattern((node.parent as TS.VariableDeclaration).name))
            unpack(
              path,
              (node.parent as TS.VariableDeclaration).name,
              checker.getTypeAtLocation(node)
            );
          else follow(path, checker.getTypeAtLocation(node), node, node);
        }
        ts.forEachChild(node, walk);
      };
      if (code.body) walk(code.body);
    };
    if (context) unpack([], context.name, checker.getTypeAtLocation(context));
    if (!followed) return undefined;

    const properties: Schema = {};
    for (const [name, { type, at, fields }] of reads) {
      const whole = schemaOf(checker.getNonNullableType(type), at);
      const all = whole.properties as Schema | undefined;
      const names = fields && all ? Object.keys(all).filter((field) => fields.has(field)) : null;
      properties[name] =
        names && all
          ? {
              ...whole,
              properties: Object.fromEntries(names.map((field) => [field, all[field]])),
              'x-eigenpal-order': names,
              required: ((whole.required as string[] | undefined) ?? []).filter((field) =>
                names.includes(field)
              ),
            }
          : whole;
    }
    return {
      type: 'object',
      properties,
      'x-eigenpal-order': Object.keys(properties),
      required: Object.keys(properties),
    };
  }

  /** What an identifier stands for; `{ input }` written short in an object stands for the variable. */
  const referenced = (node: TS.Identifier): TS.Symbol | undefined =>
    ts.isShorthandPropertyAssignment(node.parent)
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);

  /** `x.name`, `x?.name`, `x!.name` and `x['name']` around `node`. */
  function memberOf(node: TS.Node | null): { name: string; node: TS.Expression } | null {
    let inner = node;
    while (
      inner &&
      (ts.isNonNullExpression(inner.parent) || ts.isParenthesizedExpression(inner.parent))
    )
      inner = inner.parent;
    const parent = inner?.parent;
    if (!inner || !parent) return null;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === inner)
      return { name: parent.name.text, node: parent };
    if (
      ts.isElementAccessExpression(parent) &&
      parent.expression === inner &&
      ts.isStringLiteralLike(parent.argumentExpression)
    )
      return { name: parent.argumentExpression.text, node: parent };
    return null;
  }

  /** `value as const`, `(value)`, `value!` and `value satisfies T` are `value`. */
  function bare(node: TS.Expression): TS.Expression {
    return ts.isAsExpression(node) ||
      ts.isParenthesizedExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isSatisfiesExpression(node)
      ? bare(node.expression)
      : node;
  }

  /** What a selector returns, or the value written in place of one. */
  function returned(node: TS.Expression): TS.Expression | undefined {
    const inner = bare(node);
    if (!ts.isArrowFunction(inner) && !ts.isFunctionExpression(inner)) return inner;
    if (!ts.isBlock(inner.body)) return bare(inner.body);
    const returns: TS.Expression[] = [];
    const walk = (at: TS.Node): void => {
      if (ts.isFunctionLike(at)) return;
      if (ts.isReturnStatement(at) && at.expression) returns.push(at.expression);
      ts.forEachChild(at, walk);
    };
    walk(inner.body);
    // More than one: which of them it is, is only known when it runs.
    return returns.length === 1 ? bare(returns[0]!) : undefined;
  }

  const printer = ts.createPrinter({ removeComments: true });
  function written(node: TS.Expression): string {
    const source = bare(node).getText();
    // Printed again only to leave out comments: the printer also rewrites `10_000`.
    const text = (
      /\/[/*]/.test(source)
        ? printer.printNode(ts.EmitHint.Expression, bare(node), node.getSourceFile())
        : source
    ).replace(/\s*\n\s*/g, ' ');
    return text.length > MAX_CODE ? `${text.slice(0, MAX_CODE - 1)}…` : text;
  }

  /** `steps.parse.text` as the path the outline writes for it, `steps.parse.output.text`. */
  function pathOf(node: TS.Expression): string[] | undefined {
    const inner = bare(node);
    if (ts.isPropertyAccessExpression(inner)) {
      const path = pathOf(inner.expression);
      if (path?.length === 1 && path[0] === 'steps') return [...path, inner.name.text, 'output'];
      return path && [...path, inner.name.text];
    }
    if (!ts.isIdentifier(inner) || !['input', 'steps', 'env'].includes(inner.text))
      return undefined;
    // The selector's own `{ input, steps, env }`, not a variable that is called the same.
    const declared = referenced(inner)?.valueDeclaration;
    return declared &&
      ts.isBindingElement(declared) &&
      !declared.propertyName &&
      ts.isParameter(declared.parent.parent)
      ? [inner.text]
      : undefined;
  }

  /** A value the code writes out: data, reads and constants. Undefined: it is computed. */
  function dataOf(node: TS.Expression, depth = 0): { value: unknown } | undefined {
    const inner = bare(node);
    if (depth > MAX_DEPTH) return undefined;
    if (ts.isStringLiteralLike(inner)) return { value: inner.text };
    if (ts.isNumericLiteral(inner)) return { value: Number(inner.text) };
    if (inner.kind === ts.SyntaxKind.TrueKeyword) return { value: true };
    if (inner.kind === ts.SyntaxKind.FalseKeyword) return { value: false };
    if (inner.kind === ts.SyntaxKind.NullKeyword) return { value: null };
    const path = pathOf(inner);
    if (path) return path.length > 1 || path[0] === 'input' ? { value: template(path) } : undefined;
    if (ts.isTemplateExpression(inner)) {
      let text = inner.head.text;
      for (const { expression, literal } of inner.templateSpans) {
        const read = pathOf(expression);
        if (!read) return undefined;
        text += template(read) + literal.text;
      }
      return { value: text };
    }
    if (ts.isArrayLiteralExpression(inner)) {
      const items = inner.elements.map((item) => dataOf(item, depth + 1));
      return items.every((item) => item !== undefined)
        ? { value: items.map((item) => item!.value) }
        : undefined;
    }
    if (ts.isObjectLiteralExpression(inner)) {
      const fields: Array<[string, unknown]> = [];
      for (const { name, value, computed } of fieldsOf(inner)) {
        const data = computed ? undefined : dataOf(value, depth + 1);
        if (!data) return undefined;
        fields.push([name, data.value]);
      }
      return { value: Object.fromEntries(fields) };
    }
    const schema = zodSchemaOf(inner);
    if (schema) return { value: schema };
    const constant = constantOf(inner);
    return constant === inner ? undefined : dataOf(constant, depth + 1);
  }

  /** What a `const` is set to, also one of another file; anything else as it is. */
  function constantOf(node: TS.Expression): TS.Expression {
    const inner = bare(node);
    if (!ts.isIdentifier(inner)) return inner;
    let symbol = referenced(inner);
    if (symbol && symbol.flags & SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const declared = symbol?.valueDeclaration;
    return declared &&
      ts.isVariableDeclaration(declared) &&
      declared.initializer &&
      ts.getCombinedNodeFlags(declared) & ts.NodeFlags.Const
      ? bare(declared.initializer)
      : inner;
  }
  const template = (path: readonly string[]) => `{{ ${path.join('.')} }}`;

  /** `schema: Invoice`: what a zod schema gives, by its type. */
  function zodSchemaOf(node: TS.Expression): Schema | undefined {
    const type = checker.getTypeAtLocation(node);
    const output = checker.getPropertyOfType(type, '_output');
    if (!output || !checker.getPropertyOfType(type, 'safeParse')) return undefined;
    const schema = schemaOf(checker.getTypeOfSymbolAtLocation(output, node), node);
    describe(schema, node);
    return schema;
  }

  /** What a zod schema says that its type does not: `.describe('...')`, and the order of its fields. */
  function describe(schema: Schema | undefined, node: TS.Expression, depth = 0): void {
    if (!schema || depth > MAX_DEPTH) return;
    let at = constantOf(node);
    while (at && ts.isCallExpression(at) && ts.isPropertyAccessExpression(at.expression)) {
      const { expression: callee, name } = at.expression;
      const [given] = at.arguments;
      if (name.text === 'describe' && given && ts.isStringLiteralLike(given))
        schema.description ??= given.text;
      if (name.text === 'array' && given)
        return describe(schema.items as Schema | undefined, given, depth + 1);
      if ((name.text === 'object' || name.text === 'extend') && given) {
        const fields = constantOf(given);
        const properties = schema.properties as Record<string, Schema> | undefined;
        if (properties && fields && ts.isObjectLiteralExpression(fields)) {
          const written = fieldsOf(fields).filter((field) => Object.hasOwn(properties, field.name));
          for (const field of written) describe(properties[field.name], field.value, depth + 1);
          if (name.text === 'object')
            schema['x-eigenpal-order'] = [
              ...new Set([...written.map((field) => field.name), ...Object.keys(properties)]),
            ];
        }
      }
      at = constantOf(callee);
    }
  }

  /** The fields of an object literal. What it spreads is `...`, and a name that is computed is `[name]`. */
  function fieldsOf(node: TS.ObjectLiteralExpression) {
    return node.properties.flatMap((property): Field[] => {
      if (ts.isSpreadAssignment(property))
        return [{ name: '...', value: property.expression, computed: true }];
      if (ts.isShorthandPropertyAssignment(property))
        return [{ name: property.name.text, value: property.name }];
      if (!ts.isPropertyAssignment(property)) return [];
      const { name, initializer: value } = property;
      if (ts.isComputedPropertyName(name))
        return [{ name: `[${written(name.expression)}]`, value, computed: true }];
      return [{ name: name.text, value }];
    });
  }

  const contains = (node: TS.Node, test: (at: TS.Node) => boolean): boolean =>
    test(node) || Boolean(ts.forEachChild(node, (child) => contains(child, test) || undefined));

  /** Whether a function takes one of several ways, itself or in a function of the project it calls. */
  function decides(code: TS.FunctionLikeDeclaration, open: readonly TS.Node[] = []): boolean {
    if (!code.body || open.includes(code)) return false;
    return contains(code.body, (at) => {
      if (
        ts.isConditionalExpression(at) ||
        ts.isIfStatement(at) ||
        ts.isSwitchStatement(at) ||
        ts.isTypeOfExpression(at)
      )
        return true;
      if (ts.isPrefixUnaryExpression(at)) return at.operator === ts.SyntaxKind.ExclamationToken;
      if (ts.isBinaryExpression(at)) return DECIDING.has(at.operatorToken.kind);
      if (ts.isElementAccessExpression(at)) return !ts.isLiteralExpression(at.argumentExpression);
      const called = ts.isCallExpression(at) && functionOf(at.expression);
      return Boolean(called && decides(called, [...open, code]));
    });
  }
  const DECIDING = new Set<TS.SyntaxKind>([
    ts.SyntaxKind.AmpersandAmpersandToken,
    ts.SyntaxKind.BarBarToken,
    ts.SyntaxKind.EqualsEqualsToken,
    ts.SyntaxKind.EqualsEqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsToken,
    ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ]);

  /** `CodeField.picked`: by a function that decides, a table (`RULES[input.market]`) or a method of one. */
  function isPicked(value: TS.Expression): boolean {
    /** Names of the functions around the value: what the selector is given, a loop's item, their variables. */
    const readsRun = (node: TS.Node): boolean =>
      contains(node, (at) => {
        if (!ts.isIdentifier(at)) return false;
        const declared = referenced(at)?.valueDeclaration;
        const around = declared && ts.findAncestor(declared, ts.isFunctionLike);
        return Boolean(
          around && around !== declared && ts.findAncestor(value, (parent) => parent === around)
        );
      });
    return contains(value, (at) => {
      if (ts.isElementAccessExpression(at))
        return readsRun(at.argumentExpression) && !readsRun(at.expression);
      if (!ts.isCallExpression(at) || !at.arguments.some(readsRun)) return false;
      const called = functionOf(at.expression);
      if (called) return decides(called);
      // `LEVELS.includes(input.level)`. What `JSON.stringify` makes of a stand-in is what was read.
      return (
        ts.isPropertyAccessExpression(at.expression) &&
        at.expression.expression.getText() !== 'JSON' &&
        !readsRun(at.expression.expression)
      );
    });
  }

  /** What a step is given, as the code writes it: all of it, or only what is not data. */
  function givenAs(
    input: TS.Expression,
    all: boolean
  ): Pick<StepTypes, 'settings' | 'inCode'> | undefined {
    const value = returned(input);
    if (!value) return undefined;
    if (!ts.isObjectLiteralExpression(value))
      return { inCode: [{ name: '', code: written(value) }] };
    const settings: Array<[string, unknown]> = [];
    const inCode: CodeField[] = [];
    for (const field of fieldsOf(value)) {
      const data = all || field.computed ? undefined : dataOf(field.value);
      if (data) settings.push([field.name, data.value]);
      else
        inCode.push({
          name: field.name,
          code: written(field.value),
          ...(!all && isPicked(field.value) ? { picked: true as const } : {}),
        });
    }
    return {
      ...(all ? {} : { settings: Object.fromEntries(settings) }),
      inCode,
    };
  }

  /** What `.output()` returns, for a `createWorkflow` that declares no `outputSchema`. */
  function outputIn(file: TS.SourceFile): Schema | undefined {
    let found: Schema | undefined;
    const walk = (node: TS.Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'output' &&
        node.arguments[0]
      ) {
        // Down the chain to what it starts with: a loop's or a lane's `.output()` starts with its flow.
        let start: TS.Expression = node.expression.expression;
        while (ts.isCallExpression(start) && ts.isPropertyAccessExpression(start.expression))
          start = start.expression.expression;
        const head = ts.isCallExpression(start) ? start.arguments[0] : undefined;
        if (
          ts.isCallExpression(start) &&
          ts.isIdentifier(start.expression) &&
          start.expression.text === 'createWorkflow' &&
          head &&
          ts.isObjectLiteralExpression(head) &&
          fieldsOf(head).every(({ name }) => name !== 'outputSchema' && name !== '...')
        ) {
          const pick = node.arguments[0];
          const value = checker.getTypeAtLocation(pick).getCallSignatures()[0]?.getReturnType();
          if (value && says(value)) found = schemaOf(value, pick);
        }
      }
      ts.forEachChild(node, walk);
    };
    walk(file);
    return found && Object.keys(found).length ? found : undefined;
  }

  /** The steps written in a file: `.step({ id: 'route', type: 'code', ... })`, wherever in a chain. */
  function stepsIn(file: TS.SourceFile): Array<[id: string, types: StepTypes]> {
    const found: Array<[string, StepTypes]> = [];
    const walk = (node: TS.Node): void => {
      ts.forEachChild(node, walk);
      if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return;
      const [step] = node.arguments;
      const kind = node.expression.name.text;
      if (!STEP_CALLS.has(kind) || !step || !ts.isObjectLiteralExpression(step)) return;
      const set = (name: string) => {
        for (const property of step.properties) {
          if (!property.name || !ts.isIdentifier(property.name) || property.name.text !== name)
            continue;
          if (ts.isPropertyAssignment(property)) return property.initializer;
          if (ts.isShorthandPropertyAssignment(property)) return property.name;
        }
        return undefined;
      };
      const id = set('id');
      if (!id || !ts.isStringLiteralLike(id)) return;
      const types: StepTypes = {};
      const add = () => Object.keys(types).length && found.push([id.text, types]);
      const given = set('input');
      if (kind === 'forEach') {
        const items = set('items');
        const list = items && returned(items);
        if (!items || !list) return;
        types.items = written(list);
        const type = checker.getTypeAtLocation(items);
        const value = type.getCallSignatures()[0]?.getReturnType() ?? type;
        const item = checker.getIndexTypeOfType(value, ts.IndexKind.Number);
        if (item && says(item)) {
          const schema = schemaOf(item, items);
          if (Object.keys(schema).length) types.item = schema;
        }
        return void add();
      }
      // The chain so far holds what its last step gave (`Flow.__value` in the SDK).
      const output = (): void => {
        const last = checker.getPropertyOfType(checker.getTypeAtLocation(node), '__value');
        const value = last && checker.getTypeOfSymbolAtLocation(last, node);
        if (!value || !says(value)) return;
        const schema = schemaOf(value, node);
        if (Object.keys(schema).length) types.output = schema;
      };
      if (kind === 'invoke') {
        if (given) Object.assign(types, givenAs(given, true));
        const wait = set('wait');
        const waits = wait ? dataOf(wait)?.value : true;
        if (typeof waits === 'boolean') types.wait = waits;
        // Not the target's output, which the manifest has: the run it started.
        if (waits === false) output();
        const target = set('workflow');
        const code = target && bare(target);
        if (code && (ts.isArrowFunction(code) || ts.isFunctionExpression(code)))
          types.target = written(returned(code) ?? code);
        return void add();
      }
      const type = set('type');
      const execute = set('execute');
      if (type && ts.isStringLiteralLike(type) && type.text !== 'code') {
        // Settings that are all data are in the manifest.
        const settings = given && givenAs(given, false);
        if (settings && settings.inCode?.length) Object.assign(types, settings);
        return void add();
      }
      if (execute) {
        const code = functionOf(execute);
        const reads = code && readsOf(code);
        if (reads) types.input = reads;
      } else if (given) {
        const type = checker.getTypeAtLocation(given);
        const value = type.getCallSignatures()[0]?.getReturnType() ?? type;
        if (says(value)) types.input = schemaOf(value, given);
      }
      output();
      add();
    };
    walk(file);
    return found;
  }

  const read = new Map<string, ReturnType<typeof stepsIn>>();
  const out: ProjectTypes = {};
  const entries = new Set(Object.values(workflows).map(([entry]) => entry));
  for (const [name, [entry, ...imported]] of Object.entries(workflows)) {
    const steps: Record<string, StepTypes> = Object.create(null) as Record<string, StepTypes>;
    // Its own file first: a file of parts may name a step of another workflow the same.
    for (const files of [[entry!], imported.filter((path) => !entries.has(path))]) {
      const unclear = new Set<string>();
      const here = new Map<string, StepTypes>();
      for (const path of files) {
        const source = program.getSourceFile(path);
        if (!source) continue;
        if (!read.has(path)) read.set(path, stepsIn(source));
        for (const [id, types] of read.get(path)!) {
          const other = here.get(id);
          if (other && JSON.stringify(other) !== JSON.stringify(types)) unclear.add(id);
          here.set(id, types);
        }
      }
      for (const [id, types] of here) if (!unclear.has(id) && !steps[id]) steps[id] = types;
    }
    const file = program.getSourceFile(entry!);
    const output = file && outputIn(file);
    if (output || Object.keys(steps).length)
      out[name] = { steps: { ...steps }, ...(output ? { output } : {}) };
  }
  return out;
}

/** The project `tsconfig` describes, with only the workflows (and its own declarations) to look at. */
export function stepTypesOfProject(
  ts: typeof TS,
  tsconfig: string,
  workflows: Record<string, readonly string[]>
): ProjectTypes {
  const config = ts.getParsedCommandLineOfConfigFile(
    tsconfig,
    { noEmit: true },
    { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined }
  );
  if (!config) return {};
  const declarations = config.fileNames.filter((path) => /\.d\.[cm]?ts$/.test(path));
  const program = ts.createProgram({
    rootNames: [...new Set([...Object.values(workflows).flat(), ...declarations])],
    options: config.options,
  });
  return readStepTypes(ts, program, workflows);
}
