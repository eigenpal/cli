import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test as base } from 'vitest';
import { getProcessEnv } from '../env';
import type { EvalDefinition, EvalOptions, EvalRun, Input, Output } from './api';

const execute = promisify(execFile);
const sibling = (name: string) => fileURLToPath(new URL(name, import.meta.url));
const childEnv = () => ({ ...getProcessEnv(), NO_COLOR: '1' });
// The helpers are bundled for Node; run them with the runtime Vitest runs on.
const runtime = process.execPath;

async function cliJson(
  entry: string,
  args: string[],
  cwd: string,
  timeout: number,
  signal?: AbortSignal
): Promise<unknown> {
  try {
    const { stdout } = await execute(runtime, [entry, ...args], {
      cwd,
      timeout,
      signal,
      maxBuffer: 16 * 1024 * 1024,
      env: childEnv(),
    });
    return JSON.parse(stdout);
  } catch (error) {
    // Do not include the command line: it contains test inputs and may contain secrets.
    const failure = error as { stdout?: string; stderr?: string; killed?: boolean };
    if (failure.stdout) {
      try {
        const run = JSON.parse(failure.stdout) as { id?: string };
        if (run.id) throw new RemoteRunError(run.id);
      } catch (parsed) {
        if (parsed instanceof RemoteRunError) throw parsed;
      }
    }
    throw new Error(
      failure.killed
        ? 'EigenPal eval timed out'
        : failure.stderr?.trim() || 'EigenPal eval command failed'
    );
  }
}
class RemoteRunError extends Error {
  constructor(readonly runId: string) {
    super(`EigenPal run ${runId} failed. Inspect its trace in Runs.`);
  }
}

function positive(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`Eval ${name} must be positive`);
  return value;
}

/** Real Vitest fixtures. Only automation execution is remote; assertions stay in Vitest. */
export const createEvalTest = <D extends EvalDefinition>(
  definition: D,
  options: EvalOptions = {}
) => {
  const name = definition.__eigenpalName;
  if (!name)
    throw new Error(
      'Evals need the automation imported from its workflow.ts or agent.ts, with eigenpalEvals() from @eigenpal/cli/vitest/config in the Vitest config'
    );
  if (!['workflow', 'agent'].includes(definition.kind))
    throw new Error('Evals require a workflow or agent');
  const cwd = options.cwd ?? process.cwd();
  const timeout = positive(options.timeout ?? 120_000, 'timeout');
  const target = `${definition.kind === 'workflow' ? 'workflows' : 'agents'}.${name}`;
  // One immutable draft per test file, including local agent dependencies.
  let prepared: Promise<string> | undefined;
  return base.extend({
    run: async ({ task, signal }, use) => {
      prepared ??= cliJson(sibling('./eval-prepare.js'), [target], cwd, timeout).then(
        (value) => (value as { target: string }).target
      );
      const pinned = await prepared;
      await use(async (input: Input<D>, runOptions?: { files?: Record<string, string> }) => {
        signal.throwIfAborted();
        const args = [
          'run',
          pinned,
          '--input',
          JSON.stringify(input),
          '--json',
          '--timeout',
          `${Math.ceil(timeout / 1000)}s`,
          '--tag',
          'vitest',
        ];
        // A file input takes a path: `--input <field>=<path>` (pairs win over the document).
        for (const [field, path] of Object.entries(runOptions?.files ?? {}))
          args.push('--input', `${field}=${path}`);
        const result = (await cliJson(sibling('./cli.js'), args, cwd, timeout, signal)) as EvalRun<
          Output<D>
        >;
        if (!result.id || !Object.hasOwn(result, 'output'))
          throw new Error('EigenPal returned an incomplete run');
        // Included in Vitest JSON reports without changing assertion semantics.
        const meta = task.meta as Record<string, unknown>;
        const runs = (meta.eigenpalRuns ??= []) as string[];
        runs.push(result.id);
        return result;
      });
    },
  });
};
