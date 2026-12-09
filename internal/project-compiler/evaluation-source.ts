/**
 * The evaluator callbacks of a workflow as its author wrote them, for Studio's Scorers tab. The manifest's
 * `evaluationCode` comes from the bundle (`Function.prototype.toString`), where the bundler may rename a
 * parameter that collides with another module's name (`output` becomes `output2`). This reads the same
 * callbacks from `workflow.ts` itself: `.defineEvaluator('name', (ctx) => ...)`, the `select` of
 * `exactDiff({ select })` or `llmJudge({ select })`, and `.defineEvalPass((scores) => ...)`.
 * A callback defined elsewhere (a variable, another file) is not found here and keeps the bundle's text.
 */
import ts from 'typescript-api';

/** The longest source text kept per callback, as the SDK keeps it. */
const MAX_CODE_CHARS = 4000;

export interface EvaluationSource {
  evaluators: Record<string, string>;
  pass?: string;
}

function isCallback(node: ts.Node): node is ts.ArrowFunction | ts.FunctionExpression {
  return ts.isArrowFunction(node) || ts.isFunctionExpression(node);
}

/** The callback text, its continuation lines moved left by the indent of the line it starts on. */
function textOf(node: ts.Node, source: ts.SourceFile): string {
  const start = node.getStart(source);
  const lineStart = source.getLineStarts()[source.getLineAndCharacterOfPosition(start).line]!;
  const base = /^[ \t]*/.exec(source.text.slice(lineStart, start))![0].length;
  const [first = '', ...rest] = node.getText(source).split('\n');
  const text = [
    first,
    ...rest.map((line) => line.slice(Math.min(base, /^[ \t]*/.exec(line)![0].length))),
  ]
    .join('\n')
    .trim();
  return text.length > MAX_CODE_CHARS ? `${text.slice(0, MAX_CODE_CHARS)}\n// ...` : text;
}

/** The `select` of a built-in evaluator call (`exactDiff({ select })`), when written inline. */
function selectOf(node: ts.Expression): ts.Node | undefined {
  if (!ts.isCallExpression(node)) return undefined;
  const options = node.arguments[0];
  if (!options || !ts.isObjectLiteralExpression(options)) return undefined;
  for (const property of options.properties) {
    if (property.name?.getText() !== 'select') continue;
    if (ts.isPropertyAssignment(property) && isCallback(property.initializer))
      return property.initializer;
    if (ts.isMethodDeclaration(property)) return property;
  }
  return undefined;
}

export function evaluationSourceOf(code: string, fileName = 'workflow.ts'): EvaluationSource {
  const source = ts.createSourceFile(
    fileName,
    code,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  );
  const evaluators: Record<string, string> = {};
  let pass: string | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text;
      const [first, second] = node.arguments;
      if (method === 'defineEvaluator' && first && ts.isStringLiteralLike(first) && second) {
        const callback = isCallback(second) ? second : selectOf(second);
        if (callback) evaluators[first.text] = textOf(callback, source);
      } else if (method === 'defineEvalPass' && first && isCallback(first)) {
        pass = textOf(first, source);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { evaluators, ...(pass ? { pass } : {}) };
}

/**
 * A manifest with its `evaluationCode` taken from the workflow's source where the source has the callback
 * inline. Only callbacks the manifest already shows are replaced; nothing is added.
 */
export function withSourceEvaluationCode<T>(manifest: T, code: string): T {
  const shown = (manifest as { evaluationCode?: { evaluators?: unknown; pass?: unknown } })
    ?.evaluationCode;
  if (!shown || typeof shown !== 'object') return manifest;
  const found = evaluationSourceOf(code);
  const evaluators =
    shown.evaluators && typeof shown.evaluators === 'object'
      ? Object.fromEntries(
          Object.entries(shown.evaluators as Record<string, string>).map(([name, text]) => [
            name,
            found.evaluators[name] ?? text,
          ])
        )
      : shown.evaluators;
  return {
    ...manifest,
    evaluationCode: {
      ...shown,
      ...(evaluators ? { evaluators } : {}),
      ...(typeof shown.pass === 'string' && found.pass ? { pass: found.pass } : {}),
    },
  };
}
