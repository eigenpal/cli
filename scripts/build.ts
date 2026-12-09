/**
 * Build the published CLI into dist/: the `eigenpal` binary, its templates,
 * skill and docs bundle, and the `@eigenpal/cli/vitest` and
 * `@eigenpal/cli/vitest/config` entry points with their declarations.
 *
 *   bun scripts/build.ts
 *
 * esbuild stays external (a native binary, a runtime dependency); vitest and
 * vite are the user's own (peer dependencies). Ends with a smoke check that
 * the two library entry points load and export what their declarations say.
 */
import { $ } from 'bun';
import { cp, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const src = join(root, 'src');

async function bundle(
  entry: string,
  out: { outdir: string } | { outfile: string },
  external: string[]
) {
  const target = 'outdir' in out ? ['--outdir', out.outdir] : ['--outfile', out.outfile];
  const flags = external.flatMap((name) => ['--external', name]);
  await $`bun build ${join(src, entry)} ${target} --target node --format esm ${flags}`.cwd(root);
}

// The skill reference is generated from the monorepo's schemas; the public
// mirror (scripts/release/platform/sync-public-cli.ts) ships it generated and
// drops the script.
const scripts = (await Bun.file(join(root, 'package.json')).json()).scripts ?? {};
if (scripts['generate:skill']) await $`bun run generate:skill`.cwd(root);
await bundle('cli.ts', { outdir: dist }, ['esbuild']);
await rm(join(dist, 'templates'), { recursive: true, force: true });
await rm(join(dist, 'skill'), { recursive: true, force: true });
await cp(join(src, 'templates'), join(dist, 'templates'), { recursive: true });
await cp(join(src, 'skill'), join(dist, 'skill'), { recursive: true });
await cp(join(src, 'docs-bundle.json'), join(dist, 'docs-bundle.json'));

await bundle('evals/vitest.ts', { outfile: join(dist, 'vitest.js') }, ['esbuild', 'vitest']);
await bundle('evals/prepare.ts', { outfile: join(dist, 'eval-prepare.js') }, ['esbuild']);
await bundle('evals/config.ts', { outfile: join(dist, 'eval-config.js') }, ['esbuild', 'vite']);
// Declaration-only sources: copied as they are.
await cp(join(src, 'evals/api.d.ts'), join(dist, 'vitest.d.ts'));
await cp(join(src, 'evals/config.d.ts'), join(dist, 'eval-config.d.ts'));

// Smoke check: the library entry points load and export what they declare.
const vitest = await import(pathToFileURL(join(dist, 'vitest.js')).href);
const config = await import(pathToFileURL(join(dist, 'eval-config.js')).href);
for (const [file, module, name] of [
  ['vitest.js', vitest, 'createEvalTest'],
  ['eval-config.js', config, 'eigenpalEvals'],
] as const)
  if (typeof module[name] !== 'function') throw new Error(`dist/${file} does not export ${name}`);
console.log('✓ built dist/');
