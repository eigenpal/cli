/** What `eigenpal experiments compare` reads from the server; the comparison itself is `compareExperiments`. */

import {
  exampleLabelOf,
  gradedContentOf,
  type ComparedExperimentSide,
  type CompareInputRow,
  type ExperimentOutputRow,
} from '@eigenpal/types';
import { CliError } from '../kernel/errors';
import type { ApiClient } from './client';

/** Compared as empty, an output that could not be read differs from every other, or is the same as another such one. */
export function assertOutputRead(runId: string, run: { outputUnavailable?: unknown }): void {
  if (run.outputUnavailable !== true) return;
  throw new CliError('server_error', `The output of run ${runId} cannot be read at the moment.`, {
    hint: 'Run the command again in a moment.',
  });
}

interface EvalResultsExportPayload {
  automationId?: string;
  exportedAt?: string;
  results: CompareInputRow[];
}

export async function fetchEvalResults(
  client: ApiClient,
  experimentId: string
): Promise<EvalResultsExportPayload> {
  const ref = (await client.get(`/v1/experiments/${encodeURIComponent(experimentId)}`)) as {
    automationId: string;
  };
  const raw = (await client.get(
    `/v1/automations/${encodeURIComponent(ref.automationId)}/experiments/${encodeURIComponent(experimentId)}/export`,
    { format: 'json' }
  )) as EvalResultsExportPayload;
  if (!raw || !Array.isArray(raw.results)) {
    throw new Error(
      `Unexpected experiment export response for ${experimentId}: missing 'results' array`
    );
  }
  return raw;
}

/** Every run of an experiment by example (errored ones have no evaluator rows), and how it was graded. */
export async function fetchExperimentRuns(
  client: ApiClient,
  experimentId: string
): Promise<Pick<ComparedExperimentSide, 'runs' | 'evaluators'>> {
  const ref = (await client.get(`/v1/experiments/${encodeURIComponent(experimentId)}`)) as {
    automationId: string;
  };
  const detail = (await client.get(
    `/v1/automations/${encodeURIComponent(ref.automationId)}/experiments/${encodeURIComponent(experimentId)}`
  )) as {
    runs?: Array<{
      id?: string;
      example?: string | null;
      outcome?: string | null;
      error?: string | null;
    }>;
    executions?: Array<{ id: string; gradedAgainst?: Record<string, string> }>;
    evaluatorDigests?: { evaluators?: Record<string, string> } | null;
  };
  const recorded = new Map((detail.executions ?? []).map((row) => [row.id, row.gradedAgainst]));
  return {
    runs: (detail.runs ?? []).map((run) => ({
      example: exampleLabelOf(run),
      outcome: run.outcome ?? 'pending',
      error: typeof run.error === 'string' ? run.error : null,
      content: gradedContentOf(run, run.id ? recorded.get(run.id) : null),
    })),
    evaluators: detail.evaluatorDigests?.evaluators,
  };
}

export async function fetchExperimentOutputs(
  client: ApiClient,
  experimentId: string
): Promise<{ automationId: string; rows: ExperimentOutputRow[] }> {
  const ref = (await client.get(`/v1/experiments/${encodeURIComponent(experimentId)}`)) as {
    automationId: string;
  };
  const detail = (await client.get(
    `/v1/automations/${encodeURIComponent(ref.automationId)}/experiments/${encodeURIComponent(experimentId)}`
  )) as {
    runs?: Array<{
      id: string;
      example?: string | null;
    }>;
  };
  const runs = detail.runs ?? [];
  const rows = await mapWithConcurrency(runs, 6, async (run) => {
    const payload = (await client.get(`/v1/runs/${encodeURIComponent(run.id)}`)) as {
      state?: string | null;
      error?: unknown;
      output?: unknown;
      outputUnavailable?: boolean;
    };
    assertOutputRead(run.id, payload);
    return {
      executionId: run.id,
      example: run.example ?? null,
      status: payload.state ?? null,
      error: payload.error ?? null,
      output: payload.output,
    };
  });
  return { automationId: ref.automationId, rows };
}

async function mapWithConcurrency<T, R>(
  values: T[],
  concurrency: number,
  fn: (value: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, values.length) }, async () => {
      while (cursor < values.length) {
        const index = cursor++;
        results[index] = await fn(values[index]);
      }
    })
  );
  return results;
}
