/**
 * A dataset as a folder in Git (DATASETS_LFS_SPEC 3): `<automation folder>/dataset/<example>/` in the
 * dataset archive format that export and import use (`input.json`, `expected.json`, `meta.json`,
 * `input/<field>/<filename>`, `expected/<path>`). JSON is ordinary Git content; a file under `input/`
 * or `expected/` is a Git LFS pointer where the repository's `.gitattributes` tracks it, else a plain
 * Git file.
 *
 * Object storage keeps a working copy of each automation's dataset, derived from Git
 * (`automations/<id>/dataset/examples/<name>/`), with the same paths. This module is the one mapping
 * between the two, and the one validator of a folder at a commit. It is pure: no storage, no Git, no
 * network.
 */
import { lfsPointer, parseLfsPointer } from '@eigenpal/lfs/pointer';
import { sha256 as sha256Bytes } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { DATASET_EXAMPLE_FOLDER_PATTERN, DatasetMetaSchema } from '../eval/dataset-archive';
import { datasetExampleFilePath } from '../storage/s3-paths';
import { DATASET_CONCURRENCY, mapInOrder } from './pool';

/** The folder under an automation's folder that holds its dataset. */
export const DATASET_DIR = 'dataset';
export const DATASET_INPUT_JSON = 'input.json';
export const DATASET_EXPECTED_JSON = 'expected.json';
export const DATASET_META_JSON = 'meta.json';
/** Most examples one dataset folder may hold. */
export const DATASET_MAX_EXAMPLES = 10_000;
/** Largest JSON file of an example (git-server's read limit for one blob). */
export const DATASET_JSON_MAX_BYTES = 8 * 1024 * 1024;
/** Largest dataset file that goes into Git LFS (the migration and Studio edits); larger ones stay in storage. */
export const DATASET_MAX_FILE_BYTES = 100 * 1024 * 1024;

/**
 * `.gitattributes` inside each dataset folder: example files are LFS, the JSON is not. It travels with
 * the folder, so a project's root `.gitattributes` is never touched. The platform trusts the content of
 * a file, not this file: it only serves people who use git-lfs locally.
 */
export const DATASET_GITATTRIBUTES =
  '*/input/** filter=lfs diff=lfs merge=lfs -text\n*/expected/** filter=lfs diff=lfs merge=lfs -text\n';

export type DatasetFileRole = 'input' | 'expected';

/** One file of an example, by its path inside the example folder and its LFS object. */
export interface DatasetExampleFile {
  role: DatasetFileRole;
  /** The path under `input/` or `expected/`. */
  path: string;
  oid: string;
  size: number;
  /** The bytes of a plain Git file (not an LFS pointer), as read from the commit. */
  bytes?: Uint8Array;
}

/** An example as the working copy in object storage holds it (system fields already removed). */
export interface StoredDatasetExample {
  name: string;
  input: unknown;
  expected?: unknown;
  meta?: Record<string, unknown> | null;
  /** Paths under `input/` and `expected/`, the same in storage and in the folder. */
  files: DatasetExampleFile[];
}

/** An example as its folder in Git holds it. */
export interface DatasetExampleTree {
  name: string;
  input: unknown;
  expected?: unknown;
  meta?: Record<string, unknown>;
  /** Paths under `input/` and `expected/`. */
  files: DatasetExampleFile[];
  /** Hash of the example folder (its sorted paths and blob ids): a changed example has another hash. */
  hash: string;
}

export type DatasetProblemCode =
  | 'dataset_file_missing'
  | 'dataset_json_invalid'
  | 'dataset_meta_invalid'
  | 'dataset_example_name_invalid'
  | 'dataset_file_ref_missing'
  | 'dataset_file_ref_invalid'
  | 'dataset_file_unreferenced'
  | 'dataset_too_large'
  | 'lfs_unavailable';

export interface DatasetProblem {
  code: DatasetProblemCode;
  example?: string;
  path?: string;
  message: string;
  severity: 'error' | 'warning';
}

/**
 * Whether an example with this problem is still an example: a file nobody names, or a file that only
 * `expected.json` names and that is gone. An example without a file of its input cannot run.
 */
export function problemKeepsExample(
  problem: Pick<DatasetProblem, 'example' | 'path'> & { code: string }
): boolean {
  return (
    problem.code === 'dataset_file_unreferenced' ||
    (problem.code === 'dataset_file_ref_missing' &&
      !!problem.path?.startsWith(`${problem.example}/expected/`))
  );
}

/** One entry of a Git tree under the dataset folder, path relative to it. */
export interface DatasetTreeEntry {
  path: string;
  /** The blob id (40 or 64 hex). */
  blob: string;
  size?: number;
}

const sha256 = (text: string) => bytesToHex(sha256Bytes(new TextEncoder().encode(text)));

/** The JSON text as Git keeps it: two spaces, keys in stored order, a final newline. */
export function canonicalDatasetJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

// ------------------------------------------------------------------------------------------------
// `$file` references

const FILE_REF_KEY = '$file';

/** A copy of `value` with every `{ "$file": "<role>/<path>" }` mapped through `map` (null: unchanged). */
export function mapDatasetFileRefs(
  value: unknown,
  role: DatasetFileRole,
  map: (path: string) => string | null
): unknown {
  if (Array.isArray(value)) return value.map((v) => mapDatasetFileRefs(v, role, map));
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const ref = obj[FILE_REF_KEY];
    if (typeof ref === 'string' && ref.startsWith(`${role}/`)) {
      const next = map(ref.slice(role.length + 1));
      return next === null ? obj : { ...obj, [FILE_REF_KEY]: `${role}/${next}` };
    }
    return Object.fromEntries(
      Object.entries(obj).map(([k, v]) => [k, mapDatasetFileRefs(v, role, map)])
    );
  }
  return value;
}

/** A `$file` value that names a location by scheme (`https://`, `eigenpal://`, `s3://`). */
const URI_LIKE = /^[a-z][a-z0-9+.-]*:/i;

/**
 * The file references of `role`.json that the dataset does not take: a `$file` outside `role/` (a URL
 * or another scheme), and a `$fileId` in `expected.json`. A file of an example is in its folder (LFS
 * or plain); an input may also name a file by the run API's references, `{ "$fileId": "file_..." }`
 * for a file stored in EigenPal or the plain reference string of an input with a file source, which
 * the run resolves like any other run's.
 */
export function invalidDatasetFileRefs(value: unknown, role: DatasetFileRole): string[] {
  const out: string[] = [];
  const walk = (item: unknown) => {
    if (Array.isArray(item)) return item.forEach(walk);
    if (!item || typeof item !== 'object') return;
    const obj = item as Record<string, unknown>;
    if ('$file' in obj) {
      const ref = obj.$file;
      const valid =
        typeof ref === 'string' &&
        (ref.startsWith(`${role}/`) || (role === 'expected' && !URI_LIKE.test(ref)));
      if (!valid) out.push(JSON.stringify(ref));
      return;
    }
    if ('$fileId' in obj) {
      if (role === 'expected' || typeof obj.$fileId !== 'string' || !obj.$fileId)
        out.push(JSON.stringify(obj.$fileId));
      return;
    }
    Object.values(obj).forEach(walk);
  };
  walk(value);
  return out;
}

/** Every `$file` path under `role/` that `value` names. */
export function datasetFileRefs(value: unknown, role: DatasetFileRole): string[] {
  const out: string[] = [];
  mapDatasetFileRefs(value, role, (path) => {
    out.push(path);
    return null;
  });
  return out;
}

// ------------------------------------------------------------------------------------------------
// Storage to Git (the migration, Studio and API writes) and back (the sync)
//
// A file keeps its path: `input/<path>` in the working copy is `input/<path>` in the folder, so `$file`
// references never change between the two. Storage paths are not uniform (a ZIP import keeps the
// author's paths, a run's file carries its file id), and rewriting them would be one more mapping to
// get wrong for no reader's benefit.

/**
 * The files of one example folder (paths relative to the dataset folder), JSON in canonical form and a
 * pointer for each file. `objects` lists the LFS objects the pointers name, which must be stored before
 * a commit holding these files is pushed.
 */
export function storedExampleToFolder(example: StoredDatasetExample): {
  files: Record<string, string>;
  objects: Array<DatasetExampleFile & { storedPath: string }>;
} {
  const files: Record<string, string> = {};
  const objects: Array<DatasetExampleFile & { storedPath: string }> = [];
  const dir = example.name;
  files[`${dir}/${DATASET_INPUT_JSON}`] = canonicalDatasetJson(example.input ?? {});
  if (example.expected !== undefined && example.expected !== null)
    files[`${dir}/${DATASET_EXPECTED_JSON}`] = canonicalDatasetJson(example.expected);
  if (example.meta && Object.keys(example.meta).length)
    files[`${dir}/${DATASET_META_JSON}`] = canonicalDatasetJson(example.meta);
  for (const file of example.files) {
    files[`${dir}/${file.role}/${file.path}`] = lfsPointer(file.oid, file.size);
    objects.push({ ...file, storedPath: file.path });
  }
  return { files, objects };
}

/** The whole dataset folder of these examples, `.gitattributes` included. */
export function storedDatasetToFolder(examples: readonly StoredDatasetExample[]): {
  files: Record<string, string>;
  objects: Array<DatasetExampleFile & { example: string; storedPath: string }>;
} {
  const files: Record<string, string> = {};
  const objects: Array<DatasetExampleFile & { example: string; storedPath: string }> = [];
  if (!examples.length) return { files, objects };
  files['.gitattributes'] = DATASET_GITATTRIBUTES;
  for (const example of examples) {
    const one = storedExampleToFolder(example);
    Object.assign(files, one.files);
    objects.push(...one.objects.map((o) => ({ ...o, example: example.name })));
  }
  return { files, objects };
}

/** The example as the working copy keeps it. */
export function folderExampleToStored(example: DatasetExampleTree): StoredDatasetExample {
  return {
    name: example.name,
    input: example.input,
    ...(example.expected !== undefined ? { expected: example.expected } : {}),
    meta: example.meta ?? null,
    files: example.files.map((f) => ({ ...f })),
  };
}

// ------------------------------------------------------------------------------------------------
// Reading and checking a folder at a commit (3.1)

/** Hash of one example folder from its sorted paths and blob ids: no blob is read. */
function exampleHash(list: readonly DatasetTreeEntry[]): string {
  return sha256(
    [...list]
      .sort((a, b) => (a.path < b.path ? -1 : 1))
      .map((e) => `${e.path}\0${e.blob}\n`)
      .join('')
  );
}

/** The entries of each top-level folder; `.gitattributes` or `README.md` at the top are in none. */
function entriesByExample(entries: readonly DatasetTreeEntry[]): Map<string, DatasetTreeEntry[]> {
  const byExample = new Map<string, DatasetTreeEntry[]>();
  for (const entry of entries) {
    const slash = entry.path.indexOf('/');
    if (slash <= 0) continue;
    const name = entry.path.slice(0, slash);
    const list = byExample.get(name);
    if (list) list.push(entry);
    else byExample.set(name, [entry]);
  }
  return byExample;
}

/** Each example folder (a top-level folder with `input.json`) with its hash, without reading blobs. */
export function datasetExampleHashes(entries: readonly DatasetTreeEntry[]): Map<string, string> {
  const byExample = entriesByExample(entries);
  const out = new Map<string, string>();
  for (const name of [...byExample.keys()].sort()) {
    const list = byExample.get(name)!;
    if (list.some((e) => e.path === `${name}/${DATASET_INPUT_JSON}`))
      out.set(name, exampleHash(list));
  }
  return out;
}

/** The hash of the whole dataset folder: equal folders, equal digests. */
export function datasetTreeDigest(entries: readonly DatasetTreeEntry[]): string {
  return sha256(
    [...datasetExampleHashes(entries)].map(([name, hash]) => `${name}\0${hash}\n`).join('')
  );
}

/**
 * The examples of a dataset folder and what is wrong with it. `entries` are the blobs under the folder
 * (paths relative to it); `read` returns a blob's bytes, and a failure of it is thrown (one with status
 * 413, a file too large for the host to serve, is a problem of that example). A problem never
 * throws: it is reported, and an example with an error is left out of `examples`. A few examples are
 * read at once (each blob can be a request to the Git host).
 */
export async function readDatasetTree(
  entries: readonly DatasetTreeEntry[],
  read: (blob: string) => Promise<Uint8Array>
): Promise<{ examples: DatasetExampleTree[]; problems: DatasetProblem[]; digest: string }> {
  const problems: DatasetProblem[] = [];
  const byExample = entriesByExample(entries);
  // A folder without `input.json` is not an example (people keep fixtures there).
  const names = [...byExample.keys()]
    .sort()
    .filter((name) => byExample.get(name)!.some((e) => e.path === `${name}/${DATASET_INPUT_JSON}`));
  const examples: DatasetExampleTree[] = [];
  for (let at = 0; at < names.length;) {
    if (examples.length >= DATASET_MAX_EXAMPLES) {
      problems.push({
        code: 'dataset_too_large',
        message: `A dataset holds at most ${DATASET_MAX_EXAMPLES} examples; the rest are not used.`,
        severity: 'error',
      });
      break;
    }
    // No more than still fit; one that cannot be used leaves its place to a later one.
    const some = names.slice(at, at + DATASET_MAX_EXAMPLES - examples.length);
    at += some.length;
    const done = await mapInOrder(some, DATASET_CONCURRENCY, async (name) => {
      const found: DatasetProblem[] = [];
      return { example: await readExample(name, byExample.get(name)!, read, found), found };
    });
    for (const { example, found } of done) {
      problems.push(...found);
      if (example) examples.push(example);
    }
  }
  const digest = datasetTreeDigest(entries);
  return { examples, problems, digest };
}

async function readExample(
  name: string,
  list: DatasetTreeEntry[],
  read: (blob: string) => Promise<Uint8Array>,
  problems: DatasetProblem[]
): Promise<DatasetExampleTree | null> {
  const fail = (code: DatasetProblemCode, message: string, path?: string) =>
    problems.push({ code, example: name, ...(path ? { path } : {}), message, severity: 'error' });
  if (!DATASET_EXAMPLE_FOLDER_PATTERN.test(name) || name.length > 128) {
    fail(
      'dataset_example_name_invalid',
      `The example folder "${name}" has an invalid name: use 1 to 128 lowercase letters, digits, hyphens or underscores.`,
      name
    );
    return null;
  }
  /** Null: the Git host does not serve a file of this size (413), now or later. Any other failure throws. */
  const readBlob = async (blob: string): Promise<Uint8Array | null> => {
    try {
      return await read(blob);
    } catch (error) {
      if ((error as { status?: unknown } | null)?.status === 413) return null;
      throw error;
    }
  };
  const json = async (rel: string): Promise<unknown> => {
    const entry = list.find((e) => e.path === `${name}/${rel}`);
    if (!entry) return undefined;
    // A read that fails throws: it says nothing about the file.
    const bytes = (entry.size ?? 0) > DATASET_JSON_MAX_BYTES ? null : await readBlob(entry.blob);
    if (!bytes) {
      fail('dataset_json_invalid', `${rel} is larger than 8 MB.`, `${name}/${rel}`);
      return undefined;
    }
    try {
      return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    } catch {
      fail('dataset_json_invalid', `${rel} is not valid JSON.`, `${name}/${rel}`);
      return undefined;
    }
  };
  const input = await json(DATASET_INPUT_JSON);
  const expected = await json(DATASET_EXPECTED_JSON);
  const rawMeta = await json(DATASET_META_JSON);
  let meta: Record<string, unknown> | undefined;
  if (rawMeta !== undefined) {
    const parsed = DatasetMetaSchema.safeParse(rawMeta);
    if (parsed.success) meta = rawMeta as Record<string, unknown>;
    else
      fail(
        'dataset_meta_invalid',
        'meta.json does not fit the dataset meta format.',
        `${name}/${DATASET_META_JSON}`
      );
  }
  const files: DatasetExampleFile[] = [];
  /** In the folder, but with a name storage cannot keep: `input/<path>`. */
  const unstorable = new Set<string>();
  for (const entry of list) {
    const rel = entry.path.slice(name.length + 1);
    const role: DatasetFileRole | null = rel.startsWith('input/')
      ? 'input'
      : rel.startsWith('expected/')
        ? 'expected'
        : null;
    if (!role) continue;
    const path = rel.slice(role.length + 1);
    try {
      datasetExampleFilePath(path);
    } catch {
      unstorable.add(rel);
      fail(
        'dataset_file_ref_invalid',
        `${rel} has a name the dataset cannot store: use at most 255 characters, without backslashes or control characters.`,
        entry.path
      );
      continue;
    }
    const bytes = await readBlob(entry.blob);
    if (!bytes) {
      fail(
        'dataset_file_missing',
        `${rel} is too large to read from Git: track it with Git LFS.`,
        entry.path
      );
      continue;
    }
    const pointer = bytes.byteLength === 0 ? { oid: sha256(''), size: 0 } : parseLfsPointer(bytes);
    // Not a pointer: a plain Git file (the repository does not track it with LFS).
    files.push({
      role,
      path,
      ...(pointer ?? { oid: bytesToHex(sha256Bytes(bytes)), size: bytes.byteLength, bytes }),
    });
  }
  for (const role of ['input', 'expected'] as const) {
    const value = role === 'input' ? input : expected;
    for (const ref of invalidDatasetFileRefs(value, role))
      fail(
        'dataset_file_ref_invalid',
        role === 'input'
          ? `input.json names the file ${ref}, which the dataset cannot read. Put the file in the folder and name it with {"$file": "input/<path>"}, name a file stored in EigenPal with {"$fileId": "file_..."}, or give the reference string of an input that declares a file source.`
          : `expected.json names the file ${ref}, which the dataset cannot read. Expected files are kept in the folder: name them with {"$file": "expected/<path>"}.`,
        `${name}/${role}.json`
      );
    const have = new Set(files.filter((f) => f.role === role).map((f) => f.path));
    const named = new Set(datasetFileRefs(value, role));
    for (const path of named)
      if (!have.has(path) && !unstorable.has(`${role}/${path}`))
        fail(
          'dataset_file_ref_missing',
          `${role}/${path} is named but not in the folder.`,
          `${name}/${role}/${path}`
        );
    for (const path of have)
      if (!named.has(path))
        problems.push({
          code: 'dataset_file_unreferenced',
          example: name,
          path: `${name}/${role}/${path}`,
          message: `${role}/${path} is not named from ${role}.json, so the example does not use it: name it there with {"$file": "${role}/${path}"}, or move it out of the example folder (a source document kept for reference belongs elsewhere in the repository).`,
          severity: 'warning',
        });
  }
  if (problems.some((p) => p.severity === 'error' && !problemKeepsExample(p))) return null;
  const hash = exampleHash(list);
  return {
    name,
    input: input ?? {},
    ...(expected !== undefined ? { expected } : {}),
    ...(meta ? { meta } : {}),
    files: files.sort((a, b) => `${a.role}/${a.path}`.localeCompare(`${b.role}/${b.path}`)),
    hash,
  };
}
