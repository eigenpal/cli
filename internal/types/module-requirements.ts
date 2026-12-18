import type { BuildArtifactManifest } from './git-source/build-artifact';
import {
  MODULES,
  automationModule,
  moduleOwners,
  type DocumentKind,
  type PublicAutomationKind,
  type TenantModule,
} from './modules';
import { isSdkWorkflowDefinition, queueReferences } from './workflow/sdk-definition';

/** The authored outline only. Never treat a customer field called "type" as a step. */
function actionModules(outline: unknown, out: Set<TenantModule>): void {
  if (!Array.isArray(outline)) return;
  for (const node of outline) {
    if (!node || typeof node !== 'object') continue;
    if (node.kind === 'invoke' && (node.document === 'parser' || node.document === 'extractor')) {
      out.add(automationModule(node.document));
      // The nested outline explains a private document definition's own implementation.
      // An extractor includes its own parsing even when standalone parsing is disabled.
      continue;
    }
    if (node.kind === 'step' || node.kind === undefined) {
      const owner = moduleOwners.forAction(node.type);
      if (owner) out.add(owner);
    }
    if (Array.isArray(node.groups))
      for (const group of node.groups) actionModules(group?.nodes, out);
    // Stored YAML definitions use steps instead of SDK groups.
    actionModules(node.steps, out);
  }
}

/** The declarations we read on an agent package or SDK workflow manifest. */
type CompiledDeclarations = {
  manifest?: { reviewQueue?: string };
  outline?: unknown;
};

/** A stored YAML workflow has steps. Only SDK manifests have an outline. */
function legacyManifest(definition: unknown) {
  return { outline: (definition as { steps?: unknown } | null)?.steps };
}

/** Connected checks, release and run admission pass the compiled definition.
 * Agent grants and triggers can require a module without any step in the outline. */
export function definitionModules(
  kind: PublicAutomationKind | 'queue',
  definition?: CompiledDeclarations | null
): TenantModule[] {
  if (kind === 'queue') return ['verification'];
  const required = new Set([automationModule(kind)]);
  if (kind === 'agent' && definition?.manifest?.reviewQueue) required.add('verification');
  // A private parser inside an extractor belongs to Extract. Only walk workflow steps.
  if (kind === 'workflow') actionModules(definition?.outline, required);
  return [...required];
}

export function workflowModules(manifest: {
  documentKind?: DocumentKind;
  outline?: unknown;
}): TenantModule[] {
  return definitionModules(manifest.documentKind ?? 'workflow', manifest);
}

export function runModules(input: {
  type: 'workflow' | 'agent';
  definitionSnapshot?: unknown;
  triggerType?: string;
}): TenantModule[] {
  const definition = input.definitionSnapshot;
  const required =
    input.type === 'agent'
      ? definitionModules('agent', definition as CompiledDeclarations | undefined)
      : workflowModules(
          isSdkWorkflowDefinition(definition)
            ? (definition.manifest ?? {}) // Earlier SDK snapshots can omit the manifest.
            : legacyManifest(definition)
        );
  if (input.triggerType === 'eval') required.push('evaluation');
  return required;
}

/** Run both when compiling and again at activation. Rollback, promotion and old builds cannot bypass a switch. */
export function buildModuleProblems(
  build: { manifest: BuildArtifactManifest; files: Record<string, string> },
  enabled: readonly TenantModule[]
): { file: string; message: string }[] {
  const problems: { file: string; message: string }[] = [];
  const queues = new Set(build.manifest.queues?.map(({ name }) => name));
  const requireModules = (file: string, required: TenantModule[]) => {
    for (const key of required)
      if (!enabled.includes(key))
        problems.push({
          file,
          message: `${MODULES[key].label} is disabled. Enable the "${key}" module before releasing this project.`,
        });
  };
  for (const queue of build.manifest.queues ?? [])
    requireModules(queue.path, definitionModules('queue'));
  for (const item of build.manifest.automations) {
    const file = build.files[item.file];
    let manifest:
      | { definition?: CompiledDeclarations; outline?: unknown; steps?: unknown }
      | undefined;
    try {
      if (file) manifest = JSON.parse(file);
    } catch {
      // The artifact reader reports damaged files. The kind still has an owner.
    }
    if (item.kind === 'agent') {
      requireModules(item.path, definitionModules('agent', manifest?.definition));
      const queue = manifest?.definition?.manifest?.reviewQueue;
      if (queue && !queues.has(queue))
        problems.push({
          file: item.path,
          message: `Review queue "${queue}" is missing from the project. Add its queue.ts before releasing.`,
        });
      continue;
    }
    const workflow = build.manifest.format === 2 ? legacyManifest(manifest) : manifest;
    requireModules(item.path, definitionModules(item.documentKind ?? 'workflow', workflow));
    for (const { step, queue } of queueReferences(workflow))
      if (!queues.has(queue))
        problems.push({
          file: item.path,
          message: `Step "${step}" names queue "${queue}", which is missing from the project. Add its queue.ts before releasing.`,
        });
  }
  return problems;
}
