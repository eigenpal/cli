import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeServer, reply, type FakeServer } from '../../kernel/testing';
import { fieldPointer } from './lib/reviews';

const SUMMARY = {
  id: 'hrt_1',
  runId: 'run_1',
  automationId: 'wf_1xxxxxxxxxxxxxxxxxxxx',
  automationName: 'payment-review',
  project: { id: 'prj_1', slug: 'finance-ops' },
  sourceKind: 'workflow_step',
  sourceLabel: 'human-review',
  status: 'pending',
  requiredCount: 2,
  confirmedCount: 1,
  version: 3,
  createdAt: '2026-11-20T10:00:00.000Z',
  updatedAt: '2026-11-20T10:05:00.000Z',
};

const DETAIL = {
  ...SUMMARY,
  instructions: 'Confirm the vendor and the amount.',
  files: [
    {
      fileId: 'file_1',
      filename: 'invoice.pdf',
      mimeType: 'application/pdf',
      size: 9,
      fieldName: 'document',
      artifactPath: 'input/document/file_1-invoice.pdf',
    },
  ],
  decisions: [
    {
      id: 'dec_1',
      path: '/vendor',
      originalValue: 'Acme',
      currentValue: 'Acme',
      required: true,
      reason: 'always',
      confirmedBy: 'user_1',
      confirmedAt: '2026-11-20T10:04:00.000Z',
      version: 2,
    },
    {
      id: 'dec_2',
      path: '/amount',
      originalValue: 100,
      currentValue: 100,
      required: true,
      reason: 'low_confidence',
      confirmedBy: null,
      confirmedAt: null,
      version: 1,
    },
  ],
  completedAt: null,
  outcomeReason: null,
};

let server: FakeServer;
afterEach(() => server?.close());

describe('reviews list', () => {
  test('pages the queue with an opaque cursor and filters by automation and age', async () => {
    server = fakeServer({
      'GET /v1/automations': () => ({
        data: [{ id: 'wf_1xxxxxxxxxxxxxxxxxxxx', name: 'payment-review' }],
      }),
      'GET /v1/reviews': () => ({ data: [SUMMARY], nextCursor: 'srv_2' }),
    });
    const r = await server.run([
      'reviews',
      'list',
      '--automation',
      'payment-review',
      '--waiting-since',
      '1d',
      '--limit',
      '5',
    ]);
    expect(r.exitCode).toBe(0);
    const doc = r.doc() as { items: unknown[]; nextCursor: string };
    expect(doc).toMatchSnapshot();
    const call = server.calls.find((s) => s.path === '/v1/reviews')!;
    expect(call.query.automation).toBe('wf_1xxxxxxxxxxxxxxxxxxxx');
    expect(call.query.limit).toBe('5');
    expect(Date.parse(call.query.waitingBefore!)).toBeLessThan(Date.now() - 86_000_000);

    const next = await server.run(['reviews', 'list', '--cursor', doc.nextCursor]);
    expect(next.exitCode).toBe(0);
    expect(server.calls.at(-1)!.query.cursor).toBe('srv_2');
  });

  test.each([
    ['an agent of 1.0', 'awf_Wq3nB8sT1xYz0LmKp7RcD'],
    ['an agent', 'agent_Wq3nB8sT1xYz0LmKp7RcD'],
    ['a workflow', 'wf_AH9soXr2Aq4firaYWGkS_'],
  ])('--automation takes the id of %s as it is', async (_kind, id) => {
    server = fakeServer({
      'GET /v1/automations': () => ({ data: [] }),
      'GET /v1/reviews': () => ({ data: [SUMMARY], nextCursor: null }),
    });
    const r = await server.run(['reviews', 'list', '--automation', id]);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(server.calls.find((s) => s.path === '/v1/reviews')!.query.automation).toBe(id);
  });

  test('a draft run is marked in the CASE column and tasks carry their run start', async () => {
    const draft = {
      ...SUMMARY,
      subject: 'contract.pdf',
      run: { source: 'draft', trigger: 'cli', startedAt: '2026-12-04T00:49:00.000Z' },
    };
    server = fakeServer({
      'GET /v1/projects': () => ({ data: [{ id: 'prj_1', slug: 'finance-ops' }] }),
      'GET /v1/reviews': () => ({ data: [draft], nextCursor: null }),
    });
    const r = await server.run(['reviews', 'list']);
    expect(r.json<{ items: unknown[] }>().items[0]).toMatchObject({
      subject: 'contract.pdf',
      runSource: 'draft',
      runStartedAt: '2026-12-04T00:49:00.000Z',
    });
    const human = await server.run(['reviews', 'list', '--no-json']);
    expect(human.stdout).toContain('contract.pdf (draft run)');
  });

  test('a task of a verification queue has no run: it shows its queue and who it is assigned to', async () => {
    const queued = {
      ...SUMMARY,
      runId: null,
      automationId: null,
      automationName: 'invoice-checks',
      sourceKind: 'external',
      queueId: 'vq_1',
      queueName: 'invoice-checks',
      assignedTo: 'user_2',
      assignedToName: 'Dana',
    };
    server = fakeServer({
      'GET /v1/projects': () => ({ data: [{ id: 'prj_1', slug: 'finance-ops' }] }),
      'GET /v1/reviews': () => ({ data: [queued], nextCursor: null }),
      'GET /v1/reviews/hrt_1': () => ({ ...DETAIL, ...queued }),
      'POST /v1/reviews/hrt_1/approve': () => ({ ...DETAIL, ...queued, status: 'approved' }),
    });
    const r = await server.run(['reviews', 'list']);
    expect(r.json<{ items: unknown[] }>().items[0]).toMatchObject({
      run: null,
      queue: 'invoice-checks',
      queueId: 'vq_1',
      assignedTo: 'user_2',
      assignedToName: 'Dana',
    });
    for (const argv of [
      ['reviews', 'list', '--no-json'],
      ['reviews', 'get', 'hrt_1', '--no-json'],
      ['reviews', 'approve', 'hrt_1', '--dry-run', '--no-json'],
      ['reviews', 'approve', 'hrt_1', '--yes', '--no-json'],
    ]) {
      const human = await server.run(argv);
      expect(human.exitCode, human.stderr).toBe(0);
      expect(human.stdout).not.toMatch(/\bnull\b/);
    }
  });

  test('--status lists decided tasks with who decided them and when', async () => {
    const approved = {
      ...SUMMARY,
      status: 'approved',
      subject: 'Acme · invoice.pdf',
      completedAt: '2026-11-20T11:00:00.000Z',
      completedByName: 'Ana Novak',
    };
    server = fakeServer({
      'GET /v1/projects': () => ({ data: [{ id: 'prj_1', slug: 'finance-ops' }] }),
      'GET /v1/reviews': () => ({ data: [approved], nextCursor: null }),
    });
    const r = await server.run(['reviews', 'list', '--status', 'approved']);
    expect(r.exitCode).toBe(0);
    expect(server.calls.find((s) => s.path === '/v1/reviews')!.query.status).toBe('approved');
    expect(r.json<{ items: unknown[] }>().items[0]).toMatchObject({
      status: 'approved',
      subject: 'Acme · invoice.pdf',
      reviewer: 'Ana Novak',
      decidedAt: '2026-11-20T11:00:00.000Z',
    });

    const human = await server.run(['reviews', 'list', '--status', 'approved', '--no-json']);
    expect(human.stdout).toContain('REVIEWER');
    expect(human.stdout).toContain('Ana Novak');

    // The default stays the queue of waiting tasks; the server is not asked for a status.
    await server.run(['reviews', 'list']);
    expect(server.calls.at(-1)!.query.status).toBeUndefined();

    const wrong = await server.run(['reviews', 'list', '--status', 'done']);
    expect(wrong.exitCode).toBe(2);
  });

  test('outside a clone with one project you can open: scoped to it, and the warning says so', async () => {
    server = fakeServer({
      'GET /v1/projects': () => ({ data: [{ id: 'prj_1', slug: 'finance-ops' }] }),
      'GET /v1/reviews': () => ({ data: [SUMMARY], nextCursor: null }),
    });
    const r = await server.run(['reviews', 'list']);
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toBe('');
    expect(server.calls.find((s) => s.path === '/v1/reviews')!.query.project).toBe('prj_1');
    expect(r.json<{ warnings: unknown[] }>().warnings).toEqual([
      {
        code: 'project_assumed',
        message: expect.stringContaining('finance-ops, the only project'),
      },
    ]);

    // With several projects nothing is assumed: the list spans them.
    server.close();
    server = fakeServer({
      'GET /v1/projects': () => ({
        data: [
          { id: 'prj_1', slug: 'finance-ops' },
          { id: 'prj_2', slug: 'claims' },
        ],
      }),
      'GET /v1/reviews': () => ({ data: [SUMMARY], nextCursor: null }),
    });
    const many = await server.run(['reviews', 'list']);
    expect(many.exitCode).toBe(0);
    expect(server.calls.find((s) => s.path === '/v1/reviews')!.query.project).toBeUndefined();
    expect(many.json<{ warnings: unknown[] }>().warnings).toEqual([]);
  });

  test('--env outside a clone uses the only project you can open for its chain', async () => {
    server = fakeServer({
      'GET /v1/projects': () => ({ data: [{ id: 'prj_1', slug: 'finance-ops' }] }),
      'GET /v1/projects/prj_1/status': () => ({
        environments: [{ name: 'prod', url: 'https://prod.example.test' }],
      }),
    });
    const r = await server.run(['reviews', 'list', '--env', 'prod']);
    // Not signed in to prod here: the point is that the project was found, not project_required.
    expect(r.json<{ error: { code: string; message: string } }>().error).toMatchObject({
      code: 'not_signed_in',
      message: expect.stringContaining('https://prod.example.test'),
    });
    expect(r.json<{ warnings: Array<{ code: string }> }>().warnings[0]!.code).toBe(
      'project_assumed'
    );
  });

  test('--env naming the server EIGENPAL_API_KEY is for uses that key (no saved profile needed)', async () => {
    server = fakeServer({
      'GET /v1/projects': () => ({ data: [{ id: 'prj_1', slug: 'finance-ops' }] }),
      'GET /v1/reviews': () => ({ data: [SUMMARY], nextCursor: null }),
    });
    server.routes['GET /v1/projects/prj_1/status'] = () => ({
      environments: [{ name: 'dev', url: server.url }],
    });
    const r = await server.run(['reviews', 'list', '--env', 'dev']);
    expect(r.exitCode, r.stdout).toBe(0);
    expect(server.calls.some((c) => c.path === '/v1/reviews')).toBe(true);
  });

  test('an unknown automation is not_found (exit 5)', async () => {
    server = fakeServer({ 'GET /v1/automations': () => ({ data: [] }) });
    const r = await server.run(['reviews', 'list', '--automation', 'nope']);
    expect(r.exitCode).toBe(5);
    expect(r.json<{ error: { code: string } }>().error.code).toBe('not_found');
  });
});

describe('reviews get', () => {
  test('prints the task with its fields and files', async () => {
    server = fakeServer({ 'GET /v1/reviews/hrt_1': () => DETAIL });
    const r = await server.run(['reviews', 'get', 'hrt_1']);
    expect(r.exitCode).toBe(0);
    expect(r.doc()).toMatchSnapshot();
  });

  test('a person sees the fields table', async () => {
    server = fakeServer({ 'GET /v1/reviews/hrt_1': () => DETAIL });
    const r = await server.run(['reviews', 'get', 'hrt_1', '--no-json']);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain('/amount');
    expect(r.stdout).toContain('invoice.pdf');
    // Each WHY code is explained once, in words.
    expect(r.stdout).toContain('low confidence: Its confidence is below the step threshold');
  });

  // b-sonnet, 4 Dec 2026: `reviews get` cut a long summary in the table and never showed it whole.
  test('a value the table cuts is printed whole below it', async () => {
    const summary = `Dear Sam, ${'your claim was approved apart from one receipt. '.repeat(3)}Thanks.`;
    const detail = {
      ...DETAIL,
      decisions: [
        ...DETAIL.decisions,
        {
          id: 'dec_3',
          path: '/summary',
          originalValue: summary,
          currentValue: summary,
          required: true,
          reason: 'always',
          confirmedBy: null,
          confirmedAt: null,
          version: 1,
        },
      ],
    };
    server = fakeServer({ 'GET /v1/reviews/hrt_1': () => detail });
    const r = await server.run(['reviews', 'get', 'hrt_1', '--no-json']);
    expect(r.stdout).toContain('Full values');
    const shown = r.stdout.slice(r.stdout.indexOf('/summary:'));
    expect(shown.replace(/\s+/g, ' ')).toContain(summary);
    expect(Math.max(...r.stdout.split('\n').map((line) => line.length))).toBeLessThan(120);
  });

  test('WHY says a field was not selected, in words, instead of the code `unmatched`', async () => {
    const detail = {
      ...DETAIL,
      decisions: [
        ...DETAIL.decisions,
        {
          id: 'dec_3',
          path: '/comment',
          originalValue: '',
          currentValue: '',
          required: false,
          reason: 'unmatched',
          confirmedBy: null,
          confirmedAt: null,
          version: 1,
        },
      ],
    };
    server = fakeServer({ 'GET /v1/reviews/hrt_1': () => detail });
    const r = await server.run(['reviews', 'get', 'hrt_1', '--no-json']);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).not.toContain('unmatched');
    expect(r.stdout).toContain(
      'not selected: The step did not select this field. It needs no confirmation, but you may correct it.'
    );
  });

  test('a missing task exits 5 and points at the list', async () => {
    server = fakeServer({});
    const r = await server.run(['reviews', 'get', 'hrt_9']);
    expect(r.exitCode).toBe(5);
    expect(r.json<{ error: { next: string[] } }>().error.next).toEqual(['eigenpal reviews list']);
  });
});

/** A `review` step without a selection: the person checks the whole record, no decisions yet. */
const WHOLE_RECORD = {
  ...SUMMARY,
  requiredCount: 0,
  confirmedCount: 0,
  instructions: 'Check the terms against the contract.',
  files: [],
  decisions: [],
  // Stored as jsonb: keys come back by length, not in the schema's order.
  machineData: { has_dpa: false, supplier: 'Helvetia', email: 'x'.repeat(500) },
  draftData: { has_dpa: false, supplier: 'Helvetia', email: 'x'.repeat(500) },
  schema: {
    type: 'object',
    properties: {
      supplier: { type: 'string' },
      email: { type: 'string' },
      has_dpa: { type: 'boolean' },
    },
  },
  selectionReasons: { '/has_dpa': 'unmatched', '/supplier': 'unmatched', '/email': 'unmatched' },
  completedAt: null,
  outcomeReason: null,
};

describe('a review of the whole record', () => {
  test('get lists every field in the schema order', async () => {
    server = fakeServer({ 'GET /v1/reviews/hrt_1': () => WHOLE_RECORD });
    const r = await server.run(['reviews', 'get', 'hrt_1']);
    expect(r.exitCode).toBe(0);
    const doc = r.doc() as {
      fields: Array<{ path: string; required: boolean; confirmed: boolean }>;
    };
    expect(doc.fields.map((f) => f.path)).toEqual(['/supplier', '/email', '/has_dpa']);
    expect(doc.fields.every((f) => !f.required && !f.confirmed)).toBe(true);
  });

  test('a person sees long values cut, so the other columns stay readable', async () => {
    server = fakeServer({ 'GET /v1/reviews/hrt_1': () => WHOLE_RECORD });
    const r = await server.run(['reviews', 'get', 'hrt_1', '--no-json']);
    expect(r.exitCode).toBe(0);
    const longest = Math.max(...r.stdout.split('\n').map((line) => line.length));
    expect(longest).toBeLessThan(120);
  });

  test('set corrects a field the step did not select', async () => {
    server = fakeServer({
      'GET /v1/reviews/hrt_1': () => WHOLE_RECORD,
      'PUT /v1/reviews/hrt_1/fields': () => ({
        ...WHOLE_RECORD,
        requiredCount: 1,
        confirmedCount: 1,
      }),
    });
    const r = await server.run(['reviews', 'set', 'hrt_1', 'has_dpa', 'true']);
    expect(r.exitCode).toBe(0);
    expect(server.calls.at(-1)!.body).toMatchObject({
      path: '/has_dpa',
      value: true,
      confirmed: true,
    });
  });
});

describe('reviews set', () => {
  test('types the value like the field and sends the version it read', async () => {
    server = fakeServer({
      'GET /v1/reviews/hrt_1': () => DETAIL,
      'PUT /v1/reviews/hrt_1/fields': () => ({ ...DETAIL, confirmedCount: 2, version: 4 }),
    });
    const r = await server.run(['reviews', 'set', 'hrt_1', 'amount', '7200']);
    expect(r.exitCode).toBe(0);
    expect(r.doc()).toMatchSnapshot();
    const put = server.calls.find((s) => s.method === 'PUT')!;
    expect(put.body).toMatchObject({
      path: '/amount',
      value: 7200,
      expectedVersion: 3,
      confirmed: true,
    });
    expect(typeof (put.body as { idempotencyKey: unknown }).idempotencyKey).toBe('string');
  });

  test('--draft saves without confirming; --json-value keeps a string of digits', async () => {
    server = fakeServer({
      'GET /v1/reviews/hrt_1': () => DETAIL,
      'PUT /v1/reviews/hrt_1/fields': () => DETAIL,
    });
    const r = await server.run([
      'reviews',
      'set',
      'hrt_1',
      'vendor',
      '"0042"',
      '--json-value',
      '--draft',
    ]);
    expect(r.exitCode).toBe(0);
    expect(server.calls.at(-1)!.body).toMatchObject({
      path: '/vendor',
      value: '0042',
      confirmed: false,
    });
  });

  // c-sonnet, 4 Dec 2026: `reviews set <task> /negotiation_email @email.txt` confirmed the literal path, and
  // approve sent it out as the supplier email. @<path> reads the file, as `variables set` does.
  test('@<path> sets the file text; @@ keeps a literal @; a missing file sends nothing (exit 2)', async () => {
    server = fakeServer({
      'GET /v1/reviews/hrt_1': () => DETAIL,
      'PUT /v1/reviews/hrt_1/fields': () => DETAIL,
    });
    const file = join(server.cwd, 'vendor.txt');
    writeFileSync(file, 'Dear Acme,\nplease confirm the cap.\n');
    const r = await server.run(['reviews', 'set', 'hrt_1', 'vendor', `@${file}`]);
    expect(r.exitCode).toBe(0);
    expect(server.calls.at(-1)!.body).toMatchObject({
      path: '/vendor',
      value: 'Dear Acme,\nplease confirm the cap.',
    });

    await server.run(['reviews', 'set', 'hrt_1', 'vendor', '@@acme']);
    expect(server.calls.at(-1)!.body).toMatchObject({ value: '@acme' });

    const puts = server.calls.filter((c) => c.method === 'PUT').length;
    const missing = await server.run(['reviews', 'set', 'hrt_1', 'vendor', '@/no/such/email.txt']);
    expect(missing.exitCode).toBe(2);
    expect(missing.json<{ error: { code: string } }>().error.code).toBe('invalid_value');
    expect(server.calls.filter((c) => c.method === 'PUT')).toHaveLength(puts);

    // A binary file (the contract PDF instead of the email) is a wrong path, not a value.
    const pdf = join(server.cwd, 'contract.pdf');
    writeFileSync(pdf, Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0x01]));
    const binary = await server.run(['reviews', 'set', 'hrt_1', 'vendor', `@${pdf}`]);
    expect(binary.exitCode).toBe(2);
    expect(server.calls.filter((c) => c.method === 'PUT')).toHaveLength(puts);
  });

  test('a word for a number field is refused before anything is sent (exit 2)', async () => {
    server = fakeServer({ 'GET /v1/reviews/hrt_1': () => DETAIL });
    const r = await server.run(['reviews', 'set', 'hrt_1', 'amount', 'lots']);
    expect(r.exitCode).toBe(2);
    expect(server.calls.some((s) => s.method === 'PUT')).toBe(false);
  });

  test('an unknown field exits 5 and lists the fields', async () => {
    server = fakeServer({ 'GET /v1/reviews/hrt_1': () => DETAIL });
    const r = await server.run(['reviews', 'set', 'hrt_1', 'total', '1']);
    expect(r.exitCode).toBe(5);
    expect(r.json<{ error: { hint: string } }>().error.hint).toContain('/vendor, /amount');
  });

  test('a task changed meanwhile exits 6', async () => {
    server = fakeServer({
      'GET /v1/reviews/hrt_1': () => DETAIL,
      'PUT /v1/reviews/hrt_1/fields': () =>
        reply(409, {
          code: 'conflict',
          message: 'Task version changed',
          hint: 'Get it again.',
          issues: [],
        }),
    });
    const r = await server.run(['reviews', 'set', 'hrt_1', 'amount', '1']);
    expect(r.exitCode).toBe(6);
  });

  test('field paths become JSON pointers', () => {
    expect(fieldPointer('amount')).toBe('/amount');
    expect(fieldPointer('lines[0].qty')).toBe('/lines/0/qty');
    expect(fieldPointer('/a~b')).toBe('/a~b');
    expect(fieldPointer('a/b')).toBe('/a~1b');
  });
});

describe('reviews approve and reject', () => {
  test('approve without --yes and without a terminal shows the plan and exits 2', async () => {
    server = fakeServer({ 'GET /v1/reviews/hrt_1': () => DETAIL });
    const r = await server.run(['reviews', 'approve', 'hrt_1']);
    expect(r.exitCode).toBe(2);
    expect(r.doc()).toMatchSnapshot();
    expect(server.calls.some((s) => s.method === 'POST')).toBe(false);
  });

  test('approve --dry-run prints the plan and exits 0', async () => {
    server = fakeServer({ 'GET /v1/reviews/hrt_1': () => DETAIL });
    const r = await server.run(['reviews', 'approve', 'hrt_1', '--dry-run']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({
      applied: false,
      plan: { task: 'hrt_1', unconfirmed: ['/amount'] },
    });
  });

  test('approve --yes posts the version and says what follows', async () => {
    server = fakeServer({
      'GET /v1/reviews/hrt_1': () => DETAIL,
      'POST /v1/reviews/hrt_1/approve': () => ({ ...DETAIL, status: 'approved' }),
    });
    const r = await server.run(['reviews', 'approve', 'hrt_1', '--yes']);
    expect(r.exitCode).toBe(0);
    expect(r.doc()).toMatchSnapshot();
    expect(server.calls.at(-1)!.body).toEqual({ expectedVersion: 3 });
  });

  test('an approval refused for unconfirmed fields names them (exit 6)', async () => {
    server = fakeServer({
      'GET /v1/reviews/hrt_1': () => DETAIL,
      'POST /v1/reviews/hrt_1/approve': () =>
        reply(409, {
          code: 'conflict',
          message: 'Every required field must be confirmed before approval',
          hint: 'Change what the message names, then try again.',
          issues: [],
        }),
    });
    const r = await server.run(['reviews', 'approve', 'hrt_1', '--yes']);
    expect(r.exitCode).toBe(6);
    const error = r.json<{ error: { message: string; hint: string } }>().error;
    expect(error.message).toContain('/amount');
    expect(error.hint).toContain('eigenpal reviews set hrt_1');
  });

  test('reject --yes sends the reason', async () => {
    server = fakeServer({
      'GET /v1/reviews/hrt_1': () => DETAIL,
      'POST /v1/reviews/hrt_1/reject': () => ({ ...DETAIL, status: 'rejected' }),
    });
    const r = await server.run(['reviews', 'reject', 'hrt_1', '--reason', 'Wrong vendor', '--yes']);
    expect(r.exitCode).toBe(0);
    expect(r.doc()).toMatchSnapshot();
    expect(server.calls.at(-1)!.body).toMatchObject({ reason: 'Wrong vendor', expectedVersion: 3 });
  });

  test('a decided task exits 6 and sends nothing', async () => {
    server = fakeServer({
      'GET /v1/reviews/hrt_1': () => ({ ...DETAIL, status: 'approved' }),
    });
    const r = await server.run(['reviews', 'reject', 'hrt_1', '--yes']);
    expect(r.exitCode).toBe(6);
    expect(server.calls.some((s) => s.method === 'POST')).toBe(false);
  });
});

describe('reviews download', () => {
  test('writes the file by name into a folder', async () => {
    server = fakeServer({
      'GET /v1/reviews/hrt_1': () => DETAIL,
      'GET /v1/reviews/hrt_1/files/file_1/content': () =>
        new Response('pdf-bytes', { headers: { 'content-type': 'application/pdf' } }),
    });
    const r = await server.run(['reviews', 'download', 'hrt_1', 'invoice.pdf', '--out', 'review/']);
    expect(r.exitCode).toBe(0);
    const doc = r.json<{
      id: string;
      files: Array<{ path: string; bytes: number; savedTo: string }>;
    }>();
    expect(doc).toMatchObject({ id: 'hrt_1', files: [{ path: 'invoice.pdf', bytes: 9 }] });
    expect(readFileSync(doc.files[0]!.savedTo, 'utf8')).toBe('pdf-bytes');
    expect(doc.files[0]!.savedTo.endsWith(join('review', 'invoice.pdf'))).toBe(true);
  });

  test('--out - writes only the bytes to stdout', async () => {
    server = fakeServer({
      'GET /v1/reviews/hrt_1': () => DETAIL,
      'GET /v1/reviews/hrt_1/files/file_1/content': () => new Response('pdf-bytes'),
    });
    const r = await server.run(['reviews', 'download', 'hrt_1', 'file_1', '--out', '-']);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toBe('pdf-bytes');
  });

  test('an unknown file exits 5', async () => {
    server = fakeServer({ 'GET /v1/reviews/hrt_1': () => DETAIL });
    const r = await server.run(['reviews', 'download', 'hrt_1', 'nope.pdf']);
    expect(r.exitCode).toBe(5);
  });
});
