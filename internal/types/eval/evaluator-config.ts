import { z } from 'zod';
import { ReasoningEffortSchema } from '../client/ai-client';
import { compileTypedScript } from '../typed-script';
import { ExactDiffConfigSchema } from './exact-diff-config';
import { LEGACY_EVALUATOR_THRESHOLD_DESCRIPTION, ScoreInUnitInterval } from './pass-threshold';

/**
 * Evaluator configuration — stored in `automations.eval_config_yaml` as YAML, parsed into this shape.
 * Every evaluator returns a normalized score in [0, 1]; multiple evaluators combine into a
 * weighted mean per execution.
 */

export const EvaluatorTypeSchema = z
  .enum(['exact-diff', 'llm-judge', 'custom-script'])
  .describe('Evaluator implementation selected by each evaluators.yaml entry.');
export type EvaluatorType = z.infer<typeof EvaluatorTypeSchema>;

/** Minimum prompt-extension length for an `llm-judge` evaluator. Below this
 *  the prompt has no useful criteria and the LLM invents its own rubric. */
export const LLM_JUDGE_PROMPT_MIN_LENGTH = 10;

// ------- llm-judge config -------

export const JudgeModeSchema = z.enum(['continuous', 'discrete']);
export type JudgeMode = z.infer<typeof JudgeModeSchema>;

const LabelsRecord = z.record(z.string().min(1), ScoreInUnitInterval);

export const LlmJudgeConfigSchema = z
  .object({
    model: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Which LLM grades the output. Falls back to the workspace's default LLM provider when unset."
      ),
    reasoningEffort: ReasoningEffortSchema.optional().describe(
      "Reasoning effort for models that support it. Omit to use the selected model's default."
    ),
    mode: JudgeModeSchema.default('continuous').describe(
      'Continuous = the LLM returns a free-form score in [0, 1]. Discrete = the LLM picks one of your labels and the score is looked up from the table.'
    ),
    labels: LabelsRecord.optional().describe(
      'Allowed labels and the score each maps to. Required in discrete mode. The judge MUST return one of these labels; each score must be in [0, 1].'
    ),
    passThreshold: ScoreInUnitInterval.optional().describe(LEGACY_EVALUATOR_THRESHOLD_DESCRIPTION),
    promptExtension: z
      .string()
      .trim()
      .min(
        LLM_JUDGE_PROMPT_MIN_LENGTH,
        `judge prompt is required: describe what makes a good answer for this workflow (≥${LLM_JUDGE_PROMPT_MIN_LENGTH} chars). An empty prompt makes the model invent its own scoring criteria.`
      )
      .describe(
        'Required. Evaluation criteria appended to the judge prompt: describe what makes a good answer for this workflow (tone, completeness, edge cases). Cannot be empty: an empty prompt yields the model inventing its own criteria.'
      ),
    docLabel: z
      .string()
      .default('output')
      .describe(
        "Name the judge uses to refer to the output in its prompt (e.g. 'invoice', 'extraction'). Default is 'output'."
      ),
  })
  .superRefine((val, ctx) => {
    if (val.mode === 'discrete') {
      if (!val.labels || Object.keys(val.labels).length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'discrete mode requires at least one label in `labels`',
          path: ['labels'],
        });
      }
    }
  });
export type LlmJudgeConfig = z.infer<typeof LlmJudgeConfigSchema>;

// ------- custom-script config -------

/**
 * Single source of truth for the custom-script function contract. Surfaced
 * verbatim in (a) the schema's `function.describe()` (so JSON Schema consumers
 * and the evaluator reference in `eigenpal docs` see it), and
 * (b) the dashboard help blurb above the editor.
 */
export const CUSTOM_SCRIPT_CONTRACT = {
  expected: "the example's expected-output envelope (`{ data: ... }`)",
  actual: 'the workflow result envelope (`{ data: ..., files?: ... }`)',
  returns: 'a number in [0, 1] (the `: number` annotation is required)',
  throws: 'caught and scored as 0',
} as const;

/**
 * Hard cap on the `function` string length. Server-side this avoids spending
 * V8 parse time on multi-MB attacker-controlled JS during YAML load + form
 * save (each fires a Babel parse and a body-extraction scan). Any
 * legitimate scoring function fits comfortably under 10 KB; if you need
 * more, the logic belongs in a workflow step, not an evaluator.
 */
export const CUSTOM_SCRIPT_MAX_BYTES = 10_000;

/** Hard caps on user-tunable sandbox limits. `CUSTOM_SCRIPT_MAX_MEMORY_MB`
 *  matches the worker's `SCRIPT_MAX_MEMORY_BYTES` (50 MB) default, so a YAML
 *  config the runtime would clamp is rejected at parse time instead.
 *
 *  `CUSTOM_SCRIPT_MAX_TIMEOUT_MS` deliberately sits ABOVE the worker's
 *  EFFECTIVE script ceiling. The worker env still defaults
 *  `SCRIPT_MAX_TIMEOUT_MS` to 30 s, but QuickJS `evalCode` is synchronous on
 *  the worker's main thread, so `clampScriptTimeoutToLiveness`
 *  (`packages/worker/src/sandbox/config.ts`) lowers the runtime ceiling to
 *  `HEALTH_LIVENESS_STALE_MS` minus a heartbeat margin, which is 25 s with
 *  shipped defaults. That keeps a busy-loop script from blocking lease
 *  renewals and the health heartbeat past the liveness window.
 *
 *  The worker clamps with `Math.min`, so a config above the runtime ceiling
 *  is accepted here and simply runs shorter. This schema ceiling stays at
 *  30 s so an operator who widens `HEALTH_LIVENESS_STALE_MS` does not also
 *  have to change a published schema. The gap is deliberate: do not read the
 *  30 s here as a promise that a 30 s script will run to completion.
 *  Bumping the worker env ABOVE these values is still a config drift bug. */
export const CUSTOM_SCRIPT_MAX_TIMEOUT_MS = 30_000;
export const CUSTOM_SCRIPT_MAX_MEMORY_MB = 50;

const CUSTOM_SCRIPT_FUNCTION_DESCRIPTION =
  `Full TypeScript source for optional \`type\` aliases plus \`function scoreScript(expected, actual): number { ... }\`. ` +
  `Receives \`expected\` (${CUSTOM_SCRIPT_CONTRACT.expected}) ` +
  `and \`actual\` (${CUSTOM_SCRIPT_CONTRACT.actual}), returns ${CUSTOM_SCRIPT_CONTRACT.returns}. ` +
  `The \`: number\` return-type annotation is required and enforced at parse time. ` +
  `Throws are ${CUSTOM_SCRIPT_CONTRACT.throws}.`;

export const CustomScriptConfigSchema = z.object({
  // Stored as the full typed score source: optional type aliases plus
  // `function scoreScript(expected, actual): number { ... }`. Compiled via
  // the shared `compileTypedScript({ kind: 'evaluator' })` pipeline — same
  // module the worker uses at runtime, so push-time and run-time enforcement
  // are byte-identical. Wrong name, wrong params, missing or non-`number`
  // return annotation, async/import/require, all rejected here.
  function: z
    .string()
    .min(1, { message: 'required' })
    .max(CUSTOM_SCRIPT_MAX_BYTES, {
      message: `must be ≤ ${CUSTOM_SCRIPT_MAX_BYTES} bytes`,
    })
    .describe(CUSTOM_SCRIPT_FUNCTION_DESCRIPTION)
    .superRefine((fn, ctx) => {
      const result = compileTypedScript({ kind: 'evaluator', source: fn });
      if (result.ok) return;
      for (const issue of result.issues) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: issue.message });
      }
    }),
  timeoutMs: z
    .number()
    .int()
    .positive()
    .max(CUSTOM_SCRIPT_MAX_TIMEOUT_MS, {
      message: `must be ≤ ${CUSTOM_SCRIPT_MAX_TIMEOUT_MS} ms`,
    })
    .default(5000)
    .describe(
      'Maximum wall-clock time the script can run before it is killed and the run is marked failed.'
    ),
  memoryLimitMb: z
    .number()
    .int()
    .positive()
    .max(CUSTOM_SCRIPT_MAX_MEMORY_MB, {
      message: `must be ≤ ${CUSTOM_SCRIPT_MAX_MEMORY_MB} MB`,
    })
    .default(10)
    .describe(
      'Maximum memory the sandbox may allocate. Increase if the script processes large arrays or strings.'
    ),
  passThreshold: ScoreInUnitInterval.optional().describe(LEGACY_EVALUATOR_THRESHOLD_DESCRIPTION),
});
export type CustomScriptConfig = z.infer<typeof CustomScriptConfigSchema>;

// ------- evaluator entry (discriminated union on `type`) -------

export const EvaluatorBaseEntrySchema = z.object({
  name: z
    .string()
    .min(1)
    .max(64)
    // Kebab-case, or a name `.defineEvaluator()` takes: the stored evaluators of an SDK workflow keep theirs.
    .regex(
      /^([a-z0-9-]+|[a-zA-Z][a-zA-Z0-9_-]*)$/,
      'name must use letters, numbers, hyphens or underscores'
    )
    .describe(
      'Identifier used in eval results and the weighted-mean formula. Use a short kebab-case slug like header-exact or covenants-recall.'
    ),
  description: z
    .string()
    .trim()
    .max(500)
    .optional()
    .describe(
      'One-sentence explanation, in business language, of what this evaluator measures and why a stakeholder should care. Shown in the dashboard to non-technical reviewers (legal, ops, finance) who never see the YAML or judge prompt. Skip implementation detail (model names, thresholds, dot-paths); those live in `config`.'
    ),
  weight: z
    .number()
    .min(0)
    .default(1)
    .describe(
      'Relative importance in the weighted mean. The overall score is Σ(weightᵢ × scoreᵢ) / Σweight. Set to 0 to score-only without affecting overall.'
    ),
});

export const EvaluatorConfigSchema = z.discriminatedUnion('type', [
  EvaluatorBaseEntrySchema.extend({
    type: z.literal('exact-diff').describe('Deterministic structured-output comparison.'),
    config: ExactDiffConfigSchema.describe('Configuration for exact-diff.'),
  }),
  EvaluatorBaseEntrySchema.extend({
    type: z.literal('llm-judge').describe('Model-graded semantic comparison.'),
    config: LlmJudgeConfigSchema.describe('Configuration for llm-judge.'),
  }),
  EvaluatorBaseEntrySchema.extend({
    type: z.literal('custom-script').describe('Typed deterministic scoring script.'),
    config: CustomScriptConfigSchema.describe('Configuration for custom-script.'),
  }),
]);
export type EvaluatorConfig = z.infer<typeof EvaluatorConfigSchema>;

export const EvalConfigYamlSchema = z
  .object({
    evaluators: z
      .array(EvaluatorConfigSchema)
      .max(32)
      .default([])
      .describe('Evaluator entries run after each experiment execution.'),
    /**
     * Single workflow-level pass threshold in [0, 1] and the source of truth for
     * pass/fail across the worker and the dashboards: a run passes when its
     * weighted-mean score across evaluators clears this number, and every
     * evaluator's own pass display is decided against it too. Optional on disk —
     * when omitted, `resolveWorkflowPassThreshold` derives it (preserving the run
     * gate of older per-evaluator configs), so always resolve through that helper
     * rather than reading this field directly.
     */
    passThreshold: ScoreInUnitInterval.optional().describe(
      'Workflow-level pass threshold for the weighted mean score. When omitted, legacy evaluator thresholds are combined for compatibility, otherwise the platform default is 0.7.'
    ),
  })
  .superRefine((suite, ctx) => {
    const names = new Set<string>();
    suite.evaluators.forEach((evaluator, index) => {
      if (names.has(evaluator.name))
        ctx.addIssue({
          code: 'custom',
          path: ['evaluators', index, 'name'],
          message: 'Evaluator names must be unique.',
        });
      names.add(evaluator.name);
    });
  });
export type EvalConfigYaml = z.infer<typeof EvalConfigYamlSchema>;

/**
 * Whether one stored evaluator result reads as passed, the same everywhere it is shown (run view,
 * experiments, CLI): null without a score (not scored), false when it errored, false when an exact
 * comparison found a field that differs (its score is partial credit; the pass rule still decides the
 * example), else whether the score reaches the workflow's pass threshold.
 *
 * That threshold is for the example's weighted score. In an example that passed (`examplePassed`), a
 * score below it failed nothing: null, never a failure.
 */
export function evaluatorResultPassed(
  result: { score: number | null; error?: string | null; details?: unknown },
  threshold: number,
  examplePassed: boolean | null | undefined
): boolean | null {
  if (result.score === null) return null;
  if (result.error != null || !Number.isFinite(result.score)) return false;
  if (hasFieldDifferences(result.details)) return false;
  if (result.score >= threshold) return true;
  return examplePassed ? null : false;
}

/** An exact comparison's details that list at least one field that differs. */
function hasFieldDifferences(details: unknown): boolean {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return false;
  const { mismatches, mismatchedPaths } = details as {
    mismatches?: unknown;
    mismatchedPaths?: unknown;
  };
  return (
    (Array.isArray(mismatches) && mismatches.length > 0) ||
    (Array.isArray(mismatchedPaths) && mismatchedPaths.length > 0)
  );
}

// ------- evaluator result (what evaluators return; what the dispatcher persists) -------

export const EvaluatorResultSchema = z.object({
  // Null means the evaluator was not applicable for this example and should
  // not contribute to weighted aggregate scoring.
  score: ScoreInUnitInterval.nullable(),
  passed: z.boolean().nullable(),
  label: z.string().optional(),
  details: z.unknown(),
});
export type EvaluatorResult = z.infer<typeof EvaluatorResultSchema>;

/**
 * Weighted mean of scores, skipping weight-zero and null-score entries from the denominator.
 * Returns null if there are no contributing evaluators.
 */
export function combineEvalScores(
  results: Array<{ score: number | null; weight: number }>
): number | null {
  let numerator = 0;
  let denominator = 0;
  for (const r of results) {
    if (r.weight <= 0 || r.score === null) continue;
    numerator += r.score * r.weight;
    denominator += r.weight;
  }
  if (denominator === 0) return null;
  return numerator / denominator;
}

/** Undefined means Studio-managed; an explicit empty suite remains code-owned. */
export function workflowEvaluationFromDefinition(definition: unknown): EvalConfigYaml | undefined {
  if (!definition || typeof definition !== 'object' || !('evaluation' in definition))
    return undefined;
  const evaluation = (definition as { evaluation?: unknown }).evaluation;
  return evaluation === undefined ? undefined : EvalConfigYamlSchema.parse(evaluation);
}
