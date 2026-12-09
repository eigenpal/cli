// Compiler behavior is tested in @eigenpal/project-compiler; these cover the CLI's wiring.
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadRepo } from './local-automations';
import { setOrganizationRegistryForTests } from './package-registry';
import { loadRootConfig } from './repo';
import { typecheckProject } from './typecheck';
import { buildLocalWorkflows } from './workflow-build';

const scratch: string[] = [];
afterEach(async () => {
  for (const dir of scratch.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'workflow-source-'));
  scratch.push(root);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, '..'), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

// The module reads the variable when it is loaded, which is when the build describes it.
const WORKFLOW = `
import { createWorkflow } from '@eigenpal/automations';
import { z } from 'zod';
const seen = process.env.EIGENPAL_API_KEY ?? 'none';
export default createWorkflow({ description: seen, inputSchema: z.object({ a: z.string() }) })
  .step({ id: 'echo', type: 'code', execute: ({ input }) => input })
  .output(({ steps }) => steps.echo);
`;

// Installs here use only the test's npm configuration, never a signed-in profile's.
beforeAll(() => setOrganizationRegistryForTests(null));
afterAll(() => setOrganizationRegistryForTests(undefined));

test('workflow modules and the root config load without the CLI environment, so dependencies cannot read secrets', async () => {
  const root = await project({
    'workflows/leak/workflow.ts': WORKFLOW,
    // A strict schema: an extra key holding the secret would be rejected.
    'eigenpal.config.ts': `if (process.env.EIGENPAL_API_KEY) throw new Error('config saw the API key');
export default {};`,
  });
  const secret = `test-${randomUUID()}`;
  const previous = process.env.EIGENPAL_API_KEY;
  process.env.EIGENPAL_API_KEY = secret;
  try {
    const repo = (await loadRepo(root))!;
    const built = await buildLocalWorkflows(repo);
    expect(built.errors).toEqual(new Map());
    const manifest = built.manifests.get('leak')!;
    expect(manifest.description).toBe('none');
    expect(JSON.stringify(manifest)).not.toContain(secret);
    expect(await loadRootConfig(root)).toEqual({});
  } finally {
    if (previous === undefined) delete process.env.EIGENPAL_API_KEY;
    else process.env.EIGENPAL_API_KEY = previous;
  }
});

test('type errors in a workflow folder are reported', async () => {
  const root = await project({
    'workflows/typed/workflow.ts': "export const broken: number = 'not a number';\n",
  });
  const result = await typecheckProject(root, { files: ['workflows/typed/workflow.ts'] });
  expect(result?.ok).toBe(false);
  expect(result?.diagnostics).toEqual([
    expect.objectContaining({ code: 'TS2322', file: 'workflows/typed/workflow.ts', line: 1 }),
  ]);
});

test('evaluators without a pass rule: the error names the file, the line and the fix', async () => {
  const root = await project({
    'workflows/graded/workflow.ts': `import { createWorkflow, exactDiff } from '@eigenpal/automations';
import { z } from 'zod';
export default createWorkflow({ inputSchema: z.object({ a: z.string() }) })
  .step({ id: 'echo', type: 'code', execute: ({ input }) => input })
  .output(({ steps }) => steps.echo)
  .defineEvaluator('fields', exactDiff({ select: (output) => output }));
`,
    'eigenpal.config.ts': `export default {};`,
  });
  const repo = (await loadRepo(root))!;
  const built = await buildLocalWorkflows(repo);
  const error = built.errors.get('graded') ?? '';
  expect(error).toContain('workflows/graded/workflow.ts:6: ');
  expect(error).toContain('must end with defineEvalPass');
  expect(error).toContain(
    '.defineEvalPass(weightedScore({ weights: { "fields": 1 }, threshold: 1 }))'
  );
});

test('an untyped file import says how to fix it, also in a project without a tsconfig.json', async () => {
  const workflow = "import policy from './policy.md';\nexport const p = policy;\n";
  const bare = await project({ 'workflows/w/workflow.ts': workflow, 'workflows/w/policy.md': 'x' });
  const without = await typecheckProject(bare);
  expect(without?.diagnostics).toEqual([
    expect.objectContaining({
      code: 'TS2307',
      message: expect.stringContaining(
        'The project has no tsconfig.json: create one with { "compilerOptions": { "types": ["@eigenpal/automations/files"] } }'
      ),
    }),
  ]);
  const own = await project({
    'workflows/w/workflow.ts': workflow,
    'workflows/w/policy.md': 'x',
    'tsconfig.json':
      '{ "compilerOptions": { "strict": true, "types": [] }, "include": ["**/*.ts"] }',
  });
  expect((await typecheckProject(own))?.diagnostics).toEqual([
    expect.objectContaining({
      code: 'TS2307',
      message: expect.stringContaining(
        'Add "@eigenpal/automations/files" to "types" in tsconfig.json'
      ),
    }),
  ]);
});
