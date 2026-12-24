/** `eigenpal anonymize` and `eigenpal anonymize-batches *` against a fake server. */
import { ANONYMIZER_DISABLED_CODE, ANONYMIZER_DISABLED_MESSAGE } from '@eigenpal/types';
import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeServer, reply, type FakeServer } from '../../kernel/testing';

const NOW = '2026-12-10T10:00:00.000Z';
const QUALITY = { proposed: 0, kept: 0, reverted: 0, boxes: 0 };
const COUNTS = { queued: 0, anonymizing: 0, ready: 0, reviewed: 0, failed: 0 };

type Doc = Record<string, unknown> & { id: string; status: string };

function doc(position: number, filename: string, status: string, extra: object = {}): Doc {
  return {
    id: `and_${position}`,
    batchId: 'anb_1',
    position,
    filename,
    relativePath: null,
    format: filename.endsWith('.pdf') ? 'pdf' : 'docx',
    contentType: 'application/pdf',
    sizeBytes: 10,
    status,
    revision: 1,
    progress: null,
    scanned: status === 'ready' || status === 'reviewed' ? false : null,
    stats: null,
    quality:
      status === 'ready' || status === 'reviewed' ? { ...QUALITY, proposed: 3, kept: 3 } : null,
    error: status === 'failed' ? 'The PDF is password protected.' : null,
    errorKind: status === 'failed' ? 'input' : null,
    reviewedAt: status === 'reviewed' ? NOW : null,
    createdAt: NOW,
    finishedAt: null,
    ...extra,
  };
}

function batch(documents: Doc[], extra: object = {}) {
  const counts = { ...COUNTS };
  for (const d of documents) counts[d.status as keyof typeof COUNTS] += 1;
  return {
    id: 'anb_1',
    name: 'Loan contracts',
    ownerId: 'usr_1',
    keepOriginalNames: false,
    expiresAt: '2026-12-17T10:00:00.000Z',
    createdAt: NOW,
    updatedAt: NOW,
    documentCount: documents.length,
    totalBytes: documents.length * 10,
    counts,
    quality: QUALITY,
    documents,
    ...extra,
  };
}

let server: FakeServer;
afterEach(() => server?.close());

/** A folder `contracts/` with two documents in a subfolder and one unsupported file. */
function contractsFolder(cwd: string) {
  mkdirSync(join(cwd, 'contracts', '2026'), { recursive: true });
  writeFileSync(join(cwd, 'contracts', '2026', 'b.pdf'), '%PDF-1.4 b');
  writeFileSync(join(cwd, 'contracts', 'a.docx'), 'docx');
  writeFileSync(join(cwd, 'contracts', 'photo.png'), 'png');
  writeFileSync(join(cwd, 'contracts', '.DS_Store'), '');
}

describe('eigenpal anonymize', () => {
  test('uploads a folder in order with its subfolders, skips other files, waits and reports quality', async () => {
    server = fakeServer();
    contractsFolder(server.cwd);
    const uploaded: Doc[] = [];
    server.on('POST', '/v1/tools/anonymize/batches', () => ({ status: 201, body: batch([]) }));
    server.on('POST', '/v1/tools/anonymize/batches/anb_1/documents', (call) => {
      const file = call.body.file as File;
      const d = doc(uploaded.length + 1, file.name, 'queued', {
        relativePath: call.body.relativePath ?? null,
      });
      uploaded.push(d);
      return { status: 201, body: d };
    });
    server.on('GET', '/v1/tools/anonymize/batches/anb_1', (_call, nth) =>
      batch(uploaded.map((d) => ({ ...d, status: nth === 0 ? 'anonymizing' : 'ready' })))
    );
    const r = await server.run(['anonymize', 'contracts', '--name', 'Loan contracts', '--wait']);
    expect(r.exitCode).toBe(0);
    const out = r.json<Record<string, unknown> & { documents: Doc[] }>();
    expect(server.callsTo('POST', '/v1/tools/anonymize/batches')[0]!.body).toEqual({
      name: 'Loan contracts',
    });
    expect(uploaded.map((d) => [d.filename, d.relativePath])).toEqual([
      ['b.pdf', 'contracts/2026'],
      ['a.docx', 'contracts'],
    ]);
    expect(out).toMatchObject({
      id: 'anb_1',
      status: 'done',
      uploaded: 2,
      skipped: [{ path: join('contracts', 'photo.png'), reason: 'unsupported_type' }],
      rejected: [],
      files: [],
      url: `${server.url}/tools/anonymize?batch=anb_1`,
    });
    expect(out.documents.map((d) => d.status)).toEqual(['ready', 'ready']);
    expect(out.warnings).toEqual([expect.objectContaining({ code: 'skipped_unsupported' })]);
  });

  test('--out unpacks the reviewed copies into a folder, keeping any folders in the zip', async () => {
    server = fakeServer();
    writeFileSync(join(server.cwd, 'a.pdf'), '%PDF a');
    server.on('POST', '/v1/tools/anonymize/batches', () => batch([]));
    server.on('POST', '/v1/tools/anonymize/batches/anb_1/documents', () =>
      doc(1, 'a.pdf', 'queued')
    );
    server.on('GET', '/v1/tools/anonymize/batches/anb_1', () =>
      batch([doc(1, 'a.pdf', 'reviewed'), doc(2, 'b.pdf', 'ready')])
    );
    server.on(
      'GET',
      '/v1/tools/anonymize/batches/anb_1/download',
      () =>
        new Response(zipSync({ 'contracts/loan-contracts-01.pdf': strToU8('%PDF copy') }), {
          headers: { 'content-type': 'application/zip' },
        })
    );
    const r = await server.run(['anonymize', 'a.pdf', '--out', 'copies']);
    expect(r.exitCode).toBe(0);
    expect(server.callsTo('GET', '/v1/tools/anonymize/batches/anb_1/download')[0]!.query).toEqual(
      {}
    );
    expect(readFileSync(join(server.cwd, 'copies/contracts/loan-contracts-01.pdf'), 'utf8')).toBe(
      '%PDF copy'
    );
    const out = r.json<{ files: unknown[]; warnings: Array<{ code: string }> }>();
    expect(out.files).toHaveLength(1);
    expect(out.warnings.map((w) => w.code)).toContain('unreviewed_left_out');
  });

  test('a failed document exits 1 and keeps the reason', async () => {
    server = fakeServer();
    writeFileSync(join(server.cwd, 'locked.pdf'), '%PDF');
    server.on('POST', '/v1/tools/anonymize/batches', () => batch([]));
    server.on('POST', '/v1/tools/anonymize/batches/anb_1/documents', () =>
      doc(1, 'locked.pdf', 'queued')
    );
    server.on('GET', '/v1/tools/anonymize/batches/anb_1', () =>
      batch([doc(1, 'locked.pdf', 'failed')])
    );
    const r = await server.run(['anonymize', 'locked.pdf', '--wait']);
    expect(r.exitCode).toBe(1);
    expect(r.json<{ documents: Doc[] }>().documents[0]).toMatchObject({
      status: 'failed',
      error: 'The PDF is password protected.',
      errorKind: 'input',
    });
  });

  test('the module switched off answers not_found (exit 5) with the server message', async () => {
    server = fakeServer();
    writeFileSync(join(server.cwd, 'a.pdf'), '%PDF');
    server.on('POST', '/v1/tools/anonymize/batches', () =>
      reply(404, {
        code: ANONYMIZER_DISABLED_CODE,
        message: ANONYMIZER_DISABLED_MESSAGE,
        issues: [{ code: ANONYMIZER_DISABLED_CODE, message: ANONYMIZER_DISABLED_MESSAGE }],
      })
    );
    const r = await server.run(['anonymize', 'a.pdf']);
    expect(r.exitCode).toBe(5);
    expect(r.json<{ error: { code: string; message: string } }>().error).toMatchObject({
      code: 'not_found',
      message: ANONYMIZER_DISABLED_MESSAGE,
    });
  });

  test('the deployment switch off (the proxy body, no root code) is not_found (exit 5)', async () => {
    server = fakeServer();
    writeFileSync(join(server.cwd, 'a.pdf'), '%PDF');
    server.on('POST', '/v1/tools/anonymize/batches', () =>
      reply(404, {
        error: { code: ANONYMIZER_DISABLED_CODE, message: ANONYMIZER_DISABLED_MESSAGE },
      })
    );
    const r = await server.run(['anonymize', 'a.pdf']);
    expect(r.exitCode).toBe(5);
    expect(r.json<{ error: { message: string } }>().error.message).toBe(
      ANONYMIZER_DISABLED_MESSAGE
    );
  });

  test('a refused upload is listed and the rest go on (exit 1)', async () => {
    server = fakeServer();
    writeFileSync(join(server.cwd, 'a.pdf'), '%PDF a');
    writeFileSync(join(server.cwd, 'b.pdf'), '%PDF b');
    server.on('POST', '/v1/tools/anonymize/batches', () => ({ status: 201, body: batch([]) }));
    server.on('POST', '/v1/tools/anonymize/batches/anb_1/documents', (_call, nth) =>
      nth === 0
        ? reply(413, {
            code: 'file_too_large',
            message: 'The file is larger than 25 MB.',
            issues: [{ code: 'file_too_large', message: 'The file is larger than 25 MB.' }],
          })
        : { status: 201, body: doc(1, 'b.pdf', 'queued') }
    );
    server.on('GET', '/v1/tools/anonymize/batches/anb_1', () => batch([doc(1, 'b.pdf', 'queued')]));
    const r = await server.run(['anonymize', 'a.pdf', 'b.pdf']);
    expect(r.exitCode).toBe(1);
    expect(r.json()).toMatchObject({
      uploaded: 1,
      rejected: [{ path: 'a.pdf', message: 'The file is larger than 25 MB.' }],
    });
  });

  describe('a document over the request limit of EigenPal Cloud', () => {
    const DOCUMENTS = '/v1/tools/anonymize/batches/anb_1/documents';
    const UPLOADS = '/v1/files/uploads';

    /** Runs the command with an 8 MB document; answers what the server got. */
    async function add(
      transport: 'http_chunked' | 'multipart',
      document: Parameters<FakeServer['on']>[2]
    ) {
      server = fakeServer();
      writeFileSync(join(server.cwd, 'Žiadosť.pdf'), Buffer.alloc(8 * 1024 * 1024, 1));
      server.on('POST', '/v1/tools/anonymize/batches', () => ({ status: 201, body: batch([]) }));
      server.on('POST', UPLOADS, () =>
        transport === 'multipart'
          ? { transport, url: '/v1/files', maxFileSizeBytes: 1e8 }
          : {
              transport,
              uploadId: 'fup_1',
              fileId: 'file_1',
              chunkSizeBytes: 4 * 1024 * 1024,
              chunkCount: 2,
              chunksUrl: `${UPLOADS}/fup_1/chunks`,
              completeUrl: `${UPLOADS}/fup_1/complete`,
              expiresAt: NOW,
              maxFileSizeBytes: 1e8,
            }
      );
      for (const n of [0, 1])
        server.on('PUT', `${UPLOADS}/fup_1/chunks/${n}`, () => ({
          accepted: true,
          chunkIndex: n,
          size: 4 * 1024 * 1024,
        }));
      server.on('DELETE', `${UPLOADS}/fup_1`, () => ({ deleted: true }));
      server.on('POST', DOCUMENTS, document);
      server.on('GET', '/v1/tools/anonymize/batches/anb_1', () =>
        batch([doc(1, 'Žiadosť.pdf', 'queued')])
      );
      const r = await server.run(['anonymize', 'Žiadosť.pdf']);
      return { r, sent: server.callsTo('POST', DOCUMENTS).map((call) => call.body) };
    }
    const added = () => ({ status: 201, body: doc(1, 'Žiadosť.pdf', 'queued') });

    test('goes to storage first and is added by its upload', async () => {
      const { r, sent } = await add('http_chunked', added);
      expect(r.exitCode).toBe(0);
      expect(sent).toEqual([{ uploadId: 'fup_1', filename: 'Žiadosť.pdf' }]);
      // The upload is not completed (it would become a file) and does not get the document's name.
      expect(server.callsTo('POST', `${UPLOADS}/fup_1/complete`)).toEqual([]);
      expect(server.callsTo('POST', UPLOADS)[0]!.body).toMatchObject({ filename: 'document.pdf' });
    });

    test('goes in the request when the server takes it', async () => {
      const { r, sent } = await add('multipart', added);
      expect(r.exitCode).toBe(0);
      expect(sent).toHaveLength(1);
      expect((sent[0]!.file as File).size).toBe(8 * 1024 * 1024);
      expect(sent[0]!.uploadId).toBeUndefined();
    });

    test('goes in the request to a server that does not know uploadId, without leaving the upload', async () => {
      const { r, sent } = await add('http_chunked', (call) =>
        call.body.file
          ? reply(413, { code: 'file_too_large', message: 'Files over 4 MB cannot be anonymized.' })
          : reply(400, { code: 'bad_request', message: 'Missing file' })
      );
      expect(r.exitCode).toBe(1);
      expect(sent).toHaveLength(2);
      expect(server.callsTo('DELETE', `${UPLOADS}/fup_1`)).toHaveLength(1);
      expect(r.json()).toMatchObject({
        uploaded: 0,
        rejected: [{ path: 'Žiadosť.pdf', message: 'Files over 4 MB cannot be anonymized.' }],
      });
    });

    test('a refused document deletes the upload, is listed and is not sent again', async () => {
      for (const [status, message] of [
        [400, 'The filename is too long.'],
        [410, 'The upload is gone.'],
      ] as const) {
        const { r, sent } = await add('http_chunked', () =>
          reply(status, { code: 'refused', message })
        );
        expect(r.exitCode).toBe(1);
        expect(r.json()).toMatchObject({ rejected: [{ path: 'Žiadosť.pdf', message }] });
        expect(sent).toHaveLength(1);
        expect(server.callsTo('DELETE', `${UPLOADS}/fup_1`)).toHaveLength(1);
        server.close();
      }
    });
  });

  test('nothing supported is a usage error before any request', async () => {
    server = fakeServer();
    writeFileSync(join(server.cwd, 'photo.png'), 'png');
    const r = await server.run(['anonymize', 'photo.png']);
    expect(r.exitCode).toBe(2);
    expect(server.calls).toEqual([]);
  });
});

describe('eigenpal anonymize-batches', () => {
  test('list --owner all asks for every batch', async () => {
    server = fakeServer();
    server.on('GET', '/v1/tools/anonymize/batches', () => ({
      data: [{ ...batch([]), name: null, documents: undefined }],
      nextCursor: null,
    }));
    const r = await server.run(['anonymize-batches', 'list', '--owner', 'all']);
    expect(r.exitCode).toBe(0);
    expect(server.calls[0]!.query).toEqual({ limit: '30', owner: 'all' });
    expect(r.json<{ items: Array<{ name: unknown }> }>().items[0]!.name).toBeNull();
  });

  test('a single unreviewed copy needs --include-unreviewed', async () => {
    server = fakeServer();
    server.on('GET', '/v1/tools/anonymize/batches/anb_1', () => batch([doc(1, 'a.pdf', 'ready')]));
    server.on(
      'GET',
      '/v1/tools/anonymize/batches/anb_1/documents/and_1/download',
      () => new Response('%PDF copy')
    );
    const refused = await server.run([
      'anonymize-batches',
      'download',
      'anb_1',
      '--document',
      'and_1',
    ]);
    expect(refused.exitCode).toBe(6);
    expect(
      server.callsTo('GET', '/v1/tools/anonymize/batches/anb_1/documents/and_1/download')
    ).toEqual([]);

    const r = await server.run([
      'anonymize-batches',
      'download',
      'anb_1',
      '--document',
      'and_1',
      '--include-unreviewed',
    ]);
    expect(r.exitCode).toBe(0);
    expect(
      server.callsTo('GET', '/v1/tools/anonymize/batches/anb_1/documents/and_1/download')[0]!.query
    ).toEqual({ unreviewed: 'true' });
    expect(readFileSync(join(server.cwd, 'loan-contracts-01.pdf'), 'utf8')).toBe('%PDF copy');
  });

  test('delete needs --yes without a terminal, then deletes', async () => {
    server = fakeServer();
    server.on('GET', '/v1/tools/anonymize/batches/anb_1', () => batch([doc(1, 'a.pdf', 'ready')]));
    server.on('DELETE', '/v1/tools/anonymize/batches/anb_1', () => ({ status: 204, body: null }));
    const refused = await server.run(['anonymize-batches', 'delete', 'anb_1']);
    expect(refused.exitCode).toBe(2);
    expect(server.callsTo('DELETE', '/v1/tools/anonymize/batches/anb_1')).toEqual([]);
    const r = await server.run(['anonymize-batches', 'delete', 'anb_1', '--yes']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({ id: 'anb_1', deleted: true, changed: true });
  });

  test('a zip with nothing in it (409 nothing_to_download) warns instead of failing', async () => {
    server = fakeServer();
    server.on('GET', '/v1/tools/anonymize/batches/anb_1', () =>
      batch([doc(1, 'a.pdf', 'reviewed')])
    );
    server.on('GET', '/v1/tools/anonymize/batches/anb_1/download', () =>
      reply(409, {
        code: 'nothing_to_download',
        message: 'No document in this batch is reviewed yet.',
        issues: [
          { code: 'nothing_to_download', message: 'No document in this batch is reviewed yet.' },
        ],
        error: {
          code: 'nothing_to_download',
          message: 'No document in this batch is reviewed yet.',
        },
      })
    );
    const r = await server.run(['anonymize-batches', 'download', 'anb_1', '--out', 'copies']);
    expect(r.exitCode).toBe(0);
    const out = r.json<{ files: unknown[]; warnings: Array<{ code: string }> }>();
    expect(out.files).toEqual([]);
    expect(out.warnings.map((w) => w.code)).toContain('nothing_to_download');
  });

  test('an administrator deletes a batch they cannot open', async () => {
    server = fakeServer();
    server.on('GET', '/v1/tools/anonymize/batches/anb_1', () =>
      reply(404, { code: 'not_found', message: 'Batch not found', issues: [] })
    );
    server.on('DELETE', '/v1/tools/anonymize/batches/anb_1', () => ({ status: 204, body: null }));
    const r = await server.run(['anonymize-batches', 'delete', 'anb_1', '--yes']);
    expect(r.exitCode).toBe(0);
    expect(server.callsTo('DELETE', '/v1/tools/anonymize/batches/anb_1')).toHaveLength(1);
    expect(r.json()).toMatchObject({ id: 'anb_1', name: null, deleted: true });
  });

  test('a batch that is not yours is not_found (exit 5)', async () => {
    server = fakeServer();
    const r = await server.run(['anonymize-batches', 'get', 'anb_1']);
    expect(r.exitCode).toBe(5);
    expect(r.json<{ error: { next: string[] } }>().error.next).toEqual([
      'eigenpal anonymize-batches list',
    ]);
  });

  test('rerun --dry-run shows the plan and changes nothing', async () => {
    server = fakeServer();
    server.on('GET', '/v1/tools/anonymize/batches/anb_1/documents/and_1', () =>
      doc(1, 'a.pdf', 'reviewed')
    );
    const r = await server.run(['anonymize-batches', 'rerun', 'anb_1', 'and_1', '--dry-run']);
    expect(r.exitCode).toBe(0);
    expect(r.json()).toMatchObject({ applied: false, plan: { discardsReview: true } });
    expect(
      server.callsTo('POST', '/v1/tools/anonymize/batches/anb_1/documents/and_1/rerun')
    ).toEqual([]);
  });
});
