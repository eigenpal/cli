import { z } from 'zod';
import { RUN_TRIGGER_TYPES, type RunTriggerKind } from '../execution-row';

/**
 * Workflow execution status constants for comparisons
 * Use these instead of hardcoded strings: WorkflowExecutionStatusValue.RUNNING
 */
export const WorkflowExecutionStatusValue = {
  CREATED: 'created',
  PENDING: 'pending',
  RUNNING: 'running',
  WAITING: 'waiting',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
} as const;

/**
 * Workflow execution status schema.
 * Matches the database schema in packages/db/src/schema/workflow.ts
 */
export const WorkflowExecutionStatusSchema = z.enum([
  WorkflowExecutionStatusValue.CREATED, // Row exists, files uploading; not yet enqueued
  WorkflowExecutionStatusValue.PENDING, // Waiting to be picked up by a worker
  WorkflowExecutionStatusValue.RUNNING, // Currently being processed
  WorkflowExecutionStatusValue.WAITING, // Waiting (e.g., awaiting approval)
  WorkflowExecutionStatusValue.COMPLETED, // Successfully finished
  WorkflowExecutionStatusValue.FAILED, // Failed with error
  WorkflowExecutionStatusValue.CANCELLED, // Manually cancelled
]);
export type WorkflowExecutionStatus = z.infer<typeof WorkflowExecutionStatusSchema>;

/**
 * Step execution status constants for comparisons
 * Use these instead of hardcoded strings: StepExecutionStatusValue.SUCCESS
 */
export const StepExecutionStatusValue = {
  PENDING: 'pending',
  RUNNING: 'running',
  SUCCESS: 'success',
  FAILURE: 'failure',
  WAITING: 'waiting',
  SKIPPED: 'skipped',
} as const;

/**
 * Step execution status values.
 * Matches the database schema in packages/db/src/schema/workflow.ts
 */
export const StepExecutionStatusSchema = z.enum([
  StepExecutionStatusValue.PENDING, // Not yet started
  StepExecutionStatusValue.RUNNING, // Currently executing
  StepExecutionStatusValue.SUCCESS, // Completed successfully
  StepExecutionStatusValue.FAILURE, // Failed with error
  StepExecutionStatusValue.WAITING, // Waiting (e.g., approval)
  StepExecutionStatusValue.SKIPPED, // Skipped (e.g., condition false)
]);
export type StepExecutionStatus = z.infer<typeof StepExecutionStatusSchema>;

/**
 * Trigger type constants - how a run is started (`RUN_TRIGGER_TYPES`).
 */
export const TriggerTypeValue = {
  MANUAL: 'manual',
  API: 'api',
  WEBHOOK: 'webhook',
  EMAIL: 'email',
  CRON: 'cron',
  EVAL: 'eval',
  CLI: 'cli',
} as const satisfies Record<string, RunTriggerKind>;

/**
 * Whether an agent run is an evaluation, which never asks a person for a review: an eval, a run of a dataset
 * example, or a run marked as one when it was created (the rerun of an evaluation, which its caller starts and
 * which names no example, or an agent that an evaluated workflow invoked). An eval stored before
 * agent runs had the mark answers by its trigger or example; a rerun of one from then does not.
 */
export function isAgentEvaluationRun(run: {
  triggerType?: string | null;
  exampleName?: string | null;
  suppressSideEffects?: boolean | null;
}): boolean {
  return (
    run.suppressSideEffects === true ||
    run.triggerType === TriggerTypeValue.EVAL ||
    Boolean(run.exampleName)
  );
}

/**
 * Whether a workflow run is an evaluation: an eval, a run of a dataset example, or a run marked as one when it
 * was created (the rerun of an evaluation, or a workflow an evaluation invoked). The runs it invokes are too.
 */
export function isWorkflowEvaluationRun(run: {
  triggerType?: string | null;
  exampleId?: string | null;
  suppressSideEffects?: boolean | null;
}): boolean {
  return (
    run.suppressSideEffects === true ||
    run.triggerType === TriggerTypeValue.EVAL ||
    Boolean(run.exampleId)
  );
}

/** How a run is started: the one list in `RUN_TRIGGER_TYPES`. */
export const TriggerTypeSchema = z.enum(RUN_TRIGGER_TYPES);
export type TriggerType = z.infer<typeof TriggerTypeSchema>;

/**
 * Execution type constants - execution mode/context
 */
export const ExecutionTypeValue = {
  PROD: 'prod',
  EVAL: 'eval',
  PLAYGROUND: 'playground',
} as const;

/**
 * Execution type - determines execution context and visibility.
 * - prod: Production executions
 * - eval: Evaluation/testing executions
 * - playground: Development/testing executions in the UI
 */
export const ExecutionTypeSchema = z.enum([
  ExecutionTypeValue.PROD,
  ExecutionTypeValue.EVAL,
  ExecutionTypeValue.PLAYGROUND,
]);
export type ExecutionType = z.infer<typeof ExecutionTypeSchema>;

/**
 * Array of all statuses for iteration/UI rendering.
 *
 * Drizzle's `text(..., { enum })` wants a non-empty tuple `[T, ...T[]]`; v4's
 * `ZodEnum.options` is `T[]`. `asTuple` narrows the type at zero runtime cost.
 */
function asTuple<T>(values: readonly T[]): [T, ...T[]] {
  return values as [T, ...T[]];
}

export const WORKFLOW_EXECUTION_STATUSES = asTuple(WorkflowExecutionStatusSchema.options);
export const STEP_EXECUTION_STATUSES = asTuple(StepExecutionStatusSchema.options);
export const EXECUTION_TYPES = ExecutionTypeSchema.options;
