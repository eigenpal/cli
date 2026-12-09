/**
 * 1.0 has two variable scopes, organization and project. The cutover turns each variable listed for chosen
 * workflows (0.x) into a variable of those workflows' project. Nothing is widened where that would change
 * the value some workflow gets: those names are clashes, listed by the dry run and fixed by a person, and
 * the cutover of the project stops. The cutover and the dry run both plan with this function.
 */

/** A variable as the planner compares it. `value`: equal text for equal values; null: cannot be compared. */
export interface ComparableEnvVar {
  id: string;
  name: string;
  type: string;
  secret: boolean;
  value: string | null;
}

export interface PerWorkflowEnvVar extends ComparableEnvVar {
  /** Every workflow it lists, in any project. */
  workflowIds: string[];
}

export interface ScopedEnvVar extends ComparableEnvVar {
  /** null: organization-wide. */
  projectId: string | null;
}

export interface WideningWorkflow {
  id: string;
  /** How a clash names it. */
  label: string;
  /** Archived workflows do not run: their variables are not widened. */
  archived: boolean;
  /** The variable names its current version reads. */
  reads: string[];
}

export interface VariableWidening {
  variableId: string;
  name: string;
  /** The variable lists only this project's workflows: it moves. Otherwise the project gets a copy. */
  move: boolean;
}

export interface VariableWideningPlan {
  widen: VariableWidening[];
  /** One line per name that cannot be widened. */
  clashes: string[];
}

const sameValue = (a: ComparableEnvVar, b: ComparableEnvVar) =>
  a.type === b.type && a.secret === b.secret && a.value !== null && a.value === b.value;

export function planVariableWidening(input: {
  projectId: string;
  /** Every workflow of the project. */
  workflows: WideningWorkflow[];
  perWorkflow: PerWorkflowEnvVar[];
  /** Organization-wide variables and the project's own. */
  scoped: ScopedEnvVar[];
}): VariableWideningPlan {
  const byId = new Map(input.workflows.map((w) => [w.id, w]));
  const live = (id: string) => byId.get(id)?.archived === false;
  const plan: VariableWideningPlan = { widen: [], clashes: [] };
  const names = [...new Set(input.perWorkflow.map((v) => v.name))].sort();
  for (const name of names) {
    const listed = input.perWorkflow
      .filter((v) => v.name === name && v.workflowIds.some(live))
      .sort((a, b) => a.id.localeCompare(b.id));
    const first = listed[0];
    if (!first) continue;
    const labelOf = (v: PerWorkflowEnvVar) => byId.get(v.workflowIds.find(live)!)!.label;
    const clash = (line: string) =>
      plan.clashes.push(`variable ${name} is set differently ${line}`);
    const other = listed.find((v) => v !== first && !sameValue(v, first));
    if (other) {
      clash(`for workflows ${labelOf(first)} and ${labelOf(other)}`);
      continue;
    }
    const own = input.scoped.find((v) => v.name === name && v.projectId === input.projectId);
    if (own) {
      if (!sameValue(own, first)) clash(`for workflow ${labelOf(first)} and for its project`);
      continue;
    }
    // A workflow that reads the organization's value today would read the widened one afterwards.
    const wide = input.scoped.find((v) => v.name === name && v.projectId === null);
    if (wide && !sameValue(wide, first)) {
      const covered = new Set(listed.flatMap((v) => v.workflowIds));
      const reader = input.workflows.find(
        (w) => !w.archived && !covered.has(w.id) && w.reads.includes(name)
      );
      if (reader) {
        clash(`for workflows ${labelOf(first)} and ${reader.label}`);
        continue;
      }
    }
    // A row that lists only this project's workflows can move; any other row stays for its other project.
    const movable = listed.find((v) => v.workflowIds.every((id) => byId.has(id)));
    plan.widen.push({ variableId: (movable ?? first).id, name, move: !!movable });
  }
  return plan;
}
