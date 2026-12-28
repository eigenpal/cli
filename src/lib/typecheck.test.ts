import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { typecheckProject } from './typecheck';

// A project may have no tsconfig.json, like one made with an earlier starter: it is checked with the fallback config.

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const STEP = `import { step } from '@eigenpal/automations';\nimport { z } from 'zod';\n`;

/** A project with the SDK installed as npm has it: `exports` names types and an ES module, nothing for require. */
function project(files: Record<string, string>, installedIn = '.') {
  const root = mkdtempSync(join(tmpdir(), 'eigenpal-typecheck-'));
  dirs.push(root);
  const modules = join(installedIn, 'node_modules');
  const all: Record<string, string> = {
    'package.json': '{"type":"module"}',
    [join(modules, '@eigenpal/automations/package.json')]: JSON.stringify({
      name: '@eigenpal/automations',
      version: '1.0.0',
      type: 'module',
      exports: {
        '.': { types: './dist/index.d.ts', import: './dist/index.js' },
        './helpers': { types: './dist/helpers.d.ts', import: './dist/helpers.js' },
      },
    }),
    [join(modules, '@eigenpal/automations/dist/index.d.ts')]:
      `import type { z } from 'zod';\nexport declare function step<T>(schema: z.ZodType<T>, run: (input: T) => void): void;\n`,
    [join(modules, '@eigenpal/automations/dist/index.js')]: 'export function step() {}\n',
    [join(modules, '@eigenpal/automations/dist/helpers.d.ts')]: 'export declare const two: 2;\n',
    [join(modules, '@eigenpal/automations/dist/helpers.js')]: 'export const two = 2;\n',
    ...files,
  };
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  symlinkSync(
    dirname(createRequire(import.meta.url).resolve('zod/package.json')),
    join(root, modules, 'zod'),
    'dir'
  );
  return root;
}

describe('a project without tsconfig.json', () => {
  test('is checked with the SDK it installed', async () => {
    const root = project({
      'intake/workflow.ts': `${STEP}import { two } from '@eigenpal/automations/helpers';\nstep(z.object({ amount: z.number() }), ({ amount }) => void (amount * two));\n`,
    });
    expect(await typecheckProject(root)).toEqual({ ok: true, diagnostics: [] });
  }, 60_000);

  test('and its types count: an error is reported at its line', async () => {
    const root = project({
      'intake/workflow.ts': `${STEP}step(z.object({ amount: z.number() }), ({ amount }) => void amount.trim());\n`,
    });
    expect(await typecheckProject(root)).toMatchObject({
      ok: false,
      diagnostics: [{ code: 'TS2339', file: 'intake/workflow.ts', line: 3 }],
    });
  }, 60_000);

  test('finds packages installed in a folder above it', async () => {
    const root = project({
      'apps/billing/package.json': '{"type":"module"}',
      'apps/billing/workflow.ts': `${STEP}step(z.string(), (text) => void text.trim());\n`,
    });
    expect(await typecheckProject(join(root, 'apps/billing'))).toEqual({
      ok: true,
      diagnostics: [],
    });
  }, 60_000);

  test('leaves installed packages out when Git does not ignore them', async () => {
    const root = project({
      'workflow.ts': `${STEP}step(z.string(), (text) => void text.trim());\n`,
      'node_modules/other/src/benchmark.ts': `import 'not-installed';\n`,
    });
    spawnSync('git', ['init', '-q'], { cwd: root });
    expect(await typecheckProject(root)).toEqual({ ok: true, diagnostics: [] });
  }, 60_000);

  test("uses the project's zod, not the CLI's", async () => {
    const root = project({
      'workflow.ts': `import { z } from 'zod';\nz.onlyInThisProject();\n`,
    });
    rmSync(join(root, 'node_modules/zod'), { recursive: true });
    mkdirSync(join(root, 'node_modules/zod'));
    writeFileSync(
      join(root, 'node_modules/zod/package.json'),
      '{"name":"zod","version":"4.9.9","type":"module","types":"./index.d.ts","main":"./index.js"}'
    );
    writeFileSync(
      join(root, 'node_modules/zod/index.d.ts'),
      'export declare const z: { onlyInThisProject(): void };\nexport declare namespace z { type ZodType<T> = { type: T } }\n'
    );
    expect(await typecheckProject(root)).toEqual({ ok: true, diagnostics: [] });
  }, 60_000);
});
