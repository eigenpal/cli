import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeServer, reply, type FakeServer } from '../../kernel/testing';

const QUEUE = {
  id: 'vq_1',
  projectId: 'prj_1',
  name: 'invoice-checks',
  definition: { name: 'invoice-checks', path: 'invoice-checks/queue.ts', description: 'Totals' },
  archivedAt: null,
  canSubmit: true,
  canReview: false,
  canManage: false,
};
const TASK = {
  taskId: 'hrt_1',
  queueId: 'vq_1',
  status: 'pending',
  version: 1,
  reviewUrl: '/reviews/hrt_1',
  externalId: 'INV-7',
  result: null,
};
const QUEUES = { 'GET /v1/verification/queues': () => ({ data: [QUEUE], nextCursor: null }) };

let server: FakeServer;
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'eigenpal-verification-'));
});
afterEach(() => {
  server?.close();
  rmSync(dir, { recursive: true, force: true });
});
const file = (name: string, text: string | Buffer) => {
  writeFileSync(join(dir, name), text);
  return join(dir, name);
};
const submitted = () =>
  server.calls.filter((c) => c.method === 'POST').map((c) => c.body as Record<string, unknown>);

test('queues list gives each queue its Studio page and no reviewer rights a key never has', async () => {
  server = fakeServer(QUEUES);
  const r = await server.run(['verification', 'queues', 'list', '--archived']);
  expect(r.exitCode, r.stdout).toBe(0);
  expect(r.json<{ items: Array<Record<string, unknown>> }>().items).toEqual([
    {
      id: 'vq_1',
      name: 'invoice-checks',
      projectId: 'prj_1',
      description: 'Totals',
      canSubmit: true,
      archivedAt: null,
      url: expect.stringContaining('/reviews?queue=vq_1'),
    },
  ]);
  expect(server.calls.find((c) => c.path === '/v1/verification/queues')!.query).toMatchObject({
    includeArchived: 'true',
  });
});

describe('verification submit', () => {
  test('sends the extraction as it is with its files inline, the same request for the same key', async () => {
    server = fakeServer({ ...QUEUES, 'POST /v1/verification/tasks': () => TASK });
    const record = {
      data: { total: 12 },
      fields: { '/total': { confidence: 0.4, source: [{ document: 'invoice', page: 1 }] } },
      documents: [{ id: 'invoice', filename: 'invoice.pdf' }],
    };
    const argv = [
      'verification',
      'submit',
      'invoice-checks',
      `@${file('record.json', JSON.stringify(record))}`,
      '--file',
      `invoice=${file('invoice.pdf', '%PDF-1.4')}`,
      '--external-id',
      'INV-7',
      '--idempotency-key',
      'inv-7',
    ];
    const r = await server.run(argv);
    expect(r.exitCode, r.stdout).toBe(0);
    expect(r.json()).toMatchObject({
      id: 'hrt_1',
      queue: 'invoice-checks',
      idempotencyKey: 'inv-7',
      url: expect.stringContaining('/reviews/hrt_1'),
      next: ['eigenpal verification get hrt_1 --wait'],
    });
    await server.run(argv);
    const [first, again] = submitted();
    expect(first).toEqual({
      ...record,
      queueId: 'vq_1',
      idempotencyKey: 'inv-7',
      externalId: 'INV-7',
      files: [
        {
          id: 'invoice',
          filename: 'invoice.pdf',
          mimeType: 'application/pdf',
          bytesBase64: Buffer.from('%PDF-1.4').toString('base64'),
        },
      ],
    });
    expect(again).toEqual(first);
  });

  test('keyed submissions reject over 2 MiB combined before upload and replay reusable IDs', async () => {
    server = fakeServer({ ...QUEUES, 'POST /v1/verification/tasks': () => TASK });
    const args = ['verification', 'submit', 'vq_1'];
    const key = ['--idempotency-key', 'big-1'];
    const result = await server.run([
      ...args,
      '{"data":{}}',
      ...key,
      '--file',
      file('scan.pdf', Buffer.alloc(2 * 1024 * 1024, 1)),
      '--file',
      file('extra.txt', 'x'),
    ]);
    expect(submitted()).toEqual([]);
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toContain('/v1/files');
    expect(result.stdout).toContain('fileId');

    const record =
      '{"data":{},"files":[{"id":"scan","fileId":"file_7"},{"id":"extra","fileId":"file_8"}]}';
    for (let i = 0; i < 2; i++)
      expect((await server.run([...args, record, ...key])).exitCode).toBe(0);
    const body = { ...JSON.parse(record), queueId: 'vq_1', idempotencyKey: 'big-1' };
    expect(submitted()).toEqual([body, body]);
  });

  test('uploads large files first and says how to send the same request again', async () => {
    server = fakeServer({
      ...QUEUES,
      'POST /v1/files/uploads': () => ({
        transport: 'multipart',
        url: '/api/v1/files',
        maxFileSizeBytes: 50_000_000,
      }),
      'POST /v1/files': () => ({ id: 'file_7', filename: 'scan.pdf' }),
      'POST /v1/verification/tasks': () => reply(422, { error: { message: 'Not valid' } }),
    });
    const r = await server.run([
      'verification',
      'submit',
      'vq_1',
      '{"data":{"total":12},"files":[{"id":"note","filename":"note.txt","bytesBase64":"YQ=="}]}',
      '--file',
      file('scan.pdf', Buffer.alloc(2 * 1024 * 1024 + 1, 1)),
    ]);
    expect(r.exitCode).not.toBe(0);
    expect(submitted().at(-1)).toMatchObject({
      files: [{ id: 'note' }, { id: 'scan', fileId: 'file_7' }],
    });
    expect(r.json<{ warnings: unknown[] }>().warnings).toContainEqual({
      code: 'files_uploaded',
      message: expect.stringContaining('append [{"id":"scan","fileId":"file_7"}]'),
    });
  });

  test('a wrong record is refused here, naming the place and never the value', async () => {
    server = fakeServer(QUEUES);
    const plain = await server.run(['verification', 'submit', 'invoice-checks', '{"iban":"DE00"}']);
    expect(plain.exitCode).toBe(2);
    expect(plain.stdout).toContain('under data');
    const bad = await server.run([
      'verification',
      'submit',
      'invoice-checks',
      '{"data":{"iban":"DE00"},"fields":{"/iban":{"confidence":"DE00"}}}',
    ]);
    expect(bad.exitCode).toBe(2);
    expect(bad.stdout).toContain('fields./iban.confidence');
    expect(plain.stdout + bad.stdout).not.toContain('DE00');
    expect(submitted()).toEqual([]);
  });

  test('a queue the key cannot use, an unknown one and a name in two projects', async () => {
    let queues: unknown[] = [{ ...QUEUE, canSubmit: false }];
    server = fakeServer({
      'GET /v1/verification/queues': () => ({ data: queues, nextCursor: null }),
    });
    const run = (name: string) => server.run(['verification', 'submit-run', name, 'exec_1']);
    const refused = await run('invoice-checks');
    expect(refused.exitCode).toBe(4);
    expect(refused.stdout).toContain('/reviews?queue=vq_1');
    expect((await run('contracts')).exitCode).toBe(5);
    queues = [QUEUE, { ...QUEUE, id: 'vq_2', projectId: 'prj_2' }];
    const two = await run('invoice-checks');
    expect(two.exitCode).toBe(2);
    expect(two.stdout).toContain('ambiguous_project');
  });

  test('submit-run names the run and leaves its output to the server', async () => {
    server = fakeServer({ ...QUEUES, 'POST /v1/verification/tasks/from-run': () => TASK });
    const r = await server.run(['verification', 'submit-run', 'invoice-checks', 'exec_1']);
    expect(r.exitCode, r.stdout).toBe(0);
    expect(submitted()).toEqual([
      { queueId: 'vq_1', runId: 'exec_1', idempotencyKey: expect.any(String) },
    ]);
  });
});

describe('verification get', () => {
  const decided = {
    ...TASK,
    status: 'rejected',
    version: 2,
    result: {
      decision: 'rejected',
      data: { total: 13 },
      rows: {},
      reviewerId: 'user_2',
      reason: 'Wrong invoice',
      decidedAt: '2026-12-14T10:00:00.000Z',
      patch: [],
    },
  };

  test('--wait ends on any decision; a rejection is an answer, so exit 0', async () => {
    server = fakeServer({ 'GET /v1/verification/tasks/hrt_1': () => decided });
    const r = await server.run(['verification', 'get', 'hrt_1', '--wait']);
    expect(r.exitCode, r.stdout).toBe(0);
    expect(r.json()).toMatchObject({ status: 'rejected', result: { data: { total: 13 } } });
    const human = await server.run(['verification', 'get', 'hrt_1', '--no-json']);
    expect(human.stdout).toContain('Wrong invoice');
    expect(human.stdout).toContain('"total": 13');
  });

  test('not decided in time is exit 3, with the command that goes on waiting', async () => {
    server = fakeServer({ 'GET /v1/verification/tasks/hrt_1': () => TASK });
    const r = await server.run(['verification', 'get', 'hrt_1', '--wait', '--timeout', '20ms']);
    expect(r.exitCode).toBe(3);
    expect(r.json()).toMatchObject({
      status: 'pending',
      next: ['eigenpal verification get hrt_1 --wait'],
    });
  });

  test("another account's task is not found, and says whose key pulls it", async () => {
    server = fakeServer({
      'GET /v1/verification/tasks/hrt_1': () => reply(404, { error: { message: 'Not found' } }),
    });
    const r = await server.run(['verification', 'get', 'hrt_1']);
    expect(r.exitCode).toBe(5);
    expect(r.stdout).toContain('account that submitted it');
  });
});

test('evidence of a task nobody has decided yet does not read as a missing task', async () => {
  server = fakeServer({
    'GET /v1/verification/tasks/hrt_1/evidence/result': () =>
      reply(404, { error: { message: 'Not found' } }),
  });
  const r = await server.run(['verification', 'evidence', 'hrt_1', 'result']);
  expect(r.exitCode).toBe(5);
  expect(r.stdout).toContain('Task hrt_1 has no result evidence, or you did not submit it.');
  expect(r.stdout).toContain('once a person has decided it');
});

test('evidence and documents are written as the server sent them', async () => {
  const bytes = '{"version":"lineage@1"}';
  server = fakeServer({
    'GET /v1/verification/tasks/hrt_1/evidence/result': () =>
      new Response(bytes, {
        headers: { 'Content-Disposition': 'attachment; filename="result.json"' },
      }),
    'GET /v1/verification/tasks/hrt_1/files/file_7/content': () =>
      new Response('%PDF', {
        headers: {
          'Content-Disposition':
            'attachment; filename="r_c.pdf"; filename*=UTF-8\'\'..%2Fr%C3%A9%C3%A7u.pdf',
        },
      }),
  });
  const evidence = await server.run([
    'verification',
    'evidence',
    'hrt_1',
    'result',
    '--out',
    `${dir}/`,
  ]);
  expect(evidence.exitCode, evidence.stdout).toBe(0);
  expect(readFileSync(join(dir, 'result.json'), 'utf8')).toBe(bytes);
  // A server file name never leaves the folder asked for.
  const doc = await server.run(['verification', 'download', 'hrt_1', 'file_7', '--out', `${dir}/`]);
  expect(doc.exitCode, doc.stdout).toBe(0);
  expect(readFileSync(join(dir, '.._réçu.pdf'), 'utf8')).toBe('%PDF');
  const kind = await server.run(['verification', 'evidence', 'hrt_1', 'both']);
  expect(kind.exitCode).toBe(2);
});
