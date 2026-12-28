import { invocationCwd } from '../../../kernel/cwd';
/**
 * The input of `eigenpal run` (CLI_SPEC 2.1): `--input <name>=<value>`
 * (repeatable), `--input <json|@file|->` (the whole document), one
 * positional file, and `--example <name>` (the input.json of a local dataset
 * example). Pairs win over the document. Values are typed by the input schema when one is known.
 *
 * A file is named in JSON as `{ "$file": "<path>" }` (relative to the folder
 * the JSON came from); a file input given as a pair takes a path. A top-level
 * file input is uploaded with the start; a `$file` deeper in the input (a
 * receipt per claim line) keeps its place, with its path made absolute, and is
 * uploaded before the start (`uploadNestedFiles`).
 */
import { coerceInput, validateInput } from '@eigenpal/types';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { CliError, parseInputFlag, readValue } from '../../../kernel';
import { inputTypeLabel, type InputField } from '../../../lib/automation-inputs';

export interface RunInput {
  input: Record<string, unknown>;
  /** `field=path` for each file to upload (repeat a field for a list of files). */
  files: string[];
}

export interface InputSources {
  /** Raw `--input` values. */
  input: string[];
  /** The positional document. */
  file?: string;
  /** The document of `--example` and the folder its `$file` paths are relative to. */
  example?: { input: Record<string, unknown>; dir: string };
}

function fileRef(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const ref = (value as { $file?: unknown }).$file;
  return typeof ref === 'string' && Object.keys(value).length === 1 ? ref : null;
}

/**
 * `{ "$file": path }` values at the top of a document (or in a list) become uploads. `inside`: a dataset
 * example's files are its own, so a path that leaves the example folder is refused (an example from a
 * cloned branch must not upload `../../.ssh/id_rsa`).
 */
function splitFiles(
  doc: Record<string, unknown>,
  base: string,
  files: Map<string, string[]>,
  inside = false
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(doc)) {
    const single = fileRef(value);
    if (single) {
      files.set(name, [resolvePath(base, single, inside)]);
      continue;
    }
    if (Array.isArray(value) && value.length > 0 && value.every((v) => fileRef(v))) {
      files.set(
        name,
        value.map((v) => resolvePath(base, fileRef(v)!, inside))
      );
      continue;
    }
    out[name] = resolveNestedFiles(value, base, inside);
  }
  return out;
}

/** A copy of `value` with the path of every `{ "$file": path }` in it made absolute (and checked to exist). */
function resolveNestedFiles(value: unknown, base: string, inside = false): unknown {
  const single = fileRef(value);
  if (single) return { $file: resolvePath(base, single, inside) };
  if (Array.isArray(value)) return value.map((v) => resolveNestedFiles(v, base, inside));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, resolveNestedFiles(v, base, inside)])
    );
  return value;
}

/** The value with every `{ "$file": path }` in it replaced by `replace(path)`. */
export async function replaceNestedFiles(
  value: unknown,
  replace: (path: string) => Promise<unknown>
): Promise<unknown> {
  const single = fileRef(value);
  if (single) return replace(single);
  if (Array.isArray(value)) return Promise.all(value.map((v) => replaceNestedFiles(v, replace)));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = await replaceNestedFiles(v, replace);
    return out;
  }
  return value;
}

/** A file reference that stands for a file not uploaded yet, so the input can be checked first. */
const PENDING_FILE = { $fileId: 'file_pending' };

/**
 * Check the whole input against the automation's input schema before anything is built or uploaded, so
 * a wrong nested field (`counterparty.role`) is named at once rather than after a draft build.
 */
function checkAgainstSchema(
  automation: string,
  schema: unknown,
  fields: readonly InputField[] | undefined,
  input: Record<string, unknown>,
  files: Map<string, string[]>
): void {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return;
  const value: Record<string, unknown> = {};
  for (const [name, v] of Object.entries(input))
    value[name] = JSON.parse(JSON.stringify(v), (_k, x) => (fileRef(x) ? PENDING_FILE : x));
  const fileFields = new Map((fields ?? []).map((f) => [f.name, f.type]));
  for (const [name, paths] of files)
    value[name] =
      fileFields.get(name) === 'files' || paths.length > 1
        ? paths.map(() => PENDING_FILE)
        : PENDING_FILE;
  let result: ReturnType<typeof validateInput>;
  try {
    result = validateInput(
      coerceInput(value, schema as Record<string, unknown>),
      schema as Record<string, unknown>
    );
  } catch {
    return; // A schema this CLI cannot compile: the server checks the input.
  }
  if (result.ok) return;
  const issues = result.issues.map(
    (i) => `${i.field === '<root>' ? 'the input' : i.field}: ${i.message}`
  );
  const [first, ...rest] = issues;
  throw new CliError(
    'invalid_value',
    `The input of ${automation} does not fit its schema: ${first}${rest.length ? ` (and ${rest.length} more)` : ''}.`,
    {
      hint: `${rest.length ? `Also: ${rest.join('; ')}. ` : ''}See its inputs with \`eigenpal automations get ${automation}\`.`,
      next: [`eigenpal automations get ${automation}`],
    }
  );
}

function resolvePath(base: string, path: string, inside = false): string {
  const full = isAbsolute(path) ? path : resolve(base, path);
  const rel = relative(base, full);
  if (inside && (rel === '' || rel.startsWith('..') || isAbsolute(rel)))
    throw new CliError(
      'invalid_value',
      `The dataset example names the file ${path}, which is outside its folder ${base}. Nothing was uploaded.`,
      {
        hint: 'A dataset example uses only its own files: name them as {"$file": "input/<path>"} inside the example folder.',
      }
    );
  if (!existsSync(full) || !statSync(full).isFile())
    throw new CliError(
      'invalid_value',
      !existsSync(full)
        ? `The file ${path} does not exist.`
        : statSync(full).isDirectory()
          ? `${path} is a folder, not a file.`
          : `${path} is not a regular file (a pipe or a device). Save it as a file first.`,
      {
        hint: 'Check the path of the file input (relative to the JSON that names it, or to this folder).',
      }
    );
  return full;
}

function typed(field: InputField | undefined, raw: string, automation: string): unknown {
  const parseLoose = (): unknown => {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  };
  if (!field) return parseLoose();
  if (field.nullable && raw === 'null') return null;
  const bad = (what: string) =>
    new CliError('invalid_value', `The input ${field.name} of ${automation} must be ${what}.`, {
      hint: `See its inputs with \`eigenpal automations get ${automation}\`.`,
    });
  switch (field.type) {
    case 'number':
    case 'integer': {
      const text = readValue(raw).trim();
      const value = Number(text);
      if (
        text === '' ||
        !Number.isFinite(value) ||
        (field.type === 'integer' && !Number.isInteger(value))
      )
        throw bad(field.type === 'integer' ? 'a whole number' : 'a number');
      return value;
    }
    case 'boolean':
      if (raw === 'true') return true;
      if (raw === 'false') return false;
      throw bad('true or false');
    case 'array':
    case 'object':
      try {
        return JSON.parse(readValue(raw));
      } catch {
        throw bad(`JSON (${field.type})`);
      }
    case 'enum': {
      const value = readValue(raw);
      if (field.enumValues && !field.enumValues.includes(value))
        throw bad(`one of ${field.enumValues.join(', ')}`);
      return value;
    }
    default:
      return readValue(raw);
  }
}

/**
 * The JSON file `path` as a whole input document: a `.json` file holding an object whose keys are
 * all inputs of the automation. Anything else (a JSON document to upload as a file) is null.
 */
function inputDocument(
  path: string,
  fields: readonly InputField[]
): Record<string, unknown> | null {
  if (!path.toLowerCase().endsWith('.json')) return null;
  const full = resolve(invocationCwd(), path);
  if (!existsSync(full) || !statSync(full).isFile()) return null;
  let doc: unknown;
  try {
    doc = JSON.parse(readFileSync(full, 'utf8'));
  } catch {
    return null;
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return null;
  const keys = Object.keys(doc);
  const names = new Set(fields.map((f) => f.name));
  return keys.length > 0 && keys.every((key) => names.has(key))
    ? (doc as Record<string, unknown>)
    : null;
}

/**
 * Build the run input. `fields` is the input schema (undefined: not known,
 * values are typed loosely and no name is refused).
 */
export function buildRunInput(
  automation: string,
  fields: readonly InputField[] | undefined,
  sources: InputSources,
  /** The full input JSON Schema, when known: the input is checked against it, nested fields too. */
  schema?: unknown
): RunInput {
  const files = new Map<string, string[]>();
  let input: Record<string, unknown> = {};
  if (sources.example) input = splitFiles(sources.example.input, sources.example.dir, files, true);
  // `--input @dir/input.json`: its `$file` paths are relative to dir, like a dataset example's.
  for (const value of sources.input.filter((v) => v.startsWith('@'))) {
    const { document } = parseInputFlag([value]);
    if (document)
      Object.assign(input, splitFiles(document, dirname(resolve(value.slice(1))), files));
  }
  // A JSON file as the argument whose keys are inputs of the automation (a dataset example's
  // input.json) is the whole input, as with --input @<file>. Dogfood R6 #29: it was refused as "a JSON
  // document, and <automation> takes a list of files", pointing at --input @<file> instead.
  const positional = sources.file;
  const positionalDocument =
    positional !== undefined && fields ? inputDocument(positional, fields) : null;
  if (positionalDocument && positional)
    Object.assign(
      input,
      splitFiles(positionalDocument, dirname(resolve(invocationCwd(), positional)), files)
    );
  const { document, pairs } = parseInputFlag(sources.input.filter((v) => !v.startsWith('@')));
  if (document) Object.assign(input, splitFiles(document, invocationCwd(), files));

  const byName = new Map((fields ?? []).map((f) => [f.name, f]));
  const names = (fields ?? []).map((f) => f.name);
  /** File inputs a pair named: those replace what a document gave. */
  const given = new Set<string>();
  const isFileInput = (field: InputField | undefined) =>
    field?.type === 'file' || field?.type === 'files';
  // A file input takes a path; `@path` (the form other inputs use to read a file) means the same file.
  const filePath = (raw: string) =>
    resolvePath(
      invocationCwd(),
      raw.startsWith('@') && !existsSync(resolve(invocationCwd(), raw)) ? raw.slice(1) : raw
    );
  const set = (name: string, raw: string) => {
    const field = byName.get(name);
    if (fields && !field)
      throw new CliError('invalid_value', `${name} is not an input of ${automation}.`, {
        hint: names.length
          ? `Its inputs are: ${names.join(', ')}.`
          : `${automation} takes no inputs.`,
        next: [`eigenpal automations get ${automation}`],
      });
    if (isFileInput(field)) {
      // A pair replaces what a document named; a list of files takes the pair once per file.
      if (!given.has(name)) files.delete(name);
      given.add(name);
      files.set(name, [...(files.get(name) ?? []), filePath(raw)]);
      delete input[name];
      return;
    }
    // `name=@claim.json`: its `$file` paths are relative to that JSON, like a whole document's.
    const base = raw.startsWith('@') ? dirname(resolve(raw.slice(1))) : invocationCwd();
    input[name] = resolveNestedFiles(typed(field, raw, automation), base);
  };
  for (const [name, value] of Object.entries(pairs)) {
    // Every value of a repeated pair for a list of files (parseInputFlag keeps the last one).
    const all =
      byName.get(name)?.type === 'files'
        ? sources.input.filter((v) => v.startsWith(`${name}=`)).map((v) => v.slice(name.length + 1))
        : [value];
    for (const one of all) set(name, one);
  }

  if (sources.file !== undefined && !positionalDocument) {
    const fileFields = (fields ?? []).filter(isFileInput);
    // A JSON document as the argument is the whole input, as with --input @<file>.
    const documentHint = sources.file.endsWith('.json')
      ? ` To pass ${sources.file} as the whole input, write --input @${sources.file}.`
      : '';
    if (fields && fileFields.length !== 1)
      throw new CliError(
        'usage',
        fileFields.length === 0
          ? `${automation} has no file input, so it takes no file argument.`
          : `${automation} has several file inputs (${fileFields.map((f) => f.name).join(', ')}), so a file argument does not say which one it is.`,
        {
          hint:
            (fileFields.length === 0
              ? `Pass its inputs with --input <name>=<value> (${names.join(', ') || 'none'}).`
              : `Name each one: ${fileFields.map((f) => `--input ${f.name}=<path>`).join(' ')}.`) +
            documentHint,
          ...(documentHint
            ? { next: [`eigenpal run ${automation} --input @${sources.file}`] }
            : {}),
        }
      );
    const field = fileFields[0];
    // A list of files takes one file argument as a list of one; a JSON document there is the whole input.
    if (field?.type === 'files' && sources.file.endsWith('.json'))
      throw new CliError(
        'usage',
        `${sources.file} is a JSON document, and ${automation} takes a list of files (${field.name}).`,
        {
          hint: `Pass the whole input with --input @${sources.file} (each file in it as {"$file": "<path>"}), or each file with --input ${field.name}=<path>, repeated per file.`,
          next: [`eigenpal run ${automation} --input @${sources.file}`],
        }
      );
    files.set(field?.name ?? 'file', [filePath(sources.file)]);
  }

  if (fields) {
    const missing = fields.filter(
      (f) => f.required && input[f.name] === undefined && !files.has(f.name)
    );
    if (missing.length)
      throw new CliError(
        'missing_argument',
        `${automation} needs ${missing.map((f) => f.name).join(', ')}.`,
        {
          hint: `Pass ${missing.map((f) => `--input ${f.name}=<${inputTypeLabel(f)}>`).join(' ')}.`,
          next: [`eigenpal automations get ${automation}`],
        }
      );
  }
  checkAgainstSchema(automation, schema, fields, input, files);
  return {
    input,
    files: [...files].flatMap(([name, paths]) => paths.map((path) => `${name}=${path}`)),
  };
}

/** The input.json of `<automation dir>/dataset/<name>/`. */
export function readExampleInput(
  root: string,
  automationDir: string,
  name: string
): { input: Record<string, unknown>; dir: string } {
  const dir = join(root, automationDir, 'dataset', name);
  const file = join(dir, 'input.json');
  if (!existsSync(file)) {
    throw new CliError('not_found', `${automationDir} has no dataset example ${name}.`, {
      hint: `An example is a folder ${join(automationDir, 'dataset', '<name>')} with an input.json.`,
      next: ['eigenpal automations list'],
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new CliError('invalid_value', `${file} is not valid JSON: ${(err as Error).message}`, {
      hint: 'Fix the file, then run `eigenpal check`.',
    });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new CliError('invalid_value', `${file} must hold a JSON object.`, {
      hint: 'Fix the file, then run `eigenpal check`.',
    });
  return { input: parsed as Record<string, unknown>, dir: dirname(file) };
}
