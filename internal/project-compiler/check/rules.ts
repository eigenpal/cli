/**
 * The text rules of `eigenpal check` (ported from the round 7 prototype, r7/check.ts). It reads the file as text
 * (nothing is executed) and holds the rules the type checker cannot: the chain is the only place steps come
 * from, selectors and conditions only compute, and the rules of SDK 1.0.0 (spec F, package 6).
 *
 * error   : the run is refused.
 * warning : the file runs; something in it is left over from an older version and should go, or Studio cannot
 *           show it (a platform step's input that computes instead of reading fields).
 * locked  : the file runs; Studio shows that part read-only ("Defined in code").
 */
import {
  DOCUMENT_ENTRIES,
  DOCUMENT_KINDS,
  FILE_TEMPLATE_HOW,
  instructionsFileProblem,
  isAgentIdRef,
  isProjectFileImport,
  isSkillEntry,
  isVersionRowId,
  isWorkflowIdRef,
  parseFileTemplateReference,
  parseWorkflowVersionSelector,
  TEMPLATE_FILE,
  TEMPLATE_FILE_NAMES,
  versionSelectorProblem,
  type AutomationKind,
  type DocumentKind,
} from '@eigenpal/types';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import ts from 'typescript-api';
import { findProjectRoot } from '../boundary';
import { automationFiles, discoverProject } from '../discover';
import {
  constOf,
  importedFile,
  importOf,
  literalOf,
  prop,
  read,
  textOf,
  unparen,
  valueObject,
  type Group,
  type Read,
  type Unit,
} from './reader';
import { dangling } from './scope';
// Generated from the SDK's step registry by packages/automations/scripts/gen-registry.ts.
import { FORMER_NAMES, STEP_SETTINGS as REGISTRY } from './registry.generated';

/**
 * Settings a step had and lost, with what the step does now. A project written while they existed fails
 * its check with this sentence instead of the generic "not a setting" list.
 */
const REMOVED_SETTINGS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  // Briefly in 1.0.8, and written by its 0.25 upgrade on every converted extraction step.
  'ai.extract': {
    requiredFields:
      'a required field the document does not contain comes back empty, the step asks the model once more, and then the step fails rather than letting the model invent a value.',
  },
};

export interface Finding {
  line: number;
  severity: 'error' | 'warning' | 'locked';
  rule: string;
  message: string;
}
/** How long a project's discovered automations are reused: one `eigenpal check` reads them once, not per rule. */
const DISCOVERY_TTL_MS = 1000;
const discovered = new Map<string, { at: number; files: Record<string, string> }>();

/**
 * The automations of one kind in the project a workflow file is in, name to file: every one of the project
 * (the folder above with `eigenpal.config.ts`), wherever its folder is. A file outside a project (the
 * migration's virtual paths) has none to compare with, so a check never walks an unrelated folder.
 */
function automationsOf(file: string, kind: AutomationKind): Record<string, string> {
  const project = findProjectRoot(file);
  if (!project) return {};
  const key = `${kind}:${project}`;
  const hit = discovered.get(key);
  if (hit && Date.now() - hit.at < DISCOVERY_TTL_MS) return hit.files;
  const files = automationFiles(project, kind);
  discovered.set(key, { at: Date.now(), files });
  return files;
}

/** The workflow AI steps that take `instructions`: texts and imported text files the model always reads. */
const AI_INSTRUCTIONS_STEPS = new Set([
  'ai.extract',
  'ai.classify',
  'ai.labelPages',
  'ai.split',
  'ai.segment',
  'ai.inspect',
]);

/** Globals a selector or a condition may not touch: they do I/O, or give a different answer each time. */
const IO = new Map<string, string>([
  ['fetch', 'calls the network'],
  ['require', 'loads a module'],
  ['process', 'reads the process'],
  ['Bun', 'reads the runtime'],
  ['Deno', 'reads the runtime'],
  ['setTimeout', 'starts a timer'],
  ['setInterval', 'starts a timer'],
  ['queueMicrotask', 'schedules work'],
  ['crypto', 'is random or does I/O'],
  ['performance', 'reads the clock'],
  ['XMLHttpRequest', 'calls the network'],
  ['WebSocket', 'calls the network'],
  ['globalThis', 'reaches for globals'],
  ['eval', 'runs text as code'],
  ['Function', 'runs text as code'],
]);

/**
 * Whether `name` builds a schema: zod imported in any form (`z`, `* as z`, `zod/v4`), the SDK's `jsonSchema`,
 * or a top-level constant made by one (`const Invoice = z.object(...)`, so `Invoice.extend(...)` is a value).
 */
function schemaBuilders(sf: ts.SourceFile): (name: string) => boolean {
  const builders = new Set<string>();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || !st.importClause)
      continue;
    const from = st.moduleSpecifier.text;
    const zod = from === 'zod' || from.startsWith('zod/');
    const clause = st.importClause;
    if (zod && clause.name) builders.add(clause.name.text);
    const nb = clause.namedBindings;
    if (zod && nb && ts.isNamespaceImport(nb)) builders.add(nb.name.text);
    if (nb && ts.isNamedImports(nb))
      for (const el of nb.elements) {
        const imported = (el.propertyName ?? el.name).text;
        if (zod || (from === '@eigenpal/automations' && imported === 'jsonSchema'))
          builders.add(el.name.text);
      }
  }
  const rootOf = (e: ts.Expression): ts.Expression => {
    let root = e;
    while (ts.isPropertyAccessExpression(root) || ts.isCallExpression(root)) root = root.expression;
    return root;
  };
  // Constants in order, so one made from an earlier one counts too.
  for (const st of sf.statements)
    if (ts.isVariableStatement(st) && st.declarationList.flags & ts.NodeFlags.Const)
      for (const d of st.declarationList.declarations) {
        const init = d.initializer && unparen(d.initializer);
        const root = init && rootOf(init);
        if (ts.isIdentifier(d.name) && root && ts.isIdentifier(root) && builders.has(root.text))
          builders.add(d.name.text);
      }
  return (name) => builders.has(name);
}

/** String literals joined with `+` (`'a' + 'b'`): a constant text, as the one literal would be. */
function isLiteralText(n: ts.Node): boolean {
  if (ts.isParenthesizedExpression(n)) return isLiteralText(n.expression);
  if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return true;
  return (
    ts.isBinaryExpression(n) &&
    n.operatorToken.kind === ts.SyntaxKind.PlusToken &&
    isLiteralText(n.left) &&
    isLiteralText(n.right)
  );
}

/**
 * The part of a step's input selector that computes rather than reads: a call (`.map`, `JSON.stringify`, a
 * helper), a condition, arithmetic, a spread, a nested function, a run value inside a schema. Studio draws an
 * input that only reads fields (`steps.parse.text`), sets values (literals, schemas, constants) and fills
 * template strings; Studio's preview gives up on anything else. Undefined when the whole input reads and sets.
 */
function computedPart(
  arrow: ts.ArrowFunction,
  isSchemaBuilder: (name: string) => boolean
): ts.Node | undefined {
  let body: ts.Node = arrow.body;
  if (ts.isBlock(body)) {
    const [only] = body.statements;
    if (body.statements.length !== 1 || !only || !ts.isReturnStatement(only) || !only.expression)
      return body;
    body = only.expression;
  }
  // The names the selector is given (`{ input, steps }`, or `ctx`): a schema may not depend on them.
  const given = new Set<string>();
  const bind = (n: ts.BindingName): void => {
    if (ts.isIdentifier(n)) given.add(n.text);
    else for (const el of n.elements) if (!ts.isOmittedExpression(el)) bind(el.name);
  };
  for (const p of arrow.parameters) bind(p.name);
  const readsGiven = (n: ts.Node): ts.Node | undefined => {
    if (ts.isIdentifier(n) && given.has(n.text)) return n;
    return ts.forEachChild(n, readsGiven);
  };
  const first = (n: ts.Node): ts.Node | undefined => {
    if (
      ts.isParenthesizedExpression(n) ||
      ts.isAsExpression(n) ||
      ts.isSatisfiesExpression(n) ||
      ts.isNonNullExpression(n)
    )
      return first(n.expression);
    if (
      ts.isIdentifier(n) ||
      ts.isStringLiteral(n) ||
      ts.isNumericLiteral(n) ||
      ts.isNoSubstitutionTemplateLiteral(n) ||
      n.kind === ts.SyntaxKind.TrueKeyword ||
      n.kind === ts.SyntaxKind.FalseKeyword ||
      n.kind === ts.SyntaxKind.NullKeyword
    )
      return undefined;
    if (
      ts.isPrefixUnaryExpression(n) &&
      (n.operator === ts.SyntaxKind.MinusToken || n.operator === ts.SyntaxKind.PlusToken)
    )
      return ts.isNumericLiteral(n.operand) ? undefined : n;
    if (ts.isPropertyAccessExpression(n)) return first(n.expression);
    // A schema written in place (`z.object({ ... })`) is a value, as its constant would be, unless it depends
    // on the run (`z.enum(steps.p.labels)`).
    // A JSON body built from reads (`JSON.stringify({ q: input.q })`) shows as its template.
    if (
      ts.isCallExpression(n) &&
      n.arguments.length === 1 &&
      ts.isPropertyAccessExpression(n.expression) &&
      ts.isIdentifier(n.expression.expression) &&
      n.expression.expression.text === 'JSON' &&
      n.expression.name.text === 'stringify'
    )
      return first(n.arguments[0]!);
    if (ts.isCallExpression(n)) {
      let root: ts.Expression = n.expression;
      while (ts.isPropertyAccessExpression(root) || ts.isCallExpression(root))
        root = root.expression;
      if (!ts.isIdentifier(root) || !isSchemaBuilder(root.text)) return n;
      return readsGiven(n);
    }
    if (ts.isElementAccessExpression(n))
      return ts.isStringLiteral(n.argumentExpression) || ts.isNumericLiteral(n.argumentExpression)
        ? first(n.expression)
        : n;
    if (ts.isTemplateExpression(n) || ts.isTaggedTemplateExpression(n)) {
      const template = ts.isTaggedTemplateExpression(n) ? n.template : n;
      if (ts.isNoSubstitutionTemplateLiteral(template)) return undefined;
      for (const span of template.templateSpans) {
        const bad = first(span.expression);
        if (bad) return bad;
      }
      return undefined;
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
      return first(n.left) ?? first(n.right);
    // A long prompt split over lines ('Read ' + 'the contract.') is one text, written in place.
    if (isLiteralText(n)) return undefined;
    if (ts.isArrayLiteralExpression(n)) {
      for (const e of n.elements) {
        if (ts.isSpreadElement(e)) return e;
        const bad = first(e);
        if (bad) return bad;
      }
      return undefined;
    }
    if (ts.isObjectLiteralExpression(n)) {
      for (const p of n.properties) {
        if (ts.isShorthandPropertyAssignment(p)) continue;
        if (!ts.isPropertyAssignment(p)) return p;
        if (ts.isComputedPropertyName(p.name)) return p.name;
        const bad = first(p.initializer);
        if (bad) return bad;
      }
      return undefined;
    }
    return n;
  };
  return first(body);
}

/** The settings of every platform step: [required, optional]. Generated from the zod schemas of the step types. */
const SETTINGS: Record<string, [readonly string[], readonly string[]]> = Object.fromEntries(
  Object.entries(REGISTRY).map(([k, v]) => [k, [v.required, v.optional]])
);
const PLAIN_NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const ENGINE_TYPES = new Set(['code', 'review', 'wait', 'fail']);
/** The workflows a workflow file runs inline through imports, for the cycle check. */
function inlineTargets(file: string, seen = new Map<string, string[]>()): Map<string, string[]> {
  if (seen.has(file) || !existsSync(file)) return seen;
  const r = read(readFileSync(file, 'utf8'), file);
  const out: string[] = [];
  seen.set(file, out);
  for (const u of r.units.values()) {
    if (u.kind !== 'invoke' || u.mode !== 'inline') continue;
    const w = prop(u.object, 'workflow');
    const imp =
      w && ts.isIdentifier(unparen(w))
        ? importOf(r.sf, (unparen(w) as ts.Identifier).text)
        : undefined;
    const target = imp
      ? importedFile(file, imp.from)
      : textOf(w) && !textOf(w)!.includes('/')
        ? automationsOf(file, 'workflow')[textOf(w)!]
        : undefined;
    if (target) {
      out.push(target);
      inlineTargets(target, seen);
    }
  }
  return seen;
}
/** camelCase for an id that is not a plain name: 'parse-invoice' to 'parseInvoice'. */
const camel = (id: string) =>
  id
    .replace(/[^A-Za-z0-9_$]+(.)?/g, (_m, c: string | undefined) => (c ? c.toUpperCase() : ''))
    .replace(/^(\d)/, '_$1');
/** Whether a workflow file declares an output object with a top-level `files` field. */
function outputHasFiles(file: string): boolean {
  const r = read(readFileSync(file, 'utf8'), file);
  let out = prop(r.head, 'outputSchema');
  if (!out) return false;
  out = unparen(out);
  if (ts.isIdentifier(out)) {
    const name = out.text;
    for (const st of r.sf.statements)
      if (ts.isVariableStatement(st))
        for (const d of st.declarationList.declarations)
          if (ts.isIdentifier(d.name) && d.name.text === name && d.initializer)
            out = unparen(d.initializer);
  }
  if (
    !ts.isCallExpression(out) ||
    !ts.isPropertyAccessExpression(out.expression) ||
    out.expression.name.text !== 'object'
  )
    return false;
  const shape = out.arguments[0] ? unparen(out.arguments[0]) : undefined;
  return !!shape && ts.isObjectLiteralExpression(shape) && !!prop(shape, 'files');
}
const near = (word: string, among: readonly string[]) =>
  among.find(
    (k) => k !== word && (k.startsWith(word.slice(0, 3)) || word.startsWith(k.slice(0, 3)))
  );

/** The verification queues of the project `file` is in, by name; undefined outside a project. */
const queuesSeen = new Map<string, { at: number; names: string[] }>();
function queuesOf(file: string): string[] | undefined {
  const project = findProjectRoot(file);
  if (!project) return undefined;
  const hit = queuesSeen.get(project);
  if (hit && Date.now() - hit.at < DISCOVERY_TTL_MS) return hit.names;
  const names = discoverProject(project).queues.map((queue) => queue.name);
  queuesSeen.set(project, { at: Date.now(), names });
  return names;
}

/** A review step that sends its task to a queue the project does not define. */
export const unknownQueue = (step: string, queue: string, queues: readonly string[]): string =>
  missingQueue(`"${step}" sends its review to the queue "${queue}"`, queue, queues);
/** An agent whose `reviewQueue` the project does not define. */
export const unknownReviewQueue = (queue: string, queues: readonly string[]): string =>
  missingQueue(`createAgent({ reviewQueue }) names the queue "${queue}"`, queue, queues);
const missingQueue = (said: string, queue: string, queues: readonly string[]): string =>
  `${said}, and this project has no queue.ts in a folder named ${queue}.${queues.length ? ` Its queues are: ${[...queues].sort().join(', ')}.` : ''} Add ${queue}/queue.ts with export default createQueue({ ... }).`;

const CREATE_FUNCTIONS = [
  'createWorkflow',
  'createAgent',
  'createQueue',
  ...Object.values(DOCUMENT_ENTRIES).map((entry) => entry.create as string),
];
/**
 * The rule of a `parser.ts` or an `extractor.ts`: it default-exports what its name says. Its options are data
 * the SDK checks when the file loads, so nothing else is read from the text.
 */
function checkDefinition(source: string, file: string, kind: DocumentKind): Finding[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022, true);
  const exported = sf.statements.find(ts.isExportAssignment);
  let root = exported && unparen(exported.expression);
  if (root && ts.isIdentifier(root)) {
    const declared = constOf(sf, root.text)?.decl.initializer;
    root = declared && unparen(declared);
  }
  while (root && ts.isCallExpression(root) && ts.isPropertyAccessExpression(root.expression))
    root = unparen(root.expression.expression);
  const called =
    root && ts.isCallExpression(root) && ts.isIdentifier(root.expression)
      ? root.expression.text
      : undefined;
  const { create } = DOCUMENT_ENTRIES[kind];
  // A definition made by a helper of the project is fine: the build loads it and checks what it is.
  if (!called || called === create || !CREATE_FUNCTIONS.includes(called)) return [];
  return [
    {
      line: sf.getLineAndCharacterOfPosition(root!.getStart(sf)).line + 1,
      severity: 'error',
      rule: 'definition',
      message: `A ${DOCUMENT_ENTRIES[kind].file} default-exports ${create}({ ... }); this one exports ${called}({ ... }). Name the file after what it holds.`,
    },
  ];
}

export type CheckOptions = {
  /**
   * The project folder on disk holds everything the project has, so in one without an agent a call of an agent
   * by name is an error. Not set by a build: the migration to Git builds folders whose agents are not there yet,
   * or stay in `legacy/`.
   */
  wholeProject?: boolean;
};

export function check(source: string, file = 'workflow.ts', options: CheckOptions = {}): Finding[] {
  const kind = DOCUMENT_KINDS.find((k) => DOCUMENT_ENTRIES[k].file === basename(file));
  if (kind) return checkDefinition(source, file, kind);
  const r = read(source, file);
  const { sf } = r;
  const findings: Finding[] = [];
  const lineOf = (pos: number) => sf.getLineAndCharacterOfPosition(Math.max(0, pos)).line + 1;
  const add = (
    n: ts.Node | number,
    rule: string,
    message: string,
    severity: Finding['severity'] = 'error'
  ) => {
    findings.push({
      line: lineOf(typeof n === 'number' ? n : n.getStart(sf)),
      severity,
      rule,
      message,
    });
  };
  /** A node's code on one line; cut after 80 characters at a word, marked with "...". */
  const short = (n: ts.Node) => {
    const text = n.getText(sf).replace(/\s+/g, ' ');
    if (text.length <= 80) return text;
    const cut = text.slice(0, 80);
    return `${cut.slice(0, cut.lastIndexOf(' ') > 40 ? cut.lastIndexOf(' ') : 80)}...`;
  };
  const isSchemaBuilder = schemaBuilders(sf);

  for (const p of r.problems)
    add(
      p.pos,
      p.rule,
      p.message,
      p.rule === 'shape' && !r.locked && /Studio draws it/.test(p.message) ? 'locked' : 'error'
    );
  if (r.locked) return findings;

  // A step reads only what ran before it. The type checker says the same; this says it without types, in words.
  for (const d of dangling(r))
    findings.push({
      line: d.line,
      severity: 'error',
      rule: 'reads',
      message: `${d.message} The workflow cannot run until this is fixed.`,
    });

  // One chain per file.
  let chains = 0;
  const count = (n: ts.Node): void => {
    if (
      ts.isCallExpression(n) &&
      ts.isIdentifier(n.expression) &&
      n.expression.text === 'createWorkflow'
    )
      chains += 1;
    ts.forEachChild(n, count);
  };
  count(sf);
  if (chains > 1)
    add(
      0,
      'one-chain',
      `This file calls createWorkflow() ${chains} times. A workflow file holds one chain; put the other in a folder of its own (its name is the workflow's name).`
    );

  // Triggers are read by the app before any sandbox starts, so they are plain data.
  const triggers = prop(r.head, 'triggers');
  if (triggers && !literalOf(triggers).ok)
    add(
      triggers,
      'triggers',
      'triggers must be plain data written in place (no functions, no computed values): the app reads them when a request arrives, before any code of yours runs.'
    );

  /** Every flow parameter in scope at a unit, so that callbacks cannot use one. */
  const flowsAt = (g: Group | undefined): Set<string> => {
    const s = new Set<string>();
    for (let cur = g; cur; cur = cur.owner?.parent) if (cur.flow) s.add(cur.flow);
    return s;
  };
  const declaredIn = (fn: ts.Node): Set<string> => {
    const names = new Set<string>();
    const bind = (b: ts.BindingName): void => {
      if (ts.isIdentifier(b)) names.add(b.text);
      else for (const el of b.elements) if (!ts.isOmittedExpression(el)) bind(el.name);
    };
    const visit = (n: ts.Node): void => {
      if (ts.isParameter(n) || ts.isVariableDeclaration(n)) bind(n.name);
      if (ts.isFunctionDeclaration(n) && n.name) names.add(n.name.text);
      ts.forEachChild(n, visit);
    };
    visit(fn);
    return names;
  };
  const rootId = (e: ts.Expression): ts.Identifier | undefined =>
    ts.isIdentifier(e)
      ? e
      : ts.isPropertyAccessExpression(e) ||
          ts.isElementAccessExpression(e) ||
          ts.isCallExpression(e) ||
          ts.isNonNullExpression(e)
        ? rootId(e.expression)
        : undefined;

  /** The default imports of the file, local name to module specifier (`offer` -> './offer-letter.docx'). */
  const defaultImports = new Map<string, string>();
  for (const st of sf.statements)
    if (
      ts.isImportDeclaration(st) &&
      ts.isStringLiteral(st.moduleSpecifier) &&
      st.importClause?.name &&
      !st.importClause.isTypeOnly &&
      !st.attributes
    )
      defaultImports.set(st.importClause.name.text, st.moduleSpecifier.text);
  /** The project file an expression is, when it is a default import of one (`'./offer-letter.docx'`). */
  const importedFileOf = (e: ts.Expression | undefined): string | undefined => {
    const node = e && unparen(e);
    if (!node || !ts.isIdentifier(node)) return undefined;
    const specifier = defaultImports.get(node.text);
    return specifier && isProjectFileImport(specifier) ? specifier : undefined;
  };

  /**
   * `file.fillTemplate` takes a .docx or .xlsx file of the project, imported. A string is no reference (names
   * and paths are gone); an id of the old templates table still runs and is reported.
   */
  function fileTemplate(id: string, given: ts.ObjectLiteralExpression | undefined): void {
    const node = given && prop(given, 'template');
    if (!node) return;
    const imported = importedFileOf(node);
    if (imported)
      return TEMPLATE_FILE.test(imported) && !isSkillEntry(imported)
        ? undefined
        : add(
            node,
            'template',
            `"${id}" fills "${imported}". file.fillTemplate takes ${TEMPLATE_FILE_NAMES}: ${FILE_TEMPLATE_HOW}.`
          );
    const value = textOf(node);
    if (value === undefined) return;
    const ref = parseFileTemplateReference(value);
    // TODO(1.3.0): tmpl_/tmpr_ ids stop running; make this an error (docs/VUB_1_0_HANDOVER.md section 8).
    if (ref.kind === 'template-id' || ref.kind === 'revision-id')
      return add(
        node,
        'template',
        `"${id}" names "${value}", a template of the old templates table. It still runs, but that table is deprecated and a later release will remove it: put the file in the project (versioned with it), then ${FILE_TEMPLATE_HOW}.`,
        'warning'
      );
    add(
      node,
      'template',
      ref.kind === 'path'
        ? `"${id}" names the file "${value}" as text. file.fillTemplate takes the imported file: ${FILE_TEMPLATE_HOW}.`
        : `"${id}" names "${value}". file.fillTemplate takes a File template, not a name: ${FILE_TEMPLATE_HOW}.`
    );
  }

  /**
   * A workflow AI step's `instructions` take texts and imported text files (Markdown, text, CSV). A skill, a PDF
   * or a Word file is for an agent, which looks it up when it needs it.
   */
  function stepInstructions(id: string, given: ts.ObjectLiteralExpression | undefined): void {
    const node = given && prop(given, 'instructions');
    if (!node) return;
    const value = unparen(node);
    const items = ts.isArrayLiteralExpression(value) ? [...value.elements] : [value];
    for (const element of items) {
      const imported = importedFileOf(unparen(element));
      if (!imported) continue;
      const problem = isSkillEntry(imported)
        ? `instructions take text files, not a skill (${imported}): give skills to an agent in files (createAgent({ files: [skill] }).withFilesystem()).`
        : instructionsFileProblem(imported);
      if (problem) add(element, 'instructions', `Step "${id}": ${problem}`);
    }
  }

  /** A selector or a condition: a synchronous arrow function that only computes. */
  /**
   * A selector or a condition: a synchronous arrow function that only computes. `env` lists the variables of a
   * platform step; there `env.X` is a reference the worker fills in, so it may only be passed on whole or used in
   * a template literal (spec C, decision 9). Anywhere else `env` is not there.
   */
  function selector(
    e: ts.Expression | undefined,
    what: string,
    flows: Set<string>,
    mustBeFunction = false,
    env?: string[] | 'createStep'
  ): void {
    if (!e) return;
    const x = unparen(e);
    if (ts.isFunctionExpression(x))
      return add(x, 'callback', `${what} must be an arrow function, (ctx) => value.`);
    if (!ts.isArrowFunction(x)) {
      if (mustBeFunction)
        add(x, 'callback', `${what} must be a function of the run's values: ({ steps }) => ...`);
      return;
    }
    envUse(x, what, env);
    if (x.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword))
      add(
        x,
        'async',
        `${what} is async. Selectors and conditions run synchronously on values that are already there. Put the await in a code step.`
      );
    const own = declaredIn(x);
    const visit = (n: ts.Node): void => {
      if (ts.isAwaitExpression(n))
        add(n, 'async', `${what} awaits. Put the await in a code step, and read its output here.`);
      if (
        ts.isIdentifier(n) &&
        !own.has(n.text) &&
        !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) &&
        !(ts.isPropertyAssignment(n.parent) && n.parent.name === n)
      ) {
        if (IO.has(n.text))
          add(
            n,
            'io',
            `${what} uses ${n.text}, which ${IO.get(n.text)}. A selector or a condition only computes from the input and earlier steps. Do this in a code step: there it is retried, logged and stored.`
          );
        if (flows.has(n.text))
          add(
            n,
            'builder',
            `${what} uses the chain "${n.text}". Steps are added in the chain, not while the workflow runs.`
          );
      }
      if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword)
        add(
          n,
          'io',
          `${what} imports a module while the workflow runs. Import at the top of the file.`
        );
      if (
        ts.isPropertyAccessExpression(n) &&
        ts.isIdentifier(n.expression) &&
        ((n.expression.text === 'Date' && n.name.text === 'now') ||
          (n.expression.text === 'Math' && n.name.text === 'random'))
      )
        add(
          n,
          'time',
          `${what} uses ${short(n)}, which gives a different answer each time. Take the value from a code step, where it is stored once.`
        );
      if (
        ts.isNewExpression(n) &&
        ts.isIdentifier(n.expression) &&
        n.expression.text === 'Date' &&
        !n.arguments?.length
      )
        add(
          n,
          'time',
          `${what} uses new Date() (the current time), which gives a different answer each time. Take the time from a code step, where it is stored once.`
        );
      if (
        (ts.isBinaryExpression(n) &&
          n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          n.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
        ((ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) &&
          (n.operator === ts.SyntaxKind.PlusPlusToken ||
            n.operator === ts.SyntaxKind.MinusMinusToken))
      ) {
        const target = rootId(ts.isBinaryExpression(n) ? n.left : (n.operand as ts.Expression));
        if (target && !own.has(target.text))
          add(
            n,
            'mutation',
            `${what} changes "${target.text}", which lives outside it. A selector or a condition only computes a value; it may be run again when a run resumes.`
          );
      }
      ts.forEachChild(n, visit);
    };
    visit(x.body);
  }

  /** The names a step lists in `env: [...]`. */
  function declaredEnv(o: ts.ObjectLiteralExpression | undefined): string[] {
    const e = prop(o, 'env');
    const x = e ? unparen(e) : undefined;
    return x && ts.isArrayLiteralExpression(x)
      ? x.elements.flatMap((el) => (textOf(el) !== undefined ? [textOf(el)!] : []))
      : [];
  }
  /** Every read of `env.X` in a selector: the ctx parameter's `env`, destructured or as `ctx.env`. */
  function envUse(
    fn: ts.ArrowFunction,
    what: string,
    env: string[] | 'createStep' | undefined
  ): void {
    const p = fn.parameters[0]?.name;
    if (!p) return;
    const envNames = new Set<string>();
    let ctxName: string | undefined;
    if (ts.isIdentifier(p)) ctxName = p.text;
    else if (ts.isObjectBindingPattern(p))
      for (const el of p.elements) {
        const key =
          el.propertyName && ts.isIdentifier(el.propertyName)
            ? el.propertyName.text
            : ts.isIdentifier(el.name)
              ? el.name.text
              : undefined;
        if (key === 'env' && ts.isIdentifier(el.name)) envNames.add(el.name.text);
      }
    const isEnv = (n: ts.Expression) =>
      (ts.isIdentifier(n) && envNames.has(n.text)) ||
      (!!ctxName &&
        ts.isPropertyAccessExpression(n) &&
        ts.isIdentifier(n.expression) &&
        n.expression.text === ctxName &&
        n.name.text === 'env');
    const visit = (n: ts.Node): void => {
      if (ts.isPropertyAccessExpression(n) && isEnv(n.expression)) {
        const name = n.name.text;
        if (env === 'createStep')
          add(
            n,
            'env',
            `${what} reads env.${name}. A step made with createStep() reads its own variables: list ${name} in env of its createStep({ ... }) and read env.${name} in its execute. The input passes run values only.`
          );
        else if (!env)
          add(
            n,
            'env',
            `${what} reads env.${name}. Only a step reads variables: list it in the step's env (env: ['${name}']), or read it in a code step.`
          );
        else {
          if (!env.includes(name))
            add(
              n,
              'env',
              `${what} reads env.${name}, which the step does not list in env. Add it: env: [${[...env, name].map((v) => `'${v}'`).join(', ')}].`
            );
          const up = n.parent;
          const whole =
            ts.isPropertyAssignment(up) ||
            ts.isArrayLiteralExpression(up) ||
            ts.isTemplateSpan(up) ||
            ts.isParenthesizedExpression(up) ||
            ts.isArrowFunction(up) ||
            (ts.isConditionalExpression(up) && up.condition !== n);
          if (!whole)
            add(
              n,
              'env',
              `env.${name} is a reference here, not the value. The worker fills it in when the request is made. To branch on a variable, read it in a code step.`
            );
        }
        return;
      }
      if (ts.isElementAccessExpression(n) && isEnv(n.expression))
        add(
          n,
          'env',
          `${what} reads env with a computed name. Write env.NAME, listed in the step's env.`
        );
      ts.forEachChild(n, visit);
    };
    visit(fn.body);
  }
  function group(g: Group, where: string): void {
    // A fail step ends its arm: what follows it can never run.
    const failAt = g.units.findIndex((u) => u.kind === 'step' && u.type === 'fail');
    if (failAt >= 0 && failAt < g.units.length - 1) {
      const next = g.units[failAt + 1]!;
      add(
        next.links[0]!.call.expression.getEnd(),
        'after-fail',
        `"${next.id}" comes after the fail step "${g.units[failAt]!.id}", so it can never run. Put the fail step inside an .if, or remove what follows it.`
      );
    }
    if (
      g.locked &&
      g.arrow &&
      (ts.isBlock(g.arrow.body) || !g.flow || /does not start/.test(g.locked))
    )
      add(
        g.arrow,
        'arm',
        `${where}: ${g.locked}. An arm only adds steps to the chain it is given: (flow) => flow.step({ ... }). Put the decision in a condition, or the logic in a code step.`
      );
    else if (g.locked)
      add(
        g.holder ?? g.rootEnd,
        'arm',
        `${where}: ${g.locked}. Studio shows it read-only.`,
        'locked'
      );
    const flows = flowsAt(g);
    // A loop's element exists only while the loop runs: it is read inside callbacks.
    if (g.role === 'do' && g.arrow && !g.locked) {
      const vars = new Set([g.item, g.index].filter((v): v is string => !!v));
      const visit = (n: ts.Node, inFn: boolean): void => {
        if (n !== g.arrow && (ts.isArrowFunction(n) || ts.isFunctionExpression(n))) {
          ts.forEachChild(n, (c) => visit(c, true));
          return;
        }
        if (
          !inFn &&
          ts.isIdentifier(n) &&
          vars.has(n.text) &&
          !ts.isParameter(n.parent) &&
          !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) &&
          !(ts.isPropertyAssignment(n.parent) && n.parent.name === n)
        )
          add(
            n,
            'loop-value',
            `"${n.text}" is read while the loop is being described, when there is no element yet. Read it inside a callback: input: () => ({ ... ${n.text} ... }).`
          );
        ts.forEachChild(n, (c) => visit(c, inFn));
      };
      visit(g.arrow.body, false);
    }
    for (const u of g.units) unit(u, flows);
    if (g.output)
      selector(
        g.output.call.arguments[0],
        g.role === 'top' ? 'The output' : `The output of ${where}`,
        flows,
        true
      );
  }
  function unit(u: Unit, flows: Set<string>): void {
    // The cases of a branch and the lanes of a parallel are one chain written in place, like an arm.
    if (
      (u.kind === 'branch' || u.kind === 'parallel') &&
      !u.inner &&
      u.object &&
      prop(u.object, u.kind === 'branch' ? 'cases' : 'lanes')
    ) {
      const what = u.kind === 'branch' ? 'cases' : 'lanes';
      add(
        prop(u.object, what)!,
        'arm',
        `The ${what} of "${u.id}" must be one chain written in place: ${what}: (${u.kind}) => ${u.kind}.${u.kind === 'branch' ? 'case({ id, when, then })' : 'lane({ id, do })'}... Which ${what} exist is not decided by code; put the decision in a condition.`
      );
    } else if (u.locked)
      add(
        u.links[0]!.call.expression.getEnd(),
        'in-place',
        `"${u.id}": ${u.locked}. It runs as written; Studio shows it read-only.`,
        'locked'
      );
    const o = u.object;
    if (o && prop(o, 'id') && textOf(prop(o, 'id')) !== undefined && !PLAIN_NAME.test(u.id))
      add(
        prop(o, 'id')!,
        'id',
        `The id "${u.id}" is not a plain name. Ids are plain JavaScript names, so that steps.<id> works: write "${camel(u.id)}".`
      );
    if (u.type === 'review') {
      const node = prop(valueObject(prop(o, 'input')).object, 'queue');
      const queue = node && textOf(unparen(node));
      const queues = queue === undefined ? undefined : queuesOf(file);
      if (queues && !queues.includes(queue!))
        add(node!, 'queue', unknownQueue(u.id, queue!, queues));
    }
    if (u.kind === 'step') {
      const platform = !!u.type && !ENGINE_TYPES.has(u.type) && !u.type.startsWith('custom:');
      if (u.type && !u.type.startsWith('custom:') && !ENGINE_TYPES.has(u.type) && !SETTINGS[u.type])
        add(
          prop(o, 'type')!,
          'type',
          `There is no step type "${u.type}".${FORMER_NAMES[u.type] ? ` It is ${FORMER_NAMES[u.type]!.startsWith('.') || FORMER_NAMES[u.type]!.includes(' ') ? FORMER_NAMES[u.type] : `'${FORMER_NAMES[u.type]}'`} now.` : ''}`
        );
      selector(
        prop(o, 'input'),
        `The input of "${u.id}"`,
        flows,
        false,
        platform ? declaredEnv(o) : u.type?.startsWith('custom:') ? 'createStep' : undefined
      );
      const inputFn = prop(o, 'input') && unparen(prop(o, 'input')!);
      const computed =
        platform && inputFn && ts.isArrowFunction(inputFn)
          ? computedPart(inputFn, isSchemaBuilder)
          : undefined;
      if (computed)
        add(
          computed,
          'computed-input',
          `The input of "${u.id}" computes a value: \`${short(computed)}\`. Studio shows the settings of "${u.id}" (${u.type}) only when its input reads fields (steps.<id>.<field>, input.<field>) and sets values. Compute it in a code step before "${u.id}" and read that step's output here.`,
          'warning'
        );
      // The compiler's message for a misspelled or missing setting is three lines of types. Say it in one.
      const known = u.type ? SETTINGS[u.type] : undefined;
      const given = valueObject(prop(o, 'input')).object;
      if (
        known &&
        given &&
        given.properties.every(
          (p) => ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)
        )
      ) {
        const names = given.properties.map((p) => p.name!.getText(sf));
        const all = [...known[0], ...known[1]];
        for (const p of given.properties)
          if (REMOVED_SETTINGS[u.type!]?.[p.name!.getText(sf)])
            add(
              p,
              'setting',
              `"${p.name!.getText(sf)}" is no longer a setting of ${u.type} (step "${u.id}"): ${REMOVED_SETTINGS[u.type!]![p.name!.getText(sf)]} Delete the line.`
            );
          else if (!all.includes(p.name!.getText(sf)))
            add(
              p,
              'setting',
              `"${p.name!.getText(sf)}" is not a setting of ${u.type} (step "${u.id}").${near(p.name!.getText(sf), all) ? ` Did you mean "${near(p.name!.getText(sf), all)}"?` : ''} Its settings are: ${all.join(', ')}.`
            );
        for (const k of known[0])
          if (!names.includes(k) && !names.some((n) => near(n, [k])))
            add(given, 'setting', `Step "${u.id}" (${u.type}) needs "${k}".`);
      }
      if (u.type === 'file.fillTemplate') fileTemplate(u.id, valueObject(prop(o, 'input')).object);
      if (u.type && AI_INSTRUCTIONS_STEPS.has(u.type))
        stepInstructions(u.id, valueObject(prop(o, 'input')).object);
      const ex = prop(o, 'execute');
      if (ex) {
        const own = declaredIn(ex);
        const visit = (n: ts.Node): void => {
          if (
            ts.isIdentifier(n) &&
            flows.has(n.text) &&
            !own.has(n.text) &&
            !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)
          )
            add(
              n,
              'builder',
              `The code of "${u.id}" uses the chain "${n.text}". Steps are added in the chain, not from inside a step: what a step does while it runs is not a step of the workflow.`
            );
          ts.forEachChild(n, visit);
        };
        visit(ex);
      }
    }
    if (u.kind === 'if') selector(prop(o, 'when'), `The condition of "${u.id}"`, flows, true);
    if (u.kind === 'forEach') {
      selector(prop(o, 'items'), `The items of "${u.id}"`, flows);
      const c = prop(o, 'concurrency');
      const n = c ? literalOf(c) : undefined;
      if (
        n?.ok &&
        (typeof n.value !== 'number' || !Number.isInteger(n.value) || n.value < 1 || n.value > 50)
      )
        add(c!, 'setting', `The concurrency of "${u.id}" must be a whole number from 1 to 50.`);
    }
    if (u.kind === 'invoke') invoke(u, flows);
    for (const g of u.groups) {
      if (
        (g.role === 'case' || g.role === 'lane') &&
        !g.label.startsWith('(') &&
        !PLAIN_NAME.test(g.label)
      )
        add(
          g.holder ?? g.rootEnd,
          'id',
          `The ${g.role} id "${g.label}" of "${u.id}" is not a plain name: write "${camel(g.label)}".`
        );
      if (g.role === 'case' && g.holder && ts.isObjectLiteralExpression(g.holder))
        selector(
          prop(g.holder, 'when'),
          `The condition of case "${g.label}" of "${u.id}"`,
          flows,
          true
        );
      group(
        g,
        g.role === 'do'
          ? `The body of "${u.id}"`
          : g.role === 'lane'
            ? `Lane "${g.label}" of "${u.id}"`
            : g.role === 'case'
              ? `Case "${g.label}" of "${u.id}"`
              : `The "${g.label}" of "${u.id}"`
      );
    }
  }
  /** `.parse` and `.extract`: the options and types are checked when the file loads; these rules are about the project. */
  function documentCall(u: Unit, kind: DocumentKind, flows: Set<string>): void {
    const o = u.object;
    for (const key of ['files', 'document', 'tags'])
      selector(prop(o, key), `The ${key} of "${u.id}"`, flows);
    const node = prop(o, kind);
    const x = node && unparen(node);
    if (!x) return;
    const a = kind === 'parser' ? 'a parser' : 'an extractor';
    const entry = DOCUMENT_ENTRIES[kind].file;
    if (ts.isIdentifier(x)) {
      const imp = importOf(sf, x.text);
      if (imp?.from.startsWith('.') && !existsSync(importedFile(file, imp.from)))
        add(
          x,
          'invoke',
          `"${u.id}" uses ${a} imported from ${imp.from}, and that file does not exist.`
        );
      return;
    }
    if (textOf(x) === undefined) return;
    const elsewhere = u.target!.includes('/');
    if (elsewhere && u.version === undefined)
      add(
        x,
        'invoke-pin',
        `"${u.id}" uses "${u.target}", ${a} of another project. Pin the release to run: '${u.target}@^2' (an exact version, a range or live).`
      );
    else if (!elsewhere && u.version !== undefined)
      add(
        x,
        'invoke-pin',
        `"${u.id}" pins "${u.target}" to ${u.version}. A definition of this project always runs this commit's version: the project is built and versioned as a whole. Remove the version.`
      );
    else if (u.version !== undefined && isVersionRowId(u.version))
      add(
        x,
        'invoke-pin',
        `"${u.id}" pins "${u.target}" to the version id ${u.version}, which names a version in one environment only. Pin a release: an exact version (2.1.0), a range (2, ^2, ~2.1, >=1 <3) or live.`
      );
    else if (u.version !== undefined && !parseWorkflowVersionSelector(u.version))
      add(x, 'invoke-pin', `"${u.id}": ${versionSelectorProblem(u.version)}`);
    else if (!elsewhere && findProjectRoot(file)) {
      const names = Object.entries(automationsOf(file, 'workflow'))
        .filter(([, path]) => basename(path) === entry)
        .map(([name]) => name);
      if (!names.includes(u.target!))
        add(
          x,
          'invoke',
          `"${u.id}" uses the ${kind} "${u.target}", and this project has no ${entry} in a folder named ${u.target}.${names.length ? ` Its ${kind}s are: ${names.join(', ')}.` : ''} For ${a} of another project write "project/${u.target}@^2".`
        );
    }
  }
  /** The rules of today's action.invoke that the type checker cannot say in one line, and the ones about files. */
  function invoke(u: Unit, flows: Set<string>): void {
    const o = u.object;
    if (u.document) return documentCall(u, u.document, flows);
    selector(prop(o, 'input'), `The input of "${u.id}"`, flows);
    selector(prop(o, 'tags'), `The tags of "${u.id}"`, flows);
    const w = prop(o, 'workflow');
    const x = w ? unparen(w) : undefined;
    if (x && ts.isArrowFunction(x)) selector(x, `The workflow of "${u.id}"`, flows);
    const child = u.mode === 'child';
    if (!child)
      for (const k of ['tags', 'timeout'] as const)
        if (prop(o, k))
          add(
            prop(o, k)!,
            'invoke',
            `"${u.id}" sets ${k}, which is only for mode: 'child'. Inline, the target's steps run inside this run, so there is no child run to tag or to time out.`
          );
    if (!child && prop(o, 'wait')?.kind === ts.SyntaxKind.FalseKeyword)
      add(
        prop(o, 'wait')!,
        'invoke',
        `"${u.id}" sets wait: false, which is only for mode: 'child'.`
      );
    if (prop(o, 'agent') && textOf(prop(o, 'mode')) === 'inline')
      add(
        prop(o, 'mode')!,
        'invoke',
        `"${u.id}" runs an agent; agents always run as a child run. Remove mode: 'inline'.`
      );
    // Pins (spec: only a workflow of another project). The project is built and versioned as a whole.
    const versionNode = prop(o, 'version');
    const agentNode = prop(o, 'agent');
    if (u.version !== undefined) {
      const at: ts.Node | number = versionNode ?? agentNode ?? w ?? o ?? 0;
      // A workflow named by its id also runs as a child run: its code is not part of this build.
      const otherProject =
        !agentNode &&
        !!x &&
        !ts.isIdentifier(x) &&
        !!u.target &&
        (u.target.includes('/') ||
          (isWorkflowIdRef(u.target) && !(u.target in automationsOf(file, 'workflow'))));
      if (agentNode)
        add(
          at,
          'invoke-pin',
          `"${u.id}" runs the agent "${u.target}" at version ${u.version}. An agent of this project always runs this commit's version: the project is built and versioned as a whole. Remove the version.`
        );
      else if (!otherProject)
        add(
          at,
          'invoke-pin',
          `"${u.id}" pins ${x && ts.isIdentifier(x) ? `the imported workflow ${x.text}` : `the workflow "${u.target}"`} to ${u.version}. A workflow of this project always runs this commit's version: the project is built and versioned as a whole. Remove the version; only a workflow of another project ('other-project/billing@^2') or one named by its id ('wf_...@^2') can be pinned.`
        );
      else if (isVersionRowId(u.version))
        add(
          at,
          'invoke-pin',
          `"${u.id}" pins "${u.target}" to the version id ${u.version}. A version id names a version in one environment only, and code travels between environments. Pin a release: an exact version (2.1.0), a range (2, ^2, ~2.1, >=1 <3) or live.`
        );
      else if (!parseWorkflowVersionSelector(u.version))
        add(at, 'invoke-pin', `"${u.id}": ${versionSelectorProblem(u.version)}`);
      else if (versionNode && /@/.test(textOf(w) ?? ''))
        add(
          versionNode,
          'invoke-pin',
          `"${u.id}" names its version twice, in the target and in version. Give it once.`
        );
      if (!agentNode && textOf(prop(o, 'mode')) === 'inline')
        add(
          prop(o, 'mode')!,
          'invoke-pin',
          `"${u.id}" is pinned to a release, which runs as a child run. Remove mode: 'inline'.`
        );
    }
    if (agentNode) {
      const name = u.target;
      // An id says nothing about its folder: `eigenpal check --connected` asks the server for it.
      if (!name || name.startsWith('(') || isAgentIdRef(name)) return;
      const have = Object.keys(automationsOf(file, 'agent'));
      if (!have.length && !(options.wholeProject && findProjectRoot(file))) return;
      if (!have.includes(name))
        add(
          agentNode,
          'invoke',
          `"${u.id}" runs the agent "${name}", and this project has no agent.ts in a folder named ${name}. ${have.length ? `Its agents are: ${have.join(', ')}.` : 'It has no agents.'}`
        );
      return;
    }
    if (!x || ts.isArrowFunction(x)) return;
    // The project's workflows, name to file, wherever their folders are.
    const workflows = automationsOf(file, 'workflow');
    // A target whose declared output has a top-level `files` would lose it under the files the invoke adds.
    const targetFile =
      ts.isIdentifier(x) && importOf(sf, x.text)
        ? importedFile(file, importOf(sf, x.text)!.from)
        : textOf(x) && !textOf(x)!.includes('/')
          ? workflows[textOf(x)!]
          : undefined;
    if (targetFile && existsSync(targetFile) && outputHasFiles(targetFile))
      add(
        x,
        'invoke',
        `"${u.id}" runs ${textOf(x) ?? x.getText(sf)}, whose declared output has a top-level field "files". An invoke gives the target's output next to the files it produced, so that field would be lost. Rename it in the target.`
      );
    const ids = Object.keys(workflows);
    const id = textOf(x) === undefined ? undefined : u.target;
    // A workflow of this project with that name wins over an id of the same form.
    const elsewhere =
      id !== undefined && (id.includes('/') || (isWorkflowIdRef(id) && !ids.includes(id)));
    if (elsewhere && !child)
      add(
        x,
        'invoke',
        `"${u.id}" runs "${id}", a workflow of another project or named by its id. Its code is not part of this build, so it cannot run inline. Add mode: 'child'.`
      );
    else if (id !== undefined && !elsewhere && ids.length && !ids.includes(id))
      add(
        x,
        'invoke',
        `"${u.id}" runs the workflow "${id}", and this project has no workflow.ts in a folder named ${id}. Its workflows are: ${ids.join(', ')}. For a workflow of another project write "project/${id}".`
      );
    if (ts.isIdentifier(x)) {
      const imp = importOf(sf, x.text);
      if (!imp)
        add(
          x,
          'invoke',
          `"${u.id}": "${x.text}" is not imported. Import the workflow to run: import ${x.text} from '<path to its folder>/workflow.ts'.`
        );
      else if (!/(^|\/)[^/]+\/workflow(\.[jt]s)?$/.test(imp.from) || imp.imported !== 'default')
        add(
          x,
          'invoke',
          `"${u.id}": "${x.text}" is imported from ${imp.from}. A workflow to run is the default export of a workflow.ts file (in a folder named by its name).`
        );
      else if (!existsSync(importedFile(file, imp.from)))
        add(
          x,
          'invoke',
          `"${u.id}" runs the workflow imported from ${imp.from}, and that file does not exist.`
        );
    }
  }
  // A workflow that runs itself inline, directly or through others, never ends (and two files that import each other do not load).
  const graph = inlineTargets(resolve(file));
  const cycle = (at: string, path: string[]): string[] | undefined => {
    for (const next of graph.get(at) ?? []) {
      if (next === resolve(file)) return [...path, next];
      if (!path.includes(next)) {
        const c = cycle(next, [...path, next]);
        if (c) return c;
      }
    }
    return undefined;
  };
  const loop = cycle(resolve(file), [resolve(file)]);
  if (loop)
    add(
      0,
      'invoke-cycle',
      `This workflow runs itself inline: ${loop.map((f) => dirname(f).split('/').at(-1)).join(' -> ')}. Break the cycle, or make one of the calls mode: 'child' with a condition that ends it.`
    );

  group(r.top, 'The workflow');
  return findings.sort((a, b) => a.line - b.line);
}
export const errors = (f: Finding[]) => f.filter((x) => x.severity === 'error');
export type { Read };
