/** What `eigenpal experiments compare` reads from the server; the comparison itself is `compareExperiments`. */

import {
  exampleLabelOf,
  type ComparedRunOutcome,
  type CompareInputRow,
  type ExperimentOutputRow,
} from '@eigenpal/types';
import type { ApiClient } from './client';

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

/** Every run of an experiment by example: errored examples included, which have no evaluator rows. */
export async function fetchExperimentRuns(
  client: ApiClient,
  experimentId: string
): Promise<ComparedRunOutcome[]> {
  const ref = (await client.get(`/v1/experiments/${encodeURIComponent(experimentId)}`)) as {
    automationId: string;
  };
  const detail = (await client.get(
    `/v1/automations/${encodeURIComponent(ref.automationId)}/experiments/${encodeURIComponent(experimentId)}`
  )) as {
    runs?: Array<{
      example?: string | null;
      outcome?: string | null;
      error?: string | null;
    }>;
  };
  return (detail.runs ?? []).map((run) => ({
    example: exampleLabelOf(run),
    outcome: run.outcome ?? 'pending',
    error: typeof run.error === 'string' ? run.error : null,
  }));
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
    };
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
