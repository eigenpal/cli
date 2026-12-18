import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eigenpalEvals } from './config';

describe('eigenpalEvals', () => {
  test('names workflows and agents from their folder', async () => {
    const root = mkdtempSync(join(tmpdir(), 'eigenpal-evals-'));
    try {
      mkdirSync(join(root, 'sales/triage'), { recursive: true });
      writeFileSync(join(root, 'sales/triage/agent.ts'), 'export default {};');
      const plugin = eigenpalEvals() as unknown as {
        configResolved: (config: { root: string }) => void;
        load: (id: string) => Promise<string | undefined>;
      };
      plugin.configResolved({ root });
      const code = await plugin.load(join(root, 'sales/triage/agent.ts'));
      expect(code).toContain('__eigenpalName: "triage"');
      expect(await plugin.load(join(root, 'sales/triage/helper.ts'))).toBeUndefined();

      mkdirSync(join(root, 'invoice'));
      writeFileSync(
        join(root, 'invoice/extractor.ts'),
        "import { createExtractor } from '@eigenpal/automations';\nexport default createExtractor({});"
      );
      expect(await plugin.load(join(root, 'invoice/extractor.ts'))).toContain(
        '__eigenpalName: "invoice"'
      );
      // A helper that only shares the file name is not a parser.
      writeFileSync(join(root, 'sales/parser.ts'), 'export const parse = (text: string) => text;');
      expect(await plugin.load(join(root, 'sales/parser.ts'))).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
