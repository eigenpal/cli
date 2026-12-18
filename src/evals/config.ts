import { definitionOfEntry, DOCUMENT_ENTRIES, isDefinitionSource } from '@eigenpal/types';
import { readFile } from 'node:fs/promises';
import { relative } from 'node:path';
import type { Plugin } from 'vite';

/**
 * Name the project's automations for `createEvalTest`: a `workflow.ts`, `agent.ts`, `parser.ts` or
 * `extractor.ts` imported in a Vitest test is tagged with its name, as discovery names it
 * (`sales/triage/agent.ts` is `triage`). A helper file that only shares such a name is left alone.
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
      const automation = definitionOfEntry(projectPath(id));
      if (!automation) return;
      const { documentKind } = automation;
      if (
        documentKind &&
        !isDefinitionSource(await readFile(id, 'utf8'), DOCUMENT_ENTRIES[documentKind].create)
      )
        return;
      const source = JSON.stringify(id + suffix);
      return `import definition from ${source};\nexport * from ${source};\nexport default Object.freeze({ ...definition, __eigenpalName: ${JSON.stringify(automation.name)} });`;
    },
  };
}
