/**
 * `check`, `types`, `automations list|get`, `status` and `dev` on a small
 * project in a temporary folder, run in-process (piped: JSON mode).
 */
import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fakeServer, runInProcess } from '../../kernel/testing';
import { layoutError } from '../runs/lib/start';
import { exampleRun, toInputs } from './automations';

setDefaultTimeout(60_000);
const dirs: string[] = [];
const servers: Array<{ stop: (force?: boolean) => void }> = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const KEY = `fixture-${Math.random().toString(36).slice(2)}`;

const WORKFLOW = `import { createWorkflow } from '@eigenpal/automations';
import { z } from 'zod';

const Payment = z.object({ amount: z.number(), approved: z.boolean(), beneficiary: z.string().min(1) });
const Decision = z.object({ route: z.enum(['accept', 'review']), amount: z.number() });

export default createWorkflow({ description: 'Route a payment.', inputSchema: Payment, outputSchema: Decision, triggers: { api: true } })
  .step({
    id: 'lookup',
    type: 'http.request',
    env: ['SAP_URL'],
    input: ({ env }) => ({ url: \`\${env.SAP_URL}/limits\`, method: 'GET' as const }),
  })
  .step({
    id: 'decide',
    type: 'code',
    execute: ({ input }) => ({ route: input.approved ? ('accept' as const) : ('review' as const), amount: input.amount }),
  })
  .output(({ steps }) => steps.decide);
`;

const git = (cwd: string, ...args: string[]) =>
  spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.test', ...args], {
    cwd,
    encoding: 'utf8',
  });

/** A project with one workflow and one dataset example, pushed to a local origin. */
function project(): { root: string; origin: string } {
  const base = mkdtempSync(join(tmpdir(), 'eigenpal-p-project-'));
  dirs.push(base);
  const root = join(base, 'finance-ops');
  const origin = join(base, 'origin.git');
  mkdirSync(join(root, 'payments/payment-review/dataset/small'), { recursive: true });
  writeFileSync(
    join(root, 'eigenpal.config.ts'),
    "import type { EigenPalConfig } from '@eigenpal/automations';\n\nexport default {} satisfies EigenPalConfig;\n"
  );
  writeFileSync(join(root, 'payments/payment-review/workflow.ts'), WORKFLOW);
  writeFileSync(
    join(root, 'payments/payment-review/dataset/small/input.json'),
    '{"amount":1,"approved":true,"beneficiary":"A"}\n'
  );
  spawnSync('git', ['init', '-q', '--bare', '--initial-branch=main', origin]);
  git(root, 'init', '-q', '--initial-branch=main');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'seed');
  git(root, 'remote', 'add', 'origin', origin);
  git(root, 'push', '-q', '-u', 'origin', 'main');
  git(root, 'remote', 'set-head', 'origin', 'main');
  return { root, origin };
}

function link(root: string, baseUrl: string) {
  mkdirSync(join(root, '.eigenpal'), { recursive: true });
  writeFileSync(
    join(root, '.eigenpal/project.json'),
    JSON.stringify({
      version: 1,
      name: 'finance-ops',
      baseUrl,
      gitRepositoryPath: 'prj_1',
      remoteUrl: `${baseUrl}/projects/prj_1.git`,
      project: { id: 'prj_1', slug: 'finance-ops' },
    })
  );
}

const agentSource = (definition: string) =>
  `import { createAgent } from '@eigenpal/automations';\nimport { z } from 'zod';\nvoid z;\nexport default ${definition};\n`;

/** An agent beside the workflow, `contract-reviewer`. Returns its file. */
function writeAgent(root: string, definition: string): string {
  const file = join(root, 'contracts/contract-reviewer/agent.ts');
  mkdirSync(join(root, 'contracts/contract-reviewer'), { recursive: true });
  writeFileSync(file, agentSource(definition));
  return file;
}

const signedOut = { EIGENPAL_API_KEY: undefined, EIGENPAL_BASE_URL: undefined };

describe('eigenpal check', () => {
  test('a named check fails when another workflow keeps the project from building', async () => {
    const { root } = project();
    mkdirSync(join(root, 'payments/orders'), { recursive: true });
    writeFileSync(
      join(root, 'payments/orders/workflow.ts'),
      `import { createWorkflow } from '@eigenpal/automations';\nimport { z } from 'zod';\nexport default createWorkflow({ triggers: { webhook: { filter: { status: 'paid' } } }, inputSchema: z.object({}) }).output(() => ({ done: true }));\n`
    );
    const named = await runInProcess(['check', 'payment-review'], { cwd: root, env: signedOut });
    expect(named.exitCode).toBe(1);
    expect(named.json<{ diagnostics: unknown[] }>().diagnostics).toEqual([
      expect.objectContaining({
        code: 'bundle',
        file: 'payments/orders/workflow.ts',
        automation: 'orders',
      }),
    ]);
  });

  test('a clean project passes; a type error is exit 1 with the diagnostic', async () => {
    const { root } = project();
    const ok = await runInProcess(['check'], { cwd: root, env: signedOut });
    expect(ok.exitCode, ok.stderr).toBe(0);
    expect(ok.json()).toEqual({
      ok: true,
      automations: ['payment-review'],
      queues: [],
      scope: 'project',
      errorCount: 0,
      warningCount: 0,
      diagnostics: [],
      fixed: [],
      notChecked: [],
      tests: null,
      // F12 (B1 Haiku R9): a clean check says what comes next too.
      next: ['eigenpal automations list'],
      warnings: [],
    });
    // Named: it says it reported that automation and the checks of the whole project.
    const named = await runInProcess(['check', 'payment-review', '--no-json'], {
      cwd: root,
      env: { ...signedOut, NO_COLOR: '1' },
    });
    expect(named.stdout).toContain(
      'No errors in payment-review and the project-wide checks (0 errors, 0 warnings).'
    );
    expect(named.stdout).toContain(
      'Next: eigenpal automations get payment-review   eigenpal eval payment-review'
    );
    expect(named.stdout.split('Next:')).toHaveLength(2);
    // Without examples an eval has nothing to run: how a run becomes the first one.
    rmSync(join(root, 'payments/payment-review/dataset'), { recursive: true });
    const bare = await runInProcess(['check', 'payment-review'], { cwd: root, env: signedOut });
    expect(bare.json<{ next: string[] }>().next).toEqual([
      'eigenpal automations get payment-review',
      'eigenpal datasets add --from-run <run>',
    ]);

    writeFileSync(
      join(root, 'payments/payment-review/policy.ts'),
      'export const x: number = "a";\n'
    );
    const bad = await runInProcess(['check'], { cwd: root, env: signedOut });
    expect(bad.exitCode).toBe(1);
    const doc = bad.json<{
      ok: boolean;
      errorCount: number;
      diagnostics: Array<Record<string, unknown>>;
    }>();
    expect(doc.ok).toBe(false);
    expect(doc.errorCount).toBe(1);
    expect(doc.diagnostics[0]).toMatchObject({
      severity: 'error',
      code: 'type_error',
      file: 'payments/payment-review/policy.ts',
      line: 1,
      automation: 'payment-review',
      fixable: false,
      next: [],
    });
    expect(typeof doc.diagnostics[0]!.hint).toBe('string');
  });

  test('environments in eigenpal.config.ts: a computed value is refused offline, names the server does not have when signed in', async () => {
    const { root } = project();
    const config = (dev: string, prod: string) =>
      `import type { EigenPalConfig } from '@eigenpal/automations';\n\nconst repo = 'https://github.com/acme/finance';\n\nexport default {\n  environments: {\n    dev: { repo: ${dev}, branch: 'main', path: 'finance-ops' },\n    ${prod}: { repo: 'https://github.com/acme/finance', branch: 'deploy/prod', path: 'finance-ops' },\n  },\n} satisfies EigenPalConfig;\n`;
    // A value the server cannot read without running the file.
    writeFileSync(join(root, 'eigenpal.config.ts'), config('`${repo}`', 'prod'));
    const offline = await runInProcess(['check'], { cwd: root, env: signedOut });
    expect(offline.exitCode).toBe(1);
    const computed = offline.json<{ diagnostics: Array<Record<string, unknown>> }>().diagnostics;
    expect(computed).toEqual([
      expect.objectContaining({
        severity: 'error',
        code: 'config',
        file: 'eigenpal.config.ts',
        message: expect.stringContaining('line 7'),
      }),
    ]);

    // Plain values, one name the server does not have: an error naming the setting.
    writeFileSync(
      join(root, 'eigenpal.config.ts'),
      config("'https://github.com/acme/finance'", 'production')
    );
    const s = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(request): Response {
        const url = new URL(request.url);
        if (url.pathname.endsWith('/v1/promotion'))
          return Response.json({
            locked: true,
            environment: 'dev',
            path: ['dev', 'staging', 'prod'].map((name) => ({ name, label: name, url: null })),
          });
        if (url.pathname.endsWith('/v1/auth/check'))
          return Response.json({
            ok: true,
            keyId: 'key_1',
            organizationSlug: 'finance',
            project: null,
          });
        return Response.json({ data: [] });
      },
    });
    servers.push(s);
    link(root, s.url.origin);
    const r = await runInProcess(['check'], {
      cwd: root,
      env: { EIGENPAL_API_KEY: KEY, EIGENPAL_BASE_URL: s.url.origin },
    });
    expect(r.exitCode).toBe(1);
    const found = r.json<{ diagnostics: Array<Record<string, unknown>> }>().diagnostics;
    expect(found.filter((d) => d.code === 'environments_invalid')).toEqual([
      expect.objectContaining({
        severity: 'error',
        file: 'eigenpal.config.ts',
        message:
          'environments.production: this installation has no environment "production" (its environments are dev, staging, prod)',
      }),
    ]);
  });

  test('says to install TypeScript only when it is missing', async () => {
    const { root } = project();
    const typescript = async () =>
      (await runInProcess(['check'], { cwd: root, env: signedOut })).json<{
        diagnostics: Array<{ code: string; message: string; hint: string; next: string[] }>;
      }>().diagnostics;

    // TypeScript runs, and refuses the project's own configuration.
    writeFileSync(join(root, 'tsconfig.json'), '{ "include": ["nothing-here"] }\n');
    const [refused] = await typescript();
    expect(refused).toMatchObject({ code: 'typescript', next: [] });
    expect(refused!.message).toContain('TS18003');
    expect(refused!.hint).toContain('TypeScript is installed');
    expect(refused!.hint).not.toContain('npm install');

    writeFileSync(join(root, 'package.json'), '{ "name": "finance-ops", "type": "module" }\n');
    const [missing] = await typescript();
    expect(missing).toMatchObject({
      code: 'typescript',
      next: ['npm install --save-dev typescript'],
    });
    expect(missing!.hint).toContain('Add TypeScript to the project');
  });

  test('connected checks use compiled steps, document kinds, agent review queues and queue definitions', async () => {
    const { root } = project();
    const queue = 'payments/payment-review/checks';
    for (const folder of ['invoice', 'submit', queue]) mkdirSync(join(root, folder));
    writeFileSync(
      join(root, 'invoice/extractor.ts'),
      `import { createExtractor, createParser } from '@eigenpal/automations';
import { z } from 'zod';
export default createExtractor({ parser: createParser({}), schema: z.object({ total: z.number() }) });
`
    );
    writeFileSync(
      join(root, 'submit/workflow.ts'),
      `import { createWorkflow, file } from '@eigenpal/automations';
import { z } from 'zod';
import invoice from '../invoice/extractor';
export default createWorkflow({ inputSchema: z.object({ files: z.array(file()) }) })
  .extract({ id: 'read', extractor: invoice, files: ({input}) => input.files })
  .output(({ steps }) => steps.read.data);
`
    );
    writeFileSync(
      join(root, queue, 'queue.ts'),
      "import { createQueue } from '@eigenpal/automations';\nexport default createQueue({});\n"
    );
    writeAgent(root, "createAgent({ instructions: 'Review.', reviewQueue: 'checks' })");
    const modules = ['workflows', 'agents'];
    const server = fakeServer({
      'GET /v1/auth/check': () => ({ project: { id: 'prj_1', slug: 'finance' }, modules }),
      'GET /v1/variables': () => ({ data: [{ name: 'SAP_URL' }] }),
    });
    try {
      // An unlinked folder already asks which project the key belongs to.
      const run = (...names: string[]) =>
        server.run(['check', '--connected', ...names], { cwd: root });
      const disabled = await run();
      expect(server.callsTo('GET', '/v1/auth/check')).toHaveLength(1);
      expect(disabled.exitCode, disabled.stdout).toBe(1);
      const { diagnostics } = disabled.json<{ diagnostics: Array<Record<string, unknown>> }>();
      expect(diagnostics).toHaveLength(4);
      for (const [file, automation, key] of [
        ['invoice/extractor.ts', 'invoice', 'extract'],
        ['submit/workflow.ts', 'submit', 'extract'],
        ['contracts/contract-reviewer/agent.ts', 'contract-reviewer', 'verification'],
        [`${queue}/queue.ts`, null, 'verification'],
      ])
        expect(diagnostics).toContainEqual(
          expect.objectContaining({
            code: 'module_disabled',
            severity: 'error',
            file,
            automation,
            message: expect.stringContaining(`"${key}"`),
            next: ['eigenpal status'],
          })
        );

      // A queue remains project-wide even when nested inside another automation's folder.
      const named = await run('submit');
      expect(named.json()).toMatchObject({
        errorCount: 2,
        diagnostics: [
          { code: 'module_disabled', automation: 'submit' },
          { code: 'module_disabled', automation: null, file: `${queue}/queue.ts` },
        ],
      });
      // The extractor owns its private parser. A newer installation may report new keys.
      modules.push('verification', 'extract', 'future_module');
      const enabled = await run();
      expect(enabled.exitCode, enabled.stdout).toBe(0);
      expect(enabled.json()).toMatchObject({ diagnostics: [] });
    } finally {
      await server.close();
    }
  });

  test('an agent without instructions is an error, unless it has a file system', async () => {
    const { root } = project();
    const agent = writeAgent(root, 'createAgent({})');
    const agentMd = agent.replace(/agent\.ts$/, 'AGENT.md');
    const check = async () => {
      const run = await runInProcess(['check'], { cwd: root, env: signedOut });
      const { diagnostics } = run.json<{ diagnostics: Array<{ code: string }> }>();
      return [run.exitCode, ...diagnostics];
    };
    const refused = [
      1,
      expect.objectContaining({
        code: 'agent_no_instructions',
        severity: 'error',
        file: relative(root, agent),
        message: expect.stringContaining(relative(root, agentMd)),
      }),
    ];
    expect(await check()).toEqual(refused);
    writeFileSync(agentMd, ' \n');
    expect(await check()).toEqual(refused);
    writeFileSync(agentMd, 'Review the contract.\n');
    expect(await check()).toEqual([0]);
    rmSync(agentMd);
    writeAgent(root, "createAgent({ instructions: 'Review.' })");
    expect(await check()).toEqual([0]);
    writeAgent(root, 'createAgent({}).withFilesystem()');
    expect(await check()).toEqual([0]);
  }, 60_000);

  test('an agent the project does not have is an error by name, and by id once the server is asked', async () => {
    const { root } = project();
    const id = 'agent_abcdefghijklmnopqrstu';
    const call = (agent: string) =>
      writeFileSync(
        join(root, 'payments/payment-review/workflow.ts'),
        `import { createWorkflow } from '@eigenpal/automations';
import { z } from 'zod';
export default createWorkflow({ inputSchema: z.object({}) })
  .invoke({ id: 'ask', agent: '${agent}', input: {} } as never)
  .output(() => ({ ok: true }));
`
      );
    let agent: unknown;
    const server = fakeServer({
      'GET /v1/auth/check': () => ({ modules: ['workflows', 'agents'] }),
      'GET /v1/variables': () => ({ data: [] }),
      [`GET /v1/automations/${id}`]: () => agent,
    });
    type Found = { diagnostics: Array<{ severity: string; code: string; message: string }> };
    const check = async (...flags: string[]) => {
      const run = flags.length
        ? await server.run(['check', ...flags], { cwd: root })
        : await runInProcess(['check'], { cwd: root, env: signedOut });
      const { diagnostics } = run.json<Found>();
      return [run.exitCode, ...diagnostics.map((d) => [d.severity, d.code, d.message])];
    };
    const none = 'and this project has no agent.ts in a folder named triage. It has no agents.';
    try {
      link(root, server.url);
      call('triage');
      for (const flags of [[], ['--connected']])
        expect(await check(...flags)).toEqual([
          1,
          [
            'error',
            expect.any(String),
            expect.stringContaining(`runs the agent "triage", ${none}`),
          ],
        ]);

      // Not signed in, and signed in without --connected: nothing to compare the id with, so no error.
      call(id);
      const unknown = [0, ['warning', 'instance_required', expect.stringContaining(id)]];
      expect(await check()).toEqual(unknown);

      const error = (message: string) => [
        1,
        ['error', 'invoke_target_not_found', expect.stringContaining(message)],
      ];
      const own = {
        id,
        kind: 'agent',
        name: 'triage',
        project: { id: 'prj_1', slug: 'finance-ops' },
      };
      agent = own;
      expect(await check('--connected')).toEqual(error(none));
      agent = { ...own, name: 'contract-reviewer', project: { id: 'prj_2', slug: 'legal' } };
      writeAgent(root, "createAgent({ instructions: 'Review.' })");
      expect(await check('--connected')).toEqual(error('contract-reviewer of the project legal'));
      agent = { status: 404, body: {} };
      expect(await check('--connected')).toEqual(error('neither in this repository nor on'));
      agent = { ...own, name: 'contract-reviewer' };
      expect(await check('--connected')).toEqual([0]);
      // The server of --env has its own id for this project. (`check` declares no route of --env itself, which
      // the fake server refuses.)
      agent = { ...own, name: 'contract-reviewer', project: { id: 'prj_9', slug: 'finance-ops' } };
      const prod = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch: (request): Response | Promise<Response> => {
          const { pathname, origin, search } = new URL(request.url);
          return pathname.endsWith('/projects/prj_1/status')
            ? Response.json({ environments: [{ name: 'prod', url: origin }] })
            : fetch(`${server.url}${pathname}${search}`, { headers: request.headers });
        },
      });
      try {
        const run = await runInProcess(['check', '--connected', '--env', 'prod'], {
          cwd: root,
          env: { EIGENPAL_API_KEY: 'test', EIGENPAL_BASE_URL: prod.url.origin },
        });
        expect([run.exitCode, run.json<Found>().diagnostics]).toEqual([0, []]);
      } finally {
        await prod.stop(true);
      }
    } finally {
      await server.close();
    }
  });

  test('a workflow of another project you may not run is a warning, in the words of a missing one', async () => {
    const { root } = project();
    writeFileSync(
      join(root, 'payments/payment-review/workflow.ts'),
      `import { createWorkflow } from '@eigenpal/automations';
import { z } from 'zod';
export default createWorkflow({ inputSchema: z.object({}) })
  .invoke({ id: 'post', workflow: 'billing/post@1.2.0', mode: 'child', input: () => ({}) })
  .output(() => ({ ok: true }));
`
    );
    let post: unknown;
    const server = fakeServer({
      'GET /v1/auth/check': () => ({ modules: ['workflows', 'agents'] }),
      'GET /v1/variables': () => ({ data: [] }),
      'GET /v1/automations/post': () => post,
    });
    const check = async (...flags: string[]) => {
      const run = await server.run(['check', ...flags], { cwd: root });
      const { diagnostics } = run.json<{ diagnostics: Array<Record<string, unknown>> }>();
      return [run.exitCode, ...diagnostics.map((d) => [d.severity, d.code, d.message])];
    };
    const warning = [
      0,
      [
        'warning',
        'invoke_target_not_runnable',
        'post invokes billing/post, which does not exist or which you may not run. A run you start fails at this step. (post)',
      ],
    ];
    try {
      link(root, server.url);
      expect(await check()).toEqual([0]);
      expect(server.callsTo('GET', '/v1/automations/post')).toHaveLength(0);
      post = { status: 404, body: {} };
      expect(await check('--connected')).toEqual(warning);
      expect(server.callsTo('GET', '/v1/automations/post')[0]!.query).toEqual({
        project: 'billing',
      });
      for (const found of [
        { myAccess: 'viewer' },
        { myAccess: 'runner', kind: 'agent' },
        { myAccess: 'runner', status: 'archived' },
      ]) {
        post = { name: 'post', ...found };
        expect(await check('--connected')).toEqual(warning);
      }
      // A server that cannot answer is no reason to fail the check.
      post = { status: 400, body: { error: { message: 'Try later' } } };
      expect(await check('--connected')).toEqual([
        0,
        ['warning', 'invoke_target_unchecked', expect.stringContaining('could not be checked')],
      ]);
      for (const myAccess of ['runner', 'manager', null]) {
        post = { name: 'post', myAccess };
        expect(await check('--connected')).toEqual([0]);
      }
    } finally {
      await server.close();
    }
  });

  test('only a reported module list can rule out running an automation', async () => {
    const { root } = project();
    let reply: unknown = { modules: [] };
    const server = fakeServer({
      'GET /v1/auth/check': () => reply,
      'GET /v1/variables': () => ({ data: [{ name: 'SAP_URL' }] }),
    });
    try {
      link(root, server.url);
      const local = await server.run(['check'], { cwd: root });
      expect(local.exitCode).toBe(0);
      expect(server.callsTo('GET', '/v1/auth/check')).toHaveLength(0);
      const run = () => server.run(['check', '--connected'], { cwd: root });
      const none = await run();
      expect(none.exitCode).toBe(1);
      expect(none.json()).toMatchObject({
        diagnostics: [{ code: 'module_disabled', automation: 'payment-review' }],
      });
      for (reply of [{ ok: true }, { modules: [null] }, { status: 503, body: {} }]) {
        const unknown = await run();
        expect(unknown.exitCode, unknown.stdout).toBe(0);
        expect(unknown.json()).toMatchObject({
          diagnostics: [{ code: 'modules_unchecked', severity: 'warning', automation: null }],
        });
      }
    } finally {
      await server.close();
    }
  });

  test('checks standalone model overrides without fetching a disabled release path', async () => {
    const { root } = project();
    const configPath = join(root, 'eigenpal.config.ts');
    writeFileSync(
      configPath,
      `export default {
      models: { default: 'openai-compatible/local' },
      environments: {
        standalone: {
          repo: 'https://github.com/acme/finance', branch: 'main', path: '.',
          models: { default: 'openai-compatible/missing' },
        },
      },
    };`
    );
    const server = fakeServer({
      'GET /v1/auth/check': () => ({ modules: ['workflows'] }),
      'GET /v1/variables': () => ({ body: { data: [{ name: 'SAP_URL' }], nextCursor: null } }),
      'GET /v1/models': () => ({
        body: { data: [{ id: 'openai-compatible/local', kind: 'llm' }], nextCursor: null },
        headers: { 'X-Eigenpal-Environment': 'standalone', 'X-Eigenpal-Promotion': 'disabled' },
      }),
    });
    try {
      link(root, server.url);
      const result = await server.run(['check', '--connected'], { cwd: root });
      expect(server.callsTo('GET', '/v1/promotion')).toHaveLength(0);
      expect(result.exitCode).toBe(1);
      const { diagnostics } = result.json<{ diagnostics: Array<Record<string, unknown>> }>();
      expect(diagnostics).toEqual([
        expect.objectContaining({
          severity: 'error',
          code: 'model_unavailable',
          message: expect.stringContaining('environments.standalone.models.default'),
        }),
      ]);
    } finally {
      await server.close();
    }
  });

  test('checks Git-only environments using installation headers before querying promotion', async () => {
    const { root } = project();
    writeFileSync(
      join(root, 'eigenpal.config.ts'),
      `export default {
        environments: {
          local: { repo: 'https://github.com/acme/finance', branch: 'main', path: '.' },
        },
      };`
    );
    let legacy = false;
    const server = fakeServer({
      'GET /v1/auth/check': () => ({ modules: ['workflows'] }),
      'GET /v1/variables': () => ({ body: { data: [{ name: 'SAP_URL' }], nextCursor: null } }),
      'GET /v1/models': () =>
        legacy
          ? { status: 404, body: {} }
          : {
              body: { data: [], nextCursor: null },
              headers: { 'X-Eigenpal-Environment': 'local', 'X-Eigenpal-Promotion': 'disabled' },
            },
      'GET /v1/promotion': () => ({
        status: 404,
        body: { error: { code: 'promotion_disabled' } },
      }),
    });
    try {
      link(root, server.url);
      const run = () => server.run(['check', '--connected'], { cwd: root });
      const result = await run();
      expect(server.callsTo('GET', '/v1/promotion')).toHaveLength(0);
      expect(result.exitCode).toBe(0);
      expect(result.json()).toMatchObject({ diagnostics: [] });

      // A server without a catalog can still report a disabled module via its proxy.
      legacy = true;
      const old = await run();
      expect(server.callsTo('GET', '/v1/promotion')).toHaveLength(1);
      expect(old.exitCode).toBe(0);
      const { diagnostics } = old.json<{ diagnostics: Array<{ code: string; hint: string }> }>();
      expect(diagnostics.map((d) => d.code)).toEqual(['environments_unused']);
      expect(diagnostics[0]!.hint).not.toContain('environment.name');
    } finally {
      await server.close();
    }
  });

  test('models in eigenpal.config.ts the signed-in server does not offer fail check, by role and environment', async () => {
    const { root } = project();
    writeFileSync(
      join(root, 'eigenpal.config.ts'),
      "import type { EigenPalConfig } from '@eigenpal/automations';\n\nexport default {\n  models: { default: 'openai/gpt-6.2-sol', judge: 'anthropic/claude-opus-5-5', ocr: 'openparser' },\n  environments: {\n    dev: { repo: 'https://github.com/acme/finance', branch: 'main', path: 'finance-ops', models: { judge: 'retired/judge' } },\n  },\n} satisfies EigenPalConfig;\n"
    );
    const s = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(request): Response {
        const url = new URL(request.url);
        if (url.pathname.endsWith('/v1/promotion'))
          return Response.json({
            locked: true,
            environment: 'dev',
            path: [{ name: 'dev', label: 'dev', url: null }],
          });
        if (url.pathname.endsWith('/v1/models'))
          return Response.json({
            data: [
              { id: 'openai/gpt-6.2-sol', kind: 'llm', aliases: [], available: true },
              { id: 'anthropic/claude-opus-5-5', kind: 'llm', aliases: [], available: true },
            ],
          });
        if (url.pathname.endsWith('/v1/auth/check'))
          return Response.json({
            ok: true,
            keyId: 'key_1',
            organizationSlug: 'finance',
            project: null,
          });
        return Response.json({ data: [] });
      },
    });
    servers.push(s);
    link(root, s.url.origin);
    const r = await runInProcess(['check'], {
      cwd: root,
      env: { EIGENPAL_API_KEY: KEY, EIGENPAL_BASE_URL: s.url.origin },
    });
    expect(r.exitCode).toBe(1);
    const found = r.json<{ diagnostics: Array<Record<string, unknown>> }>().diagnostics;
    expect(found.filter((d) => d.code === 'model_unavailable')).toEqual([
      expect.objectContaining({
        severity: 'error',
        file: 'eigenpal.config.ts',
        message: expect.stringContaining('environments.dev.models.judge: "retired/judge"'),
      }),
      expect.objectContaining({
        message: expect.stringContaining(
          'models.ocr: the OCR model "openparser" is not offered in dev'
        ),
      }),
    ]);
  });

  test('--tests reports what the test script did', async () => {
    const { root } = project();
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({
        scripts: {
          test: "node -e \"console.log('running'); console.log(' Tests  2 passed (2)')\"",
        },
      })
    );
    const r = await runInProcess(['check', '--tests'], { cwd: root, env: signedOut });
    const doc = r.json<{ tests: unknown; diagnostics: Array<{ code: string }> }>();
    expect(doc.tests).toEqual({ status: 'passed', summary: 'Tests  2 passed (2)' });

    // A runner that passes with no tests ran nothing: no "Tests passed: exclude: ..." line.
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({
        scripts: {
          test: "node -e \"console.log('No test files found, exiting with code 0'); console.log('include: **/*.test.ts'); console.log('exclude:  **/node_modules/**')\"",
        },
      })
    );
    const none = await runInProcess(['check', '--tests', '--no-json'], {
      cwd: root,
      env: { ...signedOut, NO_COLOR: '1' },
    });
    expect(none.stdout).not.toContain('Tests passed');
    expect(none.stdout).toContain('The test script found no test files. (tests_none)');
    const noneDoc = (await runInProcess(['check', '--tests'], { cwd: root, env: signedOut })).json<{
      tests: unknown;
    }>();
    expect(noneDoc.tests).toEqual({
      status: 'skipped',
      summary: 'The test script found no test files',
    });
  });

  test('agents are compiled and checked signed out, and a broken one is an error at its line', async () => {
    const { root } = project();
    const agent = writeAgent(root, "createAgent({ instructions: 'Review.' })");
    const ok = await runInProcess(['check'], { cwd: root, env: signedOut });
    expect(ok.exitCode, ok.stdout).toBe(0);
    expect(ok.json()).toMatchObject({
      automations: ['contract-reviewer', 'payment-review'],
      diagnostics: [],
      notChecked: [],
    });

    writeFileSync(agent, agentSource('createAgent({\n  timeout: -1,\n})'));
    const bad = await runInProcess(['check'], { cwd: root, env: signedOut });
    expect(bad.exitCode).toBe(1);
    expect(bad.json<{ diagnostics: unknown[] }>().diagnostics).toEqual([
      expect.objectContaining({
        severity: 'error',
        automation: 'contract-reviewer',
        file: 'contracts/contract-reviewer/agent.ts',
        line: 4,
        message: expect.stringContaining('timeout'),
      }),
    ]);

    const list = await runInProcess(['automations', 'list'], { cwd: root, env: signedOut });
    expect(list.exitCode, list.stderr).toBe(0);
    expect(
      list
        .json<{ items: Array<{ name: string; state: string }> }>()
        .items.map(({ name, state }) => [name, state])
    ).toContainEqual(['contract-reviewer', 'does_not_build']);
  });

  // A broken resource no agent imports passed check, then the server build only warned and
  // Studio hid it: check compiles every resource as the build does and reports a broken one.
  // An imported file is stored with the build: over 5 MB it is an error where it is imported, as the server
  // build refuses it; a file nobody imports is never stored or checked.
  test('a named check fails while another workflow does not load: nothing of the project was compiled', async () => {
    const { root } = project();
    mkdirSync(join(root, 'payments/broken'), { recursive: true });
    writeFileSync(
      join(root, 'payments/broken/workflow.ts'),
      WORKFLOW.replace(
        'export default',
        "if (Payment) throw new Error('no rates');\nexport default"
      )
    );
    const r = await runInProcess(['check', 'payment-review'], { cwd: root, env: signedOut });
    expect(r.exitCode, r.stdout).toBe(1);
    expect(r.json<{ diagnostics: unknown[] }>().diagnostics).toEqual([
      expect.objectContaining({
        code: 'bundle',
        automation: 'broken',
        file: 'payments/broken/workflow.ts',
        line: 7,
        message: 'no rates',
      }),
    ]);
  });

  test('an imported file over the 5 MB limit is an error; a large file nobody imports is not', async () => {
    const { root } = project();
    const dir = join(root, 'payments/payment-review');
    writeFileSync(
      join(dir, 'workflow.ts'),
      WORKFLOW.replace(
        "import { z } from 'zod';",
        "import { z } from 'zod';\nimport letter from './letter.docx';"
      ).replace(
        '  .output(({ steps }) => steps.decide);',
        "  .step({ id: 'letter', type: 'file.fillTemplate', input: () => ({ template: letter, data: {} }) })\n  .output(({ steps }) => steps.decide);"
      )
    );
    writeFileSync(join(dir, 'letter.docx'), Buffer.alloc(5 * 1024 * 1024 + 1));
    writeFileSync(join(root, 'unused.pdf'), Buffer.alloc(6 * 1024 * 1024));
    const r = await runInProcess(['check'], { cwd: root, env: { ...signedOut, NO_COLOR: '1' } });
    expect(r.exitCode, r.stdout).toBe(1);
    const doc = r.json<{
      diagnostics: Array<{ file?: string; message: string; severity: string }>;
    }>();
    expect(doc.diagnostics).toContainEqual(
      expect.objectContaining({
        severity: 'error',
        message: expect.stringContaining('over the 5 MB limit of an imported file'),
      })
    );
    expect(doc.diagnostics.some((d) => d.message.includes('unused.pdf'))).toBe(false);
  });

  test('a parser, an extractor and a queue: public kinds, data against the schema, queues checked', async () => {
    const { root } = project();
    const write = (path: string, text: string) => {
      mkdirSync(join(root, path, '..'), { recursive: true });
      writeFileSync(join(root, path), text);
    };
    const sdk = "from '@eigenpal/automations';\n";
    write(
      'documents/scans/parser.ts',
      `import { createParser } ${sdk}export default createParser({});\n`
    );
    write(
      'documents/invoice/extractor.ts',
      `import { z } from 'zod';\nimport { createExtractor } ${sdk}export default createExtractor({ schema: z.object({ total: z.number() }) });\n`
    );
    // expected.json holds the data alone, not the { data, fields, documents } around it.
    write('documents/invoice/dataset/good/input.json', '{"files":[{"$file":"input/a.pdf"}]}\n');
    write('documents/invoice/dataset/good/input/a.pdf', '%PDF-1.4\n');
    write('documents/invoice/dataset/good/expected.json', '{"total":12}\n');
    write(
      'checks/invoice-checks/queue.ts',
      `import { createQueue } ${sdk}export default createQueue({ description: 'Totals' });\n`
    );
    // A helper that only shares the name is none of them.
    write('payments/helpers/parser.ts', 'export const parse = (text: string) => text.trim();\n');

    const ok = await runInProcess(['check'], { cwd: root, env: signedOut });
    expect(ok.exitCode, ok.stdout).toBe(0);
    expect(ok.json()).toMatchObject({
      automations: ['invoice', 'scans', 'payment-review'],
      queues: ['invoice-checks'],
      diagnostics: [],
    });

    const list = await runInProcess(['automations', 'list'], { cwd: root, env: signedOut });
    const listed = list.json<{ items: Array<{ name: string; kind: string }>; queues: unknown }>();
    expect(listed.items.map((a) => [a.name, a.kind])).toEqual([
      ['invoice', 'extractor'],
      ['scans', 'parser'],
      ['payment-review', 'workflow'],
    ]);
    expect(listed.queues).toEqual([{ name: 'invoice-checks', path: 'checks/invoice-checks' }]);

    // Committed, then gone here: still reported by its kind.
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'documents');
    git(root, 'push', '-q', 'origin', 'main');
    rmSync(join(root, 'documents/scans'), { recursive: true });
    const removed = await runInProcess(['automations', 'list'], { cwd: root, env: signedOut });
    expect(removed.json<{ items: unknown[] }>().items).toContainEqual(
      expect.objectContaining({ name: 'scans', kind: 'parser', state: 'removed' })
    );

    write('documents/invoice/dataset/good/expected.json', '{"total":"twelve"}\n');
    write(
      'checks/invoice-checks/queue.ts',
      `import { createQueue } ${sdk}export default createQueue({ webhook: 'https://example.com/hook' });\n`
    );
    const bad = await runInProcess(['check'], { cwd: root, env: signedOut });
    expect(bad.exitCode).toBe(1);
    const { diagnostics } = bad.json<{ diagnostics: Array<Record<string, unknown>> }>();
    expect(diagnostics).toContainEqual(
      expect.objectContaining({ code: 'dataset_expected_mismatch', automation: 'invoice' })
    );
    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'queue_invalid',
        severity: 'error',
        file: 'checks/invoice-checks/queue.ts',
      })
    );
  }, 60_000);

  test('queues alone are a project, and an agent may only name a queue that exists', async () => {
    const { root } = project();
    rmSync(join(root, 'payments'), { recursive: true, force: true });
    mkdirSync(join(root, 'invoice-checks'));
    writeFileSync(
      join(root, 'invoice-checks/queue.ts'),
      "import { createQueue } from '@eigenpal/automations';\nexport default createQueue({});\n"
    );
    const r = await runInProcess(['check'], { cwd: root, env: signedOut });
    expect(r.exitCode, r.stdout).toBe(0);
    expect(r.json()).toMatchObject({
      ok: true,
      automations: [],
      queues: ['invoice-checks'],
      warningCount: 0,
      next: ['eigenpal release patch --dry-run'],
    });
    const named = await runInProcess(['check', 'invoice-checks'], { cwd: root, env: signedOut });
    expect(named.exitCode).toBe(5);
    expect(named.stdout).toContain('verification queue');

    writeAgent(root, "createAgent({ instructions: 'Review.', reviewQueue: 'invoice-check' })");
    const bad = await runInProcess(['check'], { cwd: root, env: signedOut });
    expect(bad.exitCode).toBe(1);
    expect(bad.json<{ diagnostics: unknown[] }>().diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'review_queue_unknown',
        file: 'contracts/contract-reviewer/agent.ts',
        line: 4,
        automation: 'contract-reviewer',
        message: expect.stringContaining('Its queues are: invoice-checks.'),
      })
    );
  }, 60_000);

  test('a project with no workflow or agent warns that its build goes live with nothing to run', async () => {
    // Dogfood R4 #10: "No errors in all 0 automations", then the build never went live.
    const { root } = project();
    rmSync(join(root, 'payments'), { recursive: true, force: true });
    const r = await runInProcess(['check'], { cwd: root, env: signedOut });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.json()).toMatchObject({
      ok: true,
      automations: [],
      warningCount: 1,
      diagnostics: [
        {
          severity: 'warning',
          code: 'no_automations',
          next: ['eigenpal docs read cli/add-an-automation'],
        },
      ],
    });
  });

  test('dependencies package.json lists but the folder lacks: one error whose next is the install', async () => {
    const { root } = project();
    writeFileSync(
      join(root, 'package.json'),
      '{"dependencies":{"@eigenpal/automations":"^1.0.0","zod":"^4.0.0"},"devDependencies":{"typescript":"^6.0.0"}}\n'
    );
    const r = await runInProcess(['check'], { cwd: root, env: signedOut });
    expect(r.exitCode).toBe(1);
    expect(r.json()).toMatchObject({
      ok: false,
      errorCount: 1,
      diagnostics: [
        {
          code: 'dependencies_missing',
          file: 'package.json',
          message:
            "The project's dependencies are not installed: node_modules has no @eigenpal/automations, zod, typescript.",
          next: ['npm install', 'eigenpal check'],
        },
      ],
    });
    // From a folder inside the project, the command says where to run it.
    const inner = await runInProcess(['check'], { cwd: join(root, 'payments'), env: signedOut });
    expect(inner.json<{ diagnostics: Array<{ next: string[] }> }>().diagnostics[0]!.next[0]).toBe(
      'cd .. && npm install'
    );
    // Draft runs need them too: the same command before anything is uploaded.
    link(root, 'http://127.0.0.1:9');
    const run = await runInProcess(['run', 'payment-review', '--input', 'amount=1'], {
      cwd: root,
      env: { EIGENPAL_API_KEY: KEY, EIGENPAL_BASE_URL: 'http://127.0.0.1:9' },
    });
    expect(run.exitCode).toBe(6);
    expect(run.json()).toMatchObject({
      error: { code: 'dependencies_missing', next: ['npm install'] },
    });
  });

  test('outside a project: not_a_project (exit 5); an unknown automation: not_found (exit 5)', async () => {
    const outside = await runInProcess(['check'], { cwd: tmpdir(), env: signedOut });
    expect(outside.exitCode).toBe(5);
    expect(outside.json<{ error: { code: string } }>().error.code).toBe('not_a_project');
    const { root } = project();
    const unknown = await runInProcess(['check', 'nope'], { cwd: root, env: signedOut });
    expect(unknown.exitCode).toBe(5);
    expect(unknown.json<{ error: { next: string[] } }>().error.next).toEqual([
      'eigenpal automations list',
    ]);
  });

  test('checks the dataset folders, and --fix writes the generated types', async () => {
    const { root } = project();
    writeFileSync(
      join(root, 'payments/payment-review/dataset/small/input.json'),
      '{"amount":"one","approved":true,"beneficiary":"A"}\n'
    );
    mkdirSync(join(root, 'payments/payment-review/dataset/small/input/document'), {
      recursive: true,
    });
    writeFileSync(
      join(root, 'payments/payment-review/dataset/small/input/document/a.pdf'),
      '%PDF-1.4'
    );
    const r = await runInProcess(['check', '--fix'], { cwd: root, env: signedOut });
    expect(r.exitCode, r.stderr).toBe(1);
    const doc = r.json<{
      errors: number;
      diagnostics: Array<Record<string, unknown>>;
      fixed: Array<{ file: string; message: string }>;
    }>();
    // The generated types are part of the change: the result says to commit them.
    expect(doc.fixed[0]!.message).toContain('Commit it with your change');
    expect(doc.diagnostics).toContainEqual(
      expect.objectContaining({
        severity: 'error',
        code: 'dataset_input_invalid',
        file: 'payments/payment-review/dataset/small/input.json',
        automation: 'payment-review',
      })
    );
    expect(doc.fixed.map((f) => f.file)).toEqual(['eigenpal-env.d.ts']);
    // F11: every file --fix wrote is named, and next adds them to the commit.
    expect((doc as { next?: string[] }).next).toEqual(['git add eigenpal-env.d.ts']);
    const human = await runInProcess(['check', '--fix', '--no-json'], {
      cwd: root,
      env: signedOut,
    });
    expect(human.stdout).not.toContain('--fix wrote'); // nothing left to write the second time
    rmSync(join(root, 'eigenpal-env.d.ts'));
    const again = await runInProcess(['check', '--fix', '--no-json'], {
      cwd: root,
      env: signedOut,
    });
    expect(again.stdout).toContain(
      '--fix wrote 1 file; commit it with your change: git add eigenpal-env.d.ts'
    );
  });
});

describe('draft runs need a clone', () => {
  test('project files outside a Git clone: not_a_project with the clone command, not an internal error', async () => {
    const { root } = project();
    rmSync(join(root, '.git'), { recursive: true, force: true });
    link(root, 'http://127.0.0.1:9');
    const r = await runInProcess(['run', 'payment-review', '--input', 'amount=1'], {
      cwd: root,
      env: { EIGENPAL_API_KEY: KEY, EIGENPAL_BASE_URL: 'http://127.0.0.1:9' },
    });
    expect(r.exitCode).toBe(5);
    expect(r.json()).toMatchObject({
      error: { code: 'not_a_project', next: ['eigenpal clone finance-ops'] },
    });
    expect(r.json<{ error: { message: string } }>().error.message).toContain('not a Git clone');
  });

  test('a build that misses the project folder explains the repository layout', () => {
    const error = layoutError(
      new Error(
        'The build of 29097db failed: The folder finance-ops does not exist at 29097db29aa1.'
      ),
      'finance-ops'
    );
    expect(error).toMatchObject({ code: 'build_failed', next: ['eigenpal clone finance-ops'] });
    expect(error!.hint).toContain('The project lives in the folder finance-ops/ of its repository');
    expect(layoutError(new Error('compile error'), 'finance-ops')).toBeNull();
  });
});

describe('eigenpal check --fix', () => {
  test('writes eigenpal-env.d.ts once, then has nothing to fix', async () => {
    const { root } = project();
    const files = (r: Awaited<ReturnType<typeof runInProcess>>) =>
      r.json<{ fixed: Array<{ file: string }> }>().fixed.map((f) => f.file);
    const first = await runInProcess(['check', '--fix'], { cwd: root, env: signedOut });
    expect(files(first)).toContain('eigenpal-env.d.ts');
    const again = await runInProcess(['check', '--fix'], { cwd: root, env: signedOut });
    expect(files(again)).not.toContain('eigenpal-env.d.ts');
  });

  test('leaves a formatter-restyled eigenpal-env.d.ts and unrelated files alone', async () => {
    const { root } = project();
    await runInProcess(['check', '--fix'], { cwd: root, env: signedOut });
    // Prettier with singleQuote restyles the generated file; that is still the same file.
    const path = join(root, 'eigenpal-env.d.ts');
    const restyled = readFileSync(path, 'utf8').replaceAll('"', "'");
    writeFileSync(path, restyled);
    // A format script would rewrite files the check never flagged: --fix does not run it.
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({
        scripts: { format: `node -e "require('fs').writeFileSync('touched.txt', 'x')"` },
      })
    );
    const r = await runInProcess(['check', '--fix'], { cwd: root, env: signedOut });
    expect(r.json<{ fixed: unknown[] }>().fixed).toEqual([]);
    expect(readFileSync(path, 'utf8')).toBe(restyled);
    expect(existsSync(join(root, 'touched.txt'))).toBe(false);
  });
});

describe('eigenpal automations', () => {
  test('list shows the local source against the tracked branch', async () => {
    const { root } = project();
    mkdirSync(join(root, 'payments/refund'), { recursive: true });
    writeFileSync(join(root, 'payments/refund/workflow.ts'), WORKFLOW);
    writeFileSync(join(root, 'payments/payment-review/workflow.ts'), `${WORKFLOW}// edited\n`);
    const r = await runInProcess(['automations', 'list'], { cwd: root, env: signedOut });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.json()).toEqual({
      project: null,
      queues: [],
      source: 'local',
      // F12: what state compares with.
      comparedWith: 'origin/main',
      items: [
        {
          name: 'payment-review',
          kind: 'workflow',
          path: 'payments/payment-review',
          state: 'changed',
          examples: 1,
          error: null,
        },
        {
          name: 'refund',
          kind: 'workflow',
          path: 'payments/refund',
          state: 'new',
          examples: 0,
          error: null,
        },
      ],
      nextCursor: null,
      warnings: [],
    });
  });

  test('list marks only the automation whose own files changed, not every workflow of the build', async () => {
    // Dogfood R6 #21: one edited workflow.ts marked all four automations `changed`.
    const { root } = project();
    mkdirSync(join(root, 'payments/refund'), { recursive: true });
    writeFileSync(join(root, 'payments/refund/workflow.ts'), WORKFLOW);
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'refund');
    git(root, 'push', '-q', 'origin', 'main');
    writeFileSync(join(root, 'payments/refund/workflow.ts'), `${WORKFLOW}// edited\n`);
    const r = await runInProcess(['automations', 'list'], { cwd: root, env: signedOut });
    expect(r.exitCode, r.stderr).toBe(0);
    const states = Object.fromEntries(
      r
        .json<{ items: Array<{ name: string; state: string }> }>()
        .items.map((i) => [i.name, i.state])
    );
    expect(states).toEqual({ 'payment-review': 'same', refund: 'changed' });
  });

  test('get prints inputs, output schema, variables, counts and a run command in the --input form', async () => {
    const { root } = project();
    const r = await runInProcess(['automations', 'get', 'payment-review'], {
      cwd: root,
      env: signedOut,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    const doc = r.json<Record<string, any>>();
    expect(doc).toMatchObject({
      name: 'payment-review',
      kind: 'workflow',
      path: 'payments/payment-review',
      // F11: the folder on disk, so its files (what workflow.ts imports) are found at once.
      dir: join(realpathSync(root), 'payments/payment-review'),
      source: 'local',
      inputs: [
        {
          name: 'amount',
          type: 'number',
          required: true,
          file: false,
          default: null,
          values: null,
          description: null,
        },
        {
          name: 'approved',
          type: 'boolean',
          required: true,
          file: false,
          default: null,
          values: null,
          description: null,
        },
        {
          name: 'beneficiary',
          type: 'string',
          required: true,
          file: false,
          default: null,
          values: null,
          description: null,
        },
      ],
      variables: [{ name: 'SAP_URL', defined: null, scope: null }],
      dataset: { examples: 1, names: ['small'] },
      // F12: whether eval can grade it, before an eval says "Nothing was checked".
      evaluator: false,
      example:
        "eigenpal run payment-review --input amount=1 --input approved=true --input 'beneficiary=<beneficiary>'",
      // The same input as one JSON document, typed.
      exampleJson:
        'eigenpal run payment-review --input \'{"amount":1,"approved":true,"beneficiary":"<beneficiary>"}\'',
      url: null,
    });
    expect(doc.outputSchema).toMatchObject({ type: 'object' });
    expect(Object.keys(doc).indexOf('evaluator')).toBeLessThan(Object.keys(doc).indexOf('example'));
    // With the two calls after .output(...) it has one.
    writeFileSync(
      join(root, 'payments/payment-review/workflow.ts'),
      WORKFLOW.replace(
        "import { createWorkflow } from '@eigenpal/automations';",
        "import { createWorkflow, exactDiff, weightedScore } from '@eigenpal/automations';"
      ).replace(
        '.output(({ steps }) => steps.decide);',
        ".output(({ steps }) => steps.decide)\n  .defineEvaluator('fields', exactDiff({ select: (output) => output }))\n  .defineEvalPass(weightedScore({ weights: { fields: 1 }, threshold: 1 }));"
      )
    );
    const graded = await runInProcess(['automations', 'get', 'payment-review'], {
      cwd: root,
      env: signedOut,
    });
    expect(graded.exitCode, graded.stderr).toBe(0);
    expect(graded.json<Record<string, unknown>>().evaluator).toBe(true);
    const human = await runInProcess(['automations', 'get', 'payment-review', '--no-json'], {
      cwd: root,
      env: signedOut,
    });
    expect(human.stdout).toContain('Evaluator  yes');

    const missing = await runInProcess(['automations', 'get', 'nope'], {
      cwd: root,
      env: signedOut,
    });
    expect(missing.exitCode).toBe(5);
  });

  test('get: optional inputs with a default are in the example, file inputs say so', () => {
    const schema = {
      type: 'object',
      properties: {
        invoice: { type: 'object', 'x-eigenpal-type': 'file' },
        tolerance: { type: 'number', default: 0.01 },
        currency: { type: 'string', enum: ['EUR', 'USD'], default: 'EUR' },
        note: { type: 'string' },
      },
      required: ['invoice'],
    };
    expect(toInputs(schema)).toEqual([
      {
        name: 'invoice',
        type: 'file',
        required: true,
        file: true,
        default: null,
        values: null,
        description: null,
      },
      {
        name: 'tolerance',
        type: 'number',
        required: false,
        file: false,
        default: 0.01,
        values: null,
        description: null,
      },
      {
        name: 'currency',
        type: 'enum: EUR|USD',
        required: false,
        file: false,
        default: 'EUR',
        values: ['EUR', 'USD'],
        description: null,
      },
      {
        name: 'note',
        type: 'string',
        required: false,
        file: false,
        default: null,
        values: null,
        description: null,
      },
    ]);
    expect(exampleRun('invoice-extraction', schema)).toBe(
      'eigenpal run invoice-extraction --input invoice=./invoice.pdf --input tolerance=0.01 --input currency=EUR'
    );
  });

  test('get: an object input is sampled with its required fields, a list of files is a file input', () => {
    const schema = {
      type: 'object',
      properties: {
        terms: {
          type: 'object',
          properties: {
            cap: { type: 'number' },
            law: { type: 'string', enum: ['EN', 'DE'] },
            renewal: {
              type: 'object',
              properties: { auto: { type: 'boolean' } },
              required: ['auto'],
            },
            note: { type: 'string' },
          },
          required: ['cap', 'law', 'renewal'],
        },
        receipts: { type: 'array', items: { type: 'object', 'x-eigenpal-type': 'file' } },
      },
      required: ['terms', 'receipts'],
    };
    expect(toInputs(schema).map((i) => [i.name, i.type, i.file])).toEqual([
      ['terms', 'object', false],
      ['receipts', 'files', true],
    ]);
    expect(exampleRun('playbook-check', schema)).toBe(
      `eigenpal run playbook-check --input 'terms={"cap":1,"law":"EN","renewal":{"auto":true}}' --input receipts=./receipts-1.pdf`
    );
  });

  test('list --live leaves out an automation whose folder was removed from the live build', async () => {
    const s = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(request): Response {
        const url = new URL(request.url);
        if (url.pathname.endsWith('/v1/automations/payment-review'))
          return Response.json({
            id: 'wf_oldxxxxxxxxxxxxxxxxxx',
            kind: 'workflow',
            name: 'payment-review',
            status: 'archived',
          });
        if (url.pathname.endsWith('/v1/automations'))
          return Response.json({
            data: [
              {
                id: 'wf_newxxxxxxxxxxxxxxxxxx',
                kind: 'workflow',
                name: 'expense-audit',
                status: 'active',
              },
              {
                id: 'wf_oldxxxxxxxxxxxxxxxxxx',
                kind: 'workflow',
                name: 'payment-review',
                status: 'archived',
              },
            ],
            nextCursor: null,
          });
        return new Response('unexpected', { status: 500 });
      },
    });
    servers.push(s);
    const env = { EIGENPAL_API_KEY: KEY, EIGENPAL_BASE_URL: s.url.origin };
    const cwd = mkdtempSync(join(tmpdir(), 'eigenpal-p-live-list-'));
    dirs.push(cwd);
    const r = await runInProcess(['automations', 'list', '--live', '--project', 'prj_1'], {
      cwd,
      env,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).toContain('expense-audit');
    expect(r.stdout).not.toContain('payment-review');
    const get = await runInProcess(
      ['automations', 'get', 'payment-review@live', '--project', 'prj_1'],
      { cwd, env }
    );
    expect(get.exitCode).not.toBe(0);
    expect(get.stdout + get.stderr).toContain('No live automation named payment-review');
  });

  test("get <name>@live in a clone of the project counts the clone's examples (b-sonnet R8 #12)", async () => {
    const s = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(request): Response {
        const url = new URL(request.url);
        if (url.pathname.endsWith('/v1/automations/payment-review'))
          return Response.json({
            id: 'wf_1xxxxxxxxxxxxxxxxxxxx',
            kind: 'workflow',
            name: 'payment-review',
            status: 'active',
            variables: [],
          });
        if (url.pathname.endsWith('/evaluators')) return Response.json({ evaluation: null });
        return new Response('unexpected', { status: 500 });
      },
    });
    servers.push(s);
    const env = { EIGENPAL_API_KEY: KEY, EIGENPAL_BASE_URL: s.url.origin };
    const { root } = project();
    link(root, s.url.origin);
    const r = await runInProcess(['automations', 'get', 'payment-review@live'], { cwd: root, env });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.json<Record<string, unknown>>().dataset).toEqual({
      examples: 1,
      names: ['small'],
      counted: 'clone',
    });
    expect(String(r.json<Record<string, unknown>>().note)).not.toContain('run this in a clone');
    const human = await runInProcess(['automations', 'get', 'payment-review@live', '--no-json'], {
      cwd: root,
      env,
    });
    expect(human.stdout).toContain('1 example in this clone');
  });

  test('get --live names the variables the automation reads and which value it uses', async () => {
    let variables: string[] | undefined = ['SANCTIONS_API_URL', 'SANCTIONS_API_TOKEN', 'ERP_URL'];
    let projectKey = false;
    const s = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(request): Response {
        const url = new URL(request.url);
        if (url.pathname.endsWith('/v1/automations/vendor-onboarding'))
          return Response.json({
            id: 'wf_1xxxxxxxxxxxxxxxxxxxx',
            kind: 'workflow',
            name: 'vendor-onboarding',
            inputSchema: { type: 'object', properties: {} },
            ...(variables ? { variables } : {}),
          });
        if (url.pathname.endsWith('/v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/evaluators'))
          return Response.json({
            automationId: 'wf_1xxxxxxxxxxxxxxxxxxxx',
            automationType: 'workflow',
            yaml: '',
            evaluation: null,
            config: { evaluators: [], passThreshold: 1 },
          });
        if (url.pathname.endsWith('/v1/variables') && projectKey) {
          // A project key lists only its project's own variables.
          if (url.searchParams.get('scope') !== 'project')
            return Response.json(
              { code: 'project_key_out_of_scope', message: 'Pass scope=project.' },
              { status: 403 }
            );
          return Response.json({
            data: [{ name: 'SANCTIONS_API_URL', scope: 'project' }],
            nextCursor: null,
          });
        }
        if (url.pathname.endsWith('/v1/variables'))
          return Response.json({
            data: [
              { name: 'SANCTIONS_API_URL', scope: 'organization' },
              { name: 'SANCTIONS_API_URL', scope: 'project' },
              { name: 'SANCTIONS_API_TOKEN', scope: 'organization' },
            ],
            nextCursor: null,
          });
        return new Response('unexpected', { status: 500 });
      },
    });
    servers.push(s);
    const env = { EIGENPAL_API_KEY: KEY, EIGENPAL_BASE_URL: s.url.origin };
    const cwd = mkdtempSync(join(tmpdir(), 'eigenpal-p-live-'));
    dirs.push(cwd);
    const args = ['automations', 'get', 'vendor-onboarding', '--project', 'prj_1'];
    const r = await runInProcess(args, { cwd, env });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.json<Record<string, unknown>>().variables).toEqual([
      { name: 'ERP_URL', defined: false, scope: null },
      { name: 'SANCTIONS_API_TOKEN', defined: true, scope: 'organization' },
      { name: 'SANCTIONS_API_URL', defined: true, scope: 'project' },
    ]);
    expect(r.json<Record<string, unknown>>()).toMatchObject({
      path: null,
      dir: null,
      dataset: { examples: null },
      evaluator: false,
    });
    // Outside a project folder it is what is live, and it says where a change (a draft) starts.
    const note = String(r.json<Record<string, unknown>>().note);
    expect(note).toContain('what is live has no count (null)');
    expect(note).toContain('What is live, not a draft: there is no project folder here.');
    expect(note).toContain('eigenpal clone');
    expect(note).toContain(
      '`eigenpal run vendor-onboarding` in that folder runs your change as a draft'
    );
    // A project key sees its project's own variables; one not there may be set organization-wide.
    projectKey = true;
    const scoped = await runInProcess(args, { cwd, env });
    expect(scoped.json<Record<string, unknown>>().variables).toEqual([
      { name: 'ERP_URL', defined: null, scope: null },
      { name: 'SANCTIONS_API_TOKEN', defined: null, scope: null },
      { name: 'SANCTIONS_API_URL', defined: true, scope: 'project' },
    ]);
    projectKey = false;
    // A server that does not say: null, not an empty list.
    variables = undefined;
    const older = await runInProcess(args, { cwd, env });
    expect(older.json<Record<string, unknown>>().variables).toBeNull();
  });

  test('list of what is live: source live, counts null, and the table says why', async () => {
    const s = server();
    const cwd = mkdtempSync(join(tmpdir(), 'eigenpal-p-out-'));
    dirs.push(cwd);
    const env = { EIGENPAL_API_KEY: KEY, EIGENPAL_BASE_URL: s.url.origin };
    const r = await runInProcess(['automations', 'list'], { cwd, env });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.json()).toMatchObject({
      project: 'finance-ops',
      source: 'live',
      items: [{ name: 'payment-review', state: 'live', examples: null }],
    });
    const human = await runInProcess(['automations', 'list', '--no-json'], { cwd, env });
    expect(human.stdout).toContain('run this in a clone');
  });

  describe('get <project>/<automation>', () => {
    /** Two projects with a payment-review each (loans' in the folder "eu"); `key`: the project the key is bound to. */
    function twoProjects(key: string | null = null, folderHidden = false) {
      const asked: string[] = [];
      const s = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch(request): Response {
          const url = new URL(request.url);
          const project = url.searchParams.get('project') ?? '';
          asked.push(`${url.pathname.replace(/^.*\/v1/, '')} ${project}`.trim());
          if (url.pathname.endsWith('/v1/auth/check'))
            return Response.json({
              ok: true,
              keyId: 'key_1',
              organizationSlug: 'finance',
              project: key ? { id: key, slug: key } : null,
            });
          if (url.pathname.endsWith('/v1/projects'))
            return Response.json({
              data: ['finance-ops', 'loans'].map((slug) => ({ id: `prj_${slug}`, slug })),
            });
          if (url.pathname.endsWith('/v1/variables'))
            return Response.json({ data: [{ name: 'SAP_URL', scope: 'project' }] });
          if (url.pathname.endsWith('/evaluators')) return Response.json({ evaluation: null });
          if (url.pathname.endsWith('/v1/automations/payment-review')) {
            if (key && project && project !== key)
              return Response.json({ code: 'project_key_out_of_scope' }, { status: 403 });
            const folder = { loans: 'eu', 'finance-ops': 'payments', prj_1: 'payments' }[
              project || (key ?? '')
            ];
            if (folder)
              return Response.json({
                id: 'wf_1xxxxxxxxxxxxxxxxxxxx',
                kind: 'workflow',
                name: 'payment-review',
                description: `In ${folder}`,
                status: 'active',
                variables: ['SAP_URL'],
                settings: {
                  file: folderHidden ? 'workflow.ts' : `${folder}/payment-review/workflow.ts`,
                },
              });
          }
          return Response.json({ message: 'Not found.' }, { status: 404 });
        },
      });
      servers.push(s);
      const env = { EIGENPAL_API_KEY: KEY, EIGENPAL_BASE_URL: s.url.origin };
      const get = (cwd: string, ...args: string[]) =>
        runInProcess(['automations', 'get', ...args], { cwd, env });
      return { s, asked, get };
    }
    const empty = () => {
      const cwd = mkdtempSync(join(tmpdir(), 'eigenpal-p-prefix-'));
      dirs.push(cwd);
      return cwd;
    };

    test('outside a clone it names the project, as run does', async () => {
      const { s, asked, get } = twoProjects();
      for (const name of ['loans/payment-review', 'loans/payment-review@live']) {
        const r = await get(empty(), name);
        expect(r.exitCode, r.stderr).toBe(0);
        expect(r.json()).toMatchObject({
          name: 'payment-review',
          description: 'In eu',
          variables: [{ name: 'SAP_URL', defined: true, scope: 'project' }],
          example: 'eigenpal run loans/payment-review@live',
          url: `${s.url.origin}/loans/automations/payment-review`,
        });
      }
      expect(asked).toContain('/variables loans');
    });

    test('in a clone, a path of this folder wins and another project is what is live there', async () => {
      const { s, get } = twoProjects();
      const { root } = project();
      link(root, s.url.origin);
      expect((await get(root, 'payments/payment-review')).json()).toMatchObject({
        source: 'local',
      });
      const other = (await get(root, 'loans/payment-review')).json<{ note: string }>();
      expect(other).toMatchObject({ source: 'live', description: 'In eu' });
      expect(other.note).toContain('work in a clone of loans');
      // The project of this folder, by its own name: what is live, never "another project".
      const own = (await get(root, 'finance-ops/payment-review')).json<{ note: string }>();
      expect(own).toMatchObject({ source: 'live', description: 'In payments' });
      expect(own.note).not.toContain('another project');
      // Neither a path here nor a project: this folder's automations are what helps.
      const none = await get(root, 'nothing/payment-review');
      expect(none.exitCode).toBe(5);
      expect(none.stdout + none.stderr).toContain(
        'in this project, and none is live in a project nothing'
      );
      expect(none.stdout + none.stderr).toContain('Its automations are: payment-review');
    });

    test('an id is read in the project it is given with', async () => {
      const { asked, get } = twoProjects();
      const r = await get(empty(), 'loans/wf_2xxxxxxxxxxxxxxxxxxxx');
      expect(r.exitCode).toBe(5);
      expect(asked).toContain('/automations/wf_2xxxxxxxxxxxxxxxxxxxx loans');
    });

    test('a file without its folder does not rule a path out', async () => {
      const r = await twoProjects('loans', true).get(empty(), 'eu/payment-review');
      expect(r.exitCode, r.stderr).toBe(0);
      expect(r.json()).toMatchObject({ description: 'In eu' });
    });

    test('a folder path still finds the automation of the project in use, and only there', async () => {
      const bound = twoProjects('loans');
      const r = await bound.get(empty(), 'eu/payment-review');
      expect(r.exitCode, r.stderr).toBe(0);
      expect(r.json()).toMatchObject({ description: 'In eu' });
      // Another project's automation is not answered with this project's of the same name.
      const wrong = await bound.get(empty(), 'finance-ops/payment-review');
      expect(wrong.exitCode).not.toBe(0);

      const { get } = twoProjects();
      const flagged = await get(empty(), 'payments/payment-review', '--project', 'finance-ops');
      expect(flagged.json()).toMatchObject({ description: 'In payments' });
      const missing = await get(empty(), 'nothing/payment-review');
      expect(missing.exitCode).toBe(5);
      expect(missing.stdout + missing.stderr).toContain('in project nothing');
    });
  });

  test('get of a local agent shows what its source declares, without asking the server to compile it', async () => {
    const { root } = project();
    writeAgent(
      root,
      "createAgent({\n  description: 'Reviews contracts.',\n  instructions: 'Review.',\n  inputSchema: z.object({ text: z.string() }),\n})"
    );
    const paths: string[] = [];
    const s = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(request): Response {
        const url = new URL(request.url);
        paths.push(url.pathname);
        if (url.pathname.endsWith('/v1/auth/check'))
          return Response.json({
            ok: true,
            keyId: 'key_1',
            organizationSlug: 'finance',
            project: null,
          });
        return Response.json({ data: [] });
      },
    });
    servers.push(s);
    link(root, s.url.origin);
    const r = await runInProcess(['automations', 'get', 'contract-reviewer'], {
      cwd: root,
      env: { EIGENPAL_API_KEY: KEY, EIGENPAL_BASE_URL: s.url.origin },
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.json()).toMatchObject({
      kind: 'agent',
      description: 'Reviews contracts.',
      inputs: [expect.objectContaining({ name: 'text', required: true })],
    });
    expect(paths.filter((path) => path.includes('agent-definition'))).toEqual([]);
    // An agent has no .output(...): its evaluators are declared on the agent.
    const human = await runInProcess(['automations', 'get', 'contract-reviewer', '--no-json'], {
      cwd: root,
      env: { EIGENPAL_API_KEY: KEY, EIGENPAL_BASE_URL: s.url.origin, NO_COLOR: '1' },
    });
    expect(human.stdout).toContain('added with .defineEvaluator(...) on the agent');
    expect(human.stdout).not.toContain('.output(');
  });

  test('outside a project and signed out: not_signed_in (exit 4)', async () => {
    const r = await runInProcess(['automations', 'list'], { cwd: tmpdir(), env: signedOut });
    expect(r.exitCode).toBe(4);
  });
});

/** A server with the S2 status route, auth check, projects and variables. */
function server(
  extraProjects: string[] = [],
  /** Fields of the status body to replace. */
  status: Record<string, unknown> = {}
): ReturnType<typeof Bun.serve> {
  const s: ReturnType<typeof Bun.serve> = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request): Response {
      const url = new URL(request.url);
      if (url.pathname.endsWith('/v1/auth/check'))
        return Response.json({
          ok: true,
          keyId: 'key_1',
          email: 'timur@finance.local',
          organizationSlug: 'finance',
          project: null,
        });
      if (url.pathname.endsWith('/v1/projects/prj_1/status'))
        return Response.json({
          live: null,
          previews: [],
          previewLimit: 3,
          checks: [],
          migration: null,
          project: {
            id: 'prj_1',
            slug: 'finance-ops',
            provider: 'gitlab',
            repository: 'finance/automations',
            rootDirectory: 'finance-ops',
            trackedBranch: 'main',
            archived: false,
          },
          current: {
            commit: 'f'.repeat(40),
            buildId: 'bld_1',
            release: '1.7.0',
            at: '2026-11-28T17:02:11Z',
          },
          releases: [],
          ...status,
          environments: [
            {
              name: 'dev',
              label: 'Dev',
              current: true,
              url: s.url.origin,
              repository: null,
              branch: 'main',
              requireTag: false,
              release: '1.7.0',
              running: null,
              behind: 0,
              request: null,
              problem: null,
            },
            {
              name: 'staging',
              label: 'Staging',
              current: false,
              url: 'https://staging.example.com',
              repository: null,
              branch: 'deploy/staging',
              requireTag: true,
              // Today's server names a promoted release by its tag; status shows the number.
              release: 'finance-ops/v1.5.1',
              running: null,
              behind: 2,
              request: {
                number: 14,
                url: 'https://gitlab.example.com/mr/14',
                source: null,
                version: 'finance-ops/v1.7.0',
                check: 'failed',
              },
              problem: null,
            },
          ],
        });
      if (url.pathname.endsWith('/v1/automations'))
        return Response.json({
          data: [{ id: 'wf_1xxxxxxxxxxxxxxxxxxxx', kind: 'workflow', name: 'payment-review' }],
        });
      if (url.pathname.endsWith('/v1/projects'))
        return Response.json({
          data: [
            {
              id: 'prj_1',
              slug: 'finance-ops',
              provider: 'gitlab',
              repository: 'x',
              rootDirectory: '',
            },
            ...extraProjects.map((slug, i) => ({
              id: `prj_${i + 2}`,
              slug,
              provider: 'gitlab',
              repository: 'x',
              rootDirectory: slug,
            })),
          ],
        });
      return new Response('unexpected', { status: 500 });
    },
  });
  servers.push(s);
  return s;
}

describe('eigenpal status', () => {
  test('in a linked clone: auth, project, local state, live and every environment', async () => {
    const s = server();
    const { root } = project();
    link(root, s.url.origin);
    writeFileSync(join(root, 'notes.txt'), 'x');
    const r = await runInProcess(['status'], {
      cwd: root,
      env: { EIGENPAL_API_KEY: KEY, EIGENPAL_BASE_URL: s.url.origin },
    });
    expect(r.exitCode, r.stderr).toBe(0);
    const doc = r.json<Record<string, any>>();
    expect(doc).toMatchObject({
      server: { url: s.url.origin, reachable: true },
      auth: {
        source: 'env',
        user: 'timur@finance.local',
        organization: 'finance',
        role: null,
        keyId: 'key_1',
        keyScope: 'organization',
      },
      project: {
        slug: 'finance-ops',
        id: 'prj_1',
        repository: 'finance/automations',
        path: 'finance-ops',
        trackedBranch: 'main',
        url: `${s.url.origin}/finance-ops`,
      },
      local: { branch: 'main', uncommitted: 1, unpushed: 0, aheadOfLive: null, behindLive: null },
      // F12 (T1 Haiku R9): which environment this live is: the one of this server.
      live: {
        environment: 'dev',
        commit: 'fffffff',
        release: '1.7.0',
        buildId: 'bld_1',
        at: '2026-11-28T17:02:11Z',
      },
      environments: [
        {
          name: 'dev',
          url: s.url.origin,
          release: '1.7.0',
          profile: null,
          request: null,
          problem: null,
        },
        {
          name: 'staging',
          url: 'https://staging.example.com',
          release: '1.5.1',
          profile: null,
          request: {
            release: '1.7.0',
            state: 'open',
            check: 'failed',
            url: 'https://gitlab.example.com/mr/14',
            approval:
              "A person allowed to merge into Staging's branch merges it in the Git host; that merge is the approval, EigenPal does not merge it.",
          },
          problem: null,
        },
      ],
      projects: null,
    });
    expect(typeof doc.cli).toBe('string');
    // No null field that needs explaining: no server version, no profile for EIGENPAL_API_KEY, no key project.
    expect('version' in doc.server).toBe(false);
    expect('profile' in doc.auth).toBe(false);
    expect('keyProject' in doc.auth).toBe(false);
    // A failed check of a promotion request is that environment's state, not a problem here.
    expect(doc.problems.map((p: { code: string }) => p.code)).not.toContain(
      'promotion_check_failed'
    );
    // A person reads which environments this project has, by name.
    const human = await runInProcess(['status', '--no-json'], {
      cwd: root,
      env: { EIGENPAL_API_KEY: KEY, EIGENPAL_BASE_URL: s.url.origin, NO_COLOR: '1' },
    });
    expect(human.stdout).toContain('Environments of this project: dev, staging');
  });

  test('outside a project: the only project is assumed (with a warning), its environments and the projects you can open', async () => {
    const s = server([], { live: { detected: { queues: ['invoice-checks'] } } });
    const cwd = mkdtempSync(join(tmpdir(), 'eigenpal-p-out-'));
    dirs.push(cwd);
    const env = { EIGENPAL_API_KEY: KEY, EIGENPAL_BASE_URL: s.url.origin };
    const r = await runInProcess(['status'], { cwd, env });
    expect(r.exitCode, r.stderr).toBe(0);
    const doc = r.json<Record<string, any>>();
    expect(doc).toMatchObject({
      auth: { user: 'timur@finance.local' },
      project: { slug: 'finance-ops', id: 'prj_1', queues: ['invoice-checks'] },
      local: null,
      live: { release: '1.7.0' },
      projects: [{ slug: 'finance-ops', id: 'prj_1', url: `${s.url.origin}/finance-ops` }],
      // Not being in a clone is not a problem: the way on is in `next`.
      problems: [],
      next: ['eigenpal clone finance-ops'],
    });
    expect(doc.environments.map((e: { name: string }) => e.name)).toEqual(['dev', 'staging']);
    expect(doc.warnings.map((w: { code: string }) => w.code)).toEqual(['project_assumed']);
    expect(r.stderr).toBe('');
    const human = await runInProcess(['status', '--no-json'], { cwd, env });
    expect(human.stdout).toContain('Next: eigenpal clone finance-ops');
    expect(human.stdout).toContain('check failed');
    expect(human.stdout).toContain('invoice-checks');

    const named = await runInProcess(['status', '--project', 'prj_1'], { cwd, env });
    const namedDoc = named.json<{
      problems: Array<{ code: string }>;
      next: string[];
      projects: unknown;
    }>();
    expect(namedDoc.problems.map((p) => p.code)).not.toContain('not_a_project');
    expect(namedDoc.next).toEqual(['eigenpal clone finance-ops']);
    expect(namedDoc.projects).toBeNull();
  });

  test('outside a project with several projects: next clones each, none is picked', async () => {
    const s = server(['claims']);
    const cwd = mkdtempSync(join(tmpdir(), 'eigenpal-p-out-'));
    dirs.push(cwd);
    const env = { EIGENPAL_API_KEY: KEY, EIGENPAL_BASE_URL: s.url.origin };
    const r = await runInProcess(['status'], { cwd, env });
    expect(r.exitCode, r.stderr).toBe(0);
    const doc = r.json<Record<string, any>>();
    expect(doc).toMatchObject({
      project: null,
      projects: [{ slug: 'finance-ops' }, { slug: 'claims' }],
      next: ['eigenpal clone finance-ops', 'eigenpal clone claims'],
    });
    expect(doc.note).toContain('pass --project <slug> to read one (finance-ops, claims)');
    const human = await runInProcess(['status', '--no-json'], { cwd, env });
    expect(human.stdout).toContain('Next: eigenpal clone finance-ops   eigenpal clone claims');
  });

  test('a folder holding a clone is not entered: project_required names cd <clone> first', async () => {
    const s = server(['claims']);
    const cwd = mkdtempSync(join(tmpdir(), 'eigenpal-p-parent-'));
    dirs.push(cwd);
    const clone = join(cwd, 'automations', 'finance-ops');
    mkdirSync(join(clone, '.eigenpal'), { recursive: true });
    writeFileSync(join(clone, 'eigenpal.config.ts'), 'export default {};\n');
    writeFileSync(
      join(clone, '.eigenpal', 'project.json'),
      JSON.stringify({
        version: 1,
        name: 'finance-ops',
        baseUrl: s.url.origin,
        project: { id: 'prj_1', slug: 'finance-ops' },
      })
    );
    const env = { EIGENPAL_API_KEY: KEY, EIGENPAL_BASE_URL: s.url.origin };
    const r = await runInProcess(['releases', 'list'], { cwd, env });
    expect(r.exitCode).toBe(2);
    expect(r.json<Record<string, any>>().error).toMatchObject({ code: 'project_required' });
    expect(r.json<Record<string, any>>().error.next[0]).toBe(
      `cd ${join('automations', 'finance-ops')}`
    );
    const st = await runInProcess(['status'], { cwd, env });
    expect(st.json<Record<string, any>>()).toMatchObject({ project: null, local: null });
    expect(st.json<Record<string, any>>().next[0]).toBe(`cd ${join('automations', 'finance-ops')}`);
  });

  test('an unlinked clone no project is built from: project_required says link or create, never another project', async () => {
    const s = server(['claims']);
    const { root } = project();
    const env = { EIGENPAL_API_KEY: KEY, EIGENPAL_BASE_URL: s.url.origin };
    const r = await runInProcess(['releases', 'list'], { cwd: root, env });
    expect(r.exitCode, r.stderr).toBe(2);
    const error = r.json<Record<string, any>>().error;
    expect(error).toMatchObject({
      code: 'project_required',
      next: ['eigenpal projects create', 'eigenpal link'],
    });
    expect(JSON.stringify(error)).not.toContain('finance-ops');
    expect(JSON.stringify(error)).not.toContain('claims');

    const check = await runInProcess(['check'], { cwd: root, env });
    expect(JSON.stringify(check.json())).not.toContain('claims');
  });

  test('a failed latest build is not live, and a project the server resolved is not "not linked"', async () => {
    const build = (id: string, commit: string, status: string) => ({
      id,
      status,
      commitSha: commit,
      createdAt: '2026-11-29T20:21:06Z',
      finishedAt: '2026-11-29T20:22:00Z',
      activatedAt: status === 'succeeded' ? '2026-11-28T10:00:00Z' : null,
      error: status === 'failed' ? 'The project has no Git provider connection.' : null,
    });
    const failed = {
      branch: 'main',
      headCommit: 'c'.repeat(40),
      build: build('bld_failed', 'c'.repeat(40), 'failed'),
      appliedBuild: null,
      live: false,
      problem: 'The latest build failed: The project has no Git provider connection.',
      problemQuotesError: true,
    };
    const env = (s: ReturnType<typeof Bun.serve>) => ({
      EIGENPAL_API_KEY: KEY,
      EIGENPAL_BASE_URL: s.url.origin,
    });
    // A clone never linked, its project named: the project is known, so the clone is not "not linked".
    const { root } = project();
    const nothing = server([], { current: null, live: failed });
    const doc = (
      await runInProcess(['status', '--project', 'prj_1'], { cwd: root, env: env(nothing) })
    ).json<Record<string, any>>();
    expect(doc.project).toMatchObject({ slug: 'finance-ops' });
    expect(doc.live).toBeNull();
    const codes = doc.problems.map((p: { code: string }) => p.code);
    expect(codes).toContain('build_failed');
    expect(codes).not.toContain('not_linked');
    // Only the project's own error is the user's to fix.
    const hintFor = async (failureCause?: string) => {
      const live = { ...failed, build: { ...failed.build, failureCause } };
      const at = server([], { current: null, live });
      const r = await runInProcess(['status', '--project', 'prj_1'], { cwd: root, env: env(at) });
      return r
        .json<{ problems: Array<{ code: string; hint: string }> }>()
        .problems.find((p) => p.code === 'build_failed')!.hint;
    };
    expect(await hintFor()).toContain('`eigenpal check`');
    expect(await hintFor('project')).toContain('`eigenpal check`');
    expect(await hintFor('eigenpal')).toContain("on EigenPal's side");
    expect(await hintFor('eigenpal')).not.toContain('eigenpal check');
    expect(await hintFor('other')).toContain('Your source is not the cause');
    // A repository EigenPal can no longer read is no build error: checking the source finds nothing.
    const unread = server([], {
      current: null,
      live: {
        ...failed,
        build: build('bld_live', 'c'.repeat(40), 'succeeded'),
        live: true,
        problem: 'EigenPal can no longer read acme/finance: the Git host refused the token (401).',
      },
    });
    const access = (
      await runInProcess(['status', '--project', 'prj_1'], { cwd: root, env: env(unread) })
    ).json<{ live: unknown; problems: Array<{ code: string; message: string; hint: string }> }>();
    expect(access.live).toMatchObject({ commit: 'ccccccc' });
    expect(access.problems.map((p) => p.code)).not.toContain('build_failed');
    expect(access.problems.find((p) => p.code === 'not_live')).toMatchObject({
      message: expect.stringContaining('refused the token'),
      hint: expect.stringContaining('Do what the message says'),
    });
    // An older build is still live: that one is named, with its own commit.
    const older = server([], {
      current: null,
      live: { ...failed, appliedBuild: build('bld_live', 'a'.repeat(40), 'succeeded') },
    });
    const live = (
      await runInProcess(['status', '--project', 'prj_1'], { cwd: root, env: env(older) })
    ).json<Record<string, any>>().live;
    expect(live).toMatchObject({ commit: 'aaaaaaa', buildId: 'bld_live' });

    // Right after projects create: nothing live, the first build on its way (Dogfood R6 #22).
    const first = server([], {
      current: null,
      live: {
        ...failed,
        build: build('bld_first', 'd'.repeat(40), 'running'),
        problem: null,
        problemQuotesError: false,
      },
    });
    const building = (
      await runInProcess(['status', '--project', 'prj_1'], { cwd: root, env: env(first) })
    ).json<Record<string, any>>();
    expect(building.live).toBeNull();
    expect(building.goingLive).toEqual({
      commit: 'ddddddd',
      buildId: 'bld_first',
      status: 'running',
    });
    expect(building.note).toContain('the first build of main (ddddddd) is building');
    expect(building.problems.map((p: { code: string }) => p.code)).not.toContain('build_failed');

    // Seconds after projects create there is no build yet: the text output still says it is on its
    // way and goes live without a release, not only "nothing live yet" (dogfood R7 #24).
    const before = server([], {
      current: null,
      live: {
        ...failed,
        headCommit: 'e'.repeat(40),
        build: null,
        problem: null,
        problemQuotesError: false,
      },
    });
    const waiting = await runInProcess(['status', '--project', 'prj_1', '--no-json'], {
      cwd: root,
      env: env(before),
    });
    expect(waiting.stdout).toContain('nothing yet: the first build (eeeeeee) has not started yet');
    expect(waiting.stdout).toContain('goes live without a release');
    expect(waiting.stdout).not.toContain('nothing live yet');
  });

  test('lists the branch previews: ready to run, also after a push that changes nothing, or building', async () => {
    const preview = (branch: string, head: string, built: string, previewed: boolean) => ({
      branch,
      headCommit: head.repeat(40),
      build: {
        id: `bld_${branch}`,
        status: previewed ? 'succeeded' : 'running',
        commitSha: built.repeat(40),
      },
      previewed,
      waitingForSlot: false,
      problem: null,
      problemQuotesError: false,
      updatedAt: '2026-12-03T22:00:00Z',
      workflows: [{ id: 'wf_p1xxxxxxxxxxxxxxxxxxx', name: 'payment-review' }],
      agents: ['letter-writer'],
    });
    const s = server([], {
      previews: [
        preview('fix-rates', 'd', 'd', true),
        // Its newest commit changes no project file, so there is nothing to build.
        preview('empty-commit', 'f', 'b', true),
        preview('new-rule', 'e', 'e', false),
      ],
    });
    const { root } = project();
    const doc = (
      await runInProcess(['status', '--project', 'prj_1'], {
        cwd: root,
        env: { EIGENPAL_API_KEY: KEY, EIGENPAL_BASE_URL: s.url.origin },
      })
    ).json<Record<string, any>>();
    expect(doc.previews).toEqual([
      {
        branch: 'fix-rates',
        commit: 'ddddddd',
        state: 'ready',
        automations: ['payment-review', 'letter-writer'],
        problem: null,
      },
      {
        branch: 'empty-commit',
        commit: 'fffffff',
        state: 'ready',
        automations: ['payment-review', 'letter-writer'],
        problem: null,
      },
      {
        branch: 'new-rule',
        commit: 'eeeeeee',
        state: 'building',
        automations: ['payment-review', 'letter-writer'],
        problem: null,
      },
    ]);
  });

  test('says what the builds of production and of the branch here warned about', async () => {
    const build = (sha: string, warnings?: string[]) => ({
      id: `bld_${sha}`,
      status: 'succeeded',
      commitSha: sha.repeat(40),
      ...(warnings ? { warnings } : {}),
    });
    const preview = (branch: string, sha: string) => ({
      branch,
      headCommit: sha.repeat(40),
      build: build(sha, [`warning of ${branch}`]),
      previewed: true,
      waitingForSlot: false,
      problem: null,
    });
    const { root } = project();
    Bun.spawnSync(['git', 'switch', '-q', '-c', 'fix-rates'], { cwd: root });
    const read = async (live: Record<string, unknown>) => {
      const s = server([], {
        live: { branch: 'main', headCommit: 'a'.repeat(40), build: live, live: true },
        previews: [preview('fix-rates', 'd'), preview('of-a-colleague', 'e')],
      });
      const r = await runInProcess(['status', '--project', 'prj_1'], {
        cwd: root,
        env: { EIGENPAL_API_KEY: KEY, EIGENPAL_BASE_URL: s.url.origin },
      });
      return r
        .json<{ warnings?: Array<{ code: string; message: string }> }>()
        .warnings?.filter((item) => item.code === 'build_warning')
        .map((item) => item.message);
    };
    expect(await read(build('a', ['one', 'two']))).toEqual([
      'Build of aaaaaaa: one',
      'Build of aaaaaaa: two',
      'Build of ddddddd: warning of fix-rates',
    ]);
    // An older server says nothing about a build's warnings.
    expect(await read(build('a'))).toEqual(['Build of ddddddd: warning of fix-rates']);
  });

  test('signed out: auth is null, exit 0, and the problem says how to sign in', async () => {
    const { root } = project();
    const r = await runInProcess(['status'], { cwd: root, env: signedOut });
    expect(r.exitCode).toBe(0);
    const doc = r.json<Record<string, any>>();
    expect(doc).toMatchObject({
      auth: null,
      project: null,
      live: null,
      environments: [],
      projects: null,
    });
    expect(doc.local).toMatchObject({ branch: 'main', uncommitted: 0, unpushed: 0 });
    expect(doc.problems[0]).toMatchObject({ code: 'not_signed_in' });
    expect(doc.problems.map((p: { code: string }) => p.code)).toContain('not_linked');
  });

  test('signed out in a linked clone: what is live is not known, never "nothing live yet"', async () => {
    const { root } = project();
    link(root, 'https://studio.example.test');
    const r = await runInProcess(['status', '--no-json'], { cwd: root, env: signedOut });
    expect(r.stdout).toMatch(/^Live +not known, see below$/m);
    expect(r.stdout + r.stderr).toContain(
      'eigenpal auth login --base-url https://studio.example.test'
    );
  });

  test('an unreachable server: reachable false, exit 1', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'eigenpal-p-out-'));
    dirs.push(cwd);
    const r = await runInProcess(['status'], {
      cwd,
      env: { EIGENPAL_API_KEY: KEY, EIGENPAL_BASE_URL: 'http://127.0.0.1:9' },
    });
    expect(r.exitCode).toBe(1);
    expect(r.json()).toMatchObject({ server: { reachable: false }, auth: null });
  });
});

describe('eigenpal dev', () => {
  test('needs a project folder (exit 5) and a sign-in (exit 4)', async () => {
    const outside = await runInProcess(['dev'], { cwd: tmpdir(), env: signedOut });
    expect(outside.exitCode).toBe(5);
    const { root } = project();
    const r = await runInProcess(['dev'], { cwd: root, env: signedOut });
    expect(r.exitCode).toBe(4);
  });

  test('in a clone linked to no project it says to link it, not the server error', async () => {
    const { root } = project();
    const s = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(request): Response {
        const url = new URL(request.url);
        if (url.pathname.endsWith('/v1/auth/check'))
          return Response.json({
            ok: true,
            keyId: 'key_1',
            organizationSlug: 'finance',
            project: null,
          });
        if (url.pathname.endsWith('/v1/projects')) return Response.json({ data: [] });
        return Response.json(
          { code: 'bad_request', message: 'Name a project. Pass project=<slug>.' },
          { status: 400 }
        );
      },
    });
    servers.push(s);
    const r = await runInProcess(['dev', '--no-open'], {
      cwd: root,
      env: { EIGENPAL_API_KEY: KEY, EIGENPAL_BASE_URL: s.url.origin, NO_COLOR: '1' },
    });
    expect(r.exitCode).toBe(2);
    const error = r.json<{ error: { code: string; message: string; next: string[] } }>().error;
    expect(error.code).toBe('project_required');
    expect(error.message).toStartWith('This folder is not linked to a project');
    expect(error.next).toContain('eigenpal link');
  });

  test.each([
    ['SIGINT', 'answers'],
    ['SIGTERM', 'answers'],
    ['SIGINT', 'hangs'],
    ['SIGINT', 'hangs on an update'],
  ] as const)(
    'stopped by %s while the server %s it closes its session, then exits 130',
    async (signal, server) => {
      const { root } = project();
      rmSync(join(root, 'payments'), { recursive: true });
      mkdirSync(join(root, 'orders'));
      const closed: string[] = [];
      let saving: ReturnType<typeof setInterval> | undefined;
      const s = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch(request): Response | Promise<Response> {
          const { pathname } = new URL(request.url);
          if (request.method === 'DELETE') {
            closed.push(pathname);
            if (server === 'hangs') return new Promise(() => {});
          }
          if (request.method === 'PATCH') {
            clearInterval(saving);
            child.kill(signal);
            return new Promise(() => {});
          }
          return Response.json(pathname.endsWith('/dev-sessions') ? { id: 'dev_1' } : { data: [] });
        },
      });
      servers.push(s);
      link(root, s.url.origin);
      const child = Bun.spawn(['bun', join(import.meta.dir, '../../cli.ts'), 'dev', '--no-open'], {
        cwd: root,
        env: { ...process.env, EIGENPAL_API_KEY: KEY, EIGENPAL_BASE_URL: s.url.origin },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      let out = '';
      const decoder = new TextDecoder();
      for await (const chunk of child.stdout) {
        const before = out;
        out += decoder.decode(chunk);
        if (!out.includes('"ready"') || before.includes('"ready"')) continue;
        if (server !== 'hangs on an update') child.kill(signal);
        else {
          // A save makes the session send its automations, and the stop comes while that request is open.
          // Saved again each second: the folder is watched only a moment after the ready line.
          let saves = 0;
          saving = setInterval(
            () => writeFileSync(join(root, 'orders/workflow.ts'), `export default ${saves++};\n`),
            1000
          );
        }
      }
      expect({ code: await child.exited, closed }).toEqual({
        code: 130,
        closed: ['/api/dev-sessions/dev_1'],
      });
      expect(out).toContain('"stopped"');
    },
    20_000
  );

  test('--no-json writes for a person without a terminal too', async () => {
    const { root } = project();
    const s = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(request): Response {
        if (new URL(request.url).pathname.endsWith('/v1/auth/check'))
          return Response.json({
            ok: true,
            keyId: 'key_1',
            organizationSlug: 'finance',
            project: { id: 'prj_1', slug: 'finance' },
          });
        // No draft and no session: the command ends after it said that it builds.
        return Response.json({ code: 'forbidden', message: 'No drafts here.' }, { status: 403 });
      },
    });
    servers.push(s);
    const dev = (...flags: string[]) =>
      runInProcess(['dev', '--no-open', ...flags], {
        cwd: root,
        env: { EIGENPAL_API_KEY: KEY, EIGENPAL_BASE_URL: s.url.origin, NO_COLOR: '1' },
      });
    expect((await dev('--no-json')).stderr).toMatch(/^Building \d+ automations/m);
    expect((await dev()).stderr).not.toContain('Building');
  });
});

describe('status ahead of live', () => {
  test('counts only the commits that touch this project folder', async () => {
    const { localState } = await import('./status');
    const repo = mkdtempSync(join(tmpdir(), 'eigenpal-ahead-'));
    const sh = (...args: string[]) =>
      spawnSync('git', args, { cwd: repo, encoding: 'utf8' }).stdout.trim();
    sh('init', '-q', '-b', 'main');
    sh('config', 'user.email', 'test@example.test');
    sh('config', 'user.name', 'Test');
    mkdirSync(join(repo, 'finance-ops'));
    mkdirSync(join(repo, 'claims'));
    writeFileSync(join(repo, 'finance-ops/a.ts'), '1');
    writeFileSync(join(repo, 'claims/a.ts'), '1');
    sh('add', '.');
    sh('commit', '-q', '-m', 'live');
    const live = sh('rev-parse', 'HEAD');
    for (const [file, n] of [
      ['claims/a.ts', '2'],
      ['finance-ops/a.ts', '2'],
      ['claims/a.ts', '3'],
    ]) {
      writeFileSync(join(repo, file!), n!);
      sh('commit', '-q', '-am', `change ${file}`);
    }
    try {
      // Three commits on the branch since live, one of them in finance-ops/.
      expect(localState(join(repo, 'finance-ops'), live).aheadOfLive).toBe(1);
      expect(localState(repo, live).aheadOfLive).toBe(3);
      // F11: a boolean about this project's folder only.
      expect(localState(join(repo, 'finance-ops'), live).differsFromLive).toBe(true);
      // Only commits in another project's folder: finance-ops is what is live, and status says so.
      sh('checkout', '-q', '--detach', live);
      writeFileSync(join(repo, 'claims/a.ts'), '9');
      sh('commit', '-q', '-am', 'claims only');
      const state = localState(join(repo, 'finance-ops'), live);
      expect(state).toMatchObject({ aheadOfLive: 0, behindLive: 0 });
      expect(state.differsFromLive).toBe(false);
      expect(state.otherFoldersDiffer).toBe(true);
      expect(localState(join(repo, 'finance-ops'), sh('rev-parse', 'HEAD'))).toMatchObject({
        differsFromLive: false,
        otherFoldersDiffer: false,
      });
      // Behind live in this folder: it differs too.
      sh('checkout', '-q', 'main');
      const tip = sh('rev-parse', 'HEAD');
      sh('checkout', '-q', '--detach', live);
      expect(localState(join(repo, 'finance-ops'), tip).differsFromLive).toBe(true);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test('a branch a release squash-merged holds the live files: not ahead, not behind, not other projects', async () => {
    // Dogfood R4 #26: aheadOfLive 4, behindLive 1 and "differs only in other folders" with an empty diff.
    const { localState } = await import('./status');
    const repo = mkdtempSync(join(tmpdir(), 'eigenpal-squash-'));
    const sh = (...args: string[]) =>
      spawnSync('git', args, { cwd: repo, encoding: 'utf8' }).stdout.trim();
    sh('init', '-q', '-b', 'main');
    sh('config', 'user.email', 'test@example.test');
    sh('config', 'user.name', 'Test');
    writeFileSync(join(repo, 'a.ts'), '1');
    sh('add', '.');
    sh('commit', '-q', '-m', 'first');
    sh('checkout', '-q', '-b', 'feature');
    for (const n of ['2', '3']) {
      writeFileSync(join(repo, 'a.ts'), n);
      sh('commit', '-q', '-am', `change ${n}`);
    }
    sh('checkout', '-q', 'main');
    sh('merge', '-q', '--squash', 'feature');
    sh('commit', '-q', '-m', 'release (squash)');
    const live = sh('rev-parse', 'HEAD');
    sh('checkout', '-q', 'feature');
    try {
      const state = localState(repo, live);
      expect(state).toMatchObject({ aheadOfLive: 0, behindLive: 0, differsFromLive: false });
      expect(state.otherFoldersDiffer).toBe(false);
      expect(state.sameFilesAsLive).toBe(true);
      expect(state.mergedIntoLive).toBe(false);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test('a branch a release landed with a merge commit is told it is in the live history, not squashed', async () => {
    // Dogfood R10 E3: the note said "reached main as one squash merge ... start from main" while the
    // live commit was a merge commit holding the branch head, and the release said to go on from it.
    const { localState } = await import('./status');
    const repo = mkdtempSync(join(tmpdir(), 'eigenpal-merge-'));
    const sh = (...args: string[]) =>
      spawnSync('git', args, { cwd: repo, encoding: 'utf8' }).stdout.trim();
    sh('init', '-q', '-b', 'main');
    sh('config', 'user.email', 'test@example.test');
    sh('config', 'user.name', 'Test');
    writeFileSync(join(repo, 'a.ts'), '1');
    sh('add', '.');
    sh('commit', '-q', '-m', 'first');
    sh('checkout', '-q', '-b', 'feature');
    writeFileSync(join(repo, 'a.ts'), '2');
    sh('commit', '-q', '-am', 'change');
    sh('checkout', '-q', 'main');
    sh('merge', '-q', '--no-ff', '--no-edit', 'feature');
    const live = sh('rev-parse', 'HEAD');
    sh('checkout', '-q', 'feature');
    try {
      const state = localState(repo, live);
      expect(state).toMatchObject({ aheadOfLive: 0, differsFromLive: false });
      expect(state.sameFilesAsLive).toBe(true);
      expect(state.mergedIntoLive).toBe(true);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
