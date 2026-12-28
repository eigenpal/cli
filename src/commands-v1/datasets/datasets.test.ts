/**
 * Lane D: `datasets add`, `datasets reviews *`, the dataset checks of `check` and the local dataset
 * of `eval`, against an in-process fake of the server shapes (S9 run example, today's dataset
 * review routes, the S7 draft dataset route this lane proposes).
 */
import type { DiscoveredAutomation } from '@eigenpal/types';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeServer, type FakeServer } from '../../kernel/testing';
import { ApiClient } from '../../lib/client';
import { checkDataset } from './check-dataset';
import {
  localDatasetForEval,
  MANIFEST_BYTES,
  MANIFEST_EXAMPLES,
  manifestParts,
} from './lib/eval-dataset';
import { createBody, parseNote } from './lib/reviews';

setDefaultTimeout(30_000);
type Obj = Record<string, unknown>;

let server: FakeServer;
const dirs: string[] = [];
const key = `test-${crypto.randomUUID()}`;
const on: FakeServer['on'] = (method, path, route) => server.on(method, path, route);
const calls = () => server.calls;

beforeAll(() => {
  server = fakeServer();
});
afterAll(() => {
  server.close();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => server.reset());

const baseUrl = () => server.url;
const git = (cwd: string, ...args: string[]) =>
  spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.test', ...args], {
    cwd,
    encoding: 'utf8',
  });
const ATTRIBUTES =
  '*/input/** filter=lfs diff=lfs merge=lfs -text\n*/expected/** filter=lfs diff=lfs merge=lfs -text\n';
const sha = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const pointer = (bytes: Uint8Array | string) =>
  `version https://git-lfs.github.com/spec/v1\noid sha256:${sha(bytes)}\nsize ${typeof bytes === 'string' ? Buffer.byteLength(bytes) : bytes.byteLength}\n`;

/** A project folder with one workflow automation (no build needed for these commands). */
function project(options: { git?: boolean } = {}): {
  root: string;
  automation: DiscoveredAutomation;
} {
  const root = mkdtempSync(join(tmpdir(), 'eigenpal-cli-d-'));
  dirs.push(root);
  writeFileSync(
    join(root, 'eigenpal.config.ts'),
    "import type { EigenPalConfig } from '@eigenpal/automations';\n\nexport default {} satisfies EigenPalConfig;\n"
  );
  mkdirSync(join(root, 'payments/payment-review/dataset'), { recursive: true });
  writeFileSync(join(root, 'payments/payment-review/workflow.ts'), 'export default {};\n');
  if (options.git !== false) git(root, 'init', '-q', '--initial-branch=main');
  return {
    root,
    automation: {
      name: 'payment-review',
      kind: 'workflow',
      dir: 'payments/payment-review',
      folder: 'payments',
    } as DiscoveredAutomation,
  };
}

function example(root: string, name: string, files: Record<string, string | Uint8Array>) {
  const dir = join(root, 'payments/payment-review/dataset', name);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

const INPUT_SCHEMA = {
  type: 'object',
  properties: {
    amount: { type: 'number' },
    document: { type: 'object', 'x-eigenpal-type': 'file' },
  },
  required: ['amount'],
};
const OUTPUT_SCHEMA = {
  type: 'object',
  properties: { route: { type: 'string', enum: ['accept', 'review'] } },
  required: ['route'],
};

async function check(root: string, automation: DiscoveredAutomation, lfsReady = true) {
  return checkDataset({
    root,
    automation,
    examples: ['good', 'bad.name', 'broken', 'refs', 'wrong', 'staged', 'pdf'].filter((n) =>
      existsSync(join(root, automation.dir, 'dataset', n))
    ),
    inputSchema: INPUT_SCHEMA,
    outputSchema: OUTPUT_SCHEMA,
    lfsReady,
  });
}

describe('dataset checks (eigenpal check)', () => {
  test('a valid example with an LFS pointer passes', async () => {
    const { root, automation } = project();
    writeFileSync(join(root, automation.dir, 'dataset/.gitattributes'), ATTRIBUTES);
    example(root, 'good', {
      'input.json': '{"amount":1,"document":{"$file":"input/document/a.pdf"}}\n',
      'expected.json': '{"route":"accept"}\n',
      'input/document/a.pdf': pointer('%PDF-1.4 a'),
    });
    git(root, 'add', '-A');
    expect(await check(root, automation)).toEqual([]);
  });

  test('names, JSON, references and schemas: errors, and expected only warns', async () => {
    const { root, automation } = project({ git: false });
    writeFileSync(join(root, automation.dir, 'dataset/.gitattributes'), ATTRIBUTES);
    example(root, 'bad.name', { 'input.json': '{}\n' });
    example(root, 'broken', { 'input.json': '{"amount": 1,,}\n' });
    example(root, 'refs', {
      'input.json': '{"amount":1,"document":{"$file":"input/document/missing.pdf"}}\n',
      'input/extra/b.pdf': pointer('b'),
    });
    example(root, 'wrong', {
      'input.json': '{"amount":"seven"}\n',
      'expected.json': '{"route":"maybe"}\n',
    });
    const found = await check(root, automation);
    const codes = found.map((d) => `${d.severity}:${d.code}:${d.file}`);
    expect(codes).toEqual(
      expect.arrayContaining([
        'error:dataset_example_name_invalid:payments/payment-review/dataset/bad.name',
        'error:dataset_json_invalid:payments/payment-review/dataset/broken/input.json',
        'error:dataset_file_ref_missing:payments/payment-review/dataset/refs/input/document/missing.pdf',
        'warning:dataset_file_unreferenced:payments/payment-review/dataset/refs/input/extra/b.pdf',
        'error:dataset_input_invalid:payments/payment-review/dataset/wrong/input.json',
        'warning:dataset_expected_mismatch:payments/payment-review/dataset/wrong/expected.json',
      ])
    );
    expect(found.length).toBe(6);
    for (const d of found) expect(typeof d.hint).toBe('string');
  });

  test('says that Git LFS is missing also for a dataset of 10,000 files', async () => {
    const { root, automation } = project();
    writeFileSync(join(root, automation.dir, 'dataset/.gitattributes'), ATTRIBUTES);
    // Together longer than what one command line holds.
    const files = Array.from(
      { length: 10_000 },
      (_, n) => [`input/document/${'scan-'.repeat(32)}${n}.pdf`, 'x'] as const
    );
    example(root, 'good', { 'input.json': '{"amount":1}\n', ...Object.fromEntries(files) });
    const codes = (await check(root, automation, false)).map((found) => found.code);
    expect(codes).toContain('git_lfs_missing');
  }, 60_000);

  test('a field only a judge grades (judgedOnly) may be left out of expected.json, but not given wrong', async () => {
    const { root, automation } = project({ git: false });
    example(root, 'good', {
      'input.json': '{"amount":1}\n',
      'expected.json': '{"route":"accept"}\n',
    });
    example(root, 'wrong', {
      'input.json': '{"amount":1}\n',
      'expected.json': '{"route":"accept","message":7}\n',
    });
    const outputSchema = {
      type: 'object',
      properties: { route: { type: 'string' }, message: { type: 'string' } },
      required: ['route', 'message'],
    };
    const run = (evaluation?: unknown) =>
      checkDataset({
        root,
        automation,
        examples: ['good', 'wrong'],
        inputSchema: INPUT_SCHEMA,
        outputSchema,
        evaluation,
        lfsReady: true,
      });
    const files = (found: Awaited<ReturnType<typeof run>>) =>
      found.filter((d) => d.code === 'dataset_expected_mismatch').map((d) => d.file);
    expect(files(await run()).sort()).toEqual([
      'payments/payment-review/dataset/good/expected.json',
      'payments/payment-review/dataset/wrong/expected.json',
    ]);
    // The warning itself names the way out for a field only a judge grades.
    const missing = (await run()).find((d) => d.file?.endsWith('good/expected.json'))!;
    expect(missing.message).toContain(
      "If only a judge grades 'message', name it in judgedOnly of that llmJudge (judgedOnly: ['message'])"
    );
    const judged = {
      evaluators: {
        tone: { kind: 'llm_judge', prompt: 'Is the message polite?', judgedOnly: ['message'] },
      },
      pass: { kind: 'callback' },
    };
    expect(files(await run(judged))).toEqual([
      'payments/payment-review/dataset/wrong/expected.json',
    ]);
  });

  test('judgedOnly covers nested fields in arrays, and names a path that is no output field', async () => {
    const { root, automation } = project({ git: false });
    example(root, 'issues', {
      'input.json': '{"amount":1}\n',
      'expected.json': '{"route":"accept","issues":[{"clause":"7.1"},{"clause":"9"}]}\n',
    });
    example(root, 'bad-quote', {
      'input.json': '{"amount":1}\n',
      'expected.json': '{"route":"accept","issues":[{"clause":"7.1","quote":3}]}\n',
    });
    const outputSchema = {
      type: 'object',
      properties: {
        route: { type: 'string' },
        message: { type: 'string' },
        issues: {
          type: 'array',
          items: {
            type: 'object',
            properties: { clause: { type: 'string' }, quote: { type: 'string' } },
            required: ['clause', 'quote'],
          },
        },
      },
      required: ['route', 'message', 'issues'],
    };
    const run = (judgedOnly: string[]) =>
      checkDataset({
        root,
        automation,
        examples: ['issues', 'bad-quote'],
        inputSchema: INPUT_SCHEMA,
        outputSchema,
        evaluation: {
          evaluators: { tone: { kind: 'llm_judge', prompt: 'Is it right?', judgedOnly } },
          pass: { kind: 'callback' },
        },
        lfsReady: true,
      });
    const messages = async (judgedOnly: string[]) =>
      (await run(judgedOnly))
        .filter((d) => d.code === 'dataset_expected_mismatch')
        .map((d) => `${String(d.file).split('/').at(-2)}: ${d.message}`);
    // `issues[].quote`, `issues.quote` and the whole `issues` array silence the missing quotes;
    // a quote that is given with the wrong type still warns.
    for (const judged of [
      ['message', 'issues[].quote'],
      ['message', 'issues.quote'],
      ['message', 'issues'],
    ])
      expect(await messages(judged)).toEqual([
        'bad-quote: expected.json does not fit the output schema of payment-review: issues[0].quote: expected string, got number.',
      ]);
    const named = (await messages(['email', 'issues[].quote'])).find((m) =>
      m.includes('message: field is required')
    );
    expect(named).toContain("judgedOnly names 'email', which is not a field of the output.");
    // Dogfood R7 #29: a missing field inside a list is suggested in the form judgedOnly takes.
    const missingQuote = (await messages(['message'])).find((m) => m.startsWith('issues:'));
    expect(missingQuote).toContain('issues[].quote: field is required');
    expect(missingQuote).toContain("judgedOnly: ['issues[].quote']");
    expect(missingQuote).not.toContain("'issues.quote'");
  });

  test('examples without expected.json are named when an exactDiff compares them', async () => {
    const { root, automation } = project({ git: false });
    for (const name of ['r-01', 'r-02', 'r-03'])
      example(root, name, {
        'input.json': '{"amount":1}\n',
        ...(name === 'r-02' ? { 'expected.json': '{"route":"accept"}\n' } : {}),
      });
    const run = async (kind: string) =>
      (
        await checkDataset({
          root,
          automation,
          examples: ['r-01', 'r-02', 'r-03'],
          inputSchema: INPUT_SCHEMA,
          outputSchema: { type: 'object', properties: { route: { type: 'string' } } },
          evaluation: { evaluators: { fields: { kind } }, pass: { kind: 'callback' } },
          lfsReady: true,
        })
      ).map((d) => `${d.severity} ${d.code}: ${d.message}`);
    expect(await run('exact_diff')).toEqual([
      'warning dataset_expected_missing: 2 examples have no expected.json (r-01, r-03): the exactDiff of payment-review has nothing to compare, so no eval can score them.',
    ]);
    // A judge can grade an output without an expected one.
    expect(await run('llm_judge')).toEqual([]);
  });

  // Dogfood, 4 Dec (c-haiku, b-sonnet): the warning repeated for every example (8 times per field), and it
  // told an automation with no llmJudge to use judgedOnly "of that llmJudge".
  test('a field every example leaves out is one warning, with advice that fits the evaluators', async () => {
    const { root, automation } = project({ git: false });
    for (const name of ['r-01', 'r-02', 'r-03'])
      example(root, name, {
        'input.json': '{"amount":1}\n',
        'expected.json': '{"route":"accept"}\n',
      });
    const outputSchema = {
      type: 'object',
      properties: { route: { type: 'string' }, reason: { type: 'string' } },
      required: ['route', 'reason'],
    };
    const run = async (evaluators: Record<string, unknown>) =>
      (
        await checkDataset({
          root,
          automation,
          examples: ['r-01', 'r-02', 'r-03'],
          inputSchema: INPUT_SCHEMA,
          outputSchema,
          evaluation: { evaluators, pass: { kind: 'callback' } },
          lfsReady: true,
        })
      ).filter((d) => d.code === 'dataset_expected_mismatch');
    const exactOnly = await run({ classification: { kind: 'exact_diff' } });
    expect(exactOnly).toHaveLength(1);
    expect(exactOnly[0]!.message).toContain(
      'expected.json of 3 examples (r-01, r-02, r-03) does not fit the output schema of payment-review: reason: field is required.'
    );
    // b-sonnet R8 #11: an exactDiff whose select leaves the field out needs no expected value for it.
    expect(exactOnly[0]!.message).toContain(
      "If your exactDiff's select leaves 'reason' out and no judge or callback evaluator reads it, expected.json may leave it out too: scores do not change, and this warning can be ignored."
    );
    expect(exactOnly[0]!.message).toContain(
      'Otherwise add it to expected.json with the value the automation should return.'
    );
    const judged = await run({
      classification: { kind: 'exact_diff' },
      note: { kind: 'llm_judge', prompt: 'Is the reason right?' },
    });
    expect(judged).toHaveLength(1);
    expect(judged[0]!.message).toContain(
      "if only the judge 'note' grades it, name it in its judgedOnly (judgedOnly: ['reason'])"
    );
    const customOnly = await run({ positive: { kind: 'custom' } });
    expect(customOnly[0]!.message).toContain(
      'Add it to expected.json with the value the automation should return'
    );
    expect(customOnly[0]!.message).toContain('this automation has no llmJudge yet');
  });

  test('plain files pass: the repository decides by its own .gitattributes, and none is needed', async () => {
    const { root, automation } = project();
    example(root, 'pdf', {
      'input.json': '{"amount":1,"document":{"$file":"input/document/a.pdf"}}\n',
      'input/document/a.pdf': '%PDF-1.4 real bytes',
    });
    expect(await check(root, automation, false)).toEqual([]);
  });

  test('files to commit without git-lfs are an error', async () => {
    const { root, automation } = project();
    writeFileSync(join(root, automation.dir, 'dataset/.gitattributes'), ATTRIBUTES);
    example(root, 'pdf', {
      'input.json': '{"amount":1,"document":{"$file":"input/document/b.pdf"}}\n',
      'input/document/b.pdf': '%PDF-1.4 not yet added',
    });
    const found = await check(root, automation, false);
    expect(found.map((d) => `${d.code}:${d.file}`)).toEqual([
      'git_lfs_missing:payments/payment-review/dataset/pdf/input/document/b.pdf',
    ]);
    expect(await check(root, automation, true)).toEqual([]);
  });
});

function cli(args: string[], cwd: string, tty = false) {
  return server.run([...args, '--project', 'finance-ops'], {
    env: { EIGENPAL_API_KEY: key, NO_COLOR: '1' },
    cwd,
    tty,
  });
}

const PDF = new TextEncoder().encode('%PDF-1.4 the invoice');

function runExample(name = 'run-exec_1'): Obj {
  return {
    run: {
      id: 'exec_1',
      automation: { id: 'wf_1xxxxxxxxxxxxxxxxxxxx', name: 'payment-review', kind: 'workflow' },
      state: 'succeeded',
    },
    name,
    input: { amount: 1, document: { $file: 'input/document/invoice.pdf' } },
    expected: { route: 'review' },
    expectedSource: 'review',
    meta: null,
    files: [
      {
        path: 'input/document/invoice.pdf',
        role: 'input',
        artifact: 'input/document/file_1-invoice.pdf',
        download: '/api/v1/runs/exec_1/artifacts/input/document/file_1-invoice.pdf',
        bytes: PDF.byteLength,
        contentType: 'application/pdf',
      },
    ],
  };
}

describe('eigenpal datasets add --from-run', () => {
  test('writes the example folder with its files as plain files, then refuses to overwrite', async () => {
    const { root } = project();
    on('GET', '/v1/runs/exec_1/example', (req) => ({
      body: runExample(req.query.name ?? 'run-exec_1'),
    }));
    on(
      'GET',
      '/v1/runs/exec_1/artifacts/input/document/file_1-invoice.pdf',
      () => new Response(PDF, { headers: { 'content-type': 'application/pdf' } })
    );
    const r = await cli(['datasets', 'add', '--from-run', 'exec_1'], root);
    expect(r.exitCode, r.stderr).toBe(0);
    const doc = r.json<Obj>();
    expect(doc).toMatchObject({
      automation: 'payment-review',
      example: 'run-exec_1',
      path: 'payments/payment-review/dataset/run-exec_1',
      run: 'exec_1',
      expectedSource: 'review',
      changed: true,
      next: [
        'git add payments/payment-review/dataset/run-exec_1',
        'eigenpal check payment-review --project finance-ops',
        'eigenpal eval payment-review --example run-exec_1 --project finance-ops',
      ],
    });
    expect((doc.files as Obj[]).map((f) => f.path)).toEqual([
      'payments/payment-review/dataset/run-exec_1/input.json',
      'payments/payment-review/dataset/run-exec_1/expected.json',
      'payments/payment-review/dataset/run-exec_1/input/document/invoice.pdf',
    ]);
    const dir = join(root, 'payments/payment-review/dataset/run-exec_1');
    expect(JSON.parse(readFileSync(join(dir, 'input.json'), 'utf8'))).toEqual(
      runExample().input as Obj
    );
    expect(readFileSync(join(dir, 'expected.json'), 'utf8')).toBe('{\n  "route": "review"\n}\n');
    expect(new Uint8Array(readFileSync(join(dir, 'input/document/invoice.pdf')))).toEqual(PDF);
    // What was written passes the dataset checks.
    const automation = { name: 'payment-review', kind: 'workflow', dir: 'payments/payment-review' };
    const found = await checkDataset({
      root,
      automation: automation as DiscoveredAutomation,
      examples: ['run-exec_1'],
      inputSchema: INPUT_SCHEMA,
      outputSchema: OUTPUT_SCHEMA,
      lfsReady: true,
    });
    expect(found).toEqual([]);

    const again = await cli(['datasets', 'add', '--from-run', 'exec_1'], root);
    expect(again.exitCode).toBe(6);
    expect(again.json<{ error: Obj }>().error).toMatchObject({
      code: 'already_exists',
      exitCode: 6,
    });
    const named = await cli(
      ['datasets', 'add', '--from-run', 'exec_1', '--name', 'over-limit'],
      root
    );
    expect(named.exitCode, named.stderr).toBe(0);
    expect(
      calls().find((c) => c.path === '/v1/runs/exec_1/example' && c.query.name === 'over-limit')
    ).toBeTruthy();
  });

  test('an unknown run is exit 5, an unfinished one exit 6, a bad name exit 2, outside a project exit 5', async () => {
    const { root } = project();
    const missing = await cli(['datasets', 'add', '--from-run', 'exec_9'], root);
    expect(missing.exitCode).toBe(5);
    expect(missing.json<{ error: Obj }>().error.code).toBe('not_found');
    on('GET', '/v1/runs/exec_2/example', () => ({
      status: 409,
      body: { code: 'not_finished', message: 'Run not finished', hint: 'Wait.', issues: [] },
    }));
    const running = await cli(['datasets', 'add', '--from-run', 'exec_2'], root);
    expect(running.exitCode).toBe(6);
    expect(running.json<{ error: { next: string[] } }>().error.next[0]).toBe(
      'eigenpal runs get exec_2 --wait'
    );
    const bad = await cli(['datasets', 'add', '--from-run', 'exec_1', '--name', 'Bad Name'], root);
    expect(bad.exitCode).toBe(2);
    const outside = await cli(['datasets', 'add', '--from-run', 'exec_1'], tmpdir());
    expect(outside.exitCode).toBe(5);
    expect(outside.json<{ error: Obj }>().error.code).toBe('not_a_project');
  });

  test('corrections made in Verification: named when used, and nothing is written when they conflict', async () => {
    const { root } = project();
    const dir = join(root, 'payments/payment-review/dataset/run-exec_1');
    const refused = (code: string) => () => ({
      status: 422,
      body: {
        code,
        message: 'Refused.',
        hint: 'Ask the submitter.',
        issues: [{ field: '<root>', message: 'Refused.', code }],
      },
    });
    on('GET', '/v1/runs/exec_3/example', refused('verification_conflict'));
    const conflict = await cli(['datasets', 'add', '--from-run', 'exec_3'], root);
    expect(conflict.exitCode).toBe(6);
    expect(conflict.json<{ error: Obj }>().error).toMatchObject({ code: 'conflict' });
    on('GET', '/v1/runs/exec_4/example', refused('verification_not_readable'));
    const hidden = await cli(['datasets', 'add', '--from-run', 'exec_4'], root);
    expect(hidden.exitCode).toBe(4);
    expect(hidden.json<{ error: Obj }>().error.hint).toMatch(
      /^Ask the submitter\. .*--verification none/
    );
    // An empty shell variable must not fall back to another correction in silence.
    const empty = await cli(
      ['datasets', 'add', '--from-run', 'exec_4', '--verification', ''],
      root
    );
    expect(empty.json<{ error: Obj }>().error).toMatchObject({ code: 'invalid_value' });
    expect(existsSync(dir)).toBe(false);

    on('GET', '/v1/runs/exec_1/example', (req) => ({
      body: {
        ...runExample(),
        files: [],
        verificationTaskId: req.query.verificationTaskId ?? null,
        warnings: [{ code: 'verification_open', message: 'A verification is still open.' }],
      },
    }));
    const named = await cli(
      ['datasets', 'add', '--from-run', 'exec_1', '--verification', 'hrt_1'],
      root
    );
    expect(named.exitCode, named.stderr).toBe(0);
    expect(named.json<Obj>()).toMatchObject({
      verification: 'hrt_1',
      warnings: [{ code: 'verification_open' }],
    });
    rmSync(dir, { recursive: true });
    await cli(['datasets', 'add', '--from-run', 'exec_1', '--verification', 'none'], root);
    expect(calls().some((call) => call.query.ignoreVerification === 'true')).toBe(true);

    // A server that does not know about these corrections: say so instead of writing in silence.
    rmSync(dir, { recursive: true });
    on('GET', '/v1/runs/exec_5/example', () => ({ body: { ...runExample(), files: [] } }));
    const old = await cli(['datasets', 'add', '--from-run', 'exec_5'], root);
    expect(old.json<Obj>().warnings).toMatchObject([{ code: 'verification_not_checked' }]);

    // An even older one drops the named verification: its answer is not the corrected output.
    rmSync(dir, { recursive: true });
    const uncorrected = { ...runExample(), files: [], expectedSource: 'output' };
    on('GET', '/v1/runs/exec_6/example', () => ({ body: uncorrected }));
    const dropped = await cli(
      ['datasets', 'add', '--from-run', 'exec_6', '--verification', 'hrt_1'],
      root
    );
    expect(dropped.exitCode).toBe(5);
    expect(existsSync(dir)).toBe(false);
  });

  test('refuses a file path from the server that leaves the example folder', async () => {
    const { root } = project();
    const evil = runExample();
    (evil.files as Obj[])[0]!.path = 'input/../../../../escape.pdf';
    on('GET', '/v1/runs/exec_1/example', evil);
    const r = await cli(['datasets', 'add', '--from-run', 'exec_1'], root);
    expect(r.exitCode).toBe(1);
    expect(r.json<{ error: Obj }>().error.code).toBe('server_error');
    expect(existsSync(join(root, 'payments/payment-review/dataset/run-exec_1'))).toBe(false);
  });
});

function reviewDetail(extra: Obj = {}): Obj {
  return {
    id: 'dsr_1',
    automationId: 'wf_1xxxxxxxxxxxxxxxxxxxx',
    title: 'Review the dataset of payment-review',
    instructions: null,
    focusFields: [{ path: 'total', reason: 'OCR misread' }],
    ignoredFields: [],
    status: 'open',
    exampleNames: ['eur', 'usd'],
    progress: {
      total: 2,
      pending: 1,
      approved: 1,
      edited: 0,
      removed: 0,
      remaining: 1,
      complete: false,
    },
    createdBy: 'usr_1',
    createdAt: '2026-11-28T10:00:00.000Z',
    closedAt: null,
    items: [
      {
        id: 'dri_1',
        reviewId: 'dsr_1',
        exampleName: 'eur',
        snapshotInputJson: {},
        snapshotExpectedJson: { total: 10 },
        snapshotManifest: { expectedFiles: [], metadata: null },
        status: 'approved',
        currentExpectedJson: null,
        fieldDecisions: {
          total: { decision: 'approved', comment: null, reviewerId: 'usr_2', updatedAt: 'x' },
        },
        currentExpectedFiles: null,
        fileDecisions: {},
        inputDrifted: false,
        updatedBy: 'usr_2',
        updatedAt: '2026-11-28T11:00:00.000Z',
      },
      {
        id: 'dri_2',
        reviewId: 'dsr_1',
        exampleName: 'usd',
        snapshotInputJson: {},
        snapshotExpectedJson: { total: 12 },
        snapshotManifest: { expectedFiles: [], metadata: null },
        status: 'pending',
        currentExpectedJson: null,
        fieldDecisions: {},
        currentExpectedFiles: null,
        fileDecisions: {},
        inputDrifted: false,
        updatedBy: null,
        updatedAt: '2026-11-28T10:00:00.000Z',
      },
    ],
    events: [
      {
        id: 'dre_1',
        reviewId: 'dsr_1',
        itemId: 'dri_2',
        actorUserId: 'usr_1',
        action: 'commented',
        diffSummary: { comment: 'The run said 12.50', fieldPath: 'total' },
        createdAt: '2026-11-28T10:00:00.000Z',
      },
    ],
    ...extra,
  };
}

function reviewRoutes() {
  on('GET', '/v1/automations/payment-review', {
    id: 'wf_1xxxxxxxxxxxxxxxxxxxx',
    name: 'payment-review',
  });
  on('GET', '/v1/dataset-review-requests', {
    data: [
      { ...reviewDetail(), items: undefined, events: undefined, automationName: 'payment-review' },
    ],
    total: 1,
  });
  on(
    'GET',
    '/v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/dataset-review-requests/dsr_1',
    reviewDetail()
  );
}

describe('eigenpal datasets reviews', () => {
  test('--note and --focus parsing follows AGENTS.md: focus only leaf paths, notes never flag', () => {
    expect(parseNote('eur:total=The run said 1250.00')).toEqual({
      example: 'eur',
      path: 'total',
      text: 'The run said 1250.00',
    });
    expect(parseNote('eur=Check the scan')).toEqual({
      example: 'eur',
      path: null,
      text: 'Check the scan',
    });
    expect(() => parseNote('eur:total')).toThrow();
    expect(
      createBody({
        automation: 'payment-review',
        examples: ['eur', 'usd'],
        focus: ['total'],
        focusReason: 'OCR misread',
        ignore: ['currency'],
        notes: ['eur:total=The run said 1250.00', 'eur=Check the scan'],
      })
    ).toEqual({
      title: 'Review the dataset of payment-review',
      exampleNames: ['eur', 'usd'],
      status: 'open',
      focusFields: [{ path: 'total', reason: 'OCR misread' }],
      ignoredFields: ['currency'],
      itemNotes: [
        {
          exampleName: 'eur',
          comment: 'Check the scan',
          fields: [{ path: 'total', comment: 'The run said 1250.00' }],
        },
      ],
    });
  });

  test('create sends the request with every example by default; a bad --note is exit 2', async () => {
    const { root } = project();
    reviewRoutes();
    on('GET', '/v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/examples', {
      data: [{ name: 'eur' }, { name: 'usd' }],
      total: 2,
    });
    on('POST', '/v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/dataset-review-requests', (req) => ({
      status: 201,
      body: reviewDetail({ exampleNames: (req.body as Obj).exampleNames }),
    }));
    const r = await cli(
      [
        'datasets',
        'reviews',
        'create',
        'payment-review',
        '--focus',
        'total',
        '--focus-reason',
        'OCR misread',
        '--note',
        'usd:total=The run said 12.50',
      ],
      root
    );
    expect(r.exitCode, r.stderr).toBe(0);
    const post = calls().find((c) => c.method === 'POST')!;
    expect(post.body).toMatchObject({
      exampleNames: ['eur', 'usd'],
      focusFields: [{ path: 'total', reason: 'OCR misread' }],
      itemNotes: [
        { exampleName: 'usd', fields: [{ path: 'total', comment: 'The run said 12.50' }] },
      ],
      status: 'open',
    });
    expect(r.json<Obj>()).toMatchObject({
      id: 'dsr_1',
      automation: 'payment-review',
      changed: true,
      commit: null,
      branch: null,
      next: ['eigenpal datasets reviews get dsr_1 --wait --project finance-ops'],
    });
    const bad = await cli(
      [
        'datasets',
        'reviews',
        'create',
        'payment-review',
        '--example',
        'eur',
        '--note',
        'usd:total=x',
      ],
      root
    );
    expect(bad.exitCode).toBe(2);
    expect(bad.json<{ error: Obj }>().error.code).toBe('usage');
  });

  test('create before the automation was ever released: release first (exit 6)', async () => {
    const { root } = project();
    on('GET', '/v1/automations/payment-review', {
      status: 404,
      body: { error: { message: 'Automation not found' } },
    });
    const r = await cli(['datasets', 'reviews', 'create', 'payment-review'], root);
    expect(r.exitCode).toBe(6);
    expect(r.json<{ error: Obj }>().error).toMatchObject({
      code: 'not_live',
      next: ['eigenpal release', 'eigenpal automations list --live'],
    });
    expect(String(r.json<{ error: Obj }>().error.hint)).toContain('Release payment-review first');
  });

  test('list, get and comment', async () => {
    const { root } = project();
    reviewRoutes();
    const list = await cli(['datasets', 'reviews', 'list', '--status', 'open'], root);
    expect(list.exitCode, list.stderr).toBe(0);
    expect(list.json<{ items: Obj[]; nextCursor: null }>()).toMatchObject({
      items: [
        { id: 'dsr_1', automation: 'payment-review', status: 'open', progress: { remaining: 1 } },
      ],
      nextCursor: null,
    });
    expect(calls().find((c) => c.path === '/v1/dataset-review-requests')!.query.status).toBe(
      'draft,open,paused'
    );

    const got = await cli(['datasets', 'reviews', 'get', 'dsr_1'], root);
    expect(got.exitCode, got.stderr).toBe(0);
    const view = got.json<Obj>();
    expect(view).toMatchObject({
      id: 'dsr_1',
      automation: 'payment-review',
      focus: [{ path: 'total', reason: 'OCR misread' }],
      commit: null,
      next: ['eigenpal datasets reviews get dsr_1 --wait --project finance-ops'],
    });
    expect((view.examples as Obj[])[0]).toMatchObject({
      name: 'eur',
      fields: [{ path: 'total', decision: 'approved', comment: null }],
    });
    expect((view.examples as Obj[])[1]!.notes).toEqual([
      expect.objectContaining({ field: 'total', text: 'The run said 12.50' }),
    ]);

    on(
      'PATCH',
      '/v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/dataset-review-requests/dsr_1/items/dri_2',
      { item: {} }
    );
    on('GET', '/v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/dataset-review-requests/dsr_1/events', {
      data: [
        {
          id: 'dre_9',
          action: 'commented',
          itemId: 'dri_2',
          diffSummary: { comment: 'Net or gross?', fieldPath: 'total' },
          createdAt: '2026-11-28T12:00:00.000Z',
        },
      ],
    });
    const comment = await cli(
      [
        'datasets',
        'reviews',
        'comment',
        'dsr_1',
        'usd',
        '--field',
        'total',
        '--text',
        'Net or gross?',
      ],
      root
    );
    expect(comment.exitCode, comment.stderr).toBe(0);
    expect(calls().find((c) => c.method === 'PATCH')!.body).toEqual({
      action: 'comment',
      comment: 'Net or gross?',
      fieldPath: 'total',
      expectedUpdatedAt: '2026-11-28T10:00:00.000Z',
    });
    expect(comment.json<Obj>()).toMatchObject({
      review: 'dsr_1',
      example: 'usd',
      field: 'total',
      comment: { id: 'dre_9', text: 'Net or gross?' },
      changed: true,
    });
    const human = await cli(['datasets', 'reviews', 'get', 'dsr_1', '--no-json'], root);
    expect(human.stdout).toContain('1 of 2 examples left');
    expect(human.stdout).toContain('note on total: The run said 12.50');
    const unknown = await cli(['datasets', 'reviews', 'get', 'dsr_404'], root);
    expect(unknown.exitCode).toBe(5);
  });

  test('close needs --yes without a terminal, --dry-run changes nothing, --yes closes', async () => {
    const { root } = project();
    reviewRoutes();
    on(
      'PATCH',
      '/v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/dataset-review-requests/dsr_1',
      reviewDetail({ status: 'closed' })
    );
    const refused = await cli(['datasets', 'reviews', 'close', 'dsr_1'], root);
    expect(refused.exitCode).toBe(2);
    expect(refused.json<{ error: Obj }>().error.code).toBe('confirmation_required');
    const dry = await cli(['datasets', 'reviews', 'close', 'dsr_1', '--dry-run'], root);
    expect(dry.exitCode).toBe(0);
    expect(dry.json<Obj>()).toMatchObject({
      applied: false,
      plan: { review: 'dsr_1', undecided: 1 },
    });
    expect(calls().some((c) => c.method === 'PATCH')).toBe(false);
    const done = await cli(['datasets', 'reviews', 'close', 'dsr_1', '--yes'], root);
    expect(done.exitCode, done.stderr).toBe(0);
    expect(done.json<Obj>()).toMatchObject({ id: 'dsr_1', status: 'closed', changed: true });
    expect(calls().find((c) => c.method === 'PATCH')!.body).toEqual({ status: 'closed' });
  });
});

describe('the local dataset of eval (S7 draft dataset)', () => {
  function client() {
    return new ApiClient({ baseUrl: baseUrl(), apiKey: key });
  }

  test('sends the manifest, uploads only the objects the server lacks, returns the refs', async () => {
    const { root, automation } = project();
    writeFileSync(join(root, automation.dir, 'dataset/.gitattributes'), ATTRIBUTES);
    const pdf = '%PDF-1.4 local bytes';
    example(root, 'eur', {
      'input.json': '{"amount":1,"document":{"$file":"input/document/a.pdf"}}\n',
      'input/document/a.pdf': pdf,
    });
    example(root, 'usd', {
      'input.json': '{"amount":2,"document":{"$file":"input/document/b.pdf"}}\n',
      'input/document/b.pdf': pointer('already on the server'),
    });
    let stored = false;
    on('POST', '/v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/dataset/draft', () => ({
      body: stored
        ? {
            ready: true,
            missing: [],
            examples: [
              { name: 'eur', example: '0123456789ab-eur' },
              { name: 'usd', example: '0123456789ab-usd' },
            ],
          }
        : {
            ready: false,
            missing: [
              {
                oid: sha(pdf),
                size: pdf.length,
                actions: {
                  upload: {
                    href: `${baseUrl()}/lfs/objects/${sha(pdf)}`,
                    header: { 'x-signed': 'yes' },
                  },
                  verify: {
                    href: '/api/v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/dataset/draft/verify',
                  },
                },
              },
            ],
            examples: [],
          },
    }));
    on('PUT', /^\/lfs\/objects\//, () => {
      stored = true;
      return { body: {} };
    });
    on('POST', '/v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/dataset/draft/verify', { ok: true });
    const names = await localDatasetForEval({
      client: client(),
      resolved: {} as never,
      root,
      automation,
      automationId: 'wf_1xxxxxxxxxxxxxxxxxxxx',
      sourceRef: 'draft-1',
      examples: ['eur', 'usd'],
    });
    expect(names).toEqual(['0123456789ab-eur', '0123456789ab-usd']);
    const manifest = calls().find(
      (c) => c.path === '/v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/dataset/draft'
    )!.body as Obj;
    expect(manifest.version).toBe('draft-1');
    expect((manifest.examples as Obj[]).map((e) => e.files)).toEqual([
      [{ role: 'input', path: 'document/a.pdf', oid: sha(pdf), size: pdf.length }],
      [{ role: 'input', path: 'document/b.pdf', oid: sha('already on the server'), size: 21 }],
    ]);
    const put = calls().find((c) => c.method === 'PUT')!;
    expect(new TextDecoder().decode(put.body as Uint8Array)).toBe(pdf);
    // An absolute upload URL gets the action's headers, never the API key.
    expect(put.auth).toBeNull();
    expect(calls().find((c) => c.path.endsWith('/verify'))!.body).toEqual({
      oid: sha(pdf),
      size: pdf.length,
    });
    expect(
      calls().filter((c) => c.path === '/v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/dataset/draft')
    ).toHaveLength(2);
  });

  test('a pointer the server lacks is exit 5 with git lfs pull; a broken example fails; no route warns', async () => {
    const { root, automation } = project();
    example(root, 'usd', {
      'input.json': '{"amount":2,"document":{"$file":"input/document/b.pdf"}}\n',
      'input/document/b.pdf': pointer('not here'),
    });
    on('POST', '/v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/dataset/draft', {
      ready: false,
      missing: [{ oid: sha('not here'), size: 8, actions: { upload: { href: '/x' } } }],
      examples: [],
    });
    const args = {
      client: client(),
      resolved: {} as never,
      root,
      automation,
      automationId: 'wf_1xxxxxxxxxxxxxxxxxxxx',
      sourceRef: 'draft-1',
      examples: ['usd'],
    };
    await expect(localDatasetForEval(args)).rejects.toMatchObject({
      code: 'not_found',
      next: ['git lfs pull', 'eigenpal eval payment-review'],
    });
    server.reset();
    expect(await localDatasetForEval(args)).toEqual([]);
    example(root, 'usd', { 'input.json': '{broken' });
    await expect(localDatasetForEval(args)).rejects.toMatchObject({ code: 'check_failed' });
  });

  test('transfer files: the bytes go through the Files API and verify names the file', async () => {
    const { root, automation } = project();
    writeFileSync(join(root, automation.dir, 'dataset/.gitattributes'), ATTRIBUTES);
    const pdf = '%PDF-1.4 sent as a file';
    example(root, 'eur', {
      'input.json': '{"document":{"$file":"input/document/a.pdf"}}\n',
      'input/document/a.pdf': pdf,
    });
    let verified = false;
    const verifyPath = '/api/v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/dataset/draft/objects';
    on('POST', '/v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/dataset/draft', () => ({
      body: verified
        ? { ready: true, missing: [], examples: [{ name: 'eur', example: 'abc-eur' }] }
        : {
            ready: false,
            missing: [
              {
                oid: sha(pdf),
                size: pdf.length,
                transfer: 'files',
                actions: { verify: { href: verifyPath } },
              },
            ],
            examples: [],
          },
    }));
    on('POST', '/v1/files/uploads', {
      transport: 'multipart',
      url: '/api/v1/files',
      maxFileSizeBytes: 1024 * 1024,
    });
    on('POST', '/v1/files', { id: 'file_1', filename: 'a.pdf' });
    on('POST', '/v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/dataset/draft/objects', () => {
      verified = true;
      return { body: { oid: sha(pdf), size: pdf.length, stored: true } };
    });
    const names = await localDatasetForEval({
      client: client(),
      resolved: {} as never,
      root,
      automation,
      automationId: 'wf_1xxxxxxxxxxxxxxxxxxxx',
      sourceRef: 'draft-1',
      examples: ['eur'],
    });
    expect(names).toEqual(['abc-eur']);
    expect(calls().find((c) => c.path === '/v1/files/uploads')!.body).toMatchObject({
      filename: 'a.pdf',
      size: pdf.length,
      purpose: 'run_input',
    });
    expect(
      calls().find(
        (c) => c.path === '/v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/dataset/draft/objects'
      )!.body
    ).toEqual({ oid: sha(pdf), size: pdf.length, fileId: 'file_1' });
  });

  test("the route's own 404 is an error, not an older server", async () => {
    const { root, automation } = project();
    example(root, 'usd', { 'input.json': '{"amount":2}\n' });
    on('POST', '/v1/automations/wf_1xxxxxxxxxxxxxxxxxxxx/dataset/draft', () => ({
      status: 404,
      body: {
        code: 'not_found',
        message: 'Automation not found',
        issues: [{ field: '<root>', message: 'Automation not found', code: 'not_found' }],
      },
    }));
    await expect(
      localDatasetForEval({
        client: client(),
        resolved: {} as never,
        root,
        automation,
        automationId: 'wf_1xxxxxxxxxxxxxxxxxxxx',
        sourceRef: 'draft-1',
        examples: ['usd'],
      })
    ).rejects.toMatchObject({ status: 404 });
  });

  test('a big folder goes to the server in parts', () => {
    const many = Array.from({ length: MANIFEST_EXAMPLES + 1 }, (_, i) => ({ name: `e${i}` }));
    expect(manifestParts(many).map((p) => p.length)).toEqual([MANIFEST_EXAMPLES, 1]);
    const big = 'x'.repeat(MANIFEST_BYTES / 2 + 1);
    expect(manifestParts([{ big }, { big }, { big }]).map((p) => p.length)).toEqual([1, 1, 1]);
  });
});
