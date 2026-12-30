import {
  getTriggerMethods,
  isManualTriggerEnabled,
  type TriggerMethod,
  type WorkflowDefinition,
} from '../workflow/workflow';
import type { AutomationTriggers } from './trigger-schema';

export const AUTOMATION_TRIGGER_TYPES = ['api', 'email', 'manual', 'webhook', 'cron'] as const;
export type AutomationTriggerType = (typeof AUTOMATION_TRIGGER_TYPES)[number];

export type AutomationTriggerProjection = {
  type: AutomationTriggerType;
  enabled: boolean;
  config?: Record<string, unknown>;
};

/**
 * Whether an email trigger takes mail: switched on, with at least one address on. A manifest from before 1.0 may
 * hold an `email` without addresses (it never started a run): that takes none.
 */
export function emailIsOn(email: AutomationTriggers['email']): boolean {
  return (
    !!email &&
    email.enabled !== false &&
    (email.aliases ?? []).some((alias) => alias.enabled !== false)
  );
}

/** The row of a schedule. A schedule that is off keeps its times. */
export function cronRow(cron: AutomationTriggers['cron']): AutomationTriggerProjection {
  return {
    type: 'cron',
    enabled: cron?.enabled === true,
    ...(cron ? { config: { schedule: cron.schedule } } : {}),
  };
}

/** The trigger rows of an automation, agent or workflow. */
export function triggerRows(
  triggers: Partial<AutomationTriggers> | undefined
): AutomationTriggerProjection[] {
  return [
    { type: 'api', enabled: triggers?.api !== false },
    { type: 'manual', enabled: triggers?.manual !== false },
    {
      type: 'email',
      enabled: emailIsOn(triggers?.email),
      ...(triggers?.email?.inputMapping
        ? { config: { inputMapping: triggers.email.inputMapping } }
        : {}),
    },
    // A webhook's options are kept with its row: an agent's live build is not read for each delivery.
    {
      type: 'webhook',
      enabled: !!triggers?.webhook,
      ...(triggers?.webhook ? { config: triggers.webhook } : {}),
    },
    cronRow(triggers?.cron),
  ];
}

function workflowMethodEnabled(methods: TriggerMethod[], type: TriggerMethod['type']): boolean {
  return methods.some((method) => method.type === type);
}

/**
 * Project workflow definition triggerMethods → runtime trigger rows. Always without a schedule: only the
 * manifest of SDK code declares one ({@link cronRow}).
 */
export function triggersFromWorkflowDefinition(
  definition: WorkflowDefinition
): AutomationTriggerProjection[] {
  const methods = getTriggerMethods(definition);
  return [
    { type: 'api', enabled: workflowMethodEnabled(methods, 'api') },
    // Manual is ON by default and only disabled by an explicit opt-out
    // (`{ type: 'manual', enabled: false }`). An API-only triggerMethods still
    // projects manual=true, mirroring agents, while authors can turn it off.
    { type: 'manual', enabled: isManualTriggerEnabled(definition) },
    { type: 'email', enabled: workflowMethodEnabled(methods, 'email') },
    { type: 'webhook', enabled: workflowMethodEnabled(methods, 'webhook') },
    cronRow(undefined),
  ];
}

export function isAutomationTriggerEnabled(
  rows: ReadonlyArray<{ type: string; enabled: boolean }>,
  type: AutomationTriggerType
): boolean {
  return rows.find((row) => row.type === type)?.enabled ?? false;
}
