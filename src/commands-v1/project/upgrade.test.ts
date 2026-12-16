/** `eigenpal upgrade` on a project written for SDK 1.0: it rewrites the source, `--dry-run` changes nothing. */
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInProcess } from '../../kernel/testing';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const WORKFLOW = `import { createWorkflow } from '@eigenpal/automations';
export default createWorkflow({
  name: 'invoices',
  timeout: 60_000,
  retry: 'automatic',
  inputSchema: { type: 'object' },
});
`;
const PACKAGE = '{\n  "dependencies": {\n    "@eigenpal/automations": "^1.0.19"\n  }\n}\n';

function project(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'eigenpal-upgrade-')));
  dirs.push(root);
  mkdirSync(join(root, 'invoices'));
  writeFileSync(join(root, 'eigenpal.config.ts'), 'export default {};\n');
  writeFileSync(join(root, 'package.json'), PACKAGE);
  writeFileSync(join(root, 'invoices/workflow.ts'), WORKFLOW);
  return root;
}

interface Doc {
  applied: boolean;
  changed: boolean;
  changes: string[];
  files: string[];
  next: string[];
}

test('--dry-run says what would change and writes nothing; the run rewrites; a second run is empty', async () => {
  const root = project();
  const dry = await runInProcess(['upgrade', '--dry-run'], { cwd: root });
  expect(dry.exitCode).toBe(0);
  expect(dry.json<Doc>()).toMatchObject({
    applied: false,
    changed: false,
    next: ['eigenpal upgrade'],
  });
  expect(dry.json<Doc>().files.sort()).toEqual(['invoices/workflow.ts', 'package.json']);
  expect(readFileSync(join(root, 'invoices/workflow.ts'), 'utf8')).toBe(WORKFLOW);

  const run = await runInProcess(['upgrade'], { cwd: root });
  expect(run.json<Doc>()).toMatchObject({ applied: true, changed: true });
  expect(run.json<Doc>().changes).toContain(
    'invoices/workflow.ts:4 createWorkflow: timeout -> stepTimeout'
  );
  const source = readFileSync(join(root, 'invoices/workflow.ts'), 'utf8');
  expect(source).toContain('stepTimeout: 60_000');
  expect(source).toContain('inputSchema: jsonSchema({ type');
  expect(readFileSync(join(root, 'package.json'), 'utf8')).toContain('^1.1.0');

  const again = await runInProcess(['upgrade'], { cwd: root });
  expect(again.json<Doc>()).toMatchObject({ changed: false, changes: [], files: [], next: [] });
});

test('a project already on SDK 1.1 is left alone; --from 1.0 rewrites its source', async () => {
  const root = project();
  writeFileSync(join(root, 'package.json'), PACKAGE.replace('^1.0.19', '^1.1.2'));
  const skipped = await runInProcess(['upgrade'], { cwd: root });
  expect(skipped.exitCode).toBe(0);
  expect(skipped.json<Doc & { skipped: string }>()).toMatchObject({ changed: false, files: [] });
  expect(skipped.json<{ skipped: string }>().skipped).toContain('--from 1.0');
  expect(readFileSync(join(root, 'invoices/workflow.ts'), 'utf8')).toBe(WORKFLOW);
  const forced = await runInProcess(['upgrade', '--from', '1.0'], { cwd: root });
  expect(forced.json<Doc>().files).toEqual(['invoices/workflow.ts']);
  expect(readFileSync(join(root, 'invoices/workflow.ts'), 'utf8')).toContain('stepTimeout');
});

test('outside a project it exits 5', async () => {
  const empty = realpathSync(mkdtempSync(join(tmpdir(), 'eigenpal-upgrade-')));
  dirs.push(empty);
  expect((await runInProcess(['upgrade'], { cwd: empty })).exitCode).toBe(5);
});
