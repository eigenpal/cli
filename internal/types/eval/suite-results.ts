/**
 * Eval suites (an automation's `dataset/` examples) and their results, shared by the CLI
 * (`eigenpal eval`) and the server's pull request check, so both gate
 * regressions the same way.
 *
 * `eigenpal eval` imports its cases as draft examples named
 * `<12 hex digest>-<case id>` (a changed case is a new example). The pull
 * request check imports nothing: it runs the dataset's own examples, and tags
 * each run of a live baseline with its case's content digest (`evalCaseTag`),
 * so results recorded for old content are never compared with new content.
 *
 * The comparison is pure. Deltas are computed over the cases both sides ran,
 * so adding or removing cases never reads as a regression by itself. A case
 * that timed out or errored counts as not passed.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { z } from 'zod';
import { percentLabel } from './percent-label';

export const EvalSuiteSchema = z.object({
  kind: z.literal('eval-suite'),
  id: z.string().min(1),
  // `id` is optional: an automation without one is named by its folder.
  automation: z.object({
    kind: z.enum(['workflow', 'agent']),
    id: z.string().min(1).optional(),
  }),
  cases: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        input: z.record(z.string(), z.unknown()),
        expected: z.unknown().optional(),
        /** The example's `meta.json` (step overrides, review fixture). */
        meta: z.record(z.string(), z.unknown()).optional(),
      })
    )
    .min(1),
});
export type EvalSuite = z.infer<typeof EvalSuiteSchema>;
export type EvalSuiteCase = EvalSuite['cases'][number];

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * The dataset example name of a case whose fixtures are resolved (`$inline`):
 * `<12 hex digest>-<case id>`, the same for the same content everywhere.
 */
export function evalCaseExampleName(suiteId: string, item: EvalSuiteCase): string {
  const digest = hex(sha256(new TextEncoder().encode(JSON.stringify([suiteId, item])))).slice(
    0,
    12
  );
  return `${digest}-${item.id}`;
}

/** The case id of an example name (`<12 hex digest>-<case id>`), or null for another name. */
export function caseIdOfExample(name: string | null | undefined): string | null {
  return name ? (/^[0-9a-f]{12}-(.+)$/.exec(name)?.[1] ?? null) : null;
}

/** What `workflow_executions.example_id` stores for the dataset example `name`. */
export const storedExampleId = (name: string): string => `name:${encodeURIComponent(name)}`;

/** The example name in a stored `example_id`, or null when it holds none. */
export function exampleNameOfStoredId(id: string | null | undefined): string | null {
  if (!id?.startsWith('name:')) return null;
  const name = id.slice('name:'.length);
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

const CASE_TAG = 'eigenpal:case:';

/** The run tag naming the content of the dataset example the run was graded against. */
export const evalCaseTag = (digest: string): string => `${CASE_TAG}${digest}`;

/** The digest of a run's `evalCaseTag`, or null without one. */
export function evalCaseDigestOfTags(tags: readonly string[] | null | undefined): string | null {
  return tags?.find((tag) => tag.startsWith(CASE_TAG))?.slice(CASE_TAG.length) ?? null;
}

export type EvalCaseOutcome = 'passed' | 'failed' | 'errored' | 'ungraded' | 'timeout';

export type EvalCase = {
  /** The case id: the example's folder name. */
  caseId: string;
  outcome: EvalCaseOutcome;
  /** The run's weighted evaluator score, 0 to 1, when graded. */
  score: number | null;
  /** Each evaluator's score for this case, by evaluator name. */
  evaluators: Record<string, number | null>;
  /** Why the run failed, for an errored case. */
  error?: string;
  /** The organization had no credits for it: it was not started, or stopped on the way. It says nothing of the case. */
  withoutCredits?: true;
};

/** Why an example of an experiment never ran, on its cancelled run. */
export const EXAMPLE_WITHOUT_CREDITS = 'Not started: your organization ran out of credits.';

export type EvalRunResult = {
  experimentId: string;
  /** The version the cases ran on (a preview draft or the live version). */
  version: string;
  cases: EvalCase[];
};

export type EvalStats = {
  cases: number;
  passed: number;
  passRate: number;
  /** Mean over the cases that have a score: errored and timed-out cases have none. */
  meanScore: number | null;
  /** Cases with a score, which `meanScore` covers. */
  scored: number;
  /** Cases that errored or timed out: not passed, and not in `meanScore`. */
  errored: number;
  evaluators: Record<string, number | null>;
};

export type EvalComparison = {
  workflow: string;
  current: EvalStats & { experimentId: string; version: string };
  baseline: (EvalStats & { experimentId: string; version: string }) | null;
  /** Cases both sides ran; deltas are over these. */
  compared: number;
  deltas: {
    passRate: number | null;
    meanScore: number | null;
    evaluators: Array<{
      name: string;
      current: number | null;
      baseline: number | null;
      delta: number | null;
    }>;
  };
  /** Cases that passed on the live build and do not pass on the preview. */
  broken: Array<{ caseId: string; outcome: EvalCaseOutcome }>;
  /** Cases that did not pass on the live build and pass on the preview. */
  fixed: string[];
  /** Why this counts as a regression at the threshold; empty when it does not. */
  regressions: string[];
};

const EPSILON = 1e-9;

function mean(values: Array<number | null>): number | null {
  const numbers = values.filter((value): value is number => typeof value === 'number');
  return numbers.length ? numbers.reduce((sum, value) => sum + value, 0) / numbers.length : null;
}

export function evalStats(cases: readonly EvalCase[]): EvalStats {
  const passed = cases.filter((item) => item.outcome === 'passed').length;
  const names = [...new Set(cases.flatMap((item) => Object.keys(item.evaluators)))].sort();
  return {
    cases: cases.length,
    passed,
    passRate: cases.length ? passed / cases.length : 0,
    meanScore: mean(cases.map((item) => item.score)),
    scored: cases.filter((item) => typeof item.score === 'number').length,
    errored: cases.filter((item) => item.outcome === 'errored' || item.outcome === 'timeout')
      .length,
    evaluators: Object.fromEntries(
      names.map((name) => [name, mean(cases.map((item) => item.evaluators[name] ?? null))])
    ),
  };
}

const points = (delta: number) => `${delta > 0 ? '+' : ''}${(delta * 100).toFixed(1)} points`;
/** A score (0 to 1) with two decimals. As in `percentLabel`, only a full one reads 1.00 and only none 0.00. */
export function scoreLabel(value: number): string {
  const label = value.toFixed(2);
  if (label === '1.00' && value < 1) return (Math.floor(value * 1000) / 1000).toFixed(3);
  if (label === '0.00' && value > 0) return (Math.ceil(value * 1000) / 1000).toFixed(3);
  return label;
}

function difference(current: number | null, baseline: number | null): number | null {
  return current === null || baseline === null ? null : current - baseline;
}

/**
 * Compare a preview's eval results with the live build's. `threshold` is the
 * largest drop (0 to 1, in pass rate or score) that is not a regression; 0
 * makes any drop one.
 */
export function compareEvalRuns(
  workflow: string,
  current: EvalRunResult,
  baseline: EvalRunResult | null,
  threshold = 0
): EvalComparison {
  const currentStats = {
    ...evalStats(current.cases),
    experimentId: current.experimentId,
    version: current.version,
  };
  const empty: EvalComparison = {
    workflow,
    current: currentStats,
    baseline: null,
    compared: 0,
    deltas: { passRate: null, meanScore: null, evaluators: [] },
    broken: [],
    fixed: [],
    regressions: [],
  };
  if (!baseline) return empty;
  const before = new Map(baseline.cases.map((item) => [item.caseId, item]));
  const shared = current.cases.filter((item) => before.has(item.caseId));
  const baselineStats = {
    ...evalStats(baseline.cases),
    experimentId: baseline.experimentId,
    version: baseline.version,
  };
  if (!shared.length) return { ...empty, baseline: baselineStats };
  const now = evalStats(shared);
  const then = evalStats(shared.map((item) => before.get(item.caseId)!));
  const names = [
    ...new Set([...Object.keys(now.evaluators), ...Object.keys(then.evaluators)]),
  ].sort();
  const deltas = {
    passRate: now.passRate - then.passRate,
    meanScore: difference(now.meanScore, then.meanScore),
    evaluators: names.map((name) => ({
      name,
      current: now.evaluators[name] ?? null,
      baseline: then.evaluators[name] ?? null,
      delta: difference(now.evaluators[name] ?? null, then.evaluators[name] ?? null),
    })),
  };
  const broken = shared
    .filter((item) => item.outcome !== 'passed' && before.get(item.caseId)!.outcome === 'passed')
    .map((item) => ({ caseId: item.caseId, outcome: item.outcome }));
  const fixed = shared
    .filter((item) => item.outcome === 'passed' && before.get(item.caseId)!.outcome !== 'passed')
    .map((item) => item.caseId);
  const limit = -Math.max(0, threshold) - EPSILON;
  const regressions: string[] = [];
  if (deltas.passRate < limit)
    regressions.push(
      `pass rate ${percentLabel(then.passRate)} -> ${percentLabel(now.passRate)} (${points(deltas.passRate)})`
    );
  if (deltas.meanScore !== null && deltas.meanScore < limit)
    regressions.push(
      `score ${scoreLabel(then.meanScore!)} -> ${scoreLabel(now.meanScore!)} (${points(deltas.meanScore)})`
    );
  for (const item of deltas.evaluators)
    if (item.delta !== null && item.delta < limit)
      regressions.push(
        `${item.name} ${scoreLabel(item.baseline!)} -> ${scoreLabel(item.current!)} (${points(item.delta)})`
      );
  return {
    workflow,
    current: currentStats,
    baseline: baselineStats,
    compared: shared.length,
    deltas,
    broken,
    fixed,
    regressions,
  };
}
