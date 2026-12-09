/**
 * Type checking with the project's own TypeScript, through the shared
 * compiler (`typecheck` in @eigenpal/project-compiler, the same arguments and
 * output reading as the server build). `eigenpal check` checks the whole
 * project.
 */
import {
  fallbackTsconfig,
  typecheck,
  TYPESCRIPT_FILE,
  type TypeDiagnostic,
} from '@eigenpal/project-compiler';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { monorepoFile, monorepoSdk } from './monorepo';
import { listRepoFiles } from './repo';
import { compilerEnv } from './workflow-source';

/** The tsc to run: the project's, else the monorepo's (tests), else the CLI's own; none when absent. */
function compilerFor(root: string): string | undefined {
  const project = join(root, 'node_modules/typescript/bin/tsc');
  if (existsSync(project)) return project;
  const workspace = monorepoFile('node_modules/typescript/bin/tsc');
  if (workspace) return workspace;
  try {
    const own = createRequire(import.meta.url).resolve('typescript/package.json');
    return join(dirname(own), 'bin/tsc');
  } catch {
    return undefined;
  }
}

/** `@eigenpal/automations` and zod for a project that has no tsconfig.json of its own. */
function fallbackPaths(root: string): Record<string, string[]> {
  const paths: Record<string, string[]> = {};
  const sdk = existsSync(join(root, 'node_modules/@eigenpal/automations/package.json'))
    ? createRequire(join(root, 'package.json')).resolve('@eigenpal/automations')
    : monorepoSdk();
  if (sdk) {
    const types = sdk.replace(/\.js$/, '.d.ts');
    paths['@eigenpal/automations'] = [sdk.endsWith('.js') && existsSync(types) ? types : sdk];
  }
  try {
    paths.zod = [dirname(createRequire(import.meta.url).resolve('zod/package.json'))];
  } catch {
    // The project's own zod, if it has one.
  }
  return paths;
}

/**
 * Type check the project at `root`: with its tsconfig.json, or, without one
 * (or when `files` names what to check), with the shared fallback config over
 * its TypeScript files. Diagnostics name files relative to `root`. Null when
 * no TypeScript compiler is available at all.
 */
export async function typecheckProject(
  root: string,
  options: { files?: string[] } = {}
): Promise<{ ok: boolean; diagnostics: TypeDiagnostic[] } | null> {
  const compiler = compilerFor(root);
  if (!compiler) return null;
  const scratch = await mkdtemp(join(tmpdir(), 'eigenpal-check-'));
  try {
    let tsconfig = join(root, 'tsconfig.json');
    const ownTsconfig = existsSync(tsconfig);
    if (options.files || !ownTsconfig) {
      tsconfig = join(scratch, 'tsconfig.json');
      const files = (options.files ?? (await listRepoFiles(root))).filter((path) =>
        TYPESCRIPT_FILE.test(path)
      );
      await writeFile(
        tsconfig,
        fallbackTsconfig(
          // The SDK's declarations of imported project files (`@eigenpal/automations/files`) are opt-in:
          // a project lists them in its tsconfig.json, so they never clash with its own `declare module`.
          files.map((file) => join(root, file)),
          fallbackPaths(root)
        )
      );
    }
    const result = await typecheck({
      tsconfig,
      root,
      run: (args) => {
        const ran = spawnSync(process.execPath, [compiler, ...args], {
          cwd: root,
          encoding: 'utf8',
          timeout: 120_000,
          maxBuffer: 8 * 1024 * 1024,
          env: compilerEnv(),
        });
        return {
          status: ran.status,
          output: [ran.stdout, ran.stderr].filter(Boolean).join('\n'),
          error: ran.error,
        };
      },
    });
    return (
      result && {
        ...result,
        diagnostics: result.diagnostics.map((d) => withFileTypesHint(d, ownTsconfig)),
      }
    );
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** An import of a project file TypeScript does not know: the project's tsconfig.json lacks the file types. */
const UNTYPED_FILE_IMPORT = /^Cannot find module '[^']+\.(docx|xlsx|pdf|md|txt|csv)'/i;

/**
 * The fix for an untyped file import, next to TypeScript's message: the line to add to the project's
 * tsconfig.json, or, when it has none (`hasTsconfig` false), the tsconfig.json to create.
 */
export function withFileTypesHint(diagnostic: TypeDiagnostic, hasTsconfig = true): TypeDiagnostic {
  if (diagnostic.code !== 'TS2307' || !UNTYPED_FILE_IMPORT.test(diagnostic.message))
    return diagnostic;
  const fix = hasTsconfig
    ? 'Add "@eigenpal/automations/files" to "types" in tsconfig.json so TypeScript knows imported files.'
    : 'The project has no tsconfig.json: create one with { "compilerOptions": { "types": ["@eigenpal/automations/files"] } } so TypeScript knows imported files (https://docs.eigenpal.com/sdks/automations/files).';
  return { ...diagnostic, message: `${diagnostic.message} ${fix}` };
}
