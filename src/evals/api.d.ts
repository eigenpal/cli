import type { TestAPI } from 'vitest';
import type { z } from 'zod';

export interface EvalOptions {
  /** Project root. Defaults to the current directory. */
  cwd?: string;
  /** Maximum time for one remote run, including queueing. */
  timeout?: number;
}
export interface EvalRun<O> {
  id: string;
  output: O;
  source: unknown;
}
export interface EvalFixtures<I, O> {
  run: (input: I, options?: { files?: Record<string, string> }) => Promise<EvalRun<O>>;
}
export interface EvalDefinition {
  readonly kind: string;
  /** The automation's name, set by `eigenpalEvals()` from its folder. */
  readonly __eigenpalName?: string;
  readonly __types?: { input: unknown; output: unknown };
  readonly inputSchema?: unknown;
  readonly outputSchema?: unknown;
}
export type Input<D> = D extends { readonly __types?: { input: infer I } }
  ? I
  : D extends { readonly inputSchema?: infer S }
    ? S extends z.ZodType
      ? z.input<S>
      : Record<string, unknown>
    : Record<string, unknown>;
export type Output<D> = D extends { readonly __types?: { output: infer O } }
  ? O
  : D extends { readonly outputSchema?: infer S }
    ? S extends z.ZodType
      ? z.output<S>
      : unknown
    : unknown;
export type CreateEvalTest = <D extends EvalDefinition>(
  definition: D,
  options?: EvalOptions
) => TestAPI<EvalFixtures<Input<D>, Output<D>>>;

/** The Vitest test the EigenPal adapter builds for one workflow or agent. */
export declare const createEvalTest: CreateEvalTest;
