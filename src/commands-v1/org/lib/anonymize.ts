/**
 * `eigenpal anonymize` and `eigenpal anonymize-batches`: the batch document
 * anonymizer (the `tools.anonymize` routes). A batch is private to the person (or
 * service account) whose key created it; a person reviews it in Studio at
 * `/tools/anonymize?batch=<id>`.
 *
 * Privacy: file names and batch names may hold personal data. They are shown
 * to the caller (it is their batch) but never sent anywhere else.
 */
import {
  anonymizedDownloadName,
  ANONYMIZER_DISABLED_CODE,
  ANONYMIZER_LIMITS,
  ANONYMIZER_PENDING_STATUSES,
  AnonymizerBatchIdSchema,
  AnonymizerDocumentIdSchema,
  slugifyAnonymizerBatchName,
  type AnonymizerBatch,
  type AnonymizerBatchSummary,
  type AnonymizerDocument,
  type AnonymizerFormat,
} from '@eigenpal/types';
import { unzipSync } from 'fflate';
import { lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import {
  CliError,
  confirm,
  cursorSource,
  emitChange,
  emitList,
  emitRecord,
  emitStarted,
  paginate,
  progress,
  resolveContext,
  setExitCode,
  timeoutOf,
  waitFor,
  warning,
  type HandlerContext,
} from '../../../kernel';
import { ApiError, type ApiClient } from '../../../lib/client';
import { studioUrl } from '../../../lib/studio-url';

export const BATCHES_PATH = '/v1/tools/anonymize/batches';

const batchPath = (id: string) => `${BATCHES_PATH}/${encodeURIComponent(id)}`;
const documentPath = (batchId: string, documentId: string) =>
  `${batchPath(batchId)}/documents/${encodeURIComponent(documentId)}`;

/** The batch page in Studio, where a person reviews the documents. */
export function batchUrl(baseUrl: string, batchId: string): string {
  return studioUrl(baseUrl, null, `/tools/anonymize?batch=${encodeURIComponent(batchId)}`);
}

// ---------------------------------------------------------------------------
// Local files
// ---------------------------------------------------------------------------

/**
 * Which files the anonymizer reads, by extension. Mirrors
 * `detectAnonymizeFormat` in `@eigenpal/anonymize` (the CLI cannot bundle the
 * engine); the server decides in the end.
 */
const FORMAT_BY_EXTENSION: Record<string, AnonymizerFormat> = {
  pdf: 'pdf',
  docx: 'docx',
  pptx: 'pptx',
  xlsx: 'xlsx',
  ...Object.fromEntries(
    [
      'txt',
      'text',
      'csv',
      'tsv',
      'md',
      'markdown',
      'json',
      'jsonl',
      'ndjson',
      'html',
      'htm',
      'xml',
      'yaml',
      'yml',
      'log',
      'eml',
    ].map((ext) => [ext, 'text' as const])
  ),
};

const CONTENT_TYPES: Record<AnonymizerFormat, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  text: 'text/plain',
};

export function formatOf(filename: string): AnonymizerFormat | null {
  return FORMAT_BY_EXTENSION[extname(filename).slice(1).toLowerCase()] ?? null;
}

export interface LocalDocument {
  /** Absolute path on this machine. */
  path: string;
  filename: string;
  /** The folder inside a named folder (`contracts/2026`), or null for a named file. */
  relativePath: string | null;
  format: AnonymizerFormat;
  sizeBytes: number;
}

export interface SkippedFile {
  path: string;
  reason: 'unsupported_type' | 'too_large';
}

/**
 * The files to upload: named files as they are, named folders walked
 * recursively (their own name kept as the top folder, as a dropped folder in
 * Studio). Hidden files are ignored; unsupported and oversized files are
 * skipped and listed. Sorted by path, so positions follow the folder order.
 */
export async function collectDocuments(
  paths: string[]
): Promise<{ documents: LocalDocument[]; skipped: SkippedFile[] }> {
  const documents: LocalDocument[] = [];
  const skipped: SkippedFile[] = [];
  const consider = async (abs: string, display: string, folder: string | null) => {
    const filename = basename(abs);
    const format = formatOf(filename);
    if (!format) return void skipped.push({ path: display, reason: 'unsupported_type' });
    const { size } = await lstat(abs);
    if (size > ANONYMIZER_LIMITS.maxDocumentBytes)
      return void skipped.push({ path: display, reason: 'too_large' });
    documents.push({ path: abs, filename, relativePath: folder, format, sizeBytes: size });
  };
  const walk = async (root: string, dir: string) => {
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) await walk(root, abs);
      else if (entry.isFile()) {
        const folder = relative(dirname(root), dir).split(sep).join('/');
        await consider(abs, relative(process.cwd(), abs) || abs, folder || null);
      }
    }
  };
  for (const given of paths) {
    const abs = resolve(given);
    let stat;
    try {
      stat = await lstat(abs);
    } catch {
      throw new CliError('not_found', `There is no file or folder ${given}.`, {
        hint: 'Name files or folders that exist on this machine.',
      });
    }
    if (stat.isDirectory()) await walk(abs, abs);
    else await consider(abs, given, null);
  }
  return { documents, skipped };
}

function reportSkipped(skipped: SkippedFile[]): void {
  const unsupported = skipped.filter((s) => s.reason === 'unsupported_type').length;
  const large = skipped.filter((s) => s.reason === 'too_large').length;
  if (unsupported)
    warning(
      'skipped_unsupported',
      `Skipped ${unsupported} ${unsupported === 1 ? 'file' : 'files'} of unsupported type (PDF, DOCX, PPTX, XLSX and text files only).`
    );
  if (large)
    warning(
      'skipped_too_large',
      `Skipped ${large} ${large === 1 ? 'file' : 'files'} over ${ANONYMIZER_LIMITS.maxDocumentBytes / 1024 / 1024} MB.`
    );
}

export interface UploadResult {
  added: Array<{ id: string; position: number; path: string }>;
  rejected: Array<{ path: string; message: string }>;
}

/**
 * Upload documents one at a time, in order, so positions (and the default
 * download names) follow the folder order. A file the server refuses (too
 * large, unreadable, batch full) is listed and the rest go on; anything else
 * (sign-in, module off, batch gone) stops the command.
 */
export async function uploadDocuments(
  client: ApiClient,
  batchId: string,
  documents: LocalDocument[]
): Promise<UploadResult> {
  const result: UploadResult = { added: [], rejected: [] };
  let n = 0;
  for (const doc of documents) {
    n += 1;
    const display = doc.relativePath ? `${doc.relativePath}/${doc.filename}` : doc.filename;
    progress(`Uploading ${n} of ${documents.length}: ${display}`);
    const form = new FormData();
    const bytes = await readFile(doc.path);
    form.append('file', new File([bytes], doc.filename, { type: CONTENT_TYPES[doc.format] }));
    if (doc.relativePath) form.append('relativePath', doc.relativePath);
    try {
      const added = (await client.postFormData(
        `${batchPath(batchId)}/documents`,
        form
      )) as AnonymizerDocument;
      result.added.push({ id: added.id, position: added.position, path: display });
    } catch (err) {
      if (err instanceof ApiError && [400, 409, 413, 415, 422].includes(err.status)) {
        result.rejected.push({ path: display, message: err.message });
        continue;
      }
      throw err;
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

function parseBatchId(ref: string): string {
  if (!AnonymizerBatchIdSchema.safeParse(ref).success)
    throw new CliError('invalid_value', `${ref} is not a batch id.`, {
      hint: 'Batch ids start with anb_. See your batches with `eigenpal anonymize-batches list`.',
      next: ['eigenpal anonymize-batches list'],
    });
  return ref;
}

function parseDocumentId(ref: string): string {
  if (!AnonymizerDocumentIdSchema.safeParse(ref).success)
    throw new CliError('invalid_value', `${ref} is not a document id.`, {
      hint: 'Document ids start with and_. See them with `eigenpal anonymize-batches get <batch>`.',
    });
  return ref;
}

/** A 404 on a batch: it does not exist, is not yours, or the tool is off (the server's message says which). */
const isModuleOff = (err: unknown) =>
  err instanceof ApiError && err.status === 404 && err.code === ANONYMIZER_DISABLED_CODE;

function batchNotFound(err: unknown, batchId: string): never {
  if (err instanceof ApiError && err.status === 404) {
    const off = isModuleOff(err);
    throw new CliError('not_found', off ? err.message : `There is no batch ${batchId}.`, {
      hint: off
        ? 'Ask an administrator to turn on anonymizing for this deployment and organization.'
        : 'A batch is visible only to the person who created it, and is deleted when it expires. See yours with `eigenpal anonymize-batches list`.',
      next: off ? [] : ['eigenpal anonymize-batches list'],
    });
  }
  throw err;
}

export async function fetchBatch(client: ApiClient, batchId: string): Promise<AnonymizerBatch> {
  try {
    return (await client.get(batchPath(batchId))) as AnonymizerBatch;
  } catch (err) {
    batchNotFound(err, batchId);
  }
}

const pendingSet = new Set<string>(ANONYMIZER_PENDING_STATUSES);
const isPending = (batch: AnonymizerBatch) => batch.documents.some((d) => pendingSet.has(d.status));

function documentRow(d: AnonymizerDocument) {
  return {
    id: d.id,
    position: d.position,
    filename: d.filename,
    relativePath: d.relativePath,
    format: d.format,
    sizeBytes: d.sizeBytes,
    status: d.status,
    valuesFound: d.status === 'anonymizing' ? (d.progress?.valuesFound ?? null) : null,
    scanned: d.scanned,
    quality: d.quality,
    error: d.error,
    errorKind: d.errorKind,
    reviewedAt: d.reviewedAt,
  };
}

function summaryRecord(baseUrl: string, b: AnonymizerBatchSummary) {
  return {
    id: b.id,
    name: b.name,
    ownerId: b.ownerId,
    keepOriginalNames: b.keepOriginalNames,
    documentCount: b.documentCount,
    totalBytes: b.totalBytes,
    counts: b.counts,
    quality: b.quality,
    expiresAt: b.expiresAt,
    createdAt: b.createdAt,
    url: batchUrl(baseUrl, b.id),
  };
}

export function batchRecord(baseUrl: string, b: AnonymizerBatch) {
  return {
    ...summaryRecord(baseUrl, b),
    status: isPending(b) ? 'anonymizing' : 'done',
    documents: b.documents.map(documentRow),
  };
}

function describeCounts(b: AnonymizerBatchSummary): string {
  const c = b.counts;
  const parts = [
    c.reviewed && `${c.reviewed} reviewed`,
    c.ready && `${c.ready} ready to review`,
    c.anonymizing && `${c.anonymizing} anonymizing`,
    c.queued && `${c.queued} queued`,
    c.failed && `${c.failed} failed`,
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : 'empty';
}

/** The human view of a batch: a header, then one line per document with its quality counts. */
function renderBatch(record: ReturnType<typeof batchRecord>): string {
  const lines = [
    `${record.name ?? record.id}  ${record.id}`,
    `  ${record.documentCount} documents: ${describeCounts(record as unknown as AnonymizerBatchSummary)}`,
    `  Quality: ${record.quality.proposed} proposed, ${record.quality.kept} kept, ${record.quality.reverted} reverted, ${record.quality.boxes} boxes added`,
    `  Deleted automatically on ${record.expiresAt.slice(0, 10)}`,
    `  ${record.url}`,
  ];
  if (record.documents.length) {
    lines.push('');
    const rows = record.documents.map((d) => {
      const name = d.relativePath ? `${d.relativePath}/${d.filename}` : d.filename;
      const detail =
        d.status === 'failed'
          ? (d.error ?? 'failed')
          : d.status === 'anonymizing'
            ? `${d.valuesFound ?? 0} values found`
            : d.quality
              ? `${d.quality.proposed} proposed, ${d.quality.reverted} reverted, ${d.quality.boxes} boxes${d.scanned ? ' (scan)' : ''}`
              : '';
      return [String(d.position), d.status, name, detail, d.id];
    });
    const widths = [0, 1, 2, 3].map((i) => Math.max(...rows.map((r) => r[i]!.length)));
    for (const r of rows)
      lines.push(
        `  ${r
          .map((v, i) => (i < 4 ? v.padEnd(widths[i]!) : v))
          .join('  ')
          .trimEnd()}`
      );
  }
  return `${lines.join('\n')}\n`;
}

async function waitForBatch(ctx: HandlerContext, client: ApiClient, batch: AnonymizerBatch) {
  return waitFor({
    poll: () => fetchBatch(client, batch.id),
    done: (b) => !isPending(b),
    timeoutMs: timeoutOf(ctx),
    intervalMs: 3000,
    describe: (b, ms) => `${describeCounts(b)} (${Math.round(ms / 1000)}s)`,
  });
}

// ---------------------------------------------------------------------------
// Downloads
// ---------------------------------------------------------------------------

export interface SavedFile {
  documentId: string | null;
  path: string;
  bytes: number;
  savedTo: string;
}

/** A zip entry or name from the server as a safe path under the target folder. */
function safeJoin(root: string, entry: string): string {
  const target = resolve(root, entry);
  if (target !== root && !target.startsWith(root + sep))
    throw new CliError('server_error', `The server sent a file outside the folder: ${entry}.`, {
      hint: 'Nothing was written for it. Report this to your administrator.',
    });
  return target;
}

/** Documents a download includes: reviewed ones, plus ready unreviewed ones when asked. */
function downloadable(batch: AnonymizerBatch, includeUnreviewed: boolean) {
  const reviewed = batch.documents.filter((d) => d.status === 'reviewed');
  const unreviewed = batch.documents.filter((d) => d.status === 'ready');
  return { reviewed, unreviewed, included: includeUnreviewed ? unreviewed.length : 0 };
}

/**
 * The whole batch: one zip from the server. `out` ending in `.zip` keeps the
 * zip, `-` writes it to stdout, anything else is a folder the zip is unpacked
 * into (as the server laid it out: folders only when the batch keeps original
 * file names, flat otherwise).
 */
export async function downloadBatch(
  client: ApiClient,
  batch: AnonymizerBatch,
  out: string,
  includeUnreviewed: boolean
): Promise<{ files: SavedFile[]; skippedUnreviewed: number }> {
  const { reviewed, unreviewed, included } = downloadable(batch, includeUnreviewed);
  const skippedUnreviewed = unreviewed.length - included;
  if (reviewed.length + included === 0) {
    warning(
      'nothing_to_download',
      unreviewed.length
        ? `No document of batch ${batch.id} is reviewed yet. Review them in Studio, or add --include-unreviewed to download ${unreviewed.length} not reviewed by a person.`
        : `No document of batch ${batch.id} is ready yet.`
    );
    return { files: [], skippedUnreviewed };
  }
  if (included)
    warning(
      'unreviewed_included',
      `${included} ${included === 1 ? 'copy has' : 'copies have'} not been checked by a person.`
    );
  else if (skippedUnreviewed)
    warning(
      'unreviewed_left_out',
      `Left out ${skippedUnreviewed} not reviewed yet (add --include-unreviewed to include them).`
    );
  const query = includeUnreviewed ? '?include=unreviewed' : '';
  let res: Response;
  try {
    res = await client.getStream(`${batchPath(batch.id)}/download${query}`);
  } catch (err) {
    // A document changed between the read and the download: the server finds nothing to send.
    if (err instanceof ApiError && err.status === 409 && err.code === 'nothing_to_download') {
      warning('nothing_to_download', `Nothing reviewed yet in batch ${batch.id}.`);
      return { files: [], skippedUnreviewed };
    }
    throw err;
  }
  const zip = new Uint8Array(await res.arrayBuffer());
  if (out === '-') {
    process.stdout.write(zip);
    return { files: [], skippedUnreviewed };
  }
  if (out.toLowerCase().endsWith('.zip')) {
    const target = resolve(out);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, zip);
    return {
      files: [{ documentId: null, path: basename(target), bytes: zip.byteLength, savedTo: target }],
      skippedUnreviewed,
    };
  }
  const root = resolve(out);
  const files: SavedFile[] = [];
  for (const [entry, bytes] of Object.entries(unzipSync(zip))) {
    if (entry.endsWith('/')) continue;
    const target = safeJoin(root, entry);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
    files.push({ documentId: null, path: entry, bytes: bytes.byteLength, savedTo: target });
  }
  return { files, skippedUnreviewed };
}

/** One document's copy: into the folder `out` (named as the batch names it), a file path, or `-`. */
export async function downloadDocument(
  client: ApiClient,
  batch: AnonymizerBatch,
  documentId: string,
  out: string | undefined,
  includeUnreviewed: boolean
): Promise<SavedFile | null> {
  const doc = batch.documents.find((d) => d.id === documentId);
  if (!doc)
    throw new CliError('not_found', `Batch ${batch.id} has no document ${documentId}.`, {
      hint: `See its documents with \`eigenpal anonymize-batches get ${batch.id}\`.`,
      next: [`eigenpal anonymize-batches get ${batch.id}`],
    });
  if (doc.status !== 'reviewed' && doc.status !== 'ready')
    throw new CliError('conflict', `Document ${documentId} is ${doc.status}, not ready yet.`, {
      hint:
        doc.status === 'failed'
          ? `It failed: ${doc.error ?? 'see the batch'}. Run it again with \`eigenpal anonymize-batches rerun ${batch.id} ${documentId}\`.`
          : `Wait for it with \`eigenpal anonymize-batches get ${batch.id} --wait\`.`,
      next: [`eigenpal anonymize-batches get ${batch.id} --wait`],
    });
  if (doc.status === 'ready') {
    if (!includeUnreviewed)
      throw new CliError('conflict', `Document ${documentId} is not reviewed yet.`, {
        hint: 'Review it in Studio first, or add --include-unreviewed to download a copy no person has checked.',
      });
    warning('unreviewed_included', 'This copy has not been checked by a person.');
  }
  const query = doc.status === 'ready' ? '?unreviewed=true' : '';
  const res = await client.getStream(`${documentPath(batch.id, documentId)}/download${query}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const name = anonymizedDownloadName(batch, doc);
  if (out === '-') {
    process.stdout.write(bytes);
    return null;
  }
  const target =
    out && extname(out) && !(await isDirectory(out)) ? resolve(out) : resolve(out ?? '.', name);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes);
  return { documentId, path: basename(target), bytes: bytes.byteLength, savedTo: target };
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isDirectory();
  } catch {
    return false;
  }
}

const defaultOut = (batch: AnonymizerBatch) =>
  `anonymized-${slugifyAnonymizerBatchName(batch.name)}`;

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

const failedCount = (batch: AnonymizerBatch) =>
  batch.documents.filter((d) => d.status === 'failed').length;

/** `eigenpal anonymize <path...>`: a new batch from files and folders. */
export async function anonymizeFiles(ctx: HandlerContext): Promise<void> {
  const paths = (ctx.args.path as string[] | undefined) ?? [];
  const { documents, skipped } = await collectDocuments(paths);
  reportSkipped(skipped);
  if (documents.length === 0)
    throw new CliError('invalid_value', 'There is nothing to anonymize in what you named.', {
      hint: 'Name PDF, DOCX, PPTX, XLSX or text files, or folders that hold them.',
    });
  const rc = await resolveContext(ctx);
  const name = typeof ctx.flags.name === 'string' ? ctx.flags.name : undefined;
  let created: AnonymizerBatchSummary;
  try {
    created = (await rc.client.post(BATCHES_PATH, {
      ...(name ? { name } : {}),
      ...(ctx.flags.keepNames === true ? { keepOriginalNames: true } : {}),
    })) as AnonymizerBatchSummary;
  } catch (err) {
    batchNotFound(err, 'new');
  }
  progress(`Created batch ${created.id}.`);
  const upload = await uploadDocuments(rc.client, created.id, documents);
  for (const r of upload.rejected) warning('upload_refused', `${r.path}: ${r.message}`);

  let batch = await fetchBatch(rc.client, created.id);
  let timedOut = false;
  if (ctx.flags.wait === true) {
    const waited = await waitForBatch(ctx, rc.client, batch);
    batch = waited.value;
    timedOut = waited.timedOut;
  }
  const out = typeof ctx.flags.out === 'string' ? ctx.flags.out : undefined;
  const includeUnreviewed = ctx.flags.includeUnreviewed === true;
  const downloaded = out
    ? await downloadBatch(rc.client, batch, out, includeUnreviewed)
    : { files: [], skippedUnreviewed: 0 };

  const record = {
    ...batchRecord(rc.baseUrl, batch),
    uploaded: upload.added.length,
    skipped,
    rejected: upload.rejected,
    files: downloaded.files,
  };
  if (!timedOut && (failedCount(batch) > 0 || upload.rejected.length > 0)) setExitCode(1);
  const next = isPending(batch)
    ? [`eigenpal anonymize-batches get ${batch.id} --wait`]
    : [`eigenpal anonymize-batches download ${batch.id} --out ./anonymized`];
  emitStarted(record, {
    timedOut,
    next,
    human: () =>
      `${renderBatch(record)}${record.files.length ? `\nSaved ${record.files.length} ${record.files.length === 1 ? 'file' : 'files'} to ${out}\n` : ''}\nReview the documents in Studio: ${record.url}\n`,
  });
}

/** `eigenpal anonymize-batches list` */
export async function listBatches(ctx: HandlerContext): Promise<void> {
  const rc = await resolveContext(ctx);
  const owner = ctx.flags.owner === 'all' ? 'all' : 'me';
  const page = await paginate(
    ctx,
    cursorSource(async ({ limit, cursor }) => {
      try {
        const body = (await rc.client.get(BATCHES_PATH, {
          limit: String(limit),
          ...(owner === 'all' ? { owner } : {}),
          ...(cursor ? { cursor } : {}),
        })) as { data?: AnonymizerBatchSummary[]; nextCursor?: string | null };
        return {
          items: (body.data ?? []).map((b) => ({
            ...summaryRecord(rc.baseUrl, b),
            summary: describeCounts(b),
          })),
          nextCursor: body.nextCursor ?? null,
        };
      } catch (err) {
        batchNotFound(err, 'list');
      }
    })
  );
  emitList(page, {
    noun: 'batches',
    columns: [
      { key: 'name', header: 'NAME', format: (v) => (v === null ? '(not yours)' : String(v)) },
      { key: 'documentCount', header: 'DOCS', align: 'right' },
      { key: 'summary', header: 'STATUS' },
      { key: 'expiresAt', header: 'DELETED ON', format: (v) => String(v).slice(0, 10) },
      { key: 'id', header: 'ID' },
    ],
  });
}

/** `eigenpal anonymize-batches get <batch>` */
export async function getBatch(ctx: HandlerContext): Promise<void> {
  const batchId = parseBatchId(String(ctx.args.batch));
  const rc = await resolveContext(ctx);
  let batch = await fetchBatch(rc.client, batchId);
  if (ctx.flags.wait !== true) {
    const record = batchRecord(rc.baseUrl, batch);
    emitStarted(record, { human: () => renderBatch(record) });
    return;
  }
  const waited = await waitForBatch(ctx, rc.client, batch);
  batch = waited.value;
  const record = batchRecord(rc.baseUrl, batch);
  if (!waited.timedOut && failedCount(batch) > 0) setExitCode(1);
  emitStarted(record, {
    timedOut: waited.timedOut,
    next: waited.timedOut ? [`eigenpal anonymize-batches get ${batchId} --wait`] : [],
    human: () => renderBatch(record),
  });
}

/** `eigenpal anonymize-batches add <batch> <path...>` */
export async function addToBatch(ctx: HandlerContext): Promise<void> {
  const batchId = parseBatchId(String(ctx.args.batch));
  const { documents, skipped } = await collectDocuments((ctx.args.path as string[]) ?? []);
  reportSkipped(skipped);
  if (documents.length === 0)
    throw new CliError('invalid_value', 'There is nothing to anonymize in what you named.', {
      hint: 'Name PDF, DOCX, PPTX, XLSX or text files, or folders that hold them.',
    });
  const rc = await resolveContext(ctx);
  const before = await fetchBatch(rc.client, batchId);
  const upload = await uploadDocuments(rc.client, batchId, documents);
  for (const r of upload.rejected) warning('upload_refused', `${r.path}: ${r.message}`);
  if (upload.rejected.length) setExitCode(1);
  emitChange(
    {
      id: batchId,
      name: before.name,
      added: upload.added,
      skipped,
      rejected: upload.rejected,
      url: batchUrl(rc.baseUrl, batchId),
    },
    {
      changed: upload.added.length > 0,
      message: `Added ${upload.added.length} ${upload.added.length === 1 ? 'document' : 'documents'} to batch ${before.name}.`,
      url: batchUrl(rc.baseUrl, batchId),
      next: [`eigenpal anonymize-batches get ${batchId} --wait`],
    }
  );
}

/** `eigenpal anonymize-batches download <batch>` */
export async function downloadBatchCommand(ctx: HandlerContext): Promise<void> {
  const batchId = parseBatchId(String(ctx.args.batch));
  const rc = await resolveContext(ctx);
  const batch = await fetchBatch(rc.client, batchId);
  const includeUnreviewed = ctx.flags.includeUnreviewed === true;
  const out = typeof ctx.flags.out === 'string' ? ctx.flags.out : undefined;
  if (typeof ctx.flags.document === 'string') {
    const saved = await downloadDocument(
      rc.client,
      batch,
      parseDocumentId(ctx.flags.document),
      out,
      includeUnreviewed
    );
    if (!saved) return; // written to stdout
    emitRecord({ id: batchId, files: [saved], skippedUnreviewed: 0 });
    return;
  }
  const result = await downloadBatch(rc.client, batch, out ?? defaultOut(batch), includeUnreviewed);
  if (out === '-') return;
  emitRecord({ id: batchId, files: result.files, skippedUnreviewed: result.skippedUnreviewed });
}

/** `eigenpal anonymize-batches rerun <batch> <document>` */
export async function rerunDocument(ctx: HandlerContext): Promise<void> {
  const batchId = parseBatchId(String(ctx.args.batch));
  const documentId = parseDocumentId(String(ctx.args.document));
  const rc = await resolveContext(ctx);
  let doc: AnonymizerDocument;
  try {
    doc = (await rc.client.get(documentPath(batchId, documentId))) as AnonymizerDocument;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404 && !isModuleOff(err))
      throw new CliError('not_found', `Batch ${batchId} has no document ${documentId}.`, {
        hint: `See its documents with \`eigenpal anonymize-batches get ${batchId}\`.`,
        next: [`eigenpal anonymize-batches get ${batchId}`],
      });
    batchNotFound(err, batchId);
  }
  const hasReview = (doc.quality?.reverted ?? 0) + (doc.quality?.boxes ?? 0) > 0;
  if (
    !(await confirm(ctx, {
      summary: `Anonymize document ${doc.position} of batch ${batchId} again`,
      id: documentId,
      status: doc.status,
      discardsReview: hasReview || doc.status === 'reviewed',
      note: 'Your reverts and boxes on this document will be discarded.',
    }))
  )
    return;
  const updated = (await rc.client.post(
    `${documentPath(batchId, documentId)}/rerun`,
    {}
  )) as AnonymizerDocument;
  emitChange(
    { ...documentRow(updated), batchId, url: batchUrl(rc.baseUrl, batchId) },
    {
      changed: true,
      message: `Queued document ${updated.position} of batch ${batchId} again.`,
      url: batchUrl(rc.baseUrl, batchId),
      next: [`eigenpal anonymize-batches get ${batchId} --wait`],
    }
  );
}

/** `eigenpal anonymize-batches delete <batch>` */
export async function deleteBatch(ctx: HandlerContext): Promise<void> {
  const batchId = parseBatchId(String(ctx.args.batch));
  const rc = await resolveContext(ctx);
  // An administrator may delete a batch they cannot open: the plan then names only the id.
  let batch: AnonymizerBatch | null = null;
  try {
    batch = (await rc.client.get(batchPath(batchId))) as AnonymizerBatch;
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 404) || isModuleOff(err))
      batchNotFound(err, batchId);
  }
  if (
    !(await confirm(ctx, {
      summary: `Delete batch ${batch?.name ?? batchId} (${batchId}) and every document in it`,
      id: batchId,
      documentCount: batch?.documentCount ?? null,
    }))
  )
    return;
  try {
    await rc.client.delete(batchPath(batchId));
  } catch (err) {
    batchNotFound(err, batchId);
  }
  emitChange(
    { id: batchId, name: batch?.name ?? null, deleted: true },
    {
      changed: true,
      message: `Deleted batch ${batch?.name ?? batchId}. Its files are removed within minutes.`,
      next: ['eigenpal anonymize-batches list'],
    }
  );
}
