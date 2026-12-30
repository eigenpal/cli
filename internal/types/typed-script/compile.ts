/**
 * Single entry-point for compiling a user-authored typed-TS function body
 * for `transform.script` or the custom-script evaluator.
 *
 * Two outputs from one parse:
 *   1. `js`   ; annotations stripped via sucrase, ready for the QuickJS sandbox.
 *   2. `returnSchema`; JSON Schema derived from the return-type annotation,
 *                       used for downstream autocomplete + AJV runtime check.
 *
 * The contract is intentionally narrow: one top-level function declaration
 * with the canonical name, exact param list, and a *required* return-type
 * annotation. Supporting top-level type aliases are allowed; anything else
 * (`async`, `import()`, `require`, generics on the function itself, extra
 * runtime declarations) is rejected here so the worker never sees ambiguous
 * input.
 */
import { parse } from '@babel/parser';
import type {
  File,
  FunctionDeclaration,
  Identifier,
  Node,
  Statement,
  TSType,
  TSTypeAliasDeclaration,
} from '@babel/types';
import { transform as sucraseTransform } from 'sucrase';
import {
  collectLocalAliases,
  convertTsTypeToJsonSchema,
  type ConvertIssue,
  type ConvertWarning,
  type JsonSchema,
} from './ts-to-json-schema';

export type CompileWarning = ConvertWarning;

export interface CompileOptions {
  /** Full TypeScript source string; must contain exactly one top-level
   *  `function <name>(...)` declaration. */
  source: string;
  /** Which surface this script is for. Decides the canonical name +
   *  parameter list + required return type. */
  kind: 'transform' | 'evaluator';
  /** For `kind: 'transform'`, the param names must equal the keys of `inputs`.
   *  Order is intentionally ignored because persisted JSON objects do not
   *  preserve authoring order. Ignored for `kind: 'evaluator'`. */
  paramNames?: readonly string[];
  /** For `kind: 'transform'`, optional pre-resolved JSON Schemas for type
   *  references the user can use in their annotations. Lets the
   *  `inScopeTypes` we already inject into Monaco round-trip into the
   *  derived schema. */
  inScopeSchemas?: Record<string, JsonSchema>;
}

export interface CompileSuccess {
  ok: true;
  result: {
    js: string;
    returnSchema: JsonSchema;
    paramNames: readonly string[];
  };
  /** Non-fatal warnings (e.g. weak return types). Compile still succeeded;
   *  callers can surface these to the user via `workflow push` warnings. */
  warnings: readonly CompileWarning[];
}

export interface CompileFailure {
  ok: false;
  issues: CompileIssue[];
}

export type CompileIssue =
  | { kind: 'parse-error'; message: string; line?: number; column?: number }
  | {
      kind: 'wrong-shape';
      message: string;
      line?: number;
      column?: number;
    }
  | { kind: 'missing-return-annotation'; message: string }
  | {
      kind: 'wrong-return-type';
      message: string;
      expected: string;
      got: string;
    }
  | { kind: 'unsupported-feature'; message: string; line?: number; column?: number };

const EVALUATOR_FN_NAME = 'scoreScript';
const EVALUATOR_PARAM_NAMES = ['expected', 'actual'] as const;
const TRANSFORM_FN_NAME = 'script';

export function compileTypedScript(opts: CompileOptions): CompileSuccess | CompileFailure {
  // ---- Parse ----
  let ast: File;
  try {
    ast = parse(opts.source, {
      sourceType: 'script',
      plugins: ['typescript'],
      ranges: true,
    });
  } catch (err) {
    const e = err as { message?: string; loc?: { line: number; column: number } };
    return failWith({
      kind: 'parse-error',
      message: e.message ?? 'Failed to parse function source.',
      line: e.loc?.line,
      column: e.loc?.column,
    });
  }

  // ---- Find the single top-level function declaration ----
  const decls = ast.program.body;
  const aliasDecls = decls.filter(
    (s): s is TSTypeAliasDeclaration => s.type === 'TSTypeAliasDeclaration'
  );
  const fnDecls = decls.filter((s): s is FunctionDeclaration => s.type === 'FunctionDeclaration');

  if (fnDecls.length === 0) {
    return failWith({
      kind: 'wrong-shape',
      message: `Expected one top-level \`function ${expectedName(opts.kind)}(...)\` declaration; found none.`,
    });
  }
  if (fnDecls.length > 1) {
    return failWith({
      kind: 'wrong-shape',
      message: `Expected exactly one top-level function declaration; found ${fnDecls.length}.`,
    });
  }
  // Reject any other top-level statement kind (variables, expressions, …).
  for (const s of decls) {
    if (s.type === 'FunctionDeclaration' || s.type === 'TSTypeAliasDeclaration') continue;
    return failWith({
      kind: 'wrong-shape',
      message: `Top-level \`${describeStatement(s)}\` is not allowed; only \`function ${expectedName(opts.kind)}(...)\` and supporting \`type X = ...\` aliases.`,
      line: s.loc?.start.line,
      column: s.loc?.start.column,
    });
  }

  const fn = fnDecls[0];

  // ---- Reject async / generator / arrow / nameless ----
  if (fn.async) {
    return failWith({
      kind: 'unsupported-feature',
      message: '`async` functions are not supported; the QuickJS sandbox runs synchronously.',
      line: fn.loc?.start.line,
      column: fn.loc?.start.column,
    });
  }
  if (fn.generator) {
    return failWith({
      kind: 'unsupported-feature',
      message: 'Generator functions are not supported.',
      line: fn.loc?.start.line,
      column: fn.loc?.start.column,
    });
  }
  if (!fn.id) {
    return failWith({
      kind: 'wrong-shape',
      message: `Anonymous function declarations are not allowed; expected \`function ${expectedName(opts.kind)}(...)\`.`,
    });
  }

  // ---- Name + parameter list ----
  const expectName = expectedName(opts.kind);
  if (fn.id.name !== expectName) {
    return failWith({
      kind: 'wrong-shape',
      message: `Function must be named \`${expectName}\` (got \`${fn.id.name}\`).`,
      line: fn.id.loc?.start.line,
      column: fn.id.loc?.start.column,
    });
  }

  const expectedParams = paramNamesFor(opts);
  const actualParams = fn.params.map((p) => {
    if (p.type === 'Identifier') return p.name;
    return null;
  });
  if (actualParams.some((n) => n === null)) {
    return failWith({
      kind: 'wrong-shape',
      message: `Function parameters must be plain identifiers (no destructuring, defaults, or rest). Expected \`(${expectedParams.join(', ')})\`.`,
      line: fn.loc?.start.line,
      column: fn.loc?.start.column,
    });
  }
  const actualParamNames = actualParams as string[];
  const parametersMismatch =
    opts.kind === 'evaluator'
      ? actualParamNames.length !== expectedParams.length ||
        actualParamNames.some((name, index) => name !== expectedParams[index])
      : actualParamNames.length !== expectedParams.length ||
        new Set(actualParamNames).size !== actualParamNames.length ||
        actualParamNames.some((name) => !expectedParams.includes(name));
  if (parametersMismatch) {
    return failWith({
      kind: 'wrong-shape',
      message:
        opts.kind === 'evaluator'
          ? `Parameter list must be \`(${expectedParams.join(', ')})\` in this order (got \`(${actualParamNames.join(', ')})\`).`
          : `Parameter names must match the configured inputs \`(${expectedParams.join(', ')})\`; their order does not matter (got \`(${actualParamNames.join(', ')})\`).`,
      line: fn.loc?.start.line,
      column: fn.loc?.start.column,
    });
  }

  // ---- Reject async/import/require inside the body ----
  // The QuickJS sandbox can't honor these and the user gets a confusing
  // runtime error otherwise. Sucrase doesn't validate this, so do it here.
  const bodyIssue = readCode(ast.program).unsupported;
  if (bodyIssue) {
    return failWith({
      kind: 'unsupported-feature',
      message: bodyIssue,
    });
  }

  // ---- Required return type annotation ----
  const returnAnnotation = fn.returnType;
  if (!returnAnnotation || returnAnnotation.type !== 'TSTypeAnnotation') {
    return failWith({
      kind: 'missing-return-annotation',
      message:
        opts.kind === 'evaluator'
          ? `Add the return type annotation \`: number\` to your function: \`function scoreScript(${EVALUATOR_PARAM_NAMES.join(', ')}): number { ... }\`. The annotation is mandatory.`
          : `Add a return type annotation to your function; for example, \`function script(${expectedParams.join(', ')}): { name: string; total: number }[] { ... }\`. The annotation between \`)\` and \`{\` is mandatory and becomes this step's output schema (downstream steps autocomplete against it; the worker validates returns against it).`,
    });
  }
  const returnTsType: TSType = returnAnnotation.typeAnnotation;

  // ---- Evaluator: return MUST be `number` ----
  if (opts.kind === 'evaluator') {
    const got = describeTsType(returnTsType);
    if (returnTsType.type !== 'TSNumberKeyword') {
      return failWith({
        kind: 'wrong-return-type',
        expected: 'number',
        got,
        message: `Evaluator return type must be \`number\` (got \`${got}\`). Score is a value in [0, 1].`,
      });
    }
  }

  // ---- Body must `return` or `throw` ----
  // A function with a non-void return annotation that never returns is a
  // mistake (the step's output would be `undefined` and fail the runtime
  // schema check).
  if (!readCode(fn.body).returnsOrThrows) {
    return failWith({
      kind: 'wrong-shape',
      message:
        opts.kind === 'evaluator'
          ? '`scoreScript` must `return` a number in [0, 1] (or `throw`, which scores 0). The body has no `return` or `throw`.'
          : '`script` must `return` a value (or `throw`). The body has no `return` or `throw`.',
      line: fn.loc?.start.line,
      column: fn.loc?.start.column,
    });
  }

  // ---- Convert annotation → JSON Schema ----
  const convertIssues: ConvertIssue[] = [];
  const convertWarnings: ConvertWarning[] = [];
  const inScopeSchemas = new Map<string, JsonSchema>(Object.entries(opts.inScopeSchemas ?? {}));
  const localAliases = collectLocalAliases(aliasDecls);
  const returnSchema =
    opts.kind === 'evaluator'
      ? { type: 'number' as const }
      : convertTsTypeToJsonSchema(returnTsType, {
          localAliases,
          inScopeSchemas,
          resolving: new Set(),
          issues: convertIssues,
          warnings: convertWarnings,
        });

  if (convertIssues.length > 0) {
    // Convert issues during type-walking become unsupported-feature failures.
    // We bail because a partially-degraded schema would silently weaken the
    // contract the user thought they wrote.
    return {
      ok: false,
      issues: convertIssues.map((i) => ({
        kind: 'unsupported-feature' as const,
        message: i.message,
      })),
    };
  }

  // ---- Sucrase strip TS annotations → plain JS ----
  let stripped: string;
  try {
    // The sandbox is ES2020-friendly; sucrase's default is fine.
    stripped = sucraseTransform(opts.source, { transforms: ['typescript'] }).code;
  } catch (err) {
    const e = err as { message?: string };
    return failWith({
      kind: 'parse-error',
      message: `sucrase failed to strip TS annotations: ${e.message ?? 'unknown error'}`,
    });
  }

  return {
    ok: true,
    result: {
      js: stripped,
      returnSchema,
      paramNames: actualParamNames,
    },
    warnings: convertWarnings,
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function failWith(issue: CompileIssue): CompileFailure {
  return { ok: false, issues: [issue] };
}

function expectedName(kind: 'transform' | 'evaluator'): string {
  return kind === 'evaluator' ? EVALUATOR_FN_NAME : TRANSFORM_FN_NAME;
}

function paramNamesFor(opts: CompileOptions): readonly string[] {
  if (opts.kind === 'evaluator') return EVALUATOR_PARAM_NAMES;
  return opts.paramNames ?? [];
}

function describeStatement(s: Statement): string {
  switch (s.type) {
    case 'VariableDeclaration':
      return 'variable declaration';
    case 'ExpressionStatement':
      return 'expression statement';
    case 'IfStatement':
    case 'ForStatement':
    case 'WhileStatement':
    case 'TryStatement':
      return s.type.replace('Statement', '').toLowerCase() + ' statement';
    case 'ImportDeclaration':
      return 'import declaration';
    default:
      return s.type;
  }
}

function describeTsType(t: TSType): string {
  switch (t.type) {
    case 'TSStringKeyword':
      return 'string';
    case 'TSNumberKeyword':
      return 'number';
    case 'TSBooleanKeyword':
      return 'boolean';
    case 'TSAnyKeyword':
      return 'any';
    case 'TSUnknownKeyword':
      return 'unknown';
    case 'TSVoidKeyword':
      return 'void';
    case 'TSNullKeyword':
      return 'null';
    case 'TSUndefinedKeyword':
      return 'undefined';
    case 'TSArrayType':
      return `${describeTsType(t.elementType)}[]`;
    case 'TSTypeReference':
      if (t.typeName.type === 'Identifier') {
        return (t.typeName as Identifier).name;
      }
      return 'qualified-type';
    case 'TSUnionType':
      return t.types.map(describeTsType).join(' | ');
    case 'TSTypeLiteral':
      return `{ … }`;
    case 'TSLiteralType':
      return JSON.stringify((t.literal as { value: unknown }).value);
    default:
      return t.type;
  }
}

/** What the body does, read from the parsed code, so text, comments and patterns never count as code. */
interface CodeUse {
  /** The first construct the sandbox cannot run, as a message. */
  unsupported: string | null;
  /** The code has a `return` or a `throw`. */
  returnsOrThrows: boolean;
}

function readCode(root: Node): CodeUse {
  const use: CodeUse = { unsupported: null, returnsOrThrows: false };
  const pending: unknown[] = [root];
  while (pending.length > 0) {
    const value = pending.pop();
    if (Array.isArray(value)) {
      for (const item of value) pending.push(item);
      continue;
    }
    if (!isNode(value)) continue;
    if (value.type === 'ReturnStatement' || value.type === 'ThrowStatement') {
      use.returnsOrThrows = true;
    }
    use.unsupported ??= unsupportedInSandbox(value);
    for (const [key, child] of Object.entries(value)) {
      if (!key.endsWith('Comments')) pending.push(child);
    }
  }
  return use;
}

function isNode(value: unknown): value is Node {
  return typeof (value as { type?: unknown } | null | undefined)?.type === 'string';
}

function unsupportedInSandbox(node: Node): string | null {
  if (
    node.type === 'AwaitExpression' ||
    (node.type === 'ForOfStatement' && node.await) ||
    (node.type === 'VariableDeclaration' && node.kind === 'await using')
  ) {
    return '`await` is not supported in the sandbox.';
  }
  if (node.type === 'ImportExpression') return DYNAMIC_IMPORT;
  if (node.type !== 'CallExpression') return null;
  if (node.callee.type === 'Import') return DYNAMIC_IMPORT;
  return node.callee.type === 'Identifier' && node.callee.name === 'require'
    ? '`require()` is not supported in the sandbox.'
    : null;
}

const DYNAMIC_IMPORT = 'Dynamic `import()` is not supported in the sandbox.';
