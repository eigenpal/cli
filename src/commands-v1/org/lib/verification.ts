/**
 * `eigenpal verification`: send records to a project's verification queues and pull what people decided
 * (`/v1/verification/tasks`). The CLI signs in with an API key, and only a person signed in to Studio may decide a
 * task, assign it or say who has access to a queue. So nothing here does that: each record carries the Studio
 * page (`url`) where it is done.
 */
import {
  VerificationEnvelopeSchema,
  VerificationFileInputSchema,
  type VerificationFileInput,
  type VerificationQueueDefinition,
  type VerificationTask,
} from '@eigenpal/types';
import { readFileSync, statSync } from 'node:fs';
import { basename, extname } from 'node:path';
import { z } from 'zod';
import {
  ambiguousProject,
  CliError,
  cursorSource,
  emit,
  emitChange,
  emitList,
  emitStarted,
  paginate,
  readJsonValue,
  renderBlock,
  resolveContext,
  timeoutOf,
  waitFor,
  warning,
  type HandlerContext,
  type ResolvedContext,
} from '../../../kernel';
import { ApiError } from '../../../lib/client';
import { guessMimeType } from '../../../lib/fs-helpers';
import { studioUrl } from '../../../lib/studio-url';
import { newIdempotencyKey, uploadReusableFile } from '../../../lib/upload-reusable-file';
import { writeDownload } from './common';

type Queue = {
  id: string;
  projectId: string;
  name: string;
  definition: VerificationQueueDefinition;
  archivedAt: string | null;
  canSubmit: boolean;
};

const FINAL = ['approved', 'rejected', 'cancelled'];
/** Files up to this many bytes together travel inside the request; larger ones are uploaded first. */
const INLINE_MAX_BYTES = 2 * 1024 * 1024;

const taskPath = (id: string, suffix = '') =>
  `/v1/verification/tasks/${encodeURIComponent(id)}${suffix}`;

async function queuesOf(rc: ResolvedContext, archived = false): Promise<Queue[]> {
  const body = (await rc.client.get('/v1/verification/queues', {
    ...(rc.project ? { project: rc.project.ref } : {}),
    ...(archived ? { includeArchived: 'true' } : {}),
  })) as { data?: Queue[] };
  return body.data ?? [];
}

const queueView = (rc: ResolvedContext, queue: Queue) => ({
  id: queue.id,
  name: queue.name,
  projectId: queue.projectId,
  description: queue.definition.description ?? null,
  canSubmit: queue.canSubmit,
  archivedAt: queue.archivedAt,
  url: studioUrl(rc.baseUrl, null, `/reviews?queue=${encodeURIComponent(queue.id)}`),
});

export async function listQueues(ctx: HandlerContext): Promise<void> {
  const rc = await resolveContext(ctx, { preferProject: true });
  const page = await paginate(
    ctx,
    cursorSource(async () => ({
      items: (await queuesOf(rc, ctx.flags.archived === true)).map((q) => queueView(rc, q)),
      nextCursor: null,
    }))
  );
  emitList(page, {
    noun: 'verification queues',
    columns: [
      { key: 'id', header: 'QUEUE' },
      { key: 'name', header: 'NAME' },
      { key: 'canSubmit', header: 'CAN SUBMIT', format: (v) => (v ? 'yes' : 'no') },
      { key: 'url', header: 'ACCESS AND TASKS' },
    ],
  });
}

/** The queue a name or an id means, among those this key may see. */
async function queueOf(rc: ResolvedContext, wanted: string): Promise<{ id: string; name: string }> {
  const found = (await queuesOf(rc)).filter((q) => q.id === wanted || q.name === wanted);
  if (found.length > 1) throw ambiguousProject(wanted, found.map((q) => q.projectId).sort());
  const [queue] = found;
  if (!queue)
    throw new CliError('not_found', `There is no verification queue "${wanted}" you can use.`, {
      hint: 'A queue is a queue.ts in a live project. A queue manager gives the owner of this API key access in Studio.',
      next: ['eigenpal verification queues list'],
    });
  if (!queue.canSubmit)
    throw new CliError('forbidden', `You may not submit to the queue ${queue.name}.`, {
      hint: `Ask a queue manager to make the owner of this API key a submitter: ${queueView(rc, queue).url}`,
    });
  return queue;
}

const RecordSchema = VerificationEnvelopeSchema.extend({
  files: z.array(VerificationFileInputSchema).optional(),
});

/** The record of `submit`: where it is wrong, never what it holds. */
export function parseRecord(value: unknown): z.infer<typeof RecordSchema> {
  const parsed = RecordSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  const plain =
    !value || typeof value !== 'object' || !Object.hasOwn(value as Record<string, unknown>, 'data');
  const where = [...new Set(parsed.error.issues.map((i) => i.path.join('.') || 'the record'))];
  throw new CliError(
    'invalid_value',
    plain
      ? 'The record has no data.'
      : `The record is not valid at ${where.slice(0, 5).join(', ')}.`,
    {
      hint: plain
        ? 'Put what a person should check under data: {"data": {"total": 12}}.'
        : 'Use data with optional fields, documents, lineage and files. Run handles cannot supply evidence across instances. Attach each document with --file <document id>=<path> or use verification submit-run on the original instance.',
    }
  );
}

type LocalFile = { id: string; path: string; filename: string; bytes: number };

/** `--file <id>=<path>`, or `--file <path>`, named by the file without its extension. */
export function localFile(flag: string): LocalFile {
  const eq = flag.indexOf('=');
  const path = eq > 0 ? flag.slice(eq + 1) : flag;
  const filename = basename(path);
  let bytes = 0;
  try {
    const stat = statSync(path);
    if (!stat.isFile()) throw new Error('it is not a file');
    bytes = stat.size;
  } catch (error) {
    throw new CliError('invalid_value', `Could not read ${path}: ${(error as Error).message}`, {
      hint: 'Write --file <document id>=<path>; the id is the one the sources in fields name.',
    });
  }
  if (!bytes)
    throw new CliError('invalid_value', `${path} is empty.`, {
      hint: 'Attach a file with content.',
    });
  return {
    id: eq > 0 ? flag.slice(0, eq) : basename(filename, extname(filename)),
    path,
    filename,
    bytes,
  };
}

/** The submit options of both ways to submit, with a key of its own for each call without one. */
const submitOptions = (ctx: HandlerContext) => ({
  idempotencyKey:
    typeof ctx.flags.idempotencyKey === 'string' ? ctx.flags.idempotencyKey : newIdempotencyKey(),
  ...(typeof ctx.flags.externalId === 'string' ? { externalId: ctx.flags.externalId } : {}),
});

function emitSubmitted(rc: ResolvedContext, task: VerificationTask, queue: string, key: string) {
  const record = { ...taskView(rc, task), queue, idempotencyKey: key };
  emitChange(record, {
    changed: true,
    message: `Submitted ${task.taskId} to ${queue}. A person decides it in Studio.`,
    url: record.url,
    next: [`eigenpal verification get ${task.taskId} --wait`],
  });
}

export async function submitRecord(ctx: HandlerContext): Promise<void> {
  const record = parseRecord(readJsonValue(String(ctx.args.data), 'The record'));
  const local = ((ctx.flags.file as string[] | undefined) ?? []).map(localFile);
  const ids = [...(record.files ?? []), ...local].map((file) => file.id);
  const twice = ids.find((id, i) => ids.indexOf(id) !== i);
  if (twice)
    throw new CliError('invalid_value', `Two files have the id ${twice}.`, {
      hint: 'Name each file: --file <document id>=<path>.',
    });
  const inline = local.reduce((sum, file) => sum + file.bytes, 0) <= INLINE_MAX_BYTES;
  // Uploading again would change the file IDs and invalidate the request hash.
  if (!inline && typeof ctx.flags.idempotencyKey === 'string')
    throw new CliError(
      'invalid_value',
      'With --idempotency-key, local files may total at most 2 MiB.',
      {
        hint: 'Upload each file once with POST /v1/files (multipart field "file") or POST /v1/files/uploads for larger transfers. Omit --file and reuse the returned IDs in the record, e.g. "files": [{"id":"invoice","fileId":"file_7"}].',
      }
    );
  const rc = await resolveContext(ctx, { preferProject: true });
  const queue = await queueOf(rc, String(ctx.args.queueId));
  const options = submitOptions(ctx);
  const files: VerificationFileInput[] = [...(record.files ?? [])];
  for (const { id, path, filename } of local) {
    const mimeType = guessMimeType(filename) || undefined;
    files.push(
      inline
        ? {
            id,
            filename,
            ...(mimeType ? { mimeType } : {}),
            bytesBase64: readFileSync(path).toString('base64'),
          }
        : {
            id,
            fileId: (await uploadReusableFile(rc.client, { filePath: path, filename, mimeType }))
              .id,
          }
    );
  }
  let task: VerificationTask;
  try {
    task = (await rc.client.post('/v1/verification/tasks', {
      ...record,
      queueId: queue.id,
      ...options,
      ...(files.length ? { files } : {}),
    })) as VerificationTask;
  } catch (error) {
    // The same key needs the same request: an upload made again has another file id.
    const uploaded = inline ? [] : files.slice(record.files?.length ?? 0);
    if (uploaded.length)
      warning(
        'files_uploaded',
        `The files are uploaded. To send this again with --idempotency-key ${options.idempotencyKey}, omit --file and append ${JSON.stringify(uploaded)} to the record’s files array, creating it if absent.`
      );
    throw error;
  }
  emitSubmitted(rc, task, queue.name, options.idempotencyKey);
}

export async function submitRun(ctx: HandlerContext): Promise<void> {
  const rc = await resolveContext(ctx, { preferProject: true });
  const queue = await queueOf(rc, String(ctx.args.queueId));
  const options = submitOptions(ctx);
  const task = (await rc.client.post('/v1/verification/tasks/from-run', {
    queueId: queue.id,
    runId: String(ctx.args.runId),
    ...options,
  })) as VerificationTask;
  emitSubmitted(rc, task, queue.name, options.idempotencyKey);
}

const taskView = (rc: ResolvedContext, task: VerificationTask) => ({
  id: task.taskId,
  queueId: task.queueId,
  status: task.status,
  externalId: task.externalId,
  version: task.version,
  result: task.result,
  url: studioUrl(rc.baseUrl, null, task.reviewUrl),
});

/** A task answers only to who submitted it, so "not found" says that too. */
async function ofTask<T>(id: string, read: () => Promise<T>, part?: string): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 404)) throw error;
    if (part)
      throw new CliError('not_found', `Task ${id} has no ${part}, or you did not submit it.`, {
        hint: `See the task and its status with \`eigenpal verification get ${id}\`. A task has a result once a person has decided it.`,
        next: [`eigenpal verification get ${id}`],
      });
    throw new CliError('not_found', `There is no verification task ${id} you submitted.`, {
      hint: 'Pull a task with the API key of the account that submitted it. Tasks waiting for you to review are in `eigenpal reviews list` and in Studio.',
      next: ['eigenpal verification queues list'],
    });
  }
}

export async function getTask(ctx: HandlerContext): Promise<void> {
  const rc = await resolveContext(ctx, { preferProject: true });
  const id = String(ctx.args.task);
  const poll = () =>
    ofTask(id, async () => (await rc.client.get(taskPath(id))) as VerificationTask);
  const { value: task, timedOut } = ctx.flags.wait
    ? await waitFor({
        poll,
        done: (t) => FINAL.includes(t.status),
        timeoutMs: timeoutOf(ctx),
        intervalMs: 10_000,
        describe: (t, ms) => `${t.status} · ${Math.round(ms / 1000)}s`,
      })
    : { value: await poll(), timedOut: false };
  const record = taskView(rc, task);
  emitStarted(record, {
    timedOut,
    next: FINAL.includes(task.status) ? [] : [`eigenpal verification get ${id} --wait`],
    human: () => {
      const head = renderBlock(
        {
          ...record,
          reason: task.result?.reason ?? null,
          decidedAt: task.result?.decidedAt ?? null,
        },
        [
          ['Task', 'id'],
          ['Status', 'status'],
          ['External id', 'externalId'],
          ['Decided', 'decidedAt'],
          ['Reason', 'reason'],
          ['URL', 'url'],
        ]
      );
      return task.result ? `${head}\n${JSON.stringify(task.result.data, null, 2)}\n` : head;
    },
  });
}

async function download(
  ctx: HandlerContext,
  suffix: string,
  fileName: string,
  what: string
): Promise<void> {
  const rc = await resolveContext(ctx, { preferProject: true });
  const id = String(ctx.args.task);
  const response = await ofTask(id, () => rc.client.getStream(taskPath(id, suffix)), what);
  const bytes = Buffer.from(await response.arrayBuffer());
  const out = typeof ctx.flags.out === 'string' ? ctx.flags.out : undefined;
  const name = attachmentName(response.headers.get('content-disposition')) ?? fileName;
  const savedTo = writeDownload(bytes, out, name);
  if (savedTo === null) return;
  emit(
    { id, files: [{ path: name, bytes: bytes.byteLength, savedTo }] },
    () => `✓ Wrote ${savedTo} (${bytes.byteLength} bytes).`
  );
}

/** The file name a download answers with (`filename*=UTF-8''...`, else `filename="..."`). */
function attachmentName(header: string | null): string | null {
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(header ?? '')?.[1];
  try {
    if (encoded) return decodeURIComponent(encoded);
  } catch {
    // Not valid percent-encoding: the plain name below.
  }
  return /filename="([^"]+)"/i.exec(header ?? '')?.[1] ?? null;
}

export const downloadTaskFile = (ctx: HandlerContext) =>
  download(
    ctx,
    `/files/${encodeURIComponent(String(ctx.args.file))}/content`,
    String(ctx.args.file),
    `file ${ctx.args.file}`
  );

export async function downloadEvidence(ctx: HandlerContext): Promise<void> {
  const kind = String(ctx.args.kind);
  if (kind !== 'source' && kind !== 'result')
    throw new CliError('invalid_value', `"${kind}" is neither source nor result.`, {
      hint: 'source is the evidence as it was submitted, result the evidence with the reviewer’s decisions.',
    });
  await download(ctx, `/evidence/${kind}`, `${kind}.json`, `${kind} evidence`);
}
