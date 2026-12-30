import { z } from 'zod';

export const ScoreInUnitInterval = z
  .number()
  .min(0, { message: 'score must be >= 0' })
  .max(1, { message: 'score must be <= 1' });

/**
 * Workflow-level pass threshold used when a config sets neither a workflow-level
 * threshold nor any legacy per-evaluator thresholds to derive one from.
 */
export const DEFAULT_PASS_THRESHOLD = 0.7;

/**
 * Description shared by the legacy per-evaluator `passThreshold` fields. Pass/fail
 * now uses the single workflow-level threshold; this value is retained only so
 * configs authored before that change keep their original run gate (see
 * `resolveWorkflowPassThreshold`).
 */
export const LEGACY_EVALUATOR_THRESHOLD_DESCRIPTION =
  'Legacy per-evaluator pass threshold. Pass/fail now uses the single workflow-level pass threshold; this is read only to preserve the run gate of configs authored before the single-threshold model.';

/**
 * Resolve the single workflow-level pass threshold that governs both the
 * run-level gate and every evaluator's pass display.
 *
 *   1. An explicit workflow-level `passThreshold` always wins.
 *   2. Otherwise, for configs authored before the single-threshold model (which
 *      baked a `passThreshold` on every evaluator but never a workflow-level
 *      one), derive the weighted mean of those per-evaluator thresholds — this
 *      preserves the exact run gate those configs ran under, with no migration.
 *   3. Otherwise fall back to {@link DEFAULT_PASS_THRESHOLD}.
 *
 * This is the one place "what is the pass threshold" is decided, so the worker,
 * the dashboards, and the API all agree on a single number.
 */
export function resolveWorkflowPassThreshold(config: {
  passThreshold?: number | null;
  evaluators: ReadonlyArray<{ weight?: number; config: { passThreshold?: number | null } }>;
}): number {
  if (typeof config.passThreshold === 'number') return config.passThreshold;
  let weightedSum = 0;
  let totalWeight = 0;
  for (const evaluator of config.evaluators) {
    const threshold = evaluator.config?.passThreshold;
    const weight = evaluator.weight ?? 1;
    if (typeof threshold === 'number' && weight > 0) {
      weightedSum += threshold * weight;
      totalWeight += weight;
    }
  }
  return totalWeight > 0 ? weightedSum / totalWeight : DEFAULT_PASS_THRESHOLD;
}
