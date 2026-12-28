/** Handlers of `runs list|get|logs|download|evidence|cancel|rerun|compare`. */
import { parseWorkflowVersionSelector, versionSelectorProblem } from '@eigenpal/types';
import { parseEvidenceArtifactId, sha256Hex } from '@eigenpal/types/document-envelope/evidence';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import {
  CliError,
  confirm,
  cursorSource,
  emit,
  emitChange,
  emitContent,
  emitList,
  emitRecord,
  emitStarted,
  isJson,
  paginate,
  parseDuration,
  progress,
  resolveContext,
  setExitCode,
  timeoutOf,
  type HandlerContext,
  type ResolvedContext,
} from '../../../kernel';
import { writeStdout } from '../../../kernel/output';
import { ApiError, type ApiClient } from '../../../lib/client';
import { readRunEvents } from '../../../lib/event-reader';
import { assertOutputRead } from '../../../lib/experiment-compare';
import { resolveLocalAutomation } from '../../../lib/local-automations';
import { triedTimes, type RunEvent } from '../../../lib/run-events';
import { automationRowsByName, writeDownload } from '../../org/lib/common';
import {
  finish,
  followRun,
  getRun,
  projectRepo,
  runFollowedEnough,
  runSettled,
  startedId,
} from './start';
import {
  FINAL_STATES,
  renderRun,
  renderRunSteps,
  runListItem,
  runNext,
  runState,
  runView,
  runWaitInfo,
  shortMessage,
  stepModels,
  stepRows,
  stepView,
  waitedRunIds,
  type RunContext,
} from './view';

type Obj = Record<string, unknown>;

function viewContext(resolved: ResolvedContext): RunContext {
  return {
    baseUrl: resolved.baseUrl,
    project: resolved.project?.slug ?? resolved.project?.ref ?? null,
  };
}

/** `2h`, `7d` (ago) or an ISO date, as an ISO timestamp. */
export function sinceDate(value: string, flag: string, now = Date.now()): string {
  if (/^\d+(\.\d+)?(ms|s|m|h|d)$/.test(value.trim()))
    return new Date(now - parseDuration(value)).toISOString();
  return isoDate(value, flag);
}

function isoDate(value: string, flag: string): string {
  const time = Date.parse(value);
  if (Number.isNaN(time))
    throw new CliError('invalid_value', `${flag} ${value} is not a date.`, {
      hint: `Write an ISO date like 2026-11-28 or 2026-11-28T09:00:00Z${flag === '--since' ? ', or a duration like 2h or 7d' : ''}.`,
    });
  return new Date(time).toISOString();
}

function runArg(ctx: HandlerContext, name = 'run'): string {
  return String(ctx.args[name]);
}

async function list(ctx: HandlerContext): Promise<void> {
  const resolved = await resolveContext(ctx, { preferProject: true });
  const f = ctx.flags;
  const params: Record<string, string | string[]> = {};
  if (resolved.project) params.project = resolved.project.ref;
  // The server filters by the automation's name, within the project; in a project it also lists
  // your draft runs of that name. The lookup first says plainly that there is no such automation.
  if (typeof f.automation === 'string') {
    // An automation of this clone that was never released has only draft runs.
    const local = await localAutomationName(resolved, f.automation);
    const rows = await automationRowsByName(
      resolved.client,
      f.automation,
      resolved.project?.ref ?? null
    ).catch((err: unknown) => {
      if (local && err instanceof CliError && err.code === 'not_found') return [];
      throw err;
    });
    params.automation = local ?? rows[0]?.name ?? f.automation.split('/').at(-1)!;
    if (!params.project && rows[0]?.project) params.project = rows[0].project.id;
  }
  if (typeof f.status === 'string') params.state = f.status;
  if (typeof f.kind === 'string') params.kind = f.kind;
  // Runs another run started show under it (`runs get`), unless the list is about some automation or experiment.
  if (
    typeof f.automation !== 'string' &&
    typeof f.experiment !== 'string' &&
    typeof f.example !== 'string'
  )
    params.parent = 'none';
  if (typeof f.since === 'string') params.createdAfter = sinceDate(f.since, '--since');
  if (typeof f.until === 'string') params.createdBefore = isoDate(f.until, '--until');
  // Runs with any of the tags.
  const tags = (f.tag as string[] | undefined) ?? [];
  if (tags.length) params.tag = tags;
  if (typeof f.experiment === 'string') params.batchId = f.experiment;
  if (typeof f.example === 'string') {
    params.example = f.example;
    params.experiments = 'true';
    // A pull request check's evals that a merge stopped are left out unless --all asks for everything.
    if (f.all === true) params.includeMerged = 'true';
  }
  const view = viewContext(resolved);
  const page = await paginate(
    ctx,
    cursorSource(async ({ limit, cursor }) => {
      const body = (await resolved.client.get('/v1/runs', {
        ...params,
        limit: String(limit),
        ...(cursor ? { cursor } : {}),
      })) as { data?: Obj[]; nextCursor?: string | null };
      return {
        items: (body.data ?? []).map((run) => runListItem(run, view)),
        nextCursor: body.nextCursor ?? null,
      };
    })
  );
  await nameFailedSteps(resolved.client, page.items);
  emitList(page, {
    noun: 'runs',
    columns: [
      { key: 'id', header: 'RUN' },
      // No project named: the rows come from every project you can open, so each says which.
      ...(resolved.project ? [] : [{ key: 'project', header: 'PROJECT' }]),
      { key: 'automation', header: 'AUTOMATION' },
      { key: 'source', header: 'SOURCE' },
      // What started it: an eval's runs say `eval`, so they never pass for production runs.
      { key: 'trigger', header: 'TRIGGER', format: (v) => (typeof v === 'string' ? v : '-') },
      { key: 'status', header: 'STATUS' },
      // The time the list is sorted by, so the column reads newest first.
      { key: 'createdAt', header: 'CREATED' },
      {
        key: 'durationMs',
        header: 'TOOK',
        align: 'right',
        format: (v) => (typeof v === 'number' ? `${(v / 1000).toFixed(1)}s` : '-'),
      },
      {
        key: 'error',
        header: 'FAILED AT',
        format: (v) => {
          const error = v as {
            step: string | null;
            code: string | null;
            message: string | null;
            reason: string | null;
          } | null;
          if (!error) return '';
          const where = error.step ?? error.code ?? 'failed';
          // The message often names the step already ("Step x failed: ...", "x: ..."): say it once.
          let why = error.reason ?? error.message?.replace(/^Step \S+ failed: /, '') ?? null;
          if (why?.startsWith(`${where}: `)) why = why.slice(where.length + 2);
          return why ? `${where}: ${why.length > 60 ? `${why.slice(0, 57)}...` : why}` : where;
        },
      },
    ],
  });
}

/** The name of a local automation of this clone (`finance/payment-review` or `payment-review`), or null. */
export async function localAutomationName(
  resolved: ResolvedContext,
  name: string
): Promise<string | null> {
  if (!resolved.project) return null;
  const repo = await projectRepo(resolved).catch(() => undefined);
  const local = repo ? resolveLocalAutomation(repo, name) : undefined;
  return local ? local.name : null;
}

/** How many failed runs of one page `runs list` asks for their failed step. */
const FAILED_STEP_LOOKUPS = 30;

/**
 * The list route does not say which step failed: read it from each failed
 * run's steps (at most {@link FAILED_STEP_LOOKUPS}, five at a time). A lookup
 * that fails leaves the step null.
 */
async function nameFailedSteps(client: ApiClient, items: Obj[]): Promise<void> {
  const open = items
    .filter((item) => item.status === 'failed' && item.error && !(item.error as Obj).step)
    .slice(0, FAILED_STEP_LOOKUPS);
  for (let i = 0; i < open.length; i += 5)
    await Promise.all(
      open.slice(i, i + 5).map(async (item) => {
        try {
          const run = await getRun(client, String(item.id));
          const failed = stepRows(run).find((step) => step.state === 'failed');
          const name = failed ? failed.name : null;
          if (typeof name !== 'string') return;
          const error = item.error as Obj;
          error.step = name;
          if (typeof failed!.error === 'string' && failed!.error)
            error.message = shortMessage(`Step ${name} failed: ${failed!.error}`);
        } catch {
          // The step stays unknown; `runs get <run>` shows it.
        }
      })
    );
}

/** A step's full input and output (`GET /v1/runs/{id}/steps/{step}`). */
async function hydrate(client: ApiClient, runId: string, step: Obj): Promise<Obj> {
  if (typeof step.id !== 'string') return step;
  const full = (await client.get(
    `/v1/runs/${encodeURIComponent(runId)}/steps/${encodeURIComponent(step.id)}`
  )) as Obj;
  return { ...step, ...full };
}

function findStep(run: Obj, name: string, id: string): Obj {
  const rows = stepRows(run);
  const step = rows.find((row) => row.name === name);
  if (step) return step;
  if (run.kind === 'agent')
    throw new CliError('usage', `${id} is an agent run; agent runs have no steps.`, {
      hint: `See the run with \`eigenpal runs get ${id} --full\`.`,
    });
  const names = [...new Set(rows.map((row) => String(row.name ?? '')))];
  throw new CliError('not_found', `Run ${id} has no step ${name}.`, {
    hint: names.length ? `Its steps are: ${names.join(', ')}.` : 'The run has no steps yet.',
  });
}

/**
 * A failed run's error names the model and provider of its failed step, read
 * from that step (one request). A lookup that fails leaves them null.
 */
export async function failedStepModel(
  client: ApiClient,
  run: Obj,
  record: Obj,
  hydrated: Obj[] = []
): Promise<void> {
  const error = record.error as Obj | null;
  if (!error || record.status !== 'failed' || typeof error.step !== 'string') return;
  const row = stepRows(run).find((step) => step.name === error.step);
  if (!row) return;
  try {
    const step =
      hydrated.find((s) => s.id === row.id) ?? (await hydrate(client, String(record.id), row));
    const used = stepModels(step).at(-1);
    if (used) {
      error.model = used.model;
      error.provider = used.provider;
      if (error.upstream) (error.upstream as Obj).provider = used.provider;
    }
  } catch {
    // Unknown stays null; `runs get <run> --step <name>` shows the step.
  }
}

/** Whether each run a waiting run waits for is queued, running or done (at most 5 read). */
async function waitedRunStates(
  client: ApiClient,
  run: Obj
): Promise<Record<string, string> | undefined> {
  if (runState(run) !== 'waiting') return undefined;
  const states: Record<string, string> = {};
  for (const id of waitedRunIds(runWaitInfo(run)).slice(0, 5)) {
    const child = await getRun(client, id).catch(() => null);
    if (child) states[id] = runState(child);
  }
  return states;
}

async function get(ctx: HandlerContext): Promise<void> {
  const resolved = await resolveContext(ctx, { preferProject: true });
  const id = runArg(ctx);
  // The run's input too: which case ran is read from the record, not guessed from its output.
  const expand = 'steps,input';
  let run = await getRun(resolved.client, id, expand);
  let timedOut = false;
  if (ctx.flags.wait === true && !(await runFollowedEnough(resolved.client, run))) {
    const followed = await followRun(resolved.client, id, { timeoutMs: timeoutOf(ctx) });
    timedOut = followed.timedOut;
    run = await getRun(resolved.client, id, expand);
  }
  let steps;
  const full: Obj[] = [];
  // Each named step once, in the order given; every name is checked before any is read.
  const named = [...new Set(stringList(ctx.flags.step))];
  if (named.length > 0) {
    const rows = named.map((name) => findStep(run, name, id));
    for (const row of rows) full.push(await hydrate(resolved.client, id, row));
    steps = full.map((step) => stepView(step, true, id));
  } else if (ctx.flags.full === true) {
    for (const row of stepRows(run)) full.push(await hydrate(resolved.client, id, row));
    steps = full.map((step) => stepView(step, true, id));
  }
  const childStates = await waitedRunStates(resolved.client, run);
  const record = runView(run, { ...viewContext(resolved), childStates }, { steps });
  await failedStepModel(resolved.client, run, record, full);
  if (ctx.flags.wait === true) return finish(record, { jsonl: false, timedOut });
  emitStarted(record, {
    next: runNext(record),
    // With --step a person asked for those steps: they are shown, not the whole run around them.
    human: named.length > 0 ? renderRunSteps : renderRun,
  });
}

/** A flag that may be given more than once, as a list. */
function stringList(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/** The time of day in UTC, marked as such (`14:02:07Z`), so it never reads as local time. */
function clock(timestamp: string): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return timestamp;
  return `${date.toISOString().slice(11, 19)}Z`;
}

/** One event as plain log lines (no colors), or nothing for lifecycle events. */
export function logLines(event: RunEvent): string[] {
  const meta = event.metadata ?? {};
  const step = typeof meta.step === 'string' ? meta.step : '';
  const at = clock(event.timestamp);
  const ms = typeof meta.durationMs === 'number' ? ` ${Math.round(meta.durationMs)}ms` : '';
  const tried = triedTimes(meta.attempt, ', ');
  // The run an invoke step started: `eigenpal runs logs <it>` shows what happened inside.
  const child = typeof meta.childRunId === 'string' ? ` (run ${meta.childRunId})` : '';
  switch (event.type) {
    case 'step.started':
      return [`${at} ▸ ${step}${meta.stepType ? ` (${String(meta.stepType)})` : ''}`];
    case 'step.success':
      return [`${at} ✓ ${step}${ms}${tried}${child}`];
    case 'step.failure':
      return [
        `${at} ✗ ${step}${ms}${tried}${child}`,
        ...(event.message ?? '')
          .split('\n')
          .filter(Boolean)
          .map((l) => `    ${l}`),
      ];
    case 'step.skipped':
      return [`${at} - ${step} skipped${event.message ? `: ${event.message}` : ''}`];
    case 'step.output':
      return (event.message ?? '')
        .replace(/\n$/, '')
        .split('\n')
        .map((l) => `${at}   │ ${l}`);
    case 'agent.turn':
      return (event.message ?? '').split('\n').map((l) => `${at}   ${l}`);
    default: {
      // The last event says how the run ended (`failed: <error>`); a long error keeps its lines.
      const label = step ? `${event.type} ${step}` : event.type;
      const [first, ...rest] = (event.message ?? '').split('\n').filter(Boolean);
      return first
        ? [`${at} ${label}: ${first}`, ...rest.map((l) => `    ${l}`)]
        : [`${at} ${label}`];
    }
  }
}

async function logs(ctx: HandlerContext): Promise<void> {
  const resolved = await resolveContext(ctx, { preferProject: true });
  const id = runArg(ctx);
  const client = resolved.client;
  const run = await getRun(client, id);
  if (typeof ctx.flags.out === 'string') {
    const trace = (await client.get(`/v1/runs/${encodeURIComponent(id)}/trace`)) as {
      data?: unknown[];
    };
    const events = Array.isArray(trace?.data) ? trace.data : [];
    const text = events.map((e) => JSON.stringify(e)).join('\n') + (events.length ? '\n' : '');
    if (ctx.flags.out === '-') return emitContent(text, { run: id, events });
    const path = resolve(ctx.flags.out);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
    return emitContent(`Wrote ${events.length} trace events of ${id} to ${ctx.flags.out}\n`, {
      run: id,
      out: path,
      events: events.length,
    });
  }
  const events = readRunEvents(client, id);
  const lines: string[] = [];
  // Followed on a terminal or piped without --json: lines go out as they arrive.
  const stream = ctx.flags.follow === true && !(isJson() && ctx.global.json === true);
  const take = async (unseen: AsyncIterable<RunEvent>) => {
    for await (const event of unseen) {
      const next = logLines(event);
      lines.push(...next);
      if (stream && next.length) writeStdout(`${next.join('\n')}\n`);
    }
  };
  await take(events.all());
  let current = run;
  if (ctx.flags.follow === true) {
    const deadline = Date.now() + timeoutOf(ctx);
    while (!runSettled(current) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 2000));
      current = await getRun(client, id, 'steps');
      await take(runSettled(current) ? events.all() : events.recent());
    }
  }
  if (stream) {
    if (lines.length === 0) progress(`No log lines for ${id} yet.`);
    return;
  }
  emitContent(lines.length ? `${lines.join('\n')}\n` : '', {
    run: id,
    status: runState(current),
    lines,
  });
}

/** `output/offer/offer.docx` and `offer/offer.docx` name the same file; never a path outside. */
function safeRelative(path: string): string {
  const rel = path.replace(/^output\//, '');
  if (!rel || isAbsolute(rel) || rel.split(/[\\/]/).some((part) => part === '..' || part === ''))
    throw new CliError('invalid_value', `The file path ${path} is not safe to write.`, {
      hint: 'Download files by the paths `eigenpal runs get <run>` lists.',
    });
  return rel;
}

/**
 * The input file `want` names: its stored path, or the name it was uploaded with (a stored input is
 * `input/<field>/file_<id>-<name>`), when exactly one file of that folder has that name.
 */
function inputFile(inputs: Obj[], want: string): Obj | undefined {
  const exact = inputs.find((a) => a.path === want);
  if (exact) return exact;
  const slash = want.lastIndexOf('/');
  const folder = want.slice(0, slash + 1);
  const name = want.slice(slash + 1);
  const named = inputs.filter((a) => {
    const path = String(a.path);
    return (
      path.startsWith(folder) &&
      /^file_[A-Za-z0-9]+-(.+)$/.exec(path.slice(folder.length))?.[1] === name
    );
  });
  return named.length === 1 ? named[0] : undefined;
}

async function evidence(ctx: HandlerContext): Promise<void> {
  const id = runArg(ctx);
  const artifactId = String(ctx.flags.artifactId);
  const ref = parseEvidenceArtifactId(artifactId);
  const digest = typeof ctx.flags.sha256 === 'string' ? ctx.flags.sha256 : undefined;
  if (!ref || ref.runId !== id) {
    throw new CliError('invalid_value', 'Use the artifactId of evidence belonging to this run.', {
      next: [`eigenpal runs get ${id}`],
    });
  }
  if (digest !== undefined ? !/^[a-f0-9]{64}$/.test(digest) : ref.artifact !== 'rendered-pdf') {
    throw new CliError(
      'invalid_value',
      'Pass --sha256 with the digest from the evidence reference.',
      { next: [`eigenpal runs get ${id}`] }
    );
  }
  const { client } = await resolveContext(ctx, { preferProject: true });
  const query = new URLSearchParams({ artifactId });
  if (digest) query.set('sha256', digest);
  const response = await client.getStream(`/v1/runs/${encodeURIComponent(id)}/evidence?${query}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const sha256 = sha256Hex(bytes);
  const reported = response.headers.get('x-checksum-sha256');
  if ((digest && sha256 !== digest) || (reported && sha256 !== reported)) {
    throw new CliError(
      'conflict',
      'The downloaded evidence has a different digest. No file was written.',
      { next: [`eigenpal runs get ${id}`] }
    );
  }
  const path = ref.artifact === 'rendered-pdf' ? 'rendered.pdf' : ref.artifact + '.json';
  const savedTo = writeDownload(
    bytes,
    typeof ctx.flags.out === 'string' ? ctx.flags.out : undefined,
    path
  );
  if (savedTo !== null)
    emit(
      { id, files: [{ path, bytes: bytes.byteLength, savedTo, sha256 }] },
      () => `✓ Wrote ${savedTo} (${bytes.byteLength} bytes).`
    );
}

async function download(ctx: HandlerContext): Promise<void> {
  const resolved = await resolveContext(ctx, { preferProject: true });
  const id = runArg(ctx);
  const client = resolved.client;
  await getRun(client, id, 'steps');
  const body = (await client.get(`/v1/runs/${encodeURIComponent(id)}/artifacts`)) as {
    data?: Obj[];
  };
  const outputs = (body.data ?? []).filter(
    (a) =>
      typeof a.path === 'string' && (a.role === 'output' || String(a.path).startsWith('output/'))
  );
  // The files the run was started with, named in its input as {"$file": "input/<path>"}: downloaded by that
  // path, they land where the reference points (runs/<run>/input/...), as in a dataset example's folder.
  const inputs = (body.data ?? []).filter(
    (a) => typeof a.path === 'string' && (a.role === 'input' || String(a.path).startsWith('input/'))
  );
  const wanted = (ctx.args.path as string[] | undefined) ?? [];
  const selected = wanted.length
    ? wanted.map((want) => {
        const match =
          outputs.find((a) => a.path === want || a.path === `output/${want}` || a.name === want) ??
          (want.startsWith('input/') ? inputFile(inputs, want) : undefined);
        if (match) return match;
        if (want.startsWith('input/'))
          throw new CliError('not_found', `Run ${id} has no input file ${want}.`, {
            hint: inputs.length
              ? `Its input files are: ${inputs.map((a) => String(a.path)).join(', ')}.`
              : 'The run has no input files.',
            next: [`eigenpal runs get ${id}`],
          });
        throw new CliError('not_found', `Run ${id} has no output file ${want}.`, {
          hint: outputs.length
            ? `Its files are: ${outputs.map((a) => String(a.path).replace(/^output\//, '')).join(', ')}.`
            : `The run has no output files.${inputs.length ? ` Its input files are: ${inputs.map((a) => String(a.path)).join(', ')}.` : ''}`,
          next: [`eigenpal runs get ${id}`],
        });
      })
    : outputs;
  const out = typeof ctx.flags.out === 'string' ? ctx.flags.out : join('runs', id);
  const fetchFile = async (artifact: Obj) => {
    const encoded = String(artifact.path).split('/').map(encodeURIComponent).join('/');
    const response = await client.getStream(
      `/v1/runs/${encodeURIComponent(id)}/artifacts/${encoded}`
    );
    return Buffer.from(await response.arrayBuffer());
  };
  if (out === '-') {
    if (selected.length !== 1)
      throw new CliError('usage', '--out - writes one file to stdout.', {
        hint: `Name one file: eigenpal runs download ${id} <path> --out -`,
      });
    const bytes = await fetchFile(selected[0]!);
    // Content: the file's bytes as they are.
    process.stdout.write(bytes);
    return;
  }
  const files: Obj[] = [];
  for (const artifact of selected) {
    // An output file loses its output/ folder; an input file keeps input/, so the run's
    // {"$file": "input/..."} names the file it wrote.
    const rel = safeRelative(String(artifact.path));
    const bytes = await fetchFile(artifact);
    const target = resolve(out, rel);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
    files.push({ path: rel, bytes: bytes.byteLength, savedTo: target });
  }
  if (files.length === 0) progress(`Run ${id} has no output files.`);
  // The shape of every download: the record's id and the files written (absolute savedTo).
  emitRecord({ id, files });
}

async function cancel(ctx: HandlerContext): Promise<void> {
  const resolved = await resolveContext(ctx, { preferProject: true });
  const id = runArg(ctx);
  const client = resolved.client;
  const view = viewContext(resolved);
  const before = runView(await getRun(client, id), view);
  // Cancelled before: a cancel that was interrupted can have left runs open below it, and asking again stops them.
  if (before.status === 'cancelled') {
    const summary = `Stop what is still open below cancelled run ${id}`;
    if (!(await confirm(ctx, { summary, run: id }))) return;
    const answer = (await client.post(`/v1/runs/${encodeURIComponent(id)}/cancel`, {})) as Obj;
    const stopped = Number((answer.cancellation as Obj | undefined)?.stoppedRuns ?? 0);
    if (stopped > 0)
      return emitChange(before, {
        changed: true,
        message: `Run ${id} was already cancelled. Stopped ${stopped} ${stopped === 1 ? 'run' : 'runs'} below it that ${stopped === 1 ? 'was' : 'were'} still open.`,
        url: String(before.url),
      });
  }
  if (FINAL_STATES.has(String(before.status))) {
    return emitChange(before, {
      changed: false,
      message: `Run ${id} had already ended (${String(before.status)}). Nothing changed.`,
      url: String(before.url),
    });
  }
  const ok = await confirm(ctx, {
    summary: `Cancel run ${id} of ${String(before.automation ?? 'an automation')}`,
    run: id,
    automation: before.automation,
    status: before.status,
  });
  if (!ok) return;
  await client.post(`/v1/runs/${encodeURIComponent(id)}/cancel`, {});
  const after = runView(await getRun(client, id), view);
  const done = after.status === 'cancelled';
  emitChange(after, {
    changed: true,
    message: done
      ? `Run ${id} is cancelled.`
      : `Cancel requested; run ${id} stops within a few seconds, including a step that is still running.`,
    url: String(after.url),
    next: done ? [] : [`eigenpal runs get ${id} --wait`],
  });
}

async function rerun(ctx: HandlerContext): Promise<void> {
  const resolved = await resolveContext(ctx, { preferProject: true });
  const text = String(ctx.args.run ?? '').trim();
  const at = text.indexOf('@');
  const id = at > 0 ? text.slice(0, at) : runArg(ctx);
  const version = at > 0 ? text.slice(at + 1).trim() : '';
  if (at > 0 && version !== 'original' && !parseWorkflowVersionSelector(version))
    throw new CliError('invalid_value', versionSelectorProblem(version), {
      hint: 'Write <run>@live, <run>@original, <run>@1.8.0, <run>@^1 or <run>@<commit>.',
    });
  const client = resolved.client;
  let started: Obj;
  try {
    started = (await client.post(
      `/v1/runs/${encodeURIComponent(id)}/rerun${version ? `?version=${encodeURIComponent(version)}` : ''}`
    )) as Obj;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404)
      // The API says what is missing: the run, the version asked for, or the draft or preview it ran.
      throw new CliError('not_found', `Run ${id} was not rerun: ${err.message}`, {
        hint: 'See the runs with `eigenpal runs list` and the releases with `eigenpal releases list`.',
      });
    throw err;
  }
  const newId = startedId(started);
  const view = { ...viewContext(resolved), rerunOf: id };
  if (ctx.flags.wait === false) {
    const record = runView({ ...started, id: newId }, view);
    return finish(record, {
      jsonl: false,
      timedOut: false,
      next: [`eigenpal runs get ${newId} --wait`],
    });
  }
  const { run, timedOut } = await followRun(client, newId, { timeoutMs: timeoutOf(ctx) });
  const record = runView(timedOut ? run : await getRun(client, newId), view);
  finish(record, { jsonl: false, timedOut });
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;

function normalizeDates(value: unknown): unknown {
  if (typeof value === 'string') return ISO_DATE.test(value) ? '<date>' : value;
  if (Array.isArray(value)) return value.map(normalizeDates);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, normalizeDates(v)]));
  return value;
}

/** Leaf differences of two JSON values, at most `limit`. */
/** One difference between two compared records: the value in the other one (before) and in this one (after). */
export interface Difference {
  path: string;
  before: unknown;
  after: unknown;
}

export function jsonDifferences(
  before: unknown,
  after: unknown,
  path = '$',
  limit = 200
): Difference[] {
  if (Object.is(before, after)) return [];
  const isObject = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v);
  if (isObject(before) && isObject(after)) {
    const out: Difference[] = [];
    const a = before as Obj;
    const b = after as Obj;
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (out.length >= limit) break;
      out.push(
        ...jsonDifferences(a[key] ?? null, b[key] ?? null, `${path}.${key}`, limit - out.length)
      );
    }
    return out;
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    const out: Difference[] = [];
    for (let i = 0; i < Math.max(before.length, after.length) && out.length < limit; i++)
      out.push(
        ...jsonDifferences(before[i] ?? null, after[i] ?? null, `${path}[${i}]`, limit - out.length)
      );
    return out;
  }
  return [{ path, before: before ?? null, after: after ?? null }];
}

/**
 * `runs compare <run> <other-run>`: the other run is the one compared with, so its values are
 * `before` and this run's are `after` (the same shape as `experiments compare`).
 */
async function compare(ctx: HandlerContext): Promise<void> {
  const resolved = await resolveContext(ctx, { preferProject: true });
  const client = resolved.client;
  const afterId = runArg(ctx);
  const beforeId = runArg(ctx, 'otherRun');
  const [after, before] = await Promise.all([getRun(client, afterId), getRun(client, beforeId)]);
  let a: unknown;
  let b: unknown;
  const differences: Difference[] = [];
  const step = typeof ctx.flags.step === 'string' ? ctx.flags.step : null;
  if (step) {
    const [sa, sb] = await Promise.all([
      hydrate(client, beforeId, findStep(before, step, beforeId)),
      hydrate(client, afterId, findStep(after, step, afterId)),
    ]);
    if (stepView(sa).status !== stepView(sb).status)
      differences.push({
        path: `steps.${step}.status`,
        before: stepView(sa).status,
        after: stepView(sb).status,
      });
    a = sa.output ?? null;
    b = sb.output ?? null;
  } else {
    assertOutputRead(beforeId, before);
    assertOutputRead(afterId, after);
    if (runState(before) !== runState(after))
      differences.push({ path: 'status', before: runState(before), after: runState(after) });
    const byName = (run: Obj) => new Map(stepRows(run).map((s) => [String(s.name), s]));
    const la = byName(before);
    const lb = byName(after);
    for (const name of new Set([...la.keys(), ...lb.keys()])) {
      const x = la.get(name);
      const y = lb.get(name);
      const sx = x ? stepView(x).status : null;
      const sy = y ? stepView(y).status : null;
      if (sx !== sy) differences.push({ path: `steps.${name}.status`, before: sx, after: sy });
    }
    a = before.output ?? null;
    b = after.output ?? null;
  }
  if (ctx.flags.ignoreDates === true) {
    a = normalizeDates(a);
    b = normalizeDates(b);
  }
  differences.push(...jsonDifferences(a, b, step ? `steps.${step}.output` : 'output'));
  const record = {
    run: afterId,
    otherRun: beforeId,
    step,
    same: differences.length === 0,
    differences,
  };
  if (!record.same && ctx.flags.exitCode === true) setExitCode(1);
  emitRecord(record);
}

export const handlers = { list, get, logs, download, evidence, cancel, rerun, compare };
