/**
 * The models a project pins (`eigenpal.config.ts` `models`, `environments.<env>.models`, and the models its
 * code names) checked against one installation's model catalog. The server build (which a promotion's
 * receiving environment runs too) and `eigenpal check` (against the signed-in installation) ask this, so a
 * model an environment cannot run is refused before anything goes live there, with the role, the id and
 * the fix (PROJECT_CONFIG_SPEC 3.3). Only the organization's and the installation's defaults may fall
 * back; a pinned model never does.
 */
import type { ProjectModelRole, ProjectModels } from './project-config';

/** An installation model role (`eigenpal.installation.yaml`): workflowStep, agentInference, judge, ocr. */
type ModelRole = string;

/** What a check needs to know about an installation's models. */
export interface ModelCatalogView {
  /** Whether the catalog offers `id` (or an alias of it) with `role`. */
  supports(id: string, role: ModelRole): boolean;
  /** Whether the catalog offers the OCR model `id`. */
  offersOcr(id: string): boolean;
  /** Whether the installation's parsing policy (`deployment.parsing.allowedProviders`) permits `id`. */
  permitted(id: string): boolean;
}

/** A catalog view from plain lists (`GET /api/v1/models`, tests). */
export function modelCatalogFromList(input: {
  models: Array<{ id: string; roles: readonly string[]; aliases?: readonly string[] }>;
  allowedProviders?: readonly string[];
}): ModelCatalogView {
  const find = (id: string) =>
    input.models.find((m) => m.id === id || (m.aliases ?? []).includes(id));
  return {
    supports: (id, role) => !!find(id)?.roles.includes(role),
    offersOcr: (id) => !!find(id)?.roles.includes('ocr'),
    permitted: (id) => !input.allowedProviders || input.allowedProviders.includes(id),
  };
}

/** The installation roles a project model role needs. */
export const PROJECT_ROLE_FEATURES: Record<ProjectModelRole, readonly ModelRole[]> = {
  default: ['workflowStep', 'agentInference'],
  judge: ['judge'],
  ocr: ['ocr'],
};

const ROLE_USE: Record<ProjectModelRole, string> = {
  default: 'AI steps and agents',
  judge: 'LLM-judge evaluators',
  ocr: 'document parsing',
};

/** A model named in code: where it is and what it is used for. */
export interface CodeModel {
  /** Who names it: `workflow invoices` or `agent triage`. */
  where: string;
  model: string;
  /** What the model must do: `workflowStep` for a workflow, `agentInference` for an agent. */
  role: ModelRole;
}

/**
 * Why `models` (the project's models for `environment`, `projectModelsFor`) and the models `code` names
 * cannot run on this installation; empty when they all can. `sources` says which roles the environment's
 * own entry set, so the fix names the right line.
 */
export function projectModelProblems(input: {
  models: ProjectModels;
  environment: string | null;
  catalog: ModelCatalogView;
  code?: readonly CodeModel[];
  sources?: Partial<Record<ProjectModelRole, 'project' | 'environment'>>;
}): string[] {
  const { catalog, environment } = input;
  const here = environment ? `in ${environment}` : 'on this installation';
  const problems: string[] = [];
  for (const role of ['default', 'judge', 'ocr'] as const) {
    const id = input.models[role];
    if (!id) continue;
    const line =
      input.sources?.[role] === 'environment' && environment
        ? `environments.${environment}.models.${role}`
        : `models.${role}`;
    const fix = environment
      ? `add it to the installation or set environments.${environment}.models.${role} in eigenpal.config.ts`
      : `add it to the installation or change ${line} in eigenpal.config.ts`;
    if (role === 'ocr') {
      if (!catalog.offersOcr(id))
        problems.push(`${line}: the OCR model "${id}" is not offered ${here}; ${fix}.`);
      else if (!catalog.permitted(id))
        problems.push(
          `${line}: the installation's parsing policy does not allow "${id}" ${here}; ${fix}.`
        );
      continue;
    }
    const missing = PROJECT_ROLE_FEATURES[role].filter((f) => !catalog.supports(id, f));
    if (missing.length)
      problems.push(
        `${line}: "${id}" is not offered for ${ROLE_USE[role]} ${here} (missing role ${missing.join(', ')}); ${fix}.`
      );
  }
  for (const pinned of input.code ?? [])
    if (!catalog.supports(pinned.model, pinned.role))
      problems.push(
        `${pinned.where} names the model "${pinned.model}", which is not offered ${here}; add it to the installation or change the model in code.`
      );
  return problems;
}
