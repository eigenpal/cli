import { automationOfEntry } from '@eigenpal/types';
import { readFile } from 'node:fs/promises';
import { relative } from 'node:path';
import type { Plugin } from 'vite';

/**
 * Name the project's workflows and agents for `createEvalTest`: a `workflow.ts` or `agent.ts` imported in a
 * Vitest test is tagged with its name, as discovery names it (`sales/triage/agent.ts` is `triage`).
 */
export function eigenpalEvals(): Plugin {
  const suffix = '?eigenpal-source';
  let root = process.cwd();
  const projectPath = (id: string) => relative(root, id).replaceAll('\\', '/');
  return {
    name: 'eigenpal-evals',
    enforce: 'pre',
    configResolved(config) {
      root = config.root;
    },
    async load(id) {
      if (id.endsWith(suffix)) return readFile(id.slice(0, -suffix.length), 'utf8');
      const automation = automationOfEntry(projectPath(id));
      if (!automation) return;
      const source = JSON.stringify(id + suffix);
      return `import definition from ${source};\nexport * from ${source};\nexport default Object.freeze({ ...definition, __eigenpalName: ${JSON.stringify(automation.name)} });`;
    },
  };
}
