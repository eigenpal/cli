import { parse } from '@babel/parser';
import { posix } from 'node:path';
import { projectFileReferenceOf } from './project-files';

/** Static imports only. Resolution never consults host packages or filesystem paths. */
export function definitionImports(source: string): string[] {
  const ast = parse(source, { sourceType: 'module', plugins: ['typescript'] });
  return ast.program.body.flatMap((node) =>
    node.type === 'ImportDeclaration' ||
    node.type === 'ExportAllDeclaration' ||
    node.type === 'ExportNamedDeclaration'
      ? node.source
        ? [node.source.value]
        : []
      : []
  );
}
export function definitionImportCandidates(importer: string, specifier: string): string[] {
  if (!specifier.startsWith('./') && !specifier.startsWith('../')) return [];
  const name = posix.normalize(posix.join(posix.dirname(importer), specifier));
  if (name.startsWith('../') || name.startsWith('/') || name.includes('\\'))
    throw new Error('Import escapes the source project');
  return [
    name,
    `${name}.ts`,
    `${name}.js`,
    ...(name.endsWith('.js') ? [name.slice(0, -3) + '.ts'] : []),
  ];
}
export const DEFINITION_BINARY_EXTENSION = /\.(docx|xlsx|pdf|png|jpg|jpeg|bin)$/i;
export const DEFINITION_ASSET_EXTENSION = /\.(md|txt|csv|json|py|docx|xlsx|pdf|png|jpg|jpeg|bin)$/i;

export function definitionAssetImports(source: string): Map<string, 'text' | 'bytes'> {
  const ast = parse(source, { sourceType: 'module', plugins: ['typescript'] });
  const imports = new Map<string, 'text' | 'bytes'>();
  for (const node of ast.program.body)
    if (node.type === 'ImportDeclaration') {
      const mode = assetMode(node);
      if (mode) imports.set(node.source.value, mode);
    }
  return imports;
}

/**
 * Whether a module imports `specifier` without a type attribute (`import style from './style.md'`, or a
 * re-export): a project file's reference, or code. The same file may also be imported `with { type }` (see
 * {@link definitionAssetImports}); each import keeps its own meaning.
 */
export function definitionPlainImports(source: string): Set<string> {
  const ast = parse(source, { sourceType: 'module', plugins: ['typescript'] });
  const plain = new Set<string>();
  for (const node of ast.program.body)
    if (
      (node.type === 'ImportDeclaration' ||
        node.type === 'ExportAllDeclaration' ||
        node.type === 'ExportNamedDeclaration') &&
      node.source &&
      !(node.type === 'ImportDeclaration' && assetMode(node))
    )
      plain.add(node.source.value);
  return plain;
}

function assetMode(node: {
  attributes?:
    | { key: { type: string; name?: string; value?: string }; value: { value: string } }[]
    | null;
}): 'text' | 'bytes' | undefined {
  const mode = node.attributes?.find(
    (attribute) =>
      (attribute.key.type === 'Identifier' ? attribute.key.name : attribute.key.value) === 'type'
  )?.value.value;
  return mode === 'text' || mode === 'bytes' ? mode : undefined;
}

const ASSET_TAG = /\?eigenpal-import=(text|bytes)$/;

/**
 * The module's source with the specifier of each import `with { type: 'text' | 'bytes' }` tagged
 * (`./style.md?eigenpal-import=text`): a bundler that resolves by specifier alone then tells it apart from a
 * plain import of the same file in the same module. {@link untagDefinitionImport} reads the tag back.
 */
export function tagDefinitionAssetImports(source: string): string {
  const ast = parse(source, { sourceType: 'module', plugins: ['typescript'] });
  let out = source;
  for (const node of [...ast.program.body].reverse()) {
    if (node.type !== 'ImportDeclaration') continue;
    const mode = assetMode(node);
    if (!mode || node.source.start == null || node.source.end == null) continue;
    out =
      out.slice(0, node.source.start) +
      JSON.stringify(`${node.source.value}?eigenpal-import=${mode}`) +
      out.slice(node.source.end);
  }
  return out;
}

/** A specifier of {@link tagDefinitionAssetImports}'s output: the specifier as written, and its import type. */
export function untagDefinitionImport(specifier: string): {
  specifier: string;
  mode?: 'text' | 'bytes';
} {
  const tag = ASSET_TAG.exec(specifier);
  return tag
    ? { specifier: specifier.slice(0, tag.index), mode: tag[1] as 'text' | 'bytes' }
    : { specifier };
}

/** Source modules are UTF-8; explicit byte imports preserve arbitrary file formats. */
export type CapturedSourceFile =
  | string
  | { encoding: 'base64'; content: string; executable?: boolean };
export function sourceFileText(file: CapturedSourceFile): string {
  return typeof file === 'string'
    ? file
    : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
        Buffer.from(file.content, 'base64')
      );
}

/**
 * Whether a file of an imported skill folder is captured: caches, dependency folders, Office lock files
 * and secret-bearing files never are.
 */
export function isResourceAssetPath(path: string): boolean {
  return (
    !path.split('/').some(
      (part) =>
        part.startsWith('.') ||
        // Office lock and temporary files (`~$offer.docx`, `~WRL0001.tmp`) while a file is open.
        part.startsWith('~') ||
        ['Thumbs.db', 'desktop.ini'].includes(part) ||
        [
          'node_modules',
          'eigenpal_modules',
          'package.json',
          'bun.lock',
          'package-lock.json',
          'secrets.enc.yaml',
          'secrets.yaml',
          'secrets.yml',
          'secrets.json',
          'credentials.json',
          'id_rsa',
          'id_ed25519',
          'id_ecdsa',
        ].includes(part)
    ) && !/\.(pem|key|p12|pfx)$/i.test(path)
  );
}

const RESOURCE_TEXT = /\.(md|txt|csv|json|py|sh|js|ts|html|css|xml|yaml|yml)$/i;

/**
 * The module an agent compiler puts where an agent imports a project file (`style.md`, a skill's `SKILL.md`):
 * the file's reference, with its content registered for `compileAgent` (the SDK's `projectFile`). `files` holds
 * the captured source by project path; a skill takes every captured file of its folder.
 */
export function projectFileModule(
  path: string,
  files: Readonly<Record<string, CapturedSourceFile>>
): string {
  const reference = projectFileReferenceOf(path);
  const prefix = `${reference.path}/`;
  const content: Record<string, unknown> = {};
  for (const [name, file] of Object.entries(files)) {
    const local = reference.kind === 'skill' ? name.slice(prefix.length) : posix.basename(name);
    if (
      reference.kind === 'skill'
        ? !name.startsWith(prefix) || !isResourceAssetPath(local)
        : name !== path
    )
      continue;
    const bytes =
      typeof file === 'string' ? Buffer.from(file, 'utf8') : Buffer.from(file.content, 'base64');
    const executable = typeof file !== 'string' && file.executable ? { executable: true } : {};
    let text: string | undefined;
    if (RESOURCE_TEXT.test(local))
      try {
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      } catch {
        // Not UTF-8 whatever its name says: kept as bytes.
      }
    content[local] =
      text === undefined
        ? { encoding: 'base64', content: bytes.toString('base64'), ...executable }
        : 'executable' in executable
          ? { encoding: 'utf8', content: text, ...executable }
          : text;
  }
  return `import {projectFile} from '@eigenpal/automations/compiler';export default projectFile(${JSON.stringify(reference)}, ${JSON.stringify(content)});`;
}
