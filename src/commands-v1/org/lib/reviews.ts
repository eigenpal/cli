/**
 * `eigenpal reviews`: the tasks that wait for a person, of paused runs and of verification queues
 * (`/v1/reviews`). approve and reject are a human gate and confirm.
 */
import {
  enumerateHumanReviewLeaves,
  humanReviewSelectionReasonText,
  humanReviewTaskReviewsWholeRecord,
  orderBySchema,
  type HumanReviewFieldDecision,
  type HumanReviewFile,
  type HumanReviewTaskSummary,
} from '@eigenpal/types';
import {
  CliError,
  confirm,
  cursorSource,
  emit,
  emitChange,
  emitList,
  paginate,
  readValue,
  renderBlock,
  renderTable,
  resolveContext,
  type HandlerContext,
} from '../../../kernel';
import type { ApiClient } from '../../../lib/client';
import { parseReviewScalarValue } from '../../../lib/reviews-cli';
import { studioUrl } from '../../../lib/studio-url';
import { newIdempotencyKey } from '../../../lib/upload-reusable-file';
import { localAutomationName } from '../../runs/lib/records';
import { automationIdByName, readTextFile, stripNewline, writeDownload } from './common';

type Scalar = string | number | boolean | null;

export type ReviewTaskDetail = HumanReviewTaskSummary & {
  files?: HumanReviewFile[];
  decisions?: HumanReviewFieldDecision[];
  /** The record as it stands, every field the reviewer may correct. */
  draftData?: Record<string, unknown> | unknown[] | null;
  /** The record as the run produced it. */
  machineData?: Record<string, unknown> | unknown[] | null;
  schema?: unknown;
  selectionReasons?: Record<string, string>;
  instructions?: string | null;
  fieldMetadata?: Record<string, { display?: Record<string, unknown> } | undefined>;
  outcomeReason?: string | null;
};

type ReviewField = {
  path: string;
  currentValue: Scalar;
  originalValue: Scalar;
  required: boolean;
  confirmedAt: string | null;
  reason: string | null;
};

function leafValues(data: ReviewTaskDetail['draftData']): Map<string, Scalar> {
  if (!data || typeof data !== 'object') return new Map();
  try {
    return new Map(
      enumerateHumanReviewLeaves(data).map((leaf) => [leaf.path, leaf.value as Scalar])
    );
  } catch {
    return new Map();
  }
}

/**
 * Every field of the record in the schema's order: the ones the step asked a person to confirm
 * (decisions) and the rest, which a reviewer may correct too. A review step without a selection
 * asks a person to check the whole record, so it has no decisions until someone edits a field.
 */
export function reviewFields(task: ReviewTaskDetail): ReviewField[] {
  const decisions = new Map((task.decisions ?? []).map((d) => [d.path, d]));
  const draft = leafValues(orderBySchema(task.draftData ?? null, task.schema));
  const machine = leafValues(task.machineData ?? null);
  const fields: ReviewField[] = [];
  for (const [path, value] of draft) {
    const decision = decisions.get(path);
    decisions.delete(path);
    fields.push(
      decision
        ? {
            path,
            currentValue: decision.currentValue,
            originalValue: decision.originalValue,
            required: decision.required,
            confirmedAt: decision.confirmedAt,
            reason: decision.reason ?? null,
          }
        : {
            path,
            currentValue: value,
            originalValue: machine.has(path) ? machine.get(path)! : value,
            required: false,
            confirmedAt: null,
            reason: task.selectionReasons?.[path] ?? null,
          }
    );
  }
  // An older server sends no record: the decisions are all there is.
  for (const d of decisions.values())
    fields.push({
      path: d.path,
      currentValue: d.currentValue,
      originalValue: d.originalValue,
      required: d.required,
      confirmedAt: d.confirmedAt,
      reason: d.reason ?? null,
    });
  return fields;
}

function taskPath(taskId: string, suffix = ''): string {
  return `/v1/reviews/${encodeURIComponent(taskId)}${suffix}`;
}

function taskUrl(baseUrl: string, task: HumanReviewTaskSummary): string {
  return studioUrl(baseUrl, task.project?.slug, `/reviews/${encodeURIComponent(task.id)}`);
}

/** The list item: what the table shows plus ids. */
export function compactTask(baseUrl: string, task: HumanReviewTaskSummary) {
  return {
    id: task.id,
    status: task.status,
    run: task.runId,
    automation: task.automationName,
    // A task of a verification queue, and who it is assigned to; null for a task of no queue.
    queue: task.queueName ?? null,
    queueId: task.queueId ?? null,
    ...(task.externalId ? { externalId: task.externalId } : {}),
    assignedTo: task.assignedTo ?? null,
    assignedToName: task.assignedToName ?? null,
    project: task.project?.slug ?? null,
    fields: { confirmed: task.confirmedCount, required: task.requiredCount },
    subject: task.subject ?? null,
    // What the run ran (`live`, `draft`, `preview`) and when it started: tells tasks of one
    // automation apart without showing a reviewed value, and keeps test runs apart from live ones.
    runSource: task.run?.source ?? null,
    runStartedAt: task.run?.startedAt ?? null,
    version: task.version,
    waitingSince: task.createdAt,
    reviewer: task.completedByName ?? null,
    decidedAt: task.completedAt ?? null,
    url: taskUrl(baseUrl, task),
  };
}

/** The `get` record. */
export function taskRecord(baseUrl: string, task: ReviewTaskDetail) {
  const wholeRecord = humanReviewTaskReviewsWholeRecord({
    fieldMetadata: task.fieldMetadata ?? {},
    selectionReasons: task.selectionReasons ?? {},
  });
  return {
    ...compactTask(baseUrl, task),
    automationId: task.automationId,
    instructions: task.instructions ?? null,
    fields: reviewFields(task).map((d) => ({
      path: d.path,
      value: d.currentValue,
      originalValue: d.originalValue,
      required: d.required,
      confirmed: d.confirmedAt !== null,
      reason: d.reason,
      reasonText: d.reason ? humanReviewSelectionReasonText(d.reason, { wholeRecord }) : null,
    })),
    confirmed: task.confirmedCount,
    required: task.requiredCount,
    files: (task.files ?? []).map((f) => ({
      id: f.fileId,
      name: f.filename,
      field: f.fieldName ?? null,
      bytes: f.size ?? null,
      contentType: f.mimeType ?? null,
    })),
    updatedAt: task.updatedAt,
    // Kept beside `decidedAt` so `--json` readers of 1.0 rc builds keep working.
    completedAt: task.completedAt ?? null,
    outcomeReason: task.outcomeReason ?? null,
  };
}

async function fetchTask(client: ApiClient, id: string): Promise<ReviewTaskDetail> {
  try {
    return (await client.get(taskPath(id))) as ReviewTaskDetail;
  } catch (err) {
    if ((err as { status?: number }).status === 404)
      throw new CliError('not_found', `There is no review task ${id}.`, {
        hint: 'See the tasks that wait for a person with `eigenpal reviews list`.',
        next: ['eigenpal reviews list'],
      });
    throw err;
  }
}

/** The CASE cell: the input files, and a mark on a run that is not the live release. */
function caseCell(subject: unknown, row: Record<string, unknown>): string {
  const files = typeof subject === 'string' ? displayCell(subject, 40) : null;
  const source = row.runSource === 'draft' || row.runSource === 'preview' ? row.runSource : null;
  if (files && source) return `${files} (${source} run)`;
  return files ?? (source ? `(${source} run)` : '-');
}

/**
 * The WHY column in words. The JSON keeps the codes; a bare `unmatched` read like a mismatch when
 * it means the step did not select the field.
 */
export function reviewReasonLabel(reason: string, wholeRecord: boolean): string {
  switch (reason) {
    case 'always':
      return 'always asked';
    case 'explicit':
      return 'selected';
    case 'low_confidence':
      return 'low confidence';
    case 'missing_confidence':
      return 'no confidence';
    case 'all':
      return 'all fields';
    case 'reviewer_edit':
      return 'reviewer edited';
    case 'threshold_met':
      return 'confident';
    case 'never':
    case 'excluded':
      return 'left out';
    case 'missing_confidence_skip':
      return 'no confidence, skipped';
    case 'unmatched':
      return wholeRecord ? 'part of record' : 'not selected';
    case 'whole_record':
      return 'part of record';
    default:
      return reason;
  }
}

function display(value: Scalar): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/** Text in lines of at most `width` characters, broken at spaces, and inside a word longer than a line. */
function wrapText(text: string, width: number): string[] {
  return text.split('\n').flatMap((paragraph) => {
    const lines: string[] = [];
    let line = '';
    for (const whole of paragraph.split(' ')) {
      let word = whole;
      while (word.length > width) {
        if (line) lines.push(line);
        lines.push(word.slice(0, width));
        line = '';
        word = word.slice(width);
      }
      if (line && line.length + 1 + word.length > width) {
        lines.push(line);
        line = word;
      } else line = line ? `${line} ${word}` : word;
    }
    lines.push(line);
    return lines;
  });
}

/** A value on one table line: long text is cut, so the columns stay readable. */
function displayCell(value: Scalar, max = 60): string {
  const text = display(value).replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

export async function listReviews(ctx: HandlerContext): Promise<void> {
  const rc = await resolveContext(ctx, { preferProject: true });
  const project = rc.project?.ref ?? null;
  const params: Record<string, string> = {};
  if (project) params.project = project;
  if (typeof ctx.flags.automation === 'string') {
    // An automation of this clone that was never released has only draft runs: the server knows them by its name.
    const local = await localAutomationName(rc, ctx.flags.automation);
    params.automation = await automationIdByName(rc.client, ctx.flags.automation, project).catch(
      (err: unknown) => {
        if (local && err instanceof CliError && err.code === 'not_found') return local;
        throw err;
      }
    );
  }
  const status = typeof ctx.flags.status === 'string' ? ctx.flags.status : 'pending';
  if (status !== 'pending') params.status = status;
  if (typeof ctx.flags.waitingSince === 'number')
    params.waitingBefore = new Date(Date.now() - ctx.flags.waitingSince).toISOString();
  const page = await paginate(
    ctx,
    cursorSource(async ({ limit, cursor }) => {
      const body = (await rc.client.get('/v1/reviews', {
        ...params,
        limit: String(limit),
        ...(cursor ? { cursor } : {}),
      })) as { data?: HumanReviewTaskSummary[]; nextCursor?: string | null };
      return {
        items: (body.data ?? []).map((t) => compactTask(rc.baseUrl, t)),
        nextCursor: body.nextCursor ?? null,
      };
    })
  );
  const caseColumn = {
    key: 'subject',
    header: 'CASE',
    format: (v: unknown, row: Record<string, unknown>) => caseCell(v, row),
  };
  emitList(page, {
    noun: 'review tasks',
    columns:
      status === 'pending'
        ? [
            { key: 'id', header: 'TASK' },
            { key: 'automation', header: 'AUTOMATION' },
            caseColumn,
            { key: 'run', header: 'RUN', format: (v) => (v ? String(v) : '-') },
            {
              key: 'fields',
              header: 'CONFIRMED',
              format: (v) => {
                const f = v as { confirmed: number; required: number };
                return `${f.confirmed}/${f.required}`;
              },
            },
            { key: 'waitingSince', header: 'WAITING SINCE' },
          ]
        : [
            { key: 'id', header: 'TASK' },
            { key: 'status', header: 'STATUS' },
            { key: 'automation', header: 'AUTOMATION' },
            caseColumn,
            { key: 'run', header: 'RUN', format: (v) => (v ? String(v) : '-') },
            { key: 'reviewer', header: 'REVIEWER', format: (v) => (v ? String(v) : '-') },
            { key: 'decidedAt', header: 'DECIDED', format: (v) => (v ? String(v) : '-') },
          ],
  });
}

export async function getReview(ctx: HandlerContext): Promise<void> {
  const rc = await resolveContext(ctx, { preferProject: true });
  const task = await fetchTask(rc.client, String(ctx.args.task));
  const record = taskRecord(rc.baseUrl, task);
  const wholeRecord = humanReviewTaskReviewsWholeRecord({
    fieldMetadata: task.fieldMetadata ?? {},
    selectionReasons: task.selectionReasons ?? {},
  });
  emit(record, () => {
    const head = renderBlock(record, [
      ['Task', 'id'],
      ['Status', 'status'],
      ['Automation', 'automation'],
      ...(record.queue
        ? ([
            ['Queue', 'queue'],
            ['External id', 'externalId'],
            ['Assigned to', 'assignedToName'],
          ] as [string, string][])
        : []),
      ['Case', 'subject'],
      ['Run', 'run'],
      ['Run source', 'runSource'],
      ['Run started', 'runStartedAt'],
      ['Confirmed', 'confirmed'],
      ['Required', 'required'],
      ['Waiting since', 'waitingSince'],
      ['Reviewer', 'reviewer'],
      ['Decided', 'decidedAt'],
      ['URL', 'url'],
    ]);
    const parts = [head];
    if (record.instructions) parts.push(`\nInstructions\n${record.instructions}\n`);
    if (record.fields.length)
      parts.push(
        `\n${renderTable(
          record.fields.map((f) => ({
            ...f,
            value: displayCell(f.value as Scalar),
            reason: f.reason ? reviewReasonLabel(f.reason, wholeRecord) : '-',
            required: f.required ? 'yes' : 'no',
            confirmed: f.confirmed ? 'yes' : f.required ? 'no' : '-',
          })),
          // The value last: a long value never pushes the other columns off the line.
          [
            { key: 'path', header: 'FIELD' },
            { key: 'required', header: 'REQUIRED' },
            { key: 'confirmed', header: 'CONFIRMED' },
            { key: 'reason', header: 'WHY' },
            { key: 'value', header: 'VALUE' },
          ]
        )}\n`
      );
    // A value the table cut is printed whole below it (dogfood, 4 Dec: a long summary was only ever cut).
    const cut = record.fields.filter(
      (f) => displayCell(f.value as Scalar) !== display(f.value as Scalar)
    );
    if (cut.length)
      parts.push(
        `\nFull values\n${cut
          .map(
            (f) =>
              `  ${f.path}:\n${wrapText(display(f.value as Scalar), 96)
                .map((line) => `    ${line}`)
                .join('\n')}`
          )
          .join('\n')}\n`
      );
    // What each WHY code means, once per code, so the table stays one line per field.
    const reasons = new Map<string, string>();
    for (const f of record.fields) {
      const label = f.reason ? reviewReasonLabel(f.reason, wholeRecord) : null;
      if (label && f.reasonText && !reasons.has(label)) reasons.set(label, f.reasonText);
    }
    if (reasons.size)
      parts.push(
        `\nWhy a field is listed\n${[...reasons]
          .map(([code, text]) => `  ${code}: ${text}`)
          .join('\n')}\n`
      );
    if (record.files.length)
      parts.push(
        `\n${renderTable(record.files, [
          { key: 'id', header: 'FILE' },
          { key: 'name', header: 'NAME' },
          { key: 'field', header: 'INPUT' },
        ])}\n`
      );
    return parts.join('');
  });
}

/** `amount`, `vendor.name`, `lines[0].qty` or a JSON pointer, as a JSON pointer. */
export function fieldPointer(path: string): string {
  if (path.startsWith('/')) return path;
  return `/${path
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter(Boolean)
    .map((part) => part.replace(/~/g, '~0').replace(/\//g, '~1'))
    .join('/')}`;
}

/**
 * The value typed like the field: a number field takes a number, a yes/no
 * field `true` or `false`; `--json-value` takes a JSON literal as it is.
 */
export function typedValue(
  text: string,
  jsonValue: boolean,
  field: Pick<HumanReviewFieldDecision, 'path' | 'originalValue' | 'currentValue'>
): Scalar {
  if (jsonValue) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new CliError('invalid_value', `${text} is not a JSON literal.`, {
        hint: 'With --json-value write a JSON string ("0042"), number, true, false or null.',
      });
    }
    if (parsed !== null && !['string', 'number', 'boolean'].includes(typeof parsed))
      throw new CliError('invalid_value', 'A review field takes one value, not a list or object.', {
        hint: 'Write a JSON string, number, true, false or null.',
      });
    return parsed as Scalar;
  }
  const reference = field.originalValue ?? field.currentValue;
  if (text === 'null') return null;
  if (typeof reference === 'number') {
    const n = Number(text.trim());
    if (text.trim() === '' || !Number.isFinite(n))
      throw new CliError('invalid_value', `${field.path} is a number; "${text}" is not.`, {
        hint: 'Write a number, or pass --json-value to set another JSON value.',
      });
    return n;
  }
  if (typeof reference === 'boolean') {
    if (text !== 'true' && text !== 'false')
      throw new CliError('invalid_value', `${field.path} is true or false; "${text}" is neither.`, {
        hint: 'Write true or false.',
      });
    return text === 'true';
  }
  if (typeof reference === 'string') return text;
  return parseReviewScalarValue(text);
}

/**
 * The text of `reviews set`'s value, read as `variables set` reads one: `@<path>` is that file's text,
 * `-` stdin, `@@...` a literal value that starts with `@`. A path is never stored as the value (dogfood,
 * 4 Dec: `@/tmp/email.txt` was confirmed and approved as the supplier email); an unreadable file fails.
 */
export function reviewValueText(arg: string): string {
  if (arg.startsWith('@@')) return arg.slice(1);
  if (arg !== '-' && !arg.startsWith('@')) return arg;
  const source = arg === '-' ? 'stdin' : arg.slice(1);
  const text = stripNewline(
    readTextFile(arg === '-' ? '-' : source, arg === '-' ? 'stdin' : '@file')
  );
  // A review field holds text a person reads: a binary file (a PDF, an image) or a huge one is a wrong path.
  if (text.includes('\u0000'))
    throw new CliError(
      'invalid_value',
      `${source} is not a text file, so it cannot be a field value.`,
      {
        hint: 'Pass a text file (.txt, .md, .json), or the value itself.',
      }
    );
  if (text.length > REVIEW_VALUE_MAX_CHARS)
    throw new CliError(
      'invalid_value',
      `${source} holds ${text.length} characters; a review field takes at most ${REVIEW_VALUE_MAX_CHARS}.`,
      { hint: 'Check that the path names the value you meant, not a whole document.' }
    );
  return text;
}

/** The longest value `reviews set` reads from a file or stdin (1 MB of text). */
const REVIEW_VALUE_MAX_CHARS = 1_000_000;

export async function setReviewField(ctx: HandlerContext): Promise<void> {
  const rc = await resolveContext(ctx, { preferProject: true });
  const id = String(ctx.args.task);
  const task = await fetchTask(rc.client, id);
  const path = fieldPointer(String(ctx.args.path));
  const fields = reviewFields(task);
  const field = fields.find((d) => d.path === path);
  if (!field) {
    const paths = fields.map((d) => d.path);
    throw new CliError('not_found', `Review task ${id} has no field ${path}.`, {
      hint: paths.length
        ? `Its fields are: ${paths.join(', ')}.`
        : 'This task has no fields to set: see `eigenpal reviews get`.',
      next: [`eigenpal reviews get ${id}`],
    });
  }
  const value = typedValue(
    reviewValueText(String(ctx.args.value)),
    ctx.flags.jsonValue === true,
    field
  );
  const confirmed = ctx.flags.draft !== true;
  const after = (await rc.client.put(taskPath(id, '/fields'), {
    path,
    value,
    expectedVersion: task.version,
    idempotencyKey: newIdempotencyKey(),
    confirmed,
  })) as ReviewTaskDetail;
  const changed = field.currentValue !== value || (field.confirmedAt !== null) !== confirmed;
  const record = {
    id: after.id,
    field: { path, value, confirmed },
    fields: { confirmed: after.confirmedCount, required: after.requiredCount },
    status: after.status,
    version: after.version,
    url: taskUrl(rc.baseUrl, after),
  };
  const ready = after.confirmedCount >= after.requiredCount;
  emitChange(record, {
    changed,
    message: `${path} is ${display(value)}${confirmed ? '' : ' (draft, not confirmed)'}. ${after.confirmedCount} of ${after.requiredCount} required fields confirmed.`,
    url: record.url,
    next: ready ? [`eigenpal reviews approve ${id}`] : [`eigenpal reviews get ${id}`],
  });
}

async function decide(ctx: HandlerContext, decision: 'approve' | 'reject'): Promise<void> {
  const rc = await resolveContext(ctx, { preferProject: true });
  const id = String(ctx.args.task);
  const task = await fetchTask(rc.client, id);
  if (task.status !== 'pending')
    throw new CliError('conflict', `Review task ${id} is already ${task.status}.`, {
      hint: 'Nothing to decide. See it with `eigenpal reviews get`.',
      next: [`eigenpal reviews get ${id}`],
    });
  const given = typeof ctx.flags.reason === 'string' ? readValue(ctx.flags.reason).trim() : '';
  const reason = given || 'Rejected with the EigenPal CLI.';
  const unconfirmed = reviewFields(task)
    .filter((d) => d.required && d.confirmedAt === null)
    .map((d) => d.path);
  const verb = decision === 'approve' ? 'Approve' : 'Reject';
  const plan = {
    summary: `${verb} review task ${id} of ${task.automationName}${task.runId ? ` (run ${task.runId})` : ''}`,
    task: id,
    run: task.runId,
    automation: task.automationName,
    confirmed: task.confirmedCount,
    required: task.requiredCount,
    ...(decision === 'approve' ? { unconfirmed } : { reason }),
  };
  if (!(await confirm(ctx, plan))) return;
  let after: ReviewTaskDetail;
  try {
    after = (await rc.client.post(
      taskPath(id, `/${decision}`),
      decision === 'approve'
        ? { expectedVersion: task.version }
        : { reason, expectedVersion: task.version, idempotencyKey: newIdempotencyKey() }
    )) as ReviewTaskDetail;
  } catch (err) {
    // The server refuses an approval while a required field is unconfirmed: name them.
    if (
      decision === 'approve' &&
      unconfirmed.length > 0 &&
      (err as { status?: number }).status === 409
    )
      throw new CliError(
        'conflict',
        `Review task ${id} has ${unconfirmed.length} required ${unconfirmed.length === 1 ? 'field' : 'fields'} not confirmed yet: ${unconfirmed.join(', ')}.`,
        {
          hint: `Confirm each with its value (\`eigenpal reviews set ${id} <path> <value>\`), then approve again.`,
          next: [`eigenpal reviews get ${id}`],
        }
      );
    throw err;
  }
  const record = {
    id: after.id,
    status: after.status,
    run: after.runId,
    automation: after.automationName,
    ...(decision === 'reject' ? { reason } : {}),
    url: taskUrl(rc.baseUrl, after),
  };
  emitChange(record, {
    changed: true,
    message:
      decision === 'approve'
        ? `Approved ${id}${after.runId ? `; run ${after.runId} continues` : ''}.`
        : `Rejected ${id}${after.runId ? `; run ${after.runId} ends as failed` : ''}.`,
    url: record.url,
    next: after.runId
      ? [`eigenpal runs get ${after.runId}${decision === 'approve' ? ' --wait' : ''}`]
      : [`eigenpal reviews get ${id}`],
  });
}

export const approveReview = (ctx: HandlerContext) => decide(ctx, 'approve');
export const rejectReview = (ctx: HandlerContext) => decide(ctx, 'reject');

export async function downloadReviewFile(ctx: HandlerContext): Promise<void> {
  const rc = await resolveContext(ctx, { preferProject: true });
  const id = String(ctx.args.task);
  const wanted = String(ctx.args.file);
  const task = await fetchTask(rc.client, id);
  const files = task.files ?? [];
  const file =
    files.find((f) => f.fileId === wanted) ??
    files.find((f) => f.filename === wanted || f.artifactPath === wanted) ??
    files.find((f) => f.fieldName === wanted);
  if (!file)
    throw new CliError('not_found', `Review task ${id} has no file "${wanted}".`, {
      hint: files.length
        ? `Its files are: ${files.map((f) => f.filename).join(', ')}.`
        : 'This task has no files.',
      next: [`eigenpal reviews get ${id}`],
    });
  const res = await rc.client.getStream(
    taskPath(id, `/files/${encodeURIComponent(file.fileId)}/content`)
  );
  const bytes = Buffer.from(await res.arrayBuffer());
  const out = typeof ctx.flags.out === 'string' ? ctx.flags.out : undefined;
  const savedTo = writeDownload(bytes, out, file.filename);
  if (savedTo === null) return;
  emit(
    { id, files: [{ path: file.filename, bytes: bytes.byteLength, savedTo }] },
    () => `✓ Wrote ${savedTo} (${bytes.byteLength} bytes).`
  );
}
