/**
 * A dataset folder on disk (CLI_SPEC 11.1): `<automation>/dataset/<example>/` with `input.json`,
 * `expected.json`, `meta.json`, and files under `input/` and `expected/` (Git LFS).
 *
 * Read with the server's own codec (`readDatasetTree` in `@eigenpal/types`, PR 2042), so names,
 * JSON, meta.json, `$file` references, the example hash and the dataset digest are exactly what
 * the server build computes at the commit that holds this folder.
 *
 * The one local twist: on disk a file under `input/` or `expected/` may hold the real bytes
 * (git-lfs smudged it, or it was just copied in). The codec is handed what `git add` will store
 * for it, the LFS pointer of those bytes, and the file is marked `local` (bytes available to
 * upload). Whether Git really stores it as a pointer is the check's business (`check-dataset.ts`).
 */
import { lfsPointer, parseLfsPointer } from '@eigenpal/lfs/pointer';
import {
  DATASET_DIR,
  DATASET_INPUT_JSON,
  readDatasetTree,
  type DatasetFileRole,
  type DatasetProblem,
} from '@eigenpal/types';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export {
  DATASET_DIR,
  DATASET_EXPECTED_JSON,
  DATASET_GITATTRIBUTES,
  DATASET_INPUT_JSON,
  DATASET_META_JSON,
} from '@eigenpal/types';
export { parseLfsPointer };

/** The Git blob id (SHA-1 object format) of these bytes, as `git hash-object` prints it. */
export function gitBlobId(bytes: Uint8Array): string {
  return createHash('sha1').update(`blob ${bytes.byteLength}\0`).update(bytes).digest('hex');
}

const sha256Hex = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export interface LocalDatasetFile {
  role: DatasetFileRole;
  /** The path under `input/` or `expected/`. */
  path: string;
  /** Repository-relative path of the file on disk. */
  file: string;
  /** Absolute path on disk. */
  abs: string;
  oid: string;
  size: number;
  /** True when the file on disk holds the bytes; false when it is a pointer. */
  local: boolean;
}

export interface LocalExample {
  name: string;
  /** Repository-relative example folder. */
  dir: string;
  input: unknown;
  expected: unknown;
  meta: Record<string, unknown> | undefined;
  files: LocalDatasetFile[];
  hash: string;
}

export interface FolderProblem {
  code: string;
  severity: 'error' | 'warning';
  /** Repository-relative. */
  file: string | null;
  message: string;
}

/** Every file below `dir`, as paths relative to it with `/`. */
function walkFiles(dir: string): string[] {
  const out: string[] = [];
  const visit = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const abs = join(current, entry.name);
      if (entry.isDirectory()) visit(abs);
      else if (entry.isFile()) out.push(relative(dir, abs).split(sep).join('/'));
    }
  };
  visit(dir);
  return out.sort();
}

/** Example folders: the subfolders of the dataset folder that hold an `input.json`. */
export function exampleNames(datasetAbs: string): string[] {
  if (!existsSync(datasetAbs)) return [];
  return readdirSync(datasetAbs, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(datasetAbs, e.name, DATASET_INPUT_JSON)))
    .map((e) => e.name)
    .sort();
}

const isFilePath = (path: string) => path.startsWith('input/') || path.startsWith('expected/');

/**
 * Read the examples of one automation's dataset folder the way the server reads them at a commit,
 * and report the same problems. `names` limits which examples are read (default: all). An example
 * with an error is left out of `examples`; `files` lists the files of every example read.
 */
export async function readLocalDataset(
  root: string,
  automationDir: string,
  names?: readonly string[]
): Promise<{
  examples: LocalExample[];
  problems: FolderProblem[];
  digest: string;
  files: LocalDatasetFile[];
}> {
  const datasetRel = [automationDir, DATASET_DIR].filter(Boolean).join('/');
  const datasetAbs = join(root, automationDir, DATASET_DIR);
  const wanted = exampleNames(datasetAbs).filter((n) => !names || names.includes(n));
  const entries: Array<{ path: string; blob: string; size: number }> = [];
  const stored = new Map<string, Uint8Array>();
  const files: LocalDatasetFile[] = [];
  for (const name of wanted) {
    for (const path of walkFiles(join(datasetAbs, name))) {
      const abs = join(datasetAbs, name, path);
      const bytes = new Uint8Array(readFileSync(abs));
      let blobBytes = bytes;
      if (isFilePath(path)) {
        const pointer = bytes.byteLength === 0 ? null : parseLfsPointer(bytes);
        const role: DatasetFileRole = path.startsWith('input/') ? 'input' : 'expected';
        const local = !pointer && bytes.byteLength > 0;
        const oid = pointer?.oid ?? sha256Hex(bytes);
        const size = pointer?.size ?? bytes.byteLength;
        // What Git will store for a file with its bytes on disk: the pointer of those bytes.
        if (local) blobBytes = new TextEncoder().encode(lfsPointer(oid, size));
        files.push({
          role,
          path: path.slice(role.length + 1),
          file: `${datasetRel}/${name}/${path}`,
          abs,
          oid,
          size,
          local,
        });
      }
      const blob = gitBlobId(blobBytes);
      stored.set(blob, blobBytes);
      entries.push({ path: `${name}/${path}`, blob, size: blobBytes.byteLength });
    }
  }
  const tree = await readDatasetTree(entries, async (blob) => stored.get(blob)!);
  const problems = tree.problems.map((p) => ({
    code: p.code,
    severity: p.severity,
    file: problemFile(datasetRel, p),
    message: p.message,
  }));
  const examples = tree.examples.map((e) => ({
    name: e.name,
    dir: `${datasetRel}/${e.name}`,
    input: e.input,
    expected: e.expected,
    meta: e.meta,
    files: files.filter((f) => f.file.startsWith(`${datasetRel}/${e.name}/`)),
    hash: e.hash,
  }));
  return { examples, problems, digest: tree.digest, files };
}

function problemFile(datasetRel: string, p: DatasetProblem): string {
  if (p.path) return `${datasetRel}/${p.path}`;
  if (p.example) return `${datasetRel}/${p.example}`;
  return datasetRel;
}
