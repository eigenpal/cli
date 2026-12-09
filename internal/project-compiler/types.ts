/**
 * `eigenpal check --fix` (and `eigenpal dev`) write `eigenpal-env.d.ts`, so that `workflow: 'vendor-check'` and `agent: 'researcher'` are
 * as typed as imports (spec B.4). One line per workflow and agent of the project, wherever its folder is.
 */
import type { AutomationKind } from '@eigenpal/types';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { discoverProject } from './discover';

export const ENV_TYPES_FILE = 'eigenpal-env.d.ts';

const bindingOf = (prefix: string, name: string, i: number) =>
  `${prefix}${name.replace(/[^A-Za-z0-9]+(.)?/g, (_m, c: string | undefined) => (c ? c.toUpperCase() : '')).replace(/^\d/, '_$&')}${i}`;

/** The text of `eigenpal-env.d.ts` for a project. `sdk` is the module to augment. */
export function projectEnvTypes(root: string, sdk = '@eigenpal/automations'): string {
  const found = discoverProject(root).automations.sort((x, y) => x.name.localeCompare(y.name));
  const of = (kind: AutomationKind, prefix: string) =>
    found
      .filter((x) => x.kind === kind)
      .map((x, i) => ({ key: x.name, name: bindingOf(prefix, x.name, i), path: `./${x.entry}` }));
  const w = of('workflow', 'w_');
  const a = of('agent', 'a_');
  const entry = (x: { key: string; name: string }) =>
    `    ${JSON.stringify(x.key)}: typeof ${x.name};`;
  return [
    '// Written by `eigenpal check --fix` (and by `eigenpal dev` when a workflow.ts or agent.ts appears or goes).',
    "// One line per workflow and per agent, so that `workflow: 'vendor-check'` is as typed as an import. Do not edit.",
    ...[...w, ...a].map((x) => `import type ${x.name} from '${x.path}';`),
    '',
    `declare module '${sdk}' {`,
    '  interface Workflows {',
    ...w.map(entry),
    '  }',
    '  interface Agents {',
    ...a.map(entry),
    '  }',
    '}',
    '',
    'export {};',
    '',
  ].join('\n');
}

/**
 * The declarations of an `eigenpal-env.d.ts` without its formatting: quotes, whitespace and
 * semicolons. A project formatter may restyle the file (single quotes, unquoted keys); that is
 * the same file, and rewriting it would leave the working tree dirty.
 */
function envTypesShape(text: string): string {
  return text.replace(/["'\s;,]/g, '');
}

/** Write `eigenpal-env.d.ts` when its declarations changed (a restyle by a formatter is no change). */
export function writeProjectEnvTypes(
  root: string,
  sdk?: string
): { path: string; changed: boolean } {
  const path = join(root, ENV_TYPES_FILE);
  const text = projectEnvTypes(root, sdk);
  const changed =
    !existsSync(path) || envTypesShape(readFileSync(path, 'utf8')) !== envTypesShape(text);
  if (changed) writeFileSync(path, text);
  return { path, changed };
}
