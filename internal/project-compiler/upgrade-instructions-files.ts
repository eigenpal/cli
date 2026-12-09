/**
 * Source written for a 1.0 release candidate (by its cutover, or by hand) in the shape 1.0 then had, rewritten
 * to `instructions` and `files`. Projects already on a release candidate (preview, demo and staging instances)
 * are not cut over again, so `eigenpal check --fix` applies this:
 *
 *   AI step     `prompt`, `rules` and `context` (extract, classify, inspect), `prompt` (labelPages), `rules`
 *               and `context` (split, segment) join one `instructions`, in that order
 *   agent       `rules: { style }` joins its `instructions` (after its own, else after its AGENT.md, which it
 *               then imports: written instructions replace it); `knowledge: { policy }` and
 *               `.withFilesystem({ skills: { checks } })` become its `files`
 *
 * Idempotent: source already in the new shape is left as it is. What it cannot rewrite safely (an `input`
 * built in code, a map spread from elsewhere, an agent whose options are not written in place) it leaves as
 * written and names, so `eigenpal check` points at it. {@link upgradeInstructionsAndFiles} is pure (text in,
 * text out); {@link upgradeProjectInstructionsAndFiles} applies it to a project's TypeScript files.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import ts from 'typescript-api';
import { prop, unparen, valueObject } from './check/reader';
import { listProjectFiles } from './discover';

/**
 * The AI steps whose old settings become `instructions`, with those settings in the order they join and what
 * each held: `text` (the prompt), a `list` of files, or `either` (split and segment `rules`: text or a list).
 */
type Held = 'text' | 'list' | 'either';
const PROMPT_RULES_CONTEXT = { prompt: 'text', rules: 'list', context: 'list' } as const;
const RULES_CONTEXT = { rules: 'either', context: 'list' } as const;
const OLD_STEP_SETTINGS: Record<string, Readonly<Record<string, Held>>> = {
  'ai.extract': PROMPT_RULES_CONTEXT,
  'ai.classify': PROMPT_RULES_CONTEXT,
  'ai.inspect': PROMPT_RULES_CONTEXT,
  'ai.labelPages': { prompt: 'text' },
  'ai.split': RULES_CONTEXT,
  'ai.segment': RULES_CONTEXT,
};

export interface InstructionsFilesUpgrade {
  /** The new text, when anything changed. */
  text?: string;
  /** What changed, one line each (`step "extract": prompt, rules -> instructions`). */
  changed: string[];
  /** What was left as written, one line each, for a person to rewrite. */
  left: string[];
}

interface Edit {
  start: number;
  end: number;
  text: string;
}

const nameOf = (name: ts.PropertyName | undefined): string | undefined =>
  name && (ts.isIdentifier(name) || ts.isStringLiteral(name)) ? name.text : undefined;

/**
 * Rewrites one source file. `file` is its project-relative path; `exists` says whether a project-relative path
 * exists (an agent's AGENT.md).
 */
export function upgradeInstructionsAndFiles(
  file: string,
  text: string,
  exists: (path: string) => boolean
): InstructionsFilesUpgrade {
  const changed: string[] = [];
  const left: string[] = [];
  // Cheap guard: only files that may hold an AI step or an agent are parsed.
  if (!/\bai\.[a-zA-Z]+['"]|createAgent|withFilesystem/.test(text)) return { changed, left };
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const edits: Edit[] = [];
  const imports: string[] = [];
  const taken = new Set<string>();
  sf.forEachChild(function collect(node): void {
    if (ts.isIdentifier(node)) taken.add(node.text);
    node.forEachChild(collect);
  });

  const indentAt = (pos: number) =>
    /^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', pos - 1) + 1))![0];
  /**
   * The parts a value gives to a joined list: a list's elements (or the list spread), or a text as one part.
   * Undefined when it cannot tell (a name that may hold text or a list).
   */
  const partsOf = (value: ts.Expression, held: Held): string[] | undefined => {
    const bare = unparen(value);
    if (ts.isArrayLiteralExpression(bare)) return bare.elements.map((e) => e.getText(sf));
    if (held === 'text' || ts.isStringLiteralLike(bare) || ts.isTemplateExpression(bare))
      return [bare.getText(sf)];
    return held === 'list' ? [`...${bare.getText(sf)}`] : undefined;
  };
  /** A property's value as written (a shorthand property's name). */
  const valueOf = (p: ts.ObjectLiteralElementLike): ts.Expression | undefined =>
    ts.isPropertyAssignment(p)
      ? p.initializer
      : ts.isShorthandPropertyAssignment(p)
        ? p.name
        : undefined;
  /** Parts as a list (`files` always; `instructions` only for several parts). */
  const listText = (parts: string[], indent: string, always = false) =>
    parts.length === 1 && !parts[0]!.startsWith('...') && !always
      ? parts[0]!
      : parts.join(', ').length <= 60
        ? `[${parts.join(', ')}]`
        : `[\n${parts.map((p) => `${indent}  ${p},`).join('\n')}\n${indent}]`;
  /** Removes a property with its comma (and its line, when it stands alone on one). */
  const remove = (p: ts.ObjectLiteralElementLike) => {
    const start = p.getStart(sf);
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    const alone = /^,?[ \t]*\r?\n/.exec(text.slice(p.end));
    if (alone && /^[ \t]*$/.test(text.slice(lineStart, start)) && text[p.end] === ',') {
      edits.push({ start: lineStart, end: p.end + alone[0].length, text: '' });
      return;
    }
    const after = /^\s*,[ \t]*/.exec(text.slice(p.end))?.[0];
    const before = after ? '' : (/,\s*$/.exec(text.slice(0, start))?.[0] ?? '');
    edits.push({ start: start - before.length, end: p.end + (after?.length ?? 0), text: '' });
  };
  /** The values of a `{ a, b: c }` map, or undefined when it is not written out. */
  const mapValues = (value: ts.Expression): string[] | undefined => {
    const map = unparen(value);
    if (!ts.isObjectLiteralExpression(map)) return undefined;
    const out: string[] = [];
    for (const entry of map.properties) {
      if (ts.isShorthandPropertyAssignment(entry)) out.push(entry.name.text);
      else if (ts.isPropertyAssignment(entry)) out.push(unparen(entry.initializer).getText(sf));
      else return undefined;
    }
    return out;
  };
  /** The `createAgent({ ... })` options an expression chains from (`createAgent({...}).withFilesystem()`). */
  const agentOptions = (node: ts.Expression): ts.ObjectLiteralExpression | undefined => {
    let at: ts.Expression = unparen(node);
    for (;;) {
      if (ts.isCallExpression(at)) {
        if (/(^|\.)createAgent$/.test(at.expression.getText(sf))) {
          const options = at.arguments[0] && unparen(at.arguments[0]);
          return options && ts.isObjectLiteralExpression(options) ? options : undefined;
        }
        at = unparen(at.expression);
      } else if (ts.isPropertyAccessExpression(at)) at = unparen(at.expression);
      else if (ts.isIdentifier(at)) {
        // `const agent = createAgent({...}); export default agent.withFilesystem({ skills })`.
        const declared = sf.statements
          .filter(ts.isVariableStatement)
          .flatMap((s) => [...s.declarationList.declarations])
          .find((d) => ts.isIdentifier(d.name) && d.name.text === (at as ts.Identifier).text);
        if (!declared?.initializer) return undefined;
        at = unparen(declared.initializer);
      } else return undefined;
    }
  };

  /** Per agent (its options): the skills its `.withFilesystem({ skills })` gave, which join its files. */
  const skillsOf = new Map<ts.ObjectLiteralExpression, string[]>();
  // First the skills, wherever the `.withFilesystem(...)` call sits, so each agent is rewritten once.
  sf.forEachChild(function skills(node): void {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'withFilesystem' &&
      node.arguments[0] &&
      ts.isObjectLiteralExpression(unparen(node.arguments[0]))
    ) {
      const holder = unparen(node.arguments[0]) as ts.ObjectLiteralExpression;
      const given = holder.properties.find((p) => nameOf(p.name) === 'skills');
      if (given) {
        const options = agentOptions(node.expression.expression);
        const values = ts.isPropertyAssignment(given) ? mapValues(given.initializer) : undefined;
        if (!options || !values)
          left.push(
            `${file}: .withFilesystem({ skills }) of an agent the upgrade cannot read; list the skills in the agent's files and keep .withFilesystem()`
          );
        else {
          skillsOf.set(options, [...(skillsOf.get(options) ?? []), ...values]);
          if (holder.properties.length === 1)
            edits.push({ start: holder.getStart(sf), end: holder.end, text: '' });
          else remove(given);
        }
      }
    }
    node.forEachChild(skills);
  });

  sf.forEachChild(function visit(node): void {
    if (ts.isObjectLiteralExpression(node)) {
      // An AI step: `{ type: 'ai.extract', input: { prompt, rules, context } }`.
      const type = prop(node, 'type');
      const kind =
        type && ts.isStringLiteralLike(unparen(type))
          ? (unparen(type) as ts.StringLiteral).text
          : '';
      const settings = Object.hasOwn(OLD_STEP_SETTINGS, kind) ? OLD_STEP_SETTINGS[kind] : undefined;
      if (settings && prop(node, 'input')) upgradeStep(node, kind, settings);
      // An agent's options: `createAgent({ rules, knowledge })`.
      const call = node.parent;
      if (
        ts.isCallExpression(call) &&
        call.arguments[0] === node &&
        /(^|\.)createAgent$/.test(call.expression.getText(sf))
      )
        upgradeAgent(node);
    }
    node.forEachChild(visit);
  });

  function upgradeStep(
    step: ts.ObjectLiteralExpression,
    type: string,
    settings: Readonly<Record<string, Held>>
  ) {
    const id = prop(step, 'id');
    const name =
      id && ts.isStringLiteralLike(unparen(id)) ? (unparen(id) as ts.StringLiteral).text : type;
    const names = Object.keys(settings);
    const { object } = valueObject(prop(step, 'input'));
    if (!object) {
      const raw = prop(step, 'input')!.getText(sf);
      if (names.some((setting) => new RegExp(`\\b${setting}\\s*:`).test(raw)))
        left.push(
          `${file}: step "${name}" builds its input in code; write its ${names.join(', ')} as instructions`
        );
      return;
    }
    const old = names.flatMap((setting) => {
      const p = object.properties.find((q) => nameOf(q.name) === setting);
      return p ? [{ setting, p }] : [];
    });
    if (!old.length) return;
    if (object.properties.some((q) => nameOf(q.name) === 'instructions')) {
      left.push(
        `${file}: step "${name}" has instructions and ${old.map((o) => o.setting).join(', ')}; join them into instructions`
      );
      return;
    }
    let value: string | undefined;
    if (old.length === 1) {
      // One setting: its value as written is the instructions.
      const written = valueOf(old[0]!.p);
      value = written && written.getText(sf);
    } else {
      const parts: string[] = [];
      for (const { setting, p } of old) {
        const written = valueOf(p);
        const given = written && partsOf(written, settings[setting]!);
        if (!given) {
          value = undefined;
          break;
        }
        parts.push(...given);
        value = listText(parts, indentAt(old[0]!.p.getStart(sf)));
      }
    }
    if (value === undefined) {
      left.push(
        `${file}: step "${name}" sets ${old.map((o) => o.setting).join(', ')} in a way the upgrade cannot join; write them as instructions`
      );
      return;
    }
    const [first, ...rest] = old;
    edits.push({ start: first!.p.getStart(sf), end: first!.p.end, text: `instructions: ${value}` });
    for (const { p } of rest) remove(p);
    changed.push(
      `${file}: step "${name}": ${old.map((o) => o.setting).join(', ')} -> instructions`
    );
  }

  function upgradeAgent(options: ts.ObjectLiteralExpression) {
    const find = (name: string) => options.properties.find((p) => nameOf(p.name) === name);
    const rules = find('rules');
    const knowledge = find('knowledge');
    const skills = skillsOf.get(options) ?? [];
    skillsOf.delete(options);
    if (!rules && !knowledge && !skills.length) return;
    if (options.properties.some(ts.isSpreadAssignment)) {
      left.push(
        `${file}: an agent spreads other options beside its rules, knowledge or skills; move them into instructions and files`
      );
      return;
    }
    const mapOf = (p: ts.ObjectLiteralElementLike | undefined) =>
      !p ? [] : ts.isPropertyAssignment(p) ? mapValues(p.initializer) : undefined;
    const ruleValues = mapOf(rules);
    const knowledgeValues = mapOf(knowledge);
    if (!ruleValues || !knowledgeValues) {
      left.push(
        `${file}: an agent's rules or knowledge are not written out ({ name: file }); move them into instructions and files`
      );
      return;
    }
    const first = options.properties[0];
    const indent = indentAt((rules ?? knowledge ?? first ?? options).getStart(sf));
    const added: string[] = [];
    if (ruleValues.length) {
      const own = find('instructions');
      const written = own && valueOf(own);
      if (own && written)
        edits.push({
          start: own.getStart(sf),
          end: own.end,
          // Their own instructions first: text (or a name) as one part, a list's elements.
          text: `instructions: ${listText([...(partsOf(written, 'either') ?? [written.getText(sf)]), ...ruleValues], indent)}`,
        });
      else {
        // Without written instructions the agent read its AGENT.md, then its rules: written instructions
        // replace AGENT.md, so it is imported first.
        const parts = [...ruleValues];
        if (exists(posix.join(posix.dirname(file), 'AGENT.md'))) {
          let local = 'agentMd';
          for (let n = 2; taken.has(local); n++) local = `agentMd${n}`;
          taken.add(local);
          imports.push(`import ${local} from './AGENT.md';`);
          parts.unshift(local);
        }
        added.push(`instructions: ${listText(parts, indent)}`);
      }
    }
    const files = [...knowledgeValues, ...skills];
    const ownFiles = find('files');
    const ownWritten = ownFiles && valueOf(ownFiles);
    if (files.length && ownFiles && ownWritten)
      edits.push({
        start: ownFiles.getStart(sf),
        end: ownFiles.end,
        text: `files: ${listText([...(partsOf(ownWritten, 'list') ?? []), ...files], indent, true)}`,
      });
    else if (files.length) added.push(`files: ${listText(files, indent, true)}`);
    const anchor = rules ?? knowledge;
    if (anchor && added.length)
      edits.push({ start: anchor.getStart(sf), end: anchor.end, text: added.join(`,\n${indent}`) });
    else if (anchor && rules && knowledge)
      edits.push({ start: anchor.getStart(sf), end: anchor.end, text: '' });
    else if (anchor) remove(anchor);
    else if (added.length && first) {
      // Skills only: the files go first in the options.
      const multiline = text.slice(options.getStart(sf), first.getStart(sf)).includes('\n');
      edits.push({
        start: first.getStart(sf),
        end: first.getStart(sf),
        text: `${added.join(', ')},${multiline ? `\n${indent}` : ' '}`,
      });
    } else if (added.length)
      edits.push({
        start: options.getStart(sf) + 1,
        end: options.getStart(sf) + 1,
        text: ` ${added.join(', ')} `,
      });
    if (rules && knowledge) remove(knowledge);
    const from = [rules && 'rules', knowledge && 'knowledge', skills.length && 'skills'];
    const to = [ruleValues.length && 'instructions', files.length && 'files'];
    changed.push(
      `${file}: agent: ${from.filter(Boolean).join(', ')} -> ${to.filter(Boolean).join(', ')}`
    );
  }

  if (!edits.length) return { changed, left };
  if (imports.length) {
    const last = sf.statements.filter(ts.isImportDeclaration).at(-1);
    const at = last ? last.end : 0;
    edits.push({
      start: at,
      end: at,
      text: last ? `\n${imports.join('\n')}` : `${imports.join('\n')}\n`,
    });
  }
  // Edits never overlap: apply them from the end.
  let out = text;
  for (const edit of [...edits].sort((a, b) => b.start - a.start))
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  return { text: out, changed, left };
}

/**
 * {@link upgradeInstructionsAndFiles} on every TypeScript file of the project at `root` (the files the project
 * lists: no installed packages, nothing Git ignores), writing the ones that change.
 */
export function upgradeProjectInstructionsAndFiles(root: string): {
  changed: string[];
  left: string[];
  files: string[];
} {
  const out = { changed: [] as string[], left: [] as string[], files: [] as string[] };
  const paths = listProjectFiles(root);
  const listed = new Set(paths);
  for (const path of paths) {
    if (!/\.ts$/.test(path) || path.endsWith('.d.ts')) continue;
    const absolute = join(root, path);
    const upgrade = upgradeInstructionsAndFiles(
      path,
      readFileSync(absolute, 'utf8'),
      (other) => listed.has(other) || existsSync(join(root, other))
    );
    out.changed.push(...upgrade.changed);
    out.left.push(...upgrade.left);
    if (upgrade.text === undefined) continue;
    writeFileSync(absolute, upgrade.text);
    out.files.push(path);
  }
  return out;
}
