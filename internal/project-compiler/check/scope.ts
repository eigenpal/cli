/**
 * Round 7: which steps a callback may read, worked out from the text alone. Used by `eigenpal check` (an error:
 * the workflow cannot run) and by Studio (a warning on the step that reads something that is not there for it).
 * The type checker finds the same mistakes; this finds them without type-checking, so Studio can mark the step
 * the moment an edit is made. Not production code.
 */
import ts from 'typescript-api';
import type { Group, Read, Unit } from './reader';

export interface Dangling {
  /** The step (or "the output") whose code reads the value. */
  reader: string;
  /** The step id it reads. */
  id: string;
  line: number;
  reason: 'missing' | 'loop' | 'lane' | 'later' | 'optional' | 'case' | 'element';
  message: string;
}
const inside = (g: Group | undefined, target: Group): boolean => {
  for (let t = g; t; t = t.owner?.parent) if (t === target) return true;
  return false;
};
/** The steps a unit can read: everything before it in its chain and in the chains around it. Steps inside a loop stay inside. */
export function visibleAt(g: Group, index: number, into = new Set<string>()): Set<string> {
  const inner = (u: Unit): void => {
    into.add(u.id);
    if (u.kind !== 'forEach') for (const x of u.groups) x.units.forEach(inner);
  };
  g.units.slice(0, index).forEach(inner);
  if (g.owner) visibleAt(g.owner.parent, g.owner.parent.units.indexOf(g.owner), into);
  return into;
}
export const isStepsRead = (n: ts.Node): n is ts.PropertyAccessExpression =>
  ts.isPropertyAccessExpression(n) &&
  ((ts.isIdentifier(n.expression) && n.expression.text === 'steps') ||
    (ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'steps'));

/** Every place where a callback reads `steps.<id>` that it cannot see. */
export function dangling(r: Read): Dangling[] {
  const out: Dangling[] = [];
  const lineOf = (pos: number) => r.sf.getLineAndCharacterOfPosition(pos).line + 1;
  const why = (id: string, reader: string, g: Group): Pick<Dangling, 'reason' | 'message'> => {
    const who = reader.startsWith('the output')
      ? reader.charAt(0).toUpperCase() + reader.slice(1)
      : `"${reader}"`;
    const target = r.units.get(id);
    if (!target)
      return {
        reason: 'missing',
        message: `${who} reads steps.${id}, and there is no step "${id}" in this workflow.`,
      };
    for (let cur: Group | undefined = target.parent; cur; cur = cur.owner?.parent)
      if (cur.role === 'do' && !inside(g, cur))
        return {
          reason: 'loop',
          message: `${who} reads steps.${id}, but "${id}" runs inside the loop "${cur.owner!.id}", once per element. Outside the loop, read the loop's result: steps.${cur.owner!.id} is the list of what each element gave.`,
        };
    for (let cur: Group | undefined = target.parent; cur; cur = cur.owner?.parent)
      if (cur.role === 'lane' && !inside(g, cur) && cur.owner!.groups.some((x) => inside(g, x)))
        return {
          reason: 'lane',
          message: `${who} reads steps.${id}, but "${id}" is in another lane of "${cur.owner!.id}" and runs at the same time. A lane can read the steps before the parallel block and its own steps.`,
        };
    return {
      reason: 'later',
      message: `${who} reads steps.${id}, but "${id}" (line ${lineOf(target.links[0]!.call.expression.getEnd())}) runs after it. A step can read the steps that ran before it.`,
    };
  };
  const scan = (
    n: ts.Node | undefined,
    visible: Set<string>,
    reader: string,
    g: Group,
    skip: Set<ts.Node>
  ): void => {
    if (!n || skip.has(n)) return;
    if (isStepsRead(n) && !visible.has(n.name.text))
      out.push({
        reader,
        id: n.name.text,
        line: lineOf(n.name.getStart(r.sf)),
        ...why(n.name.text, reader, g),
      });
    ts.forEachChild(n, (c) => scan(c, visible, reader, g, skip));
  };
  const walk = (g: Group): void => {
    g.units.forEach((u, i) => {
      const visible = visibleAt(g, i);
      const arms = new Set<ts.Node>(
        u.groups.map((x) => x.arrow).filter((a): a is ts.ArrowFunction => !!a)
      );
      for (const l of u.links)
        for (const arg of l.call.arguments) scan(arg, visible, u.id, g, arms);
      u.groups.forEach(walk);
    });
    if (g.output)
      scan(
        g.output.call.arguments[0],
        visibleAt(g, g.units.length),
        g.role === 'top' ? 'the output' : `the output of "${g.owner!.id}"`,
        g,
        new Set()
      );
  };
  walk(r.top);
  return out;
}
