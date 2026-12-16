import { resolve } from 'node:path';
import ts from 'typescript-api';
import { unparen } from './check/reader';

export const SDK = '@eigenpal/automations';

/** An option's name: written as a name, a string, or a computed string (`['timeout']`); undefined for a computed name that is not a literal. */
export const upgradeOptionName = (name: ts.PropertyName): string | undefined => {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  if (ts.isComputedPropertyName(name)) {
    const inner = unparen(name.expression);
    if (ts.isStringLiteralLike(inner)) return inner.text;
  }
  return undefined;
};

/** What the SDK is called in one file. */
interface Imports {
  /** Local name to the SDK's name (`import { createWorkflow as cw }`): value imports only. */
  sdk: Map<string, string>;
  /** `import * as sdk from '@eigenpal/automations'`. */
  namespaces: Set<string>;
  /** Local name to module, for everything else that is imported. */
  other: Map<string, string>;
}

export function readImports(sf: ts.SourceFile): Imports {
  const out: Imports = { sdk: new Map(), namespaces: new Set(), other: new Map() };
  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier))
      continue;
    const module = statement.moduleSpecifier.text;
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly) continue;
    if (clause.name) out.other.set(clause.name.text, module);
    const bindings = clause.namedBindings;
    if (!bindings) continue;
    if (ts.isNamespaceImport(bindings)) {
      if (module === SDK) out.namespaces.add(bindings.name.text);
      else out.other.set(bindings.name.text, module);
      continue;
    }
    for (const element of bindings.elements) {
      if (element.isTypeOnly) continue;
      if (module === SDK)
        out.sdk.set(element.name.text, (element.propertyName ?? element.name).text);
      else out.other.set(element.name.text, module);
    }
  }
  return out;
}

/** Bind the SDK names once per file, for both source upgrades and the Studio settings writer. */
export function upgradeBindings(sf: ts.SourceFile, imports = readImports(sf)) {
  const { fileName: file, text } = sf;
  // Use the binding at the call site. A parameter or local may shadow an SDK import.
  // Bind just this file, without resolving the project's dependencies or reading its tsconfig.
  let checker: ts.TypeChecker | undefined;
  const binding = (name: string, site: ts.Node) => {
    if (!checker) {
      const options: ts.CompilerOptions = {
        noLib: true,
        noResolve: true,
        allowJs: true,
        types: [],
        target: ts.ScriptTarget.Latest,
      };
      const host = ts.createCompilerHost(options);
      host.getSourceFile = (path) => (resolve(path) === resolve(file) ? sf : undefined);
      host.fileExists = (path) => resolve(path) === resolve(file);
      host.readFile = (path) => (resolve(path) === resolve(file) ? text : undefined);
      checker = ts.createProgram([file], options, host).getTypeChecker();
    }
    return checker.resolveName(name, site, ts.SymbolFlags.Value | ts.SymbolFlags.Alias, false)
      ?.declarations?.[0];
  };
  const imported = (name: string, site: ts.Node) => {
    const decl = binding(name, site);
    return !!decl && (ts.isImportSpecifier(decl) || ts.isNamespaceImport(decl));
  };
  const initializer = (node: ts.Identifier) => {
    const decl = binding(node.text, node);
    return decl && ts.isVariableDeclaration(decl) && decl.initializer && ts.isIdentifier(decl.name)
      ? unparen(decl.initializer)
      : undefined;
  };

  /** Resolve named imports, aliases and namespace calls at the actual call site. */
  const sdkName = (value: ts.Expression): string | undefined => {
    const callee = unparen(value);
    if (ts.isIdentifier(callee)) {
      const name = imports.sdk.get(callee.text);
      return name && imported(callee.text, callee) ? name : undefined;
    }
    if (!ts.isPropertyAccessExpression(callee) && !ts.isElementAccessExpression(callee)) return;
    const receiver = unparen(callee.expression);
    if (
      !ts.isIdentifier(receiver) ||
      !imports.namespaces.has(receiver.text) ||
      !imported(receiver.text, receiver)
    )
      return;
    const key = ts.isPropertyAccessExpression(callee)
      ? callee.name
      : unparen(callee.argumentExpression);
    const name = ts.isPropertyAccessExpression(callee)
      ? callee.name.text
      : ts.isStringLiteralLike(key)
        ? key.text
        : undefined;
    return name;
  };

  return { binding, imported, initializer, sdkName };
}
