/**
 * Round 7, the static reader: what Studio knows about a workflow file without running it. It parses the text,
 * follows the chain from `export default createWorkflow({...})`, and gives every step, case, lane and loop its place in
 * the source. Anything it cannot map is kept, drawn, and marked locked with the reason. The technique is the one
 * of PR 2027 (parse, never run, splice spans, parse again); the parser here is TypeScript's, there Babel's.
 * Ported from the round 7 prototype (r7/e/reader.ts); `eigenpal check` reads files with it.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';
import ts from 'typescript-api';

export interface Link {
  method: string;
  call: ts.CallExpression;
  /** From the end of the link before it (so the line break and comments above belong to it) to its closing parenthesis. */ start: number;
  end: number;
}
export interface Group {
  label: string;
  role: 'top' | 'then' | 'otherwise' | 'case' | 'do' | 'lane';
  owner?: Unit;
  /** The arrow function that describes the arm; the createWorkflow() call for the top. */
  arrow?: ts.ArrowFunction;
  /** The name the arm gives its chain. */
  flow?: string;
  /** Where the first unit begins: right after the chain parameter (or after createWorkflow({...})). */
  rootEnd: number;
  units: Unit[];
  output?: Link;
  /** The top only: `.defineEvaluator(...)` and `.defineEvalPass(...)` after `.output(...)`, which score the run. */
  evaluation?: Link[];
  /** Loop bodies: the names of the element and its index. */
  item?: string;
  index?: string;
  /** Why Studio cannot edit inside this arm. */
  locked?: string;
  /** The object literal the arm is written in: `{ id, when, then }`, `{ then }`, `{ id, do }`, or the unit's own settings. */
  holder?: ts.Node;
  /** A case, an otherwise or a lane: its `.case({...})` / `.otherwise({...})` / `.lane({...})` inside the parent. */
  link?: Link;
}
export interface Unit {
  id: string;
  kind: 'step' | 'branch' | 'if' | 'forEach' | 'parallel' | 'invoke' | 'opaque';
  /** invoke: the name of what it runs (or "(chosen at run time)"), its kind, and how. */
  target?: string;
  /** invoke: the release a workflow of another project is pinned to, from 'project/wf@^2' or `version: '^2'`. */
  version?: string;
  mode?: 'inline' | 'child';
  /** `.parse` and `.extract`, which are invokes of a parser or an extractor. */
  document?: 'parser' | 'extractor';
  /** branch and parallel: the inner chain `(branch) => branch.case(...)...` / `(parallel) => parallel.lane(...)...`. */
  inner?: { param: string; rootEnd: number; end: number; arrow: ts.ArrowFunction };
  /** 'code', a platform step name, or `custom:<name>` for a step made with createStep. */
  type?: string;
  links: Link[];
  /** The object literal with the unit's settings. */
  object?: ts.ObjectLiteralExpression;
  start: number;
  end: number;
  groups: Group[];
  parent: Group;
  /** Why Studio cannot edit this unit's settings. */
  locked?: string;
}
export interface Problem {
  pos: number;
  rule: string;
  message: string;
}
export interface Read {
  file: string;
  source: string;
  sf: ts.SourceFile;
  head?: ts.ObjectLiteralExpression;
  top: Group;
  units: Map<string, Unit>;
  problems: Problem[];
  /** Why nothing in the file can be edited in Studio. */ locked?: string;
}

export const propNode = (o: ts.ObjectLiteralExpression, name: string) =>
  o.properties.find(
    (p): p is ts.PropertyAssignment =>
      ts.isPropertyAssignment(p) &&
      (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) &&
      p.name.text === name
  );
export const prop = (o: ts.ObjectLiteralExpression | undefined, name: string) =>
  o ? propNode(o, name)?.initializer : undefined;
export const unparen = (e: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e)
    ? unparen(e.expression)
    : e;
export const textOf = (e: ts.Expression | undefined) =>
  e && (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) ? e.text : undefined;
const METHODS = new Set([
  'step',
  'branch',
  'if',
  'forEach',
  'parallel',
  'invoke',
  'parse',
  'extract',
  'output',
]);
/** What may follow the workflow's `.output(...)`: its evaluator chain (packages/automations evaluation-chain.ts). */
const EVALUATION_METHODS = new Set(['defineEvaluator', 'defineEvalPass']);

/** A top-level `const name = value` of this file. */
export function constOf(
  sf: ts.SourceFile,
  name: string
):
  | { decl: ts.VariableDeclaration; statement: ts.VariableStatement; exported: boolean }
  | undefined {
  for (const s of sf.statements)
    if (ts.isVariableStatement(s))
      for (const d of s.declarationList.declarations)
        if (ts.isIdentifier(d.name) && d.name.text === name && d.initializer)
          return {
            decl: d,
            statement: s,
            exported: !!s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword),
          };
  return undefined;
}
/** Where an imported name comes from. */
export function importOf(
  sf: ts.SourceFile,
  name: string
): { from: string; imported: string } | undefined {
  for (const s of sf.statements)
    if (ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier) && s.importClause) {
      if (s.importClause.name?.text === name)
        return { from: s.moduleSpecifier.text, imported: 'default' };
      const nb = s.importClause.namedBindings;
      if (nb && ts.isNamedImports(nb))
        for (const el of nb.elements)
          if (el.name.text === name)
            return { from: s.moduleSpecifier.text, imported: (el.propertyName ?? el.name).text };
    }
  return undefined;
}
/**
 * The .ts file a relative import stands for: './workflow.ts', './workflow' and './workflow.js' (how TypeScript's
 * module resolution, and the guide, write it) are all workflow.ts.
 */
export function importedFile(file: string, from: string): string {
  return resolvePath(dirname(file), from.replace(/\.js$/, '.ts').replace(/(\.ts)?$/, '.ts'));
}

/** The source text an imported name stands for, when the file it comes from declares it as a const. */
export function importedSource(
  file: string,
  from: string,
  imported: string
): { file: string; text: string } | undefined {
  if (!from.startsWith('.')) return undefined;
  const target = importedFile(file, from);
  if (!existsSync(target)) return undefined;
  const sf = ts.createSourceFile(
    target,
    readFileSync(target, 'utf8'),
    ts.ScriptTarget.ES2022,
    true
  );
  const found = constOf(sf, imported);
  return found ? { file: target, text: found.decl.initializer!.getText(sf) } : undefined;
}

export function read(source: string, file: string): Read {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022, true);
  const problems: Problem[] = [];
  const units = new Map<string, Unit>();
  const top: Group = { label: 'top', role: 'top', rootEnd: 0, units: [] };
  const out: Read = { file, source, sf, top, units, problems };
  const lock = (why: string, pos = 0, rule = 'shape') => {
    out.locked = why;
    problems.push({ pos, rule, message: why });
    return out;
  };

  const exported = sf.statements.find(ts.isExportAssignment);
  if (!exported)
    return lock(
      'This file has no `export default`. A workflow file default-exports one chain: export default createWorkflow({...})...output(...).'
    );
  let chain = unparen(exported.expression);
  if (ts.isIdentifier(chain)) {
    const c = constOf(sf, chain.text);
    if (!c)
      return lock(
        `The default export is the name "${chain.text}", which is not a constant of this file.`,
        chain.pos
      );
    chain = unparen(c.decl.initializer!);
  }
  /** A call chain as its root and its links, first link first. */
  const unroll = (e: ts.Expression): { root: ts.Expression; links: Link[] } => {
    const links: Link[] = [];
    let cur = unparen(e);
    while (ts.isCallExpression(cur) && ts.isPropertyAccessExpression(cur.expression)) {
      links.unshift({
        method: cur.expression.name.text,
        call: cur,
        start: cur.expression.expression.end,
        end: cur.end,
      });
      cur = unparen(cur.expression.expression);
    }
    return { root: cur, links };
  };
  const arrowOf = (e: ts.Expression | undefined) =>
    e && ts.isArrowFunction(unparen(e)) ? (unparen(e) as ts.ArrowFunction) : undefined;

  function arm(e: ts.Expression | undefined, into: Group): Group {
    const fn = arrowOf(e);
    into.rootEnd = e?.end ?? 0;
    if (!fn) {
      into.locked = `it is not written as an arrow function in place${e ? ` (it is \`${e.getText(sf).slice(0, 40)}\`)` : ''}`;
      return into;
    }
    into.arrow = fn;
    const p = fn.parameters[0]?.name;
    if (!p || !ts.isIdentifier(p)) {
      into.locked = 'its chain parameter is not a plain name';
      return into;
    }
    into.flow = p.text;
    if (into.role === 'do') {
      const [, item, index] = fn.parameters;
      if (item && ts.isIdentifier(item.name)) into.item = item.name.text;
      if (index && ts.isIdentifier(index.name)) into.index = index.name.text;
    }
    if (ts.isBlock(fn.body)) {
      into.locked =
        'it has a block body ({ ... }) with statements, so its steps are decided by code';
      return into;
    }
    const { root, links } = unroll(fn.body);
    if (!ts.isIdentifier(root) || root.text !== p.text) {
      into.locked = `it does not start from its chain parameter "${p.text}" (it starts with \`${root.getText(sf).slice(0, 40)}\`)`;
      return into;
    }
    into.rootEnd = root.end;
    build(links, into);
    return into;
  }

  function build(links: Link[], group: Group): void {
    for (let i = 0; i < links.length; i++) {
      const l = links[i]!;
      const arg = l.call.arguments[0] ? unparen(l.call.arguments[0]) : undefined;
      const unit: Unit = {
        id: '',
        kind: 'opaque',
        links: [l],
        start: l.start,
        end: l.end,
        groups: [],
        parent: group,
      };
      const add = () => {
        if (unit.id) {
          if (units.has(unit.id))
            problems.push({
              pos: l.call.getStart(sf),
              rule: 'id',
              message: `The id "${unit.id}" is used twice. Ids are unique in the whole file.`,
            });
          units.set(unit.id, unit);
        }
        group.units.push(unit);
      };
      if (l.method === 'output') {
        group.output = l;
        // The workflow's evaluators chain after its own output, as an agent's do; nothing else follows it.
        const rest = links.slice(i + 1);
        if (rest.length && rest.every((r) => EVALUATION_METHODS.has(r.method))) {
          if (group.role === 'top') {
            group.evaluation = rest;
            return;
          }
          problems.push({
            pos: rest[0]!.call.getStart(sf),
            rule: 'output',
            message:
              "Evaluators score the whole workflow: chain .defineEvaluator(...) after the workflow's own .output(...), not inside a loop or a lane.",
          });
          return;
        }
        if (i !== links.length - 1)
          problems.push({
            pos: l.call.getStart(sf),
            rule: 'output',
            message:
              group.role === 'top'
                ? '.output(...) ends the chain. Only .defineEvaluator(...) and .defineEvalPass(...) may follow it.'
                : '.output(...) ends the chain. Nothing can follow it.',
          });
        continue;
      }
      if (!METHODS.has(l.method)) {
        unit.locked = `.${l.method}(...) is not a method of the chain${l.method === 'case' || l.method === 'otherwise' ? ' here: cases are written inside .branch({ id, cases: (branch) => branch.case(...) })' : l.method === 'lane' ? ' here: lanes are written inside .parallel({ id, lanes: (parallel) => parallel.lane(...) })' : l.method === 'each' || l.method === 'map' ? ': the loop is .forEach({ id, items, concurrency?, do })' : ''}`;
        unit.id = `(${l.method})`;
        problems.push({ pos: l.call.getStart(sf), rule: 'shape', message: unit.locked });
        group.units.push(unit);
        continue;
      }
      // The settings object: written in place, or a constant of this file.
      let object = arg && ts.isObjectLiteralExpression(arg) ? arg : undefined;
      if (!object && arg && ts.isIdentifier(arg)) {
        const c = constOf(sf, arg.text);
        const init = c ? unparen(c.decl.initializer!) : undefined;
        if (init && ts.isObjectLiteralExpression(init)) {
          object = init;
          unit.locked = `it is written as the constant "${arg.text}" (line ${sf.getLineAndCharacterOfPosition(c!.decl.getStart(sf)).line + 1}), not in place`;
        }
      }
      if (!object) {
        unit.locked = `its settings are \`${arg?.getText(sf).slice(0, 40) ?? ''}\`, not an object written in place`;
        unit.id = `(${l.method} at line ${sf.getLineAndCharacterOfPosition(l.call.expression.getEnd()).line + 1})`;
        group.units.push(unit);
        continue;
      }
      unit.object = object;
      const id = textOf(prop(object, 'id'));
      if (id === undefined) {
        problems.push({
          pos: object.getStart(sf),
          rule: 'id',
          message: `.${l.method}({ id }) needs an id that is a string written in place, so that Studio, the run rows and stored outputs can name it.`,
        });
        unit.locked ??= 'its id is computed';
        unit.id = `(${l.method} at line ${sf.getLineAndCharacterOfPosition(object.getStart(sf)).line + 1})`;
      } else unit.id = id;
      const inPlace = !unit.locked;
      if (l.method === 'step') {
        unit.kind = 'step';
        const t = prop(object, 'type');
        unit.type = textOf(t) ?? (t && ts.isIdentifier(t) ? `custom:${t.text}` : undefined);
        if (!unit.type)
          problems.push({
            pos: object.getStart(sf),
            rule: 'type',
            message: `Step "${unit.id}": type must be written in place: a platform step name, 'code', or the name of a step made with createStep().`,
          });
      } else if (l.method === 'if') {
        unit.kind = 'if';
        unit.groups.push(
          arm(prop(object, 'then'), {
            label: 'then',
            role: 'then',
            owner: unit,
            rootEnd: 0,
            units: [],
            holder: object,
          })
        );
        if (prop(object, 'otherwise'))
          unit.groups.push(
            arm(prop(object, 'otherwise'), {
              label: 'otherwise',
              role: 'otherwise',
              owner: unit,
              rootEnd: 0,
              units: [],
              holder: object,
            })
          );
      } else if (l.method === 'forEach') {
        unit.kind = 'forEach';
        unit.groups.push(
          arm(prop(object, 'do'), {
            label: 'do',
            role: 'do',
            owner: unit,
            rootEnd: 0,
            units: [],
            holder: object,
          })
        );
      } else if (l.method === 'parse' || l.method === 'extract') {
        unit.kind = 'invoke';
        unit.document = l.method === 'parse' ? 'parser' : 'extractor';
        const node = prop(object, unit.document);
        const x = node ? unparen(node) : undefined;
        const name = textOf(x);
        const imp = x && ts.isIdentifier(x) ? importOf(sf, x.text) : undefined;
        // The default export of a parser.ts or extractor.ts is named by its folder; any other is private.
        const folder =
          imp?.imported === 'default'
            ? new RegExp(`(?:^|/)([^/]+)/${unit.document}(?:\\.[jt]s)?$`).exec(imp.from)?.[1]
            : undefined;
        const at = name?.indexOf('@') ?? -1;
        unit.target =
          folder ?? (at >= 0 ? name!.slice(0, at) : name) ?? `(private ${unit.document})`;
        if (at >= 0) unit.version = name!.slice(at + 1);
        unit.mode = at >= 0 ? 'child' : 'inline';
        if (!node)
          problems.push({
            pos: object.getStart(sf),
            rule: 'shape',
            message: `.${l.method}({ id: '${unit.id}' }) needs ${unit.document}: an imported ${unit.document}, its name, or 'other-project/name@^2'.`,
          });
      } else if (l.method === 'invoke') {
        unit.kind = 'invoke';
        const agentNode = prop(object, 'agent');
        const agentImport =
          agentNode && ts.isIdentifier(unparen(agentNode))
            ? importOf(sf, (unparen(agentNode) as ts.Identifier).text)
            : undefined;
        // An agent is named by its name, or by the folder it is imported from: '../../agents/researcher/agent.ts' is "researcher".
        const agent =
          textOf(agentNode && unparen(agentNode)) ??
          (agentImport
            ? (/(?:^|\/)([^/]+)\/agent(?:\.[jt]s)?$/.exec(agentImport.from)?.[1] ?? '(imported)')
            : agentNode
              ? '(chosen at run time)'
              : undefined);
        const w = prop(object, 'workflow');
        const x = w ? unparen(w) : undefined;
        const imp = x && ts.isIdentifier(x) ? importOf(sf, x.text) : undefined;
        // An imported workflow is named by the folder it is imported from: '../vendor-check/workflow.ts' is "vendor-check".
        const folder = imp && /(?:^|\/)([^/]+)\/workflow(?:\.[jt]s)?$/.exec(imp.from)?.[1];
        // A pin: written in the target ('billing/post@^2', 'reviewer@3') or beside it (version: '^2').
        const named = agent !== undefined ? agent : textOf(x);
        const at = named?.startsWith('(') ? -1 : (named?.indexOf('@') ?? -1);
        const written = textOf(prop(object, 'version'));
        const version = at >= 0 ? named!.slice(at + 1) : written;
        unit.target = folder ?? (at >= 0 ? named!.slice(0, at) : (named ?? '(chosen at run time)'));
        if (version !== undefined) unit.version = version;
        // A pinned workflow runs the release as a child run, written or not.
        unit.mode =
          agent !== undefined || version !== undefined
            ? 'child'
            : textOf(prop(object, 'mode')) === 'child'
              ? 'child'
              : 'inline';
        if (!w && agent === undefined)
          problems.push({
            pos: object.getStart(sf),
            rule: 'shape',
            message: `Invoke "${unit.id}" needs a workflow or an agent.`,
          });
      } else if (l.method === 'parallel' || l.method === 'branch') {
        const isBranch = l.method === 'branch';
        unit.kind = l.method;
        const key = isBranch ? 'cases' : 'lanes';
        const fn = arrowOf(prop(object, key));
        const param = fn?.parameters[0]?.name;
        const inner =
          fn && param && ts.isIdentifier(param) && !ts.isBlock(fn.body)
            ? unroll(fn.body)
            : undefined;
        if (
          !fn ||
          !param ||
          !ts.isIdentifier(param) ||
          !inner ||
          !ts.isIdentifier(inner.root) ||
          inner.root.text !== param.text
        )
          unit.locked ??= `its ${key} are not written as ${key}: (${isBranch ? 'branch' : 'parallel'}) => ${isBranch ? 'branch.case({ ... })' : 'parallel.lane({ ... })'} in place`;
        else {
          unit.inner = { param: param.text, rootEnd: inner.root.end, end: fn.body.end, arrow: fn };
          for (const c of inner.links) {
            const a = c.call.arguments[0] ? unparen(c.call.arguments[0]) : undefined;
            const want = isBranch ? ['case', 'otherwise'] : ['lane'];
            if (!want.includes(c.method) || !a || !ts.isObjectLiteralExpression(a)) {
              unit.locked ??= `one of its ${key} is not written as .${want[0]}({ ... }) in place`;
              continue;
            }
            if (c.method === 'otherwise') {
              unit.groups.push(
                arm(prop(a, 'then'), {
                  label: 'otherwise',
                  role: 'otherwise',
                  owner: unit,
                  rootEnd: 0,
                  units: [],
                  holder: a,
                  link: c,
                })
              );
              continue;
            }
            const armId = textOf(prop(a, 'id'));
            if (armId === undefined)
              problems.push({
                pos: a.getStart(sf),
                rule: 'id',
                message: `A ${c.method} of "${unit.id}" needs an id that is a string written in place.`,
              });
            unit.groups.push(
              arm(prop(a, isBranch ? 'then' : 'do'), {
                label: armId ?? `(${c.method})`,
                role: isBranch ? 'case' : 'lane',
                owner: unit,
                rootEnd: 0,
                units: [],
                holder: a,
                link: c,
              })
            );
          }
        }
        if (isBranch && !unit.locked && !unit.groups.some((g) => g.role === 'case'))
          problems.push({
            pos: l.call.getStart(sf),
            rule: 'shape',
            message: `Branch "${unit.id}" has no cases. Add one: cases: (branch) => branch.case({ id, when, then }).`,
          });
        if (!isBranch && !unit.locked && unit.groups.length < 2)
          problems.push({
            pos: l.call.getStart(sf),
            rule: 'shape',
            message: `Parallel "${unit.id}" needs at least two lanes.`,
          });
      }
      if (!inPlace) for (const g of unit.groups) g.locked ??= unit.locked;
      add();
    }
  }

  const { root, links } = unroll(chain);
  if (
    !ts.isCallExpression(root) ||
    !ts.isIdentifier(root.expression) ||
    root.expression.text !== 'createWorkflow'
  )
    return lock(
      `The default export does not start with createWorkflow({...}); it starts with \`${root.getText(sf).slice(0, 50)}\`. A workflow file default-exports one chain written in place, export default createWorkflow({...}).step(...)...output(...), so that the steps of a run are the steps you can read in the file.`,
      root.pos
    );
  const head = root.arguments[0] ? unparen(root.arguments[0]) : undefined;
  if (head && ts.isObjectLiteralExpression(head)) out.head = head;
  top.rootEnd = root.end;
  build(links, top);
  if (!top.output)
    problems.push({
      pos: chain.end - 1,
      rule: 'output',
      message:
        'The chain does not end with .output(...). .output() ends the workflow and says what it returns.',
    });
  return out;
}

// ------------------------------------------------------------- the outline
export interface Outline {
  id: string;
  kind: string;
  type?: string;
  retry?: number;
  concurrency?: number;
  target?: string;
  version?: string;
  mode?: string;
  groups?: { label: string; nodes: Outline[]; output?: true }[];
}
/** A number written in place, or a constant of this file that is one. */
export const num = (e: ts.Expression | undefined, sf?: ts.SourceFile): number | undefined => {
  if (!e) return undefined;
  const x = unparen(e);
  if (ts.isNumericLiteral(x)) return Number(x.text.replace(/_/g, ''));
  if (ts.isIdentifier(x) && sf) return num(constOf(sf, x.text)?.decl.initializer);
  return undefined;
};
/** The tree as the text gives it, in the same shape as the outline of describe(). */
export function outlineOf(group: Group, sf?: ts.SourceFile): Outline[] {
  return group.units.map((u): Outline => {
    const retryObj = prop(u.object, 'retry');
    const retry =
      retryObj && ts.isObjectLiteralExpression(unparen(retryObj))
        ? num(prop(unparen(retryObj) as ts.ObjectLiteralExpression, 'maxAttempts'))
        : undefined;
    return {
      id: u.id,
      kind: u.kind,
      ...(u.type ? { type: u.type } : {}),
      ...(retry ? { retry } : {}),
      ...(u.kind === 'forEach' ? { concurrency: num(prop(u.object, 'concurrency'), sf) ?? 1 } : {}),
      ...(u.kind === 'invoke'
        ? {
            target: u.target,
            ...(u.version !== undefined ? { version: u.version } : {}),
            mode: u.mode,
          }
        : {}),
      ...(u.groups.length
        ? {
            groups: u.groups.map((g) => ({
              label: g.label,
              nodes: outlineOf(g, sf),
              ...(g.output && (g.role === 'do' || g.role === 'lane')
                ? { output: true as const }
                : {}),
            })),
          }
        : {}),
    };
  });
}
/** One line per node, for comparing two outlines and for printing. */
export function lines(nodes: Outline[], depth = 0): string[] {
  return nodes.flatMap((n) => [
    `${'  '.repeat(depth)}${n.kind} ${n.id}${n.type ? ` (${n.type})` : ''}${n.retry ? ` retry=${n.retry}` : ''}${n.concurrency ? ` concurrency=${n.concurrency}` : ''}${n.target ? ` runs ${n.target}${n.version !== undefined ? `@${n.version}` : ''} (${n.mode})` : ''}`,
    ...(n.groups ?? []).flatMap((g) => [
      `${'  '.repeat(depth + 1)}[${g.label}]${g.output ? ' picks its value' : ''}`,
      ...lines(g.nodes, depth + 2),
    ]),
  ]);
}
/** The outline of describe() in the reader's shape. */
export function fromManifest(
  nodes: {
    id: string;
    kind: string;
    type?: string;
    retry?: { maxAttempts: number };
    concurrency?: number;
    target?: string;
    version?: string;
    mode?: string;
    groups?: { label: string; nodes: never[]; output?: true }[];
  }[]
): Outline[] {
  return nodes.map((n) => ({
    id: n.id,
    kind: n.kind,
    ...(n.type ? { type: n.type } : {}),
    ...(n.retry ? { retry: n.retry.maxAttempts } : {}),
    ...(n.concurrency ? { concurrency: n.concurrency } : {}),
    ...(n.target
      ? {
          target: n.target,
          ...(n.version !== undefined ? { version: n.version } : {}),
          mode: n.mode,
        }
      : {}),
    ...(n.groups
      ? {
          groups: n.groups.map((g) => ({
            label: g.label,
            nodes: fromManifest(g.nodes),
            ...(g.output ? { output: true as const } : {}),
          })),
        }
      : {}),
  }));
}

// -------------------------------------------- what Studio can show of a value
export type Shown =
  | { as: 'literal'; value: unknown }
  | { as: 'reference'; path: string }
  | { as: 'template'; text: string }
  | { as: 'object' }
  | { as: 'schema'; where: 'inline' }
  | { as: 'constant'; name: string; uses: number; exported: boolean; line: number }
  | { as: 'imported'; name: string; from: string }
  | { as: 'code'; text: string; why: string };
/** Names a selector may read run data from: steps, input, and the loop variables in scope. */
export function scopeNames(u: Unit | undefined, g: Group | undefined): Set<string> {
  const names = new Set(['steps', 'input']);
  for (let cur: Group | undefined = g ?? u?.parent; cur; cur = cur.owner?.parent) {
    if (cur.item) names.add(cur.item);
    if (cur.index) names.add(cur.index);
  }
  return names;
}
const rootName = (e: ts.Expression): string | undefined =>
  ts.isIdentifier(e)
    ? e.text
    : ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)
      ? rootName(e.expression)
      : undefined;
const isPath = (e: ts.Expression): boolean =>
  ts.isIdentifier(e) ||
  ((ts.isPropertyAccessExpression(e) ||
    (ts.isElementAccessExpression(e) &&
      (ts.isNumericLiteral(e.argumentExpression) || ts.isStringLiteral(e.argumentExpression)))) &&
    !e.questionDotToken &&
    isPath(e.expression));
export function literalOf(e: ts.Expression): { ok: true; value: unknown } | { ok: false } {
  e = unparen(e);
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e))
    return { ok: true, value: e.text };
  if (ts.isNumericLiteral(e)) return { ok: true, value: Number(e.text.replace(/_/g, '')) };
  if (
    ts.isPrefixUnaryExpression(e) &&
    e.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(e.operand)
  )
    return { ok: true, value: -Number(e.operand.text) };
  if (e.kind === ts.SyntaxKind.TrueKeyword) return { ok: true, value: true };
  if (e.kind === ts.SyntaxKind.FalseKeyword) return { ok: true, value: false };
  if (e.kind === ts.SyntaxKind.NullKeyword) return { ok: true, value: null };
  if (ts.isArrayLiteralExpression(e)) {
    const xs = e.elements.map((x) =>
      ts.isSpreadElement(x) ? { ok: false as const } : literalOf(x)
    );
    return xs.every((x) => x.ok)
      ? { ok: true, value: xs.map((x) => (x as { value: unknown }).value) }
      : { ok: false };
  }
  if (ts.isObjectLiteralExpression(e)) {
    const o: Record<string, unknown> = {};
    for (const p of e.properties) {
      if (!ts.isPropertyAssignment(p) || ts.isComputedPropertyName(p.name)) return { ok: false };
      const v = literalOf(p.initializer);
      if (!v.ok) return { ok: false };
      o[ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) ? p.name.text : p.name.getText()] =
        v.value;
    }
    return { ok: true, value: o };
  }
  return { ok: false };
}
export function show(r: Read, e: ts.Expression, names: Set<string>): Shown {
  const { sf } = r;
  e = unparen(e);
  const lit = literalOf(e);
  if (lit.ok) return { as: 'literal', value: lit.value };
  if (ts.isTemplateExpression(e))
    return e.templateSpans.every(
      (s) => isPath(s.expression) && names.has(rootName(s.expression) ?? '')
    )
      ? { as: 'template', text: e.getText(sf).slice(1, -1) }
      : { as: 'code', text: e.getText(sf), why: 'the text is built with logic' };
  if (ts.isIdentifier(e) && !names.has(e.text)) {
    const c = constOf(sf, e.text);
    if (c) {
      let uses = 0;
      const count = (n: ts.Node): void => {
        if (
          ts.isIdentifier(n) &&
          n.text === e.text &&
          n !== c.decl.name &&
          !(ts.isPropertyAssignment(n.parent) && n.parent.name === n) &&
          !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)
        )
          uses += 1;
        ts.forEachChild(n, count);
      };
      count(sf);
      return {
        as: 'constant',
        name: e.text,
        uses,
        exported: c.exported,
        line: sf.getLineAndCharacterOfPosition(c.decl.getStart(sf)).line + 1,
      };
    }
    const imp = importOf(sf, e.text);
    if (imp) return { as: 'imported', name: e.text, from: imp.from };
  }
  if (isPath(e) && names.has(rootName(e) ?? '')) return { as: 'reference', path: e.getText(sf) };
  // An object or a list whose parts are all values Studio can show.
  if (
    ts.isObjectLiteralExpression(e) &&
    e.properties.every(
      (p) =>
        ts.isPropertyAssignment(p) &&
        !ts.isComputedPropertyName(p.name) &&
        show(r, p.initializer, names).as !== 'code'
    )
  )
    return { as: 'object' };
  if (
    ts.isArrayLiteralExpression(e) &&
    e.elements.every((x) => !ts.isSpreadElement(x) && show(r, x, names).as !== 'code')
  )
    return { as: 'object' };
  if (ts.isCallExpression(e) && rootName(e.expression as ts.Expression) === 'z')
    return { as: 'schema', where: 'inline' };
  return {
    as: 'code',
    text: e.getText(sf),
    why: ts.isCallExpression(e)
      ? 'it is computed by a call'
      : ts.isConditionalExpression(e)
        ? 'it is a choice (? :)'
        : ts.isBinaryExpression(e)
          ? 'it is computed'
          : 'it is an expression',
  };
}
/** The object a value position gives: `input: { ... }` or `input: (ctx) => ({ ... })`. */
export function valueObject(e: ts.Expression | undefined): {
  object?: ts.ObjectLiteralExpression;
  arrow?: ts.ArrowFunction;
  why?: string;
} {
  if (!e) return { why: 'it is not set' };
  const x = unparen(e);
  if (ts.isObjectLiteralExpression(x)) return { object: x };
  if (!ts.isArrowFunction(x))
    return {
      why: `it is \`${x.getText().slice(0, 40)}\`, not an object or a function written in place`,
    };
  if (ts.isBlock(x.body))
    return { arrow: x, why: 'the function has a block body ({ ... return ... }) with statements' };
  const body = unparen(x.body);
  return ts.isObjectLiteralExpression(body)
    ? { object: body, arrow: x }
    : {
        arrow: x,
        why: `the function returns \`${body.getText().slice(0, 40)}\`, not an object written in place`,
      };
}
