/** Handlers of `experiments list|get|compare|cancel`. */
import {
  compareExperiments,
  EXAMPLE_WITHOUT_CREDITS,
  percentLabel,
  SUSPICION_REASON,
  type ExperimentOutputRow,
} from '@eigenpal/types';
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
  fetchEvalResults,
  fetchExperimentOutputs,
  fetchExperimentRuns,
} from '../../../lib/experiment-compare';
import { resolveLocalAutomation } from '../../../lib/local-automations';
import { shellArg } from '../../project/lib/setup';
import {
  automationName,
  experimentPath,
  followExperiment,
  loadExperiment,
  withPendingRuns,
} from './experiments';
import { evaluatorPlaceOf, liveAutomation, projectRepo } from './start';
import {
  addEvaluatorNext,
  evaluatorAverages,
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
    const live = await liveAutomation(client, name, b.project).catch((err: unknown) => {
      if (local && err instanceof CliError && err.code === 'not_found') return null;
      throw err;
    });
    automations = live ? [live] : [];
    // A live automation's list already holds its drafts and previews (labelled by `source`); a
    // workflow that was never live is reached through its drafts.
    if (local && !live)
      for (const id of await draftAutomationIds(client, local.name, resolved.project!.ref))
        automations.push({ id, name: local.name, onlyDrafts: true });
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
        automations.push({ id, name: local.name, onlyDrafts: true });
    }
  }
  const contexts = automations.map((automation) => ({
    automation,
    ctx: {
      ...b,
      automation: automationName(automation),
      hasPage: automation.onlyDrafts !== true,
    },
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
        format: (value) => (typeof value === 'number' ? percentLabel(value) : '-'),
      },
      { key: 'startedAt', header: 'STARTED' },
    ],
  });
}

function csv(columns: string[], rows: unknown[][]): string {
  const cell = (value: unknown) => {
    const text =
      value === null || value === undefined
        ? ''
        : Array.isArray(value)
          ? value.join(';')
          : typeof value === 'object'
            ? JSON.stringify(value)
            : String(value);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return `${[columns, ...rows].map((row) => row.map(cell).join(',')).join('\n')}\n`;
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
  const before = ['name', 'outcome', 'score', 'failedBy', 'fields'];
  const after = ['runId', 'runStatus', 'runUrl'];
  const rows = examples.map((example) => {
    // Beside the example, not in it: an evaluator may be called `fields` or `score` too.
    const scores = new Map<string, unknown[]>();
    for (const ev of (example.evaluators as Obj[]) ?? []) {
      if (typeof ev.name !== 'string') continue;
      const differences = ((ev.differences as Obj[] | undefined) ?? []).map(
        (d) => `${String(d.path)}: expected ${diffValue(d.expected)}, got ${diffValue(d.actual)}`
      );
      const reason =
        (typeof ev.error === 'string' && ev.error) ||
        (typeof ev.rationale === 'string' && ev.rationale) ||
        (Array.isArray(ev.reasons) && ev.reasons.length ? ev.reasons.join('; ') : null) ||
        expectedFailureLine(ev.failure as Obj | undefined) ||
        (Array.isArray(ev.couldNotRead) ? couldNotReadLine(example, ev) : null) ||
        (ev.skipped === true ? 'not scored: the example expects the run to fail' : null) ||
        (differences.length ? differences.join('; ') : null);
      const warnings = (ev.warnings as string[] | undefined) ?? [];
      scores.set(ev.name, [
        ev.score,
        warnings.length
          ? [reason, ...warnings.map((warning) => `Warning: ${warning}`)].filter(Boolean).join('\n')
          : reason,
      ]);
    }
    return [
      ...before.map((key) => example[key]),
      ...names.flatMap((name) => scores.get(name) ?? [null, null]),
      ...after.map((key) => example[key]),
    ];
  });
  return csv([...before, ...names.flatMap((name) => [name, `${name}.reason`]), ...after], rows);
}

/** Run only the examples that never started (no credits), on what is live: for a list that fits a command line. */
function notStartedNext(view: Obj): string[] {
  const names = ((view.examples as Obj[]) ?? [])
    .filter((e) => e.outcome === 'cancelled' && e.error === EXAMPLE_WITHOUT_CREDITS)
    .map((e) => `--example ${shellArg(String(e.name))}`);
  if (!names.length || names.length > 10 || view.source !== 'live' || !view.automation) return [];
  return [`eigenpal eval ${String(view.automation)}@live ${names.join(' ')}`];
}

/** The commands that follow an experiment record. */
export function experimentNext(
  view: Obj,
  options: { failedShown?: boolean; evaluatorFile?: string | null; kind?: string | null } = {}
): string[] {
  const id = String(view.id);
  if (!experimentFinal(view.status)) return [`eigenpal experiments get ${id} --wait`];
  // Nothing was checked: the one step is the evaluator, in the automation's own file.
  if (view.checked === false)
    return [
      addEvaluatorNext({
        automation: (view.automation as string | null) ?? null,
        kind: options.kind,
        evaluatorFile: options.evaluatorFile,
      }),
      ...(view.automation ? [`eigenpal eval ${String(view.automation)}`] : []),
    ];
  const rest = notStartedNext(view);
  if (typeof view.failed !== 'number' || view.failed === 0) return rest;
  if (!options.failedShown) return [`eigenpal experiments get ${id} --failed`, ...rest];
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
    typeof view.score === 'number' ? `score ${percentLabel(view.score)}` : null,
  ].filter(Boolean);
  return parts.length ? ` · ${parts.join(' · ')}` : '';
}

/** Two decimals, or a third where two would call 0.996 a full score or 0.004 none. */
const score = (value: unknown) => {
  if (typeof value !== 'number') return '-';
  const text = value.toFixed(2);
  if (text === '1.00' && value < 1) return (Math.floor(value * 1000) / 1000).toFixed(3);
  return text === '0.00' && value > 0 ? value.toFixed(3) : text;
};

/** `experiments compare` for a person: which side is which, the evaluators, then what changed per example. */
export function renderComparison(record: Obj): string {
  const examples = (record.examples as Obj[]) ?? [];
  const worse = (record.worse as string[]) ?? [];
  const better = (record.better as string[]) ?? [];
  const changed = examples.filter((e) => e.status === 'changed').length;
  const unchanged = examples.length - worse.length - better.length - changed;
  const lines = [
    `${String(record.after)} (after) against ${String(record.before)} (before): ${worse.length} worse, ${better.length} better, ${changed ? `${changed} changed, ` : ''}${unchanged} unchanged of ${String(record.compared)} examples both ran`,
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
  const changedEvaluators = (record.changedEvaluators as string[]) ?? [];
  if (changedEvaluators.length)
    lines.push(
      `  evaluators that changed in between: ${changedEvaluators.join(', ')}. Their scores may differ for that, and their fields are not compared.`
    );
  const changedExamples = (record.changedExamples as string[]) ?? [];
  if (changedExamples.length)
    lines.push(
      `  examples that changed in between: ${changedExamples.slice(0, MAX_FIELD_EXAMPLES).join(', ')}${changedExamples.length > MAX_FIELD_EXAMPLES ? ` and ${changedExamples.length - MAX_FIELD_EXAMPLES} more` : ''}. Their scores may differ for that, and their fields are not compared.`
    );
  lines.push(...fieldLines((record.fields as Obj[]) ?? []));
  // What got worse is what a person looks for: it comes first.
  const order = ['worse', 'changed', 'better'];
  const moved = examples
    .filter((e) => e.status !== 'same')
    .sort((a, b) => order.indexOf(String(a.status)) - order.indexOf(String(b.status)));
  for (const example of moved) {
    const outcome = example.outcome as Obj | undefined;
    const changes = ((example.evaluators as Obj[]) ?? [])
      .filter((e) => e.before !== e.after)
      .map((e) => `${String(e.name)} ${score(e.before)} -> ${score(e.after)}`);
    const differences = ((example.differences as Obj[] | null) ?? []).map((d) => String(d.path));
    lines.push(
      `  ${example.status === 'worse' ? '✗' : example.status === 'better' ? '✓' : '~'} ${String(example.example)} ${String(example.status)}` +
        (outcome ? `: ${String(outcome.before)} -> ${String(outcome.after)}` : '') +
        (changes.length ? `${outcome ? ',' : ':'} ${changes.join(', ')}` : '')
    );
    if (outcome?.error) lines.push(`      now: ${String(outcome.error).split('\n')[0]}`);
    // Why a score moved or is missing, as Studio shows it: the judge's reason or the error, then and now.
    for (const e of (example.evaluators as Obj[]) ?? []) {
      const reasons = e.reasons as Obj | undefined;
      if (!reasons || e.before === e.after) continue;
      for (const side of ['before', 'after'] as const)
        if (typeof reasons[side] === 'string')
          lines.push(`      ${String(e.name)} ${side}: ${oneLine(reasons[side], 300)}`);
    }
    const broke = ((example.fields as Obj[]) ?? []).filter((f) => f.change === 'broke');
    for (const f of broke.slice(0, MAX_DIFF_LINES))
      lines.push(
        `      ${f.path === '$' ? String(f.evaluator) : String(f.path)}: expected ${diffValue(f.expected)}, got ${diffValue(f.actual)}`
      );
    if (broke.length > MAX_DIFF_LINES)
      lines.push(`      and ${broke.length - MAX_DIFF_LINES} more fields`);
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

/** Example names listed per field before the rest is left to `--json`. */
const MAX_FIELD_EXAMPLES = 12;

/** Which fields are wrong that were right before, and the other way round, with their examples. */
function fieldLines(fields: Obj[]): string[] {
  const label = (f: Obj) => `${String(f.field)} (${String(f.evaluator)})`;
  const width = Math.max(0, ...fields.map((f) => label(f).length));
  return (['broke', 'fixed'] as const).flatMap((change) => {
    const rows = fields.filter((f) => (f[change] as string[]).length > 0);
    if (!rows.length) return [];
    return [
      change === 'broke' ? '  fields wrong now, right before' : '  fields right now, wrong before',
      ...rows.map((f) => {
        const names = f[change] as string[];
        const more = names.length - MAX_FIELD_EXAMPLES;
        return `    ${label(f).padEnd(width)}  ${String(names.length).padStart(3)}: ${names.slice(0, MAX_FIELD_EXAMPLES).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
      }),
    ];
  });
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

/** Fields with one pattern in most examples, shown before the rest is left to `--json`. */
const MAX_SUSPICIONS = 5;

function suspicionLines(view: Obj): string[] {
  const suspicions = (view.suspicions as Obj[] | undefined) ?? [];
  if (!suspicions.length) return [];
  const rest = suspicions.length - MAX_SUSPICIONS;
  return [
    ...suspicions
      .slice(0, MAX_SUSPICIONS)
      .flatMap((s) => [
        `  ! ${String(s.says)}`,
        ...(s.samples as Obj[]).map(
          (d) =>
            `      ${String(d.example)} ${String(d.path)}: expected ${diffValue(d.expected)}, got ${diffValue(d.actual)}`
        ),
      ]),
    ...(rest > 0
      ? [
          `    and ${rest} more field${rest === 1 ? '' : 's'} like this (eigenpal experiments get ${String(view.id)} --json)`,
        ]
      : []),
    `    ${SUSPICION_REASON}`,
  ];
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
      `  evaluators${view.shown === 'failed' ? ' (all examples)' : ''}: ${averages.map((e) => `${e.name} ${percentLabel(e.score)}`).join(', ')}`
    );
  lines.push(...suspicionLines(view));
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
          `      ${String(example.name)} ${String(ev.name)}: ${ev.error ? String(ev.error) : `score ${typeof ev.score === 'number' ? percentLabel(ev.score) : String(ev.score)}`}${why ? `: ${why}` : ''}${example.outcome === 'passed' ? ' (the pass rule still passed the example)' : ''}`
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
    // What a judge did not see can matter most where it passed, so also there.
    for (const ev of (example.evaluators as Obj[]) ?? [])
      for (const warning of (ev.warnings as string[] | undefined) ?? [])
        lines.push(`      ${String(example.name)} ${String(ev.name)}: warning: ${warning}`);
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
  const place =
    view.checked === false ? await evaluatorPlaceOf(resolved, loaded.ctx.automation) : null;
  emitStarted(view, {
    next: experimentNext(view, {
      failedShown: ctx.flags.failed === true,
      kind: loaded.ctx.kind,
      ...place,
    }),
    timedOut,
    human: renderExperiment,
  });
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
  const threshold = typeof ctx.flags.threshold === 'number' ? ctx.flags.threshold : undefined;
  const outputs = ctx.flags.outputs === true;
  const [before, after, runsBefore, runsAfter] = await Promise.all([
    fetchEvalResults(client, beforeId),
    fetchEvalResults(client, afterId),
    fetchExperimentRuns(client, beforeId),
    fetchExperimentRuns(client, afterId),
  ]);
  let outputRows: { before: ExperimentOutputRow[]; after: ExperimentOutputRow[] } | null = null;
  if (outputs) {
    const [rowsBefore, rowsAfter] = await Promise.all([
      fetchExperimentOutputs(client, beforeId),
      fetchExperimentOutputs(client, afterId),
    ]);
    if (rowsBefore.automationId !== rowsAfter.automationId)
      throw new CliError('usage', 'The two experiments belong to different automations.', {
        hint: 'Compare two experiments of one automation (eigenpal experiments list --automation <name>).',
      });
    outputRows = { before: rowsBefore.rows, after: rowsAfter.rows };
  }
  const record = compareExperiments({
    before: {
      id: beforeId,
      ...runsBefore,
      results: before.results,
      outputs: outputRows?.before,
    },
    after: { id: afterId, ...runsAfter, results: after.results, outputs: outputRows?.after },
    threshold,
  });
  // Comparing nothing is no result: a regression gate must not pass on it.
  if (record.compared === 0)
    throw new CliError(
      'not_checked',
      `Nothing was compared: ${afterId} and ${beforeId} have no example in common (${record.onlyIn.after.length} only in ${afterId}, ${record.onlyIn.before.length} only in ${beforeId}).`,
      {
        hint: 'Compare two experiments of the same automation and dataset: eigenpal experiments list --automation <name>.',
        data: { result: record },
      }
    );
  if (ctx.flags.exitCode === true && record.worse.length > 0) setExitCode(1);
  emit(record, (value) => renderComparison(value as Obj));
}

/** How long `cancel` waits for the runs it asked to stop. */
const CANCEL_WAIT_MS = 30_000;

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
  // Queued runs end with the request, a running one when its worker sees it, seconds later.
  const { detail, timedOut } = await followExperiment(client, loaded, {
    timeoutMs: CANCEL_WAIT_MS,
    intervalMs: 1000,
  });
  const after = experimentView(detail, loaded.ctx);
  const cancelled = Number(after.cancelled) > 0;
  emitChange(after, {
    changed: cancelled || timedOut,
    message: timedOut
      ? `Experiment ${id} is being cancelled; its last runs are still ending. See it with \`eigenpal experiments get ${id}\`.`
      : cancelled
        ? `Experiment ${id} is cancelled; runs already finished keep their results.`
        : `Experiment ${id} ended before the cancel reached it (${String(after.status)}). Its results stay.`,
    url: String(after.url),
  });
}

export const experimentHandlers = { list, get, compare, cancel };
