// The bundle the CLI builds is what a sandbox runs: its workflows run from it, helpers included.
import { bundleProject, importBundle } from '@eigenpal/project-compiler';
import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bundleOptions } from './workflow-source';

const scratch: string[] = [];
afterEach(async () => {
  for (const dir of scratch.splice(0)) await rm(dir, { recursive: true, force: true });
});

type Runnable = { run(input: unknown): Promise<{ state: string; output?: unknown }> };

/** Build a project with the CLI's options and load its bundle. */
async function load(files: Record<string, string>): Promise<Record<string, Runnable>> {
  const root = await mkdtemp(join(tmpdir(), 'workflow-runtime-'));
  scratch.push(root);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, '..'), { recursive: true });
    await writeFile(join(root, path), content);
  }
  const built = await bundleProject(root, { outDir: join(root, 'out'), compile: bundleOptions() });
  const bundle = (await importBundle(await readFile(built.bundle, 'utf8'))) as {
    workflows: Record<string, Runnable>;
  };
  return bundle.workflows;
}

test('a bundled workflow runs with its imported helpers and takes the branch its data picks', async () => {
  const workflows = await load({
    'workflows/review/helper.ts': 'export const total = (n: number) => n * 2;\n',
    'workflows/review/workflow.ts': `import { createWorkflow } from '@eigenpal/automations';
import { z } from 'zod';
import { total } from './helper';
export default createWorkflow({ inputSchema: z.object({ approved: z.boolean(), amount: z.number() }) })
  .step({ id: 'doubled', type: 'code', execute: ({ input }) => ({ amount: total(input.amount) }) })
  .branch({
    id: 'route',
    cases: (branch) =>
      branch
        .case({
          id: 'large',
          when: ({ steps }) => steps.doubled.amount > 10,
          then: (flow) => flow.step({ id: 'large', type: 'code', execute: () => 'large' }),
        })
        .case({
          id: 'approved',
          when: ({ input }) => input.approved,
          then: (flow) => flow.step({ id: 'approved', type: 'code', execute: () => 'approved' }),
        })
        .otherwise({
          then: (flow) => flow.step({ id: 'fallback', type: 'code', execute: () => 'fallback' }),
        }),
  })
  .output(({ steps }) => ({ amount: steps.doubled.amount, route: steps.route }));
`,
  });
  const review = workflows.review!;
  expect(await review.run({ approved: false, amount: 8 })).toEqual({
    state: 'succeeded',
    output: { amount: 16, route: { case: 'large' } },
  });
  expect((await review.run({ approved: true, amount: 2 })).output).toEqual({
    amount: 4,
    route: { case: 'approved' },
  });
  expect((await review.run({ approved: false, amount: 2 })).output).toEqual({
    amount: 4,
    route: { case: 'otherwise' },
  });
});

test("a run's output must match the workflow's declared output", async () => {
  const workflows = await load({
    'workflows/contract/workflow.ts': `import { createWorkflow } from '@eigenpal/automations';
import { z } from 'zod';
export default createWorkflow({
  inputSchema: z.object({ total: z.number() }),
  outputSchema: z.object({ total: z.number().nonnegative() }),
}).output(({ input }) => ({ total: input.total }));
`,
  });
  const contract = workflows.contract!;
  expect(await contract.run({ total: 3 })).toEqual({ state: 'succeeded', output: { total: 3 } });
  await expect(contract.run({ total: -1 })).rejects.toThrow(/total/);
});
