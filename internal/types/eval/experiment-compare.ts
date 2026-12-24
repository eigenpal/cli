/**
 * The comparison of two experiments' scores and outputs. Pure: the CLI (`eigenpal experiments compare`)
 * and Studio's comparison page both read `compareExperiments`, so they cannot disagree on what got worse.
 */

import { caseIdOfExample } from './suite-results';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Subset of `EvalResultExportRow` a comparison needs. */
export interface CompareInputRow {
  example: string | null;
  evaluatorName: string;
  score: number | null;
  [k: string]: unknown;
}

type CompareSort = 'abs-delta-desc' | 'delta-asc' | 'delta-desc' | 'name';

interface BatchDiffRow {
  example: string;
  evaluator: string;
  scoreA: number | null;
  scoreB: number | null;
  delta: number | null;
  status: 'regression' | 'improvement' | 'unchanged' | 'incomparable';
  [k: string]: unknown;
}

interface BatchDiffSummary {
  regressions: number;
  improvements: number;
  /** Mean Δ across rows where both A and B have numeric scores. `null` when there are no comparable rows. */
  meanDelta: number | null;
  sharedExamples: number;
  onlyInA: string[];
  onlyInB: string[];
  /** The threshold used to classify regressions/improvements. */
  regressionThreshold: number;
  /**
   * Per-evaluator rollup so users don't have to fold the per-row table
   * themselves. Sorted by mean |Δ| desc (incomparable last), tiebreak alphabetical.
   */
  byEvaluator: BatchDiffEvaluatorAggregate[];
}

interface BatchDiffEvaluatorAggregate {
  evaluator: string;
  /** Comparable rows (both A and B had numeric scores) for this evaluator. */
  comparable: number;
  /** Mean Δ across the comparable rows. `null` when zero comparable rows. */
  meanDelta: number | null;
  regressions: number;
  improvements: number;
  unchanged: number;
  [k: string]: unknown;
}

interface BatchDiffResult {
  batchA: string;
  batchB: string;
  rows: BatchDiffRow[];
  summary: BatchDiffSummary;
}

export interface ExperimentOutputRow {
  executionId: string;
  example: string | null;
  status: string | null;
  error: unknown;
  output: unknown;
}

export interface ExperimentOutputMismatch {
  path: string;
  type: 'changed' | 'missing' | 'extra' | 'incomparable';
  expected?: unknown;
  actual?: unknown;
}

interface ExperimentOutputDiff {
  batchA: string;
  batchB: string;
  rows: Array<{
    example: string;
    executionA: string;
    executionB: string;
    status: 'identical' | 'changed' | 'incomparable';
    differences: ExperimentOutputMismatch[];
  }>;
  summary: {
    sharedExamples: number;
    identical: number;
    changed: number;
    incomparable: number;
    onlyInA: string[];
    onlyInB: string[];
  };
}

// ---------------------------------------------------------------------------
// Pure helpers (testable)
// ---------------------------------------------------------------------------

/**
 * Build the side-by-side diff structure. Pure: takes raw eval-result rows
 * for two batches and returns rows + summary suitable for both human and
 * `--json` rendering. No network or process exits here — easy to unit test.
 *
 * Row keying is `(exampleLabel, evaluatorName)`. We prefer the example name
 * when present (the dashboard shows names; rows without a name fall back to
 * the example id, then to "(unknown)" for orphans where both are null).
 *
 * Examples that exist in only one batch are listed in `summary.onlyInA` /
 * `summary.onlyInB` and *not* surfaced as table rows — the row-level diff
 * is intentionally restricted to the shared set so |Δ| sort doesn't lie.
 */
export function buildBatchDiff(args: {
  batchIdA: string;
  batchIdB: string;
  rowsA: CompareInputRow[];
  rowsB: CompareInputRow[];
  sort: CompareSort;
  regressionThreshold: number;
}): BatchDiffResult {
  const { batchIdA, batchIdB, rowsA, rowsB, sort, regressionThreshold } = args;

  // Aggregate scores per (example, evaluator). The export endpoint already
  // dedupes via the upsert constraint, but be defensive against duplicates.
  const indexed = (
    rows: CompareInputRow[]
  ): {
    examples: Set<string>;
    scores: Map<string, number | null>;
  } => {
    const examples = new Set<string>();
    const scores = new Map<string, number | null>();
    for (const r of rows) {
      const example = exampleLabelOf(r);
      examples.add(example);
      // NUL separator so example or evaluator names containing spaces don't
      // collide (split(' ') on `"covenant recall"` would silently lose the
      // second token). NUL is rejected by zod input validators upstream.
      const key = `${example}\x00${r.evaluatorName}`;
      // First-write wins (export route returns rows ordered by createdAt asc;
      // duplicates would be from a server-side bug — we keep the earliest).
      if (!scores.has(key)) scores.set(key, r.score);
    }
    return { examples, scores };
  };

  const a = indexed(rowsA);
  const b = indexed(rowsB);

  const sharedExampleSet = new Set<string>();
  for (const ex of a.examples) if (b.examples.has(ex)) sharedExampleSet.add(ex);
  const onlyInA = [...a.examples].filter((ex) => !b.examples.has(ex)).sort();
  const onlyInB = [...b.examples].filter((ex) => !a.examples.has(ex)).sort();

  // Build (example, evaluator) row set restricted to shared examples.
  const pairs = new Set<string>();
  for (const key of a.scores.keys()) {
    const [example] = key.split('\x00');
    if (sharedExampleSet.has(example)) pairs.add(key);
  }
  for (const key of b.scores.keys()) {
    const [example] = key.split('\x00');
    if (sharedExampleSet.has(example)) pairs.add(key);
  }

  const rows: BatchDiffRow[] = [...pairs].map((key) => {
    const [example, evaluator] = key.split('\x00');
    const scoreA = a.scores.get(key) ?? null;
    const scoreB = b.scores.get(key) ?? null;
    const delta = scoreA != null && scoreB != null ? scoreB - scoreA : null;
    let status: BatchDiffRow['status'];
    if (delta == null) status = 'incomparable';
    else if (delta < -regressionThreshold) status = 'regression';
    else if (delta > regressionThreshold) status = 'improvement';
    else status = 'unchanged';
    return { example, evaluator, scoreA, scoreB, delta, status };
  });

  sortDiffRows(rows, sort);

  const comparable = rows.filter((r) => r.delta != null) as Array<BatchDiffRow & { delta: number }>;
  const regressions = rows.filter((r) => r.status === 'regression').length;
  const improvements = rows.filter((r) => r.status === 'improvement').length;
  const meanDelta =
    comparable.length === 0
      ? null
      : comparable.reduce((sum, r) => sum + r.delta, 0) / comparable.length;

  return {
    batchA: batchIdA,
    batchB: batchIdB,
    rows,
    summary: {
      regressions,
      improvements,
      meanDelta,
      sharedExamples: sharedExampleSet.size,
      onlyInA,
      onlyInB,
      regressionThreshold,
      byEvaluator: aggregateByEvaluator(rows),
    },
  };
}

export function buildExperimentOutputDiff(args: {
  batchIdA: string;
  batchIdB: string;
  rowsA: ExperimentOutputRow[];
  rowsB: ExperimentOutputRow[];
}): ExperimentOutputDiff {
  const a = new Map(args.rowsA.map((row) => [exampleLabelOf(row), row] as const));
  const b = new Map(args.rowsB.map((row) => [exampleLabelOf(row), row] as const));
  const shared = [...a.keys()].filter((example) => b.has(example)).sort();
  const rows = shared.map((example) => {
    const rowA = a.get(example)!;
    const rowB = b.get(example)!;
    const comparable =
      rowA.status === 'succeeded' &&
      rowB.status === 'succeeded' &&
      rowA.output !== undefined &&
      rowB.output !== undefined;
    if (!comparable) {
      // Neither has an output to compare, but both ended the same way (the same failure): nothing changed.
      // Two identical `workflow_rejected` failures read "changed ... output differs at $".
      if (
        rowA.status === rowB.status &&
        diffOutputJson(rowA.output ?? null, rowB.output ?? null).length === 0 &&
        diffOutputJson(rowA.error ?? null, rowB.error ?? null).length === 0
      )
        return {
          example,
          executionA: rowA.executionId,
          executionB: rowB.executionId,
          status: 'identical' as const,
          differences: [],
        };
      return {
        example,
        executionA: rowA.executionId,
        executionB: rowB.executionId,
        status: 'incomparable' as const,
        differences: [
          {
            path: '$',
            type: 'incomparable' as const,
            expected: { status: rowA.status, error: rowA.error },
            actual: { status: rowB.status, error: rowB.error },
          },
        ],
      };
    }
    const differences = diffOutputJson(rowA.output, rowB.output);
    return {
      example,
      executionA: rowA.executionId,
      executionB: rowB.executionId,
      status: differences.length === 0 ? ('identical' as const) : ('changed' as const),
      differences,
    };
  });
  return {
    batchA: args.batchIdA,
    batchB: args.batchIdB,
    rows,
    summary: {
      sharedExamples: shared.length,
      identical: rows.filter((row) => row.status === 'identical').length,
      changed: rows.filter((row) => row.status === 'changed').length,
      incomparable: rows.filter((row) => row.status === 'incomparable').length,
      onlyInA: [...a.keys()].filter((example) => !b.has(example)).sort(),
      onlyInB: [...b.keys()].filter((example) => !a.has(example)).sort(),
    },
  };
}

export function diffOutputJson(
  expected: unknown,
  actual: unknown,
  path = '$',
  limit = 200
): ExperimentOutputMismatch[] {
  if (Object.is(expected, actual)) return [];
  if (Array.isArray(expected) && Array.isArray(actual)) {
    const differences: ExperimentOutputMismatch[] = [];
    for (let index = 0; index < Math.max(expected.length, actual.length); index++) {
      if (differences.length >= limit) break;
      const child = `${path}[${index}]`;
      if (index >= expected.length) {
        differences.push({ path: child, type: 'extra', actual: actual[index] });
      } else if (index >= actual.length) {
        differences.push({ path: child, type: 'missing', expected: expected[index] });
      } else {
        differences.push(
          ...diffOutputJson(expected[index], actual[index], child, limit - differences.length)
        );
      }
    }
    return differences;
  }
  if (isObject(expected) && isObject(actual)) {
    const differences: ExperimentOutputMismatch[] = [];
    for (const key of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
      if (differences.length >= limit) break;
      const child = path === '$' ? `$.${key}` : `${path}.${key}`;
      if (!Object.hasOwn(expected, key)) {
        differences.push({ path: child, type: 'extra', actual: actual[key] });
      } else if (!Object.hasOwn(actual, key)) {
        differences.push({ path: child, type: 'missing', expected: expected[key] });
      } else {
        differences.push(
          ...diffOutputJson(expected[key], actual[key], child, limit - differences.length)
        );
      }
    }
    return differences;
  }
  return [{ path, type: 'changed', expected, actual }];
}

/**
 * Group `rows` by evaluator, fold deltas. Replaces the Python one-liner
 * users were writing on every iteration. Sorted by mean |Δ| desc; evaluators
 * with no comparable rows sort last under their own alphabetical tiebreak.
 */
export function aggregateByEvaluator(rows: BatchDiffRow[]): BatchDiffEvaluatorAggregate[] {
  const buckets = new Map<string, BatchDiffRow[]>();
  for (const r of rows) {
    const list = buckets.get(r.evaluator);
    if (list) list.push(r);
    else buckets.set(r.evaluator, [r]);
  }
  const aggregates: BatchDiffEvaluatorAggregate[] = [];
  for (const [evaluator, group] of buckets) {
    const comparable = group.filter((r) => r.delta != null) as Array<
      BatchDiffRow & { delta: number }
    >;
    const meanDelta =
      comparable.length === 0
        ? null
        : comparable.reduce((sum, r) => sum + r.delta, 0) / comparable.length;
    aggregates.push({
      evaluator,
      comparable: comparable.length,
      meanDelta,
      regressions: group.filter((r) => r.status === 'regression').length,
      improvements: group.filter((r) => r.status === 'improvement').length,
      unchanged: group.filter((r) => r.status === 'unchanged').length,
    });
  }
  aggregates.sort((a, b) => {
    // null-meanDelta evaluators sort last regardless of magnitude — using a
    // numeric sentinel like -1 collides when scores aren't bounded to [0, 1]
    // (an evaluator with mean Δ < -1.0 would sort behind a no-data bucket).
    if (a.meanDelta == null && b.meanDelta == null) return a.evaluator.localeCompare(b.evaluator);
    if (a.meanDelta == null) return 1;
    if (b.meanDelta == null) return -1;
    const diff = Math.abs(b.meanDelta) - Math.abs(a.meanDelta);
    if (diff !== 0) return diff;
    return a.evaluator.localeCompare(b.evaluator);
  });
  return aggregates;
}

function sortDiffRows(rows: BatchDiffRow[], sort: CompareSort): void {
  // Secondary sort is always (example, evaluator) so rendering is deterministic
  // even when many rows share a delta.
  const tiebreak = (a: BatchDiffRow, b: BatchDiffRow): number => {
    const exCmp = a.example.localeCompare(b.example);
    if (exCmp !== 0) return exCmp;
    return a.evaluator.localeCompare(b.evaluator);
  };
  switch (sort) {
    case 'abs-delta-desc':
      rows.sort((a, b) => {
        const aAbs = a.delta == null ? -1 : Math.abs(a.delta);
        const bAbs = b.delta == null ? -1 : Math.abs(b.delta);
        if (bAbs !== aAbs) return bAbs - aAbs;
        return tiebreak(a, b);
      });
      return;
    case 'delta-asc':
      rows.sort((a, b) => {
        // Nulls (incomparable) sort last regardless of direction.
        if (a.delta == null && b.delta == null) return tiebreak(a, b);
        if (a.delta == null) return 1;
        if (b.delta == null) return -1;
        if (a.delta !== b.delta) return a.delta - b.delta;
        return tiebreak(a, b);
      });
      return;
    case 'delta-desc':
      rows.sort((a, b) => {
        if (a.delta == null && b.delta == null) return tiebreak(a, b);
        if (a.delta == null) return 1;
        if (b.delta == null) return -1;
        if (a.delta !== b.delta) return b.delta - a.delta;
        return tiebreak(a, b);
      });
      return;
    case 'name':
      rows.sort(tiebreak);
      return;
  }
}

/**
 * The example a row belongs to, by its dataset name: a draft or preview stores it with a content
 * prefix (`6c3c5df1749c-ctr-02`), so both sides of a compare name `ctr-02` the same way.
 */
export function exampleLabelOf(row: { example?: string | null }): string {
  return row.example ? (caseIdOfExample(row.example) ?? row.example) : '(unknown)';
}

/** One example's run in an experiment: where it stands and, when it errored, why. */
export interface ComparedRunOutcome {
  example: string;
  outcome: string;
  error: string | null;
}

/** Ordering of outcomes for a compare: higher is better. */
const OUTCOME_RANK: Record<string, number> = { passed: 3, ungraded: 2, failed: 1, errored: 0 };

/** Whether an example's outcome got worse or better between two experiments (null: neither, or unknown). */
export function outcomeChange(before: string, after: string): 'worse' | 'better' | null {
  const a = OUTCOME_RANK[before];
  const b = OUTCOME_RANK[after];
  if (a === undefined || b === undefined || a === b) return null;
  return b < a ? 'worse' : 'better';
}

/** One experiment as a comparison reads it. */
export interface ComparedExperimentSide {
  id: string;
  /** Every run, errored ones included: which examples it ran and how each ended. */
  runs: readonly ComparedRunOutcome[];
  /** Its evaluator scores. */
  results: CompareInputRow[];
  /** Its outputs, to compare those too. Both sides or neither. */
  outputs?: ExperimentOutputRow[];
}

export type ComparedExampleStatus = 'worse' | 'better' | 'changed' | 'same';

export interface ComparedExample {
  example: string;
  /** `changed`: same outcome and scores, another output (only when outputs were compared). */
  status: ComparedExampleStatus;
  evaluators: Array<{
    name: string;
    before: number | null;
    after: number | null;
    delta: number | null;
  }>;
  /** Output paths that differ; null when outputs were not compared. */
  differences: Array<{ path: string; before: unknown; after: unknown }> | null;
  /** Set when the example's outcome changed (passed, failed, errored), with the run's error after. */
  outcome?: { before: string; after: string; error: string | null };
}

export interface ExperimentComparison {
  /** The experiment checked: its values are `after`. */
  after: string;
  /** The baseline it is compared with: its values are `before`. */
  before: string;
  /** Examples both experiments ran: what the comparison covers. */
  compared: number;
  same: boolean;
  /** Mean score per evaluator over the examples both ran, each side over the ones it scored. */
  evaluators: Array<{
    name: string;
    before: number | null;
    after: number | null;
    delta: number | null;
  }>;
  examples: ComparedExample[];
  worse: string[];
  better: string[];
  onlyIn: { after: string[]; before: string[] };
}

/**
 * Compares two experiments. An example is worse when its outcome dropped (passed, ungraded, failed,
 * errored) or an evaluator's score fell by more than `threshold`, better when neither happened and its
 * outcome rose or a score went up.
 */
export function compareExperiments(args: {
  before: ComparedExperimentSide;
  after: ComparedExperimentSide;
  threshold?: number;
}): ExperimentComparison {
  const { before, after, threshold = 0 } = args;
  const outputs = before.outputs && after.outputs ? [before.outputs, after.outputs] : null;
  const scores = buildBatchDiff({
    batchIdA: before.id,
    batchIdB: after.id,
    rowsA: before.results,
    rowsB: after.results,
    sort: 'abs-delta-desc',
    regressionThreshold: threshold,
  });
  const examples = new Map<string, ComparedExample>();
  const exampleOf = (raw: string): ComparedExample => {
    const name = unprefixed(raw);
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
  const outcomesBefore = new Map(before.runs.map((run) => [run.example, run]));
  const outcomesAfter = new Map(after.runs.map((run) => [run.example, run]));
  const ran = (side: Map<string, unknown>, names: string[]) =>
    [...new Set(names.map((name) => unprefixed(name)))].filter((name) => !side.has(name));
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
    const diff = buildExperimentOutputDiff({
      batchIdA: before.id,
      batchIdB: after.id,
      rowsA: outputs[0],
      rowsB: outputs[1],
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
      after: [...new Set([...onlyIn.after, ...diff.summary.onlyInB.map((n) => unprefixed(n))])],
      before: [...new Set([...onlyIn.before, ...diff.summary.onlyInA.map((n) => unprefixed(n))])],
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
  return {
    after: after.id,
    before: before.id,
    compared: list.length,
    same: list.length > 0 && list.every((e) => e.status === 'same'),
    evaluators,
    examples: list,
    worse: list.filter((e) => e.status === 'worse').map((e) => e.example),
    better: list.filter((e) => e.status === 'better').map((e) => e.example),
    onlyIn,
  };
}

/** An example's dataset name without a draft's content prefix. */
function unprefixed(name: string): string {
  return caseIdOfExample(name) ?? name;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}
