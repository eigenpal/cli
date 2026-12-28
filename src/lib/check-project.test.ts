import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkProject, packageScriptCommand, runPackageScript } from './check-project';
import { loadRepo } from './local-automations';

// `eigenpal check --tests` runs the project's own scripts. A Node-only user has
// no bun, so a project without a bun lockfile must run them through npm.

const dirs: string[] = [];
const originalPath = process.env.PATH;
afterEach(() => {
  process.env.PATH = originalPath;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function project(lockfile: string) {
  const root = mkdtempSync(join(tmpdir(), 'eigenpal-check-scripts-'));
  dirs.push(root);
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({
      name: 'scripts-fixture',
      private: true,
      scripts: { test: `node -e "require('fs').writeFileSync('ran.txt', 'ok')"` },
    })
  );
  writeFileSync(join(root, lockfile), lockfile.endsWith('.json') ? '{}' : '');
  return root;
}

describe('project scripts', () => {
  test('use bun only when the project has a bun lockfile', () => {
    expect(packageScriptCommand(project('bun.lock'), 'test')[0]).toBe('bun');
    expect(packageScriptCommand(project('bun.lockb'), 'test')[0]).toBe('bun');
    expect(packageScriptCommand(project('package-lock.json'), 'test')[0]).toMatch(/^npm/);
  });

  const npm = Bun.which('npm');
  const node = Bun.which('node');
  const nodeOnlyPath =
    npm && node ? [...new Set([dirname(npm), dirname(node), '/usr/bin', '/bin'])].join(':') : '';
  const runnable = Boolean(nodeOnlyPath) && !Bun.which('bun', { PATH: nodeOnlyPath });
  test.skipIf(!runnable)('run through npm with no bun on PATH', () => {
    const root = project('package-lock.json');
    process.env.PATH = nodeOnlyPath;

    const result = runPackageScript(root, 'test');

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(existsSync(join(root, 'ran.txt'))).toBe(true);
    expect(readFileSync(join(root, 'ran.txt'), 'utf8')).toBe('ok');
  });
});

// An agent imports code and resources from anywhere in the project, as a workflow does: shared code in
// `shared/` and a resource folder elsewhere. `eigenpal check` must not refuse either.
describe('agents', () => {
  test('an agent may import shared/ code and project files anywhere', async () => {
    const root = mkdtempSync(join(tmpdir(), 'eigenpal-check-agent-'));
    dirs.push(root);
    const write = (path: string, text: string) => {
      const file = join(root, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    };
    write('eigenpal.config.ts', 'export default {};\n');
    write('shared/report.ts', "export const report = 'Report the totals.';\n");
    write('policies/style.md', 'Two decimals.\n');
    // The types of imported project files are opt-in (a tsconfig.json lists `@eigenpal/automations/files`);
    // a project without one declares them itself.
    write(
      'files.d.ts',
      "declare module '*.md' {\n  const file: { readonly kind: 'file'; readonly path: string };\n  export default file;\n}\n"
    );
    write(
      'agents/analyst/agent.ts',
      "import { report } from '../../shared/report.ts';\nimport style from '../../policies/style.md';\nimport { createAgent } from '@eigenpal/automations';\nexport default createAgent({ instructions: [report, style] });\n"
    );
    const repo = await loadRepo(root);
    const { report } = await checkProject(repo!);
    expect(report.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(report.automations.find((a) => a.name === 'analyst')).toMatchObject({
      status: 'passed',
    });
  }, 60_000);
});

// The project is one bundle: an error a workflow throws while it loads must still say which file it is in.
describe('workflows', () => {
  test('a webhook option the SDK refuses is reported at its workflow and line', async () => {
    const root = mkdtempSync(join(tmpdir(), 'eigenpal-check-webhook-'));
    dirs.push(root);
    const workflow = (options: string) =>
      `import { createWorkflow } from '@eigenpal/automations';\nimport { z } from 'zod';\n\nexport default createWorkflow({\n  ${options}inputSchema: z.object({}),\n}).output(() => ({ done: true }));\n`;
    const files = {
      'eigenpal.config.ts': 'export default {};\n',
      'intake/workflow.ts': workflow(''),
      'orders/workflow.ts': workflow(
        "triggers: { webhook: { filter: { 'event.type': 'paid' } } }, "
      ),
    };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    const { report } = await checkProject((await loadRepo(root))!);
    expect(report.diagnostics.filter((d) => d.code === 'EP_BUNDLE')).toEqual([
      expect.objectContaining({
        file: 'orders/workflow.ts',
        line: 4,
        message: expect.stringContaining('triggers.webhook.filter.event.type'),
      }),
    ]);
  }, 60_000);
});

// b-haiku, 4 Dec 2026: `eigenpal check --fix` rewrote node_modules/@eigenpal/automations/AUTHORING.md. The local
// build ran the compiler's install (`npm ci`, which deletes node_modules first) when its own marker was missing,
// as after the author's own `npm install`. An install that matches the lockfile is kept; a changed lockfile (a
// pulled SDK bump, a new dependency) still reinstalls, so a check never passes on packages the server would not install.
describe('installed packages', () => {
  function installed() {
    const root = mkdtempSync(join(tmpdir(), 'eigenpal-check-install-'));
    dirs.push(root);
    const write = (path: string, text: string) => {
      const file = join(root, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    };
    const lock = (zod: string) =>
      JSON.stringify({
        name: 'install-fixture',
        lockfileVersion: 3,
        packages: {
          '': { name: 'install-fixture', dependencies: { zod: '^4.0.0' } },
          'node_modules/zod': { version: zod },
          'node_modules/fsevents': { version: '2.3.3', optional: true },
        },
      });
    write('eigenpal.config.ts', 'export default {};\n');
    write(
      'package.json',
      JSON.stringify({ name: 'install-fixture', private: true, dependencies: { zod: '^4.0.0' } })
    );
    write('package-lock.json', lock('4.0.0'));
    // What `npm install` leaves: the packages and npm's own record of them (no optional fsevents here).
    write('node_modules/zod/package.json', '{"name":"zod","version":"4.0.0"}\n');
    write(
      'node_modules/.package-lock.json',
      JSON.stringify({
        name: 'install-fixture',
        lockfileVersion: 3,
        packages: { 'node_modules/zod': { version: '4.0.0' } },
      })
    );
    write(
      'invoices/workflow.ts',
      [
        "import { createWorkflow } from '@eigenpal/automations';",
        "import { z } from 'zod';",
        '',
        'export default createWorkflow({',
        "  description: 'Echo the invoice.',",
        '  inputSchema: z.object({ id: z.string() }),',
        '  outputSchema: z.object({ id: z.string() }),',
        '}).output(({ input }) => ({ id: input.id }));',
        '',
      ].join('\n')
    );
    // A fake npm that records that it ran.
    const bin = join(root, '.bin');
    write('.bin/npm', `#!/bin/sh\necho "$@" >> "${join(root, 'npm-ran.txt')}"\nexit 1\n`);
    Bun.spawnSync(['chmod', '+x', join(bin, 'npm')]);
    process.env.PATH = `${bin}:${originalPath}`;
    return { root, write, lock };
  }

  test('a check keeps the node_modules the author installed from this lockfile', async () => {
    const { root } = installed();
    await checkProject((await loadRepo(root))!);
    expect(existsSync(join(root, 'npm-ran.txt'))).toBe(false);
    expect(existsSync(join(root, 'node_modules/zod/package.json'))).toBe(true);
  });

  test('a check reinstalls when the lockfile changed since node_modules was installed', async () => {
    const { root, write, lock } = installed();
    write('package-lock.json', lock('4.1.0'));
    await checkProject((await loadRepo(root))!);
    expect(readFileSync(join(root, 'npm-ran.txt'), 'utf8')).toStartWith('ci ');
  });
});

// The checks a report lists, and their order, are what `eigenpal check --json` prints: a guard for the
// one-function-per-check layout of `checkProject`.
test('two agents with one email address are refused, as the server refuses the build', async () => {
  const root = mkdtempSync(join(tmpdir(), 'eigenpal-check-email-'));
  dirs.push(root);
  writeFileSync(join(root, 'eigenpal.config.ts'), 'export default {};\n');
  for (const name of ['billing', 'triage']) {
    mkdirSync(join(root, name));
    writeFileSync(
      join(root, name, 'agent.ts'),
      `import { createAgent } from '@eigenpal/automations';
export default createAgent({
  triggers: { email: { aliases: [{ address: 'invoices', allowlist: ['*'] }] } },
  instructions: 'Answer.',
});
`
    );
  }
  const { report } = await checkProject((await loadRepo(root))!);
  expect(report.ok).toBe(false);
  expect(report.diagnostics).toEqual([
    {
      code: 'EP_EMAIL_ADDRESS_TAKEN',
      severity: 'error',
      message: 'The email address invoices is already used by the agent billing.',
      file: 'triage/agent.ts',
      line: 3,
      automation: 'triage',
    },
  ]);
}, 60_000);

test('workflows and agents cannot take the same address under different spellings', async () => {
  const root = mkdtempSync(join(tmpdir(), 'eigenpal-check-email-'));
  dirs.push(root);
  writeFileSync(join(root, 'eigenpal.config.ts'), 'export default {};\n');
  for (const [name, address] of [
    ['billing', 'invoices'],
    ['triage', 'Invoices@agent.eigenpal.com'],
  ] as const) {
    mkdirSync(join(root, name));
    writeFileSync(
      join(root, name, 'workflow.ts'),
      `import { createWorkflow, emailInputSchema } from '@eigenpal/automations';
export default createWorkflow({
  inputSchema: emailInputSchema,
  triggers: { email: { aliases: [{ address: '${address}', allowlist: ['*'] }] } },
}).output(({ input }) => ({ subject: input.email.subject }));
`
    );
  }
  mkdirSync(join(root, 'verification'));
  writeFileSync(
    join(root, 'verification', 'agent.ts'),
    `import { createAgent } from '@eigenpal/automations';
export default createAgent({
  triggers: { email: { aliases: [{ address: 'Invoices+team@agent.eigenpal.com', allowlist: ['*'] }] } },
});
`
  );
  const { report } = await checkProject((await loadRepo(root))!);
  expect(report.diagnostics).toContainEqual(
    expect.objectContaining({
      code: 'EP_EMAIL_ADDRESS_TAKEN',
      message: 'The email address invoices is already used by the workflow billing.',
      file: 'verification/agent.ts',
      line: 3,
    })
  );
  expect(report.diagnostics).toContainEqual(
    expect.objectContaining({
      code: 'EP_EMAIL_ADDRESS_TAKEN',
      message: 'The email address invoices is already used by the workflow billing.',
      file: 'triage/workflow.ts',
      line: 4,
    })
  );
}, 60_000);

describe('timeouts', () => {
  test("a step that may take longer than the whole run is a warning at the step's line", async () => {
    const root = mkdtempSync(join(tmpdir(), 'eigenpal-check-timeout-'));
    dirs.push(root);
    const write = (name: string, options: string) => {
      const file = join(root, name, 'workflow.ts');
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(
        file,
        `import { createWorkflow, minutes, seconds } from '@eigenpal/automations';
import { z } from 'zod';

export default createWorkflow({ inputSchema: z.object({}), ${options} })
  .step({ id: 'quick', type: 'code', timeout: seconds(90), execute: () => 1 })
  .if({
    id: 'size',
    when: () => true,
    then: (flow) => flow.step({ id: 'slow', type: 'code', timeout: minutes(20), execute: () => 1 }),
  })
  .output(() => ({}));
`
      );
    };
    writeFileSync(join(root, 'eigenpal.config.ts'), 'export default {};\n');
    write('capped', 'timeout: minutes(5)');
    write('roomy', 'timeout: minutes(20)');
    write('each', 'stepTimeout: minutes(5)');
    const { report } = await checkProject((await loadRepo(root))!);
    expect(report.diagnostics).toEqual([
      {
        code: 'EP_STEP_TIMEOUT_OVER_RUN',
        severity: 'warning',
        file: 'capped/workflow.ts',
        line: 9,
        message:
          'Step "slow" may take 20 min, but the workflow\'s timeout stops the whole run after 5 min.',
      },
    ]);
    expect(report.ok).toBe(true);
  }, 60_000);
});

describe('a workflow that does not load', () => {
  test('is named with its file and line, for a wrong inputMapping and a missing import', async () => {
    const root = mkdtempSync(join(tmpdir(), 'eigenpal-check-load-'));
    dirs.push(root);
    const write = (name: string, field: string, imports = '') => {
      mkdirSync(join(root, name), { recursive: true });
      writeFileSync(
        join(root, name, 'workflow.ts'),
        `import { createWorkflow } from '@eigenpal/automations';
import { z } from 'zod';
${imports}
export default createWorkflow({
  inputSchema: z.object({ text: z.string() }),
  triggers: { webhook: { auth: ['bearer'], inputMapping: { text: '/text', ${field}: '/text' } } },
}).output(() => ({}));
`
      );
    };
    writeFileSync(join(root, 'eigenpal.config.ts'), 'export default {};\n');
    write('right', 'text');
    write('wrong', 'txt');
    const bundleErrors = async () =>
      (await checkProject((await loadRepo(root))!)).report.diagnostics.filter(
        ({ code }) => code === 'EP_BUNDLE'
      );
    expect(await bundleErrors()).toMatchObject([
      {
        severity: 'error',
        file: 'wrong/workflow.ts',
        line: 4,
        message: 'triggers.webhook.inputMapping.txt: the input has no field "txt".',
      },
    ]);
    write('wrong', 'text', "import './gone.ts';");
    expect(await bundleErrors()).toMatchObject([
      { file: 'wrong/workflow.ts', line: 3, message: 'Could not resolve "./gone.ts"' },
    ]);
  }, 60_000);
});

describe('report', () => {
  test('lists its checks in a fixed order', async () => {
    const root = mkdtempSync(join(tmpdir(), 'eigenpal-check-report-'));
    dirs.push(root);
    const write = (path: string, text: string) => {
      const file = join(root, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    };
    write('eigenpal.config.ts', 'export default {};\n');
    write(
      'workflows/echo/workflow.ts',
      [
        "import { createWorkflow } from '@eigenpal/automations';",
        "import { z } from 'zod';",
        '',
        'export default createWorkflow({',
        "  description: 'Echo the id.',",
        '  inputSchema: z.object({ id: z.string() }),',
        '  outputSchema: z.object({ id: z.string() }),',
        '}).output(({ input }) => ({ id: input.id }));',
        '',
      ].join('\n')
    );
    write(
      'agents/analyst/agent.ts',
      "import { createAgent } from '@eigenpal/automations';\nexport default createAgent({ instructions: 'Review.' });\n"
    );
    const { report } = await checkProject((await loadRepo(root))!, undefined, {
      tests: true,
      connected: true,
    });
    expect(report.checks.map(({ name, status, code }) => ({ name, status, code }))).toEqual([
      { name: 'typescript', status: 'passed', code: undefined },
      { name: 'test', status: 'skipped', code: 'tests_missing' },
      { name: 'bundle', status: 'passed', code: undefined },
      { name: 'workflow-dependencies', status: 'passed', code: undefined },
      { name: 'instance', status: 'skipped', code: undefined },
    ]);
    expect(report.automations.map(({ name, status }) => ({ name, status }))).toEqual([
      { name: 'echo', status: 'passed' },
      { name: 'analyst', status: 'passed' },
    ]);
    expect(report).toMatchObject({ ok: false, status: 'incomplete', scope: 'connected' });
  }, 60_000);
});
