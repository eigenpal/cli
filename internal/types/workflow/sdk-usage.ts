/**
 * What an SDK 1.0 workflow uses besides its code, read statically from its manifest's outline:
 * which of the project's default models (`eigenpal.config.ts` `models`) apply to it. Nothing runs.
 * (The shared resources it uses are files it imports: the build's import graph covers them.)
 *
 * The answers are conservative: a model setting written as code counts as using every default,
 * so a reader never skips a workflow that might depend on what changed.
 *
 * Read by pull request checks (a model change runs only those workflows' evals).
 */
import { PROJECT_MODEL_ROLES, type ProjectModelRole } from '../git-source/project-config';

export interface WorkflowUsage {
  /** The default model roles that apply to some step or evaluator of it. */
  models: ProjectModelRole[];
}

type OutlineRecord = Record<string, unknown>;

const record = (value: unknown): OutlineRecord | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as OutlineRecord) : null;

/** Each outline node, at any depth (branch and loop groups). */
function* nodesOf(outline: unknown): Generator<OutlineRecord> {
  if (!Array.isArray(outline)) return;
  for (const item of outline) {
    const node = record(item);
    if (!node) continue;
    yield node;
    if (Array.isArray(node.groups))
      for (const group of node.groups) yield* nodesOf(record(group)?.nodes);
  }
}

/** Whether a step's settings name a model of their own (a plain string). */
function namesModel(settings: OutlineRecord | null, keys: readonly string[]): boolean {
  return !!settings && keys.some((key) => typeof settings[key] === 'string' && settings[key]);
}

/**
 * What a workflow's manifest uses. `manifest` is the SDK manifest (`workflow.describe()`), as the
 * build writes it; anything else reads as using nothing.
 */
export function workflowUsage(manifest: unknown): WorkflowUsage {
  const root = record(manifest) ?? {};
  const models = new Set<ProjectModelRole>();
  const workflowModel = typeof root.model === 'string' && root.model.length > 0;
  for (const node of nodesOf(root.outline)) {
    if (node.kind !== 'step' || typeof node.type !== 'string') continue;
    const settings = record(node.settings);
    if (node.type === 'ai.parse') {
      // `models.ocr` pins the OCR model; vision and enrichment may still use the default.
      if (!namesModel(record(settings?.models), ['ocr'])) models.add('ocr');
      if (!workflowModel) models.add('default');
      continue;
    }
    if (node.type.startsWith('ai.') && !workflowModel && !namesModel(settings, ['model']))
      models.add('default');
  }
  // Evaluators may be LLM judges that name no model.
  if (record(root.evaluation)) models.add('judge');
  return {
    models: PROJECT_MODEL_ROLES.filter((role) => models.has(role)),
  };
}
