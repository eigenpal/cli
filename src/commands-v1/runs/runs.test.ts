/**
 * Lane R: run, runs *, eval and experiments * against an in-process fake of
 * the 1.0 server shapes (lane S: `state`, `reviewTaskId`, the error envelope).
 */
import { EXAMPLE_WITHOUT_CREDITS } from '@eigenpal/types';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeServer, type FakeServer } from '../../kernel/testing';
import type { ApiClient } from '../../lib/client';
import { startedExperimentIn } from './lib/eval';
import { csvOfExamples, renderExperiment } from './lib/experiment-handlers';
import { baselineSummary, exampleChange, findBaseline } from './lib/experiments';
import {
  experimentView,
  renderRun,
  runListItem,
  runNext,
  runView,
  stepsTotal,
  stepView,
  timeLine,
} from './lib/view';

type Obj = Record<string, unknown>;

let server: FakeServer;
let dir: string;
const on: FakeServer['on'] = (method, path, route) => server.on(method, path, route);
const calls = () => server.calls;

beforeAll(() => {
  server = fakeServer();
  dir = server.cwd;
});
afterAll(() => server.close());
beforeEach(() => server.reset());

function cli(args: string[], options: { tty?: boolean } = {}) {
  return server.run([...args, '--project', 'finance-ops'], {
    env: { NO_COLOR: '1' },
    tty: options.tty,
  });
}

const automation = {
  id: 'aut_1',
  kind: 'workflow',
  name: 'payment-review',
  inputSchema: {
    type: 'object',
    properties: {
      amount: { type: 'number' },
      currency: { type: 'string', enum: ['EUR', 'USD'] },
      note: { type: 'string' },
    },
    required: ['amount'],
  },
};

function run(state: string, extra: Obj = {}): Obj {
  return {
    id: 'exec_1',
    kind: 'workflow',
    project: 'finance-ops',
    automation: 'payment-review',
    version: '1.7.0',
    commit: null,
    requested: 'live',
    state,
    reviewTaskId: null,
    tags: [],
    timing: {
      createdAt: '2026-11-28T10:00:00.000Z',
      startedAt: '2026-11-28T10:00:01.000Z',
      completedAt: state === 'succeeded' ? '2026-11-28T10:00:09.000Z' : null,
      durationMs: state === 'succeeded' ? 8000 : null,
    },
    steps: [
      { id: 'st_1', name: 'score', state: 'succeeded', durationMs: 12 },
      {
        id: 'st_2',
        name: 'decide',
        state: state === 'failed' ? 'failed' : 'succeeded',
        durationMs: 3,
        error: state === 'failed' ? 'limit exceeded' : null,
      },
    ],
    ...(state === 'succeeded'
      ? {
          output: { approved: true },
          artifacts: [
            { name: 'report.txt', path: 'output/report/report.txt', role: 'output', size: 5 },
          ],
        }
      : {}),
    ...(state === 'failed'
      ? { error: { code: 'step_failed', message: 'limit exceeded', step: 'decide' } }
      : {}),
    ...extra,
  };
}

function liveAutomation() {
  on('GET', '/v1/automations/payment-review', automation);
}

const SNIPPET =
  ".defineEvaluator('fields', exactDiff({ select: (output) => output })).defineEvalPass(weightedScore({ weights: { fields: 1 }, threshold: 1 }))";
/** The whole output of a parser holds pages and boxes: its text is what expected.json can state. */
const PARSER_SNIPPET =
  ".defineEvaluator('text', exactDiff({ select: (output) => ({ text: output.text }) })).defineEvalPass(weightedScore({ weights: { text: 1 }, threshold: 1 }))";

describe('run', () => {
  test('a Studio link names the organization of the sign-in, so it opens there', async () => {
    // Dogfood 1.0 #2: every organization has a project `default`, so `/default/runs` opened in the
    // organization the browser last used.
    liveAutomation();
    on('POST', '/v1/runs', { id: 'exec_1', state: 'queued' });
    on('GET', '/v1/runs/exec_1', run('succeeded'));
    on('GET', /\/v1\/runs\/exec_1\/events/, { data: [], nextCursor: null });
    const r = await server.run(
      [
        'run',
        'payment-review@live',
        '--input',
        'amount=1',
        '--input',
        'currency=EUR',
        '--project',
        'finance-ops',
      ],
      { env: { NO_COLOR: '1', EIGENPAL_ORGANIZATION_ID: 'org_finance' } }
    );
    expect(r.exitCode).toBe(0);
    expect(r.json().url).toBe(`${server.url}/finance-ops/runs?selected=exec_1&org=org_finance`);
  });

  test('a live run waits, types --input pairs and the short form, prints the run record', async () => {
    liveAutomation();
    on('POST', '/v1/runs', { id: 'exec_1', state: 'queued' });
    on('GET', '/v1/runs/exec_1', run('succeeded'));
    on('GET', /\/v1\/runs\/exec_1\/events/, { data: [], nextCursor: null });
    const r = await cli([
      'run',
      'payment-review@live',
      '--input',
      'amount=7200',
      '--input',
      'currency=EUR',
      '--input',
      '{"note":"x","amount":1}',
    ]);
    expect(r.exitCode).toBe(0);
    const start = calls().find((c) => c.method === 'POST' && c.path === '/v1/runs')!;
    expect(start.body).toMatchObject({
      project: 'finance-ops',
      automation: 'payment-review',
      input: { amount: 7200, currency: 'EUR', note: 'x' },
    });
    // Nothing about the run goes in the query string.
    expect(start.query).toEqual({});
    expect(start.body).not.toHaveProperty('target');
    expect(r.json()).toEqual({
      id: 'exec_1',
      automation: 'payment-review',
      kind: 'workflow',
      project: 'finance-ops',
      source: 'live',
      version: '1.7.0',
      commit: null,
      trigger: null,
      parentRunId: null,
      status: 'succeeded',
      waitingFor: null,
      startedAt: '2026-11-28T10:00:01.000Z',
      endedAt: '2026-11-28T10:00:09.000Z',
      // Where the time went: a second in the queue, no draft build (live), 8s running, 15ms of it steps.
      queuedMs: 1000,
      buildMs: null,
      buildQueuedMs: null,
      reviewWaitMs: null,
      durationMs: 8000,
      stepsMs: 15,
      input: null,
      output: { approved: true },
      error: null,
      steps: [
        { name: 'score', status: 'succeeded', durationMs: 12, error: null },
        { name: 'decide', status: 'succeeded', durationMs: 3, error: null },
      ],
      files: [{ path: 'report/report.txt', bytes: 5 }],
      review: null,
      tags: [],
      rerunOf: null,
      url: `${server.url}/finance-ops/runs?selected=exec_1`,
      warnings: [],
    });
    expect(timeLine({ queuedMs: 30_200, buildMs: 2100, durationMs: 10_700, stepsMs: 11 })).toBe(
      "took 43.0s: draft build 2.1s, queued 30.2s, worked 10.7s (steps 11ms; the rest is time between steps, such as starting the run's sandbox and saving results)"
    );
    // Dogfood R8 (b-sonnet #3): an agent step's time is step time. The total left it out as if it were a block,
    // and came out smaller than the parallel block listed beside it.
    const at = (s: number) => new Date(Date.UTC(2026, 11, 4, 13, 0, s)).toISOString();
    expect(
      stepsTotal([
        { name: 'readings', type: 'parallel', startedAt: at(0), completedAt: at(13) },
        { name: 'readTerms', type: 'invoke', startedAt: at(0), completedAt: at(4) },
        { name: 'readTerms/parse', type: 'ai.parse', startedAt: at(0), completedAt: at(4) },
        {
          name: 'audit',
          type: 'invoke',
          childRunId: 'aex_1',
          startedAt: at(0),
          completedAt: at(13),
        },
        { name: 'crossCheck', type: 'code', startedAt: at(13), completedAt: at(14) },
      ])
    ).toBe(14_000);
    // b-sonnet's expense-audit (exec_PXi85qrApu3mdMdj37t25): "worked 29.5s (steps 10.5s ...)" next to `readings`
    // 12543 ms and `wrapUp` 6904 ms. Each forEach item ran `read-receipt` as a child run, so the items had no
    // steps under them and were dropped as blocks, as was the agent lane of `wrapUp`.
    const ms = (n: number) => new Date(Date.UTC(2026, 11, 4, 13, 0, 0) + n).toISOString();
    const expense = [
      { name: 'indexReceipts', type: 'code', startedAt: ms(0), completedAt: ms(300) },
      { name: 'readings', type: 'forEach', startedAt: ms(300), completedAt: ms(12_843) },
      ...[0, 1, 2].map((i) => ({
        name: `readings[${i}]`,
        type: 'invoke',
        childRunId: `exec_child_${i}`,
        startedAt: ms(300 + i * 100),
        completedAt: ms(12_843 - i * 900),
      })),
      { name: 'audit', type: 'code', startedAt: ms(12_900), completedAt: ms(13_100) },
      { name: 'wrapUp', type: 'parallel', startedAt: ms(13_100), completedAt: ms(20_004) },
      {
        name: 'writeNote',
        type: 'invoke',
        childRunId: 'aex_note',
        startedAt: ms(13_100),
        completedAt: ms(19_475),
      },
      { name: 'readingWarnings', type: 'code', startedAt: ms(13_100), completedAt: ms(13_437) },
    ];
    const total = stepsTotal(expense)!;
    expect(total).toBeGreaterThanOrEqual(12_543 + 6_375);
    expect(total).toBe(300 + 12_543 + 200 + 6_375);
    expect(
      timeLine({ queuedMs: 100, buildMs: 30_000, buildQueuedMs: 25_000, durationMs: 900 })
    ).toBe(
      'took 31.0s: draft build 30.0s (25.0s of it waiting for a build slot), queued 100ms, worked 900ms'
    );
  });

  test('a rejected run shows its business reason and details, any other failure null', () => {
    const ctx = { baseUrl: 'https://x.test', project: 'p' };
    const failed = (error: Obj) => ({ id: 'exec_f', state: 'failed', error });
    const rejection = {
      code: 'workflow_rejected',
      statusCode: 422,
      message: 'Expected a contract',
      reason: 'WRONG_DOCUMENT_TYPE',
      details: { found: 'invoice' },
    };
    const view = runView(failed(rejection), ctx);
    expect(view.error).toMatchObject({
      code: 'workflow_rejected',
      reason: 'WRONG_DOCUMENT_TYPE',
      details: { found: 'invoice' },
    });
    expect(renderRun(view)).toContain(
      '  reason: WRONG_DOCUMENT_TYPE\n  details: {"found":"invoice"}'
    );
    // A list row has the code, not the data.
    const row = runListItem(failed(rejection), ctx).error as Obj;
    expect(row.reason).toBe('WRONG_DOCUMENT_TYPE');
    expect(row).not.toHaveProperty('details');
    // An older server sends neither.
    expect(runView(failed({ code: 'running_failed', message: 'x' }), ctx).error).toMatchObject({
      reason: null,
      details: null,
    });
  });

  test('time a person held the run at a review is not running time', () => {
    // exec_XJdPJhKqQ90ewIMcQa9gz: "took 1939.0s: queued 24ms, running 1938.9s" for about a minute of work.
    const view = runView(
      {
        id: 'exec_r',
        state: 'succeeded',
        timing: {
          createdAt: '2026-12-03T22:00:00.000Z',
          startedAt: '2026-12-03T22:00:00.024Z',
          completedAt: '2026-12-03T22:32:18.924Z',
          durationMs: 1_938_900,
          sandboxWaitMs: 0,
          reviewWaitMs: 1_880_000,
        },
      },
      { baseUrl: 'https://x.test', project: 'p' }
    );
    expect(view).toMatchObject({ queuedMs: 24, reviewWaitMs: 1_880_000, durationMs: 58_900 });
    expect(timeLine({ ...view, stepsMs: null })).toBe(
      'took 1938.9s: queued 24ms, waiting for a review 1880.0s, worked 58.9s'
    );
  });

  test('the server says the duration: the CLI shows its number, not one of its own', () => {
    // a-sonnet, round 6 (exec_3P9JJycc0fKDhRpgPSEXF): Studio 1m 19s, `durationMs` 28962. The server now sends
    // the worked time as `durationMs` with `queuedMs` and `reviewWaitMs` beside it; the CLI must not take the
    // waits out a second time.
    const view = runView(
      {
        id: 'exec_s',
        state: 'succeeded',
        timing: {
          createdAt: '2026-12-04T05:00:00.000Z',
          startedAt: '2026-12-04T05:00:02.000Z',
          completedAt: '2026-12-04T05:01:21.288Z',
          durationMs: 28_962,
          elapsedMs: 79_288,
          queuedMs: 2_000,
          sandboxWaitMs: 0,
          reviewWaitMs: 50_326,
        },
      },
      { baseUrl: 'https://x.test', project: 'p' }
    );
    expect(view).toMatchObject({ queuedMs: 2_000, reviewWaitMs: 50_326, durationMs: 28_962 });
  });

  test('steps read in workflow order, name the run they started, and count wall-clock step time', () => {
    const at = (s: number) => new Date(Date.UTC(2026, 11, 4, 10, 0, s)).toISOString();
    const step = (
      name: string,
      type: string,
      order: number,
      from: number,
      to: number,
      extra: Obj = {}
    ) => ({
      name,
      type,
      order,
      state: 'succeeded',
      startedAt: at(from),
      completedAt: at(to),
      durationMs: (to - from) * 1000,
      ...extra,
    });
    const view = runView(
      {
        id: 'exec_p',
        state: 'failed',
        error: { message: 'Step readings failed.' },
        timing: { createdAt: at(0), startedAt: at(0), completedAt: at(40), durationMs: 40_000 },
        steps: [
          step('readings', 'forEach', 1, 1, 9, { state: 'failed' }),
          // Items of a parallel loop finish in any order.
          step('readings[10].receipt', 'invoke', 4, 1, 9, { state: 'failed' }),
          step('readings[10].receipt/classify', 'llm', 5, 2, 9, {
            state: 'failed',
            error: 'The file receipt.pdf is not a readable PDF.',
          }),
          step('readings[2].receipt', 'invoke', 2, 1, 6),
          step('readings[2].receipt/classify', 'llm', 3, 1, 6),
          // A person reviewed for 20s: not step time.
          step('approve', 'review', 6, 10, 30),
          step('notify', 'code', 7, 30, 31),
        ],
        childRuns: [
          { runId: 'aex_child', parentStepName: 'readings[2].receipt/classify', invokeChain: [{}] },
          { runId: 'aex_grandchild', parentStepName: 'notify', invokeChain: [{}, {}] },
        ],
      },
      { baseUrl: 'https://x.test', project: 'p' }
    );
    const steps = view.steps as Obj[];
    expect(steps.map((s) => s.name)).toEqual([
      'readings',
      'readings[2].receipt',
      'readings[2].receipt/classify',
      'readings[10].receipt',
      'readings[10].receipt/classify',
      'approve',
      'notify',
    ]);
    expect(steps[2]?.childRunId).toBe('aex_child');
    expect(steps.at(-1)?.childRunId).toBeUndefined();
    // classify 1s..9s overlapping (8s), notify 1s; the loop, the invokes and the review count nothing.
    expect(view.stepsMs).toBe(9000);
    expect(view.error).toMatchObject({
      step: 'readings[10].receipt/classify',
      message:
        'Step readings[10].receipt/classify failed: The file receipt.pdf is not a readable PDF.',
    });
  });

  test('F12: a draft run result and runs get give the same queuedMs; the build slot wait is buildQueuedMs', () => {
    // R9 (T2 Luna): run result queuedMs 25,571, runs get 62 for the same run: the result added the draft build's
    // wait, which runs get cannot know.
    const server = run('succeeded');
    const result = runView(server, {
      baseUrl: 'https://x.test',
      project: 'finance-ops',
      source: 'draft',
      buildMs: 30_000,
      buildQueuedMs: 25_000,
    });
    const got = runView(server, { baseUrl: 'https://x.test', project: 'finance-ops' });
    expect(result.queuedMs).toBe(1000);
    expect(got.queuedMs).toBe(result.queuedMs);
    expect(result).toMatchObject({ buildMs: 30_000, buildQueuedMs: 25_000 });
    expect(got).toMatchObject({ buildMs: null, buildQueuedMs: null });
  });

  test('runs get takes the source from the server: a draft eval run and a preview are not live', () => {
    const ctx = { baseUrl: 'https://x.test', project: 'finance-ops' };
    expect(runView(run('succeeded', { source: 'draft', version: null }), ctx)).toMatchObject({
      source: 'draft',
      version: null,
    });
    // `run x@branch` pins a version, yet what ran is the branch preview.
    expect(
      runView(run('succeeded', { source: 'preview' }), { ...ctx, source: 'release' })
    ).toMatchObject({ source: 'preview', version: null });
    // `run x@<commit>` of a build that went live without a release number.
    const pinned = { ...ctx, source: 'release' as const };
    expect(runView(run('succeeded', { source: 'live', version: null }), pinned)).toMatchObject({
      source: 'live',
      version: null,
    });
    expect(runView(run('succeeded', { source: 'live' }), pinned)).toMatchObject({
      source: 'release',
      version: '1.7.0',
    });
    expect(runView(run('succeeded', { source: 'live' }), ctx)).toMatchObject({
      source: 'live',
      version: '1.7.0',
    });
  });

  test('F12 (B1 Haiku R9): a draft that ran says what comes next: eval it; a live run that succeeded needs nothing', () => {
    expect(
      runNext({ id: 'exec_1', status: 'succeeded', source: 'draft', automation: 'payment-review' })
    ).toEqual(['eigenpal eval payment-review']);
    expect(
      runNext({ id: 'exec_1', status: 'succeeded', source: 'live', automation: 'payment-review' })
    ).toEqual([]);
  });

  test('an input that is not in the schema exits 2 before anything starts', async () => {
    liveAutomation();
    const r = await cli(['run', 'payment-review@live', '--input', 'amout=1']);
    expect(r.exitCode).toBe(2);
    expect(r.json()).toMatchObject({
      error: { code: 'invalid_value', hint: 'Its inputs are: amount, currency, note.' },
    });
    expect(calls().some((c) => c.method === 'POST')).toBe(false);
  });

  test('a missing required input and a bad number exit 2', async () => {
    liveAutomation();
    const missing = await cli(['run', 'payment-review@live']);
    expect(missing.exitCode).toBe(2);
    expect(missing.json()).toMatchObject({ error: { code: 'missing_argument' } });
    const bad = await cli(['run', 'payment-review@live', '--input', 'amount=lots']);
    expect(bad.exitCode).toBe(2);
    expect(bad.json()).toMatchObject({ error: { code: 'invalid_value' } });
  });

  test('--input @case.json uploads a $file nested in a list of objects and starts with its $fileId', async () => {
    on('GET', '/v1/automations/expense-audit', {
      ...automation,
      name: 'expense-audit',
      inputSchema: {
        type: 'object',
        properties: {
          employee: { type: 'string' },
          claim_lines: {
            type: 'array',
            items: {
              type: 'object',
              properties: { amount: { type: 'number' }, receipt: { 'x-eigenpal-type': 'file' } },
              required: ['amount', 'receipt'],
            },
          },
        },
        required: ['employee', 'claim_lines'],
      },
    });
    on('POST', '/v1/files/uploads', {
      transport: 'multipart',
      url: '/v1/files',
      maxFileSizeBytes: 1e9,
    });
    on('POST', '/v1/files', { id: 'file_r1' });
    on('POST', '/v1/runs', { id: 'exec_1', state: 'queued' });
    on('GET', '/v1/runs/exec_1', run('succeeded'));
    on('GET', /events/, { data: [], nextCursor: null });
    const caseDir = join(dir, 'case-nested');
    mkdirSync(join(caseDir, 'input'), { recursive: true });
    writeFileSync(join(caseDir, 'input', 'r1.pdf'), '%PDF-1.4');
    writeFileSync(
      join(caseDir, 'input.json'),
      JSON.stringify({
        employee: 'Ann',
        claim_lines: [{ amount: 12, receipt: { $file: 'input/r1.pdf' } }],
      })
    );
    const r = await cli([
      'run',
      'expense-audit@live',
      '--input',
      `@${join(caseDir, 'input.json')}`,
    ]);
    expect(r.exitCode).toBe(0);
    const start = calls().find((c) => c.method === 'POST' && c.path === '/v1/runs')!;
    expect(start.body).toMatchObject({
      input: { employee: 'Ann', claim_lines: [{ amount: 12, receipt: { $fileId: 'file_r1' } }] },
    });

    // A nested field that does not fit is named before anything is uploaded or started.
    server.reset();
    on('GET', '/v1/automations/expense-audit', {
      ...automation,
      name: 'expense-audit',
      inputSchema: {
        type: 'object',
        properties: {
          counterparty: {
            type: 'object',
            properties: { name: { type: 'string' }, role: { type: 'string' } },
            required: ['name', 'role'],
          },
        },
        required: ['counterparty'],
      },
    });
    const bad = await cli(['run', 'expense-audit@live', '--input', 'counterparty={"name":"X"}']);
    expect(bad.exitCode).toBe(2);
    expect(bad.json()).toMatchObject({
      error: {
        code: 'invalid_value',
        message: expect.stringContaining('counterparty.role: field is required'),
      },
    });
    expect(calls().some((c) => c.method === 'POST')).toBe(false);
  });

  test('outside a clone without @live: it runs what is live and says so in warnings', async () => {
    liveAutomation();
    on('POST', '/v1/runs', { id: 'exec_1' });
    on('GET', '/v1/runs/exec_1', run('succeeded'));
    on('GET', /events/, { data: [], nextCursor: null });
    const r = await cli(['run', 'payment-review', '--input', 'amount=3']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({
      source: 'live',
      warnings: [
        {
          code: 'runs_live',
          message: expect.stringContaining(
            'Not in a clone of finance-ops, so this runs what is live'
          ),
        },
      ],
    });
    expect(r.stderr).toBe('');
    const live = await cli(['run', 'payment-review@live', '--input', 'amount=3']);
    expect(live.json()).toMatchObject({ warnings: [] });
  });

  test('@<version> runs that release', async () => {
    liveAutomation();
    on('POST', '/v1/runs', { id: 'exec_1' });
    on('GET', '/v1/runs/exec_1', run('succeeded'));
    on('GET', /events/, { data: [], nextCursor: null });
    const r = await cli(['run', 'payment-review@1.4.0', '--input', 'amount=3']);
    expect(r.exitCode).toBe(0);
    const start = calls().find((c) => c.method === 'POST')!;
    expect(start.body).toMatchObject({ automation: 'payment-review', version: '1.4.0' });
    expect(start.query).toEqual({});
    expect(r.json()).toMatchObject({ source: 'release' });
  });

  test('@<branch> and a short @<commit> run the preview of a pushed branch, even of a workflow not live yet', async () => {
    for (const version of ['feature/new-vendor', '27670d2']) {
      server.reset();
      // Only the preview knows the name: nothing is live (the plain lookup is not_found).
      on('GET', '/v1/automations/payment-review', (req: { query: Record<string, string> }) =>
        req.query.version
          ? { ...automation, id: 'wf_previewxxxxxxxxxxxxxx' }
          : { status: 404, body: { error: { message: 'Automation not found' } } }
      );
      on('POST', '/v1/runs', { id: 'exec_1' });
      on('GET', '/v1/runs/exec_1', run('succeeded'));
      on('GET', /events/, { data: [], nextCursor: null });
      const r = await cli(['run', `payment-review@${version}`, '--input', 'amount=3']);
      expect(r.exitCode).toBe(0);
      const lookup = calls().find(
        (c) => c.method === 'GET' && c.path === '/v1/automations/payment-review'
      )!;
      expect(lookup.query).toEqual({ version, project: 'finance-ops' });
      const start = calls().find((c) => c.method === 'POST')!;
      // The server resolves the preview from the same address.
      expect(start.body).toMatchObject({
        project: 'finance-ops',
        automation: 'payment-review',
        version,
      });
    }
  });

  test('a preview that does not exist says how to find the previews', async () => {
    on('GET', '/v1/automations/payment-review', {
      status: 404,
      body: { error: { message: 'Automation not found' } },
    });
    const r = await cli(['run', 'payment-review@feature/gone', '--input', 'amount=3']);
    expect(r.exitCode).toBe(5);
    expect(r.json()).toMatchObject({
      error: {
        code: 'not_found',
        message: 'No preview of payment-review at feature/gone in project finance-ops.',
        next: ['eigenpal status'],
      },
    });
  });

  test('a branch without a preview, answered as a wrong version (400), says the same with its code', async () => {
    on('GET', '/v1/automations/payment-review', {
      status: 400,
      body: { code: 'validation_failed', message: '"gone" is not a version. Use live, ...' },
    });
    const r = await cli(['run', 'payment-review@gone', '--input', 'amount=3']);
    expect(r.exitCode).toBe(1);
    expect(r.json()).toMatchObject({
      error: {
        code: 'validation_failed',
        message: 'No preview of payment-review at gone in project finance-ops.',
        next: ['eigenpal status'],
      },
    });
  });

  test('a project that does not exist is what the error names, not the automation', async () => {
    on('GET', '/v1/automations/payment-review', {
      status: 404,
      body: { code: 'not_found', message: 'Automation not found' },
    });
    on('GET', '/v1/projects/finance-ops', {
      status: 404,
      body: { code: 'not_found', message: 'Project finance-ops not found.' },
    });
    const r = await cli(['run', 'payment-review@live', '--input', 'amount=3']);
    expect(r.exitCode).toBe(5);
    expect(r.json()).toMatchObject({
      error: {
        code: 'not_found',
        message: 'Project finance-ops not found.',
        next: ['eigenpal projects list'],
      },
    });
  });

  test('a release that does not exist names the release and where the releases are', async () => {
    on('GET', '/v1/automations/payment-review', automation);
    on('POST', '/v1/runs', {
      status: 404,
      body: { code: 'not_found', message: 'Version not found' },
    });
    const r = await cli(['run', 'payment-review@9.9.9', '--input', 'amount=3']);
    expect(r.exitCode).toBe(5);
    expect(r.json()).toMatchObject({
      error: {
        code: 'not_found',
        message: 'payment-review has no version 9.9.9 in project finance-ops.',
        hint: expect.stringContaining('eigenpal run finance-ops/payment-review@live'),
        next: ['eigenpal releases list --project finance-ops'],
      },
    });
  });

  test('a branch pushed a moment ago: run waits for its preview, and a wait that runs out exits 3 (not missing)', async () => {
    on('GET', '/v1/automations/payment-review', {
      status: 404,
      body: { error: { message: 'Automation not found' } },
    });
    on('GET', '/v1/projects/finance-ops/status', {
      previews: [
        {
          branch: 'feature/new-vendor',
          headCommit: 'a'.repeat(40),
          build: { id: 'bld_1', status: 'running', commitSha: 'a'.repeat(40) },
          previewed: false,
          waitingForSlot: false,
          problem: null,
        },
      ],
    });
    const r = await cli([
      'run',
      'payment-review@feature/new-vendor',
      '--input',
      'amount=3',
      '--timeout',
      '300ms',
    ]);
    expect(r.exitCode).toBe(3);
    expect(r.json()).toMatchObject({
      error: {
        code: 'timeout',
        message:
          'The preview of feature/new-vendor (commit aaaaaaa) was not ready within 300ms, so nothing was started.',
        next: ['eigenpal status'],
      },
    });
    expect(calls().some((c) => c.method === 'POST')).toBe(false);
  });

  test('a branch whose newest commit changes no project file runs its preview at once', async () => {
    on('GET', '/v1/projects/finance-ops/status', {
      previews: [
        {
          branch: 'feature/new-vendor',
          headCommit: 'b'.repeat(40),
          build: { id: 'bld_1', status: 'succeeded', commitSha: 'a'.repeat(40) },
          previewed: true,
          waitingForSlot: false,
          problem: null,
        },
      ],
    });
    on('GET', '/v1/automations/payment-review', automation);
    on('POST', '/v1/runs', { id: 'exec_1' });
    on('GET', '/v1/runs/exec_1', run('succeeded'));
    on('GET', /events/, { data: [], nextCursor: null });
    const r = await cli([
      'run',
      'payment-review@feature/new-vendor',
      '--input',
      'amount=3',
      '--timeout',
      '2s',
    ]);
    expect(r.exitCode).toBe(0);
    expect(calls().filter((c) => c.method === 'POST')).toHaveLength(1);
  });

  test("a preview whose build failed on EigenPal's side is not the branch's to fix", async () => {
    on('GET', '/v1/automations/payment-review', {
      status: 404,
      body: { error: { message: 'Automation not found' } },
    });
    let failureCause = 'eigenpal';
    on('GET', '/v1/projects/finance-ops/status', () => ({
      body: {
        previews: [
          {
            branch: 'feature/new-vendor',
            headCommit: 'a'.repeat(40),
            build: { id: 'bld_1', status: 'failed', commitSha: 'a'.repeat(40), failureCause },
            previewed: false,
            waitingForSlot: false,
            problem: 'The code sandbox could not be started.',
          },
        ],
      },
    }));
    const args = ['run', 'payment-review@feature/new-vendor', '--input', 'amount=3'];
    const ours = (await cli(args)).json<{ error: Record<string, unknown> }>().error;
    expect(ours).toMatchObject({ code: 'build_failed', next: ['eigenpal status'] });
    expect(ours.message).toContain('The code sandbox could not be started.');
    expect(ours.hint).toContain("on EigenPal's side");
    failureCause = 'project';
    const source = (await cli(args)).json<{ error: Record<string, unknown> }>().error;
    expect(source).toMatchObject({ next: ['eigenpal check'] });
  });

  test('<project>/<automation> runs it in that project', async () => {
    on('GET', '/v1/automations/payment-review', automation);
    on('POST', '/v1/runs', { id: 'exec_1' });
    on('GET', '/v1/runs/exec_1', run('succeeded'));
    on('GET', /events/, { data: [], nextCursor: null });
    const r = await cli(['run', 'other/payment-review@^1', '--input', 'amount=3']);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(calls().find((c) => c.method === 'POST')!.body).toMatchObject({
      project: 'other',
      automation: 'payment-review',
      version: '^1',
    });
  });

  test("an id of this clone's own live automation runs as its name; any other id goes to the server as an id", async () => {
    const id = 'wf_AH9soXr2Aq4firaYWGkS_';
    on('GET', `/v1/automations/${id}`, {
      ...automation,
      id,
      status: 'active',
      project: { id: 'prj_other', slug: 'other' },
    });
    on('GET', '/v1/automations/payment-review', automation);
    on('POST', '/v1/runs', { id: 'exec_1' });
    on('GET', '/v1/runs/exec_1', run('succeeded'));
    on('GET', /events/, { data: [], nextCursor: null });
    // The command line is on finance-ops: an id of another project is sent as the id it is, never a name.
    const r = await cli(['run', `${id}@^1`, '--input', 'amount=3']);
    expect(r.exitCode, r.stderr).toBe(0);
    const sent = calls().find((c) => c.method === 'POST')!.body as Record<string, unknown>;
    expect(sent).toMatchObject({ automation: id, version: '^1' });
    expect(sent.project).toBeUndefined();
    // One of the project the command line is on, and live, is that project's own name.
    server.reset();
    on('GET', '/v1/automations/payment-review', automation);
    on('POST', '/v1/runs', { id: 'exec_1' });
    on('GET', '/v1/runs/exec_1', run('succeeded'));
    on('GET', /events/, { data: [], nextCursor: null });
    on('GET', `/v1/automations/${id}`, {
      ...automation,
      id,
      status: 'active',
      project: { id: 'prj_fin', slug: 'finance-ops' },
    });
    const same = await cli(['run', id, '--input', 'amount=3']);
    expect(same.exitCode, same.stderr).toBe(0);
    expect(
      calls()
        .filter((c) => c.method === 'POST')
        .at(-1)!.body
    ).toMatchObject({
      project: 'finance-ops',
      automation: 'payment-review',
    });
    // An archived automation of this project is not its name any more: the id goes to the server.
    server.reset();
    on('POST', '/v1/runs', { id: 'exec_1' });
    on('GET', '/v1/runs/exec_1', run('succeeded'));
    on('GET', /events/, { data: [], nextCursor: null });
    on('GET', `/v1/automations/${id}`, {
      ...automation,
      id,
      status: 'archived',
      project: { id: 'prj_fin', slug: 'finance-ops' },
    });
    await cli(['run', id, '--input', 'amount=3']);
    expect(
      calls()
        .filter((c) => c.method === 'POST')
        .at(-1)!.body
    ).toMatchObject({ automation: id });
  });

  test.each([
    ['payment-review@latest', 'Use live'],
    ['payment-review@wfv_1', 'version row id'],
    ['workflows.payment-review', 'Name the automation alone'],
  ])('refuses the removed spelling %s and names the new form', async (text, hint) => {
    const r = await cli(['run', text, '--input', 'amount=1']);
    expect(r.exitCode).toBe(2);
    expect(r.json<{ error: { message: string } }>().error.message).toContain(hint);
    expect(calls().some((c) => c.method === 'POST')).toBe(false);
  });

  test('--no-wait returns the started run with next, exit 0', async () => {
    liveAutomation();
    on('POST', '/v1/runs', { id: 'exec_1', state: 'queued', kind: 'workflow' });
    const r = await cli(['run', 'payment-review@live', '--input', 'amount=1', '--no-wait']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({
      id: 'exec_1',
      status: 'queued',
      waitingFor: 'queued: waiting for a worker',
      next: ['eigenpal runs get exec_1 --wait --project finance-ops'],
    });
  });

  test('a timeout exits 3, says what the run still waits on, and next follows it', async () => {
    liveAutomation();
    on('POST', '/v1/runs', { id: 'exec_1' });
    on('GET', /events/, { data: [], nextCursor: null });
    let current: Obj = run('running');
    on('GET', '/v1/runs/exec_1', () => ({ body: current }));
    const sandboxWait = run('running', { steps: [] });
    (sandboxWait.timing as Obj).waitingForSandbox = true;
    // Queued while no worker runs (a release stopped it): says so instead of a plain "queued".
    const noWorker = run('queued');
    (noWorker.timing as Obj).waitingForWorker = true;
    for (const [body, waits] of [
      [run('running'), 'running its steps'],
      [sandboxWait, 'queued: waiting for a code sandbox to run its steps in (every one is busy)'],
      [
        run('running', { steps: [] }),
        'starting: a worker is preparing the run, no step has started',
      ],
      [
        noWorker,
        'queued: no worker is running right now (EigenPal is probably being updated); it starts when one is back',
      ],
      [run('queued'), 'queued: waiting for a worker'],
    ] as const) {
      current = body;
      const r = await cli([
        'run',
        'payment-review@live',
        '--input',
        'amount=1',
        '--timeout',
        '300ms',
      ]);
      expect(r.exitCode).toBe(3);
      expect(r.json()).toMatchObject({
        status: body.state,
        waitingFor: waits,
        next: ['eigenpal runs get exec_1 --wait --project finance-ops'],
      });
    }
    const human = await cli(['runs', 'get', 'exec_1', '--no-json']);
    expect(human.stdout).toContain('now: queued: waiting for a worker');
  });

  test('runs get shows the input the run was started with', async () => {
    on(
      'GET',
      '/v1/runs/exec_1',
      run('succeeded', { input: { args: { amount: 7200 }, files: [] } })
    );
    on('GET', /events/, { data: [], nextCursor: null });
    const r = await cli(['runs', 'get', 'exec_1']);
    expect(r.json()).toMatchObject({ input: { amount: 7200 } });
    expect(String(calls().find((c) => c.path === '/v1/runs/exec_1')!.query.expand)).toContain(
      'input'
    );
  });

  test('time waiting for a sandbox counts as queued, not running', async () => {
    liveAutomation();
    const waited = run('succeeded');
    // Created 10:00:00, a worker took it at 10:00:01, ended 10:00:09: 6 s of the 8 waited for a sandbox.
    (waited.timing as Obj).sandboxWaitMs = 6000;
    on('GET', '/v1/runs/exec_1', waited);
    on('GET', /events/, { data: [], nextCursor: null });
    const r = await cli(['runs', 'get', 'exec_1']);
    expect(r.json()).toMatchObject({ queuedMs: 7000, durationMs: 2000 });
  });

  test('waiting for a person returns at once, exit 0, with the review task in next', async () => {
    liveAutomation();
    on('POST', '/v1/runs', { id: 'exec_1' });
    on('GET', '/v1/runs/exec_1', run('waiting', { reviewTaskId: 'hrt_9' }));
    on('GET', /events/, { data: [], nextCursor: null });
    const r = await cli(['run', 'payment-review@live', '--input', 'amount=1']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({
      status: 'waiting',
      review: { id: 'hrt_9' },
      next: [
        'eigenpal reviews get hrt_9 --project finance-ops',
        'eigenpal runs get exec_1 --wait --project finance-ops',
      ],
    });
    // Dogfood R9 B3: exit 0 is documented, and piped stderr says the run is not finished.
    expect(r.stderr).toContain(
      'waiting: run exec_1 is not finished (exit 0, status waiting): it waits for a person: review hrt_9 holds it'
    );
  });

  test('a finished run keeps its approval: who decided, what and when', async () => {
    on(
      'GET',
      '/v1/runs/exec_1',
      run('succeeded', {
        humanReviews: [
          {
            taskId: 'hrt_9',
            step: 'Check invoice',
            sourceKind: 'workflow_step',
            status: 'approved',
            reviewer: 'Ana Novak',
            decidedAt: '2026-11-28T10:00:05.000Z',
            reason: null,
            createdAt: '2026-11-28T10:00:02.000Z',
          },
        ],
      })
    );
    on('GET', /events/, { data: [], nextCursor: null });
    const r = await cli(['runs', 'get', 'exec_1']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({
      status: 'succeeded',
      review: {
        id: 'hrt_9',
        status: 'approved',
        step: 'Check invoice',
        reviewer: 'Ana Novak',
        decidedAt: '2026-11-28T10:00:05.000Z',
      },
    });
    const human = await cli(['runs', 'get', 'exec_1', '--no-json']);
    expect(human.stdout).toContain('reviewed: approved by Ana Novak at 2026-11-28T10:00:05.000Z');
  });

  test('a run waiting for a review that the key cannot open says so', async () => {
    const step = (name: string, reviewTaskId: string | null) => ({
      id: `st_${name}`,
      name,
      state: 'waiting',
      error: null,
      waitingOn: { kind: 'review', reviewTaskId },
    });
    let current: Obj = run('waiting', { steps: [step('check', null)] });
    on('GET', '/v1/runs/exec_1', () => ({ body: current }));
    on('GET', /events/, { data: [], nextCursor: null });
    const closed = await cli(['runs', 'get', 'exec_1']);
    expect(closed.json()).toMatchObject({
      waitingFor:
        'a person: a review that this key cannot open holds it (a reviewer decides it in Studio)',
      review: null,
      next: ['eigenpal runs get exec_1 --wait --project finance-ops'],
    });

    current = run('waiting', {
      reviewTaskId: 'hrt_9',
      steps: [step('check', null), step('sign', 'hrt_9')],
    });
    const both = await cli(['runs', 'get', 'exec_1']);
    expect(both.json<{ waitingFor: string }>().waitingFor).toBe(
      'a person: review hrt_9 holds it, and so does a review that this key cannot open'
    );

    // The server names the newest review only: here the closed one, so the open one is on its step.
    current = run('waiting', { steps: [step('sign', 'hrt_9'), step('check', null)] });
    const older = await cli(['runs', 'get', 'exec_1']);
    expect(older.json()).toMatchObject({
      waitingFor: 'a person: review hrt_9 holds it, and so does a review that this key cannot open',
      review: { id: 'hrt_9', status: 'pending' },
      next: [
        'eigenpal reviews get hrt_9 --project finance-ops',
        'eigenpal runs get exec_1 --wait --project finance-ops',
      ],
    });

    // An agent's run has no steps: it says only since when it waits for a review.
    const agent = run('waiting', { kind: 'agent' });
    current = {
      ...agent,
      timing: { ...(agent.timing as Obj), reviewWaitSince: '2026-11-28T10:00:00.000Z' },
    };
    const agentRun = await cli(['runs', 'get', 'exec_1']);
    expect(agentRun.json<{ waitingFor: string }>().waitingFor).toBe(
      'a person: a review that this key cannot open holds it (a reviewer decides it in Studio)'
    );
  });

  test('a run waiting on the agent it started says so, not that a person holds it', async () => {
    const parent = run('waiting', {
      steps: [{ id: 'st_1', name: 'readReceipts', state: 'waiting', error: 'child_invoke:aex_7' }],
    });
    let current: Obj = parent;
    on('GET', '/v1/runs/exec_1', () => ({ body: current }));
    const child: Obj = { ...run('queued'), id: 'aex_7', kind: 'agent' };
    on('GET', '/v1/runs/aex_7', () => ({ body: child }));
    on('GET', /events/, { data: [], nextCursor: null });
    const r = await cli(['runs', 'get', 'exec_1']);
    const record = r.json<{ waitingFor: string; steps: Array<{ error: string | null }> }>();
    expect(record.waitingFor).toBe('another run it started: aex_7 (queued)');
    // The wait reason is not an error.
    expect(record.steps[0]!.error).toBeNull();

    // A newer server says what the step waits for in `waitingOn`.
    current = run('waiting', {
      steps: [
        {
          id: 'st_1',
          name: 'readReceipts',
          state: 'waiting',
          error: null,
          waitingOn: { kind: 'run', runId: 'aex_7' },
        },
      ],
    });
    child.state = 'running';
    const again = await cli(['runs', 'get', 'exec_1']);
    expect(again.json<{ waitingFor: string }>().waitingFor).toBe(
      'another run it started: aex_7 (running)'
    );

    // a-haiku, 3 Dec 2026: read in the moment between the agent's end and the parent going back to the
    // queue, it said the run waited for a finished agent run (the review it reached next was not named).
    child.state = 'succeeded';
    const resumed = await cli(['runs', 'get', 'exec_1']);
    expect(resumed.json<{ waitingFor: string }>().waitingFor).toBe(
      'resuming: aex_7 (succeeded) ended, the run carries on'
    );
  });

  // c-sonnet, 3 Dec 2026: `runs get --wait` exited 0 with status "waiting" while the run waited on the
  // agent it had started, so a script took an unfinished run for a finished one.
  test('--wait follows a run that waits on a run it started, until it ends', async () => {
    const waitingOnChild = run('waiting', {
      steps: [
        {
          id: 'st_1',
          name: 'secondRead',
          state: 'waiting',
          error: null,
          waitingOn: { kind: 'run', runId: 'aex_7' },
        },
      ],
    });
    let polls = 0;
    on('GET', '/v1/runs/exec_1', () => ({
      body: ++polls < 3 ? waitingOnChild : run('succeeded'),
    }));
    on('GET', '/v1/runs/aex_7', { ...run('running'), id: 'aex_7', kind: 'agent' });
    on('GET', /events/, { data: [], nextCursor: null });
    const r = await cli(['runs', 'get', 'exec_1', '--wait', '--timeout', '30s']);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.json()).toMatchObject({ status: 'succeeded' });
    expect(polls).toBeGreaterThanOrEqual(3);
  }, 20_000);

  test('--wait stops at a run whose child run waits for a person', async () => {
    on(
      'GET',
      '/v1/runs/exec_1',
      run('waiting', {
        steps: [
          {
            id: 'st_1',
            name: 'secondRead',
            state: 'waiting',
            error: null,
            waitingOn: { kind: 'run', runId: 'exec_9' },
          },
        ],
      })
    );
    on('GET', '/v1/runs/exec_9', { ...run('waiting', { reviewTaskId: 'hrt_9' }), id: 'exec_9' });
    on('GET', /events/, { data: [], nextCursor: null });
    const r = await cli(['runs', 'get', 'exec_1', '--wait', '--timeout', '30s']);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.json()).toMatchObject({ status: 'waiting' });
  });

  test('a failed run prints the record with its error and exits 1', async () => {
    liveAutomation();
    on('POST', '/v1/runs', { id: 'exec_1' });
    on('GET', '/v1/runs/exec_1', run('failed'));
    on('GET', /events/, { data: [], nextCursor: null });
    const r = await cli(['run', 'payment-review@live', '--input', 'amount=9000']);
    expect(r.exitCode).toBe(1);
    expect(r.json()).toMatchObject({
      status: 'failed',
      error: { code: 'step_failed', message: 'Step decide failed: limit exceeded', step: 'decide' },
      next: [
        'eigenpal runs get exec_1 --full --project finance-ops',
        'eigenpal runs logs exec_1 --project finance-ops',
      ],
    });
  });

  test('a generic run error without a step names the failed step and its error, first for a person', async () => {
    on('GET', '/v1/runs/exec_1', {
      ...run('failed'),
      error: { code: 'running_failed', message: 'Run failed while running.', retryable: false },
    });
    // The failed step's LLM call names the model and provider (which key failed).
    on('GET', '/v1/runs/exec_1/steps/st_2', {
      models: [{ model: 'claude-sonnet-5-5', provider: 'anthropic' }],
    });
    const r = await cli(['runs', 'get', 'exec_1']);
    expect(r.json()).toMatchObject({
      error: {
        code: 'running_failed',
        message: 'Step decide failed: limit exceeded',
        step: 'decide',
        model: 'claude-sonnet-5-5',
        provider: 'anthropic',
      },
    });
    const human = await cli(['runs', 'get', 'exec_1', '--no-json']);
    expect(human.stdout.split('\n')[1]).toBe('  error: Step decide failed: limit exceeded');
    expect(human.stdout.split('\n')[2]).toBe('  model: claude-sonnet-5-5 (anthropic)');
  });

  test("a provider's raw error body in the message is read out as error.upstream", async () => {
    // R6 (Haiku T3): the message held the provider's JSON; a script had to parse it.
    const raw =
      '400 {"type":"error","error":{"type":"invalid_request_error","message":"max_tokens: 64000 > 32000"}}';
    const failed = run('failed');
    const steps = failed.steps as Obj[];
    steps[1] = { ...steps[1], error: raw };
    on('GET', '/v1/runs/exec_1', failed);
    on('GET', '/v1/runs/exec_1/steps/st_2', {
      models: [{ model: 'claude-sonnet-5-5', provider: 'anthropic' }],
    });
    const r = await cli(['runs', 'get', 'exec_1']);
    expect(r.json()).toMatchObject({
      error: {
        message: `Step decide failed: ${raw}`,
        upstream: {
          provider: 'anthropic',
          status: 400,
          type: 'invalid_request_error',
          message: 'max_tokens: 64000 > 32000',
        },
      },
    });
    // Without a JSON body there is nothing to read out.
    server.reset();
    on('GET', '/v1/runs/exec_1', run('failed'));
    expect((await cli(['runs', 'get', 'exec_1'])).json<{ error: Obj }>().error.upstream).toBeNull();
  });

  test('runs logs --follow gives each event of a step that runs again, and what was stored late', async () => {
    const event = (id: string, type: string, second: string, message?: string) => ({
      id,
      type,
      timestamp: `2026-11-28T10:00:${second}.000Z`,
      message,
      metadata: { step: 'score' },
    });
    const started = (second: string) => event('step:1:started', 'step.started', second);
    // What is stored each time the run's state was read; the last read finds it ended.
    const stored = [
      [started('02')],
      [started('30'), event('step:1:failure', 'step.failure', '04', 'Timed out')],
      [
        started('50'),
        event('step:1:success', 'step.success', '51'),
        event('out:1:1:0', 'step.output', '03', 'late line'),
      ],
    ];
    let reads = 0;
    on('GET', '/v1/runs/exec_1', () => run(++reads < stored.length ? 'running' : 'succeeded'));
    on('GET', '/v1/runs/exec_1/events', (call) => ({
      data: stored[reads - 1]!.filter((e) => e.timestamp > (call.query.cursor ?? '')).sort((a, b) =>
        a.timestamp.localeCompare(b.timestamp)
      ),
      nextCursor: null,
    }));
    const r = await cli(['runs', 'logs', 'exec_1', '--follow']);
    expect(r.exitCode).toBe(0);
    expect(r.stdout.trimEnd().split('\n')).toEqual([
      '10:00:02Z ▸ score',
      '10:00:04Z ✗ score',
      '    Timed out',
      '10:00:30Z ▸ score',
      '10:00:03Z   │ late line',
      '10:00:50Z ▸ score',
      '10:00:51Z ✓ score',
    ]);
  }, 15_000);

  test('--jsonl prints events, then the run last', async () => {
    liveAutomation();
    on('POST', '/v1/runs', { id: 'exec_1' });
    on('GET', '/v1/runs/exec_1', run('succeeded'));
    on('GET', /events/, {
      data: [
        {
          id: 'e1',
          type: 'step.started',
          timestamp: '2026-11-28T10:00:02Z',
          metadata: { step: 'score' },
        },
      ],
    });
    const r = await cli(['run', 'payment-review@live', '--input', 'amount=1', '--jsonl']);
    expect(r.exitCode).toBe(0);
    const lines = r.stdout
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Obj);
    expect(lines[0]).toMatchObject({ runId: 'exec_1', event: { type: 'step.started' } });
    expect(lines.at(-1)).toMatchObject({ id: 'exec_1', status: 'succeeded' });
  });

  test('a name nothing has is not_found (exit 5)', async () => {
    const r = await cli(['run', 'nothing-here@live', '--no-wait']);
    expect(r.exitCode).toBe(5);
    expect(r.json()).toMatchObject({
      error: { code: 'not_found', next: ['eigenpal automations list --live'] },
    });
  });

  test('run list hints runs list (no automation named list here)', async () => {
    const r = await cli(['run', 'list']);
    expect(r.exitCode).toBe(2);
    expect(r.json()).toMatchObject({ error: { code: 'unknown_command' } });
  });
});

/** finance-ops and finance-ops-r1 both have an invoice-extraction (the R4 bed). */
function twoProjects() {
  const rows = [
    {
      id: 'wf_finxxxxxxxxxxxxxxxxxx',
      kind: 'workflow',
      name: 'invoice-extraction',
      project: { id: 'prj_1', slug: 'finance-ops' },
    },
    {
      id: 'wf_r1xxxxxxxxxxxxxxxxxxx',
      kind: 'workflow',
      name: 'invoice-extraction',
      project: { id: 'prj_r1', slug: 'finance-ops-r1' },
    },
  ];
  on('GET', '/v1/automations', (req) => ({
    body: {
      data: rows.filter(
        (row) =>
          !req.query.project ||
          (req.query.project === 'finance-ops' ? 'prj_1' : req.query.project) === row.project.id
      ),
    },
  }));
  on('GET', '/v1/projects', {
    data: [
      { id: 'prj_1', slug: 'finance-ops' },
      { id: 'prj_r1', slug: 'finance-ops-r1' },
    ],
  });
  on('GET', '/v1/runs', (req) => ({
    body: {
      data:
        req.query.automation === 'invoice-extraction' ? [run('failed', { id: 'exec_fin' })] : [],
      nextCursor: null,
    },
  }));
}

describe('a review step of an evaluation', () => {
  test('is marked simulated, a real one is not', () => {
    const step = {
      name: 'legalSignoff',
      state: 'succeeded',
      input: { data: {}, _humanReviewEvaluation: { version: 1, simulated: true } },
      output: {},
    };
    const simulated = stepView(step, true, 'exec_1');
    expect(simulated.simulatedReview).toBe(true);
    expect(String(simulated.note)).toContain('Simulated review');
    const real = stepView({ ...step, input: { data: {} } }, true, 'exec_1');
    expect(real.simulatedReview).toBeUndefined();
  });
});

describe('runs list --automation and draft runs', () => {
  test('sends the name in its project, so the server adds your draft runs of it', async () => {
    // A draft run (`eigenpal run payment-review` in a clone) is stored under the draft's own id,
    // which only the server can name; it does so for a name in a project (Terra T2, R6).
    for (const argv of [
      ['runs', 'list', '--automation', 'payment-review', '--project', 'finance-ops'],
      // No project named: the one project that has the name.
      ['runs', 'list', '--automation', 'payment-review'],
    ]) {
      server.reset();
      on('GET', '/v1/automations', {
        data: [
          {
            id: 'wf_livexxxxxxxxxxxxxxxxx',
            kind: 'workflow',
            name: 'payment-review',
            project: { id: 'prj_1', slug: 'finance-ops' },
          },
        ],
      });
      on('GET', '/v1/runs', (req) => ({
        body: {
          data:
            req.query.automation === 'payment-review' && req.query.project
              ? [run('succeeded', { id: 'exec_draft' })]
              : [],
          nextCursor: null,
        },
      }));
      const r = await server.run(argv, { env: { NO_COLOR: '1' } });
      expect(r.exitCode).toBe(0);
      expect(r.json<{ items: Obj[] }>().items.map((i) => i.id)).toEqual(['exec_draft']);
      expect(calls().find((c) => c.path === '/v1/runs')!.query.automation).toBe('payment-review');
    }
  });
});

describe('runs list --kind', () => {
  test('filters by extractor, and a run says the kind it is in the list and in detail', async () => {
    server.reset();
    const run = { id: 'exec_x', kind: 'extractor', automation: 'invoice', state: 'succeeded' };
    on('GET', '/v1/runs', { data: [run], nextCursor: null });
    on('GET', '/v1/runs/exec_x', run);
    const listed = await server.run(['runs', 'list', '--kind', 'extractor']);
    expect(listed.exitCode).toBe(0);
    const call = calls().find((c) => c.path === '/v1/runs')!;
    expect(new URLSearchParams(call.search).get('kind')).toBe('extractor');
    expect(listed.json<{ items: unknown[] }>().items).toMatchObject([{ kind: 'extractor' }]);
    const detail = await server.run(['runs', 'get', 'exec_x']);
    expect(detail.json()).toMatchObject({ kind: 'extractor' });
    expect((await server.run(['runs', 'list', '--kind', 'queue'])).exitCode).toBe(2);
  });
});

describe('runs list --tag', () => {
  test('repeats the key for several tags, the server lists runs with any of them', async () => {
    server.reset();
    on('GET', '/v1/runs', { data: [], nextCursor: null });
    const r = await server.run(['runs', 'list', '--tag', 'nightly', '--tag', 'smoke'], {
      env: { NO_COLOR: '1' },
    });
    expect(r.exitCode).toBe(0);
    const call = calls().find((c) => c.path === '/v1/runs')!;
    expect(new URLSearchParams(call.search).getAll('tag')).toEqual(['nightly', 'smoke']);
  });
});

/** A linked clone of finance-ops in the fake's folder holding `finance/<name>/workflow.ts`; returns cleanup. */
function cloneWith(name: string): () => void {
  const made = ['eigenpal.config.ts', '.eigenpal', 'finance'];
  writeFileSync(join(dir, 'eigenpal.config.ts'), 'export default {};\n');
  mkdirSync(join(dir, '.eigenpal'), { recursive: true });
  writeFileSync(
    join(dir, '.eigenpal/project.json'),
    JSON.stringify({
      version: 1,
      name: 'finance-ops',
      baseUrl: server.url,
      gitRepositoryPath: 'prj_1',
      remoteUrl: `${server.url}/projects/prj_1.git`,
      project: { id: 'prj_1', slug: 'finance-ops' },
    })
  );
  mkdirSync(join(dir, `finance/${name}`), { recursive: true });
  writeFileSync(
    join(dir, `finance/${name}/workflow.ts`),
    "import { createWorkflow } from '@eigenpal/automations';\nexport default createWorkflow({});\n"
  );
  return () => {
    for (const entry of made) rmSync(join(dir, entry), { recursive: true, force: true });
  };
}

describe('runs list outside a clone (F11)', () => {
  test('no project named: every row names its project (JSON and a PROJECT column)', async () => {
    // T3 Sonnet (R8): runs of finance-ops-r4 and -r1 mixed, with nothing in a row saying which.
    on('GET', '/v1/projects', {
      data: [
        { id: 'prj_1', slug: 'finance-ops' },
        { id: 'prj_4', slug: 'finance-ops-r4' },
      ],
    });
    const other = run('succeeded', { id: 'exec_4', project: 'finance-ops-r4' });
    on('GET', '/v1/runs', { data: [other, run('succeeded')], nextCursor: null });
    const r = await server.run(['runs', 'list'], { env: { NO_COLOR: '1' } });
    expect(r.exitCode).toBe(0);
    expect(r.json<{ items: Obj[] }>().items.map((i) => [i.id, i.project])).toEqual([
      ['exec_4', 'finance-ops-r4'],
      ['exec_1', 'finance-ops'],
    ]);
    const human = await server.run(['runs', 'list', '--no-json'], { env: { NO_COLOR: '1' } });
    expect(human.stdout.split('\n')[0]).toMatch(/^RUN\s+PROJECT\s+AUTOMATION/);
    expect(human.stdout).toContain('finance-ops-r4');
  });

  test('next keeps --project when the command named it; in a clone it does not need to', async () => {
    // T3 Haiku (R8): the hints dropped the --project the command was run with.
    on('GET', /^\/v1\/runs\/exec_1$/, run('failed'));
    const outside = await cli(['runs', 'get', 'exec_1']);
    expect(outside.json<{ next: string[] }>().next).toEqual([
      'eigenpal runs get exec_1 --full --project finance-ops',
      'eigenpal runs logs exec_1 --project finance-ops',
    ]);
    const cleanup = cloneWith('payment-review');
    try {
      const inClone = await server.run(['runs', 'get', 'exec_1'], { env: { NO_COLOR: '1' } });
      expect(inClone.json<{ next: string[] }>().next).toEqual([
        'eigenpal runs get exec_1 --full',
        'eigenpal runs logs exec_1',
      ]);
    } finally {
      cleanup();
    }
  });
});

describe('runs list of a local automation that was never released', () => {
  test('in a clone, --automation finds your draft runs without the server knowing the name', async () => {
    // Terra B1 (R7): a new automation with draft runs answered not_found "in project prj_...".
    const cleanup = cloneWith('invoice-total-check');
    try {
      on('GET', '/v1/automations', { data: [] });
      on('GET', '/v1/projects', { data: [{ id: 'prj_1', slug: 'finance-ops' }] });
      on('GET', '/v1/runs', (req) => ({
        body: {
          data:
            req.query.automation === 'invoice-total-check' && req.query.project === 'prj_1'
              ? [run('succeeded', { id: 'exec_draft' })]
              : [],
          nextCursor: null,
        },
      }));
      const r = await server.run(['runs', 'list', '--automation', 'invoice-total-check'], {
        env: { NO_COLOR: '1' },
      });
      expect(r.exitCode, r.stderr).toBe(0);
      expect(r.json<{ items: Obj[] }>().items.map((i) => i.id)).toEqual(['exec_draft']);
      // `reviews list` finds the reviews those runs wait for the same way.
      on('GET', '/v1/reviews', { data: [], nextCursor: null });
      const reviews = await server.run(['reviews', 'list', '--automation', 'invoice-total-check'], {
        env: { NO_COLOR: '1' },
      });
      expect(reviews.exitCode, reviews.stdout).toBe(0);
      expect(calls().find((c) => c.path === '/v1/reviews')!.query).toMatchObject({
        automation: 'invoice-total-check',
        project: 'prj_1',
      });
      // A name that is neither on the server nor in this clone names the project by slug.
      const missing = await server.run(['runs', 'list', '--automation', 'nope'], {
        env: { NO_COLOR: '1' },
      });
      expect(missing.exitCode).toBe(5);
      expect(missing.json<Obj>().error).toMatchObject({
        code: 'not_found',
        message: 'There is no automation named "nope" in project finance-ops.',
      });
    } finally {
      cleanup();
    }
  });
});

describe('an automation name several projects use', () => {
  test('runs list --automation looks the name up in the named project', async () => {
    twoProjects();
    const r = await cli([
      'runs',
      'list',
      '--automation',
      'invoice-extraction',
      '--status',
      'failed',
    ]);
    expect(r.exitCode).toBe(0);
    expect(r.json<{ items: Obj[] }>().items.map((i) => i.id)).toEqual(['exec_fin']);
    const lookup = calls().find((c) => c.path === '/v1/automations')!;
    expect(lookup.query).toMatchObject({ search: 'invoice-extraction', project: 'finance-ops' });
    expect(calls().find((c) => c.path === '/v1/runs')!.query).toMatchObject({
      project: 'finance-ops',
      automation: 'invoice-extraction',
      state: 'failed',
    });
  });

  test('with no project, runs list is ambiguous_project (exit 2) naming the candidates', async () => {
    twoProjects();
    const r = await server.run(['runs', 'list', '--automation', 'invoice-extraction'], {
      env: { NO_COLOR: '1' },
    });
    expect(r.exitCode).toBe(2);
    expect(r.json()).toMatchObject({
      error: {
        code: 'ambiguous_project',
        exitCode: 2,
        candidates: ['finance-ops/invoice-extraction', 'finance-ops-r1/invoice-extraction'],
        next: [
          'eigenpal runs list --automation invoice-extraction --project finance-ops',
          'eigenpal runs list --automation invoice-extraction --project finance-ops-r1',
        ],
      },
    });
    expect(calls().some((c) => c.path === '/v1/runs')).toBe(false);
  });

  test("the server's 409 ambiguous_project (a name lookup, no project) reads the same", async () => {
    twoProjects();
    on('GET', '/v1/automations/invoice-extraction', {
      status: 409,
      body: {
        message:
          'invoice-extraction is ambiguous: it exists in the projects finance-ops, finance-ops-r1. Pass the project with --project <slug>.',
        code: 'ambiguous_project',
        projects: ['finance-ops', 'finance-ops-r1'],
      },
    });
    const r = await server.run(
      ['datasets', 'reviews', 'list', '--automation', 'invoice-extraction'],
      {
        env: { NO_COLOR: '1' },
      }
    );
    expect(r.exitCode).toBe(2);
    expect(r.json()).toMatchObject({
      error: {
        code: 'ambiguous_project',
        candidates: ['finance-ops/invoice-extraction', 'finance-ops-r1/invoice-extraction'],
        next: [
          'eigenpal datasets reviews list --automation invoice-extraction --project finance-ops',
          'eigenpal datasets reviews list --automation invoice-extraction --project finance-ops-r1',
        ],
      },
    });
  });

  test('a name the project does not have is not_found, never an empty list', async () => {
    twoProjects();
    const r = await cli(['runs', 'list', '--automation', 'payment-review']);
    expect(r.exitCode).toBe(5);
    expect(r.json()).toMatchObject({ error: { code: 'not_found' } });
  });

  test('a later release does not hide the failed run of an earlier one', async () => {
    // The automation is one row per project and name, whatever release is live: its id
    // names the runs of every version, so the run of 1.7.0 is listed while 1.8.0 is live.
    twoProjects();
    on('GET', '/v1/automations', (req) => ({
      body: {
        data:
          req.query.project === 'finance-ops'
            ? [
                {
                  id: 'wf_finxxxxxxxxxxxxxxxxxx',
                  kind: 'workflow',
                  name: 'invoice-extraction',
                  project: { id: 'prj_1', slug: 'finance-ops' },
                  version: '1.8.0',
                },
              ]
            : [],
      },
    }));
    on('GET', '/v1/runs', (req) => ({
      body: {
        data:
          req.query.automation === 'invoice-extraction'
            ? [run('failed', { id: 'exec_fin', automation: 'invoice-extraction' })]
            : [],
        nextCursor: null,
      },
    }));
    const r = await cli([
      'runs',
      'list',
      '--automation',
      'invoice-extraction',
      '--status',
      'failed',
    ]);
    expect(r.exitCode).toBe(0);
    expect(r.json<{ items: Obj[] }>().items.map((i) => i.id)).toEqual(['exec_fin']);
    const query = calls().find((c) => c.path === '/v1/runs')!.query;
    expect(query).toMatchObject({ automation: 'invoice-extraction', project: 'finance-ops' });
    expect(Object.keys(query)).not.toContain('version');
  });
});

describe('runs', () => {
  test('list maps the six words to stored statuses and wraps the server cursor', async () => {
    on('GET', '/v1/automations', {
      data: [
        {
          id: 'wf_1xxxxxxxxxxxxxxxxxxxx',
          kind: 'workflow',
          name: 'payment-review',
          project: { id: 'prj_1', slug: 'finance-ops' },
        },
      ],
    });
    on('GET', '/v1/runs', (req) => ({
      body: {
        data: [run('failed')],
        nextCursor: req.query.cursor ? null : 'srv_2',
      },
    }));
    const r = await cli([
      'runs',
      'list',
      '--status',
      'failed',
      '--automation',
      'payment-review',
      '--limit',
      '1',
    ]);
    expect(r.exitCode).toBe(0);
    const doc = r.json<{ items: Obj[]; nextCursor: string }>();
    expect(doc.items).toEqual([
      {
        id: 'exec_1',
        automation: 'payment-review',
        project: 'finance-ops',
        kind: 'workflow',
        source: 'live',
        trigger: null,
        parentRunId: null,
        status: 'failed',
        // The list's order: when the run was created, not when a worker started it.
        createdAt: '2026-11-28T10:00:00.000Z',
        startedAt: '2026-11-28T10:00:01.000Z',
        durationMs: null,
        error: {
          code: 'step_failed',
          reason: null,
          step: 'decide',
          message: 'Step decide failed: limit exceeded',
        },
        review: null,
        url: `${server.url}/finance-ops/runs?selected=exec_1`,
      },
    ]);
    const query = calls().find((c) => c.path === '/v1/runs')!.query;
    expect(query.state).toBe('failed');
    expect(query.status).toBeUndefined();
    expect(query.automation).toBe('payment-review');
    expect(query.limit).toBe('1');
    // One automation's runs include those another run started.
    expect(query.parent).toBeUndefined();
    const next = await cli(['runs', 'list', '--cursor', doc.nextCursor]);
    expect(next.json()).toMatchObject({ nextCursor: null });
    expect(calls().at(-1)!.query.cursor).toBe('srv_2');
    // Without one, the agents and sub-workflows a step started show under their run, not as rows.
    expect(calls().at(-1)!.query.parent).toBe('none');
  });

  // c-sonnet, 4 Dec 2026: FAILED AT read `reading/rejectNotContract: reading/rejectNotContract: The uploaded ...`.
  test('list names the failed step once when the message starts with it', async () => {
    on('GET', '/v1/runs', {
      data: [
        run('failed', {
          error: {
            code: 'running_failed',
            step: 'reading/reject',
            message: 'reading/reject: Not a contract',
          },
        }),
      ],
      nextCursor: null,
    });
    const human = await cli(['runs', 'list', '--no-json']);
    expect(human.stdout).toContain('reading/reject: Not a contract');
    expect(human.stdout).not.toContain('reading/reject: reading/reject');
  });

  test('list names the failed step of a run whose error does not, from its steps', async () => {
    const generic = {
      ...run('failed'),
      error: { code: 'running_failed', message: 'Run failed while running.' },
    };
    on('GET', '/v1/runs', {
      data: [generic, run('succeeded', { id: 'exec_2' })],
      nextCursor: null,
    });
    on('GET', '/v1/runs/exec_1', generic);
    const r = await cli(['runs', 'list']);
    const items = r.json<{ items: Obj[] }>().items;
    expect(items.map((i) => i.error)).toEqual([
      {
        code: 'running_failed',
        reason: null,
        step: 'decide',
        message: 'Step decide failed: limit exceeded',
      },
      null,
    ]);
    const human = await cli(['runs', 'list', '--no-json']);
    expect(human.stdout).toContain('FAILED AT');
    expect(human.stdout).toMatch(/exec_1 .* decide: limit exceeded/);
  });

  test('list --since 2h sends a date; a bad --until exits 2', async () => {
    on('GET', '/v1/runs', { data: [], nextCursor: null });
    const ok = await cli(['runs', 'list', '--since', '2h']);
    expect(ok.exitCode).toBe(0);
    const from = calls().at(-1)!.query.createdAfter!;
    expect(Date.now() - Date.parse(from)).toBeGreaterThan(7_100_000);
    const bad = await cli(['runs', 'list', '--until', 'soon']);
    expect(bad.exitCode).toBe(2);
  });

  test('get --step shows that step in full; an unknown step names the steps', async () => {
    on('GET', '/v1/runs/exec_1', run('succeeded'));
    on('GET', '/v1/runs/exec_1/steps/st_1', {
      input: { amount: 1 },
      output: { score: 0.4 },
    });
    const r = await cli(['runs', 'get', 'exec_1', '--step', 'score']);
    expect(r.exitCode).toBe(0);
    expect(r.json<{ steps: Obj[] }>().steps).toEqual([
      {
        name: 'score',
        status: 'succeeded',
        durationMs: 12,
        error: null,
        input: { amount: 1 },
        output: { score: 0.4 },
        startedAt: null,
        endedAt: null,
        models: [],
        note: null,
      },
    ]);
    const missing = await cli(['runs', 'get', 'exec_1', '--step', 'nope']);
    expect(missing.exitCode).toBe(5);
    expect(missing.json()).toMatchObject({ error: { hint: 'Its steps are: score, decide.' } });
  });

  test('get --step given twice shows both steps; a person sees the steps, not the whole run', async () => {
    // A repeated --step kept only the last name, and the terminal printed the whole run for any name.
    on('GET', '/v1/runs/exec_1', run('succeeded'));
    on('GET', '/v1/runs/exec_1/steps/st_1', { input: { amount: 1 }, output: { score: 0.4 } });
    on('GET', '/v1/runs/exec_1/steps/st_2', { input: { score: 0.4 }, output: { ok: true } });
    const r = await cli(['runs', 'get', 'exec_1', '--step', 'score', '--step', 'decide']);
    expect(r.exitCode).toBe(0);
    expect(r.json<{ steps: Obj[] }>().steps.map((s) => [s.name, s.output])).toEqual([
      ['score', { score: 0.4 }],
      ['decide', { ok: true }],
    ]);
    const human = await cli(['runs', 'get', 'exec_1', '--step', 'decide', '--no-json']);
    expect(human.stdout).toContain('step decide');
    expect(human.stdout).toContain('"score": 0.4');
    expect(human.stdout).not.toContain('step score');
    // The run's own output is not printed around the step.
    expect(human.stdout).not.toMatch(/^output:/m);
    // A name that is not a step fails before any step is read.
    const missing = await cli(['runs', 'get', 'exec_1', '--step', 'score', '--step', 'nope']);
    expect(missing.exitCode).toBe(5);
  });

  test('get --step of a failed step without input or output: its duration from its times, and why', async () => {
    on('GET', '/v1/runs/exec_1', run('failed'));
    on('GET', '/v1/runs/exec_1/steps/st_2', {
      name: 'decide',
      state: 'failed',
      durationMs: null,
      error: 'limit exceeded',
      input: null,
      output: null,
      startedAt: '2026-11-28T10:00:02.000Z',
      completedAt: '2026-11-28T10:00:03.500Z',
    });
    const r = await cli(['runs', 'get', 'exec_1', '--step', 'decide']);
    expect(r.exitCode).toBe(0);
    const [step] = r.json<{ steps: Obj[] }>().steps;
    expect(step).toMatchObject({
      name: 'decide',
      status: 'failed',
      durationMs: 1500,
      input: null,
      output: null,
      note: 'A failed step has no output, and the server kept no input for it (a code step records what it read only when it succeeds). Its error is above. `eigenpal runs logs exec_1` shows what it printed.',
    });
  });

  test('get of an unknown run is not_found with the list command', async () => {
    const r = await cli(['runs', 'get', 'exec_404']);
    expect(r.exitCode).toBe(5);
    expect(r.json()).toMatchObject({ error: { code: 'not_found', next: ['eigenpal runs list'] } });
  });

  test('get --wait of a failed run exits 1; without --wait it exits 0', async () => {
    on('GET', '/v1/runs/exec_1', run('failed'));
    expect((await cli(['runs', 'get', 'exec_1'])).exitCode).toBe(0);
    expect((await cli(['runs', 'get', 'exec_1', '--wait'])).exitCode).toBe(1);
  });

  test('cancel needs --yes without a terminal, shows the plan with --dry-run, cancels with --yes', async () => {
    let cancelled = false;
    let left = 0;
    on('GET', '/v1/runs/exec_1', () => ({ body: run(cancelled ? 'cancelled' : 'running') }));
    on('POST', '/v1/runs/exec_1/cancel', () => {
      cancelled = true;
      return { body: { id: 'exec_1', cancellation: { stoppedRuns: left } } };
    });
    const refused = await cli(['runs', 'cancel', 'exec_1']);
    expect(refused.exitCode).toBe(2);
    expect(refused.json()).toMatchObject({
      error: { code: 'confirmation_required', applied: false, plan: { run: 'exec_1' } },
    });
    const plan = await cli(['runs', 'cancel', 'exec_1', '--dry-run']);
    expect(plan.exitCode).toBe(0);
    expect(plan.json()).toMatchObject({
      applied: false,
      plan: { summary: 'Cancel run exec_1 of payment-review' },
    });
    expect(cancelled).toBe(false);
    const done = await cli(['runs', 'cancel', 'exec_1', '--yes']);
    expect(done.exitCode).toBe(0);
    expect(done.json()).toMatchObject({ id: 'exec_1', status: 'cancelled', changed: true });
    const again = await cli(['runs', 'cancel', 'exec_1', '--yes']);
    expect(again.json()).toMatchObject({ changed: false });
    // An interrupted cancel left a run open below it: asked again, it says that it stopped it.
    left = 1;
    const posts = () => calls().filter((c) => c.method === 'POST').length;
    const before = posts();
    expect((await cli(['runs', 'cancel', 'exec_1', '--dry-run'])).json()).toMatchObject({
      applied: false,
    });
    expect(posts()).toBe(before);
    const rest = await cli(['runs', 'cancel', 'exec_1', '--yes']);
    expect(rest.json()).toMatchObject({ status: 'cancelled', changed: true });
  });

  test('rerun starts a new run and says which it reruns', async () => {
    on('POST', '/v1/runs/exec_1/rerun', { id: 'exec_2' });
    on('GET', '/v1/runs/exec_2', run('succeeded', { id: 'exec_2' }));
    const r = await cli(['runs', 'rerun', 'exec_1@1.8.0']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({ id: 'exec_2', rerunOf: 'exec_1', status: 'succeeded' });
    expect(calls().find((c) => c.method === 'POST')!.query).toEqual({ version: '1.8.0' });
  });

  test('rerun says why a run cannot be rerun', async () => {
    const message = 'The version this run ran no longer exists, so it cannot be rerun.';
    on('POST', '/v1/runs/exec_1/rerun', () =>
      Response.json({ code: 'not_found', message }, { status: 404 })
    );
    const r = await cli(['runs', 'rerun', 'exec_1']);
    expect(r.exitCode).not.toBe(0);
    expect(r.stdout + r.stderr).toContain(message);
  });

  test('evidence preserves the SHA-256 covered bytes and never writes a corrupted copy', async () => {
    const raw = '{ "approval": false, "value": 0 }\n';
    const sha = createHash('sha256').update(raw).digest('hex');
    const artifact = 'run/exec_1/step_5/lineage';
    const path = '/v1/runs/exec_1/evidence';
    const args = [
      'runs',
      'evidence',
      'exec_1',
      '--artifact-id',
      artifact,
      '--sha256',
      sha,
      '--out',
      './source.json',
    ];
    let contents = raw;
    on('GET', path, () => new Response(contents));
    const result = await cli(args);
    expect(result.exitCode, result.stdout).toBe(0);
    expect(calls().find((c) => c.path === path)?.query).toMatchObject({
      artifactId: artifact,
      sha256: sha,
    });
    expect(readFileSync(join(dir, 'source.json'), 'utf8')).toBe(raw);
    contents = raw + ' ';
    expect((await cli(args)).exitCode).not.toBe(0);
    expect(readFileSync(join(dir, 'source.json'), 'utf8')).toBe(raw);
    expect((await cli(args.slice(0, 5))).exitCode).not.toBe(0);
    expect(
      (await cli(args.map((v) => (v === artifact ? 'run/exec_2/s/lineage' : v)))).exitCode
    ).not.toBe(0);
    expect(calls().filter((c) => c.path === path)).toHaveLength(2);
  });

  test('download writes output files under ./runs/<run>/ and refuses unknown paths', async () => {
    on('GET', '/v1/runs/exec_1', run('succeeded'));
    on('GET', '/v1/runs/exec_1/artifacts', {
      nextCursor: null,
      data: [
        { name: 'report.txt', path: 'output/report/report.txt', role: 'output' },
        { name: 'in.pdf', path: 'input/document/in.pdf', role: 'input' },
      ],
    });
    on('GET', '/v1/runs/exec_1/artifacts/output/report/report.txt', () => new Response('hello'));
    const r = await cli(['runs', 'download', 'exec_1']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toEqual({
      id: 'exec_1',
      files: [
        {
          path: 'report/report.txt',
          bytes: 5,
          savedTo: expect.stringMatching(/^\/.*runs\/exec_1\/report\/report\.txt$/),
        },
      ],
      warnings: [],
    });
    expect(readFileSync(join(dir, 'runs', 'exec_1', 'report', 'report.txt'), 'utf8')).toBe('hello');
    const missing = await cli(['runs', 'download', 'exec_1', 'nope.txt']);
    expect(missing.exitCode).toBe(5);
    expect(missing.json()).toMatchObject({ error: { hint: 'Its files are: report/report.txt.' } });
  });

  test('download takes an input file by the name it was uploaded with, and lists the stored ones', async () => {
    on('GET', '/v1/runs/exec_1', run('succeeded'));
    on('GET', '/v1/runs/exec_1/artifacts', {
      nextCursor: null,
      data: [
        { name: 'Invoice 7.pdf', path: 'input/document/file_91z-Invoice 7.pdf', role: 'input' },
      ],
    });
    on(
      'GET',
      /\/v1\/runs\/exec_1\/artifacts\/input\/document\/file_91z-Invoice/,
      () => new Response('pdf')
    );
    const r = await cli(['runs', 'download', 'exec_1', 'input/document/Invoice 7.pdf']);
    expect(r.exitCode).toBe(0);
    expect(r.json().files).toEqual([
      expect.objectContaining({ path: 'input/document/file_91z-Invoice 7.pdf', bytes: 3 }),
    ]);
    const missing = await cli(['runs', 'download', 'exec_1', 'input/document/other.pdf']);
    expect(missing.exitCode).toBe(5);
    expect(missing.json()).toMatchObject({
      error: {
        message: 'Run exec_1 has no input file input/document/other.pdf.',
        hint: 'Its input files are: input/document/file_91z-Invoice 7.pdf.',
      },
    });
  });

  test('compare lists leaf differences; --exit-code exits 1 when they differ', async () => {
    on('GET', '/v1/runs/exec_1', run('succeeded'));
    on('GET', '/v1/runs/exec_2', run('succeeded', { id: 'exec_2', output: { approved: false } }));
    const r = await cli(['runs', 'compare', 'exec_1', 'exec_2', '--exit-code']);
    expect(r.exitCode).toBe(1);
    expect(r.json()).toEqual({
      run: 'exec_1',
      otherRun: 'exec_2',
      step: null,
      same: false,
      differences: [{ path: 'output.approved', before: false, after: true }],
      warnings: [],
    });
  });

  test('an output that cannot be read is said to be, and is not compared', async () => {
    on('GET', '/v1/runs/exec_1', run('succeeded'));
    on(
      'GET',
      '/v1/runs/exec_2',
      run('succeeded', { id: 'exec_2', output: null, outputUnavailable: true })
    );
    expect((await cli(['runs', 'get', 'exec_2'])).json().outputUnavailable).toBe(true);
    expect((await cli(['runs', 'get', 'exec_2', '--no-json'])).stdout).toContain(
      'output: cannot be read at the moment'
    );
    const r = await cli(['runs', 'compare', 'exec_1', 'exec_2']);
    expect(r.exitCode).toBe(1);
    expect(r.json()).toMatchObject({
      error: { message: 'The output of run exec_2 cannot be read at the moment.' },
    });
  });

  test('a step that was retried says how often it was tried', async () => {
    const retried = { id: 'se_1', name: 'read', type: 'code', state: 'succeeded', durationMs: 40 };
    const steps = [
      { ...retried, attempt: 2 },
      { ...retried, id: 'se_2', name: 'score', attempt: 0 },
    ];
    on('GET', '/v1/runs/exec_1', run('succeeded', { steps }));
    on('GET', '/v1/runs/exec_1/steps/se_1', { ...steps[0], input: {}, output: {}, models: [] });
    const shown = (await cli(['runs', 'get', 'exec_1'])).json<{ steps: Array<unknown> }>().steps;
    expect(shown[0]).toMatchObject({ name: 'read', attempts: 3 });
    expect(shown[1]).not.toHaveProperty('attempts');
    const human = await cli(['runs', 'get', 'exec_1', '--no-json']);
    expect(human.stdout).toContain('✓ read  40ms  tried 3 times\n');
    expect(human.stdout).toContain('✓ score  40ms\n');
    const one = await cli(['runs', 'get', 'exec_1', '--step', 'read', '--no-json']);
    expect(one.stdout).toContain('step read  succeeded  40ms  tried 3 times\n');

    const event = (type: string, attempt: number) => ({
      id: `${type}${attempt}`,
      type,
      timestamp: '2026-11-28T10:00:03Z',
      metadata: { step: 'read', durationMs: 40, attempt },
    });
    on('GET', '/v1/runs/exec_1/events', {
      data: [event('step.success', 3), event('step.failure', 2), event('step.success', 1)],
    });
    expect((await cli(['runs', 'logs', 'exec_1'])).stdout).toBe(
      '10:00:03Z ✓ read 40ms, tried 3 times\n10:00:03Z ✗ read 40ms, tried 2 times\n10:00:03Z ✓ read 40ms\n'
    );
  });

  test('logs prints the events as text', async () => {
    on('GET', '/v1/runs/exec_1', run('succeeded'));
    on('GET', '/v1/runs/exec_1/events', {
      data: [
        {
          id: 'a',
          type: 'step.started',
          timestamp: '2026-11-28T10:00:02Z',
          metadata: { step: 'score', stepType: 'transform.script' },
        },
        {
          id: 'b',
          type: 'step.success',
          timestamp: '2026-11-28T10:00:03Z',
          metadata: { step: 'score', durationMs: 12 },
        },
        {
          id: 'c',
          type: 'step.skipped',
          timestamp: '2026-11-28T10:00:04Z',
          message: 'No branch matched',
          metadata: { step: 'route', stepType: 'branch' },
        },
      ],
    });
    const r = await cli(['runs', 'logs', 'exec_1']);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toBe(
      '10:00:02Z ▸ score (transform.script)\n10:00:03Z ✓ score 12ms\n10:00:04Z - route skipped: No branch matched\n'
    );
  });
});

const experiment = {
  id: 'exp_41',
  automationId: 'aut_1',
  automationType: 'workflow',
  status: 'completed',
  state: 'succeeded',
  runCount: 2,
  passedCount: 1,
  failedCount: 1,
  avgScore: 0.5,
  createdAt: '2026-11-28T09:00:00.000Z',
  completedAt: '2026-11-28T09:01:00.000Z',
  version: '1.7.0',
  runs: [
    {
      id: 'exec_a',
      status: 'completed',
      state: 'succeeded',
      outcome: 'passed',
      example: 'eur-ok',
      evalScore: 1,
      evalPassed: true,
    },
    {
      id: 'exec_b',
      status: 'completed',
      state: 'succeeded',
      outcome: 'failed',
      example: 'over-limit',
      evalScore: 0,
      evalPassed: false,
    },
  ],
  resultsByRun: {
    exec_a: [
      { evaluatorName: 'exact', score: 1, passed: true },
      // An SDK evaluator only scores (passed null): the pass rule passed the example at 0.85.
      { evaluatorName: 'tone', score: 0.85, passed: null },
    ],
    exec_b: [
      {
        evaluatorName: 'exact',
        score: 0,
        passed: false,
        // An SDK evaluator stores the paths that differed, never their values.
        details: { matchedFields: 0, totalFields: 1, mismatchedPaths: ['decision'] },
      },
    ],
  },
};

function experimentRoutes() {
  on('GET', '/v1/experiments/exp_41', { id: 'exp_41', automationId: 'aut_1' });
  on('GET', '/v1/automations/aut_1/experiments/exp_41', experiment);
  on('GET', '/v1/automations/aut_1', automation);
  on('GET', '/v1/runs/exec_a', run('succeeded', { id: 'exec_a' }));
}

describe('experiments of a draft', () => {
  test("links name the project of the experiment's runs, not the project this command runs in", async () => {
    // Terra T4 (R7): finance-ops-r4's experiment linked to /finance-ops-r3/.
    on('GET', '/v1/experiments/exp_41', { id: 'exp_41', automationId: 'wf_draftxxxxxxxxxxxxxxxx' });
    on('GET', '/v1/automations/wf_draftxxxxxxxxxxxxxxxx/experiments/exp_41', {
      ...experiment,
      automationId: 'wf_draftxxxxxxxxxxxxxxxx',
    });
    on('GET', '/v1/automations/wf_draftxxxxxxxxxxxxxxxx', {
      status: 404,
      body: { code: 'not_found' },
    });
    on(
      'GET',
      '/v1/runs/exec_a',
      run('succeeded', {
        id: 'exec_a',
        automation: 'credit-note-extraction',
        project: 'finance-ops-r4',
      })
    );
    const r = await cli(['experiments', 'get', 'exp_41']);
    expect(r.exitCode, r.stderr).toBe(0);
    const doc = r.json<{ url: string; examples: Array<{ runUrl: string }> }>();
    expect(doc.url).toContain('/finance-ops-r4/');
    expect(doc.examples[0]!.runUrl).toContain('/finance-ops-r4/');
  });

  test('an example whose review the evaluation completed says so (dogfood 3 Dec: held cases read as approved)', async () => {
    on('GET', '/v1/experiments/exp_41', { id: 'exp_41', automationId: 'aut_1' });
    on('GET', '/v1/automations/aut_1/experiments/exp_41', {
      ...experiment,
      runs: experiment.runs.map((r, i) => (i === 0 ? { ...r, simulatedReview: true } : r)),
    });
    on('GET', '/v1/automations/aut_1', automation);
    const r = await cli(['experiments', 'get', 'exp_41']);
    const doc = r.json<{ note: string; examples: Obj[] }>();
    expect(doc.examples[0]).toMatchObject({ simulatedReview: true });
    expect(doc.note).toContain('Simulated review: 1 example reached a review step');
  });

  test('an experiment still running with nothing graded yet is not "checked"', async () => {
    on('GET', '/v1/experiments/exp_41', { id: 'exp_41', automationId: 'aut_1' });
    on('GET', '/v1/automations/aut_1/experiments/exp_41', {
      ...experiment,
      status: 'running',
      state: 'running',
      passedCount: 0,
      failedCount: 0,
      completedAt: null,
      runs: experiment.runs.map((r) => ({ ...r, outcome: 'pending', evalPassed: null })),
      resultsByRun: {},
    });
    on('GET', '/v1/automations/aut_1', automation);
    const r = await cli(['experiments', 'get', 'exp_41']);
    expect(r.json<Obj>()).toMatchObject({ status: 'running', checked: null });
  });

  test('in a clone, experiments list --automation lists the experiments of your draft too', async () => {
    const cleanup = cloneWith('credit-note-extraction');
    try {
      // Never released: nothing live by that name; its draft runs name the draft automation.
      on('GET', '/v1/automations/credit-note-extraction', {
        status: 404,
        body: { code: 'not_found' },
      });
      on('GET', '/v1/runs', (req) => ({
        body: {
          data:
            req.query.automation === 'credit-note-extraction'
              ? [
                  run('running', {
                    id: 'exec_d',
                    automation: 'credit-note-extraction',
                    batchId: 'exp_pending',
                  }),
                ]
              : [],
          nextCursor: null,
        },
      }));
      // The draft's automation is read from the experiment its runs belong to.
      on('GET', '/v1/experiments/exp_pending', {
        id: 'exp_pending',
        automationId: 'wf_draftxxxxxxxxxxxxxxxx',
      });
      on('GET', '/v1/automations/wf_draftxxxxxxxxxxxxxxxx/experiments', {
        data: [
          {
            ...experiment,
            id: 'exp_pending',
            automationId: 'wf_draftxxxxxxxxxxxxxxxx',
            status: 'running',
            state: 'running',
          },
        ],
        total: 1,
      });
      const r = await server.run(
        ['experiments', 'list', '--automation', 'credit-note-extraction'],
        { env: { NO_COLOR: '1' } }
      );
      expect(r.exitCode, r.stderr).toBe(0);
      expect(r.json<{ items: Obj[] }>().items.map((i) => i.id)).toEqual(['exp_pending']);
    } finally {
      cleanup();
    }
  });
});

describe('experiments', () => {
  test("compare: a judge's small move fails the gate only with --threshold 0", async () => {
    for (const [id, score] of [
      ['exp_41', 0.87],
      ['exp_40', 0.9],
    ] as const) {
      on('GET', `/v1/experiments/${id}`, { id, automationId: 'aut_1' });
      on('GET', `/v1/automations/aut_1/experiments/${id}/export`, {
        results: [
          {
            example: 'a',
            evaluatorName: 'tone',
            evaluatorType: 'llm_judge',
            score,
            details: { rationale: `Reason of\n${id}.` },
          },
        ],
      });
      on('GET', `/v1/automations/aut_1/experiments/${id}`, {
        runs: [{ id: `exec_${id}`, example: 'a', outcome: 'passed' }],
      });
    }
    const gate = ['experiments', 'compare', 'exp_41', 'exp_40', '--exit-code'];
    expect((await cli(gate)).exitCode).toBe(0);
    expect((await cli([...gate, '--threshold', '0'])).exitCode).toBe(1);

    // Worse for a person: the judge's reason then and now.
    const shown = await cli([...gate, '--threshold', '0'], { tty: true });
    expect(shown.stdout).toContain(
      '      tone before: Reason of exp_40.\n      tone after: Reason of exp_41.\n'
    );
    expect((await cli(gate, { tty: true })).stdout).not.toContain('Reason of');
  });

  test('compare: a judge that failed this time shows its last reason and the error', async () => {
    const tone = { example: 'a', evaluatorName: 'tone', evaluatorType: 'llm_judge' };
    for (const [id, outcome, graded] of [
      ['exp_41', 'failed', { score: null, error: 'No answer.' }],
      ['exp_40', 'passed', { score: 0.9, details: { rationale: 'Polite.' } }],
    ] as const) {
      on('GET', `/v1/experiments/${id}`, { id, automationId: 'aut_1' });
      on('GET', `/v1/automations/aut_1/experiments/${id}/export`, {
        results: [{ ...tone, ...graded }],
      });
      on('GET', `/v1/automations/aut_1/experiments/${id}`, {
        runs: [{ id: `exec_${id}`, example: 'a', outcome }],
      });
    }
    const shown = await cli(['experiments', 'compare', 'exp_41', 'exp_40'], { tty: true });
    expect(shown.stdout).toContain(
      'a worse: passed -> failed, tone 0.90 -> -\n      tone before: Polite.\n      tone after: No answer.\n'
    );
  });

  test('get: an evaluator below the pass line failed nothing in an example that passed', async () => {
    on('GET', '/v1/automations/aut_1/experiments/exp_41', {
      ...experiment,
      runs: [
        { id: 'exec_a', state: 'succeeded', example: 'ok', outcome: 'passed', evalPassed: true },
        { id: 'exec_b', state: 'succeeded', example: 'low', outcome: 'failed', evalPassed: false },
      ],
      resultsByRun: {
        exec_a: [{ evaluatorName: 'tone', score: 0.85, passed: null }],
        exec_b: [{ evaluatorName: 'tone', score: 0.85, passed: null }],
      },
    });
    experimentRoutes();
    const doc = (await cli(['experiments', 'get', 'exp_41'])).json<Obj>();
    expect((doc.examples as Obj[]).map((e) => [e.name, e.failedBy])).toEqual([
      ['low', ['tone']],
      ['ok', []],
    ]);
  });

  test('compare: the same keys with and without --outputs; before is the other experiment', async () => {
    const scores = (rows: Array<[string, number]>) => ({
      results: rows.map(([example, score]) => ({
        example,
        evaluatorName: 'exact',
        score,
        details: { mismatches: score === 1 ? [] : [{ path: 'total', expected: 1, actual: 2 }] },
      })),
    });
    const broken = { path: 'total', evaluator: 'exact', change: 'broke', expected: 1, actual: 2 };
    on('GET', '/v1/experiments/exp_41', { id: 'exp_41', automationId: 'aut_1' });
    on('GET', '/v1/experiments/exp_40', { id: 'exp_40', automationId: 'aut_1' });
    on(
      'GET',
      '/v1/automations/aut_1/experiments/exp_41/export',
      scores([
        ['a', 0],
        ['b', 1],
      ])
    );
    on(
      'GET',
      '/v1/automations/aut_1/experiments/exp_40/export',
      scores([
        ['a', 1],
        ['b', 1],
      ])
    );
    let digests = { exp_41: 'same', exp_40: 'same' };
    let expected = { exp_41: 'same', exp_40: 'same' };
    for (const id of ['exp_41', 'exp_40'] as const)
      on('GET', `/v1/automations/aut_1/experiments/${id}`, () => ({
        runs: ['a', 'b'].map((example) => ({ id: `exec_${example}${id.slice(-2)}`, example })),
        executions: [{ id: `exec_a${id.slice(-2)}`, gradedAgainst: { expected: expected[id] } }],
        evaluatorDigests: { evaluators: { exact: digests[id] } },
      }));
    let unreadId = '';
    for (const [id, total] of [
      ['exec_a41', 2],
      ['exec_b41', 3],
      ['exec_a40', 1],
      ['exec_b40', 3],
    ] as const)
      on('GET', `/v1/runs/${id}`, () => ({
        id,
        state: 'succeeded',
        ...(id === unreadId ? { output: null, outputUnavailable: true } : { output: { total } }),
      }));

    const plain = await cli(['experiments', 'compare', 'exp_41', 'exp_40', '--exit-code']);
    expect(plain.exitCode).toBe(1);
    const scored = plain.json<Obj>();
    expect(scored).toMatchObject({
      after: 'exp_41',
      before: 'exp_40',
      same: false,
      evaluators: [{ name: 'exact', before: 1, after: 0.5, delta: -0.5 }],
      worse: ['a'],
      better: [],
      onlyIn: { after: [], before: [] },
    });
    expect(scored.examples).toContainEqual({
      example: 'a',
      status: 'worse',
      evaluators: [{ name: 'exact', before: 1, after: 0, delta: -1 }],
      fields: [broken],
      differences: null,
    });

    const withOutputs = await cli(['experiments', 'compare', 'exp_41', 'exp_40', '--outputs']);
    expect(withOutputs.exitCode).toBe(0);
    const both = withOutputs.json<Obj>();
    expect(Object.keys(both)).toEqual(Object.keys(scored));
    expect(both.examples).toContainEqual({
      example: 'a',
      status: 'worse',
      evaluators: [{ name: 'exact', before: 1, after: 0, delta: -1 }],
      fields: [broken],
      differences: [{ path: '$.total', before: 1, after: 2 }],
    });

    // Dogfood, 3 Dec: the human view printed the raw JSON, so which side was A and which was B was a guess.
    const human = await cli(['experiments', 'compare', 'exp_41', 'exp_40', '--no-json']);
    const lines = human.stdout.split('\n');
    expect(lines[0]).toBe(
      'exp_41 (after) against exp_40 (before): 1 worse, 0 better, 1 unchanged of 2 examples both ran'
    );
    expect(human.stdout).toContain('  fields wrong now, right before\n    total (exact)    1: a\n');
    expect(human.stdout).toContain(
      '  ✗ a worse: exact 1.00 -> 0.00\n      total: expected 1, got 2\n'
    );

    // A change that is neither worse nor better is not counted as unchanged.
    const near = await cli([
      'experiments',
      'compare',
      'exp_41',
      'exp_40',
      '--threshold',
      '1',
      '--no-json',
    ]);
    expect(near.stdout).toContain(': 0 worse, 0 better, 1 changed, 1 unchanged of 2 examples');

    // An example that was changed names no fields: its expected output may have others now.
    expected = { exp_41: 'new', exp_40: 'old' };
    const moved = await cli(['experiments', 'compare', 'exp_41', 'exp_40', '--no-json']);
    expect(moved.stdout).toContain(
      '  examples that changed in between: a. Their scores may differ'
    );
    expect(moved.stdout).not.toContain('fields wrong now');
    expected = { exp_41: 'same', exp_40: 'same' };

    // An evaluator that was changed names no fields: they may be others, or judged by other rules.
    digests = { exp_41: 'new', exp_40: 'old' };
    const edited = await cli(['experiments', 'compare', 'exp_41', 'exp_40']);
    expect(edited.json()).toMatchObject({ changedEvaluators: ['exact'], fields: [], worse: ['a'] });

    unreadId = 'exec_b40';
    const unread = await cli(['experiments', 'compare', 'exp_41', 'exp_40', '--outputs']);
    expect(unread.json()).toMatchObject({
      error: { message: 'The output of run exec_b40 cannot be read at the moment.' },
    });
  });

  test('compare: a draft and a live experiment match by example name; an errored example is worse, not missing', async () => {
    // a/b/c-sonnet, 3 Dec: draft names carry a content prefix, so every example sat under onlyIn on
    // both sides and `--exit-code` exited 0 with same: true after comparing nothing.
    const rows = (pairs: Array<[string, number]>) => ({
      results: pairs.map(([example, score]) => ({
        example,
        evaluatorName: 'exact',
        score,
      })),
    });
    on('GET', '/v1/experiments/exp_draft', {
      id: 'exp_draft',
      automationId: 'wf_draftxxxxxxxxxxxxxxxx',
    });
    on('GET', '/v1/experiments/exp_live', { id: 'exp_live', automationId: 'aut_1' });
    on(
      'GET',
      '/v1/automations/wf_draftxxxxxxxxxxxxxxxx/experiments/exp_draft/export',
      rows([['6c3c5df1749c-ctr-01', 1]])
    );
    on(
      'GET',
      '/v1/automations/aut_1/experiments/exp_live/export',
      rows([
        ['ctr-01', 1],
        ['ctr-02', 1],
      ])
    );
    on('GET', '/v1/automations/wf_draftxxxxxxxxxxxxxxxx/experiments/exp_draft', {
      runs: [
        { id: 'exec_d1', example: '6c3c5df1749c-ctr-01', outcome: 'passed' },
        {
          id: 'exec_d2',
          example: '6c3c5df1749c-ctr-02',
          outcome: 'errored',
          error: 'Agent turn limit reached',
        },
      ],
    });
    on('GET', '/v1/automations/aut_1/experiments/exp_live', {
      runs: [
        { id: 'exec_l1', example: 'ctr-01', outcome: 'passed' },
        { id: 'exec_l2', example: 'ctr-02', outcome: 'passed' },
      ],
    });
    const r = await cli(['experiments', 'compare', 'exp_draft', 'exp_live', '--exit-code']);
    expect(r.exitCode).toBe(1);
    expect(r.json<Obj>()).toMatchObject({
      compared: 2,
      same: false,
      worse: ['ctr-02'],
      onlyIn: { after: [], before: [] },
    });
    expect(r.json<Obj>().examples).toContainEqual(
      expect.objectContaining({
        example: 'ctr-02',
        status: 'worse',
        outcome: { before: 'passed', after: 'errored', error: 'Agent turn limit reached' },
      })
    );
  });

  test('compare: two experiments with no example in common compare nothing, and say so', async () => {
    on('GET', '/v1/experiments/exp_a', { id: 'exp_a', automationId: 'aut_1' });
    on('GET', '/v1/experiments/exp_b', { id: 'exp_b', automationId: 'aut_1' });
    on('GET', '/v1/automations/aut_1/experiments/exp_a/export', { results: [] });
    on('GET', '/v1/automations/aut_1/experiments/exp_b/export', { results: [] });
    on('GET', '/v1/automations/aut_1/experiments/exp_a', {
      runs: [{ id: 'exec_a', example: 'one', outcome: 'passed' }],
    });
    on('GET', '/v1/automations/aut_1/experiments/exp_b', {
      runs: [{ id: 'exec_b', example: 'two', outcome: 'passed' }],
    });
    const r = await cli(['experiments', 'compare', 'exp_a', 'exp_b', '--exit-code']);
    expect(r.exitCode).toBe(4);
    expect(r.json<{ error: Obj }>().error).toMatchObject({ code: 'not_checked' });
  });

  // A parser or an extractor is a workflow with a document kind in the clone: it has no .output(...) either.
  test.each([
    [
      'workflow',
      'workflow.ts',
      "import { createWorkflow } from '@eigenpal/automations';\nexport default createWorkflow({});\n",
      '.output(...)',
      SNIPPET,
      '',
    ],
    [
      'agent',
      'agent.ts',
      "import { createAgent } from '@eigenpal/automations';\nexport default createAgent({ instructions: 'Review.' });\n",
      'createAgent({ ... })',
      SNIPPET,
      '; the agent needs an outputSchema',
    ],
    [
      'extractor',
      'extractor.ts',
      "import { createExtractor } from '@eigenpal/automations';\nexport default createExtractor({ schema: {} });\n",
      'createExtractor({ ... })',
      SNIPPET,
      '',
    ],
    [
      'parser',
      'parser.ts',
      "import { createParser } from '@eigenpal/automations';\nexport default createParser();\n",
      'createParser({ ... })',
      PARSER_SNIPPET,
      '',
    ],
  ])(
    'in a clone, %s: what checked nothing names %s to add the evaluator to',
    async (kind, file, source, place, snippet, needs) => {
      on('GET', '/v1/experiments/exp_41', { id: 'exp_41', automationId: 'aut_1' });
      on('GET', '/v1/automations/aut_1/experiments/exp_41', {
        ...experiment,
        runs: experiment.runs.map((r) => ({ ...r, outcome: 'ungraded', evalPassed: null })),
        resultsByRun: {},
      });
      on('GET', '/v1/automations/aut_1', { ...automation, kind });
      on('GET', '/v1/automations/payment-review', { ...automation, kind });
      on('POST', '/v1/automations/aut_1/experiments', () => ({
        status: 400,
        body: { error: { code: 'validation_failed', message: 'The automation has no examples.' } },
      }));
      const made = ['eigenpal.config.ts', '.eigenpal', 'finance'];
      try {
        writeFileSync(join(dir, 'eigenpal.config.ts'), 'export default {};\n');
        mkdirSync(join(dir, '.eigenpal'), { recursive: true });
        writeFileSync(
          join(dir, '.eigenpal/project.json'),
          JSON.stringify({
            version: 1,
            name: 'finance-ops',
            baseUrl: server.url,
            gitRepositoryPath: 'prj_1',
            remoteUrl: `${server.url}/projects/prj_1.git`,
            project: { id: 'prj_1', slug: 'finance-ops' },
          })
        );
        mkdirSync(join(dir, 'finance/payment-review'), { recursive: true });
        writeFileSync(join(dir, `finance/payment-review/${file}`), source);
        const r = await cli(['experiments', 'get', 'exp_41']);
        expect(r.exitCode).toBe(0);
        // F12: next[0] is the exact edit (snippet, place, absolute file), next[1] the eval to rerun.
        expect(r.json()).toMatchObject({
          checked: false,
          next: [
            `add ${snippet} after ${place} in ${join(realpathSync(dir), 'finance', 'payment-review', file)} (exactDiff and weightedScore from '@eigenpal/automations'${needs})`,
            'eigenpal eval payment-review --project finance-ops',
          ],
        });
        expect(String(r.json<Obj>().note)).toContain(`after ${place} add ${snippet}`);

        // `eval` reads the kind from the clone, also of what is live.
        const evaluated = await cli(['eval', 'payment-review@live']);
        expect(evaluated.exitCode).toBe(4);
        expect(evaluated.stdout).toContain(`after ${place} add ${snippet}`);
      } finally {
        for (const name of made) rmSync(join(dir, name), { recursive: true, force: true });
      }
    }
  );

  test('get reports passed and failed examples by field and evaluator', async () => {
    experimentRoutes();
    const r = await cli(['experiments', 'get', 'exp_41']);
    expect(r.exitCode).toBe(0);
    const doc = r.json<Obj>();
    expect(doc).toMatchObject({
      id: 'exp_41',
      automation: 'payment-review',
      status: 'succeeded',
      passed: 1,
      failed: 1,
      total: 2,
      url: `${server.url}/finance-ops/automations/payment-review/evals/experiments/exp_41`,
      next: ['eigenpal experiments get exp_41 --failed --project finance-ops'],
    });
    // Dogfood, 3 Dec: a passed example listed its scoring-only judge as `passed: false`.
    expect((doc.examples as Obj[])[0]).toMatchObject({
      outcome: 'passed',
      fields: [],
      evaluators: [
        { name: 'exact', passed: true, score: 1 },
        { name: 'tone', passed: null, score: 0.85 },
      ],
    });
    expect((doc.examples as Obj[])[1]).toMatchObject({
      name: 'over-limit',
      outcome: 'failed',
      fields: ['decision'],
      evaluators: [{ name: 'exact', passed: false, score: 0, error: null }],
    });
    const failed = await cli(['experiments', 'get', 'exp_41', '--failed', '--wait']);
    expect(failed.exitCode).toBe(1);
    expect((failed.json<Obj>().examples as Obj[]).map((e) => e.name)).toEqual(['over-limit']);
    // The failed examples are shown: next is the failed run and eval again, not this command.
    expect(failed.json<Obj>().next).toEqual([
      'eigenpal runs get exec_b --full --project finance-ops',
      'eigenpal eval payment-review --project finance-ops',
    ]);
  });

  // b-sonnet, 3 Dec 2026: the server restarted and its load balancer answered a 502 page for a minute;
  // `experiments get --wait` ended at once with exit 1 ("examples failed") and `network`, blaming the URL.
  test('get --wait rides out a server that is briefly away', async () => {
    let polls = 0;
    on('GET', '/v1/automations/aut_1/experiments/exp_41', () => {
      polls += 1;
      if (polls === 1) return { body: { ...experiment, status: 'running', state: 'running' } };
      if (polls === 2)
        return new Response('<html><body>502 Bad Gateway</body></html>', {
          status: 502,
          headers: { 'content-type': 'text/html' },
        });
      return { body: experiment };
    });
    experimentRoutes();
    const r = await cli(['experiments', 'get', 'exp_41', '--wait', '--timeout', '1m']);
    expect(r.json<Obj>()).toMatchObject({ id: 'exp_41', status: 'succeeded' });
    expect(polls).toBeGreaterThanOrEqual(3);

    // When it does not come back in time, the command says so: its own code, not `network`.
    server.reset();
    on(
      'GET',
      '/v1/automations/aut_1/experiments/exp_41',
      () =>
        new Response('<html><body>502 Bad Gateway</body></html>', {
          status: 502,
          headers: { 'content-type': 'text/html' },
        })
    );
    experimentRoutes();
    const down = await cli(['experiments', 'get', 'exp_41']);
    expect(down.json<{ error: Obj }>().error).toMatchObject({
      code: 'server_unavailable',
      status: 502,
    });
  }, 30_000);

  // b-sonnet, 4 Dec 2026: a failed `human-review-routing` example showed only score 0 and error null; the
  // routing failure was only in the raw API answer.
  test('get shows why the review routing check failed, in JSON and for a person', async () => {
    on('GET', '/v1/experiments/exp_41', { id: 'exp_41', automationId: 'aut_1' });
    on('GET', '/v1/automations/aut_1/experiments/exp_41', {
      ...experiment,
      resultsByRun: {
        ...experiment.resultsByRun,
        exec_b: [
          {
            evaluatorName: 'human-review-routing',
            score: 0,
            passed: false,
            label: 'review-misrouted',
            details: {
              unsafeAutoApprovalCount: 0,
              missingSteps: [],
              missingFields: [],
              duplicateSteps: [],
              failures: [
                {
                  stepPath: 'managerApproval',
                  path: '/total_approved_eur',
                  assertion: 'route',
                  expected: 'review',
                  actual: 'skip',
                  actualReason: 'unmatched',
                },
              ],
            },
          },
        ],
      },
    });
    on('GET', '/v1/automations/aut_1', automation);
    const r = await cli(['experiments', 'get', 'exp_41']);
    const failed = (r.json<Obj>().examples as Obj[]).find((e) => e.name === 'over-limit')!;
    expect(failed.fields).toEqual(['/total_approved_eur']);
    expect((failed.evaluators as Obj[])[0]).toMatchObject({
      name: 'human-review-routing',
      label: 'review-misrouted',
      reasons: [
        expect.stringContaining(
          'managerApproval /total_approved_eur: expected route review, got skip: the review step does not name this field'
        ),
      ],
    });
    const human = await cli(['experiments', 'get', 'exp_41', '--no-json']);
    expect(human.stdout).toContain(
      'managerApproval /total_approved_eur: expected route review, got skip'
    );
  });

  test('get --format csv --out - prints CSV', async () => {
    experimentRoutes();
    const r = await cli(['experiments', 'get', 'exp_41', '--format', 'csv', '--out', '-']);
    expect(r.exitCode).toBe(0);
    // Dogfood, 4 Dec: the CSV had no per-evaluator scores or reasons.
    expect(r.stdout.split('\n')[0]).toBe(
      'name,outcome,score,failedBy,fields,exact,exact.reason,tone,tone.reason,runId,runStatus,runUrl'
    );
    expect(r.stdout).toContain('over-limit,failed,0,exact,decision,0,,,,exec_b,succeeded,');
  });

  test('the CSV keeps the columns of the example beside an evaluator of the same name', () => {
    const csv = csvOfExamples([
      {
        name: 'over-limit',
        outcome: 'failed',
        score: 0.5,
        failedBy: ['fields'],
        fields: ['total', 'vendor'],
        evaluators: [
          { name: 'fields', score: 0, rationale: 'first\rsecond' },
          { name: 'name', score: 1 },
        ],
        runId: 'exec_a',
      },
    ]);
    expect(csv).toBe(
      'name,outcome,score,failedBy,fields,fields,fields.reason,name,name.reason,runId,runStatus,runUrl\n' +
        'over-limit,failed,0.5,fields,total;vendor,0,"first\rsecond",1,,exec_a,,\n'
    );
  });

  // Dogfood, 4 Dec (a-sonnet, b-sonnet, b-haiku, c-sonnet): examples came out in finishing order,
  // --failed recomputed the evaluator percentages over the failed rows under the same header, the CSV
  // had no evaluator columns, a judge line did not name its example and an exact comparison listed
  // field paths without the values.
  test('get reads the same with and without --failed, by name, with expected and actual values', async () => {
    const runOf = (id: string, name: string, outcome: string, score: number) => ({
      id,
      status: 'completed',
      state: 'succeeded',
      outcome,
      example: name,
      evalScore: score,
      evalPassed: outcome === 'passed',
    });
    on('GET', '/v1/experiments/exp_41', { id: 'exp_41', automationId: 'aut_1' });
    on('GET', '/v1/automations/aut_1/experiments/exp_41', {
      ...experiment,
      runCount: 3,
      passedCount: 1,
      failedCount: 2,
      runs: [
        runOf('exec_c', 'ctr-10-png-scan', 'failed', 0.5),
        runOf('exec_a', 'ctr-02-low-cap', 'passed', 1),
        runOf('exec_b', 'ctr-9-letter', 'failed', 0.67),
      ],
      resultsByRun: {
        exec_a: [
          { evaluatorName: 'terms', score: 1, passed: null },
          {
            evaluatorName: 'email',
            score: 0.5,
            passed: false,
            details: {
              rationale: 'Too short.',
              warnings: [
                'The judge read only the first 100 of the 200 characters of the run input.',
              ],
            },
          },
        ],
        exec_b: [
          { evaluatorName: 'terms', score: 1, passed: null },
          { evaluatorName: 'email', score: 0, passed: null, details: { rationale: 'Wrong tone.' } },
        ],
        exec_c: [
          {
            evaluatorName: 'terms',
            score: 0.5,
            passed: null,
            details: {
              matchedFields: 1,
              totalFields: 2,
              mismatchedPaths: ['issues[3]'],
              mismatches: [
                { path: 'issues[3]', expected: '(no extra item)', actual: { rule: 'cap' } },
              ],
            },
          },
          {
            evaluatorName: 'email',
            score: 1,
            passed: true,
            details: { rationale: 'Good.', warnings: ['The judge did not see "a.png".'] },
          },
        ],
      },
    });
    on('GET', '/v1/automations/aut_1', automation);
    const all = await cli(['experiments', 'get', 'exp_41']);
    const doc = all.json<Obj>();
    expect((doc.examples as Obj[]).map((e) => e.name)).toEqual([
      'ctr-02-low-cap',
      'ctr-9-letter',
      'ctr-10-png-scan',
    ]);
    expect(doc.evaluators).toEqual([
      { name: 'email', score: 0.5 },
      { name: 'terms', score: (1 + 1 + 0.5) / 3 },
    ]);
    const failed = await cli(['experiments', 'get', 'exp_41', '--failed']);
    expect(failed.json<Obj>().evaluators).toEqual(doc.evaluators);
    expect(failed.json<Obj>()).toMatchObject({ shown: 'failed', total: 3 });
    const scan = (failed.json<Obj>().examples as Obj[]).find((e) => e.name === 'ctr-10-png-scan')!;
    expect(scan).toMatchObject({
      failedBy: ['terms'],
      fields: ['issues[3]'],
      evaluators: [
        { name: 'email', score: 1, warnings: ['The judge did not see "a.png".'] },
        {
          name: 'terms',
          differences: [
            { path: 'issues[3]', expected: '(no extra item)', actual: { rule: 'cap' } },
          ],
        },
      ],
    });

    const human = await cli(['experiments', 'get', 'exp_41', '--failed', '--no-json']);
    expect(human.stdout).toContain('evaluators (all examples): email 50%, terms 83%');
    expect(human.stdout).toContain('showing the 2 failed examples of 3');
    expect(human.stdout).toContain('ctr-10-png-scan terms: score 50%');
    expect(human.stdout).toContain('issues[3]: expected (no extra item), got {"rule":"cap"}');
    expect(human.stdout).toContain('ctr-9-letter email: score 0%');
    expect(human.stdout).toContain('reason: Wrong tone.');
    // Also for a judge that passed: its score can miss what it did not see.
    expect(human.stdout).toContain(
      'ctr-10-png-scan email: warning: The judge did not see "a.png".'
    );
    const every = await cli(['experiments', 'get', 'exp_41', '--no-json']);
    // A judge that fell short under a passed example names the example it belongs to.
    expect(every.stdout).toContain(
      'ctr-02-low-cap email: score 50% (the pass rule still passed the example)'
    );

    const csvOut = await cli(['experiments', 'get', 'exp_41', '--format', 'csv', '--out', '-']);
    expect(csvOut.stdout).toContain('ctr-9-letter,failed,0.67,email,,0,Wrong tone.,1,,exec_b');
    expect(csvOut.stdout).toContain(
      'ctr-10-png-scan,failed,0.5,terms,issues[3],1,"Good.\nWarning: The judge did not see ""a.png"".",0.5,"issues[3]: expected (no extra item), got {""rule"":""cap""}",exec_c'
    );
  });

  test('get of an unknown experiment is not_found', async () => {
    const r = await cli(['experiments', 'get', 'exp_404']);
    expect(r.exitCode).toBe(5);
  });

  test('list --automation wraps the cursor of the automation experiments list', async () => {
    liveAutomation();
    on('GET', '/v1/automations/aut_1/experiments', { data: [experiment], nextCursor: 'srv_2' });
    const r = await cli(['experiments', 'list', '--automation', 'payment-review', '--limit', '1']);
    expect(r.exitCode).toBe(0);
    const doc = r.json<{ items: Obj[]; nextCursor: string | null }>();
    expect(doc.items[0]).toEqual({
      id: 'exp_41',
      automation: 'payment-review',
      status: 'succeeded',
      passed: 1,
      failed: 1,
      cancelled: 0,
      total: 2,
      version: '1.7.0',
      score: 0.5,
      source: null,
      startedAt: '2026-11-28T09:00:00.000Z',
      url: `${server.url}/finance-ops/automations/payment-review/evals/experiments/exp_41`,
    });
    expect(doc.nextCursor).not.toBeNull();
  });

  test('list leaves out the evals a merge stopped unless --all asks for everything', async () => {
    // Dogfood R5 #22: a release merges its pull request at once, which stops the check's evals.
    liveAutomation();
    on('GET', '/v1/automations/aut_1/experiments', { data: [experiment], nextCursor: null });
    const listed = () =>
      calls()
        .filter((c) => c.method === 'GET' && c.path === '/v1/automations/aut_1/experiments')
        .at(-1)!.query;
    await cli(['experiments', 'list', '--automation', 'payment-review']);
    expect(listed().includeMerged).toBeUndefined();
    const r = await cli(['experiments', 'list', '--automation', 'payment-review', '--all']);
    expect(r.exitCode).toBe(0);
    expect(listed().includeMerged).toBe('true');
  });

  test('list counts errored runs as failed examples', async () => {
    liveAutomation();
    on('GET', '/v1/automations/aut_1/experiments', {
      data: [
        {
          ...experiment,
          state: 'failed',
          runCount: 8,
          passedCount: 0,
          failedCount: 0,
          erroredCount: 8,
        },
      ],
    });
    const r = await cli(['experiments', 'list', '--automation', 'payment-review']);
    expect(r.json<{ items: Obj[] }>().items[0]).toMatchObject({
      status: 'failed',
      passed: 0,
      failed: 8,
      total: 8,
    });
  });

  test('experiments cancel answers with how the experiment ended, not while it still runs', async () => {
    const at = (state: string, outcome: string) => ({
      ...experiment,
      state,
      cancelledCount: state === 'cancelled' ? 1 : 0,
      passedCount: 1,
      failedCount: 0,
      runs: experiment.runs.map((run, i) =>
        i === 0 ? run : { ...run, status: state, state, outcome }
      ),
    });
    on('GET', '/v1/experiments/exp_41', { id: 'exp_41', automationId: 'aut_1' });
    on('GET', '/v1/automations/aut_1', automation);
    let readsAfter = -1;
    on('POST', '/v1/automations/aut_1/experiments/exp_41/cancel', () => {
      readsAfter = 0;
      return { body: at('running', 'pending') };
    });
    on('GET', '/v1/automations/aut_1/experiments/exp_41', () => ({
      body:
        readsAfter >= 0 && readsAfter++ > 0
          ? at('cancelled', 'cancelled')
          : at('running', 'pending'),
    }));
    const r = await cli(['experiments', 'cancel', 'exp_41', '--yes']);
    expect(r.json<Obj>()).toMatchObject({ status: 'cancelled', changed: true, cancelled: 1 });
  });

  test('an experiment cut off by a release reads not finished, never 12 errored or failed', async () => {
    // Dogfood R4 #4: "0 passed, 12 failed (12 errored, not scored)" for a pull request eval a release
    // stopped. An older server answers `errored` for a cancelled run: the CLI reads the run's state.
    on('GET', '/v1/experiments/exp_41', { id: 'exp_41', automationId: 'aut_1' });
    on('GET', '/v1/automations/aut_1', automation);
    on('GET', '/v1/automations/aut_1/experiments/exp_41', {
      ...experiment,
      state: 'cancelled',
      passedCount: 0,
      failedCount: 0,
      erroredCount: 2,
      runs: experiment.runs.map((run, i) => ({
        ...run,
        status: 'cancelled',
        state: 'cancelled',
        outcome: i === 0 ? 'errored' : 'cancelled',
        evalScore: null,
        evalPassed: null,
      })),
      resultsByRun: {},
    });
    const r = await cli(['experiments', 'get', 'exp_41']);
    const doc = r.json<Obj>();
    expect(doc).toMatchObject({
      status: 'cancelled',
      passed: 0,
      failed: 0,
      errored: 0,
      cancelled: 2,
    });
    expect(doc.summary).toBe(
      'Not finished: cancelled before any example was scored, so it has no score (a release merges its pull request without waiting for the check, or someone cancelled it)'
    );
    expect((doc.examples as Obj[]).map((e) => e.outcome)).toEqual(['cancelled', 'cancelled']);
  });

  test('an experiment stopped without credits says so, and which examples never started', async () => {
    const error = EXAMPLE_WITHOUT_CREDITS;
    on('GET', '/v1/experiments/exp_41', { id: 'exp_41', automationId: 'aut_1' });
    on('GET', '/v1/automations/aut_1', automation);
    on('GET', '/v1/automations/aut_1/experiments/exp_41', {
      ...experiment,
      source: 'live',
      state: 'cancelled',
      runs: experiment.runs.map((run, i) =>
        i === 0
          ? run
          : {
              ...run,
              status: 'cancelled',
              state: 'cancelled',
              outcome: 'cancelled',
              evalScore: null,
              evalPassed: null,
              error,
            }
      ),
    });
    const doc = (await cli(['experiments', 'get', 'exp_41'])).json<Obj>();
    expect(doc).toMatchObject({ status: 'cancelled', cancelled: 1 });
    expect(doc.summary).toContain(`1 example cancelled before it finished (${error})`);
    const examples = doc.examples as Obj[];
    expect(examples.map((e) => e.error)).toEqual([null, error]);
    // Only those that never started, not the whole dataset again.
    expect(doc.next).toEqual([
      `eigenpal eval payment-review@live --example ${String(examples[1]!.name)} --project finance-ops`,
    ]);
  });

  // Dogfood R7 #4: a judge that could not read the PNG receipts left every example "not scored", and
  // the examples passed; nothing at the top said the criterion was never measured.
  test('the summary says how many examples a judge did not score', async () => {
    const notScored = (run: string) => ({
      evaluatorName: 'summary',
      score: null,
      passed: null,
      details: {
        skippedReason: 'unreadable-input',
        unreadable: [{ file: `input/${run}.png`, reason: 'it is an image' }],
      },
    });
    on('GET', '/v1/experiments/exp_41', { id: 'exp_41', automationId: 'aut_1' });
    on('GET', '/v1/automations/aut_1', automation);
    on('GET', '/v1/automations/aut_1/experiments/exp_41', {
      ...experiment,
      resultsByRun: {
        exec_a: [...experiment.resultsByRun.exec_a, notScored('a')],
        exec_b: [...experiment.resultsByRun.exec_b, notScored('b')],
      },
    });
    const doc = (await cli(['experiments', 'get', 'exp_41'])).json<Obj>();
    expect(doc.notScored).toEqual([
      { evaluator: 'summary', examples: 2, file: 'input/a.png', reason: 'it is an image' },
    ]);
    expect(doc.summary).toBe(
      '1 passed, 1 failed; summary not scored on 2 of 2 examples (could not read input/a.png: it is an image)'
    );
  });

  test('get says when a field is wrong the same way in most examples, only once all are graded', async () => {
    const amounts = [12.5, 80, 133.4, 7.25, 940, 61];
    const detail = {
      ...experiment,
      runs: amounts.map((_, i) => ({
        ...experiment.runs[0],
        id: `exec_${i}`,
        example: `inv-${i + 1}`,
        outcome: i === 0 ? 'passed' : 'failed',
        evalPassed: i === 0,
      })),
      resultsByRun: Object.fromEntries(
        amounts.map((amount, i) => [
          `exec_${i}`,
          [
            {
              evaluatorName: 'fields',
              score: i === 0 ? 1 : 0,
              passed: i === 0,
              details: {
                mismatches: i ? [{ path: 'total', expected: amount, actual: amount * 1000 }] : [],
              },
            },
          ],
        ])
      ),
    };
    on('GET', '/v1/experiments/exp_41', { id: 'exp_41', automationId: 'aut_1' });
    on('GET', '/v1/automations/aut_1', automation);
    on('GET', '/v1/automations/aut_1/experiments/exp_41', detail);
    const says =
      'In 5 of 6 examples `total` is 1,000 times the expected value. Check the expected values first.';
    // `--failed` narrows the examples, not what the suspicion is over.
    const doc = (await cli(['experiments', 'get', 'exp_41', '--failed'])).json<Obj>();
    expect(doc.suspicions).toEqual([
      {
        field: 'total',
        evaluator: 'fields',
        examples: 5,
        of: 6,
        says,
        pattern: { kind: 'factor', factor: 1000, output: 'larger', exact: true },
        samples: [1, 2, 3].map((i) => ({
          example: `inv-${i + 1}`,
          runId: `exec_${i}`,
          path: 'total',
          expected: amounts[i],
          actual: amounts[i]! * 1000,
        })),
      },
    ]);
    const text = renderExperiment(doc);
    expect(text).toContain(`  ! ${says}\n      inv-2 total: expected 80, got 80000\n`);
    expect(text).toContain('If they are right, the automation makes this mistake each time.');
    expect(text).not.toContain('like this');
    const seven = { ...doc, suspicions: Array(7).fill((doc.suspicions as Obj[])[0]) };
    expect(renderExperiment(seven)).toContain(
      'and 2 more fields like this (eigenpal experiments get exp_41 --json)'
    );

    // The same answer while one example is still graded.
    Object.assign(detail.runs[0]!, { outcome: 'pending', evalPassed: null });
    expect((await cli(['experiments', 'get', 'exp_41'])).json<Obj>().suspicions).toEqual([]);
  });

  test('cancel of a finished experiment changes nothing', async () => {
    experimentRoutes();
    const r = await cli(['experiments', 'cancel', 'exp_41', '--yes']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({ id: 'exp_41', changed: false });
  });
});

describe('eval', () => {
  test('@live starts an experiment on what is live, waits, compares with the baseline, exits 1 on a failed example', async () => {
    liveAutomation();
    on('POST', '/v1/automations/aut_1/experiments', { id: 'exp_41', automationId: 'aut_1' });
    on('GET', '/v1/automations/aut_1/experiments/exp_41', experiment);
    on('GET', '/v1/automations/aut_1/experiments', {
      data: [experiment, { ...experiment, id: 'exp_40' }],
      total: 2,
    });
    on('GET', '/v1/experiments/exp_40', { id: 'exp_40', automationId: 'aut_1' });
    on('GET', '/v1/automations/aut_1/experiments/exp_40', {
      ...experiment,
      id: 'exp_40',
      runs: experiment.runs.map((r) => ({ ...r, outcome: 'passed', evalPassed: true })),
    });
    on('GET', '/v1/automations/aut_1', automation);
    on('GET', /\/v1\/runs\/exec_/, run('succeeded'));
    const r = await cli(['eval', 'payment-review@live', '--example', 'over-limit']);
    expect(r.exitCode).toBe(1);
    const created = calls().find((c) => c.method === 'POST')!;
    expect(created.body).toEqual({ examples: ['over-limit'], concurrency: 5 });
    expect(r.json()).toMatchObject({
      id: 'exp_41',
      status: 'succeeded',
      failed: 1,
      baseline: { id: 'exp_40', worse: ['over-limit'], better: [] },
      next: [
        'eigenpal experiments get exp_41 --failed --project finance-ops',
        'eigenpal experiments compare exp_41 exp_40 --project finance-ops',
      ],
    });
  });

  test('the baseline is the newest experiment of what was live, released or not', async () => {
    const listed = (rows: Obj[]) => ({ get: async () => ({ data: rows }) }) as unknown as ApiClient;
    const row = (
      id: string,
      source: string | null,
      version: string | null,
      state = 'succeeded'
    ) => ({
      id,
      source,
      version,
      state,
    });
    const baseline = (...rows: Obj[]) => findBaseline(listed(rows), 'aut_1', 'exp_now', null);
    const others = [
      row('exp_now', 'live', null),
      row('exp_draft', 'draft', 'draft'),
      row('exp_preview', 'preview', null),
      row('exp_stopped', 'live', null, 'cancelled'),
      row('exp_unknown', null, null),
    ];
    // A project that goes live on a push makes no release: its live experiments have no version.
    expect(await baseline(...others, row('exp_pushed', 'live', null))).toBe('exp_pushed');
    expect(await baseline(...others, row('exp_release', 'live', '1.2.0'))).toBe('exp_release');
    expect(await baseline(...others)).toBeNull();
  });

  test('an id evaluates the automation it names, as its name does', async () => {
    liveAutomation();
    const id = 'wf_AH9soXr2Aq4firaYWGkS_';
    on('GET', `/v1/automations/${id}`, {
      ...automation,
      id,
      status: 'active',
      project: { id: 'prj_fin', slug: 'finance-ops' },
    });
    on('POST', '/v1/automations/aut_1/experiments', { id: 'exp_41', automationId: 'aut_1' });
    on('GET', '/v1/automations/aut_1/experiments/exp_41', experiment);
    on('GET', '/v1/automations/aut_1/experiments', { data: [experiment], total: 1 });
    on('GET', '/v1/automations/aut_1', automation);
    on('GET', /\/v1\/runs\/exec_/, run('succeeded'));
    const r = await cli(['eval', `${id}@live`, '--example', 'over-limit']);
    expect(r.exitCode, r.stderr).toBe(1);
    expect(calls().find((c) => c.method === 'POST')!.path).toBe(
      '/v1/automations/aut_1/experiments'
    );
    expect(r.json()).toMatchObject({ id: 'exp_41', status: 'succeeded' });
  });

  // a-haiku and c-haiku, 4 Dec 2026: `waiting:` text lines mixed into the JSON an agent redirected, and an
  // eval that outran the agent's tool limit left nothing to follow. --progress ndjson: one JSON event per line.
  test('--progress ndjson writes one JSON event per line on stderr and only the result on stdout', async () => {
    liveAutomation();
    let polls = 0;
    on('POST', '/v1/automations/aut_1/experiments', {
      id: 'exp_41',
      automationId: 'aut_1',
      total: 2,
    });
    on('GET', '/v1/automations/aut_1/experiments/exp_41', () => {
      polls += 1;
      return {
        body:
          polls === 1
            ? { ...experiment, status: 'running', state: 'running', completedCount: 1 }
            : experiment,
      };
    });
    on('GET', '/v1/automations/aut_1/experiments', { data: [], total: 0 });
    on('GET', '/v1/automations/aut_1', automation);
    on('GET', /\/v1\/runs\/exec_/, run('succeeded'));
    const r = await cli(['eval', 'payment-review@live', '--progress', 'ndjson']);
    expect(r.json<Obj>()).toMatchObject({ id: 'exp_41', status: 'succeeded' });
    const events = r.stderr
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Obj);
    expect(events.map((e) => e.event)).toEqual(
      expect.arrayContaining(['note', 'started', 'progress'])
    );
    expect(events.find((e) => e.event === 'started')).toMatchObject({
      experiment: 'exp_41',
      automation: 'payment-review',
      total: 2,
    });
    expect(events.filter((e) => e.event === 'progress').map((e) => e.status)).toEqual([
      'running',
      'succeeded',
    ]);
  }, 30_000);

  // c-haiku, 4 Dec 2026: the server restarted for a few minutes; `eval` ended with server_unavailable
  // while `experiments get --wait` rode out the same outage, and the experiment it had started kept running.
  test('rides out a server that is briefly away before the wait, without starting the experiment twice', async () => {
    const page502 = () =>
      new Response('<html><body>502 Bad Gateway</body></html>', {
        status: 502,
        headers: { 'content-type': 'text/html' },
      });
    let finds = 0;
    on('GET', '/v1/automations/payment-review', () => {
      finds += 1;
      return finds === 1 ? page502() : { body: automation };
    });
    // The load balancer answers 502, but the server took the start anyway.
    on('POST', '/v1/automations/aut_1/experiments', page502);
    on('GET', '/v1/automations/aut_1/experiments', {
      data: [{ ...experiment, id: 'exp_41', runCount: 1, createdAt: new Date().toISOString() }],
      total: 1,
    });
    on('GET', '/v1/automations/aut_1/experiments/exp_41', experiment);
    on('GET', '/v1/automations/aut_1', automation);
    on('GET', /\/v1\/runs\/exec_/, run('succeeded'));
    const r = await cli(['eval', 'payment-review@live', '--example', 'over-limit']);
    expect(r.json()).toMatchObject({ id: 'exp_41', status: 'succeeded' });
    expect(finds).toBe(2);
    expect(calls().filter((c) => c.method === 'POST')).toHaveLength(1);

    // An outage that outlasts --timeout before anything started: what to run again, not a bare 502.
    server.reset();
    on('GET', '/v1/automations/payment-review', page502);
    const down = await cli([
      'eval',
      'payment-review@live',
      '--example',
      'over-limit',
      '--timeout',
      '1s',
    ]);
    expect(down.exitCode).toBe(1);
    expect(down.json<{ error: Obj }>().error).toMatchObject({
      code: 'server_unavailable',
      status: 502,
      next: ['eigenpal eval payment-review@live --example over-limit --project finance-ops'],
    });
  }, 30_000);

  // Review, 4 Dec 2026: the list labels a draft experiment `source: draft, version: draft`, never by the
  // pinned build the start sent, so matching on the ref missed it and a 502 started the dataset twice.
  test('after a lost start, the started experiment is found by what the list shows, also for a draft', () => {
    const draft = { id: 'exp_d', source: 'draft', version: 'draft', runCount: 2 };
    const live = { id: 'exp_l', source: 'live', version: '1.4.0', runCount: 2 };
    const examples = ['ex_1', 'ex_2'];
    expect(
      startedExperimentIn([live, draft], { sourceRef: 'abc123def456', examples }, false)?.id
    ).toBe('exp_d');
    expect(startedExperimentIn([draft, live], { sourceRef: '1.4.0', examples }, true)?.id).toBe(
      'exp_l'
    );
    expect(startedExperimentIn([draft, live], { sourceRef: undefined, examples }, true)?.id).toBe(
      'exp_l'
    );
    expect(
      startedExperimentIn([live], { sourceRef: 'abc123def456', examples: ['ex_1'] }, false)
    ).toBeUndefined();
  });

  test('@<branch> evaluates the preview of a pushed branch: the experiment runs on the preview, at that branch', async () => {
    on('GET', '/v1/automations/payment-review', (req: { query: Record<string, string> }) =>
      req.query.version === 'feature/new-vendor'
        ? { ...automation, id: 'wf_previewxxxxxxxxxxxxxx' }
        : { status: 404, body: { error: { message: 'Automation not found' } } }
    );
    on('POST', '/v1/automations/wf_previewxxxxxxxxxxxxxx/experiments', {
      id: 'exp_41',
      automationId: 'wf_previewxxxxxxxxxxxxxx',
    });
    on('GET', '/v1/automations/wf_previewxxxxxxxxxxxxxx/experiments/exp_41', {
      ...experiment,
      automationId: 'wf_previewxxxxxxxxxxxxxx',
    });
    on('GET', '/v1/automations/wf_previewxxxxxxxxxxxxxx/experiments', { data: [], total: 0 });
    on('GET', /\/v1\/runs\/exec_/, run('succeeded'));
    const r = await cli(['eval', 'payment-review@feature/new-vendor', '--example', 'over-limit']);
    const created = calls().find((c) => c.method === 'POST')!;
    expect(created.path).toBe('/v1/automations/wf_previewxxxxxxxxxxxxxx/experiments');
    expect(created.body).toEqual({
      examples: ['over-limit'],
      version: 'feature/new-vendor',
      concurrency: 5,
    });
    expect(r.json()).toMatchObject({ id: 'exp_41' });
    // Dogfood R9 B2: piped, the experiment is named as soon as it starts, before any wait line,
    // so a caller that stops the command still knows what to follow.
    expect(r.stderr).toContain(
      'waiting: started experiment exp_41; it keeps running if this command stops: eigenpal experiments get exp_41 --wait'
    );
  });

  test("the page of a branch's agent is named by its id: its name can be a live workflow's", async () => {
    const agent = { ...automation, id: 'agent_previewxxxxxxxxxxx', kind: 'agent' };
    on('GET', '/v1/automations/payment-review', agent);
    on('POST', `/v1/automations/${agent.id}/experiments`, { id: 'exp_41', automationId: agent.id });
    const r = await cli(['eval', 'payment-review@feature/new-vendor', '--no-wait']);
    expect(r.json()).toMatchObject({
      automation: 'payment-review',
      url: `${server.url}/finance-ops/automations/${agent.id}/evals/experiments/exp_41`,
    });
  });

  // Dogfood R8: `eval invoice@<branch>` 7 s after a push scored the previous commit's preview and said
  // nothing; another push answered exit 5, then exit 6 "still building", although eval takes --timeout.
  test('@<branch> right after a push waits for the new commit to be previewed, then evaluates it', async () => {
    const preview = (state: 'stale' | 'ready') => ({
      branch: 'feature/new-vendor',
      headCommit: 'b'.repeat(40),
      // Stale: the branch still previews its previous commit while the new one builds.
      build: { status: state === 'ready' ? 'succeeded' : 'running', commitSha: 'b'.repeat(40) },
      previewed: state === 'ready',
      waitingForSlot: false,
      problem: null,
    });
    let polls = 0;
    on('GET', '/v1/projects/finance-ops/status', () => ({
      body: { previews: [preview(++polls < 2 ? 'stale' : 'ready')] },
    }));
    on('GET', '/v1/automations/payment-review', { ...automation, id: 'wf_previewxxxxxxxxxxxxxx' });
    on('POST', '/v1/automations/wf_previewxxxxxxxxxxxxxx/experiments', {
      id: 'exp_41',
      automationId: 'wf_previewxxxxxxxxxxxxxx',
    });
    on('GET', '/v1/automations/wf_previewxxxxxxxxxxxxxx/experiments/exp_41', {
      ...experiment,
      automationId: 'wf_previewxxxxxxxxxxxxxx',
      source: 'preview',
      preview: { branch: 'feature/new-vendor', pullRequest: null, commit: 'b'.repeat(40) },
    });
    on('GET', '/v1/automations/wf_previewxxxxxxxxxxxxxx/experiments', { data: [], total: 0 });
    on('GET', /\/v1\/runs\/exec_/, run('succeeded'));
    const r = await cli(['eval', 'payment-review@feature/new-vendor', '--example', 'over-limit']);
    expect(polls).toBeGreaterThanOrEqual(2);
    const order = calls().map((c) => `${c.method} ${c.path}`);
    const lastStatus = order.lastIndexOf('GET /v1/projects/finance-ops/status');
    expect(
      order.indexOf('POST /v1/automations/wf_previewxxxxxxxxxxxxxx/experiments')
    ).toBeGreaterThan(lastStatus);
    // The result names the branch and commit it scored.
    expect(r.json()).toMatchObject({
      id: 'exp_41',
      source: 'preview',
      preview: { branch: 'feature/new-vendor', commit: 'b'.repeat(40) },
    });
  });

  test('@<branch> pushed from this clone before EigenPal knows the branch waits instead of exit 5 then 6 (b-sonnet R8 #9)', async () => {
    // The tester's path: `git push`, then `eval expense-audit@<branch> --timeout 15m` answered exit 5 "No preview"
    // (the branch was not known yet), then exit 6 "still building".
    const cleanup = cloneWith('payment-review');
    const git = (...args: string[]) =>
      Bun.spawnSync(['git', ...args], {
        cwd: dir,
        env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' },
      });
    try {
      git('init', '-q', '--initial-branch=main');
      git(
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@example.com',
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'x'
      );
      const head = new TextDecoder().decode(git('rev-parse', 'HEAD').stdout).trim();
      git('update-ref', 'refs/remotes/origin/feature/new-vendor', head);
      let polls = 0;
      on('GET', '/v1/projects/finance-ops/status', () => {
        polls += 1;
        if (polls === 1) return { body: { previews: [] } };
        const ready = polls >= 3;
        return {
          body: {
            previews: [
              {
                branch: 'feature/new-vendor',
                headCommit: head,
                build: { status: ready ? 'succeeded' : 'running', commitSha: head },
                previewed: ready,
                waitingForSlot: false,
                problem: null,
              },
            ],
          },
        };
      });
      on('GET', '/v1/automations/payment-review', {
        ...automation,
        id: 'wf_previewxxxxxxxxxxxxxx',
      });
      on('POST', '/v1/automations/wf_previewxxxxxxxxxxxxxx/experiments', {
        id: 'exp_42',
        automationId: 'wf_previewxxxxxxxxxxxxxx',
      });
      on('GET', '/v1/automations/wf_previewxxxxxxxxxxxxxx/experiments/exp_42', {
        ...experiment,
        automationId: 'wf_previewxxxxxxxxxxxxxx',
        source: 'preview',
        preview: { branch: 'feature/new-vendor', pullRequest: null, commit: head },
      });
      on('GET', '/v1/automations/wf_previewxxxxxxxxxxxxxx/experiments', { data: [], total: 0 });
      on('GET', /\/v1\/runs\/exec_/, run('succeeded'));
      const r = await cli([
        'eval',
        'payment-review@feature/new-vendor',
        '--example',
        'over-limit',
        '--timeout',
        '15m',
      ]);
      // Not 5 (no preview) nor 6 (still building): it waited, then evaluated the pushed commit.
      expect([5, 6]).not.toContain(r.exitCode);
      expect(polls).toBeGreaterThanOrEqual(3);
      expect(
        calls().some(
          (c) =>
            c.method === 'POST' && c.path === '/v1/automations/wf_previewxxxxxxxxxxxxxx/experiments'
        )
      ).toBe(true);
      expect(r.json()).toMatchObject({ source: 'preview', preview: { commit: head } });
    } finally {
      rmSync(join(dir, '.git'), { recursive: true, force: true });
      cleanup();
    }
  }, 30_000);

  test('@<branch> that a release merged answers at once instead of waiting for a preview (a-sonnet R10 #2)', async () => {
    // The tester's path: `eigenpal release` landed the branch with a merge commit; then
    // `eval x@<branch>` and `run x@<branch>` waited for EigenPal "to see the push" of a commit that never
    // gets a preview, while `eigenpal status` showed previews: [].
    const cleanup = cloneWith('payment-review');
    const git = (...args: string[]) =>
      Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
        cwd: dir,
        env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' },
      });
    const sha = () => new TextDecoder().decode(git('rev-parse', 'HEAD').stdout).trim();
    try {
      git('init', '-q', '--initial-branch=main');
      git('commit', '-q', '--allow-empty', '-m', 'start');
      git('switch', '-q', '-c', 'feature/new-vendor');
      git('add', '.');
      git('commit', '-q', '-m', 'change');
      const branchHead = sha();
      git('update-ref', 'refs/remotes/origin/feature/new-vendor', branchHead);
      git('switch', '-q', 'main');
      git('merge', '-q', '--no-ff', '--no-edit', 'feature/new-vendor');
      const mergeCommit = sha();
      git('switch', '-q', 'feature/new-vendor');
      let previews: unknown[] = [];
      on('GET', '/v1/projects/finance-ops/status', () => ({
        body: {
          live: {
            branch: 'main',
            headCommit: mergeCommit,
            live: true,
            build: { status: 'succeeded', commitSha: mergeCommit },
          },
          previews,
        },
      }));
      const started = Date.now();
      const evaluated = await cli([
        'eval',
        'payment-review@feature/new-vendor',
        '--example',
        'over-limit',
      ]);
      expect(evaluated.exitCode).toBe(5);
      expect(evaluated.json()).toMatchObject({
        error: {
          code: 'not_found',
          message: `feature/new-vendor has no preview: its commit ${branchHead.slice(0, 7)} is already in what is live on main (commit ${mergeCommit.slice(0, 7)}), so EigenPal builds no preview of it.`,
          next: ['eigenpal eval payment-review@live --example over-limit', 'eigenpal status'],
        },
      });
      const ran = await cli(['run', 'payment-review@feature/new-vendor', '--input', 'amount=3']);
      expect(ran.exitCode).toBe(5);
      expect(ran.json()).toMatchObject({
        error: { code: 'not_found', next: ['eigenpal run payment-review@live', 'eigenpal status'] },
      });
      // Answered from the first status read, not after a wait.
      expect(Date.now() - started).toBeLessThan(15_000);
      expect(calls().some((c) => c.method === 'POST')).toBe(false);

      // A stale clone: EigenPal previews a newer commit of the branch (pushed from elsewhere, not
      // fetched here), so the preview is run, not refused as already live.
      previews = [
        {
          branch: 'feature/new-vendor',
          headCommit: 'c'.repeat(40),
          build: { status: 'succeeded', commitSha: 'c'.repeat(40) },
          previewed: true,
          waitingForSlot: false,
          problem: null,
        },
      ];
      const stale = await cli([
        'eval',
        'payment-review@feature/new-vendor',
        '--example',
        'over-limit',
        '--timeout',
        '1s',
      ]);
      // It waits for EigenPal to see this clone's push, as before the check (exit 3 at --timeout).
      expect(stale.exitCode).toBe(3);
      expect(stale.json()).toMatchObject({ error: { code: 'timeout' } });
    } finally {
      rmSync(join(dir, '.git'), { recursive: true, force: true });
      cleanup();
    }
  }, 30_000);

  test('@<branch> whose preview does not finish building within --timeout exits 3 and starts nothing', async () => {
    on('GET', '/v1/projects/finance-ops/status', {
      previews: [
        {
          branch: 'feature/new-vendor',
          headCommit: 'b'.repeat(40),
          build: { status: 'running', commitSha: 'b'.repeat(40) },
          previewed: false,
          waitingForSlot: false,
          problem: null,
        },
      ],
    });
    on('GET', '/v1/automations/payment-review', { ...automation, id: 'wf_previewxxxxxxxxxxxxxx' });
    const r = await cli(['eval', 'payment-review@feature/new-vendor', '--timeout', '300ms']);
    expect(r.exitCode).toBe(3);
    expect(r.json()).toMatchObject({
      error: {
        code: 'timeout',
        message: expect.stringContaining(
          'The preview of feature/new-vendor (commit bbbbbbb) was not ready'
        ),
        next: ['eigenpal eval payment-review@feature/new-vendor', 'eigenpal status'],
      },
    });
    expect(calls().some((c) => c.method === 'POST')).toBe(false);
  });

  test('a wait that runs out exits 3, says the examples wait for a worker, and next follows the experiment by id', async () => {
    liveAutomation();
    const queued = {
      ...experiment,
      status: 'queued',
      state: 'queued',
      passedCount: 0,
      failedCount: 0,
      completedAt: null,
      runs: experiment.runs.map((r) => ({ ...r, outcome: 'pending', evalPassed: null })),
      resultsByRun: {},
    };
    on('POST', '/v1/automations/aut_1/experiments', { id: 'exp_41', automationId: 'aut_1' });
    on('GET', '/v1/automations/aut_1/experiments/exp_41', queued);
    on('GET', '/v1/automations/aut_1', automation);
    // Its runs were taken by a worker and wait for a sandbox: the summary says so.
    const waiting = run('running', { steps: [] });
    (waiting.timing as Obj).waitingForSandbox = true;
    on('GET', /^\/v1\/runs\/[^/]+$/, waiting);
    const r = await cli(['eval', 'payment-review@live', '--timeout', '300ms']);
    expect(r.exitCode).toBe(3);
    expect(r.json()).toMatchObject({
      id: 'exp_41',
      status: 'queued',
      summary:
        'queued: waiting for a worker: 0 of 2 examples done; 2 queued for a code sandbox to run their steps in (every one is busy)',
      next: ['eigenpal experiments get exp_41 --wait --project finance-ops'],
    });
  });

  test.each([
    // Without an outputSchema an agent's output has no type, and the evaluator does not compile.
    ['agent', 'agent.ts', 'createAgent({ ... })', SNIPPET, '; the agent needs an outputSchema'],
    ['extractor', 'extractor.ts', 'createExtractor({ ... })', SNIPPET, ''],
    ['parser', 'parser.ts', 'createParser({ ... })', PARSER_SNIPPET, ''],
  ])(
    'without an evaluator, the advice (%s) names %s and %s, never .output(...)',
    async (kind, file, place, snippet, needs) => {
      const record = { ...automation, kind };
      on('GET', '/v1/automations/payment-review', record);
      on('GET', '/v1/automations/aut_1', record);
      let examples = true;
      on('POST', '/v1/automations/aut_1/experiments', () =>
        examples
          ? { status: 200, body: { id: 'exp_41', automationId: 'aut_1' } }
          : {
              status: 400,
              body: {
                error: { code: 'validation_failed', message: 'The automation has no examples.' },
              },
            }
      );
      on('GET', '/v1/experiments/exp_41', { id: 'exp_41', automationId: 'aut_1' });
      const ungraded = {
        ...experiment,
        runs: experiment.runs.map((r) => ({ ...r, outcome: 'ungraded', evalPassed: null })),
        resultsByRun: {},
      };
      on('GET', '/v1/automations/aut_1/experiments/exp_41', ungraded);
      on('GET', '/v1/automations/aut_1/experiments', { data: [ungraded], total: 1 });
      on('GET', /\/v1\/runs\/exec_/, run('succeeded'));
      const edit = `add ${snippet} after ${place} in payment-review/${file} of a clone of the project (exactDiff and weightedScore from '@eigenpal/automations'${needs})`;

      const evaluated = await cli(['eval', 'payment-review@live']);
      expect(evaluated.exitCode).toBe(4);
      expect((evaluated.json<{ error: Obj }>().error.next as string[])[0]).toBe(edit);
      expect(evaluated.stdout).toContain(`after ${place} add ${snippet}`);
      expect(evaluated.stdout).not.toContain('.output(');

      const got = await cli(['experiments', 'get', 'exp_41']);
      expect((got.json<Obj>().next as string[])[0]).toBe(edit);
      expect(got.stdout).not.toContain('.output(');

      // Without examples too, the hint to add an evaluator names the right place.
      examples = false;
      const empty = await cli(['eval', 'payment-review@live']);
      expect(empty.exitCode).toBe(4);
      expect(empty.stdout).toContain('payment-review has no examples');
      expect(empty.stdout).toContain(`after ${place} add ${snippet}`);
      expect(empty.stdout).not.toContain('.output(');
    }
  );

  test('F13: without an evaluator nothing is checked: exit 4 not_checked, said first, the examples still in the result, next is the file that adds the evaluator', async () => {
    liveAutomation();
    const ungraded = {
      ...experiment,
      passedCount: 0,
      failedCount: 0,
      ungradedCount: 2,
      avgScore: null,
      runs: experiment.runs.map((r) => ({
        ...r,
        outcome: 'ungraded',
        evalPassed: null,
        evalScore: null,
      })),
      resultsByRun: {},
    };
    on('POST', '/v1/automations/aut_1/experiments', { id: 'exp_41', automationId: 'aut_1' });
    on('GET', '/v1/automations/aut_1/experiments/exp_41', ungraded);
    on('GET', '/v1/automations/aut_1/experiments', { data: [ungraded], total: 1 });
    on('GET', '/v1/automations/aut_1', automation);
    on('GET', /\/v1\/runs\/exec_/, run('succeeded'));
    const r = await cli(['eval', 'payment-review@live']);
    // F13 (Timur, final): an eval that graded nothing exits non-zero (4) with the error code not_checked; the
    // examples still ran and their result is in the error document.
    expect(r.exitCode).toBe(4);
    const error = r.json<{ error: Obj }>().error;
    expect(error).toMatchObject({
      code: 'not_checked',
      message: 'Nothing was checked: payment-review has no evaluator',
      exitCode: 4,
      next: [
        `add ${SNIPPET} after .output(...) in payment-review/workflow.ts of a clone of the project (exactDiff and weightedScore from '@eigenpal/automations')`,
        'eigenpal eval payment-review --project finance-ops',
      ],
    });
    const doc = error.result as Obj;
    expect(doc).toMatchObject({
      status: 'not_checked',
      checked: false,
      summary:
        'Nothing was checked: payment-review has no evaluator. 2 examples ran; none was compared with expected.json',
      ungraded: 2,
      passed: 0,
      failed: 0,
    });
    // F12: checked and status come before every count; the ungraded count before passed and failed.
    const keys = Object.keys(doc);
    for (const count of ['ungraded', 'passed', 'failed', 'total']) {
      expect(keys.indexOf('status')).toBeLessThan(keys.indexOf(count));
      expect(keys.indexOf('checked')).toBeLessThan(keys.indexOf(count));
    }
    expect(keys.indexOf('ungraded')).toBeLessThan(keys.indexOf('passed'));
    expect(String(doc.note)).toStartWith(
      '2 examples ran, none graded (payment-review has no evaluator)'
    );
    expect(String(doc.note)).toContain('.defineEvalPass(weightedScore(');
    expect((doc.examples as Obj[]).map((e) => e.outcome)).toEqual(['ungraded', 'ungraded']);
    const human = await cli(['eval', 'payment-review@live', '--no-json']);
    expect(human.exitCode).toBe(4);
    // Progress lines aside, the error block starts with the sentence; nothing on stdout.
    const block = human.stderr.slice(human.stderr.indexOf('✗')).split('\n');
    expect(block[0]).toBe('✗ Nothing was checked: payment-review has no evaluator');
    expect(human.stdout).toBe('');
    // The examples that ran are shown under it; never "0 passed".
    expect(human.stderr).toContain('eur-ok');
    expect(human.stderr).not.toContain('0 passed');
  });

  test('F13: eval with nothing to evaluate: exit 4 not_checked, a note on how to add an example, not not_found', async () => {
    liveAutomation();
    on('POST', '/v1/automations/aut_1/experiments', () => ({
      status: 400,
      body: { error: { code: 'validation_failed', message: 'The automation has no examples.' } },
    }));
    on('GET', '/v1/automations/aut_1', automation);
    const r = await cli(['eval', 'payment-review@live']);
    expect(r.exitCode).toBe(4);
    const error = r.json<{ error: Obj }>().error;
    expect(error).toMatchObject({
      code: 'not_checked',
      message: 'Nothing was checked: payment-review has no examples',
      next: [
        'create <payment-review folder>/dataset/<example>/input.json and expected.json in a clone of the project',
        'eigenpal eval payment-review --project finance-ops',
      ],
    });
    const doc = error.result as Obj;
    expect(doc).toMatchObject({
      id: null,
      automation: 'payment-review',
      status: 'not_checked',
      checked: false,
      summary: 'Nothing was checked: payment-review has no examples',
      total: 0,
    });
    expect(String(doc.note)).toContain('eigenpal datasets add --from-run <run>');
    expect(String(doc.note)).toContain('.defineEvalPass(');
    const human = await cli(['eval', 'payment-review@live', '--no-json']);
    expect(human.exitCode).toBe(4);
    // Progress lines aside, the error block starts with the sentence; nothing on stdout.
    expect(human.stderr.slice(human.stderr.indexOf('✗')).split('\n')[0]).toBe(
      '✗ Nothing was checked: payment-review has no examples'
    );
    expect(human.stdout).toBe('');
  });

  test('eval with no examples of an automation that has an evaluator asks for an example only (b-sonnet R8 #10)', async () => {
    const cleanup = cloneWith('payment-review');
    try {
      writeFileSync(
        join(dir, 'finance/payment-review/workflow.ts'),
        "import { createWorkflow, llmJudge, weightedScore } from '@eigenpal/automations';\nexport default createWorkflow({}).defineEvaluator('tone', llmJudge({ prompt: 'Polite?' })).defineEvalPass(weightedScore({ weights: { tone: 1 }, threshold: 0.7 }));\n"
      );
      liveAutomation();
      on('POST', '/v1/automations/aut_1/experiments', () => ({
        status: 400,
        body: { error: { code: 'validation_failed', message: 'The automation has no examples.' } },
      }));
      on('GET', '/v1/automations/aut_1', automation);
      const r = await cli(['eval', 'payment-review@live']);
      expect(r.exitCode).toBe(4);
      const note = String((r.json<{ error: Obj }>().error.result as Obj).note);
      expect(note).toContain('Add an example');
      expect(note).not.toContain('evaluator');
    } finally {
      cleanup();
    }
  });

  test('eval --live when the examples exist only in this clone: commit and release them, or drop @live', async () => {
    const cleanup = cloneWith('payment-review');
    try {
      mkdirSync(join(dir, 'finance/payment-review/dataset/over-limit'), { recursive: true });
      writeFileSync(join(dir, 'finance/payment-review/dataset/over-limit/input.json'), '{}\n');
      liveAutomation();
      on('POST', '/v1/automations/aut_1/experiments', () => ({
        status: 400,
        body: { error: { code: 'validation_failed', message: 'The automation has no examples.' } },
      }));
      on('GET', '/v1/automations/aut_1', automation);
      const r = await cli(['eval', 'payment-review@live']);
      expect(r.exitCode).toBe(4);
      const error = r.json<{ error: Obj }>().error;
      expect(error).toMatchObject({
        code: 'not_checked',
        message: 'Nothing was checked: payment-review has no live examples',
        next: ['eigenpal eval payment-review --project finance-ops'],
      });
      const doc = error.result as Obj;
      expect(doc).toMatchObject({
        status: 'not_checked',
        checked: false,
        summary: 'Nothing was checked: payment-review has no live examples',
      });
      expect(String(doc.note)).toContain('exists only in this clone');
      expect(String(doc.note)).toContain('drop @live');
    } finally {
      cleanup();
    }
  });

  // Dogfood R9 B1: an agent's @<branch> eval answered "no live examples" and "drop @live" although
  // @live was never used.
  test('eval @<branch> with no examples there names the branch, never @live', async () => {
    const cleanup = cloneWith('payment-review');
    try {
      mkdirSync(join(dir, 'finance/payment-review/dataset/over-limit'), { recursive: true });
      writeFileSync(join(dir, 'finance/payment-review/dataset/over-limit/input.json'), '{}\n');
      on('GET', '/v1/automations/payment-review', {
        ...automation,
        id: 'wf_previewxxxxxxxxxxxxxx',
      });
      let answer = 'No examples to run';
      // As the experiments route answers a validation error.
      on('POST', '/v1/automations/wf_previewxxxxxxxxxxxxxx/experiments', () => ({
        status: 400,
        body: {
          message: 'Validation failed',
          issues: [{ field: '<root>', message: answer, code: 'invalid_value' }],
          requestId: 'req_1',
        },
      }));
      const r = await cli(['eval', 'payment-review@feature/new-vendor']);
      expect(r.exitCode).toBe(4);
      const error = r.json<{ error: Obj }>().error;
      expect(error.message).toBe(
        'Nothing was checked: payment-review has no examples at feature/new-vendor'
      );
      const text = JSON.stringify(error);
      expect(text).not.toContain('@live');
      expect(text).not.toContain('no live examples');
      expect(String((error.result as Obj).note)).toContain('push feature/new-vendor');

      // The server, which read the branch, says what is missing there: that is the note.
      answer =
        'No examples to run: the preview of feature/new-vendor (bbbbbbb) has no dataset examples of payment-review. Commit and push them to feature/new-vendor, then run the eval again.';
      const told = await cli(['eval', 'payment-review@feature/new-vendor']);
      expect(String((told.json<{ error: Obj }>().error.result as Obj).note)).toBe(answer);
    } finally {
      cleanup();
    }
  });

  // An EIGENPAL_PROJECT in a clone nobody linked: every eval of a change tested live and said only "(live)".
  test('an eval that tests live although nobody asked for it says so before it starts, and how to test the files', async () => {
    const cleanup = cloneWith('payment-review');
    try {
      liveAutomation();
      on('POST', '/v1/automations/aut_1/experiments', { id: 'exp_41', automationId: 'aut_1' });
      on('GET', '/v1/automations/aut_1/experiments/exp_41', experiment);
      on('GET', '/v1/automations/aut_1/experiments', { data: [experiment], total: 1 });
      on('GET', '/v1/automations/aut_1', automation);
      on('GET', /\/v1\/runs\/exec_/, run('succeeded'));
      rmSync(join(dir, '.eigenpal'), { recursive: true });
      const env = { NO_COLOR: '1', EIGENPAL_PROJECT: 'finance-ops' };
      const asked = await server.run(['eval', 'payment-review@live'], { env });
      const quiet = await server.run(['eval', 'payment-review', '-q'], { env });
      const r = await server.run(['eval', 'payment-review'], { env });
      const one = await server.run(['eval', 'payment-review', '--example', 'eur-ok'], { env });
      expect(one.stderr).toMatch(
        /`eigenpal eval payment-review@live --example eur-ok[^`]*` says so/
      );

      expect(asked.stderr).not.toContain('not your local files');
      expect(r.stderr.indexOf('warning: This tests the live version of payment-review')).toBe(0);
      expect(r.stderr).toContain('this folder is not linked to a project');
      expect(r.stderr).toContain('`eigenpal link finance-ops`');
      expect(quiet.stderr).toBe('');
      // Only the entry in `warnings` is new.
      expect(r.exitCode).toBe(asked.exitCode);
      const { warnings, ...result } = r.json<Obj>();
      const { warnings: none, ...before } = asked.json<Obj>();
      expect(result).toEqual(before);
      expect(none).toEqual([]);
      expect(warnings).toMatchObject([{ code: 'evaluates_live' }]);
      const starts = calls().filter((c) => c.method === 'POST');
      expect(starts.slice(0, 3).map((c) => c.body)).toEqual([
        starts[0]!.body,
        starts[0]!.body,
        starts[0]!.body,
      ]);
    } finally {
      cleanup();
    }
  });

  test('a linked clone without the automation says that it tests live, a person sees it once', async () => {
    const cleanup = cloneWith('other-automation');
    try {
      liveAutomation();
      on('POST', '/v1/automations/aut_1/experiments', { id: 'exp_41', automationId: 'aut_1' });
      const r = await cli(['eval', 'payment-review', '--no-wait', '--no-json']);
      expect(r.stderr.split('not your local files')).toHaveLength(2);
      expect(r.stderr).toContain('this project folder has no automation payment-review');
    } finally {
      cleanup();
    }
  });

  test('eval of local source outside a project folder: no such automation', async () => {
    writeFileSync(join(dir, 'README.md'), 'not a project');
    const r = await cli(['eval', 'payment-review']);
    expect(r.exitCode).toBe(5);
    expect(r.json()).toMatchObject({ error: { code: 'not_found' } });
  });
});

describe('eval baseline', () => {
  // Dogfood, 3 Dec: eval's baseline compared only pass/fail, so it said "unchanged" where compare said worse.
  test('worse and better follow the same rule as experiments compare', () => {
    const example = (outcome: string, score: number) => ({
      outcome,
      evaluators: [{ name: 'fields', score }],
    });
    expect(exampleChange(example('passed', 1), example('passed', 0.8))).toBe('worse');
    expect(exampleChange(example('failed', 0.4), example('failed', 0.6))).toBe('better');
    expect(exampleChange(example('passed', 1), example('errored', 1))).toBe('worse');
    expect(exampleChange(example('failed', 0), example('passed', 1))).toBe('better');
    expect(exampleChange(example('passed', 1), example('passed', 1))).toBeNull();
  });

  // An agent's experiment names the judge `llm_judge`, a workflow's `llm-judge`.
  test.each(['llm_judge', 'llm-judge'])(
    "a judge's (%s) small move is no change",
    (evaluatorType) => {
      const judged = (outcome: string, score: number) =>
        experimentView(
          {
            ...experiment,
            runs: [{ ...experiment.runs[0], outcome }],
            resultsByRun: {
              exec_a: [{ evaluatorName: 'tone', evaluatorType, score, passed: null }],
            },
          },
          { baseUrl: 'https://studio.test', project: 'finance-ops', automation: 'payment-review' }
        );
      const change = (before: Obj, after: Obj) => {
        const { worse, better } = baselineSummary(after, before);
        return { worse, better };
      };
      expect(change(judged('passed', 0.9), judged('passed', 0.86))).toEqual({
        worse: [],
        better: [],
      });
      expect(change(judged('passed', 0.9), judged('passed', 0.8))).toEqual({
        worse: ['eur-ok'],
        better: [],
      });
      expect(change(judged('failed', 0.9), judged('passed', 0.6))).toEqual({
        worse: [],
        better: ['eur-ok'],
      });
    }
  );
});

describe('runs logs of a run that failed', () => {
  test('ends with the failure and its error, and an agent log reads as calls and results', async () => {
    // Dogfood R7 #16: both logs ended "completed", and the agent log was raw protocol JSON.
    on('GET', '/v1/runs/exec_1', run('failed'));
    on('GET', /\/v1\/runs\/exec_1\/events/, {
      data: [
        { type: 'started', timestamp: '2026-12-04T09:40:00.000Z', status: 'running' },
        {
          type: 'step.failure',
          timestamp: '2026-12-04T09:40:01.000Z',
          message: 'the input does not fit "read-invoice"',
          metadata: { step: 'reading', durationMs: 400 },
        },
        {
          type: 'agent.turn',
          timestamp: '2026-12-04T09:40:01.500Z',
          message: '→ checkDraft: {"ok":false}',
          metadata: { kind: 'tool', seq: 1 },
        },
        {
          type: 'failed',
          timestamp: '2026-12-04T09:40:02.000Z',
          status: 'failed',
          message:
            'Step reading failed: the input does not fit "read-invoice"\nvendor_country: required',
        },
      ],
      nextCursor: null,
    });
    const r = await server.run(['runs', 'logs', 'exec_1', '--no-json'], { env: { NO_COLOR: '1' } });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout.trimEnd().split('\n').slice(-4)).toEqual([
      '    the input does not fit "read-invoice"',
      '09:40:01Z   → checkDraft: {"ok":false}',
      '09:40:02Z failed: Step reading failed: the input does not fit "read-invoice"',
      '    vendor_country: required',
    ]);
  });
});
