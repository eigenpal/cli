/**
 * Source written for SDK 1.0, rewritten for 1.1 (`eigenpal upgrade`). What changed in the code people write:
 *
 *   createWorkflow({ timeout })   was the timeout of each step; now `stepTimeout`. `timeout` is the whole run.
 *   createWorkflow({ retry })     was the retry of each step; now `stepRetry`. `retry` is the whole run.
 *   createAgent({ title })        gone: a title that stood alone becomes the `description`, else it is removed.
 *   inputSchema / outputSchema    a bare JSON Schema object is wrapped: `jsonSchema({ ... })`.
 *
 * It reads what the SDK is called in each file (an alias, a namespace), never touches a type-only import, and
 * lists under `left`, with file and line, everything it cannot decide: options not written in place, schemas
 * that come from another file, a name already taken, a `.json` import an agent used as text. A project whose SDK
 * is already 1.1 or later is left alone (its `timeout` and `retry` are the new ones), unless told it is on 1.0.
 * {@link upgradeOneShape} is pure (text in, text out); {@link upgradeProjectOneShape} applies it to a project's
 * TypeScript files and its package.json.
 */
import { applyEdits, modify, parse as parseJson } from 'jsonc-parser/lib/esm/main.js';
import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import semver from 'semver';
import ts from 'typescript-api';
import { unparen } from './check/reader';
import { listProjectFiles } from './discover';
import { readImports, SDK, upgradeBindings, upgradeOptionName } from './upgrade-bindings';

/** The SDK version a project needs for this EigenPal. */
export const SDK_1_1 = '^1.1.0';

export interface OneShapeUpgrade {
  /** The new text, when anything changed. */
  text?: string;
  /** What changed, one line each (`file:12 createWorkflow: timeout -> stepTimeout`). */
  changed: string[];
  /** What was left as written, one line each, for a person to rewrite. */
  left: string[];
}

interface Edit {
  start: number;
  end: number;
  text: string;
}

const OWNERS = new Set(['createWorkflow', 'createAgent', 'createTool']);

/** What a project file named by a relative import holds, for a schema that is declared there. */
export type ResolveImport = (from: string, specifier: string) => string | undefined;

export function upgradeOneShape(
  file: string,
  text: string,
  resolveImport?: ResolveImport
): OneShapeUpgrade {
  const changed: string[] = [];
  const left: string[] = [];
  if (!text.includes(SDK) && !/\bcreate(Workflow|Agent|Tool)\b/.test(text))
    return { changed, left };
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const imports = readImports(sf);
  const edits: Edit[] = [];
  let needsJsonSchema = false;
  const at = (node: ts.Node) =>
    `${file}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`;

  const { binding, imported, initializer, sdkName } = upgradeBindings(sf, imports);
  const sdkCall = (value: ts.Expression) => {
    const name = sdkName(value);
    return name && OWNERS.has(name) ? name : undefined;
  };

  /** Insert a call only when the name here resolves to the SDK import, or is safe to add. */
  const jsonSchemaCallee = (site: ts.Node): string | undefined => {
    for (const [local, name] of imports.sdk)
      if (name === 'jsonSchema' && imported(local, site)) return local;
    for (const ns of imports.namespaces) if (imported(ns, site)) return `${ns}.jsonSchema`;
    if (binding('jsonSchema', site) || binding('jsonSchema', sf)) return;
    return 'jsonSchema';
  };

  const rename = (property: ts.ObjectLiteralElementLike, to: string) => {
    if (ts.isShorthandPropertyAssignment(property))
      edits.push({
        start: property.getStart(sf),
        end: property.end,
        text: `${to}: ${property.name.text}`,
      });
    else if (property.name)
      edits.push({ start: property.name.getStart(sf), end: property.name.end, text: to });
  };
  /** Properties already removed: two calls may share one `triggers` object, and it must go once. */
  const removed = new Set<ts.Node>();
  const remove = (property: ts.ObjectLiteralElementLike): boolean => {
    if (removed.has(property)) return false;
    removed.add(property);
    const start = property.getStart(sf);
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    const alone = /^,?[ \t]*\r?\n/.exec(text.slice(property.end));
    if (alone && /^[ \t]*$/.test(text.slice(lineStart, start)) && text[property.end] === ',')
      edits.push({ start: lineStart, end: property.end + alone[0].length, text: '' });
    else {
      const after = /^\s*,[ \t]*/.exec(text.slice(property.end))?.[0];
      const before = after ? '' : (/,\s*$/.exec(text.slice(0, start))?.[0] ?? '');
      if (!after && !before) {
        // Keep a trailing comment attached to the object. Its following comma still belongs to the title.
        const scanner = ts.createScanner(
          ts.ScriptTarget.Latest,
          true,
          ts.LanguageVariant.Standard,
          text
        );
        scanner.setTextPos(property.end);
        if (scanner.scan() === ts.SyntaxKind.CommaToken)
          edits.push({ start: scanner.getTokenPos(), end: scanner.getTextPos(), text: '' });
      }
      edits.push({
        start: start - before.length,
        end: property.end + (after?.length ?? 0),
        text: '',
      });
    }
    return true;
  };
  const named = (options: ts.ObjectLiteralExpression, name: string) =>
    options.properties.find((p) => p.name && upgradeOptionName(p.name) === name);

  // 1.0 workflows accepted an inert boolean or sender list. Agents could leave an alias or
  // its allowlist in Studio. Never turn either into an open mailbox during an upgrade.
  const checkEmail = (options: ts.ObjectLiteralExpression, owner: string) => {
    const valueOf = (property: ts.ObjectLiteralElementLike | undefined) => {
      if (!property) return;
      const value = ts.isShorthandPropertyAssignment(property)
        ? property.name
        : ts.isPropertyAssignment(property)
          ? unparen(property.initializer)
          : undefined;
      return value && ts.isIdentifier(value) ? (initializer(value) ?? value) : value;
    };
    const property = named(options, 'triggers');
    if (!property) return;
    const triggers = valueOf(property);
    const field =
      triggers && ts.isObjectLiteralExpression(triggers) ? named(triggers, 'email') : undefined;
    if (!field) {
      if (
        !triggers ||
        !ts.isObjectLiteralExpression(triggers) ||
        triggers.properties.some(
          (p) =>
            ts.isSpreadAssignment(p) ||
            (p.name && ts.isComputedPropertyName(p.name) && !upgradeOptionName(p.name))
        )
      )
        left.push(
          `${at(property)} ${owner}: check triggers.email by hand. The trigger options are defined elsewhere.`
        );
      return;
    }
    const email = valueOf(field);
    // A 1.0 workflow took `email: true`, `email: false` or a sender list and did nothing with it (mail only
    // ever reached agents), so removing it keeps exactly what ran. An agent may have addresses in Studio: a person decides.
    if (
      owner === 'createWorkflow' &&
      ts.isPropertyAssignment(field) &&
      email &&
      (email.kind === ts.SyntaxKind.TrueKeyword ||
        email.kind === ts.SyntaxKind.FalseKeyword ||
        (ts.isObjectLiteralExpression(email) && !named(email, 'aliases')))
    ) {
      if (remove(field))
        changed.push(
          `${at(field)} createWorkflow: triggers.email removed (a 1.0 workflow did not receive mail with it)`
        );
      return;
    }
    if (email?.kind === ts.SyntaxKind.FalseKeyword) {
      left.push(`${at(field)} ${owner}: remove triggers.email to keep email off in 1.1`);
      return;
    }
    const aliases =
      email && ts.isObjectLiteralExpression(email) && valueOf(named(email, 'aliases'));
    if (
      aliases &&
      ts.isArrayLiteralExpression(aliases) &&
      aliases.elements.length > 0 &&
      aliases.elements.every((item) => {
        const value = unparen(item);
        const alias = ts.isIdentifier(value) ? initializer(value) : value;
        return (
          alias &&
          ts.isObjectLiteralExpression(alias) &&
          named(alias, 'address') &&
          named(alias, 'allowlist')
        );
      })
    )
      return;
    if (
      email &&
      ts.isObjectLiteralExpression(email) &&
      !email.properties.some(ts.isSpreadAssignment) &&
      (!named(email, 'aliases') ||
        (aliases && ts.isArrayLiteralExpression(aliases) && !aliases.elements.length))
    ) {
      left.push(
        `${at(field)} ${owner}: triggers.email names no address. Remove it, or list the addresses created in Studio, each with an allowlist.`
      );
      return;
    }
    left.push(
      `${at(field)} ${owner}: check triggers.email.aliases before deploying. Give each address an explicit allowlist, including addresses created in Studio.`
    );
  };

  /** A schema named by an import: is it a bare JSON Schema object declared in that file? */
  const importedSchema = (
    identifier: string,
    node: ts.Node,
    owner: string,
    field: string
  ): void => {
    const module = imports.other.get(identifier);
    if (!module || module === 'zod' || module.startsWith('zod/')) return;
    const source = module.startsWith('.') ? resolveImport?.(file, module) : undefined;
    if (source) {
      const there = ts.createSourceFile('schema.ts', source, ts.ScriptTarget.Latest, true);
      const bare = there.statements.some(
        (statement) =>
          ts.isVariableStatement(statement) &&
          statement.declarationList.declarations.some(
            (d) =>
              ts.isIdentifier(d.name) &&
              d.name.text === identifier &&
              d.initializer &&
              ts.isObjectLiteralExpression(unparen(d.initializer))
          )
      );
      if (!bare) return;
    }
    left.push(
      `${at(node)} ${owner}: ${field} comes from ${module}${source ? ' and is a bare JSON Schema object' : ''}; wrap it in jsonSchema(...) there if it is one`
    );
  };

  /** `make` in `const make = createWorkflow`, `const make = sdk.createWorkflow`, `const { createWorkflow: make } = sdk`. */
  const aliasOfCreator = (node: ts.Node): void => {
    if (!ts.isVariableDeclaration(node) || !node.initializer) return;
    const value = unparen(node.initializer);
    const say = (owner: string, alias: string) =>
      left.push(
        `${at(node)} ${owner}: used through the name ${alias}; its timeout, retry and schemas are not read, check them by hand`
      );
    if (ts.isIdentifier(node.name)) {
      const owner = sdkCall(value);
      if (owner) say(owner, node.name.text);
    } else if (
      ts.isObjectBindingPattern(node.name) &&
      ts.isIdentifier(value) &&
      imports.namespaces.has(value.text) &&
      imported(value.text, value)
    )
      for (const element of node.name.elements) {
        const owner = (element.propertyName ?? element.name).getText(sf);
        if (OWNERS.has(owner) && ts.isIdentifier(element.name)) say(owner, element.name.text);
      }
  };
  /** The SDK loaded by `require(...)` or `import(...)`, or re-exported: its calls are not read. */
  const loadedOtherwise = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      node.arguments.length === 1 &&
      ts.isStringLiteralLike(node.arguments[0]!) &&
      node.arguments[0].text === SDK &&
      ((ts.isIdentifier(node.expression) && node.expression.text === 'require') ||
        node.expression.kind === ts.SyntaxKind.ImportKeyword)
    )
      left.push(
        `${at(node)} ${node.expression.kind === ts.SyntaxKind.ImportKeyword ? 'import' : 'require'}('${SDK}'): not an import, so its calls are not read; check timeout, retry and schemas by hand`
      );
    if (
      ts.isExportDeclaration(node) &&
      !node.isTypeOnly &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text === SDK
    )
      left.push(
        `${at(node)} re-exports '${SDK}': the calls made through it are not read; check timeout, retry and schemas by hand`
      );
  };

  const visit = (node: ts.Node): void => {
    aliasOfCreator(node);
    loadedOtherwise(node);
    const owner = ts.isCallExpression(node) ? sdkCall(node.expression) : undefined;
    if (ts.isCallExpression(node) && !owner) {
      // `createWorkflow` of the project's own helper: its options are not read here.
      const callee = ts.isIdentifier(node.expression) ? node.expression.text : undefined;
      const module = callee && imports.other.get(callee);
      if (callee && module && /^create(Workflow|Agent)$/.test(callee))
        left.push(
          `${at(node)} ${callee}: comes from ${module}, not the SDK; check its timeout, retry and schemas by hand`
        );
    }
    if (ts.isCallExpression(node) && owner) {
      const options = node.arguments[0] && unparen(node.arguments[0]);
      if (!options || !ts.isObjectLiteralExpression(options)) {
        if (owner !== 'createTool')
          left.push(
            `${at(node)} ${owner}: the options are not written in place; check timeout, retry and schemas by hand`
          );
      } else {
        if (options.properties.some((p) => ts.isSpreadAssignment(p)))
          left.push(`${at(options)} ${owner}: options spread from elsewhere are not read`);
        if (
          options.properties.some(
            (p) => p.name && ts.isComputedPropertyName(p.name) && !upgradeOptionName(p.name)
          )
        )
          left.push(`${at(options)} ${owner}: an option named by an expression is not read`);
        if (owner !== 'createTool') checkEmail(options, owner);
        if (owner === 'createWorkflow')
          for (const [from, to] of [
            ['timeout', 'stepTimeout'],
            ['retry', 'stepRetry'],
          ] as const) {
            const old = named(options, from);
            if (!old) continue;
            if (named(options, to))
              left.push(
                `${at(old)} createWorkflow: ${from} and ${to} are both set; remove ${from} or rename it`
              );
            else {
              rename(old, to);
              changed.push(`${at(old)} createWorkflow: ${from} -> ${to}`);
            }
          }
        if (owner === 'createAgent') {
          const title = named(options, 'title');
          if (title) {
            if (named(options, 'description')) {
              remove(title);
              changed.push(`${at(title)} createAgent: title removed (it has a description)`);
            } else if (
              ts.isPropertyAssignment(title) &&
              ts.isStringLiteralLike(unparen(title.initializer)) &&
              (unparen(title.initializer) as ts.StringLiteralLike).text === folderOf(file)
            ) {
              // The folder is the agent's name; a title that only repeats it adds nothing (the conversion of
              // old builds drops it the same way).
              remove(title);
              changed.push(`${at(title)} createAgent: title removed (it is the folder's name)`);
            } else {
              rename(title, 'description');
              changed.push(`${at(title)} createAgent: title -> description`);
            }
          }
        }
        for (const field of ['inputSchema', 'outputSchema']) {
          const property = named(options, field);
          if (!property) continue;
          const value = ts.isShorthandPropertyAssignment(property)
            ? property.name
            : ts.isPropertyAssignment(property)
              ? unparen(property.initializer)
              : undefined;
          if (!value) continue;
          const bare =
            ts.isObjectLiteralExpression(value) ||
            (ts.isIdentifier(value) && ts.isObjectLiteralExpression(initializer(value) ?? value));
          if (!bare) {
            if (ts.isIdentifier(value)) importedSchema(value.text, property, owner, field);
            continue;
          }
          const callee = jsonSchemaCallee(property);
          if (!callee) {
            left.push(
              `${at(property)} ${owner}: ${field} is a bare JSON Schema, but this file already has its own jsonSchema; wrap it in the SDK's jsonSchema(...) by hand`
            );
            continue;
          }
          if (ts.isShorthandPropertyAssignment(property))
            edits.push({
              start: property.getStart(sf),
              end: property.end,
              text: `${field}: ${callee}(${property.name.text})`,
            });
          else {
            const initializer = (property as ts.PropertyAssignment).initializer;
            edits.push({
              start: initializer.getStart(sf),
              end: initializer.getStart(sf),
              text: `${callee}(`,
            });
            edits.push({ start: initializer.end, end: initializer.end, text: ')' });
          }
          if (callee === 'jsonSchema' && !imports.sdk.has('jsonSchema')) needsJsonSchema = true;
          changed.push(`${at(property)} ${owner}: ${field} wrapped in jsonSchema(...)`);
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(sf);

  if (!edits.length) return { changed, left };

  if (needsJsonSchema) {
    // A value import from the SDK that lists names: add `jsonSchema` to it. A type-only import is never touched.
    const target = sf.statements.find(
      (declaration): declaration is ts.ImportDeclaration =>
        ts.isImportDeclaration(declaration) &&
        ts.isStringLiteral(declaration.moduleSpecifier) &&
        declaration.moduleSpecifier.text === SDK &&
        !!declaration.importClause &&
        !declaration.importClause.isTypeOnly &&
        !!declaration.importClause.namedBindings &&
        ts.isNamedImports(declaration.importClause.namedBindings)
    );
    const list = target?.importClause?.namedBindings as ts.NamedImports | undefined;
    if (list) {
      const last = list.elements.at(-1);
      edits.push(
        last
          ? { start: last.end, end: last.end, text: ', jsonSchema' }
          : { start: list.getStart(sf) + 1, end: list.getStart(sf) + 1, text: ' jsonSchema ' }
      );
    } else {
      const imported = sf.statements.filter(ts.isImportDeclaration);
      const line = `import { jsonSchema } from '${SDK}';`;
      const last = imported.at(-1);
      edits.push({
        start: last ? last.end : 0,
        end: last ? last.end : 0,
        text: last ? `\n${line}` : `${line}\n`,
      });
    }
  }
  // Edits never overlap, except two at one place (the wrapping's open and close): apply from the end, stably.
  let out = text;
  const ordered = edits.map((edit, index) => ({ edit, index }));
  ordered.sort((a, b) => b.edit.start - a.edit.start || b.index - a.index);
  for (const { edit } of ordered) out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  return { text: out, changed, left };
}

export interface ProjectOneShapeUpgrade {
  changed: string[];
  left: string[];
  /** Project-relative files that were (or, with `dryRun`, would be) written. */
  files: string[];
  /** Why nothing was done: the project's SDK is already 1.1 or later, or it names no SDK. */
  skipped?: string;
  /** The kind of `skipped`: `current` (already 1.1 or later) or `no-sdk` (package.json does not name the SDK). */
  skippedBecause?: 'current' | 'no-sdk';
}

/** The first version the new shape belongs to. */
const ONE_ONE = '1.1.0';

/** The range a project asks for, in package.json, wherever it lists the SDK. */
function sdkRange(packageJson: string): string | undefined {
  const parsed = parseJson(packageJson) as
    | Record<string, Record<string, string> | undefined>
    | undefined;
  for (const section of ['dependencies', 'devDependencies', 'peerDependencies']) {
    const range = parsed?.[section]?.[SDK];
    if (typeof range === 'string') return range;
  }
  return undefined;
}

/** The lowest version a range allows, or undefined when it is not one npm reads (a workspace, a tag, a path). */
function lowestOf(range: string): semver.SemVer | undefined {
  if (!semver.validRange(range)) return undefined;
  return semver.minVersion(range) ?? undefined;
}

/**
 * The project's SDK as it stands. It is decided by the version the lockfile locks (the one a build installs), else
 * the installed one, else the lowest version package.json allows: a range of `^1.0.0` with 1.1.0 locked is on
 * 1.1, and one of `^1.1.0` with 1.0.19 locked is not. At 1.1 or later the source was written for 1.1 already (its
 * `timeout` and `retry` are the whole run's).
 */
export function sdkOfProject(root: string): {
  range?: string;
  locked?: string;
  installed?: string;
  onOneOne: boolean;
} {
  let range: string | undefined;
  const text = (path: string): string | undefined => {
    try {
      return plainFile(root, path) ? readFileSync(join(root, path), 'utf8') : undefined;
    } catch {
      return undefined; // not there, or not a file this reads
    }
  };
  const packageJson = text('package.json');
  if (packageJson !== undefined) {
    try {
      range = sdkRange(packageJson);
    } catch {
      // not JSON: `eigenpal check` says so
    }
  }
  let locked: string | undefined;
  const lock = text('package-lock.json');
  if (lock !== undefined) {
    try {
      const parsed = JSON.parse(lock) as {
        packages?: Record<string, { version?: string }>;
        dependencies?: Record<string, { version?: string }>;
      };
      locked = (parsed.packages?.[`node_modules/${SDK}`] ?? parsed.dependencies?.[SDK])?.version;
    } catch {
      // a lockfile that is not JSON decides nothing
    }
  }
  let installed: string | undefined;
  const modules = text(`node_modules/${SDK}/package.json`);
  if (modules !== undefined) {
    try {
      installed = (JSON.parse(modules) as { version?: string }).version;
    } catch {
      // not readable
    }
  }
  const atLeast = (version: string | undefined) =>
    !!version && !!semver.valid(version) && semver.gte(version, ONE_ONE);
  const low = range ? lowestOf(range) : undefined;
  const onOneOne =
    locked !== undefined && semver.valid(locked)
      ? atLeast(locked)
      : installed !== undefined && semver.valid(installed)
        ? atLeast(installed)
        : !!low && semver.gte(low, ONE_ONE);
  return { range, locked, installed, onOneOne };
}

/**
 * Whether `path` (project-relative) is a plain file inside the project: not a symbolic link, not under one, and
 * not resolving outside `root`. Nothing the upgrade reads or writes may be anything else: a link in a clone could
 * lead the write to a file elsewhere.
 */
export function plainFile(root: string, path: string): boolean {
  try {
    const absolute = join(root, path);
    if (lstatSync(absolute).isSymbolicLink()) return false;
    const real = realpathSync(absolute);
    const base = realpathSync(root);
    return real === join(base, path);
  } catch {
    return false;
  }
}

/**
 * The text of package.json with the SDK at 1.1, or undefined when it is not there, is already 1.1 or later (never
 * lowered), or is not a range npm reads (then `left` says so).
 */
export function upgradePackageJson(
  text: string
): { text: string; changed: string[]; left: string[] } | undefined {
  const parsed = parseJson(text) as Record<string, Record<string, string> | undefined> | undefined;
  const out = { text, changed: [] as string[], left: [] as string[] };
  // The CLI runs `check` and `dev` with the SDK's compiler, so it moves with the SDK.
  for (const name of [SDK, '@eigenpal/cli']) {
    for (const section of ['dependencies', 'devDependencies', 'peerDependencies']) {
      const from = parsed?.[section]?.[name];
      if (typeof from !== 'string') continue;
      if (/^(workspace:|file:|link:|git|https?:|npm:)/.test(from)) continue;
      const low = lowestOf(from);
      if (!low) {
        out.left.push(
          `package.json: ${name} is "${from}", which is not a version range; set it to ${SDK_1_1} yourself`
        );
        continue;
      }
      if (semver.gte(low, ONE_ONE)) continue;
      // A range that also allows 2.x or later is the project's own choice: it is not narrowed.
      if (semver.intersects(from, '>=2.0.0')) {
        out.left.push(
          `package.json: ${name} is "${from}", which allows 2.x; set it to ${SDK_1_1} yourself if you want 1.1`
        );
        continue;
      }
      out.text = applyEdits(
        out.text,
        modify(out.text, [section, name], SDK_1_1, {
          formattingOptions: { insertSpaces: true, tabSize: 2 },
        })
      );
      out.changed.push(`package.json: ${name} ${from} -> ${SDK_1_1}`);
    }
  }
  return out.changed.length || out.left.length ? out : undefined;
}

/** The name of the folder an entry file sits in: what an agent is called. */
const folderOf = (file: string) => file.replace(/\\/g, '/').split('/').at(-2);

/**
 * The files a specifier can mean, in order: `./schemas.ts` (also `.mts`, `.cts`) is that file, `./schemas.js` (also
 * `.mjs`, `.cjs`) is the TypeScript file it is compiled from, and `./schemas` is `schemas.ts` or `schemas/index.ts`.
 */
function candidatesOf(base: string): string[] {
  const written = /^(.*)\.([cm]?)[jt]s$/.exec(base);
  return written ? [`${written[1]}.${written[2]}ts`] : [`${base}.ts`, join(base, 'index.ts')];
}

/** Reads a project file an import names (`./schemas`, `./schemas.js`, `./schemas.ts`, `./schemas/index`), for schemas declared there. */
function projectResolver(root: string): ResolveImport {
  return (from, specifier) => {
    const base = resolve(root, dirname(from), specifier);
    for (const candidate of candidatesOf(base)) {
      if (existsSync(candidate) && plainFile(root, relative(root, candidate))) {
        try {
          return readFileSync(candidate, 'utf8');
        } catch {
          return undefined;
        }
      }
    }
    return undefined;
  };
}

/** `with { type: 'text' }`: the file as text, in 1.0 and in 1.1. */
const importsText = (node: ts.ImportDeclaration | ts.ExportDeclaration) =>
  !!node.attributes?.elements.some(
    ({ name, value }) =>
      name.text === 'type' && ts.isStringLiteralLike(value) && value.text === 'text'
  );

/**
 * The modules a file loads at run time, with the line: imports, re-exports, `import()` and `require()`. A file
 * imported as text is none.
 */
function loadedBy(file: string, text: string): { line: number; specifier?: string }[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const out: { line: number; specifier?: string }[] = [];
  const add = (node: ts.Node, name: ts.Node | undefined) =>
    out.push({
      line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
      ...(name && ts.isStringLiteralLike(name) ? { specifier: name.text } : {}),
    });
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly && !importsText(node))
      add(node, node.moduleSpecifier);
    else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      !node.isTypeOnly &&
      !importsText(node)
    )
      add(node, node.moduleSpecifier);
    else if (
      ts.isImportEqualsDeclaration(node) &&
      !node.isTypeOnly &&
      ts.isExternalModuleReference(node.moduleReference)
    )
      add(node, node.moduleReference.expression);
    else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    )
      add(node, node.arguments[0]);
    node.forEachChild(visit);
  };
  visit(sf);
  return out;
}

/**
 * 1.0 read a `.json` file as text wherever an agent's code imported it, and 1.1 reads its value. Every file an agent
 * reaches is read, through relative imports and the aliases of tsconfig.json and package.json; an import that cannot
 * be followed is listed too, since what it loads is unknown.
 */
function agentImportsToDecide(root: string, files: readonly string[]): string[] {
  const held = new Set(files.map((file) => join(root, file)));
  const readFile = (path: string) =>
    held.has(path) && plainFile(root, relative(root, path))
      ? readFileSync(path, 'utf8')
      : undefined;
  const host = { fileExists: (path: string) => held.has(path), readFile };
  const config = join(root, 'tsconfig.json');
  const options: ts.CompilerOptions = {
    ...(held.has(config)
      ? ts.parseJsonConfigFileContent(
          ts.readConfigFile(config, readFile).config ?? {},
          { ...host, useCaseSensitiveFileNames: true, readDirectory: () => [] },
          root
        ).options
      : {}),
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowJs: true,
    resolveJsonModule: true,
  };
  const aliases = Object.keys(options.paths ?? {}).filter((pattern) => pattern !== '*');
  const ownName = (specifier: string) =>
    /^(\.{1,2}(\/|$)|\/|#)/.test(specifier) ||
    aliases.some((pattern) => {
      const [before, after] = pattern.split('*');
      return after === undefined
        ? specifier === pattern
        : specifier.startsWith(before!) && specifier.endsWith(after);
    });
  const out: string[] = [];
  const unknown =
    'which could not be followed: check that no agent reads a .json file as text through it (in 1.1 a .json import is its value)';
  const queue: string[] = [];
  for (const file of files) {
    if (!/\.[cm]?[jt]sx?$/.test(file) || /\.(d|test|spec)\.[cm]?[jt]sx?$/.test(file)) continue;
    const text = readFile(join(root, file));
    if (/(^|\/)agent\.ts$/.test(file) || (text && /\bcreateAgent\b/.test(text))) queue.push(file);
  }
  const seen = new Set(queue);
  for (const file of queue) {
    const text = readFile(join(root, file));
    if (text === undefined) continue;
    for (const { line, specifier } of loadedBy(file, text)) {
      const at = `${file}:${line}`;
      if (specifier === undefined) {
        out.push(`${at} loads a module by a computed name, ${unknown}`);
        continue;
      }
      const resolved = ts.resolveModuleName(specifier, join(root, file), options, host)
        .resolvedModule?.resolvedFileName;
      if (specifier.endsWith('.json') || resolved?.endsWith('.json'))
        out.push(
          `${at} imports ${specifier}: in 1.1 a .json import is its value, no longer text, and an agent reads this file; where it is used as text (a template string, \`instructions\`, JSON.parse), import it \`with { type: 'text' }\`, or use JSON.stringify(...)`
        );
      else if (resolved && held.has(resolved)) {
        const next = relative(root, resolved);
        if (/\.[cm]?[jt]sx?$/.test(next) && !/\.d\.[cm]?ts$/.test(next) && !seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      } else if (ownName(specifier) && !held.has(resolve(root, dirname(file), specifier)))
        out.push(`${at} imports ${specifier}, ${unknown}`);
    }
  }
  return out;
}

/**
 * {@link upgradeOneShape} on every TypeScript file of the project at `root`, and the SDK in package.json.
 * `dryRun` reads and reports but writes nothing. A project whose SDK is already 1.1 or later is left alone
 * (`skipped` says so) unless `from` names 1.0: the source of a project that installed the new SDK first.
 */
export function upgradeProjectOneShape(
  root: string,
  options: { dryRun?: boolean; from?: '1.0'; files?: readonly string[] } = {}
): ProjectOneShapeUpgrade {
  const out: ProjectOneShapeUpgrade = { changed: [], left: [], files: [] };
  const sdk = sdkOfProject(root);
  if (sdk.onOneOne && options.from !== '1.0') {
    out.skipped = `The project's SDK is already ${sdk.locked ?? sdk.installed ?? sdk.range}: its timeout and retry are the new ones, so nothing was changed. If the source is still written for 1.0, run \`eigenpal upgrade --from 1.0\`.`;
    out.skippedBecause = 'current';
    return out;
  }
  if (sdk.range === undefined && sdk.locked === undefined && sdk.installed === undefined) {
    if (existsSync(join(root, 'package.json')) && !plainFile(root, 'package.json')) {
      out.left.push('package.json: is a symbolic link, so it was not read or changed');
      out.skipped = 'package.json is a symbolic link, so nothing was read or changed.';
      out.skippedBecause = 'no-sdk';
      return out;
    }
    out.skipped = `package.json does not name ${SDK}, so there is nothing to upgrade. Add it to the dependencies, then run \`eigenpal upgrade\` again.`;
    out.skippedBecause = 'no-sdk';
    return out;
  }
  const resolveImport = projectResolver(root);
  // The files the project holds (Git's list, when the caller has one), not what its .gitignore leaves in view:
  // a tracked file stays tracked whatever a later ignore rule says.
  const files = options.files ?? listProjectFiles(root);
  out.left.push(...agentImportsToDecide(root, files));
  for (const path of files) {
    if (!/\.ts$/.test(path) || path.endsWith('.d.ts')) continue;
    const absolute = join(root, path);
    if (!plainFile(root, path)) {
      out.left.push(
        `${path}: is a symbolic link or sits behind one, so it was not read or changed`
      );
      continue;
    }
    const upgrade = upgradeOneShape(path, readFileSync(absolute, 'utf8'), resolveImport);
    out.changed.push(...upgrade.changed);
    out.left.push(...upgrade.left);
    if (upgrade.text === undefined) continue;
    if (!options.dryRun) writeFileSync(absolute, upgrade.text);
    out.files.push(path);
  }
  const packageJson = join(root, 'package.json');
  try {
    if (existsSync(packageJson) && !plainFile(root, 'package.json')) {
      out.left.push('package.json: is a symbolic link, so it was not read or changed');
      return out;
    }
    const upgrade = upgradePackageJson(readFileSync(packageJson, 'utf8'));
    if (upgrade) {
      out.left.push(...upgrade.left);
      if (upgrade.changed.length) {
        if (!options.dryRun) writeFileSync(packageJson, upgrade.text);
        out.changed.push(...new Set(upgrade.changed));
        out.files.push('package.json');
      }
    }
  } catch {
    // no package.json, or not JSON: `eigenpal check` says so
  }
  return out;
}
