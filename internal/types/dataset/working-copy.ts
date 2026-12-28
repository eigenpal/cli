/**
 * The dataset working copy (DATASETS_LFS_SPEC 8.1): object storage keeps each automation's dataset at
 * `automations/<id>/dataset/examples/<name>/`, derived from its folder in Git, so every reader (run
 * start, preflight, export, expected files, reviews, the Studio list) stays as it is.
 *
 * The sync owns only what it wrote: each example it writes carries `origin: { source: 'git', commit,
 * hash }` in its `metadata.json`. Examples imported by the CLI eval suite (`eigenpalSuite`) or applied from a
 * pin-mode release are left alone, and `latestRunId` survives a sync. An example whose hash is the one
 * recorded is not touched, so a sync after an unchanged commit copies nothing.
 *
 * Files are server-side copies from the organization's LFS store (`lfs-objects/<oid>`), never
 * downloaded. Keys come only from the storage grammar.
 */
import { datasetExampleFileS3Path, lfsObjectS3Path, rootS3Path } from '../storage/s3-paths';
import { folderExampleToStored, type DatasetExampleTree, type DatasetProblem } from './folder';
import { mapInOrder } from './pool';

/**
 * Examples of a working copy written or removed at once. More than `DATASET_CONCURRENCY`, because most files are
 * copied inside the object storage and the rest is already in memory. The caller's store keeps large files apart.
 */
const WRITE_CONCURRENCY = 16;

/** The part of `@eigenpal/blob-adapter`'s `Storage` the sync uses. */
export interface WorkingCopyStorage {
  list?(prefix: string): Promise<string[]>;
  download(key: string): Promise<Buffer>;
  upload(key: string, data: Buffer | Uint8Array, contentType?: string): Promise<string>;
  copy(fromKey: string, toKey: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export const WORKING_COPY_METADATA = 'metadata.json';

const isMissingObject = (error: unknown) => {
  const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown };
  return name === 'NoSuchKey' || name === 'NotFound' || code === 'ENOENT';
};

/** One file of the dataset folder could not be loaded. `path` is inside the folder. `status` is 404 when storage lost it. */
export class DatasetFileError extends Error {
  readonly status?: number;
  constructor(
    readonly path: string,
    cause: unknown
  ) {
    super(`${path}: ${(cause as Error)?.message ?? String(cause)}`, { cause });
    this.name = 'DatasetFileError';
    const status = (cause as { status?: unknown } | null)?.status;
    if (typeof status === 'number') this.status = status;
    else if (isMissingObject(cause)) this.status = 404;
  }
}

export interface WorkingCopyOrigin {
  source: 'git';
  commit: string;
  hash: string;
  /** The LFS object behind each file (`<role>/<path>` to oid), so a file replaced under the same
   * path is copied again. Absent on examples written before it existed: those are copied in full. */
  files?: Record<string, string>;
}

/**
 * What an example records while its files are being replaced: from Git, at no hash. If the process is stopped on the
 * way, the next sync writes it in full, or removes it when Git no longer has it. Without `files`: which ones are
 * there is not known.
 */
export const unfinishedOrigin = (commit: string): WorkingCopyOrigin => ({
  source: 'git',
  commit,
  hash: '',
});

export interface WorkingCopyResult {
  written: string[];
  removed: string[];
  unchanged: number;
  /** Examples left out because an object they need is not in the organization's LFS store. */
  problems: DatasetProblem[];
  files: number;
  bytes: number;
}

const json = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2));

function datasetPrefix(tenantId: string, automationId: string): string {
  return rootS3Path('automations/:automationId/dataset/examples/', { tenantId, automationId });
}

function examplePrefix(tenantId: string, automationId: string, exampleName: string): string {
  return `${rootS3Path('automations/:automationId/dataset/examples/:exampleName', {
    tenantId,
    automationId,
    exampleName,
  })}/`;
}

/** The origin a working copy example records, or null (not written by the sync). */
export function workingCopyOrigin(metadata: unknown): WorkingCopyOrigin | null {
  const origin = (metadata as { origin?: Partial<WorkingCopyOrigin> } | null)?.origin;
  return origin?.source === 'git' && typeof origin.hash === 'string'
    ? (origin as WorkingCopyOrigin)
    : null;
}

/**
 * Make the working copy hold `examples` (the folder at `commit`). `hasObject` says whether the
 * repository may read an object (its `lfs_objects` row); an example with a missing object is reported
 * and keeps whatever the working copy had.
 */
export async function writeWorkingCopy(input: {
  storage: WorkingCopyStorage;
  tenantId: string;
  automationId: string;
  commit: string;
  examples: readonly DatasetExampleTree[];
  hasObject(oid: string, size: number): Promise<boolean>;
  /**
   * Repair after a failed edit: only these examples are touched, each is rewritten in full even when
   * its recorded hash matches, and one of them that is not in Git (created by the failed edit) is
   * removed. One whose files Git does not have goes too: what is there now may be the failed edit's. A read or
   * delete that fails throws, so that the caller tries again. Examples the CLI imported (`eigenpalSuite`), from a
   * release or set aside are still left alone.
   */
  restore?: ReadonlySet<string>;
  /**
   * Examples the caller found to be there at their hash already, so it did not read them: they have no
   * content in `examples`. They are not read again: a caller whose sync can overlap with another one compares
   * the hashes at the end. When one is not there any more, this throws.
   */
  kept?: ReadonlySet<string>;
  /** Asked right before each example is written or removed. Throws when this sync must not write any more. */
  beforeWrite?(): Promise<void>;
}): Promise<WorkingCopyResult> {
  const { storage, tenantId, automationId, commit } = input;
  const prefix = datasetPrefix(tenantId, automationId);
  const keys = storage.list ? await storage.list(prefix) : [];
  const keysOf = new Map<string, string[]>();
  for (const key of keys) {
    const rest = key.slice(key.indexOf(prefix) + prefix.length);
    const name = rest.split('/')[0];
    if (!name) continue;
    const list = keysOf.get(name);
    if (list) list.push(key);
    else keysOf.set(name, [key]);
  }
  const remove = (key: string) =>
    input.restore ? storage.delete(key) : storage.delete(key).catch(() => undefined);
  const metadataKey = (name: string) =>
    `${examplePrefix(tenantId, automationId, name)}${WORKING_COPY_METADATA}`;
  const metadataOf = async (name: string): Promise<Record<string, unknown> | null> => {
    const key = metadataKey(name);
    if (!keysOf.get(name)?.includes(key)) return null;
    try {
      const text = (await storage.download(key)).toString('utf8');
      return JSON.parse(text) as Record<string, unknown>;
    } catch (error) {
      // Not known is not "from Git": a repair would delete an example that is only here.
      if (input.restore && !(error instanceof SyntaxError)) throw error;
      return null;
    }
  };

  const result: WorkingCopyResult = {
    written: [],
    removed: [],
    unchanged: 0,
    problems: [],
    files: 0,
    bytes: 0,
  };
  const inGit = new Set(input.examples.map((e) => e.name));
  /** Whether the example was written, kept as it is, or left out with these problems. */
  const writeOne = async (
    example: DatasetExampleTree
  ): Promise<'written' | 'unchanged' | DatasetProblem[]> => {
    if (input.kept?.has(example.name)) {
      if (!keysOf.get(example.name)?.includes(metadataKey(example.name)))
        throw new Error(`The example ${example.name} was changed by another sync.`);
      return 'unchanged';
    }
    const before = await metadataOf(example.name);
    // An example the sync does not own (imported by the CLI, from a release) is never overwritten by Git.
    if (before && !workingCopyOrigin(before) && (before.eigenpalSuite || before.release))
      return [
        {
          code: 'dataset_example_name_invalid',
          example: example.name,
          message: `The name ${example.name} is taken by an example that does not come from Git.`,
          severity: 'warning',
        },
      ];
    if (!input.restore && workingCopyOrigin(before)?.hash === example.hash) return 'unchanged';
    const missing = [];
    for (const f of example.files) if (!(await input.hasObject(f.oid, f.size))) missing.push(f);
    if (missing.length) {
      // Also when an earlier sync stopped half way: what is there is a mix of two versions.
      if (input.restore || workingCopyOrigin(before)?.hash === '') {
        // Or a newer sync is writing it right now.
        await input.beforeWrite?.();
        for (const key of keysOf.get(example.name) ?? []) await remove(key);
      }
      return missing.map((f) => ({
        code: 'dataset_file_missing',
        example: example.name,
        path: `${example.name}/${f.role}/${f.path}`,
        message: `${f.role}/${f.path} is an LFS pointer whose object is not in the repository's LFS storage.`,
        severity: 'error',
      }));
    }
    const stored = folderExampleToStored(example);
    const base = examplePrefix(tenantId, automationId, example.name);
    await input.beforeWrite?.();
    // Before its first file changes: a hash is recorded only while the files are the ones it stands for.
    await storage.upload(
      metadataKey(example.name),
      json({ ...before, origin: unfinishedOrigin(commit) }),
      'application/json'
    );
    // Listed again: another sync may have written files of it since the first listing.
    const present = storage.list ? await storage.list(base) : [];
    const keep = new Set([metadataKey(example.name)]);
    // A repair copies every file again: the failed edit may have replaced any of them.
    const recordedOids = input.restore ? {} : (workingCopyOrigin(before)?.files ?? {});
    const fileOids: Record<string, string> = {};
    for (const f of stored.files) {
      fileOids[`${f.role}/${f.path}`] = f.oid;
      const key = datasetExampleFileS3Path({
        tenantId,
        automationId,
        exampleName: example.name,
        role: f.role,
        path: f.path,
      });
      keep.add(key);
      if (!present.includes(key) || recordedOids[`${f.role}/${f.path}`] !== f.oid)
        await storage.copy(lfsObjectS3Path(tenantId, f.oid), key).catch((error: unknown) => {
          throw new DatasetFileError(`${example.name}/${f.role}/${f.path}`, error);
        });
    }
    const write = async (name: string, value: unknown) => {
      keep.add(`${base}${name}`);
      await storage.upload(`${base}${name}`, json(value), 'application/json');
    };
    await write('input.json', stored.input ?? {});
    if (stored.expected !== undefined && stored.expected !== null)
      await write('expected.json', stored.expected);
    // The rest of an older version goes before the hash is recorded.
    for (const key of present) if (!keep.has(key)) await remove(key);
    const latestRunId = before?.latestRunId;
    await write(WORKING_COPY_METADATA, {
      ...(stored.meta ?? {}),
      ...(typeof latestRunId === 'string' ? { latestRunId } : {}),
      origin: {
        source: 'git',
        commit,
        hash: example.hash,
        files: fileOids,
      } satisfies WorkingCopyOrigin,
    });
    return 'written';
  };
  const outcomes = await mapInOrder(input.examples, WRITE_CONCURRENCY, writeOne);
  input.examples.forEach((example, i) => {
    for (const f of example.files) {
      result.files++;
      result.bytes += f.size;
    }
    const outcome = outcomes[i]!;
    if (outcome === 'written') result.written.push(example.name);
    else if (outcome === 'unchanged') result.unchanged++;
    else result.problems.push(...outcome);
  });
  // Examples that came from Git and are gone from it.
  const gone = [...keysOf].filter(
    ([name]) => !inGit.has(name) && (!input.restore || input.restore.has(name))
  );
  await mapInOrder(gone, WRITE_CONCURRENCY, async ([name, list]) => {
    const metadata = await metadataOf(name);
    if (
      input.restore
        ? metadata?.eigenpalSuite || metadata?.release || metadata?.setAside
        : !workingCopyOrigin(metadata)
    )
      return;
    await input.beforeWrite?.();
    for (const key of list) await remove(key);
    result.removed.push(name);
  });
  return result;
}
