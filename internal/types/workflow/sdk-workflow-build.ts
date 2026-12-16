// Building a stored workflow validates the evaluator plan. Reading its input
// fields in Studio doesn't need the evaluator compiler or the Git file readers.
import { emailIsOn } from '../automation/triggers';
import type { EvalConfigYaml, EvaluatorConfig } from '../eval/evaluator-config';
import { CompiledEvaluationSchema } from '../git-source/agent-definition';
import { manifestPropertyOrder, propertyOrderOf } from './schema-order';
import { SDK_ENGINE, type SdkWorkflowDefinition, type SdkWorkflowManifest } from './sdk-definition';
import { engineWebhookOptions } from './webhook-trigger';

/**
 * Today's trigger methods of an SDK workflow, projected from its manifest at the edge, so every reader of
 * `triggerMethods` (trigger rows, the webhook endpoint) treats it as it treats a YAML
 * workflow. API and dashboard runs carry the input schema.
 */
export function sdkTriggerMethods(manifest: SdkWorkflowManifest): Array<Record<string, unknown>> {
  const t = manifest.triggers ?? {};
  const inputSchema = manifest.inputSchema ? { inputSchema: manifest.inputSchema } : {};
  return [
    ...(t.api !== false ? [{ type: 'api', ...inputSchema }] : []),
    { type: 'manual', ...(t.manual === false ? { enabled: false } : {}), ...inputSchema },
    ...(t.webhook ? [{ ...engineWebhookOptions(t.webhook), type: 'webhook' }] : []),
    ...(emailIsOn(t.email) ? [{ type: 'email' }] : []),
  ];
}

/** Stands where the stored shape wants a script: a custom evaluator's code stays in the workflow's bundle. */
const CODE_EVALUATOR_SCRIPT = `function scoreScript(expected: unknown, actual: unknown): number {
  // This evaluator is written in the workflow code (.defineEvaluator in workflow.ts) and runs from there.
  throw new Error('This evaluator runs from the workflow code');
}
`;

/**
 * The manifest's evaluator plan in the shape of the stored `evaluation`, which Studio, the public evaluators
 * read and the dashboards use: names, types, weights, the pass mark and what a built-in evaluator declares.
 * Left out, because the plan does not hold it: descriptions, the code of selectors and custom scores, and a
 * callback pass rule (every evaluator then weighs 1 and there is no pass mark). A projection for readers
 * only: the worker scores `manifest.evaluation`. Undefined without a plan.
 */
export function sdkStoredEvaluation(manifest: SdkWorkflowManifest): EvalConfigYaml | undefined {
  const plan = CompiledEvaluationSchema.safeParse(manifest.evaluation);
  if (!plan.success) return undefined;
  const { evaluators, pass } = plan.data;
  return {
    evaluators: Object.entries(evaluators).map(([name, evaluator]) => {
      const base = { name, weight: pass.kind === 'weighted' ? (pass.weights[name] ?? 0) : 1 };
      return (
        evaluator.kind === 'exact_diff'
          ? { ...base, type: 'exact-diff', config: evaluator.options ?? {} }
          : evaluator.kind === 'llm_judge'
            ? {
                ...base,
                type: 'llm-judge',
                config: {
                  promptExtension: evaluator.prompt,
                  ...(evaluator.model ? { model: evaluator.model } : {}),
                },
              }
            : { ...base, type: 'custom-script', config: { function: CODE_EVALUATOR_SCRIPT } }
      ) as EvaluatorConfig;
    }),
    ...(pass.kind === 'weighted' ? { passThreshold: pass.threshold } : {}),
  };
}

/** The stored definition of one workflow of a build: its manifest, the project bundle, the triggers. */
export function sdkWorkflowDefinition(input: {
  manifest: SdkWorkflowManifest;
  sdkVersion: string;
  bundle: { sha256: string; code?: string };
  projectBuildId?: string;
  projectModels?: { default?: string; judge?: string; ocr?: string } | null;
}): SdkWorkflowDefinition {
  const { manifest } = input;
  const evaluation = sdkStoredEvaluation(manifest);
  // Stored as jsonb, which sorts object keys by length: keep the declared order of the inputs and outputs
  // beside the manifest (which stays exactly what the build described).
  // A build records the declared order in the manifest, whose own keys canonical JSON sorted.
  const inputOrder =
    manifestPropertyOrder(manifest, 'inputSchema') ?? propertyOrderOf(manifest.inputSchema);
  const outputOrder =
    manifestPropertyOrder(manifest, 'outputSchema') ?? propertyOrderOf(manifest.outputSchema);
  return {
    engine: SDK_ENGINE,
    sdkVersion: input.sdkVersion,
    name: manifest.name,
    ...(manifest.description ? { description: manifest.description } : {}),
    // Readers of today's definitions: the version label, enabled, triggers, evaluators. The evaluator plan
    // that scores is the manifest's (`manifest.evaluation`, the shape agents compile to).
    ...(evaluation ? { evaluation } : {}),
    version: '1.0.0',
    enabled: manifest.enabled !== false,
    triggerMethods: sdkTriggerMethods(manifest),
    steps: [],
    manifest,
    ...(inputOrder || outputOrder
      ? {
          propertyOrder: {
            ...(inputOrder ? { inputSchema: inputOrder } : {}),
            ...(outputOrder ? { outputSchema: outputOrder } : {}),
          },
        }
      : {}),
    bundle: input.bundle.sha256,
    ...(input.bundle.code !== undefined
      ? { bundles: { [input.bundle.sha256]: input.bundle.code } }
      : {}),
    ...(input.projectBuildId ? { projectBuildId: input.projectBuildId } : {}),
    ...(input.projectModels && Object.keys(input.projectModels).length
      ? { projectModels: input.projectModels }
      : {}),
  };
}
