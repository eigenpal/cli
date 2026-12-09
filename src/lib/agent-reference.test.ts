import { unresolvedInvokes } from '@eigenpal/project-compiler';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  loadRepo,
  localAgentsInvoked,
  localAgentsInvokedDeep,
  localDetails,
} from './local-automations';
import { buildLocalWorkflows } from './workflow-build';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'eigenpal-agentref-'));
  dirs.push(root);
  writeFileSync(join(root, 'eigenpal.config.ts'), 'export default {};\n');
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

const AGENT = `import { createAgent } from '@eigenpal/automations';
import { z } from 'zod';
export default createAgent({
  title: 'Reviewer',
  instructions: 'SECRET-AGENT-PROMPT',
  inputSchema: z.object({ contract: z.string() }),
});
`;

describe('agents a workflow invokes', () => {
  test('are named in the manifest, which holds none of the agent', async () => {
    const root = repo({
      'agents/reviewer/agent.ts': AGENT,
      'workflows/triage/workflow.ts': `import { createWorkflow } from '@eigenpal/automations';
import { z } from 'zod';
import reviewer from '../../agents/reviewer/agent';
export default createWorkflow({ inputSchema: z.object({ contract: z.string() }) })
  .invoke({ id: 'imported', agent: reviewer, input: ({ input }) => ({ contract: input.contract }) })
  .invoke({ id: 'bySlug', agent: 'reviewer', input: ({ input }) => ({ contract: input.contract }) })
  .output(({ steps }) => ({ imported: steps.imported, bySlug: steps.bySlug }));
`,
    });
    const local = (await loadRepo(root))!;
    const details = await localDetails(
      local,
      local.automations.find((a) => a.kind === 'workflow')!
    );
    expect(details.error).toBeUndefined();
    const manifest = details.manifest!;
    expect(manifest.outline?.map((node) => [node.id, node.kind])).toEqual([
      ['imported', 'invoke'],
      ['bySlug', 'invoke'],
    ]);
    // The imported agent is named by its folder, as the one named by text.
    expect(manifest.outline?.[0]?.target).toBe('agents.reviewer');
    expect(manifest.outline?.[1]?.target).toBe('agents.reviewer');
    expect(unresolvedInvokes(manifest)).toEqual([]);
    expect(JSON.stringify(manifest)).not.toContain('SECRET-AGENT-PROMPT');
    // A dev run of the workflow checks that this agent is live, and runs it at the draft's commit.
    expect(localAgentsInvoked(local, manifest)).toEqual(['reviewer']);
    // The imported agent's file is part of what the workflow is built from; an edit of it uploads a new draft.
    expect(details.files).toContain('agents/reviewer/agent.ts');
  });
});

// c-sonnet, 4 Dec 2026: a draft eval named only the agents the workflow itself calls, not one called from
// the workflow it invokes, which ran as a draft too.
test('the agents of a draft include those of the local workflows it invokes', async () => {
  const root = repo({
    'agents/reviewer/agent.ts': AGENT,
    'agents/writer/agent.ts': AGENT.replace('Reviewer', 'Writer'),
    'workflows/read/workflow.ts': `import { createWorkflow } from '@eigenpal/automations';
import { z } from 'zod';
export default createWorkflow({ inputSchema: z.object({ contract: z.string() }) })
  .invoke({ id: 'check', agent: 'reviewer', input: ({ input }) => ({ contract: input.contract }) })
  .output(({ steps }) => steps.check);
`,
    'workflows/review/workflow.ts': `import { createWorkflow } from '@eigenpal/automations';
import { z } from 'zod';
export default createWorkflow({ inputSchema: z.object({ contract: z.string() }) })
  .invoke({ id: 'read', workflow: 'read', input: ({ input }) => ({ contract: input.contract }) })
  .invoke({ id: 'write', agent: 'writer', input: ({ input }) => ({ contract: input.contract }) })
  .output(({ steps }) => ({ read: steps.read, write: steps.write }));
`,
  });
  const local = (await loadRepo(root))!;
  const details = await localDetails(
    local,
    local.automations.find((a) => a.kind === 'workflow' && a.name === 'review')!
  );
  expect(details.error).toBeUndefined();
  expect(localAgentsInvoked(local, details.manifest!)).toEqual(['writer']);
  expect(await localAgentsInvokedDeep(local, details.manifest!)).toEqual(['reviewer', 'writer']);
}, 60_000);

// b-sonnet, 4 Dec 2026 (R8 #19): the workflow imported its sub-workflow (`workflow: readReceipt`) inside a
// loop, and the sub-workflow imported its agent; the draft note named only the parent's own agent.
test('the agents of a draft include those of an imported sub-workflow, inside a loop', async () => {
  const root = repo({
    'agents/reviewer/agent.ts': AGENT,
    'agents/writer/agent.ts': AGENT.replace('Reviewer', 'Writer'),
    'workflows/read/workflow.ts': `import { createWorkflow } from '@eigenpal/automations';
import { z } from 'zod';
import reviewer from '../../agents/reviewer/agent.ts';
export default createWorkflow({ inputSchema: z.object({ contract: z.string() }) })
  .parallel({ id: 'lanes', lanes: (parallel) => parallel
    .lane({ id: 'a', do: (lane) => lane.invoke({ id: 'check', agent: reviewer, input: ({ input }) => ({ contract: input.contract }) }) })
    .lane({ id: 'b', do: (lane) => lane.invoke({ id: 'again', agent: 'reviewer', input: ({ input }) => ({ contract: input.contract }) }) }) })
  .output(({ steps }) => steps.check);
`,
    'workflows/review/workflow.ts': `import { createWorkflow } from '@eigenpal/automations';
import { z } from 'zod';
import read from '../read/workflow.ts';
import writer from '../../agents/writer/agent.ts';
export default createWorkflow({ inputSchema: z.object({ contracts: z.array(z.string()) }) })
  .forEach({ id: 'each', items: ({ input }) => input.contracts, do: (flow, item) => flow
    .if({ id: 'has', when: () => item.length > 0, then: (then) => then.invoke({ id: 'read', workflow: read, input: () => ({ contract: item }) }) })
    .output(({ steps }) => steps.read ?? null) })
  .invoke({ id: 'write', agent: writer, input: () => ({ contract: 'x' }) })
  .output(({ steps }) => ({ each: steps.each, write: steps.write }));
`,
  });
  const local = (await loadRepo(root))!;
  const details = await localDetails(
    local,
    local.automations.find((a) => a.kind === 'workflow' && a.name === 'review')!
  );
  expect(details.error).toBeUndefined();
  expect(await localAgentsInvokedDeep(local, details.manifest!, details.files)).toEqual([
    'reviewer',
    'writer',
  ]);
}, 60_000);

describe('an agent that is not one of the project', () => {
  test('has no name, and the build and check refuse it', async () => {
    const root = repo({
      'workflows/triage/workflow.ts': `import { createAgent, createWorkflow } from '@eigenpal/automations';
import { z } from 'zod';
const inline = createAgent({ title: 'Inline', inputSchema: z.object({}) });
export default createWorkflow({ inputSchema: z.object({}) })
  .invoke({ id: 'ask', agent: inline, input: {} })
  .output(({ steps }) => steps.ask);
`,
    });
    const local = (await loadRepo(root))!;
    const details = await localDetails(local, local.automations[0]!);
    expect(unresolvedInvokes(details.manifest)).toEqual([
      { step: 'ask', message: expect.stringContaining('not an agent of this project') },
    ]);
  });
});

describe('a workflow that does not build', () => {
  test('reports the file, line and source line, not just "Bundle failed"', async () => {
    const root = repo({
      'workflows/broken/workflow.ts': `import { createWorkflow } from '@eigenpal/automations';
import { z } from 'zod';
export default createWorkflow({ inputSchema: z.object({}) })
  .output(
`,
    });
    const built = await buildLocalWorkflows((await loadRepo(root))!);
    const message = built.errors.get('broken')!;
    expect(message).not.toBe('Bundle failed');
    expect(message).toMatch(/workflows\/broken\/workflow\.ts:\d+:\d+ /);
    expect(message).toContain('^');
  });

  test('one broken workflow leaves the others readable', async () => {
    const root = repo({
      'workflows/broken/workflow.ts': `import { createWorkflow } from '@eigenpal/automations';
import { z } from 'zod';
import { twice } from './nowhere';
export default createWorkflow({ inputSchema: z.object({ n: z.number() }) })
  .step({ id: 'twice', type: 'code', execute: ({ input }) => twice(input.n) })
  .output(({ steps }) => steps.twice);
`,
      'workflows/fine/workflow.ts': `import { createWorkflow } from '@eigenpal/automations';
import { z } from 'zod';
export default createWorkflow({ inputSchema: z.object({ n: z.number() }) })
  .step({ id: 'twice', type: 'code', execute: ({ input }) => input.n * 2 })
  .output(({ steps }) => steps.twice);
`,
    });
    const built = await buildLocalWorkflows((await loadRepo(root))!);
    expect([...built.manifests.keys()]).toEqual(['fine']);
    expect(built.errors.get('broken')).toContain('nowhere');
  });

  test("an eigenpal check error is the workflow's error", async () => {
    const root = repo({
      'workflows/open/workflow.ts': `import { createWorkflow } from '@eigenpal/automations';
import { z } from 'zod';
export default createWorkflow({ inputSchema: z.object({}) }).step({ id: 'a', type: 'code', execute: () => 1 });
`,
    });
    const built = await buildLocalWorkflows((await loadRepo(root))!);
    expect(built.manifests.size).toBe(0);
    expect(built.errors.get('open')).toContain('.output(');
  });
});
