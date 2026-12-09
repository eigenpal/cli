/** Handlers of `experiments list|get|compare|cancel`. */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import {
  CliError,
  confirm,
  cursorSource,
  emit,
  emitChange,
  emitContent,
  emitList,
  emitStarted,
  offsetSource,
  paginate,
  progress,
  resolveContext,
  setExitCode,
  timeoutOf,
  type HandlerContext,
  type ResolvedContext,
} from '../../../kernel';
import type { ApiClient } from '../../../lib/client';
import {
  buildBatchDiff,
  buildExperimentOutputDiff,
  fetchEvalResults,
  fetchExperimentOutputs,
  fetchExperimentRuns,
  outcomeChange,
} from '../../../lib/experiment-compare';
import { resolveLocalAutomation } from '../../../lib/local-automations';
import {
  automationName,
  experimentPath,
  followExperiment,
  loadExperiment,
  studioPathOf,
  withPendingRuns,
} from './experiments';
import { evaluatorFileOf, projectRepo, resolveLiveTarget } from './start';
import {
  addEvaluatorNext,
  evaluatorAverages,
  exampleName,
  expectedFailureLine,
  experimentFinal,
  experimentListItem,
  experimentView,
  FINAL_STATES,
  isFailedExample,
  isUngraded,
  nothingChecked,
  previewLabel,
  type ExperimentContext,
} from './view';

type Obj = Record<string, unknown>;

function base(resolved: ResolvedContext): { baseUrl: string; project: string | null } {
  return {
    baseUrl: resolved.baseUrl,
    project: resolved.project?.slug ?? resolved.project?.ref ?? null,
  };
}

/** Every experiment of one automation, newest first, as list items. */
async function automationExperiments(
  client: ApiClient,
  automation: Obj,
  ctx: ExperimentContext,
  limit: number,
  cursor: string | null,
  includeMerged = false
): Promise<{ items: Obj[]; nextCursor: string | null }> {
  const body = (await client.get(experimentPath(String(automation.id)), {
    limit: String(limit),
    ...(cursor ? { cursor } : {}),
    // A pull request check's evals that a merge stopped (the release scores the same content).
    ...(includeMerged ? { includeMerged: 'true' } : {}),
  })) as { data?: Obj[]; nextCursor?: string | null };
  return {
    items: (body.data ?? []).map((e) => experimentListItem(e, ctx)),
    nextCursor: body.nextCursor ?? null,
  };
}

/** The newest `count` experiments of one automation (fewer when it has fewer). */
async function newestExperiments(
  client: ApiClient,
  automation: Obj,
  ctx: ExperimentContext,
  count: number,
  includeMerged: boolean
): Promise<Obj[]> {
  const items: Obj[] = [];
  let cursor: string | null = null;
  do {
    const page: { items: Obj[]; nextCursor: string | null } = await automationExperiments(
      client,
      automation,
      ctx,
      Math.min(count - items.length, 500),
      cursor,
      includeMerged
    );
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor && items.length < count);
  return items;
}

/**
 * The automations your draft runs of a local automation ran under (a draft is an automation of its own,
 * named by the server): read from the experiments of the newest runs of that name in the project.
 */
async function draftAutomationIds(
  client: ApiClient,
  name: string,
  project: string
): Promise<string[]> {
  const body = (await client
    .get('/v1/runs', { automation: name, project, limit: '50' })
    .catch(() => ({}))) as { data?: Obj[] };
  const experiments = [
    ...new Set(
      (body.data ?? []).flatMap((run) => (typeof run.batchId === 'string' ? [run.batchId] : []))
    ),
  ].slice(0, 10);
  const ids = await Promise.all(
    experiments.map(async (id) => {
      const ref = (await client
        .get(`/v1/experiments/${encodeURIComponent(id)}`)
        .catch(() => null)) as Obj | null;
      return typeof ref?.automationId === 'string' && ref.automationId.startsWith('wf_')
        ? [ref.automationId]
        : [];
    })
  );
  return [...new Set(ids.flat())];
}

async function list(ctx: HandlerContext): Promise<void> {
  const resolved = await resolveContext(ctx, { needProject: true });
  const client = resolved.client;
  const b = base(resolved);
  let automations: Obj[];
  if (typeof ctx.flags.automation === 'string') {
    const name = ctx.flags.automation;
    // In a clone, `eval` of the local source made experiments of your draft of it: list those too.
    const repo = await projectRepo(resolved).catch(() => undefined);
    const local = repo ? resolveLocalAutomation(repo, name) : undefined;
    const live = await resolveLiveTarget(client, name, b.project).catch((err: unknown) => {
      if (local && err instanceof CliError && err.code === 'not_found') return null;
      throw err;
    });
    automations = live ? [live.detail] : [];
    // A live automation's list already holds its drafts and previews (labelled by `source`); a
    // workflow that was never live is reached through its drafts.
    if (local && !live)
      for (const id of await draftAutomationIds(client, local.name, resolved.project!.ref))
        automations.push({ id, type: 'workflow', name: local.name });
  } else {
    const body = (await client.get('/v1/automations', {
      project: resolved.project!.ref,
      limit: '100',
    })) as { data?: Obj[] };
    // Unnamed automations are the private drafts of local runs: a live automation's list holds them.
    automations = (body.data ?? []).filter((a) => typeof a.name === 'string' && a.name);
    // In a clone, a workflow that was never live has only drafts: list their experiments under its name.
    const repo = await projectRepo(resolved).catch(() => undefined);
    const live = new Set(automations.map((a) => String(a.name)));
    for (const local of repo?.automations ?? []) {
      if (local.kind !== 'workflow' || live.has(local.name)) continue;
      for (const id of await draftAutomationIds(client, local.name, resolved.project!.ref))
        automations.push({ id, type: 'workflow', name: local.name });
    }
  }
  const contexts = automations.map((automation) => ({
    automation,
    ctx: { ...b, automation: automationName(automation), studioPath: studioPathOf(automation) },
  }));
  const one = contexts.length === 1 ? contexts[0]! : null;
  // --all lists everything, also the pull request check evals a merge stopped (hidden by default).
  const includeMerged = ctx.flags.all === true;
  const page = await paginate(
    ctx,
    one
      ? cursorSource(({ limit, cursor }) =>
          automationExperiments(client, one.automation, one.ctx, limit, cursor, includeMerged)
        )
      : // Several automations: the newest `offset + limit` of each, merged.
        offsetSource(async ({ limit, offset }) => {
          const all: Obj[] = [];
          const seen = new Set<string>();
          let more = false;
          for (const each of contexts) {
            const got = await newestExperiments(
              client,
              each.automation,
              each.ctx,
              offset + limit + 1,
              includeMerged
            );
            if (got.length > offset + limit) more = true;
            // Two drafts of one new workflow share one list: show each experiment once.
            for (const item of got) {
              if (seen.has(String(item.id))) continue;
              seen.add(String(item.id));
              all.push(item);
            }
          }
          all.sort((x, y) => String(y.startedAt ?? '').localeCompare(String(x.startedAt ?? '')));
          return {
            items: all.slice(offset, offset + limit),
            hasMore: more || all.length > offset + limit,
          };
        })
  );
  emitList(page, {
    noun: 'experiments',
    columns: [
      { key: 'id', header: 'EXPERIMENT' },
      { key: 'automation', header: 'AUTOMATION' },
      { key: 'source', header: 'SOURCE' },
      { key: 'version', header: 'VERSION' },
      { key: 'status', header: 'STATUS' },
      { key: 'passed', header: 'PASSED', align: 'right' },
      { key: 'failed', header: 'FAILED', align: 'right' },
      { key: 'total', header: 'TOTAL', align: 'right' },
      {
        key: 'score',
        header: 'SCORE',
        align: 'right',
        format: (value) => (typeof value === 'number' ? `${Math.round(value * 100)}%` : '-'),
      },
      { key: 'startedAt', header: 'STARTED' },
    ],
  });
}

function csv(rows: Obj[], columns: string[]): string {
  const cell = (value: unknown) => {
    const text =
      value === null || value === undefined
        ? ''
        : Array.isArray(value)
          ? value.join(';')
          : typeof value === 'object'
            ? JSON.stringify(value)
            : String(value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return (
    [columns.join(','), ...rows.map((row) => columns.map((c) => cell(row[c])).join(','))].join(
      '\n'
    ) + '\n'
  );
}

/**
 * One row per example: its outcome, the evaluators that fell short, the fields that differed, then a score and
 * a reason column per evaluator (the judge's reason, the evaluator's error, or the fields with expected and
 * actual values).
 */
export function csvOfExamples(examples: Obj[]): string {
  const names = [
    ...new Set(
      examples.flatMap((e) =>
        ((e.evaluators as Obj[]) ?? []).flatMap((ev) =>
          typeof ev.name === 'string' ? [ev.name] : []
        )
      )
    ),
  ].sort((x, y) => x.localeCompare(y));
  const rows = examples.map((example) => {
    const row: Obj = { ...example };
    for (const ev of (example.evaluators as Obj[]) ?? []) {
      if (typeof ev.name !== 'string') continue;
      row[ev.name] = ev.score;
      const differences = ((ev.differences as Obj[] | undefined) ?? []).map(
        (d) => `${String(d.path)}: expected ${diffValue(d.expected)}, got ${diffValue(d.actual)}`
      );
      row[`${ev.name}.reason`] =
        (typeof ev.error === 'string' && ev.error) ||
        (typeof ev.rationale === 'string' && ev.rationale) ||
        (Array.isArray(ev.reasons) && ev.reasons.length ? ev.reasons.join('; ') : null) ||
        expectedFailureLine(ev.failure as Obj | undefined) ||
        (Array.isArray(ev.couldNotRead) ? couldNotReadLine(example, ev) : null) ||
        (ev.skipped === true ? 'not scored: the example expects the run to fail' : null) ||
        (differences.length ? differences.join('; ') : null);
    }
    return row;
  });
  return csv(rows, [
    'name',
    'outcome',
    'score',
    'failedBy',
    'fields',
    ...names.flatMap((name) => [name, `${name}.reason`]),
    'runId',
    'runStatus',
    'runUrl',
  ]);
}

/** The commands that follow an experiment record. */
export function experimentNext(
  view: Obj,
  options: { failedShown?: boolean; evaluatorFile?: string | null } = {}
): string[] {
  const id = String(view.id);
  if (!experimentFinal(view.status)) return [`eigenpal experiments get ${id} --wait`];
  // Nothing was checked: the one step is the evaluator, in the automation's own file.
  if (view.checked === false)
    return [
      addEvaluatorNext({
        automation: (view.automation as string | null) ?? null,
        evaluatorFile: options.evaluatorFile,
      }),
      ...(view.automation ? [`eigenpal eval ${String(view.automation)}`] : []),
    ];
  if (typeof view.failed !== 'number' || view.failed === 0) return [];
  if (!options.failedShown) return [`eigenpal experiments get ${id} --failed`];
  // The failed examples are on screen: the next step is one failed run, then the fix and eval again.
  const first = ((view.examples as Obj[]) ?? []).find((e) => isFailedExample(e) && e.runId);
  return [
    ...(first ? [`eigenpal runs get ${String(first.runId)} --full`] : []),
    ...(view.automation ? [`eigenpal eval ${String(view.automation)}`] : []),
  ];
}

/** What ran and how it scored, after the status: ` · draft · v1.0.0 · score 92%`. */
function experimentLabel(view: Obj): string {
  const parts = [
    view.source === 'preview'
      ? previewLabel(view.preview)
      : typeof view.source === 'string'
        ? view.source
        : null,
    typeof view.version === 'string' && view.version !== 'draft' ? view.version : null,
    typeof view.score === 'number' ? `score ${Math.round(view.score * 100)}%` : null,
  ].filter(Boolean);
  return parts.length ? ` · ${parts.join(' · ')}` : '';
}

const score = (value: unknown) => (typeof value === 'number' ? value.toFixed(2) : '-');

/** `experiments compare` for a person: which side is which, the evaluators, then what changed per example. */
export function renderComparison(record: Obj): string {
  const examples = (record.examples as Obj[]) ?? [];
  const worse = (record.worse as string[]) ?? [];
  const better = (record.better as string[]) ?? [];
  const lines = [
    `${String(record.after)} (after) against ${String(record.before)} (before): ${worse.length} worse, ${better.length} better, ${examples.length - worse.length - better.length} unchanged of ${String(record.compared)} examples both ran`,
  ];
  const evaluators = (record.evaluators as Obj[]) ?? [];
  if (evaluators.length) {
    const width = Math.max(9, ...evaluators.map((e) => String(e.name).length));
    lines.push(`  ${'evaluator'.padEnd(width)}  before   after   delta`);
    for (const e of evaluators)
      lines.push(
        `  ${String(e.name).padEnd(width)}  ${score(e.before).padStart(6)}  ${score(e.after).padStart(6)}  ${(typeof e.delta === 'number' ? (e.delta > 0 ? '+' : '') + e.delta.toFixed(2) : '-').padStart(6)}`
      );
  }
  for (const example of examples) {
    if (example.status === 'same') continue;
    const outcome = example.outcome as Obj | undefined;
    const changes = ((example.evaluators as Obj[]) ?? [])
      .filter((e) => typeof e.delta === 'number' && e.delta !== 0)
      .map((e) => `${String(e.name)} ${score(e.before)} -> ${score(e.after)}`);
    const differences = ((example.differences as Obj[] | null) ?? []).map((d) => String(d.path));
    lines.push(
      `  ${example.status === 'worse' ? '✗' : example.status === 'better' ? '✓' : '~'} ${String(example.example)} ${String(example.status)}` +
        (outcome ? `: ${String(outcome.before)} -> ${String(outcome.after)}` : '') +
        (changes.length ? `${outcome ? ',' : ':'} ${changes.join(', ')}` : '')
    );
    if (outcome?.error) lines.push(`      now: ${String(outcome.error).split('\n')[0]}`);
    if (differences.length) lines.push(`      output differs at ${differences.join(', ')}`);
  }
  const onlyIn = (record.onlyIn as Obj) ?? {};
  for (const side of ['after', 'before'] as const) {
    const names = (onlyIn[side] as string[]) ?? [];
    if (names.length)
      lines.push(`  only in ${String(record[side])} (${side}): ${names.join(', ')}`);
  }
  return `${lines.join('\n')}\n`;
}

/** Fields that differed, shown per evaluator before the rest is left to `--json`. */
const MAX_DIFF_LINES = 10;

function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** A judge that was not asked because a file it was given has no text it can read. */
function couldNotReadLine(example: Obj, ev: Obj): string {
  const files = ((ev.couldNotRead as Obj[]) ?? []).map(
    (f) => `${String(f.file)}${typeof f.reason === 'string' ? ` (${f.reason})` : ''}`
  );
  return `${String(example.name)} ${String(ev.name)}: not scored, could not read ${files.join(', ')}; not counted against the example`;
}

/** A value as JSON on one line (a missing value reads `missing`). */
function diffValue(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'string' && /^\(.*\)$/.test(value)) return value;
  return oneLine(JSON.stringify(value) ?? String(value), 120);
}

export function renderExperiment(view: Obj): string {
  const lines = [
    // All ungraded: the first line says nothing was checked (F12), never "0 failed".
    ...(view.checked === false
      ? [
          nothingChecked((view.automation as string | null) ?? null, 'no evaluator'),
          `  ${String(view.automation ?? 'experiment')} ${String(view.id)}  ${String(view.status)}: ${String(view.summary ?? '').replace(/^[^.]*\. /, '')}`,
        ]
      : [
          `${String(view.automation ?? 'experiment')} ${String(view.id)}  ${String(view.status)}${experimentLabel(view)}`,
        ]),
    ...(view.summary && view.checked !== false ? [`  ${String(view.summary)}`] : []),
    ...(view.note ? [`  ${String(view.note)}`] : []),
  ];
  // Over every example of the experiment, also when `--failed` shows only some of them.
  const averages = Array.isArray(view.evaluators)
    ? (view.evaluators as Array<{ name: string; score: number }>)
    : evaluatorAverages((view.examples as Obj[]) ?? []);
  if (averages.length)
    lines.push(
      `  evaluators${view.shown === 'failed' ? ' (all examples)' : ''}: ${averages.map((e) => `${e.name} ${Math.round(e.score * 100)}%`).join(', ')}`
    );
  if (view.shown === 'failed') {
    const shown = ((view.examples as Obj[]) ?? []).length;
    lines.push(
      `  showing the ${shown} failed example${shown === 1 ? '' : 's'} of ${String(view.total)}`
    );
  }
  for (const example of (view.examples as Obj[]) ?? []) {
    const mark =
      example.outcome === 'passed'
        ? '✓'
        : example.outcome === 'pending' || example.outcome === 'cancelled' || isUngraded(example)
          ? '·'
          : '✗';
    const fields =
      Array.isArray(example.fields) && example.fields.length
        ? `: ${example.fields.join(', ')}`
        : '';
    lines.push(
      `  ${mark} ${String(example.name)} ${example.outcome === 'passed' ? '' : String(example.outcome)}${fields}`.trimEnd() +
        (example.simulatedReview === true ? ' (simulated review)' : '')
    );
    // An errored run has no output, so no evaluator ran: its cause is on the run.
    if (example.outcome === 'errored' && !((example.evaluators as Obj[]) ?? []).length)
      lines.push(
        example.error
          ? `      the run failed: ${String(example.error).split('\n')[0]} (eigenpal runs get ${String(example.runId)})`
          : `      the run failed, so no evaluator ran: eigenpal runs get ${String(example.runId)}`
      );
    // Under an example that passed, only an evaluator that failed on its own or errored is worth a line;
    // a score below 1 there is not a failure, the pass rule accepted it.
    // A judge skipped on an example that expects a failure has no score: nothing to say about it.
    for (const ev of (example.evaluators as Obj[]) ?? [])
      if (Array.isArray(ev.couldNotRead)) lines.push(`      ${couldNotReadLine(example, ev)}`);
      else if (
        ev.error ||
        ev.passed === false ||
        (example.outcome !== 'passed' &&
          ev.passed !== true &&
          typeof ev.score === 'number' &&
          ev.score < 1)
      ) {
        const why = expectedFailureLine(ev.failure as Obj | undefined);
        // Each line names its example, so it reads on its own (a passed example's line has no mark).
        lines.push(
          `      ${String(example.name)} ${String(ev.name)}: ${ev.error ? String(ev.error) : `score ${String(ev.score)}`}${why ? `: ${why}` : ''}${example.outcome === 'passed' ? ' (the pass rule still passed the example)' : ''}`
        );
        if (typeof ev.rationale === 'string')
          lines.push(`        reason: ${oneLine(ev.rationale, 300)}`);
        for (const reason of (ev.reasons as string[] | undefined) ?? [])
          lines.push(`        ${reason}`);
        const differences = (ev.differences as Obj[] | undefined) ?? [];
        for (const d of differences.slice(0, MAX_DIFF_LINES))
          lines.push(
            `        ${String(d.path)}: expected ${diffValue(d.expected)}, got ${diffValue(d.actual)}`
          );
        if (differences.length > MAX_DIFF_LINES)
          lines.push(
            `        and ${differences.length - MAX_DIFF_LINES} more (eigenpal experiments get ${String(view.id)} --json)`
          );
      }
    // Extra output items an exact comparison accepted: arrays default to `items: 'at_least'`.
    for (const ev of (example.evaluators as Obj[]) ?? [])
      for (const extra of ((ev.allowedExtraItems as Obj[] | undefined) ?? []).slice(
        0,
        MAX_DIFF_LINES
      ))
        lines.push(
          `      ${String(example.name)} ${String(ev.name)}: ${String(extra.path)} has ${String(extra.extra)} more item${extra.extra === 1 ? '' : 's'} than expected, accepted because arrays default to items: 'at_least' (set items: 'exactly' on that path to fail them)`
        );
  }
  const baseline = view.baseline as Obj | null | undefined;
  if (baseline) {
    const worse = (baseline.worse as string[]) ?? [];
    lines.push(
      `  against ${String(baseline.id)}: ${worse.length ? `worse ${worse.join(', ')}` : 'nothing got worse'}`
    );
  }
  lines.push(String(view.url));
  const next = (view.next as string[]) ?? [];
  if (next.length) lines.push(`Next: ${next.join('   ')}`);
  return `${lines.join('\n')}\n`;
}

async function get(ctx: HandlerContext): Promise<void> {
  const resolved = await resolveContext(ctx, { preferProject: true });
  const client = resolved.client;
  const id = String(ctx.args.experiment);
  const loaded = await loadExperiment(client, id, base(resolved));
  let detail = loaded.detail;
  let timedOut = false;
  if (ctx.flags.wait === true) {
    const followed = await followExperiment(client, loaded, { timeoutMs: timeoutOf(ctx) });
    detail = followed.detail;
    timedOut = followed.timedOut;
  }
  const view = await withPendingRuns(client, detail, experimentView(detail, loaded.ctx));
  if (ctx.flags.failed === true) {
    // The evaluator averages stay those of the whole experiment; `shown` says the list is narrowed.
    view.examples = (view.examples as Obj[]).filter(isFailedExample);
    view.shown = 'failed';
  }
  const out = typeof ctx.flags.out === 'string' ? ctx.flags.out : null;
  const format = ctx.flags.format === 'csv' ? 'csv' : 'json';
  if (ctx.flags.format !== undefined && !out)
    throw new CliError('usage', '--format is the format of --out.', {
      hint: `Add --out <path> (or --out - for stdout): eigenpal experiments get ${id} --format ${format} --out results.${format}`,
    });
  if (out) {
    const text =
      format === 'csv'
        ? csvOfExamples(view.examples as Obj[])
        : `${JSON.stringify(view, null, 2)}\n`;
    if (out === '-') return emitContent(text, view);
    const path = resolve(out);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
    progress(`Wrote ${(view.examples as Obj[]).length} examples to ${out}`);
  }
  if (ctx.flags.wait === true && FINAL_STATES.has(String(view.status)) && Number(view.failed) > 0)
    setExitCode(1);
  const evaluatorFile =
    view.checked === false ? await evaluatorFileOf(resolved, loaded.ctx.automation) : null;
  emitStarted(view, {
    next: experimentNext(view, { failedShown: ctx.flags.failed === true, evaluatorFile }),
    timedOut,
    human: renderExperiment,
  });
}

type ExampleStatus = 'worse' | 'better' | 'changed' | 'same';

interface ComparedExample {
  example: string;
  status: ExampleStatus;
  evaluators: Array<{
    name: string;
    before: number | null;
    after: number | null;
    delta: number | null;
  }>;
  /** Output paths that differ; null without --outputs. */
  differences: Array<{ path: string; before: unknown; after: unknown }> | null;
  /** Set when the example's outcome changed (passed, failed, errored), with the run's error after. */
  outcome?: { before: string; after: string; error: string | null };
}

/**
 * `experiments compare <experiment> <other-experiment>`: one shape whatever the flags. The other
 * experiment is the one compared with (`before`), this one is `after`, as in `runs compare`.
 * Evaluator scores are always compared; `--outputs` adds the output differences of each example.
 */
async function compare(ctx: HandlerContext): Promise<void> {
  const resolved = await resolveContext(ctx, { preferProject: true });
  const client = resolved.client;
  const afterId = String(ctx.args.experiment);
  const beforeId = String(ctx.args.otherExperiment);
  const threshold = typeof ctx.flags.threshold === 'number' ? ctx.flags.threshold : 0;
  const outputs = ctx.flags.outputs === true;
  const [before, after, runsBefore, runsAfter] = await Promise.all([
    fetchEvalResults(client, beforeId),
    fetchEvalResults(client, afterId),
    fetchExperimentRuns(client, beforeId),
    fetchExperimentRuns(client, afterId),
  ]);
  const scores = buildBatchDiff({
    batchIdA: beforeId,
    batchIdB: afterId,
    rowsA: before.results,
    rowsB: after.results,
    sort: 'abs-delta-desc',
    regressionThreshold: threshold,
  });
  const examples = new Map<string, ComparedExample>();
  const exampleOf = (raw: string): ComparedExample => {
    const name = exampleName(raw) ?? raw;
    const found = examples.get(name);
    if (found) return found;
    const entry: ComparedExample = {
      example: name,
      status: 'same',
      evaluators: [],
      differences: outputs ? [] : null,
    };
    examples.set(name, entry);
    return entry;
  };
  const worse = new Set<string>();
  const better = new Set<string>();
  const byEvaluator = new Map<string, { before: number[]; after: number[] }>();
  for (const row of scores.rows) {
    const entry = exampleOf(row.example);
    entry.evaluators.push({
      name: row.evaluator,
      before: row.scoreA,
      after: row.scoreB,
      delta: row.delta,
    });
    if (row.status === 'regression') worse.add(entry.example);
    if (row.status === 'improvement') better.add(entry.example);
    const bucket = byEvaluator.get(row.evaluator) ?? { before: [], after: [] };
    if (row.scoreA !== null) bucket.before.push(row.scoreA);
    if (row.scoreB !== null) bucket.after.push(row.scoreB);
    byEvaluator.set(row.evaluator, bucket);
  }
  // Which examples each side ran comes from its runs, not its evaluator rows: an errored example
  // has no rows, yet it ran, and passed -> errored is worse, never "only in" the other side.
  const outcomesBefore = new Map(runsBefore.map((run) => [run.example, run]));
  const outcomesAfter = new Map(runsAfter.map((run) => [run.example, run]));
  const ran = (side: Map<string, unknown>, names: string[]) =>
    [...new Set(names.map((name) => exampleName(name) ?? name))].filter((name) => !side.has(name));
  for (const [name, now] of outcomesAfter) {
    const then = outcomesBefore.get(name);
    if (!then) continue;
    const entry = exampleOf(name);
    const change = outcomeChange(then.outcome, now.outcome);
    if (change === 'worse') worse.add(entry.example);
    if (change === 'better') better.add(entry.example);
    if (now.outcome !== then.outcome)
      entry.outcome = { before: then.outcome, after: now.outcome, error: now.error };
  }
  let onlyIn = {
    after: [
      ...new Set([
        ...ran(outcomesBefore, scores.summary.onlyInB),
        ...[...outcomesAfter.keys()].filter((name) => !outcomesBefore.has(name)),
      ]),
    ].sort(),
    before: [
      ...new Set([
        ...ran(outcomesAfter, scores.summary.onlyInA),
        ...[...outcomesBefore.keys()].filter((name) => !outcomesAfter.has(name)),
      ]),
    ].sort(),
  };
  const changed = new Set<string>();
  if (outputs) {
    const [rowsBefore, rowsAfter] = await Promise.all([
      fetchExperimentOutputs(client, beforeId),
      fetchExperimentOutputs(client, afterId),
    ]);
    if (rowsBefore.automationId !== rowsAfter.automationId)
      throw new CliError('usage', 'The two experiments belong to different automations.', {
        hint: 'Compare two experiments of one automation (eigenpal experiments list --automation <name>).',
      });
    const diff = buildExperimentOutputDiff({
      batchIdA: beforeId,
      batchIdB: afterId,
      rowsA: rowsBefore.rows,
      rowsB: rowsAfter.rows,
    });
    for (const row of diff.rows) {
      const entry = exampleOf(row.example);
      entry.differences = row.differences.map((d) => ({
        path: d.path,
        before: d.expected ?? null,
        after: d.actual ?? null,
      }));
      if (row.status !== 'identical') changed.add(entry.example);
    }
    onlyIn = {
      after: [
        ...new Set([...onlyIn.after, ...diff.summary.onlyInB.map((n) => exampleName(n) ?? n)]),
      ],
      before: [
        ...new Set([...onlyIn.before, ...diff.summary.onlyInA.map((n) => exampleName(n) ?? n)]),
      ],
    };
  }
  for (const entry of examples.values())
    entry.status = worse.has(entry.example)
      ? 'worse'
      : better.has(entry.example)
        ? 'better'
        : changed.has(entry.example)
          ? 'changed'
          : 'same';
  const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
  const evaluators = [...byEvaluator]
    .sort(([x], [y]) => x.localeCompare(y))
    .map(([name, v]) => {
      const b = mean(v.before);
      const a = mean(v.after);
      return { name, before: b, after: a, delta: b !== null && a !== null ? a - b : null };
    });
  for (const entry of examples.values())
    entry.evaluators.sort((x, y) => x.name.localeCompare(y.name));
  const list = [...examples.values()].sort((x, y) => x.example.localeCompare(y.example));
  const record = {
    /** The experiment checked (the first argument): its values are `after`. */
    after: afterId,
    /** The baseline it is compared with (the second argument): its values are `before`. */
    before: beforeId,
    /** Examples both experiments ran: what the comparison covers. */
    compared: list.length,
    same: list.length > 0 && list.every((e) => e.status === 'same'),
    evaluators,
    examples: list,
    worse: list.filter((e) => e.status === 'worse').map((e) => e.example),
    better: list.filter((e) => e.status === 'better').map((e) => e.example),
    onlyIn,
  };
  // Comparing nothing is no result: a regression gate must not pass on it.
  if (list.length === 0)
    throw new CliError(
      'not_checked',
      `Nothing was compared: ${afterId} and ${beforeId} have no example in common (${onlyIn.after.length} only in ${afterId}, ${onlyIn.before.length} only in ${beforeId}).`,
      {
        hint: 'Compare two experiments of the same automation and dataset: eigenpal experiments list --automation <name>.',
        data: { result: record },
      }
    );
  if (ctx.flags.exitCode === true && record.worse.length > 0) setExitCode(1);
  emit(record, (value) => renderComparison(value as Obj));
}

async function cancel(ctx: HandlerContext): Promise<void> {
  const resolved = await resolveContext(ctx, { preferProject: true });
  const client = resolved.client;
  const id = String(ctx.args.experiment);
  const loaded = await loadExperiment(client, id, base(resolved));
  const before = experimentView(loaded.detail, loaded.ctx);
  if (experimentFinal(before.status))
    return emitChange(before, {
      changed: false,
      message: `Experiment ${id} had already ended (${String(before.status)}). Nothing changed.`,
      url: String(before.url),
    });
  const ok = await confirm(ctx, {
    summary: `Cancel experiment ${id} of ${String(before.automation ?? 'an automation')}`,
    experiment: id,
    automation: before.automation,
    status: before.status,
    examples: before.total,
  });
  if (!ok) return;
  await client.post(`${experimentPath(loaded.automationId, id)}/cancel`, {});
  const after = experimentView(
    (await client.get(experimentPath(loaded.automationId, id))) as Obj,
    loaded.ctx
  );
  emitChange(after, {
    changed: true,
    message: `Experiment ${id} is cancelled; runs already finished keep their results.`,
    url: String(after.url),
  });
}

export const experimentHandlers = { list, get, compare, cancel };
