/**
 * `eigenpal datasets reviews *` over today's dataset review request routes:
 * `/v1/automations/{id}/dataset-review-requests[/{review}[/items/{item}]]` and the organization
 * inbox `/v1/dataset-review-requests`. AGENTS.md "Dataset ground truth and reviews": a request
 * covers the whole dataset shape, `--focus` flags only uncertain leaf paths, a note attaches the
 * actual value or a question to a field and never replaces an expected value.
 *
 * A review is named by its id alone, but its routes live under its automation; the inbox tells
 * which (`findReview`). The corrections commit (`commit`, `branch`) is null until the server
 * names it (CLI_SPEC 12, S8).
 */
import {
  CliError,
  confirm,
  cursorSource,
  emitChange,
  emitList,
  emitStarted,
  paginate,
  readValue,
  resolveContext,
  timeoutOf,
  waitFor,
  type HandlerContext,
  type ResolvedContext,
} from '../../../kernel';
import { ApiError, type ApiClient } from '../../../lib/client';
import { studioUrl } from '../../../lib/studio-url';
import { resolveLiveTarget } from '../../runs/lib/start';

type Obj = Record<string, unknown>;

const reviewsPath = (automation: string, review?: string) =>
  `/v1/automations/${encodeURIComponent(automation)}/dataset-review-requests${review ? `/${encodeURIComponent(review)}` : ''}`;

const projectOf = (r: ResolvedContext) => r.project?.slug ?? r.project?.ref ?? null;

export function reviewUrl(resolved: ResolvedContext, id: string): string {
  return studioUrl(resolved.baseUrl, projectOf(resolved), `/reviews/dsr/${encodeURIComponent(id)}`);
}

const OPEN = ['draft', 'open', 'paused'];
const CLOSED = ['closed', 'cancelled'];

// ------------------------------------------------------------------------------------------------
// Flags

export interface Note {
  exampleName: string;
  comment?: string;
  fields?: Array<{ path: string; comment: string }>;
}

/** `--note <example>[:<path>]=<text>`: a note on an example, or on one field of it. */
export function parseNote(raw: string): { example: string; path: string | null; text: string } {
  const eq = raw.indexOf('=');
  const left = eq < 0 ? '' : raw.slice(0, eq);
  const text = eq < 0 ? '' : raw.slice(eq + 1).trim();
  const colon = left.indexOf(':');
  const example = (colon < 0 ? left : left.slice(0, colon)).trim();
  const path = colon < 0 ? null : left.slice(colon + 1).trim();
  if (!example || !text || path === '')
    throw new CliError('usage', `--note "${raw}" is not <example>[:<path>]=<text>.`, {
      hint: 'Write --note "eur-invoice=Check the scan" for the example, or --note "eur-invoice:total=The run said 1250.00" for one field.',
    });
  return { example, path, text };
}

export function mergeNotes(notes: ReadonlyArray<ReturnType<typeof parseNote>>): Note[] {
  const byName = new Map<string, Note>();
  for (const note of notes) {
    const current = byName.get(note.example) ?? { exampleName: note.example };
    if (note.path === null)
      current.comment = current.comment ? `${current.comment}\n${note.text}` : note.text;
    else current.fields = [...(current.fields ?? []), { path: note.path, comment: note.text }];
    byName.set(note.example, current);
  }
  return [...byName.values()];
}

/** The body of `POST .../dataset-review-requests` from the command line. Exported for tests. */
export function createBody(input: {
  automation: string;
  examples: string[];
  title?: string;
  instructions?: string;
  focus: string[];
  focusReason?: string;
  ignore: string[];
  notes: string[];
}): Obj {
  const focus = [...new Set(input.focus.map((p) => p.trim()).filter(Boolean))];
  if (input.focusReason !== undefined && focus.length === 0)
    throw new CliError('usage', '--focus-reason needs at least one --focus path.', {
      hint: 'Name the uncertain leaf fields with --focus, for example --focus total --focus-reason "OCR misread".',
    });
  const reason = input.focusReason?.trim() || null;
  const notes = mergeNotes(input.notes.map(parseNote));
  const outside = notes.filter((n) => !input.examples.includes(n.exampleName));
  if (outside.length)
    throw new CliError(
      'usage',
      `--note names ${outside.map((n) => n.exampleName).join(', ')}, which ${outside.length === 1 ? 'is' : 'are'} not in the request.`,
      { hint: 'Add the example with --example, or fix the name in --note.' }
    );
  const body: Obj = {
    title: input.title?.trim() || `Review the dataset of ${input.automation}`,
    exampleNames: input.examples,
    status: 'open',
  };
  if (input.instructions !== undefined) body.instructions = input.instructions;
  if (focus.length) body.focusFields = focus.map((path) => ({ path, reason }));
  const ignored = [...new Set(input.ignore.map((p) => p.trim()).filter(Boolean))];
  if (ignored.length) body.ignoredFields = ignored;
  if (notes.length) body.itemNotes = notes;
  return body;
}

// ------------------------------------------------------------------------------------------------
// Views

function progressOf(value: unknown): Obj {
  const p = (value ?? {}) as Obj;
  const n = (k: string) => (typeof p[k] === 'number' ? (p[k] as number) : 0);
  return {
    total: n('total'),
    remaining: n('remaining'),
    approved: n('approved'),
    edited: n('edited'),
    removed: n('removed'),
    complete: p.complete === true,
  };
}

function compact(row: Obj, resolved: ResolvedContext): Obj {
  const id = String(row.id ?? '');
  return {
    id,
    title: row.title ?? null,
    automation: row.automationName ?? row.automationId ?? null,
    automationId: row.automationId ?? null,
    status: row.status ?? null,
    progress: progressOf(row.progress),
    examples: Array.isArray(row.exampleNames) ? row.exampleNames : [],
    createdAt: row.createdAt ?? null,
    url: reviewUrl(resolved, id),
  };
}

/** The whole review: focus, notes, each example's decisions, and where corrections are. */
export function reviewView(detail: Obj, resolved: ResolvedContext, automation: string | null): Obj {
  const id = String(detail.id ?? '');
  const items = Array.isArray(detail.items) ? (detail.items as Obj[]) : [];
  const events = Array.isArray(detail.events) ? (detail.events as Obj[]) : [];
  const exampleOfItem = new Map(items.map((i) => [String(i.id), String(i.exampleName ?? '')]));
  const notes = events
    .filter((e) => e.action === 'commented')
    .map((e) => {
      const summary = (e.diffSummary ?? {}) as Obj;
      return {
        id: e.id ?? null,
        example: e.itemId ? (exampleOfItem.get(String(e.itemId)) ?? null) : null,
        field: typeof summary.fieldPath === 'string' ? summary.fieldPath : null,
        text: typeof summary.comment === 'string' ? summary.comment : null,
        by: e.actorUserId ?? null,
        createdAt: e.createdAt ?? null,
      };
    });
  return {
    id,
    title: detail.title ?? null,
    automation: automation ?? detail.automationId ?? null,
    automationId: detail.automationId ?? null,
    status: detail.status ?? null,
    progress: progressOf(detail.progress),
    instructions: detail.instructions ?? null,
    focus: Array.isArray(detail.focusFields)
      ? (detail.focusFields as Obj[]).map((f) => ({
          path: f.path ?? null,
          reason: f.reason ?? null,
        }))
      : [],
    ignored: Array.isArray(detail.ignoredFields) ? detail.ignoredFields : [],
    examples: items.map((item) => ({
      name: item.exampleName ?? null,
      itemId: item.id ?? null,
      status: item.status ?? null,
      inputDrifted: item.inputDrifted === true,
      expected: item.snapshotExpectedJson ?? null,
      corrected: item.currentExpectedJson ?? null,
      fields: Object.entries((item.fieldDecisions ?? {}) as Record<string, Obj>).map(
        ([path, d]) => ({ path, decision: d.decision ?? null, comment: d.comment ?? null })
      ),
      files: Object.entries((item.fileDecisions ?? {}) as Record<string, Obj>).map(([path, d]) => ({
        path,
        decision: d.decision ?? null,
        comment: d.comment ?? null,
      })),
      notes: notes.filter((n) => n.example === item.exampleName),
      updatedAt: item.updatedAt ?? null,
    })),
    notes,
    commit: typeof detail.commit === 'string' ? detail.commit : null,
    branch: typeof detail.branch === 'string' ? detail.branch : null,
    createdAt: detail.createdAt ?? null,
    closedAt: detail.closedAt ?? null,
    url: reviewUrl(resolved, id),
  };
}

function renderReview(value: unknown): string {
  const v = value as Obj;
  const p = v.progress as Obj;
  const lines = [
    `${String(v.id)}  ${String(v.title ?? '')}`,
    `automation    ${String(v.automation)}`,
    `status        ${String(v.status)}`,
    `progress      ${p.complete ? 'complete' : `${String(p.remaining)} of ${String(p.total)} examples left`}`,
  ];
  const focus = v.focus as Obj[];
  if (focus.length)
    lines.push(
      `focus         ${focus.map((f) => (f.reason ? `${String(f.path)} (${String(f.reason)})` : String(f.path))).join(', ')}`
    );
  if ((v.ignored as string[]).length)
    lines.push(`ignored       ${(v.ignored as string[]).join(', ')}`);
  if (v.commit)
    lines.push(`corrections   ${String(v.commit)}${v.branch ? ` on ${String(v.branch)}` : ''}`);
  lines.push('', 'Examples');
  for (const e of v.examples as Obj[]) {
    const decided = (e.fields as Obj[]).map((f) => `${String(f.path)} ${String(f.decision)}`);
    lines.push(
      `  ${String(e.name)}  ${String(e.status)}${e.inputDrifted ? '  (input changed since)' : ''}${decided.length ? `  ${decided.join(', ')}` : ''}`
    );
    for (const n of e.notes as Obj[])
      lines.push(`    note${n.field ? ` on ${String(n.field)}` : ''}: ${String(n.text)}`);
  }
  lines.push('', String(v.url));
  return `${lines.join('\n')}\n`;
}

// ------------------------------------------------------------------------------------------------
// Lookups

async function automationTarget(client: ApiClient, name: string, project: string | null) {
  const { detail } = await resolveLiveTarget(client, name, project).catch((err: unknown) => {
    // A review is of a live automation's dataset: one that exists only on a branch is released first.
    if (err instanceof CliError && err.code === 'not_found')
      throw new CliError(
        'not_live',
        `${name} is not live${project ? ` in project ${project}` : ''} yet, and a dataset review is of what is live: its examples as the production branch holds them.`,
        {
          hint: `Release ${name} first (\`eigenpal release\` from your branch), then create the review. If it is live under another name, see \`eigenpal automations list --live\`.`,
          next: ['eigenpal release', 'eigenpal automations list --live'],
        }
      );
    throw err;
  });
  // The API names the automation by its bare name (in the client's project) or its id.
  const bare = String(detail.name ?? name);
  return { target: bare, id: String(detail.id ?? bare), name: bare };
}

/** Today a review is only reachable under its automation: find it in the organization's inbox. */
export async function findReview(client: ApiClient, reviewId: string): Promise<Obj> {
  let cursor: string | null = null;
  for (let page = 0; page < 100; page++) {
    const body = (await client.get('/v1/dataset-review-requests', {
      limit: '100',
      ...(cursor ? { cursor } : {}),
    })) as { data?: Obj[]; nextCursor?: string | null };
    const row = (body.data ?? []).find((r) => r.id === reviewId);
    if (row) return row;
    cursor = body.nextCursor ?? null;
    if (!cursor) break;
  }
  throw new CliError('not_found', `No dataset review ${reviewId} here.`, {
    hint: 'Check the id with `eigenpal datasets reviews list`.',
    next: ['eigenpal datasets reviews list'],
  });
}

async function loadReview(client: ApiClient, reviewId: string) {
  const row = await findReview(client, reviewId);
  const automationId = String(row.automationId);
  const detail = (await client.get(reviewsPath(automationId, reviewId))) as Obj;
  return { detail, automationId, automation: (row.automationName as string | undefined) ?? null };
}

async function serverExamples(client: ApiClient, target: string): Promise<string[]> {
  const names: string[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 100; page++) {
    const body = (await client.get(`/v1/automations/${encodeURIComponent(target)}/examples`, {
      limit: '100',
      ...(cursor ? { cursor } : {}),
    })) as { data?: Obj[]; nextCursor?: string | null };
    for (const r of body.data ?? []) if (typeof r.name === 'string') names.push(r.name);
    cursor = body.nextCursor ?? null;
    if (!cursor) break;
  }
  return names;
}

// ------------------------------------------------------------------------------------------------
// Handlers

export async function createReview(ctx: HandlerContext): Promise<void> {
  const resolved = await resolveContext(ctx, { preferProject: true });
  const { client } = resolved;
  const name = String(ctx.args.automation);
  const automation = await automationTarget(client, name, projectOf(resolved));
  const selected = (ctx.flags.example as string[]) ?? [];
  const examples = selected.length
    ? [...new Set(selected)]
    : await serverExamples(client, automation.target);
  if (examples.length === 0)
    throw new CliError('not_found', `${automation.name} has no dataset examples on the server.`, {
      hint: 'Commit and push the dataset folder, wait until the build is live, then ask for the review.',
      next: [`eigenpal automations get ${name}`],
    });
  const body = createBody({
    automation: automation.name,
    examples,
    title: ctx.flags.title as string | undefined,
    instructions:
      typeof ctx.flags.instructions === 'string' ? readValue(ctx.flags.instructions) : undefined,
    focus: (ctx.flags.focus as string[]) ?? [],
    focusReason:
      typeof ctx.flags.focusReason === 'string' ? readValue(ctx.flags.focusReason) : undefined,
    ignore: (ctx.flags.ignore as string[]) ?? [],
    notes: (ctx.flags.note as string[]) ?? [],
  });
  let created: Obj;
  try {
    created = (await client.post(reviewsPath(automation.target), body)) as Obj;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404)
      throw new CliError(
        'not_found',
        `${automation.name} has no example ${examples.join(', ')} on the server.`,
        {
          hint: 'The review snapshots what is live: commit and push new examples first.',
          next: [`eigenpal automations get ${name}`],
        }
      );
    throw err;
  }
  const view = reviewView(created, resolved, automation.name);
  emitChange(view, {
    changed: true,
    message: `Asked for a review of ${examples.length} example${examples.length === 1 ? '' : 's'} of ${automation.name}.`,
    url: String(view.url),
    next: [`eigenpal datasets reviews get ${String(view.id)} --wait`],
  });
}

export async function listDatasetReviews(ctx: HandlerContext): Promise<void> {
  const resolved = await resolveContext(ctx, { preferProject: true });
  const { client } = resolved;
  const status =
    ctx.flags.status === 'open'
      ? OPEN.join(',')
      : ctx.flags.status === 'closed'
        ? CLOSED.join(',')
        : undefined;
  const filter = typeof ctx.flags.automation === 'string' ? ctx.flags.automation : null;
  const automation = filter ? await automationTarget(client, filter, projectOf(resolved)) : null;
  const page = await paginate(
    ctx,
    cursorSource(async ({ limit, cursor }) => {
      const params: Record<string, string> = { limit: String(limit), ...(cursor && { cursor }) };
      if (status) params.status = status;
      const body = (await client.get(
        automation ? reviewsPath(automation.target) : '/v1/dataset-review-requests',
        params
      )) as { data?: Obj[]; nextCursor?: string | null };
      const rows = (body.data ?? []).map((r) =>
        compact(automation ? { ...r, automationName: automation.name } : r, resolved)
      );
      return { items: rows, nextCursor: body.nextCursor ?? null };
    })
  );
  emitList(page, {
    noun: 'dataset reviews',
    columns: [
      { key: 'id', header: 'REVIEW' },
      { key: 'automation', header: 'AUTOMATION' },
      { key: 'status', header: 'STATUS' },
      {
        key: 'progress',
        header: 'PROGRESS',
        format: (v) => {
          const p = v as Obj;
          return p.complete ? 'complete' : `${String(p.remaining)}/${String(p.total)} left`;
        },
      },
      { key: 'createdAt', header: 'CREATED' },
    ],
  });
}

const finished = (detail: Obj) =>
  CLOSED.includes(String(detail.status)) || (detail.progress as Obj | undefined)?.complete === true;

export async function getDatasetReview(ctx: HandlerContext): Promise<void> {
  const resolved = await resolveContext(ctx, { preferProject: true });
  const { client } = resolved;
  const reviewId = String(ctx.args.review);
  const first = await loadReview(client, reviewId);
  let detail = first.detail;
  let timedOut = false;
  if (ctx.flags.wait === true && !finished(detail)) {
    const result = await waitFor({
      poll: async () => (await client.get(reviewsPath(first.automationId, reviewId))) as Obj,
      done: finished,
      timeoutMs: timeoutOf(ctx),
      intervalMs: 10_000,
      describe: (d, ms) =>
        `${String((d.progress as Obj | undefined)?.remaining ?? '?')} examples left · ${Math.round(ms / 1000)}s`,
    });
    detail = result.value;
    timedOut = result.timedOut;
  }
  const view = reviewView(detail, resolved, first.automation);
  emitStarted(view, {
    timedOut,
    next: timedOut ? [`eigenpal datasets reviews get ${reviewId} --wait`] : nextAfterReview(view),
    human: renderReview,
  });
}

function nextAfterReview(view: Obj): string[] {
  const p = view.progress as Obj;
  if (CLOSED.includes(String(view.status))) return [];
  // Complete: reconcile the decisions into expected.json by hand, commit, then close.
  if (p.complete) return [`eigenpal datasets reviews close ${String(view.id)} --yes`];
  return [`eigenpal datasets reviews get ${String(view.id)} --wait`];
}

export async function commentDatasetReview(ctx: HandlerContext): Promise<void> {
  const resolved = await resolveContext(ctx, { preferProject: true });
  const { client } = resolved;
  const reviewId = String(ctx.args.review);
  const exampleName = String(ctx.args.example);
  const field =
    typeof ctx.flags.field === 'string' && ctx.flags.field.trim() ? ctx.flags.field.trim() : null;
  const text = readValue(String(ctx.flags.text ?? '')).trim();
  if (!text)
    throw new CliError('missing_argument', 'The comment is empty.', {
      hint: 'Pass the text with --text "..." or --text @file.md.',
    });
  const { automationId } = await loadReview(client, reviewId);
  const send = async () => {
    const detail = (await client.get(reviewsPath(automationId, reviewId))) as Obj;
    const item = ((detail.items ?? []) as Obj[]).find((i) => i.exampleName === exampleName);
    if (!item)
      throw new CliError('not_found', `Review ${reviewId} has no example ${exampleName}.`, {
        hint: `Its examples are listed by \`eigenpal datasets reviews get ${reviewId}\`.`,
        next: [`eigenpal datasets reviews get ${reviewId}`],
      });
    await client.patch(
      `${reviewsPath(automationId, reviewId)}/items/${encodeURIComponent(String(item.id))}`,
      {
        action: 'comment',
        comment: text,
        ...(field ? { fieldPath: field } : {}),
        expectedUpdatedAt: String(item.updatedAt),
      }
    );
    return item;
  };
  let item: Obj;
  try {
    item = await send();
  } catch (err) {
    // Someone else changed the example between the read and the write: read it again once.
    if (err instanceof ApiError && err.status === 409) item = await send();
    else throw err;
  }
  const events = (await client
    .get(`${reviewsPath(automationId, reviewId)}/events`)
    .catch(() => ({ data: [] }))) as { data?: Obj[] };
  const mine = (events.data ?? [])
    .filter((e) => e.action === 'commented' && e.itemId === item.id)
    .filter((e) => ((e.diffSummary ?? {}) as Obj).comment === text)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
  const record = {
    review: reviewId,
    example: exampleName,
    field,
    comment: { id: mine?.id ?? null, text, createdAt: mine?.createdAt ?? null },
    url: reviewUrl(resolved, reviewId),
  };
  emitChange(record, {
    changed: true,
    message: `Commented on ${exampleName}${field ? ` (${field})` : ''} in review ${reviewId}. The expected value is unchanged.`,
    url: record.url,
    next: [`eigenpal datasets reviews get ${reviewId}`],
  });
}

export async function closeDatasetReview(ctx: HandlerContext): Promise<void> {
  const resolved = await resolveContext(ctx, { preferProject: true });
  const { client } = resolved;
  const reviewId = String(ctx.args.review);
  const { detail, automationId, automation } = await loadReview(client, reviewId);
  const view = reviewView(detail, resolved, automation);
  if (CLOSED.includes(String(detail.status)))
    return emitChange(
      { id: reviewId, status: detail.status, url: view.url },
      { changed: false, message: `Review ${reviewId} is already ${String(detail.status)}.` }
    );
  const progress = view.progress as Obj;
  const ok = await confirm(ctx, {
    summary: `Close dataset review ${reviewId} of ${String(view.automation)}`,
    review: reviewId,
    automation: view.automation,
    status: detail.status,
    undecided: progress.remaining,
    note: 'Closing writes nothing to the dataset; reconcile decisions into the example folders and commit them yourself.',
  });
  if (!ok) return;
  const closed = (await client.patch(reviewsPath(automationId, reviewId), {
    status: 'closed',
  })) as Obj;
  emitChange(
    { id: reviewId, status: closed.status ?? 'closed', url: view.url },
    {
      changed: true,
      message: `Closed review ${reviewId}${Number(progress.remaining) > 0 ? ` with ${String(progress.remaining)} examples undecided` : ''}.`,
      url: String(view.url),
    }
  );
}
