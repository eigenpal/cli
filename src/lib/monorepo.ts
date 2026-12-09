/**
 * Files of the EigenPal monorepo, for when the CLI runs from its own sources
 * (its tests, `bun src/cli.ts`): the SDK sources and the workspace's
 * TypeScript stand in for packages a scratch project has not installed.
 *
 * The published CLI is one bundle (`dist/cli.js`), so this module's path never
 * ends in `packages/cli/src/lib/monorepo.ts` there and nothing resolves: no
 * folder above an installed CLI is ever taken for the monorepo. A test that
 * bundles CLI code itself names the root with `EIGENPAL_DEV_MONOREPO_ROOT`.
 */
import { existsSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from '../env';

const here = fileURLToPath(import.meta.url);
const FROM_SOURCE = here.endsWith(['', 'packages', 'cli', 'src', 'lib', 'monorepo.ts'].join(sep));
const ROOT = FROM_SOURCE
  ? resolve(dirname(here), '..', '..', '..', '..')
  : env.EIGENPAL_DEV_MONOREPO_ROOT;

/** A monorepo path (relative to its root) when the CLI runs from source and the file exists. */
export function monorepoFile(path: string): string | undefined {
  if (!ROOT) return undefined;
  const file = join(ROOT, path);
  return existsSync(file) ? file : undefined;
}

/** The SDK's sources, the stand-in for `@eigenpal/automations`. */
export const monorepoSdk = (): string | undefined =>
  monorepoFile('packages/automations/src/index.ts');
